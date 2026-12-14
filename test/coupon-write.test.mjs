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
import { handleCouponApprovalRequest } from "../scripts/coupon-approval-page.mjs";
import { ADMIN_RESULT_NO_ISSUE } from "../scripts/coupon-write-flow.mjs";
import { couponWriteApiVersion } from "../scripts/coupon-write-api.mjs";
import { buildCreateRequest, diffFields, verifyFields } from "../scripts/coupon-write-spec.mjs";
// How GET /coupons returns a created coupon (docs 2026-06-01): benefit values flat, available_site as "W,M".
const cafe24Row = ({ discount_amount, discount_rate, available_site, ...rest }) => ({ ...rest, ...discount_amount, ...discount_rate,
  ...(available_site ? { available_site: available_site.join(",") } : {}) });
import { COUPON_WRITE_TOOLS, couponWriteAdapter } from "../scripts/mcp/coupon-write-tools.mjs";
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
  deleted: "F", benefit_type: "B", benefit_percentage: "10", available_period_type: "R", available_day_from_issued: "30", issue_member_group_no: null, send_email_for_issue: "F", ...extra });
const issueKey = `${COUPON}:goflvotus`;

// Fake Cafe24 behind the adapter: coupons, members, the issue ledger, and what a write does to them.
function fakeCafe24({ coupon = activeCoupon(), members = { goflvotus: { member_id: "goflvotus", use_blacklist: "F", group_no: "1" } }, ledger = {}, others = [], onDispatch, clock = { now: NOW } } = {}) {
  // Issue time of each ledger row: rows given up front are old; rows written during the test carry the fake clock.
  const state = { coupon: { ...coupon }, ledger: structuredClone(ledger), dispatched: [], created: [], others: [...others], listFails: false, nextNo: 777, issued: {} };
  const issuedDate = no => new Date(state.issued[no] ?? clock.now).toISOString();
  for (const nos of Object.values(state.ledger)) for (const no of nos) state.issued[no] = NOW - 30 * 24 * HOUR;
  const all = () => [state.coupon, ...state.others, ...state.created].filter(Boolean);
  // The whole ledger of one coupon; Cafe24's issued_count follows it unless a test pins one.
  const couponRows = no => Object.entries(state.ledger).filter(([k]) => k.startsWith(`${no}:`))
    .flatMap(([k, nos]) => nos.map(issue_no => ({ issue_no, member_id: k.slice(String(no).length + 1), coupon_no: String(no), issued_date: issuedDate(issue_no) })));
  const adapter = {
    async readCoupon(no) {
      const c = all().find(c => String(c.coupon_no) === String(no));
      return !c || Object.hasOwn(c, "issued_count") ? c ?? null : { ...c, issued_count: String(couponRows(no).length) };
    },
    async readAllIssues(no) { return state.ledgerFails ? { complete: false, rows: [] } : { complete: true, rows: couponRows(no) }; },
    async readMember(id) { return members[id] ? { status: "FOUND", row: members[id] } : { status: "NOT_FOUND", row: null }; },
    async readIssues(no, id) {
      if (state.ledgerFails) return { complete: false, rows: [] };
      return { complete: true, rows: (state.ledger[`${no}:${id}`] || []).map(issue_no => ({ issue_no, member_id: id, coupon_no: no, issued_date: issuedDate(issue_no) })) };
    },
    async listCoupons() { return state.listFails ? { complete: false, rows: [] } : { complete: true, rows: all() }; },
    async dispatch(item) {
      state.dispatched.push(item);
      const outcome = onDispatch ? await onDispatch(item, state) : null;
      if (outcome) return outcome;
      if (item.path.endsWith("/issues")) {
        const issueNo = String(9000 + state.dispatched.length);
        state.issued[issueNo] = clock.now;
        (state.ledger[`${item.path.split("/")[4]}:${item.body.member_id}`] ||= []).push(issueNo);
        return { outcome: "submitted", httpStatus: 200, count: 1 };
      }
      if (item.method === "PUT") { state.coupon.issue_status = item.body.status === "pause" ? "stopped" : "active"; return { outcome: "submitted", httpStatus: 200 }; }
      const couponNo = String(state.nextNo++);
      state.created.push({ coupon_no: couponNo, ...cafe24Row(item.body.request) });
      return { outcome: "submitted", httpStatus: 201, couponNo };
    }
  };
  return { adapter, state };
}

function setup(t, options = {}, flowOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "coupon-write-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { now: NOW };
  const fake = fakeCafe24({ clock, ...options });
  const flow = openCouponWriteFlow({ path: join(dir, "w.sqlite"), adapter: fake.adapter, now: () => clock.now, ...flowOptions });
  t.after(() => flow.close());
  return { flow, fake, path: join(dir, "w.sqlite"), clock, tick: ms => { clock.now += ms; } };
}
const issueInput = (extra = {}) => ({ campaignId: "first-test", couponNo: COUPON, memberIds: ["goflvotus"], ...extra });
// What the operator approval page does: GET (form token) then POST with the shown request hash.
// The approval page records the approving passkey; here an enrolled credential row stands in for it (see coupon-passkey tests).
function operatorApproves(s, actionId, approver = "samplas-operator", evidence) {
  s.flow.db.prepare(`INSERT OR IGNORE INTO approver_credentials (id, approver, public_key, rp_id, origin, created, invite)
    VALUES (?, ?, 'test', 'samplas.example', 'https://samplas.example', 0, 'test')`).run(`cred-${approver}`, approver);
  const view = approvalView(s.flow.db, actionId, { now: s.clock.now });
  return recordApproval(s.flow.db, { actionId, requestHash: view.requestHash, formToken: view.formToken, approver, evidence, now: s.clock.now,
    via: { method: "passkey", credential: `cred-${approver}` } });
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
    issueInput({ memberIds: ["a,b"] }), issueInput({ memberIds: batchIds(101) })]) {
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
  const ok = buildCreateRequest({ name: "WINTER 10%", benefit: { type: "RATE", percent: 10, maxDiscount: 30000 }, sites: ["WEB", "MOBILE"],
    availablePeriod: { type: "FIXED", begin: "2026-12-05T00:00+09:00", end: "2026-12-31T23:59+09:00" }, minPurchase: 50000,
    products: { mode: "INCLUDE", ids: [12, 34] } }, { now: NOW });
  assert.deepEqual([ok.request.benefit_type, ok.request.send_sms_for_issue, ok.request.same_user_reissue], ["B", "F", undefined]);
  assert.ok(Object.keys(ok.request).every(k => CREATE_FIELDS.has(k)), "gateway allow-list covers every produced field");
  const base = { name: "x", benefit: { type: "AMOUNT", amount: 5000 }, availablePeriod: { type: "DAYS_FROM_ISSUE", days: 7 }, sites: ["WEB"] };
  const bad = [{}, { name: "x" }, { ...base, benefit: { type: "RATE", percent: 0 } }, { ...base, benefit: { type: "RATE", percent: 95 } },
    { ...base, availablePeriod: { type: "FIXED", begin: "2026-12-10T00:00+09:00", end: "2026-12-09T00:00+09:00" } },
    { ...base, availablePeriod: { type: "FIXED", begin: "2026-01-01T00:00+09:00", end: "2026-01-31T00:00+09:00" } },
    { ...base, availablePeriod: { type: "DAYS_FROM_ISSUE", days: 0 } }, { ...base, minPurchase: 1000 },
    { ...base, products: { mode: "INCLUDE", ids: [] } }, { ...base, sms: true },
    { ...base, sites: undefined }, { ...base, sites: [] }, { ...base, sites: ["WEB", "WEB"] }, { ...base, sites: ["PC"] },
    { ...base, maxIssueCount: 1000 }, { ...base, benefit: { type: "RATE", percent: 10, roundUnit: 10 } }];
  for (const spec of bad) assert.throws(() => buildCreateRequest(spec, { now: NOW }), undefined, JSON.stringify(spec));
  assert.equal(buildCreateRequest({ ...base, unsupported: { stackWithOtherDiscounts: true } }, { now: NOW }).unsupported[0].request, "stackWithOtherDiscounts");
  assert.deepEqual(diffFields({ coupon_name: "OLD", benefit_percentage: "10.00" }, { coupon_name: "NEW", benefit_percentage: 10 }),
    [{ field: "coupon_name", before: "OLD", after: "NEW" }]);
});

const spec = { name: "TEST 5000", benefit: { type: "AMOUNT", amount: 5000 }, availablePeriod: { type: "DAYS_FROM_ISSUE", days: 7 }, sites: ["WEB", "MOBILE"] };
const create = (campaignId = "create-test", extra = {}) => ({ campaignId, spec, ...extra });
test("create: verified only as a new coupon in the before/after list with matching conditions; never resent", async t => {
  const s = setup(t, { others: [{ coupon_no: "500", ...cafe24Row(buildCreateRequest(spec, { now: NOW }).request) }] });
  const r = await s.flow.execute(await approved(s, "create", create("create-test", { replacesCouponNo: COUPON })), ALL);
  assert.deepEqual([r.outcome, r.items[0].result.verification.couponNo], ["VERIFIED", "777"], "the older same-name coupon 500 is not counted");
  assert.equal(s.fake.state.coupon.issue_status, "active", "creating a replacement never pauses the old coupon");
  assert.match((await s.flow.preview("create", create("other-campaign"), ALL)).blocked.join(), /never resent/);
  const blocked = await s.flow.preview("create", { campaignId: "create-x", spec: { ...spec, name: "Y", unsupported: { stackWithOtherDiscounts: true } } }, ALL);
  assert.equal(blocked.approvable, false);
});

test("create: a lost response resolves only to one new matching coupon; several candidates stay uncertain; a pre-existing number is a mismatch", async t => {
  const lost = setup(t, { onDispatch: async (item, state) => { state.created.push({ coupon_no: "778", ...cafe24Row(item.body.request) }); return { outcome: "uncertain" }; } });
  const r1 = await lost.flow.execute(await approved(lost, "create", create()), ALL);
  assert.deepEqual([r1.outcome, r1.items[0].result.verification.couponNo], ["VERIFIED", "778"]);
  const twin = setup(t, { onDispatch: async (item, state) => {
    state.created.push({ coupon_no: "780", ...cafe24Row(item.body.request) }, { coupon_no: "781", ...cafe24Row(item.body.request) }); return { outcome: "uncertain" }; } });
  const r2 = await twin.flow.execute(await approved(twin, "create", create()), ALL);
  assert.deepEqual([r2.outcome, r2.items[0].status, r2.items[0].result.verification.couponNos], ["UNVERIFIED", "uncertain", ["780", "781"]]);
  const none = setup(t, { onDispatch: async () => ({ outcome: "uncertain" }) });
  assert.equal((await none.flow.execute(await approved(none, "create", create()), ALL)).items[0].status, "uncertain");
  const old = setup(t, { onDispatch: async () => ({ outcome: "submitted", couponNo: COUPON }) });
  const r3 = await old.flow.execute(await approved(old, "create", create()), ALL);
  assert.deepEqual([r3.items[0].status, r3.items[0].result.verification.reason], ["mismatch", "returned coupon_no existed before the create"]);
  const wrong = setup(t, { onDispatch: async (item, state) => { state.created.push({ coupon_no: "790", ...cafe24Row(item.body.request), benefit_price: "3000" }); return { outcome: "submitted", couponNo: "790" }; } });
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
  // Approved action 'a' (passkey 'cred-a', expiry in the future) that owns the reserved items.
  db.prepare(`INSERT INTO approver_credentials (id, approver, public_key, rp_id, origin, created, invite) VALUES ('cred-a', 'kim', 'k', 'h', 'https://h', 0, 'i')`).run();
  db.prepare(`INSERT INTO actions (id, kind, campaign, requester, input, terms, request_hash, created, expires, state, approver, approval_expires, consumed, approval_credential)
    VALUES ('a', 'issue', 'c', 'op', '{}', '{}', 'h', 0, 0, 'executing', 'kim', ?, 1, 'cred-a')`).run(Date.now() + 10 * MIN);
  const reserve = (key, actionId = "a") => db.prepare("INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated) VALUES (?, ?, 0, '{}', 'POST', ?, ?, ?, 'reserved', 0)")
    .run(key, actionId, path, JSON.stringify(body), payloadHash("POST", path, body));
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
  minPurchase: 50000, scope: "PRODUCT", products: { mode: "INCLUDE", ids: [12, 34] }, categories: { mode: "EXCLUDE", ids: [5] }, memberGradeNo: 2, maxUsesPerOrder: 1,
  sites: ["WEB", "MOBILE", "APP"] };
// Creates the coupon with one field changed (or removed) in what Cafe24 would read back.
const createWith = async (t, change) => {
  const s = setup(t, { onDispatch: async (item, state) => {
    const row = { coupon_no: "800", ...cafe24Row(item.body.request) };
    change(row);
    state.created.push(row);
    return { outcome: "submitted", couponNo: "800" };
  } });
  return (await s.flow.execute(await approved(s, "create", { campaignId: "create-full", spec: fullSpec }), ALL)).items[0];
};
test("create verify compares every requested condition: products, categories, minimum, SMS, login alert, list order ignored", async t => {
  const same = await createWith(t, row => { row.available_product_list = [34, 12]; row.available_category_list = [{ category_no: 5 }]; row.available_min_price = "50000.00";
    row.available_site = "P,W,M"; });
  assert.equal(same.status, "verified", JSON.stringify(same.result.verification));
  for (const [field, value] of [["available_product_list", [12, 99]], ["available_category_list", [6]], ["available_product", "E"],
    ["available_min_price", "40000"], ["send_sms_for_issue", "T"], ["send_email_for_issue", "T"], ["use_notification_when_login", "T"],
    ["issue_member_group_no", "3"], ["available_coupon_count_by_order", "2"], ["benefit_percentage_max_price", "50000"],
    ["available_site", "W,M"], ["benefit_percentage", "11"]]) {
    const item = await createWith(t, row => { row[field] = value; });
    assert.equal(item.status, "mismatch", `${field}: ${JSON.stringify(item.result.verification)}`);
    assert.ok(item.result.verification.diff.some(d => d.field === field), field);
  }
});

test("create verify: a requested field missing from the Cafe24 re-read is never VERIFIED", async t => {
  for (const field of ["send_sms_for_issue", "use_notification_when_login", "available_product_list", "available_min_price", "available_site", "benefit_percentage"]) {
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

test("dispatch-time recheck: the gateway claim and execute refuse an approval that expired or whose passkey was revoked after consumption", async t => {
  const dir = mkdtempSync(join(tmpdir(), "coupon-claim-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openStore(join(dir, "w.sqlite"));
  t.after(() => db.close());
  const path = `/api/coupon-writer/coupons/${COUPON}/issues`;
  const body = { member_id: "goflvotus" };
  const hash = payloadHash("POST", path, body);
  db.prepare(`INSERT INTO approver_credentials (id, approver, public_key, rp_id, origin, created, invite) VALUES ('cred-a', 'kim', 'k', 'h', 'https://h', 0, 'i')`).run();
  const action = (id, expires, credential) => db.prepare(`INSERT INTO actions (id, kind, campaign, requester, input, terms, request_hash, created, expires, state, approver, approval_expires, consumed, approval_credential)
    VALUES (?, 'issue', 'c', 'op', '{}', '{}', 'h', 0, 0, 'executing', 'kim', ?, 1, ?)`).run(id, expires, credential);
  const reserve = (key, id) => db.prepare("INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated) VALUES (?, ?, 0, '{}', 'POST', ?, ?, ?, 'reserved', 0)")
    .run(key, id, path, JSON.stringify(body), hash);
  action("live", NOW + 5 * MIN, "cred-a"); reserve("k-live", "live");
  action("expired", NOW - 1, "cred-a"); reserve("k-expired", "expired");
  action("basic", NOW + 5 * MIN, null); reserve("k-basic", "basic");
  assert.equal(claimDispatch(db, "k-expired", hash, NOW), false, "expired approval");
  assert.equal(claimDispatch(db, "k-basic", hash, NOW), false, "approval without passkey");
  db.prepare("UPDATE approver_credentials SET revoked = 1").run();
  assert.equal(claimDispatch(db, "k-live", hash, NOW), false, "revoked passkey");
  db.prepare("UPDATE approver_credentials SET revoked = NULL").run();
  assert.equal(claimDispatch(db, "k-live", hash, NOW), true);
  assert.equal(db.prepare("SELECT status FROM items WHERE key = 'k-expired'").get().status, "reserved", "a refused claim changes nothing");

  // Execute: the passkey is revoked after the approval is consumed but before the Cafe24 call.
  const s = setup(t, { members: { goflvotus: { member_id: "goflvotus", use_blacklist: "F", group_no: "1" }, kimtest: { member_id: "kimtest", use_blacklist: "F", group_no: "1" } } }, { maxMembers: 2 });
  const id = await approved(s, "issue", issueInput({ memberIds: ["goflvotus", "kimtest"] }));
  const original = s.fake.adapter.readIssues;
  let reads = 0;
  s.fake.adapter.readIssues = async (...args) => {
    if (++reads === 2) s.flow.db.prepare("UPDATE approver_credentials SET revoked = ?").run(s.clock.now);
    return original(...args);
  };
  const report = await s.flow.execute(id, ALL);
  assert.equal(s.fake.state.dispatched.length, 0, "nothing sent");
  assert.deepEqual(report.items.map(i => i.status), ["not_sent", "not_sent"]);
  assert.match(JSON.stringify(report.items[0].result), /revoked before the Cafe24 call/);
  // Execute: the approval expires while the pre-dispatch reads run.
  const s2 = setup(t);
  const id2 = await approved(s2);
  const original2 = s2.fake.adapter.readIssues;
  s2.fake.adapter.readIssues = async (...args) => { s2.tick(11 * MIN); return original2(...args); };
  const report2 = await s2.flow.execute(id2, ALL);
  assert.equal(s2.fake.state.dispatched.length, 0);
  assert.match(JSON.stringify(report2.items[0].result), /expired before the Cafe24 call/);
});

test("STEP 1-A builds M/M without create limits and rejects a requested total cap", () => {
  const manual = spec;
  const { request } = buildCreateRequest(manual, { now: NOW });
  assert.deepEqual([request.issue_type, request.issue_sub_type], ["M", "M"]);
  for (const field of ["issue_limit", "issue_max_count", "same_user_reissue"]) assert.ok(!Object.hasOwn(request, field), field);
  assert.throws(() => buildCreateRequest({ ...manual, maxIssueCount: 1 }, { now: NOW }), /total.*not supported/i);
  assert.throws(() => buildCreateRequest({ ...manual, allowSameMemberReissue: true }, { now: NOW }), /reissue.*not supported/i);
});

test("final review leaves a legacy M/M cap mismatch unresolved and blocks issue without altering approval", async t => {
  const s = setup(t);
  const manual = spec;
  const request = { ...buildCreateRequest(spec, { now: NOW }).request };
  Object.assign(request, { issue_limit: "T", issue_max_count: 1, same_user_reissue: "F" });
  const id = await approved(s, "create", create());
  const action = s.flow.db.prepare("SELECT input, terms FROM actions WHERE id = ?").get(id);
  const input = JSON.parse(action.input);
  input.spec.maxIssueCount = 1;
  const terms = JSON.parse(action.terms);
  terms.request = request;
  s.flow.db.prepare("UPDATE actions SET input = ?, terms = ? WHERE id = ?")
    .run(JSON.stringify(input), JSON.stringify(terms), id);
  const original = s.flow.db.prepare("SELECT * FROM actions WHERE id = ?").get(id);
  const initialAudit = s.flow.auditLog(id);
  const originalMismatch = { couponNo: "800", diff: [{ field: "issue_limit", before: "F", after: "T" }] };
  const body = JSON.stringify({ request });
  const legacyKey = `create:${sha256(JSON.stringify(request))}`;
  s.flow.db.prepare(`INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated, result)
    VALUES (?, ?, 0, ?, 'POST', '/api/coupon-writer/coupons', ?, 'legacy', 'mismatch', ?, ?)`)
    .run(legacyKey, id, JSON.stringify({ before: [] }), body, NOW, JSON.stringify({ couponNo: "800", verification: originalMismatch }));
  const coupon = { ...cafe24Row(request), coupon_no: "800", issue_status: "active", issue_member_group_no: null, issue_limit: "F", issue_max_count: null, same_user_reissue: null };
  s.fake.state.created.push({ ...coupon, benefit_price: "9999" });
  const wrong = await s.flow.verify(id, ALL);
  assert.equal(wrong.items[0].status, "mismatch");
  assert.deepEqual(wrong.items[0].result.verification.diff.map(row => row.field), ["benefit_price"]);
  s.fake.state.created[0] = coupon;
  const checked = await s.flow.verify(id, ALL);
  assert.equal(checked.outcome, "UNVERIFIED");
  assert.equal(checked.items[0].status, "mismatch");
  assert.deepEqual(checked.items[0].result.verification.diff, []);
  assert.deepEqual(checked.items[0].result.verification.unresolvedApprovalConditions.find(x => x.field === "issue_max_count"),
    { field: "issue_max_count", approved: 1, observed: null, present: true });
  assert.deepEqual(checked.items[0].result.priorMismatch, originalMismatch);
  assert.deepEqual(s.flow.db.prepare("SELECT * FROM actions WHERE id = ?").get(id), original);
  assert.deepEqual(s.flow.auditLog(id).slice(0, initialAudit.length), initialAudit);
  assert.deepEqual({ ...s.flow.db.prepare("SELECT body, payload_hash FROM items WHERE key = ?").get(legacyKey) }, { body, payload_hash: "legacy" });
  const issue = await s.flow.preview("issue", issueInput({ couponNo: "800" }), ALL);
  assert.equal(issue.approvable, false);
  assert.match(issue.blocked.join(), /unresolved coupon create approval/);
  await assert.rejects(s.flow.execute(issue.actionId, ALL), { code: "NOT_APPROVED" });
  // A reservation that predated this check must also fail at the gateway.
  const issueId = await approved(s);
  const issueDispatchKey = "issue:800:goflvotus";
  s.flow.db.prepare(`INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated)
    VALUES (?, ?, 0, '{}', 'POST', '/api/coupon-writer/coupons/800/issues', '{}', 'fixture-hash', 'reserved', ?)`)
    .run(issueDispatchKey, issueId, NOW);
  assert.equal(claimDispatch(s.flow.db, issueDispatchKey, "fixture-hash", NOW), false);
  const repeated = await s.flow.preview("create", { campaignId: "different-campaign", spec: manual }, ALL);
  assert.match(repeated.blocked.join(), /server record.*mismatch/);
  s.flow.db.prepare("UPDATE items SET status = 'verified' WHERE key = ?").run(legacyKey);
  s.fake.state.listFails = true;
  assert.equal((await s.flow.verify(id, ALL)).outcome, "UNVERIFIED", "old VERIFIED cannot survive an unsuccessful reread");
  assert.equal(s.fake.state.dispatched.length, 0);
});

test("STEP 1-A an approved but unsent legacy create requires a fresh preview", async t => {
  const s = setup(t);
  const id = await approved(s, "create", create());
  const view = approvalView(s.flow.db, id, { now: s.clock.now });
  view.terms.request.issue_limit = "T";
  view.terms.request.issue_max_count = 1;
  s.flow.db.prepare("UPDATE actions SET terms = ? WHERE id = ?").run(JSON.stringify(view.terms), id);
  await assert.rejects(s.flow.execute(id, ALL), error => error.code === "CONFLICT" && /new approval/.test(error.message));
  assert.equal(s.flow.db.prepare("SELECT consumed FROM actions WHERE id = ?").get(id).consumed, 0);
  assert.equal(s.fake.state.dispatched.length, 0);
});

test("new creation with a discount mismatch blocks member issue, while verified creation permits it", async t => {
  for (const [benefit, field, wrongValue] of [
    [{ type: "RATE", percent: 10 }, "benefit_percentage", "9"],
    [{ type: "AMOUNT", amount: 5000 }, "benefit_price", "4900"]
  ]) {
    const s = setup(t, { onDispatch: async (item, state) => {
      if (item.path.endsWith("/issues")) return null;
      state.created.push({ ...cafe24Row(item.body.request), coupon_no: "800", issue_status: "active",
        issue_member_group_no: null, [field]: wrongValue });
      return { outcome: "submitted", couponNo: "800" };
    } });
    const id = await approved(s, "create", { campaignId: "new-create", spec: { ...spec, benefit } });
    const mismatch = await s.flow.execute(id, ALL);
    assert.equal(mismatch.items[0].status, "mismatch");
    const input = issueInput({ couponNo: "800" });
    const blocked = await s.flow.preview("issue", input, ALL);
    assert.equal(blocked.approvable, false);
    assert.match(blocked.blocked.join(), /unresolved .*create approval/);
    assert.equal(s.fake.state.dispatched.length, 1);
    s.fake.state.created[0][field] = benefit.percent ?? benefit.amount;
    assert.equal((await s.flow.verify(id, ALL)).outcome, "VERIFIED");
    assert.equal((await s.flow.execute(await approved(s, "issue", input), ALL)).outcome, "VERIFIED");
    assert.equal(s.fake.state.dispatched.length, 2);
  }
});

test("lost creation response blocks a new same-name coupon at preview, execute and gateway, not an older coupon", async t => {
  const s = setup(t, {
    coupon: activeCoupon({ coupon_name: spec.name }),
    onDispatch: async (item, state) => {
      if (item.path.endsWith("/issues")) return null;
      state.created.push({ ...cafe24Row(item.body.request), coupon_no: "800", issue_status: "active", issue_member_group_no: null });
      state.listFails = true;
      return { outcome: "uncertain" };
    }
  });
  const id = await approved(s, "create", create("lost-new-create"));
  assert.equal((await s.flow.execute(id, ALL)).items[0].status, "uncertain");

  const input = issueInput({ couponNo: "800" });
  for (const status of ["uncertain", "submitted", "dispatching", "mismatch"]) {
    s.flow.db.prepare("UPDATE items SET status = ? WHERE action_id = ?").run(status, id);
    assert.equal((await s.flow.preview("issue", input, ALL)).approvable, false, status);
  }

  // Simulate an issue approval and reservation already in storage when the create became unresolved.
  s.flow.db.prepare("UPDATE items SET status = 'verified' WHERE action_id = ?").run(id);
  const pending = await approved(s, "issue", input);
  const reserved = await approved(s, "issue", input);
  const issueKey = "issue:800:goflvotus";
  const issuePath = "/api/coupon-writer/coupons/800/issues";
  const body = { member_id: "goflvotus" };
  const hash = payloadHash("POST", issuePath, body);
  s.flow.db.prepare(`INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated)
    VALUES (?, ?, 0, ?, 'POST', ?, ?, ?, 'reserved', ?)`)
    .run(issueKey, reserved, JSON.stringify({ couponNo: "800", memberId: "goflvotus" }), issuePath, JSON.stringify(body), hash, NOW);
  s.flow.db.prepare("UPDATE items SET status = 'uncertain' WHERE action_id = ?").run(id);
  const reservedRequest = { method: "POST", headers: { authorization: `Basic ${Buffer.from("coupon:fixture-secret-123").toString("base64")}`, "x-coupon-action-key": issueKey },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } };
  const reply = { writeHead(status) { this.status = status; }, end() {} };
  await handleCouponWriteRequest(reservedRequest, reply, new URL(issuePath, "http://fixture"), {
    credential: "coupon:fixture-secret-123", otherCredentials: [], enabled: true,
    claim: (key, payload) => claimDispatch(s.flow.db, key, payload, NOW),
    cafe24Write: async () => assert.fail("unresolved creation reached Cafe24")
  });
  assert.equal(reply.status, 409);
  await assert.rejects(s.flow.execute(pending, ALL), /unresolved .*create approval/);
  assert.equal(s.fake.state.dispatched.length, 1);
  assert.equal((await s.flow.execute(await approved(s), ALL)).outcome, "VERIFIED", "older same-name administrator coupon remains eligible");
});

test("issue: re-verifies a saved HTTP 201 coupon-keyed count after the ledger catches up", async t => {
  const couponNo = "6086947403800001310";
  const issueNo = "6086947427401826960";
  const response = { outcome: "submitted", httpStatus: 201, count: { [couponNo]: 1 } };
  const s = setup(t, { coupon: activeCoupon({ coupon_no: couponNo }), onDispatch: async () => response });
  const id = await approved(s, "issue", issueInput({ couponNo }));
  assert.equal((await s.flow.execute(id, ALL)).items[0].status, "mismatch");
  const reserved = () => s.flow.db.prepare("SELECT body, payload_hash FROM items WHERE action_id = ?").get(id);
  const originalReservation = reserved();
  const originalAudit = s.flow.auditLog(id);

  s.fake.state.ledger[`${couponNo}:goflvotus`] = [issueNo];
  const verified = await s.flow.verify(id, ALL);
  assert.equal(verified.outcome, "VERIFIED");
  const { verification, ...savedResponse } = verified.items[0].result;
  assert.deepEqual(savedResponse, response);
  assert.equal(verification.issueNo, issueNo);
  assert.deepEqual(reserved(), originalReservation);
  assert.deepEqual(s.flow.auditLog(id).slice(0, originalAudit.length), originalAudit);
  assert.equal(s.fake.state.dispatched.length, 1);
});

test("issue: only an exact single numeric count can verify a submitted response", async t => {
  for (const [label, count, expected] of [
    ["numeric one", 1, "verified"],
    ["different coupon", { 123: 1 }, "mismatch"],
    ["extra coupon", { [COUPON]: 1, 123: 1 }, "mismatch"],
    ["multiple for target", { [COUPON]: 2 }, "mismatch"],
    ["multiple numeric", 2, "mismatch"],
    ["zero", { [COUPON]: 0 }, "mismatch"],
    ["nested string", { [COUPON]: "1" }, "mismatch"],
    ["string", "1", "mismatch"],
    ["boolean", true, "mismatch"],
    ["array", [1], "mismatch"],
    ["null", null, "mismatch"],
    ["missing", undefined, "mismatch"]
  ]) {
    const s = setup(t, { onDispatch: async (_item, state) => {
      state.ledger[issueKey] = ["9001"];
      return { outcome: "submitted", httpStatus: 201, count };
    } });
    assert.equal((await s.flow.execute(await approved(s), ALL)).items[0].status, expected, label);
  }
});

const downloadSpec = { ...spec, issuanceType: "DOWNLOAD", showProductDetail: true, maxIssueCount: 4,
  allowSameMemberReissue: true, maxIssueCountByUser: 2, memberGradeNo: 1,
  products: { mode: "INCLUDE", ids: [123] }, categories: { mode: "EXCLUDE", ids: [456] } };

test("D/M create sends explicit visibility, separate limits and documented list types", () => {
  const { request } = buildCreateRequest(downloadSpec);
  assert.deepEqual([request.issue_type, request.issue_sub_type, request.show_product_detail, request.issue_reserved], ["D", "M", "T", "F"]);
  assert.deepEqual([request.issue_limit, request.issue_max_count, request.same_user_reissue, request.issue_max_count_by_user, request.issue_member_group_no],
    ["T", 4, "T", 2, 1]);
  assert.deepEqual([request.available_product_list, request.available_category_list], [["123"], ["456"]]);
  for (const changes of [{ maxIssueCount: 0 }, { maxIssueCount: 1000 }, { maxIssueCountByUser: 5 },
    { allowSameMemberReissue: false }, { memberGradeNo: 0 }, { showProductDetail: undefined },
    { issuanceType: "A/J" }, { issuanceType: "D/N" }]) assert.throws(() => buildCreateRequest({ ...downloadSpec, ...changes }));
});

test("D/M requires approval, verifies visibility and limits, and blocks duplicate create and target issue", async t => {
  const input = { campaignId: "test-download", spec: downloadSpec };
  const s = setup(t, { onDispatch: async (item, state) => {
    state.created.push({ ...cafe24Row(item.body.request), coupon_no: "800", issue_status: "active", show_product_detail: "F" });
    delete state.created[0].issue_max_count;
    return { outcome: "submitted", httpStatus: 201, couponNo: "800" };
  } }, { downloadWritesEnabled: () => true });
  const p = await s.flow.preview("create", input, ALL);
  assert.equal(p.approvable, true);
  await assert.rejects(s.flow.execute(p.actionId, ALL));
  operatorApproves(s, p.actionId);
  const report = await s.flow.execute(p.actionId, ALL);
  assert.equal(report.items[0].status, "mismatch");
  assert.ok(report.items[0].result.verification.missingFields.includes("issue_max_count"));
  assert.ok(report.items[0].result.verification.diff.some(d => d.field === "show_product_detail"));
  s.fake.state.created[0].show_product_detail = "T";
  assert.notEqual((await s.flow.verify(p.actionId, ALL)).outcome, "VERIFIED");
  s.fake.state.created[0].issue_max_count = [4];
  assert.notEqual((await s.flow.verify(p.actionId, ALL)).outcome, "VERIFIED");
  s.fake.state.created[0].issue_max_count = 4;
  s.fake.state.created[0].issue_member_group_no_list = ["1", "2"];
  assert.notEqual((await s.flow.verify(p.actionId, ALL)).outcome, "VERIFIED");
  s.fake.state.created[0].issue_member_group_no_list = ["1"];
  assert.equal((await s.flow.verify(p.actionId, ALL)).outcome, "VERIFIED");
  assert.equal((await s.flow.preview("create", input, ALL)).approvable, false);
  assert.equal((await s.flow.preview("issue", issueInput({ couponNo: "800" }), ALL)).approvable, false);
  assert.equal(s.fake.state.dispatched.length, 1);
});

test("D/M dispatch validates the request, records Cafe24 422 once, and cannot replay it", async t => {
  const path = "/api/coupon-writer/coupons";
  const credential = "coupon-writer:fixture-secret-123";
  const calls = [];
  let downloadEnabled;
  let s;
  const send = async (item, body = item.body) => {
    const req = { method: item.method, headers: { authorization: `Basic ${Buffer.from(credential).toString("base64")}`,
      "x-coupon-action-key": item.key }, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } };
    const res = { writeHead(status) { this.status = status; }, end(text) { this.body = JSON.parse(text); } };
    await handleCouponWriteRequest(req, res, new URL(item.path, "http://fixture"), {
      credential, enabled: true, downloadWritesEnabled: downloadEnabled,
      claim: (key, hash, downloadAllowed) => claimDispatch(s.flow.db, key, hash, NOW, downloadAllowed),
      cafe24Write: async (...args) => { calls.push(args); return { status: 422, body: { error: { message: "fixture rejection" } } }; }
    });
    return res;
  };
  s = setup(t, { onDispatch: async item => {
    assert.equal((await send(item, { request: { ...item.body.request, issue_sub_type: "N" } })).status, 400);
    assert.equal((await send(item, { request: { ...item.body.request, issue_max_count: 0 } })).status, 400);
    assert.equal((await send(item, { request: { ...item.body.request, issue_member_group_no: 0 } })).status, 400);
    assert.equal((await send(item)).status, 503, "a previously reserved create is blocked at the gateway by default");
    const hash = payloadHash(item.method, item.path, item.body);
    assert.equal(claimDispatch(s.flow.db, item.key, hash, NOW), false, "the reservation claim also fails closed");
    assert.equal(calls.length, 0);
    downloadEnabled = true;
    const response = await send(item);
    assert.equal((await send(item)).status, 409);
    return response.body;
  } }, { downloadWritesEnabled: () => true });
  const input = { campaignId: "test-download-422", spec: { ...downloadSpec, showProductDetail: false } };
  const id = await approved(s, "create", input);
  const result = await s.flow.execute(id, ALL);
  assert.equal(result.items[0].status, "failed");
  assert.equal(result.items[0].result.httpStatus, 422);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ["POST", "/coupons", { shop_no: 1, request: buildCreateRequest(input.spec).request }]);
  await assert.rejects(s.flow.execute(id, ALL));
  assert.equal((await s.flow.preview("create", input, ALL)).approvable, false);

  // Even a reservation with a matching payload hash and an approved action cannot dispatch a D/M issue.
  const issuePath = `${path}/800/issues`;
  const issue = { key: "issue:800:goflvotus", method: "POST", path: issuePath, body: { member_id: "goflvotus" } };
  const issueId = await approved(s);
  s.flow.db.prepare("UPDATE actions SET state = 'executing', consumed = 1, terms = ? WHERE id = ?")
    .run(JSON.stringify({ coupon: { download: { showProductDetail: "F" } } }), issueId);
  s.flow.db.prepare(`INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated)
    VALUES (?, ?, 0, '{}', 'POST', ?, ?, ?, 'reserved', ?)`)
    .run(issue.key, issueId, issuePath, JSON.stringify(issue.body), payloadHash("POST", issuePath, issue.body), NOW);
  assert.equal((await send(issue)).status, 409);
  const restart = { key: "status:800", method: "PUT", path: `${path}/800`, body: { status: "restart" } };
  s.flow.db.prepare(`INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated)
    VALUES (?, ?, 1, '{}', 'PUT', ?, ?, ?, 'reserved', ?)`)
    .run(restart.key, issueId, restart.path, JSON.stringify(restart.body), payloadHash("PUT", restart.path, restart.body), NOW);
  downloadEnabled = false;
  assert.equal((await send(restart)).status, 409);
  assert.equal(calls.length, 1);
  const pause = { ...restart, body: { status: "pause" } };
  s.flow.db.prepare("UPDATE items SET body = ?, payload_hash = ? WHERE key = ?")
    .run(JSON.stringify(pause.body), payloadHash("PUT", pause.path, pause.body), pause.key);
  assert.equal((await send(pause)).body.httpStatus, 422, "a reserved pause can reach the adapter with D/M off");
  assert.deepEqual(calls[1], ["PUT", "/coupons/800", { shop_no: 1, request: { status: "pause" } }]);
});

test("D/M defaults off and a prior approval cannot execute after the flag is turned off", async t => {
  const input = { campaignId: "download-switch", spec: downloadSpec };
  const off = setup(t);
  assert.equal((await off.flow.preview("create", input, ALL)).approvable, false);
  assert.equal(off.fake.state.dispatched.length, 0);
  let enabled = true;
  const s = setup(t, {}, { downloadWritesEnabled: () => enabled });
  const id = await approved(s, "create", input);
  const snapshot = () => s.flow.db.prepare("SELECT terms, request_hash, state, consumed FROM actions WHERE id = ?").get(id);
  const before = snapshot(), audit = s.flow.auditLog(id);
  enabled = false;
  await assert.rejects(s.flow.execute(id, ALL), { code: "WRITES_DISABLED" });
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(s.flow.auditLog(id), audit);
  assert.equal(s.fake.state.dispatched.length, 0);
});

test("D/M partial read permits separate pause only for the exact coupon, preserving its create evidence", async t => {
  let enabled = true;
  const s = setup(t, { onDispatch: async (item, state) => {
    if (item.method === "PUT") {
      state.created[0].issue_status = "stopped";
      return { outcome: "submitted", httpStatus: 200 };
    }
    const row = { ...cafe24Row(item.body.request), coupon_no: "800", issue_status: "active", show_product_detail: "F" };
    delete row.benefit_percentage;
    delete row.issue_max_count;
    state.created.push(row);
    return { outcome: "submitted", httpStatus: 201, couponNo: "800" };
  } }, { downloadWritesEnabled: () => enabled });
  const createId = await approved(s, "create", { campaignId: "download-pause", spec: { ...downloadSpec, benefit: { type: "RATE", percent: 10 } } });
  assert.equal((await s.flow.execute(createId, ALL)).items[0].status, "mismatch");
  const creation = () => ({
    action: s.flow.db.prepare("SELECT * FROM actions WHERE id = ?").get(createId),
    item: s.flow.db.prepare("SELECT * FROM items WHERE action_id = ?").get(createId),
    audit: s.flow.auditLog(createId)
  });
  const original = creation();
  enabled = false;
  const request = { couponNo: "800", campaignId: "separate-pause", status: "pause" };
  const readCoupon = s.fake.adapter.readCoupon;
  s.fake.adapter.readCoupon = async () => ({ ...s.fake.state.created[0], coupon_no: "801" });
  assert.equal((await s.flow.preview("status", request, ALL)).approvable, false);
  s.fake.adapter.readCoupon = readCoupon;
  const p = await s.flow.preview("status", request, ALL);
  assert.equal(p.approvable, true);
  assert.ok(p.terms.unverifiedConditions.includes("discount rate"));
  assert.ok(p.terms.unverifiedConditions.includes("issue_max_count"));
  await assert.rejects(s.flow.execute(p.actionId, ALL), { code: "NOT_APPROVED" });
  operatorApproves(s, p.actionId);
  assert.equal((await s.flow.execute(p.actionId, ALL)).outcome, "VERIFIED");
  assert.deepEqual(s.fake.state.dispatched.map(d => [d.method, d.path]), [
    ["POST", "/api/coupon-writer/coupons"], ["PUT", "/api/coupon-writer/coupons/800"]
  ]);
  assert.deepEqual(creation(), original);
  assert.equal((await s.flow.preview("status", { ...request, status: "restart" }, ALL)).approvable, false);
  s.fake.adapter.readCoupon = async () => ({
    ...cafe24Row(buildCreateRequest(downloadSpec).request), coupon_no: "800", issue_status: "stopped", issue_sub_type: null
  });
  const ambiguous = await s.flow.preview("status", { ...request, status: "restart" }, ALL);
  assert.match(ambiguous.blocked.join(), /restart eligibility is UNVERIFIED/);
  assert.equal(s.fake.state.dispatched.length, 2);
});

test("RATE create fixes a numeric no-cut unit with or without a cap and leaves AMOUNT unchanged", () => {
  for (const cap of [undefined, 30000]) {
    const benefit = { type: "RATE", percent: 10, maxDiscount: cap };
    const { request } = buildCreateRequest({ ...spec, benefit });
    assert.deepEqual(request.discount_rate, { benefit_percentage: 10, benefit_percentage_round_unit: 0.1,
      ...(cap === undefined ? {} : { benefit_percentage_max_price: cap }) });
    assert.throws(() => buildCreateRequest({ ...spec, benefit: { ...benefit, roundUnit: 0.1 } }), /fixed at 0\.1/);
  }
  const { request } = buildCreateRequest(spec);
  assert.deepEqual(request.discount_amount, { benefit_price: 5000 });
  assert.equal(Object.hasOwn(request, "discount_rate"), false);
});

test("RATE gateway sends numeric no-cut unit once and GET verification detects missing or changed terms", async t => {
  const credential = "coupon-writer:fixture-secret-unit";
  const calls = [];
  const s = setup(t, { onDispatch: async (item, state) => {
    const send = async request => {
      const req = { method: item.method, headers: { authorization: `Basic ${Buffer.from(credential).toString("base64")}`,
        "x-coupon-action-key": item.key }, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ request })); } };
      const res = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
      await handleCouponWriteRequest(req, res, new URL(item.path, "http://fixture"), {
        credential, enabled: true, claim: (key, hash) => claimDispatch(s.flow.db, key, hash, NOW),
        cafe24Write: async (method, path, body) => {
          calls.push({ method, path, body });
          state.created.push({ ...cafe24Row(body.request), coupon_no: "800", benefit_percentage_round_unit: "0.1" });
          return { status: 201, body: { coupon: { coupon_no: "800" } } };
        }
      });
      return res;
    };
    const { request } = item.body;
    for (const roundUnit of [undefined, 1, "0.1", null]) {
      const r = { ...request, discount_rate: { ...request.discount_rate, benefit_percentage_round_unit: roundUnit } };
      assert.equal((await send(r)).status, 400, String(roundUnit));
    }
    assert.equal(calls.length, 0);
    return (await send(request)).body;
  } });
  const id = await approved(s, "create", { campaignId: "rate-unit", spec: { ...spec,
    benefit: { type: "RATE", percent: 10, maxDiscount: 30000 } } });
  assert.equal((await s.flow.execute(id, ALL)).outcome, "VERIFIED");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.request.discount_rate, { benefit_percentage: 10, benefit_percentage_round_unit: 0.1,
    benefit_percentage_max_price: 30000 });

  for (const [field, value] of [["benefit_percentage_round_unit", undefined], ["benefit_percentage_round_unit", 1],
    ["benefit_percentage", 9], ["benefit_percentage_max_price", 20000]]) {
    const readBack = { ...s.fake.state.created[0], [field]: value };
    if (value === undefined) delete readBack[field];
    const { missing, diff } = verifyFields(readBack, calls[0].body.request);
    assert.ok(missing.includes(field) || diff.some(d => d.field === field), field);
  }
});

test("legacy RATE create holds survive adding the round unit without changing original evidence", async t => {
  for (const status of ["uncertain", "submitted", "mismatch", "dispatching"]) {
    const s = setup(t);
    const rate = { ...spec, benefit: { type: "RATE", percent: 10, maxDiscount: 30000 } };
    const request = buildCreateRequest(rate).request;
    delete request.discount_rate.benefit_percentage_round_unit;
    const id = await approved(s, "create", { campaignId: "legacy-rate", spec: rate });
    // Reconstruct the pre-STEP 09 reservation with the historical nested shape.
    const saved = s.flow.db.prepare("SELECT terms FROM actions WHERE id = ?").get(id);
    const terms = { ...JSON.parse(saved.terms), request };
    const body = { request };
    const path = "/api/coupon-writer/coupons";
    const key = `create:${sha256(JSON.stringify(request))}`;
    s.flow.db.prepare("UPDATE actions SET terms = ?, request_hash = ? WHERE id = ?")
      .run(JSON.stringify(terms), sha256(JSON.stringify(terms)), id);
    s.flow.db.prepare(`INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated)
      VALUES (?, ?, 0, '{}', 'POST', ?, ?, ?, ?, ?)`).run(key, id, path, JSON.stringify(body), payloadHash("POST", path, body), status, NOW);
    const evidence = () => [
      s.flow.db.prepare("SELECT * FROM actions WHERE id = ?").get(id),
      s.flow.db.prepare("SELECT * FROM items WHERE key = ?").get(key),
      s.flow.auditLog(id)
    ];
    const before = evidence();
    const same = await s.flow.preview("create", { campaignId: "another-rate", spec: rate }, ALL);
    assert.equal(same.approvable, false, status);
    assert.match(same.blocked.join(), new RegExp(status));
    assert.equal(same.terms.request.discount_rate.benefit_percentage_round_unit, 0.1);

    for (const benefit of [{ ...rate.benefit, percent: 11 }, { ...rate.benefit, maxDiscount: 31000 }, spec.benefit]) {
      const different = await s.flow.preview("create", { campaignId: "different", spec: { ...rate, benefit } }, ALL);
      assert.equal(different.approvable, true, JSON.stringify(benefit));
    }
    assert.deepEqual(evidence(), before);
    assert.equal(s.fake.state.dispatched.length, 0);
  }
});

// STEP 10: GARAGE SALE receipt coupon. available_amount_type is documented for POST /coupons (2026-06-01 and 2026-09-01):
// E = payment amount before other discounts (coupons excluded), I = after them; default E.
const garage = { name: "GARAGE SALE RECEIPT 10%", benefit: { type: "RATE", percent: 10 }, availablePeriod: { type: "DAYS_FROM_ISSUE", days: 90 },
  sites: ["WEB", "MOBILE"], maxUsesPerOrder: 1, amountBasis: "AFTER_DISCOUNT" };
const GARAGE_REQUEST = { issue_type: "M", issue_sub_type: "M", send_sms_for_issue: "F", send_email_for_issue: "F", use_notification_when_login: "F",
  available_amount_type: "I", coupon_name: "GARAGE SALE RECEIPT 10%", benefit_type: "B",
  discount_rate: { benefit_percentage: 10, benefit_percentage_round_unit: 0.1 }, available_period_type: "R", available_day_from_issued: 90,
  available_site: ["W", "M"], available_price_type: "U", available_scope: "O", available_product: "U", available_category: "U",
  available_coupon_count_by_order: 1 };

test("STEP 10 GARAGE spec builds the exact M/M RATE request with available_amount_type I, no cap and no-cut 0.1", () => {
  const { request, unsupported } = buildCreateRequest(garage, { now: NOW });
  assert.deepEqual(request, GARAGE_REQUEST);
  assert.deepEqual(unsupported, []);
  assert.ok(Object.keys(request).every(k => CREATE_FIELDS.has(k)));
  assert.equal(buildCreateRequest({ ...garage, amountBasis: "BEFORE_DISCOUNT" }).request.available_amount_type, "E");
  const { amountBasis, ...legacy } = garage;
  assert.equal(Object.hasOwn(buildCreateRequest(legacy).request, "available_amount_type"), false, "omitted = not sent, as before");
  for (const bad of ["I", "after", null, true]) assert.throws(() => buildCreateRequest({ ...garage, amountBasis: bad }), /BEFORE_DISCOUNT or AFTER_DISCOUNT/);
  assert.throws(() => buildCreateRequest({ ...garage, issuanceType: "DOWNLOAD", showProductDetail: false, maxIssueCount: 10,
    allowSameMemberReissue: false }), /only supported for M\/M/);
  // Local arithmetic for the 50% garage item only (not a checkout result): 210,000 -> sale 105,000 -> 10% of the I basis.
  const sale = 210_000 * 0.5;
  const discount = Math.floor(sale * request.discount_rate.benefit_percentage / 100 / request.discount_rate.benefit_percentage_round_unit) * request.discount_rate.benefit_percentage_round_unit;
  assert.deepEqual([sale, discount, sale - discount], [105_000, 10_500, 94_500]);
});

test("STEP 10 gateway accepts only E/I on M/M; GET verification checks available_amount_type", async t => {
  const credential = "coupon-writer:fixture-secret-basis";
  const calls = [];
  const s = setup(t, { onDispatch: async (item, state) => {
    const send = async request => {
      const req = { method: item.method, headers: { authorization: `Basic ${Buffer.from(credential).toString("base64")}`,
        "x-coupon-action-key": item.key }, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ request })); } };
      const res = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
      await handleCouponWriteRequest(req, res, new URL(item.path, "http://fixture"), {
        credential, enabled: true, claim: (key, hash) => claimDispatch(s.flow.db, key, hash, NOW),
        cafe24Write: async (method, path, body) => {
          calls.push(body);
          state.created.push({ ...cafe24Row(body.request), coupon_no: "810", benefit_percentage_round_unit: "0.1" });
          return { status: 201, body: { coupon: { coupon_no: "810" } } };
        }
      });
      return res;
    };
    for (const basis of ["X", "i", 1, null]) assert.equal((await send({ ...item.body.request, available_amount_type: basis })).status, 400, String(basis));
    assert.equal((await send({ ...item.body.request, issue_type: "D", show_product_detail: "F", issue_reserved: "F", issue_limit: "T",
      issue_max_count: 1, same_user_reissue: "F" })).status, 400, "D/M with available_amount_type");
    assert.equal(calls.length, 0);
    return (await send(item.body.request)).body;
  } });
  const r = await s.flow.execute(await approved(s, "create", { campaignId: "garage-basis", spec: garage }), ALL);
  assert.equal(r.outcome, "VERIFIED", JSON.stringify(r.items[0].result));
  assert.deepEqual(calls, [{ shop_no: 1, request: GARAGE_REQUEST }]);
  for (const [value, missing] of [["E", false], [undefined, true]]) {
    const row = { ...s.fake.state.created[0], available_amount_type: value };
    if (value === undefined) delete row.available_amount_type;
    const v = verifyFields(row, GARAGE_REQUEST);
    assert.ok(missing ? v.missing.includes("available_amount_type") : v.diff.some(d => d.field === "available_amount_type"));
  }
});

test("STEP 10 an older unresolved create without available_amount_type still blocks the same coupon; evidence unchanged", async t => {
  for (const status of ["failed", "uncertain", "submitted", "mismatch", "dispatching"]) {
    const s = setup(t);
    const { amountBasis, ...old } = garage;
    const id = await approved(s, "create", { campaignId: "garage-old", spec: old });
    const request = buildCreateRequest(old, { now: NOW }).request;
    const body = { request };
    const path = "/api/coupon-writer/coupons";
    const key = `create:${sha256(JSON.stringify(request))}`;
    s.flow.db.prepare(`INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated)
      VALUES (?, ?, 0, '{}', 'POST', ?, ?, ?, ?, ?)`).run(key, id, path, JSON.stringify(body), payloadHash("POST", path, body), status, NOW);
    const evidence = () => [s.flow.db.prepare("SELECT * FROM actions WHERE id = ?").get(id), s.flow.db.prepare("SELECT * FROM items WHERE key = ?").get(key), s.flow.auditLog(id)];
    const before = evidence();
    for (const basis of ["AFTER_DISCOUNT", "BEFORE_DISCOUNT"]) {
      const same = await s.flow.preview("create", { campaignId: "garage-new", spec: { ...garage, amountBasis: basis } }, ALL);
      assert.equal(same.approvable, false, `${status} ${basis}`);
      assert.match(same.blocked.join(), new RegExp(status));
    }
    const omitted = await s.flow.preview("create", { campaignId: "garage-new", spec: old }, ALL);
    assert.equal(omitted.approvable, false, `${status} omitted`);
    const other = await s.flow.preview("create", { campaignId: "garage-new", spec: { ...garage, availablePeriod: { type: "DAYS_FROM_ISSUE", days: 60 } } }, ALL);
    assert.equal(other.approvable, true, "a different condition is a different request");
    assert.deepEqual(evidence(), before);
    assert.equal(s.fake.state.dispatched.length, 0);
  }
});

test("STEP 10 a changed available_amount_type after an issue approval blocks the issue", async t => {
  const s = setup(t, { coupon: activeCoupon({ available_amount_type: "I" }) });
  const id = await approved(s);
  assert.equal(approvalView(s.flow.db, id, { now: s.clock.now }).terms.coupon.amountBasis, "I");
  s.fake.state.coupon.available_amount_type = "E";
  await assert.rejects(s.flow.execute(id, ALL), e => /changed after approval/.test(e.message));
  assert.equal(s.fake.state.dispatched.length, 0);
});

test("STEP 10 an unresolved create with an explicit basis blocks a same-condition request that omits it, and vice versa", async t => {
  const { amountBasis, ...omitted } = garage;
  for (const [first, second] of [[garage, omitted], [{ ...garage, amountBasis: "BEFORE_DISCOUNT" }, omitted], [omitted, garage]]) {
    const s = setup(t, { onDispatch: async () => ({ outcome: "uncertain", httpStatus: null }) });
    const id = await approved(s, "create", { campaignId: "garage-first", spec: first });
    await s.flow.execute(id, ALL);
    const before = [s.flow.db.prepare("SELECT * FROM actions WHERE id = ?").get(id), s.flow.db.prepare("SELECT * FROM items WHERE action_id = ?").all(id)];
    const again = await s.flow.preview("create", { campaignId: "garage-second", spec: second }, ALL);
    assert.equal(again.approvable, false, JSON.stringify([first.amountBasis, second.amountBasis]));
    assert.match(again.blocked.join(), /never resent/);
    assert.deepEqual([s.flow.db.prepare("SELECT * FROM actions WHERE id = ?").get(id), s.flow.db.prepare("SELECT * FROM items WHERE action_id = ?").all(id)], before);
    assert.equal(s.fake.state.dispatched.length, 1);
  }
});

test("STEP 10 the coupon read route returns available_amount_type, so create verification can compare it", async () => {
  const { handleCouponReadRequest } = await import("../scripts/coupon-read-api.mjs");
  const credential = "coupon-reader:0123456789abcdef-strong";
  const res = { writeHead(status) { this.status = status; }, end(text) { this.body = JSON.parse(text); } };
  await handleCouponReadRequest({ method: "GET", headers: { authorization: `Basic ${Buffer.from(credential).toString("base64")}` } }, res,
    new URL("http://x/api/coupon-director/coupons"), { credential, otherCredentials: [],
      cafe24Get: async () => ({ coupons: [{ coupon_no: "810", available_amount_type: "I", secret_field: "x" }] }) });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.coupons, [{ coupon_no: "810", available_amount_type: "I" }]);
});

// STEP 10 concurrency: two approved create actions whose duplicate checks both pass before either reserves. The before-list
// read in execute (adapter.listCoupons) is held until both executions reach it, so both checks run on an empty items table.
test("STEP 10 concurrent creates: omitted basis vs I, either order, at most one Cafe24 POST; the loser is blocked before sending", async t => {
  const { amountBasis, ...omitted } = garage;
  for (const [first, second] of [[omitted, garage], [garage, omitted], [garage, garage], [omitted, omitted]]) {
    const s = setup(t);
    const list = s.fake.adapter.listCoupons;
    let waiting = [];
    s.fake.adapter.listCoupons = async () => {
      if (waiting === null) return list();
      await new Promise(resolve => { waiting.push(resolve); if (waiting.length === 2) { const all = waiting; waiting = null; all.forEach(r => r()); } });
      return list();
    };
    const a = await approved(s, "create", { campaignId: "garage-a", spec: first });
    const b = await approved(s, "create", { campaignId: "garage-b", spec: second });
    const results = await Promise.allSettled([s.flow.execute(a, ALL), s.flow.execute(b, ALL)]);
    const label = JSON.stringify([first.amountBasis ?? null, second.amountBasis ?? null]);
    assert.equal(s.fake.state.dispatched.length, 1, `${label}: at most one Cafe24 POST`);
    assert.deepEqual(results.map(r => r.status), ["fulfilled", "rejected"], label);
    assert.equal(results[0].value.outcome, "VERIFIED", label);
    assert.equal(results[1].reason.code, "CONFLICT", label);
    const loser = s.flow.db.prepare("SELECT * FROM actions WHERE id = ?").get(b);
    assert.deepEqual([loser.state, loser.consumed, loser.approver], ["blocked", 1, "samplas-operator"], label);
    assert.equal(s.flow.db.prepare("SELECT COUNT(*) n FROM items WHERE action_id = ?").get(b).n, 0, `${label}: loser reserved nothing`);
    assert.deepEqual(s.flow.auditLog(b).map(e => e.event), ["previewed", "approved", "consumed", "execute_blocked"], label);
    const winner = s.flow.db.prepare("SELECT * FROM items WHERE action_id = ?").all(a);
    assert.equal(winner.length, 1);
    assert.equal(winner[0].payload_hash, payloadHash(winner[0].method, winner[0].path, JSON.parse(winner[0].body)), "stored payload and hash kept");
    assert.deepEqual(JSON.parse(winner[0].body).request, buildCreateRequest(first, { now: NOW }).request);
  }
});

test("STEP 10 concurrent creates: explicit E and I stay different requests (comparison policy unchanged)", async t => {
  const s = setup(t);
  const list = s.fake.adapter.listCoupons;
  let waiting = [];
  s.fake.adapter.listCoupons = async () => {
    if (waiting === null) return list();
    await new Promise(resolve => { waiting.push(resolve); if (waiting.length === 2) { const all = waiting; waiting = null; all.forEach(r => r()); } });
    return list();
  };
  const a = await approved(s, "create", { campaignId: "garage-i", spec: garage });
  const b = await approved(s, "create", { campaignId: "garage-e", spec: { ...garage, amountBasis: "BEFORE_DISCOUNT" } });
  await Promise.allSettled([s.flow.execute(a, ALL), s.flow.execute(b, ALL)]);
  assert.deepEqual(s.fake.state.dispatched.map(d => d.body.request.available_amount_type), ["I", "E"]);
  for (const id of [a, b]) assert.equal(s.flow.auditLog(id).some(e => e.event === "execute_blocked"), false);
});

// STEP 11: a create Cafe24 definitely refused (HTTP 422 required field) can be released without the 24-hour wait, only after a
// complete coupon-list re-read shows no coupon of that name; admin evidence and passkey approval still apply.
const ROUND_UNIT_422 = { ok: false, outcome: "rejected", httpStatus: 422,
  error: "[Benefit Percentage Round Unit] is a required field. (parameter.discount_rate.benefit_percentage_round_unit)" };
// The live case: a RATE create built before STEP 09 (no round unit) refused by Cafe24 with 422.
function failedLegacyCreate(s, { status = "failed", result = ROUND_UNIT_422, kindSpec } = {}) {
  return (async () => {
    const rate = kindSpec ?? { ...garage, name: "GARAGE SALE RECEIPT 10% (live 422)" };
    const id = await approved(s, "create", { campaignId: "garage-live", spec: rate });
    const request = buildCreateRequest(rate, { now: NOW }).request;
    delete request.discount_rate.benefit_percentage_round_unit;
    const body = { request };
    const path = "/api/coupon-writer/coupons";
    const key = `create:${sha256(JSON.stringify(request))}`;
    s.flow.db.prepare("UPDATE actions SET consumed = 1, state = 'done' WHERE id = ?").run(id);
    s.flow.db.prepare(`INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, result, updated)
      VALUES (?, ?, 0, ?, 'POST', ?, ?, ?, ?, ?, ?)`).run(key, id, JSON.stringify({ name: request.coupon_name, before: [COUPON], reservedAt: s.clock.now }),
      path, JSON.stringify(body), payloadHash("POST", path, body), status, JSON.stringify(result), s.clock.now);
    return { id, key, rate, failedAt: s.clock.now };
  })();
}

test("STEP 11 live 422 (round unit missing): immediate release preview, admin evidence + passkey, release, then a corrected create", async t => {
  const s = setup(t);
  const { id, key, rate, failedAt } = await failedLegacyCreate(s);
  const original = () => [s.flow.db.prepare("SELECT * FROM actions WHERE id = ?").get(id), s.flow.auditLog(id)];
  const before = original();
  const item = s.flow.db.prepare("SELECT body, payload_hash, result FROM items WHERE key = ?").get(key);
  assert.match((await s.flow.preview("create", { campaignId: "garage-fixed", spec: rate }, ALL)).blocked.join(), /server record \(failed\)/, "hold first");
  s.tick(2 * MIN);
  const rel = await s.flow.preview("release", { campaignId: "garage-release", actionId: id }, ALL);
  assert.equal(rel.approvable, true, JSON.stringify(rel.blocked));
  assert.equal(rel.terms.adminCheckNotBefore, new Date(failedAt).toISOString(), "approval page time = the refusal time, no 24 h");
  assert.equal(approvalView(s.flow.db, rel.actionId, { now: s.clock.now }).terms.adminCheckNotBefore, new Date(failedAt).toISOString());
  await assert.rejects(s.flow.execute(rel.actionId, ALL), e => e.code === "NOT_APPROVED");
  assert.throws(() => operatorApproves(s, rel.actionId, "kim"), e => e.code === "EVIDENCE_REQUIRED", "admin evidence still required");
  operatorApproves(s, rel.actionId, "kim", adminEvidence(s));
  assert.deepEqual((await s.flow.execute(rel.actionId, ALL)).released, [key]);
  const released = s.flow.db.prepare("SELECT body, payload_hash, result, status FROM items WHERE action_id = ?").get(id);
  assert.deepEqual([released.body, released.payload_hash, released.result, released.status], [item.body, item.payload_hash, item.result, "released"]);
  assert.deepEqual(original(), before, "failed action and its audit unchanged");
  const next = await s.flow.preview("create", { campaignId: "garage-fixed", spec: rate }, ALL);
  assert.equal(next.approvable, true, JSON.stringify(next.blocked));
  assert.equal(next.terms.request.discount_rate.benefit_percentage_round_unit, 0.1);
  assert.equal(s.fake.state.dispatched.length, 0, "release never sends");
});

test("STEP 11 immediate release is blocked by a same-name coupon or an incomplete list, at preview and again at execute", async t => {
  for (const when of ["preview-same", "preview-incomplete", "execute-same", "execute-incomplete"]) {
    const s = setup(t);
    const { id, rate } = await failedLegacyCreate(s);
    const name = buildCreateRequest(rate).request.coupon_name;
    const spoil = () => when.endsWith("same") ? s.fake.state.others.push({ coupon_no: "999", coupon_name: name }) : (s.fake.state.listFails = true);
    s.tick(MIN);
    if (when.startsWith("preview")) {
      spoil();
      const rel = await s.flow.preview("release", { campaignId: "garage-release", actionId: id }, ALL);
      assert.equal(rel.approvable, false, when);
      assert.match(rel.blocked.join(), when.endsWith("same") ? /coupon named/ : /coupon list incomplete/, when);
      continue;
    }
    const rel = await s.flow.preview("release", { campaignId: "garage-release", actionId: id }, ALL);
    operatorApproves(s, rel.actionId, "kim", adminEvidence(s));
    spoil();
    await assert.rejects(s.flow.execute(rel.actionId, ALL), e => e.code === "CONFLICT", when);
    assert.equal(s.flow.db.prepare("SELECT status FROM items WHERE action_id = ?").get(id).status, "failed", `${when}: hold kept`);
  }
});

test("STEP 11 other failures keep the 24-hour wait: uncertain/submitted/mismatch, 502, timeout, other 4xx or 422 text, issue 422", async t => {
  const cases = [
    { status: "uncertain", result: ROUND_UNIT_422 }, { status: "submitted", result: ROUND_UNIT_422 }, { status: "mismatch", result: ROUND_UNIT_422 },
    { status: "dispatching", result: ROUND_UNIT_422 },
    { status: "failed", result: { ok: false, outcome: "uncertain", httpStatus: 502, error: "Cafe24 502" } },
    { status: "failed", result: { ok: false, outcome: "uncertain", httpStatus: null, error: "No Cafe24 response (timeout or network). Verify; do not resend." } },
    { status: "failed", result: { ok: false, outcome: "rejected", httpStatus: 503, error: "Cafe24 503" } },
    { status: "failed", result: { ...ROUND_UNIT_422, httpStatus: 400 } },
    { status: "failed", result: { ...ROUND_UNIT_422, httpStatus: "422" } },
    { status: "failed", result: { ...ROUND_UNIT_422, error: "Invalid value. (parameter.discount_rate.benefit_percentage_round_unit)" } },
    { status: "failed", result: { ...ROUND_UNIT_422, error: "Cafe24 422" } },
    { status: "failed", result: { ...ROUND_UNIT_422, couponNo: "812" } },
    { status: "failed", result: { ok: false, outcome: "rejected", error: "No matching reservation, or it was already dispatched" } }
  ];
  for (const c of cases) {
    const s = setup(t);
    const { id } = await failedLegacyCreate(s, c);
    s.tick(23 * HOUR);
    const rel = await s.flow.preview("release", { campaignId: "garage-release", actionId: id }, ALL);
    assert.equal(rel.approvable, false, JSON.stringify(c));
    assert.match(rel.blocked.join(), /less than 24 hours/, JSON.stringify(c));
  }
  // An issue refused with the same 422 text is not a create: the ledger-lag wait stays.
  const s = setup(t, { onDispatch: async () => ROUND_UNIT_422 });
  const id = await approved(s);
  assert.equal((await s.flow.execute(id, ALL)).items[0].status, "failed");
  s.tick(MIN);
  assert.match((await s.flow.preview("release", { campaignId: "issue-release", actionId: id }, ALL)).blocked.join(), /less than 24 hours/);
});

const batchIds = n => Array.from({ length: n }, (_, i) => `batch${String(i + 1).padStart(3, "0")}`);
const batchMembers = ids => Object.fromEntries(ids.map(id => [id, { member_id: id, use_blacklist: "F" }]));

test("MCP issues ten exact members under one approval and verifies every issue", async t => {
  const ids = batchIds(10);
  const s = setup(t, { members: batchMembers(ids) });
  const ctx = { ...ALL, writeFlow: () => s.flow };
  const preview = await runReadTool("preview_coupon_issue", issueInput({ memberIds: ids }), {}, ctx);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.data.approvable, true);
  assert.deepEqual(preview.data.terms.memberIds, ids);
  assert.equal(preview.data.terms.issueCount, 10);
  assert.equal((await runReadTool("execute_coupon_action", { actionId: preview.data.actionId }, {}, ctx)).ok, false);
  operatorApproves(s, preview.data.actionId);
  const issued = await runReadTool("execute_coupon_action", { actionId: preview.data.actionId }, {}, ctx);
  assert.equal(issued.data.outcome, "VERIFIED");
  assert.deepEqual(s.fake.state.dispatched.map(d => d.body), ids.map(member_id => ({ member_id })));
  assert.equal(s.flow.auditLog(preview.data.actionId).filter(e => e.event === "approved").length, 1);
  const checked = await runReadTool("verify_coupon_action", { actionId: preview.data.actionId }, {}, ctx);
  assert.ok(checked.data.items.every(item => item.status === "verified"));
  assert.equal(s.fake.state.dispatched.length, 10);
});

test("batch limit and exclusions bind only the eligible distinct targets", async t => {
  const ids = batchIds(101);
  const members = batchMembers(ids.slice(0, 100));
  const s = setup(t, { members });
  const ctx = { ...ALL, writeFlow: () => s.flow };
  const tool = COUPON_WRITE_TOOLS.find(t => t.name === "preview_coupon_issue");
  assert.equal(tool.input.properties.memberIds.maxItems, 100);
  assert.equal((await runReadTool("preview_coupon_issue", issueInput({ memberIds: ids.slice(0, 100) }), {}, ctx)).data.terms.issueCount, 100);
  assert.equal((await runReadTool("preview_coupon_issue", issueInput({ memberIds: ids }), {}, ctx)).ok, false);
  members[ids[2]].use_blacklist = "T";
  s.fake.state.ledger[`${COUPON}:${ids[1]}`] = ["123"];
  const p = await s.flow.preview("issue", issueInput({ memberIds: [...ids.slice(0, 3), ids[0], ids[100]] }), ALL);
  assert.equal(p.approvable, true);
  assert.deepEqual(p.terms.memberIds, [ids[0]]);
  assert.equal(p.terms.issueCount, 1);
  for (const pattern of [/duplicate/i, /already issued/i, /blacklisted/i, /not found/i]) {
    assert.match(JSON.stringify(p.excluded), pattern);
  }
  operatorApproves(s, p.actionId);
  const saved = JSON.parse(s.flow.db.prepare("SELECT input FROM actions WHERE id = ?").get(p.actionId).input);
  saved.memberIds = [ids[3]];
  s.flow.db.prepare("UPDATE actions SET input = ? WHERE id = ?").run(JSON.stringify(saved), p.actionId);
  await assert.rejects(s.flow.execute(p.actionId, ALL), /changed after approval/);
  assert.equal(s.fake.state.dispatched.length, 0);
});

test("overlapping batch approvals cannot dispatch a member twice or reserve half a losing batch", async t => {
  const ids = batchIds(3);
  const s = setup(t, { members: batchMembers(ids) });
  const a = await approved(s, "issue", issueInput({ campaignId: "batch-first", memberIds: ids.slice(0, 2) }));
  const b = await approved(s, "issue", issueInput({ campaignId: "batch-second", memberIds: ids.slice(1) }));
  const outcomes = await Promise.allSettled([s.flow.execute(a, ALL), s.flow.execute(b, ALL)]);
  assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(s.fake.state.dispatched.length, 2);
  assert.equal(s.fake.state.dispatched.filter(d => d.body.member_id === ids[1]).length, 1);
});

test("batch stops before late duplicates or changed coupon conditions and keeps the first success", async t => {
  const ids = batchIds(3);
  for (const changed of ["ledger", "coupon"]) {
    const s = setup(t, { members: batchMembers(ids), onDispatch: async (item, state) => {
      if (item.body.member_id === ids[0]) {
        if (changed === "ledger") state.ledger[`${COUPON}:${ids[1]}`] = ["321"];
        else state.coupon.benefit_percentage = "11";
      }
      return null;
    } });
    const id = await approved(s, "issue", issueInput({ memberIds: ids }));
    const r = await s.flow.execute(id, ALL);
    assert.deepEqual(r.items.map(i => i.status), ["verified", "not_sent", "not_sent"]);
    assert.match(r.items[1].result.reason, new RegExp(changed));
    assert.equal(s.fake.state.dispatched.length, 1);
  }
});

test("batch ambiguous response never resends and the reopened store can verify recovery", async t => {
  const ids = batchIds(3);
  const s = setup(t, { members: batchMembers(ids), onDispatch: async (item, state) => {
    if (item.body.member_id !== ids[1]) return null;
    state.ledger[`${COUPON}:${ids[1]}`] = ["222"];
    state.issued["222"] = NOW;
    state.ledgerFails = true;
    throw new Error("fixture timeout after possible write");
  } });
  const id = await approved(s, "issue", issueInput({ memberIds: ids }));
  const r = await s.flow.execute(id, ALL);
  assert.deepEqual(r.items.map(i => i.status), ["verified", "uncertain", "not_sent"]);
  assert.equal(r.items[1].result.verification, undefined, "ambiguous POST remains held for explicit GET verification");
  // Model a crash after reservation but before the tail's local not_sent transition.
  s.flow.db.prepare("UPDATE items SET status = 'reserved', result = NULL WHERE action_id = ? AND seq = 2").run(id);
  s.flow.close();
  s.fake.state.ledgerFails = false;
  const reopened = openCouponWriteFlow({ path: s.path, adapter: s.fake.adapter, now: () => s.clock.now });
  t.after(() => reopened.close());
  const pending = await reopened.verify(id, ALL);
  assert.deepEqual(pending.items.map(i => i.status), ["verified", "verified", "reserved"]);
  assert.equal(pending.counts.pending, 1);
  s.tick(11 * MIN);
  assert.deepEqual((await reopened.verify(id, ALL)).items.map(i => i.status), ["verified", "verified", "not_sent"]);
  await assert.rejects(reopened.execute(id, ALL), /already used/);
  assert.equal(s.fake.state.dispatched.length, 2);
});

test("batch records a definitive rejection, and notification uncertainty prevents approval", async t => {
  const ids = batchIds(3);
  const s = setup(t, { members: batchMembers(ids), onDispatch: async item =>
    item.body.member_id === ids[1] ? { outcome: "rejected", httpStatus: 422 } : null });
  const p = issueInput({ memberIds: ids });
  for (const email of ["T", undefined]) {
    s.fake.state.coupon.send_email_for_issue = email;
    assert.match((await s.flow.preview("issue", p, ALL)).blocked.join(), /email OFF/);
  }
  s.fake.state.coupon.send_email_for_issue = "F";
  const id = await approved(s, "issue", p);
  const r = await s.flow.execute(id, ALL);
  assert.deepEqual(r.items.map(i => i.status), ["verified", "failed", "not_sent"]);
  assert.equal((await s.flow.preview("issue", p, ALL)).approvable, false);
  assert.equal(s.fake.state.dispatched.length, 2);
});

test("one approval verifies all 100 members, and a timeout at expiry never sends the tail", async t => {
  const ids = batchIds(100);
  for (const slow of [false, true]) {
    let s;
    s = setup(t, { members: batchMembers(ids), onDispatch: async item => {
      if (slow && item.body.member_id === ids[49]) {
        s.tick(30_000);
        throw new Error("fixture gateway timeout");
      }
      if (slow && item.body.member_id === ids[48]) s.tick(9 * MIN + 31_000);
      return null;
    } });
    const id = await approved(s, "issue", issueInput({ memberIds: ids }));
    const r = await s.flow.execute(id, ALL);
    assert.equal(s.flow.auditLog(id).filter(e => e.event === "approved").length, 1);
    assert.deepEqual(s.fake.state.dispatched.map(d => d.body.member_id), ids.slice(0, slow ? 50 : 100));
    assert.deepEqual([r.counts.verified, r.counts.uncertain, r.counts.notSent], slow ? [49, 1, 50] : [100, 0, 0]);
    await assert.rejects(s.flow.execute(id, ALL), /already used/);
  }
  const s = setup(t, { members: batchMembers(ids), onDispatch: async item => {
    if (item.body.member_id === ids[48]) s.tick(10 * MIN);
    return null;
  } });
  const id = await approved(s, "issue", issueInput({ memberIds: ids }));
  const r = await s.flow.execute(id, ALL);
  assert.deepEqual([r.counts.verified, r.counts.notSent], [49, 51]);
  assert.match(r.items[49].result.reason, /expired/);
  assert.equal(s.fake.state.dispatched.length, 49);
});

test("a batch tail requires evidence, separate release and fresh approval; prior successes stay held", async t => {
  const ids = batchIds(3);
  let reject = true;
  const s = setup(t, { members: batchMembers(ids), onDispatch: async item =>
    reject && item.body.member_id === ids[1] ? { outcome: "rejected", httpStatus: 422 } : null });
  const p = issueInput({ memberIds: ids });
  const id = await approved(s, "issue", p);
  assert.deepEqual((await s.flow.execute(id, ALL)).items.map(i => i.status), ["verified", "failed", "not_sent"]);
  const release = { campaignId: "batch-release", actionId: id };
  assert.equal((await s.flow.preview("release", release, ALL)).approvable, false);
  s.tick(25 * HOUR);
  const rel = await s.flow.preview("release", release, ALL);
  assert.equal(rel.approvable, true);
  await assert.rejects(s.flow.execute(rel.actionId, ALL), { code: "NOT_APPROVED" });
  assert.throws(() => operatorApproves(s, rel.actionId), { code: "EVIDENCE_REQUIRED" });
  operatorApproves(s, rel.actionId, "samplas-operator", adminEvidence(s));
  assert.deepEqual((await s.flow.execute(rel.actionId, ALL)).released, ids.slice(1).map(id => `issue:${COUPON}:${id}`));
  const next = await s.flow.preview("issue", p, ALL);
  assert.deepEqual(next.terms.memberIds, ids.slice(1));
  await assert.rejects(s.flow.execute(next.actionId, ALL), { code: "NOT_APPROVED" });
  reject = false;
  operatorApproves(s, next.actionId);
  assert.equal((await s.flow.execute(next.actionId, ALL)).counts.verified, 2);
  assert.equal(s.fake.state.dispatched.filter(d => d.body.member_id === ids[0]).length, 1);
});

test("batch verifies each accepted issue before the next POST, retrying only empty complete reads", async t => {
  for (const mode of ["empty", "delayed", "mismatch", "read-failed"]) {
    const ids = batchIds(2);
    const delays = [];
    let reads = 0;
    const s = setup(t, { members: batchMembers(ids) }, { waitForIssueRead: async delay => { delays.push(delay); } });
    const read = s.fake.adapter.readIssues;
    s.fake.adapter.readIssues = async (couponNo, memberId) => {
      if (memberId !== ids[0] || !s.fake.state.dispatched.length) return read(couponNo, memberId);
      assert.equal(s.fake.state.dispatched.length, 1, "next POST must wait for the first ledger result");
      reads++;
      if (mode === "read-failed") throw new Error("fixture read timeout");
      if (mode === "empty" || (mode === "delayed" && reads === 1)) return { complete: true, rows: [] };
      const ledger = await read(couponNo, memberId);
      if (mode === "mismatch") ledger.rows[0].coupon_no = "123";
      return ledger;
    };
    // "empty": the issue is missing from the whole ledger too, so nothing can confirm it.
    const whole = s.fake.adapter.readAllIssues;
    s.fake.adapter.readAllIssues = async no => {
      const full = await whole(no);
      return mode === "empty" && s.fake.state.dispatched.length ? { ...full, rows: full.rows.filter(r => r.member_id !== ids[0]) } : full;
    };
    const id = await approved(s, "issue", issueInput({ memberIds: ids }));
    const r = await s.flow.execute(id, ALL);
    const expected = { empty: ["mismatch", "not_sent"], delayed: ["verified", "verified"],
      mismatch: ["mismatch", "not_sent"], "read-failed": ["uncertain", "not_sent"] };
    assert.deepEqual(r.items.map(item => item.status), expected[mode], mode);
    assert.deepEqual(delays, mode === "empty" ? [250, 750] : mode === "delayed" ? [250] : [], mode);
    assert.equal(reads, delays.length + 1);
    assert.equal(s.fake.state.dispatched.length, mode === "delayed" ? 2 : 1);
  }
});

test("batch rechecks current member blacklist, existence and restricted grade before dispatch", async t => {
  for (const changed of ["blacklist", "withdrawn", "grade"]) {
    const ids = batchIds(2);
    const members = batchMembers(ids);
    for (const member of Object.values(members)) member.group_no = "1";
    const s = setup(t, { coupon: activeCoupon({ issue_member_group_no: "1" }), members,
      onDispatch: async item => {
        if (item.body.member_id !== ids[0]) return null;
        if (changed === "blacklist") members[ids[1]].use_blacklist = "T";
        if (changed === "withdrawn") delete members[ids[1]];
        if (changed === "grade") members[ids[1]].group_no = "2";
        return null;
      } });
    const id = await approved(s, "issue", issueInput({ memberIds: ids }));
    assert.deepEqual((await s.flow.execute(id, ALL)).items.map(item => item.status), ["verified", "not_sent"], changed);
    assert.equal(s.fake.state.dispatched.length, 1);
  }
});

test("batch reconciles an accepted issue missing from the member filter using a complete coupon ledger", async t => {
  for (const mode of ["inline", "later", "partial", "count", "member", "coupon", "issueNo", "time", "later-time", "same-second", "duplicate", "post-count"]) {
    const ids = batchIds(2);
    const s = setup(t, { members: batchMembers(ids), ledger: { [`${COUPON}:other-fixture`]: ["811"] } }, { waitForIssueRead: async () => {} });
    const filtered = s.fake.adapter.readIssues;
    s.fake.adapter.readIssues = async (no, id) => id === ids[0] ? { complete: true, rows: [] } : filtered(no, id);
    let visible = mode !== "later", reconcileReads = 0;
    const dispatch = s.fake.adapter.dispatch;
    s.fake.adapter.dispatch = async item => {
      const result = await dispatch(item);
      return mode === "post-count" ? { ...result, count: 2 } : result;
    };
    const whole = s.fake.adapter.readAllIssues;
    s.fake.adapter.readAllIssues = async no => {
      const full = await whole(no);
      if (s.fake.state.dispatched.length !== 1) return full;
      reconcileReads++;
      const target = full.rows.find(r => r.member_id === ids[0]);
      const other = full.rows.find(r => r.member_id === "other-fixture");
      if (!visible) return { complete: true, rows: [other] };
      if (mode === "member") target.member_id = "another-fixture";
      if (mode === "coupon") target.coupon_no = "123";
      if (mode === "issueNo") target.issue_no = "";
      if (mode === "time") target.issued_date = new Date(NOW - MIN).toISOString();
      if (mode === "later-time") target.issued_date = new Date(NOW + MIN).toISOString();
      if (mode === "duplicate") other.issue_no = target.issue_no;
      // Sent at x.300 s and issued in that second: Cafe24 shows x.000, which an issue just before the send would also show.
      if (mode === "same-second") target.issued_date = new Date(Math.floor(s.clock.now / 1000) * 1000).toISOString();
      return { complete: mode !== "partial", rows: mode === "count" ? [target] : [other, target] };
    };
    const id = await approved(s, "issue", issueInput({ memberIds: ids }));
    if (mode === "same-second") s.tick(300);
    const r = await s.flow.execute(id, ALL);
    if (mode === "inline") {
      assert.equal(r.outcome, "VERIFIED");
      assert.equal(r.items[0].result.verification.source, "full_coupon_ledger");
      assert.equal(s.fake.state.dispatched.length, 2);
    } else {
      assert.notEqual(r.items[0].status, "verified", mode);
      assert.equal(r.items[1].status, "not_sent", mode);
      assert.equal(s.fake.state.dispatched.length, 1);
      assert.equal(reconcileReads, mode === "post-count" ? 0 : 1, mode);
    }
    if (mode === "later") {
      visible = true;
      const recovered = await s.flow.verify(id, ALL);
      assert.deepEqual(recovered.items.map(i => i.status), ["verified", "not_sent"]);
      assert.equal(recovered.items[0].result.verification.source, "full_coupon_ledger");
      assert.equal(s.fake.state.dispatched.length, 1);
    }
  }
});

test("batch preflight refuses a member already issued in the whole ledger though the member filter is empty", async t => {
  const ids = batchIds(3);
  const s = setup(t, { members: batchMembers(ids), ledger: { [`${COUPON}:${ids[1]}`]: ["501"] } });
  const filtered = s.fake.adapter.readIssues;
  s.fake.adapter.readIssues = async (no, id) => id === ids[1] || id === ids[2] ? { complete: true, rows: [] } : filtered(no, id);
  const p = await s.flow.preview("issue", issueInput({ memberIds: ids }), ALL);
  assert.equal(p.approvable, true, JSON.stringify(p.blocked));
  assert.deepEqual(p.terms.memberIds, [ids[0], ids[2]]);
  assert.match(JSON.stringify(p.excluded), /already issued in the whole coupon ledger \(issue_no 501\)/);
  // ids[2] is issued elsewhere after approval; only the whole ledger shows it at its pre-dispatch check.
  operatorApproves(s, p.actionId);
  const dispatch = s.fake.adapter.dispatch;
  s.fake.adapter.dispatch = async item => {
    const r = await dispatch(item);
    s.fake.state.ledger[`${COUPON}:${ids[2]}`] = ["502"];
    return r;
  };
  const r = await s.flow.execute(p.actionId, ALL);
  assert.deepEqual(r.items.map(i => i.status), ["verified", "not_sent"]);
  assert.match(r.items[1].result.reason, /whole coupon ledger already has an issue for this member/);
  assert.deepEqual(s.fake.state.dispatched.map(d => d.body.member_id), [ids[0]], "one POST, never a duplicate or a retry");
  // Sequential sends: each POST has its own start record right before it.
  const events = s.flow.auditLog(p.actionId).map(e => e.event);
  assert.deepEqual(events.slice(events.indexOf("reserved") + 1, events.indexOf("reserved") + 4), ["dispatch_started", "dispatch_submitted", "verify"]);
  // A later batch cannot re-send to the verified member or to the externally issued one.
  const again = await s.flow.preview("issue", issueInput({ campaignId: "second-run", memberIds: ids }), ALL);
  assert.equal(again.approvable, false);
  assert.equal(s.fake.state.dispatched.length, 1);
});

test("batch preflight blocks when the whole ledger is incomplete, inconsistent or beyond the scan budget", async t => {
  for (const mode of ["incomplete", "count", "unstable", "budget", "duplicate-no", "missing"]) {
    for (const stage of ["preview", "dispatch"]) {
      const ids = batchIds(2);
      const s = setup(t, { members: batchMembers(ids), ledger: { [`${COUPON}:other-fixture`]: ["811", "812"] } });
      let on = stage === "preview";
      const whole = s.fake.adapter.readAllIssues;
      if (mode === "missing") { if (on) delete s.fake.adapter.readAllIssues; }
      else s.fake.adapter.readAllIssues = async no => {
        const full = await whole(no);
        if (!on) return full;
        if (mode === "incomplete") return { ...full, complete: false };
        if (mode === "count") return { ...full, rows: full.rows.slice(1) };
        if (mode === "unstable") s.fake.state.ledger[`${COUPON}:late-fixture`] = ["813"];
        if (mode === "duplicate-no") full.rows[1].issue_no = full.rows[0].issue_no;
        return full;
      };
      const read = s.fake.adapter.readCoupon;
      s.fake.adapter.readCoupon = async no => {
        const c = await read(no);
        return on && mode === "budget" ? { ...c, issued_count: "300" } : c;
      };
      const p = await s.flow.preview("issue", issueInput({ memberIds: ids }), ALL);
      if (stage === "preview") {
        assert.equal(p.approvable, false, mode);
        assert.match(p.blocked.join("; "), /whole coupon issue ledger/, mode);
        continue;
      }
      operatorApproves(s, p.actionId);
      // Turn the fault on after the execute recheck, right before the first POST.
      const pace = s.fake.adapter.readIssues;
      s.fake.adapter.readIssues = async (no, id) => { const r = await pace(no, id); if (s.flow.auditLog(p.actionId).some(e => e.event === "reserved")) on = true; return r; };
      if (mode === "missing") s.fake.adapter.readIssues = async (no, id) => { const r = await pace(no, id); if (s.flow.auditLog(p.actionId).some(e => e.event === "reserved")) delete s.fake.adapter.readAllIssues; return r; };
      const r = await s.flow.execute(p.actionId, ALL);
      assert.deepEqual(r.items.map(i => i.status), ["not_sent", "not_sent"], `${mode} ${stage}`);
      assert.match(r.items[0].result.reason, /pre-dispatch whole coupon ledger/, mode);
      assert.equal(s.fake.state.dispatched.length, 0, mode);
    }
  }
});

test("batch never credits a member's dispatch with an external issue made after the list reservation", async t => {
  const ids = batchIds(2);
  const s = setup(t, { members: batchMembers(ids) }, { waitForIssueRead: async () => {} });
  const filtered = s.fake.adapter.readIssues;
  s.fake.adapter.readIssues = async (no, id) => id === ids[1] && s.fake.state.dispatched.length === 2 ? { complete: true, rows: [] } : filtered(no, id);
  const dispatch = s.fake.adapter.dispatch;
  s.fake.adapter.dispatch = async item => {
    if (item.body.member_id === ids[0]) { const r = await dispatch(item); s.tick(5000); return r; }
    // Cafe24 accepts ids[1] but its own row is not visible yet; the only ids[1] row is an external issue from NOW+1 s,
    // after the list reservation (NOW) and before this member's own send (NOW+5 s).
    s.fake.state.dispatched.push(item);
    s.fake.state.ledger[`${COUPON}:${ids[1]}`] = ["5555"];
    s.fake.state.issued["5555"] = NOW + 1000;
    return { outcome: "submitted", httpStatus: 200, count: 1 };
  };
  const id = await approved(s, "issue", issueInput({ memberIds: ids }));
  const r = await s.flow.execute(id, ALL);
  assert.equal(r.items[0].status, "verified");
  assert.notEqual(r.items[1].status, "verified");
  assert.match(r.items[1].result.verification.fullLedger, /dispatch window/);
  const started = s.flow.auditLog(id).filter(e => e.event === "dispatch_started");
  assert.deepEqual(started.map(e => [e.detail.key, e.time]), [[`issue:${COUPON}:${ids[0]}`, NOW], [`issue:${COUPON}:${ids[1]}`, NOW + 5000]]);
  // A later GET verification keeps the same rule, and nothing is ever resent.
  const again = await s.flow.verify(id, ALL);
  assert.notEqual(again.items[1].status, "verified");
  assert.equal(s.fake.state.dispatched.length, 2);
});

test("an action reserved before per-member start records can still be verified from its previous audit event", async t => {
  const ids = batchIds(2);
  const s = setup(t, { members: batchMembers(ids) }, { waitForIssueRead: async () => {} });
  let visible = false;
  const filtered = s.fake.adapter.readIssues;
  s.fake.adapter.readIssues = async (no, id) => id === ids[0] && s.fake.state.dispatched.length ? { complete: true, rows: [] } : filtered(no, id);
  const whole = s.fake.adapter.readAllIssues;
  s.fake.adapter.readAllIssues = async no => {
    const full = await whole(no);
    return visible || !s.fake.state.dispatched.length ? full : { complete: false, rows: [] };
  };
  const id = await approved(s, "issue", issueInput({ memberIds: ids }));
  const r = await s.flow.execute(id, ALL);
  assert.deepEqual(r.items.map(i => i.status), ["mismatch", "not_sent"]);
  // Simulate the stored action of an earlier version: no dispatch_started row.
  s.flow.db.prepare("DELETE FROM audit WHERE action_id = ? AND event = 'dispatch_started'").run(id);
  visible = true;
  const recovered = await s.flow.verify(id, ALL);
  assert.deepEqual(recovered.items.map(i => i.status), ["verified", "not_sent"]);
  assert.equal(recovered.items[0].result.verification.source, "full_coupon_ledger");
  assert.equal(s.fake.state.dispatched.length, 1);
});

test("batch stops before the POST that would scan a whole ledger beyond 299 issues", async t => {
  const ids = batchIds(3);
  const ledger = Object.fromEntries(Array.from({ length: 298 }, (_, i) => [`${COUPON}:old${i}`, [String(1000 + i)]]));
  const s = setup(t, { members: batchMembers(ids), ledger });
  const id = await approved(s, "issue", issueInput({ memberIds: ids }));
  const r = await s.flow.execute(id, ALL);
  // 298 + 1 = 299 still scans; the third member would need a 300-row scan, so it is not sent.
  assert.deepEqual(r.items.map(i => i.status), ["verified", "verified", "not_sent"]);
  assert.match(r.items[2].result.reason, /beyond scan budget/);
  assert.equal(s.fake.state.dispatched.length, 2);
  s.fake.state.ledger[`${COUPON}:old298`] = ["2000"];
  assert.match((await s.flow.preview("issue", issueInput({ campaignId: "over-budget", memberIds: batchIds(5).slice(3) }), ALL)).blocked.join("; "), /beyond scan budget/);
});

test("unfiltered issue adapter requires a short terminal page and never forwards member_id", async () => {
  const queries = [];
  let capped = false;
  const adapter = couponWriteAdapter({ async getCouponJson(path, params) {
    assert.equal(path, `/api/coupon-director/coupons/${COUPON}/issues`);
    assert.equal(Object.hasOwn(params, "member_id"), false);
    queries.push(params.offset);
    return { issues: Array(capped || params.offset === 0 ? 100 : 1).fill({}) };
  } }, {});
  adapter.paceIssueBatch = async () => {};
  const complete = await adapter.readAllIssues(COUPON);
  assert.deepEqual([complete.complete, complete.rows.length, queries.splice(0)], [true, 101, [0, 100]]);
  capped = true;
  const limited = await adapter.readAllIssues(COUPON);
  assert.deepEqual([limited.complete, limited.rows.length, queries], [false, 300, [0, 100, 200]]);
});

// Test-mode release: only a TEST coupon (created by this store under a test campaign) AND an exactly listed member skip the
// 24-hour wait, and only while the server setting lists that member. Evidence, ledger re-read and approval stay required.
const TEST_MEMBERS = ["goflvotus", "test1234", "test12345"];
function markTestCoupon(s, couponNo = COUPON, campaign = "test-receipt") {
  const id = `00000000-0000-4000-8000-${String(couponNo).slice(-12).padStart(12, "0")}`;
  s.flow.db.prepare(`INSERT INTO actions (id, kind, campaign, requester, input, terms, request_hash, created, expires, state)
    VALUES (?, 'create', ?, 'test', '{}', '{}', 'h', 0, 0, 'executed')`).run(id, campaign);
  s.flow.db.prepare(`INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, result, updated)
    VALUES (?, ?, 0, '{}', 'POST', '/api/coupon-writer/coupons', '{}', 'h', 'verified', ?, 0)`).run(`create:${id}`, id, JSON.stringify({ couponNo }));
}
// goflvotus verified, test1234 refused (failed), test12345 never sent (not_sent): the shape of the live test12345 record.
async function failedTestBatch(t, flowOptions, members = TEST_MEMBERS) {
  const s = setup(t, { members: batchMembers(members), onDispatch: async item => item.body.member_id === members[1] ? { outcome: "rejected", httpStatus: 422 } : null }, flowOptions);
  const id = await approved(s, "issue", issueInput({ campaignId: "test-release", memberIds: members }));
  // Items run in member-ID order; the refused member fails and every later member is never sent.
  const statuses = Object.fromEntries((await s.flow.execute(id, ALL)).items.map(i => [i.target.memberId, i.status]));
  assert.equal(statuses[members[1]], "failed");
  assert.ok(Object.values(statuses).every(v => ["verified", "failed", "not_sent"].includes(v)), JSON.stringify(statuses));
  s.tick(MIN);
  return { s, id, release: { campaignId: "test-release-free", actionId: id } };
}

test("test-mode release: TEST coupon + listed test members (incl. not_sent test12345) release without the wait, still with evidence and passkey", async t => {
  const { s, release } = await failedTestBatch(t, { testReleaseMembers: () => TEST_MEMBERS });
  markTestCoupon(s);
  const rel = await s.flow.preview("release", release, ALL);
  assert.equal(rel.approvable, true, JSON.stringify(rel.blocked));
  assert.deepEqual(rel.terms.keys, [`issue:${COUPON}:test1234`, `issue:${COUPON}:test12345`]);
  assert.deepEqual(rel.terms.testWaitExempt, rel.terms.keys);
  await assert.rejects(s.flow.execute(rel.actionId, ALL), { code: "NOT_APPROVED" });
  assert.throws(() => operatorApproves(s, rel.actionId), { code: "EVIDENCE_REQUIRED" });
  operatorApproves(s, rel.actionId, "samplas-operator", adminEvidence(s));
  assert.deepEqual((await s.flow.execute(rel.actionId, ALL)).released, rel.terms.keys);
  assert.equal(s.fake.state.dispatched.length, 2, "release never sends");
  // The verified goflvotus issue keeps its hold; a new issue for the others needs a fresh preview and approval.
  const next = await s.flow.preview("issue", issueInput({ campaignId: "test-release-2", memberIds: TEST_MEMBERS }), ALL);
  assert.deepEqual(next.terms.memberIds, ["test1234", "test12345"]);
});

test("test-mode release: turning the setting off after approval refuses the approved release, nothing sent", async t => {
  let members = TEST_MEMBERS;
  const { s, release } = await failedTestBatch(t, { testReleaseMembers: () => members });
  markTestCoupon(s);
  const rel = await s.flow.preview("release", release, ALL);
  operatorApproves(s, rel.actionId, "samplas-operator", adminEvidence(s));
  members = [];
  await assert.rejects(s.flow.execute(rel.actionId, ALL), { code: "CONFLICT", message: /changed after approval/ });
  assert.equal(s.fake.state.dispatched.length, 2);
});

test("test-mode release still re-reads the ledger: a late issue blocks it", async t => {
  const { s, release } = await failedTestBatch(t, { testReleaseMembers: () => TEST_MEMBERS });
  markTestCoupon(s);
  s.fake.state.ledger[`${COUPON}:test1234`] = ["777"];
  assert.match((await s.flow.preview("release", release, ALL)).blocked.join(), /ledger shows issue_no 777/);
});

test("test-mode release never applies to real coupons, unlisted customers, the default-off setting or name prefixes", async t => {
  const cases = [
    ["setting off (default)", {}, true, TEST_MEMBERS],
    ["setting empty", { testReleaseMembers: () => [] }, true, TEST_MEMBERS],
    ["real (non-TEST) coupon", { testReleaseMembers: () => TEST_MEMBERS }, false, TEST_MEMBERS],
    ["customers not listed", { testReleaseMembers: () => TEST_MEMBERS }, true, ["customer00", "customer01", "customer02"]],
    ["member ID prefix only", { testReleaseMembers: () => TEST_MEMBERS }, true, ["test12340", "test123456", "test12345x"]]
  ];
  for (const [label, flowOptions, testCoupon, members] of cases) {
    const { s, release } = await failedTestBatch(t, flowOptions, members);
    if (testCoupon) markTestCoupon(s);
    const rel = await s.flow.preview("release", release, ALL);
    assert.equal(rel.approvable, false, label);
    assert.match(rel.blocked.join(), /less than 24 hours/, label);
    assert.equal(rel.terms.testWaitExempt, undefined, label);
  }
  // A test- campaign on the issue itself does not make the coupon TEST: only a create recorded by this store does.
  const { s, release } = await failedTestBatch(t, { testReleaseMembers: () => TEST_MEMBERS });
  markTestCoupon(s, "6086921361800009999");
  assert.match((await s.flow.preview("release", release, ALL)).blocked.join(), /less than 24 hours/);
  // A mixed batch: the listed test member is exempt, the customer still waits, so nothing is approvable before 24 hours.
  const mixed = await failedTestBatch(t, { testReleaseMembers: () => TEST_MEMBERS }, ["customer00", "customer01", "test1234"]);
  markTestCoupon(mixed.s);
  const m = await mixed.s.flow.preview("release", mixed.release, ALL);
  assert.equal(m.approvable, false);
  assert.match(m.blocked.join(), new RegExp(`issue:${COUPON}:customer01: changed less than 24 hours`));
  mixed.s.tick(25 * HOUR);
  const later = await mixed.s.flow.preview("release", mixed.release, ALL);
  assert.equal(later.approvable, true);
  assert.deepEqual(later.terms.testWaitExempt, [`issue:${COUPON}:test1234`], "only the listed member is marked exempt");
});

test("test-mode release setting: exact IDs from the server env only, off when unset", async () => {
  const { parseTestReleaseMembers } = await import("../scripts/coupon-write-flow.mjs");
  const { mcpConfigFromEnv } = await import("../scripts/mcp/mcp-route.mjs");
  assert.deepEqual(parseTestReleaseMembers(" goflvotus, test1234 ,test12345,, bad id ,test*"), TEST_MEMBERS);
  assert.deepEqual(parseTestReleaseMembers(undefined), []);
  assert.deepEqual(mcpConfigFromEnv({}, 8787).couponTestReleaseMembers(), []);
  assert.deepEqual(mcpConfigFromEnv({ COUPON_TEST_RELEASE_MEMBERS: "test12345" }, 8787).couponTestReleaseMembers(), ["test12345"]);
});

// ---- STEP 4-E Native Bulk: one POST with a member_id array, TEST coupon, exactly test1234 + test12345 ----
const BULK = ["test1234", "test12345"];
const BULK_MEMBERS = batchMembers([...BULK, "goflvotus", "customer01"]);
// Fake Cafe24 + gateway: the gateway claim runs first (as server.mjs does), then Cafe24 issues `issue` members after 400 ms
// and answers after 700 ms. lag keeps the rows out of every ledger until s.reflect().
const TEST12 = Array.from({ length: 12 }, (_, i) => `tester${String(i + 1).padStart(2, "0")}`);
function bulkSetup(t, { flowOptions = {}, issue = BULK, count, lag = false, answer, test = true, members } = {}) {
  const lagged = [];
  const s = setup(t, { members: members ? batchMembers(members) : BULK_MEMBERS, onDispatch: async (item, state) => {
    s.claims.push(claimDispatch(s.flow.db, item.key, payloadHash(item.method, item.path, item.body), s.clock.now, false, (flowOptions.testReleaseMembers ?? (() => TEST_MEMBERS))(),
      (flowOptions.customerNativeBulk ?? (() => false))() === true));
    if (!s.claims.at(-1)) return { outcome: "rejected", httpStatus: 409, error: "No matching reservation, or it was already dispatched" };
    if (answer) return answer(item, state);
    s.tick(400);
    for (const m of issue) {
      const no = String(9100 + Object.keys(state.issued).length);
      state.issued[no] = s.clock.now;
      if (lag) lagged.push([m, no]); else (state.ledger[`${COUPON}:${m}`] ||= []).push(no);
    }
    s.tick(300);
    return { outcome: "submitted", httpStatus: 201, count: count === undefined ? { [COUPON]: issue.length } : count };
  } }, { testReleaseMembers: () => TEST_MEMBERS, ...flowOptions });
  s.claims = [];
  s.reflect = () => { for (const [m, no] of lagged.splice(0)) (s.fake.state.ledger[`${COUPON}:${m}`] ||= []).push(no); };
  if (test) markTestCoupon(s);
  return s;
}
const bulkInput = (extra = {}) => issueInput({ campaignId: "test-native-bulk", memberIds: BULK, nativeBulk: true, ...extra });
const statusOf = report => Object.fromEntries(report.items.map(i => [i.target.memberId, i.status]));

test("native bulk: count 2 and both ledgers agree -> one POST with the approved array, VERIFIED; no second claim or execute", async t => {
  const s = bulkSetup(t);
  const p = await s.flow.preview("issue", bulkInput(), ALL);
  assert.equal(p.approvable, true, JSON.stringify(p.blocked));
  assert.deepEqual([p.terms.nativeBulk, p.terms.nativeBulkPosts, p.terms.memberIds, p.terms.issueCount], [true, 1, BULK, 2]);
  operatorApproves(s, p.actionId);
  const report = await s.flow.execute(p.actionId, ALL);
  assert.equal(s.fake.state.dispatched.length, 1);
  assert.deepEqual(s.fake.state.dispatched[0].body, { member_id: BULK });
  assert.deepEqual([report.outcome, statusOf(report)], ["VERIFIED", { test1234: "verified", test12345: "verified" }]);
  assert.deepEqual(report.items.map(i => i.result.verification.issueNo), ["9100", "9101"]);
  assert.equal(report.items[0].result.verification.fullLedger.issuedCount, 2);
  await assert.rejects(s.flow.execute(p.actionId, ALL), { code: "CONFLICT" });
  const lead = s.flow.db.prepare("SELECT key, method, path, body FROM items WHERE action_id = ? ORDER BY seq").get(p.actionId);
  assert.equal(claimDispatch(s.flow.db, lead.key, payloadHash(lead.method, lead.path, JSON.parse(lead.body)), s.clock.now), false);
  assert.equal(s.fake.state.dispatched.length, 1);
});

test("native bulk preview: non-TEST coupon, unlisted members, setting off, one or twelve members, duplicates are never approvable", async t => {
  const cases = [
    ["non-TEST coupon", { test: false }, {}],
    ["setting off (default)", { flowOptions: { testReleaseMembers: () => [] } }, {}],
    ["setting lists only one", { flowOptions: { testReleaseMembers: () => ["test1234"] } }, {}],
    ["customer", {}, { memberIds: ["customer01", "test1234"] }],
    ["one member", {}, { memberIds: ["test1234"] }],
    ["duplicate member", {}, { memberIds: ["test1234", "test1234", "test12345"] }],
    ["twelve members", { flowOptions: { testReleaseMembers: () => TEST12 }, members: TEST12 }, { memberIds: TEST12 }]
  ];
  for (const [name, setupOptions, input] of cases) {
    const s = bulkSetup(t, setupOptions);
    const p = await s.flow.preview("issue", bulkInput(input), ALL);
    assert.equal(p.approvable, false, name);
    assert.match(p.blocked.join("; "), /native bulk/, name);
  }
  const s = bulkSetup(t);
  await assert.rejects(s.flow.preview("issue", bulkInput({ nativeBulk: "yes" }), ALL), { code: "VALIDATION_FAILED" });
});

test("native bulk: a setting or TEST-classification change after approval blocks execute; nothing sent", async t => {
  let members = TEST_MEMBERS;
  const s = bulkSetup(t, { flowOptions: { testReleaseMembers: () => members } });
  const id = await approved(s, "issue", bulkInput());
  members = ["goflvotus", "test1234"];
  await assert.rejects(s.flow.execute(id, ALL), e => e.code === "CONFLICT" && /COUPON_TEST_RELEASE_MEMBERS/.test(e.message));
  const s2 = bulkSetup(t);
  const id2 = await approved(s2, "issue", bulkInput());
  s2.flow.db.prepare("DELETE FROM items WHERE key LIKE 'create:%'").run();
  await assert.rejects(s2.flow.execute(id2, ALL), e => e.code === "CONFLICT" && /TEST coupon/.test(e.message));
  assert.equal(s.fake.state.dispatched.length + s2.fake.state.dispatched.length, 0);
});

test("native bulk claim: a changed array, a non-lead item or a second claim never reaches Cafe24; the gateway takes 2-11 unique IDs", async t => {
  const s = bulkSetup(t, { answer: async () => ({ outcome: "submitted", httpStatus: 201, count: { [COUPON]: 2 } }) });
  const id = await approved(s, "issue", bulkInput());
  const tries = [];
  s.fake.adapter.dispatch = async item => {
    const claim = (key, body, list = TEST_MEMBERS) => claimDispatch(s.flow.db, key, payloadHash(item.method, item.path, body), s.clock.now, false, list);
    // A stored reservation rewritten to another array (body and hash together) still differs from the approved terms.
    const forged = { member_id: ["goflvotus", "test1234"] };
    const setLead = body => s.flow.db.prepare("UPDATE items SET body = ?, payload_hash = ? WHERE key = ?").run(JSON.stringify(body), payloadHash(item.method, item.path, body), item.key);
    setLead(forged);
    tries.push(claim(item.key, forged));
    setLead(item.body);
    tries.push(claim(item.key, { member_id: [...BULK].reverse() }), claim(item.key, { member_id: [...BULK, "goflvotus"] }),
      claim(`issue:${COUPON}:test12345`, { member_id: "test12345", bulkOf: item.key }),
      // STEP 6: the claim reads the server allowlist itself; a member missing from it (or no list) refuses the POST.
      claim(item.key, item.body, ["test1234"]), claim(item.key, item.body, []), claimDispatch(s.flow.db, item.key, payloadHash(item.method, item.path, item.body), s.clock.now),
      claim(item.key, item.body), claim(item.key, item.body));
    return { outcome: "submitted", httpStatus: 201, count: { [COUPON]: 2 } };
  };
  await s.flow.execute(id, ALL);
  assert.deepEqual(tries, [false, false, false, false, false, false, false, true, false]);
  // Gateway: the array passes unchanged with scope M; anything but two unique valid IDs is refused before the claim.
  const calls = [];
  const gw = async b => {
    const req = { method: "POST", headers: { authorization: `Basic ${Buffer.from("w:0123456789abcdef-strong").toString("base64")}`, "x-coupon-action-key": "k" },
      [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(b)); } };
    const res = { writeHead(st) { this.status = st; }, end(text) { this.body = JSON.parse(text); } };
    await handleCouponWriteRequest(req, res, new URL(`/api/coupon-writer/coupons/${COUPON}/issues`, "http://x"), { credential: "w:0123456789abcdef-strong",
      otherCredentials: [], enabled: true, claim: () => true, cafe24Write: async (...args) => { calls.push(args); return { status: 201, body: { issues: { count: { [COUPON]: 2 } } } }; } });
    return res.status;
  };
  assert.deepEqual(await Promise.all([gw({ member_id: BULK }), gw({ member_id: TEST12.slice(0, 11) }), gw({ member_id: TEST12 }),
    gw({ member_id: ["test1234", "test1234"] }), gw({ member_id: ["test1234"] }), gw({ member_id: ["test1234", "bad id"] })]), [200, 200, 400, 400, 400, 400]);
  assert.deepEqual(calls.map(c => c[2].request.member_id.length), [2, 11]);
  assert.deepEqual(calls[0], ["POST", `/coupons/${COUPON}/issues`, { shop_no: 1, request: { issued_member_scope: "M", member_id: BULK,
    send_sms_for_issue: "F", allow_duplication: "F", single_issue_per_once: "T" } }]);
});

test("native bulk: parallel executes send once", async t => {
  const s = bulkSetup(t);
  const id = await approved(s, "issue", bulkInput());
  const results = await Promise.allSettled([s.flow.execute(id, ALL), s.flow.execute(id, ALL)]);
  assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(s.fake.state.dispatched.length, 1);
});

test("native bulk: crash after the claim (answer lost) or before it never sends again; verify only reads", async t => {
  // Cafe24 issued both, but the answer is lost: uncertain, then a restart cannot execute or claim again.
  const s = bulkSetup(t, { answer: async (item, state) => {
    for (const m of BULK) { const no = String(9200 + BULK.indexOf(m)); state.issued[no] = s.clock.now; (state.ledger[`${COUPON}:${m}`] ||= []).push(no); }
    throw new Error("socket hang up");
  } });
  const id = await approved(s, "issue", bulkInput());
  const report = await s.flow.execute(id, ALL);
  assert.equal(report.outcome, "UNVERIFIED");
  assert.deepEqual(statusOf(report), { test1234: "mismatch", test12345: "mismatch" }, "issued but no confirming count: held, not success");
  assert.deepEqual(report.items.map(i => i.result.verification.issueNo), ["9200", "9201"]);
  const restarted = openCouponWriteFlow({ path: s.path, adapter: s.fake.adapter, now: () => s.clock.now, testReleaseMembers: () => TEST_MEMBERS });
  t.after(() => restarted.close());
  await assert.rejects(restarted.execute(id, ALL), { code: "CONFLICT" });
  await restarted.verify(id, ALL);
  assert.equal(s.fake.state.dispatched.length, 1);
  // The confirmed issue blocks a release of its hold.
  const rel = await restarted.preview("release", { campaignId: "test-bulk-free", actionId: id }, ALL);
  assert.match(rel.blocked.join("; "), /test1234: recorded evidence shows issue_no 9200/);

  // Crash before the claim: reserved and consumed. No execute; after the approval expires verify marks them not sent.
  const s2 = bulkSetup(t);
  const id2 = await approved(s2, "issue", bulkInput());
  s2.fake.adapter.dispatch = () => new Promise(() => {});
  s2.flow.execute(id2, ALL);
  await new Promise(r => setImmediate(r));
  while (s2.flow.db.prepare("SELECT COUNT(*) AS n FROM items WHERE action_id = ? AND status = 'reserved'").get(id2).n < 2) await new Promise(r => setTimeout(r, 1));
  const again = openCouponWriteFlow({ path: s2.path, adapter: s2.fake.adapter, now: () => s2.clock.now, testReleaseMembers: () => TEST_MEMBERS });
  t.after(() => again.close());
  await assert.rejects(again.execute(id2, ALL), { code: "CONFLICT" });
  s2.tick(11 * MIN);
  assert.deepEqual(statusOf(await again.verify(id2, ALL)), { test1234: "not_sent", test12345: "not_sent" });
  const lead = s2.flow.db.prepare("SELECT key, method, path, body FROM items WHERE action_id = ? ORDER BY seq").get(id2);
  assert.equal(claimDispatch(s2.flow.db, lead.key, payloadHash(lead.method, lead.path, JSON.parse(lead.body)), s2.clock.now), false);
});

test("native bulk: count 1 (partial) is never success; the issued member keeps its number and its hold", async t => {
  const s = bulkSetup(t, { issue: ["test1234"] });
  const report = await s.flow.execute(await approved(s, "issue", bulkInput()), ALL);
  assert.equal(report.outcome, "UNVERIFIED");
  assert.deepEqual(statusOf(report), { test1234: "mismatch", test12345: "submitted" });
  assert.equal(report.items[0].result.verification.issueNo, "9100");
  assert.match(report.items[1].result.verification.reason, /not yet reflected/);
  assert.equal(s.fake.state.dispatched.length, 1);
});

test("native bulk: ledger lag stays SUBMITTED_UNVERIFIED until a read-only verify sees both rows", async t => {
  const s = bulkSetup(t, { lag: true });
  const id = await approved(s, "issue", bulkInput());
  const first = await s.flow.execute(id, ALL);
  assert.deepEqual([first.outcome, first.counts.submittedUnverified], ["UNVERIFIED", 2]);
  s.reflect();
  const later = await s.flow.verify(id, ALL);
  assert.deepEqual([later.outcome, statusOf(later)], ["VERIFIED", { test1234: "verified", test12345: "verified" }]);
  assert.equal(s.fake.state.dispatched.length, 1);
});

test("native bulk: 4xx is failed, 5xx and a lost answer are uncertain; all held, never resent", async t => {
  for (const [answer, want] of [[{ outcome: "rejected", httpStatus: 422 }, "failed"], [{ outcome: "uncertain", httpStatus: 500 }, "uncertain"],
    [{ outcome: "uncertain", httpStatus: null }, "uncertain"]]) {
    const s = bulkSetup(t, { answer: async () => answer });
    const id = await approved(s, "issue", bulkInput());
    const report = await s.flow.execute(id, ALL);
    assert.deepEqual(statusOf(report), { test1234: want, test12345: want });
    await s.flow.verify(id, ALL);
    assert.equal(s.fake.state.dispatched.length, 1);
    assert.match((await s.flow.preview("issue", bulkInput({ campaignId: "test-native-bulk-2" }), ALL)).blocked.join(), /server record exists/);
  }
});

test("native bulk release: a member-ledger lag never frees a hold whose issue a read has seen or the whole ledger shows", async t => {
  // Partial: test1234 issued (seen by both ledgers), then the member filter lags and later reads see nothing at all.
  const s = bulkSetup(t, { issue: ["test1234"] });
  const id = await approved(s, "issue", bulkInput());
  await s.flow.execute(id, ALL);
  const realIssues = s.fake.adapter.readIssues, realAll = s.fake.adapter.readAllIssues;
  s.fake.adapter.readIssues = async (no, m) => ({ complete: true, rows: [] });
  s.fake.adapter.readAllIssues = async () => ({ complete: true, rows: [] });
  s.fake.state.coupon.issued_count = "0";
  const again = await s.flow.verify(id, ALL);
  assert.deepEqual(again.items[0].result.verification.seenIssueNos, ["9100"], "earlier evidence survives a lagging re-read");
  s.tick(MIN);
  const rel = await s.flow.preview("release", { campaignId: "test-bulk-free", actionId: id }, ALL);
  assert.match(rel.blocked.join("; "), new RegExp(`issue:${COUPON}:test1234: recorded evidence shows issue_no 9100`));
  assert.deepEqual(rel.terms.keys, [`issue:${COUPON}:test12345`]);

  // No recorded evidence (a 4xx answer is never verified), but the whole ledger shows an issue the member filter misses.
  const s2 = bulkSetup(t, { answer: async (item, state) => {
    state.issued["9300"] = s2.clock.now;
    (state.ledger[`${COUPON}:test12345`] ||= []).push("9300");
    return { outcome: "rejected", httpStatus: 422 };
  } });
  const id2 = await approved(s2, "issue", bulkInput());
  await s2.flow.execute(id2, ALL);
  s2.fake.adapter.readIssues = async () => ({ complete: true, rows: [] });
  s2.tick(MIN);
  const rel2 = await s2.flow.preview("release", { campaignId: "test-bulk-free", actionId: id2 }, ALL);
  assert.match(rel2.blocked.join("; "), /test12345: whole coupon ledger shows issue_no 9300/);
  s.fake.adapter.readIssues = realIssues; s.fake.adapter.readAllIssues = realAll;
});

test("direct gateway claim: an array body on a non-native-bulk reservation is refused", async t => {
  const s = setup(t, { members: BULK_MEMBERS });
  // A single-member reservation has no batch body check; the array guard alone refuses it.
  const id = await approved(s, "issue", issueInput({ campaignId: "plain-single", memberIds: ["goflvotus"] }));
  s.fake.adapter.dispatch = async item => {
    const body = { member_id: ["customer01", "goflvotus"] };
    const path = item.path;
    s.flow.db.prepare("UPDATE items SET body = ?, payload_hash = ? WHERE key = ?").run(JSON.stringify(body), payloadHash("POST", path, body), item.key);
    s.forged = claimDispatch(s.flow.db, item.key, payloadHash("POST", path, body), s.clock.now);
    return { outcome: "rejected", httpStatus: 409 };
  };
  await s.flow.execute(id, ALL);
  assert.equal(s.forged, false);
});

test("native bulk: parallel verifies merge issue evidence; a later empty read never drops it", async t => {
  const s = bulkSetup(t, { lag: true });
  const id = await approved(s, "issue", bulkInput());
  await s.flow.execute(id, ALL);
  // Verify B reads empty ledgers, then stalls; verify A then sees the issues in the whole ledger only (member filter lags),
  // which leaves both records submitted and stores their numbers; B finishes last from its older read.
  let stall = true, resume;
  const gate = new Promise(r => { resume = r; });
  s.fake.adapter.readMemberCoupons = async () => { if (stall) { stall = false; await gate; } return { complete: true, rows: [] }; };
  const b = s.flow.verify(id, ALL);
  await new Promise(r => setTimeout(r, 5));
  s.fake.adapter.readIssues = async () => ({ complete: true, rows: [] });
  s.reflect();
  await s.flow.verify(id, ALL);
  resume();
  const report = await b;
  assert.deepEqual(statusOf(report), { test1234: "submitted", test12345: "submitted" });
  assert.deepEqual(report.items.map(i => i.result.verification.seenIssueNos), [["9100"], ["9101"]]);
  s.tick(MIN);
  assert.match((await s.flow.preview("release", { campaignId: "test-bulk-free", actionId: id }, ALL)).blocked.join("; "), /recorded evidence shows issue_no 9100/);
});

test("native bulk: issue evidence saved after the release checks blocks the approved release; an in-flight POST cannot be released", async t => {
  // A 4xx leaves both held with no evidence and empty ledgers: releasable at once under the TEST-mode rule.
  const s = bulkSetup(t, { answer: async () => ({ outcome: "rejected", httpStatus: 422 }) });
  const id = await approved(s, "issue", bulkInput());
  await s.flow.execute(id, ALL);
  s.tick(MIN);
  const rel = await s.flow.preview("release", { campaignId: "test-bulk-free", actionId: id }, ALL);
  assert.equal(rel.approvable, true, JSON.stringify(rel.blocked));
  operatorApproves(s, rel.actionId, "samplas-operator", adminEvidence(s));
  // While the execute re-checks, a verify stores an issue number on the first record (status and updated unchanged).
  const real = s.fake.adapter.readIssues;
  s.fake.adapter.readIssues = async (no, m) => {
    const key = `issue:${COUPON}:test1234`;
    const row = s.flow.db.prepare("SELECT result FROM items WHERE key = ?").get(key);
    const r = JSON.parse(row.result);
    s.flow.db.prepare("UPDATE items SET result = ? WHERE key = ?").run(JSON.stringify({ ...r, verification: { seenIssueNos: ["9400"] } }), key);
    return real(no, m);
  };
  await assert.rejects(s.flow.execute(rel.actionId, ALL), e => e.code === "CONFLICT" && /changed after the release checks/.test(e.message));
  assert.equal(s.flow.db.prepare("SELECT COUNT(*) AS n FROM items WHERE action_id = ? AND status = 'released'").get(id).n, 0);

  // POST in flight (claimed, no answer yet): a release preview gets no test-mode shortcut.
  const s2 = bulkSetup(t);
  const id2 = await approved(s2, "issue", bulkInput());
  let answer;
  s2.fake.adapter.dispatch = async item => {
    claimDispatch(s2.flow.db, item.key, payloadHash(item.method, item.path, item.body), s2.clock.now);
    return new Promise(r => { answer = r; });
  };
  const running = s2.flow.execute(id2, ALL);
  while (!answer) await new Promise(r => setTimeout(r, 1));
  s2.tick(MIN);
  const inflight = await s2.flow.preview("release", { campaignId: "test-bulk-free", actionId: id2 }, ALL);
  assert.equal(inflight.approvable, false);
  assert.match(inflight.blocked.join("; "), /dispatching|changed less than 24 hours/);
  answer({ outcome: "rejected", httpStatus: 422 });
  await running;
});

test("MCP: nativeBulk true passes argument validation as a boolean and reaches the native bulk preview; strings and numbers are refused", async t => {
  const s = bulkSetup(t);
  const ctx = { ...ALL, writeFlow: () => s.flow };
  const preview = await runReadTool("preview_coupon_issue", bulkInput(), {}, ctx);
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.deepEqual([preview.data.approvable, preview.data.terms.nativeBulk, preview.data.terms.memberIds], [true, true, BULK]);
  const off = await runReadTool("preview_coupon_issue", bulkInput({ nativeBulk: false, campaignId: "test-native-bulk-off" }), {}, ctx);
  assert.equal(off.ok, true, JSON.stringify(off));
  assert.equal(off.data.terms.nativeBulk, undefined, "false keeps the sequential batch");
  for (const bad of ["true", "false", 1, 0, null, {}]) {
    const r = await runReadTool("preview_coupon_issue", bulkInput({ nativeBulk: bad }), {}, ctx);
    assert.deepEqual([r.ok, r.error?.code], [false, "VALIDATION_FAILED"], JSON.stringify(bad));
    assert.match(r.error.message, /nativeBulk: must be a boolean/);
  }
});

// ---- STEP 5: Native Bulk for 2-11 allowlisted test members ----
const allow = ids => ({ flowOptions: { testReleaseMembers: () => ids }, members: ids, issue: ids });

test("native bulk 3, 10 and 11 members: one POST with the exact sorted array, count n, VERIFIED n/n", async t => {
  for (const n of [3, 10, 11]) {
    const ids = TEST12.slice(0, n);
    const s = bulkSetup(t, allow(ids));
    const p = await s.flow.preview("issue", bulkInput({ memberIds: [...ids].reverse() }), ALL);
    assert.equal(p.approvable, true, JSON.stringify(p.blocked));
    assert.deepEqual([p.terms.memberIds, p.terms.issueCount], [ids, n]);
    operatorApproves(s, p.actionId);
    const report = await s.flow.execute(p.actionId, ALL);
    assert.equal(s.fake.state.dispatched.length, 1, `n=${n}`);
    assert.deepEqual(s.fake.state.dispatched[0].body, { member_id: ids });
    assert.deepEqual([report.outcome, report.counts.verified], ["VERIFIED", n], `n=${n}`);
    assert.equal(new Set(report.items.map(i => i.result.verification.issueNo)).size, n);
    assert.equal(report.items[0].result.verification.fullLedger.issuedCount, n);
  }
});

test("native bulk 10 members, count 9 (partial): never VERIFIED; issued members keep their numbers, the missing one stays unverified", async t => {
  const ids = TEST12.slice(0, 10);
  const s = bulkSetup(t, { ...allow(ids), issue: ids.slice(0, 9) });
  const report = await s.flow.execute(await approved(s, "issue", bulkInput({ memberIds: ids })), ALL);
  assert.equal(report.outcome, "UNVERIFIED");
  assert.deepEqual([report.counts.mismatch, report.counts.submittedUnverified, report.counts.verified], [9, 1, 0]);
  assert.ok(report.items.slice(0, 9).every(i => i.result.verification.seenIssueNos.length === 1));
  assert.equal(s.fake.state.dispatched.length, 1);
});

test("native bulk 11 members with ledger lag: SUBMITTED_UNVERIFIED, then VERIFIED 11/11 by a read-only verify", async t => {
  const ids = TEST12.slice(0, 11);
  const s = bulkSetup(t, { ...allow(ids), lag: true });
  const id = await approved(s, "issue", bulkInput({ memberIds: ids }));
  assert.deepEqual([(await s.flow.execute(id, ALL)).counts.submittedUnverified], [11]);
  s.reflect();
  assert.deepEqual([(await s.flow.verify(id, ALL)).counts.verified, s.fake.state.dispatched.length], [11, 1]);
});

test("native bulk: issue evidence a verify stores while the POST is under way survives the saved answer", async t => {
  let id;
  const s = bulkSetup(t, { answer: async (item, state) => {
    for (const [i, m] of BULK.entries()) { const no = String(9500 + i); state.issued[no] = s.clock.now; (state.ledger[`${COUPON}:${m}`] ||= []).push(no); }
    // Member filter lags; a parallel verify sees the issues in the whole ledger only and stores their numbers.
    s.fake.adapter.readIssues = async () => ({ complete: true, rows: [] });
    await s.flow.verify(id, ALL);
    // Then the whole ledger lags too, so the post-answer verify reads nothing new.
    s.fake.adapter.readAllIssues = async () => ({ complete: true, rows: [] });
    s.fake.state.coupon.issued_count = "0";
    s.tick(300);
    return { outcome: "submitted", httpStatus: 201, count: { [COUPON]: 2 } };
  } });
  id = await approved(s, "issue", bulkInput());
  const report = await s.flow.execute(id, ALL);
  assert.deepEqual(statusOf(report), { test1234: "submitted", test12345: "submitted" });
  assert.deepEqual(report.items.map(i => i.result.verification.seenIssueNos), [["9500"], ["9501"]]);
  assert.deepEqual(report.items.map(i => [i.result.httpStatus, i.result.count[COUPON]]), [[201, 2], [201, 2]]);
  s.tick(MIN);
  assert.match((await s.flow.preview("release", { campaignId: "test-bulk-free", actionId: id }, ALL)).blocked.join("; "), /recorded evidence shows issue_no 9500/);
});

// ---- STEP 6: same-second issue times (Cafe24 stamps whole seconds) ----
// Live case 2026-12-08 (action 871a7feb): POST 21:47:11.190, answer 21:47:11.508 (318 ms), Cafe24 issued_date 21:47:11.000.
const SEC3 = ["goflvotus", "test1234", "test12345"];
function secondSetup(t, { members = SEC3, stamp = sent => Math.floor(sent / 1000) * 1000, count, issue = members, answerMs = 318, customer = false } = {}) {
  let sent;
  const s = bulkSetup(t, { flowOptions: customer ? { customerNativeBulk: () => true } : { testReleaseMembers: () => members }, members, test: !customer, answer: async (item, state) => {
    sent = s.clock.now;
    s.tick(answerMs);
    for (const [i, m] of issue.entries()) {
      const no = String(6086983483101831368n + BigInt(i));
      state.issued[no] = typeof stamp === "function" ? stamp(sent, m) : stamp;
      (state.ledger[`${COUPON}:${m}`] ||= []).push(no);
    }
    return { outcome: "submitted", httpStatus: 201, count: count ?? { [COUPON]: issue.length } };
  } });
  s.run = async (beforeExecute = () => {}) => {
    const id = await approved(s, "issue", bulkInput({ memberIds: members }));
    beforeExecute();
    s.tick((1190 - (s.clock.now % 1000)) % 1000);
    assert.equal(s.clock.now % 1000, 190);
    return [id, await s.flow.execute(id, ALL)];
  };
  return s;
}
const statuses = report => report.items.map(i => i.status);

test("STEP 6 live replay: 3 members, POST .190, answer .508, issued .000 of the same second -> VERIFIED 3/3 by the batch rule", async t => {
  const s = secondSetup(t);
  const [, report] = await s.run();
  assert.deepEqual([report.outcome, report.counts.verified, s.fake.state.dispatched.length], ["VERIFIED", 3, 1]);
  assert.ok(report.items.every(i => i.result.verification.windowRule === "same-second batch"));
  assert.deepEqual(report.items.map(i => i.result.verification.issueNo), ["6086983483101831368", "6086983483101831369", "6086983483101831370"]);
});

test("STEP 6: the 2-member next-second case still verifies by the strict rule", async t => {
  const s = secondSetup(t, { members: BULK, answerMs: 900, stamp: sent => Math.floor(sent / 1000) * 1000 + 1000 });
  const [, report] = await s.run();
  assert.deepEqual([report.outcome, report.counts.verified], ["VERIFIED", 2]);
  assert.ok(report.items.every(i => i.result.verification.windowRule === undefined));
});

test("STEP 6: an earlier second, a time after the answer, a split second or a short count never verifies", async t => {
  const cases = [
    ["previous second", { stamp: sent => Math.floor(sent / 1000) * 1000 - 1000 }, ["submitted", "submitted", "submitted"]],
    ["after the answer", { stamp: sent => Math.floor(sent / 1000) * 1000 + 1000 }, ["submitted", "submitted", "submitted"]],
    ["one member in another second", { stamp: (sent, m) => Math.floor(sent / 1000) * 1000 - (m === "test12345" ? 1000 : 0) }, ["submitted", "submitted", "submitted"]],
    ["count 2 for 3 members", { count: { [COUPON]: 2 } }, ["mismatch", "mismatch", "mismatch"]],
    ["count 3 but only 2 issued", { issue: SEC3.slice(0, 2), count: { [COUPON]: 3 } }, ["submitted", "submitted", "submitted"]]
  ];
  for (const [name, options, want] of cases) {
    const s = secondSetup(t, options);
    const [id, report] = await s.run();
    assert.deepEqual(statuses(report), want, name);
    assert.equal(report.counts.verified, 0, name);
    assert.equal(s.fake.state.dispatched.length, 1, name);
    // Evidence of every issue seen is kept and blocks release.
    s.tick(MIN);
    if (report.items.some(i => i.result.verification.seenIssueNos?.length)) {
      assert.match((await s.flow.preview("release", { campaignId: "test-bulk-free", actionId: id }, ALL)).blocked.join("; "), /issue_no|evidence|ledger/, name);
    }
  }
});

test("STEP 6: a same-second batch with a member issued twice or a lost answer stays unresolved", async t => {
  const dup = secondSetup(t);
  await assert.rejects(dup.run(() => {
    dup.fake.state.ledger[`${COUPON}:test1234`] = ["6086983483101830001"];
    dup.fake.state.issued["6086983483101830001"] = NOW;
  }), /already issued \(issue_no 6086983483101830001\)/, "a pre-existing issue stops the POST");
  assert.equal(dup.fake.state.dispatched.length, 0);
  const lost = secondSetup(t);
  const answer = lost.fake.adapter.dispatch;
  lost.fake.adapter.dispatch = async item => { await answer(item); throw new Error("socket hang up"); };
  const [, report] = await lost.run();
  assert.deepEqual([report.counts.verified, report.items.every(i => i.status === "uncertain")], [0, true]);
});

test("STEP 6: the whole ledger must show the batch in the same second the member ledger shows", async t => {
  const s = secondSetup(t);
  const real = s.fake.adapter.readAllIssues;
  const [, report] = await s.run(() => {
    // After the POST the whole ledger stamps every row one second earlier than the member ledgers do.
    s.fake.adapter.readAllIssues = async (...args) => {
      const out = await real(...args);
      if (!s.fake.state.dispatched.length) return out;
      return { ...out, rows: out.rows.map(r => ({ ...r, issued_date: new Date(Date.parse(r.issued_date) - 1000).toISOString() })) };
    };
  });
  assert.deepEqual([report.counts.verified, statuses(report)], [0, ["submitted", "submitted", "submitted"]]);
});

test("STEP 6 recovery: a same-second batch left SUBMITTED_UNVERIFIED by the old rule verifies by a read-only verify, no new POST", async t => {
  const s = secondSetup(t);
  // The record as the old rule left it in production: submitted, reason "not strictly inside".
  const realVerify = s.fake.adapter.readAllIssues;
  const [id, first] = await s.run(() => {
    // Whole ledger lags only after the pre-dispatch check, so the first verify cannot decide.
    s.fake.adapter.readAllIssues = async (...args) => (s.fake.state.dispatched.length ? { complete: false, rows: [] } : realVerify(...args));
  });
  assert.deepEqual(statuses(first), ["submitted", "submitted", "submitted"]);
  s.flow.db.prepare("UPDATE items SET result = json_set(result, '$.verification.reason', ?) WHERE action_id = ?")
    .run("issue time not strictly inside this POST's window; stays unverified", id);
  s.fake.adapter.readAllIssues = realVerify;
  s.tick(MIN);
  const report = await s.flow.verify(id, ALL);
  assert.deepEqual([report.outcome, report.counts.verified, s.fake.state.dispatched.length], ["VERIFIED", 3, 1]);
});

// ---- STEP 8: customer Native Bulk (COUPON_NATIVE_BULK_CUSTOMERS=on), 2-11 members, never the test-mode exemption ----
const CUSTOMERS = Array.from({ length: 12 }, (_, i) => `customer${String(i + 1).padStart(2, "0")}`);
const customerSetup = (t, { on = true, members = CUSTOMERS, ...rest } = {}) =>
  bulkSetup(t, { flowOptions: { customerNativeBulk: () => on }, members, test: false, ...rest });
const customerInput = (ids, extra = {}) => bulkInput({ campaignId: "garage-receipt", memberIds: ids, ...extra });

test("STEP 8 customer native bulk is off by default and never opens through the test path", async t => {
  const off = customerSetup(t, { on: false });
  const p = await off.flow.preview("issue", customerInput(CUSTOMERS.slice(0, 2)), ALL);
  assert.equal(p.approvable, false);
  assert.match(p.blocked.join("; "), /customer native bulk is off \(COUPON_NATIVE_BULK_CUSTOMERS is not on\)/);
  // A TEST coupon with a customer in the array is customer mode and is refused even with the setting on.
  const mixed = bulkSetup(t, { flowOptions: { customerNativeBulk: () => true }, members: [...BULK, "customer01"] });
  const q = await mixed.flow.preview("issue", customerInput(["customer01", "test1234"]), ALL);
  assert.equal(q.approvable, false);
  assert.match(q.blocked.join("; "), /customer native bulk refuses a TEST coupon/);
  assert.equal(off.fake.state.dispatched.length + mixed.fake.state.dispatched.length, 0);
  // The server setting: only the exact value "on" enables it.
  const { mcpConfigFromEnv } = await import("../scripts/mcp/mcp-route.mjs");
  assert.deepEqual(["", "true", "ON", "on"].map(v => mcpConfigFromEnv({ COUPON_NATIVE_BULK_CUSTOMERS: v }, 8787).couponCustomerNativeBulk()), [false, false, false, true]);
  assert.equal(mcpConfigFromEnv({}, 8787).couponCustomerNativeBulk(), false);
});

test("STEP 8 customer native bulk 2, 3 and 11 members: mode bound in terms, one POST, VERIFIED n/n; twelve refused", async t => {
  for (const n of [2, 3, 11]) {
    const ids = CUSTOMERS.slice(0, n);
    const s = customerSetup(t, { issue: ids });
    const p = await s.flow.preview("issue", customerInput(ids), ALL);
    assert.equal(p.approvable, true, JSON.stringify(p.blocked));
    assert.deepEqual([p.terms.nativeBulkMode, p.terms.memberIds, p.terms.issueSms], ["customer", ids, false]);
    operatorApproves(s, p.actionId);
    const report = await s.flow.execute(p.actionId, ALL);
    assert.deepEqual([report.outcome, report.counts.verified, s.fake.state.dispatched.length], ["VERIFIED", n, 1], `n=${n}`);
    assert.deepEqual(s.fake.state.dispatched[0].body, { member_id: ids });
  }
  const s12 = customerSetup(t);
  assert.match((await s12.flow.preview("issue", customerInput(CUSTOMERS), ALL)).blocked.join("; "), /needs 2-11 unique members/);
});

test("STEP 8 customer coupon must be ACTIVE exact M/M with issue email OFF; any ineligible member blocks the whole approval", async t => {
  const coupons = [["paused", { issue_status: "stopped" }, /not ACTIVE/], ["auto issue", { issue_sub_type: "A" }, /exact M\/M coupon/],
    ["email on", { send_email_for_issue: "T" }, /issue email OFF/]];
  for (const [name, extra, reason] of coupons) {
    const s = customerSetup(t);
    Object.assign(s.fake.state.coupon, extra);
    const p = await s.flow.preview("issue", customerInput(CUSTOMERS.slice(0, 2)), ALL);
    assert.equal(p.approvable, false, name);
    assert.match(p.blocked.join("; "), reason, name);
  }
  const ids = CUSTOMERS.slice(0, 3);
  const cases = [
    ["blacklisted", null, { ...batchMembers(ids), customer02: { member_id: "customer02", use_blacklist: "T" } }, /customer02: .*blacklist/i],
    ["missing member", null, batchMembers(ids.slice(0, 2)), /customer03/],
    ["already issued", s => { s.fake.state.ledger[`${COUPON}:customer03`] = ["5001"]; }, batchMembers(ids), /already issued \(issue_no 5001\)/],
    ["duplicate ID", null, batchMembers(ids), /refuses excluded members: customer01/, [...ids, "customer01"]]
  ];
  for (const [name, prep, members, reason, input = ids] of cases) {
    const s = bulkSetup(t, { flowOptions: { customerNativeBulk: () => true }, test: false });
    s.fake.adapter.readMember = async id => members[id] ? { status: "FOUND", row: members[id] } : { status: "NOT_FOUND", row: null };
    prep?.(s);
    const p = await s.flow.preview("issue", customerInput(input), ALL);
    assert.equal(p.approvable, false, name);
    assert.match(p.blocked.join("; "), reason, name);
  }
});

test("STEP 8 customer: setting off after approval, at claim, or a mode rewrite never reaches Cafe24", async t => {
  const ids = CUSTOMERS.slice(0, 2);
  let on = true;
  const s = bulkSetup(t, { flowOptions: { customerNativeBulk: () => on }, members: ids, issue: ids, test: false });
  const id = await approved(s, "issue", customerInput(ids));
  on = false;
  await assert.rejects(s.flow.execute(id, ALL), /customer native bulk is off/);
  assert.equal(s.fake.state.dispatched.length, 0);
  // Claim time: the flow still sees "on", the gateway's setting is off.
  const g = customerSetup(t, { members: ids, issue: ids });
  g.fake.adapter.dispatch = async item => {
    const hash = payloadHash(item.method, item.path, item.body);
    g.claims.push(claimDispatch(g.flow.db, item.key, hash, g.clock.now, false, [], false));
    // Rewriting the approved mode to "test" does not help: this coupon is not a TEST coupon.
    g.flow.db.prepare("UPDATE actions SET terms = json_set(terms, '$.nativeBulkMode', 'test') WHERE id = ?").run(g.id);
    g.claims.push(claimDispatch(g.flow.db, item.key, hash, g.clock.now, false, ids, true));
    g.flow.db.prepare("UPDATE actions SET terms = json_set(terms, '$.nativeBulkMode', 'other') WHERE id = ?").run(g.id);
    g.claims.push(claimDispatch(g.flow.db, item.key, hash, g.clock.now, false, ids, true));
    return { outcome: "rejected", httpStatus: 409, error: "No matching reservation, or it was already dispatched" };
  };
  g.id = await approved(g, "issue", customerInput(ids));
  await g.flow.execute(g.id, ALL);
  assert.deepEqual(g.claims, [false, false, false]);
});

test("STEP 8 customer: partial count, lost answer, ledger lag and same-second issue keep the TEST-mode safety rules", async t => {
  const ids = CUSTOMERS.slice(0, 3);
  const partial = customerSetup(t, { issue: ids, count: { [COUPON]: 2 } });
  const r1 = await partial.flow.execute(await approved(partial, "issue", customerInput(ids)), ALL);
  assert.deepEqual([r1.counts.verified, r1.counts.mismatch], [0, 3]);
  const lost = customerSetup(t, { answer: async () => { throw new Error("socket hang up"); } });
  const r2 = await lost.flow.execute(await approved(lost, "issue", customerInput(ids)), ALL);
  assert.deepEqual([r2.counts.verified, statuses(r2)], [0, ["uncertain", "uncertain", "uncertain"]]);
  const lag = customerSetup(t, { issue: ids, lag: true });
  const id = await approved(lag, "issue", customerInput(ids));
  assert.equal((await lag.flow.execute(id, ALL)).counts.submittedUnverified, 3);
  lag.reflect();
  assert.deepEqual([(await lag.flow.verify(id, ALL)).counts.verified, lag.fake.state.dispatched.length], [3, 1]);
  const same = secondSetup(t, { members: ids, customer: true });
  const [, r3] = await same.run();
  assert.deepEqual([r3.counts.verified, r3.items[0].result.verification.windowRule], [3, "same-second batch"]);
  const before = secondSetup(t, { members: ids, customer: true, stamp: sent => Math.floor(sent / 1000) * 1000 - 1000 });
  assert.equal((await before.run())[1].counts.verified, 0);
});

test("STEP 8 customer holds keep the 24-hour release wait, even for IDs on the test list", async t => {
  // Test-listed IDs on a non-TEST coupon are customer mode: no exemption.
  const s = bulkSetup(t, { flowOptions: { customerNativeBulk: () => true }, test: false,
    answer: async () => ({ outcome: "rejected", httpStatus: 422, error: "refused" }) });
  const id = await approved(s, "issue", customerInput(BULK));
  assert.equal(JSON.parse(s.flow.db.prepare("SELECT terms FROM actions WHERE id = ?").get(id).terms).nativeBulkMode, "customer");
  await s.flow.execute(id, ALL);
  s.tick(MIN);
  const early = await s.flow.preview("release", { campaignId: "garage-release", actionId: id }, ALL);
  assert.equal(early.approvable, false);
  assert.match(early.blocked.join("; "), /changed less than 24 hours ago/);
  assert.equal(early.terms.testWaitExempt, undefined);
  s.tick(24 * 60 * MIN);
  assert.equal((await s.flow.preview("release", { campaignId: "garage-release", actionId: id }, ALL)).approvable, true);
});

test("STEP 8 native bulk refuses before the POST when existing issues plus the batch pass the 299-issue verify cap", async t => {
  for (const [existing, n, ok] of [[288, 11, true], [289, 11, false], [297, 2, true], [298, 2, false]]) {
    const ids = CUSTOMERS.slice(0, n);
    const s = customerSetup(t, { issue: ids });
    for (let i = 0; i < existing; i++) (s.fake.state.ledger[`${COUPON}:other${String(i).padStart(4, "0")}`] ||= []).push(String(700000 + i));
    const p = await s.flow.preview("issue", customerInput(ids), ALL);
    assert.equal(p.approvable, ok, `${existing}+${n}: ${p.blocked.join("; ")}`);
    if (!ok) assert.match(p.blocked.join("; "), new RegExp(`to ${existing + n} issues, past the 299-issue verify cap`));
    assert.equal(s.fake.state.dispatched.length, 0);
  }
});

// ---- STEP 8-B: the ledger cap is re-checked right before the POST, against parallel server actions too ----
const fillLedger = (s, count, from = 0) => {
  for (let i = from; i < from + count; i++) (s.fake.state.ledger[`${COUPON}:other${String(i).padStart(4, "0")}`] ||= []).push(String(700000 + i));
};
test("STEP 8-B cap: growth after preview, during the member checks, or an incomplete final read sends nothing; 288+11 still verifies", async t => {
  const ids = CUSTOMERS.slice(0, 11);
  // Preview at 288+11, one more issue before execute: the execute re-check refuses.
  const a = customerSetup(t, { issue: ids });
  fillLedger(a, 288);
  const idA = await approved(a, "issue", customerInput(ids));
  fillLedger(a, 1, 288);
  await assert.rejects(a.flow.execute(idA, ALL), /to 300 issues, past the 299-issue verify cap/);
  assert.equal(a.fake.state.dispatched.length, 0);
  // One more issue lands while the per-member pre-dispatch checks run: the final check refuses.
  const b = customerSetup(t, { issue: ids });
  fillLedger(b, 288);
  const idB = await approved(b, "issue", customerInput(ids));
  const readMember = b.fake.adapter.readMember;
  let calls = 0;
  b.fake.adapter.readMember = async id => { if (++calls === ids.length + 2) fillLedger(b, 1, 288); return readMember(id); };
  const rB = await b.flow.execute(idB, ALL);
  assert.deepEqual([b.fake.state.dispatched.length, statuses(rB).every(st => st === "not_sent")], [0, true]);
  assert.match(rB.items[0].result.reason, /300 issues \(289 issued, 0 pending on this server, 11 in this POST\)/);
  // The final whole-ledger read is incomplete: nothing is sent.
  const c = customerSetup(t, { issue: ids });
  fillLedger(c, 10);
  const idC = await approved(c, "issue", customerInput(ids));
  const readAll = c.fake.adapter.readAllIssues;
  let reads = 0;
  c.fake.adapter.readAllIssues = async no => (++reads === ids.length + 2 ? { complete: false, rows: [] } : readAll(no));
  const rC = await c.flow.execute(idC, ALL);
  assert.equal(c.fake.state.dispatched.length, 0);
  assert.match(rC.items[0].result.reason, /final pre-dispatch whole coupon ledger/);
  // 288 + 11 = 299 is inside the cap and verifies.
  const d = customerSetup(t, { issue: ids });
  fillLedger(d, 288);
  const rD = await d.flow.execute(await approved(d, "issue", customerInput(ids)), ALL);
  assert.deepEqual([rD.outcome, rD.counts.verified, d.fake.state.dispatched.length], ["VERIFIED", 11, 1]);
});

test("STEP 8-B cap: two server actions on one coupon never send past the cap together", async t => {
  const first = CUSTOMERS.slice(0, 11);
  const second = [...CUSTOMERS.slice(11), ...Array.from({ length: 10 }, (_, i) => `buyer${i}`)];
  const s = customerSetup(t, { members: [...first, ...second] });
  s.fake.adapter.dispatch = async item => {
    const hash = payloadHash(item.method, item.path, item.body);
    if (!claimDispatch(s.flow.db, item.key, hash, s.clock.now, false, [], true)) return { outcome: "rejected", httpStatus: 409 };
    s.fake.state.dispatched.push(item);
    for (const m of item.body.member_id) { const no = String(800000 + Object.keys(s.fake.state.issued).length); s.fake.state.issued[no] = s.clock.now; (s.fake.state.ledger[`${COUPON}:${m}`] ||= []).push(no); }
    s.tick(300);
    return { outcome: "submitted", httpStatus: 201, count: { [COUPON]: item.body.member_id.length } };
  };
  fillLedger(s, 280);
  const idA = await approved(s, "issue", customerInput(first));
  const idB = await approved(s, "issue", customerInput(second));
  // Both previews fit alone (280 + 11); together they would be 302.
  const results = await Promise.allSettled([s.flow.execute(idA, ALL), s.flow.execute(idB, ALL)]);
  const issued = Object.values(s.fake.state.ledger).flat().length;
  assert.ok(issued <= 299, `ledger ${issued}`);
  assert.ok(s.fake.state.dispatched.length <= 1);
  assert.ok(results.some(r => r.status === "rejected" || r.value.items.every(i => i.status === "not_sent")));
  // In sequence the second action is refused at its execute re-check.
  const t2 = customerSetup(t, { members: [...first, ...second] });
  fillLedger(t2, 280);
  const a2 = await approved(t2, "issue", customerInput(first));
  const b2 = await approved(t2, "issue", customerInput(second));
  t2.fake.adapter.dispatch = async item => {
    assert.ok(claimDispatch(t2.flow.db, item.key, payloadHash(item.method, item.path, item.body), t2.clock.now, false, [], true));
    t2.fake.state.dispatched.push(item);
    for (const m of item.body.member_id) { const no = String(810000 + Object.keys(t2.fake.state.issued).length); t2.fake.state.issued[no] = t2.clock.now; (t2.fake.state.ledger[`${COUPON}:${m}`] ||= []).push(no); }
    t2.tick(300);
    return { outcome: "submitted", httpStatus: 201, count: { [COUPON]: item.body.member_id.length } };
  };
  assert.equal((await t2.flow.execute(a2, ALL)).counts.verified, 11);
  await assert.rejects(t2.flow.execute(b2, ALL), /to 302 issues, past the 299-issue verify cap/);
  assert.equal(t2.fake.state.dispatched.length, 1);
});
