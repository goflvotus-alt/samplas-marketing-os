// COUPON STEP 07: WELCOME (signup auto-issue coupon) performance engine. A signup cohort keyed by member, measured
// from each member's own signup time. Reuses the existing engines end to end:
//   - the issue ledger gateway (incremental, issued_count checked before and after) for the roster,
//   - collectCrmConversion / computeCrmConversion (order states, cancel/partial-claim rules, coupon attribution) and its
//     STEP 3 coupon result (usage, linked order, confirmed discount) for each member's history,
//   - the promotion analytics store (same SQLite file, campaigns + DAILY snapshots) for storage.
// New here: one member table (minimal fields, no name/phone/e-mail), the per-member record and the period aggregation.
//
// Rules (STEP 07 spec):
//   - Roster = WELCOME issue ledger only. It is NOT the number of all signups: allSignups stays a separate reference
//     (NOT_COLLECTED until a verified source exists) and is never filled with the issue count.
//   - D+n conversion counts only members whose D+n window has passed (matured), and is null while any matured member
//     is undecided. Rates are always numerator / denominator over the selected members, never averages of rates.
//   - Test members (test2, test1234, test12345 + COUPON_TEST_RELEASE_MEMBERS) are stored as TEST and never aggregated.
//   - Coupon users' sales are not incremental sales (no control group): causalLift stays null.
//   - Discount cost and net sales stay UNVERIFIED (refund netting unverified); only confirmed subtotals are shown.
//   - Ledger: incremental with since_issue_no (documented past offset 8000, semantics checked on every read, see
//     readNewIssues). Without a working since_issue_no a ledger above 8,100 rows stays PARTIAL, never complete.
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { cafe24OrderAmount } from "./cafe24-order-amount.mjs";
import { CLAIM_EMBED } from "./coupon-read-api.mjs";
import { strictMoney } from "./promotion-performance.mjs";
import { storePaths } from "./promotion-analytics-ops.mjs";
import { collectCrmConversion } from "./promotion-crm-performance.mjs";
import { getCampaign, openAnalyticsStore, registerCampaign, saveSnapshot, tx } from "./promotion-analytics.mjs";
import { parseTestReleaseMembers } from "./coupon-write-flow.mjs";
import { ToolError, createUpstream } from "./mcp/upstream.mjs";

export const WELCOME = {
  campaignId: "welcome-signup", couponNo: "6087075958800001339", startAt: "2026-12-18T15:00:00.000Z", // 2026-12-19 00:00 KST
  campaignName: "WELCOME signup coupon", campaignType: "SIGNUP", primaryKpi: "signup cohort D+30 purchase conversion"
};
export const CALC_VERSION = "welcome-cohort-v2"; // v2 (STEP 07-K-5): coupon order financial figures
export const CALC_VERSIONS = ["welcome-cohort-v1", CALC_VERSION]; // stored snapshots stay readable
// No real WELCOME coupon transaction has been checked against Cafe24 yet: local tests never make this VERIFIED.
export const LIVE_VERIFICATION = "UNVERIFIED";
export const SOURCE = "welcome-performance (cafe24 GET via coupon-director and member-director gateways)";
export const WINDOWS = [7, 14, 30, 60, 90];
export const SETTLE_DAYS = 30; // after D+90, cancels/refunds keep being re-read this long before a member is FINAL
export const MAX_SIGNUP_TO_ISSUE_MS = 86_400_000; // auto-issue at signup: a later issue cannot measure from signup
export const DEFAULT_TEST_MEMBERS = ["test2", "test1234", "test12345"];
const DAY = 86_400_000;
const PURCHASE = new Set(["VALID", "PARTIAL_CLAIM"]);
const iso = t => new Date(t).toISOString();
const timeOf = v => typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null;
export const kstDay = t => new Date(t + 9 * 3_600_000).toISOString().slice(0, 10);

export function ensureWelcomeStore(db) {
  // issues: JSON [{ issueNo, issuedAt, expiresAt }] of this member (the only ledger copy kept; the max issue number is the
  // incremental checkpoint). status OPEN (milestone reads) | FINAL (purchaser, monthly refund re-read) | CLOSED.
  db.exec(`CREATE TABLE IF NOT EXISTS welcome_members (
    member_id TEXT PRIMARY KEY, issues TEXT NOT NULL, classification TEXT NOT NULL, signup_at TEXT,
    status TEXT NOT NULL, last_read_at TEXT, doc TEXT, first_seen_at TEXT NOT NULL)`);
  const doc = { campaignId: WELCOME.campaignId, campaignName: WELCOME.campaignName, campaignType: WELCOME.campaignType, primaryKpi: WELCOME.primaryKpi,
    coupons: [{ couponNo: WELCOME.couponNo, termsSnapshot: null }], campaignStartAt: WELCOME.startAt, reportingWindows: WINDOWS, campaignStatus: "ACTIVE" };
  if (!getCampaign(db, WELCOME.campaignId)) registerCampaign(db, doc);
}

// ---- Issue ledger, incremental ------------------------------------------------------------------------------------
// Cafe24 docs ("쿠폰 발급내역 조회"): offset max 8000; past it, since_issue_no. Its exact semantics and sort order are
// not live-verified, so nothing is assumed: every row read with since_issue_no must have a larger issue number, and the
// stored issues plus the new rows must equal issued_count read before and after (unchanged). Anything else is PARTIAL.
// A failed incremental read with issued_count within the offset range falls back to the full read (reconciliation).
const ISSUE_PAGE = 100, ISSUE_MAX_PAGES = 81, MAX_ROUNDS = 100;
const bigger = (a, b) => a.length !== b.length ? a.length > b.length : a > b; // digit strings
const issuedCount = async up => {
  const body = await up.getCouponJson("/api/coupon-director/coupons", { shop_no: 1, coupon_no: WELCOME.couponNo, limit: 100, offset: 0 });
  const rows = (Array.isArray(body?.coupons) ? body.coupons : []).filter(c => String(c.coupon_no) === WELCOME.couponNo);
  const n = rows.length === 1 && /^\d{1,15}$/.test(String(rows[0].issued_count ?? "")) ? Number(rows[0].issued_count) : null;
  if (n === null) throw new ToolError("UPSTREAM_UNAVAILABLE", "WELCOME issued_count unreadable");
  return n;
};
async function pages(up, since) {
  const rows = [];
  for (let page = 0; page < ISSUE_MAX_PAGES; page++) {
    const body = await up.getCouponJson(`/api/coupon-director/coupons/${WELCOME.couponNo}/issues`,
      { shop_no: 1, limit: ISSUE_PAGE, offset: page * ISSUE_PAGE, ...(since ? { since_issue_no: since } : {}) });
    if (!Array.isArray(body?.issues)) throw new ToolError("UPSTREAM_UNAVAILABLE", "issue ledger page without issues");
    rows.push(...body.issues);
    if (body.issues.length < ISSUE_PAGE) return { rows, capped: false };
  }
  return { rows, capped: true };
}
// One chain of reads from `since` (null = from the start); past the offset cap it continues with the largest issue number.
async function chain(up, since) {
  const rows = [];
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const got = await pages(up, since);
    if (since && got.rows.some(r => !bigger(String(r.issue_no ?? ""), since))) return { rows, contract: false };
    rows.push(...got.rows);
    if (!got.capped) return { rows, contract: true };
    since = rows.map(r => String(r.issue_no ?? "")).reduce((a, b) => (bigger(b, a) ? b : a), since ?? "0");
  }
  return { rows, contract: false };
}
// known: every stored issue number (never deleted, so a reappearing issue is not stored twice); active: the stored issues
// not marked missing. The incremental check compares active + new rows with the current issued_count. A full read is
// complete only when every page was read and its rows equal issued_count (before and after): only then are stored
// issues absent from it reported missing (missingIds) or back again (reappearedIds). A failed or short read never marks
// anything missing and stores nothing.
export async function readNewIssues(up, known, active = known) {
  const checkpoint = [...known].reduce((a, b) => (a === null || bigger(b, a) ? b : a), null);
  const before = await issuedCount(up);
  const check = (rows, contract, full) => {
    const ids = rows.map(r => String(r.issue_no ?? ""));
    const fresh = rows.filter(r => !known.has(String(r.issue_no)));
    const ok = contract && new Set(ids).size === ids.length && ids.every(id => /^\d{1,30}$/.test(id)) &&
      rows.every(r => String(r.coupon_no ?? WELCOME.couponNo) === WELCOME.couponNo && r.member_id) && (full ? rows.length : active.size + fresh.length) === before;
    return { ok, fresh, ids: new Set(ids) };
  };
  let mode = checkpoint ? "INCREMENTAL" : "FULL";
  let r = await chain(up, checkpoint);
  let c = check(r.rows, r.contract, !checkpoint);
  if (!c.ok && checkpoint && before <= ISSUE_MAX_PAGES * ISSUE_PAGE) { // reconciliation: the full read
    mode = "FULL_RECONCILE";
    r = await chain(up, null);
    c = check(r.rows, r.contract, true);
  }
  const after = await issuedCount(up);
  const complete = c.ok && after === before;
  const full = complete && mode !== "INCREMENTAL";
  return { mode, complete, issuedCount: after, rows: c.fresh, overOffset: before > ISSUE_MAX_PAGES * ISSUE_PAGE,
    missingIds: full ? [...known].filter(id => !c.ids.has(id)) : [], reappearedIds: full ? [...known].filter(id => !active.has(id) && c.ids.has(id)) : [] };
}

// Usage per member: the member's own WELCOME rows (issue ledger, member_id filter). A filter Cafe24 did not apply, a
// foreign row or an active stored issue missing makes the member unread this run (it stays due). stored: active issues.
async function memberIssues(up, memberId, stored) {
  const body = await up.getCouponJson(`/api/coupon-director/coupons/${WELCOME.couponNo}/issues`, { shop_no: 1, member_id: memberId, limit: ISSUE_PAGE, offset: 0 });
  const rows = Array.isArray(body?.issues) ? body.issues : null;
  if (!rows || rows.length >= ISSUE_PAGE || rows.some(r => String(r.member_id) !== memberId || String(r.coupon_no ?? WELCOME.couponNo) !== WELCOME.couponNo)) return null;
  const ids = new Set(rows.map(r => String(r.issue_no)));
  return stored.every(i => ids.has(i.issueNo)) && ids.size === rows.length ? rows.map(r => ({ ...r, coupon_no: WELCOME.couponNo })) : null;
}

// Read schedule (days after signup, or after the issue when the signup time is unread): OPEN members are read when first
// seen and after each milestone. Past D+120, FINAL members (purchasers) and OPEN members still undecided are read once a
// month until D+365 (cancels, refunds, late decisions); then CLOSED, or UNDECIDED_CLOSED when still undecided.
// A member whose every issue is missing from the ledger is not read (its record is kept as it was).
export const MILESTONES = [...WINDOWS, WINDOWS.at(-1) + SETTLE_DAYS];
export const RECONCILE_DAYS = 30, RECONCILE_UNTIL_DAYS = 365;
export function isDue(row, now) {
  if (row.classification !== "CUSTOMER" || row.status === "CLOSED" || row.status === "UNDECIDED_CLOSED") return false;
  const issues = JSON.parse(row.issues);
  if (issues.every(i => i.missing)) return false;
  if (!row.last_read_at) return true;
  const last = Date.parse(row.last_read_at);
  const anchor = timeOf(row.signup_at) ?? Math.min(...issues.map(i => Date.parse(i.issuedAt)));
  if (row.status === "FINAL" || last >= anchor + MILESTONES.at(-1) * DAY) return now - last >= RECONCILE_DAYS * DAY || (last < anchor + RECONCILE_UNTIL_DAYS * DAY && now >= anchor + RECONCILE_UNTIL_DAYS * DAY);
  return MILESTONES.some(d => anchor + d * DAY > last && anchor + d * DAY <= now) || recheckUndecided(row, anchor, last, now);
}

// STEP 07-J-9-D: before the first milestone (D+7), an OPEN member whose stored record left a coupon order unattributed,
// a coupon use without an attributed order, or a use's discount unconfirmed is read again once per KST day (a calendar
// day, not 24 h, so a run a few seconds earlier than yesterday's still reads). With the once-a-day scheduler that is at
// most 6 extra reads per member; from D+7 the milestone schedule takes over. A failed or kept read (readLostDecided)
// keeps last_read_at, so the member stays due at the next run.
// Refund or net-sales status alone is never a reason (STEP 07-K).
function recheckUndecided(row, anchor, last, now) {
  if (row.status !== "OPEN" || !row.doc || now >= anchor + MILESTONES[0] * DAY || kstDay(now) <= kstDay(last)) return false;
  const d = JSON.parse(row.doc), buys = d.purchases ?? [];
  return buys.some(p => p.coupon === null) || (d.discountUnconfirmedUses ?? 0) > 0 ||
    (d.couponUseCount ?? 0) > buys.filter(p => p.coupon === true).length;
}

// STEP 07-J-9-D-3-A: a stored record is not replaced by a read that failed part-way: the order history is no longer
// complete, a coupon order or its coupon rows went unread (STEP 3), or a purchase whose coupon attribution was decided
// is now undecided. The stored record and last_read_at stay, so the member stays due; the run is PARTIAL
// (MEMBER_READ_PARTIAL) and the kept record keeps its own last_read_at. A complete read replaces the record as before
// (cancels and changes included). A member without a stored record is written as before.
function readLostDecided(old, rec, issues) {
  if (old.historyComplete === true && rec.historyComplete !== true) return true;
  if (issues.some(i => i.link === "ORDER_UNREAD" || i.detail === "DETAIL_UNREAD")) return true;
  // Compared per purchase time as a multiset: two orders in the same second are two entries, never one.
  const decided = rec.purchases.filter(q => q.coupon !== null).map(q => q.at);
  return (old.purchases ?? []).filter(p => p.coupon !== null).some(p => {
    const i = decided.indexOf(p.at);
    if (i >= 0) { decided.splice(i, 1); return false; }
    return rec.purchases.some(q => q.at === p.at); // still listed but undecided now; a canceled order is no longer listed
  });
}

// ---- Coupon order financial figures (STEP 07-K-5, CRM common rules; reusable by any coupon campaign) ------------------
// order: GET /orders/{id} detail read with CLAIM_EMBED (or the plain items read when that read failed: no claim arrays).
// initialDiscount: the STEP 3 confirmed discount of this coupon on the order (couponDetail, PR #146: coupon_code rows,
//   order-level rows), or the value stored when the order was last confirmed; accepted only when it still equals the
//   initial coupon_discount_price. No coupon row is parsed here.
// - VALID (canceled F, all items N): needs the claim arrays read (no active claim, no refund): a missing claim read is
//   CLAIM_DETAIL_UNREAD with paid and discount null (no claim record read is not a refund of 0). Then paid = actual
//   payment_amount when it equals cafe24OrderAmount; discount = initial discount when the actual coupon discount is
//   unchanged. Never subtracts the discount again from the payment.
// - FULL_CLAIM (canceled T): only when completion is proven (every item C40/R40, no withdrawn claim, every refund T):
//   paid 0, discount 0. Otherwise CLAIM_IN_PROGRESS with null amounts (an in-progress refund is not a refund).
// - PARTIAL_CLAIM (canceled M): paid = initial payment - refunds, only when every claimed item is complete, every refund
//   is T, no claim is withdrawn and that equals the actual payment_amount. Discount = initial - claimed coupon discount
//   when every claim gives it. Paid and discount are judged separately: one can be null while the other is confirmed.
// The claim and refund field names follow the Cafe24 docs (2026-12-01); not live-verified, a missing array reads unread.
const DONE = /^[CR]40$/;
const total = xs => (xs.every(x => x !== null) ? xs.reduce((a, b) => a + b, 0) : null);
// Coupon discount a claim cancels: Cafe24 sends it negative ("-38000.00", live full cancel 2026-12-28); returned as the
// positive amount canceled. 0 = no coupon discount canceled. A positive, missing or malformed value is null (sign not
// verified, never guessed). This field only: every other amount keeps strictMoney, where a negative value is null.
const canceledDiscount = v => {
  if (strictMoney(v) === 0) return 0;
  if (typeof v === "number") return v < 0 ? strictMoney(-v) : null;
  return typeof v === "string" && v.startsWith("-") ? strictMoney(v.slice(1)) : null;
};
export const orderHash = id => createHash("sha256").update(String(id)).digest("hex");
export function couponOrderFinance(order, initialDiscount) {
  const out = { state: "UNREAD", reason: null, initialPaid: null, paid: null, paidExShipping: null, initialDiscount: null, discount: null, pointIncentive: null };
  const o = order;
  if (!o || !Array.isArray(o.items) || !o.items.length) return { ...out, reason: "DETAIL_UNREAD" };
  const ini = o.initial_order_amount ?? {}, act = o.actual_order_amount ?? {};
  out.initialPaid = strictMoney(ini.payment_amount);
  out.pointIncentive = strictMoney(act.point_incentive_amount); // 적립 예정액: shown apart, never a discount cost
  const iniDisc = strictMoney(ini.coupon_discount_price);
  out.initialDiscount = typeof initialDiscount === "number" && iniDisc === initialDiscount ? iniDisc : null;
  if (out.initialDiscount === null) out.reason = "COUPON_DISCOUNT_UNCONFIRMED";
  if (o.paid !== "T") return { ...out, state: "UNPAID" };
  const codes = o.items.map(i => String(i.order_status ?? ""));
  if (o.canceled === "F") {
    if (!codes.every(c => /^N\d\d$/.test(c))) return { ...out, state: "CLAIM_IN_PROGRESS" };
    if (![o.cancellation, o.return, o.refunds].every(Array.isArray)) return { ...out, state: "VALID", reason: "CLAIM_DETAIL_UNREAD" };
    if ([...o.cancellation, ...o.return].some(c => c?.undone !== "T") || o.refunds.length) return { ...out, state: "CLAIM_IN_PROGRESS", reason: "CLAIM_PRESENT" };
    const paid = strictMoney(act.payment_amount), ship = strictMoney(act.shipping_fee);
    out.paid = paid !== null && cafe24OrderAmount(o) === paid ? paid : null;
    out.paidExShipping = out.paid !== null && ship !== null ? out.paid - ship : null;
    out.discount = out.initialDiscount !== null && strictMoney(act.coupon_discount_price) === out.initialDiscount ? out.initialDiscount : null;
    return { ...out, state: "VALID", reason: out.paid === null ? "AMOUNT_UNCONFIRMED" : out.reason };
  }
  const claims = [o.cancellation, o.return];
  if (!claims.every(Array.isArray) || !Array.isArray(o.refunds)) return { ...out, state: "CLAIM_IN_PROGRESS", reason: "CLAIM_DETAIL_UNREAD" };
  const all = claims.flat();
  if (all.some(c => c?.undone === "T")) return { ...out, state: o.canceled === "T" ? "CLAIM_IN_PROGRESS" : "PARTIAL_CLAIM", reason: "CLAIM_WITHDRAWN" };
  const claimed = codes.filter(c => !c.startsWith("N"));
  const refunded = o.refunds.length ? o.refunds.every(r => r?.status === "T") : out.initialPaid === 0;
  if (!claimed.length || !claimed.every(c => DONE.test(c)) || !refunded) return { ...out, state: "CLAIM_IN_PROGRESS", reason: "CLAIM_NOT_COMPLETE" };
  if (o.canceled === "T") {
    if (claimed.length !== codes.length) return { ...out, state: "CLAIM_IN_PROGRESS", reason: "CLAIM_NOT_COMPLETE" };
    // The order state is proven by the item codes; each figure is confirmed only by its own source (R-5-B).
    // Paid 0: refunds add up to the initial payment and the actual payment is 0. Discount 0: claims exist, their coupon
    // discounts add up to the initial discount and the actual coupon discount is 0. Otherwise null, never a guessed 0.
    const refundAll = total(o.refunds.map(r => strictMoney(r?.refund_amount)));
    const paidZero = out.initialPaid !== null && refundAll === out.initialPaid && strictMoney(act.payment_amount) === 0;
    const claimDiscAll = all.length ? total(all.map(c => canceledDiscount(c?.coupon_discount_amount))) : null;
    const discZero = out.initialDiscount !== null && claimDiscAll === out.initialDiscount && strictMoney(act.coupon_discount_price) === 0;
    return { ...out, state: "FULL_CLAIM", reason: !paidZero ? "REFUND_AMOUNT_MISMATCH" : !discZero ? "COUPON_DISCOUNT_UNCONFIRMED" : null,
      paid: paidZero ? 0 : null, paidExShipping: paidZero ? 0 : null, discount: discZero ? 0 : null };
  }
  if (o.canceled !== "M") return { ...out, reason: "STATE_UNVERIFIED" };
  const refund = total(o.refunds.map(r => strictMoney(r?.refund_amount)));
  const left = out.initialPaid !== null && refund !== null ? out.initialPaid - refund : null;
  out.paid = left !== null && left === strictMoney(act.payment_amount) ? left : null;
  // Discount: needs at least one claim, and initial - claimed coupon discount must equal the actual coupon discount.
  const claimDisc = all.length ? total(all.map(c => canceledDiscount(c?.coupon_discount_amount))) : null;
  const discLeft = out.initialDiscount !== null && claimDisc !== null && claimDisc <= out.initialDiscount ? out.initialDiscount - claimDisc : null;
  out.discount = discLeft !== null && discLeft === strictMoney(act.coupon_discount_price) ? discLeft : null;
  return { ...out, state: "PARTIAL_CLAIM", reason: out.paid === null ? "REFUND_AMOUNT_MISMATCH" : out.discount === null ? "COUPON_DISCOUNT_UNCONFIRMED" : null };
}
// Coupon-use orders of one member, by order hash (no order ID stored). Orders linked now are recomputed; a stored order
// no longer linked (coupon restored, then used again) is kept as last read: history is never deleted or invented.
export function mergeCouponOrders(previous = [], current = []) {
  const now = new Map(current.map(e => [e.hash, { ...e, linked: true }]));
  return [...previous.filter(e => !now.has(e.hash)).map(e => ({ ...e, linked: false })), ...now.values()];
}

// One member's record from the CRM member (computeCrmConversion internal) and the STEP 3 issues of that member.
// No order IDs are kept: purchases are { at, amount, coupon }.
export function memberRecord({ memberId, issueNos, signupAt, crm, issues = [], ledgerRows = [], asOf, couponOrders = [] }) {
  const point = timeOf(asOf);
  const signup = timeOf(signupAt);
  const issuedAt = Math.min(...ledgerRows.map(r => timeOf(r.issued_date)).filter(t => t !== null));
  const measurable = signup !== null && Number.isFinite(issuedAt) && issuedAt >= signup && issuedAt - signup <= MAX_SIGNUP_TO_ISSUE_MS;
  // One entry per order: a repeated order row is never counted twice.
  const buys = [...new Map((crm?.orders ?? []).filter(o => PURCHASE.has(o.state)).map((o, i) => [o.orderId ?? `#${i}`, o])).values()];
  const historyComplete = crm?.historyComplete === true;
  const first = crm?.first ?? null;
  // Coupon use: any issue USED (with its use time from the ledger); UNUSED only when every issue is UNUSED.
  const used = issues.filter(i => i.usage === "USED");
  const couponUsed = used.length ? true : issues.length && issues.every(i => i.usage === "UNUSED") ? false : null;
  const usedAt = used.map(i => timeOf(ledgerRows.find(r => String(r.issue_no) === i.issueNo)?.used_date)).filter(t => t !== null).sort((a, b) => a - b)[0] ?? null;
  const confirmedDiscounts = used.filter(i => i.order === "VALID" && i.detail === "CONFIRMED").map(i => i.discount);
  const conversions = {};
  for (const d of WINDOWS) {
    if (!measurable || signup + d * DAY > point) { conversions[d] = null; continue; } // not measurable or not matured
    const until = signup + d * DAY;
    if (buys.some(o => o.at <= until)) conversions[d] = true;
    else conversions[d] = historyComplete ? false : null;
  }
  const anchor = signup ?? (Number.isFinite(issuedAt) ? issuedAt : null);
  const settled = anchor !== null && point >= anchor + (WINDOWS.at(-1) + SETTLE_DAYS) * DAY;
  // Settled with a decided history: a purchaser stays FINAL (monthly cancel/refund re-read until D+365), others CLOSED.
  // Undecided (history incomplete or usage unknown) stays null, never false: OPEN, and past D+365 UNDECIDED_CLOSED.
  const ended = anchor !== null && point >= anchor + RECONCILE_UNTIL_DAYS * DAY;
  const status = !(settled && historyComplete && couponUsed !== null) ? (ended ? "UNDECIDED_CLOSED" : "OPEN")
    : crm?.purchaser === true && !ended ? "FINAL" : "CLOSED";
  return {
    memberId, issueNos, signupAt: signup === null ? null : iso(signup), issuedAt: Number.isFinite(issuedAt) ? iso(issuedAt) : null, measurable,
    couponUsed, couponUseCount: used.length, couponUsedAt: usedAt === null ? null : iso(usedAt),
    couponUseUnlinked: used.filter(i => i.link !== "LINKED").length, couponOrders,
    discountConfirmedSubtotal: confirmedDiscounts.reduce((a, b) => a + b, 0), discountUnconfirmedUses: used.length - confirmedDiscounts.length,
    purchases: buys.map(o => ({ at: iso(o.at), amount: o.amount ?? null, coupon: o.attribution === "CAMPAIGN_COUPON_ORDER" ? true : o.attribution === "NO_CAMPAIGN_COUPON_ORDER" ? false : null })),
    firstPurchaseAt: first ? iso(first.at) : null, firstPurchaseAmount: first?.amount ?? null,
    purchaser: crm?.purchaser ?? null, historyComplete, repeatCount: first ? crm.repeats.length : null, conversions,
    status
  };
}

// ---- Aggregation (pure) -----------------------------------------------------------------------------------------
// basis COHORT: members whose signup KST day is in [from, to]. basis TRANSACTION: events (coupon use, purchase) whose
// KST day is in [from, to], over all customer members. Same definitions for every period, so months add up to quarters.
const inDay = (t, from, to) => t !== null && kstDay(t) >= from && kstDay(t) <= to;
const ratio = (n, d) => (d ? n / d : null);
// keptMembers (collectWelcome): members whose stored record a part-failed read kept this run (PR #147). Their stored
// finance is the last confirmed one, not this run's: outside every current subtotal and count, like PAST_ORDER_UNREAD.
export function aggregate(records, { from, to }, { keptMembers = new Set() } = {}) {
  const cust = records.filter(r => r.classification !== "TEST");
  const cohort = cust.filter(r => inDay(timeOf(r.signupAt ?? r.issuedAt), from, to));
  // D+n: denominator = measurable members whose D+n has passed at asOf. A member matured since its last read, or
  // with an incomplete history, is undecided; any undecided member keeps the rate null (never a guess).
  const conv = Object.fromEntries(WINDOWS.map(d => {
    const matured = cohort.filter(r => r.measurable && timeOf(r.signupAt) + d * DAY <= timeOf(r.asOf));
    const converted = matured.filter(r => r.conversions?.[d] === true).length;
    const undecided = matured.length - converted - matured.filter(r => r.conversions?.[d] === false).length;
    return [d, { maturedMembers: matured.length, convertedMembers: converted, undecidedMembers: undecided,
      conversionRate: undecided ? null : ratio(converted, matured.length) }];
  }));
  const group = list => {
    const buys = list.flatMap(r => r.purchases ?? []);
    const amounts = buys.map(p => p.amount);
    return { members: list.length, purchasingMembers: list.filter(r => r.purchaser === true).length, undecidedMembers: list.filter(r => r.purchaser === null).length,
      orders: buys.length, paidAmountConfirmedSubtotal: amounts.filter(a => a !== null).reduce((a, b) => a + b, 0), amountUnverifiedOrders: amounts.filter(a => a === null).length };
  };
  const firsts = cohort.filter(r => r.firstPurchaseAt);
  const repeatKnown = firsts.filter(r => r.repeatCount !== null);
  const events = cust.flatMap(r => (r.purchases ?? []).map(p => ({ ...p, t: timeOf(p.at) }))).filter(p => inDay(p.t, from, to));
  const uses = cust.filter(r => inDay(timeOf(r.couponUsedAt), from, to));
  // WELCOME coupon orders of the cohort: purchases attributed CAMPAIGN_COUPON_ORDER only (a coupon user's other orders
  // and other coupons' orders are out). Amount = Cafe24 payment_amount (shipping included, after every discount); a
  // purchase without a confirmed amount (partial claim, mismatch) is counted as unverified, never as 0. A use with no
  // attributed purchase (order undecided or unread) and a purchase whose attribution is undecided keep it PARTIAL.
  const purchasesOf = r => r.purchases ?? [];
  const couponBuys = cohort.flatMap(r => purchasesOf(r).filter(p => p.coupon === true));
  const unresolvedUses = cohort.reduce((a, r) => a + Math.max(0, (r.couponUseCount ?? (r.couponUsed ? 1 : 0)) - purchasesOf(r).filter(p => p.coupon === true).length), 0);
  const couponOrderPaid = {
    orders: couponBuys.length, shippingIncluded: true,
    paidAmountConfirmedSubtotal: couponBuys.map(p => p.amount).filter(a => a !== null).reduce((a, b) => a + b, 0),
    amountUnverifiedOrders: couponBuys.filter(p => p.amount === null).length,
    attributionUnverifiedOrders: cohort.flatMap(r => purchasesOf(r).filter(p => p.coupon === null)).length,
    usesWithoutAttributedOrder: unresolvedUses
  };
  couponOrderPaid.status = cohort.some(r => r.couponUsed === null) || couponOrderPaid.amountUnverifiedOrders || couponOrderPaid.attributionUnverifiedOrders || unresolvedUses ? "PARTIAL" : "COMPLETE";
  // First purchase to date: members with any first purchase / cohort members. Mixed observation lengths, so it is not
  // a D+n rate. A member whose history is undecided keeps the rate null (PARTIAL); no members = NO_MEMBERS.
  const undecidedBuyers = cohort.filter(r => !r.firstPurchaseAt && r.purchaser !== false).length;
  const firstPurchaseRateToDate = { firstPurchaseMembers: firsts.length, members: cohort.length, undecidedMembers: undecidedBuyers,
    rate: cohort.length && !undecidedBuyers ? firsts.length / cohort.length : null,
    status: !cohort.length ? "NO_MEMBERS" : undecidedBuyers ? "PARTIAL" : "COMPLETE" };
  // Coupon order finance (cohort): all coupon-use orders ever stored (history), valid = not fully claimed.
  // current: read on the member's last read; current false (PAST_ORDER_UNREAD) is history only, outside every current
  // subtotal and count, and keeps the status open.
  const keptN = cohort.filter(r => keptMembers.has(r.memberId)).length;
  const all = cohort.flatMap(r => keptMembers.has(r.memberId) ? (r.couponOrders ?? []).map(e => ({ ...e, current: false })) : r.couponOrders ?? []);
  const entries = all.filter(e => e.current !== false), pastUnread = all.length - entries.length; // stale: past unread + kept
  const keptOrders = cohort.filter(r => keptMembers.has(r.memberId)).flatMap(r => r.couponOrders ?? []).length;
  const valid = entries.filter(e => e.state !== "FULL_CLAIM" && e.state !== "UNPAID");
  const known = (list, k) => list.map(e => e[k]).filter(v => v !== null && v !== undefined);
  // Confirmed subtotal: null when nothing is confirmed and something is open (no figure), 0 only for a confirmed 0.
  const sub = (list, k, open) => { const xs = known(list, k); return !xs.length && open ? null : xs.reduce((a, b) => a + b, 0); };
  const sumOf = xs => xs.reduce((a, b) => a + b, 0);
  // A v1 record (no couponOrders field) with a coupon use or a coupon-attributed purchase has no finance yet: open, never 0.
  const v1Open = cohort.filter(r => !Array.isArray(r.couponOrders) && ((r.couponUseCount ?? 0) > 0 || (r.purchases ?? []).some(p => p.coupon === true))).length;
  const attributionOpen = v1Open > 0 || cohort.some(r => r.couponUsed === null || (r.couponUseUnlinked ?? 0) > 0) || couponOrderPaid.attributionUnverifiedOrders > 0;
  // Unconfirmed counts are exact v2 order counts only. v1 records and undecided attribution are not order-countable
  // here: they keep their own indicators (membersWithoutFinance, couponOrderPaid.attributionUnverifiedOrders,
  // usesWithoutAttributedOrder) and only block a confirmed figure where nothing is confirmed (subtotal null, not 0).
  const fsub = (k, open) => sub(entries, k, open || attributionOpen);
  const paidOpen = entries.filter(e => e.paid === null).length + pastUnread, discOpen = entries.filter(e => e.discount === null).length + pastUnread;
  const exShipOpen = entries.filter(e => e.paidExShipping === null).length + pastUnread;
  const financial = {
    historicalCouponOrders: all.length, historicalCouponMembers: cohort.filter(r => (r.couponOrders ?? []).length).length,
    pastOrdersUnread: pastUnread - keptOrders, keptMembers: keptN, keptOrders, membersWithoutFinance: v1Open,
    // Counts are final only with no unread or kept order, no kept member and no record without finance (else null).
    validCouponOrders: pastUnread || attributionOpen || keptN ? null : valid.length,
    validCouponMembers: pastUnread || attributionOpen || keptN ? null : cohort.filter(r => (r.couponOrders ?? []).some(e => valid.includes(e))).length,
    fullClaimOrders: entries.filter(e => e.state === "FULL_CLAIM").length, partialClaimOrders: entries.filter(e => e.state === "PARTIAL_CLAIM").length,
    claimInProgressOrders: entries.filter(e => e.state === "CLAIM_IN_PROGRESS").length,
    initialPaidConfirmedSubtotal: fsub("initialPaid", pastUnread + entries.filter(e => e.initialPaid === null).length),
    paidAfterClaimsConfirmedSubtotal: fsub("paid", paidOpen), paidAfterClaimsUnconfirmedOrders: paidOpen,
    paidExShippingConfirmedSubtotal: fsub("paidExShipping", exShipOpen), paidExShippingUnconfirmedOrders: exShipOpen,
    initialDiscountConfirmedSubtotal: fsub("initialDiscount", pastUnread + entries.filter(e => e.initialDiscount === null).length),
    discountBurdenConfirmedSubtotal: fsub("discount", discOpen), discountBurdenUnconfirmedOrders: discOpen,
    pointIncentiveSubtotal: sumOf(known(valid, "pointIncentive")), // 적립 예정액, apart from the discount burden
    status: attributionOpen ? "UNVERIFIED" : paidOpen || discOpen || keptN ? "PARTIAL" : "COMPLETE",
    liveVerification: LIVE_VERIFICATION
  };
  return {
    from, to,
    cohort: {
      welcomeIssuedMembers: cohort.length, signupUnverifiedMembers: cohort.filter(r => !r.measurable).length,
      couponUsers: cohort.filter(r => r.couponUsed === true).length, couponUsageUndecided: cohort.filter(r => r.couponUsed === null).length,
      couponUsageRate: cohort.some(r => r.couponUsed === null) ? null : ratio(cohort.filter(r => r.couponUsed === true).length, cohort.length),
      conversionWithinDays: conv,
      firstPurchaseMembers: firsts.length, firstPurchaseAmountConfirmedSubtotal: firsts.map(r => r.firstPurchaseAmount).filter(a => a !== null).reduce((a, b) => a + b, 0),
      repeatMembers: repeatKnown.filter(r => r.repeatCount > 0).length, repeatDecidedMembers: repeatKnown.length,
      repeatRate: repeatKnown.length === firsts.length ? ratio(repeatKnown.filter(r => r.repeatCount > 0).length, firsts.length) : null,
      couponUserGroup: group(cohort.filter(r => r.couponUsed === true)), nonCouponUserGroup: group(cohort.filter(r => r.couponUsed === false)),
      discountConfirmedSubtotal: cohort.reduce((a, r) => a + (r.discountConfirmedSubtotal ?? 0), 0),
      discountUnconfirmedUses: cohort.reduce((a, r) => a + (r.discountUnconfirmedUses ?? 0), 0),
      firstPurchaseRateToDate, couponOrderPaid, financial
    },
    transaction: {
      couponUses: uses.length, purchaseOrders: events.length, couponOrders: events.filter(p => p.coupon === true).length,
      couponAttributionUnverifiedOrders: events.filter(p => p.coupon === null).length,
      paidAmountConfirmedSubtotal: events.map(p => p.amount).filter(a => a !== null).reduce((a, b) => a + b, 0),
      amountUnverifiedOrders: events.filter(p => p.amount === null).length
    },
    allSignupsReference: { value: null, status: "NOT_COLLECTED" }, // never the WELCOME issue count
    financialStatus: financial.status, netSales: null, causalLift: null
  };
}

// Period ranges (KST days). kind: day | month | quarter | year; or a custom { from, to }.
export function periodRange(kind, day) {
  const [y, m] = day.split("-").map(Number);
  const pad = n => String(n).padStart(2, "0");
  const last = (yy, mm) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  if (kind === "day") return { from: day, to: day };
  if (kind === "month") return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(last(y, m))}` };
  if (kind === "quarter") { const q0 = Math.floor((m - 1) / 3) * 3 + 1; return { from: `${y}-${pad(q0)}-01`, to: `${y}-${pad(q0 + 2)}-${pad(last(y, q0 + 2))}` }; }
  if (kind === "year") return { from: `${y}-01-01`, to: `${y}-12-31` };
  throw new Error("kind must be day, month, quarter or year");
}

// ---- Store -------------------------------------------------------------------------------------------------------
export function loadRecords(db) {
  return db.prepare("SELECT * FROM welcome_members ORDER BY member_id").all().map(r => ({
    ...(r.doc ? JSON.parse(r.doc) : { memberId: r.member_id, conversions: {}, purchases: [] }),
    memberId: r.member_id, classification: r.classification, signupAt: r.signup_at, status: r.status, lastReadAt: r.last_read_at }));
}

// ---- Collection (one run) ------------------------------------------------------------------------------------------
// 1. Incremental ledger read (readNewIssues); new members inserted, a new issue of a stored member re-opens it.
// 2. Due members (isDue), never read first then oldest read, at most maxMembers: signup time once, own ledger rows,
//    then collectCrmConversion with those rows (no full ledger read). Each member's record replaced in one transaction;
//    a failed read writes nothing and the member stays due.
// 3. DAILY snapshot of the cumulative aggregates (counts only, no member IDs).
export async function collectWelcome({ db, up, now = Date.now, testMembers = DEFAULT_TEST_MEMBERS, maxMembers = 500 }) {
  ensureWelcomeStore(db);
  const startedAt = now();
  const asOf = iso(startedAt);
  const reasons = [];
  const stored = new Map(db.prepare("SELECT member_id, issues FROM welcome_members").all().map(r => [r.member_id, JSON.parse(r.issues)]));
  const known = new Set([...stored.values()].flat().map(i => i.issueNo));
  const active = new Set([...stored.values()].flat().filter(i => !i.missing).map(i => i.issueNo));
  const ledger = await readNewIssues(up, known, active);
  if (!ledger.complete) reasons.push(ledger.overOffset && ledger.mode !== "INCREMENTAL" ? "LEDGER_OVER_OFFSET_LIMIT" : "LEDGER_INCOMPLETE");
  const tests = new Set(testMembers);
  let inserted = 0, issuesAdded = 0, duplicateIssues = 0;
  if (ledger.complete) tx(db, () => { // only a verified read adds issues, so the checkpoint never skips a row
    const add = new Map();
    for (const r of ledger.rows) {
      const m = String(r.member_id), at = v => (timeOf(v) === null ? null : iso(timeOf(v))), issue = { issueNo: String(r.issue_no), issuedAt: at(r.issued_date), expiresAt: at(r.expiration_date) };
      add.set(m, [...(add.get(m) ?? []), issue]);
    }
    // Missing / reappeared marks from a complete full read only; the stored issue itself is never deleted.
    const missing = new Set(ledger.missingIds), back = new Set(ledger.reappearedIds);
    for (const [m, list] of stored) {
      if (!list.some(i => missing.has(i.issueNo) || back.has(i.issueNo))) continue;
      const marked = list.map(i => (missing.has(i.issueNo) ? { ...i, missing: true } : back.has(i.issueNo) ? (({ missing: _, ...rest }) => rest)(i) : i));
      db.prepare("UPDATE welcome_members SET issues = ? WHERE member_id = ?").run(JSON.stringify(marked), m);
      stored.set(m, marked);
    }
    for (const [m, list] of add) {
      const cur = stored.get(m);
      if (!cur) {
        if (list.length > 1) duplicateIssues += list.length - 1;
        db.prepare("INSERT INTO welcome_members (member_id, issues, classification, status, first_seen_at) VALUES (?, ?, ?, 'OPEN', ?)")
          .run(m, JSON.stringify(list), tests.has(m) ? "TEST" : "CUSTOMER", asOf);
        inserted++;
      } else {
        duplicateIssues += list.length;
        db.prepare("UPDATE welcome_members SET issues = ?, status = 'OPEN', last_read_at = NULL WHERE member_id = ?").run(JSON.stringify([...cur, ...list]), m);
        issuesAdded += list.length;
      }
    }
  });

  const storedIssues = db.prepare("SELECT issues FROM welcome_members").all().flatMap(r => JSON.parse(r.issues));
  const missingFromLedger = storedIssues.filter(i => i.missing).length; // cumulative stored issues absent from the current ledger
  if (missingFromLedger) reasons.push("STORED_ISSUE_MISSING_FROM_LEDGER");
  const due = db.prepare("SELECT * FROM welcome_members WHERE classification = 'CUSTOMER' AND status <> 'CLOSED'").all().filter(r => isDue(r, startedAt))
    .sort((a, b) => (a.last_read_at ? 1 : 0) - (b.last_read_at ? 1 : 0) || String(a.last_read_at).localeCompare(String(b.last_read_at)) || a.member_id.localeCompare(b.member_id));
  const batch = due.slice(0, maxMembers);
  if (due.length > batch.length) reasons.push("BATCH_LIMIT_MORE_MEMBERS_PENDING");
  // Order detail reads (embed=items) are kept for the finance step.
  const details = new Map();
  // Run-level stop: after a 429 on a claim read, no further claim read this run (next run starts clear).
  let claimStop = false;
  const kept = new Set();
  const reader = { ...up, async getCouponJson(path, params) {
    const id = path.match(/^\/api\/coupon-director\/orders\/(\d{8}-\d{7})$/)?.[1];
    const body = await up.getCouponJson(path, params); // embed stays items: the claim detail is its own read (below)
    if (id && body?.order) details.set(id, body.order);
    return body;
  } };
  const ready = [], rows = [];
  for (const b of batch) {
    const issues = JSON.parse(b.issues).filter(i => !i.missing);
    try {
      if (!b.signup_at) {
        const body = await up.getMemberJson("/api/member-director/customers", { shop_no: 1, member_id: b.member_id });
        const c = (Array.isArray(body?.customers) ? body.customers : []).filter(x => x.member_id === b.member_id);
        const t = c.length === 1 ? timeOf(c[0].created_date) : null;
        if (t !== null) { b.signup_at = iso(t); db.prepare("UPDATE welcome_members SET signup_at = ? WHERE member_id = ?").run(b.signup_at, b.member_id); }
        else reasons.push("SIGNUP_DATE_UNREAD");
      }
      const own = await memberIssues(up, b.member_id, issues);
      if (!own) { reasons.push("MEMBER_ISSUES_UNREAD"); if (b.doc) kept.add(b.member_id); continue; }
      ready.push({ ...b, issues });
      rows.push(...own);
    } catch (e) { if (!(e instanceof ToolError)) throw e; reasons.push("MEMBER_READ_FAILED"); if (b.doc) kept.add(b.member_id); } // doc kept: outside current finance
  }
  let read = 0;
  if (ready.length) {
    const audience = ready.flatMap(b => b.issues.map(i => ({ couponNo: WELCOME.couponNo, issueNo: i.issueNo, memberId: b.member_id, issuedAt: i.issuedAt, expiresAt: i.expiresAt, classification: "CUSTOMER" })));
    const crm = await collectCrmConversion(reader, { campaignId: WELCOME.campaignId, audience, baselineStatus: new Map(ready.map(b => [b.member_id, "UNVERIFIED"])),
      window: { startAt: WELCOME.startAt, endAt: asOf }, asOf, followUpDays: 0, now,
      ledgers: new Map([[WELCOME.couponNo, { ledger: { complete: true, issuedCount: rows.length, rows } }]]) });
    const issues = crm.internal.couponResults[0]?.internal.issues ?? [];
    const recs = [];
    for (const b of ready) {
      const m = crm.internal.members.find(x => x.memberId === b.member_id) ?? null;
      const own = issues.filter(i => i.memberId === b.member_id);
      // STEP 07-K-5-R-1: the claim and refund detail is its own GET per coupon order (CLAIM_EMBED). The CRM and STEP 3
      // reads keep embed=items, so a refused or failed claim read never blocks attribution or the member record. The
      // gateway passes only the HTTP status (no Cafe24 message), so an unsupported embed cannot be told from another 400:
      // no retry, no fallback request; that order's finance uses the items detail already read (no claim arrays:
      // CLAIM_DETAIL_UNREAD, amounts null).
      const claimRead = async id => {
        if (!claimStop) {
          try { const body = await up.getCouponJson(`/api/coupon-director/orders/${id}`, { shop_no: 1, embed: CLAIM_EMBED }); if (body?.order) return body.order; }
          catch (err) {
            if (!(err instanceof ToolError)) throw err;
            if (err.details?.status === 429) { claimStop = true; reasons.push("COUPON_CLAIM_RATE_LIMITED"); }
          }
        }
        reasons.push("COUPON_CLAIM_UNREAD");
        return details.get(id) ?? null;
      };
      // Initial discount: the STEP 3 confirmed value only (couponDetail, PR #146).
      const disc = id => own.find(i => i.orderId === id && i.detail === "CONFIRMED" && typeof i.discount === "number")?.discount ?? null;
      const linked = [];
      for (const id of new Set(own.filter(i => i.usage === "USED" && i.link === "LINKED").map(i => i.orderId))) {
        linked.push({ hash: orderHash(id), current: true, ...couponOrderFinance(await claimRead(id), disc(id)) });
      }
      // A stored coupon order no longer linked (coupon restored after a completed cancel, then used again) is read again
      // when the member's order list still holds it (1 GET). Not listed or not readable: kept as history (hash and last
      // confirmed values) with current: false and PAST_ORDER_UNREAD, outside every current subtotal and count.
      const prev = (b.doc ? JSON.parse(b.doc).couponOrders ?? [] : []).map(e => ({ ...e }));
      const now = new Set(linked.map(e => e.hash));
      for (const e of prev.filter(x => !now.has(x.hash))) {
        const id = (m?.orders ?? []).map(o => o.orderId).find(x => orderHash(x) === e.hash);
        const order = id ? await claimRead(id) : null;
        if (!order) { Object.assign(e, { current: false, reason: "PAST_ORDER_UNREAD" }); reasons.push("PAST_ORDER_UNREAD"); continue; }
        Object.assign(e, { current: true, ...couponOrderFinance(order, e.initialDiscount) });
      }
      recs.push({ b, own, rec: memberRecord({ memberId: b.member_id, issueNos: b.issues.map(i => i.issueNo), signupAt: b.signup_at, crm: m,
        issues: own, ledgerRows: rows.filter(r => String(r.member_id) === b.member_id), asOf, couponOrders: mergeCouponOrders(prev, linked) }) });
    }
    tx(db, () => {
      for (const { b, own, rec } of recs) {
        // PR #147: a read that failed part-way never replaces the stored record (finance included) or its last_read_at.
        if (b.doc && readLostDecided(JSON.parse(b.doc), rec, own)) { reasons.push("MEMBER_READ_PARTIAL"); kept.add(b.member_id); continue; }
        db.prepare("UPDATE welcome_members SET doc = ?, status = ?, last_read_at = ? WHERE member_id = ?").run(JSON.stringify(rec), rec.status, asOf, b.member_id);
        read++;
      }
    });
    if (crm.readCompleteness !== "COMPLETE") reasons.push(`CRM_READ_${crm.readCompleteness}`);
  }
  const records = loadRecords(db).map(r => ({ ...r, asOf }));
  const cumulative = aggregate(records, { from: kstDay(Date.parse(WELCOME.startAt)), to: kstDay(startedAt) }, { keptMembers: kept });
  const partial = reasons.some(r => r.startsWith("LEDGER") || r.startsWith("CRM_READ") || r.startsWith("MEMBER_") || r === "BATCH_LIMIT_MORE_MEMBERS_PENDING");
  // A partial run keeps some stored records as last read (PR #147): their figures are not this run's confirmation, so
  // the day's finance is never COMPLETE (the dashboard shows the sums only when COMPLETE).
  const fin = cumulative.cohort.financial;
  if (partial && fin.status === "COMPLETE") { fin.status = "PARTIAL"; cumulative.financialStatus = "PARTIAL"; }
  const readCompleteness = partial ? "PARTIAL" : "COMPLETE";
  const completeness = partial ? "PARTIAL" : reasons.length ? "UNVERIFIED" : "COMPLETE";
  saveSnapshot(db, { campaignId: WELCOME.campaignId, point: `DAILY:${kstDay(startedAt)}`, calcVersion: CALC_VERSION, asOf, source: SOURCE,
    readCompleteness, completeness, unverified: [...new Set(reasons)].sort(), payload: cumulative, now: now() });
  const all = db.prepare("SELECT classification, status FROM welcome_members").all();
  return { status: completeness, reasons: [...new Set(reasons)].sort(), asOf, ledgerMode: ledger.mode, issuedCount: ledger.issuedCount, newIssues: ledger.rows.length,
    members: all.length, testMembers: all.filter(r => r.classification === "TEST").length, duplicateIssues, inserted, issuesAdded,
    storedIssues: storedIssues.length, missingFromLedger, reappeared: ledger.reappearedIds.length, due: due.length, read, pending: due.length - read,
    byStatus: Object.fromEntries(["OPEN", "FINAL", "CLOSED", "UNDECIDED_CLOSED"].map(k => [k, all.filter(r => r.classification === "CUSTOMER" && r.status === k).length])) };
}

// CLI (Render shell, like promotion-analytics-ops): collect writes the store, so it needs --execute.
//   node scripts/welcome-performance.mjs collect --execute [--max-members 50]
//   node scripts/welcome-performance.mjs report --kind month --day 2027-01-15 | --from 2027-01-01 --to 2027-03-31
export async function runCli(argv, { env = process.env, root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), upstream, now = Date.now } = {}) {
  const a = {};
  for (let i = 1; i < argv.length; i++) if (argv[i].startsWith("--")) a[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
  const { storePath } = storePaths(env, root);
  if (!existsSync(storePath)) throw Object.assign(new Error("the analytics store does not exist"), { code: "NOT_FOUND" });
  const db = openAnalyticsStore(storePath);
  try {
    if (argv[0] === "collect") {
      if (!a.execute) throw Object.assign(new Error("collect writes the store; add --execute after approval"), { code: "NOT_ENABLED" });
      const up = upstream ?? createUpstream({ baseUrl: env.MCP_UPSTREAM_BASE_URL || `http://127.0.0.1:${Number(env.PORT || 8787)}`,
        couponCredential: env.COUPON_READ_BASIC_AUTH || "", memberCredential: env.MEMBER_READ_BASIC_AUTH || "" });
      return await collectWelcome({ db, up, now, maxMembers: Number(a["max-members"] ?? 500),
        testMembers: [...new Set([...DEFAULT_TEST_MEMBERS, ...parseTestReleaseMembers(env.COUPON_TEST_RELEASE_MEMBERS)])] });
    }
    if (argv[0] === "report") {
      ensureWelcomeStore(db);
      const range = a.from && a.to ? { from: a.from, to: a.to } : periodRange(a.kind ?? "month", a.day ?? kstDay(now()));
      return aggregate(loadRecords(db).map(r => ({ ...r, asOf: iso(now()) })), range);
    }
    throw Object.assign(new Error("command must be collect or report"), { code: "VALIDATION_FAILED" });
  } finally { db.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).then(r => console.log(JSON.stringify(r, null, 2)),
    e => { console.error(JSON.stringify({ ok: false, code: e.code ?? "ERROR", message: e.message })); process.exitCode = 1; });
}
