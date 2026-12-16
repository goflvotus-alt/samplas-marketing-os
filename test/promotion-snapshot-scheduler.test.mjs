// PROMOTION ANALYTICS STEP 6-B: automatic snapshot scheduler. Synthetic SQLite store, temporary WORK_DIR, fake Cafe24
// gateway and a virtual clock only: no live Cafe24 call, no production store or config.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { checkState, createPromotionSnapshotScheduler, parseConfig, RETRY_MS } from "../scripts/promotion-snapshot-scheduler.mjs";
import { collectPerformanceSnapshot, SNAPSHOT_SOURCE } from "../scripts/promotion-snapshot-collect.mjs";
import { createObservationGate, createPromotionDashboardApi } from "../scripts/promotion-dashboard-api.mjs";
import { ToolError } from "../scripts/mcp/upstream.mjs";
import { COLLECT_GRACE_MS } from "../scripts/promotion-performance.mjs";
import { getCampaign, initAnalyticsStore, openAnalyticsStore, openAnalyticsStoreReadOnly, registerCampaign, saveBaselineMembers, saveSnapshot, updateCampaign } from "../scripts/promotion-analytics.mjs";

const ID = "garage-receipt-final";
const COUPON = "6086973523300001311";
const TEST_ISSUE = "6086973556601830181";
const ISSUED = "2026-12-11T06:25:23.000Z", EXPIRES = "2027-03-11T06:25:23.000Z";
const DAY = 86_400_000;
const D = n => Date.parse(ISSUED) + n * DAY;
const D7 = D(7);
const CUSTOMERS = Array.from({ length: 10 }, (_, i) => `cust${String(i + 1).padStart(2, "0")}`);
const issueNo = i => String(6087006700000001000n + BigInt(i));
const TABLES = ["campaigns", "campaign_coupons", "audience", "audience_changes", "audience_imports", "baseline_members", "snapshots"];
const PRIVATE = /cust\d\d|tester|6087006700|6086973556601830181|2026\d{4}-\d{7}|Basic |secret/;
const ORDER_ID = "20261215-0000001";
const P = "/api/promotion-analytics/campaigns";
const CONFIG = { enabled: true, campaigns: [{ campaignId: ID, startPoint: "D+7" }] };

// Same synthetic store and fake gateway as test/promotion-snapshot-collect.test.mjs.
function makeStore(dir, { baseline = {} } = {}) {
  const path = join(dir, "promotion-analytics", "promotion-analytics.sqlite");
  const db = initAnalyticsStore(path);
  registerCampaign(db, { campaignId: ID, campaignName: "GARAGE SALE 26AW RECEIPT EVENT", campaignType: "CRM_CONVERSION", campaignStatus: "ACTIVE", primaryKpi: "conversion",
    coupons: [{ couponNo: COUPON, termsSnapshot: { couponNo: COUPON, name: "GARAGE" } }], campaignStartAt: ISSUED, campaignEndAt: EXPIRES }, Date.parse("2026-12-11T07:00:00Z"));
  const ins = db.prepare("INSERT INTO audience VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const at = "2026-12-11T07:00:00.000Z";
  CUSTOMERS.forEach((m, i) => ins.run(COUPON, issueNo(i), ID, "act", m, ISSUED, EXPIRES, "CUSTOMER", 0, null, "test", at, at, "test"));
  ins.run(COUPON, TEST_ISSUE, ID, "act", "tester", ISSUED, EXPIRES, "TEST", 1, "test issue", "test", at, at, "test");
  db.prepare("INSERT INTO audience_imports VALUES (?, ?, ?, ?, ?)").run(ID, "act", COUPON, at, "{}");
  const period = { since: "2026-09-12", until: "2026-12-10" };
  saveSnapshot(db, { campaignId: ID, point: "BASELINE", calcVersion: "baseline-v1", asOf: ISSUED, source: "s", readCompleteness: "COMPLETE", completeness: "COMPLETE", ...baseline,
    payload: { period, issuedCouponCount: 10, uniqueCustomerCount: 10, testIssueCount: 1, excludedIssueCount: 0, buyers: 1, nonBuyers: 9, paidOrders: 2, paidAmount: 327000, partialClaimOrders: 0 }, now: Date.parse(at) });
  saveBaselineMembers(db, { campaignId: ID, calcVersion: "baseline-v1", period, members: CUSTOMERS.map((m, i) => ({ memberId: m, buyer: i === 0, paidOrders: i === 0 ? 2 : 0, partialClaimOrders: 0 })) });
  db.close();
  return path;
}
const tableHash = (path, keep = () => true) => {
  const db = openAnalyticsStoreReadOnly(path);
  try { return createHash("sha256").update(JSON.stringify(TABLES.map(t => db.prepare(`SELECT * FROM ${t}`).all().filter(r => keep(t, r)).map(r => JSON.stringify(r)).sort()))).digest("hex"); }
  finally { db.close(); }
};
const rows = (path, point = "D+7") => {
  const db = openAnalyticsStoreReadOnly(path);
  try { return db.prepare("SELECT * FROM snapshots WHERE campaign_id = ? AND point = ? ORDER BY calc_version, revision").all(ID, point); } finally { db.close(); }
};
const purchase = { order_id: ORDER_ID, member_id: "cust03", paid: "T", canceled: "F", order_date: "2026-12-15T10:00:00+09:00",
  initial_order_amount: { payment_amount: "50000", coupon_discount_price: "0" }, actual_order_amount: { payment_amount: "50000", coupon_discount_price: "0" },
  items: [{ order_item_code: `${ORDER_ID}-01`, order_status: "N40", payment_amount: "50000" }] };
function fakeUpstream({ memberFail = () => false, usedOnSecondRead = false, onMember = async () => {} } = {}) {
  const calls = { member: 0 };
  const ledger = [{ coupon_no: COUPON, issue_no: TEST_ISSUE, member_id: "tester", used_coupon: "F" },
    ...CUSTOMERS.map((m, i) => ({ coupon_no: COUPON, issue_no: issueNo(i), member_id: m, used_coupon: "F" }))];
  let issues = 0;
  return { calls, up: {
    async getCouponJson(path, params) {
      if (path === "/api/coupon-director/coupons") return { ok: true, coupons: [{ coupon_no: COUPON, issued_count: "11" }] };
      if (path.endsWith("/issues")) {
        issues++;
        if (params.offset) return { ok: true, issues: [] };
        return { ok: true, issues: usedOnSecondRead && issues > 1 ? ledger.map(r => r.member_id === "cust05" ? { ...r, used_coupon: "T", used_date: "2026-12-14T10:00:00+09:00" } : r) : ledger };
      }
      if (path === "/api/coupon-director/orders/coupons") return { ok: true, coupons: [] };
      if (path.endsWith(ORDER_ID)) return { ok: true, order: purchase };
      throw new ToolError("UPSTREAM_UNAVAILABLE", "x", { details: { status: 404 } });
    },
    async getMemberJson(path, q) {
      calls.member++;
      await onMember(q.member_id, calls.member);
      if (memberFail(q.member_id, calls.member)) throw new ToolError("UPSTREAM_UNAVAILABLE", "x");
      return { ok: true, orders: q.member_id === "cust03" ? [purchase] : [] };
    }
  } };
}

// One scheduler on a temporary WORK_DIR: config written as given (null = no file), virtual clock, captured log.
function setup(t, { config = CONFIG, at = D7 + 60_000, upstream = fakeUpstream(), gate = createObservationGate(), store = {}, dir, wrap = m => m } = {}) {
  if (!dir) {
    dir = mkdtempSync(join(tmpdir(), "promo-sched-"));
    t.after(() => { chmodAll(dir); rmSync(dir, { recursive: true, force: true }); });
    makeStore(dir, store);
  }
  const schedDir = join(dir, "promotion-analytics", "scheduler");
  if (config !== null) { mkdirSync(schedDir, { recursive: true }); writeFileSync(join(schedDir, "config.json"), typeof config === "string" ? config : JSON.stringify(config)); }
  const clock = { t: at };
  const lines = [];
  const log = { log: l => lines.push(l), error: l => lines.push(l) };
  let made = 0, loaded = 0;
  const tick = createPromotionSnapshotScheduler({ workDir: dir, now: () => clock.t, log, load: async () => ({ gate, upstream: () => { made++; return upstream.up; } }),
    modules: async () => { loaded++; return wrap({ ...(await import("../scripts/promotion-snapshot-collect.mjs")), ...(await import("../scripts/promotion-analytics.mjs")), ...(await import("../scripts/promotion-performance.mjs")) }); } });
  const storePath = join(dir, "promotion-analytics", "promotion-analytics.sqlite");
  const statePath = point => join(schedDir, "runs", ID, point, "state.json");
  const state = (point = "D+7") => existsSync(statePath(point)) ? JSON.parse(readFileSync(statePath(point), "utf8")) : null;
  return { dir, schedDir, storePath, clock, lines, tick, gate, made: () => made, loaded: () => loaded, state, statePath, calls: upstream.calls };
}
function chmodAll(dir) { try { for (const e of readdirSync(dir, { recursive: true })) chmodSync(join(dir, e), 0o700); } catch {} }
const writeState = (s, point, value) => { mkdirSync(join(s.schedDir, "runs", ID, point), { recursive: true }); writeFileSync(s.statePath(point), typeof value === "string" ? value : JSON.stringify(value)); };
function call(api, path) {
  return new Promise((resolve, reject) => {
    const res = { setHeader: () => {}, writeHead: (status) => { res.status = status; }, end: body => resolve({ status: res.status, body: JSON.parse(body) }) };
    api({ method: "GET", headers: {} }, res, new URL(path, "http://127.0.0.1")).catch(reject);
  });
}
const lockHolder = async (s, t) => {
  const child = spawn(process.execPath, ["-e", `const { DatabaseSync } = require("node:sqlite"); const d = new DatabaseSync(process.argv[1]); d.exec("BEGIN IMMEDIATE"); console.log("held"); setInterval(() => {}, 1e6);`,
    join(s.schedDir, "run.lock")], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  await once(child.stdout, "data");
  return child;
};

test("1. no config, or enabled false: no module loaded, no Cafe24 read, no store write, no state file, no log", async t => {
  for (const config of [null, { enabled: false }, { enabled: false, campaigns: [{ campaignId: ID, startPoint: "D+7" }] }]) {
    const s = setup(t, { config });
    const before = tableHash(s.storePath);
    for (let i = 0; i < 3; i++) assert.deepEqual(await s.tick(), { skipped: "disabled" });
    assert.deepEqual([s.made(), s.loaded(), s.lines.length, rows(s.storePath).length, tableHash(s.storePath)], [0, 0, 0, 0, before]);
    assert.equal(existsSync(join(s.schedDir, "runs")), false);
    assert.equal(existsSync(join(s.schedDir, "run.lock")), false);
    if (config === null) assert.equal(existsSync(s.schedDir), false, "no folder created while off");
  }
});

test("2. invalid config stops safely, logged once; parseConfig refuses anything outside the allowed shape", async t => {
  const bad = ["{", "null", "[]", JSON.stringify({ enabled: "true", campaigns: CONFIG.campaigns }), JSON.stringify({ enabled: 1, campaigns: CONFIG.campaigns }),
    JSON.stringify({ enabled: true }), JSON.stringify({ enabled: true, campaigns: [] }), JSON.stringify({ ...CONFIG, extra: 1 }),
    JSON.stringify({ ...CONFIG, storePath: "/etc" }), JSON.stringify({ enabled: true, campaigns: [{ campaignId: ID, startPoint: "D+7", limits: { maxCustomers: 20 } }] }),
    JSON.stringify({ enabled: true, campaigns: [{ campaignId: ID, startPoint: "D+7", baseUrl: "http://x" }] }),
    JSON.stringify({ enabled: true, campaigns: [{ campaignId: "../x", startPoint: "D+7" }] }), JSON.stringify({ enabled: true, campaigns: [{ campaignId: ID, startPoint: "D+07" }] }),
    JSON.stringify({ enabled: true, campaigns: [{ campaignId: ID, startPoint: 7 }] }), JSON.stringify({ enabled: true, campaigns: [CONFIG.campaigns[0], CONFIG.campaigns[0]] }),
    JSON.stringify({ enabled: true, campaigns: [{ campaignId: ID }] })];
  for (const text of bad) assert.ok(parseConfig(text).error, text);
  assert.deepEqual(parseConfig(JSON.stringify(CONFIG)), CONFIG);
  for (const config of bad) {
    const s = setup(t, { config });
    assert.equal((await s.tick()).skipped, "config_invalid", config);
    await s.tick();
    assert.deepEqual([s.made(), s.loaded(), rows(s.storePath).length, existsSync(join(s.schedDir, "runs"))], [0, 0, 0, false], config);
    assert.equal(s.lines.length, 1, "logged once, not every minute");
    assert.match(s.lines[0], /^\[PROMOTION_SNAPSHOT_SCHEDULER\] \{"state":"DISABLED","code":"CONFIG_[A-Z_]+"\}$/);
  }
  // A registered point that is not one of the campaign's reporting windows.
  const s = setup(t, { config: { enabled: true, campaigns: [{ campaignId: ID, startPoint: "D+8" }] } });
  await s.tick();
  assert.deepEqual([s.made(), rows(s.storePath).length, existsSync(join(s.schedDir, "runs"))], [0, 0, false]);
  assert.match(s.lines.join("\n"), /START_POINT_NOT_A_REPORTING_POINT/);
});

test("3. a campaign not on the allowlist is never collected; a listed campaign missing from the store is skipped", async t => {
  const s = setup(t, { config: { enabled: true, campaigns: [{ campaignId: "other-campaign", startPoint: "D+7" }] } });
  for (let i = 0; i < 2; i++) await s.tick();
  assert.deepEqual([s.made(), rows(s.storePath).length, existsSync(join(s.schedDir, "runs"))], [0, 0, false]);
  assert.equal(s.lines.length, 1);
  assert.match(s.lines[0], /"campaignId":"other-campaign".*CAMPAIGN_NOT_FOUND/);
});

test("4-5. D+0 before startPoint is never collected; nothing before the D+7 point", async t => {
  const s = setup(t, { at: D(0) + 60_000 });
  await s.tick();
  for (const at of [D(0) + 30 * 60_000, D7 - 60_000, D7 - 1]) { s.clock.t = at; await s.tick(); }
  assert.deepEqual([s.made(), rows(s.storePath, "D+0").length, rows(s.storePath).length, s.state("D+0"), s.state("D+7")], [0, 0, 0, null, null]);
  s.clock.t = D7;
  assert.deepEqual(await s.tick(), { attempted: `${ID}:D+7` });
  assert.equal(s.state("D+7").state, "SUCCEEDED");
  assert.equal(s.state("D+0"), null, "D+0 never gets a state either");
});

test("6-7. normal D+7: both snapshots saved, SUCCEEDED; repeated ticks make no further read or save", async t => {
  const s = setup(t);
  assert.deepEqual(await s.tick(), { attempted: `${ID}:D+7` });
  const saved = rows(s.storePath);
  assert.deepEqual(saved.map(r => [r.calc_version, r.revision, r.as_of, r.source]),
    [["coupon-usage-v1", 1, "2026-12-18T06:25:23.000Z", SNAPSHOT_SOURCE], ["crm-conversion-v1", 1, "2026-12-18T06:25:23.000Z", SNAPSHOT_SOURCE]]);
  const st = s.state();
  assert.deepEqual([st.state, st.attempts, st.asOf, st.lastResultCode, st.revisions], ["SUCCEEDED", 1, "2026-12-18T06:25:23.000Z", "SAVED", { "coupon-usage-v1": 1, "crm-conversion-v1": 1 }]);
  const made = s.made(), member = s.calls.member;
  for (const at of [D7 + 61_000, D7 + 5 * 60_000, D7 + 30 * 60_000, D7 + 2 * 3600_000]) { s.clock.t = at; assert.deepEqual(await s.tick(), { attempted: null }); }
  assert.deepEqual([s.made(), s.calls.member, rows(s.storePath).length], [made, member, 2]);
});

test("8. later points follow the campaign's reportingPoints: D+14, D+30, D+60, D+90 each collected at its own asOf", async t => {
  const s = setup(t);
  await s.tick();
  const want = { "D+14": "2026-12-25T06:25:23.000Z", "D+30": "2027-01-10T06:25:23.000Z", "D+60": "2027-02-09T06:25:23.000Z", "D+90": "2027-03-11T06:25:23.000Z" };
  for (const [point, asOf] of Object.entries(want)) {
    s.clock.t = Date.parse(asOf) - 1;
    assert.deepEqual(await s.tick(), { attempted: null }, `${point} not before its time`);
    s.clock.t = Date.parse(asOf) + 5_000;
    assert.deepEqual(await s.tick(), { attempted: `${ID}:${point}` });
    assert.deepEqual([s.state(point).state, s.state(point).asOf], ["SUCCEEDED", asOf], point);
    assert.deepEqual(rows(s.storePath, point).map(r => r.as_of), [asOf, asOf]);
  }
});

test("9-10. a transient failure waits 10 minutes; at most 3 real attempts, then FAILED_FINAL and no more reads", async t => {
  const s = setup(t, { upstream: fakeUpstream({ memberFail: id => id === "cust07" }) });
  await s.tick();
  let st = s.state();
  assert.deepEqual([st.state, st.attempts, st.lastResultCode, st.nextAttemptAt], ["RETRY_PENDING", 1, "NOT_VERIFIED", new Date(D7 + 60_000 + RETRY_MS).toISOString()]);
  assert.equal(rows(s.storePath).length, 0);
  const made = s.made();
  s.clock.t = D7 + 60_000 + RETRY_MS - 1;
  await s.tick();
  assert.equal(s.made(), made, "no retry before 10 minutes");
  s.clock.t = D7 + 60_000 + RETRY_MS;
  await s.tick();
  assert.deepEqual([s.state().state, s.state().attempts], ["RETRY_PENDING", 2]);
  s.clock.t += RETRY_MS;
  await s.tick();
  st = s.state();
  assert.deepEqual([st.state, st.attempts, st.nextAttemptAt], ["FAILED_FINAL", 3, null]);
  const after = s.made();
  for (let i = 0; i < 3; i++) { s.clock.t += 60_000; await s.tick(); }
  assert.deepEqual([s.made(), rows(s.storePath).length, s.state().state], [after, 0, "FAILED_FINAL"]);
});

test("11. BUSY (a dashboard observation holds the gate) is not an attempt; the next tick collects", async t => {
  const gate = createObservationGate();
  const s = setup(t, { gate });
  let release;
  const held = gate.run(`dashboard:${ID}`, true, () => new Promise(r => { release = r; }));
  await s.tick();
  let st = s.state();
  assert.deepEqual([st.state, st.attempts, st.lastResultCode, s.made()], ["PENDING", 0, "BUSY", 0]);
  await s.tick();
  assert.equal(s.state().attempts, 0);
  release(); await held;
  s.clock.t += 60_000;
  await s.tick();
  st = s.state();
  assert.deepEqual([st.state, st.attempts], ["SUCCEEDED", 1]);
});

test("12. past the 1-hour grace: MISSED without a read, also for a retry that ran out of time", async t => {
  let s = setup(t, { at: D7 + COLLECT_GRACE_MS + 1 });
  await s.tick();
  assert.deepEqual([s.state().state, s.state().lastResultCode, s.made(), rows(s.storePath).length], ["MISSED", "POINT_PASSED_GRACE", 0, 0]);
  s = setup(t, { at: D7 + COLLECT_GRACE_MS - 5 * 60_000, upstream: fakeUpstream({ memberFail: id => id === "cust07" }) });
  await s.tick();
  assert.equal(s.state().state, "RETRY_PENDING");
  const made = s.made();
  s.clock.t += RETRY_MS;
  await s.tick();
  assert.deepEqual([s.state().state, s.made()], ["MISSED", made]);
  // Exactly at +1h is still inside the grace.
  s = setup(t, { at: D7 + COLLECT_GRACE_MS });
  await s.tick();
  assert.equal(s.state().state, "SUCCEEDED");
});

test("13-14. ledger disagreement and an unverified BASELINE never save; NEEDS_REVIEW and FAILED_FINAL are never reopened", async t => {
  const s = setup(t, { upstream: fakeUpstream({ usedOnSecondRead: true }) });
  await s.tick();
  assert.deepEqual([s.state().state, s.state().lastResultCode, rows(s.storePath).length], ["RETRY_PENDING", "NOT_VERIFIED", 0]);
  assert.ok(s.state().lastReasons.includes("LEDGER_DIFFERENT"));
  const b = setup(t, { store: { baseline: { completeness: "PARTIAL" } } });
  await b.tick();
  assert.deepEqual([b.state().state, b.state().lastResultCode, rows(b.storePath).length, b.made()], ["NEEDS_REVIEW", "BASELINE_NOT_VERIFIED", 0, 0]);
  // NEEDS_REVIEW stays, even when the cause looks gone; FAILED_FINAL too.
  for (const [state, code, attempts] of [["NEEDS_REVIEW", "STORE_CHANGED_DURING_COLLECTION", 1], ["FAILED_FINAL", "NOT_VERIFIED", 3]]) {
    const r = setup(t);
    writeState(r, "D+7", { campaignId: ID, point: "D+7", asOf: "2026-12-18T06:25:23.000Z", state, attempts, lastAttemptAt: new Date(D7).toISOString(), lastResultCode: code, completedAt: new Date(D7 + 1000).toISOString() });
    assert.equal(r.state().state, state);
    for (let i = 0; i < 3; i++) { r.clock.t += 60_000; await r.tick(); }
    assert.deepEqual([r.state().state, r.made(), rows(r.storePath).length], [state, 0, 0], state);
  }
});

test("15. ticks never overlap in one process", async t => {
  let go;
  const wait = new Promise(r => { go = r; });
  const s = setup(t, { upstream: fakeUpstream({ onMember: (m, n) => (n === 1 ? wait : undefined) }) });
  const first = s.tick();
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(await s.tick(), { skipped: "running" });
  go();
  assert.deepEqual(await first, { attempted: `${ID}:D+7` });
  assert.deepEqual([s.made(), rows(s.storePath).length], [1, 2]);
});

test("16. two schedulers on the same disk: the run lock lets only one collect", async t => {
  let go;
  const wait = new Promise(r => { go = r; });
  const a = setup(t, { upstream: fakeUpstream({ onMember: (m, n) => (n === 1 ? wait : undefined) }) });
  const b = setup(t, { dir: a.dir, config: CONFIG });
  const first = a.tick();
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(await b.tick(), { skipped: "locked" });
  assert.equal(b.made(), 0, "the second scheduler made no Cafe24 read");
  go();
  await first;
  assert.deepEqual(await b.tick(), { attempted: null }, "after the run, the second scheduler finds the point done");
  assert.deepEqual([a.made(), b.made(), rows(a.storePath).length], [1, 0, 2]);
});

test("17-18. a live owner in another process keeps the lock; after it is killed the lock is free and nothing was removed", async t => {
  const s = setup(t);
  const child = await lockHolder(s, t);
  for (let i = 0; i < 3; i++) assert.deepEqual(await s.tick(), { skipped: "locked" });
  assert.deepEqual([s.made(), rows(s.storePath).length, existsSync(join(s.schedDir, "run.lock"))], [0, 0, true]);
  child.kill("SIGKILL");
  await once(child, "exit");
  assert.deepEqual(await s.tick(), { attempted: `${ID}:D+7` });
  assert.equal(s.state().state, "SUCCEEDED");
});

test("18. a run interrupted mid-collection (RUNNING left, nothing stored) counts as an attempt and retries after 10 minutes", async t => {
  const s = setup(t, { at: D7 + 5 * 60_000 });
  writeState(s, "D+7", { campaignId: ID, point: "D+7", asOf: "2026-12-18T06:25:23.000Z", state: "RUNNING", attempts: 1, lastAttemptAt: new Date(D7 + 60_000).toISOString() });
  await s.tick();
  assert.deepEqual([s.state().state, s.state().lastResultCode, s.state().attempts, s.made()], ["RETRY_PENDING", "INTERRUPTED", 1, 0]);
  s.clock.t = D7 + 60_000 + RETRY_MS;
  await s.tick();
  assert.deepEqual([s.state().state, s.state().attempts, rows(s.storePath).length], ["SUCCEEDED", 2, 2]);
  // RUNNING after the third attempt: no fourth.
  const f = setup(t, { at: D7 + 40 * 60_000 });
  writeState(f, "D+7", { campaignId: ID, point: "D+7", asOf: "2026-12-18T06:25:23.000Z", state: "RUNNING", attempts: 3, lastAttemptAt: new Date(D7 + 20 * 60_000).toISOString() });
  await f.tick();
  assert.deepEqual([f.state().state, f.made()], ["FAILED_FINAL", 0]);
});

test("19. saved just before a crash (state still RUNNING): completed from the store, no Cafe24 read", async t => {
  const s = setup(t);
  const r = await collectPerformanceSnapshot({ storePath: s.storePath, upstream: () => fakeUpstream().up, gate: createObservationGate(), campaignId: ID, point: "D+7", now: () => D7 + 30_000 });
  assert.equal(r.status, "SAVED");
  writeState(s, "D+7", { campaignId: ID, point: "D+7", asOf: "2026-12-18T06:25:23.000Z", state: "RUNNING", attempts: 1, lastAttemptAt: new Date(D7 + 20_000).toISOString() });
  await s.tick();
  assert.deepEqual([s.state().state, s.state().lastResultCode, s.made(), rows(s.storePath).length], ["SUCCEEDED", "ALREADY_COLLECTED", 0, 2]);
  // The same after the grace: a stored pair is still found.
  const late = setup(t, { at: D7 + 5 * 3600_000 });
  await collectPerformanceSnapshot({ storePath: late.storePath, upstream: () => fakeUpstream().up, gate: createObservationGate(), campaignId: ID, point: "D+7", now: () => D7 + 30_000 });
  await late.tick();
  assert.deepEqual([late.state().state, late.made()], ["SUCCEEDED", 0]);
});

test("20. SUCCEEDED on disk without the stored pair (or with one side only) goes to NEEDS_REVIEW, never re-collected", async t => {
  const s = setup(t, { at: D7 + 10 * 60_000 });
  writeState(s, "D+7", { campaignId: ID, point: "D+7", asOf: "2026-12-18T06:25:23.000Z", state: "SUCCEEDED", attempts: 1, completedAt: new Date(D7).toISOString(), lastResultCode: "SAVED", revisions: { "coupon-usage-v1": 1, "crm-conversion-v1": 1 } });
  await s.tick(); await s.tick();
  assert.deepEqual([s.state().state, s.state().lastResultCode, s.made(), rows(s.storePath).length], ["NEEDS_REVIEW", "SUCCEEDED_WITHOUT_STORED_PAIR", 0, 0]);
  // One side only in the store, no state: NEEDS_REVIEW, nothing repaired.
  const o = setup(t);
  const db = openAnalyticsStore(o.storePath);
  saveSnapshot(db, { campaignId: ID, point: "D+7", calcVersion: "crm-conversion-v1", asOf: "2026-12-18T06:25:23.000Z", source: SNAPSHOT_SOURCE, readCompleteness: "COMPLETE", completeness: "COMPLETE", payload: { x: 1 }, now: D7 });
  db.close();
  const before = tableHash(o.storePath);
  await o.tick();
  assert.deepEqual([o.state().state, o.state().lastResultCode, o.made(), tableHash(o.storePath)], ["NEEDS_REVIEW", "EXISTING_SNAPSHOT_NEEDS_REVIEW", 0, before]);
});

test("21. a damaged, foreign or unreadable state file is never reset: the point is skipped and reported once", async t => {
  const cases = ["{", "[]", JSON.stringify({ campaignId: ID, point: "D+7", asOf: "2026-12-18T06:25:23.000Z", state: "DONE", attempts: 0 }),
    JSON.stringify({ campaignId: ID, point: "D+7", asOf: "2026-12-18T06:25:23.000Z", state: "PENDING", attempts: 9 }),
    JSON.stringify({ campaignId: "other-id", point: "D+7", asOf: "2026-12-18T06:25:23.000Z", state: "PENDING", attempts: 0 }),
    JSON.stringify({ campaignId: ID, point: "D+7", asOf: "2026-12-18T06:25:24.000Z", state: "PENDING", attempts: 0 }),
    JSON.stringify({ campaignId: ID, point: "D+7", asOf: "2026-12-18T06:25:23.000Z", state: "PENDING", attempts: 0, memberId: "cust01" })];
  for (const text of cases) {
    const s = setup(t);
    writeState(s, "D+7", text);
    await s.tick(); await s.tick();
    assert.deepEqual([readFileSync(s.statePath("D+7"), "utf8"), s.made(), rows(s.storePath).length], [text, 0, 0], text);
    assert.equal(s.lines.length, 1);
    assert.match(s.lines[0], /"state":"SKIPPED","code":"STATE_(INVALID|ASOF_MISMATCH)"/);
  }
  if (process.getuid?.() !== 0) {
    const s = setup(t);
    writeState(s, "D+7", JSON.stringify({ campaignId: ID, point: "D+7", asOf: "2026-12-18T06:25:23.000Z", state: "PENDING", attempts: 0 }));
    chmodSync(s.statePath("D+7"), 0o000);
    await s.tick();
    assert.deepEqual([s.made(), rows(s.storePath).length], [0, 0]);
    assert.match(s.lines.join(), /STATE_UNREADABLE/);
  }
});

test("22. one gate: a scheduler collection makes the dashboard observation 429; dashboard observations still join each other", async t => {
  const gate = createObservationGate();
  let go;
  const wait = new Promise(r => { go = r; });
  const s = setup(t, { gate, upstream: fakeUpstream({ onMember: (m, n) => (n === 1 ? wait : undefined) }) });
  const api = createPromotionDashboardApi({ authorized: () => true, storePath: s.storePath, upstream: () => fakeUpstream().up, now: () => s.clock.t, gate });
  const run = s.tick();
  await new Promise(r => setTimeout(r, 50));
  const busy = await call(api, `${P}/${ID}/observation`);
  assert.deepEqual([busy.status, busy.body.error], [429, "OBSERVATION_BUSY"]);
  go();
  await run;
  assert.equal(s.state().state, "SUCCEEDED");
  // Released only after the collection ended: an observation now runs.
  assert.equal((await call(api, `${P}/${ID}/observation`)).status, 200);
});

test("23-25. observation GET stays read-only; BASELINE and audience unchanged by the scheduler; HISTORY shows the saved point", async t => {
  const s = setup(t);
  const notPoint = (table, r) => table !== "snapshots" || r.point === "BASELINE";
  const fixed = tableHash(s.storePath, notPoint);
  const api = createPromotionDashboardApi({ authorized: () => true, storePath: s.storePath, upstream: () => fakeUpstream().up, now: () => s.clock.t, gate: s.gate });
  const all = tableHash(s.storePath);
  assert.equal((await call(api, `${P}/${ID}/observation`)).status, 200);
  assert.equal(tableHash(s.storePath), all, "observation wrote nothing");
  await s.tick();
  assert.equal(s.state().state, "SUCCEEDED");
  assert.equal(tableHash(s.storePath, notPoint), fixed, "campaign, audience, baseline members and BASELINE unchanged");
  const h = (await call(api, `${P}/${ID}/history`)).body.data;
  assert.deepEqual(h.snapshots.filter(x => x.point === "D+7").map(x => [x.calcVersion, x.revision, x.asOf, x.source]),
    [["coupon-usage-v1", 1, "2026-12-18T06:25:23.000Z", SNAPSHOT_SOURCE], ["crm-conversion-v1", 1, "2026-12-18T06:25:23.000Z", SNAPSHOT_SOURCE]]);
  assert.equal(h.reportingPoints.find(x => x.point === "D+7").stored, true);
});

test("26. state files and log lines carry codes and times only: no member, order, issue or credential", async t => {
  const s = setup(t, { upstream: fakeUpstream({ memberFail: id => id === "cust07" }) });
  await s.tick();
  s.clock.t += RETRY_MS; await s.tick();
  s.clock.t += RETRY_MS; await s.tick();
  const d = setup(t, { at: D7 + 3 * 60_000 });
  await d.tick();
  for (const x of [s, d]) {
    const text = readFileSync(x.statePath("D+7"), "utf8");
    assert.doesNotMatch(text, PRIVATE);
    assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["asOf", "attempts", "campaignId", "completedAt", "lastAttemptAt", "lastReasons", "lastResultCode", "nextAttemptAt", "point", "revisions", "state"]);
    for (const l of x.lines) {
      assert.doesNotMatch(l, PRIVATE);
      assert.match(l, /^\[PROMOTION_SNAPSHOT_SCHEDULER\] \{"campaignId":"garage-receipt-final","point":"D\+7","state":"[A-Z_]+","attempts":\d,"code":("[A-Z_]+"|null)\}$/);
    }
  }
});

test("27. server wiring: one gate for dashboard and scheduler, a 60-second tick, modules loaded lazily, nothing else started", () => {
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.equal((server.match(/createObservationGate\(\)/g) ?? []).length, 1, "one gate instance");
  assert.match(server, /promotionDashboardFromEnv\(\{[^}]*gate: promotionGateOf\(m\)/);
  assert.match(server, /setInterval\(\(\) => \(promotionSnapshotTick \|\|= import\("\.\/scripts\/promotion-snapshot-scheduler\.mjs"\)/);
  assert.match(server, /load: \(\) => import\("\.\/scripts\/promotion-dashboard-api\.mjs"\)\.then\(\(d\) => \(\{ gate: promotionGateOf\(d\)/);
  assert.match(server, /console\.error\("\[PROMOTION_SNAPSHOT_SCHEDULER\] check failed"\); \}\), 60000\)/);
  assert.doesNotMatch(server, /^import .*promotion-(dashboard-api|analytics|snapshot-collect)/m, "no static import: nothing loads at boot");
  const src = readFileSync(new URL("../scripts/promotion-snapshot-scheduler.mjs", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(src, /^import .*promotion-/m, "the scheduler loads the analytics modules only when enabled");
  assert.doesNotMatch(src, /setInterval|setTimeout|child_process|process\.env|fetch\(|INSERT|UPDATE|DELETE|unlink|rmdir|\brm\(/);
});

// ---- STEP 6-C FIX: state validation, read-only save confirmation, planned asOf -----------------------------------------
const A = "2026-12-18T06:25:23.000Z";
const L = "2026-12-18T06:26:23.000Z";
const at = ms => new Date(Date.parse(L) + ms).toISOString();
const PAIR = { "coupon-usage-v1": 1, "crm-conversion-v1": 1 };
const VALID = {
  PENDING: { attempts: 0, lastResultCode: "BUSY" },
  RUNNING: { attempts: 1, lastAttemptAt: L },
  RETRY_PENDING: { attempts: 1, lastAttemptAt: L, nextAttemptAt: at(RETRY_MS), lastResultCode: "NOT_VERIFIED", lastReasons: ["READ_PARTIAL"] },
  VERIFY_PENDING: { attempts: 1, lastAttemptAt: L, lastResultCode: "SAVED" },
  SUCCEEDED: { attempts: 0, completedAt: L, lastResultCode: "ALREADY_COLLECTED", revisions: PAIR },
  MISSED: { attempts: 0, completedAt: L, lastResultCode: "POINT_PASSED_GRACE" },
  FAILED_FINAL: { attempts: 3, lastAttemptAt: L, completedAt: at(1000), lastResultCode: "NOT_VERIFIED" },
  NEEDS_REVIEW: { attempts: 1, completedAt: L, lastResultCode: "BASELINE_NOT_VERIFIED" }
};
const st = (state, over = {}) => ({ campaignId: ID, point: "D+7", asOf: A, state, ...VALID[state], ...over });
const INVALID = [
  // 1-2. RETRY_PENDING without a next time, or sooner than 10 minutes after the last attempt.
  st("RETRY_PENDING", { nextAttemptAt: null }), st("RETRY_PENDING", { nextAttemptAt: at(RETRY_MS - 1) }), st("RETRY_PENDING", { lastAttemptAt: null }),
  // 3. RUNNING without its attempt time.
  st("RUNNING", { lastAttemptAt: null }), st("RUNNING", { lastAttemptAt: undefined }),
  // 4. Attempts that do not fit the state.
  st("PENDING", { attempts: 1 }), st("RUNNING", { attempts: 0 }), st("RETRY_PENDING", { attempts: 3 }), st("RETRY_PENDING", { attempts: 0 }),
  st("VERIFY_PENDING", { attempts: 0 }), st("FAILED_FINAL", { attempts: 2 }), st("NEEDS_REVIEW", { attempts: 4 }), st("PENDING", { attempts: "0" }),
  st("RUNNING", { attempts: 1.5 }), st("PENDING", { attempts: -1 }), st("PENDING", { attempts: null }),
  // 5. completedAt and revisions.
  ...["SUCCEEDED", "MISSED", "FAILED_FINAL", "NEEDS_REVIEW"].map(x => st(x, { completedAt: null })), st("SUCCEEDED", { completedAt: "yesterday" }),
  st("FAILED_FINAL", { completedAt: at(-1) }), st("SUCCEEDED", { revisions: null }), st("SUCCEEDED", { revisions: { "coupon-usage-v1": 2, "crm-conversion-v1": 1 } }),
  st("SUCCEEDED", { revisions: { "coupon-usage-v1": 1 } }), st("SUCCEEDED", { revisions: { ...PAIR, extra: 1 } }), st("SUCCEEDED", { revisions: [1, 1] }),
  st("MISSED", { revisions: PAIR }), st("RUNNING", { revisions: PAIR }), st("RETRY_PENDING", { completedAt: at(RETRY_MS + 1) }),
  st("SUCCEEDED", { nextAttemptAt: at(RETRY_MS) }), st("NEEDS_REVIEW", { nextAttemptAt: at(RETRY_MS) }), st("PENDING", { lastAttemptAt: L }), st("PENDING", { completedAt: L }),
  // 6. Time and code types.
  st("RUNNING", { lastAttemptAt: Date.parse(L) }), st("RUNNING", { lastAttemptAt: "2026-12-18" }), st("RUNNING", { lastAttemptAt: "2026-12-18T06:26:23Z" }),
  st("RUNNING", { lastAttemptAt: "2026-12-18T15:26:23.000+09:00" }), st("PENDING", { asOf: Date.parse(A) }), st("PENDING", { asOf: "2026-12-18T06:25:23Z" }),
  st("RETRY_PENDING", { nextAttemptAt: true }), st("NEEDS_REVIEW", { lastResultCode: null }), st("NEEDS_REVIEW", { lastResultCode: "bad code" }),
  st("NEEDS_REVIEW", { lastResultCode: 5 }), st("RETRY_PENDING", { lastReasons: ["x y"] }), st("RETRY_PENDING", { lastReasons: "READ_PARTIAL" }),
  st("RETRY_PENDING", { lastReasons: Array(21).fill("A") }), st("VERIFY_PENDING", { lastResultCode: "NOT_VERIFIED" }), st("VERIFY_PENDING", { lastResultCode: null }),
  st("VERIFY_PENDING", { nextAttemptAt: at(RETRY_MS) }), st("PENDING", { state: "VERIFIED" }), st("PENDING", { memberId: "cust01" })
];

test("FIX 01 (1-6, 8): every state is checked for the fields it needs and must not carry; valid states are accepted as they are", () => {
  for (const state of Object.keys(VALID)) assert.deepEqual(checkState(st(state), ID, "D+7"), st(state), state);
  for (const bad of INVALID) assert.deepEqual(checkState(bad, ID, "D+7"), { invalid: "STATE_INVALID" }, JSON.stringify(bad));
  // A file written by the scheduler itself (every key present, unused ones null) passes.
  assert.ok(!checkState({ ...Object.fromEntries(["lastAttemptAt", "nextAttemptAt", "completedAt", "lastResultCode", "lastReasons", "revisions"].map(k => [k, null])), ...st("PENDING") }, ID, "D+7").invalid);
});

test("FIX 01 (7-8): an invalid state file is kept byte for byte, its point is never collected, one fixed code is logged; valid files keep working", async t => {
  for (const bad of [INVALID[0], INVALID[1], INVALID[3], INVALID[5], INVALID[20], INVALID[23], INVALID[33]]) {
    const s = setup(t);
    const text = JSON.stringify(bad);
    writeState(s, "D+7", text);
    for (let i = 0; i < 3; i++) { s.clock.t += RETRY_MS; await s.tick(); }
    assert.deepEqual([readFileSync(s.statePath("D+7"), "utf8"), s.made(), rows(s.storePath).length, s.lines], [text, 0, 0,
      ['[PROMOTION_SNAPSHOT_SCHEDULER] {"campaignId":"garage-receipt-final","point":"D+7","state":"SKIPPED","code":"STATE_INVALID"}']], text);
  }
  // A valid RETRY_PENDING written by hand is honoured: no read before nextAttemptAt, a read at it.
  const s = setup(t, { at: Date.parse(L) + RETRY_MS - 1 });
  writeState(s, "D+7", st("RETRY_PENDING"));
  await s.tick();
  assert.equal(s.made(), 0);
  s.clock.t = Date.parse(L) + RETRY_MS;
  await s.tick();
  assert.deepEqual([s.state().state, s.state().attempts, s.made()], ["SUCCEEDED", 2, 1]);
});

// Store reads made unavailable on demand, after the collection ran (returned code or thrown error).
const flaky = (mode = "code") => {
  const f = { down: false, collected: 0 };
  f.wrap = m => ({ ...m,
    snapshotPointStatus: (...a) => { if (f.down) { if (mode === "throw") throw new Error("SQLITE_BUSY"); return { code: "STORE_UNAVAILABLE" }; } return m.snapshotPointStatus(...a); },
    collectPerformanceSnapshot: async o => { const r = await m.collectPerformanceSnapshot(o); f.collected++; f.down = true; return r; } });
  return f;
};

test("FIX 02 (9-12, 16): a save that cannot be read back waits in VERIFY_PENDING; the next readable tick confirms it with no Cafe24 read and no new attempt", async t => {
  for (const mode of ["code", "throw"]) {
    const f = flaky(mode);
    const s = setup(t, { wrap: f.wrap });
    await s.tick();
    assert.deepEqual([s.state().state, s.state().attempts, s.state().lastResultCode, s.made(), rows(s.storePath).length], ["VERIFY_PENDING", 1, "SAVED", 1, 2], mode);
    const member = s.calls.member;
    for (let i = 0; i < 3; i++) { s.clock.t += RETRY_MS; await s.tick(); }
    assert.deepEqual([s.state().state, s.state().attempts, s.made(), s.calls.member, f.collected], ["VERIFY_PENDING", 1, 1, member, 1], "store still down: never MISSED, never NEEDS_REVIEW, never collected");
    f.down = false;
    s.clock.t += 60_000;
    await s.tick();
    const done = s.state();
    assert.deepEqual([done.state, done.attempts, done.lastResultCode, done.revisions, s.made(), s.calls.member, f.collected, rows(s.storePath).length],
      ["SUCCEEDED", 1, "SAVED", PAIR, 1, member, 1, 2], mode);
    assert.deepEqual(rows(s.storePath).map(r => r.revision), [1, 1], "no new revision");
  }
  // An unavailable store before any collection is not "nothing stored": no MISSED is written past the grace.
  const f = flaky();
  f.down = true;
  const s = setup(t, { at: D7 + 2 * COLLECT_GRACE_MS, wrap: f.wrap });
  await s.tick();
  assert.deepEqual([s.state(), s.made()], [null, 0]);
});

test("FIX 02 (13-14): VERIFY_PENDING survives a restart and the grace: a new process confirms the pair from the store only", async t => {
  const f = flaky();
  const s = setup(t, { wrap: f.wrap });
  await s.tick();
  assert.equal(s.state().state, "VERIFY_PENDING");
  const restarted = setup(t, { dir: s.dir, config: CONFIG, at: D7 + 5 * COLLECT_GRACE_MS });
  await restarted.tick();
  assert.deepEqual([restarted.state().state, restarted.state().attempts, restarted.made(), rows(s.storePath).length], ["SUCCEEDED", 1, 0, 2]);
});

test("FIX 02 (15): a reported save the store does not hold (nothing, one side, another asOf or revision) goes to NEEDS_REVIEW, nothing repaired", async t => {
  // Reported SAVED, nothing stored.
  const s = setup(t, { wrap: m => ({ ...m, collectPerformanceSnapshot: async () => ({ status: "SAVED" }) }) });
  await s.tick();
  assert.deepEqual([s.state().state, s.state().lastResultCode, rows(s.storePath).length], ["NEEDS_REVIEW", "SAVED_NOT_CONFIRMED", 0]);
  // VERIFY_PENDING found after a restart, against an empty store, one side only, a revision 2 pair, another asOf.
  const seeds = { empty: [], oneSide: [["crm-conversion-v1", 1, A]], revision2: [["coupon-usage-v1", 2, A], ["crm-conversion-v1", 2, A]],
    otherAsOf: [["coupon-usage-v1", 1, L], ["crm-conversion-v1", 1, L]] };
  for (const [name, seed] of Object.entries(seeds)) {
    const r = setup(t, { at: D7 + 5 * 60_000 });
    const db = openAnalyticsStore(r.storePath);
    for (const [v, rev, asOf] of seed) db.prepare("INSERT INTO snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(ID, "D+7", v, rev, asOf, L, SNAPSHOT_SOURCE, "COMPLETE", "COMPLETE", "[]", "{}", `h${v}${rev}`);
    db.close();
    const before = tableHash(r.storePath);
    writeState(r, "D+7", st("VERIFY_PENDING"));
    await r.tick();
    assert.deepEqual([r.state().state, r.state().lastResultCode, r.made(), tableHash(r.storePath)], ["NEEDS_REVIEW", "SAVED_NOT_CONFIRMED", 0, before], name);
  }
});

// The campaign changed between the scheduler's plan and the collector's read.
const changeCampaign = (path, edit) => {
  const db = openAnalyticsStore(path);
  try { const { createdAt, updatedAt, ...doc } = getCampaign(db, ID); updateCampaign(db, edit(doc), updatedAt, Date.parse("2026-12-18T06:00:00Z")); } finally { db.close(); }
};

test("FIX 03 (17-20): the collector gets the planned asOf; a changed start or reportingWindows is refused before any read or write", async t => {
  const seen = [];
  const s = setup(t, { wrap: m => ({ ...m, collectPerformanceSnapshot: o => { seen.push(o.expectedAsOf); return m.collectPerformanceSnapshot(o); } }) });
  await s.tick();
  assert.deepEqual([seen, s.state().state, rows(s.storePath).length], [[A], "SUCCEEDED", 2]);
  const cases = { start: doc => ({ ...doc, campaignStartAt: "2026-12-11T06:25:24.000Z" }), windows: doc => ({ ...doc, reportingWindows: [0, 14, 30, 60, 90] }) };
  const codes = { start: "EXPECTED_ASOF_MISMATCH", windows: "POINT_NOT_A_REPORTING_POINT" };
  for (const [name, edit] of Object.entries(cases)) {
    let path;
    const r = setup(t, { wrap: m => ({ ...m, collectPerformanceSnapshot: o => { changeCampaign(path, edit); return m.collectPerformanceSnapshot(o); } }) });
    path = r.storePath;
    const before = tableHash(r.storePath, (table, row) => table !== "campaigns" && table !== "campaign_coupons");
    await r.tick();
    assert.deepEqual([r.state().state, r.state().lastResultCode, r.made(), r.calls.member, rows(r.storePath).length], ["NEEDS_REVIEW", codes[name], 0, 0, 0], name);
    assert.equal(tableHash(r.storePath, (table) => table !== "campaigns" && table !== "campaign_coupons"), before, `${name}: no write`);
  }
});

test("FIX 03 (22): a campaign change during the Cafe24 reads is still caught by the in-transaction fingerprint", async t => {
  let path;
  const s = setup(t, { upstream: fakeUpstream({ onMember: (m, n) => { if (n === 1) changeCampaign(path, doc => ({ ...doc, campaignName: "renamed" })); } }) });
  path = s.storePath;
  await s.tick();
  assert.deepEqual([s.state().state, s.state().lastResultCode, rows(s.storePath).length], ["NEEDS_REVIEW", "STORE_CHANGED_DURING_COLLECTION", 0]);
});
