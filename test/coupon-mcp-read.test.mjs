import test from "node:test";
import assert from "node:assert/strict";
import { COUPON_TOOLS } from "../scripts/mcp/coupon-tools.mjs";
import { READ_TOOLS, runReadTool } from "../scripts/mcp/read-tools.mjs";
import { toolDescriptors, visibleToolsForScopes } from "../scripts/mcp/mcp-route.mjs";
import { assertSafeUpstreamRequest } from "../scripts/mcp/upstream.mjs";

const tool = name => COUPON_TOOLS.find(t => t.name === name);
const fake = {
  async getCouponJson(path) {
    if (path.endsWith("/issues")) return { ok: true, issues: [
      { coupon_no: "123", issue_no: "1", member_id: "private-id", used_coupon: "T", related_order_id: "20261202-0000001", issued_date: "2026-12-02" },
      { coupon_no: "123", issue_no: "2", member_id: "private-id-2", used_coupon: "F", related_order_id: null, issued_date: "2026-12-02" }
    ] };
    if (path.endsWith("/coupons")) return { ok: true, coupons: [{ coupon_no: "123", coupon_name: "Campaign", issued_count: "2" }] };
    if (path.endsWith("/20261202-0000001")) return { ok: true, order: {
      order_id: "20261202-0000001", member_id: "private-id", paid: "T", canceled: "F",
      customer_group_no_when_ordering: 3, items: [{ order_item_code: "A", coupon_discount_price: "5000", payment_amount: "45000", order_status: "N20" }]
    } };
    throw Error("unexpected path " + path);
  }
};
test("exactly five coupon tools are read only, each has mandatory scoped permissions", () => {
  assert.equal(COUPON_TOOLS.length, 5);
  assert.ok(COUPON_TOOLS.every(t => t.annotations.readOnlyHint && t.requiredScopes?.includes("coupon:read")));
  assert.ok(tool("get_coupon_usage").requiredScopes.includes("coupon:read_members"));
  assert.ok(tool("select_coupon_audience").requiredScopes.includes("coupon:read_members"));
  assert.ok(tool("get_coupon_orders").requiredScopes.includes("coupon:read_orders"));
  assert.ok(READ_TOOLS.some(t => t.name === "list_coupon_campaigns"));
});
test("OAuth tool descriptors require role scopes and hide coupon tools in no-auth mode", () => {
  const normal = toolDescriptors();
  assert.deepEqual(normal.find(t => t.name === "get_coupon_usage").securitySchemes[0].scopes,
    ["coupon:read", "coupon:read_members"]);
  assert.ok(!toolDescriptors([{ type: "noauth" }], false).some(t => t.name.startsWith("get_coupon_") || t.name === "list_coupon_campaigns" || t.name === "select_coupon_audience"));
});
test("coupon list reports original issued_count without disclosing member identities", async () => {
  const value = await runReadTool("list_coupon_campaigns", {}, fake);
  assert.equal(value.data.coupons[0].issuedCount, 2);
  assert.ok(!JSON.stringify(value).includes("private-id"));
});
test("member audience is explicitly restricted to existing issue roster", async () => {
  const value = await runReadTool("select_coupon_audience", { couponNo: "123", status: "used" }, fake);
  assert.deepEqual(value.data.candidateMemberIds, ["private-id"]);
  assert.equal(value.data.selectionScope, "EXISTING_COUPON_RECIPIENTS_ONLY");
  assert.equal(value.data.saved, false);
});
test("coupon orders omit member IDs and personal data even from upstream object", async () => {
  const value = await runReadTool("get_coupon_orders", { couponNo: "123" }, fake);
  assert.equal(value.data.orders.length, 1);
  assert.ok(!JSON.stringify(value).includes("private-id"));
});
test("performance leaves discount cost and contribution margin unverified", async () => {
  const value = await runReadTool("get_coupon_performance", { couponNo: "123" }, fake);
  assert.equal(value.data.issued, 2);
  assert.equal(value.data.used, 1);
  assert.equal(value.data.actualDiscountCost, null);
  assert.equal(value.data.contributionMargin, null);
  assert.equal(value.meta.completeness, "PARTIAL");
});
test("unknown fields are rejected, never passed to an upstream request", async () => {
  const value = await runReadTool("get_coupon_usage", { couponNo: "123", orderId: "other" }, fake);
  assert.equal(value.ok, false);
  assert.equal(value.error.code, "VALIDATION_FAILED");
});
test("non-coupon paths cannot be used through ordinary upstream allowlist", () => {
  assert.throws(() => assertSafeUpstreamRequest("GET", "/api/coupon-director/coupons"));
  assert.throws(() => assertSafeUpstreamRequest("POST", "/api/sales/total"));
});

test("role filtering denies coupon tools to samplas.read only, and keeps members/orders separate", () => {
  const all = toolDescriptors();
  const oldOnly = visibleToolsForScopes(all, ["samplas.read"]).map(t => t.name);
  assert.ok(oldOnly.includes("get_sales_summary"));
  assert.ok(!oldOnly.includes("list_coupon_campaigns"));
  assert.ok(!oldOnly.includes("get_coupon_usage"));
  const aggregates = visibleToolsForScopes(all, ["coupon:read"]).map(t => t.name);
  assert.ok(aggregates.includes("list_coupon_campaigns"));
  assert.ok(aggregates.includes("get_coupon_performance"));
  assert.ok(!aggregates.includes("get_coupon_usage"));
  assert.ok(!aggregates.includes("get_coupon_orders"));
  assert.ok(!aggregates.includes("get_sales_summary"));
  const member = visibleToolsForScopes(all, ["coupon:read", "coupon:read_members"]).map(t => t.name);
  assert.ok(member.includes("get_coupon_usage") && member.includes("select_coupon_audience"));
  assert.ok(!member.includes("get_coupon_orders"));
  const orders = visibleToolsForScopes(all, ["coupon:read", "coupon:read_orders"]).map(t => t.name);
  assert.ok(orders.includes("get_coupon_orders"));
  assert.ok(!orders.includes("get_coupon_usage"));
  const noauth = visibleToolsForScopes(toolDescriptors([{ type: "noauth" }], false), [], true).map(t => t.name);
  assert.ok(noauth.includes("get_sales_summary"));
  assert.ok(!noauth.includes("list_coupon_campaigns"));
});

test("issued_count as Cafe24 sends it (digit string) is counted; malformed stays null", async () => {
  const shaped = value => ({ async getCouponJson() { return { ok: true, coupons: [{ coupon_no: "1", issued_count: value }] }; } });
  for (const [raw, expected] of [["2", 2], [2, 2], ["0", 0], ["", null], [null, null], ["1.5", null], ["-1", null]]) {
    const value = await runReadTool("list_coupon_campaigns", {}, shaped(raw));
    assert.equal(value.data.coupons[0].issuedCount, expected, String(raw));
  }
});

test("a page after offset 0 is PARTIAL, and no issues gives a null usage rate, not 0", async () => {
  const later = await runReadTool("get_coupon_usage", { couponNo: "123", offset: 100 }, fake);
  assert.equal(later.meta.completeness, "PARTIAL");
  const none = { async getCouponJson(path) { return path.endsWith("/issues") ? { ok: true, issues: [] } :
    { ok: true, coupons: [{ coupon_no: "123", issued_count: "0" }] }; } };
  const perf = await runReadTool("get_coupon_performance", { couponNo: "123" }, none);
  assert.deepEqual([perf.data.issued, perf.data.used, perf.data.usageRate], [0, 0, null]);
});

test("issuance status: raw fields pass through; only verified issue_status values map to a state", async () => {
  const listed = async coupon => (await runReadTool("list_coupon_campaigns", {},
    { async getCouponJson() { return { ok: true, coupons: [{ coupon_no: "1", ...coupon }] }; } })).data.coupons[0];

  // stopped: F alone must not read as active, and issue_status missing is UNVERIFIED.
  const flagOnly = await listed({ is_stopped_issued_coupon: "F", deleted: "F" });
  assert.equal(flagOnly.stopped, "F");
  assert.equal(flagOnly.issuanceState, "UNVERIFIED");
  assert.match(flagOnly.issuanceStateReason, /issue_status missing/);
  assert.equal(flagOnly.issueStatus, null);
  assert.deepEqual(flagOnly.pausePeriod, { begin: null, end: null });
  assert.deepEqual(flagOnly.issueReservation, { reserved: null, reservedDate: null });

  // Live 2026-12-02 cases checked against the Cafe24 admin screen.
  const garage = await listed({ coupon_no: "6086921361800001302", issue_status: "active", is_stopped_issued_coupon: "F", deleted: "F" });
  assert.equal(garage.issuanceState, "ACTIVE");
  const signup = await listed({ coupon_no: "6079376797000000874", issue_status: "stopped", is_stopped_issued_coupon: "F", deleted: "F",
    pause_begin_datetime: "2024-07-11T12:06:00+09:00", pause_end_datetime: null });
  assert.equal(signup.issuanceState, "STOPPED");
  assert.equal(signup.stopped, "F"); // raw flag unchanged and not used for the state
  assert.deepEqual(signup.pausePeriod, { begin: "2024-07-11T12:06:00+09:00", end: null });

  // The stopped flag never changes the state in either direction.
  assert.equal((await listed({ issue_status: "active", is_stopped_issued_coupon: "T" })).issuanceState, "ACTIVE");
  assert.equal((await listed({ issue_status: "stopped", is_stopped_issued_coupon: "F" })).issuanceState, "STOPPED");

  // Unknown values, other spellings and old guesses stay UNVERIFIED.
  for (const value of ["A", "S", "T", "F", "Active", "STOPPED", "paused", "unknown-value"]) {
    const row = await listed({ issue_status: value, is_stopped_issued_coupon: "F" });
    assert.equal(row.issueStatus, value);
    assert.equal(row.issuanceState, "UNVERIFIED", value);
    assert.match(row.issuanceStateReason, /not verified/);
  }

  // Conflicting signals stay UNVERIFIED.
  const deletedActive = await listed({ issue_status: "active", deleted: "T" });
  assert.equal(deletedActive.issuanceState, "UNVERIFIED");
  assert.match(deletedActive.issuanceStateReason, /conflict/);
  const pausedActive = await listed({ issue_status: "active", pause_begin_datetime: "2020-01-01T00:00:00+09:00", pause_end_datetime: null });
  assert.equal(pausedActive.issuanceState, "UNVERIFIED");
  assert.match(pausedActive.issuanceStateReason, /pause period/);
  const pastPause = await listed({ issue_status: "active", pause_begin_datetime: "2020-01-01T00:00:00+09:00", pause_end_datetime: "2020-02-01T00:00:00+09:00" });
  assert.equal(pastPause.issuanceState, "ACTIVE");

  const reserved = await listed({ issue_status: "stopped", issue_reserved: "T", issue_reserved_date: "2027-01-01T09:00:00+09:00" });
  assert.deepEqual(reserved.issueReservation, { reserved: "T", reservedDate: "2027-01-01T09:00:00+09:00" });
  assert.equal(reserved.issuanceState, "STOPPED");
});

test("list_coupon_campaigns notes tell the client not to read stopped as the issuance state", async () => {
  const value = await runReadTool("list_coupon_campaigns", {}, fake);
  assert.ok(value.meta.notes.some(note => /never read stopped = F as actively issuing/.test(note)));
});

test("D/M download records are included in existing coupon usage and performance totals", async () => {
  const download = { async getCouponJson(path) {
    if (path.endsWith("/coupons")) return { ok: true, coupons: [{ coupon_no: "123", coupon_name: "Download", issue_type: "D",
      issue_sub_type: "M", show_product_detail: "T", issued_count: "2" }] };
    return fake.getCouponJson(path);
  } };
  const list = await runReadTool("list_coupon_campaigns", {}, download);
  const perf = await runReadTool("get_coupon_performance", { couponNo: "123" }, download);
  assert.equal(list.data.coupons[0].issuedCount, 2);
  assert.equal(perf.data.issued, 2);
  assert.equal(perf.data.used, 1);
  assert.equal(perf.data.actualDiscountCost, null);
});
