// COUPON DIRECTOR STEP 07-G: personal passkey (WebAuthn) approvers for the coupon approval page.
//
// - WebAuthn checks (CBOR attestation, COSE public key, signature, flags, counter, origin, RP ID) are done by
//   @simplewebauthn/server (MIT, pinned), not by hand. userVerification is required on every call.
// - The site is fixed by configuration (passkeySiteFromEnv), never taken from the request Host header.
// - Enrollment needs a one-time invite created by an administrator with shell access to the server
//   (scripts/coupon-passkey-admin.mjs, e.g. Render Shell). No password is involved.
// - What the server can prove: a key enrolled with an invite signed this exact challenge, and the authenticator
//   reported user verification (UV flag). Attestation is "none", so it cannot prove which device or method
//   (Touch ID, device PIN, a software authenticator) produced it. The invite is the enrollment trust anchor.
import { createHash, randomBytes } from "node:crypto";
// Loaded on first use only (about 24 MB RSS): server start and the MCP runtime never load it (memory gate).
const webauthn = () => import("@simplewebauthn/server");

export const INVITE_TTL_MS = 15 * 60 * 1000;
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const NAME = /^[a-z0-9][a-z0-9._-]{1,31}$/;
const ES256 = -7;
const sha = value => createHash("sha256").update(value).digest();
const shaHex = value => sha(value).toString("hex");
export const b64u = buffer => Buffer.from(buffer).toString("base64url");
const isB64u = value => typeof value === "string" && value.length > 0 && value.length <= 4096 && /^[A-Za-z0-9_-]+$/.test(value);

export class PasskeyError extends Error {
  constructor(reason, message) { super(message); this.reason = reason; }
}
const fail = (reason, message = reason) => { throw new PasskeyError(reason, message); };

// The production site: COUPON_PASSKEY_ORIGIN, else the MCP resource URL (the origin approval links use), else Render's
// own external URL. https only. Without one, passkeys are off and nobody can enroll or approve.
export function passkeySiteFromEnv(env = {}) {
  for (const value of [env.COUPON_PASSKEY_ORIGIN, env.MCP_RESOURCE_URL, env.RENDER_EXTERNAL_URL]) {
    try {
      const url = new URL(String(value || ""));
      if (url.protocol === "https:") return { origin: url.origin, rpId: url.hostname };
    } catch { /* next */ }
  }
  return null;
}
// The request must arrive for the configured host (a page served under another name cannot use the passkeys).
export const requestMatchesSite = (req, site) => Boolean(site) && String(req?.headers?.host || "").toLowerCase() === new URL(site.origin).host;

export function ensurePasskeyTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS approver_credentials (
      id TEXT PRIMARY KEY, approver TEXT NOT NULL, public_key TEXT NOT NULL, rp_id TEXT NOT NULL, origin TEXT NOT NULL,
      sign_count INTEGER NOT NULL DEFAULT 0, device_type TEXT, backed_up INTEGER, created INTEGER NOT NULL, last_used INTEGER,
      revoked INTEGER, invite TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS approver_invites (
      code_hash TEXT PRIMARY KEY, approver TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, created_by TEXT NOT NULL,
      challenge TEXT, challenge_expires INTEGER, used INTEGER, revoked INTEGER
    );
    CREATE TABLE IF NOT EXISTS approver_challenges (
      hash TEXT PRIMARY KEY, purpose TEXT NOT NULL, action_id TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER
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
    credentials: db.prepare("SELECT id, approver, rp_id, device_type, backed_up, created, last_used, revoked FROM approver_credentials ORDER BY approver, created").all()
      .map(c => ({ approver: c.approver, credential: c.id.slice(0, 12), rpId: c.rp_id, deviceType: c.device_type, backedUp: Boolean(c.backed_up),
        created: iso(c.created), lastUsed: iso(c.last_used), revoked: iso(c.revoked) })),
    invites: db.prepare("SELECT approver, created, expires, created_by, used, revoked FROM approver_invites ORDER BY created").all()
      .map(i => ({ approver: i.approver, createdBy: i.created_by, created: iso(i.created), expires: iso(i.expires), used: iso(i.used), revoked: iso(i.revoked) }))
  };
}
// Revokes every passkey and open invite of an approver, or one passkey by its ID prefix. Approvals made with a revoked
// passkey that were not executed yet stop working (execute checks the approving passkey), and are counted here.
export function revoke(db, { approver, credentialPrefix, by, now = Date.now() }) {
  ensurePasskeyTables(db);
  return tx(db, () => {
    let ids, invites = 0;
    if (credentialPrefix) {
      if (String(credentialPrefix).length < 8) fail("INVALID_PREFIX", "credential prefix must be at least 8 characters");
      ids = db.prepare("SELECT id, approver FROM approver_credentials WHERE revoked IS NULL AND substr(id, 1, ?) = ?").all(String(credentialPrefix).length, String(credentialPrefix));
      if (ids.length !== 1) fail("NOT_FOUND", `${ids.length} active credentials match that prefix; nothing revoked`);
      approver = ids[0].approver;
    } else {
      if (!NAME.test(String(approver))) fail("INVALID_NAME", "approver name required");
      ids = db.prepare("SELECT id FROM approver_credentials WHERE approver = ? AND revoked IS NULL").all(approver);
      invites = db.prepare("UPDATE approver_invites SET revoked = ? WHERE approver = ? AND used IS NULL AND revoked IS NULL").run(now, approver).changes;
    }
    const update = db.prepare("UPDATE approver_credentials SET revoked = ? WHERE id = ?");
    for (const { id } of ids) update.run(now, id);
    const hasActions = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'actions'").get();
    const pending = hasActions && ids.length ? db.prepare(`SELECT count(*) AS n FROM actions WHERE state = 'approved' AND consumed = 0
      AND approval_credential IN (${ids.map(() => "?").join(", ")})`).get(...ids.map(c => c.id)).n : 0;
    event(db, now, approver, "revoked", { by: String(by || "admin").slice(0, 64), credentials: ids.length, invites, pendingApprovalsInvalidated: pending });
    return { approver, credentials: ids.length, invites, pendingApprovalsInvalidated: pending };
  });
}
export const activeCredentialCount = db => ensurePasskeyTables(db).prepare("SELECT count(*) AS n FROM approver_credentials WHERE revoked IS NULL").get().n;
export const credentialIsActive = (db, id) => Boolean(id) && Boolean(ensurePasskeyTables(db).prepare("SELECT 1 FROM approver_credentials WHERE id = ? AND revoked IS NULL").get(String(id)));

// Library errors -> stable reason codes for the log. The message text is never logged.
function reasonOf(error) {
  const m = String(error?.message || "");
  if (/challenge/i.test(m)) return "CHALLENGE_MISMATCH";
  if (/origin/i.test(m)) return "ORIGIN_MISMATCH";
  if (/RP ID/i.test(m)) return "RP_ID_MISMATCH";
  if (/user could not be verified|verification required/i.test(m)) return "USER_NOT_VERIFIED";
  if (/user was not present|presence/i.test(m)) return "USER_NOT_PRESENT";
  if (/counter/i.test(m)) return "COUNTER_REGRESSION";
  if (/alg|algorithm/i.test(m)) return "ALGORITHM_UNSUPPORTED";
  if (/response type/i.test(m)) return "CLIENT_DATA_INVALID";
  // Anything else (unparseable signature, malformed data) is a failed signature check.
  return "SIGNATURE_INVALID";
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
  if (!site) fail("SITE_NOT_CONFIGURED", "passkey site is not configured");
  ensurePasskeyTables(db);
  const invite = openInvite(db, code, now);
  const challenge = b64u(randomBytes(32));
  db.prepare("UPDATE approver_invites SET challenge = ?, challenge_expires = ? WHERE code_hash = ?").run(challenge, now + CHALLENGE_TTL_MS, invite.code_hash);
  const existing = db.prepare("SELECT id FROM approver_credentials WHERE approver = ? AND rp_id = ? AND revoked IS NULL").all(invite.approver, site.rpId);
  return { approver: invite.approver, rpId: site.rpId, challenge, userId: b64u(sha(`samplas-coupon-approver:${invite.approver}`).subarray(0, 16)),
    exclude: existing.map(c => c.id) };
}
// Step 2: the library verifies the attestation ("none" accepted) and COSE key; the invite is consumed with the key.
export async function finishEnrollment(db, { code, site, credential, now = Date.now() }) {
  if (!site) fail("SITE_NOT_CONFIGURED", "passkey site is not configured");
  ensurePasskeyTables(db);
  const invite = openInvite(db, code, now);
  if (!invite.challenge || invite.challenge_expires <= now) fail("CHALLENGE_EXPIRED", "enrollment page expired; start again");
  if (![credential?.id, credential?.clientDataJSON, credential?.attestationObject].every(isB64u)) fail("ASSERTION_MISSING", "passkey response missing");
  const { verifyRegistrationResponse } = await webauthn();
  let result;
  try {
    result = await verifyRegistrationResponse({
      response: { id: credential.id, rawId: credential.id, type: "public-key", clientExtensionResults: {},
        response: { clientDataJSON: credential.clientDataJSON, attestationObject: credential.attestationObject } },
      expectedChallenge: invite.challenge, expectedOrigin: site.origin, expectedRPID: site.rpId,
      requireUserVerification: true, supportedAlgorithmIDs: [ES256] });
  } catch (error) {
    fail(reasonOf(error), "passkey registration was not accepted");
  }
  if (!result?.verified || !result.registrationInfo?.userVerified) fail("USER_NOT_VERIFIED", "passkey registration without user verification");
  const info = result.registrationInfo;
  return tx(db, () => {
    const fresh = openInvite(db, code, now);
    if (fresh.challenge !== invite.challenge) fail("CHALLENGE_MISMATCH", "a newer enrollment page replaced this one");
    if (db.prepare("SELECT 1 FROM approver_credentials WHERE id = ?").get(info.credential.id)) fail("CREDENTIAL_EXISTS", "this passkey is already enrolled");
    db.prepare(`INSERT INTO approver_credentials (id, approver, public_key, rp_id, origin, sign_count, device_type, backed_up, created, invite)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(info.credential.id, invite.approver, b64u(info.credential.publicKey), site.rpId, site.origin,
      info.credential.counter, info.credentialDeviceType ?? null, info.credentialBackedUp ? 1 : 0, now, invite.code_hash.slice(0, 16));
    db.prepare("UPDATE approver_invites SET used = ?, challenge = NULL WHERE code_hash = ?").run(now, invite.code_hash);
    event(db, now, invite.approver, "enrolled", { credential: info.credential.id.slice(0, 12), rpId: site.rpId, invitedBy: invite.created_by });
    return { approver: invite.approver, credential: info.credential.id.slice(0, 12) };
  });
}

// ---- view challenge: the terms are shown only after a passkey check ----
export function issueViewChallenge(db, { actionId, now = Date.now() }) {
  ensurePasskeyTables(db);
  db.prepare("DELETE FROM approver_challenges WHERE expires < ?").run(now - 3_600_000);
  const challenge = b64u(randomBytes(32));
  db.prepare("INSERT INTO approver_challenges (hash, purpose, action_id, expires) VALUES (?, 'view', ?, ?)").run(shaHex(challenge), String(actionId), now + CHALLENGE_TTL_MS);
  return challenge;
}
const openViewChallenge = (db, challenge, actionId, now) => {
  const row = isB64u(challenge) ? db.prepare("SELECT * FROM approver_challenges WHERE hash = ?").get(shaHex(challenge)) : null;
  return Boolean(row && row.purpose === "view" && row.action_id === String(actionId) && !row.used && row.expires > now);
};

// ---- approval challenge: bound to the action, the exact request hash, the one-use form token and (release) the evidence ----
export const approvalChallengePrefix = ({ actionId, requestHash, formToken }) =>
  sha(`samplas-coupon-approval:v2\n${actionId}\n${requestHash}\n${formToken}`);
// Evidence fields as the browser reads them; the page signs exactly this string.
export const evidenceText = (kind, get) => kind === "release"
  ? JSON.stringify(["adminCheckedAt", "adminResult", "adminReference", "confirm"].map(name => get(name) ?? null)) : "";
export const approvalChallenge = (parts, evidence = "") => b64u(sha(Buffer.concat([approvalChallengePrefix(parts), Buffer.from(evidence, "utf8")])));

// Verifies one assertion. expected: { challenge } (exact string) or { viewOf: actionId } (one-use view challenge).
// Returns { approver, credential (full ID), short }. Throws PasskeyError with a reason code.
export async function verifyAssertion(db, { site, expected, assertion, now = Date.now() }) {
  if (!site) fail("SITE_NOT_CONFIGURED", "passkey site is not configured");
  ensurePasskeyTables(db);
  if (!activeCredentialCount(db)) fail("PASSKEY_NOT_ENROLLED", "no approver passkey is enrolled");
  if (![assertion?.credentialId, assertion?.clientDataJSON, assertion?.authenticatorData, assertion?.signature].every(isB64u)) {
    fail("ASSERTION_MISSING", "passkey response missing");
  }
  const cred = db.prepare("SELECT * FROM approver_credentials WHERE id = ?").get(assertion.credentialId);
  if (!cred) fail("CREDENTIAL_UNKNOWN", "this passkey is not enrolled");
  if (cred.revoked) fail("CREDENTIAL_REVOKED", "this passkey was revoked");
  if (cred.origin !== site.origin || cred.rp_id !== site.rpId) fail("ORIGIN_MISMATCH", "passkey enrolled for another site");
  const { verifyAuthenticationResponse } = await webauthn();
  let seenChallenge = null;
  let result;
  try {
    result = await verifyAuthenticationResponse({
      response: { id: assertion.credentialId, rawId: assertion.credentialId, type: "public-key", clientExtensionResults: {},
        response: { clientDataJSON: assertion.clientDataJSON, authenticatorData: assertion.authenticatorData, signature: assertion.signature } },
      expectedChallenge: expected.viewOf ? c => { seenChallenge = c; return openViewChallenge(db, c, expected.viewOf, now); } : expected.challenge,
      expectedOrigin: site.origin, expectedRPID: site.rpId, requireUserVerification: true,
      credential: { id: cred.id, publicKey: Buffer.from(cred.public_key, "base64url"), counter: cred.sign_count } });
  } catch (error) {
    fail(reasonOf(error), "passkey check failed");
  }
  if (!result?.verified) fail("SIGNATURE_INVALID", "passkey signature invalid");
  if (!result.authenticationInfo.userVerified) fail("USER_NOT_VERIFIED", "user verification flag missing");
  return tx(db, () => {
    if (expected.viewOf && db.prepare("UPDATE approver_challenges SET used = ? WHERE hash = ? AND used IS NULL").run(now, shaHex(seenChallenge)).changes !== 1) {
      fail("CHALLENGE_MISMATCH", "this check was already used; reload the page");
    }
    db.prepare("UPDATE approver_credentials SET sign_count = ?, last_used = ? WHERE id = ?").run(result.authenticationInfo.newCounter, now, cred.id);
    return { approver: cred.approver, credential: cred.id, short: cred.id.slice(0, 12) };
  });
}
