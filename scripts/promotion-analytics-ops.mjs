// PROMOTION ANALYTICS STEP 2-C: operator commands for the analytics store. Run by hand on the service host
// (Render shell), never by the server: server.mjs does not import this file.
//
//   node scripts/promotion-analytics-ops.mjs preflight                      read-only: paths, disk, permissions, store state
//   node scripts/promotion-analytics-ops.mjs preview  --input <campaign.json>  read-only: plan and plan hash
//   node scripts/promotion-analytics-ops.mjs initialize --execute           creates the empty store (after preflight)
//   node scripts/promotion-analytics-ops.mjs register --input <campaign.json> --plan-hash <hash> --execute
//   node scripts/promotion-analytics-ops.mjs verify   --input <campaign.json>  read-only: stored result vs live re-read
//   node scripts/promotion-analytics-ops.mjs backup   --execute              consistent copy under promotion-analytics/backups
//
// Cafe24 is read only through the server's own GET gateways (/api/coupon-director, /api/member-director) with the
// existing COUPON_READ_BASIC_AUTH / MEMBER_READ_BASIC_AUTH: no second Cafe24 token user. The COUPON DIRECTOR write store
// is opened read-only. Output carries counts, never member IDs.
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, openSync, readSync, closeSync, realpathSync, statSync, statfsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  AnalyticsError, SCHEMA_VERSION, analyticsStorePath, audienceSummary, backupAnalyticsStore, baselinePeriod, computeBaseline,
  baselineMemberCounts, baselineMemberStatus, baselineStatusOf, campaignAudience, getCampaign, importCampaignAudience, initAnalyticsStore,
  normalizeCampaign, openAnalyticsStore, openAnalyticsStoreReadOnly, planAudience, registerCampaign, saveBaselineMembers, saveSnapshot,
  snapshotHistory, tx
} from "./promotion-analytics.mjs";
import { couponTermsOf, parseTestReleaseMembers } from "./coupon-write-flow.mjs";
import { ordersIn, splitWindows } from "./mcp/member-tools.mjs";
import { ToolError, createUpstream } from "./mcp/upstream.mjs";

// Free space needed on the disk before INITIALIZE, BACKUP or REGISTER. Expected growth is small: one campaign is about
// 20 audience rows (~0.5 KB each) and ~100 snapshot revisions (~2 KB each), so 12 campaigns a year stay under 5 MB,
// plus one backup copy of the same size. 100 MiB (10% of the 1 GB disk) keeps that growth and the existing stores
// (Cafe24 token store, coupon write store, caches) clear of a full disk.
export const MIN_FREE_BYTES = 100 * 1024 * 1024;
export const CALC_VERSION = "baseline-v1";
const ISSUE_PAGE = 100;
const ISSUE_MAX_PAGES = 81; // gateway offset max 8000: up to 8,100 issue rows; a full last page marks the read incomplete
const ORDER_MAX_PAGES = 10; // per member and 89-day window: up to 1,000 orders; more marks the member incomplete
const SOURCE = "cafe24 GET via /api/coupon-director and /api/member-director; COUPON DIRECTOR write store (read-only)";

const sha = v => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const fail = (code, message) => { throw new AnalyticsError(code, message); };
const inside = (child, parent) => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };

// Same rules as server.mjs: WORK_DIR or <repo>/work; COUPON_WRITE_DB or WORK_DIR/coupon-director/coupon-write.sqlite.
export function storePaths(env, root) {
  const workDir = resolve(env.WORK_DIR || join(root, "work"));
  return { workDir, storePath: analyticsStorePath(workDir), couponWriteDb: resolve(env.COUPON_WRITE_DB || join(workDir, "coupon-director", "coupon-write.sqlite")) };
}

// SQLite header: "SQLite format 3\0", user_version at byte 60 (big-endian). Read without opening the database, so the
// check creates no -wal/-shm file.
function schemaVersionOf(path) {
  const fd = openSync(path, "r");
  try {
    const head = Buffer.alloc(64);
    if (readSync(fd, head, 0, 64, 0) < 64 || head.toString("latin1", 0, 16) !== "SQLite format 3\0") return null;
    return head.readUInt32BE(60);
  } finally { closeSync(fd); }
}

// PREFLIGHT: read-only. Creates no file or folder. Blockers refuse INITIALIZE, BACKUP and REGISTER.
export function preflight({ env, root, persistentRoot = "/var/data", minFreeBytes = MIN_FREE_BYTES, statfs = statfsSync }) {
  const p = storePaths(env, root);
  const blockers = [];
  const checks = { workDir: p.workDir, storePath: p.storePath, couponWriteDb: p.couponWriteDb, persistentRoot,
    sqliteVersion: new DatabaseSync(":memory:").prepare("SELECT sqlite_version() AS v").get().v, schemaVersionSupported: SCHEMA_VERSION };
  // Real paths on both sides: a symbolic link in WORK_DIR's path cannot lead the store off the persistent disk.
  const real = path => existsSync(path) ? realpathSync(path) : resolve(path);
  checks.onPersistentDisk = Boolean(persistentRoot) && inside(p.workDir, resolve(persistentRoot)) && inside(real(p.workDir), real(persistentRoot));
  if (!checks.onPersistentDisk) blockers.push(`WORK_DIR is not inside the persistent disk ${persistentRoot}`);
  if (!existsSync(p.workDir) || !statSync(p.workDir).isDirectory()) blockers.push("WORK_DIR does not exist");
  else {
    try { accessSync(p.workDir, constants.R_OK | constants.W_OK); checks.workDirWritable = true; }
    catch { checks.workDirWritable = false; blockers.push("WORK_DIR is not writable"); }
  }
  try {
    const s = statfs(existsSync(p.workDir) ? p.workDir : dirname(p.workDir));
    checks.disk = { totalBytes: Number(s.blocks) * Number(s.bsize), freeBytes: Number(s.bavail) * Number(s.bsize), minFreeBytes };
    if (checks.disk.freeBytes < minFreeBytes) blockers.push(`free disk space ${checks.disk.freeBytes} B is below ${minFreeBytes} B`);
  } catch { checks.disk = null; blockers.push("disk space could not be read"); }

  const dir = dirname(p.storePath);
  // The analytics folder, its backups folder and the store file must be real entries, not symbolic links.
  for (const path of [dir, join(dir, "backups"), p.storePath]) {
    try { if (lstatSync(path).isSymbolicLink()) blockers.push(`${path} is a symbolic link`); } catch { /* absent */ }
  }
  if (existsSync(dir)) {
    const st = statSync(dir);
    checks.analyticsFolder = { exists: true, mode: (st.mode & 0o777).toString(8) };
    if (!st.isDirectory()) blockers.push("the analytics folder path is not a folder");
    else if (st.mode & 0o077) blockers.push("the analytics folder is open to other users (expected 0700)");
  } else checks.analyticsFolder = { exists: false };
  if (existsSync(p.storePath)) {
    const st = statSync(p.storePath);
    const version = schemaVersionOf(p.storePath);
    checks.store = { exists: true, bytes: st.size, mode: (st.mode & 0o777).toString(8), schemaVersion: version };
    if (st.mode & 0o077) blockers.push("the analytics store file is open to other users (expected 0600)");
    if (version === null) blockers.push("the analytics store path holds a file that is not SQLite");
    else if (version > SCHEMA_VERSION) blockers.push(`the analytics store schema ${version} is newer than this code (${SCHEMA_VERSION})`);
  } else checks.store = { exists: false };
  // The coupon write store (read-only source of the approved actions) must be a readable SQLite file.
  checks.couponWriteStore = { exists: existsSync(p.couponWriteDb) };
  if (!checks.couponWriteStore.exists) blockers.push("the coupon write store does not exist");
  else {
    try { accessSync(p.couponWriteDb, constants.R_OK); checks.couponWriteStore.readable = schemaVersionOf(p.couponWriteDb) !== null; }
    catch { checks.couponWriteStore.readable = false; }
    if (!checks.couponWriteStore.readable) blockers.push("the coupon write store is not a readable SQLite file");
  }
  if (p.storePath === p.couponWriteDb || inside(p.storePath, dirname(p.couponWriteDb)) ||
      inside(real(dirname(p.storePath)), real(dirname(p.couponWriteDb)))) blockers.push("the analytics store path collides with the coupon write store");
  const storeBytes = checks.store.bytes ?? 0;
  checks.backupPossible = Boolean(checks.disk) && checks.disk.freeBytes >= minFreeBytes + 2 * storeBytes;
  return { mode: "PREFLIGHT", ok: blockers.length === 0, checks, blockers };
}

// ---- Cafe24 reads (through the server's GET gateways) ---------------------------------------------------------
async function readCoupon(up, couponNo) {
  const body = await up.getCouponJson("/api/coupon-director/coupons", { shop_no: 1, coupon_no: couponNo, limit: 100, offset: 0 });
  const rows = Array.isArray(body?.coupons) ? body.coupons.filter(c => String(c.coupon_no) === couponNo) : null;
  if (!rows || rows.length !== 1) fail("UNVERIFIED", "the coupon was not returned exactly once");
  const count = String(rows[0].issued_count ?? "");
  if (!/^\d{1,15}$/.test(count)) fail("UNVERIFIED", "issued_count is unreadable");
  return { coupon: rows[0], issuedCount: Number(count) };
}

// Every issue page, between two coupon reads: complete only when the last page is short and issued_count and the
// coupon terms did not change during the read.
export async function collectLedger(up, couponNo) {
  const before = await readCoupon(up, couponNo);
  const rows = [];
  let pagesComplete = false;
  for (let page = 0; page < ISSUE_MAX_PAGES && !pagesComplete; page++) {
    const body = await up.getCouponJson(`/api/coupon-director/coupons/${couponNo}/issues`, { shop_no: 1, limit: ISSUE_PAGE, offset: page * ISSUE_PAGE });
    if (!Array.isArray(body?.issues)) fail("UNVERIFIED", "the issue ledger returned no issues array");
    rows.push(...body.issues);
    pagesComplete = body.issues.length < ISSUE_PAGE;
  }
  const after = await readCoupon(up, couponNo);
  const terms = couponTermsOf(after.coupon);
  const stable = before.issuedCount === after.issuedCount && sha(couponTermsOf(before.coupon)) === sha(terms);
  return { terms, pagesComplete, stable, ledger: { complete: pagesComplete && stable, issuedCount: after.issuedCount, rows } };
}

// Per member, every 89-day window of the period. A failed or capped read marks that member incomplete.
export async function collectOrders(up, memberIds, period) {
  const out = new Map();
  for (const memberId of memberIds) {
    const orders = [];
    let complete = true;
    try {
      for (const w of splitWindows(period.since, period.until)) {
        const r = await ordersIn(up, { ...w, member: memberId, maxPages: ORDER_MAX_PAGES });
        orders.push(...r.rows);
        complete &&= r.complete;
      }
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      complete = false;
    }
    out.set(memberId, { complete, orders });
  }
  return out;
}

// used_coupon: only T and F are decided; anything else is counted as unverified. Current state at the read, never
// part of the BASELINE (later D+N/DAILY snapshots carry usage).
function couponUsageOf(ledgerRows, customerIssueNos) {
  const rows = ledgerRows.filter(r => customerIssueNos.has(String(r.issue_no)));
  return { used: rows.filter(r => r.used_coupon === "T").length, unused: rows.filter(r => r.used_coupon === "F").length,
    unverified: rows.filter(r => r.used_coupon !== "T" && r.used_coupon !== "F").length };
}
const day = iso => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);
const isoOf = v => typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null;
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Normalised order fingerprint: per member (sorted), the read completeness and every order row's analysis fields,
// sorted, so array or key order never changes it. Internal (hash input only), never printed or stored.
function ordersFingerprint(orders) {
  return [...orders.entries()].sort(([a], [b]) => byText(a, b)).map(([memberId, r]) => [memberId, r.complete === true,
    (r.orders ?? []).map(o => [String(o.order_id ?? ""), isoOf(o.order_date) ?? String(o.order_date ?? ""), o.paid ?? null, o.canceled ?? null,
      o.actual_order_amount?.payment_amount == null ? null : String(o.actual_order_amount.payment_amount)])
      .map(x => JSON.stringify(x)).sort(byText)]);
}
// Audience rows as stored (identity, attribution, classification, reason, times), sorted by coupon and issue number.
const AUDIENCE_KEYS = ["couponNo", "issueNo", "memberId", "actionId", "classification", "testIssue", "exclusionReason", "issuedAt", "expiresAt"];
const audienceKey = rows => rows.map(r => AUDIENCE_KEYS.map(k => k === "couponNo" ? String(r.couponNo) : k === "testIssue" ? Boolean(r.testIssue) : r[k] ?? null))
  .map(x => JSON.stringify(x)).sort(byText);
// Kinds of difference between two audience lists (counts only, no identities).
function audienceDifferences(stored, planned) {
  const index = rows => new Map(rows.map(r => [`${r.couponNo}:${r.issueNo}`, r]));
  const a = index(stored), b = index(planned);
  const out = {};
  const add = k => { out[k] = (out[k] ?? 0) + 1; };
  for (const [key, p] of b) {
    const s = a.get(key);
    if (!s) { add("audience issue missing"); continue; }
    if (s.memberId !== p.memberId) add("audience member");
    if ((s.actionId ?? null) !== (p.actionId ?? null)) add("audience action");
    if (s.classification !== p.classification || Boolean(s.testIssue) !== Boolean(p.testIssue)) add("audience classification");
    if ((s.exclusionReason ?? null) !== (p.exclusionReason ?? null)) add("test exclusion reason");
    if (s.issuedAt !== p.issuedAt || s.expiresAt !== p.expiresAt) add("audience issue or expiry time");
  }
  for (const key of a.keys()) if (!b.has(key)) add("audience issue not in plan");
  return out;
}

// PREVIEW: builds the plan from live reads. Writes nothing. The hash covers the campaign, the live coupon terms, the
// issue ledger identities, the audience rows and classifications, the test member list, the order fingerprint and the
// baseline, so any change after PREVIEW yields another hash and REGISTER refuses the old one. Coupon use (used_coupon)
// is reported as the current state and is not part of the hash or the BASELINE.
export async function buildPlan({ up, input, couponStorePath, testMemberIds, collect = { collectLedger, collectOrders } }) {
  const blockers = [];
  const couponNo = String(input?.couponNo ?? "");
  const collected = await collect.collectLedger(up, couponNo);
  if (!collected.pagesComplete) blockers.push("issue ledger pages not read to the end");
  if (!collected.stable) blockers.push("issued_count or coupon terms changed during the ledger read");
  const campaign = normalizeCampaign({ ...input.campaign,
    coupons: (input.campaign?.coupons ?? []).map(k => String(k.couponNo) === couponNo ? { couponNo, termsSnapshot: collected.terms } : k) });
  if (!campaign.coupons.some(k => k.couponNo === couponNo)) fail("VALIDATION_FAILED", "the campaign does not list the coupon");
  const excludeIssueNos = input.excludeIssueNos ?? {};
  const audience = planAudience(campaign, { couponStorePath, actionId: input.actionId, ledger: collected.ledger, testMemberIds, excludeIssueNos });
  // The coupon terms the issue was approved with must still be the live terms.
  const approved = audience.actionTerms?.coupon ?? null;
  const changed = approved ? Object.keys({ ...approved, ...collected.terms }).filter(k => sha(approved[k] ?? null) !== sha(collected.terms[k] ?? null)) : ["approved terms missing"];
  if (changed.length) blockers.push(`coupon terms differ from the approved issue action: ${changed.join(", ")}`);
  for (const id of Object.keys(excludeIssueNos)) {
    const row = audience.rows.find(r => r.issueNo === id);
    if (!row || row.classification !== "TEST") blockers.push("an excluded test issue number is not in the ledger as a test issue");
  }
  if (Object.keys(audience.skipped).length) blockers.push(`items of the action that are not verified: ${JSON.stringify(audience.skipped)}`);

  const customers = audience.rows.filter(r => r.classification === "CUSTOMER");
  if (customers.some(r => !r.issuedAt || !r.expiresAt)) blockers.push("a customer issue has no readable issue or expiry time");
  // Exact times: the ledger issue time must equal the time the approved action verified, and the campaign start and
  // end must equal each customer's issue and expiry time.
  const approvedTime = customers.filter(r => r.approvedIssuedAt !== r.issuedAt).length;
  if (approvedTime) blockers.push(`${approvedTime} customer issues differ from (or lack) the issue time the approved action verified`);
  const startTime = customers.filter(r => r.issuedAt !== campaign.campaignStartAt).length;
  if (startTime) blockers.push(`${startTime} customer issue times differ from campaignStartAt`);
  const endTime = customers.filter(r => r.expiresAt !== campaign.campaignEndAt).length;
  if (endTime) blockers.push(`${endTime} customer expiry times differ from campaignEndAt`);
  const issueDays = [...new Set(customers.map(r => r.issuedAt && day(r.issuedAt)))];
  if (issueDays.length !== 1 || !issueDays[0]) fail("UNVERIFIED", "customer issues do not share one issue day; the baseline period is ambiguous");
  const issuedAt = customers.map(r => r.issuedAt).sort()[0];
  const period = baselinePeriod(issuedAt);
  if (campaign.baselinePeriod && (campaign.baselinePeriod.since !== period.since || campaign.baselinePeriod.until !== period.until)) {
    blockers.push(`campaign baselinePeriod ${campaign.baselinePeriod.since}..${campaign.baselinePeriod.until} differs from ${period.since}..${period.until}`);
  }
  const memberIds = [...new Set(customers.map(r => r.memberId))];
  const orders = await collect.collectOrders(up, memberIds, period);
  const baseline = computeBaseline(audience.rows.map(r => ({ memberId: r.memberId, classification: r.classification })), orders, period, { includeMembers: true });
  if (baseline.readCompleteness !== "COMPLETE") blockers.push("member order history incomplete");
  if (baseline.completeness === "INCONSISTENT") blockers.push("order data inconsistent between members");

  const counts = { ledgerIssues: collected.ledger.rows.length, customerIssues: customers.length, uniqueCustomers: memberIds.length,
    testIssues: audience.rows.filter(r => r.classification === "TEST").length, excludedIssues: audience.rows.filter(r => r.classification === "EXCLUDED").length };
  const payload = { period: { since: period.since, until: period.until, days: period.days }, issuedCouponCount: counts.customerIssues,
    uniqueCustomerCount: counts.uniqueCustomers, testIssueCount: counts.testIssues, excludedIssueCount: counts.excludedIssues,
    buyers: baseline.buyers, nonBuyers: baseline.nonBuyers, paidOrders: baseline.paidOrders, paidAmount: baseline.paidAmount,
    partialClaimOrders: baseline.partialClaimOrders };
  // Expected figures from the input are checks only: a difference holds the registration, never adjusts the data.
  const expect = input.expect ?? {};
  for (const [k, v] of Object.entries(expect)) if (!["baseline", "states"].includes(k) && counts[k] !== v) blockers.push(`${k}: expected ${v}, read ${counts[k]}`);
  for (const [k, v] of Object.entries(expect.baseline ?? {})) if (payload[k] !== v) blockers.push(`baseline ${k}: expected ${v}, computed ${payload[k]}`);
  for (const [k, v] of Object.entries(expect.states ?? {})) if (baseline[k] !== v) blockers.push(`${k}: expected ${v}, computed ${baseline[k]}`);

  const plannedAudience = audience.rows.map(r => ({ ...r, couponNo }));
  const ledgerKey = collected.ledger.rows.map(r => JSON.stringify([String(r.issue_no), String(r.member_id), r.issued_date ?? null, r.expiration_date ?? null])).sort(byText);
  const hash = sha({ calcVersion: CALC_VERSION, campaign, couponNo, actionId: input.actionId, issuedCount: collected.ledger.issuedCount, ledgerKey,
    audience: audienceKey(plannedAudience), testMemberIds: [...testMemberIds].sort(), excludeIssueNos, orders: ordersFingerprint(orders),
    baseline: { ...payload, readCompleteness: baseline.readCompleteness, completeness: baseline.completeness, unverified: [...baseline.unverified].sort(),
      members: baseline.members.map(m => [m.memberId, baselineStatusOf(m), m.paidOrders, m.paidAmount, m.partialClaimOrders]).sort((a, b) => byText(a[0], b[0])) } });
  const currentCouponUsage = { ...couponUsageOf(collected.ledger.rows, new Set(customers.map(r => r.issueNo))), readAt: "now (not part of BASELINE)" };
  return {
    hash, blockers, campaign, couponNo, actionId: input.actionId, excludeIssueNos, testMemberIds, ledger: collected.ledger, issuedAt,
    audience: plannedAudience, members: baseline.members, period,
    // asOf: the data's reference time (the issue time; the window ends the day before). collectedAt is set at save.
    snapshot: { asOf: issuedAt, readCompleteness: baseline.readCompleteness, completeness: baseline.completeness, unverified: baseline.unverified, payload },
    // Printable view: counts and states only.
    summary: { campaignId: campaign.campaignId, couponNo, actionId: input.actionId, planHash: hash, counts, baseline: payload,
      baselineMembers: { BUYER: baseline.members.filter(m => m.buyer === true).length, NON_BUYER: baseline.members.filter(m => m.buyer === false).length,
        UNVERIFIED: baseline.members.filter(m => m.buyer === null).length },
      readCompleteness: baseline.readCompleteness, completeness: baseline.completeness, unverified: baseline.unverified, currentCouponUsage,
      skipped: audience.skipped, blockers }
  };
}

// REGISTER: campaign, audience, per-member baseline status and BASELINE snapshot in one transaction, from a plan rebuilt
// live whose hash must equal the PREVIEW hash. The stored audience must equal the planned rows exactly (identity,
// attribution, classification, reason, times), not only in count. Any failure rolls back everything; re-running the
// same plan adds nothing (resume after a failure = PREVIEW again, then REGISTER with the new hash).
export function registerPlan(db, plan, { planHash, couponStorePath, now = Date.now() }) {
  if (plan.hash !== planHash) fail("CONFLICT", "the plan changed since PREVIEW (ledger, terms, audience, settings or orders); run PREVIEW again");
  if (plan.blockers.length) fail("BLOCKED", `the plan has blockers: ${plan.blockers.join("; ")}`);
  const id = plan.campaign.campaignId;
  return tx(db, () => {
    const campaign = registerCampaign(db, plan.campaign, now);
    const imported = importCampaignAudience(db, { campaignId: id, couponStorePath, actionId: plan.actionId, ledger: plan.ledger,
      testMemberIds: plan.testMemberIds, excludeIssueNos: plan.excludeIssueNos, now });
    if (imported.conflicts.length) fail("CONFLICT", `${imported.conflicts.length} audience rows conflict with stored rows`);
    const stored = campaignAudience(db, id).filter(r => r.couponNo === plan.couponNo);
    const diff = audienceDifferences(stored, plan.audience);
    if (Object.keys(diff).length) fail("CONFLICT", `stored audience differs from the approved plan: ${JSON.stringify(diff)}`);
    const members = saveBaselineMembers(db, { campaignId: id, calcVersion: CALC_VERSION, period: plan.period, members: plan.members, now });
    const snapshot = saveSnapshot(db, { campaignId: id, point: "BASELINE", calcVersion: CALC_VERSION, source: SOURCE, now, ...plan.snapshot });
    return { campaignCreated: campaign.created, audience: { inserted: imported.inserted, unchanged: imported.unchanged },
      baselineMembers: { ...members, initial: baselineMemberCounts(db, id, CALC_VERSION, "initial") }, snapshot };
  });
}

// VERIFY: compares the stored campaign, every audience row, the per-member baseline status and the latest BASELINE
// revision with a live plan. Never match while the live plan has blockers or is not COMPLETE. Writes nothing (the
// caller opens the store read-only). Output: counts and kinds of difference only.
export function verifyPlan(db, plan) {
  const id = plan.campaign.campaignId;
  const differences = [];
  const stored = getCampaign(db, id);
  if (!stored) return { mode: "VERIFY", registered: false, match: false, differences: ["campaign not registered"] };
  const { createdAt, updatedAt, ...doc } = stored;
  if (sha(doc) !== sha(plan.campaign)) differences.push("campaign document");
  if (plan.blockers.length) differences.push(`live plan has ${plan.blockers.length} blockers`);
  if (plan.snapshot.readCompleteness !== "COMPLETE" || plan.snapshot.completeness !== "COMPLETE") differences.push("live read or calculation not COMPLETE");
  const audienceDiff = audienceDifferences(campaignAudience(db, id).filter(r => r.couponNo === plan.couponNo), plan.audience);
  for (const [k, n] of Object.entries(audienceDiff)) differences.push(`${k} (${n})`);
  const statuses = baselineMemberStatus(db, id, CALC_VERSION);
  const statusDiff = plan.members.filter(m => statuses.get(m.memberId) !== baselineStatusOf(m)).length + [...statuses.keys()].filter(k => !plan.members.some(m => m.memberId === k)).length;
  if (statusDiff) differences.push(`baseline member status (${statusDiff})`);
  const summary = audienceSummary(db, id);
  const last = snapshotHistory(db, id, "BASELINE", CALC_VERSION).at(-1) ?? null;
  if (!last) differences.push("no BASELINE snapshot");
  else {
    for (const k of Object.keys(plan.snapshot.payload)) if (sha(last.payload[k] ?? null) !== sha(plan.snapshot.payload[k])) differences.push(`baseline ${k}`);
    if (last.completeness !== plan.snapshot.completeness || last.readCompleteness !== plan.snapshot.readCompleteness) differences.push("baseline completeness");
  }
  return { mode: "VERIFY", registered: true, match: differences.length === 0, differences, audience: summary,
    baselineMembers: baselineMemberCounts(db, id, CALC_VERSION, "latest"), baselineRevision: last?.revision ?? null,
    baselineCollectedAt: last?.collectedAt ?? null, currentCouponUsage: plan.summary.currentCouponUsage, livePlanHash: plan.hash };
}

// ---- CLI -------------------------------------------------------------------------------------------------------
function argsOf(argv) {
  const out = { command: argv[0], execute: false };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === "--execute") out.execute = true;
    else if (["--input", "--plan-hash", "--persistent-root"].includes(argv[i])) out[argv[i].slice(2)] = argv[++i];
    else fail("VALIDATION_FAILED", `unknown option ${argv[i]}`);
  }
  return out;
}

export async function runCli(argv, { env = process.env, root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), upstream, now = Date.now } = {}) {
  const a = argsOf(argv);
  const persistentRoot = a["persistent-root"] ?? "/var/data";
  const paths = storePaths(env, root);
  const check = () => preflight({ env, root, persistentRoot });
  const needWrite = name => { if (!a.execute) fail("NOT_ENABLED", `${name} writes; add --execute after approval`); };
  const up = () => upstream ?? createUpstream({ baseUrl: env.MCP_UPSTREAM_BASE_URL || `http://127.0.0.1:${Number(env.PORT || 8787)}`,
    couponCredential: env.COUPON_READ_BASIC_AUTH || "", memberCredential: env.MEMBER_READ_BASIC_AUTH || "" });
  const plan = async () => {
    if (!a.input) fail("VALIDATION_FAILED", "--input <campaign.json> is required");
    if (!existsSync(paths.couponWriteDb)) fail("NOT_FOUND", "the coupon write store does not exist");
    return buildPlan({ up: up(), input: JSON.parse(await readFile(a.input, "utf8")), couponStorePath: paths.couponWriteDb,
      testMemberIds: parseTestReleaseMembers(env.COUPON_TEST_RELEASE_MEMBERS) });
  };
  const blocked = pf => { if (!pf.ok) fail("BLOCKED", `preflight: ${pf.blockers.join("; ")}`); };
  switch (a.command) {
    case "preflight": return check();
    case "preview": return { mode: "PREVIEW", ...(await plan()).summary };
    case "initialize": {
      needWrite("initialize");
      blocked(check());
      if (existsSync(paths.storePath)) fail("CONFLICT", "the analytics store already exists");
      initAnalyticsStore(paths.storePath).close();
      return { mode: "INITIALIZE", created: paths.storePath, schemaVersion: SCHEMA_VERSION };
    }
    case "register": {
      needWrite("register");
      if (!/^[0-9a-f]{64}$/.test(a["plan-hash"] ?? "")) fail("VALIDATION_FAILED", "--plan-hash from PREVIEW is required");
      blocked(check());
      const db = openAnalyticsStore(paths.storePath);
      try {
        const live = await plan();
        return { mode: "REGISTER", ...registerPlan(db, live, { planHash: a["plan-hash"], couponStorePath: paths.couponWriteDb, now: now() }), summary: live.summary };
      } finally { db.close(); }
    }
    case "verify": {
      const live = await plan();
      const db = openAnalyticsStoreReadOnly(paths.storePath);
      try { return verifyPlan(db, live); } finally { db.close(); }
    }
    case "backup": {
      needWrite("backup");
      const pf = check();
      blocked(pf);
      if (!pf.checks.backupPossible) fail("BLOCKED", "not enough free space for a backup copy");
      const db = openAnalyticsStore(paths.storePath);
      try {
        const dest = join(dirname(paths.storePath), "backups", `promotion-analytics-${new Date(now()).toISOString().replace(/[:.]/g, "-")}.sqlite`);
        return { mode: "BACKUP", backup: backupAnalyticsStore(db, dest) };
      } finally { db.close(); }
    }
    default: fail("VALIDATION_FAILED", "command must be preflight, preview, initialize, register, verify or backup");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).then(
    result => { console.log(JSON.stringify(result, null, 2)); },
    error => { console.error(JSON.stringify({ ok: false, code: error.code ?? "ERROR", message: error.message })); process.exitCode = 1; });
}
