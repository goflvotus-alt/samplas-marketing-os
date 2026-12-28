import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { applyNewCollectionFilter } from "../scripts/new-collection-meta-write.mjs";
import { appendVerifiedNumbers, approvalSha256, filterParts, kstDate, productSetId, sha256, targetSha256 } from "../scripts/new-collection-sync.mjs";

const original = JSON.stringify({ and: [{ retailer_product_group_id: { is_any: ["11", "12"] } }, { not: { or: [{ brand: { i_contains: "X" } }] } }] });
const now = () => new Date("2026-12-09T01:00:00Z");
const runDate = kstDate(now());
const SRC = "a".repeat(64), APPROVED = "b".repeat(64);
const current = ["o11", "o12"].map(id => id.replace("o", "9"));
const added = ["9201", "9202"];

// Fake Meta: the set selects the current members, plus the added options once the new filter is live.
function harness({ onPost, membersAfter, master = { complete: true, fetchedAt: "2026-12-08T19:20:00Z" } } = {}) {
  const state = { filter: original, posts: [], backups: [] };
  const meta = {
    async readSet() {
      const applied = state.filter !== original;
      return { filter: state.filter, ids: new Set(applied ? (membersAfter ?? [...current, ...added]) : current) };
    },
    async postFilter(filter) {
      state.posts.push(filter);
      if (onPost) return onPost(filter, state);
      state.filter = filter;
      return { success: true };
    }
  };
  const deps = { meta, productMaster: async () => master, saveBackup: async record => { state.backups.push({ record, posts: state.posts.length }); return "backup.json"; },
    now, wait: async () => {}, verifyAttempts: 2, verifyDelayMs: 0 };
  return { state, deps };
}

function request(overrides = {}) {
  const filter = appendVerifiedNumbers(original, ["201"]);
  const expected = [...current, ...added];
  const body = { productSetId, mode: "initial", runDate, currentFilterSha256: sha256(original), filter, filterSha256: sha256(filter),
    approvedSha256: APPROVED, sourcesSha256: SRC, expected, ...overrides };
  body.approval ??= approvalSha256({ mode: body.mode, runDate: body.runDate, currentFilter: original, filter: body.filter, expected: body.expected, approvedSha256: body.approvedSha256, sourcesSha256: body.sourcesSha256 });
  return body;
}

test("normal: backup before the one POST, filter and every member verified", async () => {
  const { state, deps } = harness();
  const result = await applyNewCollectionFilter(request(), deps);
  assert.equal(result.status, "VERIFIED");
  assert.deepEqual([result.removed, result.missing, result.unexpected, result.members], [0, 0, 0, 4]);
  assert.equal(state.posts.length, 1);
  assert.equal(state.backups[0].posts, 0, "backup written before the write");
  assert.equal(state.backups[0].record.filter, original);
  assert.deepEqual(state.backups[0].record.members, [...current].sort());
});

test("refusals before any write: set ID, filter SHA, live SHA, approval, shape, members, stale ECOUNT, stale date", async () => {
  const cases = [
    [request({ productSetId: "1729035771952716" }), "INVALID_REQUEST"],
    [request({ filterSha256: "c".repeat(64) }), "FILTER_SHA_MISMATCH"],
    [request({ currentFilterSha256: "d".repeat(64) }), "FILTER_CHANGED"],
    [request({ approval: "e".repeat(64) }), "APPROVAL_MISMATCH"],
    [request({ approvedSha256: "f".repeat(64), approval: request().approval }), "APPROVAL_MISMATCH"],
    [request({ expected: [current[0], ...added] }), "WOULD_REMOVE_MEMBERS"],
    [request({ runDate: "2026-12-08" }), "STALE_APPROVAL"]
  ];
  const other = JSON.stringify({ or: [JSON.parse(original), { and: [{ retailer_product_group_id: { is_any: ["201"] } }] }] });
  cases.push([request({ filter: other, filterSha256: sha256(other) }), "FILTER_SHAPE"]);
  for (const [body, status] of cases) {
    const { state, deps } = harness();
    const result = await applyNewCollectionFilter(body, deps);
    assert.equal(result.status, status, status);
    assert.equal(result.ok, false);
    assert.equal(state.posts.length + state.backups.length, 0, status + ": nothing written");
  }
  for (const master of [{ complete: true, fetchedAt: "2026-12-06T02:27:20Z" }, { complete: false, fetchedAt: "2026-12-08T19:20:00Z" }, null]) {
    const { state, deps } = harness({ master });
    assert.equal((await applyNewCollectionFilter(request(), deps)).status, "ECOUNT_STALE");
    assert.equal(state.posts.length, 0);
  }
});

test("duplicate: a concurrent request is BUSY and a repeat after success sees FILTER_CHANGED", async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const { deps } = harness({ onPost: async (filter, state) => { await gate; state.filter = filter; return { success: true }; } });
  const first = applyNewCollectionFilter(request(), deps);
  await new Promise(r => setImmediate(r));
  assert.equal((await applyNewCollectionFilter(request(), deps)).status, "BUSY");
  release();
  assert.equal((await first).status, "VERIFIED");
  assert.equal((await applyNewCollectionFilter(request(), deps)).status, "FILTER_CHANGED");
});

test("Meta write failure with nothing changed: WRITE_FAILED, no restore POST", async () => {
  const { state, deps } = harness({ onPost: async () => { throw new Error("HTTP 500"); } });
  const result = await applyNewCollectionFilter(request(), deps);
  assert.equal(result.status, "WRITE_FAILED");
  assert.equal(state.posts.length, 1);
});

test("verification failure (a member lost) restores the backed-up filter: ROLLED_BACK, never success", async () => {
  const { state, deps } = harness({ membersAfter: [current[0], ...added] });
  const result = await applyNewCollectionFilter(request(), deps);
  assert.equal(result.status, "ROLLED_BACK");
  assert.equal(result.detail.comparison.removed, 1);
  assert.deepEqual(state.posts, [request().filter, original]);
  assert.equal(state.filter, original);
});

test("unexpected product after the write is also rolled back; a failed restore is ROLLBACK_FAILED", async () => {
  const { deps } = harness({ membersAfter: [...current, ...added, "9999"] });
  assert.equal((await applyNewCollectionFilter(request(), deps)).status, "ROLLED_BACK");
  const broken = harness({ membersAfter: [current[0]], onPost: async (filter, state) => { if (state.posts.length > 1) throw new Error("HTTP 500"); state.filter = filter; return { success: true }; } });
  const result = await applyNewCollectionFilter(request(), broken.deps);
  assert.equal(result.status, "ROLLBACK_FAILED");
  assert.equal(result.ok, false);
});

test("manual rollback: only back to the original branch and exactly the backed-up members", async () => {
  const applied = appendVerifiedNumbers(original, ["201"]);
  const { state, deps } = harness();
  state.filter = applied;
  const body = { productSetId, mode: "rollback", runDate, currentFilterSha256: sha256(applied), filter: original, filterSha256: sha256(original), expected: current };
  body.approval = approvalSha256({ mode: "rollback", runDate, currentFilter: applied, filter: original, expected: current });
  const result = await applyNewCollectionFilter(body, deps);
  assert.equal(result.status, "VERIFIED");
  assert.equal(state.filter, original);
  assert.deepEqual(JSON.parse(original), filterParts(applied).original);
  const other = { ...body, filter: applied, filterSha256: sha256(applied) };
  assert.equal((await applyNewCollectionFilter(other, deps)).status, "FILTER_CHANGED");
});

test("Render route: internal Basic POST only, off switch, no proxy mode; Meta POST goes to the one set", async () => {
  const source = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  const start = source.indexOf('if (url.pathname === "/api/meta/new-collection/filter") {');
  const route = source.slice(start, source.indexOf('if (url.pathname === "/api/meta/permissions-check") {', start));
  assert.match(route, /req\.method !== "POST" \|\| !env\.CAFE24_PROXY_BASIC_AUTH \|\| !isAuthorizedInternalRequest\(req\)\) return json\(res, \{ ok: false, error: "forbidden" \}, 403\)/);
  assert.match(route, /env\.NEW_COLLECTION_META_WRITES !== "on"/);
  const at = text => route.indexOf(text);
  assert.ok(at('"forbidden"') < at("env.NEW_COLLECTION_META_WRITES") && at("env.NEW_COLLECTION_META_WRITES") < at("metaGraphProxyMode()") && at("metaGraphProxyMode()") < at("applyNewCollectionFilter("));
  const post = source.slice(source.indexOf("async function graphPostNewCollectionFilter"), source.indexOf("function newCollectionWriteDeps"));
  assert.match(post, /graph\.facebook\.com\/\$\{graphVersion\}\/648461198260362`/);
  assert.match(post, /body: new URLSearchParams\(\{ filter \}\)/);
  assert.equal((source.match(/graphPostNewCollectionFilter/g) || []).length, 2, "defined once, used only by the route deps");
});

test("live server with the switch unset: no auth 403, GET 403, authorized POST 409 off, nothing written", async t => {
  const { spawn } = await import("node:child_process");
  const { createServer } = await import("node:net");
  const { mkdtemp, mkdir, rm, readdir, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const dir = await mkdtemp(join(tmpdir(), "newcoll-route-"));
  // Existing (empty) registry files in WORK_DIR, so the bootstrap does not need the repo's untracked work/ seeds.
  for (const name of ["product-registry.json", "product-registry-review-queue.json"]) await writeFile(join(dir, name), JSON.stringify({ entries: [], items: [] }));
  const port = await new Promise(resolve => { const s = createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const env = { ...process.env, ECOUNT_AUTO_SYNC: "off", WORK_DIR: dir, HOST: "127.0.0.1", PORT: String(port), CAFE24_PROXY_BASIC_AUTH: "test:only",
    META_ACCESS_TOKEN: "", INSTAGRAM_ACCESS_TOKEN: "", META_GRAPH_PROXY: "", NEW_COLLECTION_META_WRITES: "" };
  const child = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], { cwd: fileURLToPath(new URL("..", import.meta.url)), env, stdio: ["ignore", "pipe", "pipe"] });
  t.after(async () => { child.kill(); await rm(dir, { recursive: true, force: true }); });
  let stderr = "";
  child.stderr.on("data", c => { stderr = (stderr + c).slice(-400); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("server timeout")), 15000);
    child.stdout.on("data", c => { if (String(c).includes("running at")) { clearTimeout(timer); resolve(); } });
    child.once("exit", code => { clearTimeout(timer); reject(Error(`server exit ${code}: ${stderr.replace(/\s+/g, " ").slice(-300)}`)); });
  });
  const url = `http://127.0.0.1:${port}/api/meta/new-collection/filter`;
  const basic = { authorization: "Basic " + Buffer.from("test:only").toString("base64"), "content-type": "application/json" };
  const body = JSON.stringify(request());
  assert.equal((await fetch(url, { method: "POST", body })).status, 403);
  assert.equal((await fetch(url, { method: "POST", headers: { ...basic, authorization: "Basic " + Buffer.from("x:y").toString("base64") }, body })).status, 403);
  assert.equal((await fetch(url, { headers: basic })).status, 403);
  const off = await fetch(url, { method: "POST", headers: basic, body });
  assert.equal(off.status, 409);
  assert.match((await off.json()).error, /NEW_COLLECTION_META_WRITES is off/);
  const statusUrl = new URL("status", url);
  assert.equal((await fetch(statusUrl)).status, 403);
  assert.equal((await fetch(statusUrl, { method: "POST", headers: basic })).status, 403);
  const status = await fetch(statusUrl, { headers: basic });
  assert.equal(status.status, 200);
  assert.equal(status.headers.get("Cache-Control"), "no-store");
  assert.equal((await status.json()).mode, "off");
  const proofUrl = new URL("source-proof", url);
  assert.equal((await fetch(proofUrl)).status, 403);
  assert.equal((await fetch(proofUrl, { method: "POST", headers: basic })).status, 403);
  assert.equal((await fetch(proofUrl, { headers: basic })).status, 409);
  const { bindEcountInventoryUpload, ECOUNT_DIAGNOSTIC, ECOUNT_LATEST } = await import("../scripts/new-collection-ecount-source.mjs");
  const { buildIntelligenceBrandRegistry } = await import("../scripts/intelligence-brand-registry.mjs");
  const fitted = new Date(Date.now() - 20).toISOString();
  const rows = [{ productCode: "A", productName: "Model" }];
  const files = [{ relativePath: ECOUNT_LATEST, jsonText: JSON.stringify(rows) },
    { relativePath: ECOUNT_DIAGNOSTIC, jsonText: JSON.stringify({
      finishedAt: fitted, productPagination: { fetchedAt: fitted, complete: true, totalProducts: 1 }, counts: { latestCount: 1 }
    }) }];
  bindEcountInventoryUpload(files);
  await mkdir(join(dir, "ecount-inventory"), { recursive: true });
  await mkdir(join(dir, "intelligence"), { recursive: true });
  for (const file of files) await writeFile(join(dir, file.relativePath), file.jsonText);
  await writeFile(join(dir, "ecount-inventory/product-master.json"), JSON.stringify({
    schemaVersion: 1, fetchedAt: fitted, complete: true, totalProducts: 1, products: rows
  }));
  const masterBrands = [{ brand_code: "B0000001", brand_name: "Approved" }];
  const derived = buildIntelligenceBrandRegistry(masterBrands);
  await writeFile(join(dir, "brand-master.json"), JSON.stringify({ brands: masterBrands }));
  await writeFile(join(dir, "intelligence/brand-master-list.json"), JSON.stringify(derived.brands));
  await writeFile(join(dir, "intelligence/brand-aliases.json"), JSON.stringify(derived.aliases));
  const fresh = await fetch(proofUrl, { headers: basic });
  assert.equal(fresh.status, 200);
  const { ecount, hashes, brandHashes } = await fresh.json();
  assert.equal(ecount.total, 1);
  proofUrl.searchParams.set("proof", JSON.stringify({ hashes, brandHashes }));
  assert.deepEqual(await (await fetch(proofUrl, { headers: basic })).json(), { ok: true });
  await writeFile(join(dir, ECOUNT_LATEST), "[]");
  assert.equal((await fetch(proofUrl, { headers: basic })).status, 409);
  assert.equal((await readdir(dir)).includes("new-collection-backups"), false);
});


test("approved product exclusion is bound to the actual group and exact live options", async () => {
  const filter = appendVerifiedNumbers(original, [], ["11"]);
  const body = request({ mode: "daily", filter, filterSha256: sha256(filter), expected: [current[1]],
    excludedProducts: ["11"], excludedOptions: [current[0]] });
  body.approval = approvalSha256({ ...body, currentFilter: original });
  for (const reject of [true, false]) {
    const { state, deps } = harness({ membersAfter: [current[1]] });
    const read = deps.meta.readSet;
    deps.meta.readSet = async () => ({ ...await read(), groups: new Map([[current[0], reject ? "13" : "11"], [current[1], "12"]]) });
    const result = await applyNewCollectionFilter(body, deps);
    assert.equal(result.status, reject ? "EXCLUSIONS_CHANGED" : "VERIFIED");
    assert.equal(state.posts.length, reject ? 0 : 1);
    if (!reject) assert.deepEqual([result.approvedRemoved, result.removed], [1, 0]);
  }
});

test("rolls back an expiry only to the matching persisted prior filter and members", async () => {
  const prior = appendVerifiedNumbers(original, ["201"]);
  const applied = appendVerifiedNumbers(prior, [], ["11"]);
  const wanted = [...current, ...added];
  const state = { filter: applied, posts: [] };
  const deps = {
    now,
    meta: {
      readSet: async () => ({ filter: state.filter, ids: new Set(state.filter === prior ? wanted : wanted.slice(1)) }),
      postFilter: async filter => { state.posts.push(filter); state.filter = filter; return { success: true }; }
    },
    findBackup: async () => null,
    saveBackup: async () => "backup.json",
    verifyAttempts: 1
  };
  const body = { productSetId, mode: "rollback", runDate, currentFilterSha256: sha256(applied), filter: prior,
    filterSha256: sha256(prior), expected: wanted };
  body.approval = approvalSha256({ ...body, currentFilter: applied });
  assert.equal((await applyNewCollectionFilter(body, deps)).status, "FILTER_SHAPE");
  deps.findBackup = async () => ({ productSetId, filter: prior, members: wanted });
  assert.equal((await applyNewCollectionFilter(body, deps)).status, "VERIFIED");
  assert.deepEqual(state.posts, [prior]);
});

test("retains an expired listed product with zero options as a filter exclusion and refuses arbitrary IDs", async () => {
  for (const wanted of ["11", "999"]) {
    const live = new Set([current[1]]);
    const filter = appendVerifiedNumbers(original, [], [wanted]);
    const body = request({ mode: "daily", filter, filterSha256: sha256(filter), expected: [...live],
      excludedProducts: [wanted], excludedOptions: [] });
    body.approval = approvalSha256({ ...body, currentFilter: original });
    const { state, deps } = harness();
    deps.meta.readSet = async () => ({ filter: state.filter, ids: live, groups: new Map([[current[1], "12"]]) });
    const result = await applyNewCollectionFilter(body, deps);
    assert.equal(result.status, wanted === "11" ? "VERIFIED" : "EXCLUSIONS_CHANGED");
    assert.equal(state.posts.length, wanted === "11" ? 1 : 0);
  }
});

test("a verified daily expiry may remove the last live option", async () => {
  const filter = appendVerifiedNumbers(original, [], ["11"]);
  const body = request({ mode: "daily", filter, filterSha256: sha256(filter), expected: [],
    excludedProducts: ["11"], excludedOptions: [current[0]] });
  body.approval = approvalSha256({ ...body, currentFilter: original });
  const { state, deps } = harness();
  deps.meta.readSet = async () => state.filter === original
    ? { filter: original, ids: new Set([current[0]]), groups: new Map([[current[0], "11"]]) }
    : { filter: state.filter, ids: new Set(), groups: new Map() };
  assert.equal((await applyNewCollectionFilter(body, deps)).status, "VERIFIED");
});

test("a changed ECOUNT generation immediately before the write produces no Meta POST", async () => {
  const { state, deps } = harness();
  const hashes = [SRC, APPROVED, SRC];
  deps.verifyEcountSource = async actual => {
    assert.deepEqual(actual, hashes);
    assert.equal(state.backups.length, 1);
    throw new Error("source switched after planning");
  };
  const response = await applyNewCollectionFilter(request({ mode: "daily", ecountSourceHashes: hashes, brandSourceHashes: [APPROVED, APPROVED, APPROVED] }), deps);
  assert.equal(response.status, "ECOUNT_STALE");
  assert.equal(state.posts.length, 0);
});

test("production writer requires current source proofs from Mac and server, while rollback remains exempt", async () => {
  const { state, deps } = harness();
  deps.verifyEcountSource = async (ecount, brands) => {
    assert.deepEqual(ecount, [SRC, SRC, SRC]);
    assert.deepEqual(brands, [APPROVED, APPROVED, APPROVED]);
  };
  const daily = request({ mode: "daily" });
  assert.equal((await applyNewCollectionFilter(daily, deps)).status, "ECOUNT_STALE");
  assert.equal(state.posts.length, 0);
  const result = await applyNewCollectionFilter({ ...daily, ecountSourceHashes: [SRC, SRC, SRC],
    brandSourceHashes: [APPROVED, APPROVED, APPROVED] }, deps);
  assert.equal(result.status, "VERIFIED");
  assert.equal(state.posts.length, 1);
});

// STEP 10-B server pin. The expected target is computed here from first principles, not from the gate's code path.
const daily = overrides => request({ mode: "daily", approvedSha256: undefined, ...overrides });
const pinFor = body => targetSha256({ runDate: body.runDate, currentFilter: original, current, candidates: ["201"],
  additionOptions: body.expected.filter(id => !current.includes(id)), excludedProducts: [], excludedOptions: [], expected: body.expected });

test("server pin: only the exactly recomputed daily target is written", async () => {
  const body = daily();
  const { state, deps } = harness();
  const result = await applyNewCollectionFilter(body, { ...deps, targetPin: pinFor(body) });
  assert.equal(result.status, "VERIFIED");
  assert.equal(state.posts.length, 1);
});

test("server pin: wrong, empty or malformed pins refuse before any backup or POST", async () => {
  const body = daily();
  for (const targetPin of ["0".repeat(64), "", "XYZ", pinFor(body).toUpperCase(), " " + pinFor(body).slice(1)]) {
    const { state, deps } = harness();
    assert.equal((await applyNewCollectionFilter(body, { ...deps, targetPin })).status, "TARGET_MISMATCH", JSON.stringify(targetPin));
    assert.deepEqual([state.posts.length, state.backups.length], [0, 0]);
  }
});

test("server pin: same count with one different addition option is refused even with a self-consistent approval", async () => {
  const approved = daily();
  const drifted = daily({ expected: [...current, "9201", "9203"] }); // approval recomputed for the drifted body
  const { state, deps } = harness({ membersAfter: drifted.expected });
  assert.equal(drifted.expected.length, approved.expected.length);
  assert.equal((await applyNewCollectionFilter(drifted, { ...deps, targetPin: pinFor(approved) })).status, "TARGET_MISMATCH");
  assert.deepEqual([state.posts.length, state.backups.length], [0, 0]);
});

test("server pin: a client-supplied target field is ignored", async () => {
  const approved = daily();
  const drifted = daily({ expected: [...current, "9201", "9203"] });
  drifted.targetSha256 = pinFor(approved);
  drifted.target = pinFor(approved);
  const { state, deps } = harness({ membersAfter: drifted.expected });
  assert.equal((await applyNewCollectionFilter(drifted, { ...deps, targetPin: pinFor(approved) })).status, "TARGET_MISMATCH");
  assert.equal(state.posts.length, 0);
  const unpinned = harness({ membersAfter: drifted.expected });
  assert.equal((await applyNewCollectionFilter(drifted, unpinned.deps)).status, "VERIFIED", "no server pin: field has no effect");
});

test("no server pin: daily and initial writes are unchanged", async () => {
  for (const body of [daily(), request()]) {
    const { state, deps } = harness();
    assert.equal((await applyNewCollectionFilter(body, deps)).status, "VERIFIED", body.mode);
    assert.equal(state.posts.length, 1);
  }
});

test("server pin: rollback stays exempt; initial is refused even when the recomputed value matches", async () => {
  const applied = appendVerifiedNumbers(original, ["201"]);
  const { state, deps } = harness();
  state.filter = applied;
  const back = { productSetId, mode: "rollback", runDate, currentFilterSha256: sha256(applied), filter: original, filterSha256: sha256(original), expected: current };
  back.approval = approvalSha256({ mode: "rollback", runDate, currentFilter: applied, filter: original, expected: current });
  assert.equal((await applyNewCollectionFilter(back, { ...deps, targetPin: "0".repeat(64) })).status, "VERIFIED");
  const initial = request();
  const second = harness();
  assert.equal((await applyNewCollectionFilter(initial, { ...second.deps, targetPin: pinFor(initial) })).status, "TARGET_MISMATCH");
  assert.deepEqual([second.state.posts.length, second.state.backups.length], [0, 0]);
});

// MEMORY_LIMIT STEP 02: the server keeps the outcome of every request that reached the backup, independent of the caller.
const withResults = harnessResult => {
  const results = [];
  harnessResult.deps.saveResult = async (backup, result) => { results.push({ backup, result, posts: harnessResult.state.posts.length }); };
  return results;
};

test("server result: one record per backed-up request, written after the outcome is known", async () => {
  const ok = harness();
  const okResults = withResults(ok);
  assert.equal((await applyNewCollectionFilter(request(), ok.deps)).status, "VERIFIED");
  assert.equal(okResults.length, 1);
  assert.deepEqual({ ...okResults[0].result, at: undefined }, { at: undefined, productSetId, mode: "initial", runDate, approval: request().approval,
    sha256: sha256(original), proposedSha256: request().filterSha256, posted: true, status: "VERIFIED", members: 4, removed: 0, missing: 0, unexpected: 0 });
  assert.equal(okResults[0].backup, "backup.json");
  assert.equal(okResults[0].posts, 1, "recorded after the one POST and its verification");

  const rolled = harness({ membersAfter: [current[0], ...added] });
  const rolledResults = withResults(rolled);
  assert.equal((await applyNewCollectionFilter(request(), rolled.deps)).status, "ROLLED_BACK");
  assert.deepEqual([rolledResults[0].result.status, rolledResults[0].result.posted, rolledResults[0].result.removed], ["ROLLED_BACK", true, 1]);

  const broken = harness({ membersAfter: [current[0]], onPost: async (filter, state) => { if (state.posts.length > 1) throw new Error("HTTP 500"); state.filter = filter; return { success: true }; } });
  const brokenResults = withResults(broken);
  assert.equal((await applyNewCollectionFilter(request(), broken.deps)).status, "ROLLBACK_FAILED");
  assert.equal(brokenResults[0].result.status, "ROLLBACK_FAILED");

  const failed = harness({ onPost: async () => { throw new Error("HTTP 500"); } });
  const failedResults = withResults(failed);
  assert.equal((await applyNewCollectionFilter(request(), failed.deps)).status, "WRITE_FAILED");
  assert.deepEqual([failedResults[0].result.status, failedResults[0].result.posted], ["WRITE_FAILED", true], "a sent POST is never reported as not posted");
});

test("server result: a refusal after the backup is recorded as not posted; refusals before the backup record nothing", async () => {
  const stale = harness();
  const staleResults = withResults(stale);
  stale.deps.verifyEcountSource = async () => { throw new Error("source switched"); };
  const hashes = [SRC, APPROVED, SRC];
  assert.equal((await applyNewCollectionFilter(request({ mode: "daily", ecountSourceHashes: hashes, brandSourceHashes: [APPROVED, APPROVED, APPROVED] }), stale.deps)).status, "ECOUNT_STALE");
  assert.deepEqual([staleResults.length, staleResults[0].result.posted, stale.state.posts.length], [1, false, 0]);

  const early = harness();
  const earlyResults = withResults(early);
  assert.equal((await applyNewCollectionFilter(request({ currentFilterSha256: "c".repeat(64) }), early.deps)).status, "FILTER_CHANGED");
  assert.equal(earlyResults.length, 0);
});

test("server result: a failed result save never changes the write, its verification or the response", async () => {
  const { state, deps } = harness();
  deps.saveResult = async () => { throw new Error("disk full"); };
  const result = await applyNewCollectionFilter(request(), deps);
  assert.equal(result.status, "VERIFIED");
  assert.equal(state.posts.length, 1);
});
