import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const runTimeoutMs = 25 * 60_000;
export const memoryPollMs = 2_000;
const shutdownGraceMs = 3_000;
const outputLimit = 16 * 1024 * 1024;

export async function readServiceMemory() {
  const controllers = await readFile("/proc/self/cgroup", "utf8");
  const unified = controllers.split("\n").find(line => line.startsWith("0::"));
  const legacy = controllers.split("\n").find(line => /^\d+:memory:/.test(line));
  const locations = unified
    ? [[join("/sys/fs/cgroup", unified.slice(3)), "memory.current", "memory.max"], ["/sys/fs/cgroup", "memory.current", "memory.max"]]
    : legacy ? [[join("/sys/fs/cgroup/memory", legacy.split(":")[2]), "memory.usage_in_bytes", "memory.limit_in_bytes"],
      ["/sys/fs/cgroup/memory", "memory.usage_in_bytes", "memory.limit_in_bytes"]] : [];
  for (const [root, usageFile, limitFile] of locations) {
    const values = await Promise.all([usageFile, limitFile].map(file => readFile(join(root, file), "utf8"))).catch(() => []);
    const [used, limit] = values.map(text => Number(text.trim()));
    if (Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit < 2 ** 50) return { used, limit };
  }
  throw new Error("Service memory limit is unavailable");
}

export function admitsRun(memory) {
  return memory && memory.used <= memory.limit * 0.45 && memory.limit - memory.used >= 256 * 1024 * 1024;
}

export async function superviseRun(args, { env, sampleMemory, timeoutMs = runTimeoutMs, pollMs = memoryPollMs,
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
  const watch = sampleMemory && setInterval(async () => {
    if (polling || stopping) return;
    polling = true;
    try {
      const { used, limit } = await sampleMemory();
      if (used >= limit * 0.88) stop("MEMORY_LIMIT");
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
    return { ...exit, stdout, stopCode, groupUnresolved: groupSignal(0) };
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
