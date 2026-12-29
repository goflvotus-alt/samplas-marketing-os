// COUPON DIRECTOR read-only HTTP routes. Own credential (COUPON_READ_BASIC_AUTH); the generic /api
// credentials (internal Basic, operator session, loopback) never open these routes.
// Cafe24 docs 2026-09-01: /coupons and /coupons/{coupon_no}/issues need READ_PROMOTION;
// /orders/{order_id} and /orders/coupons need READ_ORDER. Request limit 100 items, offset max 8000.
import { createHash, timingSafeEqual } from "node:crypto";

export const COUPON_READ_PREFIX = "/api/coupon-director/";

const digits = /^\d{1,30}$/;
const orderIdPattern = /^\d{8}-\d{7}$/;
const paging = {
  limit: value => /^\d{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= 100,
  offset: value => /^\d{1,4}$/.test(value) && Number(value) <= 8000,
  shop_no: value => /^\d{1,4}$/.test(value) && Number(value) >= 1
};

// Response projections: only fields the coupon reports need. No names, e-mail, phone, address or bank data.
export const issueFields = ["coupon_no", "issue_no", "member_id", "group_no", "issued_date", "expiration_date",
  "used_coupon", "used_date", "related_order_id"];
const couponFields = ["shop_no", "coupon_no", "coupon_type", "coupon_name", "benefit_type", "benefit_text",
  "benefit_percentage", "benefit_price", "issue_type", "issue_sub_type", "available_period_type",
  "available_begin_datetime", "available_end_datetime", "available_day_from_issued", "issue_max_count",
  "issue_max_count_by_user", "issued_count", "deleted", "is_stopped_issued_coupon", "created_date",
  // Issuance state as Cafe24 sends it. is_stopped_issued_coupon did not match the admin "발급중지" state
  // (live check 2026-12-02), so the admin state is read from these raw fields once verified.
  "issue_status", "pause_begin_datetime", "pause_end_datetime", "issue_reserved", "issue_reserved_date",
  // STEP 07-C: conditions shown on the approval page and compared after a create (documented GET /coupons response fields).
  "benefit_percentage_max_price", "benefit_percentage_round_unit", "available_price_type", "available_order_price_type",
  "available_min_price", "available_scope", "available_product", "available_product_list", "available_category",
  "available_category_list", "issue_member_group_no", "issue_member_group_name", "issue_limit", "same_user_reissue",
  "available_coupon_count_by_order", "send_sms_for_issue", "send_email_for_issue", "use_notification_when_login",
  // STEP 08-E: required by POST /coupons; re-read so a create can be verified.
  "available_site", "show_product_detail", "issue_member_group_no_list",
  // STEP 10: 적용 계산 기준 (E/I), documented in the GET /coupons response; re-read to verify a create.
  "available_amount_type"];
export const orderFields = ["shop_no", "order_id", "member_id", "paid", "canceled", "order_date", "payment_date",
  "cancel_date", "group_no_when_ordering", "initial_order_amount", "actual_order_amount",
  // Cafe24 names the order-time member group differently per endpoint: list /orders uses
  // group_no_when_ordering, single /orders/{order_id} uses customer_group_no_when_ordering (live check 2026-12-02).
  "customer_group_no_when_ordering"];
const itemFields = ["order_item_code", "product_no", "variant_code", "quantity", "product_price", "option_price",
  "additional_discount_price", "coupon_discount_price", "app_item_discount_amount", "payment_amount",
  "order_status", "claim_code", "claim_quantity", "ordered_date", "cancel_date", "refund_date", "return_confirmed_date"];
const orderCouponFields = ["order_id", "order_item_code", "coupon_no", "coupon_code", "coupon_name",
  "coupon_percent", "coupon_value", "coupon_value_final"];
// STEP 07-K-5: claim and refund money for the WELCOME financial check (docs 2026-12-01: GET /orders/{order_id} embed
// cancellation, return, refunds; scope READ_ORDER). Money, state and item codes only: no bank, account, reason or e-mail.
// The embedded key names are not live-verified (no claimed coupon order yet): a missing array is read as unread.
export const CLAIM_EMBED = "items,cancellation,return,refunds";
const shippingDetailFields = ["shipping_fee", "cancel_shipping_fee", "additional_shipping_fee", "refunded_shipping_fee", "return_shipping_fee"];
const claimFields = ["claim_code", "status", "undone", "coupon_discount_amount", "refund_amounts", "point_used", "credit_used"];
const claimItemFields = ["order_item_code", "order_status", "status_code", "claim_quantity"];
const refundFields = ["refund_code", "order_item_code", "status", "refund_date", "refund_amount", "actual_refund_amount", "changed_refund_amount",
  "refund_point", "refund_credit", "refund_shipping_fee", "return_shipping_fee", "additional_shipping_fee", "coupon_discount_amount"];
const claimsOf = rows => pickAll(rows, claimFields)?.map((c, i) => ({ ...c,
  ...(Array.isArray(rows[i].refund_amounts) ? { refund_amounts: pickAll(rows[i].refund_amounts, ["payment_method", "amount"]) } : {}),
  ...(Array.isArray(rows[i].items) ? { items: pickAll(rows[i].items, claimItemFields) } : {}) })) ?? null;
function projectOrder(order) {
  if (!order || typeof order !== "object") return null;
  const out = pick(order, orderFields);
  if (Array.isArray(order.items)) out.items = pickAll(order.items, itemFields);
  if (Array.isArray(order.shipping_fee_detail)) out.shipping_fee_detail = pickAll(order.shipping_fee_detail, shippingDetailFields);
  if (Array.isArray(order.cancellation)) out.cancellation = claimsOf(order.cancellation);
  if (Array.isArray(order.return)) out.return = claimsOf(order.return);
  if (Array.isArray(order.refunds)) out.refunds = pickAll(order.refunds, refundFields);
  return out;
}

export const pick = (row, fields) => Object.fromEntries(fields.filter(field => row && Object.hasOwn(row, field)).map(field => [field, row[field]]));
export const pickAll = (rows, fields) => Array.isArray(rows) ? rows.map(row => pick(row, fields)) : null;

const routes = [
  // start_date/end_date (created-date search, docs 2026-06-01) let STEP 07 find a coupon whose create response was lost.
  { pattern: /^coupons$/, query: { ...paging, coupon_no: value => value.split(",").every(part => digits.test(part)),
    start_date: value => /^\d{4}-\d{2}-\d{2}$/.test(value), end_date: value => /^\d{4}-\d{2}-\d{2}$/.test(value) },
    path: () => "/coupons", key: "coupons", project: body => pickAll(body.coupons, couponFields) },
  // member_id is a documented issue-ledger filter (docs 2026-06-01); STEP 07 uses it for the duplicate check.
  // since_issue_no: documented (docs 2026, "쿠폰 발급내역 조회") as the way past the offset maximum 8000. Exact semantics and
  // sort order are not live-verified: WELCOME checks every row against it and the issued_count before using the rows.
  { pattern: /^coupons\/(\d{1,30})\/issues$/, query: { ...paging, member_id: value => /^[A-Za-z0-9][A-Za-z0-9_.@-]{1,59}$/.test(value),
    since_issue_no: value => digits.test(value) },
    path: ([couponNo]) => `/coupons/${couponNo}/issues`, key: "issues", project: body => pickAll(body.issues, issueFields) },
  { pattern: /^orders\/coupons$/, query: { ...paging, order_id: value => orderIdPattern.test(value) }, required: ["order_id"],
    path: () => "/orders/coupons", key: "coupons", project: body => pickAll(body.coupons, orderCouponFields) },
  { pattern: /^orders\/(\d{8}-\d{7})$/, query: { shop_no: paging.shop_no, embed: value => value === "items" || value === CLAIM_EMBED },
    path: ([orderId]) => `/orders/${orderId}`, key: "order", project: body => projectOrder(body.order) }
];

const digest = value => createHash("sha256").update(String(value)).digest();

// Fails closed: no credential, a malformed one, or one shared with another /api credential opens nothing.
export function isAuthorizedCouponRead(req, credential, otherCredentials = []) {
  const expected = String(credential || "");
  const separator = expected.indexOf(":");
  if (separator <= 0 || expected.length - separator - 1 < 16) return false;
  if (otherCredentials.some(other => other && String(other) === expected)) return false;
  const supplied = String(req?.headers?.authorization || "");
  return timingSafeEqual(digest(supplied), digest(`Basic ${Buffer.from(expected).toString("base64")}`));
}

const statusFor = status => [401, 403, 404, 429].includes(status) ? status : 502;
const category = { 401: "auth_failed", 403: "denied", 404: "not_found", 429: "rate_limited", 502: "failed" };

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

// cafe24Get(path, params) -> Cafe24 body; throws with .status on failure. Only GET routes exist here.
// prefix/routeTable let the member gateway (scripts/member-read-api.mjs) reuse this handler with its own credential.
export async function handleCouponReadRequest(req, res, url, { credential, otherCredentials, cafe24Get, prefix = COUPON_READ_PREFIX, routeTable = routes }) {
  if (!isAuthorizedCouponRead(req, credential, otherCredentials)) return send(res, 401, { ok: false, error: "Unauthorized" });
  if (req.method !== "GET") return send(res, 405, { ok: false, error: "Method not allowed" });
  const rest = url.pathname.slice(prefix.length);
  const route = routeTable.find(candidate => candidate.pattern.test(rest));
  if (!route) return send(res, 404, { ok: false, error: "Not found" });
  const params = {};
  for (const [name, value] of url.searchParams) {
    if (!route.query[name]?.(value) || Object.hasOwn(params, name)) return send(res, 400, { ok: false, error: `Invalid parameter: ${name}` });
    params[name] = value;
  }
  if ((route.required || []).some(name => !Object.hasOwn(params, name))) return send(res, 400, { ok: false, error: "Missing parameter" });
  const invalid = route.check?.(params);
  if (invalid) return send(res, 400, { ok: false, error: invalid });

  let body;
  try {
    body = await cafe24Get(route.path(route.pattern.exec(rest).slice(1)), params);
  } catch (error) {
    const status = statusFor(Number(error?.status));
    return send(res, status, { ok: false, source: "cafe24", status: category[status], error: String(error?.message || "Cafe24 error").slice(0, 200) });
  }
  const data = route.project(body || {});
  // A missing array/object is a failed read, never an empty result.
  if (data === null) return send(res, 502, { ok: false, source: "cafe24", status: "failed", error: `Missing ${route.key}` });
  // Raw Cafe24 field names (names only, never values) so the projection can be checked against the live schema.
  const raw = body[route.key];
  const rows = Array.isArray(raw) ? raw : [raw];
  const names = list => [...new Set(list.flatMap(row => row && typeof row === "object" ? Object.keys(row) : []))].sort();
  const cafe24Fields = { [route.key]: names(rows), ...(route.key === "order" ? { items: names(raw.items || []) } : {}) };
  return send(res, 200, { ok: true, source: "cafe24", [route.key]: data, count: Array.isArray(data) ? data.length : 1, cafe24Fields });
}
