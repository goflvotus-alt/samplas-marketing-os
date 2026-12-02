// COUPON DIRECTOR STEP 07-G: passkey (WebAuthn) approver enrollment and approval, and the pre-write checks
// (grade restriction, required terms, exact issue match, release concurrency). A software P-256 authenticator stands in
// for Touch ID; it produces the same bytes a browser sends.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADMIN_RESULT_NO_ISSUE, approvalView, openCouponWriteFlow, verifyIssue } from "../scripts/coupon-write-flow.mjs";
import { COUPON_PASSKEY_ENROLL_PATH, handleCouponApprovalRequest } from "../scripts/coupon-approval-page.mjs";
import { createInvite, listApprovers, revoke } from "../scripts/coupon-passkey.mjs";

const HOST = "samplas.example";
const ORIGIN = `https://${HOST}`;
const COUPON = "6086921361800001302";
const ALL = { subject: "op", scopes: ["coupon:create", "coupon:update", "coupon:issue"] };
const NOW = Date.parse("2026-12-03T01:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const sha = v => createHash("sha256").update(v).digest();
const b64u = b => Buffer.from(b).toString("base64url");
const kst = t => new Date(t + 9 * HOUR).toISOString().slice(0, 16);

// Software authenticator: what a platform authenticator (Touch ID) returns, with switchable flags for negative tests.
function authenticator({ rpId = HOST, uv = true, counter = 0 } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = randomBytes(20);
  const jwk = publicKey.export({ format: "jwk" });
  const cose = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), Buffer.from(jwk.x, "base64url"),
    Buffer.from([0x22, 0x58, 0x20]), Buffer.from(jwk.y, "base64url")]);
  const state = { counter, uv, rpId };
  const authData = attested => {
    const head = Buffer.alloc(37);
    sha(state.rpId).copy(head, 0);
    head[32] = 0x01 | (state.uv ? 0x04 : 0) | (attested ? 0x40 : 0);
    head.writeUInt32BE(state.counter, 33);
    if (!attested) return head;
    const len = Buffer.alloc(2);
    len.writeUInt16BE(id.length);
    return Buffer.concat([head, Buffer.alloc(16), len, id, cose]);
  };
  return {
    state, id: b64u(id),
    create(challenge, origin = ORIGIN, publicKeyOverride) {
      const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }));
      return { id: b64u(id), clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData(true)),
        publicKey: b64u(publicKeyOverride ?? publicKey.export({ format: "der", type: "spki" })), alg: "-7" };
    },
    get(challenge, origin = ORIGIN) {
      if (state.counter) state.counter += 1;
      const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }));
      const data = authData(false);
      const signature = sign("sha256", Buffer.concat([data, sha(clientDataJSON)]), { key: privateKey, dsaEncoding: "der" });
      return { credentialId: b64u(id), clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(data), signature: b64u(signature) };
    }
  };
}

function fakeCafe24({ coupon = {}, members = { goflvotus: { member_id: "goflvotus", use_blacklist: "F", group_no: "1" } }, clock }) {
  const state = { coupon: { coupon_no: COUPON, coupon_name: "VIP 10%", issue_type: "M", issue_sub_type: "M", issue_status: "active", deleted: "F",
    benefit_type: "B", benefit_percentage: "10", available_period_type: "R", available_day_from_issued: "30", issue_member_group_no: null, ...coupon },
    ledger: {}, dispatched: [], ledgerOverride: null };
  return { state, adapter: {
    async readCoupon(no) { return String(no) === COUPON ? state.coupon : null; },
    async readMember(id) { return members[id] ? { status: "FOUND", row: members[id] } : { status: "NOT_FOUND", row: null }; },
    async readIssues(no, id) {
      if (state.ledgerOverride) return state.ledgerOverride(no, id);
      return { complete: true, rows: (state.ledger[`${no}:${id}`] || []).map(r => ({ coupon_no: no, member_id: id, ...r })) };
    },
    async listCoupons() { return { complete: true, rows: [state.coupon] }; },
    async dispatch(item) {
      state.dispatched.push(item);
      if (state.onDispatch) return state.onDispatch(item);
      (state.ledger[`${COUPON}:${item.body.member_id}`] ||= []).push({ issue_no: String(9000 + state.dispatched.length), issued_date: new Date(clock.now).toISOString() });
      return { outcome: "submitted", httpStatus: 200, count: 1 };
    }
  } };
}
function setup(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "coupon-passkey-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { now: NOW };
  const fake = fakeCafe24({ clock, ...options });
  const flow = openCouponWriteFlow({ path: join(dir, "w.sqlite"), adapter: fake.adapter, now: () => clock.now });
  t.after(() => flow.close());
  const logs = [];
  // One HTTP request to the approval handler, as Render forwards it.
  const http = async (path, { method = "GET", form, remote = "10.0.0.7", origin = ORIGIN, host = HOST } = {}) => {
    const body = form ? new URLSearchParams(form).toString() : "";
    const req = { method, headers: { host, ...(origin ? { origin } : {}) }, socket: { remoteAddress: remote }, [Symbol.asyncIterator]: async function* () { yield Buffer.from(body); } };
    const res = { writeHead(st, h) { this.status = st; this.headers = h; }, end(text) { this.body = text; } };
    await handleCouponApprovalRequest(req, res, new URL(path, ORIGIN), { store: () => flow.db, now: () => clock.now, log: e => logs.push(e) });
    return res;
  };
  return { flow, fake, clock, logs, http, tick: ms => { clock.now += ms; } };
}
const attr = (html, name) => html.match(new RegExp(`${name}="([^"]*)"`))?.[1]?.replace(/&quot;/g, '"');
// Administrator invite, then the two enrollment steps in the approver's browser.
async function enroll(s, device, approver = "kim") {
  const { code } = createInvite(s.flow.db, { approver, createdBy: "owner", now: s.clock.now });
  const start = await s.http(COUPON_PASSKEY_ENROLL_PATH, { method: "POST", form: { step: "start", code } });
  assert.equal(start.status, 200, start.body);
  const done = await s.http(COUPON_PASSKEY_ENROLL_PATH, { method: "POST", form: { step: "finish", code, ...device.create(attr(start.body, "data-challenge")) } });
  return { code, start, done };
}
// The approval page in the approver's browser: GET, sign the page's challenge, POST.
async function approveWith(s, actionId, device, { extra = {}, mutate = a => a, origin } = {}) {
  const page = await s.http(`/api/coupon-approvals/${actionId}`);
  const form = { requestHash: attr(page.body, 'name="requestHash" value'), formToken: attr(page.body, 'name="formToken" value'),
    ...mutate(device.get(attr(page.body, "data-challenge"), origin)), ...extra };
  return { page, form, res: await s.http(`/api/coupon-approvals/${actionId}`, { method: "POST", form }) };
}
const issueInput = (memberIds = ["goflvotus"]) => ({ campaignId: "passkey-test", couponNo: COUPON, memberIds });

test("enrollment: one-time admin invite, Touch ID passkey, invite used once; no password anywhere", async t => {
  const s = setup(t);
  const mac = authenticator();
  const form = await s.http(COUPON_PASSKEY_ENROLL_PATH);
  assert.equal(form.status, 200);
  assert.doesNotMatch(form.body, /비밀번호|COUPON_APPROVERS/, "no password, only the one-time code");
  const { code, start, done } = await enroll(s, mac);
  assert.match(start.headers["Content-Security-Policy"], /script-src 'nonce-[^']+'/);
  assert.equal(attr(start.body, "data-rp"), HOST);
  assert.deepEqual([done.status, /kim/.test(done.body)], [200, true]);
  const again = await s.http(COUPON_PASSKEY_ENROLL_PATH, { method: "POST", form: { step: "start", code } });
  assert.equal(again.status, 403, "invite is one use");
  const listed = listApprovers(s.flow.db);
  assert.equal(listed.credentials.length, 1);
  assert.equal(listed.credentials[0].approver, "kim");
  assert.ok(!JSON.stringify(listed).includes(code), "list never shows codes");
  assert.equal(s.flow.db.prepare("SELECT count(*) n FROM approver_invites WHERE code_hash = ?").get(code).n, 0, "code stored only as a hash");
});

test("enrollment refuses: wrong, expired or revoked code; loopback; cross-site; no user verification; other site; swapped key; non-ES256", async t => {
  const s = setup(t);
  const step = (form, opts) => s.http(COUPON_PASSKEY_ENROLL_PATH, { method: "POST", form, ...opts });
  assert.equal((await step({ step: "start", code: "x".repeat(27) })).status, 403);
  const expired = createInvite(s.flow.db, { approver: "kim", createdBy: "owner", now: s.clock.now });
  s.tick(16 * MIN);
  assert.equal((await step({ step: "start", code: expired.code })).status, 403);
  const revoked = createInvite(s.flow.db, { approver: "lee", createdBy: "owner", now: s.clock.now });
  revoke(s.flow.db, { approver: "lee", by: "owner", now: s.clock.now });
  assert.equal((await step({ step: "start", code: revoked.code })).status, 403);
  assert.throws(() => createInvite(s.flow.db, { approver: "Kim", createdBy: "owner" }), /lowercase/);
  assert.throws(() => createInvite(s.flow.db, { approver: "kim", createdBy: "" }), /createdBy/);
  const { code } = createInvite(s.flow.db, { approver: "kim", createdBy: "owner", now: s.clock.now });
  assert.equal((await step({ step: "start", code }, { remote: "::ffff:127.0.0.1" })).status, 403, "loopback (MCP host) refused");
  assert.equal((await step({ step: "start", code }, { origin: "https://evil.example" })).status, 403, "cross-site post refused");
  const challengeOf = async () => attr((await step({ step: "start", code })).body, "data-challenge");
  const cases = [
    ["USER_NOT_VERIFIED", () => authenticator({ uv: false })],
    ["RP_ID_MISMATCH", () => authenticator({ rpId: "evil.example" })]
  ];
  for (const [reason, make] of cases) {
    const res = await step({ step: "finish", code, ...make().create(await challengeOf()) });
    assert.equal(res.status, 403);
    assert.equal(s.logs.at(-1).result, reason);
  }
  const res = await step({ step: "finish", code, ...authenticator().create(await challengeOf(), "https://evil.example") });
  assert.equal(s.logs.at(-1).result, "ORIGIN_MISMATCH", res.body);
  const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "der", type: "spki" });
  await step({ step: "finish", code, ...authenticator().create(await challengeOf(), ORIGIN, other) });
  assert.equal(s.logs.at(-1).result, "PUBLIC_KEY_INVALID", "public key must be the one in the authenticator data");
  await step({ step: "finish", code, ...authenticator().create(await challengeOf()), alg: "-257" });
  assert.equal(s.logs.at(-1).result, "ALGORITHM_UNSUPPORTED");
  const first = await challengeOf();
  await challengeOf();
  await step({ step: "finish", code, ...authenticator().create(first) });
  assert.equal(s.logs.at(-1).result, "CHALLENGE_MISMATCH", "only the latest enrollment challenge counts");
  assert.equal(listApprovers(s.flow.db).credentials.length, 0);
});

test("approval: Touch ID passkey approves exactly the shown request once, within 10 minutes; execute uses it", async t => {
  const s = setup(t);
  const mac = authenticator();
  await enroll(s, mac);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  const { page, form, res } = await approveWith(s, p.actionId, mac);
  for (const label of ["쿠폰 이름", "VIP 10%", "정률 10%", "회원등급 제한", "발급일부터 30일", "goflvotus", "1건", "Touch ID로 승인"]) assert.ok(page.body.includes(label), label);
  assert.match(page.body, new RegExp(p.terms.requestHash));
  assert.match(page.headers["Content-Security-Policy"], /frame-ancestors 'none'/);
  assert.deepEqual([res.status, /kim 승인/.test(res.body)], [200, true], res.body);
  assert.equal((await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", form })).status, 409, "same signed form replayed");
  const audit = s.flow.auditLog(p.actionId).find(e => e.event === "approved");
  assert.deepEqual([audit.actor, audit.detail.via.method], ["operator:kim", "passkey"]);
  const report = await s.flow.execute(p.actionId, ALL);
  assert.deepEqual([report.outcome, report.approver], ["VERIFIED", "kim"]);
  assert.equal(s.fake.state.dispatched.length, 1);
});

test("approval refuses: no passkey enrolled, revoked, unknown, other action or hash, stale form, no Touch ID, bad signature, clone counter, loopback", async t => {
  const s = setup(t);
  const mac = authenticator();
  const p = await s.flow.preview("issue", issueInput(), ALL);
  await approveWith(s, p.actionId, mac);
  assert.equal(s.logs.at(-1).result, "PASSKEY_NOT_ENROLLED");
  await enroll(s, mac);
  const refused = async (reason, options, actionId = p.actionId, device = mac) => {
    const { res } = await approveWith(s, actionId, device, options);
    assert.equal(res.status, 403, `${reason}: ${res.body}`);
    assert.equal(s.logs.at(-1).result, reason);
  };
  await refused("CREDENTIAL_UNKNOWN", {}, p.actionId, authenticator());
  await refused("CHALLENGE_MISMATCH", { extra: { requestHash: "0".repeat(64) } });
  await refused("CHALLENGE_MISMATCH", { extra: { formToken: "guessed-token" } });
  await refused("ORIGIN_MISMATCH", { origin: "https://evil.example" });
  await refused("SIGNATURE_INVALID", { mutate: a => ({ ...a, signature: b64u(Buffer.from(a.signature, "base64url").reverse()) }) });
  await refused("ASSERTION_MISSING", { mutate: a => ({ ...a, clientDataJSON: "" }) });
  mac.state.uv = false;
  await refused("USER_NOT_VERIFIED", {});
  mac.state.uv = true;
  // A signature for another action never approves this one.
  const q = await s.flow.preview("issue", issueInput(["kimtest"]), ALL);
  const other = await s.http(`/api/coupon-approvals/${q.actionId}`);
  const signedForQ = mac.get(attr(other.body, "data-challenge"));
  const pPage = await s.http(`/api/coupon-approvals/${p.actionId}`);
  const res = await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", form: { requestHash: attr(pPage.body, 'name="requestHash" value'),
    formToken: attr(pPage.body, 'name="formToken" value'), ...signedForQ } });
  assert.deepEqual([res.status, s.logs.at(-1).result], [403, "CHALLENGE_MISMATCH"]);
  // A form left open after a newer page load is stale even with a valid signature.
  const old = await s.http(`/api/coupon-approvals/${p.actionId}`);
  await s.http(`/api/coupon-approvals/${p.actionId}`);
  const stale = await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", form: { requestHash: attr(old.body, 'name="requestHash" value'),
    formToken: attr(old.body, 'name="formToken" value'), ...mac.get(attr(old.body, "data-challenge")) } });
  assert.deepEqual([stale.status, s.logs.at(-1).result], [409, "FLOW_ACCESS_DENIED"]);
  assert.equal((await s.http(`/api/coupon-approvals/${p.actionId}`, { remote: "127.0.0.1" })).status, 403, "loopback GET");
  assert.equal(s.logs.at(-1).result, "LOOPBACK_DENIED");
  // Counter: a device-bound key whose counter goes backwards is a clone.
  const usb = authenticator({ counter: 5 });
  await enroll(s, usb, "lee");
  usb.state.counter = 2;
  await refused("COUNTER_REGRESSION", {}, p.actionId, usb);
  revoke(s.flow.db, { approver: "kim", by: "owner", now: s.clock.now });
  await refused("CREDENTIAL_REVOKED", {});
  s.tick(11 * MIN);
  const expired = await approveWith(s, p.actionId, usb);
  assert.match(expired.page.body, /미리보기 만료/);
  assert.equal(approvalView(s.flow.db, p.actionId, { now: s.clock.now }).state, "previewed", "never approved");
  const text = JSON.stringify(s.logs);
  for (const field of ["signature", "clientDataJSON", "formToken", "requestHash", mac.id]) assert.ok(!text.includes(field === mac.id ? field : `"${field}"`), `log holds no ${field}`);
});

test("grade restriction: a grade-limited coupon is issued only to that grade; unreadable grade blocks", async t => {
  const members = { goflvotus: { member_id: "goflvotus", use_blacklist: "F", group_no: "1" }, vip: { member_id: "vip", use_blacklist: "F", group_no: "3" },
    nogroup: { member_id: "nogroup", use_blacklist: "F" } };
  const s = setup(t, { coupon: { issue_member_group_no: "3" }, members });
  const blockedFor = async id => (await s.flow.preview("issue", issueInput([id]), ALL)).blocked.join(" | ");
  assert.match(await blockedFor("goflvotus"), /member grade 1 is not the coupon's grade 3/);
  assert.match(await blockedFor("nogroup"), /grade restriction UNVERIFIED/);
  assert.equal(await blockedFor("vip"), "");
  delete s.fake.state.coupon.issue_member_group_no;
  assert.match(await blockedFor("vip"), /issue_member_group_no\) not readable/);
  s.fake.state.coupon.issue_member_group_no = "";
  assert.equal(await blockedFor("goflvotus"), "", "no restriction");
});

test("required terms: status and create previews are blocked when name, benefit or period is missing", async t => {
  const s = setup(t, { coupon: { coupon_name: null } });
  assert.match((await s.flow.preview("status", { campaignId: "passkey-test", couponNo: COUPON, status: "pause" }, ALL)).blocked.join(), /coupon name/);
  assert.match((await s.flow.preview("issue", issueInput(), ALL)).blocked.join(), /coupon name/);
});

test("exact issue match: one issue for exactly this member and coupon, with issue_no, after the request, count 1", () => {
  const target = { couponNo: COUPON, memberId: "goflvotus", reservedAt: NOW };
  const row = status => ({ status });
  const ledger = rows => ({ complete: true, rows: rows.map(r => ({ coupon_no: COUPON, member_id: "goflvotus", issue_no: "9001", issued_date: new Date(NOW + MIN).toISOString(), ...r })) });
  const v = (l, status = "submitted", result = { count: 1 }) => verifyIssue(l, target, row(status), result);
  assert.deepEqual(v(ledger([{}])), { next: "verified", evidence: { issueNo: "9001", issuedDate: new Date(NOW + MIN).toISOString() } });
  assert.equal(v(ledger([{}, { issue_no: "9002" }])).next, "mismatch");
  assert.equal(v(ledger([{ member_id: "GOFLVOTUS" }])).next, null, "other member rows: filter ignored, UNVERIFIED");
  assert.equal(v(ledger([{ coupon_no: "1" }])).next, "mismatch");
  assert.equal(v(ledger([{ issue_no: "" }])).next, "mismatch");
  assert.equal(v(ledger([{ issued_date: new Date(NOW - HOUR).toISOString() }])).next, "mismatch", "issue older than the request");
  assert.equal(v(ledger([{}]), "submitted", { count: 2 }).next, "mismatch");
  assert.equal(v(ledger([{ issued_date: null }])).next, "uncertain", "no issued_date: not provable");
  assert.equal(v(ledger([])).next, "mismatch");
  assert.equal(v(ledger([]), "uncertain").next, null);
  assert.equal(v({ complete: false, rows: [] }).next, null);
});

test("recovery concurrency: verify or a second release that changes the record first wins; the release changes nothing", async t => {
  const s = setup(t);
  s.fake.state.onDispatch = () => ({ outcome: "uncertain", httpStatus: null });
  const mac = authenticator();
  await enroll(s, mac);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  await approveWith(s, p.actionId, mac);
  assert.equal((await s.flow.execute(p.actionId, ALL)).outcome, "UNVERIFIED");
  s.tick(25 * HOUR);
  const evidence = { adminCheckedAt: kst(s.clock.now - MIN), adminResult: ADMIN_RESULT_NO_ISSUE, adminReference: "admin-issue-history.png", confirm: "yes" };
  const approveRelease = async () => {
    const r = await s.flow.preview("release", { campaignId: "passkey-test", actionId: p.actionId }, ALL);
    assert.equal(r.approvable, true, r.blocked.join());
    const { res } = await approveWith(s, r.actionId, mac, { extra: evidence });
    assert.equal(res.status, 200, res.body);
    return r.actionId;
  };
  const r1 = await approveRelease();
  const r2 = await approveRelease();
  // While release 1 reads the empty ledger, the late issue appears and verify records it.
  let ledgerReads = 0;
  s.fake.state.ledgerOverride = (no, id) => {
    ledgerReads += 1;
    return { complete: true, rows: ledgerReads === 1 ? [] : [{ coupon_no: no, member_id: id, issue_no: "9100", issued_date: new Date(NOW + MIN).toISOString() }] };
  };
  const original = s.fake.adapter.readIssues;
  s.fake.adapter.readIssues = async (no, id) => {
    const result = await original(no, id);
    if (ledgerReads === 1) await s.flow.verify(p.actionId, ALL);
    return result;
  };
  await assert.rejects(s.flow.execute(r1, ALL), e => e.code === "CONFLICT" && /record changed after the release checks/.test(e.message));
  s.fake.adapter.readIssues = original;
  assert.equal(s.flow.db.prepare("SELECT status FROM items WHERE key = ?").get(`issue:${COUPON}:goflvotus`).status, "verified", "hold kept as verified");
  await assert.rejects(s.flow.execute(r2, ALL), e => e.code === "CONFLICT");
  assert.equal(s.flow.db.prepare("SELECT count(*) n FROM items WHERE status = 'released'").get().n, 0);
});

test("two releases racing for the same uncertain record: exactly one releases", async t => {
  const s = setup(t);
  s.fake.state.onDispatch = () => ({ outcome: "uncertain", httpStatus: null });
  const mac = authenticator();
  await enroll(s, mac);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  await approveWith(s, p.actionId, mac);
  await s.flow.execute(p.actionId, ALL);
  s.tick(25 * HOUR);
  const evidence = { adminCheckedAt: kst(s.clock.now - MIN), adminResult: ADMIN_RESULT_NO_ISSUE, adminReference: "admin-issue-history.png", confirm: "yes" };
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const r = await s.flow.preview("release", { campaignId: "passkey-test", actionId: p.actionId }, ALL);
    await approveWith(s, r.actionId, mac, { extra: evidence });
    ids.push(r.actionId);
  }
  const results = await Promise.allSettled(ids.map(id => s.flow.execute(id, ALL)));
  assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(s.flow.db.prepare("SELECT count(*) n FROM items WHERE status = 'released'").get().n, 1);
});
