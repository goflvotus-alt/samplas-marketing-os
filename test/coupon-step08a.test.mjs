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
import { buildCreateRequest } from "../scripts/coupon-write-spec.mjs";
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

// Cafe24 docs 2026-06-01, taken from each page's own OpenAPI schema (the JS chunk behind the page, read 2026-12-03):
// type, enum (from the description), minimum/maximum, required and conditional requirements. STEP 08-A compared only
// field names and missed that available_site is required and that benefit values sit in nested objects (live 422).
const S = (type, extra = {}) => ({ type, ...extra });
const E = (...values) => S("string", { enum: values });
export const DOC_CREATE = {
  required: ["coupon_name", "benefit_type", "issue_type", "available_period_type", "available_site", "available_coupon_count_by_order"],
  properties: {
    coupon_name: S("string", { minLength: 1, maxLength: 50 }), benefit_type: E("A", "B", "C", "D", "E", "I", "H", "J", "F"),
    issue_type: E("M", "A", "D", "R"), issue_sub_type: E("J", "D", "A", "P", "O", "F", "Q", "M", "N", "T"), available_period_type: E("F", "R", "M"),
    available_site: S("array", { items: E("W", "M", "P") }), available_scope: E("P", "O"), available_product: E("U", "I", "E"),
    available_category: E("U", "I", "E"), available_amount_type: E("E", "I"), available_coupon_count_by_order: S("integer", { minimum: 1, maximum: 999 }),
    available_begin_datetime: S("date-time"), available_end_datetime: S("date-time"), available_day_from_issued: S("integer", { minimum: 1, maximum: 999 }),
    issue_limit: E("T", "F"), same_user_reissue: E("T", "F"), issue_reserved: E("T", "F"), issue_reserved_date: S("date-time"), show_product_detail: E("T", "F"), available_product_list: S("array"), available_category_list: S("array"),
    available_price_type: E("U", "O", "P"), available_order_price_type: E("U", "I"), available_min_price: S("number", { minimum: 0.01, maximum: 999999999 }),
    issue_max_count: S("integer", { minimum: 1, maximum: 999 }), issue_max_count_by_user: S("integer", { minimum: 0, maximum: 999 }),
    issue_member_group_no: S("integer", { minimum: 1 }),
    discount_amount: S("object", { properties: { benefit_price: S("number", { minimum: 0.01, maximum: 999999999 }) } }),
    discount_rate: S("object", { properties: { benefit_percentage: S("number", { minimum: 1, maximum: 99 }), benefit_percentage_round_unit: S("number"),
      benefit_percentage_max_price: S("number", { minimum: 0, maximum: 999999999 }) } }),
    use_notification_when_login: E("T", "F"), send_sms_for_issue: E("T", "F"), send_email_for_issue: E("T", "F") },
  conditional: [["available_period_type", "F", ["available_begin_datetime", "available_end_datetime"]], ["available_period_type", "R", ["available_day_from_issued"]],
    ["issue_limit", "T", ["same_user_reissue"]], ["issue_reserved", "T", ["issue_reserved_date"]]]
};
// member_id: schema says array, the page's own example sends a string; the string form is kept (example).
const DOC_ISSUE = { required: ["issued_member_scope"], properties: { issued_member_scope: E("A", "G", "M"), member_id: S("string"), group_no: S("integer", { minimum: 1 }),
  send_sms_for_issue: E("T", "F"), allow_duplication: E("T", "F", "S"), single_issue_per_once: E("T", "F") }, conditional: [["issued_member_scope", "M", ["member_id"]], ["issued_member_scope", "G", ["group_no"]]] };
const DOC_PUT = { required: [], properties: { status: E("pause", "restart") }, conditional: [] };

// Problems a strict Cafe24 would answer 422 for, as Cafe24 words its required-field message.
export function docProblems(request, doc) {
  const out = [];
  const check = (value, rule, path) => {
    if (rule.type === "date-time") { if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/.test(value)) out.push(`${path}: not a date-time`); return; }
    if (rule.type === "array") { if (!Array.isArray(value)) return out.push(`${path}: not an array`); if (rule.items) value.forEach((v, i) => check(v, rule.items, `${path}[${i}]`)); return; }
    if (rule.type === "object") {
      if (!value || typeof value !== "object" || Array.isArray(value)) return out.push(`${path}: not an object`);
      for (const [k, v] of Object.entries(value)) rule.properties[k] ? check(v, rule.properties[k], `${path}.${k}`) : out.push(`${path}.${k}: undocumented`);
      return;
    }
    if (rule.type === "string" && typeof value !== "string") return out.push(`${path}: not a string`);
    if ((rule.type === "integer" && !Number.isInteger(value)) || (rule.type === "number" && typeof value !== "number")) return out.push(`${path}: not a ${rule.type}`);
    if (rule.enum && !rule.enum.includes(value)) out.push(`${path}: ${value} not in ${rule.enum.join("/")}`);
    if (rule.minimum !== undefined && value < rule.minimum) out.push(`${path}: below ${rule.minimum}`);
    if (rule.maximum !== undefined && value > rule.maximum) out.push(`${path}: above ${rule.maximum}`);
    if (rule.maxLength !== undefined && value.length > rule.maxLength) out.push(`${path}: longer than ${rule.maxLength}`);
  };
  const absent = k => request[k] === undefined || request[k] === null || request[k] === "" || (Array.isArray(request[k]) && !request[k].length);
  const label = k => k.split("_").map(w => w[0].toUpperCase() + w.slice(1)).join(" ");
  for (const k of doc.required) if (absent(k)) out.push(`[${label(k)}] is a required field. (parameter.${k})`);
  for (const [field, when, needs] of doc.conditional) if (request[field] === when) for (const k of needs) if (absent(k)) out.push(`[${label(k)}] is a required field. (parameter.${k})`);
  for (const [k, v] of Object.entries(request)) doc.properties[k] ? check(v, doc.properties[k], k) : out.push(`${k}: undocumented request field`);
  return out;
}

test("Cafe24 docs: every create field the gateway accepts is in the documented request schema", () => {
  for (const field of CREATE_FIELDS) assert.ok(Object.hasOwn(DOC_CREATE.properties, field), field);
});

test("STEP 08-E regression: the production 422 request (f446350) fails the documented schema with Cafe24's own message", () => {
  // The request built at f446350 for the failed action (shape only; values illustrative).
  const f446350 = { issue_type: "M", issue_sub_type: "M", send_sms_for_issue: "F", send_email_for_issue: "F", use_notification_when_login: "F",
    coupon_name: "TEST", benefit_type: "A", benefit_price: 1000, available_period_type: "R", available_day_from_issued: 7, available_price_type: "U",
    available_scope: "O", available_product: "U", available_category: "U", issue_limit: "T", same_user_reissue: "F", available_coupon_count_by_order: 1 };
  const problems = docProblems(f446350, DOC_CREATE);
  assert.ok(problems.includes("[Available Site] is a required field. (parameter.available_site)"), problems.join("; "));
  assert.ok(problems.includes("benefit_price: undocumented request field"), "flat benefit_price is not in the request schema (discount_amount.benefit_price is)");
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
          if (cafe24.reject) return cafe24.reject;
          const problems = docProblems(cafe24Body.request, DOC_CREATE);
          if (problems.length) return { status: 422, body: { error: { code: 422, message: problems[0] } } };
          // Stored the way GET /coupons returns it: benefit values flat, available_site "W,M".
          const { discount_amount, discount_rate, available_site, ...rest } = cafe24Body.request;
          const coupon = { coupon_no: String(6086921361800009001n + BigInt(cafe24.coupons.length)), deleted: "F", issue_status: "active",
            ...rest, ...discount_amount, ...discount_rate, available_site: available_site.join(",") };
          cafe24.coupons.push(coupon);
          return { status: 201, body: { coupon } };
        }
        if (cafe24.issueReject) return cafe24.issueReject;
        if (docProblems(cafe24Body.request, DOC_ISSUE).length) return { status: 422, body: { error: { code: 422, message: docProblems(cafe24Body.request, DOC_ISSUE)[0] } } };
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
  const spec = { name: "TEST 08A 10%", benefit: { type: "RATE", percent: 10, maxDiscount: 5000 }, sites: ["WEB", "MOBILE"],
    availablePeriod: { type: "FIXED", begin: "2026-12-04T00:00+09:00", end: "2026-12-31T23:59+09:00" }, minPurchase: 30000, scope: "ORDER",
    products: { mode: "INCLUDE", ids: [101, 102] }, categories: { mode: "ALL" }, memberGradeNo: 2, allowSameMemberReissue: false, maxUsesPerOrder: 1 };
  const create = await runReadTool("preview_coupon_create", { campaignId: "step08a-test", spec }, {}, h.ctx);
  assert.equal(create.ok, true, JSON.stringify(create));
  assert.equal(create.data.approvable, true, JSON.stringify(create.data.blocked));
  h.approve(create.data.actionId);
  const created = await runReadTool("execute_coupon_action", { actionId: create.data.actionId }, {}, h.ctx);
  assert.equal(created.data.outcome, "VERIFIED", JSON.stringify(created.data));
  assert.equal(h.cafe24.calls.length, 1);
  const post = h.cafe24.calls[0];
  assert.deepEqual([post.method, post.path, post.body.shop_no, Object.keys(post.body).sort()], ["POST", "/coupons", 1, ["request", "shop_no"]]);
  assert.deepEqual(docProblems(post.body.request, DOC_CREATE), []);
  const r = post.body.request;
  assert.deepEqual(r.available_site, ["W", "M"]);
  // Documented conditional requirements: F needs begin and end.
  assert.deepEqual([r.available_period_type, r.available_begin_datetime, r.available_end_datetime], ["F", "2026-12-04T00:00:00+09:00", "2026-12-31T23:59:00+09:00"]);
  for (const field of ["issue_limit", "issue_max_count", "same_user_reissue"]) assert.ok(!Object.hasOwn(r, field), field);
  assert.deepEqual([r.issue_type, r.issue_sub_type, r.send_sms_for_issue, r.send_email_for_issue, r.use_notification_when_login], ["M", "M", "F", "F", "F"]);
  assert.deepEqual([r.benefit_type, r.discount_rate, r.discount_amount], ["B", { benefit_percentage: 10, benefit_percentage_round_unit: 0.1, benefit_percentage_max_price: 5000 }, undefined]);
  assert.deepEqual([r.available_price_type, r.available_order_price_type, r.available_min_price], ["O", "U", 30000]);
  assert.deepEqual([r.available_scope, r.available_product, r.available_product_list, r.available_category], ["O", "I", [101, 102], "U"]);
  assert.deepEqual([r.issue_member_group_no, r.available_coupon_count_by_order], [2, 1]);
  const couponNo = created.data.items[0].result.verification.couponNo;

  const issue = await runReadTool("preview_coupon_issue", { campaignId: "step08a-test", couponNo, memberIds: ["goflvotus"] }, {}, h.ctx);
  assert.equal(issue.data.approvable, true, JSON.stringify(issue.data.blocked));
  h.approve(issue.data.actionId);
  const issued = await runReadTool("execute_coupon_action", { actionId: issue.data.actionId }, {}, h.ctx);
  assert.equal(issued.data.outcome, "VERIFIED", JSON.stringify(issued.data));
  const send = h.cafe24.calls[1];
  assert.deepEqual([send.method, send.path], ["POST", `/coupons/${couponNo}/issues`]);
  assert.deepEqual(send.body, { shop_no: 1, request: { issued_member_scope: "M", member_id: "goflvotus", send_sms_for_issue: "F", allow_duplication: "F", single_issue_per_once: "T" } });
  assert.deepEqual(docProblems(send.body.request, DOC_ISSUE), []);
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
  assert.deepEqual(docProblems({ status: "pause" }, DOC_PUT), []);
});

// ---- STEP 08-E: the live 422 ([Available Site] is a required field) and everything the docs schema requires ----

test("STEP 08-E: every create spec the MCP schema allows builds a request that passes the documented POST /coupons schema", () => {
  const now = Date.parse("2026-12-03T01:00:00Z");
  const base = { name: "TEST 08E", sites: ["WEB"], availablePeriod: { type: "DAYS_FROM_ISSUE", days: 7 }, benefit: { type: "AMOUNT", amount: 1000 } };
  const variants = [base,
    { ...base, benefit: { type: "RATE", percent: 10 } }, { ...base, benefit: { type: "RATE", percent: 90, maxDiscount: 10_000_000 } },
    { ...base, availablePeriod: { type: "FIXED", begin: "2026-12-04T00:00+09:00", end: "2026-12-31T23:59:59+09:00" } },
    { ...base, sites: ["WEB", "MOBILE", "APP"], maxUsesPerOrder: 10, allowSameMemberReissue: false },
    { ...base, sites: ["APP"], minPurchase: 30000, scope: "PRODUCT", products: { mode: "INCLUDE", ids: [1, 2] }, categories: { mode: "EXCLUDE", ids: [3] }, memberGradeNo: 2 },
    { ...base, products: { mode: "EXCLUDE", ids: [9] }, categories: { mode: "INCLUDE", ids: [4, 5] }, availablePeriod: { type: "DAYS_FROM_ISSUE", days: 365 } },
    // STEP 10: GARAGE SALE receipt coupon (available_amount_type I) and the explicit default E.
    { ...base, benefit: { type: "RATE", percent: 10 }, sites: ["WEB", "MOBILE"], availablePeriod: { type: "DAYS_FROM_ISSUE", days: 90 }, amountBasis: "AFTER_DISCOUNT" },
    { ...base, amountBasis: "BEFORE_DISCOUNT" }];
  for (const spec of variants) {
    const { request } = buildCreateRequest(spec, { now });
    assert.deepEqual(docProblems(request, DOC_CREATE), [], JSON.stringify(spec));
  }
  // The MCP schema cannot express a spec outside these bounds.
  const schema = COUPON_WRITE_TOOLS.find(x => x.name === "preview_coupon_create").input.properties.spec;
  assert.deepEqual(schema.required, ["name", "benefit", "availablePeriod", "sites"]);
  assert.deepEqual(schema.properties.sites.items.enum, ["WEB", "MOBILE", "APP"]);
  assert.equal(schema.properties.benefit.properties.roundUnit, undefined, "round unit has no documented values; not offered");
});

test("STEP 08-E: the gateway refuses a create without the documented required fields or with flat benefit fields; Cafe24 is never called", async () => {
  const credential = "coupon-writer:test-only-credential-0123456789";
  const ok = buildCreateRequest({ name: "TEST 08E", sites: ["WEB", "MOBILE"], availablePeriod: { type: "DAYS_FROM_ISSUE", days: 7 },
    benefit: { type: "AMOUNT", amount: 1000 } }, { now: Date.parse("2026-12-03T01:00:00Z") }).request;
  const { available_site, ...noSite } = ok;
  const { discount_amount, ...noAmount } = ok;
  const bad = [noSite, { ...ok, available_site: [] }, { ...ok, available_site: ["X"] }, { ...noAmount, benefit_price: 1000 },
    { ...ok, discount_rate: { benefit_percentage: 10 } }, { ...ok, available_coupon_count_by_order: undefined },
    { ...ok, available_period_type: "F", available_day_from_issued: undefined }, { ...ok, same_user_reissue: "F" }, { ...ok, issue_limit: "T" }, { ...ok, issue_max_count: 1 },
    { ...ok, issue_type: "A", issue_sub_type: "J" }, { ...ok, issue_type: "D" }];
  for (const request of bad) {
    let claimed = 0, sent = 0;
    const body = { request: JSON.parse(JSON.stringify(request)) };
    const req = { method: "POST", headers: { authorization: `Basic ${Buffer.from(credential).toString("base64")}`, "x-coupon-action-key": "k" },
      [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); } };
    const res = { writeHead(st) { this.status = st; }, end(text) { this.body = JSON.parse(text); } };
    await handleCouponWriteRequest(req, res, new URL("/api/coupon-writer/coupons", "http://x"), { credential, otherCredentials: [], enabled: true,
      claim: () => { claimed += 1; return true; }, cafe24Write: async () => { sent += 1; return { status: 201, body: {} }; } });
    assert.deepEqual([res.status, claimed, sent], [400, 0, 0], JSON.stringify(Object.keys(request)));
  }
});

test("STEP 08-E: a Cafe24 422 on create is failed and held, never resent; a corrected request can be approved; release after 24 h", async t => {
  const h = harness(t);
  h.cafe24.reject = { status: 422, body: { error: { code: 422, message: "[Available Site] is a required field. (parameter.available_site)" } } };
  const spec = { name: "TEST 08E 1000", benefit: { type: "AMOUNT", amount: 1000 }, sites: ["WEB", "MOBILE"],
    availablePeriod: { type: "DAYS_FROM_ISSUE", days: 7 } };
  const first = await h.flow.preview("create", { campaignId: "test-08e", spec }, h.ctx);
  h.approve(first.actionId);
  const report = await h.flow.execute(first.actionId, h.ctx);
  assert.deepEqual([report.items[0].status, report.items[0].result.outcome, report.items[0].result.httpStatus], ["failed", "rejected", 422]);
  assert.match(report.items[0].result.error, /\[Available Site\] is a required field/);
  assert.equal(h.cafe24.calls.length, 1);
  // Same request: never resent, under any campaign.
  assert.match((await h.flow.preview("create", { campaignId: "test-08e-retry", spec }, h.ctx)).blocked.join(), /never resent/);
  await assert.rejects(h.flow.execute(first.actionId, h.ctx));
  assert.equal(h.cafe24.calls.length, 1);
  // A corrected request is a different request: it previews and can be approved (the old record stays as it is).
  delete h.cafe24.reject;
  const fixed = await h.flow.preview("create", { campaignId: "test-08e", spec: { ...spec, sites: ["WEB", "MOBILE", "APP"] } }, h.ctx);
  assert.equal(fixed.approvable, true, JSON.stringify(fixed.blocked));
  // Release of the failed record: refused before 24 h, offered after 24 h when no coupon of that name exists.
  assert.match((await h.flow.preview("release", { campaignId: "test-08e", actionId: first.actionId }, h.ctx)).blocked.join(), /less than 24 hours/);
  h.clock.now += 24 * 3_600_000 + 60_000;
  const release = await h.flow.preview("release", { campaignId: "test-08e", actionId: first.actionId }, h.ctx);
  assert.equal(release.approvable, true, JSON.stringify(release.blocked));
  assert.equal(release.terms.keys.length, 1);
  assert.match(release.terms.keys[0], /^create:/);
  assert.equal(h.cafe24.calls.length, 1, "nothing sent by preview or release checks");
});

test("STEP 08-E: coupons created under a test- campaign are marked TEST in the coupon inventory and performance tools", async t => {
  const h = harness(t);
  const make = async (campaignId, name) => {
    const p = await h.flow.preview("create", { campaignId, spec: { name, benefit: { type: "AMOUNT", amount: 1000 }, sites: ["WEB"],
      availablePeriod: { type: "DAYS_FROM_ISSUE", days: 7 } } }, h.ctx);
    h.approve(p.actionId);
    return (await h.flow.execute(p.actionId, h.ctx)).items[0].result.verification.couponNo;
  };
  const testNo = await make("test-08e", "TEST 08E A");
  const realNo = await make("winter-2026", "WINTER A");
  const up = { getCouponJson: async path => path.endsWith("/issues") ? { ok: true, issues: [] } : { ok: true, coupons: h.cafe24.coupons } };
  const list = await runReadTool("list_coupon_campaigns", {}, up, { ...h.ctx, scopes: ["coupon:read"] });
  const byNo = Object.fromEntries(list.data.coupons.map(c => [c.couponNo, c.classification]));
  assert.deepEqual([byNo[testNo], byNo[realNo]], ["TEST", "UNCLASSIFIED"]);
  const perf = await runReadTool("get_coupon_performance", { couponNo: testNo }, up, { ...h.ctx, scopes: ["coupon:read"] });
  assert.equal(perf.data.testCoupon, true);
  const none = await runReadTool("list_coupon_campaigns", {}, up, { scopes: ["coupon:read"] });
  assert.ok(none.data.coupons.every(c => c.classification !== "TEST"), "no write store: nothing is guessed as TEST");
});

// ---- STEP 08-E review fixes ----

const liveCoupon = extra => ({ coupon_no: "6086921361800001302", coupon_name: "VIP 10%", issue_type: "M", issue_sub_type: "M", issue_status: "active", deleted: "F",
  benefit_type: "B", benefit_percentage: "10", available_period_type: "R", available_day_from_issued: "30", available_site: "W,M", issue_member_group_no: null, ...extra });

test("STEP 08-E review: list_coupon_campaigns returns raw available_site and its channels; null when Cafe24 does not send it", async () => {
  const rows = [liveCoupon(), liveCoupon({ coupon_no: "2", available_site: "W,M,P" }), liveCoupon({ coupon_no: "3", available_site: undefined }),
    liveCoupon({ coupon_no: "4", available_site: "" }), liveCoupon({ coupon_no: "5", available_site: "W,X" })];
  const up = { getCouponJson: async () => ({ ok: true, coupons: rows.map(r => JSON.parse(JSON.stringify(r))) }) };
  const out = await runReadTool("list_coupon_campaigns", {}, up, { scopes: ["coupon:read"] });
  assert.deepEqual(out.data.coupons.map(c => [c.availableSite, c.availableChannels]),
    [["W,M", ["WEB", "MOBILE"]], ["W,M,P", ["WEB", "MOBILE", "APP"]], [null, null], [null, null], ["W,X", null]]);
});

test("STEP 08-E review: usable channels changed after approval block the issue; nothing is sent", async t => {
  for (const after of ["W,M,P", "W", undefined]) {
    const h = harness(t);
    h.cafe24.coupons.push(liveCoupon());
    const p = await runReadTool("preview_coupon_issue", { campaignId: "test-08e", couponNo: "6086921361800001302", memberIds: ["goflvotus"] }, {}, h.ctx);
    assert.equal(p.data.approvable, true, JSON.stringify(p.data.blocked));
    h.approve(p.data.actionId);
    if (after === undefined) delete h.cafe24.coupons[0].available_site; else h.cafe24.coupons[0].available_site = after;
    await assert.rejects(h.flow.execute(p.data.actionId, h.ctx), e => /changed after approval/.test(e.message), String(after));
    assert.equal(h.cafe24.calls.length, 0, String(after));
  }
});

// member_id: the issue page's schema says array of string, its own request example sends a string, and every other
// coupon page (GET issues, its examples) uses a string. Checkable before a live call: the gateway sends exactly one
// member as the documented example does, a 422 for the form is a definite refusal (failed, held, never resent), and
// success is only what the member's ledger re-read shows. The form Cafe24 accepts is UNVERIFIED until the first live issue.
test("STEP 08-E review: issue member_id follows the docs example (one string); a 422 on it is held and never resent", async t => {
  const h = harness(t);
  h.cafe24.coupons.push(liveCoupon());
  const issue = async campaignId => {
    const p = await runReadTool("preview_coupon_issue", { campaignId, couponNo: "6086921361800001302", memberIds: ["goflvotus"] }, {}, h.ctx);
    return p.data;
  };
  const first = await issue("test-08e");
  h.approve(first.actionId);
  // Cafe24 refuses the string form (one possible live outcome): definite, nothing issued.
  h.cafe24.issueReject = { status: 422, body: { error: { code: 422, message: "[Member Id] is invalid. (parameter.member_id)" } } };
  const report = await h.flow.execute(first.actionId, h.ctx);
  assert.equal(h.cafe24.calls.length, 1);
  assert.deepEqual(h.cafe24.calls[0].body.request.member_id, "goflvotus", "a single string, as in the docs example");
  assert.deepEqual([report.items[0].status, report.items[0].result.httpStatus], ["failed", 422]);
  const again = await issue("test-08e-retry");
  assert.equal(again.approvable, false);
  assert.match(again.blocked.join(), /server record exists \(failed\)/);
  assert.equal(h.cafe24.calls.length, 1, "never resent");
});
