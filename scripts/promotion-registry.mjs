// STEP 03-D-B: promotion registry. One SQLite store of its own
// (WORK_DIR/promotion-registry/promotion-registry.sqlite, 0600), separate from the CRM ledger
// (promotion-analytics.sqlite) and from every finance engine: nothing here computes money.
//
// A promotion is keyed by its Cafe24 root category; child categories, member products and home banners hang off that
// root. Cafe24 keeps no event dates and no membership history, so:
//   - the period is entered by a person (null until then: PERIOD_UNCONFIRMED, never guessed);
//   - membership history is what this store observed. Only a COMPLETE read (pages and /count agree) becomes a member
//     set; an incomplete read is logged and changes nothing. A change counts as confirmed only once a second complete
//     read sees the same set, so one odd read can never confirm a product's removal;
//   - finished promotions keep stored CLOSE / D+7 / D+14 results, one row per metric basis, so promotion-product sales
//     and GA4-attributed revenue never mix.
// Nothing at server start opens or creates the store; initRegistryStore is the one explicit creation step.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";

// 2: membership_evidence (STEP 02-B). 3: exact start/end instants, end state, category relations (STEP 02-F-R-4).
export const SCHEMA_VERSION = 3;
export const STORE_TABLES = ["promotions", "promotion_events", "promotion_categories", "membership_sets", "membership_observations", "product_facts",
  "banners", "results", "collection_runs", "membership_evidence", "promotion_relations"];
// Observation policy (STEP 03-D-B): ACTIVE every 3 hours, UPCOMING and an unconfirmed period once a day, ENDED never.
export const OBSERVE_EVERY_MS = { ACTIVE: 3 * 3_600_000, UPCOMING: 86_400_000, PERIOD_UNCONFIRMED: 86_400_000, ENDED: null };
export const RESULT_POINTS = [["CLOSE", 1], ["D+7", 7], ["D+14", 14]];
export const METRIC_BASES = ["PROMOTION_PRODUCT_SALES", "GA4_ATTRIBUTED_REVENUE"];

const KST = 9 * 3_600_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
export const kstDay = (ms) => new Date(ms + KST).toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const realDay = (v) => typeof v === "string" && DAY.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`))
  && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

export class RegistryError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new RegistryError(code, message); };

export const registryStorePath = (workDir) => join(workDir, "promotion-registry", "promotion-registry.sqlite");

export function openRegistryStore(path, { create = false } = {}) {
  if (!existsSync(path)) {
    if (!create) fail("NOT_FOUND", "promotion registry store does not exist; initialise it explicitly");
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
    closeSync(openSync(path, "a", 0o600));
  }
  chmodSync(path, 0o600);
  const db = new DatabaseSync(path);
  const version = db.prepare("PRAGMA user_version").get().user_version;
  if (version > SCHEMA_VERSION) { db.close(); fail("CONFLICT", `store schema ${version} is newer than this code (${SCHEMA_VERSION})`); }
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
  // Schema changes run in one transaction: a failed migration leaves tables, columns and user_version as they were.
  if (version < SCHEMA_VERSION) {
    try {
      db.exec("BEGIN IMMEDIATE");
      migrateSchema(db);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* BEGIN itself failed */ }
      db.close();
      throw error;
    }
  }
  return db;
}

function migrateSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS promotions (
      promotion_id TEXT PRIMARY KEY, name TEXT NOT NULL, root_category_no INTEGER NOT NULL,
      start_date TEXT, end_date TEXT, period_source TEXT, note TEXT,
      operation_type TEXT NOT NULL DEFAULT 'FIXED_PERIOD',
      revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL,
      start_at TEXT, end_at TEXT, end_state TEXT NOT NULL DEFAULT 'OPEN'
    );
    CREATE TABLE IF NOT EXISTS promotion_events (
      promotion_id TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, before TEXT, after TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS promotion_categories (
      promotion_id TEXT NOT NULL, category_no INTEGER NOT NULL, parent_no INTEGER, name TEXT, depth INTEGER,
      first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, PRIMARY KEY (promotion_id, category_no)
    );
    CREATE TABLE IF NOT EXISTS membership_sets (
      set_hash TEXT PRIMARY KEY, product_count INTEGER NOT NULL, members TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS membership_observations (
      promotion_id TEXT NOT NULL, observed_at TEXT NOT NULL, completeness TEXT NOT NULL, set_hash TEXT, product_count INTEGER,
      source TEXT NOT NULL, error_code TEXT, cafe24_calls INTEGER, PRIMARY KEY (promotion_id, observed_at)
    );
    CREATE TABLE IF NOT EXISTS product_facts (
      product_no TEXT PRIMARY KEY, product_code TEXT, product_name TEXT, brand_code TEXT, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS banners (
      banner_id TEXT PRIMARY KEY, device TEXT NOT NULL, category_no INTEGER NOT NULL, creative TEXT NOT NULL,
      first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, source TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS results (
      promotion_id TEXT NOT NULL, point TEXT NOT NULL, metric_basis TEXT NOT NULL, calc_version TEXT NOT NULL, revision INTEGER NOT NULL,
      as_of TEXT NOT NULL, period_since TEXT NOT NULL, period_until TEXT NOT NULL, completeness TEXT NOT NULL, unverified TEXT NOT NULL,
      payload TEXT NOT NULL, payload_hash TEXT NOT NULL, PRIMARY KEY (promotion_id, point, metric_basis, calc_version, revision)
    );
    CREATE TABLE IF NOT EXISTS collection_runs (
      kind TEXT NOT NULL, promotion_id TEXT, started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, cafe24_calls INTEGER, error_code TEXT
    );
    CREATE TABLE IF NOT EXISTS membership_evidence (
      promotion_id TEXT NOT NULL, imported_at TEXT NOT NULL, actor TEXT NOT NULL, source_name TEXT NOT NULL, source_sha256 TEXT NOT NULL,
      note TEXT, member_count INTEGER NOT NULL, members TEXT NOT NULL, PRIMARY KEY (promotion_id, imported_at)
    );
  `);
  // Schema 1 -> 2: promotions.operation_type. Existing rows become FIXED_PERIOD (membership by history, no
  // current-category fallback); EVERGREEN is only ever set explicitly.
  // Schema 2 -> 3: start_at / end_at (exact instants, null = day only: a date is never turned into a time),
  // end_state (OPEN unless set), and promotion_relations (no row = UNVERIFIED: no relation is ever assumed).
  const columns = new Set(db.prepare("PRAGMA table_info(promotions)").all().map((c) => c.name));
  for (const [name, type] of [["operation_type", "TEXT NOT NULL DEFAULT 'FIXED_PERIOD'"], ["start_at", "TEXT"], ["end_at", "TEXT"], ["end_state", "TEXT NOT NULL DEFAULT 'OPEN'"]]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE promotions ADD COLUMN ${name} ${type}`);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS promotion_relations (
    first_id TEXT NOT NULL, second_id TEXT NOT NULL, relation TEXT NOT NULL, successor_id TEXT, source TEXT NOT NULL,
    confirmed_by TEXT NOT NULL, confirmed_at TEXT NOT NULL, PRIMARY KEY (first_id, second_id), CHECK (first_id < second_id)
  )`);
}
export const initRegistryStore = (path) => openRegistryStore(path, { create: true });

// Read-only: no file creation, chmod, PRAGMA write or schema change. Store and schema must already match.
export function openRegistryStoreReadOnly(path) {
  if (!existsSync(path)) fail("NOT_FOUND", "promotion registry store does not exist");
  const db = new DatabaseSync(path, { readOnly: true });
  const version = db.prepare("PRAGMA user_version").get().user_version;
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  if (version !== SCHEMA_VERSION || STORE_TABLES.some((t) => !tables.has(t))) { db.close(); fail("CONFLICT", "store schema does not match this code"); }
  return db;
}

// ---- period and status --------------------------------------------------------------------------------------------

// STEP 02-F-R-4: a start or end is a date (precision DAY) or a date plus an exact time (TIME, start_at / end_at, the
// instant itself; end_at is exclusive). A date is never turned into 00:00 or 23:59:59. end_state ENDED_TIME_UNCONFIRMED
// says the promotion has ended although its end is not known; an end date makes it end by that date instead.
export const END_STATES = ["OPEN", "ENDED_TIME_UNCONFIRMED"];
const EXACT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const instant = (value, field) => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !EXACT_TIME.test(value) || !Number.isFinite(Date.parse(value))) fail("INVALID_PERIOD", `${field} must be an exact time with its offset, or null`);
  return new Date(Date.parse(value)).toISOString();
};

// Checks one period as a whole and returns it normalized (instants in UTC ISO). Contradictions are refused.
function normalizePeriod({ startDate = null, endDate = null, startAt = null, endAt = null, endState = "OPEN" }, nowMs) {
  if (startDate !== null && !realDay(startDate)) fail("INVALID_PERIOD", "startDate must be YYYY-MM-DD or null");
  if (endDate !== null && !realDay(endDate)) fail("INVALID_PERIOD", "endDate must be YYYY-MM-DD or null");
  if (endDate !== null && startDate === null) fail("INVALID_PERIOD", "an end date needs a start date");
  if (startDate && endDate && startDate > endDate) fail("INVALID_PERIOD", "startDate is after endDate");
  const start = instant(startAt, "startAt"), end = instant(endAt, "endAt");
  if (start && kstDay(Date.parse(start)) !== startDate) fail("INVALID_PERIOD", "startAt must fall on startDate (KST)");
  if (end && kstDay(Date.parse(end)) !== endDate) fail("INVALID_PERIOD", "endAt must fall on endDate (KST)");
  if (start && end && Date.parse(end) <= Date.parse(start)) fail("INVALID_PERIOD", "endAt must be after startAt");
  if (!END_STATES.includes(endState)) fail("INVALID_END_STATE", "endState must be OPEN or ENDED_TIME_UNCONFIRMED");
  if (endState === "ENDED_TIME_UNCONFIRMED") {
    if (!startDate) fail("INVALID_END_STATE", "an ended promotion needs its start");
    if (endDate) fail("INVALID_END_STATE", "with an end date the promotion ends by that date; ENDED_TIME_UNCONFIRMED is for an unknown end");
    if ((start ? Date.parse(start) : kstStartMs(startDate)) > nowMs) fail("INVALID_END_STATE", "a promotion cannot have ended before it starts");
  }
  return { startDate, endDate, startAt: start, endAt: end, endState };
}

// UPCOMING / ACTIVE / ENDED from the entered period (KST days; exact instants when known and nowMs is given); no start
// date = PERIOD_UNCONFIRMED. ENDED_TIME_UNCONFIRMED is ENDED even without an end date. Never stored.
export function promotionStatus(promotion, today, nowMs = null) {
  const { startDate, endDate, startAt = null, endAt = null, endState = "OPEN" } = promotion;
  if (!startDate) return { status: "PERIOD_UNCONFIRMED", endOpen: !endDate };
  const started = startAt && nowMs !== null ? nowMs >= Date.parse(startAt) : today >= startDate;
  if (!started) return { status: "UPCOMING", endOpen: !endDate };
  if (endState === "ENDED_TIME_UNCONFIRMED") return { status: "ENDED", endOpen: true };
  if (endDate && (endAt && nowMs !== null ? nowMs >= Date.parse(endAt) : today > endDate)) return { status: "ENDED", endOpen: false };
  return { status: "ACTIVE", endOpen: !endDate };
}
// OPEN / ENDED / ENDED_TIME_UNCONFIRMED for the page: the operating state, apart from how precisely the end is known.
export const promotionEndState = (promotion, status) => (status !== "ENDED" ? "OPEN" : promotion.endState === "ENDED_TIME_UNCONFIRMED" ? "ENDED_TIME_UNCONFIRMED" : "ENDED");
const precisionOf = (day, at) => (at ? "TIME" : day ? "DAY" : null);

// Default query period: the promotion's own dates, capped at today. No start date: the current month, marked as such.
export function defaultPeriod(promotion, today, nowMs = null) {
  const { status } = promotionStatus(promotion, today, nowMs);
  if (status === "PERIOD_UNCONFIRMED") return { since: `${today.slice(0, 8)}01`, until: today, basis: "CURRENT_MONTH_PERIOD_UNCONFIRMED" };
  if (status === "UPCOMING") return { since: null, until: null, basis: "NOT_STARTED" };
  return { since: promotion.startDate, until: promotion.endDate && promotion.endDate < today ? promotion.endDate : today, basis: "PROMOTION_PERIOD" };
}

export function observationPolicy(promotion, nowMs, lastObservedAt = null) {
  const { status } = promotionStatus(promotion, kstDay(nowMs), nowMs);
  const every = OBSERVE_EVERY_MS[status];
  if (every === null) return { status, everyMs: null, due: false, reason: "ENDED_NO_SCHEDULED_OBSERVATION" };
  const last = lastObservedAt ? Date.parse(lastObservedAt) : null;
  return { status, everyMs: every, due: last === null || nowMs - last >= every, nextAt: last === null ? null : new Date(last + every).toISOString() };
}

// CLOSE the day after the end, then D+7 and D+14. Only an ended promotion with an end date has them.
export const resultSchedule = (promotion) => promotion.endDate ? RESULT_POINTS.map(([point, days]) => ({ point, dueDay: addDays(promotion.endDate, days) })) : [];

// ---- registration (for the coming DIRECTOR UI; no route writes yet) ------------------------------------------------

const promotionRow = (r) => r && ({ promotionId: r.promotion_id, name: r.name, rootCategoryNo: r.root_category_no, startDate: r.start_date,
  endDate: r.end_date, periodSource: r.period_source, note: r.note, operationType: r.operation_type, revision: r.revision, createdAt: r.created_at, updatedAt: r.updated_at, updatedBy: r.updated_by,
  startAt: r.start_at ?? null, endAt: r.end_at ?? null, endState: r.end_state ?? "OPEN", startPrecision: precisionOf(r.start_date, r.start_at), endPrecision: precisionOf(r.end_date, r.end_at) });

function audit(db, promotionId, at, actor, action, before, after) {
  db.prepare("INSERT INTO promotion_events (promotion_id, at, actor, action, before, after) VALUES (?, ?, ?, ?, ?, ?)")
    .run(promotionId, at, actor, action, before ? JSON.stringify(before) : null, JSON.stringify(after));
}

// STEP 02-B-R: FIXED_PERIOD (default) counts sales by the membership history of its own period and never falls back to
// the current category. EVERGREEN (an always-on category such as ONLINE GARAGE) keeps the current-category count;
// it has to be chosen explicitly and its past membership is not preserved.
export const OPERATION_TYPES = ["FIXED_PERIOD", "EVERGREEN"];

export function registerPromotion(db, { promotionId, name, rootCategoryNo, startDate = null, endDate = null, startAt = null, endAt = null, endState = "OPEN",
  periodSource = null, note = null, operationType = "FIXED_PERIOD" }, { actor, now = Date.now }) {
  if (!OPERATION_TYPES.includes(operationType)) fail("INVALID_OPERATION_TYPE", "operationType must be FIXED_PERIOD or EVERGREEN");
  if (!ID.test(String(promotionId))) fail("INVALID_ID", "promotionId: lowercase letters, digits and hyphens, 3-64");
  if (typeof name !== "string" || !name.trim()) fail("INVALID_NAME", "name is required");
  if (!Number.isInteger(rootCategoryNo) || rootCategoryNo <= 0) fail("INVALID_CATEGORY", "rootCategoryNo must be a positive integer");
  if (!actor) fail("ACTOR_REQUIRED", "actor is required");
  const period = normalizePeriod({ startDate, endDate, startAt, endAt, endState }, now());
  if ((startDate || endDate) && !periodSource) fail("PERIOD_SOURCE_REQUIRED", "a period needs its source");
  const at = new Date(now()).toISOString();
  if (getPromotion(db, promotionId)) fail("CONFLICT", "promotion already registered");
  db.prepare(`INSERT INTO promotions (promotion_id, name, root_category_no, start_date, end_date, period_source, note, operation_type, revision, created_at, updated_at, updated_by,
    start_at, end_at, end_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`).run(promotionId, name.trim(), rootCategoryNo, period.startDate, period.endDate, periodSource, note,
    operationType, at, at, actor, period.startAt, period.endAt, period.endState);
  const after = getPromotion(db, promotionId);
  audit(db, promotionId, at, actor, "REGISTER", null, after);
  return after;
}

// Period edits carry the revision the editor saw, so two editors cannot overwrite each other silently.
export function updatePromotionPeriod(db, promotionId, { startDate = null, endDate = null, startAt = null, endAt = null, endState = "OPEN", periodSource = null },
  { actor, expectedRevision, now = Date.now }) {
  const before = getPromotion(db, promotionId);
  if (!before) fail("NOT_FOUND", "promotion not registered");
  if (!actor) fail("ACTOR_REQUIRED", "actor is required");
  if (before.revision !== expectedRevision) fail("REVISION_CONFLICT", "the promotion changed since it was read");
  const period = normalizePeriod({ startDate, endDate, startAt, endAt, endState }, now());
  if ((startDate || endDate) && !periodSource) fail("PERIOD_SOURCE_REQUIRED", "a period needs its source");
  // A confirmed category reuse must stay consistent with the new period (start order, end before the handover).
  for (const r of listRelations(db).filter((x) => x.relation === "REUSED" && x.promotionIds.includes(promotionId))) {
    const other = getPromotion(db, r.promotionIds.find((id) => id !== promotionId));
    const next = { ...before, ...period };
    if (r.successorId === promotionId) checkReuse(other, next); else checkReuse(next, other);
  }
  const at = new Date(now()).toISOString();
  db.prepare("UPDATE promotions SET start_date = ?, end_date = ?, start_at = ?, end_at = ?, end_state = ?, period_source = ?, revision = revision + 1, updated_at = ?, updated_by = ? WHERE promotion_id = ? AND revision = ?")
    .run(period.startDate, period.endDate, period.startAt, period.endAt, period.endState, periodSource, at, actor, promotionId, expectedRevision);
  const after = getPromotion(db, promotionId);
  audit(db, promotionId, at, actor, "UPDATE_PERIOD", before, after);
  return after;
}

export const getPromotion = (db, promotionId) => promotionRow(db.prepare("SELECT * FROM promotions WHERE promotion_id = ?").get(promotionId));
export const listPromotions = (db) => db.prepare("SELECT * FROM promotions ORDER BY created_at").all().map(promotionRow);

// ---- membership observations -------------------------------------------------------------------------------------

const setHash = (pairs) => createHash("sha256").update(JSON.stringify(pairs)).digest("hex");

// A read is COMPLETE only when the caller says so (every page and /count agreed). Anything else is stored as an
// INCOMPLETE observation and touches no member set, category or product fact.
export function recordMembershipObservation(db, promotionId, { observedAt, complete, categories = [], members = [], source, cafe24Calls = null, errorCode = null }) {
  if (!getPromotion(db, promotionId)) fail("NOT_FOUND", "promotion not registered");
  if (!Number.isFinite(Date.parse(observedAt))) fail("INVALID_TIME", "observedAt must be an ISO time");
  if (complete !== true) {
    db.prepare(`INSERT INTO membership_observations (promotion_id, observed_at, completeness, set_hash, product_count, source, error_code, cafe24_calls)
      VALUES (?, ?, 'INCOMPLETE', NULL, NULL, ?, ?, ?)`).run(promotionId, observedAt, source, errorCode || "INCOMPLETE_READ", cafe24Calls);
    return { completeness: "INCOMPLETE", setHash: null };
  }
  const pairs = [...new Map(members.map((m) => [`${m.productNo}`, [String(m.productNo), Number(m.categoryNo)]])).values()].sort((a, b) => a[0].localeCompare(b[0]));
  const hash = setHash(pairs);
  db.exec("BEGIN");
  try {
    db.prepare("INSERT OR IGNORE INTO membership_sets (set_hash, product_count, members) VALUES (?, ?, ?)").run(hash, pairs.length, JSON.stringify(pairs));
    db.prepare(`INSERT INTO membership_observations (promotion_id, observed_at, completeness, set_hash, product_count, source, error_code, cafe24_calls)
      VALUES (?, ?, 'COMPLETE', ?, ?, ?, NULL, ?)`).run(promotionId, observedAt, hash, pairs.length, source, cafe24Calls);
    const cat = db.prepare(`INSERT INTO promotion_categories (promotion_id, category_no, parent_no, name, depth, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (promotion_id, category_no) DO UPDATE SET parent_no = excluded.parent_no, name = excluded.name, depth = excluded.depth, last_seen_at = excluded.last_seen_at`);
    for (const c of categories) cat.run(promotionId, Number(c.categoryNo), c.parentNo ?? null, c.name ?? null, c.depth ?? null, observedAt, observedAt);
    const fact = db.prepare(`INSERT INTO product_facts (product_no, product_code, product_name, brand_code, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (product_no) DO UPDATE SET product_code = COALESCE(excluded.product_code, product_code), product_name = COALESCE(excluded.product_name, product_name),
      brand_code = COALESCE(excluded.brand_code, brand_code), last_seen_at = excluded.last_seen_at`);
    for (const m of members) fact.run(String(m.productNo), m.productCode ?? null, m.productName ?? null, m.brandCode ?? null, observedAt, observedAt);
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return { completeness: "COMPLETE", setHash: hash };
}

const setMembers = (db, hash) => new Map(JSON.parse(db.prepare("SELECT members FROM membership_sets WHERE set_hash = ?").get(hash).members));

// History from complete observations only. A change between two complete sets is confirmed once the next complete
// observation shows the same set again; until then it is PENDING (a single odd read never confirms a removal).
export function membershipHistory(db, promotionId) {
  const rows = db.prepare("SELECT * FROM membership_observations WHERE promotion_id = ? ORDER BY observed_at").all(promotionId);
  const complete = rows.filter((r) => r.completeness === "COMPLETE");
  const changes = [];
  for (let i = 1; i < complete.length; i += 1) {
    const prev = complete[i - 1], cur = complete[i];
    if (prev.set_hash === cur.set_hash) continue;
    const a = setMembers(db, prev.set_hash), b = setMembers(db, cur.set_hash);
    const confirmed = complete[i + 1]?.set_hash === cur.set_hash;
    for (const [no, categoryNo] of b) if (!a.has(no)) changes.push({ productNo: no, categoryNo, change: "ADDED", after: prev.observed_at, by: cur.observed_at, confirmed });
    for (const [no, categoryNo] of a) if (!b.has(no)) changes.push({ productNo: no, categoryNo, change: "REMOVED", after: prev.observed_at, by: cur.observed_at, confirmed });
  }
  const last = rows.at(-1) ?? null, lastComplete = complete.at(-1) ?? null;
  return {
    observations: rows.length, completeObservations: complete.length,
    firstCompleteAt: complete[0]?.observed_at ?? null, lastCompleteAt: lastComplete?.observed_at ?? null,
    lastObservation: last && { at: last.observed_at, completeness: last.completeness, errorCode: last.error_code },
    currentProductCount: lastComplete?.product_count ?? null,
    currentConfirmed: complete.length >= 2 && complete.at(-2).set_hash === lastComplete.set_hash,
    changes
  };
}

// ---- restored membership evidence (STEP 02-B) ----------------------------------------------------------------------

// A member list rebuilt from records (selection sheets, screenshots, a product URL the DIRECTOR sent) for a time this
// store did not observe. It is kept apart from observations: it never becomes a member set, never confirms a change,
// and sales it supports are reported as RESTORED_EVIDENCE, not OBSERVED_HISTORY. Imports are append-only; the latest
// one is used. confidence UNCERTAIN members only ever count as UNVERIFIED.
export const EVIDENCE_CONFIDENCE = ["CONFIRMED", "UNCERTAIN"];
const EVIDENCE_KIND = /^[A-Z][A-Z0-9_]{1,63}$/;
const SHA256 = /^[0-9a-f]{64}$/;

export function validateMembershipEvidence({ sourceName, sourceSha256, note = null, members }) {
  if (typeof sourceName !== "string" || !sourceName.trim() || sourceName.length > 200) fail("INVALID_EVIDENCE", "sourceName is required (200 characters at most)");
  if (!SHA256.test(String(sourceSha256))) fail("INVALID_EVIDENCE", "sourceSha256 must be a sha256 hex digest");
  if (note !== null && (typeof note !== "string" || note.length > 2000)) fail("INVALID_EVIDENCE", "note must be text (2000 characters at most)");
  if (!Array.isArray(members) || !members.length || members.length > 5000) fail("INVALID_EVIDENCE", "members must be a list of 1-5000 products");
  const seen = new Set();
  const rows = members.map((m, i) => {
    const productNo = String(m?.productNo ?? "");
    if (!/^\d{1,10}$/.test(productNo)) fail("INVALID_EVIDENCE", `members[${i}].productNo must be a Cafe24 product number`);
    if (seen.has(productNo)) fail("INVALID_EVIDENCE", `members[${i}].productNo ${productNo} is listed twice`);
    seen.add(productNo);
    if (!Number.isInteger(m.categoryNo) || m.categoryNo <= 0) fail("INVALID_EVIDENCE", `members[${i}].categoryNo must be a positive integer`);
    if (!EVIDENCE_CONFIDENCE.includes(m.confidence)) fail("INVALID_EVIDENCE", `members[${i}].confidence must be CONFIRMED or UNCERTAIN`);
    if (!EVIDENCE_KIND.test(String(m.evidence))) fail("INVALID_EVIDENCE", `members[${i}].evidence must be an upper-case code`);
    return { productNo, categoryNo: m.categoryNo, confidence: m.confidence, evidence: m.evidence };
  }).sort((a, b) => a.productNo.localeCompare(b.productNo));
  return { sourceName: sourceName.trim(), sourceSha256: String(sourceSha256), note: note?.trim() || null, members: rows };
}

export function importMembershipEvidence(db, promotionId, input, { actor, now = Date.now }) {
  if (!actor) fail("ACTOR_REQUIRED", "actor is required");
  if (!getPromotion(db, promotionId)) fail("NOT_FOUND", "promotion not registered");
  const e = validateMembershipEvidence(input);
  const same = db.prepare("SELECT imported_at FROM membership_evidence WHERE promotion_id = ? AND source_sha256 = ?").get(promotionId, e.sourceSha256);
  if (same) return { imported: false, importedAt: same.imported_at, ...evidenceCounts(e.members) };
  const at = new Date(now()).toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`INSERT INTO membership_evidence (promotion_id, imported_at, actor, source_name, source_sha256, note, member_count, members) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(promotionId, at, actor, e.sourceName, e.sourceSha256, e.note, e.members.length, JSON.stringify(e.members));
    audit(db, promotionId, at, actor, "EVIDENCE_IMPORTED", null, { sourceName: e.sourceName, sourceSha256: e.sourceSha256, ...evidenceCounts(e.members) });
    db.exec("COMMIT");
  } catch (err) { db.exec("ROLLBACK"); throw err; }
  return { imported: true, importedAt: at, ...evidenceCounts(e.members) };
}

function evidenceCounts(members) {
  const byConfidence = {}, byEvidence = {};
  for (const m of members) { byConfidence[m.confidence] = (byConfidence[m.confidence] || 0) + 1; byEvidence[m.evidence] = (byEvidence[m.evidence] || 0) + 1; }
  return { memberCount: members.length, byConfidence, byEvidence };
}

export function latestMembershipEvidence(db, promotionId) {
  const r = db.prepare("SELECT * FROM membership_evidence WHERE promotion_id = ? ORDER BY imported_at DESC LIMIT 1").get(promotionId);
  if (!r) return null;
  const members = JSON.parse(r.members);
  return { importedAt: r.imported_at, actor: r.actor, sourceName: r.source_name, sourceSha256: r.source_sha256, note: r.note, members, ...evidenceCounts(members) };
}

// ---- membership over time (STEP 02-B) ------------------------------------------------------------------------------

const kstStartMs = (day) => Date.parse(`${day}T00:00:00+09:00`);
// A boundary as the span it may lie in: an exact time is the instant itself; a date only is that whole KST day.
const startBand = (p) => (p.startAt ? [Date.parse(p.startAt), Date.parse(p.startAt)] : [kstStartMs(p.startDate), kstStartMs(addDays(p.startDate, 1))]);
const endBand = (p) => (!p.endDate ? null : p.endAt ? [Date.parse(p.endAt), Date.parse(p.endAt)] : [kstStartMs(p.endDate), kstStartMs(addDays(p.endDate, 1))]);
const isoOrNull = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

// ---- category relations (STEP 02-F-R-4) ----------------------------------------------------------------------------

// Two fixed-period promotions on the same root category are REUSED (the later one took the category over at its start),
// INDEPENDENT (both may hold a product at once) or UNVERIFIED. UNVERIFIED is the default and is never stored: no
// relation is assumed. REUSED and INDEPENDENT are set only by a person, with the source they checked.
export const RELATIONS = ["REUSED", "INDEPENDENT", "UNVERIFIED"];
const pair = (a, b) => (a < b ? [a, b] : [b, a]);
export const listRelations = (db) => db.prepare("SELECT * FROM promotion_relations ORDER BY confirmed_at").all().map((r) => ({
  promotionIds: [r.first_id, r.second_id], relation: r.relation, successorId: r.successor_id ?? null,
  predecessorId: r.successor_id ? (r.successor_id === r.first_id ? r.second_id : r.first_id) : null,
  source: r.source, confirmedBy: r.confirmed_by, confirmedAt: r.confirmed_at }));
const relationOf = (relations, a, b) => relations.find((r) => r.promotionIds[0] === pair(a, b)[0] && r.promotionIds[1] === pair(a, b)[1]) || null;
const sharesRoot = (p, q) => q.promotionId !== p.promotionId && q.rootCategoryNo === p.rootCategoryNo && q.operationType !== "EVERGREEN" && q.startDate;

// A reuse hands the category from pred to succ at succ's start: succ must start strictly after pred (a same-day
// start known only by date cannot be ordered) and pred may not be known to end after succ has surely started.
function checkReuse(pred, succ) {
  if (!pred.startDate || !succ.startDate) fail("INVALID_RELATION", "both promotions need a confirmed start");
  const [predFrom, predTo] = startBand(pred), [succFrom, succTo] = startBand(succ);
  if (!(succFrom >= predTo && succFrom > predFrom)) fail("INVALID_RELATION", "the successor must start after the predecessor's start");
  const eb = endBand(pred);
  if (eb && eb[0] > succTo) fail("INVALID_RELATION", "the predecessor's end is after the successor's start");
}

export function setPromotionRelation(db, promotionId, { relatedId, relation, successorId = null, source }, { actor, expectedRevision, relatedExpectedRevision, now = Date.now }) {
  if (!actor) fail("ACTOR_REQUIRED", "actor is required");
  if (!RELATIONS.includes(relation)) fail("INVALID_RELATION", "relation must be REUSED, INDEPENDENT or UNVERIFIED");
  if (typeof source !== "string" || !source.trim()) fail("RELATION_SOURCE_REQUIRED", "a relation needs the source it was checked against");
  if (relatedId === promotionId) fail("INVALID_RELATION", "a promotion has no relation with itself");
  const p = getPromotion(db, promotionId), q = getPromotion(db, relatedId);
  if (!p || !q) fail("NOT_FOUND", "promotion not registered");
  if (p.revision !== expectedRevision || q.revision !== relatedExpectedRevision) fail("REVISION_CONFLICT", "a promotion changed since it was read");
  if (p.rootCategoryNo !== q.rootCategoryNo) fail("INVALID_RELATION", "a relation is only between promotions on the same category");
  if (p.operationType === "EVERGREEN" || q.operationType === "EVERGREEN") fail("INVALID_RELATION", "an EVERGREEN promotion has no period relation");
  const others = listRelations(db).filter((r) => !(r.promotionIds.includes(promotionId) && r.promotionIds.includes(relatedId)));
  if (relation === "REUSED") {
    if (![promotionId, relatedId].includes(successorId)) fail("INVALID_RELATION", "REUSED needs the successor: one of the two promotions");
    const succ = successorId === promotionId ? p : q, pred = successorId === promotionId ? q : p;
    checkReuse(pred, succ);
    const reused = others.filter((r) => r.relation === "REUSED");
    if (reused.some((r) => r.predecessorId === pred.promotionId)) fail("INVALID_RELATION", "the predecessor already handed its category to another promotion");
    if (reused.some((r) => r.successorId === succ.promotionId)) fail("INVALID_RELATION", "the successor already took its category from another promotion");
    // A chain of reuses only runs forward in time; walking it from succ must never come back to pred.
    for (let id = succ.promotionId, n = 0; id && n <= reused.length; n += 1) {
      id = reused.find((r) => r.predecessorId === id)?.successorId ?? null;
      if (id === pred.promotionId) fail("INVALID_RELATION", "the relation would make a cycle");
    }
  } else if (successorId !== null) fail("INVALID_RELATION", "only REUSED has a successor");
  const before = relationOf(listRelations(db), promotionId, relatedId);
  const at = new Date(now()).toISOString();
  const [first, second] = pair(promotionId, relatedId);
  db.prepare("DELETE FROM promotion_relations WHERE first_id = ? AND second_id = ?").run(first, second);
  if (relation !== "UNVERIFIED") {
    db.prepare("INSERT INTO promotion_relations (first_id, second_id, relation, successor_id, source, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(first, second, relation, successorId, source.trim(), actor, at);
  }
  for (const [id, rev] of [[promotionId, expectedRevision], [relatedId, relatedExpectedRevision]]) {
    const changed = db.prepare("UPDATE promotions SET revision = revision + 1, updated_at = ?, updated_by = ? WHERE promotion_id = ? AND revision = ?").run(at, actor, id, rev).changes;
    if (changed !== 1) fail("REVISION_CONFLICT", "a promotion changed since it was read");
    audit(db, id, at, actor, "SET_RELATION", before ?? { relation: "UNVERIFIED" }, { promotionIds: [first, second], relation, successorId, source: source.trim() });
  }
  return relationOf(listRelations(db), promotionId, relatedId) ?? { promotionIds: [first, second], relation: "UNVERIFIED", successorId: null, predecessorId: null, source: source.trim(), confirmedBy: actor, confirmedAt: at };
}

// Every same-category promotion with its relation to this one (UNVERIFIED when none was confirmed).
export function promotionRelations(promotions, relations, promotion) {
  return promotions.filter((q) => sharesRoot(promotion, q)).map((q) => {
    const r = relationOf(relations, promotion.promotionId, q.promotionId);
    return { promotionId: q.promotionId, name: q.name, startDate: q.startDate, startAt: q.startAt, revision: q.revision, relation: r?.relation ?? "UNVERIFIED",
      role: r?.relation === "REUSED" ? (r.successorId === q.promotionId ? "SUCCESSOR" : "PREDECESSOR") : null,
      source: r?.source ?? null, confirmedBy: r?.confirmedBy ?? null, confirmedAt: r?.confirmedAt ?? null };
  });
}

// The first later promotion on the same category that may hold the category from its start: REUSED with this one as
// predecessor, or UNVERIFIED. INDEPENDENT promotions never take it over.
export function successorPromotion(promotions, promotion, relations = []) {
  if (!promotion?.startDate) return null;
  const [, pTo] = startBand(promotion);
  const later = promotions.filter((q) => sharesRoot(promotion, q) && startBand(q)[0] >= pTo)
    .map((q) => ({ q, r: relationOf(relations, promotion.promotionId, q.promotionId) }))
    .filter(({ q, r }) => !r || (r.relation === "REUSED" && r.successorId === q.promotionId))
    .sort((a, b) => startBand(a.q)[0] - startBand(b.q)[0]);
  return later[0] ? { ...later[0].q, relation: later[0].r ? "REUSED" : "UNVERIFIED" } : null;
}
// STEP 02-F-R-5-R: the promotion this one handed its category to by a confirmed REUSED relation (at most one). The
// attribution cap comes from it alone: an UNVERIFIED or INDEPENDENT promotion starting in between never removes it.
const reuseSuccessor = (promotions, promotion, relations) => {
  const r = relations.find((x) => x.relation === "REUSED" && x.predecessorId === promotion.promotionId);
  return r ? promotions.find((q) => q.promotionId === r.successorId) ?? null : null;
};
// From the successor's start the category may show its products: this promotion is not observed any more.
export const categoryReusedBy = (promotions, promotion, nowMs, relations = []) => {
  const next = successorPromotion(promotions, promotion, relations);
  return next && nowMs >= startBand(next)[0] ? next : null;
};

// Pure. Splits time at complete observations into segments whose membership is constant:
//   between two complete reads   in both = OBSERVED_HISTORY; in one only = UNVERIFIED (it changed somewhere in the gap)
//   before the first / after the last read, or with no read at all: the restored evidence if there is one
//     (CONFIRMED = RESTORED_EVIDENCE, UNCERTAIN = UNVERIFIED) and every product of the nearest read it does not cover
//     is UNVERIFIED; with no evidence the nearest read's products are UNVERIFIED (never assumed for that time).
// Observations at or after cutoffMs (the successor's start) are ignored: they show another promotion's products.
// Segments are clipped to [fromMs, toMs). Returns null when there is neither an observation nor evidence.
export function membershipSegments({ observations = [], evidence = null, fromMs, toMs, cutoffMs = Infinity }) {
  const kept = observations.filter((o) => Date.parse(o.observedAt) < cutoffMs).sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
  const ignored = observations.length - kept.length;
  if (!kept.length && !evidence) return { segments: null, ignored };
  const confirmed = new Set((evidence?.members || []).filter((m) => m.confidence === "CONFIRMED").map((m) => String(m.productNo)));
  const listed = new Set((evidence?.members || []).map((m) => String(m.productNo)));
  const outside = (kind, from, to, nearest) => {
    const near = nearest ? [...nearest] : [];
    return evidence
      ? { kind, from, to, observed: new Set(), restored: confirmed, unverified: new Set([...listed].filter((p) => !confirmed.has(p)).concat(near.filter((p) => !listed.has(p)))) }
      : { kind, from, to, observed: new Set(), restored: new Set(), unverified: new Set(near) };
  };
  const raw = [];
  if (!kept.length) raw.push(outside("NO_OBSERVATION", -Infinity, Infinity, null));
  else {
    const at = kept.map((o) => Date.parse(o.observedAt));
    raw.push(outside("BEFORE_FIRST_OBSERVATION", -Infinity, at[0], kept[0].members));
    for (let i = 1; i < kept.length; i += 1) {
      const a = kept[i - 1].members, b = kept[i].members;
      raw.push({ kind: "BETWEEN_OBSERVATIONS", from: at[i - 1], to: at[i], observed: new Set([...a].filter((p) => b.has(p))), restored: new Set(),
        unverified: new Set([...a].filter((p) => !b.has(p)).concat([...b].filter((p) => !a.has(p)))) });
    }
    raw.push(outside("AFTER_LAST_OBSERVATION", at.at(-1), Infinity, kept.at(-1).members));
  }
  const segments = raw.map((s) => ({ ...s, from: Math.max(s.from, fromMs), to: Math.min(s.to, toMs) })).filter((s) => s.from < s.to);
  return { segments, ignored };
}

// STEP 02-F-R-4: each unverified product of a segment has exactly one reason, so no sale is counted under two.
// Priority: a boundary known only by date > an end not known > an unconfirmed category relation > membership.
export const UNVERIFIED_REASONS = ["BOUNDARY_UNCONFIRMED", "END_TIME_UNCONFIRMED", "RELATION_UNVERIFIED", "MEMBERSHIP_UNVERIFIED"];
const cut = (segments, at) => segments.flatMap((s) => (at > s.from && at < s.to ? [{ ...s, to: at }, { ...s, from: at }] : [s]));
const withReasons = (s) => ({ ...s, unverifiedBy: s.unverifiedBy ?? { MEMBERSHIP_UNVERIFIED: s.unverified } });
function demote(s, reason, products = null) {
  const all = [...s.observed, ...s.restored, ...Object.values(s.unverifiedBy).flatMap((set) => [...set])];
  const moved = new Set(all.filter((p) => !products || products.has(p)));
  if (!moved.size) return s;
  const keep = (set) => new Set([...set].filter((p) => !moved.has(p)));
  const rank = (r) => UNVERIFIED_REASONS.indexOf(r);
  const by = {};
  for (const [r, set] of Object.entries(s.unverifiedBy)) {
    const stay = rank(r) < rank(reason) ? set : keep(set);
    if (stay.size) by[r] = stay;
  }
  // A product already held by a stronger reason keeps it.
  const stronger = new Set(Object.entries(by).filter(([r]) => rank(r) < rank(reason)).flatMap(([, set]) => [...set]));
  by[reason] = new Set([...(by[reason] || []), ...[...moved].filter((p) => !stronger.has(p))]);
  const unverified = new Set(Object.values(by).flatMap((set) => [...set]));
  return { ...s, observed: keep(s.observed), restored: keep(s.restored), unverified, unverifiedBy: by };
}

// Membership segments of a registered promotion, with its attribution window:
//   start   exact time: from that instant. Date only: that whole KST day is BOUNDARY_UNCONFIRMED.
//   end     exact time: up to it (exclusive). Date only: that whole day is BOUNDARY_UNCONFIRMED.
//   cap     REUSED: the successor's start ends attribution the same way (the end itself is not changed).
//   ended   ENDED_TIME_UNCONFIRMED without an end or cap: confirmed up to the last complete observation only;
//           after it END_TIME_UNCONFIRMED.
//   shared  an UNVERIFIED same-category promotion: while both may run, products listed in both are RELATION_UNVERIFIED.
export function promotionMembershipTimeline(db, promotionId) {
  const promotion = getPromotion(db, promotionId);
  if (!promotion) return null;
  const promotions = listPromotions(db), relations = listRelations(db);
  const membersOf = (id) => db.prepare("SELECT observed_at, set_hash FROM membership_observations WHERE promotion_id = ? AND completeness = 'COMPLETE' ORDER BY observed_at")
    .all(id).map((o) => ({ observedAt: o.observed_at, members: new Set(setMembers(db, o.set_hash).keys()) }));
  const observations = membersOf(promotionId);
  const evidence = latestMembershipEvidence(db, promotionId);
  const related = promotionRelations(promotions, relations, promotion);
  const view = { promotion, relations: related, observationCount: observations.length,
    evidence: evidence && { importedAt: evidence.importedAt, sourceName: evidence.sourceName, sourceSha256: evidence.sourceSha256, memberCount: evidence.memberCount,
      byConfidence: evidence.byConfidence, byEvidence: evidence.byEvidence } };
  if (!promotion.startDate) return { ...view, successor: null, fromMs: null, toMs: null, cutoffMs: null, confirmedFromMs: null, confirmedToMs: null, attributionCap: null,
    lastCompleteAt: null, segments: null, ignoredObservations: 0 };
  // Two separate limits: the observation cutoff (the first later promotion that may show its products in the category,
  // REUSED or UNVERIFIED) and the attribution cap (the confirmed reuse successor's start only).
  const next = successorPromotion(promotions, promotion, relations);
  const reuse = reuseSuccessor(promotions, promotion, relations);
  const [fromMs, confirmedFromMs] = startBand(promotion);
  const cap = reuse ? startBand(reuse) : null;
  const cutoffMs = Math.min(next ? startBand(next)[0] : Infinity, cap ? cap[0] : Infinity);
  const kept = observations.filter((o) => Date.parse(o.observedAt) < cutoffMs);
  const lastCompleteMs = kept.length ? Date.parse(kept.at(-1).observedAt) : null;
  const eb = endBand(promotion);
  let confirmedToMs = Infinity, toMs = Infinity, afterReason = "BOUNDARY_UNCONFIRMED";
  if (eb) [confirmedToMs, toMs] = eb;
  if (cap) { confirmedToMs = Math.min(confirmedToMs, cap[0]); toMs = Math.min(toMs, cap[1]); }
  if (!eb && !cap && promotion.endState === "ENDED_TIME_UNCONFIRMED") {
    confirmedToMs = Math.max(confirmedFromMs, lastCompleteMs ?? -Infinity);
    afterReason = "END_TIME_UNCONFIRMED";
  }
  confirmedToMs = Math.max(confirmedToMs, confirmedFromMs);
  const { segments: raw, ignored } = membershipSegments({ observations, evidence, fromMs, toMs, cutoffMs });
  let segments = null;
  if (raw) {
    segments = cut(cut(raw, confirmedFromMs), confirmedToMs).map(withReasons)
      .map((s) => (s.to <= confirmedFromMs ? demote(s, "BOUNDARY_UNCONFIRMED") : s.from >= confirmedToMs ? demote(s, afterReason) : s));
    for (const q of promotions.filter((x) => sharesRoot(promotion, x) && !relationOf(relations, promotionId, x.promotionId))) {
      // q may run from its start to its end, or to its own confirmed reuse successor's start (it cannot run past it).
      const qReuse = reuseSuccessor(promotions, q, relations);
      const qFrom = startBand(q)[0], qTo = Math.min(endBand(q)?.[1] ?? Infinity, qReuse ? startBand(qReuse)[1] : Infinity);
      const qProducts = new Set([...membersOf(q.promotionId).flatMap((o) => [...o.members]),
        ...(latestMembershipEvidence(db, q.promotionId)?.members || []).map((m) => String(m.productNo))]);
      segments = cut(cut(segments, qFrom), qTo).map((s) => (s.from >= qFrom && s.to <= qTo ? demote(s, "RELATION_UNVERIFIED", qProducts) : s));
    }
  }
  return { ...view, successor: next ? { promotionId: next.promotionId, name: next.name, startDate: next.startDate, startAt: next.startAt, relation: next.relation } : null,
    fromMs, toMs, cutoffMs, confirmedFromMs, confirmedToMs,
    attributionCap: cap ? { at: isoOrNull(cap[0]), precision: reuse.startAt ? "TIME" : "DAY", basis: "REUSED_SUCCESSOR_START", successorId: reuse.promotionId } : null,
    lastCompleteAt: isoOrNull(lastCompleteMs), segments, ignoredObservations: ignored };
}

// ---- banners and results -----------------------------------------------------------------------------------------

// banner_id is the GA4 banner key: <pc|mobile>:<cate_no>:<file>. Linked to a promotion through its category tree.
export function recordBannerSighting(db, { bannerId, seenAt, source }) {
  const m = /^(pc|mobile):(\d{1,10}):([A-Za-z0-9_.-]{1,70})$/.exec(String(bannerId));
  if (!m) fail("INVALID_BANNER", "bannerId must be <pc|mobile>:<cate_no>:<file>");
  db.prepare(`INSERT INTO banners (banner_id, device, category_no, creative, first_seen_at, last_seen_at, source) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (banner_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`).run(bannerId, m[1], Number(m[2]), m[3], seenAt, seenAt, source);
}

// Results are appended as new revisions, never overwritten. metric_basis keeps the two revenue figures apart.
export function saveResult(db, { promotionId, point, metricBasis, calcVersion, asOf, periodSince, periodUntil, completeness, unverified = [], payload }) {
  if (!RESULT_POINTS.some(([p]) => p === point)) fail("INVALID_POINT", "point must be CLOSE, D+7 or D+14");
  if (!METRIC_BASES.includes(metricBasis)) fail("INVALID_METRIC_BASIS", `metricBasis must be one of ${METRIC_BASES.join(", ")}`);
  if (!["COMPLETE", "PARTIAL", "UNAVAILABLE"].includes(completeness)) fail("INVALID_COMPLETENESS", "completeness");
  const text = JSON.stringify(payload);
  const revision = (db.prepare("SELECT MAX(revision) AS r FROM results WHERE promotion_id = ? AND point = ? AND metric_basis = ? AND calc_version = ?")
    .get(promotionId, point, metricBasis, calcVersion).r ?? 0) + 1;
  db.prepare(`INSERT INTO results (promotion_id, point, metric_basis, calc_version, revision, as_of, period_since, period_until, completeness, unverified, payload, payload_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(promotionId, point, metricBasis, calcVersion, revision, asOf, periodSince, periodUntil, completeness,
    JSON.stringify(unverified), text, createHash("sha256").update(text).digest("hex"));
  return revision;
}

// ---- read model ----------------------------------------------------------------------------------------------------

// Everything the page needs for one promotion, each state spelled out: a period, membership or collection that is not
// confirmed never reads like a confirmed one.
export function promotionDetail(db, promotionId, nowMs) {
  const promotion = getPromotion(db, promotionId);
  if (!promotion) return null;
  const today = kstDay(nowMs);
  const { status, endOpen } = promotionStatus(promotion, today, nowMs);
  const history = membershipHistory(db, promotionId);
  const categories = db.prepare("SELECT category_no, parent_no, name, depth, first_seen_at, last_seen_at FROM promotion_categories WHERE promotion_id = ? ORDER BY depth, category_no")
    .all(promotionId).map((c) => ({ categoryNo: c.category_no, parentNo: c.parent_no, name: c.name, depth: c.depth, firstSeenAt: c.first_seen_at, lastSeenAt: c.last_seen_at }));
  const categoryNos = new Set([promotion.rootCategoryNo, ...categories.map((c) => c.categoryNo)]);
  const banners = db.prepare("SELECT * FROM banners ORDER BY device, banner_id").all().filter((b) => categoryNos.has(b.category_no))
    .map((b) => ({ bannerId: b.banner_id, device: b.device, categoryNo: b.category_no, creative: b.creative, firstSeenAt: b.first_seen_at, lastSeenAt: b.last_seen_at }));
  const results = db.prepare("SELECT * FROM results WHERE promotion_id = ? ORDER BY point, metric_basis, calc_version, revision").all(promotionId)
    .map((r) => ({ point: r.point, metricBasis: r.metric_basis, calcVersion: r.calc_version, revision: r.revision, asOf: r.as_of, periodSince: r.period_since,
      periodUntil: r.period_until, completeness: r.completeness, unverified: JSON.parse(r.unverified), payload: JSON.parse(r.payload) }));
  const policy = observationPolicy(promotion, nowMs, history.lastObservation?.at ?? null);
  const promotions = listPromotions(db), relations = listRelations(db);
  const reusedBy = categoryReusedBy(promotions, promotion, nowMs, relations);
  const evidence = latestMembershipEvidence(db, promotionId);
  const membershipState = !history.firstCompleteAt ? "NOT_OBSERVED"
    : promotion.startDate && kstDay(Date.parse(history.firstCompleteAt)) > promotion.startDate ? "HISTORY_MISSING_BEFORE_FIRST_OBSERVATION" : "OBSERVED";
  const collectionState = !history.lastObservation ? "NONE"
    : history.lastObservation.completeness !== "COMPLETE" ? "INCOMPLETE"
      : policy.everyMs !== null && nowMs - Date.parse(history.lastCompleteAt) > 2 * policy.everyMs ? "STALE" : "COMPLETE";
  return {
    promotion: { ...promotion, status, endOpen, operationState: promotionEndState(promotion, status) },
    defaultPeriod: defaultPeriod(promotion, today, nowMs),
    relations: promotionRelations(promotions, relations, promotion),
    states: {
      period: promotion.startDate ? (promotion.endDate ? "CONFIRMED" : "END_UNCONFIRMED") : "UNCONFIRMED",
      startPrecision: promotion.startPrecision, endPrecision: promotion.endPrecision,
      membership: membershipState,
      membershipHistoryFrom: history.firstCompleteAt,
      collection: collectionState,
      // STEP 02-B: a later promotion on the same root has started, so this one is no longer observed.
      // STEP 02-F-R-4: relation REUSED, or UNVERIFIED (the category may already show the later promotion's products).
      categoryReusedBy: reusedBy ? { promotionId: reusedBy.promotionId, name: reusedBy.name, startDate: reusedBy.startDate, relation: reusedBy.relation } : null
    },
    evidence: evidence && { importedAt: evidence.importedAt, sourceName: evidence.sourceName, sourceSha256: evidence.sourceSha256, note: evidence.note,
      memberCount: evidence.memberCount, byConfidence: evidence.byConfidence, byEvidence: evidence.byEvidence },
    observation: { policy, ...history },
    categories, banners,
    resultSchedule: resultSchedule(promotion),
    results,
    collectionRuns: { membership: recentCollectionRuns(db, "MEMBERSHIP", promotionId, 5).map(runRow), banners: recentCollectionRuns(db, "BANNERS", null, 5).map(runRow) }
  };
}

export function promotionList(db, nowMs) {
  const order = { ACTIVE: 0, UPCOMING: 1, PERIOD_UNCONFIRMED: 2, ENDED: 3 };
  return listPromotions(db).map((p) => {
    const d = promotionDetail(db, p.promotionId, nowMs);
    return { promotionId: p.promotionId, name: p.name, rootCategoryNo: p.rootCategoryNo, startDate: p.startDate, endDate: p.endDate, operationType: p.operationType,
      startAt: p.startAt, endAt: p.endAt, endState: p.endState, operationState: d.promotion.operationState,
      status: d.promotion.status, endOpen: d.promotion.endOpen, defaultPeriod: d.defaultPeriod, states: d.states };
  }).sort((a, b) => order[a.status] - order[b.status] || String(b.startDate ?? "").localeCompare(String(a.startDate ?? "")));
}

// ---- collection runs (STEP 03-D-D) -----------------------------------------------------------------------------------

// A run row is written RUNNING before any read and closed after it, so a run cut short by a restart stays visible
// (finished_at null) and counts as a failed attempt instead of being forgotten.
export function startCollectionRun(db, { kind, promotionId = null, startedAt }) {
  return Number(db.prepare("INSERT INTO collection_runs (kind, promotion_id, started_at, status) VALUES (?, ?, ?, 'RUNNING')")
    .run(kind, promotionId, startedAt).lastInsertRowid);
}
export function finishCollectionRun(db, runId, { finishedAt, status, cafe24Calls = null, errorCode = null }) {
  db.prepare("UPDATE collection_runs SET finished_at = ?, status = ?, cafe24_calls = ?, error_code = ? WHERE rowid = ?").run(finishedAt, status, cafe24Calls, errorCode, runId);
}
const runRow = (r) => ({ kind: r.kind, startedAt: r.started_at, finishedAt: r.finished_at, status: r.status, cafe24Calls: r.cafe24_calls, errorCode: r.error_code });
export const recentCollectionRuns = (db, kind, promotionId = null, limit = 5) => db.prepare(
  "SELECT rowid AS runId, * FROM collection_runs WHERE kind = ? AND promotion_id IS ? ORDER BY started_at DESC, rowid DESC LIMIT ?").all(kind, promotionId, limit);
