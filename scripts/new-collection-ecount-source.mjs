import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { buildIntelligenceBrandRegistry } from "./intelligence-brand-registry.mjs";
import { join } from "node:path";
import { PRODUCT_MASTER_FILE, productMasterProblem } from "./ecount-product-master.mjs";
import { kstDate, sha256 } from "./new-collection-sync.mjs";

export const ECOUNT_LATEST = "ecount-inventory/latest.json";
export const ECOUNT_DIAGNOSTIC = "ecount-inventory/diagnostic.json";
const paths = [PRODUCT_MASTER_FILE, ECOUNT_DIAGNOSTIC, ECOUNT_LATEST];

export class BrandSourceError extends Error {}

export class EcountSourceError extends Error {
  constructor() { super("ECOUNT source is incomplete, stale, or changed generation"); }
}

// The existing inventory upload pairs diagnostic with the exact bytes of latest.json.
export function bindEcountInventoryUpload(files) {
  const latest = files.find(file => file.relativePath === ECOUNT_LATEST);
  const diagnostic = files.find(file => file.relativePath === ECOUNT_DIAGNOSTIC);
  if (latest && diagnostic) {
    diagnostic.jsonText = JSON.stringify({ ...JSON.parse(diagnostic.jsonText), latestSha256: sha256(latest.jsonText) });
  }
}

export function matchingEcountGeneration(master, diagnostic, now) {
  const time = Date.parse(master?.fetchedAt);
  const finished = Date.parse(diagnostic?.finishedAt);
  const page = diagnostic?.productPagination;
  return !productMasterProblem(master) && master.totalProducts > 0 &&
    Number.isFinite(time) && time <= finished && finished <= now.getTime() &&
    kstDate(time) === kstDate(now) && kstDate(finished) === kstDate(now) &&
    page?.complete === true && page.fetchedAt === master.fetchedAt &&
    page.totalProducts === master.totalProducts && diagnostic.counts?.latestCount === master.totalProducts &&
    /^[a-f0-9]{64}$/.test(diagnostic.latestSha256);
}

async function readBytes(workDir) {
  try { return await Promise.all(paths.map(path => readFile(join(workDir, path)))); }
  catch { throw new EcountSourceError(); }
}

export async function readNewCollectionEcountSource(workDir, now = new Date()) {
  const bytes = await readBytes(workDir);
  const hashes = bytes.map(sha256);
  let master, diagnostic, inventory;
  try { [master, diagnostic, inventory] = bytes.map(value => JSON.parse(value)); }
  catch { throw new EcountSourceError(); }
  if (!matchingEcountGeneration(master, diagnostic, now) || diagnostic.latestSha256 !== hashes[2] ||
      !Array.isArray(inventory) || inventory.length !== master.totalProducts) throw new EcountSourceError();
  const codes = new Set(master.products.map(product => product.productCode));
  if (inventory.some(row => !codes.delete(row?.productCode)) || codes.size) throw new EcountSourceError();
  return { hashes, ecount: { generatedAt: master.fetchedAt, complete: true, total: inventory.length,
    items: inventory.map(row => ({ prodCd: row.productCode, rawProductName: row.productName,
      specification: row.specification ?? null, barcode: row.barcode ?? null, stockQuantity: row.stockQuantity })) } };
}

export async function assertNewCollectionEcountUnchanged(workDir, hashes) {
  if (!Array.isArray(hashes) || hashes.length !== paths.length) throw new EcountSourceError();
  const bytes = await readBytes(workDir);
  if (bytes.some((value, index) => sha256(value) !== hashes[index])) throw new EcountSourceError();
}

const brandPaths = ["intelligence/brand-master-list.json", "intelligence/brand-aliases.json", "brand-master.json"];

export async function readNewCollectionBrands(workDir) {
  const bytes = await Promise.all(brandPaths.map(path => readFile(join(workDir, path))))
    .catch(() => { throw new BrandSourceError("Render brand registry is unavailable"); });
  let brands, aliases, canonical;
  try { [brands, aliases, canonical] = bytes.map(value => JSON.parse(value)); }
  catch { throw new BrandSourceError("Invalid Render brand registry"); }
  const rows = Array.isArray(canonical) ? canonical : canonical?.brands;
  if (!Array.isArray(rows) || !rows.length || !Array.isArray(brands) || !brands.length || !Array.isArray(aliases) || !aliases.length) {
    throw new BrandSourceError("Incomplete Render brand registry");
  }
  let expected;
  try { expected = buildIntelligenceBrandRegistry(rows); }
  catch { throw new BrandSourceError("Approved canonical brands are invalid"); }
  if (!isDeepStrictEqual(brands, expected.brands) || !isDeepStrictEqual(aliases, expected.aliases)) {
    throw new BrandSourceError("Render brand registry differs from approved canonical brands");
  }
  return { brands, aliases, brandHashes: bytes.map(sha256) };
}

export async function assertNewCollectionSourcesUnchanged(workDir, hashes, brandHashes) {
  await assertNewCollectionEcountUnchanged(workDir, hashes);
  if (!Array.isArray(brandHashes) || brandHashes.length !== brandPaths.length) throw new BrandSourceError("Brand source proof missing");
  const bytes = await Promise.all(brandPaths.map(path => readFile(join(workDir, path))));
  if (bytes.some((value, index) => sha256(value) !== brandHashes[index])) throw new BrandSourceError("Brand source changed during collection");
}
