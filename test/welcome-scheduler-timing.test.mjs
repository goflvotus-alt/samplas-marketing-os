// STEP 07-I-1: the WELCOME daily scheduler and the promotion snapshot scheduler share scheduler/run.lock.
// The timers below are wired the way server.mjs wires them (lazy import, then tick), on a scaled clock:
// INTERVAL stands for 60 s and OFFSET for the 30 s start delay of the WELCOME timer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createObservationGate } from "../scripts/promotion-dashboard-api.mjs";
import { initAnalyticsStore, registerCampaign, saveSnapshot } from "../scripts/promotion-analytics.mjs";
import { SNAPSHOT_SOURCE } from "../scripts/promotion-snapshot-collect.mjs";

// A server that has run for a minute has these modules loaded; load them up front so every tick is a warm tick.
await Promise.all(["promotion-snapshot-scheduler", "welcome-daily-scheduler", "promotion-snapshot-collect", "promotion-performance"].map(n => import(`../scripts/${n}.mjs`)));

const INTERVAL = 300, OFFSET = 150;
const ID = "garage-receipt-final", COUPON = "6086973523300001311";
const ISSUED = "2026-12-11T06:25:23.000Z", D7 = "2026-12-18T06:25:23.000Z";
const NOW = Date.parse("2026-12-20T12:00:00+09:00");
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Like production on 12-20: GARAGE with its audience and BASELINE, D+7 collected and SUCCEEDED, later points not due,
// snapshot scheduler enabled.
function world({ welcome = true } = {}) {
  const workDir = mkdtempSync(join(tmpdir(), "welcome-timing-"));
  const dir = join(workDir, "promotion-analytics");
  mkdirSync(join(dir, "scheduler", "runs", ID, "D+7"), { recursive: true });
  const db = initAnalyticsStore(join(dir, "promotion-analytics.sqlite"));
  const at = "2026-12-11T07:00:00.000Z";
  registerCampaign(db, { campaignId: ID, campaignName: "GARAGE", campaignType: "CRM_CONVERSION", campaignStatus: "ACTIVE", primaryKpi: "conversion",
    coupons: [{ couponNo: COUPON, termsSnapshot: { couponNo: COUPON } }], campaignStartAt: ISSUED, campaignEndAt: "2027-03-11T06:25:23.000Z" }, Date.parse(at));
  const ins = db.prepare("INSERT INTO audience VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < 10; i++) ins.run(COUPON, String(6087006700000001000n + BigInt(i)), ID, "act", `cust${i}`, ISSUED, "2027-03-11T06:25:23.000Z", "CUSTOMER", 0, null, "test", at, at, "test");
  db.prepare("INSERT INTO audience_imports VALUES (?, ?, ?, ?, ?)").run(ID, "act", COUPON, at, "{}");
  saveSnapshot(db, { campaignId: ID, point: "BASELINE", calcVersion: "baseline-v1", asOf: ISSUED, source: "s", readCompleteness: "COMPLETE", completeness: "COMPLETE",
    payload: { issuedCouponCount: 10 }, now: Date.parse(at) });
  for (const calcVersion of ["coupon-usage-v1", "crm-conversion-v1"]) saveSnapshot(db, { campaignId: ID, point: "D+7", calcVersion, asOf: D7, source: SNAPSHOT_SOURCE,
    readCompleteness: "COMPLETE", completeness: "COMPLETE", payload: {}, now: Date.parse(D7) + 17_000 });
  db.close();
  writeFileSync(join(dir, "scheduler", "runs", ID, "D+7", "state.json"), JSON.stringify({ campaignId: ID, point: "D+7", asOf: D7, state: "SUCCEEDED", attempts: 1,
    lastAttemptAt: "2026-12-18T06:25:35.264Z", nextAttemptAt: null, completedAt: "2026-12-18T06:25:40.456Z", lastResultCode: "SAVED", lastReasons: null,
    revisions: { "coupon-usage-v1": 1, "crm-conversion-v1": 1 } }));
  writeFileSync(join(dir, "scheduler", "config.json"), JSON.stringify({ enabled: true, campaigns: [{ campaignId: ID, startPoint: "D+7" }] }));
  if (welcome) writeFileSync(join(dir, "welcome-scheduler.json"), '{"enabled":true}');
  return { workDir, dir, d7: () => readFileSync(join(dir, "scheduler", "runs", ID, "D+7", "state.json"), "utf8"),
    state: () => { const p = join(dir, "scheduler", "runs", "welcome-signup", "daily", "2026-12-20.json"); return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null; } };
}

// server.mjs wiring, scaled; both clocks at 12-20 12:00 KST.
function wire(w, { offset }) {
  const gate = createObservationGate();
  const quiet = { log() {}, error() {} };
  const out = { promo: [], welcome: [], collected: 0, timers: [] };
  let promoTick = null, welcomeTick = null;
  out.timers.push(setInterval(() => (promoTick ||= import("../scripts/promotion-snapshot-scheduler.mjs").then(m => m.createPromotionSnapshotScheduler({ workDir: w.workDir, log: quiet,
    now: () => NOW, load: async () => ({ gate, upstream: () => { throw new Error("no collection expected"); } }) })))
    .then(t => t()).then(r => out.promo.push(r)), INTERVAL));
  const start = () => out.timers.push(setInterval(() => (welcomeTick ||= import("../scripts/welcome-daily-scheduler.mjs").then(m => m.createWelcomeDailyScheduler({ workDir: w.workDir, env: {}, log: quiet,
    now: () => NOW, load: async () => ({ gate }), collect: async () => { out.collected++; return { status: "COMPLETE", reasons: [] }; } })))
    .then(t => t()).then(r => out.welcome.push(r.code ?? r.ran ?? r.skipped)), INTERVAL));
  offset ? out.timers.push(setTimeout(start, offset)) : start();
  out.stop = () => out.timers.forEach(t => { clearInterval(t); clearTimeout(t); });
  out.gate = gate;
  return out;
}
const lockFree = w => { const db = new DatabaseSync(join(w.dir, "scheduler", "run.lock")); try { db.exec("PRAGMA busy_timeout = 0"); db.exec("BEGIN IMMEDIATE"); db.exec("ROLLBACK"); return true; } catch { return false; } finally { db.close(); } };

test("before the fix: same-second timers collide on the run lock (production: every tick; a fast laptop: some ticks)", async () => {
  const w = world();
  const r = wire(w, { offset: 0 });
  await sleep(INTERVAL * 6 + 100);
  r.stop();
  await sleep(50);
  assert.ok(r.promo.length >= 5, "the snapshot scheduler ticked");
  assert.ok(r.welcome.length >= 5);
  const busy = r.welcome.findIndex(x => x !== "RUN_LOCK_BUSY");
  assert.notEqual(busy, 0, `the first warm same-second tick is BUSY: ${r.welcome}`);
  assert.equal(r.collected, busy === -1 ? 0 : 1);
  assert.equal(w.d7().includes('"SUCCEEDED"'), true, "GARAGE D+7 state untouched");
  assert.equal(lockFree(w), true, "the lock itself works: free between ticks");
});

test("after the fix: the WELCOME timer 30 s (scaled) later collects once and stays done", async () => {
  const w = world();
  const r = wire(w, { offset: OFFSET });
  await sleep(INTERVAL * 6 + OFFSET + 100);
  r.stop();
  await sleep(50);
  assert.equal(r.welcome[0], "SUCCEEDED", `first WELCOME tick: ${r.welcome}`);
  assert.ok(!r.welcome.includes("RUN_LOCK_BUSY"));
  assert.ok(r.welcome.slice(1).every(x => x === "done"), "later ticks: once a day");
  assert.equal(r.collected, 1);
  assert.equal(w.state().state, "SUCCEEDED");
  assert.ok(r.promo.every(x => x.attempted === null), "the snapshot scheduler behaves as before (nothing due)");
  assert.equal(w.d7().includes('"SUCCEEDED"'), true, "GARAGE D+7 state untouched");
  assert.equal(lockFree(w), true, "run lock given back");
  assert.notEqual(r.gate.run("dashboard:x", true, () => 1), null, "observation gate given back");
});

test("lock held longer than the offset (a long GARAGE collection): BUSY, then the next free tick collects once", async () => {
  const w = world();
  const holder = new DatabaseSync(join(w.dir, "scheduler", "run.lock"));
  holder.exec("BEGIN IMMEDIATE"); // stands in for a collection holding the lock well past the WELCOME tick
  const r = wire(w, { offset: OFFSET });
  await sleep(OFFSET + INTERVAL * 1.5);
  assert.equal(r.collected, 0);
  assert.ok(r.welcome.length >= 1 && r.welcome.every(x => x === "RUN_LOCK_BUSY"), `${r.welcome}`);
  assert.equal(w.state(), null);
  holder.exec("ROLLBACK"); holder.close();
  await sleep(INTERVAL * 3);
  r.stop();
  await sleep(50);
  assert.equal(r.collected, 1);
  assert.equal(r.welcome.filter(x => x === "SUCCEEDED").length, 1);
  assert.equal(w.state().state, "SUCCEEDED");
});

test("disabled: with the offset nothing runs and nothing is created for WELCOME", async () => {
  const w = world({ welcome: false });
  const r = wire(w, { offset: OFFSET });
  await sleep(OFFSET + INTERVAL * 3);
  r.stop();
  await sleep(50);
  assert.equal(r.collected, 0);
  assert.ok(r.welcome.every(x => x === "disabled"));
  assert.equal(existsSync(join(w.dir, "scheduler", "runs", "welcome-signup")), false);
});

test("a restarted server wires the same way: the fresh scheduler is done for a day already collected", async () => {
  const w = world();
  let r = wire(w, { offset: OFFSET });
  await sleep(OFFSET + INTERVAL + 100);
  r.stop();
  await sleep(50);
  assert.equal(r.collected, 1);
  r = wire(w, { offset: OFFSET }); // new process: new timers and a new scheduler instance
  await sleep(OFFSET + INTERVAL * 2 + 100);
  r.stop();
  await sleep(50);
  assert.equal(r.collected, 0);
  assert.ok(r.welcome.length >= 1 && r.welcome.every(x => x === "done"));
});

test("server.mjs: the WELCOME timer starts 30 s after the snapshot timer; the snapshot timer is unchanged", () => {
  const src = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(src, /\n {2}setInterval\(\(\) => \(promotionSnapshotTick \|\|= import\("\.\/scripts\/promotion-snapshot-scheduler\.mjs"\)/, "snapshot timer starts at once");
  assert.match(src, /setTimeout\(\(\) => setInterval\(\(\) => \(welcomeDailyTick \|\|= import\("\.\/scripts\/welcome-daily-scheduler\.mjs"\)[\s\S]*?, 60000\), 30000\);/);
  assert.ok(src.indexOf("promotionSnapshotTick ||=") < src.indexOf("welcomeDailyTick ||="), "registered after the snapshot timer");
});
