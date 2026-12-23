// PROMOTION ANALYTICS STEP 3: coupon use, linked orders, coupon discount and order state for one campaign coupon.
// computeCouponPerformance is pure (fixtures test it without Cafe24); collectCouponPerformance reads through the
// existing COUPON DIRECTOR GET gateways only; savePerformanceSnapshot stores a result as a D+n / DAILY snapshot (only
// after separate approval in production). Nothing here writes to Cafe24 or the coupon write store.
//
// Not verified live (no real coupon order existed at 2026-12-11): the /orders/coupons record fields (coupon_no,
// coupon_value_final, order_item_code) and how a coupon order's amounts look after a partial claim. Money figures
// therefore always carry financialMethod "UNVERIFIED_NO_LIVE_COUPON_ORDER" until the first real coupon order is checked.
import { collectLedger } from "./promotion-analytics-ops.mjs";
import { cafe24OrderAmount, parseCafe24Money } from "./cafe24-order-amount.mjs";
import { getCampaign, reportingPoints, saveSnapshot, snapshotHistory } from "./promotion-analytics.mjs";

export const CALC_VERSION = "coupon-usage-v1";
export const FINANCIAL_METHOD = "UNVERIFIED_NO_LIVE_COUPON_ORDER";
const ORDER_ID = /^\d{8}-\d{7}$/;
const ISSUE_NO = /^\d{1,30}$/;
// Coupon number of a /orders/coupons row. Live check 2026-12-23 (4 WELCOME orders): Cafe24 sends coupon_code, not
// coupon_no; fixtures and other sources send coupon_no. Digit strings only (a 19-digit number loses precision as a JS
// Number, so a number type is refused). A value given but invalid, or both given and different: null (unverified).
export function rowCouponNo(r) {
  const given = [r?.coupon_no, r?.coupon_code].filter(v => v !== undefined && v !== null && v !== "");
  if (!given.length || given.some(v => typeof v !== "string" || !ISSUE_NO.test(v))) return null;
  return given.every(v => v === given[0]) ? given[0] : null;
}
const DETAIL_PAGE = 100; // /orders/coupons request limit; a full page is not a complete read
const timeOf = v => typeof v === "string" && v && Number.isFinite(Date.parse(v)) ? Date.parse(v) : typeof v === "number" && Number.isFinite(v) ? v : null;
const iso = t => new Date(t).toISOString();
// ponytail: fixed 1-hour grace for collection delay. Within it a read counts as taken at the point; it is not proof
// of the exact past state. Later reads (LATE) cannot see a use made before the point and restored afterwards, so
// they stay UNVERIFIED observations.
export const COLLECT_GRACE_MS = 3_600_000;

// Strict source amount: a non-negative number, or a digit string (optional thousands commas and decimals). Rounded
// like the standard parseCafe24Money, then cross-checked against it. Blank, comma-only, boolean, malformed,
// negative, non-finite or unsafe values are null, never 0.
export function strictMoney(value) {
  let n;
  if (typeof value === "number") n = value;
  else if (typeof value === "string" && /^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(value)) n = Number(value.replace(/,/g, ""));
  else return null;
  if (!Number.isFinite(n) || n < 0) return null;
  const rounded = Math.round(n);
  return Number.isSafeInteger(rounded) && parseCafe24Money(value) === rounded ? rounded : null;
}

// Per-issue attributes, kept apart: usage, link, order state, coupon detail.
//   usage:  UNUSED | USED | USAGE_UNVERIFIED
//   link:   LINKED | USED_ORDER_UNLINKED | ORDER_NOT_FOUND | ORDER_UNREAD | ORDER_ID_MISMATCH | ORDER_MEMBER_MISMATCH | null
//   order:  VALID | CANCELED | UNPAID | PARTIAL_CLAIM_UNVERIFIED | CLAIM_OR_EXCHANGE_UNVERIFIED | ORDER_TIME_UNVERIFIED |
//           AMOUNT_UNVERIFIED | STATE_UNVERIFIED | null
//   detail: CONFIRMED | COUPON_DETAIL_MISMATCH | DETAIL_UNREAD | AMOUNT_UNVERIFIED | null
// Order state: paid "T", canceled "F", every item in an N status and a strict payment_amount equal to cafe24OrderAmount
// is VALID. canceled "T" (full cancel) is excluded, never subtracted. canceled "M" (partial claim), claim or exchange
// items stay unverified: no refund or exchange amount is guessed.
function orderState(o, start, cutoff) {
  const at = timeOf(o.order_date);
  if (at === null || at < start || at > cutoff) return "ORDER_TIME_UNVERIFIED";
  if (o.paid !== "T") return o.paid === "F" ? "UNPAID" : "STATE_UNVERIFIED";
  if (o.canceled === "T") return "CANCELED";
  if (o.canceled === "M") return "PARTIAL_CLAIM_UNVERIFIED";
  if (o.canceled !== "F") return "STATE_UNVERIFIED";
  if (!o.items.every(i => /^N\d\d$/.test(String(i.order_status ?? "")))) return "CLAIM_OR_EXCHANGE_UNVERIFIED";
  const paid = strictMoney(o.actual_order_amount?.payment_amount);
  return paid !== null && cafe24OrderAmount(o) === paid ? "VALID" : "AMOUNT_UNVERIFIED";
}

// Required order detail shape: an object whose order_id is a string and whose items each carry an order_item_code.
const validOrderShape = o => o && typeof o === "object" && typeof o.order_id === "string" && Array.isArray(o.items) && o.items.length > 0 &&
  o.items.every(i => i && typeof i.order_item_code === "string" && i.order_item_code);

// The campaign coupon's own discount in one order, from /orders/coupons:
// - every row with an order_id must name this order, and every row must name one of this order's items;
// - a row without an order item (order-level coupon) only as the single row of the order (see below);
// - this coupon's rows only (other coupons never added); a row repeated as is counts once; two different rows of this
//   coupon for one item are a conflict;
// - all coupon rows of the order (any coupon) must add up to the order-level coupon discount, which must be the same
//   strict value initially and now. A smaller sum means the detail may be incomplete.
// Never the coupon rate times the order amount.
function couponDetail(read, couponNo, order, orderId) {
  if (!read || read.status !== "OK" || !Array.isArray(read.rows) || read.rows.length >= DETAIL_PAGE) return { detail: "DETAIL_UNREAD", discount: null };
  const items = new Set(order.items.map(i => i.order_item_code));
  const seen = new Map();
  for (const r of read.rows) {
    if (r?.order_id != null && String(r.order_id) !== orderId) return { detail: "COUPON_DETAIL_MISMATCH", discount: null, inconsistent: true };
    const no = rowCouponNo(r);
    if (no === null) return { detail: "AMOUNT_UNVERIFIED", discount: null };
    const item = typeof r?.order_item_code === "string" ? r.order_item_code : "";
    if (!item) {
      // Order-level coupon (live shape 2026-12-23: order_item_code null, coupon_value_final null, amount in
      // coupon_value). Confirmed only as the order's single coupon row, with every item's coupon_discount_price an
      // explicit 0 (not allocated to items; a missing item value is not 0). Mixed, repeated or item rows: unverified.
      if (r.order_item_code !== null || r.coupon_value_final !== null || read.rows.length !== 1 ||
        !order.items.every(i => strictMoney(i.coupon_discount_price) === 0)) return { detail: "AMOUNT_UNVERIFIED", discount: null };
      seen.set(`${no}:`, { coupon: no, value: strictMoney(r.coupon_value) });
      continue;
    }
    if (!items.has(item)) return { detail: "COUPON_DETAIL_MISMATCH", discount: null, inconsistent: true };
    const key = `${no}:${item}`, text = JSON.stringify(r.coupon_value_final ?? null);
    if (seen.has(key) && seen.get(key).text !== text) return { detail: "AMOUNT_UNVERIFIED", discount: null };
    seen.set(key, { coupon: no, text, value: strictMoney(r.coupon_value_final) });
  }
  const rows = [...seen.values()];
  if (!rows.some(r => r.coupon === couponNo)) return { detail: "COUPON_DETAIL_MISMATCH", discount: null };
  if (rows.some(r => r.value === null)) return { detail: "AMOUNT_UNVERIFIED", discount: null };
  const initial = strictMoney(order.initial_order_amount?.coupon_discount_price);
  const actual = strictMoney(order.actual_order_amount?.coupon_discount_price);
  const all = sum(rows.map(r => r.value));
  if (initial === null || initial !== actual || all !== initial) return { detail: "AMOUNT_UNVERIFIED", discount: null };
  return { detail: "CONFIRMED", discount: sum(rows.filter(r => r.coupon === couponNo).map(r => r.value)) };
}

const sum = xs => xs.reduce((a, b) => a + b, 0);

// audience: stored rows of the campaign (campaignAudience); only CUSTOMER rows of couponNo count, each checked against
// its own stored issue and expiry time. ledger: { complete, issuedCount, rows } (collectLedger). orders /
// orderCoupons: Map orderId -> { status: OK | NOT_FOUND | FAILED, order | rows }.
// window: the campaign { startAt, endAt }. asOf: the point the figures describe (default: collectedAt); uses and orders
// after it are left out. collectedAt: when the read was made (asOf after it is refused).
// Returns { asOf, collectedAt, readTiming, payload, readCompleteness, completeness, unverified, internal }; internal
// (member, issue and order IDs) never leaves the process.
export function computeCouponPerformance({ couponNo, audience, ledger, orders = new Map(), orderCoupons = new Map(), window, asOf, collectedAt = Date.now() }) {
  couponNo = String(couponNo);
  const start = timeOf(window?.startAt), end = timeOf(window?.endAt);
  if (start === null || end === null || start > end) throw new Error("campaign window needs startAt <= endAt");
  const read = timeOf(collectedAt);
  if (read === null) throw new Error("collectedAt must be a time");
  const point = asOf == null ? read : timeOf(asOf);
  if (point === null) throw new Error("asOf must be an ISO time");
  if (point > read) throw new Error("asOf is after the read: a future point cannot be measured");
  const readTiming = read - point === 0 ? "AT_POINT" : read - point <= COLLECT_GRACE_MS ? "WITHIN_GRACE" : "LATE";
  const cutoff = Math.min(end, point);
  const unverified = new Set();
  let inconsistent = false;
  const flag = (reason, bad = false) => { unverified.add(reason); if (bad) inconsistent = true; };
  if (readTiming === "LATE") flag("read after the point: an observation, not the state at the point (a use later restored cannot be seen)");

  // Stored CUSTOMER rows: unique issue numbers.
  const customers = audience.filter(r => String(r.couponNo) === couponNo && r.classification === "CUSTOMER");
  const audienceOk = new Set(customers.map(c => c.issueNo)).size === customers.length;
  if (!audienceOk) flag("stored audience repeats a customer issue number", true);

  // Ledger contract: rows array, issued_count a non-negative integer equal to the rows, valid and distinct issue
  // numbers of this coupon. A failed read is never zero rows.
  const rows = Array.isArray(ledger?.rows) ? ledger.rows : null;
  const issuedCount = Number.isSafeInteger(ledger?.issuedCount) && ledger.issuedCount >= 0 ? ledger.issuedCount : null;
  const rowsById = new Map();
  let badRow = false;
  for (const r of rows ?? []) {
    const id = String(r?.issue_no ?? "");
    if (!ISSUE_NO.test(id) || String(r?.coupon_no ?? "") !== couponNo || rowsById.has(id)) badRow = true;
    rowsById.set(id, r);
  }
  const readOk = ledger?.complete === true && rows !== null && issuedCount !== null;
  if (rows === null) flag("issue ledger unavailable");
  else if (!readOk) flag("issue ledger not read completely or issued_count unreadable");
  if (readOk && issuedCount !== rows.length) flag("issue ledger rows differ from issued_count", true);
  if (readOk && badRow) flag("issue ledger has an invalid, foreign or duplicate issue number", true);
  const ledgerOk = readOk && issuedCount === rows.length && !badRow && audienceOk;

  const issues = customers.map(c => {
    const out = { issueNo: c.issueNo, memberId: c.memberId, usage: "USAGE_UNVERIFIED", link: null, orderId: null, order: null, detail: null, discount: null };
    if (!ledgerOk) return out;
    const row = rowsById.get(c.issueNo);
    if (!row) { flag("a customer issue is missing from the complete ledger", true); return out; }
    if (String(row.member_id ?? "") !== c.memberId) { flag("ledger member differs from the stored audience", true); return out; }
    if (row.used_coupon === "F") return { ...out, usage: "UNUSED" };
    if (row.used_coupon !== "T") { flag("used_coupon is neither T nor F"); return out; }
    // Use time against this issue's own stored issue and expiry time (not only the campaign window).
    const usedAt = timeOf(row.used_date), issuedAt = timeOf(c.issuedAt), expiresAt = timeOf(c.expiresAt);
    if (usedAt === null || issuedAt === null || expiresAt === null) { flag("use, issue or expiry time unreadable"); return out; }
    if (usedAt < issuedAt) { flag("use before the issue time", true); return out; }
    if (usedAt > expiresAt) { flag("use after the expiry time", true); return out; }
    if (usedAt > cutoff) return { ...out, usage: "UNUSED", usedAfterPoint: true };
    const orderId = String(row.related_order_id ?? "");
    if (!ORDER_ID.test(orderId)) return { ...out, usage: "USED", link: "USED_ORDER_UNLINKED" };
    const got = orders.get(orderId);
    if (got?.status === "NOT_FOUND") return { ...out, usage: "USED", link: "ORDER_NOT_FOUND", orderId };
    if (got?.status !== "OK" || !validOrderShape(got.order)) return { ...out, usage: "USED", link: "ORDER_UNREAD", orderId };
    if (got.order.order_id !== orderId) return { ...out, usage: "USED", link: "ORDER_ID_MISMATCH", orderId };
    if (String(got.order.member_id ?? "") !== c.memberId) return { ...out, usage: "USED", link: "ORDER_MEMBER_MISMATCH", orderId };
    const detail = couponDetail(orderCoupons.get(orderId), couponNo, got.order, orderId);
    return { ...out, usage: "USED", link: "LINKED", orderId, order: orderState(got.order, start, cutoff), ...detail };
  });

  const usageKnown = ledgerOk && issues.every(i => i.usage !== "USAGE_UNVERIFIED");
  const used = issues.filter(i => i.usage === "USED");
  // Orders: unique per order ID inside the campaign (a LINKED order belongs to the issue's member, so two issues on one
  // order are the same customer's; the order and its coupon discount count once).
  const byOrder = new Map();
  for (const i of used) if (i.link === "LINKED" && !byOrder.has(i.orderId)) byOrder.set(i.orderId, i);
  const orderRows = [...byOrder.values()].map(i => ({ orderId: i.orderId, memberId: i.memberId, state: i.order, detail: i.detail,
    discount: i.discount, paid: orders.get(i.orderId).order }));
  const valid = orderRows.filter(o => o.state === "VALID");
  const count = link => used.filter(i => i.link === link).length;
  const unlinked = count("USED_ORDER_UNLINKED"), notFound = count("ORDER_NOT_FOUND"), orderUnread = count("ORDER_UNREAD");
  const idMismatch = count("ORDER_ID_MISMATCH"), memberMismatch = count("ORDER_MEMBER_MISMATCH");
  const detailUnread = valid.filter(o => o.detail === "DETAIL_UNREAD").length;
  const unverifiedOrders = orderRows.filter(o => !["VALID", "CANCELED", "UNPAID"].includes(o.state) || (o.state === "VALID" && o.detail !== "CONFIRMED")).length;
  if (unlinked) flag("used issue without a related order");
  if (notFound) flag("related order not found");
  if (idMismatch) flag("order detail returned another order ID", true);
  if (memberMismatch) flag("related order belongs to another member", true);
  if (orderRows.some(o => o.state === "PARTIAL_CLAIM_UNVERIFIED")) flag("partial claim: net amount unverified");
  if (orderRows.some(o => ["CLAIM_OR_EXCHANGE_UNVERIFIED", "STATE_UNVERIFIED"].includes(o.state))) flag("order claim, exchange or state unverified");
  if (orderRows.some(o => o.state === "ORDER_TIME_UNVERIFIED")) flag("order time missing or outside the campaign start..point");
  if (orderRows.some(o => o.state === "AMOUNT_UNVERIFIED")) flag("order payment_amount not a strict amount equal to the paid amount");
  if (used.some(i => i.inconsistent)) flag("coupon detail names another order or an item not in the order", true);
  if (valid.some(o => o.detail !== "CONFIRMED")) flag("coupon detail unread, incomplete or not matching this coupon");

  // Money totals only when every used issue resolved to a read order with a decided state and a confirmed detail.
  const resolved = usageKnown && !unlinked && !orderUnread && !notFound && !idMismatch && !memberMismatch && unverifiedOrders === 0;
  const validPaid = sum(valid.map(o => cafe24OrderAmount(o.paid)));
  // Refund net needs a verified refund source. None is read here (no claim rows is not a refund of 0), so net sales and
  // refund stay null whenever a coupon order exists; with no linked order both are 0 by definition.
  // ponytail: no refund source read in STEP 3; gate on it when a verified refund read exists (STEP 07-K).
  const refundVerified = resolved && orderRows.length === 0;
  const payload = {
    couponNo,
    issuedCouponCount: customers.length,
    uniqueCustomerCount: new Set(customers.map(c => c.memberId)).size,
    usedCouponCount: usageKnown ? used.length : null,
    unusedCouponCount: usageKnown ? issues.filter(i => i.usage === "UNUSED").length : null,
    unknownUsageCount: ledgerOk ? issues.filter(i => i.usage === "USAGE_UNVERIFIED").length : null,
    uniqueCouponUsers: usageKnown ? new Set(used.map(i => i.memberId)).size : null,
    couponUsageRate: usageKnown && customers.length ? used.length / customers.length : null,
    linkedCouponOrderCount: usageKnown ? orderRows.length : null,
    validCouponOrderCount: resolved ? valid.length : null,
    uniqueCouponOrderCustomers: resolved ? new Set(valid.map(o => o.memberId)).size : null,
    unlinkedUsedCouponCount: usageKnown ? unlinked + notFound + idMismatch + memberMismatch : null,
    canceledCouponOrderCount: usageKnown ? orderRows.filter(o => o.state === "CANCELED").length : null,
    partialClaimOrderCount: usageKnown ? orderRows.filter(o => o.state === "PARTIAL_CLAIM_UNVERIFIED").length : null,
    unverifiedOrderCount: usageKnown ? unverifiedOrders + orderUnread : null,
    // Money: final totals only when resolved; the confirmed subtotal is never the total. Discount and paid amounts
    // cover VALID orders only: a canceled order's discount is left out, not asserted as 0.
    couponOrderPaidAmount: resolved ? validPaid : null,
    couponOrderPaidAmountConfirmedSubtotal: usageKnown ? sum(valid.filter(o => o.detail === "CONFIRMED").map(o => cafe24OrderAmount(o.paid))) : null,
    couponOrderNetSales: refundVerified ? validPaid : null,
    actualCouponDiscountAmount: resolved ? sum(valid.map(o => o.discount)) : null,
    amountScope: "VALID_ORDERS_ONLY",
    verifiedRefundAmount: refundVerified ? 0 : null,
    financialMethod: FINANCIAL_METHOD,
    readTiming,
    collectedAt: iso(read)
  };
  const readCompleteness = rows === null ? "UNAVAILABLE" : !readOk || orderUnread || detailUnread ? "PARTIAL" : "COMPLETE";
  const completeness = readCompleteness !== "COMPLETE" ? (readCompleteness === "UNAVAILABLE" ? "UNAVAILABLE" : "PARTIAL")
    : inconsistent ? "INCONSISTENT" : unverified.size ? "UNVERIFIED" : "COMPLETE";
  return { asOf: iso(point), collectedAt: iso(read), readTiming, payload, readCompleteness, completeness,
    unverified: [...unverified].sort(), internal: { issues, orders: orderRows } };
}

export const PERFORMANCE_FIELDS = ["couponNo", "issuedCouponCount", "uniqueCustomerCount", "usedCouponCount", "unusedCouponCount", "unknownUsageCount",
  "uniqueCouponUsers", "couponUsageRate", "linkedCouponOrderCount", "validCouponOrderCount", "uniqueCouponOrderCustomers", "unlinkedUsedCouponCount",
  "canceledCouponOrderCount", "partialClaimOrderCount", "unverifiedOrderCount", "couponOrderPaidAmount", "couponOrderPaidAmountConfirmedSubtotal",
  "couponOrderNetSales", "actualCouponDiscountAmount", "amountScope", "verifiedRefundAmount", "financialMethod", "readTiming", "collectedAt"];
// Snapshot payload: the allowlisted aggregates only (no member, issue or order IDs).
export const performancePayload = result => Object.fromEntries(PERFORMANCE_FIELDS.map(k => [k, result.payload[k] ?? null]));

// Stores a result as the D+n / DAILY snapshot of its own asOf, through saveSnapshot (revisions kept, member IDs
// refused). Refused: BASELINE; a point whose time is not the result's asOf (D+n = campaignStartAt + n days; DAILY:
// the result's KST day); a LATE read over a point that already has a revision (a past snapshot is never replaced by
// today's state). The snapshot row's collected time is the save time; payload.collectedAt is the read time.
export function savePerformanceSnapshot(db, { campaignId, point, result, source = "cafe24-coupon-director-gateway", now = Date.now() }) {
  const campaign = getCampaign(db, campaignId);
  if (!campaign) throw new Error("unknown campaign");
  const m = /^(?:D\+(\d{1,3})|DAILY:(\d{4}-\d{2}-\d{2}))$/.exec(String(point));
  if (!m) throw new Error("performance point must be D+n or DAILY:YYYY-MM-DD (never BASELINE)");
  const expected = m[1] !== undefined ? reportingPoints(campaign.campaignStartAt, [Number(m[1])])[0].asOf : null;
  if (expected !== null && expected !== result.asOf) throw new Error(`result asOf ${result.asOf} is not the time of ${point} (${expected})`);
  if (m[2] !== undefined && iso(Date.parse(result.asOf) + 9 * 3_600_000).slice(0, 10) !== m[2]) throw new Error(`result asOf ${result.asOf} is not on ${point} (KST)`);
  if (result.readTiming === "LATE" && snapshotHistory(db, campaignId, point, CALC_VERSION).length) throw new Error("a LATE read cannot add a revision to an existing point");
  return saveSnapshot(db, { campaignId, point, calcVersion: CALC_VERSION, asOf: result.asOf, source, readCompleteness: result.readCompleteness,
    completeness: result.completeness, unverified: result.unverified, payload: performancePayload(result), now });
}

// Several campaigns (results keyed by campaign ID). Each order counts once; an order linked by more than one campaign
// is reported as attribution unresolved, never assigned to one campaign. Totals are null unless every result is
// COMPLETE, all describe the same asOf, and no order is read with another member, state or amount in two results;
// the confirmed subtotal (VALID orders with a confirmed detail, no conflict) is reported apart.
export function combineCampaignOrders(results) {
  const list = Object.entries(results);
  const owners = new Map();
  for (const [campaignId, r] of list) for (const o of r.internal.orders) {
    const entry = owners.get(o.orderId) ?? { campaigns: new Set(), row: o, conflict: false };
    entry.campaigns.add(campaignId);
    if (entry.row.memberId !== o.memberId || entry.row.state !== o.state || cafe24OrderAmount(entry.row.paid) !== cafe24OrderAmount(o.paid)) entry.conflict = true;
    owners.set(o.orderId, entry);
  }
  const all = [...owners.values()];
  const reasons = [];
  if (list.some(([, r]) => r.completeness !== "COMPLETE")) reasons.push("a campaign result is not COMPLETE");
  if (new Set(list.map(([, r]) => r.asOf)).size > 1) reasons.push("campaign results describe different points");
  const conflicting = all.filter(x => x.conflict).length;
  if (conflicting) reasons.push("an order was read with another member, state or amount");
  const valid = all.filter(x => x.row.state === "VALID");
  const confirmed = valid.filter(x => !x.conflict && x.row.detail === "CONFIRMED");
  const final = reasons.length === 0;
  return { campaigns: list.length, uniqueOrderCount: all.length, validOrderCount: final ? valid.length : null, confirmedValidOrderCount: confirmed.length,
    validPaidAmount: final ? sum(valid.map(x => cafe24OrderAmount(x.row.paid))) : null,
    validPaidAmountConfirmedSubtotal: sum(confirmed.map(x => cafe24OrderAmount(x.row.paid))),
    attributionUnresolvedOrderCount: all.filter(x => x.campaigns.size > 1).length, conflictingOrderCount: conflicting,
    completeness: final ? "COMPLETE" : "UNVERIFIED", reasons, financialMethod: FINANCIAL_METHOD };
}

// Live read through the coupon gateway: the full ledger (pages + issued_count stability), then for each related
// order of a used customer issue its detail (embed=items) and its coupon rows. A 404 is NOT_FOUND; any other
// failure, or a full detail page, is FAILED (the read is then PARTIAL, never zero).
// ledger: an already read { ledger } (WELCOME reads the audience members' rows by member_id); default: the full ledger.
export async function collectCouponPerformance(up, { couponNo, audience, window, asOf, now = Date.now, ledger = null }) {
  const collected = ledger ?? await collectLedger(up, String(couponNo));
  const customerIssues = new Set(audience.filter(r => String(r.couponNo) === String(couponNo) && r.classification === "CUSTOMER").map(r => r.issueNo));
  const orderIds = [...new Set(collected.ledger.rows.filter(r => customerIssues.has(String(r.issue_no)) && r.used_coupon === "T")
    .map(r => String(r.related_order_id ?? "")).filter(id => ORDER_ID.test(id)))].sort();
  const orders = new Map(), orderCoupons = new Map();
  const status = e => (e?.details?.status === 404 ? "NOT_FOUND" : "FAILED");
  for (const id of orderIds) {
    try {
      const body = await up.getCouponJson(`/api/coupon-director/orders/${id}`, { shop_no: 1, embed: "items" });
      orders.set(id, body?.order && typeof body.order === "object" ? { status: "OK", order: body.order } : { status: "FAILED" });
    } catch (e) { orders.set(id, { status: status(e) }); }
    try {
      const body = await up.getCouponJson("/api/coupon-director/orders/coupons", { shop_no: 1, order_id: id, limit: DETAIL_PAGE });
      orderCoupons.set(id, Array.isArray(body?.coupons) ? { status: "OK", rows: body.coupons } : { status: "FAILED" });
    } catch (e) { orderCoupons.set(id, { status: "FAILED" }); }
  }
  return computeCouponPerformance({ couponNo, audience, ledger: collected.ledger, orders, orderCoupons, window, asOf, collectedAt: now() });
}
