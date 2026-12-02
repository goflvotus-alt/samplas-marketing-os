// STEP 06 member reads: local mock tests only. Live Cafe24 field names are verified after deploy (docs/member-read-api.md).
import assert from "node:assert/strict";
import test from "node:test";
import { handleMemberReadRequest } from "../scripts/member-read-api.mjs";
import { MEMBER_TOOLS } from "../scripts/mcp/member-tools.mjs";
import { READ_TOOLS, runReadTool } from "../scripts/mcp/read-tools.mjs";
import { toolDescriptors, visibleToolsForScopes } from "../scripts/mcp/mcp-route.mjs";
import { createMcpAuth, MEMBER_SCOPES } from "../scripts/mcp/mcp-auth.mjs";
import { createUpstream, ToolError } from "../scripts/mcp/upstream.mjs";

const credential = "member-reader:0123456789abcdef-strong";
const coupon = "coupon-reader:0123456789abcdef-strong";
const internal = "proxy:correct-internal-secret";
const basic = value => `Basic ${Buffer.from(value).toString("base64")}`;

function fakeRes() {
  return { status: null, headers: null, body: null,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(text) { this.body = JSON.parse(text); } };
}
const cafe24 = {
  "/customers": { customers: [{ shop_no: 1, member_id: "alice", group_no: 2, sms: "T", news_mail: "F", created_date: "2026-01-05T10:00:00+09:00",
    name: "김철수", cellphone: "010-1234-5678", email: "a@example.com", address1: "서울", birthday: "1990-01-01" }] },
  "/customergroups": { customergroups: [{ group_no: 1, group_name: "일반" }, { group_no: 2, group_name: "VIP", discount_information: { discount_type: "P", discount_value: "5" } }] },
  "/orders": { orders: [{ order_id: "20261201-0000001", member_id: "alice", billing_name: "김철수", member_email: "a@example.com", paid: "T", canceled: "F",
    order_date: "2026-12-01T10:00:00+09:00", group_no_when_ordering: "2", actual_order_amount: { payment_amount: "45000.00" }, first_order: "T" }] }
};
async function call(path, { method = "GET", auth = basic(credential), cafe24Get } = {}) {
  const calls = [];
  const res = fakeRes();
  await handleMemberReadRequest({ method, headers: auth ? { authorization: auth } : {} }, res, new URL(path, "http://x"), {
    credential, otherCredentials: [coupon, internal],
    cafe24Get: cafe24Get ?? (async (p, params) => { calls.push([p, params]); return cafe24[p] ?? { coupons: [] }; })
  });
  return { ...res, calls };
}

test("gateway: only the member credential opens it; coupon and internal credentials get 401", async () => {
  assert.equal((await call("/api/member-director/customers?member_id=alice", { auth: basic(coupon) })).status, 401);
  assert.equal((await call("/api/member-director/customers?member_id=alice", { auth: basic(internal) })).status, 401);
  assert.equal((await call("/api/member-director/customers?member_id=alice", { auth: null })).status, 401);
  for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await call("/api/member-director/customergroups", { method })).status, 405);
  const ok = await call("/api/member-director/customers?member_id=alice&shop_no=1");
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.calls, [["/customers", { member_id: "alice", shop_no: "1" }]]);
});

test("gateway: exact single member ID, bounded order window, unknown paths and params refused", async () => {
  for (const path of ["/api/member-director/customers", "/api/member-director/customers?member_id=alice,bob",
    "/api/member-director/customers?member_id=a%2A", "/api/member-director/customers?cellphone=01012345678",
    "/api/member-director/orders?member_id=alice", "/api/member-director/orders?start_date=2026-01-01&end_date=2026-06-01",
    "/api/member-director/orders?start_date=2026-02-01&end_date=2026-01-01", "/api/member-director/customers?member_id=alice&limit=101"]) {
    assert.equal((await call(path)).status, 400, path);
  }
  for (const path of ["/api/member-director/customersprivacy?member_id=alice", "/api/member-director/customers/alice",
    "/api/member-director/customers/alice/memos"]) assert.equal((await call(path)).status, 404, path);
  assert.equal((await call("/api/member-director/orders?start_date=2025-12-03&end_date=2026-03-01&member_id=alice")).status, 200, "89 days including the start date");
  assert.equal((await call("/api/member-director/orders?start_date=2025-12-03&end_date=2026-03-02&member_id=alice")).status, 400, "90 days including the start date");
  assert.equal((await call("/api/member-director/orders?start_date=2025-12-03&end_date=2026-03-03&member_id=alice")).status, 400, "live 502 case (3 calendar months)");
  assert.equal((await call("/api/member-director/customers/alice@k/coupons?limit=100&offset=0")).status, 200);
});

test("gateway: projection drops name, phone, e-mail, address and birthday; field names only", async () => {
  const member = await call("/api/member-director/customers?member_id=alice");
  const text = JSON.stringify(member.body.customers);
  for (const leaked of ["김철수", "010-1234-5678", "a@example.com", "서울", "1990-01-01"]) assert.ok(!text.includes(leaked), leaked);
  assert.ok(member.body.cafe24Fields.customers.includes("cellphone"), "raw names listed for schema check");
  assert.ok(!JSON.stringify(member.body.cafe24Fields).includes("010-1234"), "values never listed");
  const orders = await call("/api/member-director/orders?start_date=2026-12-01&end_date=2026-12-01");
  assert.ok(!JSON.stringify(orders.body.orders).includes("김철수"));
  assert.equal(orders.body.orders[0].first_order, "T");
});

test("gateway: Cafe24 401/403/429 keep their status; a missing array is never an empty result", async () => {
  for (const status of [401, 403, 429]) {
    const r = await call("/api/member-director/customergroups", { cafe24Get: async () => { throw Object.assign(new Error("x"), { status }); } });
    assert.equal(r.status, status);
  }
  assert.equal((await call("/api/member-director/customergroups", { cafe24Get: async () => ({}) })).status, 502);
});

function fakeUp(overrides = {}) {
  const calls = [];
  return { calls, async getMemberJson(path, params) {
    calls.push([path, params]);
    if (overrides[path]) return overrides[path](params);
    const key = path.split("/").pop();
    if (key === "customers") return { ok: true, customers: cafe24["/customers"].customers.map(({ name, cellphone, email, address1, birthday, ...rest }) => rest),
      cafe24Fields: { customers: ["created_date", "group_no", "member_id", "sms"] } };
    if (key === "customergroups") return { ok: true, customergroups: cafe24["/customergroups"].customergroups };
    if (key === "orders") return { ok: true, orders: params.member_id && params.member_id !== "alice" ? [] : cafe24["/orders"].orders.map(({ billing_name, member_email, ...o }) => o) };
    if (key === "issues") return { ok: true, issues: [{ coupon_no: path.split("/")[3], issue_no: "9", member_id: params.member_id, used_coupon: "F", used_date: null }] };
    if (key === "coupons") return { ok: true, coupons: [{ coupon_no: "123", issue_no: "9", coupon_name: "가입", used_coupon: "F", issued_date: "2026-01-05" }] };
    throw new Error(path);
  } };
}

test("profile: exact member with grade, benefit settings, join date and SMS consent; no contact data", async () => {
  const value = await runReadTool("get_member_profile", { memberId: "alice" }, fakeUp());
  assert.equal(value.ok, true);
  assert.equal(value.data.grade.state, "VERIFIED");
  assert.equal(value.data.grade.name, "VIP");
  assert.deepEqual(value.data.grade.configuredBenefits.discount, { discount_type: "P", discount_value: "5" });
  assert.equal(value.data.joinedAt, "2026-01-05T10:00:00+09:00");
  assert.equal(value.data.smsConsent, "OPTED_IN");
  assert.equal(value.meta.completeness, "COMPLETE");
  for (const leaked of ["김철수", "010-", "example.com"]) assert.ok(!JSON.stringify(value).includes(leaked));
});

test("profile: unknown or withdrawn member, partial-match rows, missing grade and missing fields stay UNVERIFIED", async () => {
  const none = await runReadTool("get_member_profile", { memberId: "ghost" }, fakeUp({ "/api/member-director/customers": () => ({ ok: true, customers: [{ member_id: "ghost2" }] }) }));
  assert.equal(none.data.status, "NOT_FOUND_OR_WITHDRAWN");
  const gone = await runReadTool("get_member_profile", { memberId: "ghost" }, fakeUp({ "/api/member-director/customers": () => { throw new ToolError("NOT_FOUND", "x"); } }));
  assert.equal(gone.data.status, "NOT_FOUND_OR_WITHDRAWN");
  const bare = await runReadTool("get_member_profile", { memberId: "alice" }, fakeUp({ "/api/member-director/customers": () => ({ ok: true, customers: [{ member_id: "alice" }],
    cafe24Fields: { customers: ["member_id"] } }) }));
  assert.equal(bare.data.grade.state, "UNVERIFIED");
  assert.equal(bare.data.smsConsent, "UNVERIFIED");
  assert.equal(bare.data.joinedAt, null);
  assert.deepEqual(bare.data.fieldsMissing, ["group_no", "created_date", "sms"]);
  assert.equal(bare.meta.completeness, "PARTIAL");
  const orphan = await runReadTool("get_member_profile", { memberId: "alice" }, fakeUp({ "/api/member-director/customers": () => ({ ok: true, customers: [{ member_id: "alice", group_no: 9, sms: "F" }] }) }));
  assert.equal(orphan.data.grade.state, "UNVERIFIED");
  assert.equal(orphan.data.smsConsent, "OPTED_OUT");
  const bad = await runReadTool("get_member_profile", { memberId: "al*" }, fakeUp());
  assert.equal(bad.error.code, "VALIDATION_FAILED");
});

test("orders: member filter enforced, no-purchase window is zero only for that window, 365-day cap, 429 surfaced", async () => {
  const value = await runReadTool("get_member_orders", { memberId: "alice", since: "2026-11-01", until: "2026-12-01" }, fakeUp());
  assert.deepEqual([value.data.paidOrderCount, value.data.paidAmount, value.data.orders[0].gradeAtOrder], [1, 45000, "group:2"]);
  const empty = await runReadTool("get_member_orders", { memberId: "bob", since: "2026-11-01", until: "2026-12-01" }, fakeUp());
  assert.deepEqual([empty.data.paidOrderCount, empty.meta.completeness], [0, "COMPLETE"]);
  assert.ok(empty.meta.notes.some(n => n.includes("not 'never purchased'")));
  const leak = await runReadTool("get_member_orders", { memberId: "bob", since: "2026-11-01", until: "2026-12-01" },
    fakeUp({ "/api/member-director/orders": () => ({ ok: true, orders: [{ order_id: "1", member_id: "alice" }] }) }));
  assert.equal(leak.error.code, "UPSTREAM_UNAVAILABLE");
  const long = await runReadTool("get_member_orders", { memberId: "alice", since: "2025-11-01", until: "2026-12-01" }, fakeUp());
  assert.equal(long.error.code, "VALIDATION_FAILED");
  const limited = await runReadTool("get_member_orders", { memberId: "alice", since: "2026-11-01", until: "2026-12-01" },
    fakeUp({ "/api/member-director/orders": () => { throw new ToolError("RATE_LIMITED", "x", { retryable: true }); } }));
  assert.deepEqual([limited.error.code, limited.error.retryable], ["RATE_LIMITED", true]);
  const capped = await runReadTool("get_member_orders", { memberId: "alice", since: "2026-11-01", until: "2026-12-01" },
    fakeUp({ "/api/member-director/orders": () => ({ ok: true, orders: Array.from({ length: 100 }, (_, i) => ({ order_id: String(i), member_id: "alice", paid: "T", canceled: "F" })) }) }));
  assert.deepEqual([capped.meta.completeness, capped.data.paidOrderCount], ["PARTIAL", null]);
});

test("coupons and segment preview: 404 is UNAVAILABLE not zero; preview caps IDs and saves nothing", async () => {
  const held = await runReadTool("get_member_coupons", { memberId: "alice" }, fakeUp());
  assert.deepEqual([held.data.count, held.data.coupons[0].used, held.data.couponListComplete], [1, false, true]);
  const missing = await runReadTool("get_member_coupons", { memberId: "alice" }, fakeUp({ "/api/member-director/customers/alice/coupons": () => { throw new ToolError("NOT_FOUND", "x"); } }));
  assert.deepEqual([missing.data.coupons, missing.data.couponListComplete, missing.meta.completeness], [null, false, "UNAVAILABLE"]);
  const capped = await runReadTool("get_member_coupons", { memberId: "alice" }, fakeUp({ "/api/member-director/customers/alice/coupons": () => ({ ok: true, coupons: Array.from({ length: 100 }, (_, i) => ({ coupon_no: String(i) })) }) }));
  assert.deepEqual([capped.data.count, capped.data.couponListComplete, capped.meta.completeness], [null, false, "PARTIAL"]);
  const failed = await runReadTool("get_member_coupons", { memberId: "alice" }, fakeUp({ "/api/member-director/customers/alice/coupons": () => { throw new ToolError("UPSTREAM_UNAVAILABLE", "x"); } }));
  assert.equal(failed.ok, false);
  const many = Array.from({ length: 60 }, (_, i) => ({ order_id: String(i), member_id: `m${i}`, paid: "T", canceled: "F", order_date: "2026-11-02", actual_order_amount: { payment_amount: "10000" }, group_no_when_ordering: "1" }));
  const up = fakeUp({ "/api/member-director/orders": () => ({ ok: true, orders: many }) });
  const seg = await runReadTool("preview_member_segment", { since: "2026-11-01", until: "2026-11-30", gradeNo: "1" }, up);
  assert.deepEqual([seg.data.matchedCount, seg.data.buyersInWindow, seg.data.sampleMemberIds.length, seg.data.saved, seg.data.scope], [60, 60, 20, false, "BUYERS_IN_WINDOW_ONLY"]);
  assert.equal(seg.meta.completeness, "PARTIAL", "a window preview is never COMPLETE member data");
  const full = fakeUp({ "/api/member-director/orders": p => ({ ok: true, orders: Array.from({ length: 100 }, (_, i) => ({ order_id: `${p.offset}-${i}`, member_id: `m${i}`, paid: "T", canceled: "F", order_date: "2026-11-02", actual_order_amount: { payment_amount: "1" } })) }) });
  const over = await runReadTool("preview_member_segment", { since: "2026-11-01", until: "2026-11-30" }, full);
  assert.deepEqual([over.data.buyersInWindow, over.data.matchedCount, over.data.sampleMemberIds.length, over.meta.completeness], [null, null, 0, "UNAVAILABLE"]);
  assert.equal(full.calls.length, 10, "capped at 10 pages");
  assert.ok(up.calls.every(([, p]) => !("member_id" in p)));
  const none = await runReadTool("preview_member_segment", { since: "2026-11-01", until: "2026-11-30", minPaidAmount: 20000 }, up);
  assert.equal(none.data.matchedCount, 0);
});

test("permissions: coupon:read or samplas.read never list member tools; member:read_orders separates purchase history", () => {
  assert.equal(MEMBER_TOOLS.length, 5);
  assert.ok(MEMBER_TOOLS.every(t => t.annotations.readOnlyHint && t.requiredScopes.includes("member:read")));
  assert.ok(MEMBER_TOOLS.every(t => READ_TOOLS.includes(t)));
  const all = toolDescriptors();
  const names = scopes => visibleToolsForScopes(all, scopes).map(t => t.name);
  const memberTools = MEMBER_TOOLS.map(t => t.name);
  for (const scopes of [["coupon:read", "coupon:read_members", "coupon:read_orders"], ["samplas.read"]]) {
    assert.ok(!names(scopes).some(n => memberTools.includes(n)), scopes.join(","));
  }
  const basicMember = names(["member:read"]);
  assert.ok(basicMember.includes("get_member_profile") && basicMember.includes("get_member_coupons") && basicMember.includes("list_member_grades"));
  assert.ok(!basicMember.includes("get_member_orders") && !basicMember.includes("preview_member_segment"));
  assert.ok(!basicMember.includes("list_coupon_campaigns"));
  assert.ok(names(["member:read", "member:read_orders"]).includes("preview_member_segment"));
  assert.ok(!toolDescriptors([{ type: "noauth" }], false).some(t => memberTools.includes(t.name)));
  assert.deepEqual(MEMBER_SCOPES, ["member:read", "member:read_orders"]);
  const meta = createMcpAuth({ resourceUrl: "https://x.test/mcp", issuer: "https://issuer.test/", allowedSubjects: ["s"], jwks: async () => { throw new Error(); } }).protectedResourceMetadata();
  assert.ok(meta.scopes_supported.includes("member:read"));
});

test("upstream: member credential only on fixed member paths; coupon credential never sent there", async () => {
  const up = createUpstream({ baseUrl: "http://127.0.0.1:9", couponCredential: coupon, memberCredential: "" });
  await assert.rejects(up.getMemberJson("/api/member-director/customers", { member_id: "alice" }), e => e.code === "UPSTREAM_UNAVAILABLE" && /not configured/.test(e.message));
  const configured = createUpstream({ baseUrl: "http://127.0.0.1:9", memberCredential: credential });
  await assert.rejects(configured.getMemberJson("/api/member-director/customersprivacy", {}), e => e.code === "VALIDATION_FAILED");
  await assert.rejects(configured.getMemberJson("/api/member-director/customers", { cellphone: "010" }), e => e.code === "VALIDATION_FAILED");
  await assert.rejects(configured.getCouponJson("/api/coupon-director/coupons", {}), e => /Coupon gateway credential/.test(e.message));
});

test("unset MEMBER_READ_BASIC_AUTH closes member routes only; the coupon gateway keeps working", async () => {
  const { handleCouponReadRequest } = await import("../scripts/coupon-read-api.mjs");
  for (const configured of ["", undefined]) {
    const res = fakeRes();
    let called = false;
    await handleMemberReadRequest({ method: "GET", headers: { authorization: basic(credential) } }, res, new URL("http://x/api/member-director/customergroups"),
      { credential: configured, otherCredentials: [coupon, internal], cafe24Get: async () => { called = true; return {}; } });
    assert.deepEqual([res.status, called], [401, false]);
  }
  const res = fakeRes();
  await handleCouponReadRequest({ method: "GET", headers: { authorization: basic(coupon) } }, res, new URL("http://x/api/coupon-director/coupons"),
    { credential: coupon, otherCredentials: [internal], cafe24Get: async () => ({ coupons: [] }) });
  assert.equal(res.status, 200);
});

test("tools/call is refused for member tools without member scopes, even if the name is known", async () => {
  const { handleRpcMessage } = await import("../scripts/mcp/mcp-route.mjs");
  const visible = visibleToolsForScopes(toolDescriptors(), ["coupon:read", "coupon:read_members", "coupon:read_orders"]);
  const up = fakeUp();
  const out = await handleRpcMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_member_profile", arguments: { memberId: "alice" } } }, up, visible);
  assert.match(out.body.error.message, /Unknown tool/);
  assert.equal(up.calls.length, 0);
  const listed = await handleRpcMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, up, visible);
  assert.ok(!listed.body.result.tools.some(t => t.name.includes("member")));
});

test("payment totals exclude unpaid and canceled orders; a null amount withholds the total", async () => {
  const rows = [
    { order_id: "1", member_id: "alice", paid: "T", canceled: "F", actual_order_amount: { payment_amount: "10000" } },
    { order_id: "2", member_id: "alice", paid: "F", canceled: "F", actual_order_amount: { payment_amount: "20000" } },
    { order_id: "3", member_id: "alice", paid: "T", canceled: "T", actual_order_amount: { payment_amount: "30000" } }];
  const up = fakeUp({ "/api/member-director/orders": () => ({ ok: true, orders: rows }) });
  const value = await runReadTool("get_member_orders", { memberId: "alice", since: "2026-11-01", until: "2026-12-01" }, up);
  assert.deepEqual([value.data.orders.length, value.data.paidOrderCount, value.data.paidAmount], [3, 1, 10000]);
  assert.ok(value.meta.notes.some(n => n.includes("partial cancel/refund netting is UNVERIFIED")));
  const noAmount = fakeUp({ "/api/member-director/orders": () => ({ ok: true, orders: [{ order_id: "1", member_id: "alice", paid: "T", canceled: "F" }] }) });
  assert.equal((await runReadTool("get_member_orders", { memberId: "alice", since: "2026-11-01", until: "2026-12-01" }, noAmount)).data.paidAmount, null);
});

test("target coupon: held, absent, unidentifiable rows, partial and failed lists; never a 'safe to issue' answer", async () => {
  const list = rows => fakeUp({ "/api/member-director/customers/alice/coupons": () => ({ ok: true, coupons: rows }) });
  const ask = (up, couponNo = "123") => runReadTool("get_member_coupons", { memberId: "alice", couponNo }, up);
  const held = await ask(list([{ coupon_no: "123", used_coupon: "T" }, { coupon_no: "456" }]));
  assert.deepEqual([held.data.targetCoupon.state, held.data.targetCoupon.heldCount], ["HELD_IN_LIST", 1]);
  assert.match(held.data.targetCoupon.reason, /reissue policy .* not inferred/);
  const none = await ask(list([]));
  assert.deepEqual([none.data.couponListComplete, none.data.targetCoupon.state], [true, "NOT_IN_HELD_LIST"]);
  assert.match(none.data.targetCoupon.reason, /NOT ruled out/);
  const blank = await ask(list([{ coupon_no: "" }, { issue_no: "9" }]));
  assert.equal(blank.data.targetCoupon.state, "UNVERIFIED");
  const partial = await ask(list(Array.from({ length: 100 }, (_, i) => ({ coupon_no: String(1000 + i) }))));
  assert.deepEqual([partial.data.couponListComplete, partial.data.targetCoupon.state], [false, "UNVERIFIED"]);
  const gone = await ask(fakeUp({ "/api/member-director/customers/alice/coupons": () => { throw new ToolError("NOT_FOUND", "x"); } }));
  assert.equal(gone.data.targetCoupon.state, "UNVERIFIED");
  const failed = await ask(fakeUp({ "/api/member-director/customers/alice/coupons": () => { throw new ToolError("UPSTREAM_UNAVAILABLE", "x"); } }));
  assert.equal(failed.ok, false);
  for (const value of [held, none, blank, partial, gone]) {
    const text = JSON.stringify(value.data);
    assert.ok(!/noDuplicateConfirmed|safeToIssue/.test(text));
    assert.ok(value.meta.notes.some(n => n.includes("not a duplicate-issue guard")));
  }
  assert.equal((await runReadTool("get_member_coupons", { memberId: "alice", couponNo: "12a" }, list([]))).error.code, "VALIDATION_FAILED");
});

test("segment: only paid=T and canceled=F; unknown cancel state, missing amount and duplicate order IDs never inflate counts", async () => {
  const o = (id, member, extra = {}) => ({ order_id: id, member_id: member, paid: "T", canceled: "F", order_date: "2026-11-02", actual_order_amount: { payment_amount: "10000" }, ...extra });
  const rows = [
    o("1", "a"), o("1", "a"),                                  // duplicate order ID counts once
    o("2", "b", { canceled: undefined }), o("3", "b", { canceled: "" }),  // cancel state unknown
    o("4", "c", { actual_order_amount: {} }),                  // amount missing
    o("5", "d", { paid: "F" }), o("6", "d", { paid: undefined }), o("7", "d", { canceled: "T" }),
    o(undefined, "e"), o("8", null)];
  const up = fakeUp({ "/api/member-director/orders": () => ({ ok: true, orders: rows }) });
  const all = await runReadTool("preview_member_segment", { since: "2026-11-01", until: "2026-11-30" }, up);
  assert.deepEqual(all.data.excludedOrders, { unpaidOrPaidUnknown: 2, canceled: 1, cancelStateUnknown: 2, guestOrNoMemberId: 1, missingOrderId: 1, duplicateOrderId: 1 });
  assert.deepEqual([all.data.buyersInWindow, all.data.matchedCount, all.data.membersWithUnknownAmount], [2, 2, 1]);
  const twice = await runReadTool("preview_member_segment", { since: "2026-11-01", until: "2026-11-30", minOrders: 2 }, up);
  assert.equal(twice.data.matchedCount, 0, "a duplicated order ID is not a second order");
  const amount = await runReadTool("preview_member_segment", { since: "2026-11-01", until: "2026-11-30", minPaidAmount: 5000 }, up);
  assert.deepEqual(amount.data.sampleMemberIds, ["a"], "unknown amount never passes an amount filter and is not 0");
});

test("STEP 07: held coupons take used state from the issue ledger by exact issue_no; mismatches stay UNVERIFIED", async () => {
  const ledger = rows => fakeUp({ "/api/member-director/coupons/123/issues": () => ({ ok: true, issues: rows }) });
  const used = await runReadTool("get_member_coupons", { memberId: "alice" }, ledger([{ issue_no: "9", member_id: "alice", used_coupon: "T", used_date: "2026-12-01" }]));
  assert.deepEqual([used.data.coupons[0].used, used.data.coupons[0].usedDate, used.data.coupons[0].ledger.state], [true, "2026-12-01", "MATCHED"]);
  const other = await runReadTool("get_member_coupons", { memberId: "alice" }, ledger([{ issue_no: "10", member_id: "alice", used_coupon: "F" }]));
  assert.deepEqual([other.data.coupons[0].used, other.data.coupons[0].ledger.state], [null, "NOT_IN_LEDGER"]);
  const leak = await runReadTool("get_member_coupons", { memberId: "alice" }, ledger([{ issue_no: "9", member_id: "bob", used_coupon: "T" }]));
  assert.deepEqual([leak.data.coupons[0].used, leak.data.coupons[0].ledger.state], [null, "UNVERIFIED"]);
  const down = await runReadTool("get_member_coupons", { memberId: "alice" }, fakeUp({ "/api/member-director/coupons/123/issues": () => { throw new ToolError("RATE_LIMITED", "x"); } }));
  assert.equal(down.data.coupons[0].ledger.state, "UNVERIFIED");
  assert.match(down.data.coupons[0].ledger.reason, /RATE_LIMITED/);
});

test("STEP 07-E: order history is split into back-to-back windows of at most 89 days (start included) and order IDs are counted once", async () => {
  const { splitWindows, WINDOW_DAYS } = await import("../scripts/mcp/member-tools.mjs");
  assert.equal(WINDOW_DAYS, 89);
  // Live case 2026-12-03: 2025-12-03..2026-03-03 returned 502; ..2026-03-02 passed.
  assert.deepEqual(splitWindows("2025-12-03", "2026-12-02"), [
    { since: "2025-12-03", until: "2026-03-01" }, { since: "2026-03-02", until: "2026-05-29" },
    { since: "2026-05-30", until: "2026-08-26" }, { since: "2026-08-27", until: "2026-11-23" }, { since: "2026-11-24", until: "2026-12-02" }]);
  assert.deepEqual(splitWindows("2026-12-01", "2026-12-01"), [{ since: "2026-12-01", until: "2026-12-01" }]);
  const DAY = 86_400_000;
  const iso = t => new Date(t).toISOString().slice(0, 10);
  // Same day number 3 months later, clamped to month end (Cafe24's calendar 3-month limit).
  const threeMonthsLater = t => {
    const d = new Date(t);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 4, 0)).getUTCDate();
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 3, Math.min(d.getUTCDate(), last));
  };
  // Every start day 2024-01-01..2027-12-31 (leap years included) and lengths 1..366 days: no gap, no overlap, exact ends.
  for (let since = Date.parse("2024-01-01"); since <= Date.parse("2027-12-31"); since += DAY) {
    for (const length of [1, 88, 89, 90, 178, 179, 365, 366]) {
      const until = since + (length - 1) * DAY;
      const windows = splitWindows(iso(since), iso(until));
      assert.equal(windows[0].since, iso(since));
      assert.equal(windows.at(-1).until, iso(until));
      let covered = 0;
      windows.forEach((w, i) => {
        const a = Date.parse(w.since), b = Date.parse(w.until);
        assert.ok(b >= a && (b - a) / DAY + 1 <= 89, `${w.since}..${w.until}`);
        assert.ok(b < threeMonthsLater(a), `${w.since}..${w.until} reaches 3 calendar months`);
        if (i) assert.equal(a, Date.parse(windows[i - 1].until) + DAY, "gap or overlap");
        covered += (b - a) / DAY + 1;
      });
      assert.equal(covered, length);
    }
  }
  const up = fakeUp();
  const value = await runReadTool("get_member_orders", { memberId: "alice", since: "2025-12-03", until: "2026-12-02" }, up);
  const calls = up.calls.filter(([p]) => p.endsWith("/orders"));
  assert.equal(calls.length, 5);
  assert.ok(calls.every(([, p]) => (Date.parse(p.end_date) - Date.parse(p.start_date)) / DAY + 1 <= 89));
  assert.deepEqual([value.data.orders.length, value.data.paidOrderCount], [1, 1], "the same order from every window counts once");
});
