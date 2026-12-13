import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { weekRange, collectWeek, mergeCandidates } from "../scripts/weekly-work-collectors.mjs";
import { buildDraft, fillTemplate, validateReport } from "../scripts/weekly-work-report.mjs";

test("collectors: Asia/Seoul Monday-Sunday week", () => {
  assert.deepEqual(weekRange("2026-12-13"), { since: "2026-12-07", until: "2026-12-13", next: { since: "2026-12-14", until: "2026-12-20" } });
  assert.equal(weekRange("2026-12-07").since, "2026-12-07");
});

test("collectors: automation is kept out of user work, duplicates merge with all evidence, failed sources become issues", () => {
  const range = weekRange("2026-12-13");
  const snapshot = {
    range,
    calendar: { status: "ok", calendars: [{ id: "cal-id-1234567890", events: [
      { id: "e1", start: "2026-12-09", end: "2026-12-10", allDay: true, summary: "[완료] 쿠폰 성과분석 시스템 PR 병합" },
      { id: "e2", start: "2026-12-16", end: "2026-12-17", allDay: true, summary: "주간 보고 자동화 배포" }] }] },
    github: { status: "ok", pulls: [{ number: 126, title: "feat: 쿠폰 성과분석 시스템 PR", state: "closed", createdAt: "2026-12-08T01:00:00Z", mergedAt: "2026-12-09T03:00:00Z" }] },
    newArrivals: { status: "ok", requests: [], superseded: [], history: [{ folder: "NEW-ARRIVALS-20261210", at: "2026-12-10T11:10:00Z", state: "SLOT_MISSED" }] },
    tags: { status: "ok", records: [] },
    popup: { status: "failed", error: "dropbox_list_folder_401" },
    session: { status: "ok", sessions: [] }, seeding: { status: "ok", doc: null }, reports: { status: "ok", files: [] }, workLog: { status: "skipped", reason: "work_log_missing" }
  };
  const c = collectWeek(snapshot);
  assert.equal(c.work.length, 1);
  assert.deepEqual(c.work[0].sources.sort(), ["calendar", "github"]);
  assert.deepEqual(c.work[0].evidence.map(e => e.kind).sort(), ["calendar_event", "pr"]);
  assert.equal(c.work[0].status, "DONE");
  assert.equal(c.automation.length, 1); assert.equal(c.automation[0].status, "BLOCKED");
  assert.equal(c.plans.length, 1);
  assert.ok(c.issues.some(i => i.text.includes("SLOT_MISSED")));
  assert.ok(c.issues.some(i => i.text.startsWith("popup 수집 실패")));
  assert.equal(c.counts.duplicatesRemoved, 1);
});

test("collectors: a past calendar event without a status prefix is not marked done", () => {
  const c = collectWeek({ range: weekRange("2026-12-13"), calendar: { status: "ok", calendars: [{ id: "c", events: [{ id: "x", start: "2026-12-08", end: "2026-12-09", allDay: true, summary: "브랜드 미팅" }] }] } });
  assert.equal(c.work[0].status, "NEEDS_CHECK");
  assert.equal(mergeCandidates([]).length, 0);
});

async function syntheticTemplate() {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet("MM.DD~MM.DD");
  [5, 15.1640625, 42, 10, 10, 22, 21].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  Object.assign(ws.getRow(1), { height: 30 }); ws.getCell("A1").value = "주간 업무 보고서";
  ws.getCell("A3").value = "파트"; ws.getCell("D3").value = "보고 기간"; ws.getCell("A4").value = "작성자"; ws.getCell("D4").value = "작성일";
  ws.getCell("A6").value = "이번 주 요약 (한 줄)"; ws.getCell("A9").value = "No."; ws.getCell("G9").value = "대표 코멘트";
  for (let r = 10; r <= 17; r++) ws.getRow(r).height = 49;
  ws.getCell("A19").value = "2. 다음 주 할 일"; ws.getCell("A20").value = "No.";
  for (let r = 21; r <= 26; r++) ws.getRow(r).height = 44;
  ws.getCell("A28").value = "3. 특이사항"; ws.getCell("G28").value = "대표 코멘트";
  ws.getCell("A36").value = "제출: 매주 월요일 오후 1시까지";
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  // Same default-font check as production: put 맑은 고딕 11 as font 0.
  const JSZip = (await import("jszip")).default, zip = await JSZip.loadAsync(buf);
  zip.file("xl/styles.xml", (await zip.file("xl/styles.xml").async("string")).replace(/(<fonts[^>]*>)<font>.*?<\/font>/s, '$1<font><sz val="11"/><color theme="1"/><name val="맑은 고딕"/></font>'));
  return zip.generateAsync({ type: "nodebuffer" });
}

test("report: 10, 25 and 40 tasks fill, number 1..n, end at the footer and pass validation", async () => {
  const tpl = await syntheticTemplate(), range = weekRange("2026-12-13");
  for (const n of [0, 10, 25, 40]) {
    const work = Array.from({ length: n }, (_, i) => ({ date: "2026-12-08", category: "POPUP", title: `업무 ${i + 1}`, status: "DONE", evidence: [{ kind: "pr", ref: `#${i}` }], durationMinutes: null }));
    const draft = buildDraft({ range, work, plans: [], automation: [], issues: [], sources: { calendar: { status: "ok" } } }, { writtenOn: "2026-12-13", filePrefix: "TEST_주간업무보고서" });
    const out = await fillTemplate(tpl, draft);
    const v = await validateReport(out.buffer, draft, tpl);
    assert.deepEqual(v.problems, [], `n=${n}`);
    assert.equal(draft.sheetName, "12.07~12.13"); assert.equal(draft.fileName, "TEST_주간업무보고서_1207-1213.xlsx");
    if (n === 0) assert.match(draft.notes[0], /확인된 특이사항 없음/);
    for (const b of out.breaks) assert.ok(!out.sectionRows.heads.includes(b), "no page ends on a section title");
  }
});

// ---------------------------------------------------------------- scheduler
import { mkdtemp, rm, mkdir, writeFile as writeFileFs, readFile as readFileFs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createWeeklyWorkReportScheduler, dueWeek } from "../scripts/weekly-work-scheduler.mjs";

function fakeDropbox({ failUploads = 0 } = {}) {
  const files = new Map(), calls = { upload: 0 };
  const fetchImpl = async (url, init) => {
    const arg = init.headers["Dropbox-API-Arg"] ? JSON.parse(init.headers["Dropbox-API-Arg"]) : JSON.parse(init.body);
    const res = (status, body, raw) => ({ ok: status < 300, status, text: async () => (raw ? "" : JSON.stringify(body)), json: async () => body, arrayBuffer: async () => raw });
    if (url.endsWith("/get_metadata")) return files.has(arg.path) ? res(200, { size: files.get(arg.path).length }) : res(409, { error: { ".tag": "path", path: { ".tag": "not_found" } } });
    if (url.endsWith("/upload")) {
      calls.upload++;
      if (failUploads-- > 0) return res(500, { error: "temporary" });
      if (files.has(arg.path)) return res(409, { error: { ".tag": "path", reason: { ".tag": "conflict" } } });
      files.set(arg.path, Buffer.from(init.body));
      return res(200, { path_display: arg.path, size: init.body.length, name: arg.path.split("/").at(-1) });
    }
    if (url.endsWith("/download")) { const b = files.get(arg.path); return b ? { ok: true, status: 200, arrayBuffer: async () => b } : res(409, {}); }
    throw new Error("unexpected " + url);
  };
  return { files, calls, fetchImpl };
}

async function schedulerFixture({ enabled = true, templateSha = null, failUploads = 0, startWeek } = {}) {
  const workDir = await mkdtemp(join(tmpdir(), "wwr-")), dir = join(workDir, "weekly-work-report");
  await mkdir(dir, { recursive: true });
  const template = await syntheticTemplate();
  await writeFileFs(join(dir, "template.xlsx"), template);
  await writeFileFs(join(dir, "config.json"), JSON.stringify({ enabled, filePrefix: "TEST_주간업무보고서", dropboxDir: "/2_TEST", calendarIds: [], startWeek,
    templateSha256: templateSha ?? createHash("sha256").update(template).digest("hex") }));
  const dbx = fakeDropbox({ failUploads });
  let clock = new Date("2026-12-13T09:05:00Z"); // Sunday 18:05 KST
  const gathers = [];
  const make = () => createWeeklyWorkReportScheduler({ workDir, env: {}, fetchImpl: dbx.fetchImpl, now: () => clock, getToken: async () => "t",
    log: { log() {}, error() {} },
    gather: async ({ range }) => { gathers.push(range.since); return { range, github: { status: "ok", pulls: [{ number: 1, title: "feat: 쿠폰", state: "closed", createdAt: "2026-12-08T00:00:00Z", mergedAt: "2026-12-08T01:00:00Z" }] } }; } });
  return { workDir, dbx, gathers, make, setClock: (iso) => { clock = new Date(iso); }, target: "/2_TEST/TEST_주간업무보고서_1207-1213.xlsx" };
}

test("scheduler: due only Sunday 18:00 KST onwards and Monday before 12:00 KST", () => {
  assert.equal(dueWeek(new Date("2026-12-13T08:59:00Z")), null);           // Sun 17:59
  assert.equal(dueWeek(new Date("2026-12-13T09:00:00Z")).since, "2026-12-07"); // Sun 18:00
  assert.equal(dueWeek(new Date("2026-12-14T02:59:00Z")).since, "2026-12-07"); // Mon 11:59
  assert.equal(dueWeek(new Date("2026-12-14T03:00:00Z")), null);           // Mon 12:00
});

test("scheduler: off by default, generates once, verifies by hash, survives restart without a second upload", async () => {
  const off = await schedulerFixture({ enabled: false });
  try { assert.equal((await off.make()()).skipped, "disabled"); assert.equal(off.dbx.calls.upload, 0); } finally { await rm(off.workDir, { recursive: true }); }
  const early = await schedulerFixture({ startWeek: "2026-12-14" });
  try { assert.equal((await early.make()()).skipped, "before_start_week"); assert.equal(early.dbx.calls.upload, 0); } finally { await rm(early.workDir, { recursive: true }); }
  const f = await schedulerFixture();
  try {
    const r = await f.make()();
    assert.equal(r.state, "UPLOADED");
    const local = await readFileFs(join(f.workDir, "weekly-work-report", "runs", "2026-12-07", r.fileName));
    assert.ok(f.dbx.files.get(f.target).equals(local), "Dropbox bytes equal the preserved local file");
    await f.make()(); f.setClock("2026-12-14T01:00:00Z"); await f.make()();   // restart, Monday retry window
    assert.equal(f.dbx.calls.upload, 1); assert.equal(f.gathers.length, 1);
  } finally { await rm(f.workDir, { recursive: true }); }
});

test("scheduler: an existing same-period file is never overwritten", async () => {
  const f = await schedulerFixture();
  try {
    f.dbx.files.set(f.target, Buffer.from("user edited"));
    const r = await f.make()();
    assert.equal(r.state, "SKIPPED_EXISTS"); assert.equal(f.dbx.calls.upload, 0);
    assert.equal(f.dbx.files.get(f.target).toString(), "user edited");
  } finally { await rm(f.workDir, { recursive: true }); }
});

test("scheduler: failed upload retries with the same bytes until Monday 12:00, then stops", async () => {
  const f = await schedulerFixture({ failUploads: 99 });
  try {
    const run = f.make();
    let r = await run();
    assert.equal(r.state, "GENERATED"); assert.equal(r.attempts.length, 1);
    await run(); assert.equal(f.dbx.calls.upload, 1, "no retry before 10 minutes");
    f.setClock("2026-12-13T09:20:00Z"); r = await run();
    assert.equal(f.dbx.calls.upload, 2); assert.equal(f.gathers.length, 1, "retry reuses the generated file");
    f.setClock("2026-12-14T02:55:00Z"); r = await run();
    assert.equal(r.state, "FAILED_FINAL");
    f.setClock("2026-12-14T02:58:00Z"); await run(); assert.equal(f.dbx.calls.upload, 3);
  } finally { await rm(f.workDir, { recursive: true }); }
  const g = await schedulerFixture({ failUploads: 1 });
  try {
    await g.make()(); g.setClock("2026-12-13T09:16:00Z");
    assert.equal((await g.make()()).state, "UPLOADED");
  } finally { await rm(g.workDir, { recursive: true }); }
});

test("scheduler: a changed template blocks generation and upload", async () => {
  const f = await schedulerFixture({ templateSha: "0".repeat(64) });
  try {
    const r = await f.make()();
    assert.match(r.attempts[0].error, /template_sha256_mismatch/); assert.equal(f.dbx.calls.upload, 0); assert.equal(f.gathers.length, 0);
  } finally { await rm(f.workDir, { recursive: true }); }
});

test("scheduler: a lock left by a crashed run blocks at most 30 minutes", async () => {
  const { utimes } = await import("node:fs/promises");
  const f = await schedulerFixture();
  try {
    const lock = join(f.workDir, "weekly-work-report", ".lock");
    await mkdir(lock);
    assert.equal((await f.make()()).skipped, "locked", "a fresh lock (run in progress) is respected");
    const old = new Date(Date.now() - 31 * 60 * 1000);
    await utimes(lock, old, old);
    assert.equal((await f.make()()).state, "UPLOADED", "a stale lock is taken over after a restart");
    assert.equal(f.dbx.calls.upload, 1);
  } finally { await rm(f.workDir, { recursive: true }); }
});

test("scheduler: installed on Sunday evening after 18:00 with startWeek = this week, the first run generates this week at once", async () => {
  const f = await schedulerFixture({ startWeek: "2026-12-07" });
  try {
    f.setClock("2026-12-13T12:30:00Z"); // Sunday 21:30 KST, right after install
    const r = await f.make()();
    assert.equal(r.state, "UPLOADED"); assert.equal(r.fileName, "TEST_주간업무보고서_1207-1213.xlsx");
    assert.ok(f.dbx.files.has(f.target));
    f.setClock("2026-12-20T09:00:00Z"); // next Sunday 18:00 KST: the following week
    const next = await f.make()();
    assert.equal(next.fileName, "TEST_주간업무보고서_1214-1220.xlsx"); assert.equal(f.dbx.calls.upload, 2);
  } finally { await rm(f.workDir, { recursive: true }); }
});
