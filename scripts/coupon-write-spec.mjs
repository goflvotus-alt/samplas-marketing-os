// COUPON DIRECTOR STEP 07: coupon create spec -> Cafe24 POST /coupons request, and before/after diffs.
// Field names come from the Cafe24 docs (apidocs.cafe24.com, version 2026-06-01, POST /coupons, WRITE_PROMOTION).
// Not live-verified: the first approved create checks every field against the re-read coupon.
// STEP 08-E: the docs page's own OpenAPI schema (read 2026-12-03) is the reference, not the field list:
//   required: coupon_name, benefit_type, issue_type, available_period_type, available_site, available_coupon_count_by_order
//   conditional: F needs begin/end, R needs available_day_from_issued
//   available_site is an array of W/M/P; benefit values sit in objects discount_amount {benefit_price} and
//   discount_rate {benefit_percentage, benefit_percentage_max_price}. GET /coupons returns them flat and
//   available_site as a "W,M" string; flatCreate() and norm() compare the two forms.
// M/M manual target and D/M member download creation are supported; SMS, e-mail and login alerts are forced off.
// STEP 10: available_amount_type (적용 계산 기준; POST /coupons 2026-06-01 and 2026-09-01 schemas, enum E/I, default E):
//   E = 할인(쿠폰 제외) 적용 전 결제 금액, I = 할인(쿠폰 제외) 적용 후 결제 금액. M/M only; omitted = not sent (Cafe24 default E).

const ymdhm = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?\+09:00$/;
const productNo = /^\d{1,10}$/;

const manualCreateLimits = new Set(["issue_limit", "issue_max_count", "same_user_reissue"]);
export const isManualMemberCoupon = row => row?.issue_type === "M" && row?.issue_sub_type === "M";
export const isDownloadMemberCoupon = row => row?.issue_type === "D" && row?.issue_sub_type === "M";
export const DOWNLOAD_CREATE_FIELDS = ["show_product_detail", "issue_limit", "issue_max_count",
  "same_user_reissue", "issue_max_count_by_user", "issue_reserved"];
export function validDownloadControls(request) {
  const total = request.issue_max_count;
  const perUser = request.issue_max_count_by_user;
  return ["T", "F"].includes(request.show_product_detail) && request.issue_reserved === "F" &&
    request.issue_limit === "T" && Number.isInteger(total) && total >= 1 && total <= 999 &&
    (request.same_user_reissue === "T" ? Number.isInteger(perUser) && perUser >= 1 && perUser <= total
      : request.same_user_reissue === "F" && perUser === undefined);
}
export const legacyManualApprovalFields = request => isManualMemberCoupon(request) ?
  [...manualCreateLimits].filter(field => Object.hasOwn(request, field)) : [];
// Old M/M action bodies carry the generic create limits. Keep the stored body intact for audit and approval hashes.
export function applicableCreateFields(request) {
  return isManualMemberCoupon(request) ?
    Object.fromEntries(Object.entries(request).filter(([field]) => !manualCreateLimits.has(field))) : request;
}

export const RATE_ROUND_UNIT = 0.1;
export const AMOUNT_BASIS = { BEFORE_DISCOUNT: "E", AFTER_DISCOUNT: "I" };

export class SpecError extends Error {}
const fail = message => { throw new SpecError(message); };
const int = (value, min, max, label) => {
  if (!Number.isInteger(value) || value < min || value > max) fail(`${label} must be an integer from ${min} to ${max}`);
  return value;
};

// Requests the Cafe24 POST /coupons API has no documented field for: reported, never silently dropped.
const UNSUPPORTED = {
  stackWithOtherDiscounts: "No documented POST /coupons field controls stacking with other discounts; set it in the Cafe24 admin if needed.",
  issuePeriod: "Manual target coupons are issued at the moment of the approved issue call; scheduled or automatic issue is not supported."
};

export function buildCreateRequest(spec, { now = Date.now() } = {}) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) fail("spec must be an object");
  const allowed = new Set(["name", "benefit", "availablePeriod", "sites", "minPurchase", "scope", "products", "categories",
    "memberGradeNo", "maxIssueCount", "allowSameMemberReissue", "maxUsesPerOrder", "unsupported",
    "issuanceType", "showProductDetail", "maxIssueCountByUser", "amountBasis"]);
  for (const key of Object.keys(spec)) if (!allowed.has(key)) fail(`unknown spec field: ${key}`);
  const issuanceType = spec.issuanceType === undefined ? "MANUAL" : spec.issuanceType;
  if (!["MANUAL", "DOWNLOAD"].includes(issuanceType)) fail("issuanceType must be MANUAL or DOWNLOAD");
  const download = issuanceType === "DOWNLOAD";
  const request = { issue_type: download ? "D" : "M", issue_sub_type: "M", send_sms_for_issue: "F", send_email_for_issue: "F", use_notification_when_login: "F" };
  if (download) {
    if (typeof spec.showProductDetail !== "boolean") fail("showProductDetail must explicitly be true or false for D/M");
    if (typeof spec.allowSameMemberReissue !== "boolean") fail("allowSameMemberReissue must explicitly be true or false for D/M");
    Object.assign(request, { show_product_detail: spec.showProductDetail ? "T" : "F", issue_reserved: "F", issue_limit: "T",
      issue_max_count: int(spec.maxIssueCount, 1, 999, "maxIssueCount"), same_user_reissue: spec.allowSameMemberReissue ? "T" : "F" });
    if (spec.allowSameMemberReissue) {
      request.issue_max_count_by_user = int(spec.maxIssueCountByUser, 1, request.issue_max_count, "maxIssueCountByUser");
    } else if (spec.maxIssueCountByUser !== undefined) fail("maxIssueCountByUser requires allowSameMemberReissue");
  } else {
    if (spec.maxIssueCount !== undefined) fail("A total issuance limit is not supported for M/M coupons");
    if (spec.allowSameMemberReissue !== undefined && spec.allowSameMemberReissue !== false) {
      fail("Same-member reissue is not supported in the M/M flow");
    }
    if (spec.showProductDetail !== undefined || spec.maxIssueCountByUser !== undefined) fail("Download options are only supported for D/M");
  }
  if (spec.amountBasis !== undefined) {
    if (download) fail("amountBasis is only supported for M/M");
    if (!AMOUNT_BASIS[spec.amountBasis]) fail("amountBasis must be BEFORE_DISCOUNT or AFTER_DISCOUNT");
    request.available_amount_type = AMOUNT_BASIS[spec.amountBasis];
  }

  const name = typeof spec.name === "string" ? spec.name.trim() : "";
  if (!name || name.length > 50) fail("name is required (1-50 characters)");
  request.coupon_name = name;

  const b = spec.benefit;
  if (b?.type === "AMOUNT") {
    if (download && b.maxDiscount !== undefined) fail("benefit.maxDiscount applies to RATE only");
    request.benefit_type = "A";
    request.discount_amount = { benefit_price: int(b.amount, 100, 10_000_000, "benefit.amount") };
  } else if (b?.type === "RATE") {
    request.benefit_type = "B";
    request.discount_rate = { benefit_percentage: int(b.percent, 1, 90, "benefit.percent"), benefit_percentage_round_unit: RATE_ROUND_UNIT };
    if (b.maxDiscount !== undefined) request.discount_rate.benefit_percentage_max_price = int(b.maxDiscount, 100, 10_000_000, "benefit.maxDiscount");
    if (b.roundUnit !== undefined) fail(`benefit.roundUnit cannot be set; the no-cut unit is fixed at ${RATE_ROUND_UNIT}`);
  } else fail("benefit.type must be AMOUNT or RATE");

  const p = spec.availablePeriod;
  if (p?.type === "FIXED") {
    if (!ymdhm.test(p.begin ?? "") || !ymdhm.test(p.end ?? "")) fail("availablePeriod begin/end must be KST ISO times (YYYY-MM-DDTHH:mm+09:00)");
    const begin = Date.parse(p.begin), end = Date.parse(p.end);
    if (!(end > begin)) fail("availablePeriod.end must be after begin");
    if (end <= now) fail("availablePeriod.end is in the past");
    if (end - begin > 366 * 86_400_000) fail("availablePeriod longer than 366 days");
    // Sent as full ISO 8601 with seconds (the form Cafe24 returns), whatever form was given.
    const full = t => /:\d{2}:\d{2}\+/.test(t) ? t : t.replace("+09:00", ":00+09:00");
    Object.assign(request, { available_period_type: "F", available_begin_datetime: full(p.begin), available_end_datetime: full(p.end) });
  } else if (p?.type === "DAYS_FROM_ISSUE") {
    Object.assign(request, { available_period_type: "R", available_day_from_issued: int(p.days, 1, 365, "availablePeriod.days") });
  } else fail("availablePeriod.type must be FIXED or DAYS_FROM_ISSUE");

  const SITE = { WEB: "W", MOBILE: "M", APP: "P" };
  const sites = Array.isArray(spec.sites) ? spec.sites : [];
  if (!sites.length || sites.some(x => !SITE[x]) || new Set(sites).size !== sites.length) fail("sites is required: 1-3 distinct of WEB, MOBILE, APP");
  request.available_site = Object.keys(SITE).filter(k => sites.includes(k)).map(k => SITE[k]);

  if (spec.minPurchase !== undefined && spec.minPurchase !== 0) {
    Object.assign(request, { available_price_type: "O", available_order_price_type: "U", available_min_price: int(spec.minPurchase, 1, 100_000_000, "minPurchase") });
  } else request.available_price_type = "U";
  if (request.benefit_type === "A" && request.available_min_price !== undefined && request.available_min_price < request.discount_amount.benefit_price) {
    fail("minPurchase must be at least the discount amount");
  }

  const scope = spec.scope ?? "ORDER";
  if (!["ORDER", "PRODUCT"].includes(scope)) fail("scope must be ORDER or PRODUCT");
  request.available_scope = scope === "ORDER" ? "O" : "P";
  for (const [key, field, listField, pattern] of [["products", "available_product", "available_product_list", productNo],
    ["categories", "available_category", "available_category_list", productNo]]) {
    const rule = spec[key] ?? { mode: "ALL" };
    if (rule.mode === "ALL") { request[field] = "U"; continue; }
    if (!["INCLUDE", "EXCLUDE"].includes(rule.mode)) fail(`${key}.mode must be ALL, INCLUDE or EXCLUDE`);
    const list = Array.isArray(rule.ids) ? rule.ids.map(String) : [];
    if (!list.length || list.length > 100 || !list.every(id => pattern.test(id)) || new Set(list).size !== list.length) fail(`${key}.ids must be 1-100 distinct numbers`);
    request[field] = rule.mode === "INCLUDE" ? "I" : "E";
    if (download && list.some(id => !/^[1-9]\d{0,9}$/.test(id))) fail(`${key}.ids must be positive identifiers without leading zeroes`);
    request[listField] = download ? list : list.map(Number);
  }

  // ponytail: grade limit is documented for POST /coupons, but its effect on manual (M) target issue is unverified.
  if (spec.memberGradeNo !== undefined) request.issue_member_group_no = int(spec.memberGradeNo, 1, 999_999, "memberGradeNo");
  request.available_coupon_count_by_order = int(spec.maxUsesPerOrder ?? 1, 1, 10, "maxUsesPerOrder");

  const unsupported = Object.entries(spec.unsupported ?? {}).filter(([, wanted]) => wanted).map(([key]) => {
    if (!UNSUPPORTED[key]) fail(`unknown unsupported key: ${key}`);
    return { request: key, reason: UNSUPPORTED[key] };
  });
  return { request, unsupported };
}

// Fields compared against an existing coupon (GET /coupons names) and re-checked after a create: every field
// buildCreateRequest can send, including the safety values (STEP 07-C).
export const COMPARED_FIELDS = ["coupon_name", "benefit_type", "benefit_price", "benefit_percentage", "benefit_percentage_max_price",
  "benefit_percentage_round_unit", "available_site", "available_period_type", "available_begin_datetime", "available_end_datetime",
  "available_day_from_issued", "available_price_type", "available_order_price_type", "available_min_price", "available_scope",
  "available_product", "available_product_list", "available_category", "available_category_list", "issue_type", "issue_sub_type",
  "issue_member_group_no", "issue_limit", "same_user_reissue", "issue_max_count", "available_coupon_count_by_order",
  "send_sms_for_issue", "send_email_for_issue", "use_notification_when_login", "available_amount_type",
  "show_product_detail", "issue_reserved", "issue_max_count_by_user"];
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z)$/;
// ponytail: Cafe24's list shape for available_product_list is unverified; numbers or {product_no|category_no} rows are accepted.
// A create request with its benefit objects opened, so it reads like a GET /coupons row.
export const flatCreate = r => r ? { ...r, ...(r.discount_amount ?? {}), ...(r.discount_rate ?? {}) } : r;
const SITE_LIST = /^[WMP](,[WMP]){0,2}$/;
const norm = value => {
  // available_site: request ["W","M"], GET "W,M".
  if (Array.isArray(value) && value.length && value.every(v => /^[WMP]$/.test(v))) return [...value].sort().join(",");
  if (typeof value === "string" && SITE_LIST.test(value)) return value.split(",").sort().join(",");
  if (Array.isArray(value)) return value.map(v => v && typeof v === "object" ? (v.product_no ?? v.category_no ?? JSON.stringify(v)) : v)
    .map(v => String(Number(v))).sort((x, y) => Number(x) - Number(y)).join(",") || null;
  if (value === undefined || value === null || value === "") return null;
  if (ISO_TIME.test(String(value))) return String(Date.parse(value));
  return /^-?\d+(\.0+)?$/.test(String(value)) ? String(Number(value)) : String(value);
};

export function diffFields(before, after, fields = COMPARED_FIELDS) {
  after = flatCreate(applicableCreateFields(after));
  return fields.filter(f => after[f] !== undefined && (
    (isDownloadMemberCoupon(after) && before?.[f] != null && (
      Array.isArray(after[f]) ? !Array.isArray(before[f]) && f !== "available_site" : typeof before[f] === "object"
    )) || norm(before?.[f]) !== norm(after[f])))
    .map(f => ({ field: f, before: before?.[f] ?? null, after: after[f] }));
}

// Re-read check after a create: a requested field the re-read row does not carry cannot be compared, so it is
// "missing" (never VERIFIED), separate from a value that differs.
export function verifyFields(row, request, fields = COMPARED_FIELDS) {
  request = flatCreate(applicableCreateFields(request));
  const asked = fields.filter(f => request[f] !== undefined);
  const download = isDownloadMemberCoupon(request);
  const missing = asked.filter(f => !row || !Object.hasOwn(row, f) || (download && row[f] == null));
  return { missing, diff: diffFields(row, request, asked.filter(f => !missing.includes(f))) };
}
