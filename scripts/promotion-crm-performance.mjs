// PROMOTION ANALYTICS STEP 4: purchase conversion and repeat purchase of a campaign's stored CUSTOMER audience,
// with or without the campaign coupon. computeCrmConversion is pure (fixtures test it without Cafe24);
// collectCrmConversion reads through the existing GET gateways only (/api/member-director orders per member,
// /api/coupon-director order detail and the STEP 3 coupon read). Nothing here writes: no snapshot is stored.
//
// The audience is the stored campaign ledger (campaignAudience). Baseline groups are each member's FIRST
// baseline_members revision (initialBaselineStatus): a later purchase never turns NON_BUYER into BUYER.
// "NON_BUYER" means no paid online order in the 90 days before the issue: not a new, first-time or dormant customer.
// A purchase after the issue is not proof that the campaign caused it (no control group): no incremental figure.
import { cafe24OrderAmount } from "./cafe24-order-amount.mjs";
import { collectOrders } from "./promotion-analytics-ops.mjs";
import { AnalyticsError } from "./promotion-analytics.mjs";
import { COLLECT_GRACE_MS, collectCouponPerformance, rowCouponNo, strictMoney } from "./promotion-performance.mjs";
import { ToolError } from "./mcp/upstream.mjs";

export const CALC_VERSION = "crm-conversion-v1";
export const CRM_FINANCIAL_METHOD = "PAYMENT_AMOUNT_AS_SENT_REFUND_NET_UNVERIFIED";
export const REPEAT_WINDOWS = [7, 14, 30, 60, 90];
export const DEFAULT_FOLLOW_UP_DAYS = 90;
export const MAX_FOLLOW_UP_DAYS = 365;
const DAY = 86_400_000;
const ORDER_ID = /^\d{8}-\d{7}$/;
const timeOf = v => typeof v === "string" && v && Number.isFinite(Date.parse(v)) ? Date.parse(v) : typeof v === "number" && Number.isFinite(v) ? v : null;
const iso = t => new Date(t).toISOString();
const kstDay = t => new Date(t + 9 * 3_600_000).toISOString().slice(0, 10);
// Integer sum; null when it leaves the safe integer range.
const sum = xs => { const t = xs.reduce((a, b) => a + b, 0); return Number.isSafeInteger(t) ? t : null; };
const rate = (n, d) => n === null || d === null || d === 0 ? null : n / d;
const round1 = n => n === null ? null : Math.round(n * 10) / 10;
const median = xs => { if (!xs.length) return null; const v = [...xs].sort((a, b) => a - b), m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const avg = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

// First baseline_members revision per member (the fixed classification). Read only.
export function initialBaselineStatus(db, campaignId, calcVersion = "baseline-v1") {
  return new Map(db.prepare(`SELECT member_id, status FROM baseline_members b WHERE campaign_id = ? AND calc_version = ? AND revision =
    (SELECT MIN(revision) FROM baseline_members WHERE campaign_id = b.campaign_id AND member_id = b.member_id AND calc_version = b.calc_version)`)
    .all(campaignId, calcVersion).map(r => [r.member_id, r.status]));
}

// One order of the member list, decided with its detail (embed=items):
//   VALID           paid T, canceled F, every item in an N status: a purchase; amount = strict payment_amount equal
//                   to cafe24OrderAmount, else null (purchase still counted).
//   PARTIAL_CLAIM   paid T, canceled F or M, at least one N item, every other item in a C/R/E (cancel, return,
//                   exchange) status: a purchase, amount and refund net null.
//   UNPAID, CANCELED  no purchase (canceled T is taken from the list; its detail is not read).
//   PAID_AFTER_POINT  payment_date after the point: not a purchase at that point.
//   CLAIM_UNVERIFIED (no N item left), STATE_UNVERIFIED (unknown item status, canceled M with no claimed item, bad
//   item shape), TIME_UNVERIFIED, DETAIL_UNREAD, INCONSISTENT: undecided.
// Purchase time is order_date: an order placed before exposure and paid later is not a campaign purchase. Paid at the
// point is proven only by a payment_date at or before it; without one the current paid state is used (paymentTimeBasis).
const PURCHASE = new Set(["VALID", "PARTIAL_CLAIM"]);
const NO_PURCHASE = new Set(["UNPAID", "CANCELED", "PAID_AFTER_POINT"]);
const SAME = ["order_id", "member_id", "paid", "canceled"];
// payment_date: absent (null, undefined or "") is "not provided"; anything else must be a readable time.
const given = v => v !== null && v !== undefined && v !== "";
function sameOrder(a, b) {
  const paidAtSame = !given(a?.payment_date) || !given(b?.payment_date) || timeOf(a.payment_date) === timeOf(b.payment_date);
  return paidAtSame && SAME.every(k => String(a?.[k] ?? "") === String(b?.[k] ?? "")) && timeOf(a?.order_date) === timeOf(b?.order_date) &&
    strictMoney(a?.actual_order_amount?.payment_amount) === strictMoney(b?.actual_order_amount?.payment_amount);
}
function orderState(row, detail, point) {
  if (row.paid === "F") return { state: "UNPAID" };
  if (row.paid !== "T") return { state: "STATE_UNVERIFIED" };
  if (row.canceled === "T") return { state: "CANCELED" };
  if (row.canceled !== "F" && row.canceled !== "M") return { state: "STATE_UNVERIFIED" };
  if (detail?.status === "NOT_FOUND") return { state: "INCONSISTENT", reason: "a listed order was not found by its detail read" };
  const o = detail?.status === "OK" ? detail.order : null;
  if (!o) return { state: "DETAIL_UNREAD", unread: true };
  if (!sameOrder(row, o)) return { state: "INCONSISTENT", reason: "order list and order detail differ (ID, member, time, state or amount)" };
  if (!Array.isArray(o.items) || !o.items.length || !o.items.every(i => i && typeof i.order_item_code === "string" && i.order_item_code)) {
    return { state: "STATE_UNVERIFIED", reason: "order detail without a valid items array" };
  }
  const codes = o.items.map(i => String(i.order_status ?? ""));
  if (codes.some(c => !/^[NCRE]\d\d$/.test(c))) return { state: "STATE_UNVERIFIED", reason: "unknown item status code" };
  const live = codes.filter(c => c[0] === "N").length;
  if (!live) return { state: "CLAIM_UNVERIFIED" };
  if (row.canceled === "M" && live === codes.length) return { state: "STATE_UNVERIFIED", reason: "partial cancel without a claimed item" };
  // payment_date from the list row or the detail: every given value must be readable (sameOrder already requires two
  // given values to agree); only when neither side gives one is the current paid state used.
  const paidDates = [row.payment_date, o.payment_date].filter(given);
  if (paidDates.some(v => timeOf(v) === null)) return { state: "STATE_UNVERIFIED", reason: "payment_date given but unreadable" };
  const paidAt = paidDates.length ? timeOf(paidDates[0]) : null;
  if (paidAt !== null && paidAt < timeOf(o.order_date)) return { state: "STATE_UNVERIFIED", reason: "payment_date before order_date" };
  if (paidAt !== null && paidAt > point) return { state: "PAID_AFTER_POINT" };
  const timing = paidAt === null ? "CURRENT_PAID_STATE" : "PAYMENT_DATE";
  if (live !== codes.length) return { state: "PARTIAL_CLAIM", amount: null, timing };
  const paid = strictMoney(o.actual_order_amount?.payment_amount);
  return { state: "VALID", amount: paid !== null && cafe24OrderAmount(o) === paid ? paid : null, timing };
}

// Coupon attribution of one purchase order needs both sources to agree: the STEP 3 issue links of this member (current
// ledger, all campaign coupons) and the order's own coupon rows (/orders/coupons, read for every purchase order):
//   ledger LINKED to this order AND a row of a campaign coupon        -> CAMPAIGN_COUPON_ORDER
//   no link, no campaign-coupon row, every use of the member decided  -> NO_CAMPAIGN_COUPON_ORDER (this campaign's
//     coupon was not used; other coupons or member discounts may have been)
//   anything else (result missing, rows unread or a full page, link and rows disagree, a use undecided or unlinked)
//                                                                      -> COUPON_ATTRIBUTION_UNVERIFIED
// A current used_coupon F alone never proves non-use (a coupon used and later restored shows F): the order's rows
// must also show no campaign coupon. The discount amount is not computed here (STEP 3 owns it).
const DETAIL_PAGE = 100;
// issuesByCoupon: Map couponNo -> this member's STEP 3 issues of that coupon (null: a coupon without a usable result).
// Each campaign coupon is checked on its own: its ledger link to this order and its own row on the order must agree.
// A link of coupon A and a row of coupon B never make a coupon order. A row without a coupon number is not "another
// coupon": it leaves the order unverified. The number is rowCouponNo (coupon_no, or coupon_code as Cafe24 sends it).
function attribution(issuesByCoupon, orderId, read, couponNos) {
  if (issuesByCoupon === null) return { attribution: "COUPON_ATTRIBUTION_UNVERIFIED" };
  if (read?.status !== "OK" || !Array.isArray(read.rows) || read.rows.length >= DETAIL_PAGE) return { attribution: "COUPON_ATTRIBUTION_UNVERIFIED", unread: true };
  if (read.rows.some(r => r?.order_id != null && String(r.order_id) !== orderId)) return { attribution: "COUPON_ATTRIBUTION_UNVERIFIED", inconsistent: true };
  if (read.rows.some(r => rowCouponNo(r) === null)) return { attribution: "COUPON_ATTRIBUTION_UNVERIFIED", unknownCoupon: true };
  let matched = false;
  for (const no of couponNos) {
    const linked = issuesByCoupon.get(no).some(i => i.link === "LINKED" && i.orderId === orderId && !i.inconsistent);
    const row = read.rows.some(r => rowCouponNo(r) === no);
    if (linked !== row) return { attribution: "COUPON_ATTRIBUTION_UNVERIFIED", disagree: true };
    matched ||= linked;
  }
  if (matched) return { attribution: "CAMPAIGN_COUPON_ORDER" };
  const all = [...issuesByCoupon.values()].flat();
  if (all.some(i => i.usage === "USAGE_UNVERIFIED" || (i.usage === "USED" && (i.link !== "LINKED" || i.inconsistent)))) return { attribution: "COUPON_ATTRIBUTION_UNVERIFIED" };
  return { attribution: "NO_CAMPAIGN_COUPON_ORDER" };
}

// audience: stored campaign rows (campaignAudience). baselineStatus: Map memberId -> BUYER | NON_BUYER | UNVERIFIED
// (initialBaselineStatus). memberOrders: Map memberId -> { complete, since, until, orders } (member order list,
// KST days). orderDetails: Map orderId -> { status: OK | NOT_FOUND | FAILED, order }. couponResults: STEP 3 results
// (computeCouponPerformance) of every campaign coupon at the same asOf. window: campaign { startAt, endAt }.
// Exposure = the member's earliest CUSTOMER issue time at or before asOf (issues after asOf are not in that point's
// denominator). Orders from exposure to asOf count; asOf may run past endAt by at most followUpDays (follow-up phase).
export function computeCrmConversion({ campaignId = null, audience, baselineStatus = new Map(), memberOrders = new Map(), orderDetails = new Map(), orderCoupons = new Map(),
  couponResults = [], window, asOf, collectedAt = Date.now(), collectionStartedAt = null, followUpDays = DEFAULT_FOLLOW_UP_DAYS }) {
  const start = timeOf(window?.startAt), end = timeOf(window?.endAt);
  if (start === null || end === null || start > end) throw new Error("campaign window needs startAt <= endAt");
  const read = timeOf(collectedAt);
  if (read === null) throw new Error("collectedAt must be a time");
  const point = asOf == null ? read : timeOf(asOf);
  if (point === null) throw new Error("asOf must be an ISO time");
  if (point > read) throw new Error("asOf is after the read: a future point cannot be measured");
  if (!Number.isSafeInteger(followUpDays) || followUpDays < 0 || followUpDays > MAX_FOLLOW_UP_DAYS) throw new Error(`followUpDays must be an integer 0..${MAX_FOLLOW_UP_DAYS}`);
  if (point > end + followUpDays * DAY) throw new Error(`asOf is past the campaign end plus ${followUpDays} follow-up days`);
  const readStart = collectionStartedAt == null ? null : timeOf(collectionStartedAt);
  if (collectionStartedAt != null && (readStart === null || readStart > read)) throw new Error("collectionStartedAt must be a time before collectedAt");
  const readTiming = read === point ? "AT_POINT" : read - point <= COLLECT_GRACE_MS ? "WITHIN_GRACE" : "LATE";
  const unverified = new Set();
  let inconsistent = false, readPartial = false;
  const flag = (reason, bad = false) => { unverified.add(reason); if (bad) inconsistent = true; };
  if (readTiming === "LATE") flag("read after the point: an observation, not the state at the point");

  // Customers and exposure.
  const rows = audience.filter(r => r.classification === "CUSTOMER");
  const couponNos = [...new Set(rows.map(r => String(r.couponNo)))].sort();
  const byMember = new Map();
  for (const r of rows) byMember.set(r.memberId, [...(byMember.get(r.memberId) ?? []), r]);

  // STEP 3 results: one per campaign coupon, same point, and covering exactly this campaign's CUSTOMER issues.
  // A result whose issues differ from the stored audience (another campaign, a missing or extra issue) or whose
  // identifiers conflict (completeness INCONSISTENT) is not used for attribution. Its discount status is not needed.
  const results = new Map();
  for (const r of couponResults) {
    const no = String(r?.payload?.couponNo ?? "");
    if (!couponNos.includes(no)) throw new Error("coupon result of a coupon outside this campaign's audience");
    if (results.has(no)) throw new Error("two coupon results for one coupon");
    if (timeOf(r.asOf) !== point) throw new Error("coupon result describes another point");
    results.set(no, r);
  }
  const usable = new Map();
  for (const no of couponNos) {
    const r = results.get(no);
    if (!r) { readPartial = true; flag("coupon usage not read for a campaign coupon: coupon attribution unverified"); continue; }
    const want = rows.filter(x => String(x.couponNo) === no).map(x => `${x.issueNo}:${x.memberId}`).sort();
    const got = (r.internal?.issues ?? []).map(i => `${i.issueNo}:${i.memberId}`).sort();
    if (JSON.stringify(want) !== JSON.stringify(got)) { flag("coupon result issues differ from the campaign audience", true); continue; }
    if (r.completeness === "INCONSISTENT") { flag("coupon result has conflicting identifiers: coupon attribution unverified"); continue; }
    // STEP 3 reports unknownUsageCount null exactly when its ledger contract failed (incomplete read, issued_count
    // mismatch, bad issue rows): no usage of that coupon is known, so no order can be attributed.
    if (r.payload?.unknownUsageCount == null) { readPartial = true; flag("coupon issue ledger not complete: coupon attribution unverified"); continue; }
    usable.set(no, r);
  }
  // Per coupon, this member's issues; null when any campaign coupon has no usable result.
  const issuesOf = memberId => couponNos.every(no => usable.has(no))
    ? new Map(couponNos.map(no => [no, usable.get(no).internal.issues.filter(i => i.memberId === memberId)])) : null;

  // Issue times must lie inside the campaign window: an issue before the start or after the end is not a valid exposure.
  const issueTime = r => { const t = timeOf(r.issuedAt); return t !== null && t >= start && t <= end ? t : null; };

  // Pass 1: every listed row per member; order IDs listed with different values, or under two members, are conflicts
  // and stay out of every count and subtotal.
  const listed = new Map(), owners = new Map(), conflicted = new Set();
  for (const memberId of byMember.keys()) {
    const got = memberOrders.get(memberId);
    if (!Array.isArray(got?.orders)) continue;
    const byId = new Map();
    let invalid = 0;
    for (const o of got.orders) {
      const id = String(o?.order_id ?? "");
      if (!ORDER_ID.test(id) || String(o.member_id ?? "") !== memberId) { flag("order list row without a valid order ID or of another member", true); invalid++; continue; }
      if (byId.has(id)) { if (JSON.stringify(byId.get(id)) !== JSON.stringify(o)) { flag("the same order returned with different values", true); conflicted.add(id); } continue; }
      byId.set(id, o);
      owners.set(id, new Set([...(owners.get(id) ?? []), memberId]));
    }
    listed.set(memberId, { byId, invalid });
  }
  for (const [id, set] of owners) if (set.size > 1) { flag("the same order ID under two members", true); conflicted.add(id); }

  const members = [];
  for (const [memberId, list] of byMember) {
    const times = list.map(issueTime);
    const seen = times.filter(t => t !== null && t <= point);
    if (!seen.length && list.every(r => timeOf(r.issuedAt) !== null && timeOf(r.issuedAt) > point)) continue; // issued after the point
    const m = { memberId, baseline: ["BUYER", "NON_BUYER"].includes(baselineStatus.get(memberId)) ? baselineStatus.get(memberId) : "UNVERIFIED",
      exposure: times.includes(null) ? null : Math.min(...seen), orders: [], undecided: 0, unplaced: 0, complete: false };
    if (!baselineStatus.has(memberId)) flag("a customer without a stored baseline classification");
    members.push(m);
    if (m.exposure === null) { flag("customer issue time unreadable or outside the campaign window: exposure unverified"); continue; }
    const got = memberOrders.get(memberId);
    const covers = got?.complete === true && Array.isArray(got.orders) && got.since <= kstDay(m.exposure) && got.until >= kstDay(point);
    if (!covers) { readPartial = true; flag("order history not read completely for some customers"); }
    if (!listed.has(memberId)) continue;
    const { byId, invalid } = listed.get(memberId);
    // Orders of an incomplete read still prove a purchase; the member's history stays incomplete.
    m.complete = covers;
    m.unplaced = invalid; // rows that cannot be placed: invalid, foreign, conflicting or without a time
    for (const [id, o] of byId) {
      if (conflicted.has(id)) { m.unplaced++; continue; }
      const at = timeOf(o.order_date);
      if (at === null) { m.unplaced++; flag("order time unreadable"); continue; }
      if (at < m.exposure || at > point) continue;
      const s = orderState(o, orderDetails.get(id), point);
      if (s.unread) readPartial = true;
      if (s.state === "INCONSISTENT") flag(s.reason, true);
      if (s.state === "PARTIAL_CLAIM") flag("partial claim: purchase counted, amount and net unverified");
      if (["CLAIM_UNVERIFIED", "STATE_UNVERIFIED"].includes(s.state)) flag(s.reason ?? "order state or claim undecided");
      if (s.state === "VALID" && s.amount === null) flag("payment_amount not a strict amount equal to the paid amount");
      m.orders.push({ orderId: id, at, ...s });
    }
    m.orders.sort((a, b) => a.at - b.at || (a.orderId < b.orderId ? -1 : 1));
    m.undecided = m.unplaced + m.orders.filter(o => !PURCHASE.has(o.state) && !NO_PURCHASE.has(o.state)).length;

    // STEP 3 cross-check: every coupon-linked order inside the member's window is in the member list with the same values.
    for (const [no, issues] of issuesOf(memberId) ?? []) {
      for (const i of issues) {
        if (i.link !== "LINKED") continue;
        const step3 = usable.get(no).internal.orders.find(x => x.orderId === i.orderId)?.paid;
        const at = timeOf(step3?.order_date);
        if (at !== null && (at < m.exposure || at > point)) continue;
        const mine = byId.get(i.orderId), detail = orderDetails.get(i.orderId);
        if (!mine && !covers) continue; // the list is incomplete: absence proves nothing
        if (!mine || !step3 || !sameOrder(mine, step3) || (detail?.status === "OK" && !sameOrder(detail.order, step3))) {
          flag("a coupon-linked order (STEP 3) differs from or is missing in the member's order history", true);
        }
      }
    }
  }

  // Per member: purchase, first purchase, repeat, coupon type.
  //   decided purchase: a confirmed purchase, or a complete history with every order decided;
  //   history complete: the whole window read and every order decided (needed for order counts and amounts).
  for (const m of members) {
    const buys = m.orders.filter(o => PURCHASE.has(o.state));
    m.historyComplete = m.complete && m.undecided === 0;
    m.purchaser = buys.length ? true : m.historyComplete ? false : null;
    const first = buys[0] ?? null;
    const undecidedBefore = t => !m.complete || m.unplaced > 0 || m.orders.some(o => !PURCHASE.has(o.state) && !NO_PURCHASE.has(o.state) && o.at <= t);
    m.first = first && !undecidedBefore(first.at) ? first : null;
    m.repeats = m.first ? buys.slice(1) : [];
    m.repeatKnown = m.first ? m.repeats.length > 0 || m.historyComplete : false; // a repeat is proven by one confirmed order
    const issues = issuesOf(m.memberId);
    for (const o of buys) {
      const a = attribution(issues, o.orderId, orderCoupons.get(o.orderId), couponNos);
      o.attribution = a.attribution;
      if (a.unread) { readPartial = true; flag("order coupon rows not read for a purchase order"); }
      if (a.inconsistent) flag("order coupon rows name another order", true);
      if (a.disagree) flag("ledger link and order coupon rows disagree for a coupon");
      if (a.unknownCoupon) flag("order coupon row without a coupon number");
    }
    const kinds = new Set(buys.map(o => o.attribution));
    const both = kinds.has("CAMPAIGN_COUPON_ORDER") && kinds.has("NO_CAMPAIGN_COUPON_ORDER");
    // MIXED is proven by one order of each kind; COUPON_ONLY / NON_COUPON_ONLY need the whole history and every
    // purchase attributed; NO_PURCHASE a complete history without purchase.
    m.type = both ? "MIXED" : m.purchaser === false ? "NO_PURCHASE"
      : m.purchaser && m.historyComplete && !kinds.has("COUPON_ATTRIBUTION_UNVERIFIED") ? (kinds.has("CAMPAIGN_COUPON_ORDER") ? "COUPON_ONLY" : "NON_COUPON_ONLY")
      : "UNVERIFIED";
  }
  if (members.some(m => m.type === "UNVERIFIED" && m.purchaser !== null)) flag("coupon attribution unverified for some purchases");

  const eligible = members.length;
  const decided = members.filter(m => m.purchaser !== null);
  const known = !inconsistent && decided.length === eligible; // purchase (conversion) completeness
  const historyComplete = known && members.every(m => m.purchaser === false || m.historyComplete); // order history completeness
  const buyers = members.filter(m => m.purchaser === true);
  const orders = buyers.flatMap(m => m.orders.filter(o => PURCHASE.has(o.state)));
  const amounts = orders.map(o => o.amount ?? null);
  const amountsKnown = historyComplete && !amounts.includes(null) && sum(amounts) !== null; // amount completeness
  const paid = amountsKnown ? sum(amounts) : null;
  const typeCount = t => members.filter(m => m.type === t).length;
  const typesKnown = !inconsistent && typeCount("UNVERIFIED") === 0;
  const ordersOf = a => orders.filter(o => o.attribution === a);
  const attributionKnown = typesKnown && historyComplete && ordersOf("COUPON_ATTRIBUTION_UNVERIFIED").length === 0;
  const amountOf = list => amountsKnown && attributionKnown ? sum(list.map(o => o.amount)) : null;
  const subtotal = list => sum(list.map(o => o.amount).filter(a => a != null));

  const firsts = members.filter(m => m.first);
  const firstsKnown = known && firsts.length === buyers.length;
  const repeatKnown = firstsKnown && firsts.every(m => m.repeatKnown); // who repeated
  const repeatOrdersKnown = repeatKnown && historyComplete; // how many repeat orders and which came first
  const repeaters = firsts.filter(m => m.repeats.length);
  const distinctDay = firsts.filter(m => m.repeats.some(o => kstDay(o.at) !== kstDay(m.first.at)));
  // Fixed windows after each first purchase [first, first + d days], both ends included. Exclusive buckets:
  //   matured (whole window ended by the point; in the denominator), observing (window still open and observable),
  //   truncated (window ends after the follow-up limit: never observable, never "no repeat"), undecided.
  // alreadyRepeatedObservingCustomers: observing customers who already bought again (kept out of the rate until the
  // window ends, which would otherwise bias it upward).
  const followUpEnd = end + followUpDays * DAY;
  const repeatWithinDays = Object.fromEntries(REPEAT_WINDOWS.map(d => {
    let matured = 0, repeated = 0, observing = 0, early = 0, truncated = 0, open = 0;
    for (const m of firsts) {
      const until = m.first.at + d * DAY;
      if (until > point) {
        if (until > followUpEnd) truncated++; else observing++;
        if (m.repeats.some(o => o.at <= until)) early++;
        continue;
      }
      const inside = m.orders.filter(o => o !== m.first && o.at >= m.first.at && o.at <= until);
      if (inside.some(o => PURCHASE.has(o.state))) { matured++; repeated++; }
      else if (m.unplaced || inside.some(o => !NO_PURCHASE.has(o.state))) open++;
      else matured++;
    }
    const final = firstsKnown && open === 0;
    return [d, { maturedCustomers: final ? matured : null, repeatedCustomers: final ? repeated : null, observingCustomers: firstsKnown ? observing : null,
      alreadyRepeatedObservingCustomers: firstsKnown ? early : null, truncatedCustomers: firstsKnown ? truncated : null,
      undecidedCustomers: open, repeatRate: final ? rate(repeated, matured) : null }];
  }));

  const group = g => {
    const list = members.filter(m => m.baseline === g);
    const ok = !inconsistent && list.every(m => m.purchaser !== null);
    const full = ok && list.every(m => m.purchaser === false || m.historyComplete);
    const buy = list.filter(m => m.purchaser === true);
    const gOrders = buy.flatMap(m => m.orders.filter(o => PURCHASE.has(o.state)));
    return { customers: list.length, purchasingCustomers: ok ? buy.length : null, confirmedPurchasingCustomers: buy.length,
      unverifiedCustomers: list.filter(m => m.purchaser === null).length, validOrders: full ? gOrders.length : null, confirmedValidOrders: gOrders.length,
      conversionRate: ok ? rate(buy.length, list.length) : null,
      paidAmount: full && gOrders.every(o => o.amount != null) ? sum(gOrders.map(o => o.amount)) : null, paidAmountConfirmedSubtotal: subtotal(gOrders),
      repeatPurchasingCustomers: ok && buy.every(m => m.first && m.repeatKnown) ? buy.filter(m => m.repeats.length).length : null };
  };

  const days = (a, b) => (b - a) / DAY;
  // Breakdown: the coupon classes and the first/repeat split each partition the same purchase orders, so they add up
  // to the total by construction (tests check it). COMPLETE only when every amount and attribution is decided.
  const parts = [amountOf(ordersOf("CAMPAIGN_COUPON_ORDER")), amountOf(ordersOf("NO_CAMPAIGN_COUPON_ORDER"))];
  const firstPaid = firstsKnown && amountsKnown ? sum(firsts.map(m => m.first.amount)) : null;
  const repeatPaid = repeatOrdersKnown && amountsKnown ? sum(firsts.flatMap(m => m.repeats.map(o => o.amount))) : null;
  const reconcilable = paid !== null && !parts.includes(null) && firstPaid !== null && repeatPaid !== null;
  const payload = {
    campaignId, couponNos, phase: point <= end ? "CAMPAIGN" : "FOLLOW_UP",
    eligibleCustomerCount: eligible,
    observedCustomerCount: decided.length,
    unverifiedCustomerCount: eligible - decided.length,
    confirmedPurchasingCustomerCount: buyers.length,
    purchasingCustomerCount: known ? buyers.length : null,
    nonPurchasingCustomerCount: known ? eligible - buyers.length : null,
    purchaseConversionRate: known ? rate(buyers.length, eligible) : null,
    validOrderCount: historyComplete ? orders.length : null,
    confirmedValidOrderCount: orders.length,
    byBaseline: { BUYER: group("BUYER"), NON_BUYER: group("NON_BUYER"), UNVERIFIED: group("UNVERIFIED") },
    // Exclusive customer types: their sum is always eligibleCustomerCount.
    couponOnlyCustomerCount: typeCount("COUPON_ONLY"), nonCouponOnlyCustomerCount: typeCount("NON_COUPON_ONLY"), mixedCustomerCount: typeCount("MIXED"),
    noPurchaseCustomerCount: typeCount("NO_PURCHASE"), attributionUnverifiedCustomerCount: typeCount("UNVERIFIED"),
    // Overlapping (MIXED in both): never added together as purchasers.
    couponPurchasingCustomerCount: typesKnown ? typeCount("COUPON_ONLY") + typeCount("MIXED") : null,
    nonCouponPurchasingCustomerCount: typesKnown ? typeCount("NON_COUPON_ONLY") + typeCount("MIXED") : null,
    // Order counts per class: confirmed orders read (final only with attributionStatus COMPLETE).
    couponOrderCount: ordersOf("CAMPAIGN_COUPON_ORDER").length, nonCouponOrderCount: ordersOf("NO_CAMPAIGN_COUPON_ORDER").length,
    couponAttributionUnverifiedOrderCount: ordersOf("COUPON_ATTRIBUTION_UNVERIFIED").length,
    firstCampaignPurchaseCustomerCount: firstsKnown ? firsts.length : null,
    repeatPurchasingCustomerCount: repeatKnown ? repeaters.length : null,
    repeatPurchasingCustomerCountDistinctDay: repeatOrdersKnown ? distinctDay.length : null,
    repeatPurchaseRate: repeatKnown ? rate(repeaters.length, firsts.length) : null,
    repeatOrderCount: repeatOrdersKnown ? sum(firsts.map(m => m.repeats.length)) : null,
    averageDaysToFirstPurchase: firstsKnown ? round1(avg(firsts.map(m => days(m.exposure, m.first.at)))) : null,
    medianDaysToFirstPurchase: firstsKnown ? round1(median(firsts.map(m => days(m.exposure, m.first.at)))) : null,
    averageDaysToRepeatPurchase: repeatOrdersKnown ? round1(avg(repeaters.map(m => days(m.first.at, m.repeats[0].at)))) : null,
    repeatWithinDays,
    // Money: paid orders after exposure at payment_amount as Cafe24 sends it. Totals only with a complete order history
    // and every amount decided; confirmed subtotals are never totals. Not incremental (no control group).
    campaignAudiencePaidAmount: paid,
    campaignAudienceNetSales: paid, // amounts are known only for claim-free orders, so net equals paid
    paidAmountConfirmedSubtotal: subtotal(orders),
    campaignCouponOrderPaidAmount: amountOf(ordersOf("CAMPAIGN_COUPON_ORDER")),
    nonCampaignCouponOrderPaidAmount: amountOf(ordersOf("NO_CAMPAIGN_COUPON_ORDER")),
    unverifiedAttributionPaidAmount: amountsKnown ? sum(ordersOf("COUPON_ATTRIBUTION_UNVERIFIED").map(o => o.amount)) : null,
    // Confirmed subtotals per class (orders read so far, amounts known): 0 here is "none confirmed", not a final 0.
    attributionPaidAmountConfirmedSubtotals: { CAMPAIGN_COUPON_ORDER: subtotal(ordersOf("CAMPAIGN_COUPON_ORDER")),
      NO_CAMPAIGN_COUPON_ORDER: subtotal(ordersOf("NO_CAMPAIGN_COUPON_ORDER")), COUPON_ATTRIBUTION_UNVERIFIED: subtotal(ordersOf("COUPON_ATTRIBUTION_UNVERIFIED")) },
    firstPurchasePaidAmount: firstPaid,
    repeatPurchasePaidAmount: repeatPaid,
    amountBreakdownStatus: reconcilable ? "COMPLETE" : "UNVERIFIED",
    averageOrderValue: paid === null ? null : rate(paid, orders.length),
    averageSpendPerPurchasingCustomer: paid === null ? null : rate(paid, buyers.length),
    // PAYMENT_DATE: every purchase paid at or before the point by its payment_date. CURRENT_PAID_STATE: at least one
    // purchase has no payment_date, so "paid at the point" is the current paid state, not a past observation.
    paymentTimeBasis: orders.length ? (orders.every(o => o.timing === "PAYMENT_DATE") ? "PAYMENT_DATE" : "CURRENT_PAID_STATE") : null,
    amountScope: "PURCHASE_ORDERS_AFTER_EXPOSURE", financialMethod: CRM_FINANCIAL_METHOD, causalLift: null,
    purchaseStatus: inconsistent ? "INCONSISTENT" : known ? "COMPLETE" : "UNVERIFIED",
    orderHistoryStatus: inconsistent ? "INCONSISTENT" : historyComplete ? "COMPLETE" : "UNVERIFIED",
    attributionStatus: inconsistent ? "INCONSISTENT" : attributionKnown ? "COMPLETE" : "UNVERIFIED",
    financialStatus: amountsKnown ? "COMPLETE" : "UNVERIFIED",
    repeatStatus: repeatOrdersKnown ? "COMPLETE" : "UNVERIFIED",
    readTiming, collectionStartedAt: readStart === null ? null : iso(readStart), collectedAt: iso(read)
  };
  // Every required aggregate status feeds the overall completeness: a status left UNVERIFIED without a reason flagged
  // above (for example a paid total beyond the safe integer range) still keeps the result from COMPLETE. Rates that are
  // null for a normal reason (no customers, windows not matured) have no status here and do not count.
  if (historyComplete && !amounts.includes(null) && paid === null) flag("paid amount total beyond the safe integer range");
  for (const k of ["purchaseStatus", "orderHistoryStatus", "attributionStatus", "financialStatus", "repeatStatus"]) {
    if (payload[k] === "UNVERIFIED" && !unverified.size) flag(`${k} unverified`);
  }
  const readCompleteness = eligible && members.every(m => !memberOrders.has(m.memberId)) ? "UNAVAILABLE" : readPartial ? "PARTIAL" : "COMPLETE";
  const completeness = readCompleteness !== "COMPLETE" ? readCompleteness : inconsistent ? "INCONSISTENT" : unverified.size ? "UNVERIFIED" : "COMPLETE";
  return { asOf: iso(point), collectedAt: iso(read), readTiming, payload, readCompleteness, completeness, unverified: [...unverified].sort(),
    internal: { members } };
}

export const CRM_FIELDS = ["campaignId", "couponNos", "phase", "eligibleCustomerCount", "observedCustomerCount", "unverifiedCustomerCount",
  "confirmedPurchasingCustomerCount", "purchasingCustomerCount", "nonPurchasingCustomerCount", "purchaseConversionRate", "validOrderCount",
  "confirmedValidOrderCount", "byBaseline", "couponOnlyCustomerCount", "nonCouponOnlyCustomerCount", "mixedCustomerCount", "noPurchaseCustomerCount",
  "attributionUnverifiedCustomerCount", "couponPurchasingCustomerCount", "nonCouponPurchasingCustomerCount", "couponOrderCount", "nonCouponOrderCount",
  "couponAttributionUnverifiedOrderCount", "firstCampaignPurchaseCustomerCount", "repeatPurchasingCustomerCount", "repeatPurchasingCustomerCountDistinctDay",
  "repeatPurchaseRate", "repeatOrderCount", "averageDaysToFirstPurchase", "medianDaysToFirstPurchase", "averageDaysToRepeatPurchase", "repeatWithinDays",
  "campaignAudiencePaidAmount", "campaignAudienceNetSales", "paidAmountConfirmedSubtotal", "campaignCouponOrderPaidAmount", "nonCampaignCouponOrderPaidAmount",
  "unverifiedAttributionPaidAmount", "attributionPaidAmountConfirmedSubtotals", "firstPurchasePaidAmount", "repeatPurchasePaidAmount", "amountBreakdownStatus", "paymentTimeBasis", "averageOrderValue", "averageSpendPerPurchasingCustomer",
  "amountScope", "financialMethod", "causalLift", "purchaseStatus", "orderHistoryStatus", "attributionStatus", "financialStatus", "repeatStatus", "readTiming",
  "collectionStartedAt", "collectedAt"];
// Aggregates only (no member or order IDs): the shape a later crm-conversion-v1 snapshot would carry. Not saved here.
export const crmPayload = result => Object.fromEntries(CRM_FIELDS.map(k => [k, result.payload[k] ?? null]));

// Live read: the STEP 3 coupon result of every campaign coupon, each customer's order list from the KST day of
// exposure to the point (89-day windows, collectOrders), and the detail and coupon rows of every listed order that
// may be a purchase (paid T, canceled F or M). Gateway reads are memoised, so an order STEP 3 read is not read again.
// One explicit point (asOf, default the collection start) is passed to every step. A failed coupon read does not stop
// the purchase figures: that coupon's attribution stays unverified. No retry: a failed read stays failed.
export async function collectCrmConversion(up, { campaignId = null, audience, baselineStatus, window, asOf, followUpDays, now = Date.now, ledgers = new Map() }) {
  const collectionStartedAt = now();
  const point = asOf ?? iso(collectionStartedAt);
  // Memo only for order detail and order coupon rows (/api/coupon-director/orders/...), which STEP 3 and STEP 4 both
  // read. The coupon and issue ledger reads (/coupons, /coupons/{no}/issues) always go to Cafe24: collectLedger reads
  // the coupon before and after the pages to detect a change, and a cached second read would hide it.
  const memo = new Map();
  const reader = { ...up,
    getCouponJson: (path, params) => {
      if (!path.startsWith("/api/coupon-director/orders/")) return up.getCouponJson(path, params);
      const key = `${path} ${JSON.stringify(params)}`;
      if (!memo.has(key)) memo.set(key, up.getCouponJson(path, params).catch(e => { memo.delete(key); throw e; }));
      return memo.get(key);
    } };
  const customers = audience.filter(r => r.classification === "CUSTOMER");
  const couponResults = [];
  for (const couponNo of [...new Set(customers.map(r => String(r.couponNo)))].sort()) {
    try { couponResults.push(await collectCouponPerformance(reader, { couponNo, audience, window, asOf: point, now, ledger: ledgers.get(couponNo) ?? null })); }
    catch (e) { if (!(e instanceof AnalyticsError || e instanceof ToolError)) throw e; } // missing result: attribution unverified
  }
  const until = kstDay(timeOf(point));
  const memberOrders = new Map(), orderDetails = new Map(), orderCoupons = new Map();
  for (const memberId of [...new Set(customers.map(r => r.memberId))].sort()) {
    const times = customers.filter(r => r.memberId === memberId).map(r => timeOf(r.issuedAt));
    if (times.includes(null) || times.some(t => t < timeOf(window.startAt) || t > timeOf(window.endAt))) continue; // exposure unverified
    const since = kstDay(Math.min(...times));
    if (since > until) continue;
    const got = (await collectOrders(reader, [memberId], { since, until })).get(memberId);
    memberOrders.set(memberId, { ...got, since, until });
    for (const o of got.orders) {
      const id = String(o?.order_id ?? "");
      if (!ORDER_ID.test(id) || o.paid !== "T" || !["F", "M"].includes(o.canceled)) continue;
      try {
        const body = await reader.getCouponJson(`/api/coupon-director/orders/${id}`, { shop_no: 1, embed: "items" });
        orderDetails.set(id, body?.order && typeof body.order === "object" ? { status: "OK", order: body.order } : { status: "FAILED" });
      } catch (e) { orderDetails.set(id, { status: e?.details?.status === 404 ? "NOT_FOUND" : "FAILED" }); }
      // Same parameters as STEP 3, so a row set it read is served from the memo.
      try {
        const body = await reader.getCouponJson("/api/coupon-director/orders/coupons", { shop_no: 1, order_id: id, limit: DETAIL_PAGE });
        orderCoupons.set(id, Array.isArray(body?.coupons) ? { status: "OK", rows: body.coupons } : { status: "FAILED" });
      } catch { orderCoupons.set(id, { status: "FAILED" }); }
    }
  }
  const result = computeCrmConversion({ campaignId, audience, baselineStatus, memberOrders, orderDetails, orderCoupons, couponResults, window, asOf: point,
    collectedAt: now(), collectionStartedAt, followUpDays });
  result.internal.couponResults = couponResults; // per-issue usage and discount (WELCOME engine); internal, never sent out
  return result;
}
