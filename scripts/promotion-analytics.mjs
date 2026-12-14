// PROMOTION ANALYTICS STEP 2: campaign ledger, fixed audience ledger and snapshot store.
//
// A store of its own (work/promotion-analytics/promotion-analytics.sqlite, 0600), separate from the COUPON DIRECTOR
// write store, which is only ever opened read-only here. Nothing in this module calls Cafe24 or writes to the coupon
// store: callers pass the Cafe24 issue ledger and order rows they read.
//
// Rules:
// - A campaign is attributed to coupon issues only through an approved COUPON DIRECTOR action whose campaign is this
//   campaign (never through a coupon name).
// - Only items the coupon store recorded as "verified" become issued audience rows. Failed, unverified, uncertain and
//   unsent items are never counted as issued.
// - Every issue row of the coupon ledger is fixed once with its classification (CUSTOMER / TEST / EXCLUDED) and reason.
//   The test member list is copied into the row at import, so a later change of COUPON_TEST_RELEASE_MEMBERS never
//   changes past results. Re-importing the same (coupon, issue) is a no-op; a different answer is reported, not applied.
// - Member IDs are kept (they key the Cafe24 order reads); no name, contact or address is stored. A pseudonymous key
//   needs a stable secret (CRM_PSEUDONYM_KEY is not set in production), so it is left for later.
// - Unknown values stay null with an UNVERIFIED reason; nothing unknown is counted as 0.
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

export const SCHEMA_VERSION = 1;
export const CAMPAIGN_TYPES = ["CRM_CONVERSION", "SIGNUP", "WINBACK", "VIP", "SEASONAL", "CLEARANCE", "OTHER"];
export const CAMPAIGN_STATUSES = ["DRAFT", "ACTIVE", "ENDED", "CANCELED"];
export const DEFAULT_WINDOWS = [0, 7, 14, 30, 60, 90];
const ID = /^[A-Za-z0-9_-]{3,64}$/;
const COUPON_NO = /^\d{1,30}$/;
const ISSUE_NO = /^\d{1,40}$/;
const MEMBER_ID = /^[A-Za-z0-9][A-Za-z0-9_.@-]{1,59}$/;
const DAY = 86_400_000;
const KST = 9 * 3_600_000;

export class AnalyticsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new AnalyticsError(code, message); };
const sha = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const iso = ms => new Date(ms).toISOString();
const isoTime = v => typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null;
const kstDay = ms => new Date(ms + KST).toISOString().slice(0, 10);

// Production path: WORK_DIR/promotion-analytics/promotion-analytics.sqlite, next to WORK_DIR/coupon-director (Render
// WORK_DIR=/var/data/samplas-dashboard/work on the persistent disk). Nothing at server start opens or creates it.
export const analyticsStorePath = workDir => join(workDir, "promotion-analytics", "promotion-analytics.sqlite");

// Opens an existing store only. A missing file is never created here, so a read path cannot initialise production by
// accident; initAnalyticsStore is the one explicit creation step. user_version is the schema version: a store written
// by a newer schema is refused (migrations are explicit, see docs/promotion-analytics.md).
export function openAnalyticsStore(path, { create = false } = {}) {
  if (!existsSync(path)) {
    if (!create) fail("NOT_FOUND", `promotion analytics store does not exist (${path}); initialise it explicitly`);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
    closeSync(openSync(path, "a", 0o600));
  }
  chmodSync(path, 0o600);
  const db = new DatabaseSync(path);
  const version = db.prepare("PRAGMA user_version").get().user_version;
  if (version > SCHEMA_VERSION) { db.close(); fail("CONFLICT", `store schema ${version} is newer than this code (${SCHEMA_VERSION})`); }
  // SQLite creates the -wal and -shm files with the database file's permissions (0600).
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS campaigns (
      campaign_id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL, doc TEXT NOT NULL, doc_hash TEXT NOT NULL,
      status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS campaign_coupons (
      campaign_id TEXT NOT NULL, coupon_no TEXT NOT NULL, terms_snapshot TEXT, PRIMARY KEY (campaign_id, coupon_no)
    );
    CREATE TABLE IF NOT EXISTS audience (
      coupon_no TEXT NOT NULL, issue_no TEXT NOT NULL, campaign_id TEXT NOT NULL, action_id TEXT, member_id TEXT NOT NULL,
      issued_at TEXT, expires_at TEXT, classification TEXT NOT NULL, test_issue INTEGER NOT NULL, exclusion_reason TEXT,
      source TEXT NOT NULL, verified_at TEXT, imported_at TEXT NOT NULL, import_basis TEXT NOT NULL,
      PRIMARY KEY (coupon_no, issue_no)
    );
    CREATE TABLE IF NOT EXISTS audience_changes (
      coupon_no TEXT NOT NULL, issue_no TEXT NOT NULL, changed_at TEXT NOT NULL, from_campaign_id TEXT NOT NULL,
      to_campaign_id TEXT NOT NULL, previous TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audience_imports (
      campaign_id TEXT NOT NULL, action_id TEXT NOT NULL, coupon_no TEXT NOT NULL, imported_at TEXT NOT NULL, result TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS baseline_members (
      campaign_id TEXT NOT NULL, member_id TEXT NOT NULL, calc_version TEXT NOT NULL, revision INTEGER NOT NULL,
      period_since TEXT NOT NULL, period_until TEXT NOT NULL, status TEXT NOT NULL, basis TEXT NOT NULL, collected_at TEXT NOT NULL,
      PRIMARY KEY (campaign_id, member_id, calc_version, revision)
    );
    CREATE TABLE IF NOT EXISTS snapshots (
      campaign_id TEXT NOT NULL, point TEXT NOT NULL, calc_version TEXT NOT NULL, revision INTEGER NOT NULL,
      as_of TEXT NOT NULL, collected_at TEXT NOT NULL, source TEXT NOT NULL, read_completeness TEXT NOT NULL, completeness TEXT NOT NULL,
      unverified TEXT NOT NULL, payload TEXT NOT NULL, payload_hash TEXT NOT NULL,
      PRIMARY KEY (campaign_id, point, calc_version, revision)
    );
  `);
  if (version === 0) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  return db;
}
export const initAnalyticsStore = path => openAnalyticsStore(path, { create: true });

// Strictly read-only connection (VERIFY): no file creation, chmod, PRAGMA or schema change. The store must exist with
// this schema version and every table. A read-only reader of a WAL database may still add SQLite's -wal/-shm side files.
export const STORE_TABLES = ["campaigns", "campaign_coupons", "audience", "audience_changes", "audience_imports", "baseline_members", "snapshots"];
export function openAnalyticsStoreReadOnly(path) {
  if (!existsSync(path)) fail("NOT_FOUND", `promotion analytics store does not exist (${path})`);
  const db = new DatabaseSync(path, { readOnly: true });
  const version = db.prepare("PRAGMA user_version").get().user_version;
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name));
  if (version !== SCHEMA_VERSION || STORE_TABLES.some(t => !tables.has(t))) {
    db.close();
    fail("CONFLICT", `store schema ${version} or its tables do not match this code (${SCHEMA_VERSION})`);
  }
  return db;
}

// Consistent copy of the whole store (campaigns, audience classifications, every snapshot revision) for backup; restore
// is opening the copy. The destination must not exist yet.
export function backupAnalyticsStore(db, destPath) {
  if (existsSync(destPath)) fail("CONFLICT", "backup destination already exists");
  mkdirSync(dirname(destPath), { recursive: true, mode: 0o700 });
  // A failed copy leaves no partial file; the store itself is only read.
  try { db.prepare("VACUUM INTO ?").run(destPath); } catch (e) { rmSync(destPath, { force: true }); throw e; }
  chmodSync(destPath, 0o600);
  return destPath;
}
// Joins an outer transaction when one is open, so a caller can make several steps one atomic unit.
export function tx(db, fn) {
  if (db.isTransaction) return fn();
  db.exec("BEGIN IMMEDIATE");
  try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; }
}

// ---- Campaign ledger -------------------------------------------------------------------------------------------
// coupons may be empty: a promotion without a coupon can be registered too.
export function normalizeCampaign(input) {
  const c = input ?? {};
  if (!ID.test(String(c.campaignId ?? ""))) fail("VALIDATION_FAILED", "campaignId must be 3-64 letters, digits, _ or -");
  if (typeof c.campaignName !== "string" || !c.campaignName.trim()) fail("VALIDATION_FAILED", "campaignName is required");
  if (!CAMPAIGN_TYPES.includes(c.campaignType)) fail("VALIDATION_FAILED", `campaignType must be one of ${CAMPAIGN_TYPES.join(", ")}`);
  if (typeof c.primaryKpi !== "string" || !c.primaryKpi.trim()) fail("VALIDATION_FAILED", "primaryKpi is required");
  const status = c.campaignStatus ?? "DRAFT";
  if (!CAMPAIGN_STATUSES.includes(status)) fail("VALIDATION_FAILED", `campaignStatus must be one of ${CAMPAIGN_STATUSES.join(", ")}`);
  const coupons = c.coupons ?? [];
  if (!Array.isArray(coupons) || coupons.some(k => !COUPON_NO.test(String(k?.couponNo ?? ""))) ||
      new Set(coupons.map(k => k.couponNo)).size !== coupons.length) fail("VALIDATION_FAILED", "coupons must be unique { couponNo, termsSnapshot } entries");
  const start = isoTime(c.campaignStartAt), end = c.campaignEndAt == null ? null : isoTime(c.campaignEndAt);
  if (!start || (c.campaignEndAt != null && (!end || end < start))) fail("VALIDATION_FAILED", "campaignStartAt (and campaignEndAt after it) must be ISO times");
  const windows = c.reportingWindows ?? DEFAULT_WINDOWS;
  if (!Array.isArray(windows) || !windows.length || windows.some(d => !Number.isInteger(d) || d < 0 || d > 366)) {
    fail("VALIDATION_FAILED", "reportingWindows must be whole days 0-366");
  }
  const b = c.baselinePeriod;
  if (b != null && !(/^\d{4}-\d{2}-\d{2}$/.test(b.since) && /^\d{4}-\d{2}-\d{2}$/.test(b.until) && b.since <= b.until)) {
    fail("VALIDATION_FAILED", "baselinePeriod needs since <= until (YYYY-MM-DD, KST)");
  }
  return {
    schemaVersion: SCHEMA_VERSION, campaignId: c.campaignId, campaignName: c.campaignName.trim(), campaignType: c.campaignType,
    objective: c.objective ?? null, primaryKpi: c.primaryKpi, secondaryKpis: [...(c.secondaryKpis ?? [])],
    targetDefinition: c.targetDefinition ?? null,
    coupons: coupons.map(k => ({ couponNo: String(k.couponNo), termsSnapshot: k.termsSnapshot ?? null })),
    campaignStartAt: start, campaignEndAt: end, baselinePeriod: b ?? null,
    reportingWindows: [...new Set(windows)].sort((x, y) => x - y), campaignStatus: status
  };
}

// Same document again: no-op. Another document under the same ID: refused (use updateCampaign).
export function registerCampaign(db, input, now = Date.now()) {
  const doc = normalizeCampaign(input);
  return tx(db, () => {
    const cur = db.prepare("SELECT doc_hash FROM campaigns WHERE campaign_id = ?").get(doc.campaignId);
    if (cur) {
      if (cur.doc_hash === sha(doc)) return { created: false, campaign: getCampaign(db, doc.campaignId) };
      fail("CONFLICT", `campaign ${doc.campaignId} already exists with other settings; use updateCampaign`);
    }
    db.prepare("INSERT INTO campaigns VALUES (?, ?, ?, ?, ?, ?, ?)").run(doc.campaignId, SCHEMA_VERSION, JSON.stringify(doc), sha(doc), doc.campaignStatus, iso(now), iso(now));
    for (const k of doc.coupons) db.prepare("INSERT INTO campaign_coupons VALUES (?, ?, ?)").run(doc.campaignId, k.couponNo, JSON.stringify(k.termsSnapshot));
    return { created: true, campaign: getCampaign(db, doc.campaignId) };
  });
}

// Full replacement against the updatedAt the caller read. A coupon that already has audience rows cannot be dropped.
export function updateCampaign(db, input, expectedUpdatedAt, now = Date.now()) {
  const doc = normalizeCampaign(input);
  return tx(db, () => {
    const cur = db.prepare("SELECT updated_at FROM campaigns WHERE campaign_id = ?").get(doc.campaignId);
    if (!cur) fail("NOT_FOUND", "unknown campaign");
    if (cur.updated_at !== expectedUpdatedAt) fail("CONFLICT", "campaign changed since it was read");
    const kept = new Set(doc.coupons.map(k => k.couponNo));
    const used = db.prepare("SELECT DISTINCT coupon_no FROM audience WHERE campaign_id = ?").all(doc.campaignId).map(r => r.coupon_no);
    if (used.some(no => !kept.has(no))) fail("CONFLICT", "a coupon with audience rows cannot be removed from the campaign");
    db.prepare("UPDATE campaigns SET doc = ?, doc_hash = ?, status = ?, updated_at = ? WHERE campaign_id = ?").run(JSON.stringify(doc), sha(doc), doc.campaignStatus, iso(now), doc.campaignId);
    db.prepare("DELETE FROM campaign_coupons WHERE campaign_id = ?").run(doc.campaignId);
    for (const k of doc.coupons) db.prepare("INSERT INTO campaign_coupons VALUES (?, ?, ?)").run(doc.campaignId, k.couponNo, JSON.stringify(k.termsSnapshot));
    return getCampaign(db, doc.campaignId);
  });
}

export function getCampaign(db, campaignId) {
  const row = db.prepare("SELECT * FROM campaigns WHERE campaign_id = ?").get(campaignId);
  return row ? { ...JSON.parse(row.doc), createdAt: row.created_at, updatedAt: row.updated_at } : null;
}

// ---- Fixed audience ledger -------------------------------------------------------------------------------------
// couponStorePath: the COUPON DIRECTOR write store, opened read-only.
// ledger: the complete Cafe24 issue ledger of the coupon ({ complete: true, rows: [{ issue_no, member_id, issued_date,
//   expiration_date }] }), read by the caller. testMemberIds: the test member list in force at import (copied per row).
// excludeIssueNos: issue numbers the operator marks as test issues, with an optional reason.
export function importCampaignAudience(db, { campaignId, now = Date.now(), ...input }) {
  const campaign = getCampaign(db, campaignId);
  if (!campaign) fail("NOT_FOUND", "register the campaign first");
  const { couponNo, rows, skipped, basis } = planAudience(campaign, input);
  return tx(db, () => writeAudience(db, { campaignId, couponNo, rows, skipped, basis, now }));
}

// The rows an import would write, without writing anything (PREVIEW uses it before the store exists).
export function planAudience(campaign, { couponStorePath, actionId, ledger, testMemberIds = [], excludeIssueNos = {} }) {
  const campaignId = campaign.campaignId;
  // Ledger contract: every page read (complete: true), issuedCount = the coupon's Cafe24 issued_count read around the
  // page reads, and exactly that many rows with distinct issue numbers. Anything else is not aggregated.
  if (!ledger?.complete || !Array.isArray(ledger.rows)) fail("UNVERIFIED", "the coupon issue ledger must be read completely before import");
  if (!Number.isSafeInteger(ledger.issuedCount) || ledger.rows.length !== ledger.issuedCount) {
    fail("UNVERIFIED", `ledger rows (${ledger.rows.length}) do not match the coupon issued_count (${ledger.issuedCount ?? "missing"})`);
  }
  const store = new DatabaseSync(couponStorePath, { readOnly: true });
  let action, items;
  try {
    action = store.prepare("SELECT id, kind, campaign, terms, state FROM actions WHERE id = ?").get(String(actionId));
    items = action ? store.prepare("SELECT key, target, status, result, updated FROM items WHERE action_id = ? ORDER BY seq").all(action.id) : [];
  } finally { store.close(); }
  if (!action) fail("NOT_FOUND", "unknown coupon action");
  // Attribution only through explicit metadata: the approved action must belong to this campaign.
  if (action.kind !== "issue" || action.campaign !== campaignId) fail("CONFLICT", "the action is not an issue action of this campaign");
  const couponNo = String(JSON.parse(action.terms).couponNo);
  if (!campaign.coupons.some(k => k.couponNo === couponNo)) fail("CONFLICT", `coupon ${couponNo} is not linked to this campaign`);

  const ledgerRows = ledger.rows.map(r => ({ issueNo: String(r.issue_no ?? ""), memberId: String(r.member_id ?? ""), issuedAt: isoTime(r.issued_date),
    expiresAt: isoTime(r.expiration_date), couponNo: r.coupon_no == null ? couponNo : String(r.coupon_no) }));
  if (ledgerRows.some(r => !ISSUE_NO.test(r.issueNo) || !MEMBER_ID.test(r.memberId) || r.couponNo !== couponNo) ||
      new Set(ledgerRows.map(r => r.issueNo)).size !== ledgerRows.length) fail("UNVERIFIED", "ledger rows have invalid or duplicate identities");
  const byIssue = new Map(ledgerRows.map(r => [r.issueNo, r]));
  const tests = new Set(testMemberIds);
  const basis = { testMemberIds: [...tests].sort(), excludeIssueNos, ledgerRows: ledgerRows.length, actionId: action.id };

  const rows = [];
  const skipped = {};
  const claimed = new Set();
  for (const item of items) {
    const target = JSON.parse(item.target);
    const verification = JSON.parse(item.result ?? "null")?.verification ?? {};
    if (item.status !== "verified") { skipped[item.status] = (skipped[item.status] ?? 0) + 1; continue; }
    const issue = byIssue.get(String(verification.issueNo ?? ""));
    // A verified record must still match the ledger (same issue number and member); otherwise it is not counted.
    if (!issue || issue.memberId !== target.memberId) { skipped.verifiedNotInLedger = (skipped.verifiedNotInLedger ?? 0) + 1; continue; }
    claimed.add(issue.issueNo);
    const testIssue = tests.has(issue.memberId) || Object.hasOwn(excludeIssueNos, issue.issueNo);
    rows.push({ ...issue, actionId: action.id, classification: testIssue ? "TEST" : "CUSTOMER", testIssue,
      exclusionReason: testIssue ? excludeIssueNos[issue.issueNo] ?? "member on the test member list at import" : null,
      source: "coupon-director-verified", verifiedAt: iso(item.updated), approvedIssuedAt: isoTime(verification.issuedDate) });
  }
  // Ledger rows no approved action of this import issued: kept, never counted as campaign issues.
  for (const issue of ledgerRows) {
    if (claimed.has(issue.issueNo)) continue;
    const testIssue = tests.has(issue.memberId) || Object.hasOwn(excludeIssueNos, issue.issueNo);
    rows.push({ ...issue, actionId: null, classification: testIssue ? "TEST" : "EXCLUDED", testIssue,
      exclusionReason: excludeIssueNos[issue.issueNo] ?? (testIssue ? "member on the test member list at import" : "not issued by this campaign action"),
      source: "cafe24-issue-ledger", verifiedAt: null });
  }
  return { couponNo, rows, skipped, basis, actionTerms: JSON.parse(action.terms) };
}

function writeAudience(db, { campaignId, couponNo, rows, skipped, basis, now }) {
  {
    const result = { inserted: 0, unchanged: 0, conflicts: [], skipped };
    for (const r of rows) {
      const cur = db.prepare("SELECT * FROM audience WHERE coupon_no = ? AND issue_no = ?").get(couponNo, r.issueNo);
      const fields = [campaignId, r.actionId, r.memberId, r.issuedAt, r.expiresAt, r.classification, r.testIssue ? 1 : 0, r.exclusionReason];
      if (cur) {
        // First import wins; a row another (or later) import would classify differently is reported, never changed.
        const same = isDeepStrictEqual([cur.campaign_id, cur.action_id, cur.member_id, cur.issued_at, cur.expires_at, cur.classification, cur.test_issue, cur.exclusion_reason], fields);
        if (same || (cur.action_id && !r.actionId)) { result.unchanged++; continue; } // an action's claim is never undone by a ledger-only view
        // A TEST row never leaves its campaign and never turns CUSTOMER: another campaign's claim is a conflict.
        if (!cur.action_id && r.actionId && !(cur.test_issue === 1 && cur.campaign_id !== campaignId)) {
          // A ledger-only row now claimed by a verified approved action (a later action of the same campaign, or another
          // campaign's action that really issued it): it gains the action; a row fixed as TEST stays TEST with its
          // original reason. The previous row is kept in audience_changes so earlier results stay reproducible.
          const keepTest = cur.test_issue === 1;
          db.prepare("INSERT INTO audience_changes VALUES (?, ?, ?, ?, ?, ?)").run(couponNo, r.issueNo, iso(now), cur.campaign_id, campaignId, JSON.stringify(cur));
          db.prepare(`UPDATE audience SET campaign_id = ?, action_id = ?, member_id = ?, issued_at = ?, expires_at = ?, classification = ?, test_issue = ?,
            exclusion_reason = ?, source = ?, verified_at = ?, import_basis = ? WHERE coupon_no = ? AND issue_no = ? AND action_id IS NULL`)
            .run(campaignId, r.actionId, r.memberId, r.issuedAt, r.expiresAt, keepTest ? "TEST" : r.classification, keepTest ? 1 : (r.testIssue ? 1 : 0),
              keepTest ? cur.exclusion_reason : r.exclusionReason, r.source, r.verifiedAt, JSON.stringify(basis), couponNo, r.issueNo);
          result.claimed = (result.claimed ?? 0) + 1;
          continue;
        }
        result.conflicts.push({ issueNo: r.issueNo, kept: cur.classification, offered: r.classification });
        continue;
      }
      db.prepare("INSERT INTO audience VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(couponNo, r.issueNo, ...fields, r.source, r.verifiedAt, iso(now), JSON.stringify(basis));
      result.inserted++;
    }
    db.prepare("INSERT INTO audience_imports VALUES (?, ?, ?, ?, ?)").run(campaignId, basis.actionId, couponNo, iso(now),
      JSON.stringify({ inserted: result.inserted, unchanged: result.unchanged, claimed: result.claimed ?? 0, conflicts: result.conflicts.length, skipped }));
    return result;
  }
}

export function campaignAudience(db, campaignId) {
  return db.prepare("SELECT * FROM audience WHERE campaign_id = ? ORDER BY issued_at, issue_no").all(campaignId).map(r => ({
    couponNo: r.coupon_no, issueNo: r.issue_no, actionId: r.action_id, memberId: r.member_id, issuedAt: r.issued_at, expiresAt: r.expires_at,
    classification: r.classification, testIssue: r.test_issue === 1, exclusionReason: r.exclusion_reason, source: r.source, verifiedAt: r.verified_at }));
}

// Audience rows as they stood at asOf (default now): rows imported by then, with later claims undone from audience_changes.
function audienceRowsAt(db, asOf) {
  const rows = new Map(db.prepare("SELECT * FROM audience WHERE imported_at <= ?").all(asOf).map(r => [`${r.coupon_no}:${r.issue_no}`, r]));
  for (const c of db.prepare("SELECT * FROM audience_changes WHERE changed_at > ? ORDER BY changed_at DESC, rowid DESC").all(asOf)) {
    const key = `${c.coupon_no}:${c.issue_no}`;
    if (rows.has(key)) rows.set(key, JSON.parse(c.previous));
  }
  return [...rows.values()];
}

// Default campaign view: counts only, no member IDs. Coupons are counted per issue row, customers per distinct member
// (one member may hold coupons of several coupon numbers). asOf reproduces the view at an earlier time.
// Before the campaign's first audience import (or with none at all) there is no audience yet: audienceStatus
// NOT_IMPORTED and null counts, never 0.
export function audienceSummary(db, campaignId, { asOf = new Date().toISOString() } = {}) {
  const at = isoTime(asOf) ?? fail("VALIDATION_FAILED", "asOf must be an ISO time");
  const first = db.prepare("SELECT MIN(imported_at) AS t FROM audience_imports WHERE campaign_id = ?").get(campaignId).t;
  if (!first || first > at) {
    return { campaignId, asOf: at, audienceStatus: "NOT_IMPORTED", issuedCouponCount: null, uniqueCustomerCount: null, testIssueCount: null, excludedIssueCount: null };
  }
  const rows = audienceRowsAt(db, at).filter(r => r.campaign_id === campaignId);
  const of = c => rows.filter(r => r.classification === c);
  return { campaignId, asOf: at, audienceStatus: "IMPORTED", issuedCouponCount: of("CUSTOMER").length, uniqueCustomerCount: new Set(of("CUSTOMER").map(r => r.member_id)).size,
    testIssueCount: of("TEST").length, excludedIssueCount: of("EXCLUDED").length };
}

// ---- Baseline (pure) -------------------------------------------------------------------------------------------
// The baseline is the N whole KST days before the issue day: [issueDay - N, issueDay - 1]. Orders placed on the issue
// day before the issue time are therefore outside it.
export function baselinePeriod(issuedAt, days = 90) {
  const issueDay = Date.parse(`${kstDay(Date.parse(issuedAt))}T00:00:00Z`);
  return { since: iso(issueDay - days * DAY).slice(0, 10), until: iso(issueDay - DAY).slice(0, 10), days,
    note: "issue-day orders before the issue time are not in the baseline" };
}

// ordersByMember: Map memberId -> { complete: boolean, orders: Cafe24 order rows } for the period. Order definition as in
// the member tools: paid = T and canceled = F, at actual_order_amount.payment_amount. Customers are distinct members
// (CUSTOMER rows); each order ID counts once.
// - A member whose read is incomplete: that member and every total depending on it are null (completeness PARTIAL).
// - Paid state other than T/F, canceled state missing or unknown, or a partial cancel (canceled = M): the member's order
//   count and amount are null, and buyer is null unless the member has a counted order (completeness UNVERIFIED).
// - A counted order without a valid payment_amount: the member's amount is null (UNVERIFIED).
// - The same order ID under two members: nothing is summed (completeness INCONSISTENT).
// Member rows (with member IDs) are returned only with includeMembers, for internal checks; never for snapshots.
export function computeBaseline(audience, ordersByMember, period, { includeMembers = false } = {}) {
  const customerRows = audience.filter(a => a.classification === "CUSTOMER");
  const memberIds = [...new Set(customerRows.map(a => a.memberId))];
  const unverified = new Set(["partial cancel/refund netting is UNVERIFIED (payment_amount as Cafe24 sends it)",
    "90 days without an online order is not first purchase or dormancy"]);
  const owner = new Map();
  let inconsistent = false, readPartial = false;
  const members = memberIds.map(memberId => {
    const read = ordersByMember.get(memberId);
    if (!read?.complete || !Array.isArray(read.orders)) {
      readPartial = true;
      unverified.add("order history incomplete for some members");
      return { memberId, buyer: null, paidOrders: null, paidAmount: null, partialClaimOrders: null };
    }
    const counted = [];
    let open = 0, partialClaimOrders = 0;
    for (const o of read.orders) {
      const day = String(o.order_date ?? "").slice(0, 10);
      if (!o.order_id || day < period.since || day > period.until) continue;
      if (owner.has(o.order_id)) {
        if (owner.get(o.order_id) !== memberId) { inconsistent = true; unverified.add("the same order_id appears under different members"); }
        continue;
      }
      owner.set(o.order_id, memberId);
      if (o.paid === "F") continue;
      if (o.paid !== "T") { open++; unverified.add("an order whose paid state is not T/F"); continue; }
      if (o.canceled === "F") counted.push(o);
      else if (o.canceled === "M") { partialClaimOrders++; unverified.add("partial cancel (canceled = M): net sales UNVERIFIED"); }
      else if (o.canceled !== "T") { open++; unverified.add("an order whose canceled state is missing or not T/F/M"); }
    }
    const amounts = counted.map(o => {
      const v = o.actual_order_amount?.payment_amount, n = Number(v);
      return v == null || v === "" || !Number.isFinite(n) || n < 0 ? null : Math.round(n);
    });
    if (amounts.includes(null)) unverified.add("an order without a valid payment_amount");
    const undecided = open + partialClaimOrders > 0;
    return { memberId, buyer: counted.length ? true : undecided ? null : false, paidOrders: undecided ? null : counted.length,
      paidAmount: undecided || amounts.includes(null) ? null : amounts.reduce((x, y) => x + y, 0), partialClaimOrders };
  });
  const sum = key => !inconsistent && members.every(m => m[key] !== null) ? members.reduce((x, m) => x + m[key], 0) : null;
  const known = !inconsistent && members.every(m => m.buyer !== null);
  const paidOrders = sum("paidOrders"), paidAmount = sum("paidAmount");
  const completeness = inconsistent ? "INCONSISTENT" : readPartial ? "PARTIAL" : known && paidOrders !== null && paidAmount !== null ? "COMPLETE" : "UNVERIFIED";
  return { period, issuedCouponCount: customerRows.length, uniqueCustomerCount: memberIds.length,
    buyers: known ? members.filter(m => m.buyer).length : null, nonBuyers: known ? members.filter(m => !m.buyer).length : null,
    paidOrders, paidAmount, partialClaimOrders: sum("partialClaimOrders"), readCompleteness: readPartial ? "PARTIAL" : "COMPLETE", completeness,
    unverified: [...unverified], ...(includeMembers ? { members } : {}) };
}

// ---- Per-member baseline status ----------------------------------------------------------------------------------
// BUYER / NON_BUYER / UNVERIFIED per distinct customer, from computeBaseline member rows (internal only, never output).
// The first revision is the fixed classification; a later different result (for example a past order canceled
// afterwards) is stored as the next revision, so the original stays readable. Same result again: nothing is added.
const STATUS = m => m.buyer === true ? "BUYER" : m.buyer === false ? "NON_BUYER" : "UNVERIFIED";
export function saveBaselineMembers(db, { campaignId, calcVersion, period, members, now = Date.now() }) {
  return tx(db, () => {
    const out = { added: 0, unchanged: 0, revised: 0 };
    for (const m of members) {
      const status = STATUS(m);
      const basis = JSON.stringify({ paidOrders: m.paidOrders, partialClaimOrders: m.partialClaimOrders, read: m.buyer === null && m.paidOrders === null && m.partialClaimOrders === null ? "INCOMPLETE" : "COMPLETE" });
      const last = db.prepare("SELECT revision, status, basis, period_since, period_until FROM baseline_members WHERE campaign_id = ? AND member_id = ? AND calc_version = ? ORDER BY revision DESC LIMIT 1")
        .get(campaignId, m.memberId, calcVersion);
      if (last && last.status === status && last.basis === basis && last.period_since === period.since && last.period_until === period.until) { out.unchanged++; continue; }
      db.prepare("INSERT INTO baseline_members VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(campaignId, m.memberId, calcVersion, (last?.revision ?? 0) + 1,
        period.since, period.until, status, basis, iso(now));
      out[last ? "revised" : "added"]++;
    }
    return out;
  });
}
// Counts per status; which: "initial" (first revision of each member) or "latest".
export function baselineMemberCounts(db, campaignId, calcVersion, which = "initial") {
  const rows = db.prepare(`SELECT status FROM baseline_members b WHERE campaign_id = ? AND calc_version = ? AND revision =
    (SELECT ${which === "latest" ? "MAX" : "MIN"}(revision) FROM baseline_members WHERE campaign_id = b.campaign_id AND member_id = b.member_id AND calc_version = b.calc_version)`)
    .all(campaignId, calcVersion);
  return { BUYER: rows.filter(r => r.status === "BUYER").length, NON_BUYER: rows.filter(r => r.status === "NON_BUYER").length, UNVERIFIED: rows.filter(r => r.status === "UNVERIFIED").length };
}
// Latest status per member (internal comparison in VERIFY).
export function baselineMemberStatus(db, campaignId, calcVersion) {
  return new Map(db.prepare(`SELECT member_id, status FROM baseline_members b WHERE campaign_id = ? AND calc_version = ? AND revision =
    (SELECT MAX(revision) FROM baseline_members WHERE campaign_id = b.campaign_id AND member_id = b.member_id AND calc_version = b.calc_version)`)
    .all(campaignId, calcVersion).map(r => [r.member_id, r.status]));
}
export const baselineStatusOf = STATUS;

// ---- Snapshots -------------------------------------------------------------------------------------------------
// point: "BASELINE", "D+0" ... "D+90" or "DAILY:YYYY-MM-DD". Re-collecting the same point and calc version with the
// same payload changes nothing; a different payload (a later cancel or refund) is stored as the next revision, and
// earlier revisions stay readable.
// readCompleteness: how much of the source was read (COMPLETE, PARTIAL, UNAVAILABLE). completeness: the verification
// state of the computed figures (COMPLETE, PARTIAL, UNVERIFIED, INCONSISTENT, UNAVAILABLE); never COMPLETE over a
// partial read. A BASELINE payload holds only the aggregate fields in BASELINE_FIELDS.
export const READ_STATES = ["COMPLETE", "PARTIAL", "UNAVAILABLE"];
export const CALC_STATES = ["COMPLETE", "PARTIAL", "UNVERIFIED", "INCONSISTENT", "UNAVAILABLE"];
export const BASELINE_FIELDS = ["period", "issuedCouponCount", "uniqueCustomerCount", "testIssueCount", "excludedIssueCount", "buyers", "nonBuyers",
  "paidOrders", "paidAmount", "partialClaimOrders"];
const POINT = /^(BASELINE|D\+\d{1,3}|DAILY:\d{4}-\d{2}-\d{2})$/;
export function saveSnapshot(db, { campaignId, point, calcVersion, asOf, source, readCompleteness, completeness, unverified = [], payload, now = Date.now() }) {
  if (!getCampaign(db, campaignId)) fail("NOT_FOUND", "unknown campaign");
  if (!POINT.test(String(point))) fail("VALIDATION_FAILED", "point must be BASELINE, D+n or DAILY:YYYY-MM-DD");
  if (!/^[A-Za-z0-9._-]{1,32}$/.test(String(calcVersion ?? ""))) fail("VALIDATION_FAILED", "calcVersion is required");
  if (!isoTime(asOf)) fail("VALIDATION_FAILED", "asOf must be an ISO time");
  if (!READ_STATES.includes(readCompleteness)) fail("VALIDATION_FAILED", `readCompleteness must be one of ${READ_STATES.join(", ")}`);
  if (!CALC_STATES.includes(completeness)) fail("VALIDATION_FAILED", `completeness must be one of ${CALC_STATES.join(", ")}`);
  if (completeness === "COMPLETE" && readCompleteness !== "COMPLETE") fail("VALIDATION_FAILED", "completeness cannot be COMPLETE over a read that is not COMPLETE");
  if (point === "BASELINE" && Object.keys(payload ?? {}).some(k => !BASELINE_FIELDS.includes(k))) fail("VALIDATION_FAILED", "BASELINE payload has fields outside BASELINE_FIELDS");
  if (typeof source !== "string" || !source) fail("VALIDATION_FAILED", "source is required");
  // Snapshots are aggregates: a member identifier anywhere in the payload is refused.
  const text = JSON.stringify(payload ?? null);
  const ids = db.prepare("SELECT DISTINCT member_id FROM audience WHERE campaign_id = ?").all(campaignId).map(r => r.member_id);
  if (/"(memberId|member_id|memberIds|member_ids)"/.test(text) || ids.some(id => text.includes(JSON.stringify(id)))) {
    fail("VALIDATION_FAILED", "snapshot payload must not carry member IDs");
  }
  const hash = sha({ asOf: isoTime(asOf), readCompleteness, completeness, unverified, payload });
  return tx(db, () => {
    const last = db.prepare("SELECT revision, payload_hash FROM snapshots WHERE campaign_id = ? AND point = ? AND calc_version = ? ORDER BY revision DESC LIMIT 1")
      .get(campaignId, point, calcVersion);
    if (last?.payload_hash === hash) return { saved: false, revision: last.revision };
    const revision = (last?.revision ?? 0) + 1;
    db.prepare("INSERT INTO snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(campaignId, point, calcVersion, revision, isoTime(asOf), iso(now),
      source, readCompleteness, completeness, JSON.stringify(unverified), JSON.stringify(payload), hash);
    return { saved: true, revision };
  });
}

export function snapshotHistory(db, campaignId, point, calcVersion) {
  return db.prepare("SELECT * FROM snapshots WHERE campaign_id = ? AND point = ? AND calc_version = ? ORDER BY revision").all(campaignId, point, calcVersion)
    .map(r => ({ revision: r.revision, asOf: r.as_of, collectedAt: r.collected_at, source: r.source, readCompleteness: r.read_completeness, completeness: r.completeness,
      unverified: JSON.parse(r.unverified), payload: JSON.parse(r.payload) }));
}

// Analysis points of a campaign: the issue time plus each reporting window (D+0 = the issue time).
export function reportingPoints(issuedAt, windows = DEFAULT_WINDOWS) {
  const t = Date.parse(issuedAt);
  return windows.map(d => ({ point: `D+${d}`, asOf: iso(t + d * DAY) }));
}
