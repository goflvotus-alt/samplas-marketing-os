import assert from "node:assert/strict";
import test from "node:test";
import { superviseRun } from "../scripts/new-collection-run-limits.mjs";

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
