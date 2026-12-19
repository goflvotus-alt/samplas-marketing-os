import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWelcomeDailyScheduler, parseWelcomeConfig } from "../scripts/welcome-daily-scheduler.mjs";
import { createObservationGate, createPromotionDashboardApi } from "../scripts/promotion-dashboard-api.mjs";
import { initAnalyticsStore } from "../scripts/promotion-analytics.mjs";
import { WELCOME, runCli } from "../scripts/welcome-performance.mjs";

const KST = s => Date.parse(`${s}+09:00`);
const quiet = () => { const lines = []; return { lines, log: l => lines.push(l), error: l => lines.push(l) }; };

function setup({ config = { enabled: true }, at = "2026-12-20T11:00:00", collect } = {}) {
  const workDir = mkdtempSync(join(tmpdir(), "welcome-daily-"));
  mkdirSync(join(workDir, "promotion-analytics"), { recursive: true });
  if (config !== null) writeFileSync(join(workDir, "promotion-analytics", "welcome-scheduler.json"), typeof config === "string" ? config : JSON.stringify(config));
  const clock = { t: KST(at) };
  const gate = createObservationGate();
  const calls = [];
  const log = quiet();
  let loads = 0;
  const tick = createWelcomeDailyScheduler({ workDir, env: {}, now: () => clock.t, log, load: async () => { loads++; return { gate }; },
    collect: collect ?? (async opts => { calls.push(opts); return { status: "COMPLETE", asOf: new Date(clock.t).toISOString(), ledgerMode: "INCREMENTAL", reasons: [] }; }) });
  const state = day => { const p = join(workDir, "promotion-analytics", "scheduler", "runs", "welcome-signup", "daily", `${day}.json`); return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null; };
  return { workDir, clock, gate, calls, log, tick, state, loads: () => loads };
}
// Holds the shared run lock the way the promotion snapshot scheduler does (a separate connection on the same file).
function holdRunLock(workDir) {
  const dir = join(workDir, "promotion-analytics", "scheduler");
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "run.lock"));
  db.exec("BEGIN IMMEDIATE");
  return () => { db.exec("ROLLBACK"); db.close(); };
}

test("off: no file, enabled false, or a malformed file never collects and creates nothing", async () => {
  for (const config of [null, { enabled: false }, "{", "[]", { enabled: "true" }, { enabled: true, extra: 1 }, { Enabled: true }]) {
    const h = setup({ config });
    const r = await h.tick();
    assert.match(r.skipped, /^(disabled|config_invalid)$/, JSON.stringify(config));
    assert.equal(h.calls.length, 0);
    assert.equal(h.loads(), 0);
    assert.equal(existsSync(join(h.workDir, "promotion-analytics", "scheduler")), false, "no folder, state or lock file while off");
  }
  assert.deepEqual(parseWelcomeConfig('{"enabled":true}'), { enabled: true });
  assert.equal(parseWelcomeConfig('{"enabled":1}').error, "CONFIG_ENABLED_NOT_BOOLEAN");
});

test("runs once from 11:00 KST, never before, never twice the same KST day, and the next day again", async () => {
  const h = setup({ at: "2026-12-20T10:59:00" });
  assert.equal((await h.tick()).skipped, "not_due");
  assert.equal(h.calls.length, 0);
  h.clock.t = KST("2026-12-20T11:00:00");
  assert.equal((await h.tick()).ran, "SUCCEEDED");
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].env.WORK_DIR, h.workDir, "the engine reads the same store");
  for (const at of ["2026-12-20T11:01:00", "2026-12-20T18:00:00", "2026-12-20T23:59:00"]) {
    h.clock.t = KST(at);
    assert.equal((await h.tick()).skipped, "done");
  }
  assert.equal(h.calls.length, 1);
  assert.equal(h.state("2026-12-20").state, "SUCCEEDED");
  // KST date change: 00:30 KST on the 21st is still 15:30 UTC on the 20th; not due until 11:00 KST.
  h.clock.t = KST("2026-12-21T00:30:00");
  assert.equal((await h.tick()).skipped, "not_due");
  h.clock.t = KST("2026-12-21T11:00:00");
  assert.equal((await h.tick()).ran, "SUCCEEDED");
  assert.equal(h.calls.length, 2);
});

test("a missed day is never run later", async () => {
  const h = setup({ at: "2026-12-22T11:05:00" }); // server down all of the 21st
  await h.tick();
  assert.equal(h.calls.length, 1);
  assert.equal(h.state("2026-12-21"), null, "no state and no run for the missed day");
  assert.ok(h.state("2026-12-22"));
});

test("run lock held by the snapshot scheduler: BUSY, nothing recorded, runs on a later tick", async () => {
  const h = setup();
  const release = holdRunLock(h.workDir);
  const r = await h.tick();
  assert.equal(r.code, "RUN_LOCK_BUSY");
  assert.equal(h.calls.length, 0);
  assert.equal(h.state("2026-12-20"), null, "BUSY is not an attempt");
  release();
  h.clock.t += 60_000;
  assert.equal((await h.tick()).ran, "SUCCEEDED");
  assert.equal(h.calls.length, 1);
});

test("observation gate taken: BUSY, nothing recorded, lock released, runs on a later tick", async () => {
  const h = setup();
  let open;
  const held = h.gate.run("dashboard:garage-receipt-final", true, () => new Promise(r => { open = r; }));
  const r = await h.tick();
  assert.equal(r.code, "OBSERVATION_BUSY");
  assert.equal(h.calls.length, 0);
  assert.equal(h.state("2026-12-20"), null);
  const release = holdRunLock(h.workDir); // the run lock was given back
  release();
  open(); await held;
  assert.equal((await h.tick()).ran, "SUCCEEDED");
});

test("while it runs, the gate refuses a dashboard observation and the run lock is held; both are free after", async () => {
  let inside;
  const h = setup({ collect: async () => {
    inside = { gate: h.gate.run("dashboard:x", true, () => 1), lockBusy: (() => { try { holdRunLock(h.workDir)(); return false; } catch { return true; } })() };
    return { status: "COMPLETE", reasons: [] };
  } });
  await h.tick();
  assert.equal(inside.gate, null, "observation refused while collecting");
  assert.equal(inside.lockBusy, true, "run lock held while collecting");
  assert.notEqual(h.gate.run("dashboard:x", true, () => 1), null, "gate free after");
  holdRunLock(h.workDir)(); // lock free after
});

test("concurrent ticks in one process collect once", async () => {
  let release;
  const h = setup({ collect: () => new Promise(r => { release = () => r({ status: "COMPLETE", reasons: [] }); }) });
  const a = h.tick();
  const b = await h.tick();
  assert.equal(b.skipped, "running");
  while (!release) await new Promise(r => setImmediate(r));
  release();
  await a;
  assert.equal((await h.tick()).skipped, "done");
});

test("two schedulers (two processes) on one store collect once", async () => {
  const h = setup();
  const other = createWelcomeDailyScheduler({ workDir: h.workDir, env: {}, now: () => h.clock.t, log: quiet(), load: async () => ({ gate: createObservationGate() }),
    collect: async opts => { h.calls.push(opts); return { status: "COMPLETE", reasons: [] }; } });
  await Promise.all([h.tick(), other()]);
  await other();
  assert.equal(h.calls.length, 1);
});

test("PARTIAL and UNVERIFIED are recorded as such, not SUCCEEDED, and not rerun", async () => {
  for (const status of ["PARTIAL", "UNVERIFIED"]) {
    const h = setup({ collect: async () => { h.calls.push(1); return { status, reasons: ["LEDGER_INCOMPLETE", "bad reason text"] }; } });
    assert.equal((await h.tick()).ran, status);
    const s = h.state("2026-12-20");
    assert.equal(s.state, status);
    assert.deepEqual(s.result.reasons, ["LEDGER_INCOMPLETE", "ERROR"], "only codes are stored");
    h.clock.t += 3_600_000;
    await h.tick();
    assert.equal(h.calls.length, 1);
    assert.ok(h.log.lines.some(l => l.includes(`"state":"${status}"`)), "logged as an error line");
  }
});

test("failure: FAILED with the error code, logged, never retried the same day", async () => {
  const h = setup({ collect: async () => { h.calls.push(1); throw Object.assign(new Error("secret detail /var/data"), { code: "UPSTREAM_UNAVAILABLE" }); } });
  assert.equal((await h.tick()).ran, "FAILED");
  const s = h.state("2026-12-20");
  assert.equal(s.code, "UPSTREAM_UNAVAILABLE");
  assert.equal(JSON.stringify(s).includes("secret"), false, "no message stored");
  for (let i = 0; i < 5; i++) { h.clock.t += 600_000; await h.tick(); }
  assert.equal(h.calls.length, 1);
  assert.ok(h.log.lines.some(l => l.includes("FAILED")));
  // An unknown result is a failure too.
  const u = setup({ collect: async () => ({ status: "WHATEVER" }) });
  assert.equal((await u.tick()).ran, "FAILED");
  assert.equal(u.state("2026-12-20").code, "UNKNOWN_RESULT");
});

test("RUNNING left by a stopped server becomes NEEDS_REVIEW and is not rerun", async () => {
  const h = setup();
  const dir = join(h.workDir, "promotion-analytics", "scheduler", "runs", "welcome-signup", "daily");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "2026-12-20.json"), JSON.stringify({ day: "2026-12-20", state: "RUNNING", startedAt: "2026-12-20T02:00:00.000Z" }));
  assert.equal((await h.tick()).skipped, "needs_review");
  assert.equal(h.state("2026-12-20").state, "NEEDS_REVIEW");
  assert.equal(h.state("2026-12-20").code, "INTERRUPTED");
  await h.tick();
  assert.equal(h.calls.length, 0);
  // A RUNNING whose owner still holds the lock (another process mid-run) is left alone.
  const g = setup();
  mkdirSync(join(g.workDir, "promotion-analytics", "scheduler", "runs", "welcome-signup", "daily"), { recursive: true });
  writeFileSync(join(g.workDir, "promotion-analytics", "scheduler", "runs", "welcome-signup", "daily", "2026-12-20.json"), JSON.stringify({ day: "2026-12-20", state: "RUNNING" }));
  const release = holdRunLock(g.workDir);
  assert.equal((await g.tick()).code, "RUN_LOCK_BUSY");
  assert.equal(g.state("2026-12-20").state, "RUNNING");
  release();
});

test("a malformed state file is never replaced and the day is not run", async () => {
  const h = setup();
  const dir = join(h.workDir, "promotion-analytics", "scheduler", "runs", "welcome-signup", "daily");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "2026-12-20.json"), "{oops");
  assert.equal((await h.tick()).code, "STATE_INVALID");
  assert.equal(readFileSync(join(dir, "2026-12-20.json"), "utf8"), "{oops");
  assert.equal(h.calls.length, 0);
});

test("RUNNING is written before the collection starts", async () => {
  let seen;
  const h = setup({ collect: async () => { seen = h.state("2026-12-20"); return { status: "COMPLETE", reasons: [] }; } });
  await h.tick();
  assert.equal(seen.state, "RUNNING");
  assert.ok(seen.startedAt);
});

// The real engine through the scheduler, then the existing history route: what a daily report can and cannot see.
test("real engine: daily snapshot saved, readable through the existing history route; run state is only in the state file", async () => {
  const issue = { coupon_no: WELCOME.couponNo, issue_no: "6087000000000000001", member_id: "test2", issued_date: "2026-12-19T17:35:00+09:00",
    expiration_date: "2027-03-19T23:59:59+09:00", used_coupon: "F" };
  const up = {
    async getCouponJson(path, p) {
      if (path === "/api/coupon-director/coupons") return { coupons: [{ coupon_no: WELCOME.couponNo, issued_count: "1" }] };
      if (path.endsWith("/issues")) {
        let rows = [issue].filter(r => !p.member_id || r.member_id === p.member_id);
        if (p.since_issue_no) rows = rows.filter(r => BigInt(r.issue_no) > BigInt(p.since_issue_no));
        return { issues: rows.slice(p.offset, p.offset + p.limit) };
      }
      throw new Error(`unexpected ${path}`);
    },
    async getMemberJson() { throw new Error("no member read for a test member"); }
  };
  const h = setup({ collect: opts => runCli(["collect", "--execute"], { ...opts, upstream: up }) });
  const storePath = join(h.workDir, "promotion-analytics", "promotion-analytics.sqlite");
  initAnalyticsStore(storePath).close();
  assert.equal((await h.tick()).ran, "SUCCEEDED");
  assert.equal(h.state("2026-12-20").result.ledgerMode, "FULL");
  h.clock.t = KST("2026-12-21T11:00:00");
  assert.equal((await h.tick()).ran, "SUCCEEDED");
  assert.equal(h.state("2026-12-21").result.ledgerMode, "INCREMENTAL");

  const api = createPromotionDashboardApi({ authorized: () => true, storePath, upstream: () => { throw new Error("no live read"); }, now: () => h.clock.t });
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, writeHead(s) { this.status = s; }, end(b) { this.body = JSON.parse(b); } };
  res.writeHead = function (s, hd) { this.status = s; Object.assign(this.headers, hd ?? {}); };
  await api({ method: "GET" }, res, new URL("http://x/api/promotion-analytics/campaigns/welcome-signup/history"));
  assert.equal(res.status, 200);
  const daily = res.body.data.snapshots.filter(s => s.point.startsWith("DAILY:"));
  assert.deepEqual(daily.map(s => [s.point, s.completeness]), [["DAILY:2026-12-20", "COMPLETE"], ["DAILY:2026-12-21", "COMPLETE"]]);
  // Finding for the report: the route keeps only the GARAGE payload fields, so the WELCOME figures are not in it.
  h.welcomePayloadKeys = Object.keys(daily[0].payload);
  assert.equal(h.welcomePayloadKeys.includes("cohort"), false);
});
