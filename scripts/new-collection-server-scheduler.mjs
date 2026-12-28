import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { admitsRun, readProcessMemory, readServiceMemory, runTimeoutMs, superviseRun } from "./new-collection-run-limits.mjs";
import { availableStorageBytes, minimumFreeBytes } from "./new-collection-storage.mjs";
import { BrandSourceError, ECOUNT_DIAGNOSTIC, matchingEcountGeneration, readNewCollectionBrands } from "./new-collection-ecount-source.mjs";
import { PRODUCT_MASTER_FILE } from "./ecount-product-master.mjs";
import { kstDate, productSetId, sha256 } from "./new-collection-sync.mjs";

const daily = fileURLToPath(new URL("./run-new-collection-daily.mjs", import.meta.url));
const hex = /^[a-f0-9]{64}$/;
const sourceNames = ["ecount", "cafe24", "garage", "discount", "policy", "meta"];
const retryDelayMs = 5 * 60_000;
// After a stopped apply run, the server may still be verifying or rolling back (6 reads 10 s apart each way).
const resultWaitMs = 5 * 60_000, resultPollMs = 5_000;
const recoveries = ["PRE_WRITE", "WRITE_UNKNOWN", "META_UNCHANGED"];
const maxReadRetries = 2;
const statuses = new Set(["OFF", "NOT_RUN", "WAITING_ECOUNT", "RETRY_READ", "BLOCKED_STORAGE", "BLOCKED_INPUTS", "BLOCKED_LOCK", "RUNNING",
  "FAILED", "VERIFY_FAILED", "READY", "VERIFIED", "NO_CHANGES", "BLOCKED_MEMORY"]);
const errorCodes = new Set(["TIMEOUT", "MEMORY_LIMIT", "MEMORY_UNAVAILABLE", "OUTPUT_LIMIT", "SUPERVISOR_STOPPED",
  "DESCENDANT_REMAINED", "BRAND_SOURCE_INVALID", "APPROVED_INPUT_INVALID", "CHILD_FAILED", "READ_RETRY_EXHAUSTED", "VERIFY_FAILED", "UNEXPECTED_RESULT"]);
const inputKeys = ["discountWorkbook", "approvedCarnetFile", "reviewedBrandsFile", "brandListFile", "brandAliasesFile"];
const readJson = async file => JSON.parse(await readFile(file, "utf8"));
// Memory diagnostics only: prepare = before the runner's receipt; write = receipt sent, server still checking the request;
// verify = the server wrote its pre-POST backup after the receipt (POST, re-reads and any rollback).
export async function newCollectionRunPhase(workDir, receipt) {
  const sent = await lstat(receipt).catch(() => null);
  if (!sent) return "prepare";
  const dir = join(workDir, "new-collection-backups");
  for (const name of await readdir(dir).catch(() => [])) {
    if (!/^\d+-[0-9a-f]{16}\.json$/.test(name)) continue;
    if (Number(name.split("-")[0]) >= sent.mtimeMs - 1000) return "verify";
  }
  return "write";
}
export const newCollectionResultName = backup => basename(backup).replace(/\.json$/, ".result.json");
const optional = async operation => operation.catch(error => {
  if (error.code !== "ENOENT") throw error;
  return null;
});

export async function readNewCollectionInputs(config, requireHashes = false, dynamicBrands = false) {
  const keys = requireHashes ? ["discountWorkbook", "approvedCarnetFile", "reviewedBrandsFile", "approvedInitialFile"] : dynamicBrands ? inputKeys.filter(key => !["brandListFile", "brandAliasesFile"].includes(key)) : inputKeys;
  const inputs = {};
  for (const key of keys) {
    const bytes = await readFile(config[key]);
    if ((requireHashes || config.inputSha256) && config.inputSha256?.[key] !== sha256(bytes)) {
      throw new Error(`Input SHA-256 mismatch: ${key}`);
    }
    inputs[key] = bytes;
  }
  return inputs;
}

export async function verifyNewCollectionServerInputs(config, workDir, rootDir) {
  if (config.rootDir !== rootDir) throw new Error("Unexpected server root");
  const inputs = await readNewCollectionInputs(config, true);
  const approved = JSON.parse(inputs.approvedInitialFile);
  if (!Array.isArray(approved) || !approved.length || approved.some(value => !/^\d+$/.test(String(value))) ||
      new Set(approved.map(String)).size !== approved.length) throw new Error("Invalid initial approval input");
  await readNewCollectionBrands(workDir);
  const backups = join(rootDir, "backups");
  const marker = await readFile(join(backups, productSetId + ".initial-verified"));
  const localPath = marker.toString().trim();
  const remoteName = config.renderInitialBackup;
  if (sha256(marker) !== config.initialMarkerSha256 || dirname(localPath) !== backups ||
      !/^\d+-[a-f0-9]{64}\.json$/.test(basename(localPath)) ||
      typeof remoteName !== "string" || !/^\d+-[a-f0-9]{16}\.json$/.test(remoteName)) throw new Error("Invalid initial proof reference");
  const [localBytes, remoteBytes] = await Promise.all([
    readFile(localPath), readFile(join(workDir, "new-collection-backups", remoteName))
  ]);
  const local = JSON.parse(localBytes), remote = JSON.parse(remoteBytes);
  if (sha256(localBytes) !== config.initialBackupSha256 || sha256(remoteBytes) !== config.renderInitialBackupSha256 ||
      local.productSetId !== productSetId || remote.productSetId !== productSetId || remote.mode !== "initial" ||
      typeof local.filter !== "string" || local.filter !== remote.filter || local.sha256 !== sha256(local.filter) ||
      remote.sha256 !== local.sha256 || !hex.test(local.proposedSha256) || remote.proposedSha256 !== local.proposedSha256 ||
      !hex.test(local.approval) || remote.approval !== local.approval ||
      !Array.isArray(local.baseline) || !local.baseline.length || !Array.isArray(remote.members) ||
      !isDeepStrictEqual([...local.baseline].sort(), [...remote.members].sort())) throw new Error("Initial proof differs");
  return inputs;
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const timestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const length = value => Array.isArray(value) ? value.length : null;
// Products not in the set and held today, per cause: visible even on NO_CHANGES. Fixed keys only.
const holdCauses = ["BRAND_UNREVIEWED", "SEASON_NOT_ACTIVE", "ECOUNT_MATCH_FAILED", "SOURCING_UNVERIFIED", "META_CATALOG_MISSING",
  "META_OUT_OF_STOCK", "META_MATCH_FAILED", "META_AD_ELIGIBILITY", "CAFE24_MATCH_FAILED", "CAFE24_NOT_SELLABLE", "GARAGE", "SIX_MONTHS_ELAPSED"];
const heldNew = holds => Array.isArray(holds)
  ? Object.fromEntries(holdCauses.map(cause => [cause, holds.filter(row => row?.current === false && row.cause === cause).length]))
  : null;

// Fixed numeric shape only; per-role RSS uses the fixed role names from readProcessMemory.
const memoryRoles = ["server", "runner", "collector", "sync", "other"];
const memoryRecord = value => {
  if (!value || typeof value !== "object") return null;
  const roles = item => Object.fromEntries(memoryRoles.map(role => [role, count(item?.[role])]).filter(([, bytes]) => bytes !== null));
  return { limit: count(value.limit), phases: Object.fromEntries(["prepare", "write", "verify", "run", "unknown"].filter(name => value.phases?.[name])
    .map(name => [name, { peakUsed: count(value.phases[name].peakUsed), rssAtPeak: roles(value.phases[name].rssAtPeak),
      peakRss: roles(value.phases[name].peakRss) }])) };
};

export function newCollectionServerMode(env, workDir) {
  if (env.RENDER !== "true" || !workDir.startsWith("/var/data/") || !env.CAFE24_PROXY_BASIC_AUTH) return "off";
  if (env.NEW_COLLECTION_SERVER_SCHEDULER === "preview") return "preview";
  if (env.NEW_COLLECTION_SERVER_SCHEDULER === "apply" &&
      env.NEW_COLLECTION_AUTOSYNC === "on" && env.NEW_COLLECTION_META_WRITES === "on") return "apply";
  return "off";
}

export function createNewCollectionServerScheduler({ workDir, mode, port, now = () => new Date(), freeSpace = availableStorageBytes,
  readMemory = process.platform === "linux" ? readServiceMemory : null,
  readProcesses = process.platform === "linux" ? readProcessMemory : null,
  readLiveFilter = null, wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
  run = async (configFile, action, receipt) => {
    const result = await superviseRun([daily, configFile, action, "--server"], {
      env: { ...process.env, RENDER_DASHBOARD_URL: `http://127.0.0.1:${port}`, NEW_COLLECTION_WRITE_RECEIPT: receipt },
      sampleMemory: readMemory, sampleProcesses: readProcesses,
      phase: () => newCollectionRunPhase(workDir, receipt)
    });
    const memory = result.memory;
    if (result.stopCode || result.groupUnresolved) {
      return { status: "FAILED", errorCode: result.stopCode || "DESCENDANT_REMAINED", groupUnresolved: result.groupUnresolved, memory };
    }
    const report = JSON.parse(result.stdout || "null");
    if (report && (result.code === 0 || report.status === "VERIFY_FAILED")) return { ...report, memory };
    return { status: "FAILED", errorCode: "CHILD_FAILED", memory };
  } }) {
  const rootDir = join(workDir, "new-collection");
  const configFile = join(rootDir, "config.json");
  const stateFile = join(rootDir, "status.json");
  const schedulerLock = join(rootDir, ".scheduler.lock");
  const failedLock = join(rootDir, "backups", productSetId + ".lock");
  const receipts = join(rootDir, "receipts");
  const receiptPath = id => join(receipts, id + ".json");
  const dailyLock = join(rootDir, ".daily.lock");
  const locked = async file => Boolean(await optional(lstat(file)));
  const serverBackups = join(workDir, "new-collection-backups");

  // A stopped apply run whose POST was sent: settle it only from what this server recorded for that POST, bound to this
  // run's receipt and runner backup, and to a fresh read of the live filter. Anything less stays WRITE_UNKNOWN.
  async function resolveServerWrite(receipt, date) {
    const sent = await optional(readJson(receipt)).catch(() => null);
    if (!readLiveFilter || !timestamp(sent?.at)) return null;
    const attempts = [];
    for (const name of await optional(readdir(join(rootDir, "backups"))) ?? []) {
      if (!name.endsWith(".json.attempt")) continue;
      const backup = await readJson(join(rootDir, "backups", name.slice(0, -".attempt".length))).catch(() => null);
      if (backup?.productSetId === productSetId) attempts.push(backup);
    }
    let result = null;
    for (const deadline = now().getTime() + resultWaitMs; ;) {
      const found = [];
      let unreadable = false;
      for (const name of await optional(readdir(serverBackups)) ?? []) {
        if (!name.endsWith(".result.json")) continue;
        const item = await readJson(join(serverBackups, name)).catch(() => null);
        if (item === null || typeof item !== "object" || Array.isArray(item) || typeof item.productSetId !== "string" || !timestamp(item.at)) {
          // A result named after a backup taken from this receipt on (1 s clock tolerance) that cannot be read may still be
          // being written, or is damaged: it is never skipped in favour of another result.
          if (Number(name.split("-")[0]) >= Date.parse(sent.at) - 1000) unreadable = true;
          continue;
        }
        if (item.productSetId === productSetId && item.runDate === date && Date.parse(item.at) >= Date.parse(sent.at)) found.push(item);
      }
      if (found.length > 1) return null;
      if (found.length && !unreadable) { result = found[0]; break; }
      if (now().getTime() >= deadline) return null;
      await wait(resultPollMs);
    }
    if (!attempts.some(backup => backup.sha256 === result.sha256 && backup.proposedSha256 === result.proposedSha256 &&
      backup.approval === result.approval)) return null;
    const live = await readLiveFilter().then(filter => typeof filter === "string" ? sha256(filter) : null, () => null);
    const counts = { removed: count(result.removed), missing: count(result.missing), unexpected: count(result.unexpected) };
    // The server writes VERIFIED only after an exact member comparison; it is accepted only with that comparison's zeros.
    const exact = result.removed === 0 && result.missing === 0 && result.unexpected === 0 && count(result.members) !== null;
    if (result.status === "VERIFIED" && exact && result.posted === true && live === result.proposedSha256) return { status: "VERIFIED", ...counts };
    if (live === result.sha256 && (["ROLLED_BACK", "WRITE_FAILED", "VERIFY_FAILED"].includes(result.status) ||
      (result.status === "ECOUNT_STALE" && result.posted === false))) return { status: "UNCHANGED", ...counts };
    return null;
  }
  const state = () => optional(readJson(stateFile));
  async function status() {
    const saved = await state();
    const today = kstDate(now());
    const current = saved?.date === today;
    const record = current ? saved : null;
    return {
      today, runDate: current ? saved.date : null, lastRunDate: /^\d{4}-\d{2}-\d{2}$/.test(saved?.date) ? saved.date : null,
      previousRunUnresolved: !current && (saved?.status === "RUNNING" || saved?.recovery === "WRITE_UNKNOWN"),
      runningOverdue: record?.status === "RUNNING" && now().getTime() - Date.parse(record.updatedAt) >= runTimeoutMs,
      errorCode: errorCodes.has(record?.errorCode) ? record.errorCode : null,
      recovery: recoveries.includes(record?.recovery) ? record.recovery : null,
      resolution: record?.resolution === "SERVER_RESULT" ? record.resolution : null,
      supervisorStop: errorCodes.has(record?.supervisorStop) ? record.supervisorStop : null,
      memory: memoryRecord(record?.memory),
      mode, status: statuses.has(record?.status) ? record.status : mode === "off" ? "OFF" : "NOT_RUN",
      runMode: ["preview", "apply"].includes(record?.mode) ? record.mode : null,
      updatedAt: timestamp(record?.updatedAt), sourceAt: timestamp(record?.sourceAt),
      sourceComplete: record?.sourceComplete === true, sourceProducts: count(record?.sourceProducts),
      sources: Object.fromEntries(sourceNames.map(key => [key, {
        at: timestamp(record?.sources?.[key]?.at), complete: record?.sources?.[key]?.complete === true
      }])),
      addedProducts: count(record?.addedProducts), addedOptions: count(record?.addedOptions),
      excludedProducts: count(record?.excludedProducts), excludedOptions: count(record?.excludedOptions),
      removed: count(record?.removed), missing: count(record?.missing), unexpected: count(record?.unexpected),
      heldNew: record?.heldNew ? Object.fromEntries(holdCauses.map(cause => [cause, count(record.heldNew[cause])])) : null,
      freeBytes: count(record?.freeBytes), minimumFreeBytes, retryCount: count(record?.retryCount), nextRetryAt: timestamp(record?.nextRetryAt),
      verified: record?.verified === true, failedLock: await locked(failedLock),
      schedulerLock: await locked(schedulerLock), dailyLock: await locked(dailyLock)
    };
  }

  async function tick() {
    const time = now();
    // 02:35–14:59 UTC is 11:35–23:59 KST.
    const utc = time.toISOString().slice(11, 16);
    if (!["preview", "apply"].includes(mode) || utc < "02:35" || utc >= "15:00") return;
    const date = kstDate(time);
    await mkdir(rootDir, { recursive: true, mode: 0o700 });
    try { await mkdir(schedulerLock, { mode: 0o700 }); }
    catch (error) { if (error.code === "EEXIST") return; throw error; }
    let preserveSchedulerLock = false;
    try {
      let saved = await state();
      if (saved?.status === "RUNNING" || saved?.recovery === "WRITE_UNKNOWN") return;
      if (saved?.date === date && saved.mode === mode &&
          ["READY", "NO_CHANGES", "VERIFIED", "FAILED", "VERIFY_FAILED"].includes(saved.status)) return;
      const sameDay = saved?.date === date && saved.mode === mode;
      if (sameDay && saved.status === "RETRY_READ" && Date.parse(saved.nextRetryAt) > time.getTime()) return;
      const retryCount = sameDay ? saved.retryCount ?? 0 : 0;
      const writeState = async (status, details = {}) => {
        // Terminal run evidence is retained by the daily runner. This file is the latest status only.
        if (saved?.date === date && saved.mode === mode && saved.status === status &&
            saved.sourceAt === details.sourceAt && saved.sourceProducts === details.sourceProducts &&
            saved.freeBytes === details.freeBytes) return;
        const temp = stateFile + "." + randomUUID();
        const next = { status, date, mode, updatedAt: now().toISOString(), retryCount, ...details };
        await writeFile(temp, JSON.stringify(next),
          { mode: 0o600, flag: "wx", flush: true });
        await rename(temp, stateFile);
        saved = next;
      };
      if (await locked(failedLock) || await locked(dailyLock)) return writeState("BLOCKED_LOCK");
      const [master, diagnostic] = await Promise.all([PRODUCT_MASTER_FILE, ECOUNT_DIAGNOSTIC]
        .map(path => readJson(join(workDir, path)).catch(() => null)));
      const sourceAt = timestamp(master?.fetchedAt);
      const sourceProducts = count(master?.totalProducts);
      if (!matchingEcountGeneration(master, diagnostic, time)) return writeState("WAITING_ECOUNT", { sourceAt, sourceProducts });
      const freeBytes = await freeSpace(rootDir).catch(() => null);
      if (freeBytes === null || freeBytes < minimumFreeBytes) return writeState("BLOCKED_STORAGE", { sourceAt, sourceProducts, freeBytes });
      const source = { sourceAt, sourceProducts, freeBytes };
      if (readMemory && !admitsRun(await readMemory().catch(() => null))) return writeState("BLOCKED_MEMORY", source);
      try {
        await verifyNewCollectionServerInputs(await readJson(configFile), workDir, rootDir);
      } catch (error) {
        return writeState("BLOCKED_INPUTS", { ...source, errorCode: error instanceof BrandSourceError ? "BRAND_SOURCE_INVALID" : "APPROVED_INPUT_INVALID" });
      }
      await mkdir(receipts, { recursive: true, mode: 0o700 });
      const runId = randomUUID();
      const receipt = receiptPath(runId);
      await writeState("RUNNING", { ...source, runId });
      let result;
      try { result = await run(configFile, mode === "apply" ? "--apply" : "--preview", receipt); }
      catch { result = { status: "FAILED", errorCode: "CHILD_FAILED" }; }
      preserveSchedulerLock = result.groupUnresolved === true;
      const writeUncertain = mode === "apply" && (preserveSchedulerLock || await locked(receipt) || await locked(failedLock));
      const memory = memoryRecord(result.memory);
      if (result.status === "FAILED") {
        const errorCode = errorCodes.has(result.errorCode) ? result.errorCode : "CHILD_FAILED";
        const settled = writeUncertain && !preserveSchedulerLock ? await resolveServerWrite(receipt, date) : null;
        if (settled?.status === "VERIFIED") {
          // The server verified the exact approved members and Meta still holds that filter; the runner was only stopped
          // before it could record it. Its two locks are released as a finished runner would (empty directories only).
          for (const lock of [failedLock, dailyLock]) await rmdir(lock).catch(error => { if (error.code !== "ENOENT") throw error; });
          return writeState("VERIFIED", { ...source, runId, verified: true, resolution: "SERVER_RESULT", supervisorStop: errorCode, memory,
            removed: settled.removed, missing: settled.missing, unexpected: settled.unexpected });
        }
        if (settled?.status === "UNCHANGED") return writeState("FAILED", { ...source, runId, errorCode, memory,
          resolution: "SERVER_RESULT", recovery: "META_UNCHANGED" });
        return writeState("FAILED", { ...source, runId, errorCode, memory, recovery: writeUncertain ? "WRITE_UNKNOWN" : "PRE_WRITE" });
      }
      if (["WAITING_ECOUNT", "BLOCKED_STORAGE"].includes(result.status)) return writeState(result.status, source);
      if (result.status === "RETRY_READ") {
        if (retryCount >= maxReadRetries) return writeState("FAILED", { ...source, errorCode: "READ_RETRY_EXHAUSTED", recovery: "PRE_WRITE" });
        return writeState("RETRY_READ", { ...source, retryCount: retryCount + 1,
          nextRetryAt: new Date(now().getTime() + retryDelayMs).toISOString() });
      }
      const sourceDetails = Object.fromEntries(sourceNames.map(key => [key, {
        at: timestamp(result.serverSources?.[key]?.at), complete: result.serverSources?.[key]?.complete === true
      }]));
      const verified = mode === "preview" ? result.previewOk === true && result.ecountProduction?.fresh === true
        : result.status === "VERIFIED" && result.comparison?.ok === true;
      const outcome = result.status === "VERIFY_FAILED" ? "VERIFY_FAILED"
        : result.status === "NO_CHANGES" && (mode === "apply" || verified) ? "NO_CHANGES"
        : verified && ["READY", "VERIFIED"].includes(result.status) ? result.status : "FAILED";
      await writeState(outcome, { ...source, runId, memory,
        ...(outcome === "FAILED" || outcome === "VERIFY_FAILED" ? {
          errorCode: outcome === "VERIFY_FAILED" ? "VERIFY_FAILED" : "UNEXPECTED_RESULT",
          recovery: writeUncertain || outcome === "VERIFY_FAILED" ? "WRITE_UNKNOWN" : "PRE_WRITE"
        } : {}),
        sourceAt: timestamp(result.serverEcountAt) ?? sourceAt, verified,
        sourceComplete: sourceDetails.ecount.complete, sources: sourceDetails, addedProducts: length(result.additions), addedOptions: result.additions?.reduce((total, item) => total + (length(item.optionIds) ?? 0), 0),
        excludedProducts: length(result.excludedProducts), excludedOptions: length(result.excludedOptions), heldNew: heldNew(result.holds),
        removed: count(result.removed) ?? length(result.comparison?.removed),
        missing: length(result.missing ?? result.comparison?.missing), unexpected: length(result.unexpected ?? result.comparison?.unexpected) });
    } finally {
      if (!preserveSchedulerLock) await rmdir(schedulerLock);
    }
  }
  return { status, tick };
}
