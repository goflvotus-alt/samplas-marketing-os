// WELCOME PERFORMANCE STEP 07-H-1: one automatic WELCOME collection a day, from 11:00 KST.
//
// The server calls tick() every 60 seconds. Off unless WORK_DIR/promotion-analytics/welcome-scheduler.json is exactly
// {"enabled": true}. While off, a tick reads that one file and nothing else: no engine is loaded, no folder or state
// file is created and Cafe24 is never called. A file that cannot be read or is not exactly {"enabled": boolean} keeps
// it off (logged).
//
// When on, at most one run per KST day, only for the current KST day (a missed day is never run later):
//  - Same run lock as the promotion snapshot scheduler: an exclusive SQLite write lock on scheduler/run.lock held for
//    the whole run, so the two never write the store at the same time. The OS drops it when its process ends.
//  - Same observation gate as the dashboard observation and the snapshot scheduler (passed in by the server).
//  - Lock or gate taken: BUSY. Nothing is recorded and the next tick looks again; BUSY is not an attempt.
//  - State per day: scheduler/runs/welcome-signup/daily/<YYYY-MM-DD>.json, written RUNNING before the collection.
//    Any state for the day ends that day: SUCCEEDED (engine COMPLETE only), PARTIAL, UNVERIFIED, FAILED or
//    NEEDS_REVIEW. Nothing is retried or rerun automatically.
//  - RUNNING found under the lock: the run that wrote it ended without finishing (its process is gone): NEEDS_REVIEW.
//  - An unreadable or malformed state file is never replaced: the day is skipped and logged.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const WELCOME_SCHEDULER_TAG = "[WELCOME_DAILY_SCHEDULER]";
export const RUN_AFTER_KST = "11:00";
const STATES = ["RUNNING", "SUCCEEDED", "PARTIAL", "UNVERIFIED", "FAILED", "NEEDS_REVIEW"];
const RESULT = { COMPLETE: "SUCCEEDED", PARTIAL: "PARTIAL", UNVERIFIED: "UNVERIFIED" };
const iso = t => new Date(t).toISOString();
const kst = t => new Date(t + 9 * 3_600_000).toISOString();
const code = v => (typeof v === "string" && /^[A-Z0-9_]{1,64}$/.test(v) ? v : "ERROR");

export function parseWelcomeConfig(text) {
  let c;
  try { c = JSON.parse(text); } catch { return { error: "CONFIG_INVALID_JSON" }; }
  if (!c || typeof c !== "object" || Array.isArray(c) || Object.keys(c).join() !== "enabled") return { error: "CONFIG_INVALID" };
  if (typeof c.enabled !== "boolean") return { error: "CONFIG_ENABLED_NOT_BOOLEAN" };
  return { enabled: c.enabled };
}

export function createWelcomeDailyScheduler({ workDir, env = process.env, load, now = Date.now, log = console,
  collect = async (opts) => (await import("./welcome-performance.mjs")).runCli(["collect", "--execute"], opts) }) {
  const dir = join(workDir, "promotion-analytics", "scheduler");
  const configPath = join(workDir, "promotion-analytics", "welcome-scheduler.json");
  let running = false;
  let last = null; // a repeated condition is logged once, not every minute
  const say = (entry, error = false) => {
    const line = JSON.stringify(entry);
    if (line === last) return;
    last = line;
    (error ? log.error : log.log).call(log, `${WELCOME_SCHEDULER_TAG} ${line}`);
  };
  const statePath = day => join(dir, "runs", "welcome-signup", "daily", `${day}.json`);
  async function readState(day) {
    let text;
    try { text = await readFile(statePath(day), "utf8"); } catch (e) { return e.code === "ENOENT" ? null : { invalid: "STATE_UNREADABLE" }; }
    try {
      const s = JSON.parse(text);
      return s && s.day === day && STATES.includes(s.state) ? s : { invalid: "STATE_INVALID" };
    } catch { return { invalid: "STATE_INVALID" }; }
  }
  // Atomic replace: a unique temporary file in the same folder, then rename.
  async function writeState(s) {
    const p = statePath(s.day);
    await mkdir(join(p, ".."), { recursive: true, mode: 0o700 });
    const tmp = `${p}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmp, JSON.stringify(s, null, 1), { mode: 0o600, flag: "wx" });
    await rename(tmp, p);
    say({ day: s.day, state: s.state, code: s.code ?? null }, !["RUNNING", "SUCCEEDED"].includes(s.state));
    return s;
  }
  // Exclusive across processes and connections for the whole run; released by ROLLBACK/close, or by the OS.
  async function withRunLock(fn) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(dir, "run.lock"));
    try {
      db.exec("PRAGMA busy_timeout = 0");
      try { db.exec("BEGIN IMMEDIATE"); } catch { return { skipped: "busy", code: "RUN_LOCK_BUSY" }; }
      try { return await fn(); } finally { db.exec("ROLLBACK"); }
    } finally { db.close(); }
  }

  async function run(day) {
    const prev = await readState(day); // read again under the lock: another process may have run it
    if (prev?.invalid) { say({ day, state: "SKIPPED", code: prev.invalid }, true); return { skipped: "state_invalid", code: prev.invalid }; }
    if (prev?.state === "RUNNING") { await writeState({ ...prev, state: "NEEDS_REVIEW", code: "INTERRUPTED", endedAt: iso(now()) }); return { skipped: "needs_review" }; }
    if (prev) return { skipped: "done", state: prev.state };
    const { gate } = await load();
    if (!gate || typeof gate.run !== "function") { say({ day, state: "SKIPPED", code: "SCHEDULER_NOT_WIRED" }, true); return { skipped: "not_wired" }; }
    const promise = gate.run("welcome:daily", false, async () => {
      const started = await writeState({ day, state: "RUNNING", startedAt: iso(now()) });
      try {
        const r = await collect({ env: { ...env, WORK_DIR: workDir }, now });
        const state = RESULT[r?.status] ?? "FAILED";
        return await writeState({ ...started, state, code: state === "FAILED" ? "UNKNOWN_RESULT" : r.status, endedAt: iso(now()),
          result: { asOf: r?.asOf ?? null, ledgerMode: r?.ledgerMode ?? null, reasons: Array.isArray(r?.reasons) ? r.reasons.map(code).slice(0, 20) : [] } });
      } catch (e) {
        // Not retried: the next day's incremental read picks up what this one missed.
        return await writeState({ ...started, state: "FAILED", code: code(e?.code), endedAt: iso(now()) });
      }
    });
    if (!promise) { say({ day, state: "BUSY", code: "OBSERVATION_BUSY" }); return { skipped: "busy", code: "OBSERVATION_BUSY" }; }
    return { ran: (await promise).state };
  }

  return async function tick() {
    if (running) return { skipped: "running" };
    running = true;
    try {
      let text;
      try { text = await readFile(configPath, "utf8"); } catch (e) {
        if (e.code !== "ENOENT") say({ state: "DISABLED", code: "CONFIG_UNREADABLE" }, true);
        return { skipped: "disabled" };
      }
      const config = parseWelcomeConfig(text);
      if (config.error) { say({ state: "DISABLED", code: config.error }, true); return { skipped: "config_invalid", code: config.error }; }
      if (!config.enabled) return { skipped: "disabled" };
      const t = kst(now());
      const day = t.slice(0, 10);
      if (t.slice(11, 16) < RUN_AFTER_KST) return { skipped: "not_due" };
      const prev = await readState(day); // done days need no lock
      if (prev && !prev.invalid && prev.state !== "RUNNING") return { skipped: "done", state: prev.state };
      const r = await withRunLock(() => run(day));
      if (r.code === "RUN_LOCK_BUSY") say({ day, state: "BUSY", code: r.code });
      return r;
    } finally { running = false; }
  };
}
