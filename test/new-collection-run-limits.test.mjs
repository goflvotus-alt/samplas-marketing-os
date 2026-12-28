import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { admitsRun, readProcessMemory, readServiceMemory, superviseRun } from "../scripts/new-collection-run-limits.mjs";

const MiB = 1024 * 1024;
async function fakeCgroup(t, { cgroup = "0::/\n", dir = "sys/fs/cgroup", files }) {
  const root = await mkdtemp(join(tmpdir(), "nc-cgroup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "proc/self"), { recursive: true });
  await writeFile(join(root, "proc/self/cgroup"), cgroup);
  await mkdir(join(root, dir), { recursive: true });
  for (const [name, text] of Object.entries(files)) await writeFile(join(root, dir, name), text);
  return root;
}
const v2 = (current, max, stat) => ({ "memory.current": `${current}\n`, "memory.max": `${max}\n`, ...(stat === undefined ? {} : { "memory.stat": stat }) });

test("run deadline kills the child process group and reports safe timeout code", async () => {
  const run = await superviseRun(["--input-type=module", "-e", "setInterval(() => {}, 1000)"],
    { timeoutMs: 200, graceMs: 80 });
  assert.equal(run.stopCode, "TIMEOUT");
  assert.equal(run.groupUnresolved, false);
});

test("aggregate memory sampling stops a run independently of the Node heap", async () => {
  const run = await superviseRun(["--input-type=module", "-e", "setInterval(() => {}, 1000)"], {
    sampleMemory: async () => ({ used: 89, limit: 100 }), timeoutMs: 2000, pollMs: 30, graceMs: 80
  });
  assert.equal(run.stopCode, "MEMORY_LIMIT");
  assert.equal(run.groupUnresolved, false);
});

test("large reclaimable file cache is admitted; usage is memory.current minus inactive_file", async t => {
  // Render 2026-12-18 values: current 513 MB, inactive file cache 292 MB, anon 190 MB.
  const root = await fakeCgroup(t, { files: v2(512913408, 536870912, "anon 189706240\nfile 324472832\nactive_file 32223232\ninactive_file 292200448\n") });
  const memory = await readServiceMemory(root);
  assert.deepEqual(memory, { used: 512913408 - 292200448, limit: 536870912 });
  assert.equal(admitsRun(memory), true);
  assert.equal(admitsRun({ used: 512913408, limit: 536870912 }), false); // previous memory.current reading
});

test("real memory pressure without reclaimable cache stays blocked and trips the 88% stop", async t => {
  const root = await fakeCgroup(t, { files: v2(480 * MiB, 512 * MiB, "anon 470000000\ninactive_file 4194304\n") });
  const memory = await readServiceMemory(root);
  assert.equal(memory.used, 476 * MiB);
  assert.equal(admitsRun(memory), false);
  assert.ok(memory.used >= memory.limit * 0.88);
  const run = await superviseRun(["--input-type=module", "-e", "setInterval(() => {}, 1000)"],
    { sampleMemory: () => readServiceMemory(root), timeoutMs: 2000, pollMs: 30, graceMs: 80 });
  assert.equal(run.stopCode, "MEMORY_LIMIT");
});

test("admission thresholds: 50% of the limit and 256 MiB headroom", () => {
  assert.equal(admitsRun({ used: 256 * MiB, limit: 512 * MiB }), true); // exactly 50% and 256 MiB free
  assert.equal(admitsRun({ used: 256 * MiB + 1, limit: 512 * MiB }), false);
  assert.equal(admitsRun({ used: 238 * MiB, limit: 512 * MiB }), true); // Render 12-18 working set, 46.5%
  assert.equal(admitsRun({ used: 400 * MiB, limit: 1024 * MiB }), true); // 39%, 624 MiB free
  assert.equal(admitsRun({ used: 513 * MiB, limit: 1024 * MiB }), false); // just above 50%
  assert.equal(admitsRun({ used: 100 * MiB, limit: 300 * MiB }), false); // 33%, but only 200 MiB free
  assert.ok(!admitsRun(null));
});

test("missing, malformed or inconsistent cgroup readings throw (scheduler records BLOCKED_MEMORY)", async t => {
  const cases = {
    "no memory.stat": v2(100 * MiB, 512 * MiB),
    "no inactive_file line": v2(100 * MiB, 512 * MiB, "anon 1\nactive_file 2\n"),
    "non-numeric inactive_file": v2(100 * MiB, 512 * MiB, "inactive_file abc\n"),
    "negative inactive_file": v2(100 * MiB, 512 * MiB, "inactive_file -1\n"),
    "inactive_file above current": v2(100 * MiB, 512 * MiB, `inactive_file ${101 * MiB}\n`),
    "unlimited memory.max": v2(100 * MiB, "max", "inactive_file 0\n"),
    "non-numeric memory.current": v2("abc", 512 * MiB, "inactive_file 0\n")
  };
  for (const [name, files] of Object.entries(cases)) {
    const root = await fakeCgroup(t, { files });
    await assert.rejects(readServiceMemory(root), /unavailable/, name);
  }
  const noController = await fakeCgroup(t, { cgroup: "1:cpu:/\n", files: v2(1, 512 * MiB, "inactive_file 0\n") });
  await assert.rejects(readServiceMemory(noController), /unavailable/);
  let stop;
  const run = await superviseRun(["--input-type=module", "-e", "setInterval(() => {}, 1000)"], {
    sampleMemory: () => readServiceMemory(noController).catch(error => { stop = error; throw error; }),
    timeoutMs: 2000, pollMs: 30, graceMs: 80 });
  assert.equal(run.stopCode, "MEMORY_UNAVAILABLE");
  assert.ok(stop);
});

test("cgroup v1 uses usage_in_bytes minus total_inactive_file", async t => {
  const root = await fakeCgroup(t, { cgroup: "4:memory:/svc\n", dir: "sys/fs/cgroup/memory/svc", files: {
    "memory.usage_in_bytes": `${400 * MiB}\n`, "memory.limit_in_bytes": `${512 * MiB}\n`,
    "memory.stat": `inactive_file ${1 * MiB}\ntotal_inactive_file ${300 * MiB}\n` } });
  assert.deepEqual(await readServiceMemory(root), { used: 100 * MiB, limit: 512 * MiB });
});

test("the supervised child and its own children inherit the pinned target unchanged", async () => {
  const pin = "c".repeat(64);
  const script = `import { execFileSync } from "node:child_process";
    process.stdout.write(execFileSync(process.execPath, ["-e", "process.stdout.write(JSON.stringify(process.env.NEW_COLLECTION_TARGET_SHA256 ?? null))"],
      { env: { ...process.env } }));`;
  const run = await superviseRun(["--input-type=module", "-e", script],
    { env: { ...process.env, NEW_COLLECTION_TARGET_SHA256: pin }, timeoutMs: 10_000, graceMs: 80 });
  assert.equal(run.code, 0);
  assert.equal(JSON.parse(run.stdout), pin);
});

test("memory diagnostics: peak per phase with per-role RSS; the 88% stop is unchanged and diagnostics never stop a run", async () => {
  let used = 40, phase = "prepare";
  const run = await superviseRun(["--input-type=module", "-e", "setTimeout(() => {}, 400)"], {
    sampleMemory: async () => ({ used: used += 5, limit: 100 }), pollMs: 30, graceMs: 80, timeoutMs: 3000,
    phase: async () => { const value = phase; if (used > 60) phase = "write"; return value; },
    sampleProcesses: async () => { if (used % 2) throw new Error("proc unreadable"); return { server: used * 10, sync: 7 }; }
  });
  assert.equal(run.stopCode, "MEMORY_LIMIT", "reached 88 with diagnostics running");
  assert.equal(run.memory.limit, 100);
  assert.ok(run.memory.phases.prepare.peakUsed > 40 && run.memory.phases.prepare.peakUsed <= 65);
  assert.ok(run.memory.phases.write.peakUsed >= 88);
  assert.equal(run.memory.phases.write.peakRss.sync, 7);
  const quiet = await superviseRun(["--input-type=module", "-e", ""], { pollMs: 30, graceMs: 80 });
  assert.equal(quiet.memory, null, "no cgroup sample, no record");
});

test("readProcessMemory sums RSS by fixed role for the server and the run's process group only", async t => {
  const root = await mkdtemp(join(tmpdir(), "nc-proc-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const proc = async (pid, pgrp, kb, args) => {
    await mkdir(join(root, "proc", String(pid)), { recursive: true });
    await writeFile(join(root, "proc", String(pid), "stat"), `${pid} (node a) b) S 1 ${pgrp} ${pgrp} 0\n`);
    await writeFile(join(root, "proc", String(pid), "status"), `Name:\tnode\nVmRSS:\t ${kb} kB\n`);
    await writeFile(join(root, "proc", String(pid), "cmdline"), ["node", ...args].join("\0"));
  };
  await proc(31, 30, 1000, ["server.mjs"]);
  await proc(50, 50, 200, ["scripts/run-new-collection-daily.mjs", "c.json", "--apply", "--server"]);
  await proc(51, 50, 300, ["scripts/run-new-collection-daily.mjs", "c.json", "--collect-worker"]);
  await proc(52, 50, 400, ["scripts/run-new-collection-sync.mjs", "daily"]);
  await proc(53, 50, 5, ["sh"]);
  await proc(60, 60, 9999, ["unrelated"]);
  await mkdir(join(root, "proc", "self"), { recursive: true });
  assert.deepEqual(await readProcessMemory(50, { fsRoot: root, serverPid: 31 }),
    { server: 1024000, runner: 204800, collector: 307200, sync: 409600, other: 5120 });
});
