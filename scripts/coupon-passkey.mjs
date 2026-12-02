// COUPON DIRECTOR STEP 07-G: personal passkey (WebAuthn) approvers for the coupon approval page.
//
// - Enrollment needs a one-time invite created by an administrator with shell access to the server
//   (scripts/coupon-passkey-admin.mjs, e.g. Render Shell). No password is involved, and AI tools have no such access.
// - An approval is a WebAuthn assertion with user verification (Touch ID / device PIN). The challenge is derived from
//   the action ID, the exact request hash and the one-use form token, so a signature approves exactly one shown request.
// - Only ES256 (P-256) credentials are accepted: what Apple Touch ID / iCloud Keychain passkeys create.
// - Verification uses node:crypto only. Attestation is "none": the authenticator model is not proven, so the invite
//   is the trust anchor for enrollment (see docs/coupon-write.md).
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";

export const INVITE_TTL_MS = 15 * 60 * 1000;
export const ENROLL_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const NAME = /^[a-z0-9][a-z0-9._-]{1,31}$/;
const sha = value => createHash("sha256").update(value).digest();
const shaHex = value => sha(value).toString("hex");
export const b64u = buffer => Buffer.from(buffer).toString("base64url");
const fromB64u = value => typeof value === "string" && /^[A-Za-z0-9_-]*$/.test(value) ? Buffer.from(value, "base64url") : null;
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);

export class PasskeyError extends Error {
  constructor(reason, message) { super(message); this.reason = reason; }
}
const fail = (reason, message = reason) => { throw new PasskeyError(reason, message); };

export function ensurePasskeyTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS approver_credentials (
      id TEXT PRIMARY KEY, approver TEXT NOT NULL, public_key TEXT NOT NULL, rp_id TEXT NOT NULL, origin TEXT NOT NULL,
      sign_count INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, last_used INTEGER, revoked INTEGER, invite TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS approver_invites (
      code_hash TEXT PRIMARY KEY, approver TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, created_by TEXT NOT NULL,
      challenge_hash TEXT, challenge_expires INTEGER, used INTEGER, revoked INTEGER
    );
    CREATE TABLE IF NOT EXISTS approver_events (
      seq INTEGER PRIMARY KEY, time INTEGER NOT NULL, approver TEXT, event TEXT NOT NULL, detail TEXT NOT NULL
    );
  `);
  return db;
}
const event = (db, time, approver, name, detail = {}) =>
  db.prepare("INSERT INTO approver_events (time, approver, event, detail) VALUES (?, ?, ?, ?)").run(time, approver, name, JSON.stringify(detail));
const tx = (db, action) => {
  db.exec("BEGIN IMMEDIATE");
  try { const r = action(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
};

// ---- administrator commands (shell only; no HTTP route reaches these) ----
// Creates a one-time enrollment code for a named approver. The code is shown once and stored only as a hash.
export function createInvite(db, { approver, createdBy, now = Date.now(), ttlMs = INVITE_TTL_MS }) {
  if (!NAME.test(String(approver))) fail("INVALID_NAME", "approver name must be 2-32 of a-z 0-9 . _ - (lowercase)");
  if (!String(createdBy || "").trim()) fail("INVALID_ADMIN", "createdBy (who runs the command) is required");
  ensurePasskeyTables(db);
  const code = randomBytes(20).toString("base64url");
  db.prepare("INSERT INTO approver_invites (code_hash, approver, created, expires, created_by) VALUES (?, ?, ?, ?, ?)")
    .run(shaHex(code), approver, now, now + ttlMs, String(createdBy).slice(0, 64));
  event(db, now, approver, "invite_created", { by: String(createdBy).slice(0, 64), expires: new Date(now + ttlMs).toISOString() });
  return { code, approver, expiresAt: new Date(now + ttlMs).toISOString() };
}
export function listApprovers(db) {
  ensurePasskeyTables(db);
  const iso = t => t ? new Date(t).toISOString() : null;
  return {
    credentials: db.prepare("SELECT id, approver, rp_id, created, last_used, revoked FROM approver_credentials ORDER BY approver, created").all()
      .map(c => ({ approver: c.approver, credential: c.id.slice(0, 12), rpId: c.rp_id, created: iso(c.created), lastUsed: iso(c.last_used), revoked: iso(c.revoked) })),
    invites: db.prepare("SELECT approver, created, expires, created_by, used, revoked FROM approver_invites ORDER BY created").all()
      .map(i => ({ approver: i.approver, createdBy: i.created_by, created: iso(i.created), expires: iso(i.expires), used: iso(i.used), revoked: iso(i.revoked) }))
  };
}
// Revokes every passkey and open invite of an approver, or one passkey by its ID prefix (as shown by list).
export function revoke(db, { approver, credentialPrefix, by, now = Date.now() }) {
  ensurePasskeyTables(db);
  return tx(db, () => {
    let credentials = 0, invites = 0;
    if (credentialPrefix) {
      if (String(credentialPrefix).length < 8) fail("INVALID_PREFIX", "credential prefix must be at least 8 characters");
      const rows = db.prepare("SELECT id, approver FROM approver_credentials WHERE revoked IS NULL AND substr(id, 1, ?) = ?").all(String(credentialPrefix).length, String(credentialPrefix));
      if (rows.length !== 1) fail("NOT_FOUND", `${rows.length} active credentials match that prefix; nothing revoked`);
      credentials = db.prepare("UPDATE approver_credentials SET revoked = ? WHERE id = ?").run(now, rows[0].id).changes;
      approver = rows[0].approver;
    } else {
      if (!NAME.test(String(approver))) fail("INVALID_NAME", "approver name required");
      credentials = db.prepare("UPDATE approver_credentials SET revoked = ? WHERE approver = ? AND revoked IS NULL").run(now, approver).changes;
      invites = db.prepare("UPDATE approver_invites SET revoked = ? WHERE approver = ? AND used IS NULL AND revoked IS NULL").run(now, approver).changes;
    }
    event(db, now, approver, "revoked", { by: String(by || "admin").slice(0, 64), credentials, invites });
    return { approver, credentials, invites };
  });
}
export const activeCredentialCount = db => ensurePasskeyTables(db).prepare("SELECT count(*) AS n FROM approver_credentials WHERE revoked IS NULL").get().n;

// ---- WebAuthn data checks ----
const FLAG_UP = 0x01, FLAG_UV = 0x04, FLAG_AT = 0x40;
function clientData(b64, type, challenge, origin) {
  const raw = fromB64u(b64);
  if (!raw?.length) fail("ASSERTION_MISSING", "WebAuthn response missing");
  let data;
  try { data = JSON.parse(raw.toString("utf8")); } catch { fail("CLIENT_DATA_INVALID", "clientDataJSON unreadable"); }
  if (data.type !== type) fail("CLIENT_DATA_INVALID", `clientData type is not ${type}`);
  if (data.crossOrigin === true) fail("ORIGIN_MISMATCH", "cross-origin WebAuthn call");
  if (data.origin !== origin) fail("ORIGIN_MISMATCH", "WebAuthn origin differs from this site");
  const got = fromB64u(data.challenge);
  if (!got || !same(got, challenge)) fail("CHALLENGE_MISMATCH", "WebAuthn challenge does not match this request");
  return raw;
}
function authenticatorData(b64, rpId) {
  const raw = fromB64u(b64);
  if (!raw || raw.length < 37) fail("AUTH_DATA_INVALID", "authenticator data missing or short");
  if (!same(raw.subarray(0, 32), sha(rpId))) fail("RP_ID_MISMATCH", "credential belongs to another site");
  const flags = raw[32];
  if (!(flags & FLAG_UP)) fail("USER_NOT_PRESENT", "user presence flag missing");
  if (!(flags & FLAG_UV)) fail("USER_NOT_VERIFIED", "user verification (Touch ID / device PIN) not performed");
  return { raw, flags, signCount: raw.readUInt32BE(33) };
}
// Expected site identity from the request: the page's own https origin. A browser never signs for another origin.
export function siteOf(req) {
  const host = String(req?.headers?.host || "");
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) return null;
  return { origin: `https://${host.toLowerCase()}`, rpId: host.toLowerCase().replace(/:\d+$/, "") };
}

// ---- enrollment (invite code -> challenge -> credential) ----
function openInvite(db, code, now) {
  const row = typeof code === "string" && code.length >= 16 && code.length <= 64
    ? db.prepare("SELECT * FROM approver_invites WHERE code_hash = ?").get(shaHex(code)) : null;
  if (!row) fail("INVITE_INVALID", "enrollment code is not valid");
  if (row.used || row.revoked) fail("INVITE_USED", "enrollment code was already used or revoked");
  if (row.expires <= now) fail("INVITE_EXPIRED", "enrollment code expired; ask the administrator for a new one");
  return row;
}
// Step 1: the invite code is checked (not consumed) and a fresh registration challenge is bound to it.
export function startEnrollment(db, { code, site, now = Date.now() }) {
  ensurePasskeyTables(db);
  const invite = openInvite(db, code, now);
  if (!site) fail("ORIGIN_MISMATCH", "site unknown");
  const challenge = randomBytes(32);
  db.prepare("UPDATE approver_invites SET challenge_hash = ?, challenge_expires = ? WHERE code_hash = ?")
    .run(shaHex(challenge), now + ENROLL_CHALLENGE_TTL_MS, invite.code_hash);
  const existing = db.prepare("SELECT id FROM approver_credentials WHERE approver = ? AND rp_id = ? AND revoked IS NULL").all(invite.approver, site.rpId);
  return { approver: invite.approver, rpId: site.rpId, challenge: b64u(challenge), userId: b64u(sha(`samplas-coupon-approver:${invite.approver}`).subarray(0, 16)),
    exclude: existing.map(c => c.id) };
}
// Step 2: verifies the new credential and consumes the invite, in one transaction.
export function finishEnrollment(db, { code, site, credential, now = Date.now() }) {
  ensurePasskeyTables(db);
  return tx(db, () => {
    const invite = openInvite(db, code, now);
    if (!site) fail("ORIGIN_MISMATCH", "site unknown");
    if (!invite.challenge_hash || invite.challenge_expires <= now) fail("CHALLENGE_EXPIRED", "enrollment page expired; start again");
    const data = JSON.parse(fromB64u(credential.clientDataJSON)?.toString("utf8") || "{}");
    const challenge = fromB64u(data.challenge ?? "");
    if (!challenge || !same(Buffer.from(shaHex(challenge)), Buffer.from(invite.challenge_hash))) fail("CHALLENGE_MISMATCH", "enrollment challenge does not match");
    clientData(credential.clientDataJSON, "webauthn.create", challenge, site.origin);
    const auth = authenticatorData(credential.authenticatorData, site.rpId);
    if (!(auth.flags & FLAG_AT) || auth.raw.length < 55) fail("AUTH_DATA_INVALID", "no attested credential data");
    const idLength = auth.raw.readUInt16BE(53);
    const credentialId = auth.raw.subarray(55, 55 + idLength);
    const coseKey = auth.raw.subarray(55 + idLength);
    if (!credentialId.length || credentialId.length !== idLength || !same(credentialId, fromB64u(credential.id) ?? Buffer.alloc(0))) {
      fail("AUTH_DATA_INVALID", "credential ID differs from the authenticator data");
    }
    if (Number(credential.alg) !== -7) fail("ALGORITHM_UNSUPPORTED", "only ES256 passkeys are accepted");
    let jwk;
    try { jwk = createPublicKey({ key: fromB64u(credential.publicKey), format: "der", type: "spki" }).export({ format: "jwk" }); } catch {
      fail("PUBLIC_KEY_INVALID", "public key unreadable");
    }
    if (jwk.kty !== "EC" || jwk.crv !== "P-256") fail("ALGORITHM_UNSUPPORTED", "only P-256 keys are accepted");
    // Binds the reported public key to the COSE key inside the authenticator data: -2 (x) and -3 (y), 32-byte strings.
    const cose = Buffer.from(coseKey);
    const x = Buffer.concat([Buffer.from([0x21, 0x58, 0x20]), Buffer.from(jwk.x, "base64url")]);
    const y = Buffer.concat([Buffer.from([0x22, 0x58, 0x20]), Buffer.from(jwk.y, "base64url")]);
    if (!cose.includes(x) || !cose.includes(y)) fail("PUBLIC_KEY_INVALID", "public key differs from the authenticator data");
    const id = b64u(credentialId);
    if (db.prepare("SELECT 1 FROM approver_credentials WHERE id = ?").get(id)) fail("CREDENTIAL_EXISTS", "this passkey is already enrolled");
    db.prepare("INSERT INTO approver_credentials (id, approver, public_key, rp_id, origin, sign_count, created, invite) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, invite.approver, credential.publicKey, site.rpId, site.origin, auth.signCount, now, invite.code_hash.slice(0, 16));
    db.prepare("UPDATE approver_invites SET used = ?, challenge_hash = NULL WHERE code_hash = ?").run(now, invite.code_hash);
    event(db, now, invite.approver, "enrolled", { credential: id.slice(0, 12), rpId: site.rpId, invitedBy: invite.created_by });
    return { approver: invite.approver, credential: id.slice(0, 12) };
  });
}

// ---- approval assertion ----
// The challenge a passkey signs to approve one action: fixed to the action, its exact request hash and the one-use form token.
export const approvalChallenge = ({ actionId, requestHash, formToken }) =>
  sha(`samplas-coupon-approval:v1\n${actionId}\n${requestHash}\n${formToken}`);

// Verifies an approval assertion. Returns { approver, credential }. Throws PasskeyError with a reason code.
export function verifyApproval(db, { site, challenge, assertion, now = Date.now() }) {
  ensurePasskeyTables(db);
  if (!activeCredentialCount(db)) fail("PASSKEY_NOT_ENROLLED", "no approver passkey is enrolled");
  if (!assertion?.credentialId) fail("ASSERTION_MISSING", "passkey response missing");
  const cred = db.prepare("SELECT * FROM approver_credentials WHERE id = ?").get(String(assertion.credentialId));
  if (!cred) fail("CREDENTIAL_UNKNOWN", "this passkey is not enrolled");
  if (cred.revoked) fail("CREDENTIAL_REVOKED", "this passkey was revoked");
  if (!site || site.origin !== cred.origin || site.rpId !== cred.rp_id) fail("ORIGIN_MISMATCH", "passkey enrolled for another site");
  const client = clientData(assertion.clientDataJSON, "webauthn.get", challenge, cred.origin);
  const auth = authenticatorData(assertion.authenticatorData, cred.rp_id);
  const signature = fromB64u(assertion.signature);
  let ok = false;
  try {
    ok = Boolean(signature?.length) && verify("sha256", Buffer.concat([auth.raw, sha(client)]),
      { key: createPublicKey({ key: fromB64u(cred.public_key), format: "der", type: "spki" }), dsaEncoding: "der" }, signature);
  } catch { ok = false; }
  if (!ok) fail("SIGNATURE_INVALID", "passkey signature invalid");
  // Synced passkeys report 0; a counter that stops increasing means a cloned authenticator.
  if ((auth.signCount || cred.sign_count) && auth.signCount <= cred.sign_count) fail("COUNTER_REGRESSION", "passkey counter did not increase");
  db.prepare("UPDATE approver_credentials SET sign_count = ?, last_used = ? WHERE id = ?").run(auth.signCount, now, cred.id);
  return { approver: cred.approver, credential: cred.id.slice(0, 12) };
}
