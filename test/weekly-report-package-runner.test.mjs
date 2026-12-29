// WEEKLY REPORT PACKAGE runner (STEP 02-D). Synthetic numbers only; staging goes to a temp folder; nothing is uploaded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import ExcelJS from "exceljs";
import { runWeeklyPackage, extractBriefMetrics, shareFetches, packageSlots, welcomeFromAggregate, checkPurposes, runSnapshot, runBuild, scrubForSnapshot, scrubString, replayFetches } from "../scripts/weekly-report-package-runner.mjs";
import { collectPerformance } from "../scripts/weekly-performance-report.mjs";
import { packagePlan } from "../scripts/weekly-report-package.mjs";
import { generateWeeklyInstagramReport } from "../scripts/instagram-weekly-report.mjs";
import { generateWeeklyNaverAdsReport } from "../scripts/naver-ads-weekly-report.mjs";
import { generateWeeklyMetaAdsReport } from "../scripts/meta-ads-weekly-report.mjs";
import { EXECUTIVE_KPIS, metricStatus } from "../scripts/weekly-performance-brief.mjs";
import { fetchers as fixtureFetchers } from "./fixtures/weekly-performance-fixture.mjs";

const RANGE = { since: "2026-12-07", until: "2026-12-13" };
const CONFIG = { rootDir: "/TEST ROOT", workPrefix: "WORK", performancePrefix: "PERF" };
const PURPOSES = [{ match: "신상품", purpose: "sales", kind: "always_on" }, { match: "MEANTIME", purpose: "sales", kind: "always_on" },
  { match: "GARAGE", purpose: "garage", kind: "one_time" }, { match: "브랜드 인지", purpose: "awareness", kind: "always_on" }];
const now = () => new Date("2026-12-14T03:00:00Z");
const stage = () => mkdtemp(join(tmpdir(), "pkg-runner-"));
const sha = (b) => createHash("sha256").update(b).digest("hex");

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
  const JSZip = (await import("jszip")).default, zip = await JSZip.loadAsync(buf);
  zip.file("xl/styles.xml", (await zip.file("xl/styles.xml").async("string")).replace(/(<fonts[^>]*>)<font>.*?<\/font>/s, '$1<font><sz val="11"/><color theme="1"/><name val="맑은 고딕"/></font>'));
  return zip.generateAsync({ type: "nodebuffer" });
}
async function work() {
  const template = await syntheticTemplate();
  return { template, templateSha256: sha(template), filePrefix: "WORK", snapshot: async (range) => ({ range: { ...range, next: { since: "2026-12-14", until: "2026-12-20" } },
    calendar: { status: "ok", calendars: [{ id: "c", events: [{ id: "e1", start: "2026-12-09", end: "2026-12-10", allDay: true, summary: "[완료] 프로모션 기획" }] }] },
    github: { status: "ok", pulls: [] }, newArrivals: { status: "ok", requests: [], superseded: [], history: [] }, tags: { status: "ok", records: [] },
    popup: { status: "ok", projects: [] }, session: { status: "ok", sessions: [] }, seeding: { status: "ok", doc: null }, reports: { status: "ok", files: [] },
    workLog: { status: "skipped", reason: "work_log_missing" } }) };
}
const block = (metric, tone = "blue") => ({ tag: "광고", tone, sentence: "판매 광고는 클릭이 늘었다.", evidence: [{ label: "클릭", metric }, { label: "광고비", metric: "metaSpendChange" }],
  action: "구매 과정을 점검한다.", doneWhen: "점검 결과 기록" });
const analysis = () => ({ weekLabel: "WEEK 50", stage: "TEST", sourceLine: "테스트 조회", metrics: {},
  pages: [
    { headline: "요약 {metaSpendChange}.", notes: [], kpis: EXECUTIVE_KPIS.map((metric) => ({ metric, label: metric, sub: "전주 대비 {metaSpendChange}" })), blocks: [block("salesClicksChange")] },
    { headline: "콘텐츠.", notes: [], blocks: [block("igReachChange", "red")] },
    { headline: "광고.", notes: [], blocks: [block("salesClicksChange"), block("naverClicksChange", "green")] },
    { headline: "CRM.", notes: [], blocks: [block("welcomeFirstPurchaseRate")] },
    { headline: "다음 주.", notes: [], checks: [{ item: "지난주 계획", status: "미확인", detail: "승인 계획 없음" }], plans: [{ area: "광고", tone: "navy", items: [{ action: "점검", doneWhen: "결과 기록" }] }] }
  ] });
// What a reviewer does: run once, read 02-metrics (the stale error carries them), write the judgments against those values.
async function reviewed(fetchers, crm) {
  const err = await packageSlots({ fetchers: shareFetches(fetchers), work: {}, analysis: analysis(), campaignPurposes: PURPOSES, crm, now })["02"](RANGE).catch((e) => e);
  assert.match(err.message, /analysis_stale/);
  return { ...analysis(), reviewedMetrics: Object.fromEntries(Object.keys(err.metrics).map((k) => [k, { value: err.metrics[k].value, status: metricStatus(err.metrics, k) }])) };
}

test("metrics: extracted from the existing collectors with source, period and status; sign-ups never fall back to WELCOME", async () => {
  const f = shareFetches(fixtureFetchers({ weekSince: RANGE.since }));
  const perf = await collectPerformance({ range: RANGE, fetchers: f, now: now() });
  const crm = { welcome: { status: "COMPLETE", issued: 8, firstPurchases: 2 } };
  const M = await extractBriefMetrics({ perf, fetchers: f, campaignPurposes: PURPOSES, crm });
  assert.equal(M.signups.value, null); assert.match(M.signups.note, /WELCOME 발급 수로 대체하지 않음/);
  assert.equal(M.welcomeIssued.value, 8);
  assert.equal(M.welcomeFirstPurchaseRate.status, "small_sample"); // 8 < 10
  assert.equal(M.onlinePayment.value, null); // fixture Cafe24 orders unavailable -> 미확인, never Meta-attributed revenue
  assert.equal(M.metaSpend.period, "2026-12-07~2026-12-13"); assert.equal(M.metaSpendPrev.period, "2026-11-30~2026-12-06");
  assert.equal(M.metaSpend.queriedAt, now().toISOString());
  // garage campaign ran only this week -> new spend, not part of a same-campaign comparison.
  assert.equal(M.metaStartObservedSpend.value, 54000); assert.equal(M.garageSpend.value, 0); assert.equal(M.metaStopObservedSpend.value, -0);
  // spend in one week only is an observation, never a confirmed start/end; change history (budget) stays 미확인.
  assert.match(M.metaStartObservedSpend.note, /신규 집행 관측.*시작 확정 아님/); assert.match(M.metaStopObservedSpend.note, /집행 중단 관측.*종료 확정 아님/);
  assert.equal(M.metaCampaignChangeHistory.value, null); assert.equal(metricStatus(M, "metaCampaignChangeHistory"), "missing");
  assert.equal(M.metaEndedSpend, undefined); assert.equal(M.metaNewSpend, undefined);
  assert.equal(M.salesSpend.value, 182000 + 96000); assert.equal(M.salesSpendPrev.value, 160000 + 120000);
  assert.equal(M.salesSpendChange.value, -0.7);
  assert.equal(M.salesPurchases.status, "provisional"); assert.equal(metricStatus(M, "salesRevenueChange"), "provisional");
  assert.equal(M.metaUnclassifiedCampaigns.value, 0);
  assert.equal(M.igReach.value, 41000); assert.equal(M.igReachChange.value, 12.3);
  assert.equal(M.netFollowers.value, 132);
  assert.equal(M.naverConv.status, "provisional");
  // An unmatched campaign makes purpose metrics partial instead of silently dropping it.
  const M2 = await extractBriefMetrics({ perf, fetchers: f, campaignPurposes: PURPOSES.slice(0, 2), crm });
  assert.equal(M2.metaUnclassifiedCampaigns.value, 3); assert.equal(M2.salesSpend.status, "partial");
  // No CRM input -> WELCOME KPI 미확인.
  assert.equal((await extractBriefMetrics({ perf, fetchers: f })).welcomeFirstPurchaseRate.value, null);
});

test("shared fetches: one call per distinct request, each caller gets its own copy", async () => {
  let calls = 0;
  const f = shareFetches({ meta: { fetchByLevel: async () => (calls++, { rows: [1] }) } });
  const [a, b] = await Promise.all([f.meta.fetchByLevel("x", "y", "campaign"), f.meta.fetchByLevel("x", "y", "campaign")]);
  a.rows.push(2);
  assert.equal(calls, 1); assert.deepEqual(b.rows, [1]);
  await f.meta.fetchByLevel("x", "y", "ad"); assert.equal(calls, 2);
});

test("package: real 01/02/03/05 generators, 04 fails on missing Cafe24 data -> INCOMPLETE, partial files kept in stage, not uploadable", async () => {
  const dir = await stage();
  const crm = { welcome: { status: "COMPLETE", issued: 20, firstPurchases: 5 } };
  const r = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], fetchers: fixtureFetchers({ weekSince: RANGE.since }), work: await work(),
    analysis: await reviewed(fixtureFetchers({ weekSince: RANGE.since }), crm), campaignPurposes: PURPOSES, crm, stageDir: dir, now });
  const by = Object.fromEntries(r.slots.map((s) => [s.slot, s]));
  for (const s of ["01", "02", "03", "05"]) assert.equal(by[s].ok, true, `${s}: ${by[s].error}`);
  assert.equal(by["04"].ok, false); assert.match(by["04"].error, /generator_failed/);
  assert.equal(r.state, "INCOMPLETE"); assert.equal(r.uploadable, false); assert.equal(r.uploaded, false);
  // File names and periods follow the 02-A plan.
  const plan = packagePlan(RANGE, CONFIG);
  assert.deepEqual(r.slots.map((s) => s.name), plan.files.map((f) => f.name));
  assert.ok(r.slots.every((s) => s.since === RANGE.since && s.until === RANGE.until));
  assert.equal(by["02"].pages, 5);
  const files = await readdir(r.runDir);
  assert.deepEqual(files.sort(), [plan.files[0].name, plan.files[1].name, plan.files[2].name, plan.files[4].name, "02-metrics.json", "manifest.json"].sort());
  assert.equal(sha(await readFile(join(r.runDir, by["03"].name))), by["03"].sha256);
  const manifest = JSON.parse(await readFile(join(r.runDir, "manifest.json"), "utf8"));
  assert.equal(manifest.uploadable, false);
  // 03/05 keep every sheet of the existing generators (same functions, Monday-Sunday period).
  const sheetsOf = async (gen) => { let wb; await gen((w) => { wb = w; return {}; }); return wb.worksheets.map((w) => w.name); };
  const fx = fixtureFetchers({ weekSince: RANGE.since });
  assert.deepEqual(by["03"].sheets, await sheetsOf((saveReport) => generateWeeklyInstagramReport({ period: RANGE, requireCompleteData: true, fetchRange: fx.instagram, saveReport })));
  assert.deepEqual(by["05"].sheets, await sheetsOf((saveReport) => generateWeeklyNaverAdsReport({ period: RANGE, requireCompleteData: true, fetchPerformance: fx.naver, saveReport })));
});

// Synthetic Cafe24 sources in the shape the Meta generator reads (requireCompleteData): one paid order per week,
// inflow tracking queries complete, Analytics acquisition rows for the same orders.
const CODES = ["meta_meantime_look", "meta_ssage", "meta_adv_catalog", "meta_adv_image", "meta_adv_video"];
const order = (id, date, amount) => ({ order_id: id, order_date: `${date}T12:00:00+09:00`, payment_date: `${date}T12:00:00+09:00`, paid: "T", canceled: "F",
  actual_order_amount: { payment_amount: `${amount}.00` }, items: [{ order_item_code: `${id}-01`, product_name: "Test jeans", product_price: `${amount}.00`, quantity: 1, order_status: "N30", status_code: "N1" }] });
const WEEK_ORDERS = { "2026-12-07": [order("20261209-0000001", "2026-12-09", 198000)], "2026-11-30": [order("20261202-0000001", "2026-12-02", 107000)] };
function completeFetchers(extra = {}) {
  const f = fixtureFetchers({ weekSince: RANGE.since });
  f.meta.fetchActualOrders = async (since) => ({ coverage: { completeness: "COMPLETE" }, source: "cafe24_inflow_queries", orders: [],
    trackingQueries: CODES.map((code) => ({ code, ok: true, complete: true, count: 0 })), analyticsOrders: WEEK_ORDERS[since] ?? [], analyticsOrdersComplete: true });
  f.meta.fetchActualAnalytics = async (since) => ({ coverage: { completeness: "COMPLETE" }, ok: true, data: { orderdetails: (WEEK_ORDERS[since] ?? []).map((o) => ({
    order_id: o.order_id, order_date: o.order_date.slice(0, 10), ad: "ig", medium: "paid", campaign: "", content: "ad1", keyword: "", order_amount: Number(o.actual_order_amount.payment_amount) })) } });
  return Object.assign(f, extra);
}

test("package: real generators 01-05 with synthetic sources -> COMPLETE, five files, periods, names, sheets, sha256, Meta ledger untouched", async () => {
  const dir = await stage(), issued = await stage();
  const crm = { welcome: { status: "COMPLETE", issued: 20, firstPurchases: 5 } };
  const r = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], fetchers: completeFetchers({ metaIssuedDir: issued }), work: await work(),
    analysis: await reviewed(completeFetchers(), crm), campaignPurposes: PURPOSES, crm, stageDir: dir, now });
  const by = Object.fromEntries(r.slots.map((s) => [s.slot, s]));
  for (const s of ["01", "02", "03", "04", "05"]) assert.equal(by[s].ok, true, `${s}: ${by[s].error}`);
  assert.equal(r.state, "COMPLETE"); assert.equal(r.uploadable, true); assert.equal(r.uploaded, false);
  const plan = packagePlan(RANGE, CONFIG);
  assert.deepEqual(r.slots.map((s) => s.name), plan.files.map((f) => f.name));
  assert.ok(r.slots.every((s) => s.since === RANGE.since && s.until === RANGE.until && /^[a-f0-9]{64}$/.test(s.sha256)));
  for (const s of r.slots) assert.equal(sha(await readFile(join(r.runDir, s.name))), s.sha256);
  assert.equal(by["02"].pages, 5);
  assert.deepEqual(Object.keys(by["02"].sources), ["meta", "naver", "instagram"]);
  assert.ok(by["04"].review); // recorded (PASS / UNKNOWN); FAIL blocks
  // 04 keeps every sheet of the existing Meta generator in its scheduled form (onePage, complete data).
  let wb; await generateWeeklyMetaAdsReport({ ...completeFetchers().meta, period: RANGE, onePage: true, requireCompleteData: true, publicationMode: "draft", outputDir: issued, now,
    saveReport: (w) => { wb = w; return {}; } });
  assert.deepEqual(by["04"].sheets, wb.worksheets.map((w) => w.name));
  assert.ok(by["04"].sheets.includes("ACTUAL_PRODUCTS_SOLD"));
  assert.deepEqual(await readdir(issued), []); // draft mode: the issued ledger is never written
  assert.equal(JSON.parse(await readFile(join(r.runDir, "manifest.json"), "utf8")).state, "COMPLETE");
  // One more failing slot and the same run is INCOMPLETE.
  const down = () => completeFetchers({ naver: async () => ({ ok: false, error: "down" }) });
  const r2 = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], fetchers: down(), work: await work(),
    analysis: await reviewed(down(), undefined), campaignPurposes: PURPOSES, stageDir: await stage(), now });
  assert.equal(r2.state, "INCOMPLETE"); assert.equal(r2.uploadable, false);
  assert.deepEqual(r2.slots.filter((s) => !s.ok).map((s) => s.slot), ["05"]);
});

test("WELCOME aggregate maps to crm input; purpose config is checked before staging", async () => {
  const agg = { from: "a", to: "b", cohort: { welcomeIssuedMembers: 12, couponUsers: 4, couponUsageUndecided: 0, firstPurchaseAmountConfirmedSubtotal: 300000,
    firstPurchaseRateToDate: { firstPurchaseMembers: 3, members: 12, status: "PARTIAL" } } };
  assert.deepEqual(welcomeFromAggregate(agg), { status: "PARTIAL", issued: 12, firstPurchases: 3, couponUsers: 4, firstPurchaseAmount: 300000, from: "a", to: "b" });
  assert.equal(welcomeFromAggregate({ ...agg, cohort: { ...agg.cohort, couponUsageUndecided: 1 } }).couponUsers, null);
  assert.equal(welcomeFromAggregate(null), null);
  for (const bad of [[{ match: "", purpose: "sales", kind: "always_on" }], [{ match: "X", purpose: "Sales!", kind: "always_on" }], [{ match: "X", purpose: "sales", kind: "weekly" }], {}])
    assert.throws(() => checkPurposes(bad));
  const dir = await stage();
  await assert.rejects(runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], slots: {}, campaignPurposes: [{ match: "X", purpose: "sales", kind: "x" }], stageDir: dir, now }), /kind/);
  assert.deepEqual(await readdir(dir), []);
});

test("package: missing analysis input fails 02 (judgments are never generated)", async () => {
  const slots = packageSlots({ fetchers: shareFetches(fixtureFetchers({ weekSince: RANGE.since })), work: await work(), analysis: null, campaignPurposes: PURPOSES, now });
  await assert.rejects(slots["02"](RANGE), /analysis_input_missing/);
  const a = analysis(); a.metrics = { metaSpend: { value: 1, unit: "원", source: "x" } };
  await assert.rejects(packageSlots({ fetchers: shareFetches(fixtureFetchers({ weekSince: RANGE.since })), work: await work(), analysis: a, now })["02"](RANGE), /analysis_overrides_extracted_metric metaSpend/);
  const b = analysis(); b.metrics = { postReach: { value: 1, unit: "명" } };
  await assert.rejects(packageSlots({ fetchers: shareFetches(fixtureFetchers({ weekSince: RANGE.since })), work: await work(), analysis: b, now })["02"](RANGE), /analysis_metric_without_source postReach/);
});

test("analysis contract: manual metrics need period, queriedAt, status; no fixed value derived from extracted metrics; stale judgments fail 02", async () => {
  const crm = { welcome: { status: "COMPLETE", issued: 20, firstPurchases: 5 } };
  const fx = () => fixtureFetchers({ weekSince: RANGE.since });
  const run = (a) => packageSlots({ fetchers: shareFetches(fx()), work: {}, analysis: a, campaignPurposes: PURPOSES, crm, now })["02"](RANGE);
  const good = { value: 237, unit: "명", source: "Instagram 앱 인사이트", period: "2026-12-07~2026-12-13", queriedAt: "2026-12-14T01:00:00Z", status: "ok" };
  const base = await reviewed(fx(), crm);
  const ok = { ...base, metrics: { follows: good } };
  assert.equal((await run(ok)).pages, 5); // complete contract + reviewed values -> renders
  const bad = (m) => run({ ...base, metrics: { follows: m } });
  await assert.rejects(bad({ ...good, from: ["metaSpend", "metaSpendPrev"], value: 999 }), /analysis_metric_derived_from_extracted follows \(metaSpend,metaSpendPrev\)/);
  await assert.rejects(bad({ ...good, queriedAt: undefined }), /analysis_metric_without_queried_at follows/);
  await assert.rejects(bad({ ...good, status: undefined }), /analysis_metric_without_status follows/);
  await assert.rejects(bad({ ...good, period: undefined }), /analysis_metric_period follows/);
  await assert.rejects(bad({ ...good, period: "2026-11-01~2026-11-07" }), /analysis_metric_period follows/); // outside the two compared weeks
  // "팝업 광고 종료로 ..." as a fact without a campaign status source fails; an observation or a hypothesis passes.
  const claim = structuredClone(base); claim.pages[2].blocks[0].sentence = "팝업 광고 종료로 광고비가 줄었다."; claim.pages[2].blocks[0].evidence[0].label = "팝업 광고 종료";
  await assert.rejects(run(claim), /analysis_unverified_campaign_status 2/);
  const observed = structuredClone(base); observed.pages[2].blocks[0].sentence = "팝업 광고는 이번 주 집행 중단이 관측됐다. 광고 종료 영향은 가설로 둔다.";
  assert.equal((await run(observed)).pages, 5);
  const verified = structuredClone(claim); verified.campaignStatusEvidence = [{ campaign: "POPUP", status: "종료", source: "Meta 광고 관리자 캠페인 상태", queriedAt: "2026-12-14T01:00:00Z" }];
  assert.equal((await run(verified)).pages, 5);
  await assert.rejects(run({ ...claim, campaignStatusEvidence: [{ campaign: "POPUP", status: "종료" }] }), /analysis_campaign_status_evidence_incomplete/);
  // Judgments written against other numbers (or not reviewed at all) fail as stale; 02-metrics of the run is still kept.
  const changed = structuredClone(base); changed.reviewedMetrics.salesClicksChange.value = 99;
  await assert.rejects(run(changed), /analysis_stale salesClicksChange 99\/\S+ -> /);
  // same value, other status (e.g. was partial, now ok) is stale too
  const statusChanged = structuredClone(base), was = statusChanged.reviewedMetrics.igReachChange;
  was.status = was.status === "ok" ? "partial" : "ok";
  await assert.rejects(run(statusChanged), /analysis_stale igReachChange/);
  const dir = await stage();
  const r = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], fetchers: fx(), work: await work(), analysis: analysis(), campaignPurposes: PURPOSES, crm, stageDir: dir, now });
  const s02 = r.slots.find((s) => s.slot === "02");
  assert.equal(s02.ok, false); assert.match(s02.error, /analysis_stale .*unreviewed/);
  assert.ok(JSON.parse(await readFile(join(r.runDir, "02-metrics.json"), "utf8")).metaSpend); // reviewer input kept
  assert.equal(r.uploadable, false);
});

test("package: a run-level guard failure (blocked Cafe24 token refresh) fails the package whatever the slots say", async () => {
  const ok = async () => ({ buffer: Buffer.from("x") });
  const slots = { "01": ok, "02": ok, "03": ok, "04": ok, "05": ok };
  const r = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], slots, campaignPurposes: PURPOSES, stageDir: await stage(), now, guard: async () => "CAFE24_TOKEN_REFRESH_BLOCKED x1" });
  assert.equal(r.state, "FAILED"); assert.equal(r.uploadable, false); assert.match(r.failure, /CAFE24_TOKEN_REFRESH_BLOCKED/);
  const r2 = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], slots, campaignPurposes: PURPOSES, stageDir: await stage(), now, guard: async () => null });
  assert.equal(r2.state, "COMPLETE");
});

test("package: an existing slot, a duplicate week folder or a used stage folder stops before any fetch", async () => {
  const dir = await stage();
  let fetched = 0;
  const slots = Object.fromEntries(["01", "02", "03", "04", "05"].map((s) => [s, async () => { fetched++; throw new Error("x"); }]));
  const plan = packagePlan(RANGE, CONFIG);
  const exists = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [{ path: plan.folder, type: "folder" }, { path: `${plan.folder}/03. INSTAGRAM_old.xlsx`, type: "file" }], slots, stageDir: dir, now });
  assert.deepEqual([exists.state, exists.reason, exists.existing], ["BLOCKED", "SLOT_EXISTS", ["03"]]);
  const dup = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [{ path: "/TEST ROOT/2026/12월/WORK_1207-1213", type: "folder" }, { path: "/TEST ROOT/2026/12월/old_1207-1213", type: "folder" }], slots, stageDir: dir, now });
  assert.equal(dup.reason, "DUPLICATE_WEEK_FOLDER");
  assert.equal(fetched, 0);
  const first = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], slots, stageDir: dir, now });
  assert.equal(first.state, "INCOMPLETE");
  const again = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], slots, stageDir: dir, now });
  assert.equal(again.reason, "STAGE_EXISTS"); assert.equal(fetched, 5);
  await assert.rejects(runWeeklyPackage({ range: { since: "2026-12-08", until: "2026-12-14" }, config: CONFIG, entries: [], slots, stageDir: dir, now }), /Monday-Sunday/);
});

// ---------------------------------------------------------------------------------------------------------------------
// Two-phase run (STEP 02-E-B-3): SNAPSHOT records the sources once, BUILD makes 01-05 from the snapshot only.
const CRM = { welcome: { status: "COMPLETE", issued: 20, firstPurchases: 5 } };
// completeFetchers plus pay-date orders, so every 02 source is OK (SNAPSHOT_READY)
function readyFetchers(extra = {}) {
  const f = completeFetchers(extra), base = f.meta.fetchActualOrders;
  f.meta.fetchActualOrders = async (since, until, opts) => ({ ...(await base(since, until, opts)), paymentOrders: { ok: true, dateType: "pay_date", queriedAt: now().toISOString(),
    orders: WEEK_ORDERS[since] ?? [], coverage: { completeness: "COMPLETE", scope: { since, until } } } });
  return Object.assign(f, extra);
}
const snapshotOf = async (fetchers = readyFetchers(), extra = {}) => {
  const root = await stage(), dir = join(root, "snap");
  const r = await runSnapshot({ range: RANGE, config: CONFIG, entries: [], fetchers, work: await work(), campaignPurposes: PURPOSES, crm: CRM, snapshotDir: dir, now, ...extra });
  return { r, dir };
};
const reviewedFrom = async (dir, manifest) => {
  const m = JSON.parse(await readFile(join(dir, "02-metrics.json"), "utf8"));
  return { ...analysis(), snapshotId: manifest.snapshotId, version: "test-1",
    reviewedMetrics: Object.fromEntries(Object.keys(m).map((k) => [k, { value: m[k].value, status: metricStatus(m, k) }])) };
};
const cellsOf = async (buf) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
  return wb.worksheets.map((w) => [w.name, w.getSheetValues().map((row) => (row ?? []).map((c) => (c instanceof Date ? c.toISOString() : c && typeof c === "object" ? JSON.stringify(c) : c)))]); };
// PDF text and layout: the decompressed page content streams (drawing and text operators), font subset tags
// normalized. Creation date, document ID, xref offsets and embedded font files are left out (pdfkit varies them).
const pdfBody = (buf) => {
  const raw = buf.toString("latin1"), pages = [];
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let t; try { t = inflateSync(Buffer.from(m[1], "latin1")).toString("latin1"); } catch { continue; }
    if (/\bBT\b|\bre\b|\bTf\b/.test(t) && !/beginbfchar|beginbfrange/.test(t)) pages.push(t.replace(/\/[A-Z]{6}\+/g, "/SUBSET+"));
  }
  return JSON.stringify({ count: (raw.match(/\/Type \/Page\b/g) ?? []).length, pages });
};

test("snapshot: no judgments needed -> SNAPSHOT_READY with every source call, 02-metrics, fixed inputs; no report kept", async () => {
  const calls = { n: 0 }, live = readyFetchers();
  const counting = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "function" ? (...a) => { calls.n++; return v(...a); } : v && typeof v === "object" ? counting(v) : v]));
  const { r, dir } = await snapshotOf(counting(live));
  assert.equal(r.state, "SNAPSHOT_READY", JSON.stringify([r.failedCalls, r.slotProblems, r.misses, r.sources]));
  assert.equal(r.schema, 1); assert.match(r.snapshotId, /^[0-9a-f]{32}$/); assert.equal(r.since, RANGE.since); assert.equal(r.calls, calls.n);
  const files = (await readdir(dir)).sort();
  assert.deepEqual(files, ["02-metrics.json", "fetches.json", "inputs.json", "snapshot.json", "template.xlsx", "welcome.json", "work.json"]);
  for (const [n, f] of Object.entries(r.files)) assert.equal(sha(await readFile(join(dir, n))), f.sha256);
  assert.ok(!files.some((f) => /\.pdf$/.test(f))); // reports are not kept
  // same slot already in the official folder -> no snapshot at all
  const listing = [{ path: "/TEST ROOT/2026/12월/WORK_1207-1213", type: "folder" }, { path: `/TEST ROOT/2026/12월/WORK_1207-1213/${packagePlan(RANGE, CONFIG).files[1].name}`, type: "file" }];
  const root = await stage();
  const b = await runSnapshot({ range: RANGE, config: CONFIG, entries: listing, fetchers: completeFetchers(), work: await work(), campaignPurposes: PURPOSES, crm: CRM, snapshotDir: join(root, "s"), now });
  assert.equal(b.state, "BLOCKED"); assert.deepEqual(await readdir(root), []);
  // a failing source is SNAPSHOT_FAILED (not buildable); without WELCOME it is SNAPSHOT_PARTIAL
  const failed = await snapshotOf(readyFetchers({ naver: async () => { throw new Error("naver down"); } }));
  assert.equal(failed.r.state, "SNAPSHOT_FAILED"); assert.match(failed.r.failedCalls.join(), /naver: naver down/);
  const root2 = await stage();
  const p = await runSnapshot({ range: RANGE, config: CONFIG, entries: [], fetchers: readyFetchers(), work: await work(), campaignPurposes: PURPOSES, crm: null, snapshotDir: join(root2, "s"), now });
  assert.equal(p.state, "SNAPSHOT_PARTIAL");
});

test("build: real generators 01-05 from the snapshot only -> COMPLETE; same numbers, sheets and layout as a direct run; no source call", async () => {
  const { r: snap, dir } = await snapshotOf();
  const a = await reviewedFrom(dir, snap);
  const out = await stage();
  const b = await runBuild({ snapshotDir: dir, analysis: a, stageDir: join(out, "b1") });
  const by = Object.fromEntries(b.slots.map((x) => [x.slot, x]));
  assert.equal(b.state, "COMPLETE", JSON.stringify(b.slots.filter((x) => !x.ok))); assert.equal(b.uploadable, true);
  assert.equal(by["02"].pages, 5); assert.ok(by["04"].sheets.includes("ACTUAL_PRODUCTS_SOLD"));
  for (const x of b.slots) assert.equal(sha(await readFile(join(b.runDir, x.name))), x.sha256);
  assert.equal(b.build.snapshotId, snap.snapshotId); assert.equal(b.build.analysisVersion, "test-1");
  // runBuild takes no fetchers: it cannot reach a source. Its 02 metrics equal the snapshot's.
  assert.deepEqual(JSON.parse(await readFile(join(b.runDir, "02-metrics.json"), "utf8")), JSON.parse(await readFile(join(dir, "02-metrics.json"), "utf8")));
  // direct one-phase run on the same sources: identical cells (01, 03-05) and identical PDF apart from creation metadata
  const d = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], fetchers: readyFetchers(), work: await work(), analysis: { ...a }, campaignPurposes: PURPOSES, crm: CRM, stageDir: await stage(), now });
  assert.equal(d.state, "COMPLETE");
  for (const x of b.slots) {
    const [p, q] = [await readFile(join(b.runDir, x.name)), await readFile(join(d.runDir, x.name))];
    if (x.name.endsWith(".pdf")) { const body = JSON.parse(pdfBody(p)); assert.equal(body.count, 5); assert.ok(body.pages.length >= 5); assert.equal(pdfBody(p), pdfBody(q), x.name); }
    else assert.deepEqual(await cellsOf(p), await cellsOf(q), x.name);
  }
  // a second build of the same snapshot reproduces the same content; the used output folder is never written again
  const b2 = await runBuild({ snapshotDir: dir, analysis: a, stageDir: join(out, "b2") });
  for (const x of b2.slots) { const [p, q] = [await readFile(join(b.runDir, x.name)), await readFile(join(b2.runDir, x.name))];
    if (x.name.endsWith(".pdf")) assert.equal(pdfBody(p), pdfBody(q)); else assert.deepEqual(await cellsOf(p), await cellsOf(q)); }
  const again = await runBuild({ snapshotDir: dir, analysis: a, stageDir: join(out, "b1") });
  assert.equal(again.state, "BLOCKED"); assert.equal(again.reason, "STAGE_EXISTS");
});

test("build: sources that changed after the snapshot do not change the build", async () => {
  const { r: snap, dir } = await snapshotOf();
  const a = await reviewedFrom(dir, snap);
  // the live source now answers differently: a direct run sees it, the build does not
  const changed = readyFetchers({ naver: async (since, until) => { const v = await fixtureFetchers({ weekSince: RANGE.since }).naver(since, until);
    return since !== RANGE.since ? v : JSON.parse(JSON.stringify(v).replace(/"clicks":(\d+)/g, (_, n) => `"clicks":${Number(n) * 3}`)); } });
  const direct = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], fetchers: changed, work: await work(), analysis: a, campaignPurposes: PURPOSES, crm: CRM, stageDir: await stage(), now });
  assert.match(direct.slots.find((x) => x.slot === "02").error, /analysis_stale naverClicks/);
  const b = await runBuild({ snapshotDir: dir, analysis: a, stageDir: join(await stage(), "b") });
  assert.equal(b.state, "COMPLETE");
});

test("build: tampered, incomplete or foreign snapshots and analyses are refused before any report", async () => {
  const { r: snap, dir } = await snapshotOf();
  const a = await reviewedFrom(dir, snap);
  const copy = async () => { const d = join(await stage(), "s"); await cp(dir, d, { recursive: true }); return d; };
  const build = (d, x = a) => runBuild({ snapshotDir: d, analysis: x, stageDir: join(d, "..", "out") });
  let d = await copy(); await writeFile(join(d, "fetches.json"), (await readFile(join(d, "fetches.json"), "utf8")).replace(/"spend":\d+/, '"spend":1'));
  await assert.rejects(build(d), /snapshot_sha256_mismatch fetches\.json/);
  d = await copy(); await writeFile(join(d, "extra.json"), "{}"); await assert.rejects(build(d), /snapshot_files_changed extra\.json/);
  d = await copy(); { const m = JSON.parse(await readFile(join(d, "snapshot.json"), "utf8")); m.schema = 2; await writeFile(join(d, "snapshot.json"), JSON.stringify(m)); }
  await assert.rejects(build(d), /snapshot_schema_unsupported 2/);
  d = await copy(); { const m = JSON.parse(await readFile(join(d, "snapshot.json"), "utf8")); m.since = "2026-12-14"; await writeFile(join(d, "snapshot.json"), JSON.stringify(m)); }
  await assert.rejects(build(d), /snapshot_id_mismatch/); // period is part of the id
  // a response removed and the manifest forged consistently: new id -> the reviewed analysis no longer matches
  d = await copy();
  const forge = async (dd, edit) => { const recs = JSON.parse(await readFile(join(dd, "fetches.json"), "utf8")); edit(recs); const body = JSON.stringify(recs);
    await writeFile(join(dd, "fetches.json"), body); const m = JSON.parse(await readFile(join(dd, "snapshot.json"), "utf8"));
    m.files["fetches.json"] = { sha256: sha(Buffer.from(body)), bytes: body.length };
    m.snapshotId = createHash("sha256").update(JSON.stringify([m.schema, m.since, m.until, m.createdAt, Object.entries(m.files).sort(([x], [y]) => (x < y ? -1 : 1)).map(([n, f]) => [n, f.sha256])])).digest("hex").slice(0, 32);
    await writeFile(join(dd, "snapshot.json"), JSON.stringify(m)); return m; };
  const forged = await forge(d, (recs) => recs.splice(recs.findIndex((x) => x.path === "naver"), 1));
  await assert.rejects(build(d), /analysis_snapshot_mismatch/);
  // even with an analysis re-pointed to the forged id, the missing response is never fetched live: BUILD stops
  await assert.rejects(build(d, { ...a, snapshotId: forged.snapshotId }), /snapshot_metrics_not_reproduced/);
  await assert.rejects(build(dir, { ...a, snapshotId: undefined }), /analysis_snapshot_mismatch missing/);
  await assert.rejects(build(dir, { ...a, reviewedMetrics: {} }), /analysis_reviewed_metrics_missing/);
  // reviewed against other numbers: 02 fails as stale, the package is not uploadable, the failed folder is kept as is
  const wrong = structuredClone(a); wrong.reviewedMetrics.salesClicksChange.value = 99;
  const out = join(await stage(), "o"), f = await runBuild({ snapshotDir: dir, analysis: wrong, stageDir: out });
  assert.equal(f.state, "INCOMPLETE"); assert.match(f.slots.find((x) => x.slot === "02").error, /analysis_stale salesClicksChange/);
  const before = await readFile(join(f.runDir, "manifest.json"), "utf8");
  assert.equal((await runBuild({ snapshotDir: dir, analysis: a, stageDir: out })).reason, "STAGE_EXISTS");
  assert.equal(await readFile(join(f.runDir, "manifest.json"), "utf8"), before);
  const failedSnap = await snapshotOf(readyFetchers({ naver: async () => { throw new Error("down"); } }));
  await assert.rejects(runBuild({ snapshotDir: failedSnap.dir, analysis: { ...a, snapshotId: failedSnap.r.snapshotId }, stageDir: join(await stage(), "x") }), /snapshot_not_buildable SNAPSHOT_FAILED/);
});

test("snapshot data: personal fields and credentials are not stored; a call missing from the snapshot never goes live", async () => {
  assert.deepEqual(scrubForSnapshot({ order_id: "1", buyer_name: "x", member_id: "m", billing_name: "b", receiver_phone: "p", email: "e", items: [{ product_name: "jeans", receiver_address1: "a" }],
    access_token: "t", next: "https://graph.facebook.com/v1/x?after=c&access_token=EAAB123&limit=5", campaignName: "c" }),
  { order_id: "1", items: [{ product_name: "jeans" }], next: "https://graph.facebook.com/v1/x?after=c&access_token=REDACTED&limit=5", campaignName: "c" });
  const misses = [];
  const f = replayFetches([{ path: "naver", args: ["a", "b"], value: { ok: true } }, { path: "meta.fetchByLevel", args: ["a"], error: "boom" }], misses);
  assert.deepEqual(await f.naver("a", "b"), { ok: true });
  await assert.rejects(f.naver("a", "c"), /snapshot_request_missing naver/); await assert.rejects(f.meta.fetchByLevel("a"), /boom/);
  assert.equal(misses.length, 1);
});

test("snapshot scrub: credentials inside strings (Bearer/Basic, JSON text, query, header; case and space variants) are cut; report data stays", () => {
  const cut = [
    ["fetch failed: GET https://graph.facebook.com/x?access_token=EAAB123456&limit=5 Authorization: Bearer ERR_SECRET_BEARER.x", /EAAB|ERR_SECRET/],
    ["authorization:  bearer   abcDEF123456", /abcDEF/], ["Basic dXNlcjpwYXNzd29yZA==", /dXNlc/],
    ['{"access_token":"SEC1","Refresh_Token" : "SEC2","name":"keep"}', /SEC/], ['{\\"apiKey\\":\\"SEC3\\"}', /SEC/], ["{'password': 'SEC9'}", /SEC/],
    ["X-Api-Key: SEC4 X-Signature: SEC5", /SEC/], ["client_secret=SEC6&grant_type=refresh", /SEC/], ["REFRESH_TOKEN = SEC7", /SEC/], ["token: SEC8", /SEC/]
  ];
  for (const [t, leak] of cut) assert.doesNotMatch(scrubString(t), leak, t);
  assert.match(scrubString('{"name":"keep"}'), /keep/);
  for (const keep of ["캠페인 SURGERY X SAMPLAS 팝업 / 상품 2 IN 1 TPU FILM BLOUSON 129,000원 order 20261221-0000123", "Token expired; reconnect", "spend 409,327 KRW, CPC 312"])
    assert.equal(scrubString(keep), keep);
  assert.deepEqual(scrubForSnapshot({ a: [{ b: { msg: "x?api_key=SEC10", n: 3 } }], AccessToken: "x", args: ["Bearer SEC11xx"] }),
    { a: [{ b: { msg: "x?api_key=REDACTED", n: 3 } }], args: ["Bearer REDACTED"] });
});

test("snapshot security: synthetic PII and credentials in responses, args, nested arrays, URLs, errors and slot errors leave 0 traces in every snapshot file; BUILD numbers unchanged", async () => {
  const PII = { buyer_name: "PII_BUYER", Member_Email: "PII2@example.test", receiver_address1: "PII_ADDR", Phone: "PIIPHONE" };
  const SECRET = { AccessToken: "SECRET_AT", "X-Api-Key": "SECRET_KEY", Authorization: "Bearer SECRET_BEARER", refreshToken: "SECRET_RT" };
  const leakFetchers = (fail) => {
    const f = readyFetchers(), base = f.meta.fetchActualOrders, ig = f.instagram;
    f.meta.fetchActualOrders = async (since, until, opts) => {
      const r = await base(since, until, opts), add = (o) => ({ ...o, ...PII, items: (o.items ?? []).map((i) => ({ ...i, ...PII, nested: [{ ...PII }] })) });
      return { ...r, ...SECRET, next: "https://graph.facebook.com/v19.0/a?after=X&access_token=EAAB_SECRET_URL", orders: (r.orders ?? []).map(add),
        paymentOrders: r.paymentOrders && { ...r.paymentOrders, orders: r.paymentOrders.orders.map(add) } };
    };
    f.instagram = async (...a) => ({ ...(await ig(...a)), meta: { ...SECRET, paging: { next: "https://x/?access_token=IG_SECRET_URL" }, err: '{"access_token":"SECRET_JSON"}' } });
    if (fail) f.naver = async () => { throw new Error("NAVER 401 X-API-KEY: NAVER_SECRET_KEY X-Signature: NAVER_SECRET_SIG"); };
    if (fail) f.meta.fetchAttribution = async () => { throw new Error('GET https://graph.facebook.com/x?access_token=ERR_SECRET_URL Authorization: Bearer ERR_SECRET_BEARER body {"client_secret":"ERR_SECRET_JSON"} Basic ERR_SECRET_BASIC'); };
    return f;
  };
  const scan = async (d) => { const out = []; for (const n of await readdir(d, { recursive: true, withFileTypes: true })) { if (!n.isFile()) continue;
    const t = (await readFile(join(n.parentPath ?? n.path, n.name))).toString("latin1"); for (const m of t.matchAll(/PII[A-Z0-9_]*|SECRET[A-Z_]*|@example\.test/g)) out.push(`${n.name}: ${m[0]}`); } return out; };
  const root = await stage();
  for (const fail of [true, false]) {
    const dir = join(root, `s${fail}`);
    const r = await runSnapshot({ range: RANGE, config: CONFIG, entries: [], fetchers: leakFetchers(fail), work: await work(), campaignPurposes: PURPOSES, crm: CRM, snapshotDir: dir, now });
    assert.equal(r.state, fail ? "SNAPSHOT_FAILED" : "SNAPSHOT_READY");
    if (fail) assert.ok(r.failedCalls.length && r.slotProblems.length);
    assert.deepEqual(await scan(dir), [], `fail=${fail}`);
    if (fail) continue;
    const a = await reviewedFrom(dir, r);
    const b = await runBuild({ snapshotDir: dir, analysis: a, stageDir: join(root, "b") });
    const d = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], fetchers: leakFetchers(false), work: await work(), analysis: a, campaignPurposes: PURPOSES, crm: CRM, stageDir: join(root, "d"), now });
    assert.equal(b.state, "COMPLETE"); assert.equal(d.state, "COMPLETE");
    for (const x of b.slots) { const y = d.slots.find((z) => z.slot === x.slot); const [p, q] = [await readFile(join(b.runDir, x.name)), await readFile(join(d.runDir, y.name))];
      if (x.name.endsWith(".pdf")) assert.equal(pdfBody(p), pdfBody(q), x.name); else assert.deepEqual(await cellsOf(p), await cellsOf(q), x.name); }
    assert.deepEqual(await scan(b.runDir), []);
  }
  // package manifest: a slot error with a credential is stored cut
  const m = await runWeeklyPackage({ range: RANGE, config: CONFIG, entries: [], fetchers: leakFetchers(true), work: await work(), analysis: null, campaignPurposes: PURPOSES, crm: CRM, stageDir: join(root, "m"), now,
    guard: () => "CAFE24 Authorization: Bearer GUARD_SECRET_X" });
  const text = JSON.stringify(m) + (await readFile(join(m.runDir, "manifest.json"), "utf8").catch(() => ""));
  assert.ok(m.slots.some((x) => !x.ok)); assert.doesNotMatch(text, /SECRET/);
});

// Credential matrix: every name x every written form x every encoding variant. A value must not survive in any of them.
test("snapshot scrub matrix: names x forms (JSON, escaped JSON, URL, form, header, nested, error text) x variants (percent, double percent, \\u0022, case, spaces, mixed, double serialization)", () => {
  const V = "Zq9SECRETv1", leak = /Zq9|SECRETv1/;
  const names = ["authorization", "x-api-key", "api_key", "apiKey", "x-signature", "signature", "cookie", "set-cookie", "access_token", "refresh_token", "id_token", "client_secret", "app_secret", "password", "passwd"];
  const forms = {
    json: (n, v) => JSON.stringify({ ok: 1, [n]: v }), jsonEsc: (n, v) => JSON.stringify(JSON.stringify({ [n]: v })), jsonTriple: (n, v) => JSON.stringify(JSON.stringify(JSON.stringify({ [n]: v }))),
    jsonSingle: (n, v) => `{'${n}': '${v}'}`, jsonSpaces: (n, v) => `{ "${n}"  :   "${v}" }`, jsonU: (n, v) => `{\\u0022${n}\\u0022:\\u0022${v}\\u0022}`, jsonU27: (n, v) => `{\\u0027${n}\\u0027: \\u0027${v}\\u0027}`,
    url: (n, v) => `https://h.test/p?a=1&${n}=${v}&b=2`, form: (n, v) => `${n}=${v}&grant_type=x`, formSpaces: (n, v) => `${n} =  ${v}`,
    header: (n, v) => `${n}: ${v}`, headerTight: (n, v) => `${n}:${v}`, error: (n, v) => `Error: request failed (401) ${n}=${v} retry later`, errorJson: (n, v) => `Error 400 body {"error":{"${n}":"${v}"}}`,
    percent: (n, v) => `https://h.test/cb?r=${encodeURIComponent(`https://g.test/?${n}=${v}&x=1`)}`, percent2: (n, v) => `https://h.test/cb?r=${encodeURIComponent(encodeURIComponent(`https://g.test/?${n}=${v}&x=1`))}`,
    percentHeader: (n, v) => encodeURIComponent(`${n}:${v}`), percentJson: (n, v) => encodeURIComponent(JSON.stringify({ [n]: v })), mixed: (n, v) => `https://h.test/?r=${encodeURIComponent(`${n}=${v}`)}&${n}=${v}x&n=1`,
    upper: (n, v) => `${n.toUpperCase()}=${v}`, upperJson: (n, v) => JSON.stringify({ [n.toUpperCase()]: v }), mixedCase: (n, v) => `${n[0].toUpperCase()}${n.slice(1)}: ${v}`
  };
  const fails = [];
  for (const n of names) for (const [f, make] of Object.entries(forms)) { const t = make(n, V); if (leak.test(scrubString(t))) fails.push(`${f}:${n}`); }
  // auth schemes, value with base64 characters (+ / =) also percent-encoded
  const B = "Zq9SECRET/v1+x==";
  for (const t of [`Authorization: Bearer ${B}`, `authorization:  bearer   ${B}`, `AUTHORIZATION:BEARER ${B}`, `Basic ${B}`, `Bearer%20${encodeURIComponent(B)}&x=1`, `Bearer+${encodeURIComponent(B)}`,
    JSON.stringify({ Authorization: `Bearer ${B}` }), JSON.stringify(JSON.stringify({ h: `Basic ${B}` })), `headers {"Authorization":"Bearer ${B}"}`, encodeURIComponent(`Authorization: Bearer ${B}`),
    `Cookie: a=1; sid=${V}; path=/`, `set-cookie:${V}; HttpOnly`, `{"cookie":"sid=${V}"}`])
    if (/Zq9|SECRET|v1\+/.test(scrubString(t))) fails.push(`scheme: ${t}`);
  // the same in nested objects and arrays and as args
  const nested = scrubForSnapshot({ args: [{ url: forms.percent2("access_token", V) }, [[`Bearer ${B}`]]], deep: { a: [{ b: { msg: forms.jsonEsc("client_secret", V) } }] } });
  if (/Zq9|SECRET/.test(JSON.stringify(nested))) fails.push("nested");
  assert.deepEqual(fails, []);
  // report data and plain text stay as they are
  for (const keep of ["SURGERY X SAMPLAS 팝업 / RANZE 2 IN 1 TPU FILM BLOUSON BLUE", "브랜드 HARTEORDEMN 129,000원 ₩1,234,567 409,327 KRW", "order 20261221-0000123 product_no=16608",
    "https://samplas.co.kr/product/detail.html?product_no=16608&cate_no=24&utm_content=1729035771952716", "Token expired; reconnect", "signature collection 26AW keyring",
    "%EC%83%98%ED%94%8C%EB%9D%BC%EC%8A%A4 a%20b%3Dc", "\\u0022quoted\\u0022 \\u0027x\\u0027", '{"campaign_name":"WINTER SALE","spend":"409327","url":"https://h.test/?a=1&b=2"}'])
    assert.equal(scrubString(keep), keep, keep);
});
