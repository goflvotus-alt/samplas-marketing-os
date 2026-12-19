// COUPON DIRECTOR read layer. GET only, transport injected: get(path, params) -> parsed body,
// throwing { httpStatus } on failure (same shape as cafe24-script-client cafe24Get).
// Every source returns an explicit status. Failures never become zero rows.

// Cafe24 docs 2026-09-01: request limit 100 items, offset max 8000 (beyond that needs sin_issue_no).
export const COUPON_READ_PAGE_SIZE = 100;
export const COUPON_READ_MAX_OFFSET = 8000;
const pageSize = COUPON_READ_PAGE_SIZE;
const maxPages = COUPON_READ_MAX_OFFSET / pageSize + 1; // offsets 0..8000; still full at the last page marks the source incomplete.
const money = value => {
  if (value === null || value === undefined || value === "") return null;
  const number = Math.round(Number(value));
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
};
const day = value => (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null);
const sum = values => values.some(value => value === null) ? null : values.reduce((a, b) => a + b, 0);

function failure(source, error) {
  const httpStatus = Number(error?.httpStatus) || null;
  const status = httpStatus === 401 ? "auth_failed" : httpStatus === 403 ? "denied" :
    httpStatus === 404 ? "not_found" : httpStatus === 429 ? "rate_limited" : "failed";
  return { source, status, httpStatus, count: null, message: String(error?.message || error).slice(0, 200) };
}

async function read(source, action) {
  try {
    const { rows, complete = true } = await action();
    return { source, status: !complete ? "incomplete" : rows.length ? "ok" : "empty", count: rows.length, rows };
  } catch (error) {
    return { ...failure(source, error), rows: null };
  }
}

async function paged(get, path, params, field) {
  const rows = [];
  for (let page = 0; page < maxPages; page++) {
    const body = await get(path, { ...params, limit: pageSize, offset: page * pageSize });
    const batch = body?.[field];
    if (!Array.isArray(batch)) throw Object.assign(new Error(`Missing ${field} array`), { httpStatus: null });
    rows.push(...batch);
    if (batch.length < pageSize) return { rows, complete: true };
  }
  return { rows, complete: false };
}

export const readCoupons = (get, { shopNo, couponNos }) => read("coupons", () =>
  paged(get, "/coupons", { shop_no: shopNo, coupon_no: couponNos?.join(",") }, "coupons"));

export const readCouponIssues = (get, { shopNo, couponNo }) => read(`issues:${couponNo}`, () =>
  paged(get, `/coupons/${encodeURIComponent(couponNo)}/issues`, { shop_no: shopNo }, "issues"));

export const readOrder = (get, { shopNo, orderId }) => read(`order:${orderId}`, async () => {
  const body = await get(`/orders/${encodeURIComponent(orderId)}`, { shop_no: shopNo, embed: "items" });
  if (!body?.order?.order_id) throw Object.assign(new Error("Missing order"), { httpStatus: null });
  return { rows: [body.order] };
});

export function normalizeIssue(raw, { mallId, shopNo }) {
  return {
    mallId, shopNo, couponNo: String(raw.coupon_no), issueNo: String(raw.issue_no), memberId: raw.member_id,
    issuedAt: raw.issued_date, issuedOn: day(raw.issued_date),
    usedOn: raw.used_coupon === "T" ? day(raw.used_date) : null,
    relatedOrderId: raw.used_coupon === "T" && raw.related_order_id ? String(raw.related_order_id) : null,
    expiresOn: day(raw.expiration_date)
  };
}

// Order-time member group: list /orders sends group_no_when_ordering, single /orders/{id} sends
// customer_group_no_when_ordering. Missing, non-positive or conflicting values stay UNVERIFIED.
export function orderGroupLabel(raw) {
  const values = [raw?.group_no_when_ordering, raw?.customer_group_no_when_ordering]
    .filter(value => value !== undefined && value !== null && value !== "").map(String);
  if (!values.length || values.some(value => !/^[1-9]\d*$/.test(value)) || new Set(values).size > 1) return "UNVERIFIED";
  return `group:${values[0]}`;
}

// Completed claim codes seen in SAMPLAS orders: C40 cancel, R40 return (refund complete).
const completed = item => item.order_status === "C40" || item.order_status === "R40";
const claimDay = item => day(item.refund_date) || day(item.cancel_date) || day(item.return_confirmed_date);

// Returns { order, adjustmentsComplete, warnings } in coupon-performance input shape.
export function normalizeOrder(raw, applications, { mallId, shopNo }) {
  const initial = raw.initial_order_amount || {};
  const items = raw.items || [];
  const warnings = [];
  const grossSales = money(initial.order_price_amount);
  const itemCouponDiscount = sum(items.map(item => money(item.coupon_discount_price)));
  // ponytail: assumes order-level coupon_discount_price includes product coupons; confirm against
  // GET /orders/{id}/paymentamount on the first real redemption, then drop this subtraction if wrong.
  const totalCoupon = money(initial.coupon_discount_price);
  const orderCouponDiscount = totalCoupon !== null && itemCouponDiscount !== null && totalCoupon >= itemCouponDiscount ?
    totalCoupon - itemCouponDiscount : null;
  if (orderCouponDiscount === null) warnings.push("coupon_split_unverified");
  const membershipDiscount = money(initial.membership_discount_amount);
  const otherDiscount = sum(["set_product_discount_amount", "app_discount_amount", "market_other_discount_amount"]
    .map(field => money(initial[field]) ?? 0));
  const deductions = sum([orderCouponDiscount, itemCouponDiscount, membershipDiscount, otherDiscount]);
  const netSales = grossSales !== null && deductions !== null && grossSales >= deductions ? grossSales - deductions : null;
  const unknownCosts = { vat: null, cogs: null, consignmentFee: null, paymentFee: null, otherVariableCost: null };
  const sale = { eventId: "sale", kind: "sale", date: day(raw.order_date), grossSales, netSales,
    orderCouponDiscount, itemCouponDiscount, membershipDiscount, ...unknownCosts };

  const events = [sale];
  let adjustmentsComplete = true;
  const done = items.filter(completed);
  if (raw.canceled === "T" && done.length === items.length && items.length) {
    const date = done.map(claimDay).filter(Boolean).sort().at(-1);
    const kind = done.some(item => item.order_status === "R40") ? "return" : "cancel";
    events.push({ ...sale, eventId: `${kind}:full`, kind, date });
  } else {
    const orderLevelZero = orderCouponDiscount === 0 && membershipDiscount === 0 && otherDiscount === 0;
    for (const item of done) {
      const unit = money(item.product_price) !== null && money(item.option_price) !== null ?
        money(item.product_price) + money(item.option_price) : null;
      const gross = unit === null ? null : unit * Number(item.quantity);
      const itemCoupon = money(item.coupon_discount_price);
      const net = orderLevelZero && gross !== null && itemCoupon !== null ? gross - itemCoupon : null;
      if (net === null) adjustmentsComplete = false;
      events.push({ eventId: `${item.order_status}:${item.order_item_code}`, kind: item.order_status === "R40" ? "return" : "cancel",
        date: claimDay(item), grossSales: gross, netSales: net, itemCouponDiscount: itemCoupon,
        orderCouponDiscount: orderLevelZero ? 0 : null, membershipDiscount: orderLevelZero ? 0 : null, ...unknownCosts });
    }
    if (!adjustmentsComplete) warnings.push("partial_claim_allocation_unverified");
  }
  if (items.some(item => /^[CR]/.test(item.order_status) && !completed(item))) warnings.push("claim_in_progress");
  return {
    order: { mallId, shopNo, orderId: String(raw.order_id), memberId: raw.member_id || null,
      grade: orderGroupLabel(raw), applications, events },
    adjustmentsComplete, warnings
  };
}

// Full read for a set of campaign coupons. Output plugs straight into buildCouponPerformance.
export async function readCouponFacts(get, { mallId, shopNo, couponNos }) {
  const scope = { mallId, shopNo };
  const sources = [];
  const coupons = await readCoupons(get, { shopNo, couponNos });
  sources.push(coupons);
  const issuances = [];
  let issuesComplete = true;
  for (const couponNo of couponNos) {
    const result = await readCouponIssues(get, { shopNo, couponNo });
    sources.push(result);
    if (!result.rows || result.status === "incomplete") issuesComplete = false;
    for (const raw of result.rows || []) issuances.push(normalizeIssue(raw, scope));
  }

  const byOrder = new Map();
  for (const issue of issuances) {
    if (!issue.relatedOrderId) continue;
    if (!byOrder.has(issue.relatedOrderId)) byOrder.set(issue.relatedOrderId, []);
    byOrder.get(issue.relatedOrderId).push({ couponNo: issue.couponNo, issueNo: issue.issueNo });
  }
  const orders = [];
  const warnings = [];
  let ordersComplete = issuesComplete;
  let adjustmentsComplete = true;
  for (const [orderId, applications] of byOrder) {
    const result = await readOrder(get, { shopNo, orderId });
    sources.push(result);
    const raw = result.rows?.[0];
    if (!raw) { ordersComplete = false; continue; }
    if (raw.paid !== "T") { warnings.push({ orderId, warning: "unpaid_order_not_recognized" }); continue; }
    const normalized = normalizeOrder(raw, applications, scope);
    orders.push(normalized.order);
    adjustmentsComplete &&= normalized.adjustmentsComplete;
    for (const warning of normalized.warnings) warnings.push({ orderId, warning });
    if ((normalized.order.events[0].orderCouponDiscount ?? 0) + (normalized.order.events[0].itemCouponDiscount ?? 0) === 0) {
      warnings.push({ orderId, warning: "issue_used_but_order_shows_no_coupon_discount" });
    }
  }
  return {
    coupons: coupons.rows, issuances, orders, warnings,
    sources: sources.map(({ rows, ...status }) => status),
    coverage: { issuances: issuesComplete, orders: ordersComplete, adjustments: ordersComplete && adjustmentsComplete }
  };
}

// Audience roster from order history (read_order only; no read_customer). Grade is the group at
// the member's latest order, not current grade (UNVERIFIED when unknown), and members who never ordered are absent.
export function rosterFromOrders(rawOrders) {
  const members = new Map();
  for (const raw of rawOrders) {
    if (!raw.member_id || raw.paid !== "T" || raw.canceled === "T") continue;
    const amountKrw = money(raw.actual_order_amount?.payment_amount);
    const date = day(raw.order_date);
    const entry = members.get(raw.member_id) || { memberId: raw.member_id, grade: "UNVERIFIED", lastOrder: "", purchases: [] };
    if (amountKrw > 0 && date) entry.purchases.push({ date, amountKrw });
    if (date && date >= entry.lastOrder) { entry.lastOrder = date; entry.grade = orderGroupLabel(raw); }
    members.set(raw.member_id, entry);
  }
  return [...members.values()].map(({ lastOrder, ...entry }) => entry);
}

// get() adapter for the Render COUPON DIRECTOR routes (scripts/coupon-read-api.mjs).
export function couponReadHttpGet({ baseUrl, credential, fetchImpl = fetch, timeoutMs = 20_000 }) {
  const base = String(baseUrl).replace(/\/$/, "");
  const authorization = `Basic ${Buffer.from(String(credential)).toString("base64")}`;
  return async (path, params = {}) => {
    const url = new URL(`${base}/api/coupon-director${path}`);
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    let response;
    try {
      response = await fetchImpl(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { authorization } });
    } catch {
      throw Object.assign(new Error("Coupon GET gateway unreachable"), { retryable: true });
    }
    let body;
    try { body = await response.json(); } catch { body = null; }
    if (!response.ok || !body?.ok) throw Object.assign(new Error(body?.error || `HTTP ${response.status}`), { httpStatus: response.status });
    return body;
  };
}
