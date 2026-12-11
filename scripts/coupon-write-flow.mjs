// COUPON DIRECTOR STEP 07 / 07-B: PREVIEW -> OPERATOR APPROVAL -> RESERVE -> ISSUE -> VERIFY for real Cafe24 coupon writes.
// Ported from the local mock (backend scripts/coupon-issuance.mjs): SQLite store, one-use approvals, reservations written
// before any external call, an audit table, and no automatic resend.
// 07-B:
// - Holds are per coupon and member (issue:<coupon>:<member>), not per campaign: a new campaignId never bypasses a
//   reserved, uncertain, failed or mismatched issue. Only verify (ledger re-read) or an approved release with recorded
//   admin-history evidence clears it.
// - Approval is recorded only by the approval page (scripts/coupon-approval-page.mjs, personal passkeys, STEP 07-G).
//   MCP can preview, execute an approved action and verify, but cannot approve.
// - Create success is decided by a before/after coupon list comparison plus a field-by-field match.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { issuanceStateOf } from "./mcp/coupon-tools.mjs";
import { applicableCreateFields, isDownloadMemberCoupon, isManualMemberCoupon, legacyManualApprovalFields, buildCreateRequest, diffFields, flatCreate, SpecError, verifyFields } from "./coupon-write-spec.mjs";
import { credentialIsActive, ensurePasskeyTables } from "./coupon-passkey.mjs";

export const MAX_ISSUE_MEMBERS = 100;
export const TTL_MS = 10 * 60 * 1000;
// STEP 07-C: Cafe24 documents no upper bound for issue-ledger lag, so a release needs 24 hours since the last change,
// an empty Cafe24 re-read AND the operator's recorded check of the admin issue history. Time alone never releases.
export const RELEASE_MIN_AGE_MS = 24 * 60 * 60 * 1000;
// Test-mode release (off by default): an issue hold for a coupon this store classifies TEST (testCouponNos) AND a member
// listed exactly in the server setting COUPON_TEST_RELEASE_MEMBERS skips only the waiting period. The ledger re-read,
// admin evidence, passkey approval and every other check stay. No prefix of a campaign or member ID grants it.
export function parseTestReleaseMembers(value) {
  return [...new Set(String(value ?? "").split(",").map(id => id.trim()).filter(id => MEMBER_ID.test(id)))];
}
// Native Bulk (off unless the preview asks for nativeBulk): ONE POST with a member_id array. STEP 5: 2-11 unique members,
// each listed in COUPON_TEST_RELEASE_MEMBERS, only for a coupon this store classifies TEST (live 2/2 VERIFIED, 2026-12-08).
export const NATIVE_BULK_MIN = 2;
export const NATIVE_BULK_MAX = 11;
// STEP 8: two Native Bulk modes, bound into the approved terms (nativeBulkMode) and so into the request hash.
// "test": a TEST coupon and only COUPON_TEST_RELEASE_MEMBERS (STEP 4-6). "customer": off unless the server setting
// COUPON_NATIVE_BULK_CUSTOMERS=on; a coupon that is NOT a TEST coupon (2+ members are a batch, so the batch rules apply
// too: ACTIVE exact M/M, issue email OFF, whole ledger read), never the
// test-mode release exemption. Terms stored before STEP 8 carry no mode and are read as "test".
const nativeBulkModeOf = terms => terms.nativeBulkMode ?? "test";
const nativeBulkSize = ids => Array.isArray(ids) && ids.length >= NATIVE_BULK_MIN && ids.length <= NATIVE_BULK_MAX &&
  ids.every(id => typeof id === "string" && MEMBER_ID.test(id)) && new Set(ids).size === ids.length;
export const ADMIN_RESULT_NO_ISSUE = "NO_ISSUE_IN_ADMIN_HISTORY";
export const KIND_SCOPE = { create: "coupon:create", status: "coupon:update", issue: "coupon:issue" };
const MEMBER_ID = /^[A-Za-z0-9][A-Za-z0-9_.@-]{1,59}$/;
const COUPON_NO = /^\d{1,30}$/;
const CAMPAIGN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Item states that keep a hold: nothing may be sent again for the same target until verify or an approved release.
const OPEN = ["reserved", "dispatching", "submitted", "uncertain", "failed", "mismatch", "not_sent"];
const sha = value => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
export const payloadHash = (method, path, body) => sha(`${method} ${path} ${JSON.stringify(body)}`);

export class FlowError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const refuse = (code, message) => { throw new FlowError(code, message); };

// Issue-relevant coupon settings. Any change between preview and execute changes the request hash and blocks execution.
const CONDITION_FIELDS = ["coupon_no", "issue_type", "issue_sub_type", "deleted", "issue_status", "pause_begin_datetime", "pause_end_datetime",
  "benefit_type", "benefit_price", "benefit_percentage", "benefit_percentage_max_price", "available_period_type",
  "available_begin_datetime", "available_end_datetime", "available_day_from_issued", "issue_max_count", "issue_max_count_by_user",
  // STEP 08-E: the usable channels shown on the approval page; a change after approval blocks the issue.
  "available_site"];
const conditionHash = coupon => sha(CONDITION_FIELDS.map(f => [f, coupon?.[f] ?? null]));

// The conditions the operator sees on the approval page, from a Cafe24 coupon row or a create request (same field names).
// They are part of the approved request hash, so what is shown is what executes.
export function couponTermsOf(c) {
  if (!c) return null;
  c = flatCreate(c);
  const v = f => c[f] ?? null;
  return { couponNo: v("coupon_no"), name: v("coupon_name"),
    benefit: { type: v("benefit_type"), amount: v("benefit_price"), percent: v("benefit_percentage"), maxDiscount: v("benefit_percentage_max_price"), roundUnit: v("benefit_percentage_round_unit") },
    // STEP 10: part of the approved terms, so a change before an issue executes blocks it.
    amountBasis: v("available_amount_type"),
    minPurchase: { priceType: v("available_price_type"), orderPriceType: v("available_order_price_type"), minPrice: v("available_min_price") },
    // Request: ["W","M"]; GET /coupons: "W,M".
    sites: Array.isArray(c.available_site) ? c.available_site.join(",") : v("available_site"),
    scope: v("available_scope"),
    products: { mode: v("available_product"), ids: v("available_product_list") },
    categories: { mode: v("available_category"), ids: v("available_category_list") },
    memberGrade: { no: v("issue_member_group_no"), name: v("issue_member_group_name") },
    period: { type: v("available_period_type"), begin: v("available_begin_datetime"), end: v("available_end_datetime"), daysFromIssue: v("available_day_from_issued") },
    perMember: isManualMemberCoupon(c) ? { totalLimitSupported: false } : { issueLimit: v("issue_limit"), sameUserReissue: v("same_user_reissue"), maxIssueCount: v("issue_max_count"), maxIssueCountByUser: v("issue_max_count_by_user") },
    ...(isDownloadMemberCoupon(c) ? { download: { showProductDetail: v("show_product_detail") } } : {}),
    perOrder: v("available_coupon_count_by_order"),
    notifications: { sms: v("send_sms_for_issue"), email: v("send_email_for_issue"), loginAlert: v("use_notification_when_login") } };
}
// Terms an operator cannot approve without: name, benefit value and period.
function missingTerms(t) {
  const missing = [];
  if (!t?.name) missing.push("coupon name");
  if (!t?.benefit.type) missing.push("benefit type");
  else if (t.benefit.type === "A" && t.benefit.amount == null) missing.push("discount amount");
  else if (t.benefit.type === "B" && t.benefit.percent == null) missing.push("discount rate");
  const p = t?.period;
  if (!p?.type) missing.push("usable period");
  else if (p.type === "F") {
    const begin = Date.parse(p.begin ?? ""), end = Date.parse(p.end ?? "");
    if (!Number.isFinite(begin) || !Number.isFinite(end)) missing.push("usable period begin/end");
    else if (!(end > begin)) missing.push("usable period (end not after begin)");
  } else if (p.type === "R") {
    if (!/^\d+$/.test(String(p.daysFromIssue ?? "")) || !(Number(p.daysFromIssue) >= 1 && Number(p.daysFromIssue) <= 3650)) missing.push("usable days from issue");
  } else missing.push(`usable period type ${p.type}`);
  return missing;
}

export function openStore(path) {
  mkdirSync(dirname(path), { recursive: true });
  closeSync(openSync(path, "a", 0o600));
  chmodSync(path, 0o600);
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS actions (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, campaign TEXT NOT NULL, requester TEXT NOT NULL, input TEXT NOT NULL,
      terms TEXT NOT NULL, request_hash TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, state TEXT NOT NULL,
      form_token_hash TEXT, approver TEXT, approved_at INTEGER, approval_expires INTEGER, consumed INTEGER NOT NULL DEFAULT 0,
      evidence TEXT
    );
    CREATE TABLE IF NOT EXISTS items (
      key TEXT PRIMARY KEY, action_id TEXT NOT NULL, seq INTEGER NOT NULL, target TEXT NOT NULL, method TEXT NOT NULL,
      path TEXT NOT NULL, body TEXT NOT NULL, payload_hash TEXT NOT NULL, status TEXT NOT NULL, result TEXT, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit (
      seq INTEGER PRIMARY KEY, time INTEGER NOT NULL, actor TEXT NOT NULL, action_id TEXT, event TEXT NOT NULL, detail TEXT NOT NULL
    );
  `);
  // STEP 07-G: the passkey that approved an action. Approvals without one (07-C Basic) never execute.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('actions') WHERE name = 'approval_credential'").get()) db.exec("ALTER TABLE actions ADD COLUMN approval_credential TEXT");
  ensurePasskeyTables(db);
  return db;
}
const auditRow = (db, time, actor, actionId, event, detail = {}) =>
  db.prepare("INSERT INTO audit (time, actor, action_id, event, detail) VALUES (?, ?, ?, ?, ?)").run(time, actor, actionId, event, JSON.stringify(detail));
function transaction(db, action) {
  db.exec("BEGIN IMMEDIATE");
  try { const r = action(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
}

// Whether the action's operator approval may still be used for a Cafe24 call (STEP 07-G): within its 10-minute expiry
// and made with a passkey that is still enrolled. Returns null or the reason. Release actions never dispatch.
// STEP 08-E: coupons created by this flow under a test campaign (campaignId starting "test-" or "test_"). The campaign is
// explicit metadata chosen at preview and shown on the approval page; coupon names are never used to guess.
export const TEST_CAMPAIGN = /^test[-_]/i;
export function testCouponNos(db) {
  const rows = db.prepare("SELECT a.campaign, i.result FROM items i JOIN actions a ON a.id = i.action_id WHERE a.kind = 'create'").all();
  return new Set(rows.filter(r => TEST_CAMPAIGN.test(r.campaign)).map(r => {
    const result = JSON.parse(r.result ?? "null");
    return result?.verification?.couponNo ?? result?.couponNo ?? null;
  }).filter(Boolean).map(String));
}

export function approvalUsable(db, actionId, now = Date.now()) {
  const a = db.prepare("SELECT approval_expires, approval_credential FROM actions WHERE id = ?").get(String(actionId));
  if (!a) return "action not found";
  if (!(a.approval_expires > now)) return "approval expired before the Cafe24 call";
  if (!a.approval_credential) return "approval has no passkey record";
  if (!credentialIsActive(db, a.approval_credential)) return "approving passkey revoked before the Cafe24 call";
  return null;
}

// An exact response takes precedence over a name match. The pre-create list protects existing coupons.
function hasUnresolvedCreate(db, couponNo, couponName) {
  const rows = db.prepare(`SELECT status, body, result, target FROM items WHERE key LIKE 'create:%'
    AND status IN ('dispatching', 'submitted', 'uncertain', 'mismatch', 'verified')`).all();
  return rows.some(row => {
    const request = JSON.parse(row.body).request;
    // A historical VERIFIED state may predate the check for omitted approval conditions.
    if (row.status === "verified" && !legacyManualApprovalFields(request).length) return false;
    if ((JSON.parse(row.target).before ?? []).some(no => String(no) === couponNo)) return false;
    const result = JSON.parse(row.result ?? "null");
    const exact = result?.couponNo ?? result?.verification?.couponNo;
    if (exact != null) return String(exact) === couponNo;
    if (result?.verification?.couponNos?.some(no => String(no) === couponNo)) return true;
    // A lost response may have created a new same-name coupon without returning its number.
    return Boolean(couponName) && couponName === request.coupon_name;
  });
}

// Stored create records that count as the same request as `request` (any status, any action). Version compatibility is only
// for duplicate detection. Approval and verification still use the stored payload. A field added later (STEP 09 round unit,
// STEP 10 available_amount_type) that an older stored request lacks takes the new request's value, so adding it never
// bypasses an older unresolved record. available_amount_type is optional, so it is ignored when either side lacks it:
// neither adding nor omitting it bypasses a record. Explicit E and I still differ.
function sameCreateRecords(db, request) {
  return db.prepare("SELECT status, body FROM items WHERE key LIKE 'create:%' AND json_extract(body, '$.request.coupon_name') = ?")
    .all(request.coupon_name).filter(row => {
      const stored = { ...applicableCreateFields(JSON.parse(row.body).request) };
      if (stored.benefit_type === "B" && stored.discount_rate && request.benefit_type === "B" &&
          !Object.hasOwn(stored.discount_rate, "benefit_percentage_round_unit")) {
        stored.discount_rate = { ...stored.discount_rate, benefit_percentage_round_unit: request.discount_rate.benefit_percentage_round_unit };
      }
      const wanted = { ...request };
      if (!Object.hasOwn(stored, "available_amount_type") || !Object.hasOwn(wanted, "available_amount_type")) {
        delete stored.available_amount_type;
        delete wanted.available_amount_type;
      }
      return isDeepStrictEqual(stored, wanted);
    });
}

// STEP 11: the stored gateway result of a definite Cafe24 required-field refusal: outcome rejected, HTTP 422 from Cafe24, no
// coupon number, and Cafe24's own message "[Field Name] is a required field. (parameter.field)" (live 08-E wording).
const REQUIRED_FIELD_MESSAGE = /^\[[A-Za-z0-9 ]+\] is a required field\. \(parameter\.[a-z0-9_]+(?:\.[a-z0-9_]+)*\)$/;
function requiredFieldRefusal(resultText) {
  let r;
  try { r = JSON.parse(resultText ?? "null"); } catch { return false; }
  return r?.outcome === "rejected" && r.httpStatus === 422 && r.couponNo == null && REQUIRED_FIELD_MESSAGE.test(String(r.error ?? ""));
}

// Called by the write gateway right before the Cafe24 call: moves one reserved item to "dispatching" exactly once,
// only for the exact method/path/body that was reserved, and only while the approval is still usable (expiry and
// passkey re-checked here). A replay, a second process, a changed body, an expired or revoked approval gets false.
export function claimDispatch(db, key, hash, now = Date.now(), downloadWritesEnabled = false, testReleaseMembers = [], customerNativeBulk = false) {
  return transaction(db, () => {
    const item = db.prepare(`SELECT i.action_id, i.body, a.terms FROM items AS i JOIN actions AS a ON a.id = i.action_id
      WHERE i.key = ? AND i.status = 'reserved' AND i.payload_hash = ?`).get(key, hash);
    if (!item || approvalUsable(db, item.action_id, now)) return false;
    const { request, status } = JSON.parse(item.body);
    const terms = JSON.parse(item.terms);
    if (isDownloadMemberCoupon(request) && downloadWritesEnabled !== true) return false;
    if (status === "restart" && terms.coupon?.download &&
        (downloadWritesEnabled !== true || hasUnresolvedCreate(db, String(terms.couponNo), terms.coupon.name))) return false;
    const issueTarget = /^issue:(\d+):(.+)$/.exec(key);
    const issueCouponNo = issueTarget?.[1];
    // An array body is only ever the Native Bulk POST: refused for any other action, and only for 2-11 approved members.
    if (issueCouponNo && (Array.isArray(JSON.parse(item.body).member_id) || terms.nativeBulk === true) &&
        (terms.nativeBulk !== true || !nativeBulkSize(terms.memberIds))) return false;
    if (issueCouponNo && terms.nativeBulk === true) {
      // Native Bulk: only the first member's item carries the POST, its array must be the approved list, and every member
      // item of the action moves reserved -> dispatching together, so the one POST can never be claimed twice.
      const members = terms.memberIds;
      const rows = db.prepare("SELECT key, status FROM items WHERE action_id = ? ORDER BY seq").all(item.action_id);
      if (String(terms.couponNo) !== issueCouponNo || !Array.isArray(members) || !isDeepStrictEqual(JSON.parse(item.body).member_id, members) ||
          !isDeepStrictEqual(rows.map(r => r.key), members.map(m => `issue:${issueCouponNo}:${m}`)) || rows[0].key !== key ||
          rows.some(r => r.status !== "reserved") ||
          // STEP 6/8: the server settings are read again at claim time (the gateway passes COUPON_TEST_RELEASE_MEMBERS and
          // COUPON_NATIVE_BULK_CUSTOMERS). test: TEST coupon and every member listed; customer: setting on, never a TEST coupon.
          !(nativeBulkModeOf(terms) === "test" ? testCouponNos(db).has(issueCouponNo) && members.every(m => testReleaseMembers.includes(m))
            : nativeBulkModeOf(terms) === "customer" && customerNativeBulk === true && !testCouponNos(db).has(issueCouponNo)) || terms.coupon?.download || hasUnresolvedCreate(db, issueCouponNo, terms.coupon?.name)) return false;
      const moved = db.prepare("UPDATE items SET status = 'dispatching', updated = ? WHERE action_id = ? AND status = 'reserved'").run(now, item.action_id).changes;
      if (moved !== rows.length) throw new FlowError("CONFLICT", "native bulk claim raced");
      return true;
    }
    if (issueCouponNo) {
      // The approved snapshot already carries the coupon name for reservations made by earlier versions.
      if (terms.batchIssue && (String(terms.couponNo) !== issueCouponNo ||
          !terms.memberIds?.includes(issueTarget[2]) || JSON.parse(item.body).member_id !== issueTarget[2])) return false;
      if (terms.coupon?.download || hasUnresolvedCreate(db, issueCouponNo, terms.coupon?.name)) return false;
    }
    return db.prepare("UPDATE items SET status = 'dispatching', updated = ? WHERE key = ? AND status = 'reserved' AND payload_hash = ?")
      .run(now, key, hash).changes === 1;
  });
}

// ---- operator approval (used only by the approval page; MCP has no path to these) ----
// Shows the fixed terms and issues a one-use form token (stored hashed) for the approve form.
export function approvalView(db, actionId, { now = Date.now() } = {}) {
  if (!UUID.test(String(actionId))) return null;
  const a = db.prepare("SELECT * FROM actions WHERE id = ?").get(String(actionId));
  if (!a) return null;
  const view = { actionId: a.id, kind: a.kind, campaignId: a.campaign, requester: a.requester, state: a.state,
    terms: JSON.parse(a.terms), requestHash: a.request_hash, expiresAt: new Date(a.expires).toISOString(),
    approver: a.approver, approvalExpiresAt: a.approval_expires ? new Date(a.approval_expires).toISOString() : null,
    evidence: a.evidence ? JSON.parse(a.evidence) : null, formToken: null };
  if (a.state === "previewed" && a.expires > now) {
    view.formToken = randomBytes(24).toString("base64url");
    db.prepare("UPDATE actions SET form_token_hash = ? WHERE id = ?").run(sha(view.formToken), a.id);
  }
  return view;
}

// A release needs the operator's own check of the Cafe24 admin issue history, made after the waiting period.
function checkEvidence(terms, evidence, now) {
  const e = evidence ?? {};
  const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(e.adminCheckedAt ?? "")) ? Date.parse(`${e.adminCheckedAt}:00+09:00`) : NaN;
  const reference = String(e.adminReference ?? "").trim();
  const problems = [];
  if (!(at <= now)) problems.push("admin check time (KST) missing or in the future");
  else if (at < Date.parse(terms.adminCheckNotBefore)) problems.push(`admin check must be made after ${terms.adminCheckNotBefore}`);
  if (e.adminResult !== ADMIN_RESULT_NO_ISSUE) problems.push("admin issue history result must be 'no issue found'");
  if (reference.length < 5 || reference.length > 200) problems.push("evidence reference (5-200 characters, e.g. screenshot file) missing");
  if (e.confirm !== "yes") problems.push("confirmation not ticked");
  if (problems.length) refuse("EVIDENCE_REQUIRED", `release not approved: ${problems.join("; ")}`);
  return { adminCheckedAt: new Date(at).toISOString(), adminResult: e.adminResult, adminReference: reference };
}

// Records the operator's approval. Binds approver, request hash, expiry and one use; the form token works once.
export function recordApproval(db, { actionId, requestHash, formToken, approver, evidence, via = null, now = Date.now(), ttlMs = TTL_MS }) {
  return transaction(db, () => {
    const a = db.prepare("SELECT * FROM actions WHERE id = ?").get(String(actionId));
    if (!a) refuse("NOT_FOUND", "unknown action");
    if (a.state !== "previewed") refuse("CONFLICT", `action is ${a.state}; a new preview is required`);
    if (a.expires <= now) refuse("EXPIRED", "preview expired; preview again");
    if (!a.form_token_hash || !timingSafeEqual(Buffer.from(sha(String(formToken ?? ""))), Buffer.from(a.form_token_hash))) {
      refuse("ACCESS_DENIED", "approval form is stale; reload the page");
    }
    if (String(requestHash) !== a.request_hash) refuse("CONFLICT", "the approved content differs from the preview");
    if (!approver) refuse("ACCESS_DENIED", "approver unknown");
    const kept = a.kind === "release" ? checkEvidence(JSON.parse(a.terms), evidence, now) : null;
    const approvalExpires = now + ttlMs;
    db.prepare("UPDATE actions SET state = 'approved', form_token_hash = NULL, approver = ?, approved_at = ?, approval_expires = ?, evidence = ?, approval_credential = ? WHERE id = ?")
      .run(String(approver), now, approvalExpires, kept ? JSON.stringify(kept) : null, via?.credential ? String(via.credential) : null, a.id);
    const shownVia = via ? { method: via.method, credential: String(via.credential ?? "").slice(0, 12) } : null;
    auditRow(db, now, `operator:${approver}`, a.id, "approved", { requestHash: a.request_hash, ...(shownVia ? { via: shownVia } : {}), ...(kept ? { evidence: kept } : {}) });
    return { actionId: a.id, approver: String(approver), expiresAt: new Date(approvalExpires).toISOString() };
  });
}

// Issue verification (STEP 07-G exact match): VERIFIED only when the member's ledger for this coupon has exactly one
// issue, for exactly this member and coupon, with an issue_no, issued no earlier than the reservation (10-minute clock
// skew allowed), and Cafe24 did not report another count. Anything else is a mismatch or stays unresolved.
const ISSUE_SKEW_MS = 10 * 60 * 1000;
function singleIssueCount(count, couponNo) {
  return count === 1 || (count !== null && typeof count === "object" && !Array.isArray(count) &&
    Object.keys(count).length === 1 && Object.hasOwn(count, couponNo) && count[couponNo] === 1);
}

// Native Bulk: Cafe24 must report exactly n issues of this coupon (n, or { coupon_no: n }). Anything else is not success.
function bulkIssueCount(count, couponNo, n) {
  return count === n || (count !== null && typeof count === "object" && !Array.isArray(count) &&
    Object.keys(count).length === 1 && Object.hasOwn(count, couponNo) && count[couponNo] === n);
}

export function verifyIssue(ledger, target, row, result) {
  if (!ledger?.complete) return { next: null, evidence: { reason: "issue ledger read incomplete" } };
  if (ledger.rows.some(r => r.member_id !== target.memberId)) return { next: null, evidence: { reason: "issue ledger ignored the member filter (UNVERIFIED)" } };
  const own = ledger.rows;
  if (!own.length) return row.status === "submitted" ? { next: "mismatch", evidence: { reason: "Cafe24 accepted the request but the ledger shows no issue" } } : { next: null, evidence: { reason: "no issue in the ledger" } };
  const issueNos = own.map(r => String(r.issue_no ?? ""));
  if (own.length > 1) return { next: "mismatch", evidence: { issueNos, reason: "more than one issue for this member" } };
  const issue = own[0];
  const issuedAt = issue.issued_date ? Date.parse(issue.issued_date) : NaN;
  const problems = [];
  if (!/^\d{1,40}$/.test(issueNos[0])) problems.push(issueNos[0] ? "ledger issue_no is not a Cafe24 issue number" : "ledger row has no issue_no");
  if (issue.coupon_no !== undefined && issue.coupon_no !== null && issue.coupon_no !== "" && String(issue.coupon_no) !== String(target.couponNo)) problems.push("ledger row is for another coupon");
  if (Number.isFinite(issuedAt) && issuedAt < Number(target.reservedAt ?? 0) - ISSUE_SKEW_MS) problems.push("issue is older than this request");
  // A lost response can still be resolved by the ledger. A submitted response must report exactly one issue.
  const countRequired = row.status === "submitted" || result?.outcome === "submitted" || result?.count != null;
  if (countRequired && !singleIssueCount(result?.count, target.couponNo)) {
    problems.push("Cafe24 count does not confirm exactly one issue for the target coupon");
  }
  const evidence = { issueNo: issueNos[0] || null, issuedDate: issue.issued_date ?? null };
  if (problems.length) return { next: "mismatch", evidence: { ...evidence, reason: problems.join("; ") } };
  if (issue.coupon_no === undefined || issue.coupon_no === null || issue.coupon_no === "") return { next: "uncertain", evidence: { ...evidence, reason: "ledger row has no coupon_no; cannot prove it is this coupon" } };
  if (!Number.isFinite(issuedAt)) return { next: "uncertain", evidence: { ...evidence, reason: "issued_date missing; cannot prove the issue is from this request" } };
  return { next: "verified", evidence };
}

// Only a complete empty ledger can be retried as propagation lag, at most twice.
const ISSUE_READ_DELAYS_MS = [250, 750];

function issueMemberProblem(member, memberId, gradeNo, batchIssue) {
  if (member.status !== "FOUND") return member.status === "NOT_FOUND" ? "member not found or withdrawn" : "member lookup unverified";
  if (member.row?.use_blacklist === "T") return "member is blacklisted";
  if (batchIssue && (member.row?.member_id !== memberId || member.row?.use_blacklist !== "F")) {
    return "member identity or blacklist status UNVERIFIED";
  }
  if (gradeNo != null && gradeNo !== "") {
    const memberGrade = member.row?.group_no;
    if (memberGrade == null || memberGrade === "") return "member grade (group_no) not readable; grade restriction UNVERIFIED";
    if (String(memberGrade) !== String(gradeNo)) return `member grade ${memberGrade} is not the coupon's grade ${gradeNo}`;
  }
  return null;
}

export function openCouponWriteFlow({ path, adapter, now = Date.now, ttlMs = TTL_MS, maxMembers = MAX_ISSUE_MEMBERS, writesEnabled = () => true,
  downloadWritesEnabled = () => false, waitForIssueRead = wait, releaseMinAgeMs = RELEASE_MIN_AGE_MS, testReleaseMembers = () => [], customerNativeBulk = () => false, approvalPath = id => `/api/coupon-approvals/${id}` }) {
  const db = openStore(path);
  const tx = action => transaction(db, action);
  const audit = (actor, actionId, event, detail) => auditRow(db, now(), actor, actionId, event, detail);
  const needScope = (kind, ctx) => {
    if (!(ctx?.scopes || []).includes(KIND_SCOPE[kind])) refuse("ACCESS_DENIED", `Requires ${KIND_SCOPE[kind]}`);
  };
  const actorOf = ctx => String(ctx?.subject || "unknown");
  const holdsFor = key => db.prepare("SELECT status FROM items WHERE key = ?").all(key);

  // ---- checks (all reads; nothing is written to Cafe24) ----
  async function couponCheck(couponNo) {
    const coupon = await adapter.readCoupon(couponNo);
    if (!coupon) return { blocked: ["coupon not found"] };
    const { issuanceState } = issuanceStateOf(coupon, now());
    const blocked = [];
    if (coupon.deleted === "T") blocked.push("coupon deleted");
    return { coupon, issuanceState, blocked };
  }
  async function issueChecks({ couponNo, memberIds, batchIssue, campaignId, nativeBulk }, selectEligible = false) {
    const { coupon, issuanceState, blocked } = await couponCheck(couponNo);
    if (hasUnresolvedCreate(db, couponNo, coupon?.coupon_name)) {
      blocked.push("coupon has an unresolved coupon create approval; member issuance is blocked");
    }
    if (coupon) {
      if (issuanceState !== "ACTIVE") blocked.push(`coupon issuance state is ${issuanceState}, not ACTIVE`);
      if (batchIssue && (String(coupon.coupon_no) !== couponNo || !isManualMemberCoupon(coupon))) {
        blocked.push("batch issuance requires an exact M/M coupon");
      }
      if (batchIssue && coupon.send_email_for_issue !== "F") {
        blocked.push("batch issuance requires confirmed coupon issue email OFF");
      }
      if (coupon.issue_type !== "M") blocked.push(`coupon issue_type is ${coupon.issue_type ?? "missing"}, only M (target issue) is supported`);
    }
    // The grade field must be present in the Cafe24 coupon row: absent means the restriction cannot be checked.
    if (coupon && !Object.hasOwn(coupon, "issue_member_group_no")) blocked.push("coupon member grade restriction (issue_member_group_no) not readable (UNVERIFIED)");
    // The member filter can lag. A batch also needs the whole coupon ledger before it can say "not issued".
    const full = batchIssue && coupon ? await readFullLedger(couponNo) : null;
    if (full?.reason) blocked.push(`whole coupon issue ledger: ${full.reason} (UNVERIFIED)`);
    const members = [];
    for (const memberId of memberIds) {
      const reasons = [];
      // Server hold first: any earlier request for this coupon and member, from any campaign, blocks until resolved.
      const holds = holdsFor(`issue:${couponNo}:${memberId}`);
      if (holds.length) reasons.push(`server record exists (${holds.map(r => r.status).join(", ")}); resolve it with verify or an approved release`);
      if (batchIssue) await adapter.paceIssueBatch?.();
      const m = await adapter.readMember(memberId).catch(error => {
        if (!batchIssue) throw error;
        return { status: "UNVERIFIED" };
      });
      const memberProblem = issueMemberProblem(m, memberId, coupon?.issue_member_group_no, batchIssue);
      if (memberProblem) reasons.push(memberProblem);
      // Duplicate guard: the Cafe24 issue ledger for this coupon and member, never the held-coupon list.
      if (batchIssue) await adapter.paceIssueBatch?.();
      const ledger = await adapter.readIssues(couponNo, memberId);
      if (!ledger.complete) reasons.push("issue ledger read incomplete or failed (UNVERIFIED)");
      else if (ledger.rows.some(r => r.member_id !== memberId)) reasons.push("issue ledger ignored the member filter (UNVERIFIED)");
      else if (ledger.rows.length) reasons.push(`already issued (issue_no ${ledger.rows.map(r => r.issue_no).join(", ")})`);
      else if (full?.rows?.some(r => r.member_id === memberId)) {
        reasons.push(`already issued in the whole coupon ledger (issue_no ${full.rows.filter(r => r.member_id === memberId).map(r => r.issue_no).join(", ")})`);
      }
      members.push({ memberId, ok: !reasons.length, reasons });
    }
    // Native Bulk gate, checked at preview AND again at execute (a setting change after approval blocks the POST).
    let nativeBulkMode = null;
    if (nativeBulk) {
      // The one POST adds every member at once; verify must still read the whole ledger afterwards, so the issues already
      // there plus this batch must fit the scan cap (unchanged). Otherwise refuse before anything is sent.
      if (full?.rows && full.rows.length + memberIds.length > LEDGER_SCAN_MAX) {
        blocked.push(`native bulk would take the coupon ledger to ${full.rows.length + memberIds.length} issues, past the ${LEDGER_SCAN_MAX}-issue verify cap`);
      }
      const allowed = new Set(testReleaseMembers() ?? []);
      const testCoupon = testCouponNos(db).has(String(couponNo));
      nativeBulkMode = testCoupon && memberIds.every(memberId => allowed.has(memberId)) ? "test" : "customer";
      if (!nativeBulkSize(memberIds)) blocked.push(`native bulk needs ${NATIVE_BULK_MIN}-${NATIVE_BULK_MAX} unique members`);
      if (nativeBulkMode === "customer") {
        if (customerNativeBulk() !== true) blocked.push("customer native bulk is off (COUPON_NATIVE_BULK_CUSTOMERS is not on); test mode needs a TEST coupon and only members listed in COUPON_TEST_RELEASE_MEMBERS");
        if (testCoupon) blocked.push("customer native bulk refuses a TEST coupon; a TEST coupon takes only members listed in COUPON_TEST_RELEASE_MEMBERS");
      }
    }
    const confirmed = selectEligible ? members.filter(m => m.ok).map(m => m.memberId) : memberIds;
    if (!selectEligible || !confirmed.length) {
      for (const m of members) if (!m.ok) blocked.push(`${m.memberId}: ${m.reasons.join("; ")}`);
    }
    const shown = couponTermsOf(coupon);
    if (coupon && missingTerms(shown).length) blocked.push(`approval terms incomplete: ${missingTerms(shown).join(", ")} not readable`);
    if (shown?.period.type === "F" && Date.parse(shown.period.end ?? "") <= now()) blocked.push("coupon usable period has ended");
    return { blocked, conditionHash: conditionHash(coupon), members,
      terms: { couponNo, coupon: shown, memberIds: confirmed, issueCount: confirmed.length, issuanceState: issuanceState ?? null, issueSms: false,
        ...(batchIssue ? { batchIssue: true, campaignId, issueEmail: false } : {}), ...(nativeBulk ? { nativeBulk: true, nativeBulkPosts: 1, nativeBulkMode } : {}) } };
  }
  async function statusChecks({ couponNo, status }) {
    const { coupon, issuanceState, blocked } = await couponCheck(couponNo);
    const target = status === "pause" ? "STOPPED" : "ACTIVE";
    const holds = holdsFor(`status:${couponNo}`);
    if (holds.length) blocked.push(`server record exists (${holds.map(r => r.status).join(", ")}); resolve it with verify or an approved release`);
    const shown = couponTermsOf(coupon);
    const download = isDownloadMemberCoupon(coupon);
    const missing = coupon ? missingTerms(shown) : [];
    if (coupon && String(coupon.coupon_no ?? "") !== String(couponNo)) blocked.push("Cafe24 coupon number does not match the requested target");
    if (status === "restart" && coupon && (!coupon.issue_type || (coupon.issue_type === "D" && !coupon.issue_sub_type))) {
      blocked.push("coupon issuance type is incomplete; restart eligibility is UNVERIFIED");
    }
    if (download) {
      for (const field of ["show_product_detail", "issue_limit", "available_site", "available_scope", "available_product",
        "available_category", "available_price_type"]) {
        if (coupon[field] == null || coupon[field] === "") missing.push(field);
      }
      if (!Object.hasOwn(coupon, "issue_member_group_no")) missing.push("issue_member_group_no");
      if (coupon.issue_limit === "T") {
        for (const field of ["issue_max_count", "same_user_reissue"]) if (coupon[field] == null || coupon[field] === "") missing.push(field);
      }
      if (coupon.same_user_reissue === "T" && coupon.issue_max_count_by_user == null) missing.push("issue_max_count_by_user");
      if (coupon.available_price_type && coupon.available_price_type !== "U" && coupon.available_min_price == null) missing.push("available_min_price");
      for (const field of ["available_product", "available_category"]) {
        if (["I", "E"].includes(coupon[field]) && !coupon[`${field}_list`]?.length) missing.push(`${field}_list`);
      }
      if (status === "restart") {
        if (downloadWritesEnabled() !== true) blocked.push("D/M writes are disabled (COUPON_DOWNLOAD_WRITES is not on)");
        if (hasUnresolvedCreate(db, String(couponNo), coupon.coupon_name)) blocked.push("D/M coupon create verification is unresolved");
      }
    }
    const partialPause = download && status === "pause";
    if (missing.length && !partialPause) blocked.push(`approval terms incomplete: ${missing.join(", ")} not readable`);
    if (coupon && issuanceState === "UNVERIFIED") blocked.push("current issuance state UNVERIFIED");
    else if (coupon && issuanceState === target) blocked.push(`coupon already ${target}`);
    return { blocked, conditionHash: conditionHash(coupon),
      terms: { couponNo, coupon: shown, change: { field: "issuanceState", before: issuanceState ?? null, after: target },
        ...(partialPause && missing.length ? { unverifiedConditions: missing } : {}) } };
  }
  async function createChecks({ spec, replacesCouponNo }) {
    let built;
    try { built = buildCreateRequest(spec, { now: now() }); } catch (e) {
      if (e instanceof SpecError) refuse("VALIDATION_FAILED", e.message);
      throw e;
    }
    const blocked = built.unsupported.map(u => `unsupported: ${u.request}`);
    if (isDownloadMemberCoupon(built.request) && downloadWritesEnabled() !== true) {
      blocked.push("D/M writes are disabled (COUPON_DOWNLOAD_WRITES is not on)");
    }
    const shownMissing = missingTerms(couponTermsOf(built.request));
    if (shownMissing.length) blocked.push(`approval terms incomplete: ${shownMissing.join(", ")} missing from the request`);
    const holds = sameCreateRecords(db, built.request);
    if (holds.length) blocked.push(`the same create request already has a server record (${holds.map(r => r.status).join(", ")}); it is never resent`);
    const terms = { coupon: couponTermsOf(built.request), request: built.request, unsupported: built.unsupported };
    if (replacesCouponNo) {
      const old = await adapter.readCoupon(replacesCouponNo);
      terms.replaces = old ? { couponNo: replacesCouponNo, diff: diffFields(old, built.request),
        note: "Cafe24 cannot edit coupon conditions. This action only creates the new coupon; pausing the old one is a separate preview and approval." }
        : { couponNo: replacesCouponNo, diff: null, note: "existing coupon not found" };
    }
    return { blocked, conditionHash: sha(built.request), terms, request: built.request };
  }
  // Release: clears the holds of an earlier action only when Cafe24 shows the write did not happen.
  async function releaseChecks({ actionId }) {
    const target = db.prepare("SELECT id, kind, terms FROM actions WHERE id = ?").get(actionId);
    if (!target || target.kind === "release") return { blocked: ["target action not found"], conditionHash: sha("none"), releasable: [], terms: { releaseOf: actionId } };
    const rows = db.prepare(`SELECT * FROM items WHERE action_id = ? AND status IN (${OPEN.map(() => "?").join(", ")}) ORDER BY seq`).all(actionId, ...OPEN);
    const blocked = [];
    const releasable = [];
    if (!rows.length) blocked.push("no open server record for this action");
    // STEP 11: a create that Cafe24 definitely refused for a missing required field wrote nothing, so it needs no ledger-lag
    // wait. Every other failure (uncertain, submitted, mismatch, 5xx, timeout, other 4xx or 422 messages) keeps the wait.
    // A customer Native Bulk action never gets the test-mode exemption (STEP 8), whatever the settings say.
    const customerBulk = target.kind === "issue" && JSON.parse(target.terms ?? "{}").nativeBulkMode === "customer";
    const testMembers = new Set(target.kind === "issue" && !customerBulk ? testReleaseMembers() ?? [] : []);
    const testCoupons = testMembers.size ? testCouponNos(db) : new Set();
    // An in-flight record (reserved or dispatching: a POST may be under way) never gets the test-mode zero wait.
    const testExempt = row => { const t = JSON.parse(row.target); return !["reserved", "dispatching"].includes(row.status) &&
      testMembers.has(t.memberId) && testCoupons.has(String(t.couponNo)); };
    const waitFor = row => (target.kind === "create" && row.status === "failed" && requiredFieldRefusal(row.result)) || testExempt(row) ? 0 : releaseMinAgeMs;
    for (const row of rows) {
      const t = JSON.parse(row.target);
      if (now() - row.updated < waitFor(row)) { blocked.push(`${row.key}: changed less than ${releaseMinAgeMs / 3_600_000} hours ago; wait, then verify`); continue; }
      if (target.kind === "issue" && t.nativeBulk) {
        // Native Bulk: an issue seen by any earlier read, or now in the whole coupon ledger, keeps the hold even when the
        // member-filtered ledger lags behind.
        const seen = JSON.parse(row.result ?? "null")?.verification?.seenIssueNos ?? [];
        if (seen.length) { blocked.push(`${row.key}: recorded evidence shows issue_no ${seen.join(", ")}; the hold stays`); continue; }
        const full = await readFullLedger(t.couponNo);
        if (full.reason) { blocked.push(`${row.key}: whole coupon issue ledger UNVERIFIED`); continue; }
        const own = full.rows.filter(r => r.member_id === t.memberId);
        if (own.length) { blocked.push(`${row.key}: whole coupon ledger shows issue_no ${own.map(r => r.issue_no).join(", ")}; run verify instead`); continue; }
      }
      if (target.kind === "issue") {
        const ledger = await adapter.readIssues(t.couponNo, t.memberId);
        if (!ledger.complete || ledger.rows.some(r => r.member_id !== t.memberId)) blocked.push(`${row.key}: issue ledger UNVERIFIED`);
        else if (ledger.rows.length) blocked.push(`${row.key}: ledger shows issue_no ${ledger.rows.map(r => r.issue_no).join(", ")}; run verify instead`);
        else releasable.push(row.key);
      } else if (target.kind === "status") {
        const coupon = await adapter.readCoupon(t.couponNo);
        if (!coupon || issuanceStateOf(coupon, now()).issuanceState === "UNVERIFIED") blocked.push(`${row.key}: current coupon state UNVERIFIED`);
        else releasable.push(row.key);
      } else {
        const list = await adapter.listCoupons();
        if (!list.complete) blocked.push(`${row.key}: coupon list incomplete`);
        else if (list.rows.some(c => c.coupon_name === t.name)) blocked.push(`${row.key}: a coupon named "${t.name}" exists; run verify or check the admin`);
        else releasable.push(row.key);
      }
    }
    const latest = Math.max(0, ...rows.map(row => row.updated + waitFor(row)));
    // Exact state each releasable record was checked in; the release changes only records still in that state.
    // The stored result is part of it: issue evidence a verify saves after these checks blocks the release.
    const snapshot = Object.fromEntries(rows.filter(row => releasable.includes(row.key)).map(row => [row.key, { status: row.status, updated: row.updated, result: row.result }]));
    return { blocked, conditionHash: sha(releasable), releasable, snapshot, terms: { releaseOf: actionId, targetKind: target.kind, keys: releasable,
      targets: rows.filter(row => releasable.includes(row.key)).map(row => ({ ...JSON.parse(row.target), status: row.status, before: undefined })),
      adminCheckNotBefore: new Date(latest).toISOString(),
      // Shown on the approval page and bound by the request hash; absent unless the test-mode exemption applied.
      ...(rows.some(testExempt) ? { testWaitExempt: rows.filter(row => releasable.includes(row.key) && testExempt(row)).map(row => row.key) } : {}),
      evidenceRequired: "Operator checks the Cafe24 admin issue history (쿠폰 발급내역) for each target and records time, result and a reference." } };
  }
  const checksFor = { issue: issueChecks, status: statusChecks, create: createChecks, release: releaseChecks };

  function validate(kind, input) {
    if (!CAMPAIGN_ID.test(String(input?.campaignId ?? ""))) refuse("VALIDATION_FAILED", "campaignId must be 3-64 letters, digits, _ or -");
    if (kind === "issue") {
      if (typeof input.couponNo !== "string" || !COUPON_NO.test(input.couponNo)) refuse("VALIDATION_FAILED", "couponNo must be digits");
      const ids = input.memberIds;
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > Math.min(maxMembers, MAX_ISSUE_MEMBERS) || !ids.every(id => typeof id === "string" && MEMBER_ID.test(id))) {
        refuse("VALIDATION_FAILED", `memberIds must contain 1-${Math.min(maxMembers, MAX_ISSUE_MEMBERS)} exact member IDs`);
      }
      if (input.nativeBulk !== undefined && typeof input.nativeBulk !== "boolean") refuse("VALIDATION_FAILED", "nativeBulk must be true or false");
      return { campaignId: input.campaignId, couponNo: input.couponNo, memberIds: [...ids], ...(input.nativeBulk === true ? { nativeBulk: true } : {}) };
    }
    if (kind === "status") {
      if (!COUPON_NO.test(String(input.couponNo ?? ""))) refuse("VALIDATION_FAILED", "couponNo must be digits");
      if (!["pause", "restart"].includes(input.status)) refuse("VALIDATION_FAILED", "status must be pause or restart");
      return { campaignId: input.campaignId, couponNo: input.couponNo, status: input.status };
    }
    if (kind === "release") {
      if (!UUID.test(String(input.actionId ?? ""))) refuse("VALIDATION_FAILED", "actionId must be an action ID");
      return { campaignId: input.campaignId, actionId: input.actionId };
    }
    if (input.replacesCouponNo !== undefined && !COUPON_NO.test(String(input.replacesCouponNo))) refuse("VALIDATION_FAILED", "replacesCouponNo must be digits");
    return { campaignId: input.campaignId, spec: input.spec, ...(input.replacesCouponNo ? { replacesCouponNo: input.replacesCouponNo } : {}) };
  }
  // A release needs the permission of the action it releases.
  const scopeKind = (kind, input) => kind === "release" ? db.prepare("SELECT kind FROM actions WHERE id = ?").get(input.actionId)?.kind ?? "issue" : kind;

  function itemsFor(kind, input, checks) {
    // Native Bulk: one hold per member as usual; only the first carries the POST (the approved array). The others name it
    // and are never sent on their own (claimDispatch and the gateway refuse them).
    if (kind === "issue" && input.nativeBulk) return input.memberIds.map((memberId, i) => ({ key: `issue:${input.couponNo}:${memberId}`,
      target: { couponNo: input.couponNo, memberId, nativeBulk: true }, method: "POST", path: `/api/coupon-writer/coupons/${input.couponNo}/issues`,
      body: i === 0 ? { member_id: [...input.memberIds] } : { member_id: memberId, bulkOf: `issue:${input.couponNo}:${input.memberIds[0]}` } }));
    if (kind === "issue") return input.memberIds.map(memberId => ({ key: `issue:${input.couponNo}:${memberId}`, target: { couponNo: input.couponNo, memberId },
      method: "POST", path: `/api/coupon-writer/coupons/${input.couponNo}/issues`, body: { member_id: memberId } }));
    if (kind === "status") return [{ key: `status:${input.couponNo}`, target: { couponNo: input.couponNo, status: input.status }, method: "PUT",
      path: `/api/coupon-writer/coupons/${input.couponNo}`, body: { status: input.status } }];
    if (kind === "release") return [];
    return [{ key: `create:${sha(checks.request)}`, target: { name: checks.request.coupon_name }, method: "POST",
      path: "/api/coupon-writer/coupons", body: { request: checks.request } }];
  }
  // The approval binds this hash: kind, every exact Cafe24-bound request, and the coupon's issue-relevant conditions.
  const requestHashOf = (kind, input, checks) => sha({ kind, items: itemsFor(kind, input, checks).map(({ key, method, path, body }) => ({ key, method, path, body })),
    conditions: checks.conditionHash, release: checks.releasable ?? null, terms: checks.terms });

  async function preview(kind, rawInput, ctx) {
    const input = validate(kind, rawInput);
    needScope(scopeKind(kind, input), ctx);
    const excluded = [];
    if (kind === "issue") {
      const seen = new Set();
      if (input.memberIds.length > 1) input.batchIssue = true;
      input.memberIds = input.memberIds.filter(memberId => {
        if (seen.has(memberId)) {
          excluded.push({ memberId, reasons: ["duplicate input"] });
          return false;
        }
        seen.add(memberId);
        return true;
      }).sort();
    }
    const checks = kind === "issue" ? await issueChecks(input, input.batchIssue === true && !input.nativeBulk) : await checksFor[kind](input);
    // Native Bulk is all or nothing: a duplicate (or any excluded) ID blocks the whole approval.
    if (input.nativeBulk && excluded.length) checks.blocked.push(`native bulk refuses excluded members: ${excluded.map(e => e.memberId).join(", ")}`);
    if (input.batchIssue) {
      excluded.push(...checks.members.filter(m => !m.ok).map(({ memberId, reasons }) => ({ memberId, reasons })));
      input.memberIds = checks.terms.memberIds;
    }
    const id = randomUUID();
    const approvable = !checks.blocked.length;
    const expires = now() + ttlMs;
    const requestHash = requestHashOf(kind, input, checks);
    const terms = { kind, ...checks.terms, requestHash };
    db.prepare("INSERT INTO actions (id, kind, campaign, requester, input, terms, request_hash, created, expires, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, kind, input.campaignId, actorOf(ctx), JSON.stringify(input), JSON.stringify(terms), requestHash, now(), expires, approvable ? "previewed" : "blocked");
    audit(actorOf(ctx), id, approvable ? "previewed" : "preview_blocked", { kind, input, blocked: checks.blocked });
    return { actionId: id, kind, approvable, approvalPath: approvable ? approvalPath(id) : null, expiresAt: new Date(expires).toISOString(),
      blocked: checks.blocked, terms, ...(checks.members ? { members: checks.members } : {}), ...(input.batchIssue ? { excluded } : {}) };
  }

  async function execute(actionId, ctx) {
    if (!writesEnabled()) refuse("WRITES_DISABLED", "Coupon writes are disabled (COUPON_WRITES is not on); nothing was consumed or sent");
    // One use: the operator approval is consumed before any read or write, so a parallel or repeated call gets CONFLICT.
    const a = tx(() => {
      const row = db.prepare("SELECT * FROM actions WHERE id = ?").get(String(actionId));
      if (!row) refuse("NOT_FOUND", "unknown action");
      needScope(scopeKind(row.kind, JSON.parse(row.input)), ctx);
      if (row.requester !== actorOf(ctx)) refuse("ACCESS_DENIED", "this action was previewed by another requester");
      if (row.consumed) refuse("CONFLICT", "approval already used");
      if (row.state !== "approved" || !row.approver) refuse("NOT_APPROVED", "no operator approval: the operator must approve this action on the approval page");
      if (row.approval_expires <= now()) refuse("EXPIRED", "approval expired; preview again");
      if (!row.approval_credential) refuse("NOT_APPROVED", "this approval has no passkey record (made before STEP 07-G); preview and approve again");
      if (!credentialIsActive(db, row.approval_credential)) refuse("NOT_APPROVED", "the approving passkey was revoked; preview and approve again");
      if (row.kind === "create" || row.kind === "status") {
        const terms = JSON.parse(row.terms);
        const downloadWrite = row.kind === "create" ? isDownloadMemberCoupon(terms.request)
          : terms.coupon?.download && JSON.parse(row.input).status === "restart";
        if (downloadWrite && downloadWritesEnabled() !== true) {
          refuse("WRITES_DISABLED", "D/M writes are disabled (COUPON_DOWNLOAD_WRITES is not on); nothing was consumed or sent");
        }
        if (row.kind === "create" && legacyManualApprovalFields(terms.request).length) {
          refuse("CONFLICT", "Legacy create conditions changed; preview and obtain a new approval");
        }
      }
      db.prepare("UPDATE actions SET consumed = 1, state = 'executing' WHERE id = ?").run(row.id);
      audit(actorOf(ctx), row.id, "consumed", { approver: row.approver });
      return row;
    });
    const blockedState = reasons => {
      db.prepare("UPDATE actions SET state = 'blocked' WHERE id = ?").run(a.id);
      audit(actorOf(ctx), a.id, "execute_blocked", { reasons });
      refuse("CONFLICT", `not executed: ${reasons.join("; ")}`);
    };
    const input = JSON.parse(a.input);
    if (input.campaignId !== a.campaign) blockedState(["campaign changed after approval"]);
    const checks = await checksFor[a.kind](input);
    const changed = requestHashOf(a.kind, input, checks) !== a.request_hash;
    if (checks.blocked.length || changed) blockedState([...checks.blocked, ...(changed ? ["conditions or request changed after approval"] : [])]);
    if (a.kind === "release") {
      if (!a.evidence) blockedState(["release approval has no recorded admin evidence"]);
      // Recovery concurrency (STEP 07-G): a verify, a second release or another process that changed a record after the
      // checks above wins; this release then changes nothing and is blocked.
      let raced = null;
      try {
        tx(() => {
          for (const key of checks.releasable) {
            const was = checks.snapshot[key];
            const changed = db.prepare("UPDATE items SET key = ?, status = 'released', updated = ? WHERE key = ? AND action_id = ? AND status = ? AND updated = ? AND result IS ?")
              .run(`released:${randomUUID()}:${key}`, now(), key, input.actionId, was.status, was.updated, was.result ?? null).changes;
            if (changed !== 1) { raced = key; throw new FlowError("CONFLICT", "raced"); }
          }
          audit(actorOf(ctx), a.id, "released", { keys: checks.releasable, of: input.actionId, approver: a.approver, evidence: JSON.parse(a.evidence) });
          db.prepare("UPDATE actions SET state = 'done' WHERE id = ?").run(a.id);
        });
      } catch (e) {
        if (!raced) throw e;
        blockedState([`${raced}: the record changed after the release checks (verify or another release); nothing released`]);
      }
      return { actionId: a.id, kind: "release", approver: a.approver, outcome: "VERIFIED", released: checks.releasable };
    }
    const items = itemsFor(a.kind, input, checks);
    if (a.kind === "create") {
      // Before-list of every coupon: the created coupon must be new in the after-list. No complete list, no create.
      const before = await adapter.listCoupons();
      if (!before.complete) blockedState(["coupon list before create is incomplete; nothing sent"]);
      items[0].target.before = before.rows.map(c => String(c.coupon_no));
    }
    for (const it of items) it.target.reservedAt = now();
    let duplicate = null;
    try {
      tx(() => {
        // The checks above awaited Cafe24 reads, so another approved create may have reserved a compatible request (e.g. one
        // omitting available_amount_type, another with I: different keys, so UNIQUE alone cannot stop it). Same rule, under
        // the write lock, right before INSERT.
        if (a.kind === "create") {
          const holds = sameCreateRecords(db, items[0].body.request);
          if (holds.length) {
            duplicate = `the same create request was reserved by another action after the checks (${holds.map(r => r.status).join(", ")}); nothing sent`;
            throw new FlowError("CONFLICT", duplicate);
          }
        }
        const insert = db.prepare("INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?)");
        items.forEach((it, seq) => insert.run(it.key, a.id, seq, JSON.stringify(it.target), it.method, it.path, JSON.stringify(it.body), payloadHash(it.method, it.path, it.body), now()));
        audit(actorOf(ctx), a.id, "reserved", { keys: items.map(i => i.key) });
      });
    } catch (e) {
      if (duplicate) blockedState([duplicate]);
      if (!/UNIQUE|constraint/i.test(String(e?.message))) throw e;
      blockedState(["a server record already exists for this target"]);
    }
    if (a.kind === "issue" && input.nativeBulk) return executeNativeBulk(a, input, checks, items, ctx);
    let stop = false;
    for (const it of items) {
      if (stop) { setItem(it.key, a.id, ["reserved"], "not_sent", { reason: stop === true ? "stopped after an earlier uncertain or failed write" : stop }); continue; }
      if (a.kind === "issue" && input.batchIssue) {
        const reason = await preDispatchProblem(it.target, checks);
        if (reason) {
          setItem(it.key, a.id, ["reserved"], "not_sent", { reason });
          audit(actorOf(ctx), a.id, "dispatch_refused", { key: it.key, reason });
          stop = reason;
          continue;
        }
      }
      // Right before each call: the approval must still be within its expiry and its passkey still enrolled.
      const unusable = approvalUsable(db, a.id, now());
      if (unusable) {
        stop = unusable;
        setItem(it.key, a.id, ["reserved"], "not_sent", { reason: unusable });
        audit(actorOf(ctx), a.id, "dispatch_refused", { key: it.key, reason: unusable });
        continue;
      }
      // The member's own send time: the lower bound for attributing a whole-ledger row to this POST.
      if (a.kind === "issue" && input.batchIssue) audit(actorOf(ctx), a.id, "dispatch_started", { key: it.key });
      const sending = adapter.dispatch({ key: it.key, method: it.method, path: it.path, body: it.body });
      const outcome = a.kind === "issue" && input.batchIssue ? await sending.catch(() => ({
        outcome: "uncertain", httpStatus: null, error: "dispatch response unavailable; verify and never resend"
      })) : await sending;
      // submitted: Cafe24 answered 2xx. rejected: a definite error answer, still kept as a hold. Anything else is uncertain.
      const status = outcome.outcome === "submitted" ? "submitted" : outcome.outcome === "rejected" ? "failed" : "uncertain";
      const saved = setItem(it.key, a.id, ["reserved", "dispatching"], status, outcome);
      audit(actorOf(ctx), a.id, `dispatch_${status}`, { key: it.key, httpStatus: outcome.httpStatus ?? null });
      if (status !== "submitted") stop = true;
      else if (a.kind === "issue" && input.batchIssue) {
        if (!saved || !await verifyBatchIssue(it, a.id, outcome, ctx)) stop = "stopped after an unverified issue";
      }
    }
    db.prepare("UPDATE actions SET state = 'done' WHERE id = ?").run(a.id);
    return a.kind === "issue" && input.batchIssue ? report(a.id) : verify(a.id, ctx);
  }

  // Batch pre-dispatch re-check of one member, right before its POST: coupon conditions, member, member ledger, whole ledger.
  async function preDispatchProblem(target, checks) {
    await adapter.paceIssueBatch?.();
    const coupon = await adapter.readCoupon(target.couponNo).catch(() => null);
    if (!coupon || conditionHash(coupon) !== checks.conditionHash ||
        !isDeepStrictEqual(couponTermsOf(coupon), checks.terms.coupon) || issuanceStateOf(coupon, now()).issuanceState !== "ACTIVE") {
      return "pre-dispatch coupon conditions changed or are unverified";
    }
    await adapter.paceIssueBatch?.();
    const member = await adapter.readMember(target.memberId).catch(() => ({ status: "UNVERIFIED" }));
    const problem = issueMemberProblem(member, target.memberId, coupon.issue_member_group_no, true);
    if (problem) return problem;
    await adapter.paceIssueBatch?.();
    const ledger = await adapter.readIssues(target.couponNo, target.memberId).catch(() => null);
    if (!ledger?.complete || !Array.isArray(ledger.rows) || ledger.rows.length) return "pre-dispatch ledger was not confirmed empty";
    const full = await readFullLedger(target.couponNo);
    if (full.reason) return `pre-dispatch whole coupon ledger: ${full.reason}`;
    if (full.rows.some(r => r.member_id === target.memberId)) return "pre-dispatch whole coupon ledger already has an issue for this member";
    return null;
  }

  // STEP 8-B: last check right before the one POST. A fresh whole-ledger read, plus every issue item another server action
  // of this coupon holds in flight or unresolved (reserved, dispatching, submitted, uncertain: perhaps not in the ledger
  // yet), plus this batch must fit the verify cap. Each action reserves its items before this check, so of two parallel
  // actions the later check always counts the earlier one (both may refuse; never both send past the cap).
  async function bulkCapProblem(actionId, input) {
    const full = await readFullLedger(input.couponNo);
    if (full.reason) return `final pre-dispatch whole coupon ledger: ${full.reason}`;
    const pending = db.prepare("SELECT COUNT(*) AS n FROM items WHERE key LIKE ? AND action_id != ? AND status IN ('reserved', 'dispatching', 'submitted', 'uncertain')")
      .get(`issue:${input.couponNo}:%`, actionId).n;
    const total = full.rows.length + pending + input.memberIds.length;
    return total > LEDGER_SCAN_MAX ? `native bulk would take the coupon ledger to ${total} issues (${full.rows.length} issued, ${pending} pending on this server, ${input.memberIds.length} in this POST), past the ${LEDGER_SCAN_MAX}-issue verify cap` : null;
  }

  // Native Bulk (STEP 4-E): every member passes the batch pre-dispatch re-check, then ONE POST carries the approved array.
  // No retry: a refusal, error or lost answer leaves every member held. Success is judged only by verifyNativeBulk.
  async function executeNativeBulk(a, input, checks, items, ctx) {
    const keys = items.map(it => it.key);
    let reason = null;
    for (const it of items) if ((reason = await preDispatchProblem(it.target, checks))) break;
    reason ||= await bulkCapProblem(a.id, input);
    reason ||= approvalUsable(db, a.id, now());
    if (reason) {
      for (const it of items) setItem(it.key, a.id, ["reserved"], "not_sent", { reason });
      audit(actorOf(ctx), a.id, "dispatch_refused", { keys, reason });
    } else {
      const lead = items[0];
      const sentAt = now();
      audit(actorOf(ctx), a.id, "dispatch_started", { key: lead.key, keys, nativeBulk: true });
      const outcome = await adapter.dispatch({ key: lead.key, method: lead.method, path: lead.path, body: lead.body }).catch(() => ({
        outcome: "uncertain", httpStatus: null, error: "dispatch response unavailable; verify and never resend" }));
      const status = outcome.outcome === "submitted" ? "submitted" : outcome.outcome === "rejected" ? "failed" : "uncertain";
      const result = { ...outcome, nativeBulk: { lead: lead.key, memberIds: [...input.memberIds], sentAt, answeredAt: now() } };
      // Saved under the write lock against the CURRENT record: issue numbers a parallel verify stored while the POST was
      // under way are kept, and a record another writer already moved keeps its status and gains the answer.
      tx(() => {
        for (const it of items) {
          const cur = db.prepare("SELECT status, result FROM items WHERE key = ? AND action_id = ?").get(it.key, a.id);
          if (!cur) continue;
          const latest = JSON.parse(cur.result ?? "null") ?? {};
          const seen = latest.verification?.seenIssueNos;
          const merged = { ...latest, ...result, ...(seen?.length ? { verification: { ...latest.verification, seenIssueNos: seen } } : {}) };
          if (["reserved", "dispatching"].includes(cur.status)) setItem(it.key, a.id, [cur.status], status, merged);
          else db.prepare("UPDATE items SET result = ? WHERE key = ? AND action_id = ? AND status = ?").run(JSON.stringify(merged), it.key, a.id, cur.status);
        }
      });
      audit(actorOf(ctx), a.id, `dispatch_${status}`, { key: lead.key, keys, httpStatus: outcome.httpStatus ?? null, count: outcome.count ?? null });
    }
    db.prepare("UPDATE actions SET state = 'done' WHERE id = ?").run(a.id);
    if (!reason) await verifyNativeBulk(a, ctx);
    return report(a.id);
  }

  // Read-only. A member is VERIFIED only when Cafe24 answered 2xx with a count of exactly every member AND the member ledger
  // and the whole coupon ledger each show exactly one issue, the same issue_no, issued strictly inside this POST's window.
  // A row not yet visible stays SUBMITTED_UNVERIFIED; an issue seen without a confirming count is kept as mismatch with its
  // issue number (a hold the release check refuses while the ledger shows it). Member coupons are recorded as evidence only.
  async function verifyNativeBulk(a, ctx) {
    const terms = JSON.parse(a.terms);
    const couponNo = String(terms.couponNo);
    const open = db.prepare("SELECT * FROM items WHERE action_id = ? ORDER BY seq").all(a.id)
      .filter(row => ["submitted", "uncertain", "dispatching", "mismatch"].includes(row.status));
    if (!open.length) return;
    const full = await readFullLedger(couponNo);
    // STEP 6 same-second rule. Cafe24 stamps issue times in whole seconds, so an issue stamped with the second the POST
    // started in may still be this POST's. It is accepted only as ONE batch: every approved member has exactly one row in
    // the whole ledger, the issue numbers are distinct, and all rows carry that same second. The member check before the
    // POST found no issue for any member, and with allow_duplication F an issue made by anyone else in that gap would
    // have stopped Cafe24 from issuing that member, so the count of exactly n (checked per member below) rules it out.
    const batchRows = full.rows ? terms.memberIds.map(m => full.rows.filter(r => r.member_id === m)) : [];
    const batchSeconds = new Set(batchRows.map(rows => rows.length === 1 ? Date.parse(rows[0].issued_date ?? "") : NaN));
    const sameSecondBatch = batchRows.length === terms.memberIds.length && batchRows.every(rows => rows.length === 1) &&
      new Set(batchRows.map(rows => String(rows[0].issue_no))).size === terms.memberIds.length &&
      batchSeconds.size === 1 && [...batchSeconds].every(t => Number.isFinite(t) && t % 1000 === 0);
    for (const row of open) {
      const target = JSON.parse(row.target);
      const result = JSON.parse(row.result ?? "null");
      const window = result?.nativeBulk;
      const countOk = result?.outcome === "submitted" && result.httpStatus >= 200 && result.httpStatus < 300 &&
        bulkIssueCount(result.count, couponNo, terms.memberIds.length);
      await adapter.paceIssueBatch?.();
      const ledger = await adapter.readIssues(couponNo, target.memberId).catch(() => null);
      const held = adapter.readMemberCoupons ? await adapter.readMemberCoupons(target.memberId).catch(() => null) : null;
      const readable = ledger?.complete === true && Array.isArray(ledger.rows) && ledger.rows.every(r => r.member_id === target.memberId);
      const own = readable ? ledger.rows : [];
      const fullOwn = full.rows ? full.rows.filter(r => r.member_id === target.memberId) : [];
      const evidence = { httpStatus: result?.httpStatus ?? null, count: result?.count ?? null, countConfirmed: countOk,
        memberLedger: readable ? own.map(r => ({ issueNo: String(r.issue_no ?? ""), issuedDate: r.issued_date ?? null })) : "UNREADABLE",
        fullLedger: full.reason ?? { issuedCount: full.issuedCount, issueNos: fullOwn.map(r => r.issue_no) },
        memberCoupons: !held ? "NOT_READ" : held.complete ? held.rows.filter(c => String(c.coupon_no) === couponNo).map(c => String(c.issue_no ?? "")) : "INCOMPLETE" };
      // Every issue number any read has shown for this member is kept across verifies: later lag never erases evidence.
      evidence.seenIssueNos = [...new Set([...(result?.verification?.seenIssueNos ?? []), ...own.map(r => String(r.issue_no ?? "")),
        ...fullOwn.map(r => String(r.issue_no)), ...(Array.isArray(evidence.memberCoupons) ? evidence.memberCoupons : [])].filter(Boolean))];
      let next = null;
      if (own.length > 1 || fullOwn.length > 1) [next, evidence.reason] = ["mismatch", "more than one issue for this member"];
      else if (!readable || full.reason) evidence.reason = "ledger read incomplete; stays unverified";
      else if (own.length === 1 && fullOwn.length === 1) {
        const issue = own[0];
        const issuedAt = Date.parse(issue.issued_date ?? "");
        Object.assign(evidence, { issueNo: String(issue.issue_no ?? ""), issuedDate: issue.issued_date ?? null });
        const same = String(issue.issue_no) === fullOwn[0].issue_no && /^\d{1,40}$/.test(String(issue.issue_no)) &&
          (issue.coupon_no == null || issue.coupon_no === "" || String(issue.coupon_no) === couponNo);
        // Strictly inside: the whole stamped second lies in the window. Same second as the POST start: the second
        // [issuedAt, issuedAt + 1000) overlaps the window and the batch rule above holds. Earlier seconds and anything
        // stamped after the answer stay outside.
        const sent = window?.sentAt;
        const strictly = Number.isFinite(sent) && issuedAt >= Math.ceil(sent / 1000) * 1000 && issuedAt <= window.answeredAt;
        const sameSecond = Number.isFinite(sent) && sameSecondBatch && batchSeconds.has(issuedAt) && issuedAt === Math.floor(sent / 1000) * 1000 &&
          issuedAt <= window.answeredAt && row.status !== "uncertain";
        const inWindow = strictly || sameSecond;
        if (sameSecond && !strictly) evidence.windowRule = "same-second batch";
        if (!same) [next, evidence.reason] = ["mismatch", "member ledger and whole coupon ledger disagree"];
        else if (!inWindow) evidence.reason = "issue time not strictly inside this POST's window; stays unverified";
        else if (!countOk) [next, evidence.reason] = ["mismatch", "issued, but the Cafe24 answer does not confirm every member (partial or unknown)"];
        else next = "verified";
      } else evidence.reason = own.length || fullOwn.length ? "issue visible in only one ledger; stays unverified" : "ledger not yet reflected (SUBMITTED_UNVERIFIED)";
      // Merged under the write lock with the CURRENT record: a parallel verify's issue numbers are never dropped. If another
      // writer changed the record since this read, its decision stands and only the issue numbers seen here are added.
      const changed = tx(() => {
        const cur = db.prepare("SELECT status, result, updated FROM items WHERE key = ? AND action_id = ?").get(row.key, a.id);
        if (!cur) return 0;
        const latest = JSON.parse(cur.result ?? "null") ?? {};
        evidence.seenIssueNos = [...new Set([...(latest.verification?.seenIssueNos ?? []), ...evidence.seenIssueNos])];
        const update = (sql, ...args) => db.prepare(sql).run(...args, row.key, a.id, cur.updated).changes;
        if (cur.status !== row.status || cur.updated !== row.updated) {
          update("UPDATE items SET result = ? WHERE key = ? AND action_id = ? AND updated = ?",
            JSON.stringify({ ...latest, verification: { ...latest.verification, seenIssueNos: evidence.seenIssueNos } }));
          return 0;
        }
        const kept = { ...latest, verification: evidence };
        // mismatch is not undone here; an unresolved row keeps its status and "updated" (release age) when nothing is decided.
        return !next || next === row.status || row.status === "mismatch"
          ? update("UPDATE items SET result = ? WHERE key = ? AND action_id = ? AND updated = ?", JSON.stringify(kept))
          : update("UPDATE items SET status = ?, result = ?, updated = ? WHERE key = ? AND action_id = ? AND updated = ?", next, JSON.stringify(kept), now());
      });
      audit(actorOf(ctx), a.id, "verify", { key: row.key, result: changed ? (row.status === "mismatch" ? "mismatch" : next ?? "unchanged") : "stale", evidence });
    }
  }

  async function verifyBatchIssue(item, actionId, outcome, ctx) {
    let checked, ledger;
    let attempts = 0;
    for (const delay of [0, ...ISSUE_READ_DELAYS_MS]) {
      if (delay) await waitForIssueRead(delay);
      await adapter.paceIssueBatch?.();
      attempts++;
      ledger = await adapter.readIssues(item.target.couponNo, item.target.memberId).catch(() => null);
      const readable = ledger?.complete && Array.isArray(ledger.rows);
      checked = verifyIssue(readable ? ledger : null, item.target, { status: "submitted" }, outcome);
      if (!readable || ledger.rows.length) break;
    }
    checked = await reconcileEmptyIssueLedger(ledger, checked, item.target, actionId, item.key, outcome);
    const status = checked.next ?? "uncertain";
    const evidence = { ...checked.evidence, attempts };
    const saved = setItem(item.key, actionId, ["submitted"], status, { ...outcome, verification: evidence });
    audit(actorOf(ctx), actionId, "verify", { key: item.key, result: saved ? status : "stale", evidence });
    return saved && status === "verified";
  }

  // The whole coupon ledger: complete pages, a stable issued_count equal to the row count, valid unique identities.
  // Anything else returns a reason. ponytail: 299-row cap (three 100-row pages); page further if coupons grow past it.
  const LEDGER_SCAN_MAX = 299;
  async function readFullLedger(couponNo) {
    if (!adapter.readAllIssues) return { reason: "whole coupon issue ledger is not readable" };
    const readIssuedCount = async () => {
      await adapter.paceIssueBatch?.();
      const coupon = await adapter.readCoupon(couponNo);
      const count = coupon?.issued_count;
      return String(coupon?.coupon_no) === String(couponNo) &&
        (typeof count === "string" || Number.isSafeInteger(count)) && /^\d{1,15}$/.test(String(count)) ? Number(count) : null;
    };
    try {
      const before = await readIssuedCount();
      if (before === null || before > LEDGER_SCAN_MAX) return { reason: "coupon issued_count unavailable or beyond scan budget" };
      const full = await adapter.readAllIssues(couponNo);
      if (!full?.complete || !Array.isArray(full.rows) || full.rows.length !== before || before !== await readIssuedCount()) {
        return { reason: "coupon issue pages incomplete or issued_count not reconciled" };
      }
      const seen = new Set();
      for (const row of full.rows) {
        if (String(row?.coupon_no ?? "") !== String(couponNo) || typeof row.member_id !== "string" ||
            !MEMBER_ID.test(row.member_id) || typeof row.issue_no !== "string" || !/^\d{1,40}$/.test(row.issue_no) ||
            seen.has(row.issue_no)) return { reason: "coupon issue ledger has invalid or duplicate identities" };
        seen.add(row.issue_no);
      }
      return { rows: full.rows, issuedCount: before };
    } catch {
      return { reason: "coupon issue ledger read failed" };
    }
  }

  // A filtered empty result is not proof of absence. The full ledger is positive evidence only.
  async function reconcileEmptyIssueLedger(filtered, checked, target, actionId, key, result) {
    if (!filtered?.complete || !Array.isArray(filtered.rows) || filtered.rows.length || !adapter.readAllIssues ||
        result?.outcome !== "submitted" || !(result.httpStatus >= 200 && result.httpStatus < 300) ||
        !singleIssueCount(result.count, target.couponNo)) return checked;
    const dispatch = db.prepare(`SELECT seq, time FROM audit WHERE action_id = ? AND event = 'dispatch_submitted'
      AND json_extract(detail, '$.key') = ? ORDER BY seq LIMIT 1`).get(actionId, key);
    // The last audit row before the accepted POST: this member's dispatch_started. Older actions have no such row, so
    // the previous event (reservation or the prior member's verify) stands in; it is earlier, never later, than the send.
    const started = dispatch && db.prepare("SELECT time FROM audit WHERE action_id = ? AND seq < ? ORDER BY seq DESC LIMIT 1")
      .get(actionId, dispatch.seq);
    const reservedAt = target.reservedAt;
    if (!Number.isFinite(reservedAt) || !started || started.time < reservedAt || dispatch.time < started.time) return checked;

    const unresolved = reason => ({ ...checked, evidence: { ...checked.evidence, fullLedger: reason } });
    const full = await readFullLedger(target.couponNo);
    if (full.reason) return unresolved(full.reason);
    const own = full.rows.filter(row => row.member_id === target.memberId);
    if (own.length !== 1) return unresolved("coupon ledger does not contain exactly one issue for the member");
    const issuedAt = Date.parse(own[0].issued_date ?? "");
    // Cafe24 rounds issue times down to seconds. A row in the send's own second could predate the send (an external issue
    // just before it), and a row before it or after the accepted answer cannot be this POST: none of these verifies.
    if (!(issuedAt >= Math.ceil(started.time / 1000) * 1000 && issuedAt <= dispatch.time)) {
      return unresolved("issue time does not fall strictly inside this member's dispatch window");
    }
    const verified = verifyIssue({ complete: true, rows: own }, target, { status: "submitted" }, result);
    return verified.next === "verified" ? { ...verified, evidence: { ...verified.evidence, source: "full_coupon_ledger",
      issuedCount: full.issuedCount, dispatchStartedAt: new Date(started.time).toISOString() } } : checked;
  }

  // Every item update names the action and the state it expects (STEP 07-G): a stale verify or release can never change
  // a record that was released and reused by a newer request, or that another process already moved on.
  function setItem(key, actionId, from, status, result) {
    return db.prepare(`UPDATE items SET status = ?, result = ?, updated = ? WHERE key = ? AND action_id = ? AND status IN (${from.map(() => "?").join(", ")})`)
      .run(status, JSON.stringify(result ?? null), now(), key, actionId, ...from).changes;
  }

  // Only a coupon new since the before-list counts. Applicable fields must match, and
  // omitted conditions in a historical approval stay unresolved even when every other field matches.
  async function verifyCreate(row, target, result) {
    const request = JSON.parse(row.body).request;
    const list = await adapter.listCoupons();
    if (!list.complete) return { next: null, evidence: { reason: "coupon list incomplete" } };
    const before = new Set(target.before ?? []);
    const named = list.rows.filter(c => !before.has(String(c.coupon_no)) && c.coupon_name === request.coupon_name);
    const judge = (coupon, basis) => {
      const { missing, diff } = verifyFields(coupon, request);
      const unresolved = legacyManualApprovalFields(request).map(field => ({
        field, approved: request[field], observed: coupon[field] ?? null, present: Object.hasOwn(coupon, field)
      }));
      // With multiple grades, GET can report only the smallest number in the scalar field.
      const grades = coupon.issue_member_group_no_list;
      if (isDownloadMemberCoupon(request) && grades != null &&
          (!Array.isArray(grades) || (grades.length > 0 &&
            (grades.length !== 1 || String(grades[0]) !== String(request.issue_member_group_no))))) {
        diff.push({ field: "issue_member_group_no_list", before: coupon.issue_member_group_no_list,
          after: request.issue_member_group_no === undefined ? [] : [request.issue_member_group_no] });
      }
      const evidence = { couponNo: String(coupon.coupon_no), basis, diff, missingFields: missing,
        ...(unresolved.length ? { unresolvedApprovalConditions: unresolved } : {}) };
      const next = diff.length || (unresolved.length && row.status === "mismatch") ||
        unresolved.some(field => field.field === "issue_limit" && field.approved === "T" && field.observed === "F") ?
        "mismatch" : (missing.length || unresolved.length ? "uncertain" : "verified");
      return { next, evidence };
    };
    const returned = result?.couponNo ? String(result.couponNo) : null;
    if (returned) {
      const found = list.rows.find(c => String(c.coupon_no) === returned);
      if (!found) return { next: row.status === "submitted" ? "mismatch" : null, evidence: { reason: "returned coupon_no not in the coupon list", couponNo: returned } };
      if (before.has(returned)) return { next: "mismatch", evidence: { reason: "returned coupon_no existed before the create", couponNo: returned } };
      return judge(found, "returned coupon_no");
    }
    if (named.length === 1) return judge(named[0], "the only new coupon with this name");
    if (named.length > 1) return { next: "uncertain", evidence: { reason: "several new coupons with this name; ambiguous", couponNos: named.map(c => String(c.coupon_no)) } };
    return { next: row.status === "submitted" ? "mismatch" : null, evidence: { reason: "no new coupon with this name" } };
  }

  // Re-reads Cafe24 for submitted, uncertain and mismatched items. Never sends anything.
  async function verify(actionId, ctx) {
    const a = db.prepare("SELECT * FROM actions WHERE id = ?").get(String(actionId));
    if (!a) refuse("NOT_FOUND", "unknown action");
    if (a.kind === "release") refuse("VALIDATION_FAILED", "a release has nothing to verify");
    needScope(a.kind, ctx);
    const rows = db.prepare("SELECT * FROM items WHERE action_id = ? ORDER BY seq").all(a.id);
    const batchIssue = a.kind === "issue" && JSON.parse(a.terms).batchIssue === true;
    const nativeBulk = a.kind === "issue" && JSON.parse(a.terms).nativeBulk === true;
    for (const row of rows) {
      if (batchIssue && row.status === "reserved") {
        const unusable = approvalUsable(db, a.id, now());
        if (unusable && setItem(row.key, a.id, ["reserved"], "not_sent", { reason: unusable })) {
          audit(actorOf(ctx), a.id, "dispatch_refused", { key: row.key, reason: unusable });
        }
        continue;
      }
      if (nativeBulk) continue;
      const legacyCreate = a.kind === "create" && legacyManualApprovalFields(JSON.parse(row.body).request).length > 0;
      if (!["submitted", "uncertain", "dispatching", "mismatch"].includes(row.status) &&
          !(legacyCreate && row.status === "verified")) continue;
      const target = JSON.parse(row.target);
      const result = JSON.parse(row.result ?? "null");
      let next = null, evidence = null;
      try {
        if (a.kind === "issue") {
          if (batchIssue) await adapter.paceIssueBatch?.();
          const ledger = await adapter.readIssues(target.couponNo, target.memberId);
          const checked = verifyIssue(ledger, target, row, result);
          ({ next, evidence } = batchIssue ? await reconcileEmptyIssueLedger(ledger, checked, target, a.id, row.key, result) : checked);
        } else if (a.kind === "status") {
          const coupon = await adapter.readCoupon(target.couponNo);
          const state = coupon && String(coupon.coupon_no ?? "") === String(target.couponNo) ? issuanceStateOf(coupon, now()).issuanceState : null;
          const want = target.status === "pause" ? "STOPPED" : "ACTIVE";
          if (state === want) { next = "verified"; evidence = { issuanceState: state }; }
          else if (row.status === "submitted" && state && state !== "UNVERIFIED") { next = "mismatch"; evidence = { issuanceState: state }; }
        } else {
          ({ next, evidence } = await verifyCreate(row, target, result));
        }
      } catch (error) {
        evidence = { reason: `verification read failed: ${String(error?.message || error).slice(0, 120)}` };
      }
      if (legacyCreate && row.status === "verified" && !next) {
        next = "uncertain";
        evidence = { ...evidence, couponNo: result?.couponNo ?? result?.verification?.couponNo ?? null };
      }
      const priorMismatch = legacyCreate && row.status === "mismatch" ? result?.priorMismatch ?? result?.verification : null;
      const verifiedResult = { ...result, ...(priorMismatch ? { priorMismatch } : {}), verification: evidence };
      // Same state again: refresh the evidence only, keeping "updated" as the time of the last state change (release age).
      let changed = 1;
      if (next === row.status || (batchIssue && !next)) {
        changed = db.prepare("UPDATE items SET result = ? WHERE key = ? AND action_id = ? AND status = ? AND updated = ?")
          .run(JSON.stringify(verifiedResult), row.key, a.id, row.status, row.updated).changes;
      } else if (next) {
        changed = tx(() => {
          const n = db.prepare("UPDATE items SET status = ?, result = ?, updated = ? WHERE key = ? AND action_id = ? AND status = ? AND updated = ?")
            .run(next, JSON.stringify(verifiedResult), now(), row.key, a.id, row.status, row.updated).changes;
          // A verified status change frees the coupon for the next status action; the record stays under another key.
          if (n && next === "verified" && a.kind === "status") db.prepare("UPDATE items SET key = ? WHERE key = ? AND action_id = ?").run(`status-done:${a.id}`, row.key, a.id);
          return n;
        });
      }
      audit(actorOf(ctx), a.id, "verify", { key: row.key, result: changed ? next ?? "unchanged" : "stale (record changed meanwhile; nothing written)", evidence });
    }
    if (nativeBulk) await verifyNativeBulk(a, ctx);
    return report(a.id);
  }

  function report(actionId) {
    const a = db.prepare("SELECT id, kind, campaign, state, approver FROM actions WHERE id = ?").get(actionId);
    const items = db.prepare("SELECT target, status, result FROM items WHERE action_id = ? ORDER BY seq").all(actionId)
      .map(r => ({ target: JSON.parse(r.target), status: r.status, result: JSON.parse(r.result ?? "null") }));
    for (const i of items) delete i.target.before;
    const count = s => items.filter(i => i.status === s).length;
    const counts = { verified: count("verified"), failed: count("failed"), uncertain: count("uncertain") + count("dispatching"),
      mismatch: count("mismatch"), ...(count("reserved") ? { pending: count("reserved") } : {}), notSent: count("not_sent"), submittedUnverified: count("submitted") };
    const outcome = items.length && counts.verified === items.length ? "VERIFIED"
      : counts.uncertain || counts.mismatch || counts.submittedUnverified || counts.pending ? "UNVERIFIED"
      : counts.verified ? "PARTIAL" : "FAILED";
    return { actionId: a.id, kind: a.kind, campaignId: a.campaign, approver: a.approver, state: a.state, outcome, counts, items };
  }

  return {
    preview, execute, verify, db,
    testCouponNos: () => testCouponNos(db),
    auditLog: actionId => db.prepare("SELECT time, actor, event, detail FROM audit WHERE action_id = ? ORDER BY seq").all(String(actionId))
      .map(r => ({ ...r, detail: JSON.parse(r.detail) })),
    close: () => { if (db.isOpen) db.close(); }
  };
}
