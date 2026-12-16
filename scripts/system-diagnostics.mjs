// SAMPLAS SYSTEM DIRECTOR STEP 2: read-only system diagnostics.
//
// A fixed set of named checks over the server's own state. Nothing here runs a command, SQL text, file path, URL or
// environment-variable name taken from a caller: the work folder, the loopback port and the environment are given by
// the server when the engine is created, and every file and route is fixed in this module.
//
//   health        Render commit, Node version, uptime, persistent disk, free space
//   database      PROMOTION ANALYTICS store: integrity, schema, row counts, logical hash, BASELINE, snapshot count
//   backups       promotion-analytics/backups/*.sqlite: integrity, schema, logical hash, comparison with the store
//   schedulers    Weekly Work Report and Weekly Performance PDF: config and last run state (no tick is ever called)
//   promotionApi  the four GET /api/promotion-analytics routes over loopback; observation only with observe: true
//
// Read only: the store and backups are opened with openAnalyticsStoreReadOnly (no init, migration, VACUUM,
// checkpoint or write). Results are returned, never written to disk. Maintenance (writing) actions do not belong here.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync, statfsSync, existsSync, accessSync, constants } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { analyticsStorePath, openAnalyticsStoreReadOnly, STORE_TABLES, SCHEMA_VERSION, baselineMemberCounts } from "./promotion-analytics.mjs";

export const DIAGNOSTICS = ["health", "database", "backups", "schedulers", "promotionApi"];
export const RESULTS = ["PASS", "FAIL", "UNAVAILABLE", "SKIPPED"];
// Logical hash (v1): SHA-256 of JSON [table rows as JSON strings, sorted] for STORE_TABLES in their fixed order. It is
// the formula of test/promotion-dashboard-api.test.mjs (before/after checks of STEP 5-B); it does not depend on page
// layout, WAL state or row order, so a VACUUM INTO backup with the same rows has the same hash.
export const LOGICAL_HASH_METHOD = "logical-v1: sha256(JSON.stringify(STORE_TABLES.map(t => rows(t).map(JSON.stringify).sort())))";
export const LIMITS = { maxRows: 500_000, maxBackups: 20, maxBackupBytes: 512 * 1024 * 1024, maxResultBytes: 64 * 1024,
  timeoutMs: 30_000, apiTimeoutMs: 15_000, observationTimeoutMs: 125_000 };
const BACKUP_NAME = /^promotion-analytics-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.sqlite$/;
const CAMPAIGN_ID = /^[A-Za-z0-9_-]{3,64}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;
const RUN_WEEK = /^\d{4}-\d{2}-\d{2}$/;
const SCHEDULERS = [
  { name: "weeklyWorkReport", dir: "weekly-work-report", template: "template.xlsx" },
  { name: "weeklyPerformancePdf", dir: "weekly-performance-report", template: null }
];
// Known failure codes of the two schedulers (the leading token of the stored message). Anything else is OTHER; the
// stored message itself (it can name files or folders) is never returned.
const ERROR_CODES = ["template_sha256_mismatch", "report_validation_failed", "uploaded_file_hash_mismatch", "pdf_validation_failed",
  "uploaded_file_check_failed", "data_incomplete", "dropbox_download", "conflict", "ENOENT"];

const sha256 = v => createHash("sha256").update(v).digest("hex");
const inside = (child, parent) => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };
const isoOrNull = v => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
const intOrNull = v => (Number.isInteger(v) ? v : null);

class DiagnosticError extends Error {
  constructor(code) { super(code); this.code = code; }
}

function check(name, result, detail = {}) { return { name, result, ...detail }; }

function summarize(checks) {
  const results = checks.map(c => c.result);
  const result = results.includes("FAIL") ? "FAIL" : results.includes("UNAVAILABLE") ? "UNAVAILABLE"
    : results.every(r => r === "SKIPPED") ? "SKIPPED" : "PASS";
  // A SKIPPED check was read (e.g. a disabled scheduler); only UNAVAILABLE lowers completeness.
  const missing = results.filter(r => r === "UNAVAILABLE").length;
  const completeness = !missing ? "COMPLETE" : missing === results.length ? "UNAVAILABLE" : "PARTIAL";
  return { result, completeness };
}

// ---- A. health ---------------------------------------------------------------------------------------------------
function health({ workDir, env, persistentRoot, statfs }) {
  const checks = [];
  const commit = String(env.RENDER_GIT_COMMIT ?? "");
  checks.push(check("gitCommit", COMMIT.test(commit) ? "PASS" : "UNAVAILABLE", { value: COMMIT.test(commit) ? commit : null }));
  checks.push(check("node", "PASS", { value: process.version }));
  checks.push(check("uptime", "PASS", { seconds: Math.round(process.uptime()) }));
  let exists = false;
  try { exists = statSync(workDir).isDirectory(); } catch { /* absent */ }
  let readable = false;
  if (exists) { try { accessSync(workDir, constants.R_OK); readable = true; } catch { /* not readable */ } }
  let onPersistentDisk = null;
  if (persistentRoot && exists) {
    try { onPersistentDisk = inside(realpathSync(workDir), realpathSync(persistentRoot)); } catch { onPersistentDisk = false; }
  }
  checks.push(check("storage", !exists || !readable ? "FAIL" : onPersistentDisk === false ? "FAIL" : "PASS",
    { workDirExists: exists, workDirReadable: readable, onPersistentDisk }));
  try {
    const s = statfs(workDir);
    const freeBytes = Number(s.bavail) * Number(s.bsize), totalBytes = Number(s.blocks) * Number(s.bsize);
    checks.push(check("disk", freeBytes >= 100 * 1024 * 1024 ? "PASS" : "FAIL", { freeBytes, totalBytes }));
  } catch { checks.push(check("disk", "UNAVAILABLE")); }
  return { checks };
}

// ---- B. database -------------------------------------------------------------------------------------------------
// Reads one SQLite file. Never returns a row: only counts and hashes.
function inspectStore(path) {
  let db;
  try { db = openAnalyticsStoreReadOnly(path); } catch (e) {
    if (e?.code === "NOT_FOUND") return { status: "MISSING" };
    if (e?.code === "CONFLICT") return { status: "SCHEMA_MISMATCH", schemaVersion: headerVersion(path) };
    return { status: "UNREADABLE" };
  }
  try {
    const integrity = db.prepare("PRAGMA integrity_check").all().map(r => Object.values(r)[0]);
    const integrityOk = integrity.length === 1 && integrity[0] === "ok";
    const schemaVersion = db.prepare("PRAGMA user_version").get().user_version;
    const schemaSql = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all()
      .map(r => `${r.type}:${r.name}:${String(r.sql ?? "").replace(/\s+/g, " ").trim()}`);
    const rowCounts = {};
    const rowSets = {};
    let total = 0;
    for (const t of STORE_TABLES) {
      rowCounts[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
      total += rowCounts[t];
    }
    if (total > LIMITS.maxRows) return { status: "TOO_LARGE", integrityOk, schemaVersion, rowCounts };
    for (const t of STORE_TABLES) rowSets[t] = db.prepare(`SELECT * FROM ${t}`).all().map(r => JSON.stringify(r)).sort();
    const logicalHash = sha256(JSON.stringify(STORE_TABLES.map(t => rowSets[t])));
    const tableHashes = Object.fromEntries(STORE_TABLES.map(t => [t, sha256(JSON.stringify(rowSets[t]))]));
    const tableCount = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get().n;
    return { status: "OK", integrityOk, schemaVersion, schemaHash: sha256(schemaSql.join("\n")), tableCount, rowCounts,
      logicalHash, tableHashes, rowSets, baseline: baselineSummary(db) };
  } catch {
    return { status: "UNREADABLE" };
  } finally { db.close(); }
}

// SQLite header: user_version at byte 60. Read without opening the database.
function headerVersion(path) {
  try {
    const head = readFileSync(path).subarray(0, 64);
    return head.length === 64 && head.toString("latin1", 0, 16) === "SQLite format 3\0" ? head.readUInt32BE(60) : null;
  } catch { return null; }
}

// Per campaign: first BASELINE revision, initial BUYER / NON_BUYER / UNVERIFIED, performance snapshot count. Campaign
// IDs are operator-chosen labels (no member or order data).
function baselineSummary(db) {
  return db.prepare("SELECT campaign_id FROM campaigns ORDER BY campaign_id").all().map(({ campaign_id: id }) => {
    const first = db.prepare("SELECT MIN(revision) AS r, COUNT(*) AS n FROM snapshots WHERE campaign_id = ? AND point = 'BASELINE' AND calc_version = 'baseline-v1'").get(id);
    const perf = db.prepare("SELECT COUNT(*) AS n FROM snapshots WHERE campaign_id = ? AND point <> 'BASELINE'").get(id).n;
    return { campaignId: id, baselineRevision: first.n ? first.r : null, baselineRevisionCount: first.n,
      initialMemberStatus: baselineMemberCounts(db, id, "baseline-v1", "initial"), performanceSnapshotCount: perf };
  });
}

const publicStore = s => {
  const { rowSets, ...rest } = s;
  return rest;
};

// The analytics folder and the store file must be real entries (as the ops preflight requires), so a symbolic link
// cannot point the read at another file.
function isLink(path) { try { return lstatSync(path).isSymbolicLink(); } catch { return false; } }

function database({ workDir }) {
  const storePath = analyticsStorePath(workDir);
  if (isLink(join(workDir, "promotion-analytics")) || isLink(storePath)) return { checks: [check("store", "FAIL", { status: "SYMLINK_REFUSED" })], store: { status: "SYMLINK_REFUSED" } };
  const s = inspectStore(storePath);
  const checks = [];
  if (s.status === "MISSING") checks.push(check("store", "UNAVAILABLE", { status: "MISSING" }));
  else if (s.status === "SCHEMA_MISMATCH") checks.push(check("store", "FAIL", { status: "SCHEMA_MISMATCH", schemaVersion: s.schemaVersion, expected: SCHEMA_VERSION }));
  else if (s.status !== "OK") checks.push(check("store", s.status === "TOO_LARGE" ? "UNAVAILABLE" : "FAIL", { status: s.status }));
  else {
    checks.push(check("integrity", s.integrityOk ? "PASS" : "FAIL"));
    checks.push(check("schema", s.schemaVersion === SCHEMA_VERSION ? "PASS" : "FAIL", { schemaVersion: s.schemaVersion, schemaHash: s.schemaHash, tableCount: s.tableCount }));
    checks.push(check("rows", "PASS", { rowCounts: s.rowCounts, logicalHash: s.logicalHash, hashMethod: LOGICAL_HASH_METHOD }));
    // A campaign without a BASELINE yet (e.g. DRAFT) is reported as null revision, not as a failure.
    checks.push(check("baseline", "PASS", { campaigns: s.baseline }));
  }
  return { checks, store: s };
}

// ---- C. backups --------------------------------------------------------------------------------------------------
// Compares a backup with the store by rows: SAME; SOURCE_AHEAD (the store only has extra rows, the normal state after
// later imports, snapshots or BASELINE revisions); CHANGED (a backup row is no longer in the store: an update such as
// a campaign edit, or a deletion, to be reviewed).
function compareRows(backup, store) {
  if (backup.logicalHash === store.logicalHash) return { relation: "SAME" };
  const tables = {};
  let removed = 0;
  for (const t of STORE_TABLES) {
    const a = new Set(backup.rowSets[t]), b = new Set(store.rowSets[t]);
    const onlyBackup = [...a].filter(r => !b.has(r)).length, onlyStore = [...b].filter(r => !a.has(r)).length;
    if (onlyBackup || onlyStore) tables[t] = { onlyInBackup: onlyBackup, onlyInStore: onlyStore };
    removed += onlyBackup;
  }
  // SOURCE_AHEAD states only that rows were added after the backup; whether those rows are right is not checked here.
  return removed ? { relation: "CHANGED", tables } : { relation: "SOURCE_AHEAD", tables, addedRowsVerified: false };
}

function backups({ workDir }, store = null) {
  const analyticsDir = join(workDir, "promotion-analytics");
  const dir = join(analyticsDir, "backups");
  const checks = [];
  let dirStat;
  try { dirStat = lstatSync(dir); } catch { return { checks: [check("backupFolder", "UNAVAILABLE", { status: "MISSING" })] }; }
  // The folder itself must be a real folder inside the analytics folder (no symbolic link to elsewhere).
  let real = false;
  try { real = !lstatSync(analyticsDir).isSymbolicLink() && dirStat.isDirectory() && !dirStat.isSymbolicLink() && inside(realpathSync(dir), realpathSync(analyticsDir)); } catch { /* not real */ }
  if (!real) return { checks: [check("backupFolder", "FAIL", { status: "NOT_A_REAL_FOLDER" })] };
  const names = readdirSync(dir);
  const ignored = names.filter(n => !BACKUP_NAME.test(n)).length;
  const candidates = names.filter(n => BACKUP_NAME.test(n)).sort().reverse();
  const source = store ?? database({ workDir }).store;
  const list = [];
  for (const name of candidates.slice(0, LIMITS.maxBackups)) {
    const path = join(dir, name);
    let st;
    try { st = lstatSync(path); } catch { continue; }
    const createdAt = new Date(name.slice(20, 30) + "T" + name.slice(31, 43).replace(/^(\d{2})-(\d{2})-(\d{2})-(\d{3})$/, "$1:$2:$3.$4") + "Z").toISOString();
    const entry = { name, createdAt, modifiedAt: new Date(st.mtimeMs).toISOString(), bytes: st.size };
    if (st.isSymbolicLink() || !st.isFile()) { list.push(check(name, "FAIL", { ...entry, status: "NOT_A_REGULAR_FILE" })); continue; }
    if (st.size > LIMITS.maxBackupBytes) { list.push(check(name, "UNAVAILABLE", { ...entry, status: "TOO_LARGE" })); continue; }
    const b = inspectStore(path);
    if (b.status !== "OK") { list.push(check(name, b.status === "SCHEMA_MISMATCH" ? "FAIL" : "UNAVAILABLE", { ...entry, status: b.status })); continue; }
    const cmp = source.status === "OK" ? compareRows(b, source) : { relation: "STORE_UNAVAILABLE" };
    // FAIL only for a damaged backup or a different schema. The relation to the store is information: SOURCE_AHEAD is the
    // normal state after later writes; CHANGED (backup rows no longer in the store, e.g. a campaign edit) needs a look.
    list.push(check(name, !b.integrityOk || (source.status === "OK" && b.schemaHash !== source.schemaHash) ? "FAIL" : "PASS",
      { ...entry, status: "OK", integrityOk: b.integrityOk, schemaVersion: b.schemaVersion, schemaHash: b.schemaHash,
        logicalHash: b.logicalHash, rowCounts: b.rowCounts, comparedWithStore: cmp }));
  }
  checks.push(check("backupFolder", "PASS", { backupCount: candidates.length, listed: list.length, ignoredEntries: ignored }));
  // Backups past the limit are not read, so the folder as a whole is not fully checked.
  if (candidates.length > LIMITS.maxBackups) checks.push(check("backupLimit", "UNAVAILABLE", { status: "NOT_ALL_READ", read: LIMITS.maxBackups, notRead: candidates.length - LIMITS.maxBackups }));
  if (!candidates.length) checks.push(check("backups", "UNAVAILABLE", { status: "NO_BACKUP" }));
  checks.push(...list);
  return { checks };
}

// ---- D. schedulers -----------------------------------------------------------------------------------------------
// Next Sunday 18:00 KST (the due time of both schedulers) at or after now.
function nextSundayRun(now) {
  const k = new Date(now.getTime() + 9 * 3600e3);
  const day = new Date(Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate(), 18 - 9));
  let t = day.getTime() + ((7 - k.getUTCDay()) % 7) * 86400e3;
  if (t < now.getTime()) t += 7 * 86400e3;
  return new Date(t).toISOString();
}

function readJsonSafe(path) {
  try { if (lstatSync(path).isSymbolicLink()) return { error: "SYMLINK" }; } catch { return { missing: true }; }
  try { return { value: JSON.parse(readFileSync(path, "utf8")) }; } catch { return { error: "UNREADABLE" }; }
}

function errorCode(message) {
  const m = String(message ?? "");
  return ERROR_CODES.find(c => m.startsWith(c) || (c === "conflict" && /conflict|409/i.test(m))) ?? "OTHER";
}

function schedulerStatus({ workDir }, spec, now) {
  const dir = join(workDir, spec.dir);
  const out = { name: spec.name };
  try { if (lstatSync(dir).isSymbolicLink()) return check(spec.name, "FAIL", { status: "NOT_A_REAL_FOLDER" }); } catch { /* absent: config missing below */ }
  const cfg = readJsonSafe(join(dir, "config.json"));
  out.configExists = !cfg.missing;
  if (cfg.error) return check(spec.name, "FAIL", { ...out, status: "CONFIG_UNREADABLE" });
  const config = cfg.value && typeof cfg.value === "object" ? cfg.value : null;
  out.enabled = config ? config.enabled === true : false;
  out.requiredConfig = config ? { dropboxDir: typeof config.dropboxDir === "string" && config.dropboxDir.length > 0,
    filePrefix: typeof config.filePrefix === "string" && config.filePrefix.length > 0 } : null;
  out.startWeek = config && RUN_WEEK.test(String(config.startWeek ?? "")) ? config.startWeek : null;
  if (spec.template) {
    const p = join(dir, spec.template);
    let template = "MISSING";
    try {
      const st = lstatSync(p);
      if (st.isSymbolicLink() || !st.isFile()) template = "NOT_A_REGULAR_FILE";
      else if (!config?.templateSha256) template = "PRESENT_UNPINNED";
      else template = sha256(readFileSync(p)) === config.templateSha256 ? "MATCHES_PIN" : "PIN_MISMATCH";
    } catch { /* missing */ }
    out.template = template;
  }
  try { lstatSync(join(dir, ".lock")); out.running = true; } catch { out.running = false; }
  // Latest week with a state file (runs/YYYY-MM-DD/state.json); names are checked, never taken from a caller.
  let weeks = [];
  if (!isLink(join(dir, "runs"))) {
    try { weeks = readdirSync(join(dir, "runs")).filter(w => RUN_WEEK.test(w) && !isLink(join(dir, "runs", w))).sort(); } catch { /* none */ }
  }
  let last = null;
  for (const w of weeks.reverse()) {
    const s = readJsonSafe(join(dir, "runs", w, "state.json"));
    if (s.value) { last = s.value; break; }
  }
  if (last) {
    const attempts = Array.isArray(last.attempts) ? last.attempts : [];
    const lastAttempt = attempts.at(-1) ?? null;
    out.lastRun = {
      week: RUN_WEEK.test(String(last.since)) ? { since: last.since, until: RUN_WEEK.test(String(last.until)) ? last.until : null } : null,
      state: ["PENDING", "GENERATED", "UPLOADED", "SKIPPED_EXISTS", "FAILED_FINAL"].includes(last.state) ? last.state : "UNKNOWN",
      success: last.state === "UPLOADED",
      failedAttempts: attempts.length,
      lastAttemptAt: isoOrNull(lastAttempt?.at), lastErrorCode: lastAttempt ? errorCode(lastAttempt.error) : null,
      generatedAt: isoOrNull(last.generatedAt), uploadedAt: isoOrNull(last.uploadedAt), verifiedAt: isoOrNull(last.verifiedAt),
      nextAttemptAt: ["PENDING", "GENERATED"].includes(last.state) ? isoOrNull(last.nextAttemptAt) : null,
      pages: intOrNull(last.pages), dataComplete: typeof last.complete === "boolean" ? last.complete : null,
      sources: last.sources && typeof last.sources === "object"
        ? Object.fromEntries(["meta", "naver", "instagram"].filter(k => last.sources[k]).map(k => [k, String(last.sources[k].status ?? "UNKNOWN").slice(0, 20)])) : null
    };
  }
  out.nextScheduledRun = out.enabled ? nextSundayRun(now) : null;
  // status: DISABLED / CONFIG_INCOMPLETE / NO_STATE / RETRY_WAITING / SUCCEEDED / SKIPPED_EXISTS / FAILED_FINAL.
  const configOk = out.enabled && out.requiredConfig?.dropboxDir && out.requiredConfig?.filePrefix;
  if (!out.configExists) out.status = "CONFIG_MISSING";
  else if (!out.enabled) out.status = "DISABLED";
  else if (!configOk) out.status = "CONFIG_INCOMPLETE";
  else if (!last) out.status = "NO_STATE";
  else if (last.state === "UPLOADED") out.status = "SUCCEEDED";
  else if (last.state === "SKIPPED_EXISTS") out.status = "SKIPPED_EXISTS";
  else if (last.state === "FAILED_FINAL") out.status = "FAILED_FINAL";
  else out.status = out.lastRun.failedAttempts ? "RETRY_WAITING" : "IN_PROGRESS";
  const result = ["CONFIG_MISSING", "DISABLED"].includes(out.status) ? "SKIPPED"
    : ["CONFIG_INCOMPLETE", "FAILED_FINAL"].includes(out.status) || (spec.template && configOk && out.template !== "MATCHES_PIN" && out.template !== "PRESENT_UNPINNED") ? "FAIL"
    : "PASS";
  return check(spec.name, result, out);
}

function schedulers(ctx) {
  const now = ctx.now();
  return { checks: SCHEDULERS.map(spec => schedulerStatus(ctx, spec, now)) };
}

// ---- E. promotion API --------------------------------------------------------------------------------------------
// Only the server's own loopback address and the four fixed routes; no redirect is followed.
async function callApi(ctx, path, timeoutMs, runSignal) {
  if (runSignal?.aborted) throw new DiagnosticError("DIAGNOSTIC_TIMEOUT");
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // The run's timeout also cancels the call in flight (the whole diagnostic stops, not only its answer).
  const stop = () => controller.abort();
  runSignal?.addEventListener("abort", stop, { once: true });
  try {
    const res = await ctx.fetchImpl(`http://127.0.0.1:${ctx.port}${path}`, { method: "GET", redirect: "manual", signal: controller.signal, headers: { accept: "application/json" } });
    const ms = Date.now() - started;
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    return { status: res.status, ms, body: body && typeof body === "object" ? body : null };
  } catch (e) {
    return { status: null, ms: Date.now() - started, body: null, error: e?.name === "AbortError" ? "TIMEOUT" : "NETWORK" };
  } finally { clearTimeout(timer); runSignal?.removeEventListener("abort", stop); }
}

const callSummary = r => ({ httpStatus: r.status, ms: r.ms, ok: r.body?.ok === true, error: r.error ?? (typeof r.body?.error === "string" ? r.body.error.slice(0, 40) : null),
  completeness: typeof r.body?.meta?.completeness === "string" ? r.body.meta.completeness : null });

async function promotionApi(ctx, { campaignId, observe }, signal) {
  if (!Number.isInteger(ctx.port) || ctx.port < 1 || ctx.port > 65535) return { checks: [check("loopback", "UNAVAILABLE", { status: "PORT_NOT_SET" })] };
  const P = "/api/promotion-analytics/campaigns";
  const checks = [];
  const before = database(ctx).store, beforeBackups = backupHashes(ctx);
  const list = await callApi(ctx, P, LIMITS.apiTimeoutMs, signal);
  const campaigns = Array.isArray(list.body?.data?.campaigns) ? list.body.data.campaigns : null;
  checks.push(check("campaigns", list.status === 200 && campaigns ? "PASS" : list.status === null ? "UNAVAILABLE" : "FAIL", { ...callSummary(list), campaignCount: campaigns?.length ?? null }));
  if (!campaigns?.some(c => c.campaignId === campaignId)) {
    checks.push(check("campaign", campaigns ? "FAIL" : "UNAVAILABLE", { status: campaigns ? "NOT_REGISTERED" : "LIST_UNAVAILABLE" }));
    return { checks };
  }
  const base = `${P}/${encodeURIComponent(campaignId)}`;
  const detail = await callApi(ctx, base, LIMITS.apiTimeoutMs, signal);
  const b = detail.body?.data?.baseline;
  checks.push(check("detail", detail.status === 200 ? "PASS" : detail.status === null ? "UNAVAILABLE" : "FAIL", { ...callSummary(detail),
    baselineStatus: typeof b?.status === "string" ? b.status : null, baselineRevision: intOrNull(b?.revision),
    initialMemberStatus: b?.initialMemberStatus ? { BUYER: intOrNull(b.initialMemberStatus.BUYER), NON_BUYER: intOrNull(b.initialMemberStatus.NON_BUYER), UNVERIFIED: intOrNull(b.initialMemberStatus.UNVERIFIED) } : null }));
  const history = await callApi(ctx, `${base}/history`, LIMITS.apiTimeoutMs, signal);
  const snaps = Array.isArray(history.body?.data?.snapshots) ? history.body.data.snapshots : null;
  checks.push(check("history", history.status === 200 ? "PASS" : history.status === null ? "UNAVAILABLE" : "FAIL", { ...callSummary(history),
    snapshotCount: snaps?.length ?? null, performanceSnapshotCount: snaps ? snaps.filter(s => s.point !== "BASELINE").length : null }));
  if (observe !== true) checks.push(check("observation", "SKIPPED", { status: "NOT_REQUESTED" }));
  else {
    const obs = await callApi(ctx, `${base}/observation`, LIMITS.observationTimeoutMs, signal);
    const d = obs.body?.data, m = obs.body?.meta, crm = d?.crm?.performance;
    checks.push(check("observation", obs.status === 200 ? "PASS" : obs.status === null ? "UNAVAILABLE" : "FAIL", { ...callSummary(obs),
      ledgerAgreement: typeof m?.ledgerAgreement === "string" ? m.ledgerAgreement : null, baselineStatus: typeof m?.baselineStatus === "string" ? m.baselineStatus : null,
      crm: crm ? { eligibleCustomerCount: intOrNull(crm.eligibleCustomerCount), purchasingCustomerCount: intOrNull(crm.purchasingCustomerCount),
        purchaseConversionRate: Number.isFinite(crm.purchaseConversionRate) ? crm.purchaseConversionRate : null } : null,
      coupons: Array.isArray(d?.coupons) ? d.coupons.slice(0, 20).map(k => ({ couponNo: String(k.couponNo ?? "").slice(0, 20), completeness: typeof k.completeness === "string" ? k.completeness : null,
        couponUsageRate: Number.isFinite(k.performance?.couponUsageRate) ? k.performance.couponUsageRate : null })) : null,
      load: d?.load ? { upstreamCalls: intOrNull(d.load.upstreamCalls), elapsedMs: intOrNull(d.load.elapsedMs), timeExceeded: d.load.timeExceeded === true, budgetReached: d.load.budgetReached === true } : null }));
  }
  const after = database(ctx).store, afterBackups = backupHashes(ctx);
  const sameStore = before.status === "OK" && after.status === "OK" ? before.logicalHash === after.logicalHash : null;
  const sameBackups = JSON.stringify(beforeBackups) === JSON.stringify(afterBackups);
  checks.push(check("dataUnchanged", sameStore === null ? "UNAVAILABLE" : sameStore && sameBackups ? "PASS" : "FAIL",
    { storeLogicalHashBefore: before.logicalHash ?? null, storeLogicalHashAfter: after.logicalHash ?? null, backupsUnchanged: sameBackups }));
  return { checks };
}

function backupHashes(ctx) {
  const dir = join(ctx.workDir, "promotion-analytics", "backups");
  try {
    return readdirSync(dir).filter(n => BACKUP_NAME.test(n)).sort().map(n => {
      const st = lstatSync(join(dir, n));
      return [n, st.size, st.mtimeMs];
    });
  } catch { return null; }
}

// ---- engine ------------------------------------------------------------------------------------------------------
const ARGS = { health: [], database: [], backups: [], schedulers: [], promotionApi: ["campaignId", "observe"] };

function validate(name, args) {
  if (!DIAGNOSTICS.includes(name)) throw new DiagnosticError("UNKNOWN_DIAGNOSTIC");
  const input = args ?? {};
  if (typeof input !== "object" || Array.isArray(input)) throw new DiagnosticError("INPUT_NOT_ACCEPTED");
  if (Object.keys(input).some(k => !ARGS[name].includes(k))) throw new DiagnosticError("INPUT_NOT_ACCEPTED");
  if (name === "promotionApi") {
    if (typeof input.campaignId !== "string" || !CAMPAIGN_ID.test(input.campaignId)) throw new DiagnosticError("INVALID_CAMPAIGN_ID");
    if (input.observe !== undefined && typeof input.observe !== "boolean") throw new DiagnosticError("INPUT_NOT_ACCEPTED");
    return { campaignId: input.campaignId, observe: input.observe === true };
  }
  return {};
}

const SOURCES = {
  health: "process and WORK_DIR file system (read-only)",
  database: "promotion-analytics store (read-only)",
  backups: "promotion-analytics/backups (read-only)",
  schedulers: "weekly-work-report and weekly-performance-report config and state files (read-only)",
  promotionApi: "GET /api/promotion-analytics/* over loopback"
};

// workDir, port, env: from the server process only. fetchImpl, now, statfs: replaceable in tests.
export function createSystemDiagnostics({ workDir, port = null, env = process.env, persistentRoot = "/var/data", fetchImpl = fetch, now = () => new Date(), statfs = statfsSync } = {}) {
  if (typeof workDir !== "string" || !workDir) throw new TypeError("workDir is required");
  const ctx = { workDir, port, env, persistentRoot, fetchImpl, now, statfs };
  const running = new Map();

  async function execute(name, args, signal) {
    switch (name) {
      case "health": return health(ctx);
      case "database": return { checks: database(ctx).checks };
      case "backups": return backups(ctx);
      case "schedulers": return schedulers(ctx);
      case "promotionApi": return promotionApi(ctx, args, signal);
    }
    throw new DiagnosticError("UNKNOWN_DIAGNOSTIC");
  }

  return async function run(name, rawArgs) {
    const asOf = now().toISOString();
    let args;
    try { args = validate(name, rawArgs); } catch (e) {
      return { ok: false, error: e.code, data: null, meta: { source: "system-diagnostics", asOf, completeness: "UNAVAILABLE", notes: [] } };
    }
    // At most one run per diagnostic. The same arguments join it; other arguments get DIAGNOSTIC_BUSY. The slot is
    // held until the work itself has ended, not only until the caller's answer: after a timeout the run is aborted
    // (its fetch is cancelled) and the slot frees when it settles, so runs never pile up and no lock outlives the
    // work. Synchronous SQLite reads cannot be interrupted; they are bounded by the row, backup and size limits.
    const key = JSON.stringify(args);
    let entry = running.get(name);
    if (entry && (entry.key !== key || entry.controller.signal.aborted)) {
      return { ok: false, error: entry.controller.signal.aborted ? "DIAGNOSTIC_STILL_STOPPING" : "DIAGNOSTIC_BUSY", data: null,
        meta: { source: SOURCES[name], asOf, completeness: "UNAVAILABLE", notes: [] } };
    }
    if (!entry) {
      const controller = new AbortController();
      const work = Promise.resolve().then(() => execute(name, args, controller.signal));
      entry = { key, controller, work };
      running.set(name, entry);
      work.then(() => {}, () => {}).finally(() => { if (running.get(name) === entry) running.delete(name); });
    }
    const timeoutMs = name === "promotionApi" && args.observe ? LIMITS.observationTimeoutMs + 3 * LIMITS.apiTimeoutMs : LIMITS.timeoutMs;
    let timer;
    const waited = Promise.race([entry.work,
      new Promise((_, reject) => { timer = setTimeout(() => { entry.controller.abort(); reject(new DiagnosticError("DIAGNOSTIC_TIMEOUT")); }, timeoutMs); })])
      .finally(() => clearTimeout(timer));
    let out;
    try { out = await waited; } catch (e) {
      const code = e instanceof DiagnosticError ? e.code : "INTERNAL_ERROR";
      return { ok: false, error: code, data: null, meta: { source: SOURCES[name], asOf, completeness: "UNAVAILABLE", notes: [] } };
    }
    const { result, completeness } = summarize(out.checks);
    const notes = [];
    if (name === "database" || name === "backups" || name === "promotionApi") {
      notes.push(`hashMethod ${LOGICAL_HASH_METHOD}`);
      notes.push("hashes compare logical row data only; SQLite -wal/-shm side files may appear or change on a read-only open, so files are not byte-for-byte unchanged");
    }
    if (name === "promotionApi" && !args.observe) notes.push("observation not requested (observe: true runs it once)");
    const body = { ok: true, data: { diagnostic: name, result, checks: out.checks }, meta: { source: SOURCES[name], asOf, completeness, notes } };
    if (JSON.stringify(body).length > LIMITS.maxResultBytes) {
      return { ok: false, error: "RESULT_TOO_LARGE", data: null, meta: { source: SOURCES[name], asOf, completeness: "UNAVAILABLE", notes: [] } };
    }
    return body;
  };
}

export const _internal = { inspectStore: path => publicStore(inspectStore(path)), compareRows, nextSundayRun, errorCode };
