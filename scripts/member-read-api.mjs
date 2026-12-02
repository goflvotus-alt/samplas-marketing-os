// COUPON DIRECTOR STEP 06: read-only member (CRM) routes. Own credential MEMBER_READ_BASIC_AUTH, refused when it
// equals the coupon, internal or operator credential, so a coupon reader can never read member records.
// Reuses the coupon gateway handler: GET only, allow-listed paths/params, field projection, names-only cafe24Fields.
//
// Cafe24 docs (apidocs.cafe24.com 2026-09-01) confirm: GET /customers = READ_CUSTOMER, "the member's mobile phone or
// member ID must be specified"; GET /customergroups = READ_CUSTOMER ("tier number, name, discount/points benefits");
// GET /orders = READ_ORDER; GET /customersprivacy* (incl. /count) = READ_PRIVACY (NOT granted, so never called here).
// The docs' parameter and response tables could not be read (2026-12-02): every field name below is an allow-list
// of candidates, UNVERIFIED until the first live read compares it with cafe24Fields. A name Cafe24 does not send is
// simply absent; nothing is inferred.
import { handleCouponReadRequest, issueFields, orderFields, pickAll } from "./coupon-read-api.mjs";

export const MEMBER_READ_PREFIX = "/api/member-director/";

// One exact member ID: no commas (Cafe24 multi-search), no wildcards. Social-login IDs carry "@".
export const MEMBER_ID = /^[A-Za-z0-9][A-Za-z0-9_.@-]{1,59}$/;
const ymd = /^\d{4}-\d{2}-\d{2}$/;
const shopNo = value => /^\d{1,4}$/.test(value) && Number(value) >= 1;
const paging = {
  limit: value => /^\d{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= 100,
  offset: value => /^\d{1,4}$/.test(value) && Number(value) <= 8000,
  shop_no: shopNo
};
// Cafe24 docs (GET /orders, 2026-06-01): "검색기간은 한 호출에 3개월 이상 검색 불가" (calendar months). Live 2026-12-03:
// 2025-12-03..2026-03-02 PASS, 2025-12-03..2026-03-03 HTTP 502 (exactly 3 calendar months). The shortest 3-month span
// is 90 days including the start date (Feb 1..May 1), so one call is capped at 89 days including the start date.
export const MAX_ORDER_DAYS = 89;
const days = (a, b) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;

// No name, e-mail, phone, address, birthday, account or points-balance fields.
export const customerFields = ["shop_no", "member_id", "group_no", "member_type", "member_authentication",
  "use_blacklist", "blacklist_type", "sms", "news_mail", "created_date", "last_login_date", "fixed_group"];
export const groupFields = ["group_no", "group_name", "group_description", "benefits_paymethod", "buy_benefits",
  "ship_benefits", "product_availability", "discount_information", "points_information", "mobile_discount_information"];
export const memberCouponFields = ["coupon_no", "issue_no", "coupon_name", "benefit_type", "benefit_price",
  "benefit_percentage", "issued_date", "available_begin_datetime", "available_end_datetime", "expiration_date",
  "used_coupon", "used_date", "related_order_id"];
export const memberOrderFields = [...orderFields, "first_order"];

export const MEMBER_ROUTES = [
  { pattern: /^customers$/, query: { shop_no: shopNo, member_id: value => MEMBER_ID.test(value) }, required: ["member_id"],
    path: () => "/customers", key: "customers", project: body => pickAll(body.customers, customerFields) },
  { pattern: /^customergroups$/, query: { shop_no: shopNo },
    path: () => "/customergroups", key: "customergroups", project: body => pickAll(body.customergroups, groupFields) },
  // Documented in docs version 2026-06-01 (get-customers-by-member-id-coupons): READ_PROMOTION, 100 items per request.
  // Not live-verified on the Render API version. A 404 is reported as UNAVAILABLE by the MCP layer, never as "no coupons".
  { pattern: /^customers\/([A-Za-z0-9][A-Za-z0-9_.@-]{1,59})\/coupons$/, query: paging,
    path: ([memberId]) => `/customers/${encodeURIComponent(memberId)}/coupons`, key: "coupons", project: body => pickAll(body.coupons, memberCouponFields) },
  // Issue ledger rows for one member (READ_PROMOTION, documented member_id filter): used state by exact issue_no.
  { pattern: /^coupons\/(\d{1,30})\/issues$/, query: { ...paging, member_id: value => MEMBER_ID.test(value) }, required: ["member_id"],
    path: ([couponNo]) => `/coupons/${couponNo}/issues`, key: "issues", project: body => pickAll(body.issues, issueFields) },
  { pattern: /^orders$/, query: { ...paging, member_id: value => MEMBER_ID.test(value), start_date: value => ymd.test(value), end_date: value => ymd.test(value) },
    required: ["start_date", "end_date"],
    check: ({ start_date: a, end_date: b }) => {
      const span = days(a, b);
      if (!Number.isFinite(span) || span < 0) return "start_date must be on or before end_date";
      return span + 1 > MAX_ORDER_DAYS ? `Period longer than ${MAX_ORDER_DAYS} days (start date included)` : null;
    },
    path: () => "/orders", key: "orders", project: body => pickAll(body.orders, memberOrderFields) }
];

export function handleMemberReadRequest(req, res, url, { credential, otherCredentials, cafe24Get }) {
  return handleCouponReadRequest(req, res, url, { credential, otherCredentials, cafe24Get, prefix: MEMBER_READ_PREFIX, routeTable: MEMBER_ROUTES });
}

