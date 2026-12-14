import { setTimeout as wait } from "node:timers/promises";
import { MAX_ISSUE_MEMBERS } from "../coupon-write-flow.mjs";
// COUPON DIRECTOR STEP 07 / 07-B: coupon write tools. Separate Auth0 permissions (coupon:create, coupon:update, coupon:issue);
// read-only permissions never list or call these tools. Every write is PREVIEW -> OPERATOR APPROVAL -> EXECUTE (reserve,
// one dispatch, verify) through scripts/coupon-write-flow.mjs. There is no MCP approve tool: a personal approver
// (passkey, STEP 07-G) approves on /api/coupon-approvals/<actionId>; the MCP server holds no such credential.
import { ToolError, envelope } from "./upstream.mjs";
import { FlowError, KIND_SCOPE } from "../coupon-write-flow.mjs";

export const WRITE_SCOPES = Object.values(KIND_SCOPE);
const write = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
const preview = { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const strict = (properties, required = []) => ({ type: "object", additionalProperties: false, properties, required });
const campaignId = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$", description: "Campaign ID; one issue per member, coupon and campaign" };
const couponNo = { type: "string", pattern: "^\\d{1,30}$", description: "Exact Cafe24 coupon_no" };
const uuid = { type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" };
const source = "COUPON DIRECTOR write flow (Cafe24 via /api/coupon-writer)";
const NOT_DONE = "Nothing has been written to Cafe24 by this call.";

async function guarded(tool, run) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof FlowError) {
      const code = { VALIDATION_FAILED: "VALIDATION_FAILED", ACCESS_DENIED: "ACCESS_DENIED", WRITES_DISABLED: "UPSTREAM_UNAVAILABLE" }[error.code] ?? "CONFLICT";
      throw new ToolError(code, `${tool}: ${error.code}: ${error.message}`);
    }
    throw error;
  }
}
const flowOf = ctx => {
  const flow = ctx?.writeFlow?.();
  if (!flow) throw new ToolError("UPSTREAM_UNAVAILABLE", "Coupon write flow is not configured on this server");
  return flow;
};
const previewResult = (tool, out) => envelope(tool, out, { source, completeness: "COMPLETE",
  notes: [NOT_DONE, ...(out.kind === "create" ? [out.terms?.coupon?.download
    ? "D/M may be available to eligible customers immediately after creation. Product-detail visibility does not control other download paths."
    : "M/M create does not configure or guarantee a total issuance limit."] : []), out.approvable
    ? "Show this preview to the user. A personal coupon approver must open approvalPath on the SAMPLAS server and approve it there; you cannot approve it. After the approver says it is approved, call execute_coupon_action with the actionId within 10 minutes."
    : "Blocked: fix the reasons and preview again. No approval is possible for this preview."] });
const reportResult = (tool, out) => envelope(tool, out, { source, completeness: out.outcome === "VERIFIED" ? "COMPLETE" : "PARTIAL",
  notes: ["Success is only what verification re-read from Cafe24 (outcome VERIFIED).",
    "uncertain / failed / mismatch items keep a hold on the coupon and member (any campaign). Never retry: call verify_coupon_action later; only an operator-approved release (preview_coupon_release) clears a hold."] });

const benefit = { type: "object", additionalProperties: false, required: ["type"], properties: {
  type: { type: "string", enum: ["AMOUNT", "RATE"] }, amount: { type: "integer", minimum: 100, maximum: 10_000_000 },
  percent: { type: "integer", minimum: 1, maximum: 90 }, maxDiscount: { type: "integer", minimum: 100, maximum: 10_000_000 } } };

// Every field buildCreateRequest (scripts/coupon-write-spec.mjs) accepts, so a client can send a complete create spec.
// The write flow validates the values again; this schema documents them for the AI client.
const idRule = (label) => ({ type: "object", additionalProperties: false, required: ["mode"], description: `${label} limit (default ALL)`, properties: {
  mode: { type: "string", enum: ["ALL", "INCLUDE", "EXCLUDE"] },
  ids: { type: "array", minItems: 1, maxItems: 100, items: { type: "integer", minimum: 1, maximum: 9_999_999_999 }, description: `INCLUDE/EXCLUDE only: Cafe24 ${label} numbers` } } });
const createSpec = { type: "object", additionalProperties: false, required: ["name", "benefit", "availablePeriod", "sites"],
  description: "Complete new-coupon spec. M/M manual target (default) or D/M member download; SMS, e-mail and login alerts are always off.",
  properties: {
    issuanceType: { type: "string", enum: ["MANUAL", "DOWNLOAD"], description: "MANUAL = M/M default; DOWNLOAD = D/M customer self-download" },
    showProductDetail: { type: "boolean", description: "Required for D/M. Controls product-detail display only." },
    maxIssueCountByUser: { type: "integer", minimum: 1, maximum: 999, description: "D/M only. Required when same-member reissue is enabled and must not exceed the total." },
    name: { type: "string", minLength: 1, maxLength: 50, description: "Coupon name shown to members" },
    benefit,
    sites: { type: "array", minItems: 1, maxItems: 3, uniqueItems: true, items: { type: "string", enum: ["WEB", "MOBILE", "APP"] },
      description: "Where the coupon can be used (Cafe24 available_site, required): WEB = PC web, MOBILE = mobile web, APP = brand app" },
    availablePeriod: { type: "object", additionalProperties: false, required: ["type"],
      description: "FIXED: begin and end (KST, YYYY-MM-DDTHH:mm+09:00, end after begin, not past, at most 366 days). DAYS_FROM_ISSUE: days 1-365.",
      properties: { type: { type: "string", enum: ["FIXED", "DAYS_FROM_ISSUE"] },
        begin: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2})?\\+09:00$" },
        end: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2})?\\+09:00$" },
        days: { type: "integer", minimum: 1, maximum: 365 } } },
    minPurchase: { type: "integer", minimum: 0, maximum: 100_000_000, description: "Minimum order amount in KRW (0 or omitted = none; AMOUNT coupons need at least the discount)" },
    scope: { type: "string", enum: ["ORDER", "PRODUCT"], description: "ORDER (order coupon, default) or PRODUCT (product coupon)" },
    products: idRule("product"),
    categories: idRule("category"),
    memberGradeNo: { type: "integer", minimum: 1, maximum: 999_999, description: "Limit to one member grade (Cafe24 group_no)" },
    maxIssueCount: { type: "integer", minimum: 1, maximum: 999, description: "Required total issuance limit for D/M. M/M does not support a total issuance limit; omit for M/M." },
    allowSameMemberReissue: { type: "boolean", description: "Explicit choice required for D/M. Omit or set false for M/M." },
    maxUsesPerOrder: { type: "integer", minimum: 1, maximum: 10, description: "Coupons usable per order (default 1)" },
    amountBasis: { type: "string", enum: ["BEFORE_DISCOUNT", "AFTER_DISCOUNT"],
      description: "M/M only. Cafe24 available_amount_type: BEFORE_DISCOUNT = E (payment amount before other discounts, coupons excluded), AFTER_DISCOUNT = I (after other discounts, e.g. the sale price). Omitted = not sent; Cafe24 default E." },
    unsupported: { type: "object", additionalProperties: false, description: "Requests Cafe24 cannot do; reported in the preview, never sent",
      properties: { stackWithOtherDiscounts: { type: "boolean" }, issuePeriod: { type: "boolean" } } } } };

export const COUPON_WRITE_TOOLS = [
  {
    name: "preview_coupon_create", title: "Preview a new Cafe24 coupon",
    description: "Validate a new M/M manual-target or D/M customer-download coupon (name, AMOUNT or RATE benefit, max discount, period, minimum purchase, products/categories, grade, uses per order) and show the exact Cafe24 request. A total issuance limit is not supported for M/M coupons. With replacesCouponNo, shows the before/after difference (Cafe24 cannot edit coupon conditions; the old coupon must be paused separately). Writes nothing.",
    input: strict({ campaignId, spec: createSpec, replacesCouponNo: couponNo }, ["campaignId", "spec"]),
    requiredScopes: ["coupon:create"], annotations: preview,
    run: (args, _up, ctx) => guarded("preview_coupon_create", async () => previewResult("preview_coupon_create", await flowOf(ctx).preview("create", args, ctx)))
  },
  {
    name: "preview_coupon_status", title: "Preview pausing or restarting coupon issuance",
    description: "Show the current issuance state and the requested change (pause = stop issuing, restart = resume). Cafe24 only supports these status changes for existing coupons. Writes nothing.",
    input: strict({ campaignId, couponNo, status: { type: "string", enum: ["pause", "restart"] } }, ["campaignId", "couponNo", "status"]),
    requiredScopes: ["coupon:update"], annotations: preview,
    run: (args, _up, ctx) => guarded("preview_coupon_status", async () => previewResult("preview_coupon_status", await flowOf(ctx).preview("status", args, ctx)))
  },
  {
    name: "preview_coupon_issue", title: "Preview issuing a coupon to exact members",
    description: "Check the coupon is ACTIVE target-issue (M), each member exists and is not blacklisted, and the Cafe24 issue ledger shows no issue of this coupon to the member. Accepts up to 100 IDs. Duplicate and ineligible IDs are excluded from the single approval. Batch requires confirmed email OFF; SMS is disabled. Writes nothing.",
    input: strict({ campaignId, couponNo, memberIds: { type: "array", minItems: 1, maxItems: MAX_ISSUE_MEMBERS, items: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_.@-]{1,59}$" } },
      nativeBulk: { type: "boolean", description: "Default false: one Cafe24 POST with a member_id array of 2-11 members; any excluded member blocks the whole approval. Test mode: a TEST coupon and only server-listed test members. Customer mode: only when the server enables it, an ACTIVE exact M/M coupon with issue email OFF, never a TEST coupon." } },
      ["campaignId", "couponNo", "memberIds"]),
    requiredScopes: ["coupon:issue"], annotations: preview,
    run: (args, _up, ctx) => guarded("preview_coupon_issue", async () => previewResult("preview_coupon_issue", await flowOf(ctx).preview("issue", args, ctx)))
  },
  {
    name: "preview_coupon_release", title: "Preview releasing the hold of an unresolved coupon action",
    description: "Recovery for an earlier action left failed, uncertain, mismatched or not sent. Re-reads Cafe24 (issue ledger, coupon state or coupon list) and offers to release the hold only when Cafe24 shows the write did not happen and the record is at least 24 hours old. The approver must also record a check of the Cafe24 admin issue history. Sends nothing to Cafe24.",
    input: strict({ campaignId, actionId: uuid }, ["campaignId", "actionId"]),
    anyScopes: WRITE_SCOPES, annotations: preview,
    run: (args, _up, ctx) => guarded("preview_coupon_release", async () => previewResult("preview_coupon_release", await flowOf(ctx).preview("release", args, ctx)))
  },
  {
    name: "execute_coupon_action", title: "Execute an approved coupon action (writes to Cafe24)",
    description: "Run an action the operator approved on the approval page, once: re-check conditions, reserve, send one Cafe24 write per target, then re-read Cafe24 to verify. Refused without operator approval, after expiry, on a second call, for another requester, or when anything changed since the preview. Never retries.",
    input: strict({ actionId: uuid }, ["actionId"]),
    anyScopes: WRITE_SCOPES, annotations: write,
    run: (args, _up, ctx) => guarded("execute_coupon_action", async () => reportResult("execute_coupon_action", await flowOf(ctx).execute(args.actionId, ctx)))
  },
  {
    name: "verify_coupon_action", title: "Re-verify a coupon action against Cafe24",
    description: "Re-read Cafe24 for an executed action (issue ledger, coupon state or created coupon) and update its verified / uncertain / mismatch state. Sends nothing.",
    input: strict({ actionId: uuid }, ["actionId"]),
    anyScopes: WRITE_SCOPES, annotations: { ...preview, idempotentHint: true },
    run: (args, _up, ctx) => guarded("verify_coupon_action", async () => reportResult("verify_coupon_action", await flowOf(ctx).verify(args.actionId, ctx)))
  }
];

// Adapter from the MCP upstream client to the flow: reads use the existing coupon/member read gateways,
// writes use the dedicated write gateway.
let nextBatchRequestAt = 0;
export function couponWriteAdapter(up, { findMember }) {
  const page = 100;
  return {
    async paceIssueBatch() {
      const now = Date.now();
      const slot = Math.max(now, nextBatchRequestAt);
      nextBatchRequestAt = slot + 100;
      if (slot > now) await wait(slot - now);
    },
    async readCoupon(no) {
      const body = await up.getCouponJson("/api/coupon-director/coupons", { shop_no: 1, coupon_no: no });
      if (!Array.isArray(body.coupons)) throw new ToolError("UPSTREAM_UNAVAILABLE", "coupon read incomplete");
      return body.coupons.find(c => String(c.coupon_no) === String(no)) ?? null;
    },
    readMember: id => findMember(up, id),
    // Evidence only (Native Bulk verify): the member's held coupons, one 100-row page.
    async readMemberCoupons(id) {
      const body = await up.getMemberJson(`/api/member-director/customers/${id}/coupons`, { shop_no: 1, limit: page });
      return Array.isArray(body.coupons) ? { complete: body.coupons.length < page, rows: body.coupons } : { complete: false, rows: [] };
    },
    readAllIssues(no) { return this.readIssues(no); },
    async readIssues(no, memberId) {
      const rows = [];
      try {
        for (let p = 0; p < 3; p++) {
          if (memberId === undefined) await this.paceIssueBatch();
          const body = await up.getCouponJson(`/api/coupon-director/coupons/${no}/issues`,
            { shop_no: 1, ...(memberId === undefined ? {} : { member_id: memberId }), limit: page, offset: p * page });
          if (!Array.isArray(body.issues) || body.issues.length > page) return { complete: false, rows };
          rows.push(...body.issues);
          if (body.issues.length < page) return { complete: true, rows };
        }
      } catch {
        return { complete: false, rows };
      }
      return { complete: false, rows };
    },
    // Every coupon (up to 30 pages): the create before/after comparison needs the complete list, not a name search.
    async listCoupons() {
      const rows = [];
      try {
        for (let p = 0; p < 30; p++) {
          const body = await up.getCouponJson("/api/coupon-director/coupons", { shop_no: 1, limit: page, offset: p * page });
          if (!Array.isArray(body.coupons)) return { complete: false, rows };
          rows.push(...body.coupons);
          if (body.coupons.length < page) return { complete: true, rows };
        }
      } catch {
        return { complete: false, rows };
      }
      return { complete: false, rows };
    },
    dispatch: item => up.sendCouponWrite(item.method, item.path, item.body, item.key)
  };
}
