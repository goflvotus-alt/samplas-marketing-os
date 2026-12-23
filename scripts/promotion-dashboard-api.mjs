// PROMOTION ANALYTICS STEP 5-B: read-only dashboard API over the stored campaign ledger and the live STEP 3/STEP 4
// engines. GET only. No route here writes: the store is opened read-only (openAnalyticsStoreReadOnly), never created,
// and no snapshot or baseline is saved. Responses carry aggregates only: no member, order or issue ID, no audience row,
// no raw order, no credential and no internal error text.
//
//   GET /api/promotion-analytics/campaigns                       registered campaigns (store only)
//   GET /api/promotion-analytics/campaigns/:id                   campaign, coupon terms, audience, initial BASELINE (store only)
//   GET /api/promotion-analytics/campaigns/:id/observation       current coupon (STEP 3) and CRM (STEP 4) figures (live Cafe24 GET)
//   GET /api/promotion-analytics/campaigns/:id/history           stored BASELINE and performance snapshots (store only)
//   GET /api/promotion-analytics/campaigns/welcome-signup/daily[?day=YYYY-MM-DD]
//                                                                one KST day of the WELCOME daily collection: scheduler run
//                                                                state, that day's DAILY snapshot and stored issue counts
//
// Access is decided by the caller-supplied authorized(req) (server.mjs: real loopback, operator session or the
// configured internal Basic credential). It is checked on every request, so API_READ_AUTH=off never opens it.
import { AnalyticsError, BASELINE_FIELDS, analyticsStorePath, audienceSummary, baselineMemberCounts, campaignAudience, getCampaign, openAnalyticsStoreReadOnly,
  reportingPoints, snapshotHistory } from "./promotion-analytics.mjs";
import { CALC_VERSION as BASELINE_CALC_VERSION } from "./promotion-analytics-ops.mjs";
import { PERFORMANCE_FIELDS, collectCouponPerformance, performancePayload } from "./promotion-performance.mjs";
import { CRM_FIELDS, DEFAULT_FOLLOW_UP_DAYS, collectCrmConversion, crmPayload, initialBaselineStatus } from "./promotion-crm-performance.mjs";
import { ToolError, createUpstream } from "./mcp/upstream.mjs";
import { CALC_VERSION as WELCOME_CALC_VERSION, CALC_VERSIONS as WELCOME_CALC_VERSIONS, LIVE_VERIFICATION as WELCOME_LIVE_VERIFICATION, WELCOME, WINDOWS as WELCOME_WINDOWS, MILESTONES as WELCOME_MILESTONES, kstDay } from "./welcome-performance.mjs";
import { RUN_AFTER_KST, parseWelcomeConfig } from "./welcome-daily-scheduler.mjs";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const PROMOTION_DASHBOARD_PREFIX = "/api/promotion-analytics/";
// Small campaigns only (STEP 6 owns large collection). Calls count real upstream GETs; reads served from the shared
// order memo do not count. A refused call is a failed read, so the engines report PARTIAL, never a final value.
export const DASHBOARD_LIMITS = { maxCustomers: 20, maxUpstreamCalls: 300, maxDurationMs: 90_000 };

const ID = /^[A-Za-z0-9_-]{3,64}$/;
const STORE_SOURCE = "promotion-analytics store (read-only)";
const LIVE_SOURCE = "cafe24 GET via /api/coupon-director and /api/member-director (live); promotion-analytics store (read-only)";
const DAY = 86_400_000;
const iso = t => new Date(t).toISOString();
const pick = (obj, keys) => obj && typeof obj === "object" ? Object.fromEntries(keys.filter(k => Object.hasOwn(obj, k)).map(k => [k, obj[k]])) : null;
const CAMPAIGN_LIST_FIELDS = ["campaignId", "campaignName", "campaignType", "campaignStatus", "campaignStartAt", "campaignEndAt"];
const CAMPAIGN_FIELDS = [...CAMPAIGN_LIST_FIELDS, "objective", "primaryKpi", "secondaryKpis", "baselinePeriod", "reportingWindows", "createdAt", "updatedAt"];
const AUDIENCE_FIELDS = ["audienceStatus", "issuedCouponCount", "uniqueCustomerCount", "testIssueCount", "excludedIssueCount"];
// couponTermsOf (coupon-write-flow.mjs) keys; notifications are left out.
const TERMS_FIELDS = ["couponNo", "name", "benefit", "amountBasis", "minPurchase", "sites", "scope", "products", "categories", "memberGrade", "period",
  "perMember", "perOrder", "download"];
const SNAPSHOT_PAYLOAD_FIELDS = [...new Set([...BASELINE_FIELDS, ...PERFORMANCE_FIELDS, ...CRM_FIELDS])];
// welcome-performance aggregate() keys: cohort and transaction figures are counts and sums only (no member ID).
const WELCOME_PAYLOAD_FIELDS = ["from", "to", "cohort", "transaction", "allSignupsReference", "financialStatus", "netSales", "causalLift"];
const READ_ORDER = ["COMPLETE", "PARTIAL", "UNAVAILABLE"];
const CALC_ORDER = ["COMPLETE", "UNVERIFIED", "PARTIAL", "INCONSISTENT", "UNAVAILABLE"];
const worst = (order, values) => values.reduce((a, b) => (order.indexOf(b) > order.indexOf(a) ? b : a), order[0]);

class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
const meta = ({ source = STORE_SOURCE, asOf = null, collectedAt = null, readCompleteness = "COMPLETE", completeness = "COMPLETE", unverified = [] } = {}) =>
  ({ source, asOf, collectedAt, readCompleteness, completeness, unverified });

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}
const failure = (res, status, error) => send(res, status, { ok: false, error, data: null,
  meta: meta({ source: null, readCompleteness: "UNAVAILABLE", completeness: "UNAVAILABLE", unverified: [error] }) });

// Opens the existing store read-only; a missing store or a schema mismatch is UNAVAILABLE, never created or migrated.
function withStore(storePath, fn) {
  let db;
  try { db = openAnalyticsStoreReadOnly(storePath); }
  catch (e) {
    if (e instanceof AnalyticsError && e.code === "NOT_FOUND") throw new HttpError(503, "STORE_UNAVAILABLE");
    if (e instanceof AnalyticsError && e.code === "CONFLICT") throw new HttpError(503, "STORE_SCHEMA_MISMATCH");
    throw new HttpError(503, "STORE_UNAVAILABLE");
  }
  try { return fn(db); } finally { db.close(); }
}
function campaignOf(db, id) {
  const c = getCampaign(db, id);
  if (!c) throw new HttpError(404, "CAMPAIGN_NOT_FOUND");
  return c;
}

function listCampaigns(db, at) {
  const ids = db.prepare("SELECT campaign_id FROM campaigns ORDER BY campaign_id").all().map(r => r.campaign_id);
  return ids.map(id => ({ ...pick(getCampaign(db, id), CAMPAIGN_LIST_FIELDS), audienceSummary: pick(audienceSummary(db, id, { asOf: at }), AUDIENCE_FIELDS) }));
}

// Initial BASELINE: revision 1 of the BASELINE snapshot and the first stored status of each member (never changed here).
// Its own limits (snapshot state, UNVERIFIED members, counts that disagree, customers without or beyond a
// classification) give its completeness; partial counts are kept. status: STORED (verified) or the worst state.
function baselineOf(db, id) {
  const revisions = snapshotHistory(db, id, "BASELINE", BASELINE_CALC_VERSION);
  const first = revisions[0] ?? null;
  if (!first) return { status: "UNAVAILABLE", completeness: "UNAVAILABLE", unverified: ["BASELINE not stored"], calcVersion: BASELINE_CALC_VERSION, revision: null,
    revisionCount: 0, asOf: null, collectedAt: null, readCompleteness: null, snapshotCompleteness: null, payload: null, initialMemberStatus: null,
    missingClassificationCount: null, extraClassificationCount: null };
  const p = pick(first.payload, BASELINE_FIELDS);
  const counts = baselineMemberCounts(db, id, BASELINE_CALC_VERSION, "initial");
  const total = counts.BUYER + counts.NON_BUYER + counts.UNVERIFIED;
  const classified = new Set(initialBaselineStatus(db, id, BASELINE_CALC_VERSION).keys());
  const customers = new Set(campaignAudience(db, id).filter(r => r.classification === "CUSTOMER").map(r => r.memberId));
  const missing = [...customers].filter(m => !classified.has(m)).length, extra = [...classified].filter(m => !customers.has(m)).length;
  const issues = [];
  const add = (state, reason) => issues.push([state, reason]);
  if (first.readCompleteness !== "COMPLETE") add("PARTIAL", `initial BASELINE snapshot read is ${first.readCompleteness}`);
  if (first.completeness !== "COMPLETE") add(CALC_ORDER.includes(first.completeness) ? first.completeness : "UNVERIFIED", `initial BASELINE snapshot is ${first.completeness}`);
  if (!total) add("UNVERIFIED", "BASELINE member statuses not stored");
  else {
    if (counts.UNVERIFIED) add("UNVERIFIED", "some customers have an UNVERIFIED initial BASELINE classification");
    if ((p.buyers != null && p.buyers !== counts.BUYER) || (p.nonBuyers != null && p.nonBuyers !== counts.NON_BUYER)) add("INCONSISTENT", "BASELINE snapshot and stored member statuses differ");
    if (p.uniqueCustomerCount != null && p.uniqueCustomerCount !== total) add("INCONSISTENT", "BASELINE uniqueCustomerCount differs from the initial classifications");
  }
  if (customers.size && (missing || extra)) add("INCONSISTENT", "initial classifications do not match the campaign customers");
  const completeness = worst(CALC_ORDER, ["COMPLETE", ...issues.map(([state]) => state)]);
  return { status: completeness === "COMPLETE" ? "STORED" : completeness, completeness, unverified: issues.map(([, r]) => r), calcVersion: BASELINE_CALC_VERSION,
    revision: first.revision, revisionCount: revisions.length, asOf: first.asOf, collectedAt: first.collectedAt, readCompleteness: first.readCompleteness,
    snapshotCompleteness: first.completeness, payload: p, initialMemberStatus: total ? counts : null,
    missingClassificationCount: customers.size ? missing : null, extraClassificationCount: customers.size ? extra : null };
}

function campaignDetail(db, id, now) {
  const c = campaignOf(db, id);
  const at = iso(now);
  const unverified = [];
  const coupons = db.prepare("SELECT coupon_no, terms_snapshot FROM campaign_coupons WHERE campaign_id = ? ORDER BY coupon_no").all(id)
    .map(r => { const t = r.terms_snapshot == null ? null : JSON.parse(r.terms_snapshot); return { couponNo: r.coupon_no, terms: t ? pick(t, TERMS_FIELDS) : null }; });
  if (coupons.some(k => !k.terms)) unverified.push("coupon terms not stored for a campaign coupon");
  const audience = pick(audienceSummary(db, id, { asOf: at }), AUDIENCE_FIELDS);
  if (audience.audienceStatus !== "IMPORTED") unverified.push("audience not imported");
  const baseline = baselineOf(db, id);
  if (baseline.status === "UNAVAILABLE") unverified.push("BASELINE not stored");
  else unverified.push(...baseline.unverified);
  const points = reportingPoints(c.campaignStartAt, c.reportingWindows).map(x => ({ ...x, reached: Date.parse(x.asOf) <= now }));
  const completeness = worst(CALC_ORDER, [unverified.length ? "UNVERIFIED" : "COMPLETE", baseline.status === "UNAVAILABLE" ? "UNVERIFIED" : baseline.completeness]);
  return { data: { campaign: pick(c, CAMPAIGN_FIELDS), coupons, audienceSummary: audience, baseline, reportingPoints: points },
    meta: meta({ asOf: at, collectedAt: at, completeness, unverified }) };
}

// Stored rows only: a point that was never collected is listed with stored false and no values, never as zero.
function history(db, id, now) {
  const c = campaignOf(db, id);
  const at = iso(now);
  const keys = db.prepare("SELECT DISTINCT point, calc_version FROM snapshots WHERE campaign_id = ? ORDER BY point, calc_version").all(id);
  const snapshots = keys.flatMap(k => snapshotHistory(db, id, k.point, k.calc_version).map(s => ({ point: k.point, calcVersion: k.calc_version, revision: s.revision,
    asOf: s.asOf, collectedAt: s.collectedAt, source: s.source, readCompleteness: s.readCompleteness, completeness: s.completeness, unverified: s.unverified,
    payload: pick(s.payload, WELCOME_CALC_VERSIONS.includes(k.calc_version) ? WELCOME_PAYLOAD_FIELDS : SNAPSHOT_PAYLOAD_FIELDS) })));
  const storedPoints = new Set(snapshots.map(s => s.point));
  const points = reportingPoints(c.campaignStartAt, c.reportingWindows).map(x => ({ ...x, reached: Date.parse(x.asOf) <= now, stored: storedPoints.has(x.point) }));
  return { data: { campaignId: id, snapshots, reportingPoints: points }, meta: meta({ collectedAt: at }) };
}

// Upstream wrapper: counts real GETs and refuses past the call or time budget (a ToolError, which the engines treat
// as a failed read). Order detail and order coupon rows are memoised so STEP 3 and STEP 4 share them; coupon and
// issue ledger reads are never memoised (collectLedger reads the coupon before and after the pages).
// One engine's ledger read, checked like collectLedger and computeCouponPerformance: the coupon read before and after
// the pages (exactly once each, unchanged), a readable issued_count, every page an array, the last page short, rows
// equal to issued_count, and valid, distinct issue numbers of this coupon. Only two verified reads can be SAME.
const ISSUE_PAGE = 100;
const ISSUE_NO = /^\d{1,40}$/;
const LEDGER_KEYS = ["issue_no", "member_id", "used_coupon", "used_date", "related_order_id"];
function verifiedLedger(e, couponNo) {
  if (!e || e.failed || e.coupons.length !== 2 || e.coupons.includes(null) || JSON.stringify(e.coupons[0]) !== JSON.stringify(e.coupons[1])) return null;
  const count = String(e.coupons[1].issued_count ?? "");
  if (!/^\d{1,15}$/.test(count) || !e.pages.length || e.pages.includes(null) || e.pages.at(-1).length >= ISSUE_PAGE) return null;
  const rows = e.pages.flat();
  const ids = rows.map(r => String(r?.issue_no ?? ""));
  if (rows.length !== Number(count) || new Set(ids).size !== ids.length || rows.some((r, i) => !ISSUE_NO.test(ids[i]) || String(r?.coupon_no ?? "") !== couponNo)) return null;
  return JSON.stringify([count, rows.map(r => JSON.stringify(LEDGER_KEYS.map(k => r?.[k] ?? null))).sort()]);
}
// Evidence of a difference without two verified reads: both first issued_counts readable and different, or one issue
// number read on both sides (once each) with different values.
function ledgerDiffers(a, b, couponNo) {
  const first = e => { const v = String(e?.coupons[0]?.issued_count ?? ""); return /^\d{1,15}$/.test(v) ? v : null; };
  if (first(a) !== null && first(b) !== null && first(a) !== first(b)) return true;
  const index = e => {
    const seen = new Map(), dup = new Set();
    for (const r of (e?.pages ?? []).filter(Boolean).flat()) {
      const id = String(r?.issue_no ?? "");
      if (!ISSUE_NO.test(id) || String(r?.coupon_no ?? "") !== couponNo) continue;
      if (seen.has(id)) dup.add(id); else seen.set(id, JSON.stringify(LEDGER_KEYS.map(k => r?.[k] ?? null)));
    }
    for (const id of dup) seen.delete(id);
    return seen;
  };
  const x = index(a), y = index(b);
  return [...x].some(([id, v]) => y.has(id) && y.get(id) !== v);
}
function ledgerAgreementOf(a, b, couponNo) {
  const ka = verifiedLedger(a, couponNo), kb = verifiedLedger(b, couponNo);
  if (ka !== null && kb !== null) return ka === kb ? "SAME" : "DIFFERENT";
  return ledgerDiffers(a, b, couponNo) ? "DIFFERENT" : "UNKNOWN";
}

// The budget belongs to one observation: a later request starts a new one.
// Ledger reads (coupon rows and issue pages) are also recorded per phase ("coupon" = STEP 3 panel, "crm" = STEP 4),
// in memory only, so the two independent reads of each coupon ledger can be compared after the observation.
const ISSUES_PATH = /^\/api\/coupon-director\/coupons\/(\d{1,30})\/issues$/;
function budgetedReader(up, { maxUpstreamCalls, deadline, now }) {
  const state = { calls: 0, refused: 0, phase: "coupon", ledgers: { coupon: new Map(), crm: new Map() } };
  const gate = name => (path, params) => {
    if (state.calls >= maxUpstreamCalls || now() > deadline) { state.refused++; return Promise.reject(new ToolError("UPSTREAM_UNAVAILABLE", "observation read budget reached")); }
    state.calls++;
    return up[name](path, params);
  };
  const raw = gate("getCouponJson");
  const coupon = (path, params) => {
    const no = path === "/api/coupon-director/coupons" ? String(params?.coupon_no ?? "") : ISSUES_PATH.exec(path)?.[1];
    if (!no) return raw(path, params);
    const book = state.ledgers[state.phase];
    const entry = book.get(no) ?? { coupons: [], pages: [], failed: false };
    book.set(no, entry);
    return raw(path, params).then(body => {
      if (path === "/api/coupon-director/coupons") {
        const rows = Array.isArray(body?.coupons) ? body.coupons.filter(c => String(c?.coupon_no) === no) : [];
        entry.coupons.push(rows.length === 1 ? rows[0] : null); // readCoupon's rule: the coupon exactly once
      } else entry.pages.push(Array.isArray(body?.issues) ? body.issues : null);
      return body;
    }, e => { entry.failed = true; throw e; });
  };
  const memo = new Map();
  return { state, reader: { getMemberJson: gate("getMemberJson"),
    getCouponJson: (path, params) => {
      if (!path.startsWith("/api/coupon-director/orders/")) return coupon(path, params);
      const key = `${path} ${JSON.stringify(params)}`;
      if (!memo.has(key)) memo.set(key, coupon(path, params).catch(e => { memo.delete(key); throw e; }));
      return memo.get(key);
    } } };
}

const engineView = (r, payload) => ({ asOf: r.asOf, collectedAt: r.collectedAt, readTiming: r.readTiming, readCompleteness: r.readCompleteness,
  completeness: r.completeness, unverified: r.unverified, performance: payload });

// Store part of an observation (closed before any network call); member IDs and audience rows stay with the caller.
export function readObservationInput(storePath, id) {
  return withStore(storePath, db => observationInputOf(db, id));
}
// The same reads on a connection the caller holds (the snapshot collector reads them in one read transaction together
// with its fingerprint).
export function observationInputOf(db, id) {
  const c = campaignOf(db, id);
  return { campaign: c, audience: campaignAudience(db, id), baselineStatus: initialBaselineStatus(db, id, BASELINE_CALC_VERSION), baseline: baselineOf(db, id) };
}

// Live part shared by the dashboard observation and the STEP 6-A performance snapshot collector: STEP 3 per coupon and
// STEP 4 CRM at one asOf, under one call and time budget, with the two independent coupon ledger reads compared.
// asOf is chosen by the caller (the dashboard: the start of the read; the collector: a reporting point). Returns the
// raw engine results (with internal IDs: never sent out) beside the combined states.
export async function collectLiveObservation({ campaign, audience, baselineStatus, upstream, now, limits, id, asOf, startedAt = now() }) {
  const t0 = startedAt;
  const window = { startAt: campaign.campaignStartAt, endAt: campaign.campaignEndAt };
  const customers = audience.filter(r => r.classification === "CUSTOMER");
  const customerCount = new Set(customers.map(r => r.memberId)).size;
  const { state, reader } = budgetedReader(upstream(), { maxUpstreamCalls: limits.maxUpstreamCalls, deadline: t0 + limits.maxDurationMs, now });
  // STEP 3 per coupon, kept apart (never added across coupons). A failed ledger read is UNAVAILABLE, not zero.
  const coupons = [];
  for (const couponNo of [...new Set(customers.map(r => String(r.couponNo)))].sort()) {
    try {
      const r = await collectCouponPerformance(reader, { couponNo, audience, window, asOf, now });
      coupons.push({ couponNo, result: r, ...engineView(r, performancePayload(r)) });
    } catch (e) {
      if (!(e instanceof AnalyticsError || e instanceof ToolError)) throw e;
      coupons.push({ couponNo, result: null, asOf, collectedAt: null, readTiming: null, readCompleteness: "UNAVAILABLE", completeness: "UNAVAILABLE",
        unverified: ["coupon issue ledger not read"], performance: null });
    }
  }
  state.phase = "crm";
  const crm = await collectCrmConversion(reader, { campaignId: id, audience, baselineStatus, window, asOf, now });
  // Elapsed time at the end as well: a call started before the deadline may finish after it (up to the upstream timeout).
  const elapsedMs = now() - t0;
  const timeExceeded = elapsedMs > limits.maxDurationMs;
  const budgetReached = state.refused > 0 || timeExceeded;
  // The coupon panel and the CRM attribution each read the coupon ledger (same asOf, separate reads). SAME: both reads
  // returned verified ledgers with identical issued counts and issue rows; DIFFERENT: evidence that the ledger changed
  // between them; UNKNOWN: a read failed or did not pass the ledger checks. Amount checks play no part here.
  const agreement = coupons.map(({ couponNo }) => ledgerAgreementOf(state.ledgers.coupon.get(couponNo), state.ledgers.crm.get(couponNo), couponNo));
  const ledgerAgreement = agreement.includes("DIFFERENT") ? "DIFFERENT" : agreement.includes("UNKNOWN") ? "UNKNOWN" : "SAME";
  const parts = [...coupons, { readCompleteness: crm.readCompleteness, completeness: crm.completeness, unverified: crm.unverified }];
  const unverified = [...new Set([...parts.flatMap(p => p.unverified), ...(state.refused > 0 ? ["observation read budget reached: figures are not final"] : []),
    ...(timeExceeded ? ["observation time limit exceeded: figures are not final"] : []),
    ...(ledgerAgreement === "DIFFERENT" ? ["coupon ledger differed between the coupon and CRM reads"] : []),
    ...(ledgerAgreement === "UNKNOWN" ? ["coupon ledger reads of the coupon and CRM engines could not be compared"] : [])])].sort();
  let readCompleteness = worst(READ_ORDER, parts.map(p => p.readCompleteness));
  let completeness = worst(CALC_ORDER, parts.map(p => p.completeness));
  if (budgetReached) { readCompleteness = worst(READ_ORDER, [readCompleteness, "PARTIAL"]); completeness = worst(CALC_ORDER, [completeness, "PARTIAL"]); }
  if (ledgerAgreement === "DIFFERENT") completeness = worst(CALC_ORDER, [completeness, "INCONSISTENT"]);
  if (ledgerAgreement === "UNKNOWN") completeness = worst(CALC_ORDER, [completeness, "UNVERIFIED"]);
  const collectedAt = [crm.collectedAt, ...coupons.map(k => k.collectedAt)].filter(Boolean).sort().at(-1);
  return { asOf, startedAt: iso(t0), collectedAt, coupons, crm, ledgerAgreement, readCompleteness, completeness, unverified,
    load: { customerCount, maxCustomers: limits.maxCustomers, upstreamCalls: state.calls, maxUpstreamCalls: limits.maxUpstreamCalls,
      elapsedMs, maxDurationMs: limits.maxDurationMs, timeExceeded, budgetReached } };
}

async function observe({ storePath, upstream, now, limits, id }) {
  const { campaign, audience, baselineStatus, baseline } = readObservationInput(storePath, id);
  // The BASELINE group state, beside (not inside) the current purchase figures.
  const baselineView = pick(baseline, ["status", "completeness", "unverified", "missingClassificationCount", "extraClassificationCount"]);
  const customers = audience.filter(r => r.classification === "CUSTOMER");
  const customerCount = new Set(customers.map(r => r.memberId)).size;
  const start = Date.parse(campaign.campaignStartAt), end = campaign.campaignEndAt == null ? null : Date.parse(campaign.campaignEndAt);
  const t0 = now();
  if (!customers.length) throw new HttpError(422, "AUDIENCE_NOT_IMPORTED");
  if (!baselineStatus.size) throw new HttpError(422, "BASELINE_NOT_STORED");
  if (end === null) throw new HttpError(422, "CAMPAIGN_END_NOT_SET");
  if (t0 < start) throw new HttpError(422, "CAMPAIGN_NOT_STARTED");
  if (t0 > end + DEFAULT_FOLLOW_UP_DAYS * DAY) throw new HttpError(422, "FOLLOW_UP_WINDOW_ENDED");
  if (customerCount > limits.maxCustomers) throw new HttpError(422, "CAMPAIGN_TOO_LARGE");
  // One point for both engines; no caller-supplied asOf.
  const live = await collectLiveObservation({ campaign, audience, baselineStatus, upstream, now, limits, id, asOf: iso(t0), startedAt: t0 });
  return { data: { campaignId: id, asOf: live.asOf, coupons: live.coupons.map(({ result, ...view }) => view), crm: engineView(live.crm, crmPayload(live.crm)),
    load: live.load, baseline: baselineView },
  meta: { ...meta({ source: LIVE_SOURCE, asOf: live.asOf, collectedAt: live.collectedAt, readCompleteness: live.readCompleteness, completeness: live.completeness, unverified: live.unverified }),
    collectionMode: "INDEPENDENT_LEDGER_READS_SAME_ASOF", ledgerAgreement: live.ledgerAgreement, baselineStatus: baselineView.status } };
}

// ---- WELCOME daily status (STEP 07-H-2) -------------------------------------------------------------------------------
// Read-only. Two separate records for one KST day, never mixed with another day:
//  - scheduler: the day's state file of the WELCOME daily scheduler, and its config (welcome-scheduler.json).
//  - snapshot: that day's DAILY:<day> snapshot. A revision whose asOf is the scheduler's collection asOf is SCHEDULED,
//    any other is MANUAL. reportable is true only for a SUCCEEDED scheduled run with a COMPLETE scheduled snapshot.
// The latest collection of any day is shown apart (latestCollection) and is never the day's result.
const DAY_FORMAT = /^\d{4}-\d{2}-\d{2}$/;
const RUN_STATES = ["RUNNING", "SUCCEEDED", "PARTIAL", "UNVERIFIED", "FAILED", "NEEDS_REVIEW"];
const CODE = /^[A-Z0-9_]{1,64}$/;
const safeCode = v => (typeof v === "string" && CODE.test(v) ? v : null);
const isIsoTime = v => typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : null;
const readText = path => { try { return { text: readFileSync(path, "utf8") }; } catch (e) { return e?.code === "ENOENT" ? { missing: true } : { unreadable: true }; } };

function welcomeScheduler(dir, day, now) {
  const cfg = readText(join(dir, "welcome-scheduler.json"));
  const parsed = cfg.text === undefined ? null : parseWelcomeConfig(cfg.text);
  const config = cfg.missing ? "ABSENT" : cfg.unreadable || parsed.error ? "INVALID" : parsed.enabled ? "ENABLED" : "DISABLED";
  const raw = readText(join(dir, "scheduler", "runs", WELCOME.campaignId, "daily", `${day}.json`));
  let state = null, problem = null;
  if (raw.unreadable) problem = "STATE_UNREADABLE";
  else if (raw.text !== undefined) {
    try { const s = JSON.parse(raw.text); if (s && s.day === day && RUN_STATES.includes(s.state)) state = s; else problem = "STATE_INVALID"; }
    catch { problem = "STATE_INVALID"; }
  }
  const scheduledAt = Date.parse(`${day}T${RUN_AFTER_KST}:00+09:00`);
  // DISABLED: no config or enabled false; CONFIG_INVALID and STATE_INVALID/UNREADABLE are never shown as NOT_RUN.
  const status = state ? state.state : problem ?? (config === "ENABLED" ? "NOT_RUN" : config === "INVALID" ? "CONFIG_INVALID" : "DISABLED");
  return { status, config, scheduledAt: iso(scheduledAt), scheduledTimePassed: now >= scheduledAt,
    code: safeCode(state?.code) ?? problem, startedAt: isIsoTime(state?.startedAt), endedAt: isIsoTime(state?.endedAt),
    collectionAsOf: isIsoTime(state?.result?.asOf), ledgerMode: safeCode(state?.result?.ledgerMode),
    reasons: Array.isArray(state?.result?.reasons) ? state.result.reasons.map(safeCode).filter(Boolean).slice(0, 20) : [] };
}

// Stored WELCOME issues issued up to the end of the day (KST), from the current store: counts only.
function welcomeIssues(db, day) {
  const none = { status: "NOT_COLLECTED", source: "welcome_members (current store)", totalIssues: null, testIssues: null, customerIssues: null,
    newIssues: null, newTestIssues: null, newCustomerIssues: null, missingFromLedgerIssues: null, issuedAtUnknownIssues: null };
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'welcome_members'").get()) return none;
  const start = Date.parse(`${day}T00:00:00+09:00`), end = start + DAY;
  const n = { ...none, status: "COLLECTED", totalIssues: 0, testIssues: 0, customerIssues: 0, newIssues: 0, newTestIssues: 0, newCustomerIssues: 0,
    missingFromLedgerIssues: 0, issuedAtUnknownIssues: 0 };
  for (const r of db.prepare("SELECT classification, issues FROM welcome_members").all()) {
    const test = r.classification === "TEST";
    for (const i of JSON.parse(r.issues)) {
      const t = Date.parse(i.issuedAt);
      if (!Number.isFinite(t)) { n.issuedAtUnknownIssues++; continue; }
      if (t >= end) continue;
      n.totalIssues++; test ? n.testIssues++ : n.customerIssues++;
      if (i.missing) n.missingFromLedgerIssues++;
      if (t >= start) { n.newIssues++; test ? n.newTestIssues++ : n.newCustomerIssues++; }
    }
  }
  return n;
}

// D+n conversion with its counts. DECIDED: a rate (0 is a real 0). NO_MATURED_MEMBERS: nobody has reached D+n.
// UNDECIDED: some matured member is undecided, so no rate. NOT_COLLECTED: no snapshot, or not a window of the engine.
function welcomeConversion(cohort) {
  const days = [...new Set([...WELCOME_WINDOWS, WELCOME_MILESTONES.at(-1)])];
  return Object.fromEntries(days.map(d => {
    const c = cohort?.conversionWithinDays?.[d];
    if (!c) return [`D+${d}`, { maturedMembers: null, convertedMembers: null, undecidedMembers: null, conversionRate: null, status: "NOT_COLLECTED" }];
    const status = c.conversionRate !== null ? "DECIDED" : c.maturedMembers === 0 ? "NO_MATURED_MEMBERS" : "UNDECIDED";
    return [`D+${d}`, { maturedMembers: c.maturedMembers, convertedMembers: c.convertedMembers, undecidedMembers: c.undecidedMembers, conversionRate: c.conversionRate, status }];
  }));
}

function welcomeDaily(db, dir, day, today, now) {
  const at = iso(now);
  const scheduler = welcomeScheduler(dir, day, now);
  // v2 (financial figures) first; a day stored only as v1 stays readable (its financial fields read null).
  const version = WELCOME_CALC_VERSIONS.toReversed().find(v => snapshotHistory(db, WELCOME.campaignId, `DAILY:${day}`, v).length) ?? WELCOME_CALC_VERSION;
  const revisions = snapshotHistory(db, WELCOME.campaignId, `DAILY:${day}`, version)
    .map(s => ({ ...s, origin: scheduler.collectionAsOf && s.asOf === scheduler.collectionAsOf ? "SCHEDULED" : "MANUAL" }));
  const chosen = revisions.find(s => s.origin === "SCHEDULED") ?? revisions.at(-1) ?? null;
  const latest = db.prepare(`SELECT point, calc_version FROM snapshots WHERE campaign_id = ? AND calc_version IN (${WELCOME_CALC_VERSIONS.map(() => "?").join(", ")})
    AND point LIKE 'DAILY:%' ORDER BY point DESC, calc_version DESC LIMIT 1`).get(WELCOME.campaignId, ...WELCOME_CALC_VERSIONS);
  const latestRev = latest ? snapshotHistory(db, WELCOME.campaignId, latest.point, latest.calc_version).at(-1) : null;
  const p = chosen?.payload ?? null;
  const c = p?.cohort ?? null;
  const reportable = scheduler.status === "SUCCEEDED" && chosen?.origin === "SCHEDULED" && chosen.completeness === "COMPLETE";
  const data = {
    reportDay: day, isToday: day === today, reportable,
    scheduler,
    snapshot: chosen ? { point: `DAILY:${day}`, revision: chosen.revision, origin: chosen.origin, asOf: chosen.asOf, collectedAt: chosen.collectedAt,
      readCompleteness: chosen.readCompleteness, completeness: chosen.completeness, unverified: chosen.unverified,
      revisions: revisions.map(s => ({ revision: s.revision, origin: s.origin, asOf: s.asOf, completeness: s.completeness })) } : null,
    latestCollection: latestRev ? { day: latest.point.slice(6), revision: latestRev.revision, asOf: latestRev.asOf, completeness: latestRev.completeness } : null,
    issues: welcomeIssues(db, day),
    performance: {
      status: p ? "COLLECTED" : "NOT_COLLECTED", testMembersExcluded: true, cohortFrom: p?.from ?? null, cohortTo: p?.to ?? null,
      customerCohortMembers: c?.welcomeIssuedMembers ?? null, signupUnverifiedMembers: c?.signupUnverifiedMembers ?? null,
      firstPurchaseMembers: c?.firstPurchaseMembers ?? null, couponUsers: c?.couponUsers ?? null, couponUsageUndecided: c?.couponUsageUndecided ?? null,
      firstPurchaseAmountConfirmedSubtotal: c?.firstPurchaseAmountConfirmedSubtotal ?? null,
      discountConfirmedSubtotal: c?.discountConfirmedSubtotal ?? null, discountUnconfirmedUses: c?.discountUnconfirmedUses ?? null,
      financialStatus: p?.financialStatus ?? "UNVERIFIED", netSales: null,
      allSignups: p?.allSignupsReference ?? { value: null, status: "NOT_COLLECTED" },
      conversion: welcomeConversion(c),
      // Added fields (STEP 07-J-6). A: first purchase, B: coupon use, C: financial. null = not in this snapshot.
      firstPurchaseRateToDate: c?.firstPurchaseRateToDate ?? null,
      couponUsageRate: c?.couponUsageRate ?? null, couponUsageDenominator: c?.welcomeIssuedMembers ?? null,
      transactionCouponOrders: p?.transaction?.couponOrders ?? null,
      couponOrderPaid: c?.couponOrderPaid ?? null,
      financial: { discountConfirmedSubtotal: c?.discountConfirmedSubtotal ?? null, discountUnconfirmedUses: c?.discountUnconfirmedUses ?? null,
        // STEP 07-K-5 (welcome-cohort-v2). A sum is final only when financialStatus is COMPLETE; PARTIAL shows the
        // confirmed subtotal with the unconfirmed count. A v1 snapshot has none of these (null, UNVERIFIED).
        discountBurdenAfterClaims: c?.financial?.status === "COMPLETE" ? c.financial.discountBurdenConfirmedSubtotal : null,
        couponOrderNetSales: c?.financial?.status === "COMPLETE" ? c.financial.paidAfterClaimsConfirmedSubtotal : null,
        financialStatus: p?.financialStatus ?? "UNVERIFIED", calcVersion: chosen ? version : null, coupon: c?.financial ?? null,
        liveVerification: WELCOME_LIVE_VERIFICATION }
    }
  };
  return { data, meta: meta({ asOf: chosen?.asOf ?? null, collectedAt: at, readCompleteness: chosen ? chosen.readCompleteness : "UNAVAILABLE",
    completeness: chosen ? chosen.completeness : "UNAVAILABLE", unverified: chosen ? chosen.unverified : ["NO_SNAPSHOT_FOR_DAY"] }) };
}

// One live Cafe24 collection at a time per gate. A dashboard observation of the same campaign joins the running
// dashboard observation (key and joinable equal); anything else is refused while one runs: never queued and never
// merged, so two different asOf are never one run. The STEP 6-A snapshot collector uses the same gate (not joinable).
export function createObservationGate() {
  let running = null;
  return {
    run(key, joinable, fn) {
      if (running) return joinable && running.joinable && running.key === key ? running.promise : null;
      const promise = Promise.resolve().then(fn).finally(() => { if (running?.promise === promise) running = null; });
      running = { key, joinable, promise };
      return promise;
    }
  };
}

// One observation at a time: a second request for the same campaign joins the running one; another campaign, or a
// snapshot collection on the same gate, is refused (429) until it ends.
export function createPromotionDashboardApi({ authorized, storePath, upstream, now = Date.now, limits = DASHBOARD_LIMITS, log = () => {}, gate = createObservationGate() }) {
  return async function handle(req, res, url) {
    try {
      if (typeof authorized !== "function" || authorized(req) !== true) return failure(res, 401, "UNAUTHORIZED");
      if (req.method !== "GET") { res.setHeader("Allow", "GET"); return failure(res, 405, "METHOD_NOT_ALLOWED"); }
      const parts = url.pathname.slice(PROMOTION_DASHBOARD_PREFIX.length).split("/");
      const welcomeDailyRoute = parts.length === 3 && parts[0] === "campaigns" && parts[1] === WELCOME.campaignId && parts[2] === "daily";
      const queryKeys = [...url.searchParams.keys()];
      if (queryKeys.length && !(welcomeDailyRoute && queryKeys.length === 1 && queryKeys[0] === "day")) return failure(res, 400, "QUERY_NOT_ACCEPTED");
      if (parts[0] !== "campaigns" || parts.length > 3 || (parts.length === 3 && !["observation", "history"].includes(parts[2]) && !welcomeDailyRoute)) return failure(res, 404, "NOT_FOUND");
      if (welcomeDailyRoute) {
        const today = kstDay(now());
        const day = url.searchParams.get("day") ?? today;
        const dayStart = Date.parse(`${day}T00:00:00+09:00`);
        if (!DAY_FORMAT.test(day) || !Number.isFinite(dayStart) || kstDay(dayStart) !== day || day > today) return failure(res, 400, "INVALID_DAY");
        return send(res, 200, { ok: true, ...withStore(storePath, db => welcomeDaily(db, dirname(storePath), day, today, now())) });
      }
      if (parts.length === 1) {
        const at = iso(now());
        return send(res, 200, { ok: true, data: { campaigns: withStore(storePath, db => listCampaigns(db, at)) }, meta: meta({ asOf: at, collectedAt: at }) });
      }
      const id = parts[1];
      if (!ID.test(id)) return failure(res, 400, "INVALID_CAMPAIGN_ID");
      if (parts.length === 2) return send(res, 200, { ok: true, ...withStore(storePath, db => campaignDetail(db, id, now())) });
      if (parts[2] === "history") return send(res, 200, { ok: true, ...withStore(storePath, db => history(db, id, now())) });
      const promise = gate.run(`dashboard:${id}`, true, () => observe({ storePath, upstream, now, limits, id }));
      if (!promise) return failure(res, 429, "OBSERVATION_BUSY");
      return send(res, 200, { ok: true, ...(await promise) });
    } catch (e) {
      if (e instanceof HttpError) return failure(res, e.status, e.code);
      log({ route: "promotion-analytics", error: e?.name ?? "Error" }); // no message: it may carry paths or IDs
      return failure(res, 500, "INTERNAL_ERROR");
    }
  };
}

// server.mjs wiring: the production store path and the loopback upstream with the existing read credentials (same as
// the promotion-analytics CLI). No new environment variable.
// The gate is the server's one observation gate, shared with the STEP 6-B snapshot scheduler.
export const promotionUpstreamFromEnv = ({ env, port }) => () => createUpstream({ baseUrl: env.MCP_UPSTREAM_BASE_URL || `http://127.0.0.1:${port}`,
  couponCredential: env.COUPON_READ_BASIC_AUTH || "", memberCredential: env.MEMBER_READ_BASIC_AUTH || "" });
export const promotionDashboardFromEnv = ({ env, port, workDir, authorized, log, gate }) => createPromotionDashboardApi({ authorized, log, gate,
  storePath: analyticsStorePath(workDir), upstream: promotionUpstreamFromEnv({ env, port }) });
