// NEW COLLECTION daily run: collect today's sources (read-only), build the snapshot, then hand it to the existing
// runner (run-new-collection-sync.mjs daily). Writes happen only inside that runner, behind NEW_COLLECTION_AUTOSYNC=on,
// the verified initial marker and the Render route's own switch (NEW_COLLECTION_META_WRITES=on).
// Usage: node scripts/run-new-collection-daily.mjs CONFIG_JSON [--apply]
// CONFIG_JSON (private, outside the repository): { rootDir, discountWorkbook, approvedCarnetFile, reviewedBrandsFile,
//   brandListFile, brandAliasesFile }. Backups and the initial marker live in rootDir/backups.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { collectGarage } from "./collect-new-collection-garage.mjs";
import { kstDate } from "./new-collection-sync.mjs";
import { prepareSources, readDiscountWorkbook } from "./prepare-new-collection-sources.mjs";
import { loadEnv, renderAuthHeaders, renderBaseUrl } from "./upload-work-snapshots-to-render.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// Every Render read is a GET; `get(path)` returns parsed JSON or throws.
export async function collectRawSources({ get, fetchPage, wait, now = new Date() }) {
  const today = kstDate(now);
  const pending = await get("/api/pending-brands");
  const ecountAt = pending?.provenance?.ecountProductsAt;
  // The Render write route refuses a product master that is not from today (KST); stop here with the same reason.
  if (!ecountAt || kstDate(new Date(ecountAt)) !== today) throw new Error("ECOUNT_STALE: production product master " + (ecountAt ?? "missing"));
  const inventory = await get("/api/inventory/overview");
  if (!Array.isArray(inventory?.items) || inventory.itemsTotal !== inventory.items.length) throw new Error("ECOUNT inventory incomplete");
  const ecount = { generatedAt: ecountAt, complete: true, total: inventory.items.length,
    items: inventory.items.map(i => ({ prodCd: i.prodCd, rawProductName: i.rawProductName, specification: i.specification ?? null,
      barcode: i.barcode ?? null, stockQuantity: i.stockQuantity })) };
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
  const [configFile, action] = process.argv.slice(2);
  if (!configFile || ![undefined, "--apply"].includes(action)) throw new Error("Usage: node scripts/run-new-collection-daily.mjs CONFIG_JSON [--apply]");
  const config = JSON.parse(await readFile(configFile, "utf8"));
  const env = await loadEnv();
  const base = renderBaseUrl(env), headers = renderAuthHeaders(env);
  const get = async path => {
    for (let attempt = 1; ; attempt++) {
      const r = await fetch(base + path, { headers, redirect: "error", signal: AbortSignal.timeout(120000) });
      const body = await r.json().catch(() => null);
      if (r.ok && body && !body.error) return body;
      if (attempt >= 5) throw new Error(`Render GET ${path.split("?")[0]}: HTTP ${r.status}`);
      await new Promise(res => setTimeout(res, 5000 * attempt));
    }
  };
  const fetchPage = async page => {
    const r = await fetch(`https://samplas.co.kr/product/list.html?cate_no=425&sort_method=5&page=${page}`,
      { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30000) });
    if (r.status !== 200) throw new Error(`Garage page ${page}: HTTP ${r.status}`);
    return r.text();
  };
  const json = async file => JSON.parse(await readFile(file, "utf8"));
  const runDir = join(config.rootDir, "runs", new Date().toISOString().replace(/[:.]/g, "-"));
  const snapshotDir = join(runDir, "snapshot");
  await mkdir(runDir, { recursive: true, mode: 0o700 });
  const raw = await collectRawSources({ get, fetchPage });
  const sources = await prepareSources({ ...raw, approvedCarnet: await json(config.approvedCarnetFile),
    discount: await readDiscountWorkbook(config.discountWorkbook), brandList: await json(config.brandListFile),
    brandAliases: await json(config.brandAliasesFile), reviewedBrands: await json(config.reviewedBrandsFile) });
  await mkdir(snapshotDir, { mode: 0o700 });
  for (const [key, source] of Object.entries(sources)) {
    await writeFile(join(snapshotDir, key + ".json"), JSON.stringify(source), { mode: 0o600, flag: "wx" });
  }
  const args = [join(here, "run-new-collection-sync.mjs"), "daily", snapshotDir, join(config.rootDir, "backups"), ...(action ? [action] : [])];
  const { stdout, stderr } = await promisify(execFile)(process.execPath, args, { env: process.env, maxBuffer: 64 << 20 })
    .catch(error => ({ stdout: error.stdout ?? "", stderr: (error.stderr || error.message) + "\n[exit " + error.code + "]" }));
  await writeFile(join(runDir, "result.txt"), stdout + (stderr ? "\n" + stderr : ""), { mode: 0o600 });
  console.log(stdout.trim() || stderr.trim());
  if (stderr) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
