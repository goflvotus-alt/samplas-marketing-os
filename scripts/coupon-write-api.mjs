// COUPON DIRECTOR STEP 07 write gateway. Own credential COUPON_WRITE_BASIC_AUTH (refused when equal to any other
// credential) and a kill switch COUPON_WRITES=on. Three fixed routes, each building the exact Cafe24 body itself:
//   POST /api/coupon-writer/coupons                 -> POST /coupons            (WRITE_PROMOTION, docs 2026-06-01)
//   POST /api/coupon-writer/coupons/{no}/issues     -> POST /coupons/{no}/issues (one member, SMS off, no duplication)
//   PUT  /api/coupon-writer/coupons/{no}            -> PUT /coupons/{no}         (status pause / restart only; no delete)
// Every call must name a reservation (x-coupon-action-key) that the flow stored before the call, with the identical
// body. claimDispatch moves it reserved -> dispatching once, so a replay or a parallel request never reaches Cafe24.
// Cafe24 is called once, without retry. A timeout or 5xx is "uncertain": the caller must verify, never resend.
import { isAuthorizedCouponRead } from "./coupon-read-api.mjs";
import { DOWNLOAD_CREATE_FIELDS, RATE_ROUND_UNIT, isDownloadMemberCoupon, isManualMemberCoupon, validDownloadControls } from "./coupon-write-spec.mjs";
import { payloadHash } from "./coupon-write-flow.mjs";

export const COUPON_WRITE_PREFIX = "/api/coupon-writer/";
// Cafe24 versions requests by date header. The write fields follow the 2026-06-01 schema.
// COUPON_WRITE_API_VERSION overrides this default. D/M live behavior is unverified.
export const COUPON_WRITE_API_VERSION_DEFAULT = "2026-06-01";
export const couponWriteApiVersion = env => /^\d{4}-\d{2}-\d{2}$/.test(String(env?.COUPON_WRITE_API_VERSION || "")) ? env.COUPON_WRITE_API_VERSION : COUPON_WRITE_API_VERSION_DEFAULT;
export const CREATE_REQUIRED = ["coupon_name", "benefit_type", "issue_type", "available_period_type", "available_site", "available_coupon_count_by_order"];
const MEMBER_ID = /^[A-Za-z0-9][A-Za-z0-9_.@-]{1,59}$/;
const MAX_BODY = 32 * 1024;
export const CREATE_FIELDS = new Set(["issue_type", "issue_sub_type", "send_sms_for_issue", "send_email_for_issue", "use_notification_when_login",
  "coupon_name", "benefit_type", "discount_amount", "discount_rate", "available_site",
  "available_period_type", "available_begin_datetime", "available_end_datetime", "available_day_from_issued", "available_price_type",
  "available_order_price_type", "available_min_price", "available_scope", "available_product", "available_product_list",
  "available_category", "available_category_list", "issue_member_group_no",
  "available_coupon_count_by_order", "available_amount_type", ...DOWNLOAD_CREATE_FIELDS]);

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return null; }
}
const exactKeys = (obj, keys) => obj && typeof obj === "object" && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));

function route(method, rest, body) {
  let m;
  if (method === "POST" && rest === "coupons") {
    if (!exactKeys(body, ["request"])) return null;
    // Only fields buildCreateRequest can produce, with the forced safety values.
    const r = body.request;
    if (!r || typeof r !== "object" || Object.keys(r).some(k => !CREATE_FIELDS.has(k))) return null;
    if (r.send_sms_for_issue !== "F" || r.send_email_for_issue !== "F" || r.use_notification_when_login !== "F") return null;
    if (isDownloadMemberCoupon(r)) {
      if (!validDownloadControls(r)) return null;
      if (r.issue_member_group_no !== undefined && (!Number.isInteger(r.issue_member_group_no) || r.issue_member_group_no < 1)) return null;
      for (const [mode, list] of [[r.available_product, r.available_product_list], [r.available_category, r.available_category_list]]) {
        if (mode === "U" && list === undefined) continue;
        if (!["I", "E"].includes(mode) || !Array.isArray(list) || !list.length || list.length > 100 ||
          list.some(id => typeof id !== "string" || !/^[1-9]\d{0,9}$/.test(id)) || new Set(list).size !== list.length) return null;
      }
    } else if (!isManualMemberCoupon(r) || DOWNLOAD_CREATE_FIELDS.some(field => Object.hasOwn(r, field))) return null;
    // Documented required fields and shapes (docs 2026-06-01 schema, STEP 08-E): refused here, before any Cafe24 call.
    if (CREATE_REQUIRED.some(k => r[k] === undefined || r[k] === null || r[k] === "")) return null;
    // STEP 10: documented enum E/I; M/M only (D/M is not extended).
    if (r.available_amount_type !== undefined && (!["E", "I"].includes(r.available_amount_type) || !isManualMemberCoupon(r))) return null;
    if (!Array.isArray(r.available_site) || !r.available_site.length || r.available_site.some(x => !["W", "M", "P"].includes(x))) return null;
    if (r.available_period_type === "F" && !(r.available_begin_datetime && r.available_end_datetime)) return null;
    if (r.available_period_type === "R" && !r.available_day_from_issued) return null;
    if (r.benefit_type === "A" ? !exactKeys(r.discount_amount, ["benefit_price"]) || r.discount_rate !== undefined
      : r.benefit_type === "B" ? !r.discount_rate?.benefit_percentage || r.discount_amount !== undefined
        || r.discount_rate.benefit_percentage_round_unit !== RATE_ROUND_UNIT
        || Object.keys(r.discount_rate).some(k => !["benefit_percentage", "benefit_percentage_round_unit", "benefit_percentage_max_price"].includes(k)) : true) return null;
    return { cafe24Method: "POST", cafe24Path: "/coupons", cafe24Body: { shop_no: 1, request: r } };
  }
  if (method === "POST" && (m = /^coupons\/(\d{1,30})\/issues$/.exec(rest))) {
    // An array is Native Bulk (docs: member_id is an array of strings): 2-11 unique IDs (STEP 5).
    // Which IDs is fixed by the reservation claim (exact approved array, TEST coupon); scope stays M below.
    const ids = body?.member_id;
    if (!exactKeys(body, ["member_id"]) || !(Array.isArray(ids)
      ? ids.length >= 2 && ids.length <= 11 && ids.every(id => typeof id === "string" && MEMBER_ID.test(id)) && new Set(ids).size === ids.length
      : MEMBER_ID.test(String(ids)))) return null;
    return { cafe24Method: "POST", cafe24Path: `/coupons/${m[1]}/issues`,
      cafe24Body: { shop_no: 1, request: { issued_member_scope: "M", member_id: body.member_id, send_sms_for_issue: "F",
        allow_duplication: "F", single_issue_per_once: "T" } } };
  }
  if (method === "PUT" && (m = /^coupons\/(\d{1,30})$/.exec(rest))) {
    if (!exactKeys(body, ["status"]) || !["pause", "restart"].includes(body.status)) return null;
    return { cafe24Method: "PUT", cafe24Path: `/coupons/${m[1]}`, cafe24Body: { shop_no: 1, request: { status: body.status } } };
  }
  return null;
}

// cafe24Write(method, path, body) -> { status, body }; throws { uncertain: true } on network error or timeout.
export async function handleCouponWriteRequest(req, res, url, { credential, otherCredentials, enabled, downloadWritesEnabled = false, claim, cafe24Write }) {
  if (!isAuthorizedCouponRead(req, credential, otherCredentials)) return send(res, 401, { ok: false, error: "Unauthorized" });
  if (enabled !== true) return send(res, 503, { ok: false, outcome: "rejected", error: "Coupon writes are disabled (COUPON_WRITES is not on)" });
  if (!["POST", "PUT"].includes(req.method)) return send(res, 405, { ok: false, error: "Method not allowed" });
  if (url.search) return send(res, 400, { ok: false, outcome: "rejected", error: "No query parameters" });
  const key = String(req.headers["x-coupon-action-key"] || "");
  const body = await readBody(req);
  const rest = url.pathname.slice(COUPON_WRITE_PREFIX.length);
  const target = body && route(req.method, rest, body);
  if (!target) return send(res, 400, { ok: false, outcome: "rejected", error: "Invalid write request" });
  if (rest === "coupons" && isDownloadMemberCoupon(body.request) && downloadWritesEnabled !== true) {
    return send(res, 503, { ok: false, outcome: "rejected", error: "D/M writes are disabled (COUPON_DOWNLOAD_WRITES is not on)" });
  }
  if (!key || !claim(key, payloadHash(req.method, url.pathname, body), downloadWritesEnabled)) {
    return send(res, 409, { ok: false, outcome: "rejected", error: "No matching reservation, or it was already dispatched" });
  }
  let result;
  try {
    result = await cafe24Write(target.cafe24Method, target.cafe24Path, target.cafe24Body);
  } catch {
    return send(res, 200, { ok: false, outcome: "uncertain", httpStatus: null, error: "No Cafe24 response (timeout or network). Verify; do not resend." });
  }
  const status = Number(result?.status);
  if (status >= 200 && status < 300) {
    const created = result.body?.coupon ?? (Array.isArray(result.body?.coupons) ? result.body.coupons[0] : null);
    return send(res, 200, { ok: true, outcome: "submitted", httpStatus: status,
      couponNo: created?.coupon_no ? String(created.coupon_no) : null,
      count: result.body?.issues?.count ?? result.body?.count ?? null,
      cafe24Fields: result.body && typeof result.body === "object" ? Object.keys(result.body).sort() : [] });
  }
  // 4xx is a definite refusal by Cafe24 (nothing written); 5xx or anything else stays uncertain.
  const definite = status >= 400 && status < 500;
  return send(res, 200, { ok: false, outcome: definite ? "rejected" : "uncertain", httpStatus: status || null,
    error: String(result?.body?.error?.message || result?.body?.message || `Cafe24 ${status}`).slice(0, 200) });
}

