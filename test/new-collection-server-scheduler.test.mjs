import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { buildIntelligenceBrandRegistry } from "../scripts/intelligence-brand-registry.mjs";
import { PRODUCT_MASTER_FILE } from "../scripts/ecount-product-master.mjs";
import { createNewCollectionServerScheduler, newCollectionServerMode } from "../scripts/new-collection-server-scheduler.mjs";
import { productSetId, sha256 } from "../scripts/new-collection-sync.mjs";
import { assertNewCollectionEcountUnchanged, bindEcountInventoryUpload, ECOUNT_DIAGNOSTIC, ECOUNT_LATEST,
  readNewCollectionEcountSource, readNewCollectionBrands, assertNewCollectionSourcesUnchanged } from "../scripts/new-collection-ecount-source.mjs";
import { minimumFreeBytes, previewSnapshotRetention } from "../scripts/new-collection-storage.mjs";

const canonical = [{ brand_code: "B0000001", brand_name: "Original brand", active: true, name_aliases: ["Alpha"] }];
const registry = buildIntelligenceBrandRegistry(canonical);
const due = "2026-12-16T02:35:00.000Z";
const master = {
  fetchedAt: "2026-12-16T02:29:00.000Z", complete: true, schemaVersion: 1,
  totalProducts: 1, products: [{ productCode: "263", productName: "fixture" }]
};
const preview = { status: "READY", previewOk: true, ecountProduction: { fresh: true },
  additions: [{ optionIds: ["secret-option"] }], excludedProducts: ["private-product"],
  excludedOptions: [], removed: 0, missing: [], unexpected: [] };

async function fixture(t) {
  const workDir = await mkdtemp(join(tmpdir(), "new-collection-server-"));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const rootDir = join(workDir, "new-collection");
  const proofDir = join(rootDir, "backups");
  const configFile = join(rootDir, "config.json");
  const marker = join(proofDir, productSetId + ".initial-verified");
  const config = { rootDir, inputSha256: {}, renderBrandSha256: {} };
  const put = async (file, value) => {
    await mkdir(dirname(file), { recursive: true });
    const bytes = typeof value === "string" ? value : JSON.stringify(value);
    await writeFile(file, bytes);
    return sha256(bytes);
  };
  for (const key of ["discountWorkbook", "approvedCarnetFile", "reviewedBrandsFile", "brandListFile", "brandAliasesFile", "approvedInitialFile"]) {
    config[key] = join(rootDir, "inputs", key);
    config.inputSha256[key] = await put(config[key], key === "approvedInitialFile" ? ["1"] : []);
  }
  for (const [key, filename] of [["brandListFile", "brand-master-list.json"], ["brandAliasesFile", "brand-aliases.json"]]) {
    config.renderBrandSha256[key] = await put(join(workDir, "intelligence", filename), key === "brandListFile" ? registry.brands : registry.aliases);
  }
  await put(join(workDir, "brand-master.json"), { brands: canonical });
  const record = { productSetId, filter: "original", sha256: sha256("original"), proposedSha256: sha256("new"), approval: sha256("approved") };
  const localBackup = join(proofDir, "123-" + record.sha256 + ".json");
  config.renderInitialBackup = "124-" + record.sha256.slice(0, 16) + ".json";
  config.initialBackupSha256 = await put(localBackup, { ...record, baseline: ["2", "1"] });
  config.initialMarkerSha256 = await put(marker, localBackup);
  config.renderInitialBackupSha256 = await put(join(workDir, "new-collection-backups", config.renderInitialBackup),
    { ...record, mode: "initial", members: ["1", "2"] });
  await put(configFile, config);
  const saveMaster = async (data, { generation = data.fetchedAt, rows = data.products,
    finishedAt = new Date(Date.parse(generation) + 1000).toISOString() } = {}) => {
    const files = [
      { relativePath: ECOUNT_LATEST, jsonText: JSON.stringify(rows) },
      { relativePath: ECOUNT_DIAGNOSTIC, jsonText: JSON.stringify({ finishedAt,
        productPagination: { complete: true, fetchedAt: generation, totalProducts: data.totalProducts },
        counts: { latestCount: data.totalProducts } }) }
    ];
    bindEcountInventoryUpload(files);
    for (const file of files) await put(join(workDir, file.relativePath), file.jsonText);
    await put(join(workDir, PRODUCT_MASTER_FILE), data);
  };
  return { workDir, rootDir, proofDir, marker, config, saveMaster, put };
}

test("default OFF; Render disk, authenticated service and explicit apply gates are mandatory", async t => {
  const env = { RENDER: "true", CAFE24_PROXY_BASIC_AUTH: "test:secret", NEW_COLLECTION_META_WRITES: "on" };
  const disk = "/var/data/samplas/work";
  assert.equal(newCollectionServerMode(env, disk), "off");
  env.NEW_COLLECTION_SERVER_SCHEDULER = "apply";
  assert.equal(newCollectionServerMode(env, disk), "off");
  env.NEW_COLLECTION_AUTOSYNC = "on";
  assert.equal(newCollectionServerMode(env, disk), "apply");
  assert.equal(newCollectionServerMode(env, "/tmp/work"), "off");
  assert.equal(newCollectionServerMode({ ...env, RENDER: "" }, disk), "off");
  assert.equal(newCollectionServerMode({ ...env, CAFE24_PROXY_BASIC_AUTH: "" }, disk), "off");
  assert.equal(newCollectionServerMode({ ...env, NEW_COLLECTION_SERVER_SCHEDULER: "preview", NEW_COLLECTION_META_WRITES: "off" }, disk), "preview");
  const f = await fixture(t);
  const off = createNewCollectionServerScheduler({ workDir: f.workDir, mode: "off", now: () => new Date(due),
    run: async () => assert.fail("OFF invoked child") });
  await off.tick();
  assert.equal((await off.status()).status, "OFF");
});

test("waits until 11:35 KST and retries stale/partial ECOUNT; restart skips a completed scheduled preview", async t => {
  const f = await fixture(t);
  let at = "2026-12-16T02:34:59Z";
  const actions = [];
  const options = { workDir: f.workDir, mode: "preview", readMemory: null, now: () => new Date(at),
    run: async (_file, action) => { actions.push(action); return preview; } };
  const scheduler = createNewCollectionServerScheduler(options);
  await scheduler.tick();
  assert.equal((await scheduler.status()).status, "NOT_RUN");
  at = due;
  await f.saveMaster({ ...master, fetchedAt: "2026-12-15T02:00:00Z" });
  await scheduler.tick();
  assert.equal((await scheduler.status()).status, "WAITING_ECOUNT");
  await f.saveMaster({ ...master, complete: false });
  await scheduler.tick();
  assert.deepEqual(actions, []);
  assert.equal((await scheduler.status()).sourceComplete, false);
  await f.saveMaster(master);
  await scheduler.tick();
  await createNewCollectionServerScheduler(options).tick();
  assert.deepEqual(actions, ["--preview"]);
  const status = await scheduler.status();
  assert.equal(status.status, "READY");
  assert.equal(status.addedOptions, 1);
  assert.equal(status.excludedProducts, 1);
  assert.equal(status.sourceAt, master.fetchedAt);
  assert.equal(status.verified, true);
  assert.doesNotMatch(JSON.stringify(status), /secret-option|private-product|backup\.json|new-collection-server-/);
});

test("blocks changed or missing approved inputs, invalid Render brand source and missing initial proof", async t => {
  const f = await fixture(t);
  await f.saveMaster(master);
  const scheduler = createNewCollectionServerScheduler({ workDir: f.workDir, mode: "apply", readMemory: null, now: () => new Date(due),
    run: async () => assert.fail("blocked scheduler invoked child") });
  const keys = ["approvedInitialFile", "discountWorkbook"];
  for (const key of keys) {
    const bytes = await readFile(f.config[key]);
    await rm(f.config[key]);
    await scheduler.tick();
    assert.equal((await scheduler.status()).status, "BLOCKED_INPUTS");
    await f.put(f.config[key], "[99]");
    await scheduler.tick();
    assert.equal((await scheduler.status()).status, "BLOCKED_INPUTS");
    await writeFile(f.config[key], bytes);
  }
  const brands = join(f.workDir, "intelligence", "brand-master-list.json");
  const bytes = await readFile(brands);
  await f.put(brands, []);
  await scheduler.tick();
  assert.equal((await scheduler.status()).status, "BLOCKED_INPUTS");
  await writeFile(brands, bytes);
  await rm(f.marker);
  await scheduler.tick();
  assert.equal((await scheduler.status()).status, "BLOCKED_INPUTS");
});

test("shares persistent locks across scheduler instances and preserves the failed apply lock", async t => {
  const f = await fixture(t);
  await f.saveMaster(master);
  const markerBefore = await readFile(f.marker);
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const options = { workDir: f.workDir, mode: "apply", readMemory: null, now: () => new Date(due),
    run: async (_file, action) => {
      enter();
      assert.equal(action, "--apply");
      await held;
      await mkdir(join(f.proofDir, productSetId + ".lock"));
      return { status: "VERIFY_FAILED", error: "private token" };
    } };
  const scheduler = createNewCollectionServerScheduler(options);
  const running = scheduler.tick();
  await entered;
  try {
    const second = createNewCollectionServerScheduler({ ...options, run: () => assert.fail("second child launched") });
    assert.equal((await second.status()).schedulerLock, true);
    await second.tick();
  } finally {
    release();
  }
  await running;
  const status = await scheduler.status();
  assert.equal(status.status, "VERIFY_FAILED");
  assert.equal(status.failedLock, true);
  assert.equal(status.schedulerLock, false);
  assert.doesNotMatch(JSON.stringify(status), /private token/);
  assert.deepEqual(await readFile(f.marker), markerBefore);
});

test("ambiguous restart and manual daily lock block a new scheduled child", async t => {
  const f = await fixture(t);
  await f.saveMaster(master);
  const options = { workDir: f.workDir, mode: "apply", readMemory: null, now: () => new Date(due), run: () => assert.fail("unsafe restart") };
  const scheduler = createNewCollectionServerScheduler(options);
  const dailyLock = join(f.rootDir, ".daily.lock");
  await mkdir(dailyLock);
  await scheduler.tick();
  assert.equal((await scheduler.status()).status, "BLOCKED_LOCK");
  await rm(dailyLock, { recursive: true });
  await f.put(join(f.rootDir, "status.json"), { status: "RUNNING", date: "2026-12-15", mode: "apply" });
  await createNewCollectionServerScheduler(options).tick();
  assert.equal((await scheduler.status()).status, "NOT_RUN");
  assert.equal((await scheduler.status()).previousRunUnresolved, true);
});

test("scheduled NO_CHANGES persists; a later calendar day can run again", async t => {
  const f = await fixture(t);
  let at = due;
  let runs = 0;
  const scheduler = createNewCollectionServerScheduler({ workDir: f.workDir, mode: "apply", readMemory: null, now: () => new Date(at),
    run: async () => { runs++; return { status: "NO_CHANGES", additions: [], excludedProducts: [], excludedOptions: [],
      holds: [{ current: false, cause: "SEASON_NOT_ACTIVE" }, { current: false, cause: "BRAND_UNREVIEWED" }, { current: true, cause: "BRAND_UNREVIEWED" }] }; } });
  await f.saveMaster(master);
  await scheduler.tick();
  await scheduler.tick();
  assert.equal(runs, 1);
  const saved = await scheduler.status();
  assert.equal(saved.status, "NO_CHANGES");
  // Held new products stay visible on NO_CHANGES, counted once per cause; current members are not counted.
  assert.equal(saved.heldNew.SEASON_NOT_ACTIVE, 1);
  assert.equal(saved.heldNew.BRAND_UNREVIEWED, 1);
  assert.equal(saved.heldNew.META_OUT_OF_STOCK, 0);
  at = "2026-12-17T02:35:00.000Z";
  await f.saveMaster({ ...master, fetchedAt: "2026-12-17T02:29:00.000Z" });
  await scheduler.tick();
  assert.equal(runs, 2);
});

test("validates inventory generation, size, code set and byte stability before passing source to the runner", async t => {
  const f = await fixture(t);
  const now = new Date(due);
  let downstreamCalls = 0;
  const consume = async () => {
    const source = await readNewCollectionEcountSource(f.workDir, now);
    await assertNewCollectionEcountUnchanged(f.workDir, source.hashes);
    downstreamCalls++;
  };
  for (const invalid of [
    { generation: "2026-12-16T02:20:00.000Z" },
    { rows: [] },
    { rows: [{ productCode: "other" }] },
    { generation: "2026-12-16T02:30:00.000Z", rows: master.products }
  ]) {
    await f.saveMaster(master, invalid);
    await assert.rejects(consume, /ECOUNT source/);
  }
  await f.saveMaster(master);
  await f.put(join(f.workDir, ECOUNT_LATEST), [{ ...master.products[0], stockQuantity: 2 }]);
  await assert.rejects(consume, /ECOUNT source/, "an interrupted inventory-only replacement fails the byte binding");
  await f.saveMaster(master);
  const validated = await readNewCollectionEcountSource(f.workDir, now);
  await f.saveMaster({ ...master, fetchedAt: "2026-12-16T02:30:00.000Z" });
  await assert.rejects(assertNewCollectionEcountUnchanged(f.workDir, validated.hashes), /ECOUNT source/);
  assert.equal(downstreamCalls, 0);
  await consume();
  assert.equal(downstreamCalls, 1);
});

test("waits for coherent ECOUNT publication, then permits collection", async t => {
  const f = await fixture(t);
  let runs = 0;
  const scheduler = createNewCollectionServerScheduler({ workDir: f.workDir, mode: "preview", readMemory: null, now: () => new Date(due),
    run: async () => { runs++; return preview; } });
  await f.saveMaster(master, { generation: "2026-12-16T02:30:00.000Z" });
  await scheduler.tick();
  assert.equal((await scheduler.status()).status, "WAITING_ECOUNT");
  assert.equal(runs, 0);
  await f.saveMaster(master);
  await scheduler.tick();
  assert.equal(runs, 1);
});

test("retry is durable and limited to two attempts spaced five minutes apart after the original failure", async t => {
  const f = await fixture(t);
  await f.saveMaster(master);
  let clock = Date.parse(due);
  let runs = 0;
  const options = { workDir: f.workDir, mode: "preview", readMemory: null, now: () => new Date(clock), freeSpace: async () => minimumFreeBytes,
    run: async () => { runs++; return { status: "RETRY_READ" }; } };
  for (const n of [1, 2, 3]) {
    const scheduler = createNewCollectionServerScheduler(options);
    await scheduler.tick();
    assert.equal(runs, n);
    assert.equal((await scheduler.status()).status, n === 3 ? "FAILED" : "RETRY_READ");
    clock += 4 * 60_000;
    await scheduler.tick();
    assert.equal(runs, n);
    clock += 60_000;
  }
  await createNewCollectionServerScheduler(options).tick();
  assert.equal(runs, 3);
});

test("low or unmeasurable disk headroom blocks collection; yesterday's success is NOT_RUN", async t => {
  const f = await fixture(t);
  await f.saveMaster(master);
  await f.put(join(f.rootDir, "status.json"), { status: "VERIFIED", date: "2026-12-15", mode: "preview", verified: true });
  let space = minimumFreeBytes - 1;
  let runs = 0;
  const scheduler = createNewCollectionServerScheduler({ workDir: f.workDir, mode: "preview", readMemory: null, now: () => new Date(due),
    freeSpace: async () => { if (space === null) throw new Error("statfs"); return space; },
    run: async () => { runs++; return preview; } });
  const before = await scheduler.status();
  assert.equal(before.status, "NOT_RUN");
  assert.equal(before.lastRunDate, "2026-12-15");
  assert.equal(before.verified, false);
  for (const value of [space, null]) {
    space = value;
    await scheduler.tick();
    assert.equal((await scheduler.status()).status, "BLOCKED_STORAGE");
    assert.equal(runs, 0);
  }
  space = minimumFreeBytes;
  await scheduler.tick();
  assert.equal(runs, 1);
});

test("retention dry-run lists only old completed preview snapshots and protects evidence", async t => {
  const f = await fixture(t);
  const runs = join(f.rootDir, "runs");
  const old = "2026-10-01T01-00-00-000Z";
  for (const [name, result] of [[old, preview],
    ["2026-10-02T01-00-00-000Z", { status: "VERIFY_FAILED" }],
    ["2026-10-03T01-00-00-000Z", { status: "VERIFIED", backup: "saved" }],
    ["2026-12-01T01-00-00-000Z", preview]]) {
    await f.put(join(runs, name, "result.txt"), result);
    await f.put(join(runs, name, "snapshot", "ecount.json"), "[]");
  }
  assert.deepEqual(await previewSnapshotRetention(f.rootDir, new Date(due)),
    { blocked: false, candidates: [{ run: old, bytes: 2 }], eligibleBytes: 2 });
  assert.equal(await readFile(join(runs, old, "snapshot", "ecount.json"), "utf8"), "[]");
  await mkdir(join(f.rootDir, ".daily.lock"));
  assert.equal((await previewSnapshotRetention(f.rootDir, new Date(due))).blocked, true);
});

test("dynamic brands accept valid approved registry updates and block in-flight changes", async t => {
  const f = await fixture(t);
  await f.saveMaster(master);
  const ecount = await readNewCollectionEcountSource(f.workDir, new Date(due));
  const brands = await readNewCollectionBrands(f.workDir);
  const file = join(f.workDir, "intelligence", "brand-master-list.json");
  const updated = [...canonical, { brand_code: "B0000002", brand_name: "Newly approved", active: true }];
  const derived = buildIntelligenceBrandRegistry(updated);
  await f.put(file, derived.brands);
  await f.put(join(f.workDir, "intelligence", "brand-aliases.json"), derived.aliases);
  await f.put(join(f.workDir, "brand-master.json"), { brands: updated });
  await assert.rejects(assertNewCollectionSourcesUnchanged(f.workDir, ecount.hashes, brands.brandHashes), /Brand source changed/);
  let calls = 0;
  const scheduler = createNewCollectionServerScheduler({ workDir: f.workDir, mode: "preview", readMemory: null,
    now: () => new Date(due), run: async () => { calls++; return preview; } });
  await scheduler.tick();
  assert.equal(calls, 1);
  const alias = join(f.workDir, "intelligence", "brand-aliases.json");
  await f.put(alias, [{ alias: "Alpha", brandId: "MISSING", source: "approved" }]);
  await assert.rejects(readNewCollectionBrands(f.workDir), /approved canonical brands/);
});

test("reports resource refusal, preview interruption, and an unresolved write separately", async t => {
  for (const mode of ["preview", "apply"]) {
    const f = await fixture(t);
    await f.saveMaster(master);
    let used = 390 * 1024 * 1024;
    let calls = 0;
    let at = due;
    const scheduler = createNewCollectionServerScheduler({ workDir: f.workDir, mode, now: () => new Date(at),
      readMemory: async () => ({ used, limit: 512 * 1024 * 1024 }), run: async (_config, _action, receipt) => {
        calls++;
        if (mode === "apply") await f.put(receipt, { at });
        return { status: "FAILED", errorCode: "TIMEOUT" };
      } });
    await scheduler.tick();
    assert.equal((await scheduler.status()).status, "BLOCKED_MEMORY");
    assert.equal(calls, 0);
    used = 180 * 1024 * 1024;
    await scheduler.tick();
    const stopped = await scheduler.status();
    assert.equal(stopped.errorCode, "TIMEOUT");
    assert.equal(stopped.recovery, mode === "apply" ? "WRITE_UNKNOWN" : "PRE_WRITE");
    at = "2026-12-17T02:35:00.000Z";
    await f.saveMaster({ ...master, fetchedAt: "2026-12-17T02:30:00.000Z" });
    await scheduler.tick();
    assert.equal(calls, mode === "apply" ? 1 : 2);
    assert.equal((await scheduler.status()).previousRunUnresolved, mode === "apply");
  }
});

// MEMORY_LIMIT STEP 02: an apply run stopped after its POST is settled only from the server's own persisted result.
async function stoppedApply(t, { result, liveFilter = "new", writeRunnerBackup = true, extraResult, receipt = true, groupUnresolved = false,
  readLive, rawResults = [], onWait } = {}) {
  const f = await fixture(t);
  await f.saveMaster(master);
  let clock = Date.parse(due);
  const posts = [];
  const record = { productSetId, filter: "today-original", sha256: sha256("today-original"), proposedSha256: sha256("new"), approval: sha256("approved-today") };
  const options = { workDir: f.workDir, mode: "apply", readMemory: null, now: () => new Date(clock),
    wait: async ms => { clock += ms; await onWait?.(f); },
    readLiveFilter: readLive ?? (async () => liveFilter),
    run: async (_config, _action, receiptPath) => {
      await mkdir(join(f.rootDir, ".daily.lock"));
      await mkdir(join(f.proofDir, productSetId + ".lock"));
      if (writeRunnerBackup) {
        const backup = join(f.proofDir, "200-" + record.sha256 + ".json");
        await f.put(backup, { ...record, catalogId: "c", baseline: ["1"] });
        await f.put(backup + ".attempt", backup);
      }
      if (receipt) await f.put(receiptPath, { at: new Date(clock).toISOString(), mode: "daily" });
      posts.push("POST");
      const server = join(f.workDir, "new-collection-backups");
      if (result) await f.put(join(server, "201-" + record.sha256.slice(0, 16) + ".result.json"),
        { at: new Date(clock + 3000).toISOString(), productSetId, mode: "daily", runDate: "2026-12-16", ...record, posted: true, members: 2497, removed: 0, missing: 0, unexpected: 0, ...result });
      for (const [name, bytes] of rawResults) await f.put(join(server, name), bytes);
      if (extraResult) await f.put(join(server, "202-" + record.sha256.slice(0, 16) + ".result.json"),
        { at: new Date(clock + 4000).toISOString(), productSetId, runDate: "2026-12-16", ...record, posted: true, status: "VERIFIED" });
      return { status: "FAILED", errorCode: "MEMORY_LIMIT", groupUnresolved, memory: { limit: 536870912, phases: { write: { peakUsed: 470581250, rssAtPeak: { server: 200, sync: 100 }, peakRss: { server: 210, secret: 1 } } } } };
    } };
  const scheduler = createNewCollectionServerScheduler(options);
  await scheduler.tick();
  return { f, scheduler, options, posts, status: await scheduler.status(), setClock: value => { clock = Date.parse(value); } };
}

test("runner stopped right after its POST: server VERIFIED + live filter settles the day; no second write", async t => {
  const { f, scheduler, posts, status } = await stoppedApply(t, { result: { status: "VERIFIED", members: 2497 } });
  assert.equal(status.status, "VERIFIED");
  assert.equal(status.verified, true);
  assert.equal(status.recovery, null);
  assert.equal(status.resolution, "SERVER_RESULT");
  assert.equal(status.supervisorStop, "MEMORY_LIMIT");
  assert.deepEqual([status.removed, status.missing, status.unexpected], [0, 0, 0]);
  assert.deepEqual([status.failedLock, status.dailyLock, status.schedulerLock], [false, false, false]);
  assert.deepEqual(status.memory.phases.write, { peakUsed: 470581250, rssAtPeak: { server: 200, sync: 100 }, peakRss: { server: 210 } }, "fixed role names only");
  await scheduler.tick();
  assert.equal(posts.length, 1, "same-day terminal status: no rerun");
  const { readdir } = await import("node:fs/promises");
  assert.equal((await readdir(join(f.rootDir, "receipts"))).length, 1, "receipt kept as evidence");
  assert.equal((await readdir(f.proofDir)).filter(name => name.endsWith(".attempt")).length, 1, "runner backup and attempt kept");
});

test("missing server result, or no receipt: WRITE_UNKNOWN and both locks kept", async t => {
  for (const options of [{}, { receipt: false, result: { status: "VERIFIED" } }]) {
    const { status } = await stoppedApply(t, options);
    assert.equal(status.status, "FAILED");
    assert.equal(status.errorCode, "MEMORY_LIMIT");
    assert.equal(status.recovery, "WRITE_UNKNOWN");
    assert.equal(status.resolution, null);
    assert.deepEqual([status.failedLock, status.dailyLock], [true, true]);
  }
});

test("server VERIFIED but evidence does not hold: WRITE_UNKNOWN", async t => {
  const cases = [
    { result: { status: "VERIFIED" }, liveFilter: "something-else" },            // live set no longer the verified filter
    { result: { status: "VERIFIED" }, readLive: async () => { throw new Error("Meta down"); } },
    { result: { status: "VERIFIED", posted: false } },
    { result: { status: "VERIFIED" }, writeRunnerBackup: false },               // not bound to this run's preflight backup
    { result: { status: "VERIFIED", approval: sha256("other") } },
    { result: { status: "VERIFIED" }, extraResult: true },                      // ambiguous: two results after the receipt
    { result: { status: "VERIFIED", runDate: "2026-12-15" } },
    { result: { status: "VERIFIED", at: "2026-12-16T02:00:00.000Z" } },         // older than the receipt
    { result: { status: "VERIFIED" }, groupUnresolved: true },
    { result: { status: "ROLLBACK_FAILED" }, liveFilter: "new" },
    { result: { status: "VERIFY_FAILED" }, liveFilter: "new" }                  // partial: filter still applied
  ];
  for (const options of cases) {
    const { status } = await stoppedApply(t, options);
    assert.equal(status.recovery, "WRITE_UNKNOWN", JSON.stringify(options.result));
    assert.equal(status.status, "FAILED");
    assert.equal(status.failedLock, true);
  }
});

test("server rolled back (or refused before its POST) and Meta holds the original: META_UNCHANGED, locks kept", async t => {
  for (const result of [{ status: "ROLLED_BACK" }, { status: "WRITE_FAILED" }, { status: "VERIFY_FAILED" }, { status: "ECOUNT_STALE", posted: false }]) {
    const { status, scheduler, setClock, f } = await stoppedApply(t, { result, liveFilter: "today-original" });
    assert.equal(status.status, "FAILED");
    assert.equal(status.recovery, "META_UNCHANGED");
    assert.equal(status.resolution, "SERVER_RESULT");
    assert.deepEqual([status.failedLock, status.dailyLock], [true, true]);
    setClock("2026-12-17T02:35:00.000Z");
    await f.saveMaster({ ...master, fetchedAt: "2026-12-17T02:30:00.000Z" });
    await scheduler.tick();
    assert.equal((await scheduler.status()).status, "BLOCKED_LOCK", "the failed lock still needs an operator");
  }
  const { status } = await stoppedApply(t, { result: { status: "ECOUNT_STALE", posted: true }, liveFilter: "today-original" });
  assert.equal(status.recovery, "WRITE_UNKNOWN", "a refusal is only trusted when it never posted");
});

test("server restart during a run: RUNNING is left unresolved even if a server result exists", async t => {
  const f = await fixture(t);
  await f.saveMaster(master);
  await f.put(join(f.rootDir, "status.json"), { status: "RUNNING", date: "2026-12-16", mode: "apply", updatedAt: due });
  await f.put(join(f.workDir, "new-collection-backups", "1-x.result.json"), { productSetId, runDate: "2026-12-16", at: due, status: "VERIFIED", posted: true });
  const scheduler = createNewCollectionServerScheduler({ workDir: f.workDir, mode: "apply", readMemory: null, now: () => new Date(due),
    readLiveFilter: async () => "new", run: () => assert.fail("no run after an unresolved restart") });
  await scheduler.tick();
  assert.equal((await scheduler.status()).status, "RUNNING");
});

test("a normal child report keeps its memory record; pre-write stops are unchanged", async t => {
  const f = await fixture(t);
  await f.saveMaster(master);
  const scheduler = createNewCollectionServerScheduler({ workDir: f.workDir, mode: "apply", readMemory: null, now: () => new Date(due),
    run: async () => ({ status: "FAILED", errorCode: "MEMORY_LIMIT", memory: { limit: 10, phases: { prepare: { peakUsed: 9, rssAtPeak: {}, peakRss: {} } } } }) });
  await scheduler.tick();
  const status = await scheduler.status();
  assert.deepEqual([status.status, status.errorCode, status.recovery], ["FAILED", "MEMORY_LIMIT", "PRE_WRITE"]);
  assert.equal(status.memory.phases.prepare.peakUsed, 9);
});

test("memory phases follow the receipt and the server's pre-POST backup", async t => {
  const f = await fixture(t);
  await f.saveMaster(master);
  const seen = [];
  const scheduler = createNewCollectionServerScheduler({ workDir: f.workDir, mode: "apply", readMemory: null, now: () => new Date(due),
    run: async (_config, _action, receipt) => {
      const phaseOf = (await import("../scripts/new-collection-server-scheduler.mjs")).newCollectionRunPhase;
      seen.push(await phaseOf(f.workDir, receipt));
      await f.put(receipt, { at: new Date().toISOString() });
      seen.push(await phaseOf(f.workDir, receipt));
      await f.put(join(f.workDir, "new-collection-backups", Date.now() + "-" + "a".repeat(16) + ".json"), {});
      seen.push(await phaseOf(f.workDir, receipt));
      return { status: "NO_CHANGES", additions: [], excludedProducts: [], excludedOptions: [], removed: 0, missing: [], unexpected: [] };
    } });
  await scheduler.tick();
  assert.deepEqual(seen, ["prepare", "write", "verify"]);
});

// STEP 02-R-FIX: VERIFIED needs the server comparison's exact zeros and a member count; unreadable results block settlement.
test("server VERIFIED is accepted only with numeric zero removed/missing/unexpected and an integer member count", async t => {
  const rejected = [{ removed: 1 }, { missing: 2 }, { unexpected: 3 }, { removed: null }, { missing: undefined }, { unexpected: "0" },
    { removed: -1 }, { members: undefined }, { members: -1 }, { members: 1.5 }, { members: "2497" }];
  for (const extra of rejected) {
    const { status, posts } = await stoppedApply(t, { result: { status: "VERIFIED", ...extra } });
    const label = JSON.stringify(extra) + (Object.values(extra)[0] === undefined ? " (undefined)" : "");
    assert.equal(status.status, "FAILED", label);
    assert.equal(status.recovery, "WRITE_UNKNOWN", label);
    assert.deepEqual([status.failedLock, status.dailyLock], [true, true], label);
    assert.equal(posts.length, 1, label);
  }
  for (const members of [0, 2497]) {
    const { status } = await stoppedApply(t, { result: { status: "VERIFIED", members } });
    assert.equal(status.status, "VERIFIED");
    assert.deepEqual([status.removed, status.missing, status.unexpected], [0, 0, 0]);
  }
});

test("an unreadable result from this run blocks settlement even beside a valid one; older damage does not", async t => {
  const name = at => at + "-" + sha256("today-original").slice(0, 16) + ".result.json";
  const fresh = name(Date.parse(due) + 2000), old = name(Date.parse(due) - 86_400_000);
  for (const bytes of ['{"status":"VERI', "", "null", "[]", "{}", '{"productSetId":"648461198260362"}']) {
    const alone = await stoppedApply(t, { rawResults: [[fresh, bytes]] });
    assert.equal(alone.status.recovery, "WRITE_UNKNOWN", "alone: " + bytes);
    const beside = await stoppedApply(t, { result: { status: "VERIFIED" }, rawResults: [[fresh, bytes]] });
    assert.equal(beside.status.recovery, "WRITE_UNKNOWN", "beside: " + bytes);
    assert.deepEqual([beside.status.failedLock, beside.status.dailyLock], [true, true]);
  }
  const before = await stoppedApply(t, { result: { status: "VERIFIED" }, rawResults: [[old, "{"]] });
  assert.equal(before.status.status, "VERIFIED", "damage from an earlier day is not this run's result");
});

test("a result still being written is settled once complete within the wait; files are never removed or rewritten", async t => {
  const fileName = (Date.parse(due) + 2000) + "-" + sha256("today-original").slice(0, 16) + ".result.json";
  const partial = '{"status":"VERI';
  let completed = false;
  const { status, f, scheduler, posts } = await stoppedApply(t, { rawResults: [[fileName, partial]], onWait: async fx => {
    if (completed) return;
    completed = true;
    await fx.put(join(fx.workDir, "new-collection-backups", fileName), { at: new Date(Date.parse(due) + 3000).toISOString(), productSetId,
      mode: "daily", runDate: "2026-12-16", sha256: sha256("today-original"), proposedSha256: sha256("new"), approval: sha256("approved-today"),
      posted: true, status: "VERIFIED", members: 2497, removed: 0, missing: 0, unexpected: 0 });
  } });
  assert.equal(status.status, "VERIFIED");
  assert.equal(JSON.parse(await readFile(join(f.workDir, "new-collection-backups", fileName), "utf8")).status, "VERIFIED");
  await scheduler.tick();
  assert.equal(posts.length, 1);

  const stuck = await stoppedApply(t, { rawResults: [[fileName, partial]] });
  assert.equal(stuck.status.recovery, "WRITE_UNKNOWN");
  assert.equal(await readFile(join(stuck.f.workDir, "new-collection-backups", fileName), "utf8"), partial, "damaged file kept as is");
  const { readdir } = await import("node:fs/promises");
  assert.deepEqual((await readdir(join(stuck.f.workDir, "new-collection-backups"))).filter(n => n.endsWith(".result.json")), [fileName]);
  await stuck.scheduler.tick();
  assert.equal(stuck.posts.length, 1, "WRITE_UNKNOWN: no second run");
});
