import { spawn } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const runTimeoutMs = 25 * 60_000;
export const memoryPollMs = 2_000;
const shutdownGraceMs = 3_000;
const outputLimit = 16 * 1024 * 1024;

// Usage excludes inactive file cache: the kernel reclaims it before OOM, and memory.current alone
// stays near the limit on a long-running instance (Render 12-18: 513 MB current, 190 MB anon).
export async function readServiceMemory(fsRoot = "/") {
  const controllers = await readFile(join(fsRoot, "proc/self/cgroup"), "utf8");
  const unified = controllers.split("\n").find(line => line.startsWith("0::"));
  const legacy = controllers.split("\n").find(line => /^\d+:memory:/.test(line));
  const v2 = join(fsRoot, "sys/fs/cgroup"), v1 = join(fsRoot, "sys/fs/cgroup/memory");
  const locations = unified
    ? [[join(v2, unified.slice(3)), "memory.current", "memory.max", "inactive_file"], [v2, "memory.current", "memory.max", "inactive_file"]]
    : legacy ? [[join(v1, legacy.split(":")[2]), "memory.usage_in_bytes", "memory.limit_in_bytes", "total_inactive_file"],
      [v1, "memory.usage_in_bytes", "memory.limit_in_bytes", "total_inactive_file"]] : [];
  for (const [root, usageFile, limitFile, inactiveKey] of locations) {
    const values = await Promise.all([usageFile, limitFile, "memory.stat"].map(file => readFile(join(root, file), "utf8"))).catch(() => []);
    if (values.length !== 3) continue;
    const [current, limit] = values.slice(0, 2).map(text => Number(text.trim()));
    const stat = values[2].split("\n").find(line => line.startsWith(inactiveKey + " "));
    const inactive = stat === undefined ? NaN : Number(stat.slice(inactiveKey.length + 1).trim());
    if (Number.isSafeInteger(current) && current >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit < 2 ** 50 &&
      Number.isSafeInteger(inactive) && inactive >= 0 && inactive <= current) return { used: current - inactive, limit };
  }
  throw new Error("Service memory limit is unavailable");
}

// Diagnostic only (never a stop condition): resident memory of the web server and of each role in the run's process group,
// from /proc. Roles are fixed by script name; anything else in the group is "other".
export async function readProcessMemory(groupPid, { fsRoot = "/", serverPid = process.pid } = {}) {
  const proc = join(fsRoot, "proc");
  const totals = {};
  for (const name of await readdir(proc)) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    const [stat, status, cmdline] = await Promise.all(["stat", "status", "cmdline"].map(file => readFile(join(proc, name, file), "utf8").catch(() => null)));
    if (stat === null || status === null) continue;
    const pgrp = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]);
    if (pid !== serverPid && pgrp !== groupPid) continue;
    const rss = Number(status.match(/^VmRSS:\s+(\d+) kB/m)?.[1] ?? 0) * 1024;
    const args = String(cmdline ?? "");
    const role = pid === serverPid ? "server" : args.includes("run-new-collection-sync.mjs") ? "sync"
      : args.includes("--collect-worker") ? "collector" : args.includes("run-new-collection-daily.mjs") ? "runner" : "other";
    totals[role] = (totals[role] ?? 0) + rss;
  }
  return totals;
}

export function admitsRun(memory) {
  return memory && memory.used <= memory.limit * 0.5 && memory.limit - memory.used >= 256 * 1024 * 1024;
}

export async function superviseRun(args, { env, sampleMemory, sampleProcesses, phase, timeoutMs = runTimeoutMs, pollMs = memoryPollMs,
  graceMs = shutdownGraceMs } = {}) {
  const child = spawn(process.execPath, args, { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", stopCode, outputBytes = 0, stopping, finished = false;
  const groupSignal = signal => {
    if (!child.pid) return false;
    try { process.kill(-child.pid, signal); return true; }
    catch (error) { if (error.code === "ESRCH") return false; throw error; }
  };
  const stop = code => {
    if (stopping || finished) return;
    stopCode = code;
    stopping = (async () => {
      groupSignal("SIGTERM");
      await delay(graceMs);
      groupSignal("SIGKILL");
    })();
  };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    outputBytes += Buffer.byteLength(chunk);
    if (outputBytes > outputLimit) stop("OUTPUT_LIMIT");
    else stdout += chunk.toString();
  });
  child.stderr.resume();
  const timer = setTimeout(() => stop("TIMEOUT"), timeoutMs);
  let polling = false;
  // Peak cgroup use per phase, with per-role RSS at that peak and per-role RSS peaks. Diagnostic failures are ignored.
  const memory = { limit: null, phases: {} };
  const record = async used => {
    const name = phase ? await phase().catch(() => "unknown") : "run";
    const current = memory.phases[name] ??= { peakUsed: 0, rssAtPeak: {}, peakRss: {} };
    const rss = sampleProcesses && child.pid ? await sampleProcesses(child.pid).catch(() => ({})) : {};
    for (const [role, bytes] of Object.entries(rss)) current.peakRss[role] = Math.max(current.peakRss[role] ?? 0, bytes);
    if (used >= current.peakUsed) Object.assign(current, { peakUsed: used, rssAtPeak: rss });
  };
  const watch = sampleMemory && setInterval(async () => {
    if (polling || stopping) return;
    polling = true;
    try {
      const { used, limit } = await sampleMemory();
      if (used >= limit * 0.88) stop("MEMORY_LIMIT");
      memory.limit = limit;
      await record(used).catch(() => {});
    } catch { stop("MEMORY_UNAVAILABLE"); }
    finally { polling = false; }
  }, pollMs);
  let shutdownSignal;
  const terminate = signal => {
    shutdownSignal ??= signal;
    stop("SUPERVISOR_STOPPED");
  };
  // Keep intercepting duplicate signals until the whole execution group is stopped.
  process.on("SIGTERM", terminate);
  process.on("SIGINT", terminate);
  try {
    const exit = await new Promise(resolve => {
      child.once("error", () => resolve({ code: null, signal: null }));
      child.once("close", (code, signal) => resolve({ code, signal }));
    });
    if (!stopping && groupSignal(0)) stop("DESCENDANT_REMAINED");
    finished = true;
    if (stopping) await stopping;
    return { ...exit, stdout, stopCode, groupUnresolved: groupSignal(0), memory: memory.limit ? memory : null };
  } finally {
    clearTimeout(timer);
    if (watch) clearInterval(watch);
    process.removeListener("SIGTERM", terminate);
    process.removeListener("SIGINT", terminate);
    // server.mjs relies on Node's normal signal exit. Replay only an external
    // shutdown signal, after restoring its normal disposition and cleaning up.
    if (shutdownSignal) setImmediate(() => process.kill(process.pid, shutdownSignal));
  }
}
