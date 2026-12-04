// STEP 6: coupon-only read tools. No issue/create/edit/send code and no customer-base inference.
// Every tool uses the dedicated internal coupon GET gateway, never the external API client.
import { ToolError, envelope } from "./upstream.mjs";

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const strict = (properties, required = []) => ({ type: "object", additionalProperties: false, properties, required });
const couponNo = { type: "string", pattern: "^\\d{1,30}$", description: "Exact Cafe24 coupon_no" };
const statusRule = { type: "string", enum: ["all", "used", "unused"], default: "all" };
const integer = (min, max, defaultValue) => ({ type: "integer", minimum: min, maximum: max, ...(defaultValue === undefined ? {} : { default: defaultValue }) });
const READ = ["coupon:read"];
const MEMBERS = ["coupon:read", "coupon:read_members"];
const ORDERS = ["coupon:read", "coupon:read_orders"];
const source = "/api/coupon-director (Cafe24 GET only)";
const validRows = (body, key) => {
  if (!body?.ok || !Array.isArray(body[key])) throw new ToolError("UPSTREAM_UNAVAILABLE", "Coupon gateway returned incomplete or invalid data");
  return body[key];
};
// Cafe24 sends issued_count as a digit string (live check 2026-12-02); anything else stays null.
const totalIssued = (coupon) => /^\d{1,15}$/.test(String(coupon.issued_count ?? "")) ? Number(coupon.issued_count) : null;
const used = (i) => i.used_coupon === "T";
const CHANNEL = { W: "WEB", M: "MOBILE", P: "APP" };
const channelsOf = (site) => {
  const codes = typeof site === "string" && site ? site.split(",") : null;
  return codes && codes.every(code => CHANNEL[code]) ? codes.map(code => CHANNEL[code]) : null;
};
// Test coupons from the write store (STEP 08-E); null when this server has no write store.
const testCoupons = (ctx) => { try { return ctx?.writeFlow?.()?.testCouponNos?.() ?? null; } catch { return null; } };
const boolDate = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
// A page that starts after offset 0 or fills the limit is never the whole history.
const statusOf = (rows, limit, offset = 0) => rows.length >= limit || offset > 0 ? "PARTIAL" : "COMPLETE";
const notesFor = (rows, limit, offset = 0) => rows.length >= limit || offset > 0
  ? ["Only the first page is shown; do not use these counts as full campaign totals."]
  : [];
const selectRows = (rows, status) => status === "all" ? rows : rows.filter(i => used(i) === (status === "used"));
const safeIssue = (i, showMember = false) => ({
  issueNo: String(i.issue_no ?? ""),
  couponNo: String(i.coupon_no ?? ""),
  issuedDate: i.issued_date ?? null,
  expirationDate: i.expiration_date ?? null,
  used: used(i),
  usedDate: i.used_date ?? null,
  ...(showMember ? { memberId: i.member_id ?? null } : {})
});
async function coupons(up, limit = 100, offset = 0) {
  return validRows(await up.getCouponJson("/api/coupon-director/coupons", { shop_no: 1, limit, offset }), "coupons");
}
async function issues(up, no, limit = 100, offset = 0) {
  return validRows(await up.getCouponJson(`/api/coupon-director/coupons/${no}/issues`, { shop_no: 1, limit, offset }), "issues");
}
async function issuesUpTo(up, no, max = 500) {
  const rows = [];
  while (rows.length < max) {
    const next = await issues(up, no, 100, rows.length);
    rows.push(...next);
    if (next.length < 100) return { rows, complete: true };
  }
  return { rows, complete: false };
}
// Verified 2026-12-02 against the Cafe24 admin screen: issue_status "active" = 발급중 (coupon 6086921361800001302),
// "stopped" = 발급중지 (coupon 6079376797000000874, is_stopped_issued_coupon = F). Only these exact values map;
// is_stopped_issued_coupon is never used for the state. Missing, unknown or conflicting values stay UNVERIFIED.
const ISSUE_STATUS = { active: "ACTIVE", stopped: "STOPPED" };
const isTrue = value => value === "T" || value === true;
function pauseInEffect(c, now) {
  const begin = Date.parse(c.pause_begin_datetime ?? ""), end = Date.parse(c.pause_end_datetime ?? "");
  return Number.isFinite(begin) && begin <= now && (!Number.isFinite(end) || end > now);
}
export function issuanceStateOf(c, now = Date.now()) {
  const raw = c.issue_status;
  if (raw === undefined || raw === null || raw === "") return { issuanceState: "UNVERIFIED", issuanceStateReason: "issue_status missing from Cafe24 response" };
  const state = ISSUE_STATUS[raw];
  if (!state) return { issuanceState: "UNVERIFIED", issuanceStateReason: `issue_status value "${raw}" not verified against the Cafe24 admin issuance state` };
  if (state === "ACTIVE" && isTrue(c.deleted)) return { issuanceState: "UNVERIFIED", issuanceStateReason: "conflict: issue_status active but coupon deleted" };
  if (state === "ACTIVE" && pauseInEffect(c, now)) return { issuanceState: "UNVERIFIED", issuanceStateReason: "conflict: issue_status active during a pause period" };
  return { issuanceState: state, issuanceStateReason: `issue_status "${raw}" (verified against the Cafe24 admin screen 2026-12-02)` };
}
const rawOrNull = value => value === undefined || value === "" ? null : value;

function result(tool, data, completeness, notes = []) {
  return envelope(tool, data, { source, completeness, notes });
}

export const COUPON_TOOLS = [
  {
    name: "list_coupon_campaigns", title: "Cafe24 coupon inventory",
    description: "List real Cafe24 coupons, issued counts and raw issuance-status fields (issueStatus, pause period, reservation). issuanceState is ACTIVE (issue_status active) or STOPPED (issue_status stopped); missing, unknown or conflicting values are UNVERIFIED. stopped is a raw flag, not the admin issuance state. A coupon is NOT necessarily a stored marketing campaign. Signup automatic coupons are distinguished; test coupons must not be counted in marketing performance.",
    input: strict({ limit: integer(1, 100, 100), offset: integer(0, 8000, 0) }),
    requiredScopes: READ, annotations: read,
    async run({ limit, offset }, up, ctx) {
      const rows = await coupons(up, limit, offset);
      const tests = testCoupons(ctx);
      return result("list_coupon_campaigns", { coupons: rows.map(c => ({
        couponNo: String(c.coupon_no),
        name: c.coupon_name ?? null, issuedCount: totalIssued(c),
        issueType: c.issue_type ?? null, issueSubtype: c.issue_sub_type ?? null,
        classification: tests?.has(String(c.coupon_no)) ? "TEST" : c.issue_type === "A" && c.issue_sub_type === "J" ? "AUTOMATIC_SIGNUP" : "UNCLASSIFIED",
        deleted: c.deleted ?? null,
        // Raw Cafe24 available_site ("W,M,P") and the channels it names; null when Cafe24 does not send it.
        availableSite: rawOrNull(c.available_site), availableChannels: channelsOf(c.available_site),
        // Kept for compatibility: raw is_stopped_issued_coupon, NOT the admin issuance state.
        stopped: c.is_stopped_issued_coupon ?? null,
        issueStatus: rawOrNull(c.issue_status),
        pausePeriod: { begin: rawOrNull(c.pause_begin_datetime), end: rawOrNull(c.pause_end_datetime) },
        issueReservation: { reserved: rawOrNull(c.issue_reserved), reservedDate: rawOrNull(c.issue_reserved_date) },
        ...issuanceStateOf(c),
        createdAt: c.created_date ?? null
      })), pageCount: rows.length }, statusOf(rows, limit, offset),
      [...notesFor(rows, limit, offset), "Marketing campaign attribution and test exclusion require explicit campaign metadata; not inferred from coupon name.",
        tests ? "classification TEST = created by the approved write flow under a test- campaign: exclude it from marketing performance." : "Test coupons cannot be identified on this server (no write store); none is marked TEST.",
        "Issuance state is issuanceState only (ACTIVE / STOPPED / UNVERIFIED). UNVERIFIED means the state is not known: never read stopped = F as actively issuing. stopped is the raw is_stopped_issued_coupon flag, not the admin issuance state."]);
    }
  },
  {
    name: "get_coupon_usage", title: "Coupon issuance and use",
    description: "Read a coupon's issuance, redemption and expiry rows, including member IDs. Requires the member-details permission and never sends coupons.",
    input: strict({ couponNo, status: statusRule, limit: integer(1, 100, 100), offset: integer(0, 8000, 0) }, ["couponNo"]),
    requiredScopes: MEMBERS, annotations: read,
    async run({ couponNo: no, status, limit, offset }, up) {
      const rows = await issues(up, no, limit, offset);
      const selected = selectRows(rows, status);
      return result("get_coupon_usage", { couponNo: no, pageCount: rows.length, matchingPageCount: selected.length, issues: selected.map(i => safeIssue(i, true)) },
        statusOf(rows, limit, offset), notesFor(rows, limit, offset).concat(["Filtered counts refer to the fetched page, not the whole coupon history."]));
    }
  },
  {
    name: "select_coupon_audience", title: "Existing coupon-recipient candidates",
    description: "Preview only existing coupon recipients by used/unused state. Not the complete member population and NOT a purchase-amount/date/grade-based audience. Does not save, issue or notify.",
    input: strict({ couponNo, status: statusRule, limit: integer(1, 100, 100), offset: integer(0, 8000, 0) }, ["couponNo"]),
    requiredScopes: MEMBERS, annotations: read,
    async run({ couponNo: no, status, limit, offset }, up) {
      const rows = await issues(up, no, limit, offset);
      const matches = selectRows(rows, status);
      const ids = [...new Set(matches.map(i => i.member_id).filter(x => typeof x === "string" && x.length))];
      return result("select_coupon_audience", { selectionScope: "EXISTING_COUPON_RECIPIENTS_ONLY", couponNo: no, pageCount: rows.length,
        candidateCountOnPage: ids.length, candidateMemberIds: ids, saved: false },
        statusOf(rows, limit, offset), [...notesFor(rows, limit, offset), "Not a full customer roster: purchase-based eligibility and current grades require separate complete customer/order sources."]);
    }
  },
  {
    name: "get_coupon_orders", title: "Orders linked to coupon issues",
    description: "Read at most ten real orders linked to redeemed issues, omitting member IDs and personal data. Only confirmed issue-to-order links; no unverified matches.",
    input: strict({ couponNo, limit: integer(1, 10, 10) }, ["couponNo"]),
    requiredScopes: ORDERS, annotations: read,
    async run({ couponNo: no, limit }, up) {
      const readPage = await issues(up, no, 100, 0);
      const linkedIds = [...new Set(readPage.filter(used).map(i => i.related_order_id).filter(id => /^\d{8}-\d{7}$/.test(String(id))))];
      const selected = linkedIds.slice(0, limit);
      const orders = [];
      for (const orderId of selected) {
        const body = await up.getCouponJson(`/api/coupon-director/orders/${orderId}`, { shop_no: 1, embed: "items" });
        if (!body?.ok || !body.order || !Array.isArray(body.order.items)) throw new ToolError("UPSTREAM_UNAVAILABLE", "Linked order missing or incomplete; do not report as zero");
        const o = body.order;
        orders.push({ orderId: String(o.order_id), orderDate: o.order_date ?? null, paid: o.paid ?? null, canceled: o.canceled ?? null,
          orderTimeGroup: o.customer_group_no_when_ordering ?? o.group_no_when_ordering ?? null,
          initialOrderAmount: o.initial_order_amount ?? null,
          items: o.items.map(i => ({
            orderItemCode: i.order_item_code ?? null, couponDiscountPrice: i.coupon_discount_price ?? null,
            paymentAmount: i.payment_amount ?? null, status: i.order_status ?? null,
            cancelDate: i.cancel_date ?? null, refundDate: i.refund_date ?? null
          })) });
      }
      const complete = readPage.length < 100 && linkedIds.length <= limit;
      return result("get_coupon_orders", { couponNo: no, orders, returned: orders.length },
        complete ? "COMPLETE" : "PARTIAL", complete ? [] : ["Orders were capped or issue history may have more pages. Linked orders beyond these rows have not been checked."]);
    }
  },
  {
    name: "get_coupon_performance", title: "Verified coupon issue and redemption coverage",
    description: "Aggregate issue/use counts only when all issue pages are available. Actual cost, net sales, contribution margin and causal lift remain UNVERIFIED until validated coupon-using orders and cost inputs exist.",
    input: strict({ couponNo }, ["couponNo"]),
    requiredScopes: READ, annotations: read,
    async run({ couponNo: no }, up, ctx) {
      const batch = await issuesUpTo(up, no);
      const testCoupon = testCoupons(ctx)?.has(no) ?? null;
      const issued = batch.complete ? batch.rows.length : null;
      const usedCount = batch.complete ? batch.rows.filter(used).length : null;
      return result("get_coupon_performance", { couponNo: no, issued, used: usedCount, usageRate: issued ? usedCount / issued : null,
        actualDiscountCost: null, couponOrderNetSales: null, contributionMargin: null, causalLift: null, testCoupon },
        batch.complete ? "PARTIAL" : "UNAVAILABLE",
        ["This is an issuance/use summary, NOT a complete financial performance report.",
          "Financial metrics remain UNVERIFIED: the first true coupon order and refund allocation must be verified; COGS, VAT, consignment and PG inputs are missing.",
          ...(batch.complete ? [] : ["Issue history exceeded 500 rows; issuance and usage totals are unavailable."]),
          "Historical automatic signup coupons and test issues are not attributed to a marketing campaign without explicit metadata.",
          ...(testCoupon ? ["TEST coupon (created under a test- campaign): exclude from marketing performance."] : [])]);
    }
  }
];
