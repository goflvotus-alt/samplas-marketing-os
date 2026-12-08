// COUPON DIRECTOR STEP 07-G: passkey (WebAuthn) approver enrollment and approval, and the pre-write checks
// (grade restriction, required terms, exact issue match, release concurrency). A software P-256 authenticator stands in
// for a platform authenticator; it produces the same bytes a browser sends (attestation "none").
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADMIN_RESULT_NO_ISSUE, approvalView, openCouponWriteFlow, recordApproval, verifyIssue } from "../scripts/coupon-write-flow.mjs";
import { COUPON_PASSKEY_ENROLL_PATH, handleCouponApprovalRequest } from "../scripts/coupon-approval-page.mjs";
import { createInvite, listApprovers, passkeySiteFromEnv, revoke } from "../scripts/coupon-passkey.mjs";
import { COUPON_WRITE_TOOLS } from "../scripts/mcp/coupon-write-tools.mjs";
import { runReadTool } from "../scripts/mcp/read-tools.mjs";

const HOST = "samplas.example";
const ORIGIN = `https://${HOST}`;
const SITE = { origin: ORIGIN, rpId: HOST };
const COUPON = "6086921361800001302";
const ALL = { subject: "op", scopes: ["coupon:create", "coupon:update", "coupon:issue"] };
const NOW = Date.parse("2026-12-03T01:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const sha = v => createHash("sha256").update(v).digest();
const b64u = b => Buffer.from(b).toString("base64url");
const kst = t => new Date(t + 9 * HOUR).toISOString().slice(0, 16);

// Minimal CBOR for the test authenticator: text and byte strings, small maps.
const cborHead = (major, n) => n < 24 ? Buffer.from([major << 5 | n]) : n < 256 ? Buffer.from([major << 5 | 24, n]) : Buffer.from([major << 5 | 25, n >> 8, n & 255]);
const cborText = t => Buffer.concat([cborHead(3, Buffer.byteLength(t)), Buffer.from(t)]);
const cborBytes = b => Buffer.concat([cborHead(2, b.length), b]);

// Software authenticator with switchable flags for negative tests.
function authenticator({ rpId = HOST, uv = true, counter = 0, alg = -7 } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = randomBytes(20);
  const jwk = publicKey.export({ format: "jwk" });
  const cose = alg === -7
    ? Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), Buffer.from(jwk.x, "base64url"), Buffer.from([0x22, 0x58, 0x20]), Buffer.from(jwk.y, "base64url")])
    : Buffer.concat([Buffer.from([0xa4, 0x01, 0x01, 0x03, 0x27, 0x20, 0x06, 0x21, 0x58, 0x20]), randomBytes(32)]); // EdDSA key: not accepted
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
    create(challenge, origin = ORIGIN) {
      const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }));
      const attestationObject = Buffer.concat([Buffer.from([0xa3]), cborText("fmt"), cborText("none"), cborText("attStmt"), Buffer.from([0xa0]),
        cborText("authData"), cborBytes(authData(true))]);
      return { id: b64u(id), clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject) };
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
    benefit_type: "B", benefit_percentage: "10", available_period_type: "R", available_day_from_issued: "30", issue_member_group_no: null, available_site: "W,M", ...coupon },
    ledger: {}, dispatched: [], created: [], ledgerOverride: null };
  return { state, adapter: {
    async readCoupon(no) {
      const c = String(no) === COUPON ? state.coupon : state.created.find(c => String(c.coupon_no) === String(no)) ?? null;
      return c && { issued_count: String((await this.readAllIssues(no)).rows.length), ...c };
    },
    async readAllIssues(no) {
      return { complete: true, rows: Object.entries(state.ledger).filter(([k]) => k.startsWith(`${no}:`))
        .flatMap(([k, rows]) => rows.map(r => ({ coupon_no: String(no), member_id: k.slice(String(no).length + 1), ...r }))) };
    },
    async readMember(id) { return members[id] ? { status: "FOUND", row: members[id] } : { status: "NOT_FOUND", row: null }; },
    async readIssues(no, id) {
      if (state.ledgerOverride) return state.ledgerOverride(no, id);
      return { complete: true, rows: (state.ledger[`${no}:${id}`] || []).map(r => ({ coupon_no: no, member_id: id, ...r })) };
    },
    async listCoupons() { return { complete: true, rows: [state.coupon, ...state.created] }; },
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
  const flow = openCouponWriteFlow({ path: join(dir, "w.sqlite"), adapter: fake.adapter, now: () => clock.now, downloadWritesEnabled: () => options.downloadWritesEnabled === true });
  t.after(() => flow.close());
  const logs = [];
  // One HTTP request to the approval handler, as Render forwards it.
  const http = async (path, { method = "GET", form, remote = "10.0.0.7", origin = ORIGIN, host = HOST, site = SITE, fetchSite } = {}) => {
    const body = form ? new URLSearchParams(form).toString() : "";
    const req = { method, headers: { host, ...(origin ? { origin } : {}), ...(fetchSite ? { "sec-fetch-site": fetchSite } : {}) }, socket: { remoteAddress: remote }, [Symbol.asyncIterator]: async function* () { yield Buffer.from(body); } };
    const res = { writeHead(st, h) { this.status = st; this.headers = h; }, end(text) { this.body = text ?? ""; } };
    await handleCouponApprovalRequest(req, res, new URL(path, ORIGIN), { store: () => flow.db, site, now: () => clock.now, log: e => logs.push(e) });
    return res;
  };
  return { flow, fake, clock, logs, http, tick: ms => { clock.now += ms; } };
}
const attr = (html, name) => html.match(new RegExp(`${name}="([^"]*)"`))?.[1]?.replace(/&quot;/g, '"');
async function enroll(s, device, approver = "kim") {
  const { code } = createInvite(s.flow.db, { approver, createdBy: "owner", now: s.clock.now });
  const start = await s.http(COUPON_PASSKEY_ENROLL_PATH, { method: "POST", form: { step: "start", code } });
  assert.equal(start.status, 200, start.body);
  const done = await s.http(COUPON_PASSKEY_ENROLL_PATH, { method: "POST", form: { step: "finish", code, ...device.create(attr(start.body, "data-challenge")) } });
  return { code, start, done };
}
// What the approve page's script signs: sha256(prefix || evidence text).
const evidenceText = form => JSON.stringify(["adminCheckedAt", "adminResult", "adminReference", "confirm"].map(k => form[k] ?? null));
const approveChallenge = (prefix, evidence) => b64u(sha(Buffer.concat([Buffer.from(prefix, "base64url"), Buffer.from(evidence)])));
// Step 1 in the browser: GET, passkey check, terms page.
async function viewTerms(s, actionId, device, { origin } = {}) {
  const gate = await s.http(`/api/coupon-approvals/${actionId}`);
  const res = await s.http(`/api/coupon-approvals/${actionId}`, { method: "POST", form: { step: "view", ...device.get(attr(gate.body, "data-challenge"), origin) } });
  return { gate, res };
}
// Step 2: sign the approve challenge and POST. `signed` evidence may differ from `posted` evidence (tamper tests).
async function approveWith(s, actionId, device, { extra = {}, signedExtra, mutate = a => a, origin, viewer = device } = {}) {
  const { res: terms } = await viewTerms(s, actionId, viewer);
  assert.equal(terms.status, 200, terms.body);
  const base = { step: "approve", requestHash: attr(terms.body, 'name="requestHash" value'), formToken: attr(terms.body, 'name="formToken" value') };
  const kind = attr(terms.body, "data-kind");
  const challenge = approveChallenge(attr(terms.body, "data-prefix") ?? "", kind === "release" ? evidenceText(signedExtra ?? extra) : "");
  const form = { ...base, ...mutate(device.get(challenge, origin)), ...extra };
  return { terms, form, res: await s.http(`/api/coupon-approvals/${actionId}`, { method: "POST", form }) };
}
const issueInput = (memberIds = ["goflvotus"]) => ({ campaignId: "passkey-test", couponNo: COUPON, memberIds });

test("site: fixed by configuration (override, MCP resource URL, Render URL), https only; other hosts refused", async t => {
  assert.deepEqual(passkeySiteFromEnv({ MCP_RESOURCE_URL: "https://samplas-marketing-os.onrender.com/mcp" }),
    { origin: "https://samplas-marketing-os.onrender.com", rpId: "samplas-marketing-os.onrender.com" });
  assert.equal(passkeySiteFromEnv({ COUPON_PASSKEY_ORIGIN: "https://ops.samplas.example", MCP_RESOURCE_URL: "https://x.example/mcp" }).rpId, "ops.samplas.example");
  assert.equal(passkeySiteFromEnv({ RENDER_EXTERNAL_URL: "https://r.onrender.com" }).origin, "https://r.onrender.com");
  assert.equal(passkeySiteFromEnv({ MCP_RESOURCE_URL: "http://localhost:8787/mcp" }), null, "http is never a passkey site");
  assert.equal(passkeySiteFromEnv({}), null);
  const s = setup(t);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  assert.equal((await s.http(`/api/coupon-approvals/${p.actionId}`, { host: "evil.example" })).status, 403);
  assert.equal(s.logs.at(-1).result, "SITE_MISMATCH");
  assert.equal((await s.http(`/api/coupon-approvals/${p.actionId}`, { site: null })).status, 403);
  assert.equal(s.logs.at(-1).result, "SITE_NOT_CONFIGURED");
});

test("ChatGPT link trackers: utm_* only redirects to the clean path; any other query is refused", async t => {
  const s = setup(t);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  const r = await s.http(`/api/coupon-approvals/${p.actionId}?utm_source=chatgpt.com`);
  assert.deepEqual([r.status, r.headers.Location], [303, `/api/coupon-approvals/${p.actionId}`]);
  assert.equal((await s.http(`/api/coupon-approvals/${p.actionId}?utm_source=chatgpt.com&utm_medium=x&fbclid=1`)).status, 303);
  assert.equal((await s.http(`/api/coupon-approvals/${p.actionId}?formToken=x`)).status, 400);
  assert.equal((await s.http(`/api/coupon-approvals/${p.actionId}?utm_source=chatgpt.com&next=/x`)).status, 400);
  assert.equal((await s.http(`${COUPON_PASSKEY_ENROLL_PATH}?utm_source=chatgpt.com`)).status, 303);
});

test("enrollment: one-time admin invite, passkey with user verification, invite used once; no password anywhere", async t => {
  const s = setup(t);
  const mac = authenticator();
  const form = await s.http(COUPON_PASSKEY_ENROLL_PATH);
  assert.equal(form.status, 200);
  assert.doesNotMatch(form.body, /비밀번호|COUPON_APPROVERS/, "no password, only the one-time code");
  const { code, start, done } = await enroll(s, mac);
  assert.match(start.headers["Content-Security-Policy"], /script-src 'nonce-[^']+'/);
  assert.equal(attr(start.body, "data-rp"), HOST);
  assert.deepEqual([done.status, /kim/.test(done.body)], [200, true], done.body);
  assert.equal((await s.http(COUPON_PASSKEY_ENROLL_PATH, { method: "POST", form: { step: "start", code } })).status, 403, "invite is one use");
  const listed = listApprovers(s.flow.db);
  assert.equal(listed.credentials.length, 1);
  assert.equal(listed.credentials[0].approver, "kim");
  assert.ok(!JSON.stringify(listed).includes(code), "list never shows codes");
});

test("enrollment refuses: wrong, expired or revoked code; loopback; cross-site; no user verification; other RP or origin; non-ES256; replaced challenge", async t => {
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
  for (const [reason, device, origin] of [["USER_NOT_VERIFIED", authenticator({ uv: false })], ["RP_ID_MISMATCH", authenticator({ rpId: "evil.example" })],
    ["ORIGIN_MISMATCH", authenticator(), "https://evil.example"], ["ALGORITHM_UNSUPPORTED", authenticator({ alg: -8 })]]) {
    const res = await step({ step: "finish", code, ...device.create(await challengeOf(), origin) });
    assert.deepEqual([res.status, s.logs.at(-1).result], [403, reason], res.body);
  }
  const first = await challengeOf();
  await challengeOf();
  await step({ step: "finish", code, ...authenticator().create(first) });
  assert.equal(s.logs.at(-1).result, "CHALLENGE_MISMATCH", "only the latest enrollment challenge counts");
  assert.equal(listApprovers(s.flow.db).credentials.length, 0);
});

test("privacy: the action URL alone shows no terms or member IDs; terms appear only after a passkey check", async t => {
  const s = setup(t);
  const mac = authenticator();
  await enroll(s, mac);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  const gate = await s.http(`/api/coupon-approvals/${p.actionId}`);
  assert.equal(gate.status, 200);
  for (const secret of ["goflvotus", "VIP 10%", p.terms.requestHash, "formToken", COUPON]) assert.ok(!gate.body.includes(secret), `gate hides ${secret}`);
  assert.equal(approvalView(s.flow.db, p.actionId, { now: s.clock.now }).state, "previewed");
  const unknown = await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", form: { step: "view", ...authenticator().get(attr(gate.body, "data-challenge")) } });
  assert.deepEqual([unknown.status, s.logs.at(-1).result], [403, "CREDENTIAL_UNKNOWN"]);
  assert.ok(!unknown.body.includes("goflvotus"));
  const signed = mac.get(attr(gate.body, "data-challenge"));
  const ok = await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", form: { step: "view", ...signed } });
  assert.equal(ok.status, 200);
  for (const label of ["쿠폰 이름", "VIP 10%", "정률 10%", "회원등급 제한", "발급일부터 30일", "사용 가능 채널", "PC 웹, 모바일 웹", "goflvotus", "1건", "M/M 쿠폰 생성에서 지원하지 않음", "기존 발급 이력 확인 및 중복 발급 차단", "패스키로 승인"]) assert.ok(ok.body.includes(label), label);
  const replay = await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", form: { step: "view", ...signed } });
  assert.deepEqual([replay.status, s.logs.at(-1).result], [403, "CHALLENGE_MISMATCH"], "view check is one use");
  const q = await s.flow.preview("issue", issueInput(["kimtest"]), ALL);
  const otherGate = await s.http(`/api/coupon-approvals/${q.actionId}`);
  const cross = await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", form: { step: "view", ...mac.get(attr(otherGate.body, "data-challenge")) } });
  assert.deepEqual([cross.status, s.logs.at(-1).result], [403, "CHALLENGE_MISMATCH"], "a view check for another action does not open this one");
});

test("approval: passkey approves exactly the shown request once, within 10 minutes; execute uses it", async t => {
  const s = setup(t);
  const mac = authenticator();
  await enroll(s, mac);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  const { terms, form, res } = await approveWith(s, p.actionId, mac);
  assert.match(terms.body, new RegExp(p.terms.requestHash));
  assert.match(terms.headers["Content-Security-Policy"], /frame-ancestors 'none'/);
  assert.deepEqual([res.status, /kim 승인/.test(res.body)], [200, true], res.body);
  assert.equal((await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", form })).status, 409, "same signed form replayed");
  const audit = s.flow.auditLog(p.actionId).find(e => e.event === "approved");
  assert.deepEqual([audit.actor, audit.detail.via.method, audit.detail.via.credential.length], ["operator:kim", "passkey", 12]);
  const report = await s.flow.execute(p.actionId, ALL);
  assert.deepEqual([report.outcome, report.approver], ["VERIFIED", "kim"]);
  assert.equal(s.fake.state.dispatched.length, 1);
});

test("approval refuses: no passkey enrolled, revoked, unknown, other hash or token, other action, stale form, no UV, bad signature, clone counter, loopback", async t => {
  const s = setup(t);
  const mac = authenticator();
  const p = await s.flow.preview("issue", issueInput(), ALL);
  const gate = await s.http(`/api/coupon-approvals/${p.actionId}`);
  await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", form: { step: "view", ...mac.get(attr(gate.body, "data-challenge")) } });
  assert.equal(s.logs.at(-1).result, "PASSKEY_NOT_ENROLLED");
  await enroll(s, mac);
  const refused = async (reason, options, device = mac) => {
    const { res } = await approveWith(s, p.actionId, device, options);
    assert.equal(res.status, 403, `${reason}: ${res.body}`);
    assert.equal(s.logs.at(-1).result, reason);
  };
  await refused("CHALLENGE_MISMATCH", { extra: { requestHash: "0".repeat(64) } });
  await refused("CHALLENGE_MISMATCH", { extra: { formToken: "guessed-token" } });
  await refused("ORIGIN_MISMATCH", { origin: "https://evil.example" });
  await refused("SIGNATURE_INVALID", { mutate: a => ({ ...a, signature: b64u(Buffer.from(a.signature, "base64url").reverse()) }) });
  await refused("ASSERTION_MISSING", { mutate: a => ({ ...a, clientDataJSON: "" }) });
  mac.state.uv = false;
  const noUv = await viewTerms(s, p.actionId, mac);
  assert.deepEqual([noUv.res.status, s.logs.at(-1).result], [403, "USER_NOT_VERIFIED"]);
  mac.state.uv = true;
  // A signature for another action never approves this one.
  const q = await s.flow.preview("status", { campaignId: "passkey-test", couponNo: COUPON, status: "pause" }, ALL);
  assert.equal(q.approvable, true, q.blocked.join());
  const qTerms = (await viewTerms(s, q.actionId, mac)).res;
  const signedForQ = mac.get(approveChallenge(attr(qTerms.body, "data-prefix"), ""));
  const pTerms = (await viewTerms(s, p.actionId, mac)).res;
  const res = await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", form: { step: "approve", requestHash: attr(pTerms.body, 'name="requestHash" value'),
    formToken: attr(pTerms.body, 'name="formToken" value'), ...signedForQ } });
  assert.deepEqual([res.status, s.logs.at(-1).result], [403, "CHALLENGE_MISMATCH"]);
  // A form left open after a newer terms view is stale even with a valid signature.
  const old = (await viewTerms(s, p.actionId, mac)).res;
  await viewTerms(s, p.actionId, mac);
  const stale = await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", form: { step: "approve", requestHash: attr(old.body, 'name="requestHash" value'),
    formToken: attr(old.body, 'name="formToken" value'), ...mac.get(approveChallenge(attr(old.body, "data-prefix"), "")) } });
  assert.deepEqual([stale.status, s.logs.at(-1).result], [409, "FLOW_ACCESS_DENIED"]);
  assert.equal((await s.http(`/api/coupon-approvals/${p.actionId}`, { remote: "127.0.0.1" })).status, 403, "loopback GET");
  assert.equal(s.logs.at(-1).result, "LOOPBACK_DENIED");
  // Counter: a device-bound key whose counter goes backwards is a clone.
  const usb = authenticator({ counter: 5 });
  await enroll(s, usb, "lee");
  usb.state.counter = 2;
  const clone = await viewTerms(s, p.actionId, usb);
  assert.deepEqual([clone.res.status, s.logs.at(-1).result], [403, "COUNTER_REGRESSION"]);
  revoke(s.flow.db, { approver: "kim", by: "owner", now: s.clock.now });
  const gone = await viewTerms(s, p.actionId, mac);
  assert.deepEqual([gone.res.status, s.logs.at(-1).result], [403, "CREDENTIAL_REVOKED"]);
  assert.equal(approvalView(s.flow.db, p.actionId, { now: s.clock.now }).state, "previewed", "never approved");
  const text = JSON.stringify(s.logs);
  for (const field of ["signature", "clientDataJSON", "formToken", "requestHash", "code"]) assert.ok(!text.includes(`"${field}"`), `log holds no ${field}`);
  assert.ok(!text.includes(mac.id), "full credential IDs are not logged");
});

test("revocation invalidates approved but unexecuted actions; a Basic-era approval without a passkey never executes", async t => {
  const s = setup(t);
  const mac = authenticator();
  await enroll(s, mac);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  assert.equal((await approveWith(s, p.actionId, mac)).res.status, 200);
  const r = revoke(s.flow.db, { approver: "kim", by: "owner", now: s.clock.now });
  assert.deepEqual([r.credentials, r.pendingApprovalsInvalidated], [1, 1]);
  await assert.rejects(s.flow.execute(p.actionId, ALL), e => e.code === "NOT_APPROVED" && /revoked/.test(e.message));
  assert.equal(s.fake.state.dispatched.length, 0);
  // STEP 07-C style approval (Basic, no passkey) recorded before this change.
  const q = await s.flow.preview("issue", issueInput(), ALL);
  const view = approvalView(s.flow.db, q.actionId, { now: s.clock.now });
  recordApproval(s.flow.db, { actionId: q.actionId, requestHash: view.requestHash, formToken: view.formToken, approver: "kim", now: s.clock.now });
  await assert.rejects(s.flow.execute(q.actionId, ALL), e => e.code === "NOT_APPROVED" && /before STEP 07-G/.test(e.message));
  assert.equal(s.fake.state.dispatched.length, 0);
});

test("release evidence is part of the signed challenge: changing it after signing is refused", async t => {
  const s = setup(t);
  s.fake.state.onDispatch = () => ({ outcome: "uncertain", httpStatus: null });
  const mac = authenticator();
  await enroll(s, mac);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  await approveWith(s, p.actionId, mac);
  await s.flow.execute(p.actionId, ALL);
  s.tick(25 * HOUR);
  const evidence = { adminCheckedAt: kst(s.clock.now - MIN), adminResult: ADMIN_RESULT_NO_ISSUE, adminReference: "admin-issue-history.png", confirm: "yes" };
  const r = await s.flow.preview("release", { campaignId: "passkey-test", actionId: p.actionId }, ALL);
  const tampered = await approveWith(s, r.actionId, mac, { extra: { ...evidence, adminReference: "something-else.png" }, signedExtra: evidence });
  assert.deepEqual([tampered.res.status, s.logs.at(-1).result], [403, "CHALLENGE_MISMATCH"]);
  const ok = await approveWith(s, r.actionId, mac, { extra: evidence });
  assert.equal(ok.res.status, 200, ok.res.body);
  assert.equal(s.flow.auditLog(r.actionId).find(e => e.event === "approved").detail.evidence.adminReference, "admin-issue-history.png");
});

test("MCP preview_coupon_create declares every spec field and previews a complete coupon through the tool call", async t => {
  const s = setup(t, { downloadWritesEnabled: true });
  const tool = COUPON_WRITE_TOOLS.find(x => x.name === "preview_coupon_create");
  const spec = tool.input.properties.spec;
  assert.deepEqual(Object.keys(spec.properties).sort(), ["allowSameMemberReissue", "amountBasis", "availablePeriod", "benefit", "categories", "issuanceType", "maxIssueCount", "maxIssueCountByUser", "maxUsesPerOrder",
    "memberGradeNo", "minPurchase", "name", "products", "scope", "showProductDetail", "sites", "unsupported"]);
  assert.deepEqual([spec.additionalProperties, spec.required], [false, ["name", "benefit", "availablePeriod", "sites"]]);
  const full = { name: "WINTER 15%", benefit: { type: "RATE", percent: 15, maxDiscount: 30000 }, sites: ["WEB", "MOBILE"],
    availablePeriod: { type: "FIXED", begin: "2026-12-10T00:00+09:00", end: "2026-12-31T23:59+09:00" }, minPurchase: 50000, scope: "PRODUCT",
    products: { mode: "INCLUDE", ids: [12, 34] }, categories: { mode: "EXCLUDE", ids: [5] }, memberGradeNo: 2,
    allowSameMemberReissue: false, maxUsesPerOrder: 1, amountBasis: "AFTER_DISCOUNT", unsupported: { stackWithOtherDiscounts: true } };
  const out = await runReadTool("preview_coupon_create", { campaignId: "winter-2026", spec: full }, {}, { ...ALL, writeFlow: () => s.flow });
  assert.equal(out.ok, true, JSON.stringify(out));
  const request = out.data.terms.request;
  assert.deepEqual([request.coupon_name, request.discount_rate.benefit_percentage, request.discount_rate.benefit_percentage_max_price, request.available_period_type,
    request.available_begin_datetime, request.available_end_datetime, request.available_min_price, request.available_scope, request.available_product,
    request.available_product_list, request.available_category, request.issue_member_group_no, request.issue_max_count, request.same_user_reissue,
    request.available_coupon_count_by_order, request.send_sms_for_issue, request.available_amount_type],
    ["WINTER 15%", 15, 30000, "F", "2026-12-10T00:00:00+09:00", "2026-12-31T23:59:00+09:00", 50000, "P", "I", [12, 34], "E", 2, undefined, undefined, 1, "F", "I"]);
  assert.match(out.data.blocked.join(), /unsupported: stackWithOtherDiscounts/, "unsupported requests are reported and block");
  const clean = await runReadTool("preview_coupon_create", { campaignId: "winter-2026", spec: { ...full, unsupported: undefined } }, {}, { ...ALL, writeFlow: () => s.flow });
  assert.equal(clean.data.approvable, true, JSON.stringify(clean.data.blocked));
  const download = await runReadTool("preview_coupon_create", { campaignId: "winter-download",
    spec: { ...full, issuanceType: "DOWNLOAD", maxIssueCount: 10, showProductDetail: false, amountBasis: undefined, unsupported: undefined } },
    {}, { ...ALL, writeFlow: () => s.flow });
  assert.equal(download.data.approvable, true);
  assert.deepEqual(download.data.terms.coupon.download, { showProductDetail: "F" });
  assert.equal(download.data.terms.coupon.perMember.maxIssueCount, 10);
  const unknown = await runReadTool("preview_coupon_create", { campaignId: "winter-2026", spec: { ...full, unsupported: undefined, sms: true } }, {}, { ...ALL, writeFlow: () => s.flow });
  assert.equal(unknown.ok, false);
  const badPeriod = await runReadTool("preview_coupon_create", { campaignId: "winter-2026", spec: { ...full, unsupported: undefined,
    availablePeriod: { type: "FIXED", begin: "2026-12-31T00:00+09:00", end: "2026-12-10T00:00+09:00" } } }, {}, { ...ALL, writeFlow: () => s.flow });
  assert.match(JSON.stringify(badPeriod), /end must be after begin/);
  const badDays = await runReadTool("preview_coupon_create", { campaignId: "winter-2026", spec: { ...full, unsupported: undefined,
    availablePeriod: { type: "DAYS_FROM_ISSUE", days: 0 } } }, {}, { ...ALL, writeFlow: () => s.flow });
  assert.match(JSON.stringify(badDays), /availablePeriod.days/);
});

test("period values: an issue or status preview is blocked when a FIXED period lacks begin/end or has ended, or DAYS lacks a day count", async t => {
  const s = setup(t);
  const blocked = async (coupon, kind = "issue") => {
    Object.assign(s.fake.state.coupon, coupon);
    const input = kind === "issue" ? issueInput() : { campaignId: "passkey-test", couponNo: COUPON, status: "pause" };
    return (await s.flow.preview(kind, input, ALL)).blocked.join(" | ");
  };
  assert.match(await blocked({ available_period_type: "F", available_begin_datetime: "2026-12-01T00:00:00+09:00", available_end_datetime: null }), /usable period begin\/end/);
  assert.match(await blocked({ available_end_datetime: "2026-11-30T00:00:00+09:00" }), /end not after begin/);
  assert.match(await blocked({ available_begin_datetime: "2026-11-01T00:00:00+09:00", available_end_datetime: "2026-11-30T00:00:00+09:00" }), /usable period has ended/);
  assert.equal(await blocked({ available_end_datetime: "2026-12-31T23:59:00+09:00" }), "");
  assert.match(await blocked({ available_period_type: "R", available_day_from_issued: null }), /usable days from issue/);
  assert.match(await blocked({ available_day_from_issued: "0" }, "status"), /usable days from issue/);
  assert.equal(await blocked({ available_day_from_issued: "30" }), "");
});

test("stale verify: a verify that read Cafe24 before the record was released and reused changes nothing", async t => {
  const s = setup(t);
  s.fake.state.onDispatch = () => ({ outcome: "uncertain", httpStatus: null });
  const mac = authenticator();
  await enroll(s, mac);
  const p = await s.flow.preview("issue", issueInput(), ALL);
  await approveWith(s, p.actionId, mac);
  await s.flow.execute(p.actionId, ALL);
  const key = `issue:${COUPON}:goflvotus`;
  // While verify waits for the ledger, the old record is released and a newer action reserves the same key.
  s.fake.state.ledgerOverride = (no, id) => {
    s.flow.db.prepare("UPDATE items SET key = 'released:x', status = 'released' WHERE key = ?").run(key);
    s.flow.db.prepare("INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated) VALUES (?, 'newer-action', 0, '{}', 'POST', '/x', '{}', 'h', 'uncertain', 1)").run(key);
    return { complete: true, rows: [{ coupon_no: no, member_id: id, issue_no: "9100", issued_date: new Date(s.clock.now).toISOString() }] };
  };
  await s.flow.verify(p.actionId, ALL);
  const newer = s.flow.db.prepare("SELECT action_id, status, result FROM items WHERE key = ?").get(key);
  assert.deepEqual([newer.action_id, newer.status, newer.result], ["newer-action", "uncertain", null]);
  assert.match(JSON.stringify(s.flow.auditLog(p.actionId).at(-1).detail), /stale/);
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
  assert.equal(v(ledger([{ issue_no: "ABC-1" }])).next, "mismatch", "malformed issue_no");
  assert.equal(v(ledger([{ coupon_no: undefined }])).next, "uncertain", "coupon_no missing: not provable");
  assert.equal(v(ledger([{ coupon_no: "" }])).next, "uncertain");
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

test("CSRF origin check: exact configured https origin only; null, missing, other scheme or site refused with a logged reason", async t => {
  const s = setup(t);
  const mac = authenticator();
  const page = await s.http(COUPON_PASSKEY_ENROLL_PATH);
  assert.equal(page.headers["Referrer-Policy"], "same-origin", "no-referrer made Chrome send Origin: null on the page's own POST");
  const { code } = createInvite(s.flow.db, { approver: "kim", createdBy: "owner", now: s.clock.now });
  const post = opts => s.http(COUPON_PASSKEY_ENROLL_PATH, { method: "POST", form: { step: "start", code }, ...opts });
  for (const [opts, reason] of [[{ origin: "null" }, "ORIGIN_NULL"], [{ origin: "" }, "ORIGIN_MISSING"], [{ origin: `http://${HOST}` }, "ORIGIN_MISMATCH"],
    [{ origin: `${ORIGIN}:8443` }, "ORIGIN_MISMATCH"], [{ origin: "https://evil.example" }, "ORIGIN_MISMATCH"],
    [{ fetchSite: "cross-site" }, "FETCH_SITE_CROSS_SITE"], [{ fetchSite: "same-site" }, "FETCH_SITE_SAME_SITE"], [{ fetchSite: "none" }, "FETCH_SITE_NONE"]]) {
    const res = await post(opts);
    assert.equal(res.status, 403, JSON.stringify(opts));
    assert.deepEqual([s.logs.at(-1).result, s.logs.at(-1).reason], ["CROSS_ORIGIN", reason], JSON.stringify(opts));
  }
  assert.equal((await post({ fetchSite: "same-origin" })).status, 200, "exact origin with same-origin fetch metadata is accepted");
  const p = await s.flow.preview("issue", issueInput(), ALL);
  const gate = await s.http(`/api/coupon-approvals/${p.actionId}`);
  assert.equal(gate.headers["Referrer-Policy"], "same-origin");
  const res = await s.http(`/api/coupon-approvals/${p.actionId}`, { method: "POST", origin: "null", form: { step: "view", ...mac.get(attr(gate.body, "data-challenge")) } });
  assert.deepEqual([res.status, s.logs.at(-1).reason], [403, "ORIGIN_NULL"]);
  assert.ok(!JSON.stringify(s.logs).includes(code), "codes are never logged");
});

test("STEP 10 approval page shows the discount basis, an omitted cap and the no-cut unit for a create", async t => {
  const s = setup(t);
  const mac = authenticator();
  await enroll(s, mac);
  const spec = { name: "GARAGE SALE RECEIPT 10%", benefit: { type: "RATE", percent: 10 }, availablePeriod: { type: "DAYS_FROM_ISSUE", days: 90 },
    sites: ["WEB", "MOBILE"], amountBasis: "AFTER_DISCOUNT" };
  for (const [basis, label] of [["AFTER_DISCOUNT", "할인(쿠폰 제외) 적용 후 결제 금액 기준 (I)"], [undefined, "요청에 포함하지 않음 (Cafe24 기본값 E: 할인 적용 전 결제 금액)"]]) {
    const p = await s.flow.preview("create", { campaignId: `garage-${basis ? "i" : "default"}`, spec: { ...spec, amountBasis: basis } }, ALL);
    assert.equal(p.approvable, true, JSON.stringify(p.blocked));
    const { res } = await viewTerms(s, p.actionId, mac);
    assert.equal(res.status, 200);
    for (const text of ["할인 계산 기준", label, "지정 안 함 (요청에 포함하지 않음)", "0.1", "발급일부터 90일", "PC 웹, 모바일 웹"]) assert.ok(res.body.includes(text), text);
  }
});

test("batch approval page shows ten recipients and binds them with one signed approval", async t => {
  const ids = Array.from({ length: 10 }, (_, i) => `review${i}`);
  const members = Object.fromEntries(ids.map(id => [id, { member_id: id, use_blacklist: "F" }]));
  const s = setup(t, { members, coupon: { send_email_for_issue: "F" } });
  const mac = authenticator();
  await enroll(s, mac);
  const p = await s.flow.preview("issue", issueInput(ids), ALL);
  assert.equal(p.approvable, true);
  const { terms, res } = await approveWith(s, p.actionId, mac);
  assert.ok([200, 303].includes(res.status), res.body);
  for (const value of [COUPON, "VIP 10%", ...ids, "10건", "SMS 발송 안 함", "이메일 발송 안 함"]) {
    assert.ok(terms.body.includes(value), value);
  }
  assert.equal((await s.flow.execute(p.actionId, ALL)).counts.verified, 10);
  assert.equal(s.flow.auditLog(p.actionId).filter(e => e.event === "approved").length, 1);
});
