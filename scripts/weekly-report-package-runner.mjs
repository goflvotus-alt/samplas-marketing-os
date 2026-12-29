// WEEKLY REPORT PACKAGE runner: makes the five reports 01-05 of one Monday-Sunday KST week with the existing generators
// and stores them, with a manifest, in a local staging folder. It never uploads and never writes to any official
// folder: the manifest says whether the package is complete (all five made and checked) and so may be uploaded later
// by a separately approved step. Nothing here changes the Tuesday weekly or monthly reports.
//
//   01 weekly work report     collectWeek + buildDraft + fillTemplate + validateReport (weekly-work-report.mjs)
//   02 weekly performance     collectPerformance + extractBriefMetrics + analysis input + renderWeeklyPerformanceBrief
//   03 INSTAGRAM              generateWeeklyInstagramReport (requireCompleteData)
//   04 META ADS               generateWeeklyMetaAdsReport (onePage, requireCompleteData, publicationMode "draft":
//                             reads the issued ledger, never writes it)
//   05 NAVER ADS              generateWeeklyNaverAdsReport (requireCompleteData)
//
// Every fetcher is wrapped once (shareFetches): 02 and 03-05 read the same responses, taken at the same time.
// The judgment sentences and next-week actions of 02 are never written here: they come from the analysis input
// (ChatGPT / DIRECTOR). Without it 02 fails and the package is not complete.
import { createHash } from "node:crypto";
import { mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { packagePlan, resolvePackage } from "./weekly-report-package.mjs";
import { collectPerformance } from "./weekly-performance-report.mjs";
import { validatePdf } from "./weekly-performance-pdf.mjs";
import { renderWeeklyPerformanceBrief, validateBrief, EXECUTIVE_KPIS, metricStatus } from "./weekly-performance-brief.mjs";
import { collectWeek, kstDate } from "./weekly-work-collectors.mjs";
import { buildDraft, fillTemplate, validateReport, checkTemplate } from "./weekly-work-report.mjs";
import { generateWeeklyInstagramReport } from "./instagram-weekly-report.mjs";
import { generateWeeklyMetaAdsReport } from "./meta-ads-weekly-report.mjs";
import { generateWeeklyNaverAdsReport, previousWeekRange, wowChange } from "./naver-ads-weekly-report.mjs";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const round1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10);

// One fetch per distinct call for the whole run; every caller gets its own copy (models may annotate what they get).
// log (SNAPSHOT phase): every distinct call is recorded once as { path, args, value } or { path, args, error }.
export function shareFetches(fetchers, { log = null } = {}) {
  const wrap = (fn, path) => {
    const memo = new Map();
    return (...args) => {
      const key = JSON.stringify(args);
      if (!memo.has(key)) {
        const p = Promise.resolve().then(() => fn(...args));
        if (log) p.then((value) => log.push({ path, args: JSON.parse(key), value }), (e) => log.push({ path, args: JSON.parse(key), error: String(e?.message ?? e).slice(0, 300) }));
        memo.set(key, p);
      }
      return memo.get(key).then((v) => structuredClone(v));
    };
  };
  const walk = (v, path) => (typeof v === "function" ? wrap(v, path) : v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, path ? `${path}.${k}` : k)])) : v);
  return walk(fetchers, "");
}

// ---------------------------------------------------------------------------------------------------------------------
// Snapshot (two-phase run, STEP 02-E-B-3). SNAPSHOT records every source response once; BUILD makes 01-05 only from it.
export const SNAPSHOT_SCHEMA = 1;
// Personal fields no generator reads (checked: buyer/billing/receiver/orderer/recipient/member_*, contact fields) and
// any credential are dropped; access tokens inside strings (Meta paging URLs) are cut. Order ids and amounts stay.
const PERSONAL_KEY = /^(buyer|billing|receiver|orderer|recipient|member)_|^(email|phone|cellphone|mobile|address|address1|address2|zipcode|postcode|customer_name|user_name)$/i;
const SECRET_KEY = /token|secret|authorization|password|cookie|api[_-]?key/i;
// Credentials written inside strings (error messages, URLs, stringified JSON). Values only; the key name stays.
// Separators and quotes also match their escaped forms (backslash, ", %22, %3D, %3A, double %25), so nested,
// percent-encoded and double-serialized text is cut without decoding (the stored text is otherwise unchanged).
// ponytail: a value written with no key name and no Bearer/Basic scheme (a bare token) is not recognized.
const SECRET_NAME = String.raw`[\w-]*(?:token|secret|password|passwd|api[_-]?key|apikey|appsecret_proof|authorization|signature|cookie)[\w-]*`;
const Q = String.raw`(?:\\*["']|\\*u002[27]|%(?:25)?2[27])`; // quote
const EQ = String.raw`(?:\s*(?:=|%(?:25)?3D)\s*)`, COLON = String.raw`(?:\s*(?::|%(?:25)?3A)\s*)`;
const SP = String.raw`(?:\s|\+|%(?:25)?20)+`;
const VCH = String.raw`(?:%(?!2[0267]|25)[0-9A-F]{2}|%25(?!2[0267])[0-9A-F]{2}|[^&\s"',;)\\%])`; // value char, stops at & " ' space (escaped too)
const SECRET_IN_STRING = [
  [new RegExp(String.raw`(?<![A-Za-z])(Bearer|Basic)(${SP})(?:${VCH}){6,}`, "gi"), "$1$2REDACTED"], // auth scheme + credential
  [new RegExp(String.raw`\b((?:set-)?cookie${COLON})(?:(?!${Q}|\\[rn])[^\r\n])+`, "gi"), "$1REDACTED"], // cookie header: all pairs
  [new RegExp(String.raw`(${Q}(${SECRET_NAME})${Q}${COLON})(${Q})(?:(?!\3).)*\3`, "gi"), "$1$3REDACTED$3"], // "token":"..." in JSON text
  [new RegExp(String.raw`\b(${SECRET_NAME})(${EQ})(?:${VCH})+`, "gi"), "$1$2REDACTED"], // query or form: access_token=...
  [new RegExp(String.raw`\b(${SECRET_NAME})(${COLON})(?!REDACTED)(?:${VCH})+`, "gi"), "$1$2REDACTED"] // header text: X-Api-Key: ...
];
export const scrubString = (t) => SECRET_IN_STRING.reduce((x, [re, to]) => x.replace(re, to), t);
export function scrubForSnapshot(v) {
  if (typeof v === "string") return scrubString(v);
  if (Array.isArray(v)) return v.map(scrubForSnapshot);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => !PERSONAL_KEY.test(k) && !SECRET_KEY.test(k)).map(([k, x]) => [k, scrubForSnapshot(x)]));
  return v;
}
// Fetchers answered only from recorded calls. A call that was not recorded fails and is counted in misses: BUILD never
// falls back to a live source.
export function replayFetches(records, misses = []) {
  const byPath = new Map();
  for (const r of records) { if (!byPath.has(r.path)) byPath.set(r.path, new Map()); byPath.get(r.path).set(JSON.stringify(r.args), r); }
  const out = {};
  for (const [path, calls] of byPath) {
    const keys = path.split("."); let o = out;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys.at(-1)] = async (...args) => {
      const key = JSON.stringify(JSON.parse(JSON.stringify(args))), r = calls.get(key);
      if (!r) { misses.push(`${path} ${key}`.slice(0, 200)); throw new Error(`snapshot_request_missing ${path}`); }
      if ("error" in r) throw new Error(r.error);
      return structuredClone(r.value);
    };
  }
  return out;
}
// The fetcher functions present in the live run: replay offers exactly these (a generator that checks whether a
// fetcher exists takes the same branch); a call with arguments that were not recorded fails and counts as a miss.
export function fetcherPaths(fetchers, path = "") {
  if (typeof fetchers === "function") return [path];
  if (!fetchers || typeof fetchers !== "object" || Array.isArray(fetchers)) return [];
  return Object.entries(fetchers).flatMap(([k, v]) => fetcherPaths(v, path ? `${path}.${k}` : k));
}
function withPaths(replayed, paths, misses) {
  for (const path of paths) {
    const keys = path.split("."); let o = replayed;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys.at(-1)] ??= async (...args) => { misses.push(`${path} ${JSON.stringify(args)}`.slice(0, 200)); throw new Error(`snapshot_request_missing ${path}`); };
  }
  return replayed;
}

// ---------------------------------------------------------------------------------------------------------------------
// 02 metrics. Only numbers the existing collectors return; each carries source, period, query time and status.
// Platform status OK -> "ok", PARTIAL -> "partial", FAILED -> value null ("미확인"). Ad-attributed purchases and revenue
// are always "provisional" (the attribution window of the last days is still open on Monday). Ad metrics are split by
// campaign purpose from config.campaignPurposes ([{ match, purpose, kind: "always_on" | "one_time" }]); purposes are
// compared only on campaigns that spent in both weeks. A campaign with spend in one week only is an observation
// ("집행 중단 관측" / "신규 집행 관측"), never a confirmed start or end: campaign status and change history (and so any
// budget change) are not collected and stay 미확인.
// ---------------------------------------------------------------------------------------------------------------------
const platformStatus = (s) => (s === "OK" ? "ok" : s === "PARTIAL" ? "partial" : null);

export async function extractBriefMetrics({ perf, fetchers, campaignPurposes = [], crm = null }) {
  const M = {};
  const cur = { since: perf.since, until: perf.until }, prev = { since: perf.previousSince, until: perf.previousUntil };
  const put = (key, value, { unit, status, source, period = cur, signed, from, note }) => {
    const v = Number.isFinite(value) ? value : null;
    M[key] = { value: v, unit, ...(signed ? { signed } : {}), ...(from ? { from } : {}), ...(status && v !== null && status !== "ok" ? { status } : {}),
      source, period: `${period.since}~${period.until}`, queriedAt: perf.queriedAt, ...(note ? { note } : {}) };
  };
  const change = (key, a, b, opts) => put(key, round1(wowChange(M[a]?.value, M[b]?.value)), { unit: "%", signed: true, from: [a, b], ...opts });

  // Executive KPI: total sign-ups. No source gives a verified count yet; never replaced by WELCOME issues.
  const signups = crm?.signups;
  put("signups", signups?.verified === true ? signups.value : null, { unit: "명", source: signups?.verified ? signups.source : "none",
    note: signups?.verified ? undefined : "전체 신규 가입자 원천 미확보 (WELCOME 발급 수로 대체하지 않음)" });

  // Cafe24 actual online payments (payment date), separate from ad-attributed revenue.
  const ev = perf.meta?.model?.revenueEvidence;
  const evStatus = (e) => (e?.status === "PASS" ? "ok" : e?.status === "PARTIAL" ? "partial" : null);
  for (const [key, e, period] of [["onlinePayment", ev?.current, cur], ["onlinePaymentPrev", ev?.previous, prev]]) {
    const s = evStatus(e);
    put(key, s ? e.onlineRevenue : null, { unit: "원", status: s, source: "cafe24_payment_orders", period });
  }
  change("onlinePaymentChange", "onlinePayment", "onlinePaymentPrev", { source: "cafe24_payment_orders" });

  // Meta: totals and purpose split from campaign rows of both weeks.
  const ms = platformStatus(perf.meta?.status);
  const meta = perf.meta?.model;
  put("metaSpend", ms ? meta?.summary?.spend : null, { unit: "원", status: ms, source: "meta_ads_campaign" });
  put("metaSpendPrev", ms ? meta?.previousSummary?.spend : null, { unit: "원", status: ms, source: "meta_ads_campaign", period: prev });
  change("metaSpendChange", "metaSpend", "metaSpendPrev", { source: "meta_ads_campaign" });
  if (ms && fetchers?.meta?.fetchByLevel) {
    const [c, p] = await Promise.all([fetchers.meta.fetchByLevel(cur.since, cur.until, "campaign"), fetchers.meta.fetchByLevel(prev.since, prev.until, "campaign")]);
    const rows = (d) => (Array.isArray(d?.rows) ? d.rows : []).filter((r) => Number(r.spend) > 0);
    const purposeOf = (r) => campaignPurposes.find((x) => String(r.campaignName ?? "").toUpperCase().includes(String(x.match).toUpperCase()));
    const now = new Map(rows(c).map((r) => [r.campaignId, r])), before = new Map(rows(p).map((r) => [r.campaignId, r]));
    const unclassified = [...now.values(), ...before.values()].filter((r) => !purposeOf(r));
    const known = unclassified.length ? "partial" : ms;
    put("metaUnclassifiedCampaigns", unclassified.length, { unit: "개", source: "meta_ads_campaign" });
    if (unclassified.length) M.metaUnclassifiedCampaigns.names = [...new Set(unclassified.map((r) => String(r.campaignName ?? r.campaignId)))];
    const sum = (list, f) => list.reduce((a, r) => a + (Number(r[f]) || 0), 0);
    const stopped = [...before.values()].filter((r) => !now.has(r.campaignId)), started = [...now.values()].filter((r) => !before.has(r.campaignId));
    put("metaStopObservedSpend", -sum(stopped, "spend"), { unit: "원", signed: true, status: known, source: "meta_ads_campaign", period: prev,
      note: "집행 중단 관측: 전주에만 광고비 발생. 캠페인 상태·변경 이력 미확인 (종료 확정 아님)" });
    put("metaStartObservedSpend", sum(started, "spend"), { unit: "원", status: known, source: "meta_ads_campaign",
      note: "신규 집행 관측: 이번 주에만 광고비 발생. 캠페인 상태·변경 이력 미확인 (시작 확정 아님)" });
    for (const purpose of [...new Set(campaignPurposes.map((x) => x.purpose))]) {
      const same = [...now.values()].filter((r) => before.has(r.campaignId) && purposeOf(r)?.purpose === purpose);
      const a = same, b = same.map((r) => before.get(r.campaignId));
      const k = (n) => `${purpose}${n}`;
      put(k("Spend"), sum(a, "spend"), { unit: "원", status: known, source: "meta_ads_campaign", note: "두 주 모두 집행된 같은 캠페인" });
      put(k("SpendPrev"), sum(b, "spend"), { unit: "원", status: known, source: "meta_ads_campaign", period: prev });
      change(k("SpendChange"), k("Spend"), k("SpendPrev"), { source: "meta_ads_campaign" });
      for (const [n, f] of [["Clicks", "clicks"], ["Purchases", "purchases"], ["Revenue", "purchaseValue"]]) {
        const status = f === "clicks" ? known : "provisional";
        put(k(n), sum(a, f), { unit: f === "purchaseValue" ? "원" : f === "clicks" ? "회" : "건", status, source: "meta_ads_attributed" });
        put(k(n + "Prev"), sum(b, f), { unit: f === "purchaseValue" ? "원" : f === "clicks" ? "회" : "건", status, source: "meta_ads_attributed", period: prev });
        change(k(n + "Change"), k(n), k(n + "Prev"), { source: "meta_ads_attributed" });
      }
      const cpc = (list) => (sum(list, "clicks") > 0 ? sum(list, "spend") / sum(list, "clicks") : null);
      put(k("Cpc"), cpc(a), { unit: "원", status: known, source: "meta_ads_campaign" });
      put(k("CpcPrev"), cpc(b), { unit: "원", status: known, source: "meta_ads_campaign", period: prev });
      change(k("CpcChange"), k("Cpc"), k("CpcPrev"), { source: "meta_ads_campaign" });
    }
  }

  // Campaign status / change history (start, end, budget changes): no collector. Always 미확인 until a source exists.
  put("metaCampaignChangeHistory", null, { unit: "", source: "none", note: "캠페인 상태·예산 변경 이력 원천 없음" });

  // NAVER search ads.
  const ns = platformStatus(perf.naver?.status), nv = perf.naver?.model;
  for (const [key, f, unit] of [["naverSpend", "spend", "원"], ["naverClicks", "clicks", "회"], ["naverConv", "conversions", "건"]]) {
    const status = f === "conversions" && ns ? "provisional" : ns;
    put(key, ns ? nv?.summary?.[f] : null, { unit, status, source: "naver_searchad" });
    put(key + "Prev", ns ? nv?.previousSummary?.[f] : null, { unit, status, source: "naver_searchad", period: prev });
    change(key + "Change", key, key + "Prev", { source: "naver_searchad" });
  }

  // Instagram account totals (weekly total_value, never summed daily reach) and follower delta.
  const is = platformStatus(perf.instagram?.status), ig = perf.instagram?.model;
  for (const [key, f, unit] of [["igReach", "reach", "명"], ["igProfileViews", "profile_views", "회"]]) {
    put(key, is ? ig?.accountWeekly?.[f] : null, { unit, status: is, source: "instagram_account_weekly" });
    put(key + "Prev", is ? ig?.previousAccountWeekly?.[f] : null, { unit, status: is, source: "instagram_account_weekly", period: prev });
    change(key + "Change", key, key + "Prev", { source: "instagram_account_weekly" });
  }
  put("netFollowers", is ? ig?.followerSnapshot?.delta : null, { unit: "명", signed: true, status: is, source: "instagram_follower_snapshot",
    note: ig?.followerSnapshot?.delta === null || ig?.followerSnapshot?.delta === undefined ? "7일 전 팔로워 스냅샷 없음" : undefined });

  // WELCOME (CRM). First purchases are provisional until D+7; small cohorts are not compared as rates.
  const w = crm?.welcome;
  const wStatus = w?.status === "COMPLETE" ? "ok" : w?.status === "PARTIAL" ? "partial" : null;
  put("welcomeIssued", wStatus ? w.issued : null, { unit: "명", status: wStatus, source: "welcome_ledger", note: wStatus ? undefined : crm?.welcomeReason });
  put("welcomeFirstPurchases", wStatus ? w.firstPurchases : null, { unit: "명", status: wStatus && "provisional", source: "welcome_performance" });
  put("welcomeCouponUses", wStatus ? w.couponUsers : null, { unit: "명", status: wStatus && "provisional", source: "welcome_performance" });
  put("welcomeFirstPurchaseAmount", wStatus ? w.firstPurchaseAmount : null, { unit: "원", status: wStatus && "provisional", source: "welcome_performance",
    note: "확인된 결제액 소계 (확인 안 된 주문 제외)" });
  // ponytail: 10 is a provisional operating threshold (MASTER RULES 12), not a statistical rule; set crm.minCohort to change it.
  const small = wStatus && w.issued < (crm?.minCohort ?? 10);
  put("welcomeFirstPurchaseRate", wStatus && w.issued > 0 ? round1((w.firstPurchases / w.issued) * 100) : null,
    { unit: "%", status: small ? "small_sample" : undefined, from: ["welcomeIssued", "welcomeFirstPurchases"], source: "welcome_performance" });
  for (const k of EXECUTIVE_KPIS) if (!(k in M)) throw new Error(`kpi_not_extracted ${k}`);
  return M;
}

// Analysis input contract (MASTER RULES 12-13).
// - A manual metric never reuses an extracted key and is never derived from one (a fixed value would go stale).
// - Every manual metric states source, period (inside the two compared weeks), queriedAt and an explicit status.
// - reviewedMetrics: the extracted values ({ key: { value, status } }) the judgments were written against. Every extracted
//   metric the pages refer to must be listed and equal to this run's value and status; otherwise 02 fails as stale and
//   the judgments are reviewed again with 02-metrics.json of this run.
const STATUSES = ["ok", "partial", "provisional", "missing", "small_sample"];
export function checkAnalysis(analysis, extracted, window) {
  const manual = analysis.metrics ?? {};
  for (const [k, m] of Object.entries(manual)) {
    if (k in extracted) throw new Error(`analysis_overrides_extracted_metric ${k}`);
    if (!m?.source) throw new Error(`analysis_metric_without_source ${k}`);
    const used = (m.from ?? []).filter((x) => x in extracted);
    if (used.length) throw new Error(`analysis_metric_derived_from_extracted ${k} (${used.join(",")})`);
    const [a, b] = String(m.period ?? "").split("~");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a ?? "") || !/^\d{4}-\d{2}-\d{2}$/.test(b ?? "") || a > b || a < window.since || b > window.until)
      throw new Error(`analysis_metric_period ${k}: ${m.period ?? "missing"} not inside ${window.since}~${window.until}`);
    if (!Number.isFinite(Date.parse(m.queriedAt ?? ""))) throw new Error(`analysis_metric_without_queried_at ${k}`);
    if (!STATUSES.includes(m.status)) throw new Error(`analysis_metric_without_status ${k}`); // explicit, "ok" included
  }
  // Campaign start/end stated as fact needs a status source: an extracted change history, or analysis
  // campaignStatusEvidence [{ campaign, status, source, queriedAt }]. Otherwise only "집행 중단 관측 / 신규 집행 관측".
  // ponytail: wording heuristic on Korean phrases; a structured judgment field replaces it if it misses real cases.
  const ev = analysis.campaignStatusEvidence ?? [];
  if (ev.some((e) => !e?.campaign || !e?.status || !e?.source || !Number.isFinite(Date.parse(e?.queriedAt ?? "")))) throw new Error("analysis_campaign_status_evidence_incomplete");
  const statusKnown = extracted.metaCampaignChangeHistory?.value != null || ev.length > 0;
  if (!statusKnown) {
    const claims = [];
    const walk = (v) => { if (typeof v === "string") { if (/(광고|캠페인)\s*(종료|시작)(\s*(으로|로|때문|됐|되어|했)|$)/.test(v.trim())) claims.push(v.trim().slice(0, 60)); }
      else if (v && typeof v === "object") Object.values(v).forEach(walk); };
    walk(analysis.pages ?? []);
    if (claims.length) throw new Error(`analysis_unverified_campaign_status ${claims.length}: ${claims.slice(0, 3).join(" / ")}`);
  }
  const all = { ...extracted, ...manual };
  const refs = new Set([...JSON.stringify(analysis.pages ?? []).matchAll(/\{([A-Za-z0-9_.]+)\}|"metric":"([A-Za-z0-9_.]+)"/g)].map((x) => x[1] ?? x[2]));
  const reviewed = analysis.reviewedMetrics ?? {};
  const stale = [];
  for (const k of refs) {
    if (!(k in extracted)) continue;
    const now = { value: extracted[k].value, status: metricStatus(all, k) }, was = reviewed[k];
    if (!was || was.value !== now.value || was.status !== now.status) stale.push(`${k} ${was ? `${was.value}/${was.status}` : "unreviewed"} -> ${now.value}/${now.status}`);
  }
  if (stale.length) throw new Error(`analysis_stale ${stale.slice(0, 8).join("; ")}${stale.length > 8 ? ` (+${stale.length - 8})` : ""}`);
}

// WELCOME cohort aggregate (welcome-performance.mjs aggregate) -> crm.welcome. Members whose sign-up falls in the week;
// first purchase is "to date" (observation lengths differ), so it stays provisional.
export function welcomeFromAggregate(agg) {
  const c = agg?.cohort, f = c?.firstPurchaseRateToDate;
  if (!c || !f) return null;
  return { status: f.status === "NO_MEMBERS" ? "COMPLETE" : f.status, issued: c.welcomeIssuedMembers, firstPurchases: f.firstPurchaseMembers,
    couponUsers: c.couponUsageUndecided ? null : c.couponUsers, firstPurchaseAmount: c.firstPurchaseAmountConfirmedSubtotal, from: agg.from, to: agg.to };
}

// Campaign purpose config: [{ match, purpose, kind }]; purpose becomes a metric key prefix.
export function checkPurposes(list) {
  if (!Array.isArray(list)) throw new Error("campaignPurposes must be a list");
  for (const p of list) {
    if (typeof p?.match !== "string" || !p.match.trim()) throw new Error("campaignPurposes: match required");
    if (!/^[a-z][A-Za-z0-9]*$/.test(p.purpose ?? "")) throw new Error(`campaignPurposes: invalid purpose ${p?.purpose}`);
    if (!["always_on", "one_time"].includes(p.kind)) throw new Error(`campaignPurposes: kind must be always_on or one_time (${p.purpose})`);
  }
  return list;
}

// ---------------------------------------------------------------------------------------------------------------------
// Slots
// ---------------------------------------------------------------------------------------------------------------------
const captureWorkbook = async (workbook) => ({ buffer: Buffer.from(await workbook.xlsx.writeBuffer()) });

async function checkXlsx(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const sheets = wb.worksheets.map((w) => w.name);
  if (!sheets.length) throw new Error("xlsx_without_sheets");
  return sheets;
}

function platformSlot(run, { sources }) {
  return async (range) => {
    const result = await run(range);
    if (!result?.ok) throw new Error(`generator_failed ${String(result?.error ?? "unknown").slice(0, 160)}`);
    if (result.since !== range.since || result.until !== range.until) throw new Error(`period_mismatch ${result.since}..${result.until}`);
    if (result.review?.result === "FAIL") throw new Error("meta_auto_review_failed");
    if (!Buffer.isBuffer(result.buffer)) throw new Error("generator_returned_no_file");
    return { buffer: result.buffer, sheets: await checkXlsx(result.buffer), sources, ...(result.review ? { review: result.review.result } : {}) };
  };
}

export function packageSlots({ fetchers, work, analysis, campaignPurposes, crm, now }) {
  const f = fetchers;
  let perf = null;
  const performance = (range) => (perf ??= collectPerformance({ range, fetchers: f, now: now() }));
  return {
    "01": async (range) => {
      const pin = checkTemplate(work.template, work.templateSha256);
      if (!pin.ok) throw new Error(`template_sha256_mismatch ${pin.actual.slice(0, 12)}`);
      const snapshot = await work.snapshot(range);
      const collected = collectWeek(snapshot);
      if (collected.range?.since !== range.since || collected.range?.until !== range.until) throw new Error("period_mismatch");
      const draft = buildDraft(collected, { writtenOn: kstDate(now()), filePrefix: work.filePrefix });
      const out = await fillTemplate(work.template, draft);
      const check = await validateReport(out.buffer, draft, work.template);
      if (!check.ok) throw new Error(`report_validation_failed ${check.problems.slice(0, 5).join(",")}`);
      return { buffer: out.buffer, sheets: await checkXlsx(out.buffer), sources: collected.sources };
    },
    "02": async (range) => {
      const data = await performance(range);
      const metrics = await extractBriefMetrics({ perf: data, fetchers: f, campaignPurposes, crm });
      if (!analysis) throw new Error("analysis_input_missing");
      // On a contract failure the extracted metrics still go to 02-metrics.json, so the judgments can be reviewed.
      try { checkAnalysis(analysis, metrics, { since: data.previousSince, until: range.until }); }
      catch (e) { throw Object.assign(e, { metrics }); }
      const brief = { week: { since: range.since, until: range.until }, weekLabel: analysis.weekLabel, stage: analysis.stage,
        sourceLine: analysis.sourceLine, lastWeekPlan: analysis.lastWeekPlan ?? { approved: false },
        metrics: { ...metrics, ...analysis.metrics }, pages: analysis.pages };
      const errors = validateBrief(brief);
      if (errors.length) throw new Error(`brief_invalid ${errors.slice(0, 3).join("; ")}`);
      const buffer = await renderWeeklyPerformanceBrief(brief);
      const check = validatePdf(buffer, { pages: 5 });
      if (!check.ok) throw new Error(`pdf_validation_failed ${check.problems.join(",")}`);
      const sources = Object.fromEntries(["meta", "naver", "instagram"].map((k) => [k, { status: data[k].status, reasons: data[k].reasons }]));
      return { buffer, pages: check.pages, sources, queriedAt: data.queriedAt, metrics };
    },
    "03": platformSlot((range) => generateWeeklyInstagramReport({ period: range, requireCompleteData: true, fetchRange: f.instagram, saveReport: captureWorkbook }), { sources: ["instagram"] }),
    "04": platformSlot((range) => generateWeeklyMetaAdsReport({ ...f.meta, period: range, onePage: true, requireCompleteData: true, publicationMode: "draft",
      outputDir: f.metaIssuedDir, now, saveReport: captureWorkbook }), { sources: ["meta", "cafe24"] }),
    "05": platformSlot((range) => generateWeeklyNaverAdsReport({ period: range, requireCompleteData: true, fetchPerformance: f.naver,
      fetchAttribution: f.naverWeeklyAttribution, saveReport: captureWorkbook }), { sources: ["naver"] })
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Run. entries: recursive listing of the official year folder (read before the run; see resolvePackage). Any slot that
// already exists, or a week found twice, stops the run before anything is fetched. stageDir/{since}_{until} must not
// exist yet: one staging folder per week, never reused or overwritten.
// ---------------------------------------------------------------------------------------------------------------------
export async function runWeeklyPackage({ range, config, entries, fetchers, work, analysis = null, campaignPurposes = [], crm = null,
  stageDir, now = () => new Date(), wallClock = now, slots = null, guard = null } = {}) {
  const plan = packagePlan(range, config);
  checkPurposes(campaignPurposes);
  const resolved = resolvePackage(plan, entries, config);
  if (resolved.blocked) return { state: "BLOCKED", reason: resolved.blocked, folders: resolved.folders };
  const existing = resolved.slots.filter((s) => s.state === "EXISTS");
  if (existing.length) return { state: "BLOCKED", reason: "SLOT_EXISTS", existing: existing.map((s) => s.slot) };
  if (!stageDir) throw new Error("stageDir required");
  const runDir = join(stageDir, `${plan.since}_${plan.until}`);
  await mkdir(stageDir, { recursive: true, mode: 0o700 });
  try { await mkdir(runDir, { mode: 0o700 }); } catch (e) {
    if (e.code === "EEXIST") return { state: "BLOCKED", reason: "STAGE_EXISTS", runDir };
    throw e;
  }
  const make = slots ?? packageSlots({ fetchers: shareFetches(fetchers), work, analysis, campaignPurposes, crm, now });
  const startedAt = wallClock().toISOString();
  const results = [];
  for (const file of plan.files) {
    const entry = { slot: file.slot, name: file.name, target: resolved.slots.find((s) => s.slot === file.slot).path, since: plan.since, until: plan.until };
    try {
      const out = await make[file.slot]({ since: plan.since, until: plan.until });
      await writeFile(join(runDir, file.name), out.buffer, { flag: "wx", mode: 0o600 });
      const { buffer, metrics, ...meta } = out;
      if (metrics) await writeFile(join(runDir, "02-metrics.json"), JSON.stringify(metrics, null, 1), { flag: "wx", mode: 0o600 });
      results.push({ ...entry, ok: true, sha256: sha256(buffer), bytes: buffer.length, ...meta });
    } catch (e) {
      if (e?.metrics) await writeFile(join(runDir, "02-metrics.json"), JSON.stringify(e.metrics, null, 1), { flag: "wx", mode: 0o600 });
      results.push({ ...entry, ok: false, error: scrubString(String(e?.message ?? e)).slice(0, 300) });
    }
  }
  // guard(): a run-level failure found after the slots (e.g. a blocked Cafe24 token refresh, whose callers may have
  // fallen back to cached data). Any reason fails the whole package, whatever the slots say.
  const failure = guard ? await Promise.resolve(guard()).then((f) => f && scrubString(f)) : null;
  const complete = !failure && results.every((r) => r.ok);
  const manifest = { since: plan.since, until: plan.until, tag: plan.tag, officialFolder: resolved.folder, startedAt, finishedAt: wallClock().toISOString(),
    state: failure ? "FAILED" : complete ? "COMPLETE" : "INCOMPLETE", ...(failure ? { failure } : {}), uploadable: complete, uploaded: false, slots: results };
  await writeFile(join(runDir, "manifest.json"), JSON.stringify(manifest, null, 1), { flag: "wx", mode: 0o600 });
  return { ...manifest, runDir };
}

// SNAPSHOT: one recording pass of the five generators (judgments not needed: 02 stops after its metrics), then a replay
// pass from the written files that must need nothing else, then 02-metrics.json from the replay. No report is kept.
// inputs: { config, entries, work: { template, templateSha256, snapshot: async (range) => data }, welcome, references }
// references: [{ name, bytes }] extra files fixed with the snapshot (e.g. the Meta issued ledger copy, under refs/).
export async function runSnapshot({ range, config, entries, fetchers, work, campaignPurposes = [], crm = null, snapshotDir, now = () => new Date(), references = [], guard = null }) {
  const plan = packagePlan(range, config);
  checkPurposes(campaignPurposes);
  const resolved = resolvePackage(plan, entries, config);
  if (resolved.blocked) return { state: "BLOCKED", reason: resolved.blocked, folders: resolved.folders };
  const existing = resolved.slots.filter((x) => x.state === "EXISTS");
  if (existing.length) return { state: "BLOCKED", reason: "SLOT_EXISTS", existing: existing.map((x) => x.slot) };
  await mkdir(snapshotDir, { mode: 0o700 }); // new folder: a used snapshot folder is never written again
  const createdAt = now().toISOString(), at = () => new Date(createdAt);
  const log = [];
  const workData = scrubForSnapshot(JSON.parse(JSON.stringify(await work.snapshot({ since: plan.since, until: plan.until }) ?? null)));
  const live = packageSlots({ fetchers: shareFetches(fetchers, { log }), work: { ...work, snapshot: async () => structuredClone(workData) }, analysis: null, campaignPurposes, crm, now: at });
  const probe = async (slots) => { const r = {}; for (const f of plan.files) r[f.slot] = await slots[f.slot]({ since: plan.since, until: plan.until }).then(() => "ok", (e) => scrubString(String(e?.message ?? e)).slice(0, 200)); return r; };
  const recorded = await probe(live);
  await new Promise((r) => setImmediate(r)); // let the last log entries land
  const records = scrubForSnapshot(log);
  const files = {
    "fetches.json": JSON.stringify(records), "work.json": JSON.stringify(workData), "welcome.json": JSON.stringify(crm?.welcome ?? null),
    "inputs.json": JSON.stringify({ config: { rootDir: config.rootDir, workPrefix: config.workPrefix, performancePrefix: config.performancePrefix, minCohort: crm?.minCohort ?? config.minCohort ?? null },
      campaignPurposes, entries, templateSha256: work.templateSha256, welcomeReason: crm?.welcomeReason ?? null, fetcherPaths: fetcherPaths(fetchers) }),
    "template.xlsx": work.template
  };
  for (const [n, b] of Object.entries(files)) await writeFile(join(snapshotDir, n), b, { flag: "wx", mode: 0o600 });
  for (const r of references) { await mkdir(join(snapshotDir, "refs", r.name, ".."), { recursive: true, mode: 0o700 }); await writeFile(join(snapshotDir, "refs", r.name), r.bytes, { flag: "wx", mode: 0o600 }); }
  // replay pass: exactly what BUILD will do
  const loaded = { ...(await loadSnapshotFiles(snapshotDir)), range: { since: plan.since, until: plan.until }, createdAt };
  const misses = [];
  const replay = snapshotSlots(loaded, { misses, analysis: null, snapshotDir, createdAt });
  const replayed = await probe(replay.slots);
  const metrics = await replay.metrics();
  await writeFile(join(snapshotDir, "02-metrics.json"), JSON.stringify(metrics, null, 1), { flag: "wx", mode: 0o600 });
  const failedCalls = records.filter((r) => "error" in r).map((r) => `${r.path}: ${r.error}`.slice(0, 200));
  const slotProblems = Object.entries({ ...recorded, ...replayed }).filter(([k, v]) => v !== "ok" && !(k === "02" && /analysis_input_missing/.test(v))).map(([k, v]) => `${k}: ${v}`);
  const perfStatus = metrics.sourceStatus;
  const partial = Object.values(perfStatus).some((x) => x !== "OK") || !crm?.welcome || crm.welcome.status !== "COMPLETE";
  const failure = guard ? await Promise.resolve(guard()).then((f) => f && scrubString(f)) : null; // run-level failure (blocked token refresh, production file changed)
  const state = failure || failedCalls.length || slotProblems.length || misses.length ? "SNAPSHOT_FAILED" : partial ? "SNAPSHOT_PARTIAL" : "SNAPSHOT_READY";
  const fileList = {};
  for (const n of await listFiles(snapshotDir)) { const b = await readFile(join(snapshotDir, n)); fileList[n] = { sha256: sha256(b), bytes: b.length }; }
  const manifest = { schema: SNAPSHOT_SCHEMA, kind: "weekly-report-package-snapshot", since: plan.since, until: plan.until, createdAt, state,
    calls: records.length, ...(failure ? { failure } : {}), failedCalls, slotProblems, misses, sources: perfStatus, welcome: crm?.welcome?.status ?? "UNAVAILABLE", files: fileList };
  manifest.snapshotId = snapshotIdOf(manifest);
  await writeFile(join(snapshotDir, "snapshot.json"), JSON.stringify(manifest, null, 1), { flag: "wx", mode: 0o600 });
  return { ...manifest, snapshotDir };
}
const snapshotIdOf = (m) => sha256(JSON.stringify([m.schema, m.since, m.until, m.createdAt, Object.entries(m.files).sort(([a], [b]) => (a < b ? -1 : 1)).map(([n, f]) => [n, f.sha256])])).slice(0, 32);
async function listFiles(dir) { return (await readdir(dir, { recursive: true, withFileTypes: true })).filter((d) => d.isFile()).map((d) => join(d.parentPath ?? d.path, d.name).slice(dir.length + 1)).filter((n) => n !== "snapshot.json").sort(); }
async function loadSnapshotFiles(dir) {
  const j = async (n) => JSON.parse(await readFile(join(dir, n), "utf8"));
  return { records: await j("fetches.json"), work: await j("work.json"), welcome: await j("welcome.json"), inputs: await j("inputs.json"), template: await readFile(join(dir, "template.xlsx")) };
}
// Slots and the metrics function of a loaded snapshot. now = snapshot time, so query times in the metrics stay the same.
function snapshotSlots(loaded, { misses, analysis, snapshotDir, createdAt = null }) {
  const at = createdAt ? () => new Date(createdAt) : () => new Date(loaded.createdAt ?? 0);
  const fetchers = withPaths(replayFetches(loaded.records, misses), loaded.inputs.fetcherPaths ?? [], misses);
  fetchers.metaIssuedDir = join(snapshotDir, "refs", "meta-ads-weekly");
  const shared = shareFetches(fetchers);
  const crm = { welcome: loaded.welcome, minCohort: loaded.inputs.config.minCohort ?? undefined, welcomeReason: loaded.inputs.welcomeReason ?? undefined };
  const work = { template: loaded.template, templateSha256: loaded.inputs.templateSha256, filePrefix: loaded.inputs.config.workPrefix, snapshot: async () => structuredClone(loaded.work) };
  const slots = packageSlots({ fetchers: shared, work, analysis, campaignPurposes: loaded.inputs.campaignPurposes, crm, now: at });
  const metrics = async () => {
    const range = loaded.range;
    const perf = await collectPerformance({ range, fetchers: shared, now: at() });
    const metrics = await extractBriefMetrics({ perf, fetchers: shared, campaignPurposes: loaded.inputs.campaignPurposes, crm });
    return Object.defineProperty(metrics, "sourceStatus", { value: Object.fromEntries(["meta", "naver", "instagram"].map((k) => [k, perf[k]?.status ?? null])), enumerable: false });
  };
  return { slots, metrics, fetchers };
}

// BUILD: checks the snapshot (schema, every file sha256, id, period), the analysis (same snapshot id, reviewedMetrics),
// replays the recorded metrics (must equal 02-metrics.json), then runs the package from the snapshot only.
export async function runBuild({ snapshotDir, analysis, stageDir, wallClock = () => new Date() }) {
  const m = JSON.parse(await readFile(join(snapshotDir, "snapshot.json"), "utf8"));
  if (m.schema !== SNAPSHOT_SCHEMA || m.kind !== "weekly-report-package-snapshot") throw new Error(`snapshot_schema_unsupported ${m.schema}`);
  const present = await listFiles(snapshotDir);
  const expected = Object.keys(m.files).sort();
  if (JSON.stringify(present) !== JSON.stringify(expected)) throw new Error(`snapshot_files_changed ${present.filter((x) => !expected.includes(x)).concat(expected.filter((x) => !present.includes(x))).slice(0, 5).join(",")}`);
  for (const n of expected) if (sha256(await readFile(join(snapshotDir, n))) !== m.files[n].sha256) throw new Error(`snapshot_sha256_mismatch ${n}`);
  if (snapshotIdOf(m) !== m.snapshotId) throw new Error("snapshot_id_mismatch");
  if (!["SNAPSHOT_READY", "SNAPSHOT_PARTIAL"].includes(m.state)) throw new Error(`snapshot_not_buildable ${m.state}`);
  if (analysis?.snapshotId !== m.snapshotId) throw new Error(`analysis_snapshot_mismatch ${analysis?.snapshotId ?? "missing"} != ${m.snapshotId}`);
  if (!analysis.reviewedMetrics || !Object.keys(analysis.reviewedMetrics).length) throw new Error("analysis_reviewed_metrics_missing");
  const loaded = { ...(await loadSnapshotFiles(snapshotDir)), range: { since: m.since, until: m.until }, createdAt: m.createdAt };
  const misses = [];
  const snap = snapshotSlots(loaded, { misses, analysis, snapshotDir, createdAt: m.createdAt });
  const metrics = await snap.metrics();
  const stored = JSON.parse(await readFile(join(snapshotDir, "02-metrics.json"), "utf8"));
  if (JSON.stringify(metrics) !== JSON.stringify(stored)) throw new Error("snapshot_metrics_not_reproduced");
  const result = await runWeeklyPackage({ range: loaded.range, config: loaded.inputs.config, entries: loaded.inputs.entries, campaignPurposes: loaded.inputs.campaignPurposes,
    stageDir, now: () => new Date(m.createdAt), wallClock, slots: snap.slots,
    guard: async () => (misses.length ? `SNAPSHOT_REQUEST_MISSING ${misses.slice(0, 3).join("; ")}` : null) });
  if (result.runDir && result.state !== "BLOCKED") {
    const build = { snapshotId: m.snapshotId, snapshotDir, analysisSha256: sha256(JSON.stringify(analysis)), analysisVersion: analysis.version ?? null, builtAt: wallClock().toISOString() };
    await writeFile(join(result.runDir, "build.json"), JSON.stringify(build, null, 1), { flag: "wx", mode: 0o600 });
    return { ...result, build };
  }
  return result;
}

export { previousWeekRange };
