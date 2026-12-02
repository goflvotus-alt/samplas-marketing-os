// COUPON DIRECTOR STEP 08-A: reproducible install (package-lock.json, npm ci) and the full path of a test coupon
// create and issue: MCP tool input -> preview -> approval -> execute -> write gateway -> the exact Cafe24 request,
// checked against the Cafe24 docs field lists (2026-06-01, read 2026-12-03). Nothing here calls Cafe24.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvalView, claimDispatch, openCouponWriteFlow, recordApproval } from "../scripts/coupon-write-flow.mjs";
import { CREATE_FIELDS, handleCouponWriteRequest } from "../scripts/coupon-write-api.mjs";
import { runReadTool } from "../scripts/mcp/read-tools.mjs";
import { COUPON_WRITE_TOOLS } from "../scripts/mcp/coupon-write-tools.mjs";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");

test("install: package-lock.json pins every package from the npm registry with integrity; Render runs npm ci", () => {
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[""].dependencies, pkg.dependencies, "lock root matches package.json dependencies");
  assert.deepEqual(lock.packages[""].devDependencies, pkg.devDependencies, "lock root matches package.json devDependencies");
  const entries = Object.entries(lock.packages).filter(([path]) => path);
  assert.ok(entries.length > 100);
  for (const [path, meta] of entries) {
    assert.match(String(meta.resolved), /^https:\/\/registry\.npmjs\.org\//, `${path} resolved from the npm registry`);
    assert.match(String(meta.integrity), /^sha(512|1)-/, `${path} has an integrity hash`);
  }
  for (const [name, range] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    const installed = lock.packages[`node_modules/${name}`]?.version;
    assert.ok(installed, `${name} locked`);
    if (/^\d+\.\d+\.\d+$/.test(range)) assert.equal(installed, range, `${name} exact pin`);
  }
  assert.match(read("render.yaml"), /^\s+buildCommand: npm ci$/m);
  assert.doesNotMatch(read(".gitignore"), /^package-lock\.json$/m);
});

// Cafe24 docs 2026-06-01 (POST /coupons, POST /coupons/{no}/issues, PUT /coupons/{no}): documented request fields and
// the documented values of the fields this code sends. Required-field markers are rendered client-side and were not readable.
const DOC_CREATE = { issue_type: ["M", "A", "D", "R"], issue_sub_type: ["J", "D", "A", "P", "O", "F", "Q", "M", "N", "T"], send_sms_for_issue: ["T", "F"],
  send_email_for_issue: ["T", "F"], use_notification_when_login: ["T", "F"], coupon_name: null, benefit_type: ["A", "B", "C", "D", "E", "I", "H", "J", "F"],
  benefit_price: null, benefit_percentage: null, benefit_percentage_max_price: null, benefit_percentage_round_unit: null,
  available_period_type: ["F", "R", "M"], available_begin_datetime: null, available_end_datetime: null, available_day_from_issued: null,
  available_price_type: ["U", "O", "P"], available_order_price_type: ["U", "I"], available_min_price: null, available_scope: ["P", "O"],
  available_product: ["U", "I", "E"], available_product_list: null, available_category: ["U", "I", "E"], available_category_list: null,
  issue_member_group_no: null, issue_limit: ["T", "F"], same_user_reissue: ["T", "F"], issue_max_count: null, available_coupon_count_by_order: null };
const DOC_ISSUE = { issued_member_scope: ["A", "G", "M"], member_id: null, group_no: null, send_sms_for_issue: ["T", "F"], allow_duplication: ["T", "F", "S"],
  single_issue_per_once: ["T", "F"], issue_count_per_once: null };
const DOC_PUT = { status: ["pause", "restart"] };
function documented(request, doc, label) {
  for (const [field, value] of Object.entries(request)) {
    assert.ok(Object.hasOwn(doc, field), `${label}: ${field} is a documented request field`);
    if (doc[field]) assert.ok(doc[field].includes(value), `${label}: ${field}=${value} is a documented value`);
  }
}

test("Cafe24 docs: every field the create gateway accepts is documented for POST /coupons", () => {
  for (const field of CREATE_FIELDS) assert.ok(Object.hasOwn(DOC_CREATE, field), field);
});

// Fake Cafe24 behind the real write gateway: records the exact request the gateway would send.
function harness(t) {
  const dir = mkdtempSync(join(tmpdir(), "coupon-08a-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { now: Date.parse("2026-12-03T01:00:00Z") };
  const cafe24 = { calls: [], coupons: [], issues: {} };
  const credential = "coupon-writer:test-only-credential-0123456789";
  let flow;
  const gateway = async (method, path, body, key) => {
    const req = { method, headers: { authorization: `Basic ${Buffer.from(credential).toString("base64")}`, "x-coupon-action-key": key },
      [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); } };
    const res = { writeHead(st) { this.status = st; }, end(text) { this.body = JSON.parse(text); } };
    await handleCouponWriteRequest(req, res, new URL(path, "http://x"), { credential, otherCredentials: [], enabled: true,
      claim: (k, h) => claimDispatch(flow.db, k, h, clock.now),
      cafe24Write: async (cafe24Method, cafe24Path, cafe24Body) => {
        cafe24.calls.push({ method: cafe24Method, path: cafe24Path, body: cafe24Body });
        if (cafe24Path === "/coupons") {
          const coupon = { coupon_no: "6086921361800009001", deleted: "F", issue_status: "active", ...cafe24Body.request };
          cafe24.coupons.push(coupon);
          return { status: 201, body: { coupon } };
        }
        const no = cafe24Path.split("/")[2];
        (cafe24.issues[`${no}:${cafe24Body.request.member_id}`] ||= []).push({ coupon_no: no, member_id: cafe24Body.request.member_id, issue_no: "6086921361800009101",
          issued_date: new Date(clock.now).toISOString() });
        return { status: 200, body: { issues: { count: 1 } } };
      } });
    return res.body;
  };
  const adapter = {
    async readCoupon(no) { return cafe24.coupons.find(c => c.coupon_no === String(no)) ?? null; },
    async readMember(id) { return { status: "FOUND", row: { member_id: id, use_blacklist: "F", group_no: "2" } }; },
    async readIssues(no, id) { return { complete: true, rows: cafe24.issues[`${no}:${id}`] ?? [] }; },
    async listCoupons() { return { complete: true, rows: cafe24.coupons }; },
    dispatch: item => gateway(item.method, item.path, item.body, item.key)
  };
  flow = openCouponWriteFlow({ path: join(dir, "w.sqlite"), adapter, now: () => clock.now });
  t.after(() => flow.close());
  flow.db.prepare(`INSERT INTO approver_credentials (id, approver, public_key, rp_id, origin, created, invite) VALUES ('cred-kim', 'kim', 'k', 'h', 'https://h', 0, 'i')`).run();
  const approve = actionId => {
    const view = approvalView(flow.db, actionId, { now: clock.now });
    return recordApproval(flow.db, { actionId, requestHash: view.requestHash, formToken: view.formToken, approver: "kim", now: clock.now, via: { method: "passkey", credential: "cred-kim" } });
  };
  const ctx = { subject: "chatgpt-op", scopes: ["coupon:create", "coupon:update", "coupon:issue"], writeFlow: () => flow };
  return { flow, cafe24, approve, ctx, clock };
}

test("test coupon end to end: MCP create (every field) and MCP issue reach Cafe24 as documented requests; verified by re-read", async t => {
  const h = harness(t);
  const spec = { name: "TEST 08A 10%", benefit: { type: "RATE", percent: 10, maxDiscount: 5000, roundUnit: 10 },
    availablePeriod: { type: "FIXED", begin: "2026-12-04T00:00+09:00", end: "2026-12-31T23:59+09:00" }, minPurchase: 30000, scope: "ORDER",
    products: { mode: "INCLUDE", ids: [101, 102] }, categories: { mode: "ALL" }, memberGradeNo: 2, maxIssueCount: 10, allowSameMemberReissue: false, maxUsesPerOrder: 1 };
  const create = await runReadTool("preview_coupon_create", { campaignId: "step08a-test", spec }, {}, h.ctx);
  assert.equal(create.ok, true, JSON.stringify(create));
  assert.equal(create.data.approvable, true, JSON.stringify(create.data.blocked));
  h.approve(create.data.actionId);
  const created = await runReadTool("execute_coupon_action", { actionId: create.data.actionId }, {}, h.ctx);
  assert.equal(created.data.outcome, "VERIFIED", JSON.stringify(created.data));
  assert.equal(h.cafe24.calls.length, 1);
  const post = h.cafe24.calls[0];
  assert.deepEqual([post.method, post.path, post.body.shop_no, Object.keys(post.body).sort()], ["POST", "/coupons", 1, ["request", "shop_no"]]);
  documented(post.body.request, DOC_CREATE, "POST /coupons");
  const r = post.body.request;
  // Documented conditional requirements: F needs begin and end, issue_limit T needs same_user_reissue.
  assert.deepEqual([r.available_period_type, r.available_begin_datetime, r.available_end_datetime], ["F", "2026-12-04T00:00:00+09:00", "2026-12-31T23:59:00+09:00"]);
  assert.deepEqual([r.issue_limit, r.same_user_reissue], ["T", "F"]);
  assert.deepEqual([r.issue_type, r.issue_sub_type, r.send_sms_for_issue, r.send_email_for_issue, r.use_notification_when_login], ["M", "M", "F", "F", "F"]);
  assert.deepEqual([r.benefit_type, r.benefit_percentage, r.benefit_percentage_max_price, r.benefit_percentage_round_unit], ["B", 10, 5000, 10]);
  assert.deepEqual([r.available_price_type, r.available_order_price_type, r.available_min_price], ["O", "U", 30000]);
  assert.deepEqual([r.available_scope, r.available_product, r.available_product_list, r.available_category], ["O", "I", [101, 102], "U"]);
  assert.deepEqual([r.issue_member_group_no, r.issue_max_count, r.available_coupon_count_by_order], [2, 10, 1]);
  const couponNo = created.data.items[0].result.verification.couponNo;

  const issue = await runReadTool("preview_coupon_issue", { campaignId: "step08a-test", couponNo, memberIds: ["goflvotus"] }, {}, h.ctx);
  assert.equal(issue.data.approvable, true, JSON.stringify(issue.data.blocked));
  h.approve(issue.data.actionId);
  const issued = await runReadTool("execute_coupon_action", { actionId: issue.data.actionId }, {}, h.ctx);
  assert.equal(issued.data.outcome, "VERIFIED", JSON.stringify(issued.data));
  const send = h.cafe24.calls[1];
  assert.deepEqual([send.method, send.path], ["POST", `/coupons/${couponNo}/issues`]);
  assert.deepEqual(send.body, { shop_no: 1, request: { issued_member_scope: "M", member_id: "goflvotus", send_sms_for_issue: "F", allow_duplication: "F", single_issue_per_once: "T" } });
  documented(send.body.request, DOC_ISSUE, "POST /coupons/{no}/issues");
  assert.equal(issued.data.items[0].result.verification.issueNo, "6086921361800009101");

  // A second issue to the same member is blocked before any call (ledger + server hold).
  const again = await runReadTool("preview_coupon_issue", { campaignId: "step08a-other", couponNo, memberIds: ["goflvotus"] }, {}, h.ctx);
  assert.equal(again.data.approvable, false);
  assert.equal(h.cafe24.calls.length, 2);
});

test("MCP schemas: issue and status inputs match what the gateway sends; status body is documented for PUT /coupons/{no}", () => {
  const tool = name => COUPON_WRITE_TOOLS.find(x => x.name === name).input;
  assert.deepEqual(Object.keys(tool("preview_coupon_issue").properties).sort(), ["campaignId", "couponNo", "memberIds"]);
  assert.deepEqual(tool("preview_coupon_status").properties.status.enum, ["pause", "restart"]);
  documented({ status: "pause" }, DOC_PUT, "PUT /coupons/{no}");
});
