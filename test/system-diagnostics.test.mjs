// SYSTEM DIRECTOR STEP 2: read-only diagnostics. Temporary folders, synthetic SQLite stores and a fake loopback API only.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readdirSync, readFileSync, statSync, copyFileSync, utimesSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { initAnalyticsStore, registerCampaign, saveSnapshot, saveBaselineMembers, backupAnalyticsStore, analyticsStorePath } from "../scripts/promotion-analytics.mjs";
import { createSystemDiagnostics, LIMITS, _internal } from "../scripts/system-diagnostics.mjs";

const SECRET = "tok_SECRET_value_0123456789";
const MEMBER = "member-private-01";
const START = "2026-12-01T01:00:00.000Z";

function seedStore(workDir, { extraSnapshot = false } = {}) {
  const db = initAnalyticsStore(analyticsStorePath(workDir));
  registerCampaign(db, { campaignId: "demo-crm", campaignName: "DEMO", campaignType: "CRM_CONVERSION", campaignStatus: "ACTIVE", primaryKpi: "conversion",
    coupons: [{ couponNo: "7000000000000000001", termsSnapshot: { couponNo: "7000000000000000001", name: "C" } }],
    campaignStartAt: START, campaignEndAt: "2027-03-01T01:00:00.000Z", baselinePeriod: { since: "2026-09-01", until: "2026-11-30" } }, Date.parse(START));
  const at = "2026-12-01T02:00:00.000Z";
  const ins = db.prepare("INSERT INTO audience VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  [MEMBER, "member-private-02", "member-private-03"].forEach((m, i) => ins.run("7000000000000000001", String(9000000000000000000n + BigInt(i)), "demo-crm", "act", m, START, null, "CUSTOMER", 0, null, "fixture", at, at, "fixture"));
  const period = { since: "2026-09-01", until: "2026-11-30" };
  saveSnapshot(db, { campaignId: "demo-crm", point: "BASELINE", calcVersion: "baseline-v1", asOf: START, source: "fixture", readCompleteness: "COMPLETE", completeness: "COMPLETE",
    now: Date.parse(at), payload: { period, issuedCouponCount: 3, uniqueCustomerCount: 3, testIssueCount: 0, excludedIssueCount: 0, buyers: 1, nonBuyers: 2, paidOrders: 1, paidAmount: 1000, partialClaimOrders: 0 } });
  saveBaselineMembers(db, { campaignId: "demo-crm", calcVersion: "baseline-v1", period, now: Date.parse(at),
    members: [{ memberId: MEMBER, buyer: true, paidOrders: 1, partialClaimOrders: 0 }, { memberId: "member-private-02", buyer: false, paidOrders: 0, partialClaimOrders: 0 }, { memberId: "member-private-03", buyer: false, paidOrders: 0, partialClaimOrders: 0 }] });
  if (extraSnapshot) saveSnapshot(db, { campaignId: "demo-crm", point: "D+7", calcVersion: "crm-v1", asOf: "2026-12-08T01:00:00.000Z", source: "fixture", readCompleteness: "COMPLETE", completeness: "COMPLETE", now: Date.parse(at), payload: {} });
  return db;
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "sysdiag-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workDir = join(root, "work");
  mkdirSync(workDir, { recursive: true });
  return { root, workDir, diag: (opts = {}) => createSystemDiagnostics({ workDir, persistentRoot: root, env: { RENDER_GIT_COMMIT: "08c5cacce3a3bcf2cb9d2bd3913d3e3540301ad8", SECRET_TOKEN: SECRET }, ...opts }) };
}

const backupName = iso => `promotion-analytics-${iso.replace(/[:.]/g, "-")}.sqlite`;
const fileHashes = dir => readdirSync(dir).filter(n => !n.endsWith("-shm") && !n.endsWith("-wal")).sort().map(n => [n, createHash("sha256").update(readFileSync(join(dir, n))).digest("hex")]);
const byName = (res, name) => res.data.checks.find(c => c.name === name);
const noLeak = (res) => {
  const s = JSON.stringify(res);
  for (const bad of [SECRET, MEMBER, "9000000000000000000", "SECRET_TOKEN", tmpdir()]) assert.ok(!s.includes(bad), `leaked ${bad}`);
};

test("health: commit, node, uptime, storage, disk; no environment values beyond the commit", async t => {
  const s = setup(t);
  const res = await s.diag({ statfs: () => ({ bavail: 1000000n, bsize: 4096n, blocks: 2000000n }) })("health");
  assert.equal(res.ok, true);
  assert.deepEqual([res.data.result, res.meta.completeness], ["PASS", "COMPLETE"]);
  assert.equal(byName(res, "gitCommit").value, "08c5cacce3a3bcf2cb9d2bd3913d3e3540301ad8");
  assert.equal(byName(res, "node").value, process.version);
  assert.deepEqual(byName(res, "storage"), { name: "storage", result: "PASS", workDirExists: true, workDirReadable: true, onPersistentDisk: true });
  noLeak(res);
  const outside = await createSystemDiagnostics({ workDir: s.workDir, persistentRoot: join(s.root, "elsewhere"), env: {}, statfs: () => { throw new Error("x"); } })("health");
  assert.equal(byName(outside, "gitCommit").result, "UNAVAILABLE", "no commit is not reported as a value");
  assert.equal(byName(outside, "storage").result, "FAIL");
  assert.equal(byName(outside, "disk").result, "UNAVAILABLE", "unreadable disk is not 0");
  assert.equal(outside.data.result, "FAIL");
});

test("database: normal store gives integrity, schema, counts, logical hash and BASELINE without rows; store unchanged", async t => {
  const s = setup(t);
  seedStore(s.workDir).close();
  const dir = join(s.workDir, "promotion-analytics");
  const before = fileHashes(dir);
  const res = await s.diag()("database");
  assert.deepEqual([res.ok, res.data.result, res.meta.completeness], [true, "PASS", "COMPLETE"]);
  assert.equal(byName(res, "integrity").result, "PASS");
  const schema = byName(res, "schema");
  assert.deepEqual([schema.schemaVersion, schema.tableCount], [1, 7]);
  assert.match(schema.schemaHash, /^[0-9a-f]{64}$/);
  const rows = byName(res, "rows");
  assert.deepEqual(rows.rowCounts, { campaigns: 1, campaign_coupons: 1, audience: 3, audience_changes: 0, audience_imports: 0, baseline_members: 3, snapshots: 1 });
  assert.match(rows.logicalHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(byName(res, "baseline").campaigns, [{ campaignId: "demo-crm", baselineRevision: 1, baselineRevisionCount: 1,
    initialMemberStatus: { BUYER: 1, NON_BUYER: 2, UNVERIFIED: 0 }, performanceSnapshotCount: 0 }]);
  assert.deepEqual(fileHashes(dir), before, "no file in the analytics folder changed");
  noLeak(res);
  // Same formula as test/promotion-dashboard-api.test.mjs logicalHash.
  assert.equal(rows.logicalHash, _internal.inspectStore(analyticsStorePath(s.workDir)).logicalHash);
  assert.equal((await s.diag()("database")).data.checks.find(c => c.name === "rows").logicalHash, rows.logicalHash, "deterministic");
});

test("database: missing, damaged and schema-mismatched stores are UNAVAILABLE or FAIL, never PASS or 0", async t => {
  const s = setup(t);
  const missing = await s.diag()("database");
  assert.deepEqual([missing.data.result, missing.meta.completeness, byName(missing, "store").status], ["UNAVAILABLE", "UNAVAILABLE", "MISSING"]);
  assert.equal(readdirSync(s.workDir).length, 0, "nothing created");
  const p = analyticsStorePath(s.workDir);
  mkdirSync(join(s.workDir, "promotion-analytics"));
  writeFileSync(p, "not a database at all, just text".repeat(200));
  assert.equal((await s.diag()("database")).data.result, "FAIL");
  rmSync(p);
  const db = seedStore(s.workDir);
  db.exec("PRAGMA user_version = 9");
  db.close();
  const mismatch = await s.diag()("database");
  assert.deepEqual([mismatch.data.result, byName(mismatch, "store").status, byName(mismatch, "store").schemaVersion], ["FAIL", "SCHEMA_MISMATCH", 9]);
});

test("backups: same, store ahead and changed rows are told apart; integrity and schema checked; nothing written", async t => {
  const s = setup(t);
  const db = seedStore(s.workDir);
  const dir = join(s.workDir, "promotion-analytics", "backups");
  backupAnalyticsStore(db, join(dir, backupName("2026-12-10T00:00:00.000Z")));
  saveSnapshot(db, { campaignId: "demo-crm", point: "D+7", calcVersion: "crm-v1", asOf: "2026-12-08T01:00:00.000Z", source: "fixture", readCompleteness: "COMPLETE", completeness: "COMPLETE", now: Date.parse(START), payload: {} });
  backupAnalyticsStore(db, join(dir, backupName("2026-12-11T00:00:00.000Z")));
  db.close();
  // A third backup whose campaign row differs from the store (an edit after the backup).
  const changed = join(dir, backupName("2026-12-12T00:00:00.000Z"));
  copyFileSync(join(dir, backupName("2026-12-11T00:00:00.000Z")), changed);
  const { DatabaseSync } = await import("node:sqlite");
  const w = new DatabaseSync(changed); w.exec("UPDATE campaigns SET updated_at = '2020-01-01T00:00:00.000Z'"); w.close();
  writeFileSync(join(dir, "notes.txt"), "ignored");
  const before = fileHashes(dir);
  const res = await s.diag()("backups");
  assert.equal(res.ok, true);
  assert.deepEqual(byName(res, "backupFolder"), { name: "backupFolder", result: "PASS", backupCount: 3, listed: 3, ignoredEntries: 1 });
  const rel = n => byName(res, backupName(n)).comparedWithStore;
  assert.deepEqual(rel("2026-12-11T00:00:00.000Z"), { relation: "SAME" });
  assert.deepEqual(rel("2026-12-10T00:00:00.000Z"), { relation: "SOURCE_AHEAD", tables: { snapshots: { onlyInBackup: 0, onlyInStore: 1 } }, addedRowsVerified: false });
  assert.equal(rel("2026-12-12T00:00:00.000Z").relation, "CHANGED");
  const b = byName(res, backupName("2026-12-11T00:00:00.000Z"));
  assert.deepEqual([b.result, b.integrityOk, b.createdAt], ["PASS", true, "2026-12-11T00:00:00.000Z"]);
  assert.deepEqual(fileHashes(dir), before, "no backup created, changed or removed");
  noLeak(res);
});

test("backups: symbolic links and a linked folder are refused; a damaged backup is FAIL or UNAVAILABLE", async t => {
  const s = setup(t);
  seedStore(s.workDir).close();
  const outside = join(s.root, "outside");
  mkdirSync(outside);
  const real = join(outside, backupName("2026-12-01T00:00:00.000Z"));
  copyFileSync(analyticsStorePath(s.workDir), real);
  const dir = join(s.workDir, "promotion-analytics", "backups");
  symlinkSync(outside, dir);
  assert.deepEqual(byName(await s.diag()("backups"), "backupFolder"), { name: "backupFolder", result: "FAIL", status: "NOT_A_REAL_FOLDER" });
  rmSync(dir);
  mkdirSync(dir);
  symlinkSync(real, join(dir, backupName("2026-12-02T00:00:00.000Z")));
  writeFileSync(join(dir, backupName("2026-12-03T00:00:00.000Z")), "garbage".repeat(100));
  const res = await s.diag()("backups");
  assert.equal(byName(res, backupName("2026-12-02T00:00:00.000Z")).status, "NOT_A_REGULAR_FILE");
  assert.notEqual(byName(res, backupName("2026-12-03T00:00:00.000Z")).result, "PASS");
  assert.equal(res.data.result, "FAIL");
  const none = setup(t);
  assert.equal((await none.diag()("backups")).data.result, "UNAVAILABLE");
});

function writeScheduler(workDir, dir, { config, template, runs = {} }) {
  const base = join(workDir, dir);
  mkdirSync(base, { recursive: true });
  if (config !== undefined) writeFileSync(join(base, "config.json"), typeof config === "string" ? config : JSON.stringify(config));
  if (template) writeFileSync(join(base, "template.xlsx"), template);
  for (const [week, state] of Object.entries(runs)) {
    mkdirSync(join(base, "runs", week), { recursive: true });
    writeFileSync(join(base, "runs", week, "state.json"), JSON.stringify(state));
  }
}

test("schedulers: missing and disabled config, success, retry, final failure, NO_STATE; no raw message, path or name", async t => {
  const s = setup(t);
  const now = () => new Date("2026-12-16T03:00:00.000Z"); // Wednesday 12:00 KST
  let res = await s.diag({ now })("schedulers");
  assert.deepEqual(res.data.checks.map(c => [c.name, c.result, c.status]), [["weeklyWorkReport", "SKIPPED", "CONFIG_MISSING"], ["weeklyPerformancePdf", "SKIPPED", "CONFIG_MISSING"]]);
  assert.deepEqual([res.data.result, res.meta.completeness], ["SKIPPED", "COMPLETE"], "a read, disabled scheduler is not UNAVAILABLE");
  const template = Buffer.from("template bytes");
  const pin = createHash("sha256").update(template).digest("hex");
  const privateDir = "/개인/홍길동 보고서";
  writeScheduler(s.workDir, "weekly-work-report", { config: { enabled: true, dropboxDir: privateDir, filePrefix: "홍길동_주간", templateSha256: pin }, template,
    runs: { "2026-12-07": { since: "2026-12-07", until: "2026-12-13", state: "UPLOADED", fileName: "홍길동_주간_1207.xlsx", attempts: [{ at: "2026-12-13T09:00:00.000Z", error: `dropbox_download_500 ${privateDir}` }], uploadedAt: "2026-12-13T09:10:00.000Z", verifiedAt: "2026-12-13T09:10:01.000Z" } } });
  writeScheduler(s.workDir, "weekly-performance-report", { config: { enabled: false, dropboxDir: privateDir, filePrefix: "perf" } });
  res = await s.diag({ now })("schedulers");
  const work = byName(res, "weeklyWorkReport");
  assert.deepEqual([work.result, work.status, work.template, work.running, work.nextScheduledRun], ["PASS", "SUCCEEDED", "MATCHES_PIN", false, "2026-12-20T09:00:00.000Z"]);
  assert.deepEqual([work.lastRun.success, work.lastRun.failedAttempts, work.lastRun.lastErrorCode, work.lastRun.nextAttemptAt], [true, 1, "dropbox_download", null]);
  assert.deepEqual([byName(res, "weeklyPerformancePdf").status, byName(res, "weeklyPerformancePdf").result], ["DISABLED", "SKIPPED"]);
  const text = JSON.stringify(res);
  for (const bad of [privateDir, "홍길동", ".xlsx", "perf\""]) assert.ok(!text.includes(bad), bad);

  writeScheduler(s.workDir, "weekly-performance-report", { config: { enabled: true, dropboxDir: privateDir, filePrefix: "perf" },
    runs: { "2026-12-14": { since: "2026-12-14", until: "2026-12-20", state: "PENDING", attempts: [{ at: "2026-12-14T09:00:00.000Z", error: "data_incomplete meta:x" }], nextAttemptAt: "2026-12-14T09:30:00.000Z",
      sources: { meta: { status: "PARTIAL", reasons: ["secret reason"] } } } } });
  let perf = byName(await s.diag({ now })("schedulers"), "weeklyPerformancePdf");
  assert.deepEqual([perf.status, perf.result, perf.lastRun.lastErrorCode, perf.lastRun.nextAttemptAt, perf.lastRun.sources], ["RETRY_WAITING", "PASS", "data_incomplete", "2026-12-14T09:30:00.000Z", { meta: "PARTIAL" }]);
  writeScheduler(s.workDir, "weekly-performance-report", { runs: { "2026-12-14": { since: "2026-12-14", until: "2026-12-20", state: "FAILED_FINAL", attempts: [{}, {}, { at: "2026-12-15T02:55:00.000Z", error: "something /var/data/x" }] } } });
  perf = byName(await s.diag({ now })("schedulers"), "weeklyPerformancePdf");
  assert.deepEqual([perf.status, perf.result, perf.lastRun.failedAttempts, perf.lastRun.lastErrorCode, perf.lastRun.nextAttemptAt], ["FAILED_FINAL", "FAIL", 3, "OTHER", null]);

  const t2 = setup(t);
  writeScheduler(t2.workDir, "weekly-work-report", { config: { enabled: true, dropboxDir: "/x" } });
  writeScheduler(t2.workDir, "weekly-performance-report", { config: { enabled: true, dropboxDir: "/x", filePrefix: "p" } });
  res = await t2.diag({ now })("schedulers");
  assert.deepEqual(res.data.checks.map(c => [c.status, c.result]), [["CONFIG_INCOMPLETE", "FAIL"], ["NO_STATE", "PASS"]]);
  writeScheduler(t2.workDir, "weekly-work-report", { config: "{broken" });
  assert.equal(byName(await t2.diag({ now })("schedulers"), "weeklyWorkReport").status, "CONFIG_UNREADABLE");
  writeScheduler(t2.workDir, "weekly-work-report", { config: { enabled: true, dropboxDir: "/x", filePrefix: "p", templateSha256: "0".repeat(64) }, template: Buffer.from("other") });
  const pinFail = byName(await t2.diag({ now })("schedulers"), "weeklyWorkReport");
  assert.deepEqual([pinFail.template, pinFail.result], ["PIN_MISMATCH", "FAIL"]);
});

test("scheduler diagnostics never call a tick: no state, lock or file is created", async t => {
  const s = setup(t);
  writeScheduler(s.workDir, "weekly-work-report", { config: { enabled: true, dropboxDir: "/x", filePrefix: "p" } });
  const before = JSON.stringify(readdirSync(join(s.workDir, "weekly-work-report"), { recursive: true }));
  await s.diag({ now: () => new Date("2026-12-20T09:30:00.000Z") })("schedulers"); // inside the due window
  assert.equal(JSON.stringify(readdirSync(join(s.workDir, "weekly-work-report"), { recursive: true })), before);
  assert.equal(readdirSync(s.workDir).includes("weekly-performance-report"), false);
  const src = readFileSync(new URL("../scripts/system-diagnostics.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /weekly-work-scheduler|weekly-performance-scheduler|createWeekly/);
});

function fakeApi(t, handler) {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(`${req.method} ${req.url}`);
    handler(req, res);
  });
  return new Promise(r => server.listen(0, "127.0.0.1", () => { t.after(() => server.close()); r({ port: server.address().port, calls }); }));
}
const send = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const apiHandler = (overrides = {}) => (req, res) => {
  const u = req.url;
  if (overrides[u]) return overrides[u](req, res);
  if (u === "/api/promotion-analytics/campaigns") return send(res, 200, { ok: true, data: { campaigns: [{ campaignId: "demo-crm" }] }, meta: { completeness: "COMPLETE" } });
  if (u === "/api/promotion-analytics/campaigns/demo-crm") return send(res, 200, { ok: true, data: { campaign: { campaignId: "demo-crm" }, baseline: { status: "STORED", revision: 1, initialMemberStatus: { BUYER: 1, NON_BUYER: 2, UNVERIFIED: 0 }, members: [MEMBER] } }, meta: { completeness: "COMPLETE" } });
  if (u === "/api/promotion-analytics/campaigns/demo-crm/history") return send(res, 200, { ok: true, data: { snapshots: [{ point: "BASELINE", payload: { memberId: MEMBER } }] }, meta: { completeness: "COMPLETE" } });
  if (u === "/api/promotion-analytics/campaigns/demo-crm/observation") return send(res, 200, { ok: true, data: { crm: { completeness: "COMPLETE", performance: { eligibleCustomerCount: 3, purchasingCustomerCount: 0, purchaseConversionRate: 0, memberIds: [MEMBER] } },
    coupons: [{ couponNo: "7000000000000000001", completeness: "COMPLETE", performance: { couponUsageRate: 0 } }], load: { upstreamCalls: 9, elapsedMs: 50, timeExceeded: false, budgetReached: false } },
    meta: { completeness: "COMPLETE", ledgerAgreement: "SAME", baselineStatus: "STORED", token: SECRET } });
  send(res, 404, { ok: false, error: "NOT_FOUND" });
};

test("promotionApi: fixed loopback routes; observation only with observe: true and once; DB unchanged; no raw body", async t => {
  const s = setup(t);
  seedStore(s.workDir).close();
  const api = await fakeApi(t, apiHandler());
  const run = s.diag({ port: api.port });
  const res = await run("promotionApi", { campaignId: "demo-crm" });
  assert.equal(res.data.result, "PASS");
  assert.deepEqual(api.calls, ["GET /api/promotion-analytics/campaigns", "GET /api/promotion-analytics/campaigns/demo-crm", "GET /api/promotion-analytics/campaigns/demo-crm/history"]);
  assert.deepEqual([byName(res, "observation").result, byName(res, "observation").status], ["SKIPPED", "NOT_REQUESTED"]);
  assert.deepEqual(byName(res, "detail").initialMemberStatus, { BUYER: 1, NON_BUYER: 2, UNVERIFIED: 0 });
  assert.equal(byName(res, "dataUnchanged").result, "PASS");
  api.calls.length = 0;
  const obs = await run("promotionApi", { campaignId: "demo-crm", observe: true });
  assert.equal(api.calls.filter(c => c.endsWith("/observation")).length, 1);
  const o = byName(obs, "observation");
  assert.deepEqual([o.result, o.httpStatus, o.completeness, o.ledgerAgreement, o.baselineStatus, o.crm], ["PASS", 200, "COMPLETE", "SAME", "STORED", { completeness: "COMPLETE", figuresVerified: true, eligibleCustomerCount: 3, purchasingCustomerCount: 0, purchaseConversionRate: 0 }]);
  assert.deepEqual(byName(obs, "dataUnchanged").result, "PASS");
  noLeak(res); noLeak(obs);
  assert.equal(JSON.stringify(obs).includes("memberIds"), false);
});

test("promotionApi: unregistered campaign, API error, redirect and timeout are reported, not followed or retried", async t => {
  const s = setup(t);
  seedStore(s.workDir).close();
  let api = await fakeApi(t, apiHandler());
  let res = await s.diag({ port: api.port })("promotionApi", { campaignId: "not-registered" });
  assert.deepEqual([byName(res, "campaign").status, res.data.result], ["NOT_REGISTERED", "FAIL"]);
  assert.equal(api.calls.length, 1, "no detail call for an unregistered campaign");
  api = await fakeApi(t, apiHandler({
    "/api/promotion-analytics/campaigns/demo-crm": (req, r) => { r.writeHead(302, { location: "http://169.254.169.254/latest" }); r.end(); },
    "/api/promotion-analytics/campaigns/demo-crm/history": (req, r) => send(r, 503, { ok: false, error: "STORE_UNAVAILABLE" }),
    "/api/promotion-analytics/campaigns/demo-crm/observation": () => { /* never answers */ }
  }));
  const saved = LIMITS.observationTimeoutMs;
  LIMITS.observationTimeoutMs = 200;
  t.after(() => { LIMITS.observationTimeoutMs = saved; });
  res = await s.diag({ port: api.port })("promotionApi", { campaignId: "demo-crm", observe: true });
  assert.deepEqual([byName(res, "detail").httpStatus, byName(res, "detail").result], [302, "FAIL"], "redirect not followed");
  assert.deepEqual([byName(res, "history").error, byName(res, "history").result], ["STORE_UNAVAILABLE", "FAIL"]);
  assert.deepEqual([byName(res, "observation").error, byName(res, "observation").result], ["TIMEOUT", "UNAVAILABLE"]);
  assert.equal(api.calls.filter(c => c.endsWith("/observation")).length, 1, "no retry");
  assert.ok(!api.calls.some(c => c.includes("169.254")));
  const noPort = await s.diag()("promotionApi", { campaignId: "demo-crm" });
  assert.equal(byName(noPort, "loopback").status, "PORT_NOT_SET");
});

test("input allowlist: commands, SQL, paths, URLs and unknown diagnostics or arguments are refused", async t => {
  const s = setup(t);
  const api = await fakeApi(t, apiHandler());
  const run = s.diag({ port: api.port });
  const refused = [
    ["shell", {}], ["database", { sql: "DELETE FROM campaigns" }], ["database", { path: "/etc/passwd" }], ["backups", { dir: "../../" }],
    ["health", { env: "SECRET_TOKEN" }], ["promotionApi", { campaignId: "../../etc" }], ["promotionApi", { campaignId: "x; rm -rf /" }],
    ["promotionApi", { campaignId: "demo-crm", url: "http://example.com" }], ["promotionApi", { campaignId: "demo-crm", observe: "true" }],
    ["promotionApi", {}], ["promotionApi", { campaignId: "http://169.254.169.254" }], ["database", []], ["constructor", {}], ["__proto__", {}]
  ];
  for (const [name, args] of refused) {
    const r = await run(name, args);
    assert.equal(r.ok, false, `${name} ${JSON.stringify(args)}`);
    assert.ok(["UNKNOWN_DIAGNOSTIC", "INPUT_NOT_ACCEPTED", "INVALID_CAMPAIGN_ID"].includes(r.error), r.error);
    assert.equal(r.data, null);
  }
  assert.equal(api.calls.length, 0, "no API call for refused input");
  const src = readFileSync(new URL("../scripts/system-diagnostics.mjs", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(src, /child_process|\bexec\(|spawn|\beval\(|new Function|writeFile|unlink|rmSync|mkdir|VACUUM|wal_checkpoint|initAnalyticsStore|openAnalyticsStore\(/);
});

test("duplicate runs join, results stay small, internal errors are codes only", async t => {
  const s = setup(t);
  seedStore(s.workDir).close();
  let release;
  const api = await fakeApi(t, apiHandler({ "/api/promotion-analytics/campaigns": (req, r) => { release = () => send(r, 200, { ok: true, data: { campaigns: [] } }); } }));
  const run = s.diag({ port: api.port });
  const a = run("promotionApi", { campaignId: "demo-crm" }), b = run("promotionApi", { campaignId: "demo-crm" });
  await new Promise(r => setTimeout(r, 100));
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(api.calls.length, 1, "joined");
  assert.deepEqual(ra.data, rb.data);
  for (const name of ["health", "database", "backups", "schedulers"]) assert.ok(JSON.stringify(await run(name)).length <= LIMITS.maxResultBytes);
  const broken = createSystemDiagnostics({ workDir: s.workDir, port: 1, fetchImpl: () => { throw new Error(`boom ${SECRET}`); } });
  const r = await broken("promotionApi", { campaignId: "demo-crm" });
  assert.equal(byName(r, "campaigns").result, "UNAVAILABLE");
  noLeak(r);
});

test("nextSundayRun and error codes", () => {
  assert.equal(_internal.nextSundayRun(new Date("2026-12-20T08:59:00.000Z")), "2026-12-20T09:00:00.000Z");
  assert.equal(_internal.nextSundayRun(new Date("2026-12-20T09:01:00.000Z")), "2026-12-27T09:00:00.000Z");
  assert.equal(_internal.errorCode("template_sha256_mismatch abc"), "template_sha256_mismatch");
  assert.equal(_internal.errorCode("HTTP 409 path/conflict"), "conflict");
  assert.equal(_internal.errorCode("anything else"), "OTHER");
});

test("limits: rows, backup count, result size and timeout are enforced and never shown as COMPLETE or PASS; the run lock is released", async t => {
  const s = setup(t);
  const db = seedStore(s.workDir);
  const dir = join(s.workDir, "promotion-analytics", "backups");
  backupAnalyticsStore(db, join(dir, backupName("2026-12-10T00:00:00.000Z")));
  backupAnalyticsStore(db, join(dir, backupName("2026-12-11T00:00:00.000Z")));
  db.close();
  const saved = { ...LIMITS };
  t.after(() => Object.assign(LIMITS, saved));
  LIMITS.maxRows = 2;
  const big = await s.diag()("database");
  assert.deepEqual([big.data.result, big.meta.completeness, byName(big, "store").status], ["UNAVAILABLE", "UNAVAILABLE", "TOO_LARGE"]);
  LIMITS.maxRows = saved.maxRows;
  LIMITS.maxBackups = 1;
  const few = await s.diag()("backups");
  assert.deepEqual([byName(few, "backupLimit").status, byName(few, "backupLimit").notRead, few.data.result, few.meta.completeness], ["NOT_ALL_READ", 1, "UNAVAILABLE", "PARTIAL"]);
  LIMITS.maxBackups = saved.maxBackups;
  LIMITS.maxResultBytes = 200;
  const tooLarge = await s.diag()("database");
  assert.deepEqual([tooLarge.ok, tooLarge.error, tooLarge.meta.completeness], [false, "RESULT_TOO_LARGE", "UNAVAILABLE"]);
  LIMITS.maxResultBytes = saved.maxResultBytes;
  // A hanging API: the diagnostic times out, then the lock is free and the next run starts (and is answered).
  let hang = true;
  const api = await fakeApi(t, apiHandler({ "/api/promotion-analytics/campaigns": (req, r) => { if (!hang) send(r, 200, { ok: true, data: { campaigns: [] } }); } }));
  LIMITS.timeoutMs = 150;
  const run = s.diag({ port: api.port });
  const timedOut = await run("promotionApi", { campaignId: "demo-crm" });
  assert.deepEqual([timedOut.ok, timedOut.error, timedOut.meta.completeness], [false, "DIAGNOSTIC_TIMEOUT", "UNAVAILABLE"]);
  hang = false;
  LIMITS.timeoutMs = saved.timeoutMs;
  await new Promise(r => setTimeout(r, 50)); // the aborted run settles (its fetch was cancelled)
  const next = await run("promotionApi", { campaignId: "demo-crm" });
  assert.equal(next.ok, true, "lock released after the timeout");
  assert.equal(byName(next, "campaign").status, "NOT_REGISTERED");
});

test("timeout cancels the run's fetch; repeated calls never start a second run before the first has ended", async t => {
  const s = setup(t);
  seedStore(s.workDir).close();
  let started = 0, aborted = 0, release = null;
  // Fake fetch: the first campaigns call hangs and ignores nothing; it reports when its signal aborts.
  const fetchImpl = (url, { signal }) => new Promise((resolve, reject) => {
    started += 1;
    const respond = () => resolve(new Response(JSON.stringify({ ok: true, data: { campaigns: [] } }), { status: 200 }));
    if (release === null) release = respond; else return respond();
    signal.addEventListener("abort", () => { aborted += 1; reject(Object.assign(new Error("aborted"), { name: "AbortError" })); }, { once: true });
  });
  const saved = { ...LIMITS };
  t.after(() => Object.assign(LIMITS, saved));
  LIMITS.timeoutMs = 100;
  const run = createSystemDiagnostics({ workDir: s.workDir, port: 1, fetchImpl });
  const first = await run("promotionApi", { campaignId: "demo-crm" });
  assert.deepEqual([first.ok, first.error], [false, "DIAGNOSTIC_TIMEOUT"]);
  assert.equal(aborted, 1, "the fetch in flight was cancelled");
  await new Promise(r => setTimeout(r, 30));
  for (let i = 0; i < 5; i++) await run("promotionApi", { campaignId: "demo-crm" });
  assert.ok(started <= 6, "each later call runs at most once, one at a time");

  // A run whose work cannot be cancelled keeps its slot: repeats and other arguments are refused, nothing piles up.
  let finish;
  const stuck = createSystemDiagnostics({ workDir: s.workDir, port: 1, fetchImpl: () => new Promise(r => { started += 1; finish = () => r(new Response(JSON.stringify({ ok: true, data: { campaigns: [] } }))); }) });
  started = 0;
  const a = await stuck("promotionApi", { campaignId: "demo-crm" });
  assert.equal(a.error, "DIAGNOSTIC_TIMEOUT");
  const repeats = await Promise.all(Array.from({ length: 10 }, () => stuck("promotionApi", { campaignId: "demo-crm" })));
  assert.ok(repeats.every(r => r.error === "DIAGNOSTIC_STILL_STOPPING"), "same diagnostic refused while the old run has not ended");
  assert.equal((await stuck("promotionApi", { campaignId: "other-campaign" })).error, "DIAGNOSTIC_STILL_STOPPING");
  assert.equal(started, 1, "no second run started");
  assert.equal((await stuck("health")).ok, true, "other diagnostics are not blocked");
  finish();
  await new Promise(r => setTimeout(r, 30));
  const after = stuck("promotionApi", { campaignId: "demo-crm" });
  await new Promise(r => setTimeout(r, 10));
  finish();
  assert.equal((await after).ok, true, "slot freed once the old run ended: no permanent lock");
  assert.equal(started, 2);
});

test("a different argument set while a run is active gets DIAGNOSTIC_BUSY; the same set joins", async t => {
  const s = setup(t);
  seedStore(s.workDir).close();
  let release;
  const api = await fakeApi(t, apiHandler({ "/api/promotion-analytics/campaigns": (req, r) => { release = () => send(r, 200, { ok: true, data: { campaigns: [] } }); } }));
  const run = s.diag({ port: api.port });
  const a = run("promotionApi", { campaignId: "demo-crm" });
  await new Promise(r => setTimeout(r, 50));
  const b = run("promotionApi", { campaignId: "demo-crm" });
  assert.equal((await run("promotionApi", { campaignId: "demo-crm", observe: true })).error, "DIAGNOSTIC_BUSY");
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.ok && rb.ok, true);
  assert.equal(api.calls.length, 1);
});

test("a linked store, analytics folder, runs folder or run week is never followed", async t => {
  const s = setup(t);
  const other = join(s.root, "other");
  mkdirSync(other);
  seedStore(other).close();
  symlinkSync(join(other, "promotion-analytics"), join(s.workDir, "promotion-analytics"));
  assert.deepEqual([(await s.diag()("database")).data.result, byName(await s.diag()("database"), "store").status], ["FAIL", "SYMLINK_REFUSED"]);
  rmSync(join(s.workDir, "promotion-analytics"));
  mkdirSync(join(s.workDir, "promotion-analytics"));
  symlinkSync(analyticsStorePath(other), analyticsStorePath(s.workDir));
  assert.equal(byName(await s.diag()("database"), "store").status, "SYMLINK_REFUSED");
  const outsideRuns = join(s.root, "runs-outside", "2026-12-14");
  mkdirSync(outsideRuns, { recursive: true });
  writeFileSync(join(outsideRuns, "state.json"), JSON.stringify({ since: "2026-12-14", state: "UPLOADED", attempts: [] }));
  writeScheduler(s.workDir, "weekly-work-report", { config: { enabled: true, dropboxDir: "/x", filePrefix: "p" } });
  mkdirSync(join(s.workDir, "weekly-work-report", "runs"));
  symlinkSync(outsideRuns, join(s.workDir, "weekly-work-report", "runs", "2026-12-14"));
  writeScheduler(s.workDir, "weekly-performance-report", { config: { enabled: true, dropboxDir: "/x", filePrefix: "p" } });
  symlinkSync(join(s.root, "runs-outside"), join(s.workDir, "weekly-performance-report", "runs"));
  const res = await s.diag()("schedulers");
  assert.deepEqual(res.data.checks.map(c => c.status), ["NO_STATE", "NO_STATE"], "linked run folders are not read");
});

// ---- STEP 4-B: HTTP success is not data verification; backups compared by schemaHash + logical-v1 ---------------------
const P = "/api/promotion-analytics/campaigns";
const okDetail = (meta = {}, baseline = {}) => (req, r) => send(r, 200, { ok: true, data: { campaign: { campaignId: "demo-crm" },
  baseline: { status: "STORED", revision: 1, initialMemberStatus: { BUYER: 1, NON_BUYER: 2, UNVERIFIED: 0 }, ...baseline } }, meta: { completeness: "COMPLETE", ...meta } });
const okObservation = ({ meta = {}, load = {}, crmCompleteness = "COMPLETE" } = {}) => (req, r) => send(r, 200, { ok: true,
  data: { crm: { completeness: crmCompleteness, performance: { eligibleCustomerCount: 3, purchasingCustomerCount: 1, purchaseConversionRate: 0.33 } },
    coupons: [{ couponNo: "7000000000000000001", completeness: crmCompleteness, performance: { couponUsageRate: 0.5 } }],
    load: { upstreamCalls: 4, elapsedMs: 20, timeExceeded: false, budgetReached: false, ...load } },
  meta: { completeness: "COMPLETE", ledgerAgreement: "SAME", baselineStatus: "STORED", ...meta } });

async function apiRun(t, overrides, args = { campaignId: "demo-crm", observe: true }) {
  const s = setup(t);
  seedStore(s.workDir).close();
  const api = await fakeApi(t, apiHandler(overrides));
  return { s, api, res: await s.diag({ port: api.port })("promotionApi", args) };
}

test("API HTTP 200 with ok:false or a missing response structure is FAIL, never PASS", async t => {
  const cases = [
    [{ [P]: (q, r) => send(r, 200, { ok: false, error: "STORE_UNAVAILABLE", meta: { completeness: "COMPLETE" } }) }, "campaigns", "API_ERROR"],
    [{ [P]: (q, r) => send(r, 200, { ok: true, data: {}, meta: { completeness: "COMPLETE" } }) }, "campaigns", "SHAPE_INVALID"],
    [{ [`${P}/demo-crm`]: (q, r) => send(r, 200, { ok: false, error: "x".repeat(200), data: null }) }, "detail", "API_ERROR"],
    [{ [`${P}/demo-crm`]: (q, r) => send(r, 200, { ok: true, data: { baseline: { status: "STORED" } }, meta: { completeness: "COMPLETE" } }) }, "detail", "SHAPE_INVALID"],
    [{ [`${P}/demo-crm/history`]: (q, r) => send(r, 200, { ok: true, data: { snapshots: "none" }, meta: { completeness: "COMPLETE" } }) }, "history", "SHAPE_INVALID"],
    [{ [`${P}/demo-crm/observation`]: (q, r) => send(r, 200, { ok: true, data: { crm: {} }, meta: { completeness: "COMPLETE", ledgerAgreement: "SAME", baselineStatus: "STORED" } }) }, "observation", "SHAPE_INVALID"],
    [{ [`${P}/demo-crm/observation`]: (q, r) => send(r, 200, { ok: false, error: "OBSERVATION_BUSY" }) }, "observation", "API_ERROR"]
  ];
  for (const [overrides, name, dataStatus] of cases) {
    const { res } = await apiRun(t, overrides);
    const c = byName(res, name);
    assert.deepEqual([c.result, c.dataStatus], ["FAIL", dataStatus], `${name} ${dataStatus}`);
    assert.equal(res.data.result, "FAIL");
    assert.notEqual(res.meta.completeness, "COMPLETE", `${name} ${dataStatus}`);
  }
  // A long or free-text API error is never passed through.
  const { res } = await apiRun(t, cases[2][0]);
  assert.equal(byName(res, "detail").error, "OTHER");
});

test("API meta.completeness PARTIAL / UNVERIFIED / UNAVAILABLE are not verified; INCONSISTENT is FAIL", async t => {
  for (const [state, result] of [["PARTIAL", "UNAVAILABLE"], ["UNVERIFIED", "UNAVAILABLE"], ["UNAVAILABLE", "UNAVAILABLE"], ["INCONSISTENT", "FAIL"], [undefined, "UNAVAILABLE"], ["WEIRD", "UNAVAILABLE"]]) {
    for (const route of ["detail", "history", "observation"]) {
      const path = route === "detail" ? `${P}/demo-crm` : `${P}/demo-crm/${route}`;
      const handler = route === "detail" ? okDetail({ completeness: state })
        : route === "history" ? (q, r) => send(r, 200, { ok: true, data: { snapshots: [] }, meta: { completeness: state } })
        : okObservation({ meta: { completeness: state } });
      const { res } = await apiRun(t, { [path]: handler });
      const c = byName(res, route);
      assert.deepEqual([c.result, c.dataStatus], [result, "NOT_VERIFIED"], `${route} ${state}`);
      assert.equal(c.completeness, ["PARTIAL", "UNVERIFIED", "UNAVAILABLE", "INCONSISTENT"].includes(state) ? state : null, "only known states are echoed");
      assert.notEqual(res.meta.completeness, "COMPLETE", `${route} ${state}`);
      assert.notEqual(res.data.result, "PASS");
    }
  }
  // An unverified BASELINE in the detail is not verified even if meta says COMPLETE.
  const { res } = await apiRun(t, { [`${P}/demo-crm`]: okDetail({}, { status: "UNVERIFIED" }) });
  assert.deepEqual([byName(res, "detail").result, byName(res, "detail").issues], ["UNAVAILABLE", ["BASELINE_UNVERIFIED"]]);
});

test("observation: ledger DIFFERENT is FAIL, UNKNOWN / budget / time / unverified BASELINE are not verified; figures marked unverified", async t => {
  const cases = [
    [{ meta: { ledgerAgreement: "DIFFERENT" } }, "FAIL", ["LEDGER_DIFFERENT"]],
    [{ meta: { ledgerAgreement: "UNKNOWN" } }, "UNAVAILABLE", ["LEDGER_UNKNOWN"]],
    [{ meta: { baselineStatus: "UNVERIFIED" } }, "UNAVAILABLE", ["BASELINE_UNVERIFIED"]],
    [{ load: { budgetReached: true } }, "UNAVAILABLE", ["BUDGET_REACHED"]],
    [{ load: { timeExceeded: true, budgetReached: true } }, "UNAVAILABLE", ["BUDGET_REACHED", "TIME_EXCEEDED"]],
    [{ meta: { ledgerAgreement: "MAYBE" } }, "FAIL", null]
  ];
  for (const [opt, result, issues] of cases) {
    const { res } = await apiRun(t, { [`${P}/demo-crm/observation`]: okObservation(opt) });
    const o = byName(res, "observation");
    assert.equal(o.result, result, JSON.stringify(opt));
    if (issues) assert.deepEqual(o.issues, issues);
    else assert.equal(o.dataStatus, "SHAPE_INVALID", "unknown ledgerAgreement is not passed through");
    assert.equal(o.crm.figuresVerified, false);
    assert.ok(o.coupons.every(k => k.figuresVerified === false));
    assert.notEqual(res.meta.completeness, "COMPLETE");
  }
  // CRM part not COMPLETE: the observation verdict may follow meta, but figures stay unverified.
  const { res } = await apiRun(t, { [`${P}/demo-crm/observation`]: okObservation({ crmCompleteness: "PARTIAL" }) });
  assert.deepEqual([byName(res, "observation").crm.completeness, byName(res, "observation").crm.figuresVerified], ["PARTIAL", false]);
});

test("normal API, store and backups: PASS, COMPLETE, verified figures, data unchanged by schemaHash + logical hash; observe off stays SKIPPED", async t => {
  const s = setup(t);
  const db = seedStore(s.workDir);
  const dir = join(s.workDir, "promotion-analytics", "backups");
  mkdirSync(dir);
  backupAnalyticsStore(db, join(dir, backupName("2026-12-10T00:00:00.000Z")));
  db.close();
  const api = await fakeApi(t, apiHandler({ [`${P}/demo-crm/observation`]: okObservation() }));
  const res = await s.diag({ port: api.port })("promotionApi", { campaignId: "demo-crm", observe: true });
  assert.deepEqual([res.data.result, res.meta.completeness], ["PASS", "COMPLETE"]);
  for (const n of ["store.integrity", "store.schema", "store.rows", "campaigns", "detail", "history", "observation", "dataUnchanged"]) assert.equal(byName(res, n).result, "PASS", n);
  assert.equal(byName(res, "observation").crm.figuresVerified, true);
  assert.deepEqual([byName(res, "dataUnchanged").storeUnchanged, byName(res, "dataUnchanged").backupsUnchanged, byName(res, "dataUnchanged").backupFilesCompared], [true, true, 1]);
  const off = await s.diag({ port: api.port })("promotionApi", { campaignId: "demo-crm" });
  assert.deepEqual([byName(off, "observation").result, off.data.result, off.meta.completeness], ["SKIPPED", "PASS", "COMPLETE"]);
});

test("backup with the same size and modified time but different logical data is a change (FAIL)", async t => {
  const s = setup(t);
  const db = seedStore(s.workDir);
  const dir = join(s.workDir, "promotion-analytics", "backups");
  mkdirSync(dir);
  const target = join(dir, backupName("2026-12-10T00:00:00.000Z"));
  backupAnalyticsStore(db, target);
  db.close();
  const altered = join(s.root, "altered.sqlite");
  copyFileSync(target, altered);
  const x = new DatabaseSync(altered);
  x.exec("PRAGMA journal_mode = DELETE");
  x.prepare("UPDATE campaigns SET updated_at = ?").run("2026-12-01T01:00:00.999Z");
  x.close();
  assert.equal(statSync(altered).size, statSync(target).size, "same size");
  const { atime, mtime } = statSync(target);
  const api = await fakeApi(t, apiHandler({ [`${P}/demo-crm`]: (q, r) => { copyFileSync(altered, target); utimesSync(target, atime, mtime); okDetail()(q, r); } }));
  const res = await s.diag({ port: api.port })("promotionApi", { campaignId: "demo-crm" });
  assert.equal(statSync(target).mtimeMs, mtime.getTime(), "same modified time");
  const d = byName(res, "dataUnchanged");
  assert.deepEqual([d.result, d.storeUnchanged, d.backupsUnchanged], ["FAIL", true, false]);
  assert.equal(res.data.result, "FAIL");
});

test("backups unread before and after, or past the limits, give unknown (UNAVAILABLE), never unchanged", async t => {
  // Folder replaced by a symbolic link: not a real folder on both sides.
  let s = setup(t);
  seedStore(s.workDir).close();
  const elsewhere = join(s.root, "elsewhere");
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, join(s.workDir, "promotion-analytics", "backups"));
  let api = await fakeApi(t, apiHandler());
  let d = byName(await s.diag({ port: api.port })("promotionApi", { campaignId: "demo-crm" }), "dataUnchanged");
  assert.deepEqual([d.result, d.backupsUnchanged, d.backupsReadBefore, d.backupsReadAfter], ["UNAVAILABLE", null, "NOT_A_REAL_FOLDER", "NOT_A_REAL_FOLDER"]);

  // Unreadable backup file (not SQLite) on both sides.
  s = setup(t);
  seedStore(s.workDir).close();
  mkdirSync(join(s.workDir, "promotion-analytics", "backups"));
  writeFileSync(join(s.workDir, "promotion-analytics", "backups", backupName("2026-12-10T00:00:00.000Z")), "not a database");
  api = await fakeApi(t, apiHandler());
  let res = await s.diag({ port: api.port })("promotionApi", { campaignId: "demo-crm" });
  d = byName(res, "dataUnchanged");
  assert.deepEqual([d.result, d.backupsUnchanged], ["UNAVAILABLE", null]);
  assert.notEqual(res.meta.completeness, "COMPLETE");

  // Backup count, backup size and store row limits.
  const saved = { ...LIMITS };
  t.after(() => Object.assign(LIMITS, saved));
  s = setup(t);
  const db = seedStore(s.workDir);
  const dir = join(s.workDir, "promotion-analytics", "backups");
  mkdirSync(dir);
  backupAnalyticsStore(db, join(dir, backupName("2026-12-10T00:00:00.000Z")));
  backupAnalyticsStore(db, join(dir, backupName("2026-12-11T00:00:00.000Z")));
  db.close();
  api = await fakeApi(t, apiHandler());
  LIMITS.maxBackups = 1;
  d = byName(await s.diag({ port: api.port })("promotionApi", { campaignId: "demo-crm" }), "dataUnchanged");
  assert.deepEqual([d.result, d.backupsReadBefore], ["UNAVAILABLE", "NOT_ALL_READ"]);
  LIMITS.maxBackups = saved.maxBackups;
  LIMITS.maxBackupBytes = 10;
  d = byName(await s.diag({ port: api.port })("promotionApi", { campaignId: "demo-crm" }), "dataUnchanged");
  assert.deepEqual([d.result, d.backupsUnchanged], ["UNAVAILABLE", null]);
  LIMITS.maxBackupBytes = saved.maxBackupBytes;
  LIMITS.maxRows = 1;
  res = await s.diag({ port: api.port })("promotionApi", { campaignId: "demo-crm" });
  d = byName(res, "dataUnchanged");
  assert.deepEqual([d.result, d.storeUnchanged, d.storeLogicalHashBefore], ["UNAVAILABLE", null, null], "null and null are never equal");
  assert.equal(byName(res, "store.store").status, "TOO_LARGE");
  assert.notEqual(res.meta.completeness, "COMPLETE");
});

test("a damaged or mismatched store fails the API diagnostic even when nothing changed", async t => {
  const s = setup(t);
  seedStore(s.workDir).close();
  const x = new DatabaseSync(analyticsStorePath(s.workDir));
  x.exec("PRAGMA user_version = 999");
  x.close();
  const api = await fakeApi(t, apiHandler());
  const res = await s.diag({ port: api.port })("promotionApi", { campaignId: "demo-crm" });
  assert.equal(res.data.result, "FAIL");
  assert.ok(res.data.checks.some(c => c.name.startsWith("store.") && c.result === "FAIL"));
  assert.notEqual(byName(res, "dataUnchanged").result, "PASS");
});

test("observation: top-level COMPLETE is not enough; a PARTIAL CRM or coupon part or missing figures is never PASS", async t => {
  const variants = [
    ["crm PARTIAL", okObservation({ crmCompleteness: "PARTIAL" }), "UNAVAILABLE", "CRM_PARTIAL"],
    ["crm INCONSISTENT", okObservation({ crmCompleteness: "INCONSISTENT" }), "FAIL", "CRM_INCONSISTENT"],
    ["coupon UNVERIFIED", (q, r) => send(r, 200, { ok: true, data: { crm: { completeness: "COMPLETE", performance: { eligibleCustomerCount: 3, purchasingCustomerCount: 1, purchaseConversionRate: 0.3 } },
      coupons: [{ couponNo: "7000000000000000001", completeness: "COMPLETE", performance: { couponUsageRate: 0.5 } }, { couponNo: "7000000000000000002", completeness: "UNVERIFIED", performance: null }],
      load: { timeExceeded: false, budgetReached: false } }, meta: { completeness: "COMPLETE", ledgerAgreement: "SAME", baselineStatus: "STORED" } }), "UNAVAILABLE", "COUPON_UNVERIFIED"],
    ["crm figures missing", (q, r) => send(r, 200, { ok: true, data: { crm: { completeness: "COMPLETE", performance: { eligibleCustomerCount: 3 } }, coupons: [],
      load: { timeExceeded: false, budgetReached: false } }, meta: { completeness: "COMPLETE", ledgerAgreement: "SAME", baselineStatus: "STORED" } }), "UNAVAILABLE", "FIGURES_MISSING"],
    ["coupon rate missing", (q, r) => send(r, 200, { ok: true, data: { crm: { completeness: "COMPLETE", performance: { eligibleCustomerCount: 3, purchasingCustomerCount: 1, purchaseConversionRate: 0.3 } },
      coupons: [{ couponNo: "7000000000000000001", completeness: "COMPLETE", performance: {} }], load: { timeExceeded: false, budgetReached: false } },
      meta: { completeness: "COMPLETE", ledgerAgreement: "SAME", baselineStatus: "STORED" } }), "UNAVAILABLE", "FIGURES_MISSING"]
  ];
  for (const [label, handler, result, issue] of variants) {
    const { res } = await apiRun(t, { [`${P}/demo-crm/observation`]: handler });
    const o = byName(res, "observation");
    assert.equal(o.result, result, label);
    assert.ok(o.issues.includes(issue), `${label}: ${o.issues}`);
    assert.equal(o.crm.figuresVerified, false, label);
    assert.notEqual(res.data.result, "PASS", label);
    assert.notEqual(res.meta.completeness, "COMPLETE", label);
  }
  // Coupons list missing entirely is a broken shape.
  const { res } = await apiRun(t, { [`${P}/demo-crm/observation`]: (q, r) => send(r, 200, { ok: true, data: { crm: { completeness: "COMPLETE", performance: { eligibleCustomerCount: 3, purchasingCustomerCount: 1, purchaseConversionRate: 0.3 } },
    load: { timeExceeded: false, budgetReached: false } }, meta: { completeness: "COMPLETE", ledgerAgreement: "SAME", baselineStatus: "STORED" } }) });
  assert.deepEqual([byName(res, "observation").result, byName(res, "observation").dataStatus], ["FAIL", "SHAPE_INVALID"]);
});

test("backups folder: ENOENT is absence; an access failure is UNREADABLE (unknown), never a normal absence", { skip: process.getuid?.() === 0 && "root ignores permissions" }, async t => {
  const s = setup(t);
  seedStore(s.workDir).close();
  const analytics = join(s.workDir, "promotion-analytics");
  const dir = join(analytics, "backups");
  const api = await fakeApi(t, apiHandler());
  const run = s.diag({ port: api.port });
  // Real absence.
  assert.deepEqual([byName(await run("backups"), "backupFolder").status, byName(await run("backups"), "backupFolder").result], ["MISSING", "UNAVAILABLE"]);
  assert.deepEqual([byName(await run("promotionApi", { campaignId: "demo-crm" }), "dataUnchanged").backupsReadBefore], ["MISSING"]);
  // Folder exists but cannot be listed (EACCES on readdir).
  mkdirSync(dir);
  chmodSync(dir, 0o000);
  t.after(() => { try { chmodSync(dir, 0o755); } catch { /* removed */ } });
  let c = byName(await run("backups"), "backupFolder");
  assert.deepEqual([c.status, c.result], ["UNREADABLE", "UNAVAILABLE"]);
  let d = byName(await run("promotionApi", { campaignId: "demo-crm" }), "dataUnchanged");
  assert.deepEqual([d.result, d.backupsUnchanged, d.backupsReadBefore], ["UNAVAILABLE", null, "UNREADABLE"]);
  chmodSync(dir, 0o755);
  // Folder cannot even be looked up (EACCES on lstat): the parent is not searchable.
  chmodSync(analytics, 0o600);
  t.after(() => { try { chmodSync(analytics, 0o755); } catch { /* removed */ } });
  c = byName(await run("backups"), "backupFolder");
  assert.deepEqual([c.status, c.result], ["UNREADABLE", "UNAVAILABLE"]);
  chmodSync(analytics, 0o755);
});
