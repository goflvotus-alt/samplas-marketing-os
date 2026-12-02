// STEP 07 / 07-B coupon writes: local mock tests only. No Cafe24 call, no SMS. Mock success is not a live issue.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { approvalView, claimDispatch, openCouponWriteFlow, openStore, payloadHash, recordApproval } from "../scripts/coupon-write-flow.mjs";
import { CREATE_FIELDS, handleCouponWriteRequest } from "../scripts/coupon-write-api.mjs";
import { createHash } from "node:crypto";
import { couponApprover, handleCouponApprovalRequest, parseApprovers } from "../scripts/coupon-approval-page.mjs";
import { ADMIN_RESULT_NO_ISSUE } from "../scripts/coupon-write-flow.mjs";
import { couponWriteApiVersion } from "../scripts/coupon-write-api.mjs";
import { buildCreateRequest, diffFields } from "../scripts/coupon-write-spec.mjs";
import { COUPON_WRITE_TOOLS } from "../scripts/mcp/coupon-write-tools.mjs";
import { READ_TOOLS, runReadTool } from "../scripts/mcp/read-tools.mjs";
import { handleRpcMessage, toolDescriptors, visibleToolsForScopes } from "../scripts/mcp/mcp-route.mjs";

const COUPON = "6086921361800001302";
const ALL = { subject: "op", scopes: ["coupon:create", "coupon:update", "coupon:issue"] };
const NOW = Date.parse("2026-12-03T01:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const sha256 = v => createHash("sha256").update(v).digest("hex");
const kst = t => new Date(t + 9 * HOUR).toISOString().slice(0, 16);
const activeCoupon = (extra = {}) => ({ coupon_no: COUPON, coupon_name: "VIP 10%", issue_type: "M", issue_sub_type: "M", issue_status: "active",
  deleted: "F", benefit_type: "B", benefit_percentage: "10", available_period_type: "R", available_day_from_issued: "30", ...extra });
const issueKey = `${COUPON}:goflvotus`;

// Fake Cafe24 behind the adapter: coupons, members, the issue ledger, and what a write does to them.
function fakeCafe24({ coupon = activeCoupon(), members = { goflvotus: { member_id: "goflvotus", use_blacklist: "F" } }, ledger = {}, others = [], onDispatch } = {}) {
  const state = { coupon: { ...coupon }, ledger: structuredClone(ledger), dispatched: [], created: [], others: [...others], listFails: false, nextNo: 777 };
  const all = () => [state.coupon, ...state.others, ...state.created].filter(Boolean);
  const adapter = {
    async readCoupon(no) { return all().find(c => String(c.coupon_no) === String(no)) ?? null; },
    async readMember(id) { return members[id] ? { status: "FOUND", row: members[id] } : { status: "NOT_FOUND", row: null }; },
    async readIssues(no, id) {
      if (state.ledgerFails) return { complete: false, rows: [] };
      return { complete: true, rows: (state.ledger[`${no}:${id}`] || []).map(issue_no => ({ issue_no, member_id: id, coupon_no: no })) };
    },
    async listCoupons() { return state.listFails ? { complete: false, rows: [] } : { complete: true, rows: all() }; },
    async dispatch(item) {
      state.dispatched.push(item);
      const outcome = onDispatch ? await onDispatch(item, state) : null;
      if (outcome) return outcome;
      if (item.path.endsWith("/issues")) {
        (state.ledger[`${item.path.split("/")[4]}:${item.body.member_id}`] ||= []).push(String(9000 + state.dispatched.length));
        return { outcome: "submitted", httpStatus: 200, count: 1 };
      }
      if (item.method === "PUT") { state.coupon.issue_status = item.body.status === "pause" ? "stopped" : "active"; return { outcome: "submitted", httpStatus: 200 }; }
      const couponNo = String(state.nextNo++);
      state.created.push({ coupon_no: couponNo, ...item.body.request });
      return { outcome: "submitted", httpStatus: 201, couponNo };
    }
  };
  return { adapter, state };
}

function setup(t, options = {}, flowOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "coupon-write-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = fakeCafe24(options);
  const clock = { now: NOW };
  const flow = openCouponWriteFlow({ path: join(dir, "w.sqlite"), adapter: fake.adapter, now: () => clock.now, ...flowOptions });
  t.after(() => flow.close());
  return { flow, fake, path: join(dir, "w.sqlite"), clock, tick: ms => { clock.now += ms; } };
}
const issueInput = (extra = {}) => ({ campaignId: "first-test", couponNo: COUPON, memberIds: ["goflvotus"], ...extra });
// What the operator approval page does: GET (form token) then POST with the shown request hash.
function operatorApproves(s, actionId, approver = "samplas-operator", evidence) {
  const view = approvalView(s.flow.db, actionId, { now: s.clock.now });
  return recordApproval(s.flow.db, { actionId, requestHash: view.requestHash, formToken: view.formToken, approver, evidence, now: s.clock.now });
}
const adminEvidence = (s, extra = {}) => ({ adminCheckedAt: kst(s.clock.now - MIN), adminResult: ADMIN_RESULT_NO_ISSUE, adminReference: "admin-issue-history-2026-12-04.png", confirm: "yes", ...extra });
async function approved(s, kind = "issue", input = issueInput(), ctx = ALL) {
  const p = await s.flow.preview(kind, input, ctx);
  assert.equal(p.approvable, true, JSON.stringify(p.blocked));
  operatorApproves(s, p.actionId);
  return p.actionId;
}

test("issue: preview -> operator approval -> execute -> verify issues one coupon to one internal member, verified by ledger re-read", async t => {
  const s = setup(t);
  const id = await approved(s);
  const report = await s.flow.execute(id, ALL);
  assert.deepEqual([report.outcome, report.items[0].status, report.items[0].result.verification.issueNo, report.approver], ["VERIFIED", "verified", "9001", "samplas-operator"]);
  assert.deepEqual(s.fake.state.dispatched.map(d => d.body), [{ member_id: "goflvotus" }]);
  assert.deepEqual(s.flow.auditLog(id).map(e => e.event).slice(0, 5), ["previewed", "approved", "consumed", "reserved", "dispatch_submitted"]);
  assert.equal(s.flow.auditLog(id)[1].actor, "operator:samplas-operator");
});

test("approval fixes kind, coupon, members, count, benefit, period, request hash; preview gives the AI no approval secret", async t => {
  const s = setup(t);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  assert.equal(p.confirmationCode, undefined);
  assert.match(p.approvalPath, /\/api\/coupon-approvals\/[0-9a-f-]{36}$/);
  assert.deepEqual([p.terms.kind, p.terms.couponNo, p.terms.memberIds, p.terms.issueCount, p.terms.coupon.benefit.percent, p.terms.issueSms], ["issue", COUPON, ["goflvotus"], 1, "10", false]);
  assert.match(p.terms.requestHash, /^[0-9a-f]{64}$/);
  await assert.rejects(s.flow.execute(p.actionId, ALL), e => e.code === "NOT_APPROVED", "the AI cannot skip the operator");
  const view = approvalView(s.flow.db, p.actionId, { now: s.clock.now });
  assert.throws(() => recordApproval(s.flow.db, { actionId: p.actionId, requestHash: view.requestHash, formToken: "guess", approver: "x", now: s.clock.now }), e => e.code === "ACCESS_DENIED");
  assert.throws(() => recordApproval(s.flow.db, { actionId: p.actionId, requestHash: "0".repeat(64), formToken: view.formToken, approver: "x", now: s.clock.now }), e => e.code === "CONFLICT");
  operatorApproves(s, p.actionId);
  assert.throws(() => recordApproval(s.flow.db, { actionId: p.actionId, requestHash: view.requestHash, formToken: view.formToken, approver: "x", now: s.clock.now }),
    e => e.code === "CONFLICT", "form token and approval are one use");
  assert.equal(s.fake.state.dispatched.length, 0);
});

test("approval page: personal approver only; loopback, shared operator, automation, gateway and MCP credentials refused", async t => {
  const s = setup(t);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  const operatorShared = "samplas-operator:operator-password-shared";
  const automation = "ig-registration:automation-password-1234";
  // kim's entry is fine; "robot" reuses the automation password and is dropped.
  const approvers = parseApprovers(`kim:${sha256("kim-personal-password-2026")} robot:${sha256("automation-password-1234")} bad-entry`, [operatorShared, automation]);
  assert.deepEqual([...approvers.keys()], ["kim"]);
  const call = async ({ auth, bearer, method = "GET", form = "", origin = "https://samplas.example", site, remote = "10.0.0.7" } = {}) => {
    const headers = { host: "samplas.example", ...(auth ? { authorization: `Basic ${Buffer.from(auth).toString("base64")}` } : {}),
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(origin ? { origin } : {}), ...(site ? { "sec-fetch-site": site } : {}) };
    const req = { method, headers, socket: { remoteAddress: remote }, [Symbol.asyncIterator]: async function* () { yield Buffer.from(form); } };
    const res = { writeHead(st, h) { this.status = st; this.headers = h; }, end(text) { this.body = text; } };
    await handleCouponApprovalRequest(req, res, new URL(`/api/coupon-approvals/${p.actionId}`, "https://samplas.example"),
      { approvers, store: () => s.flow.db, now: () => s.clock.now });
    return res;
  };
  const kim = "kim:kim-personal-password-2026";
  const anon = await call();
  assert.deepEqual([anon.status, /Basic/.test(anon.headers["WWW-Authenticate"])], [401, true]);
  for (const auth of [operatorShared, automation, "robot:automation-password-1234", "coupon-writer:0123456789abcdef-strong", "kim:wrong-password"]) {
    assert.equal((await call({ auth })).status, 401, auth.split(":")[0]);
  }
  assert.equal((await call({ bearer: "eyJhbGciOiJSUzI1NiJ9.mcp-token.sig" })).status, 401, "MCP OAuth bearer never approves");
  for (const remote of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) assert.equal((await call({ auth: kim, remote })).status, 401, `loopback ${remote}`);
  assert.equal(parseApprovers("", []).size, 0, "unset COUPON_APPROVERS: nobody can approve");
  const page = await call({ auth: kim });
  assert.equal(page.status, 200);
  for (const label of ["쿠폰 이름", "VIP 10%", "정률 10%", "최대 할인금액", "최소 구매금액", "적용 상품", "적용 카테고리", "회원등급 제한",
    "발급일부터 30일", "회원별 발급 제한", "주문당 사용 제한", "SMS 발송", "이메일 발송", "로그인 알림", "goflvotus", "1건"]) assert.ok(page.body.includes(label), label);
  assert.match(page.body, new RegExp(p.terms.requestHash));
  assert.match(page.headers["Content-Security-Policy"], /frame-ancestors 'none'/);
  const token = /name="formToken" value="([^"]+)"/.exec(page.body)[1];
  const form = `requestHash=${p.terms.requestHash}&formToken=${encodeURIComponent(token)}`;
  assert.equal((await call({ auth: kim, method: "POST", form, origin: "https://evil.example" })).status, 403);
  assert.equal((await call({ auth: kim, method: "POST", form, site: "cross-site" })).status, 403);
  assert.equal((await call({ auth: kim, method: "POST", form, origin: null })).status, 403);
  assert.equal((await call({ auth: kim, method: "POST", form, remote: "127.0.0.1" })).status, 401);
  const ok = await call({ auth: kim, method: "POST", form });
  assert.deepEqual([ok.status, /kim 승인/.test(ok.body)], [200, true]);
  assert.equal((await call({ auth: kim, method: "POST", form })).status, 409, "reused form");
  const report = await s.flow.execute(p.actionId, ALL);
  assert.deepEqual([report.outcome, report.approver], ["VERIFIED", "kim"]);
  assert.equal(couponApprover({ socket: {}, headers: { authorization: "Basic " + Buffer.from(kim).toString("base64") } }, approvers), "kim");
});

test("requester mismatch, scope per kind, preview and approval expiry", async t => {
  const s = setup(t);
  const id = await approved(s);
  await assert.rejects(s.flow.execute(id, { ...ALL, subject: "someone-else" }), e => e.code === "ACCESS_DENIED");
  await assert.rejects(s.flow.execute(id, { subject: "op", scopes: ["coupon:create"] }), e => e.code === "ACCESS_DENIED");
  await assert.rejects(s.flow.preview("issue", issueInput(), { subject: "r", scopes: ["coupon:read", "member:read"] }), e => e.code === "ACCESS_DENIED");
  s.tick(11 * MIN);
  await assert.rejects(s.flow.execute(id, ALL), e => e.code === "EXPIRED");
  const late = await s.flow.preview("issue", issueInput({ campaignId: "late-one" }), ALL);
  s.tick(11 * MIN);
  assert.equal(approvalView(s.flow.db, late.actionId, { now: s.clock.now }).formToken, null, "an expired preview shows no approve form");
  assert.equal(s.fake.state.dispatched.length, 0);
});

test("issue preview blocks: unknown member, blacklisted, stopped/unknown coupon, non-target coupon, existing ledger issue, unreadable ledger", async t => {
  const cases = [
    [{ members: {} }, /member not found or withdrawn/],
    [{ members: { goflvotus: { member_id: "goflvotus", use_blacklist: "T" } } }, /blacklisted/],
    [{ coupon: activeCoupon({ issue_status: "stopped" }) }, /STOPPED, not ACTIVE/],
    [{ coupon: activeCoupon({ issue_status: "paused" }) }, /UNVERIFIED, not ACTIVE/],
    [{ coupon: activeCoupon({ issue_type: "A" }) }, /only M/],
    [{ ledger: { [issueKey]: ["555"] } }, /already issued \(issue_no 555\)/]
  ];
  for (const [options, reason] of cases) {
    const s = setup(t, options);
    const p = await s.flow.preview("issue", issueInput(), ALL);
    assert.deepEqual([p.approvable, p.approvalPath], [false, null]);
    assert.match(p.blocked.join(" | "), reason);
    assert.equal(approvalView(s.flow.db, p.actionId).formToken, null, "a blocked preview cannot be approved");
  }
  const s = setup(t);
  s.fake.state.ledgerFails = true;
  assert.match((await s.flow.preview("issue", issueInput(), ALL)).blocked.join(), /ledger read incomplete/);
  for (const bad of [issueInput({ campaignId: "x" }), issueInput({ couponNo: "12a" }), issueInput({ memberIds: [] }),
    issueInput({ memberIds: ["a,b"] }), issueInput({ memberIds: ["goflvotus", "other1"] })]) {
    await assert.rejects(s.flow.preview("issue", bad, ALL), e => e.code === "VALIDATION_FAILED");
  }
});

test("conditions changed after approval, or an issue appeared in the ledger: refused, nothing sent", async t => {
  const a = setup(t);
  const first = await approved(a);
  a.fake.state.coupon.benefit_percentage = "20";
  await assert.rejects(a.flow.execute(first, ALL), e => /changed after approval/.test(e.message));
  const b = setup(t);
  const second = await approved(b);
  b.fake.state.ledger[issueKey] = ["4242"];
  await assert.rejects(b.flow.execute(second, ALL), e => /already issued/.test(e.message));
  for (const s of [a, b]) assert.equal(s.fake.state.dispatched.length, 0);
});

test("a new campaignId never bypasses an uncertain, failed or mismatched issue for the same coupon and member", async t => {
  for (const onDispatch of [async () => ({ outcome: "uncertain" }), async () => ({ outcome: "rejected", httpStatus: 429 }),
    async () => ({ outcome: "rejected", httpStatus: 400 }), async () => ({ outcome: "submitted", httpStatus: 200 })]) {
    const s = setup(t, { onDispatch });
    const report = await s.flow.execute(await approved(s), ALL);
    assert.notEqual(report.outcome, "VERIFIED");
    const p = await s.flow.preview("issue", issueInput({ campaignId: "other-campaign" }), ALL);
    assert.equal(p.approvable, false);
    assert.match(p.blocked.join(), /server record exists \((uncertain|failed|mismatch)\)/);
    assert.equal(s.fake.state.dispatched.length, 1, "never resent");
  }
});

test("concurrent: two campaigns approved for the same coupon and member, executed in parallel, send once", async t => {
  const s = setup(t);
  const a = await approved(s, "issue", issueInput({ campaignId: "campaign-a" }));
  const b = await approved(s, "issue", issueInput({ campaignId: "campaign-b" }));
  const both = await Promise.allSettled([s.flow.execute(a, ALL), s.flow.execute(b, ALL)]);
  assert.equal(both.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(s.fake.state.dispatched.length, 1);
  const same = await Promise.allSettled([s.flow.execute(a, ALL), s.flow.execute(a, ALL)]);
  assert.ok(same.every(r => r.status === "rejected"), "consumed approvals refuse");
});

test("uncertain: no resend; time alone never releases; verify resolves it from the ledger", async t => {
  const s = setup(t, { onDispatch: async () => ({ outcome: "uncertain", httpStatus: null }) });
  const id = await approved(s);
  assert.equal((await s.flow.execute(id, ALL)).items[0].status, "uncertain");
  s.tick(2 * HOUR);
  assert.match((await s.flow.preview("release", { campaignId: "recover-1", actionId: id }, ALL)).blocked.join(), /less than 24 hours/, "ledger may still lag");
  s.tick(23 * HOUR);
  const rel = await s.flow.preview("release", { campaignId: "recover-1", actionId: id }, ALL);
  assert.equal(rel.approvable, true, JSON.stringify(rel.blocked));
  await assert.rejects(s.flow.execute(rel.actionId, ALL), e => e.code === "NOT_APPROVED", "24 hours plus an empty ledger is not enough");
  assert.throws(() => operatorApproves(s, rel.actionId, "kim"), e => e.code === "EVIDENCE_REQUIRED", "no admin evidence");
  for (const bad of [{ adminResult: "FOUND" }, { adminReference: "x" }, { confirm: undefined }, { adminCheckedAt: kst(NOW) }, { adminCheckedAt: kst(s.clock.now + HOUR) }]) {
    assert.throws(() => operatorApproves(s, rel.actionId, "kim", adminEvidence(s, bad)), e => e.code === "EVIDENCE_REQUIRED", JSON.stringify(bad));
  }
  operatorApproves(s, rel.actionId, "kim", adminEvidence(s));
  s.fake.state.ledger[issueKey] = ["8888"];
  await assert.rejects(s.flow.execute(rel.actionId, ALL), e => /ledger shows issue_no 8888/.test(e.message), "a late ledger issue blocks the release");
  const again = await s.flow.verify(id, ALL);
  assert.deepEqual([again.outcome, again.items[0].result.verification.issueNo], ["VERIFIED", "8888"]);
  assert.equal(s.fake.state.dispatched.length, 1, "verify and release never send");
});

test("release with an empty ledger, 24 hours and recorded admin evidence frees the hold; evidence survives a restart", async t => {
  const s = setup(t, { onDispatch: async () => ({ outcome: "rejected", httpStatus: 503 }) });
  const id = await approved(s);
  assert.equal((await s.flow.execute(id, ALL)).outcome, "FAILED");
  s.tick(25 * HOUR);
  const rel = await s.flow.preview("release", { campaignId: "recover-2", actionId: id }, ALL);
  operatorApproves(s, rel.actionId, "kim", adminEvidence(s));
  s.flow.close();
  const reopened = openCouponWriteFlow({ path: s.path, adapter: s.fake.adapter, now: () => s.clock.now });
  t.after(() => reopened.close());
  const view = approvalView(reopened.db, rel.actionId, { now: s.clock.now });
  assert.deepEqual([view.state, view.approver, view.evidence.adminResult, view.evidence.adminReference], ["approved", "kim", ADMIN_RESULT_NO_ISSUE, "admin-issue-history-2026-12-04.png"]);
  assert.match((await reopened.preview("issue", issueInput({ campaignId: "too-early" }), ALL)).blocked.join(), /server record exists \(failed\)/, "hold kept until the release executes");
  assert.deepEqual((await reopened.execute(rel.actionId, ALL)).released, [`issue:${issueKey}`]);
  const released = reopened.auditLog(rel.actionId).find(e => e.event === "released");
  assert.deepEqual([released.detail.approver, released.detail.evidence.adminResult], ["kim", ADMIN_RESULT_NO_ISSUE]);
  const next = await reopened.preview("issue", issueInput({ campaignId: "second-try" }), ALL);
  assert.equal(next.approvable, true, JSON.stringify(next.blocked));
});

test("ledger mismatches: success response without a ledger row; two ledger rows", async t => {
  const a = setup(t, { onDispatch: async () => ({ outcome: "submitted", httpStatus: 200 }) });
  const ra = await a.flow.execute(await approved(a), ALL);
  assert.deepEqual([ra.outcome, ra.items[0].status], ["UNVERIFIED", "mismatch"]);
  const b = setup(t, { onDispatch: async (item, state) => { state.ledger[issueKey] = ["1", "2"]; return { outcome: "submitted", httpStatus: 200 }; } });
  assert.equal((await b.flow.execute(await approved(b), ALL)).items[0].status, "mismatch");
});

test("Cafe24 401/403/429 are failed, never retried, and keep the hold", async t => {
  for (const httpStatus of [401, 403, 429]) {
    const s = setup(t, { onDispatch: async () => ({ outcome: "rejected", httpStatus }) });
    const report = await s.flow.execute(await approved(s), ALL);
    assert.deepEqual([report.outcome, report.items[0].status, report.items[0].result.httpStatus], ["FAILED", "failed", httpStatus]);
    assert.equal(s.fake.state.dispatched.length, 1);
    assert.match((await s.flow.preview("issue", issueInput(), ALL)).blocked.join(), /server record exists \(failed\)/);
  }
});

test("partial: with several members, an uncertain write stops the rest and they are reported as not sent", async t => {
  const members = Object.fromEntries(["mem01", "mem02", "mem03"].map(id => [id, { member_id: id, use_blacklist: "F" }]));
  const s = setup(t, { members, onDispatch: async item => item.body.member_id === "mem02" ? { outcome: "uncertain" } : null }, { maxMembers: 3 });
  const report = await s.flow.execute(await approved(s, "issue", issueInput({ memberIds: ["mem01", "mem02", "mem03"] })), ALL);
  assert.deepEqual(report.items.map(i => i.status), ["verified", "uncertain", "not_sent"]);
  assert.equal(report.outcome, "UNVERIFIED");
  assert.equal(s.fake.state.dispatched.length, 2);
});

test("COUPON_WRITES off: execute refuses before consuming anything; previews still work", async t => {
  let on = false;
  const s = setup(t, {}, { writesEnabled: () => on });
  const id = await approved(s);
  await assert.rejects(s.flow.execute(id, ALL), e => e.code === "WRITES_DISABLED");
  assert.equal(s.fake.state.dispatched.length, 0);
  on = true;
  assert.equal((await s.flow.execute(id, ALL)).outcome, "VERIFIED", "the approval was not consumed while off");
});

test("restart: a fresh process cannot reuse a consumed approval, and the coupon-member hold survives for any campaign", async t => {
  const s = setup(t, { onDispatch: async () => ({ outcome: "uncertain" }) });
  const id = await approved(s);
  await s.flow.execute(id, ALL);
  s.flow.close();
  const script = `
    import { openCouponWriteFlow } from ${JSON.stringify(new URL("../scripts/coupon-write-flow.mjs", import.meta.url).href)};
    let sent = 0;
    const flow = openCouponWriteFlow({ path: ${JSON.stringify(s.path)}, now: () => ${NOW}, adapter: {
      readCoupon: async () => (${JSON.stringify(activeCoupon())}), readMember: async id => ({ status: "FOUND", row: { member_id: id } }),
      readIssues: async () => ({ complete: true, rows: [] }), dispatch: async () => { sent++; return { outcome: "submitted" }; } } });
    const out = [];
    try { await flow.execute(${JSON.stringify(id)}, ${JSON.stringify(ALL)}); out.push("executed"); } catch (e) { out.push(e.code); }
    const p = await flow.preview("issue", ${JSON.stringify(issueInput({ campaignId: "after-restart" }))}, ${JSON.stringify(ALL)});
    out.push(p.blocked.join(), String(sent));
    console.log(JSON.stringify(out));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  const [executed, blocked, sent] = JSON.parse(run.stdout.trim().split("\n").at(-1));
  assert.equal(executed, "CONFLICT");
  assert.match(blocked, /server record exists \(uncertain\)/);
  assert.equal(sent, "0");
});

test("create spec: validation, exact Cafe24 request, unsupported requests reported, before/after diff", () => {
  const ok = buildCreateRequest({ name: "WINTER 10%", benefit: { type: "RATE", percent: 10, maxDiscount: 30000 },
    availablePeriod: { type: "FIXED", begin: "2026-12-05T00:00+09:00", end: "2026-12-31T23:59+09:00" }, minPurchase: 50000,
    products: { mode: "INCLUDE", ids: [12, 34] } }, { now: NOW });
  assert.deepEqual([ok.request.benefit_type, ok.request.send_sms_for_issue, ok.request.same_user_reissue], ["B", "F", "F"]);
  assert.ok(Object.keys(ok.request).every(k => CREATE_FIELDS.has(k)), "gateway allow-list covers every produced field");
  const base = { name: "x", benefit: { type: "AMOUNT", amount: 5000 }, availablePeriod: { type: "DAYS_FROM_ISSUE", days: 7 } };
  const bad = [{}, { name: "x" }, { ...base, benefit: { type: "RATE", percent: 0 } }, { ...base, benefit: { type: "RATE", percent: 95 } },
    { ...base, availablePeriod: { type: "FIXED", begin: "2026-12-10T00:00+09:00", end: "2026-12-09T00:00+09:00" } },
    { ...base, availablePeriod: { type: "FIXED", begin: "2026-01-01T00:00+09:00", end: "2026-01-31T00:00+09:00" } },
    { ...base, availablePeriod: { type: "DAYS_FROM_ISSUE", days: 0 } }, { ...base, minPurchase: 1000 },
    { ...base, products: { mode: "INCLUDE", ids: [] } }, { ...base, sms: true }];
  for (const spec of bad) assert.throws(() => buildCreateRequest(spec, { now: NOW }), undefined, JSON.stringify(spec));
  assert.equal(buildCreateRequest({ ...base, unsupported: { stackWithOtherDiscounts: true } }, { now: NOW }).unsupported[0].request, "stackWithOtherDiscounts");
  assert.deepEqual(diffFields({ coupon_name: "OLD", benefit_percentage: "10.00" }, { coupon_name: "NEW", benefit_percentage: 10 }),
    [{ field: "coupon_name", before: "OLD", after: "NEW" }]);
});

const spec = { name: "TEST 5000", benefit: { type: "AMOUNT", amount: 5000 }, availablePeriod: { type: "DAYS_FROM_ISSUE", days: 7 } };
const create = (campaignId = "create-test", extra = {}) => ({ campaignId, spec, ...extra });
test("create: verified only as a new coupon in the before/after list with matching conditions; never resent", async t => {
  const s = setup(t, { others: [{ coupon_no: "500", ...buildCreateRequest(spec, { now: NOW }).request }] });
  const r = await s.flow.execute(await approved(s, "create", create("create-test", { replacesCouponNo: COUPON })), ALL);
  assert.deepEqual([r.outcome, r.items[0].result.verification.couponNo], ["VERIFIED", "777"], "the older same-name coupon 500 is not counted");
  assert.equal(s.fake.state.coupon.issue_status, "active", "creating a replacement never pauses the old coupon");
  assert.match((await s.flow.preview("create", create("other-campaign"), ALL)).blocked.join(), /never resent/);
  const blocked = await s.flow.preview("create", { campaignId: "create-x", spec: { ...spec, name: "Y", unsupported: { stackWithOtherDiscounts: true } } }, ALL);
  assert.equal(blocked.approvable, false);
});

test("create: a lost response resolves only to one new matching coupon; several candidates stay uncertain; a pre-existing number is a mismatch", async t => {
  const lost = setup(t, { onDispatch: async (item, state) => { state.created.push({ coupon_no: "778", ...item.body.request }); return { outcome: "uncertain" }; } });
  const r1 = await lost.flow.execute(await approved(lost, "create", create()), ALL);
  assert.deepEqual([r1.outcome, r1.items[0].result.verification.couponNo], ["VERIFIED", "778"]);
  const twin = setup(t, { onDispatch: async (item, state) => {
    state.created.push({ coupon_no: "780", ...item.body.request }, { coupon_no: "781", ...item.body.request }); return { outcome: "uncertain" }; } });
  const r2 = await twin.flow.execute(await approved(twin, "create", create()), ALL);
  assert.deepEqual([r2.outcome, r2.items[0].status, r2.items[0].result.verification.couponNos], ["UNVERIFIED", "uncertain", ["780", "781"]]);
  const none = setup(t, { onDispatch: async () => ({ outcome: "uncertain" }) });
  assert.equal((await none.flow.execute(await approved(none, "create", create()), ALL)).items[0].status, "uncertain");
  const old = setup(t, { onDispatch: async () => ({ outcome: "submitted", couponNo: COUPON }) });
  const r3 = await old.flow.execute(await approved(old, "create", create()), ALL);
  assert.deepEqual([r3.items[0].status, r3.items[0].result.verification.reason], ["mismatch", "returned coupon_no existed before the create"]);
  const wrong = setup(t, { onDispatch: async (item, state) => { state.created.push({ coupon_no: "790", ...item.body.request, benefit_price: "3000" }); return { outcome: "submitted", couponNo: "790" }; } });
  assert.equal((await wrong.flow.execute(await approved(wrong, "create", create()), ALL)).items[0].status, "mismatch");
  const blind = setup(t);
  const id = await approved(blind, "create", create());
  blind.fake.state.listFails = true;
  await assert.rejects(blind.flow.execute(id, ALL), e => /before create is incomplete/.test(e.message));
  assert.equal(blind.fake.state.dispatched.length, 0);
});

test("status: pause is its own approval and is verified by re-reading the coupon", async t => {
  const s = setup(t);
  const p = await s.flow.preview("status", { campaignId: "pause-test", couponNo: COUPON, status: "pause" }, ALL);
  assert.deepEqual(p.terms.change, { field: "issuanceState", before: "ACTIVE", after: "STOPPED" });
  operatorApproves(s, p.actionId);
  assert.equal((await s.flow.execute(p.actionId, ALL)).outcome, "VERIFIED");
  assert.equal(s.fake.state.coupon.issue_status, "stopped");
  assert.match((await s.flow.preview("status", { campaignId: "pause-test", couponNo: COUPON, status: "pause" }, ALL)).blocked.join(), /already STOPPED/);
  assert.equal((await s.flow.preview("status", { campaignId: "restart", couponNo: COUPON, status: "restart" }, ALL)).approvable, true);
});

test("write gateway: own credential, kill switch, reservation claim once, exact body, uncertain on timeout", async t => {
  const dir = mkdtempSync(join(tmpdir(), "coupon-gw-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openStore(join(dir, "w.sqlite"));
  t.after(() => db.close());
  const path = `/api/coupon-writer/coupons/${COUPON}/issues`;
  const body = { member_id: "goflvotus" };
  const reserve = key => db.prepare("INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated) VALUES (?, 'a', 0, '{}', 'POST', ?, ?, ?, 'reserved', 0)")
    .run(key, path, JSON.stringify(body), payloadHash("POST", path, body));
  reserve("k1");
  const cred = "coupon-writer:0123456789abcdef-strong";
  const calls = [];
  const call = async ({ auth = cred, enabled = true, method = "POST", b = body, key = "k1", write } = {}) => {
    const req = { method, headers: { authorization: `Basic ${Buffer.from(auth).toString("base64")}`, "x-coupon-action-key": key }, [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(b)); } };
    const res = { writeHead(st) { this.status = st; }, end(text) { this.body = JSON.parse(text); } };
    await handleCouponWriteRequest(req, res, new URL(path, "http://x"), { credential: cred, otherCredentials: ["coupon-reader:0123456789abcdef-strong"], enabled,
      claim: (k, h) => claimDispatch(db, k, h), cafe24Write: write ?? (async (...args) => { calls.push(args); return { status: 200, body: { issues: { count: 1 } } }; }) });
    return res;
  };
  assert.equal((await call({ auth: "coupon-reader:0123456789abcdef-strong" })).status, 401);
  assert.equal((await call({ enabled: false })).status, 503, "COUPON_WRITES off blocks every Cafe24 change");
  assert.equal((await call({ b: { member_id: "goflvotus", send_sms_for_issue: "T" } })).status, 400);
  assert.equal((await call({ b: { member_id: "other99" } })).status, 409, "body differs from the reservation");
  assert.equal((await call({ method: "DELETE" })).status, 405);
  assert.equal(calls.length, 0);
  const ok = await call();
  assert.deepEqual([ok.status, ok.body.outcome], [200, "submitted"]);
  assert.deepEqual(calls[0], ["POST", `/coupons/${COUPON}/issues`, { shop_no: 1, request: { issued_member_scope: "M", member_id: "goflvotus",
    send_sms_for_issue: "F", allow_duplication: "F", single_issue_per_once: "T" } }]);
  assert.equal((await call()).status, 409, "a replay is refused before Cafe24");
  assert.equal(calls.length, 1);
  reserve("k2");
  const lost = await call({ key: "k2", write: async () => { throw new Error("timeout"); } });
  assert.deepEqual([lost.status, lost.body.outcome], [200, "uncertain"]);
});

test("MCP: no approve tool; read-only permissions never list or call write tools; write tools need a write scope", async () => {
  assert.equal(COUPON_WRITE_TOOLS.length, 6);
  assert.ok(COUPON_WRITE_TOOLS.every(t => READ_TOOLS.includes(t)));
  assert.ok(!READ_TOOLS.some(t => /approve/.test(t.name)), "MCP cannot create an operator approval");
  const all = toolDescriptors();
  const names = scopes => visibleToolsForScopes(all, scopes).map(t => t.name);
  const writeNames = COUPON_WRITE_TOOLS.map(t => t.name);
  assert.ok(!names(["samplas.read", "coupon:read", "coupon:read_members", "coupon:read_orders", "member:read", "member:read_orders"]).some(n => writeNames.includes(n)));
  assert.deepEqual(names(["coupon:issue"]).filter(n => writeNames.includes(n)).sort(),
    ["execute_coupon_action", "preview_coupon_issue", "preview_coupon_release", "verify_coupon_action"]);
  const exec = all.find(t => t.name === "execute_coupon_action");
  assert.deepEqual([exec.annotations.readOnlyHint, exec.annotations.destructiveHint], [false, true]);
  assert.ok(!toolDescriptors([{ type: "noauth" }], false).some(t => writeNames.includes(t.name)));
  const visible = visibleToolsForScopes(all, ["coupon:read", "member:read"]);
  for (const name of ["execute_coupon_action", "approve_coupon_action"]) {
    const out = await handleRpcMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { actionId: "00000000-0000-0000-0000-000000000000" } } }, {}, visible, {});
    assert.match(out.body.error.message, /Unknown tool/);
  }
  const noFlow = await runReadTool("preview_coupon_issue", issueInput(), {}, { scopes: ["coupon:issue"], writeFlow: () => null });
  assert.equal(noFlow.error.code, "UPSTREAM_UNAVAILABLE");
});

const fullSpec = { name: "FULL 10%", benefit: { type: "RATE", percent: 10, maxDiscount: 30000 }, availablePeriod: { type: "DAYS_FROM_ISSUE", days: 14 },
  minPurchase: 50000, scope: "PRODUCT", products: { mode: "INCLUDE", ids: [12, 34] }, categories: { mode: "EXCLUDE", ids: [5] }, memberGradeNo: 2, maxUsesPerOrder: 1 };
// Creates the coupon with one field changed (or removed) in what Cafe24 would read back.
const createWith = async (t, change) => {
  const s = setup(t, { onDispatch: async (item, state) => {
    const row = { coupon_no: "800", ...item.body.request };
    change(row);
    state.created.push(row);
    return { outcome: "submitted", couponNo: "800" };
  } });
  return (await s.flow.execute(await approved(s, "create", { campaignId: "create-full", spec: fullSpec }), ALL)).items[0];
};
test("create verify compares every requested condition: products, categories, minimum, SMS, login alert, list order ignored", async t => {
  const same = await createWith(t, row => { row.available_product_list = [34, 12]; row.available_category_list = [{ category_no: 5 }]; row.available_min_price = "50000.00"; });
  assert.equal(same.status, "verified", JSON.stringify(same.result.verification));
  for (const [field, value] of [["available_product_list", [12, 99]], ["available_category_list", [6]], ["available_product", "E"],
    ["available_min_price", "40000"], ["send_sms_for_issue", "T"], ["send_email_for_issue", "T"], ["use_notification_when_login", "T"],
    ["issue_member_group_no", "3"], ["available_coupon_count_by_order", "2"], ["same_user_reissue", "T"], ["issue_limit", "F"], ["benefit_percentage_max_price", "50000"]]) {
    const item = await createWith(t, row => { row[field] = value; });
    assert.equal(item.status, "mismatch", `${field}: ${JSON.stringify(item.result.verification)}`);
    assert.ok(item.result.verification.diff.some(d => d.field === field), field);
  }
});

test("create verify: a requested field missing from the Cafe24 re-read is never VERIFIED", async t => {
  for (const field of ["send_sms_for_issue", "use_notification_when_login", "available_product_list", "available_min_price"]) {
    const item = await createWith(t, row => { delete row[field]; });
    assert.equal(item.status, "uncertain", field);
    assert.deepEqual(item.result.verification.missingFields, [field]);
  }
});

test("approval terms: missing coupon conditions block the preview; approval needs approver and the exact hash", async t => {
  for (const [field, label] of [["coupon_name", "coupon name"], ["benefit_percentage", "discount rate"], ["available_period_type", "usable period"]]) {
    const coupon = activeCoupon();
    delete coupon[field];
    const s = setup(t, { coupon });
    const p = await s.flow.preview("issue", issueInput(), ALL);
    assert.equal(p.approvable, false);
    assert.match(p.blocked.join(), new RegExp(`approval terms incomplete: ${label}`));
  }
  const s = setup(t);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  const view = approvalView(s.flow.db, p.actionId, { now: s.clock.now });
  assert.throws(() => recordApproval(s.flow.db, { actionId: p.actionId, requestHash: view.requestHash, formToken: view.formToken, approver: "", now: s.clock.now }), e => e.code === "ACCESS_DENIED");
  assert.throws(() => recordApproval(s.flow.db, { actionId: p.actionId, requestHash: undefined, formToken: view.formToken, approver: "kim", now: s.clock.now }), e => e.code === "CONFLICT");
  assert.equal(s.fake.state.dispatched.length, 0);
  const create = await s.flow.preview("create", { campaignId: "create-terms", spec: fullSpec }, ALL);
  assert.deepEqual([create.terms.coupon.products, create.terms.coupon.notifications, create.terms.coupon.minPurchase.minPrice],
    [{ mode: "I", ids: [12, 34] }, { sms: "F", email: "F", loginAlert: "F" }, 50000]);
});

// Orders/products/analytics version isolation stays covered by test/cafe24-orders-api-version.test.mjs (unchanged, passing).
test("Cafe24 API version: coupon writes send 2026-06-01 (or COUPON_WRITE_API_VERSION); the global resolvers are untouched", async () => {
  assert.equal(couponWriteApiVersion({}), "2026-06-01");
  assert.equal(couponWriteApiVersion({ COUPON_WRITE_API_VERSION: "2026-09-01" }), "2026-09-01");
  assert.equal(couponWriteApiVersion({ COUPON_WRITE_API_VERSION: "latest" }), "2026-06-01");
  const source = (await import("node:fs")).readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(source, /return env\.CAFE24_API_VERSION \|\| env\.CAFE24_ADMIN_API_VERSION \|\| "2025-06-01";/);
  assert.equal((source.match(/couponWriteApiVersion\(env\)/g) || []).length, 1, "only cafe24CouponWrite uses the coupon write version");
});

test("STEP 07-F: approval auth failures are logged with a reason code, the answer stays 401, and no secret is logged", async t => {
  const s = setup(t);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  const PW = "kim-personal-password-2026";
  const automation = ["samplas-operator:operator-password-shared", "ig-registration:automation-password-1234"];
  const logs = [];
  const call = async (config, { auth, bearer, remote = "10.0.0.7" } = {}) => {
    const headers = { host: "samplas.example", ...(auth ? { authorization: `Basic ${Buffer.from(auth).toString("base64")}` } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) };
    const req = { method: "GET", headers, socket: { remoteAddress: remote }, [Symbol.asyncIterator]: async function* () {} };
    const res = { writeHead(st) { this.status = st; }, end(text) { this.body = text; } };
    await handleCouponApprovalRequest(req, res, new URL(`/api/coupon-approvals/${p.actionId}`, "https://samplas.example"),
      { approvers: parseApprovers(config, automation), store: () => s.flow.db, now: () => s.clock.now, log: e => logs.push(e) });
    return { status: res.status, entry: logs.at(-1) };
  };
  const good = `kim:${sha256(PW)}`;
  const cases = [
    ["", { auth: `kim:${PW}` }, "APPROVER_CONFIG_MISSING"],
    [`Kim:${sha256(PW)} lee:${sha256(PW).toUpperCase()} "park:${sha256(PW)}" choi:${PW}`, { auth: `kim:${PW}` }, "APPROVER_CONFIG_INVALID"],
    [good, { auth: `kim:${PW}`, remote: "::ffff:127.0.0.1" }, "LOOPBACK_DENIED"],
    [good, {}, "NO_CREDENTIALS"],
    [good, { bearer: "eyJhbGciOiJSUzI1NiJ9.mcp.sig" }, "NO_CREDENTIALS"],
    [good, { auth: automation[0] }, "AUTOMATION_CREDENTIAL_DENIED"],
    [`${good} robot:${sha256("automation-password-1234")}`, { auth: "robot:automation-password-1234" }, "AUTOMATION_CREDENTIAL_DENIED"],
    [good, { auth: `KIM:${PW}` }, "USERNAME_MISMATCH"],
    [good, { auth: `kim:${PW}x` }, "PASSWORD_MISMATCH"],
    [`kim:${sha256(`${PW}\n`)}`, { auth: `kim:${PW}` }, "PASSWORD_MISMATCH"]
  ];
  for (const [config, options, reason] of cases) {
    const { status, entry } = await call(config, options);
    assert.deepEqual([status, entry.result], [401, reason], `${reason}: ${JSON.stringify(entry)}`);
  }
  const invalid = logs[1];
  assert.deepEqual(invalid.invalid.map(i => i.problems), [["NAME_UPPERCASE"], ["HASH_UPPERCASE"], ["QUOTED"], ["HASH_LENGTH_26"]]);
  assert.equal(logs.find(e => e.result === "USERNAME_MISMATCH").caseDiffers, true);
  assert.equal(logs.at(-1).hint, "HASH_HAS_TRAILING_NEWLINE");
  assert.equal(logs.at(-2).hint, "NONE");
  assert.equal(logs[2].remote, "loopback");
  const ok = await call(good, { auth: `kim:${PW}` });
  assert.deepEqual([ok.status, ok.entry.result, ok.entry.approver], [200, "OK", "kim"]);
  const text = JSON.stringify(logs);
  for (const secret of [PW, sha256(PW), sha256(`${PW}\n`), Buffer.from(`kim:${PW}`).toString("base64"), "operator-password-shared", "automation-password-1234", "eyJhbGciOiJSUzI1NiJ9", "Basic ", "Bearer "]) {
    assert.ok(!text.includes(secret), `log must not contain ${secret.slice(0, 6)}...`);
  }
});

test("STEP 07-F: NO_CREDENTIALS logs only a fixed scheme value, never header text", async t => {
  const s = setup(t);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  const logs = [];
  const SECRET = "SuperSecretValue123";
  const headers = [undefined, `Bearer ${SECRET}`, `bearer ${SECRET}`, `Basic`, `basic ${SECRET}`, `${SECRET}`, `${SECRET} ${SECRET}`, `Digest ${SECRET}`, `Token${SECRET}`, `Bearer${SECRET}`];
  for (const authorization of headers) {
    const req = { method: "GET", headers: { host: "samplas.example", ...(authorization === undefined ? {} : { authorization }) }, socket: { remoteAddress: "10.0.0.7" },
      [Symbol.asyncIterator]: async function* () {} };
    const res = { writeHead(st) { this.status = st; }, end() {} };
    await handleCouponApprovalRequest(req, res, new URL(`/api/coupon-approvals/${p.actionId}`, "https://samplas.example"),
      { approvers: parseApprovers(`kim:${sha256("kim-personal-password-2026")}`), store: () => s.flow.db, now: () => s.clock.now, log: e => logs.push(e) });
    assert.equal(res.status, 401);
  }
  assert.deepEqual(logs.map(e => [e.result, e.scheme]), [["NO_CREDENTIALS", "none"], ["NO_CREDENTIALS", "Bearer"], ["NO_CREDENTIALS", "Bearer"],
    ["NO_CREDENTIALS", "Basic"], ["NO_CREDENTIALS", "Basic"], ["NO_CREDENTIALS", "other"], ["NO_CREDENTIALS", "other"], ["NO_CREDENTIALS", "other"],
    ["NO_CREDENTIALS", "other"], ["NO_CREDENTIALS", "other"]]);
  assert.ok(logs.every(e => ["none", "Basic", "Bearer", "other"].includes(e.scheme)));
  const text = JSON.stringify(logs);
  for (const leak of [SECRET, "Secret", "Digest", "Token"]) assert.ok(!text.includes(leak), leak);
});
