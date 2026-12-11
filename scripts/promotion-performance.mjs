// PROMOTION ANALYTICS STEP 3: coupon use, linked orders, coupon discount and order state for one campaign coupon.
// computeCouponPerformance is pure (fixtures test it without Cafe24); collectCouponPerformance reads through the
// existing COUPON DIRECTOR GET gateways only. Nothing here writes to Cafe24, the coupon write store or the analytics
// store; a caller may pass performancePayload(...) to saveSnapshot (D+N / DAILY points) after separate approval.
//
// Not verified live (no real coupon order existed at 2026-12-11): the /orders/coupons record fields (coupon_no,
// coupon_value_final) and how a coupon order's amounts look after a partial claim. Money figures therefore always
// carry financialMethod "UNVERIFIED_NO_LIVE_COUPON_ORDER" until the first real coupon order is checked read-only.
import { collectLedger } from "./promotion-analytics-ops.mjs";
import { cafe24OrderAmount, parseCafe24Money } from "./cafe24-order-amount.mjs";

export const CALC_VERSION = "coupon-usage-v1";
export const FINANCIAL_METHOD = "UNVERIFIED_NO_LIVE_COUPON_ORDER";
const ORDER_ID = /^\d{8}-\d{7}$/;
const ms = v => typeof v === "string" && v && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null;
// ponytail: fixed 1-hour grace between a point and its collection; a later read cannot see a use made before the
// point and restored afterwards, so such a read stays UNVERIFIED (no past re-collection exists).
const COLLECT_GRACE_MS = 3_600_000;

// Per-issue attributes, kept apart: usage, link, order state, coupon detail.
//   usage:  UNUSED | USED | USAGE_UNVERIFIED (used_coupon not T/F, issue missing from the ledger, ledger incomplete)
//   link:   LINKED | USED_ORDER_UNLINKED | ORDER_NOT_FOUND | ORDER_UNREAD | ORDER_MEMBER_MISMATCH | null (not used)
//   order:  VALID | CANCELED | UNPAID | PARTIAL_CLAIM_UNVERIFIED | CLAIM_OR_EXCHANGE_UNVERIFIED | STATE_UNVERIFIED | null
//   detail: CONFIRMED | COUPON_DETAIL_MISMATCH | DETAIL_UNREAD | AMOUNT_UNVERIFIED | null
// Order state: paid "T" and canceled "F" with every item in an N status is VALID. canceled "T" is a full cancel
// (its payment_amount is not reliably 0 in the local cache, so it is excluded, never subtracted). canceled "M" is a
// partial claim: net stays unverified. Items in claim or exchange status (C/R/E other than a full cancel) stay
// unverified: no refund or exchange amount is guessed.
function orderState(o, window) {
  const at = ms(o.order_date);
  if (at === null || at < window.start || at > window.end) return "ORDER_TIME_UNVERIFIED";
  if (o.paid !== "T") return o.paid === "F" ? "UNPAID" : "STATE_UNVERIFIED";
  if (o.canceled === "T") return "CANCELED";
  if (o.canceled === "M") return "PARTIAL_CLAIM_UNVERIFIED";
  if (o.canceled !== "F") return "STATE_UNVERIFIED";
  const items = Array.isArray(o.items) ? o.items : null;
  if (!items?.length) return "STATE_UNVERIFIED";
  if (!items.every(i => /^N\d\d$/.test(String(i.order_status ?? "")))) return "CLAIM_OR_EXCHANGE_UNVERIFIED";
  // The paid amount must be the order's own actual payment_amount: a cafe24OrderAmount fallback (another field, a
  // stored-value restore) or an unreadable value is not a verified paid amount.
  const paid = parseCafe24Money(o.actual_order_amount?.payment_amount);
  return paid !== null && paid >= 0 && cafe24OrderAmount(o) === paid ? "VALID" : "AMOUNT_UNVERIFIED";
}

// The campaign coupon's own discount in one order: the /orders/coupons rows of this coupon number only (other
// coupons in the same order are never added). Never the coupon rate times the order amount.
function couponDetail(read, couponNo, order) {
  if (!read || read.status !== "OK" || !Array.isArray(read.rows)) return { detail: "DETAIL_UNREAD", discount: null };
  const rows = read.rows.filter(r => String(r.coupon_no ?? "") === couponNo);
  if (!rows.length) return { detail: "COUPON_DETAIL_MISMATCH", discount: null };
  // A row repeated as is counts once; two different rows for one order item are a conflict, never summed or picked.
  const byItem = new Map();
  for (const r of rows) {
    const key = String(r.order_item_code ?? ""), text = JSON.stringify([r.order_item_code ?? null, r.coupon_value_final ?? null]);
    if (!key || (byItem.has(key) && byItem.get(key).text !== text)) return { detail: "AMOUNT_UNVERIFIED", discount: null };
    byItem.set(key, { text, value: r.coupon_value_final });
  }
  const values = [...byItem.values()].map(r => parseCafe24Money(r.value));
  if (values.some(v => v === null || v < 0)) return { detail: "AMOUNT_UNVERIFIED", discount: null };
  const discount = values.reduce((a, b) => a + b, 0);
  // Cross-check on one basis: a VALID order has no claim, so its initial and actual order-level coupon discount must
  // be the same readable value, and it must cover this coupon's part.
  const initial = parseCafe24Money(order?.initial_order_amount?.coupon_discount_price);
  const actual = parseCafe24Money(order?.actual_order_amount?.coupon_discount_price);
  if (initial === null || initial !== actual || discount > initial) return { detail: "AMOUNT_UNVERIFIED", discount: null };
  return { detail: "CONFIRMED", discount };
}

const sum = xs => xs.reduce((a, b) => a + b, 0);

// audience: stored rows of the campaign (campaignAudience); only CUSTOMER rows of couponNo count.
// ledger: { complete, rows } (collectLedger). orders / orderCoupons: Map orderId -> { status: OK | NOT_FOUND | FAILED,
// order | rows }. Returns { payload, readCompleteness, completeness, unverified, internal } where internal (issues and
// order IDs) never leaves the process.
// window: the campaign's { startAt, endAt } (uses and orders outside it are not attributed). asOf: the point the figures
// describe (D+n / DAILY); uses and orders after it are left out of that point. collectedAt: when the read was made.
export function computeCouponPerformance({ couponNo, audience, ledger, orders = new Map(), orderCoupons = new Map(), window, asOf, collectedAt = Date.now() }) {
  couponNo = String(couponNo);
  const win = { start: ms(window?.startAt), end: ms(window?.endAt) };
  if (win.start === null || win.end === null) throw new Error("campaign window startAt and endAt are required");
  const point = asOf == null ? null : ms(asOf);
  if (asOf != null && point === null) throw new Error("asOf must be an ISO time");
  const cutoff = Math.min(win.end, point ?? Infinity);
  const customers = audience.filter(r => String(r.couponNo) === couponNo && r.classification === "CUSTOMER");
  const unverified = new Set();
  const rowsById = new Map();
  let duplicateIssue = false;
  for (const r of ledger?.rows ?? []) {
    const id = String(r.issue_no ?? "");
    if (rowsById.has(id)) duplicateIssue = true;
    rowsById.set(id, r);
  }
  const countOk = ledger?.issuedCount === undefined || ledger.issuedCount === (ledger?.rows?.length ?? -1);
  const ledgerOk = ledger?.complete === true && !duplicateIssue && countOk;
  if (!ledger?.complete) unverified.add("issue ledger not read completely");
  if (!countOk) unverified.add("issue ledger rows differ from issued_count");
  if (point !== null && collectedAt - point > COLLECT_GRACE_MS) unverified.add("read after the point: a use before the point that was later restored cannot be seen");
  if (duplicateIssue) unverified.add("issue ledger returned a duplicate issue number");

  const issues = customers.map(c => {
    const row = rowsById.get(c.issueNo);
    const out = { issueNo: c.issueNo, memberId: c.memberId, usage: "USAGE_UNVERIFIED", link: null, orderId: null, order: null, detail: null, discount: null };
    if (!ledgerOk) return out;
    if (!row) { unverified.add("a customer issue is missing from the complete ledger"); return { ...out, inconsistent: true }; }
    if (String(row.member_id ?? "") !== c.memberId) { unverified.add("ledger member differs from the stored audience"); return { ...out, inconsistent: true }; }
    if (row.used_coupon === "F") return { ...out, usage: "UNUSED" };
    if (row.used_coupon !== "T") { unverified.add("used_coupon is neither T nor F"); return out; }
    const usedAt = ms(row.used_date);
    if (usedAt === null) { unverified.add("used issue without a readable used_date"); return out; }
    if (usedAt < win.start) { unverified.add("use before the campaign start"); return { ...out, inconsistent: true }; }
    if (usedAt > cutoff) return { ...out, usage: "UNUSED", usedAfterPoint: true };
    const orderId = String(row.related_order_id ?? "");
    if (!ORDER_ID.test(orderId)) return { ...out, usage: "USED", link: "USED_ORDER_UNLINKED" };
    const read = orders.get(orderId);
    if (!read || read.status === "FAILED") return { ...out, usage: "USED", link: "ORDER_UNREAD", orderId };
    if (read.status === "NOT_FOUND") return { ...out, usage: "USED", link: "ORDER_NOT_FOUND", orderId };
    if (String(read.order.member_id ?? "") !== c.memberId) return { ...out, usage: "USED", link: "ORDER_MEMBER_MISMATCH", orderId };
    const state = orderState(read.order, { start: win.start, end: cutoff });
    return { ...out, usage: "USED", link: "LINKED", orderId, order: state, ...couponDetail(orderCoupons.get(orderId), couponNo, read.order) };
  });

  const usageKnown = ledgerOk && issues.every(i => i.usage !== "USAGE_UNVERIFIED");
  const used = issues.filter(i => i.usage === "USED");
  // Orders: unique per order ID inside the campaign (a LINKED order always belongs to the issue's member, so two
  // issues on one order are the same customer's; the order and its coupon discount count once).
  const byOrder = new Map();
  for (const i of used) if (i.link === "LINKED" && !byOrder.has(i.orderId)) byOrder.set(i.orderId, i);
  const orderRows = [...byOrder.values()].map(i => ({ orderId: i.orderId, memberId: i.memberId, state: i.order, detail: i.detail,
    discount: i.discount, paid: orders.get(i.orderId).order }));
  const valid = orderRows.filter(o => o.state === "VALID");
  const unlinked = used.filter(i => i.link === "USED_ORDER_UNLINKED").length;
  const unread = used.filter(i => i.link === "ORDER_UNREAD").length;
  const notFound = used.filter(i => i.link === "ORDER_NOT_FOUND").length;
  const memberMismatch = used.filter(i => i.link === "ORDER_MEMBER_MISMATCH").length;
  const unverifiedOrders = orderRows.filter(o => !["VALID", "CANCELED", "UNPAID"].includes(o.state) || (o.state === "VALID" && o.detail !== "CONFIRMED")).length;
  if (unlinked) unverified.add("used issue without a related order");
  if (notFound) unverified.add("related order not found");
  if (memberMismatch) unverified.add("related order belongs to another member");
  if (orderRows.some(o => o.state === "PARTIAL_CLAIM_UNVERIFIED")) unverified.add("partial claim: net amount unverified");
  if (orderRows.some(o => ["CLAIM_OR_EXCHANGE_UNVERIFIED", "STATE_UNVERIFIED"].includes(o.state))) unverified.add("order claim, exchange or state unverified");
  if (orderRows.some(o => o.state === "ORDER_TIME_UNVERIFIED")) unverified.add("order time missing or outside the campaign window or point");
  if (orderRows.some(o => o.state === "AMOUNT_UNVERIFIED")) unverified.add("order payment_amount unreadable or not the paid amount");
  if (valid.some(o => o.detail !== "CONFIRMED")) unverified.add("coupon detail missing, unread or not matching this coupon");

  // Every used issue resolved to a read order with a decided state: only then are money totals final.
  const resolved = usageKnown && !unlinked && !unread && !notFound && !memberMismatch && unverifiedOrders === 0;
  const validPaid = sum(valid.map(o => cafe24OrderAmount(o.paid)));
  const noClaims = orderRows.every(o => o.state === "VALID" || o.state === "UNPAID");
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
    unlinkedUsedCouponCount: usageKnown ? unlinked + notFound + memberMismatch : null,
    canceledCouponOrderCount: usageKnown ? orderRows.filter(o => o.state === "CANCELED").length : null,
    partialClaimOrderCount: usageKnown ? orderRows.filter(o => o.state === "PARTIAL_CLAIM_UNVERIFIED").length : null,
    unverifiedOrderCount: usageKnown ? unverifiedOrders + unread : null,
    // Money: final totals only when resolved; the confirmed subtotal is never reported as the total.
    couponOrderPaidAmount: resolved ? validPaid : null,
    couponOrderPaidAmountConfirmedSubtotal: usageKnown ? sum(valid.filter(o => o.detail === "CONFIRMED").map(o => cafe24OrderAmount(o.paid))) : null,
    couponOrderNetSales: resolved && noClaims ? validPaid : null,
    actualCouponDiscountAmount: resolved ? sum(valid.map(o => o.discount)) : null,
    verifiedRefundAmount: resolved && noClaims ? 0 : null,
    financialMethod: FINANCIAL_METHOD
  };
  const readCompleteness = !ledger?.complete ? (ledger?.rows ? "PARTIAL" : "UNAVAILABLE") : unread ? "PARTIAL" : "COMPLETE";
  const inconsistent = duplicateIssue || !countOk || issues.some(i => i.inconsistent) || memberMismatch;
  const completeness = readCompleteness !== "COMPLETE" ? (readCompleteness === "UNAVAILABLE" ? "UNAVAILABLE" : "PARTIAL")
    : inconsistent ? "INCONSISTENT" : unverified.size ? "UNVERIFIED" : "COMPLETE";
  return { payload, readCompleteness, completeness, unverified: [...unverified].sort(), internal: { issues, orders: orderRows } };
}

export const PERFORMANCE_FIELDS = ["couponNo", "issuedCouponCount", "uniqueCustomerCount", "usedCouponCount", "unusedCouponCount", "unknownUsageCount",
  "uniqueCouponUsers", "couponUsageRate", "linkedCouponOrderCount", "validCouponOrderCount", "uniqueCouponOrderCustomers", "unlinkedUsedCouponCount",
  "canceledCouponOrderCount", "partialClaimOrderCount", "unverifiedOrderCount", "couponOrderPaidAmount", "couponOrderPaidAmountConfirmedSubtotal",
  "couponOrderNetSales", "actualCouponDiscountAmount", "verifiedRefundAmount", "financialMethod"];
// Snapshot payload: the allowlisted aggregates only (no member, issue or order IDs).
export const performancePayload = result => Object.fromEntries(PERFORMANCE_FIELDS.map(k => [k, result.payload[k] ?? null]));

// Several campaigns: sales add up per unique order; an order linked by more than one campaign is counted once and
// reported as attribution unresolved, never assigned to one campaign.
export function combineCampaignOrders(results) {
  const owners = new Map();
  for (const [campaignId, r] of Object.entries(results)) for (const o of r.internal.orders) {
    const entry = owners.get(o.orderId) ?? { campaigns: new Set(), row: o, conflict: false };
    entry.campaigns.add(campaignId);
    if (entry.row.state !== o.state || cafe24OrderAmount(entry.row.paid) !== cafe24OrderAmount(o.paid)) entry.conflict = true;
    owners.set(o.orderId, entry);
  }
  const all = [...owners.values()];
  const valid = all.filter(x => x.row.state === "VALID");
  // The same order read with another state or amount in two results: no copy is picked; the total stays null.
  const conflicting = all.filter(x => x.conflict).length;
  return { uniqueOrderCount: all.length, validOrderCount: conflicting ? null : valid.length,
    validPaidAmount: conflicting ? null : sum(valid.map(x => cafe24OrderAmount(x.row.paid))),
    attributionUnresolvedOrderCount: all.filter(x => x.campaigns.size > 1).length, conflictingOrderCount: conflicting };
}

// Live read through the coupon gateway: the full ledger (pages + issued_count stability), then for each related
// order of a used customer issue its detail (embed=items) and its coupon rows. A 404 is NOT_FOUND; any other
// failure is FAILED (the read is then PARTIAL, never zero).
export async function collectCouponPerformance(up, { couponNo, audience, window, asOf, now = Date.now }) {
  const collected = await collectLedger(up, String(couponNo));
  const customerIssues = new Set(audience.filter(r => String(r.couponNo) === String(couponNo) && r.classification === "CUSTOMER").map(r => r.issueNo));
  const orderIds = [...new Set(collected.ledger.rows.filter(r => customerIssues.has(String(r.issue_no)) && r.used_coupon === "T")
    .map(r => String(r.related_order_id ?? "")).filter(id => ORDER_ID.test(id)))].sort();
  const orders = new Map(), orderCoupons = new Map();
  const status = e => (e?.details?.status === 404 ? "NOT_FOUND" : "FAILED");
  for (const id of orderIds) {
    try {
      const body = await up.getCouponJson(`/api/coupon-director/orders/${id}`, { shop_no: 1, embed: "items" });
      orders.set(id, body?.order?.order_id ? { status: "OK", order: body.order } : { status: "FAILED" });
    } catch (e) { orders.set(id, { status: status(e) }); }
    try {
      const body = await up.getCouponJson("/api/coupon-director/orders/coupons", { shop_no: 1, order_id: id, limit: 100 });
      orderCoupons.set(id, Array.isArray(body?.coupons) && body.coupons.length < 100 ? { status: "OK", rows: body.coupons } : { status: "FAILED" });
    } catch (e) { orderCoupons.set(id, { status: status(e) }); }
  }
  return computeCouponPerformance({ couponNo, audience, ledger: collected.ledger, orders, orderCoupons, window, asOf, collectedAt: now() });
}
