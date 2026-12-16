// NEW COLLECTION daily run: collect today's sources (read-only), build the snapshot, then hand it to the existing
// runner (run-new-collection-sync.mjs daily). Writes happen only inside that runner, behind NEW_COLLECTION_AUTOSYNC=on,
// the verified initial marker and the Render route's own switch (NEW_COLLECTION_META_WRITES=on).
// Usage: node scripts/run-new-collection-daily.mjs CONFIG_JSON [--preview | --apply]
// CONFIG_JSON (private, outside the repository): { rootDir, discountWorkbook, approvedCarnetFile, reviewedBrandsFile,
//   brandListFile, brandAliasesFile }. Backups and the initial marker live in rootDir/backups.
import { execFile } from "node:child_process";
import { mkdir, readFile, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { assertNewCollectionSourcesUnchanged, BrandSourceError, EcountSourceError, readNewCollectionBrands, readNewCollectionEcountSource } from "./new-collection-ecount-source.mjs";
import { collectGarage } from "./collect-new-collection-garage.mjs";
import { readNewCollectionInputs, verifyNewCollectionServerInputs } from "./new-collection-server-scheduler.mjs";
import { kstDate, sha256 } from "./new-collection-sync.mjs";
import { availableStorageBytes, minimumFreeBytes } from "./new-collection-storage.mjs";
import { loadEnv, renderAuthHeaders, renderBaseUrl } from "./upload-work-snapshots-to-render.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// Every Render read is a GET; `get(path)` returns parsed JSON or throws.
export async function collectRawSources({ get, fetchPage, wait, now = new Date(), ecount }) {
  if (!ecount) {
    const pending = await get("/api/pending-brands");
    const at = pending?.provenance?.ecountProductsAt;
    if (!Number.isFinite(Date.parse(at)) || kstDate(new Date(at)) !== kstDate(now)) throw new Error("ECOUNT_STALE: production product master " + (at ?? "missing"));
    const inventory = await get("/api/inventory/overview");
    if (!Array.isArray(inventory?.items) || inventory.itemsTotal !== inventory.items.length) throw new Error("ECOUNT inventory incomplete");
    ecount = { generatedAt: at, complete: true, total: inventory.items.length,
      items: inventory.items.map(i => ({ prodCd: i.prodCd, rawProductName: i.rawProductName, specification: i.specification ?? null,
        barcode: i.barcode ?? null, stockQuantity: i.stockQuantity })) };
  }
  const products = [];
  for (let since = 0; ;) {
    const { products: page, hasMore } = await get(`/api/cafe24/products/full-catalog?limit=100&since_product_no=${since}`);
    if (!Array.isArray(page) || (hasMore === true && page.length < 100)) throw new Error("Cafe24 catalog incomplete");
    products.push(...page);
    if (page.length < 100) break;
    const next = Number(page.at(-1).product_no);
    if (!(next > since)) throw new Error("Cafe24 catalog cursor did not advance");
    since = next;
  }
  const at = now.toISOString();
  const cafe24 = { at, products, stoppedReason: "end_of_catalog" };
  const brand = { ...(await get("/api/brand-master")), at };
  const policy = { ...(await get("/api/intelligence/commercial-policy")), at };
  const garage = await collectGarage({ fetchPage, ...(wait ? { wait } : {}) });
  return { ecount, cafe24, brand, policy, garage };
}

async function main() {
  const [configFile, action, serverFlag, collectionDir] = process.argv.slice(2);
  const worker = action === "--collect-worker" && Boolean(process.env.NEW_COLLECTION_COLLECT_WORKER);
  if (!configFile || (!worker && ![undefined, "--apply", "--preview"].includes(action)) ||
      ![undefined, "--server", "--manual"].includes(serverFlag)) throw new Error("Usage: node scripts/run-new-collection-daily.mjs CONFIG_JSON [--preview | --apply]");
  const config = JSON.parse(await readFile(configFile, "utf8"));
  const server = serverFlag === "--server";
  const env = await loadEnv();
  if (server && (basename(configFile) !== "config.json" || resolve(config.rootDir) !== dirname(resolve(configFile)))) throw new Error("Unexpected config path");
  if (worker) {
    console.log(JSON.stringify(await collectDaily(config, env, server, collectionDir)));
    return;
  }
  await mkdir(config.rootDir, { recursive: true, mode: 0o700 });
  const lock = join(config.rootDir, ".daily.lock");
  await mkdir(lock, { mode: 0o700 });
  try {
    await runDaily(config, action, server);
  } finally {
    await rmdir(lock);
  }
}

class TemporaryReadError extends Error {}

async function readResponse(url, options) {
  try { return await fetch(url, options); }
  catch (error) {
    if (["TimeoutError", "AbortError"].includes(error.name) ||
        ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"].includes(error.cause?.code)) {
      throw new TemporaryReadError("Temporary upstream connection failure");
    }
    throw error;
  }
}

const temporaryStatus = status => [429, 500, 502, 503, 504].includes(status);

async function collectDaily(config, env, server, runDir) {
  const workDir = dirname(config.rootDir);
  if (server && ((await availableStorageBytes(config.rootDir).catch(() => 0)) < minimumFreeBytes)) {
    return { status: "BLOCKED_STORAGE" };
  }
  const inputs = server ? await verifyNewCollectionServerInputs(config, workDir, config.rootDir) : await readNewCollectionInputs(config, false, true);
  const base = renderBaseUrl(env), headers = renderAuthHeaders(env);
  const get = async path => {
    for (let attempt = 1; ; attempt++) {
      const r = await readResponse(base + path, { headers, redirect: "error", signal: AbortSignal.timeout(120000) });
      const body = await r.json().catch(() => null);
      if (r.ok && body && !body.error) return body;
      if (server && temporaryStatus(r.status)) throw new TemporaryReadError(`Render HTTP ${r.status}`);
      if (attempt >= 5 || server) throw new Error(`Render GET ${path.split("?")[0]}: HTTP ${r.status}`);
      await new Promise(res => setTimeout(res, 5000 * attempt));
    }
  };
  const fetchPage = async page => {
    const r = await readResponse(`https://samplas.co.kr/product/list.html?cate_no=425&sort_method=5&page=${page}`,
      { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30000) });
    if (server && temporaryStatus(r.status)) throw new TemporaryReadError(`Garage HTTP ${r.status}`);
    if (r.status !== 200) throw new Error(`Garage page ${page}: HTTP ${r.status}`);
    return r.text();
  };
  const json = key => JSON.parse(inputs[key]);
  const snapshotDir = join(runDir, "snapshot");
  await mkdir(runDir, { recursive: true, mode: 0o700 });
  let raw, sources, proof;
  try {
    if (server) {
      const [ecount, brands] = await Promise.all([readNewCollectionEcountSource(workDir), readNewCollectionBrands(workDir)]);
      proof = { ...ecount, ...brands };
    } else {
      proof = await get("/api/meta/new-collection/source-proof").catch(error => {
        if (/HTTP 409$/.test(error.message)) throw new EcountSourceError();
        throw error;
      });
    }
    if (!proof?.ecount?.complete || !proof.hashes || !proof.brandHashes || !proof.brands || !proof.aliases) throw new EcountSourceError();
    raw = await collectRawSources({ get, fetchPage, ecount: proof?.ecount });
    const { prepareSources, readDiscountWorkbook } = await import("./prepare-new-collection-sources.mjs");
    sources = await prepareSources({ ...raw, approvedCarnet: json("approvedCarnetFile"),
      discount: await readDiscountWorkbook(inputs.discountWorkbook), brandList: proof.brands,
      brandAliases: proof.aliases, reviewedBrands: json("reviewedBrandsFile") });
    const { hashes, brandHashes } = proof;
    if (server) await assertNewCollectionSourcesUnchanged(workDir, hashes, brandHashes);
    else {
      const query = new URLSearchParams({ proof: JSON.stringify({ hashes, brandHashes }) });
      if (!(await get("/api/meta/new-collection/source-proof?" + query)).ok) throw new EcountSourceError();
    }
  } catch (error) {
    await writeFile(join(runDir, "result.txt"), error.message, { mode: 0o600 });
    if (server && error instanceof BrandSourceError) return { status: "FAILED", errorCode: "BRAND_SOURCE_INVALID" };
    if (server && (error instanceof EcountSourceError || error instanceof TemporaryReadError)) {
      return { status: error instanceof EcountSourceError ? "WAITING_ECOUNT" : "RETRY_READ" };
    }
    throw error;
  }
  await mkdir(snapshotDir, { mode: 0o700 });
  for (const [key, source] of Object.entries(sources)) {
    await writeFile(join(snapshotDir, key + ".json"), JSON.stringify(source), { mode: 0o600, flag: "wx" });
  }
  const sourceEvidence = {
    hashes: proof.hashes, brandHashes: proof.brandHashes,
    brandSources: ["brand-master-list.json", "brand-aliases.json", "brand-master.json"],
    snapshotSha256: sha256(JSON.stringify(sources.ecount)), collectedAt: new Date().toISOString()
  };
  for (const file of [join(snapshotDir, "source-proof.json"), join(runDir, "source-audit.json")]) {
    await writeFile(file, JSON.stringify(sourceEvidence), { mode: 0o600, flag: "wx" });
  }
  return { status: "COLLECTED", ecountAt: raw.ecount.generatedAt,
    sources: Object.fromEntries(Object.entries(sources).map(([key, source]) =>
      [key, { at: source.at, complete: source.completeness === "COMPLETE" }])) };
}

async function runDaily(config, action, server) {
  const runDir = join(config.rootDir, "runs", new Date().toISOString().replace(/[:.]/g, "-"));
  const snapshotDir = join(runDir, "snapshot");
  const exec = promisify(execFile);
  const { stdout: collected } = await exec(process.execPath, [fileURLToPath(import.meta.url), process.argv[2],
    "--collect-worker", server ? "--server" : "--manual", runDir],
    { env: { ...process.env, NEW_COLLECTION_COLLECT_WORKER: "1" }, maxBuffer: 1 << 20 });
  const evidence = JSON.parse(collected);
  if (evidence.status !== "COLLECTED") {
    console.log(collected.trim());
    return;
  }
  const args = [join(here, "run-new-collection-sync.mjs"), "daily", snapshotDir, join(config.rootDir, "backups"), ...(action ? [action] : [])];
  const childEnv = { ...process.env };
  if (server) childEnv.NEW_COLLECTION_LOCAL_PROOF_ROOT = dirname(config.rootDir);
  const { stdout, stderr } = await exec(process.execPath, args, { env: childEnv, maxBuffer: 64 << 20 })
    .catch(error => ({ stdout: error.stdout ?? "", stderr: (error.stderr || error.message) + "\n[exit " + error.code + "]" }));
  await writeFile(join(runDir, "result.txt"), stdout + (stderr ? "\n" + stderr : ""), { mode: 0o600 });
  if (server && stdout.trim()) {
    const result = JSON.parse(stdout);
    const serverSources = { ...evidence.sources, meta: { at: result.metaAt, complete: Boolean(result.metaAt) } };
    console.log(JSON.stringify({ ...result, serverSources, serverEcountAt: evidence.ecountAt }));
  } else if (server && stderr) console.error(stderr.trim());
  else console.log(stdout.trim() || stderr.trim());
  if (stderr) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
