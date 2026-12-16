// PROMOTION ANALYTICS STEP 6-A: collect one D+n reporting point of a campaign through the existing STEP 3 (coupon) and
// STEP 4 (CRM) engines and store both results as snapshots in one transaction, only when everything is verified.
//
// Not a scheduler and not an HTTP route: STEP 6-B calls collectPerformanceSnapshot at a point's time. Nothing here
// is started by the server, and no caller value other than the campaign and the point is accepted (the asOf is the
// point's own time from reportingPoints, never "now" and never a caller time).
//
// Order of work:
//   1. Read the store (read-only, closed before any network call); refuse what may not be collected.
//   2. Collect live through collectLiveObservation (shared with the dashboard observation) on the shared gate.
//   3. Check every save condition on the results (outside any write transaction).
//   4. Open the store for writing and, inside one IMMEDIATE transaction, re-check that campaign, audience, BASELINE and
//      the point's snapshots are unchanged, then save the coupon and the CRM snapshot. Any failure rolls back both.
//
// Saved: the allowlisted aggregates of performancePayload / crmPayload only. The result returned to the caller carries
// fixed codes and counts only (no member, issue or order ID, no raw response, no error text).
import { createHash } from "node:crypto";
import { AnalyticsError, getCampaign, openAnalyticsStore, openAnalyticsStoreReadOnly, reportingPoints, saveSnapshot, tx } from "./promotion-analytics.mjs";
import { CALC_VERSION as BASELINE_CALC_VERSION } from "./promotion-analytics-ops.mjs";
import { CALC_VERSION as COUPON_CALC_VERSION, COLLECT_GRACE_MS, savePerformanceSnapshot } from "./promotion-performance.mjs";
import { CALC_VERSION as CRM_CALC_VERSION, DEFAULT_FOLLOW_UP_DAYS, crmPayload } from "./promotion-crm-performance.mjs";
import { DASHBOARD_LIMITS, collectLiveObservation, observationInputOf } from "./promotion-dashboard-api.mjs";

export const SNAPSHOT_SOURCE = "promotion-snapshot-collect (cafe24 GET via coupon-director and member-director gateways)";
export const COLLECTABLE_STATUSES = ["ACTIVE", "ENDED"];
const ID = /^[A-Za-z0-9_-]{3,64}$/;
// Canonical form only, as reportingPoints writes it (D+7, never D+07 / D+007): one point, one storage key.
const POINT = /^D\+(0|[1-9]\d{0,2})$/;
const ORDER_ID_TEXT = /\d{8}-\d{7}/;
const DAY = 86_400_000;
const iso = t => new Date(t).toISOString();
const sha = v => createHash("sha256").update(JSON.stringify(v)).digest("hex");

// Required aggregates: null in any of these means the figure is missing, so nothing is saved. Fields left out (repeat
// rates, averages, medians, net sales with a canceled order, ...) may be null for a normal reason and keep that meaning.
const COUPON_REQUIRED = ["issuedCouponCount", "uniqueCustomerCount", "usedCouponCount", "unusedCouponCount", "unknownUsageCount", "uniqueCouponUsers",
  "couponUsageRate", "linkedCouponOrderCount", "validCouponOrderCount", "uniqueCouponOrderCustomers", "unlinkedUsedCouponCount", "canceledCouponOrderCount",
  "partialClaimOrderCount", "unverifiedOrderCount", "couponOrderPaidAmount", "couponOrderPaidAmountConfirmedSubtotal", "actualCouponDiscountAmount"];
const CRM_REQUIRED = ["eligibleCustomerCount", "observedCustomerCount", "unverifiedCustomerCount", "purchasingCustomerCount", "nonPurchasingCustomerCount",
  "purchaseConversionRate", "validOrderCount", "campaignAudiencePaidAmount", "firstCampaignPurchaseCustomerCount"];
const CRM_STATUSES = ["purchaseStatus", "orderHistoryStatus", "attributionStatus", "financialStatus", "repeatStatus"];

class Refused extends Error {
  constructor(code, reasons = []) { super(code); this.code = code; this.reasons = reasons; }
}
const refuse = (code, reasons) => { throw new Refused(code, reasons); };

// Everything the collection depends on, for the before/after comparison: the campaign row, its coupons, its audience
// rows and their changes, every baseline_members row and the BASELINE snapshots, and this point's performance rows.
// Read with the same SQL on the read-only and on the write connection.
function fingerprint(db, campaignId, point) {
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  return sha([
    all("SELECT * FROM campaigns WHERE campaign_id = ?", campaignId),
    all("SELECT * FROM campaign_coupons WHERE campaign_id = ? ORDER BY coupon_no", campaignId),
    all("SELECT * FROM audience WHERE campaign_id = ? ORDER BY coupon_no, issue_no", campaignId),
    all("SELECT * FROM audience_changes WHERE from_campaign_id = ? OR to_campaign_id = ? ORDER BY rowid", campaignId, campaignId),
    all("SELECT * FROM baseline_members WHERE campaign_id = ? ORDER BY member_id, calc_version, revision", campaignId),
    all("SELECT * FROM snapshots WHERE campaign_id = ? AND point = 'BASELINE' ORDER BY calc_version, revision", campaignId),
    pointRows(db, campaignId, point)
  ]);
}
const pointRows = (db, campaignId, point) => db.prepare("SELECT calc_version, revision, as_of, source, read_completeness, completeness, payload_hash FROM snapshots WHERE campaign_id = ? AND point = ? AND calc_version IN (?, ?) ORDER BY calc_version, revision")
  .all(campaignId, point, COUPON_CALC_VERSION, CRM_CALC_VERSION);

// Existing rows of the point: none ("EMPTY"); exactly one coupon-usage-v1 and one crm-conversion-v1 row, each revision 1,
// written by this collector, read and calc COMPLETE, at the point's own asOf ("ALREADY_COLLECTED": never collected
// again); anything else (one side only, another source, not COMPLETE, a later revision, another asOf) is left for a
// person ("NEEDS_REVIEW"), never overwritten, deleted, revised or repaired here.
function pointState(rows, asOf) {
  if (!rows.length) return "EMPTY";
  const done = v => {
    const of = rows.filter(r => r.calc_version === v);
    return of.length === 1 && of[0].revision === 1 && of[0].source === SNAPSHOT_SOURCE && of[0].read_completeness === "COMPLETE" &&
      of[0].completeness === "COMPLETE" && of[0].as_of === asOf;
  };
  return rows.length === 2 && done(COUPON_CALC_VERSION) && done(CRM_CALC_VERSION) ? "ALREADY_COLLECTED" : "NEEDS_REVIEW";
}

// The analysis input, the point's rows and the fingerprint, read on one read-only connection inside one read
// transaction (one consistent snapshot of the store), which ends and is closed before any network call.
function readStore(storePath, campaignId, point) {
  let db;
  try { db = openAnalyticsStoreReadOnly(storePath); } catch (e) { refuse(e instanceof AnalyticsError && e.code === "CONFLICT" ? "STORE_SCHEMA_MISMATCH" : "STORE_UNAVAILABLE"); }
  try {
    db.exec("BEGIN");
    try {
      if (!getCampaign(db, campaignId)) refuse("CAMPAIGN_NOT_FOUND");
      return { input: observationInputOf(db, campaignId), rows: pointRows(db, campaignId, point), print: fingerprint(db, campaignId, point) };
    } finally { db.exec("COMMIT"); }
  } finally { db.close(); }
}

// The point's time; the point must be one of the campaign's reporting points in the exact form reportingPoints gives.
function pointAsOf(campaign, point) {
  const days = Number(POINT.exec(point)[1]);
  if (!campaign.reportingWindows.includes(days)) refuse("POINT_NOT_A_REPORTING_POINT");
  const at = reportingPoints(campaign.campaignStartAt, [days])[0];
  if (at.point !== point) refuse("INVALID_POINT");
  return at.asOf;
}

// Limits: each a positive safe integer, at most the approved DASHBOARD_LIMITS. Only these three are passed on.
function checkLimits(limits) {
  if (!limits || typeof limits !== "object") refuse("INVALID_LIMITS");
  const out = {};
  for (const k of ["maxCustomers", "maxUpstreamCalls", "maxDurationMs"]) {
    const v = limits[k];
    if (!Number.isSafeInteger(v) || v <= 0) refuse("INVALID_LIMITS");
    if (v > DASHBOARD_LIMITS[k]) refuse("LIMITS_ABOVE_APPROVED");
    out[k] = v;
  }
  return out;
}

// A clock reading: a finite number, else the run stops.
function read(now) {
  const t = now();
  if (typeof t !== "number" || !Number.isFinite(t)) refuse("INVALID_TIME");
  return t;
}

// Store-side conditions, before any network call.
function plan({ campaign, audience, baselineStatus, baseline }, asOf, limits) {
  if (!COLLECTABLE_STATUSES.includes(campaign.campaignStatus)) refuse("CAMPAIGN_STATUS_NOT_COLLECTABLE");
  if (campaign.campaignEndAt == null) refuse("CAMPAIGN_END_NOT_SET");
  if (Date.parse(asOf) > Date.parse(campaign.campaignEndAt) + DEFAULT_FOLLOW_UP_DAYS * DAY) refuse("POINT_AFTER_FOLLOW_UP_WINDOW");
  // Single-coupon campaigns only: the snapshot key (campaign, point, calc version) holds one coupon result.
  if (campaign.coupons.length === 0) refuse("NO_COUPON_CAMPAIGN");
  if (campaign.coupons.length > 1) refuse("MULTI_COUPON_CAMPAIGN");
  const couponNo = campaign.coupons[0].couponNo;
  const customers = audience.filter(r => r.classification === "CUSTOMER");
  if (!customers.length) refuse("AUDIENCE_NOT_IMPORTED");
  if (customers.some(r => String(r.couponNo) !== couponNo)) refuse("AUDIENCE_OUTSIDE_CAMPAIGN_COUPON");
  if (new Set(customers.map(r => r.memberId)).size > limits.maxCustomers) refuse("CAMPAIGN_TOO_LARGE");
  if (baseline.status !== "STORED" || !baselineStatus.size) refuse("BASELINE_NOT_VERIFIED");
}

// Timing of a whole run against the point: AT_POINT / WITHIN_GRACE inside [asOf, asOf + grace], else LATE.
const timing = (t, asOf) => (t < asOf ? "EARLY" : t - asOf === 0 ? "AT_POINT" : t - asOf <= COLLECT_GRACE_MS ? "WITHIN_GRACE" : "LATE");

// Result-side conditions (all must hold). Reasons are fixed codes.
function verdict(live, couponNo, asOf, startedAt, endedAt, maxDurationMs = DASHBOARD_LIMITS.maxDurationMs) {
  const reasons = [];
  const no = c => reasons.push(c);
  if (timing(startedAt, asOf) === "LATE" || timing(endedAt, asOf) === "LATE") no("COLLECTION_LATE");
  // A clock that went back (end before start, or back before the point) is no proof of the read time.
  if (endedAt < startedAt || timing(startedAt, asOf) === "EARLY" || timing(endedAt, asOf) === "EARLY") no("CLOCK_WENT_BACKWARDS");
  if (endedAt - startedAt > maxDurationMs) no("TIME_EXCEEDED");
  if (live.coupons.length !== 1 || live.coupons[0].couponNo !== couponNo || !live.coupons[0].result) no("COUPON_RESULT_MISSING");
  const coupon = live.coupons[0]?.result ?? null, crm = live.crm;
  for (const [name, r] of [["COUPON", coupon], ["CRM", crm]]) {
    if (!r) continue;
    if (Date.parse(r.asOf) !== asOf) no(`${name}_ASOF_MISMATCH`);
    if (!["AT_POINT", "WITHIN_GRACE"].includes(r.readTiming)) no(`${name}_READ_LATE`);
    if (r.readCompleteness !== "COMPLETE") no(`${name}_READ_${r.readCompleteness}`);
    if (r.completeness !== "COMPLETE") no(`${name}_${r.completeness}`);
  }
  if (live.readCompleteness !== "COMPLETE") no(`READ_${live.readCompleteness}`);
  if (live.completeness !== "COMPLETE") no(`OVERALL_${live.completeness}`);
  if (live.ledgerAgreement !== "SAME") no(`LEDGER_${live.ledgerAgreement}`);
  if (live.load.budgetReached) no("BUDGET_REACHED");
  if (live.load.timeExceeded) no("TIME_EXCEEDED");
  if (coupon && (COUPON_REQUIRED.some(k => coupon.payload[k] == null) || coupon.payload.unknownUsageCount !== 0)) no("COUPON_FIGURES_MISSING");
  if (crm && (CRM_REQUIRED.some(k => crm.payload[k] == null) || crm.payload.unverifiedCustomerCount !== 0 || CRM_STATUSES.some(k => crm.payload[k] !== "COMPLETE"))) no("CRM_FIGURES_MISSING");
  return [...new Set(reasons)];
}

// Collects and stores one reporting point. Returns { status, code?, reasons?, campaignId, point, asOf?, ... } with
// status SAVED, NOT_DUE, ALREADY_COLLECTED, BUSY, REFUSED or NOT_SAVED. Throws only on an unexpected program error.
// expectedAsOf (optional, the STEP 6-B scheduler's planned time): a check only. The asOf used is always the one computed
// from the stored campaign; if the two differ the run is refused before any Cafe24 read, ALREADY_COLLECTED or write.
export async function collectPerformanceSnapshot({ storePath, upstream, gate, campaignId, point, now = Date.now, limits = DASHBOARD_LIMITS, expectedAsOf }) {
  const base = { campaignId, point };
  try {
    if (typeof campaignId !== "string" || !ID.test(campaignId)) refuse("INVALID_CAMPAIGN_ID");
    if (typeof point !== "string" || !POINT.test(point)) refuse("INVALID_POINT");
    if (!gate || typeof gate.run !== "function") refuse("GATE_REQUIRED");
    if (typeof now !== "function") refuse("INVALID_TIME");
    limits = checkLimits(limits);
    if (expectedAsOf !== undefined && (typeof expectedAsOf !== "string" || !Number.isFinite(Date.parse(expectedAsOf)) || iso(Date.parse(expectedAsOf)) !== expectedAsOf)) refuse("INVALID_EXPECTED_ASOF");
    const before = readStore(storePath, campaignId, point);
    const input = before.input;
    const asOf = pointAsOf(input.campaign, point);
    if (expectedAsOf !== undefined && asOf !== expectedAsOf) refuse("EXPECTED_ASOF_MISMATCH");
    const state = pointState(before.rows, asOf);
    if (state === "ALREADY_COLLECTED") return { ...base, status: "ALREADY_COLLECTED", asOf };
    if (state === "NEEDS_REVIEW") refuse("EXISTING_SNAPSHOT_NEEDS_REVIEW");
    plan(input, asOf, limits);
    const at = Date.parse(asOf);
    const startedAt = read(now);
    if (startedAt < at) return { ...base, status: "NOT_DUE", asOf };
    if (timing(startedAt, at) === "LATE") refuse("POINT_PASSED_GRACE");

    const run = gate.run(`snapshot:${campaignId}:${point}`, false, () => collectLiveObservation({ ...input, upstream, now, limits, id: campaignId, asOf, startedAt }));
    if (!run) return { ...base, status: "BUSY", asOf };
    const live = await run;
    const endedAt = read(now);
    const couponNo = input.campaign.coupons[0].couponNo;
    const reasons = verdict(live, couponNo, at, startedAt, endedAt, limits.maxDurationMs);
    if (reasons.length) return { ...base, status: "NOT_SAVED", code: "NOT_VERIFIED", reasons, asOf, collectedAt: live.collectedAt };

    const coupon = live.coupons[0].result, crm = live.crm;
    const payload = JSON.stringify([coupon.payload, crmPayload(crm)]);
    if (ORDER_ID_TEXT.test(payload)) refuse("PAYLOAD_CARRIES_ORDER_ID");
    let db;
    try { db = openAnalyticsStore(storePath); } catch { refuse("STORE_UNAVAILABLE"); }
    let saved;
    try {
      saved = tx(db, () => {
        // Unchanged since the first read (campaign, coupons, audience, BASELINE, this point's rows), and still in time.
        if (fingerprint(db, campaignId, point) !== before.print) refuse("STORE_CHANGED_DURING_COLLECTION");
        if (pointState(pointRows(db, campaignId, point), asOf) !== "EMPTY") refuse("SNAPSHOT_APPEARED_DURING_COLLECTION");
        // The save time: not before the end of the read, not before the point, not past the grace. Checked here, inside
        // the transaction and right before the two inserts; the synchronous inserts that follow are not interrupted.
        const saveAt = read(now);
        if (saveAt < endedAt || timing(saveAt, at) === "EARLY") refuse("CLOCK_WENT_BACKWARDS");
        if (timing(saveAt, at) === "LATE") refuse("COLLECTION_LATE");
        const a = savePerformanceSnapshot(db, { campaignId, point, result: coupon, source: SNAPSHOT_SOURCE, now: saveAt });
        const b = saveSnapshot(db, { campaignId, point, calcVersion: CRM_CALC_VERSION, asOf: crm.asOf, source: SNAPSHOT_SOURCE, readCompleteness: crm.readCompleteness,
          completeness: crm.completeness, unverified: crm.unverified, payload: crmPayload(crm), now: saveAt });
        if (!a.saved || !b.saved || a.revision !== 1 || b.revision !== 1) refuse("UNEXPECTED_REVISION");
        return { coupon: a.revision, crm: b.revision, savedAt: iso(saveAt) };
      });
    } catch (e) {
      if (e instanceof Refused) throw e;
      // Any failure inside the transaction (a refused payload, a write error) rolled back both snapshots. Its text is not
      // passed on: it may name a path or an identifier.
      return { ...base, status: "NOT_SAVED", code: "SAVE_FAILED_ROLLED_BACK", asOf };
    } finally { db.close(); }
    return { ...base, status: "SAVED", asOf, collectedAt: live.collectedAt, savedAt: saved.savedAt, revisions: { [COUPON_CALC_VERSION]: saved.coupon, [CRM_CALC_VERSION]: saved.crm } };
  } catch (e) {
    if (e instanceof Refused) return { ...base, status: "REFUSED", code: e.code, ...(e.reasons.length ? { reasons: e.reasons } : {}) };
    // An engine refusing its input (AnalyticsError or a plain engine Error): nothing was written. No error text is passed on.
    if (e instanceof Error && !(e instanceof TypeError || e instanceof ReferenceError)) return { ...base, status: "NOT_SAVED", code: "COLLECTION_FAILED" };
    throw e;
  }
}

// Read-only state of one point for the STEP 6-B scheduler: the point's asOf and EMPTY / ALREADY_COLLECTED / NEEDS_REVIEW,
// by the same rules as above (one read transaction, no network, no write). A refusal comes back as { code }.
export function snapshotPointStatus(storePath, campaignId, point) {
  try {
    if (typeof campaignId !== "string" || !ID.test(campaignId)) refuse("INVALID_CAMPAIGN_ID");
    if (typeof point !== "string" || !POINT.test(point)) refuse("INVALID_POINT");
    const { input, rows } = readStore(storePath, campaignId, point);
    const asOf = pointAsOf(input.campaign, point);
    return { asOf, state: pointState(rows, asOf) };
  } catch (e) {
    if (e instanceof Refused) return { code: e.code };
    throw e;
  }
}

export const _internal = { verdict, pointState, checkLimits, COUPON_REQUIRED, CRM_REQUIRED };
