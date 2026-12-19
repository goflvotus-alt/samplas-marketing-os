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
