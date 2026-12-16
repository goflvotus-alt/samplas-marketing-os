// PROMOTION ANALYTICS STEP 6-B: automatic D+n performance snapshot collection.
//
// The server calls tick() every 60 seconds. Off unless WORK_DIR/promotion-analytics/scheduler/config.json says
// {"enabled": true} and lists the campaign. While off, a tick reads that one file and nothing else: no module is loaded,
// no folder or state file is created, nothing is logged and Cafe24 is never called.
//
// When on, for each listed campaign the reporting points (the campaign's reportingWindows from startPoint on) whose
// time has come are handled one by one, at most one real collection per tick, through the STEP 6-A collector
// (collectPerformanceSnapshot), which keeps every save condition and the in-transaction duplicate check.
//
// Safety:
//  - The store is the record of what was saved. A point is SUCCEEDED only when the store holds its completed pair;
//    a pair found after a restart completes the point without a Cafe24 read. Snapshots are never changed or deleted.
//  - Run state per point: runs/<campaignId>/<point>/state.json (codes and times only, no member, order or raw data).
//    An unreadable or malformed state file is never reset: that point is skipped and reported.
//  - One automatic run at a time: an in-process flag, and across processes an exclusive SQLite write lock on
//    scheduler/run.lock held for the whole run. The operating system drops that lock when its process ends, so a
//    crashed run never leaves a lock behind and a live owner's lock is never taken or removed.
//  - The observation gate is the one the dashboard observation uses (passed in by the server): a dashboard
//    observation in progress makes the collection BUSY, a collection in progress makes the observation 429.
//  - Retries: at most 3 real attempts per point, 10 minutes after a failed one, never before the point and never
//    after the 1-hour grace. BUSY and NOT_DUE are not attempts.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const SCHEDULER_TAG = "[PROMOTION_SNAPSHOT_SCHEDULER]";
export const MAX_ATTEMPTS = 3;
export const RETRY_MS = 10 * 60 * 1000;
const ID = /^[A-Za-z0-9_-]{3,64}$/;
const POINT = /^D\+(0|[1-9]\d{0,2})$/;
const STATES = ["PENDING", "RUNNING", "RETRY_PENDING", "SUCCEEDED", "MISSED", "FAILED_FINAL", "NEEDS_REVIEW"];
const FINAL = ["SUCCEEDED", "MISSED", "FAILED_FINAL", "NEEDS_REVIEW"];
const STATE_KEYS = ["campaignId", "point", "asOf", "state", "attempts", "lastAttemptAt", "nextAttemptAt", "completedAt", "lastResultCode", "lastReasons", "revisions"];
const iso = t => new Date(t).toISOString();

// Collector results that end the point. Everything not listed under MISSED or RETRY needs a person.
const MISSED_CODES = ["POINT_PASSED_GRACE", "COLLECTION_LATE"];
const RETRY_CODES = ["STORE_UNAVAILABLE", "COLLECTION_FAILED", "SAVE_FAILED_ROLLED_BACK"];
const STOP_REASONS = ["COLLECTION_LATE", "CLOCK_WENT_BACKWARDS"];

// Config: exactly {enabled, campaigns:[{campaignId, startPoint}]}; anything else is refused as a whole.
export function parseConfig(text) {
  let c;
  try { c = JSON.parse(text); } catch { return { error: "CONFIG_INVALID_JSON" }; }
  if (!c || typeof c !== "object" || Array.isArray(c)) return { error: "CONFIG_INVALID" };
  if (Object.keys(c).some(k => !["enabled", "campaigns"].includes(k))) return { error: "CONFIG_UNKNOWN_KEY" };
  if (typeof c.enabled !== "boolean") return { error: "CONFIG_ENABLED_NOT_BOOLEAN" };
  if (!c.enabled) return { enabled: false };
  if (!Array.isArray(c.campaigns) || !c.campaigns.length || c.campaigns.length > 20) return { error: "CONFIG_CAMPAIGNS_INVALID" };
  const seen = new Set();
  for (const e of c.campaigns) {
    if (!e || typeof e !== "object" || Array.isArray(e) || Object.keys(e).some(k => !["campaignId", "startPoint"].includes(k))) return { error: "CONFIG_CAMPAIGN_INVALID" };
    if (typeof e.campaignId !== "string" || !ID.test(e.campaignId)) return { error: "CONFIG_CAMPAIGN_ID_INVALID" };
    if (typeof e.startPoint !== "string" || !POINT.test(e.startPoint)) return { error: "CONFIG_START_POINT_INVALID" };
    if (seen.has(e.campaignId)) return { error: "CONFIG_CAMPAIGN_DUPLICATE" };
    seen.add(e.campaignId);
  }
  return { enabled: true, campaigns: c.campaigns.map(e => ({ campaignId: e.campaignId, startPoint: e.startPoint })) };
}

// A state file read back: null when absent; { invalid } when it cannot be read or is not a state this scheduler wrote.
function checkState(s, campaignId, point) {
  const ok = s && typeof s === "object" && !Array.isArray(s) && Object.keys(s).every(k => STATE_KEYS.includes(k)) &&
    s.campaignId === campaignId && s.point === point && typeof s.asOf === "string" && STATES.includes(s.state) &&
    Number.isSafeInteger(s.attempts) && s.attempts >= 0 && s.attempts <= MAX_ATTEMPTS &&
    ["lastAttemptAt", "nextAttemptAt", "completedAt"].every(k => s[k] == null || Number.isFinite(Date.parse(s[k])));
  return ok ? s : { invalid: "STATE_INVALID" };
}

export function createPromotionSnapshotScheduler({ workDir, load, now = Date.now, log = console,
  modules = async () => ({ ...(await import("./promotion-snapshot-collect.mjs")), ...(await import("./promotion-analytics.mjs")), ...(await import("./promotion-performance.mjs")) }) }) {
  const dir = join(workDir, "promotion-analytics", "scheduler");
  let running = false;
  const reported = new Map(); // last logged code per key: a repeated condition is logged once, not every minute
  const checked = new Set(); // SUCCEEDED points compared with the store in this process

  const say = (key, entry, error = false) => {
    const line = JSON.stringify(entry);
    if (reported.get(key) === line) return;
    reported.set(key, line);
    (error ? log.error : log.log).call(log, `${SCHEDULER_TAG} ${line}`);
  };
  const statePath = (campaignId, point) => join(dir, "runs", campaignId, point, "state.json");
  async function readState(campaignId, point) {
    let text;
    try { text = await readFile(statePath(campaignId, point), "utf8"); } catch (e) { return e.code === "ENOENT" ? null : { invalid: "STATE_UNREADABLE" }; }
    try { return checkState(JSON.parse(text), campaignId, point); } catch { return { invalid: "STATE_INVALID" }; }
  }
  // Atomic replace: a unique temporary file in the same folder, then rename.
  async function writeState(s) {
    const p = statePath(s.campaignId, s.point);
    await mkdir(join(p, ".."), { recursive: true, mode: 0o700 });
    const tmp = `${p}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmp, JSON.stringify(Object.fromEntries(STATE_KEYS.map(k => [k, s[k] ?? null])), null, 1), { mode: 0o600, flag: "wx" });
    await rename(tmp, p);
    say(`${s.campaignId}:${s.point}`, { campaignId: s.campaignId, point: s.point, state: s.state, attempts: s.attempts, code: s.lastResultCode ?? null }, ["NEEDS_REVIEW", "FAILED_FINAL", "MISSED"].includes(s.state));
    return s;
  }

  // Exclusive across processes for the whole run; released by COMMIT/close, or by the OS if the process dies.
  async function withRunLock(fn) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(dir, "run.lock"));
    try {
      db.exec("PRAGMA busy_timeout = 0");
      try { db.exec("BEGIN IMMEDIATE"); } catch { return { skipped: "locked" }; }
      try { return await fn(); } finally { db.exec("ROLLBACK"); }
    } finally { db.close(); }
  }

  // One point. Returns true when a real collection was attempted (the tick then stops).
  async function handlePoint(m, ctx, campaignId, point, asOf) {
    const key = `${campaignId}:${point}`;
    const prev = await readState(campaignId, point);
    if (prev?.invalid) { say(key, { campaignId, point, state: "SKIPPED", code: prev.invalid }, true); return false; }
    if (prev && prev.asOf !== asOf) { say(key, { campaignId, point, state: "SKIPPED", code: "STATE_ASOF_MISMATCH" }, true); return false; }
    const t = now();
    const base = prev ?? { campaignId, point, asOf, state: "PENDING", attempts: 0 };
    const to = (state, patch = {}) => writeState({ ...base, ...patch, state, ...(FINAL.includes(state) ? { completedAt: iso(now()), nextAttemptAt: null } : {}) });
    const pair = { "coupon-usage-v1": 1, "crm-conversion-v1": 1 };
    if (prev && FINAL.includes(prev.state)) {
      // Final states are never reopened. A SUCCEEDED record is compared with the store once per process.
      if (prev.state === "SUCCEEDED" && !checked.has(key)) {
        const st = m.snapshotPointStatus(ctx.storePath, campaignId, point);
        if (st.code === "STORE_UNAVAILABLE") return false;
        checked.add(key);
        if (st.state !== "ALREADY_COLLECTED" || st.asOf !== asOf) await to("NEEDS_REVIEW", { lastResultCode: "SUCCEEDED_WITHOUT_STORED_PAIR", completedAt: prev.completedAt });
      }
      return false;
    }
    if (t < Date.parse(asOf)) return false;
    // The store decides first: a completed pair (also one saved just before a crash) needs no Cafe24 read.
    const st = m.snapshotPointStatus(ctx.storePath, campaignId, point);
    if (st.code === "STORE_UNAVAILABLE") { say(key, { campaignId, point, state: base.state, code: "STORE_UNAVAILABLE" }, true); return false; }
    if (st.code) { await to("NEEDS_REVIEW", { lastResultCode: st.code }); return false; }
    if (st.asOf !== asOf) { await to("NEEDS_REVIEW", { lastResultCode: "ASOF_MISMATCH" }); return false; }
    if (st.state === "ALREADY_COLLECTED") { checked.add(key); await to("SUCCEEDED", { lastResultCode: "ALREADY_COLLECTED", revisions: pair }); return false; }
    if (st.state !== "EMPTY") { await to("NEEDS_REVIEW", { lastResultCode: "EXISTING_SNAPSHOT_NEEDS_REVIEW" }); return false; }
    if (t - Date.parse(asOf) > m.COLLECT_GRACE_MS) { await to("MISSED", { lastResultCode: prev?.state === "RUNNING" ? "INTERRUPTED_THEN_GRACE_PASSED" : "POINT_PASSED_GRACE" }); return false; }
    // RUNNING found under the run lock: the run that wrote it ended without finishing (its process is gone). The
    // store holds nothing for the point (checked above), so that attempt counts as a failed one.
    let cur = base;
    if (prev?.state === "RUNNING" && !prev.lastAttemptAt) { await to("NEEDS_REVIEW", { lastResultCode: "STATE_INVALID" }); return false; }
    if (prev?.state === "RUNNING") cur = await to("RETRY_PENDING", { lastResultCode: "INTERRUPTED", nextAttemptAt: iso(Date.parse(prev.lastAttemptAt) + RETRY_MS) });
    if (cur.attempts >= MAX_ATTEMPTS) { await writeState({ ...cur, state: "FAILED_FINAL", completedAt: iso(now()), nextAttemptAt: null }); return false; }
    if (cur.state === "RETRY_PENDING" && cur.nextAttemptAt && t < Date.parse(cur.nextAttemptAt)) return false;

    const before = { ...cur };
    const runningState = await writeState({ ...cur, state: "RUNNING", attempts: cur.attempts + 1, lastAttemptAt: iso(t), nextAttemptAt: null });
    let r;
    try {
      r = await m.collectPerformanceSnapshot({ storePath: ctx.storePath, upstream: ctx.upstream, gate: ctx.gate, campaignId, point, now });
    } catch {
      // A program error inside the collector: not retried automatically.
      await writeState({ ...runningState, state: "NEEDS_REVIEW", lastResultCode: "UNEXPECTED_ERROR", completedAt: iso(now()) });
      return true;
    }
    const done = (state, patch) => writeState({ ...runningState, ...patch, state, ...(FINAL.includes(state) ? { completedAt: iso(now()), nextAttemptAt: null } : {}) });
    if (r.status === "BUSY" || r.status === "NOT_DUE") {
      // No Cafe24 read was made: not an attempt; the next tick looks again.
      await writeState({ ...before, lastResultCode: r.status });
      return false;
    }
    if (r.status === "SAVED" || r.status === "ALREADY_COLLECTED") {
      const after = m.snapshotPointStatus(ctx.storePath, campaignId, point);
      if (after.state === "ALREADY_COLLECTED" && after.asOf === asOf) { checked.add(key); await done("SUCCEEDED", { lastResultCode: r.status, revisions: pair }); }
      else await done("NEEDS_REVIEW", { lastResultCode: `${r.status}_NOT_CONFIRMED` });
      return true;
    }
    const reasons = Array.isArray(r.reasons) ? r.reasons.filter(x => typeof x === "string" && /^[A-Z0-9_]{1,64}$/.test(x)).slice(0, 20) : null;
    const code = typeof r.code === "string" ? r.code : "UNKNOWN_RESULT";
    if (MISSED_CODES.includes(code) || reasons?.includes("COLLECTION_LATE")) { await done("MISSED", { lastResultCode: code, lastReasons: reasons }); return true; }
    const retry = r.status === "NOT_SAVED" ? !reasons?.some(x => STOP_REASONS.includes(x)) && (code === "NOT_VERIFIED" || RETRY_CODES.includes(code))
      : r.status === "REFUSED" && RETRY_CODES.includes(code);
    if (!retry) { await done("NEEDS_REVIEW", { lastResultCode: code, lastReasons: reasons }); return true; }
    if (runningState.attempts >= MAX_ATTEMPTS) { await done("FAILED_FINAL", { lastResultCode: code, lastReasons: reasons }); return true; }
    await done("RETRY_PENDING", { lastResultCode: code, lastReasons: reasons, nextAttemptAt: iso(now() + RETRY_MS) });
    return true;
  }

  async function run(config) {
    const m = await modules();
    const ctx = { storePath: m.analyticsStorePath(workDir), ...(await load()) };
    if (!ctx.gate || typeof ctx.gate.run !== "function" || typeof ctx.upstream !== "function") { say("load", { state: "SKIPPED", code: "SCHEDULER_NOT_WIRED" }, true); return { skipped: "not_wired" }; }
    for (const { campaignId, startPoint } of config.campaigns) {
      let campaign;
      try {
        const db = m.openAnalyticsStoreReadOnly(ctx.storePath);
        try { campaign = m.getCampaign(db, campaignId); } finally { db.close(); }
      } catch { say(`campaign:${campaignId}`, { campaignId, state: "SKIPPED", code: "STORE_UNAVAILABLE" }, true); continue; }
      if (!campaign) { say(`campaign:${campaignId}`, { campaignId, state: "SKIPPED", code: "CAMPAIGN_NOT_FOUND" }, true); continue; }
      const from = Number(POINT.exec(startPoint)[1]);
      if (!campaign.reportingWindows.includes(from)) { say(`campaign:${campaignId}`, { campaignId, state: "SKIPPED", code: "START_POINT_NOT_A_REPORTING_POINT" }, true); continue; }
      // Points before startPoint (for example D+0) are never collected: no past point is made from today's data.
      const points = m.reportingPoints(campaign.campaignStartAt, campaign.reportingWindows.filter(d => d >= from));
      for (const { point, asOf } of points) if (await handlePoint(m, ctx, campaignId, point, asOf)) return { attempted: `${campaignId}:${point}` };
    }
    return { attempted: null };
  }

  return async function tick() {
    if (running) return { skipped: "running" };
    running = true;
    try {
      let text;
      try { text = await readFile(join(dir, "config.json"), "utf8"); } catch (e) {
        if (e.code !== "ENOENT") say("config", { state: "DISABLED", code: "CONFIG_UNREADABLE" }, true);
        return { skipped: "disabled" };
      }
      const config = parseConfig(text);
      if (config.error) { say("config", { state: "DISABLED", code: config.error }, true); return { skipped: "config_invalid", code: config.error }; }
      if (!config.enabled) return { skipped: "disabled" };
      reported.delete("config");
      return await withRunLock(() => run(config));
    } finally { running = false; }
  };
}
