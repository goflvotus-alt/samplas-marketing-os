import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectPerformance } from "../scripts/weekly-performance-report.mjs";
import { renderPerformancePdf, validatePdf, fmt, wow } from "../scripts/weekly-performance-pdf.mjs";
import { createWeeklyPerformanceScheduler, performanceFileName } from "../scripts/weekly-performance-scheduler.mjs";
import { fetchers } from "./fixtures/weekly-performance-fixture.mjs";

const range = { since: "2026-12-07", until: "2026-12-13" };
const at = new Date("2026-12-13T09:00:00Z");

test("performance: models are the existing ones; values pass through unchanged", async () => {
  const f = fetchers({ weekSince: range.since });
  const d = await collectPerformance({ range, fetchers: f, now: at });
  assert.equal(d.previousSince, "2026-11-30"); assert.equal(d.previousUntil, "2026-12-06");
  const metaTotals = (await f.meta.fetchByLevel("2026-12-07", "2026-12-13", "campaign")).totals;
  assert.equal(d.meta.model.summary.spend, metaTotals.spend);
  assert.equal(d.naver.model.summary.spend, (await f.naver("2026-12-07", "2026-12-13")).summary.spend);
  assert.equal(d.instagram.model.weeklyUniqueReach, 41000);
  // Cafe24 orders unavailable in the fixture: Meta is PARTIAL, online payment unknown (not 0), others OK.
  assert.equal(d.meta.status, "PARTIAL"); assert.equal(d.meta.model.revenueEvidence.current.onlineRevenue, null);
  assert.deepEqual([d.naver.status, d.instagram.status], ["OK", "OK"]); assert.equal(d.complete, false);
});

test("performance: one platform failing never hides the others", async () => {
  const f = fetchers({ weekSince: range.since });
  f.naver = async () => { throw new Error("naver down"); };
  f.instagram = async (s, u) => ({ ok: true, since: s, until: u, partial: true, posts: [] });
  const d = await collectPerformance({ range, fetchers: f, now: at });
  assert.equal(d.naver.status, "FAILED"); assert.match(d.naver.reasons[0], /naver down/);
  assert.equal(d.instagram.status, "PARTIAL"); assert.ok(d.meta.model.summary);
});

test("pdf: unknown is never 0, confirmed 0 stays 0", () => {
  assert.equal(fmt(null, "원"), "미확인"); assert.equal(fmt(undefined, "건"), "미확인");
  assert.equal(fmt(0, "원"), "0원"); assert.equal(fmt(1234567.4, "원"), "1,234,567원");
  assert.equal(wow(110, 100), "+10.0%"); assert.equal(wow(90, 100), "−10.0%"); assert.equal(wow(5, 0), "—"); assert.equal(wow(null, 3), "—");
});

test("pdf: 4 A4 pages with the Korean font, long text cut and counted, all-failed data still renders", async () => {
  const f = fetchers({ weekSince: range.since });
  const d = await collectPerformance({ range, fetchers: f, now: at });
  d.meta.model.campaigns[0].campaignName = "아주 긴 캠페인 이름 ".repeat(20);
  const { buffer, cuts } = await renderPerformancePdf(d);
  const v = validatePdf(buffer);
  assert.ok(v.ok, v.problems.join()); assert.equal(v.pages, 4); assert.equal(cuts.length, 1);
  assert.match(buffer.toString("latin1"), /\/MediaBox \[0 0 841\.89 595\.28\]/);
  const failed = { ...d, complete: false, ...Object.fromEntries(["meta", "naver", "instagram"].map(k => [k, { status: "FAILED", reasons: ["조회 실패"], model: null }])) };
  assert.ok(validatePdf((await renderPerformancePdf(failed)).buffer).ok);
  assert.ok(!validatePdf(Buffer.from("%PDF-1.3\nbroken")).ok);
});

// Latin text drawn in Helvetica, read back from an uncompressed PDF (kerning gaps inside TJ arrays removed).
const shownLatin = (buf) => buf.toString("latin1").replace(/>\s*-?[\d.]+\s*</g, "");
const has = (pdf, text) => pdf.includes("<" + Buffer.from(text, "latin1").toString("hex") + ">");

test("pdf: Meta CTR fraction shown as percent, NAVER CTR percent points unchanged", async () => {
  const d = await collectPerformance({ range, fetchers: fetchers({ weekSince: range.since }), now: at });
  const camps = [...d.meta.model.campaigns].sort((a, b) => (b.spend || 0) - (a.spend || 0));
  Object.assign(d.meta.model.summary, { ctr: 0.0501 }); Object.assign(d.meta.model.previousSummary, { ctr: 0.0545 });
  camps[0].ctr = 0.0778; d.naver.model.summary.ctr = 0.2634;
  const pdf = shownLatin((await renderPerformancePdf(d, { compress: false })).buffer);
  for (const text of ["5.01%", "5.45%", "7.78%", "0.26%"]) assert.ok(has(pdf, text), text);
  assert.ok(!has(pdf, "0.05%") && !has(pdf, "0.08%"), "Meta CTR must not be shown as a raw fraction");
  assert.equal(wow(5.01, 5.45), wow(0.0501, 0.0545), "CTR week-over-week is the same ratio after scaling");
});

function fakeDropbox() {
  const files = new Map(), calls = { upload: 0 };
  const fetchImpl = async (url, init) => {
    const arg = init.headers["Dropbox-API-Arg"] ? JSON.parse(init.headers["Dropbox-API-Arg"]) : JSON.parse(init.body);
    const res = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body), json: async () => body });
    if (url.endsWith("/get_metadata")) return files.has(arg.path) ? res(200, { size: files.get(arg.path).length }) : res(409, { error: { ".tag": "path", path: { ".tag": "not_found" } } });
    if (url.endsWith("/upload")) { calls.upload++; if (files.has(arg.path)) return res(409, { error: { ".tag": "path", reason: { ".tag": "conflict" } } }); files.set(arg.path, Buffer.from(init.body)); return res(200, { path_display: arg.path, size: init.body.length }); }
    if (url.endsWith("/download")) { const b = files.get(arg.path); return b ? { ok: true, status: 200, arrayBuffer: async () => b } : res(409, {}); }
    throw new Error("unexpected " + url);
  };
  return { files, calls, fetchImpl };
}

async function fixture({ enabled = true, incomplete = false } = {}) {
  const workDir = await mkdtemp(join(tmpdir(), "wpr-")), dir = join(workDir, "weekly-performance-report");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "config.json"), JSON.stringify({ enabled, startWeek: "2026-12-07", filePrefix: "TEST_주간성과보고서", dropboxDir: "/2_TEST" }));
  const dbx = fakeDropbox(), collects = [];
  let clock = new Date("2026-12-13T09:05:00Z");
  const f = fetchers({ weekSince: range.since });
  const make = () => createWeeklyPerformanceScheduler({ workDir, env: {}, fetchers: f, fetchImpl: dbx.fetchImpl, now: () => clock, getToken: async () => "t", log: { log() {}, error() {} },
    collect: async (a) => { collects.push(a.now.toISOString()); const d = await collectPerformance(a); return incomplete ? d : { ...d, complete: true }; } });
  return { workDir, dbx, collects, make, setClock: (iso) => { clock = new Date(iso); }, target: "/2_TEST/" + performanceFileName(range, "TEST_주간성과보고서") };
}

test("pdf scheduler: off by default; uploads once, verifies, survives restart; never overwrites; own state dir", async () => {
  const off = await fixture({ enabled: false });
  try { assert.equal((await off.make()()).skipped, "disabled"); } finally { await rm(off.workDir, { recursive: true }); }
  const f = await fixture();
  try {
    assert.equal(f.target, "/2_TEST/TEST_주간성과보고서_1207-1213.pdf");
    const r = await f.make()();
    assert.equal(r.state, "UPLOADED"); assert.equal(f.dbx.calls.upload, 1);
    const local = await readFile(join(f.workDir, "weekly-performance-report", "runs", "2026-12-07", "TEST_주간성과보고서_1207-1213.pdf"));
    assert.deepEqual(local, f.dbx.files.get(f.target));
    f.setClock("2026-12-13T09:30:00Z");
    assert.equal((await f.make()()).state, "UPLOADED"); assert.equal(f.collects.length, 1); assert.equal(f.dbx.calls.upload, 1);
    await assert.rejects(readFile(join(f.workDir, "weekly-work-report", "config.json")));
  } finally { await rm(f.workDir, { recursive: true }); }
  const g = await fixture();
  try {
    g.dbx.files.set(g.target, Buffer.from("someone else's file"));
    assert.equal((await g.make()()).state, "SKIPPED_EXISTS"); assert.equal(g.dbx.calls.upload, 0); assert.equal(g.collects.length, 0);
    assert.equal(g.dbx.files.get(g.target).toString(), "someone else's file");
  } finally { await rm(g.workDir, { recursive: true }); }
});

test("pdf scheduler: incomplete data is collected again every 30 minutes, then reported with gaps from Monday 11:30", async () => {
  const f = await fixture({ incomplete: true });
  try {
    let r = await f.make()();
    assert.equal(r.state, "PENDING"); assert.match(r.attempts[0].error, /^data_incomplete meta:/);
    assert.equal(r.nextAttemptAt, "2026-12-13T09:35:00.000Z");
    f.setClock("2026-12-13T09:20:00Z"); await f.make()(); assert.equal(f.collects.length, 1); // waits
    f.setClock("2026-12-14T02:30:00Z"); // Monday 11:30 KST
    r = await f.make()();
    assert.equal(r.state, "UPLOADED"); assert.equal(r.complete, false); assert.equal(r.sources.meta.status, "PARTIAL");
    assert.equal(f.collects.length, 2); assert.equal(f.dbx.calls.upload, 1);
  } finally { await rm(f.workDir, { recursive: true }); }
});
