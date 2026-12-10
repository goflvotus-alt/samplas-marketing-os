import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { mkdir, readFile, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const catalogId = "593883097881439";
export const productSetId = "648461198260362";
export const sha256 = text => createHash("sha256").update(text).digest("hex");
const group = "retailer_product_group_id";
const inStock = "in stock";
export const isSeason263 = code => typeof code === "string" && /^[A-Z0-9]{3}263[A-Z]{2}\d+$/.test(code);
const productNumber = value => typeof value === "string" && /^[1-9]\d*$/.test(value);
const positive = values => ({ [group]: { is_any: values } });
const branch = ids => ({ and: [positive(ids), { availability: { eq: inStock } }] });

function originalShape(filter) {
  const ids = filter?.and?.[0]?.[group]?.is_any;
  return Array.isArray(ids) && ids.every(productNumber) &&
    Array.isArray(filter?.and?.[1]?.not?.or) && filter.and.length === 2;
}

export function filterParts(raw) {
  const filter = JSON.parse(raw);
  if (originalShape(filter)) return { original: filter, added: [] };
  const [original, addition] = filter.or ?? [];
  const added = addition?.and?.[0]?.[group]?.is_any;
  if (!originalShape(original) || !Array.isArray(added) || !added.every(productNumber) ||
      !isDeepStrictEqual(filter, { or: [original, branch(added)] })) {
    throw new Error("Unrecognized NEW COLLECTION filter");
  }
  return { original, added };
}

export function appendVerifiedNumbers(raw, numbers) {
  const { original, added } = filterParts(raw);
  if (!numbers.every(productNumber)) throw new Error("Invalid product number");
  const next = [...new Set([...added, ...numbers])];
  if (next.length === added.length) return raw;
  const filter = JSON.stringify({ or: [original, branch(next)] });
  if (Buffer.byteLength(filter) > 500 * 1024) throw new Error("Filter exceeds 500 KiB");
  return filter;
}

// One approval binds the live filter it replaces, the new filter, every expected option and the inputs it was
// planned from. The Render write route recomputes it from the same values, so a reviewed SHA cannot be replayed.
export function approvalSha256({ mode, runDate, currentFilter, filter, expected, approvedSha256 = null, sourcesSha256 = null }) {
  return sha256(JSON.stringify([mode, runDate, currentFilter, filter, [...expected].sort(), approvedSha256, sourcesSha256]));
}

export function kstDate(value) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(value);
}

export function compareMembers(before, expected, actual) {
  const diff = (left, right) => [...left].filter(id => !right.has(id));
  const removed = diff(before, actual);
  const missing = diff(expected, actual);
  const unexpected = diff(actual, expected);
  return { removed, missing, unexpected, ok: !removed.length && !missing.length && !unexpected.length };
}

function members(rows) {
  if (!Array.isArray(rows)) throw new Error("Missing Meta membership");
  const result = new Set();
  for (const row of rows) {
    if (typeof row.id !== "string" || !row.id || result.has(row.id)) {
      throw new Error("Invalid or duplicate Meta option ID");
    }
    result.add(row.id);
  }
  return result;
}

function index(rows, key) {
  const result = new Map();
  for (const row of rows) {
    const value = row[key];
    if (!result.has(value)) result.set(value, []);
    result.get(value).push(row);
  }
  return result;
}

export function planNewCollection(sources, { now = new Date(), mode = "daily", approvedProducts } = {}) {
  for (const key of ["ecount", "cafe24", "meta", "garage", "discount", "policy"]) {
    const source = sources[key];
    const time = Date.parse(source?.at);
    if (source?.completeness !== "COMPLETE" || !Number.isFinite(time) ||
        time > now.getTime() || kstDate(time) !== kstDate(now) ||
        (key !== "meta" && !Array.isArray(source.rows))) {
      throw new Error("Missing, stale or PARTIAL source: " + key);
    }
  }
  const { ecount, cafe24, meta, garage, discount, policy } = sources;
  if (garage.rows.some(row => !productNumber(row?.productNo)) ||
      discount.rows.some(row => typeof row?.code !== "string" || !row.code ||
        typeof row.applied !== "boolean")) {
    throw new Error("Invalid garage or discount snapshot");
  }
  const { added } = filterParts(meta.filter);
  const catalogOptions = members(meta.rows);
  if ([...members(meta.current)].some(id => !catalogOptions.has(id))) {
    throw new Error("Current set contains options missing from the catalog snapshot");
  }
  const existing = new Set([...added, ...meta.current.map(row => row[group])]);
  const cafeByNumber = index(cafe24.rows, "productNo");
  const cafeByIdentity = index(cafe24.rows, "identityKey");
  const codes = index(ecount.rows, "code");
  const byProduct = index(ecount.rows, "productNo");
  const metaGroups = index(meta.rows, group);
  const brandRules = index(policy.rows, "brandCode");
  const garageNumbers = new Set(garage.rows.map(row => row.productNo));
  const discountedCodes = new Set(discount.rows.filter(row => row.applied).map(row => row.code));
  const candidates = [];
  const holds = [];
  const expected = members(meta.current);
  for (const [id, matches] of byProduct) {
    if (!productNumber(id) || existing.has(id)) continue;
    const [product] = cafeByNumber.get(id) ?? [];
    const options = metaGroups.get(id) ?? [];
    const rules = brandRules.get(product?.brandCode) ?? [];
    const [rule] = rules;
    const season263 = row => isSeason263(row.code);
    const carnet = product?.brandCode === "B00000KU" &&
      Array.isArray(rule?.approvedProductNumbers) && rule.approvedProductNumbers.includes(id);
    let reason;
    if (!matches.some(row => season263(row) || /^POP263/.test(row.code))) continue;
    if (matches.some(row => !season263(row) || row.exact !== true || row.consignment !== false ||
        row.code.startsWith("POP263") || codes.get(row.code).length !== 1)) reason = "ECOUNT_MATCH_OR_SEASON";
    else if (!product?.identityKey || !product.brandCode || cafeByNumber.get(id).length !== 1 ||
        cafeByIdentity.get(product.identityKey).length !== 1) reason = "CAFE24_MATCH";
    else if (rules.length !== 1 || rule.conflict !== false ||
        (!carnet && (rule.master !== "WHOLESALE" ||
          ![null, "WHOLESALE"].includes(rule.commercial)))) reason = "BRAND_POLICY";
    // No commercial-policy row: only an operator-reviewed brand counts (a brand-new master entry such as GINZI does not).
    else if (!carnet && rule.reviewed !== true) reason = "BRAND_UNREVIEWED";
    // ECOUNT must show stock for this product right now; unknown or zero stock never qualifies.
    else if (!matches.some(row => Number.isFinite(row.stock) && row.stock > 0)) reason = "ECOUNT_STOCK";
    else if (product.display !== true || product.selling !== true || product.soldOut !== false) reason = "CAFE24_STATUS";
    else if (garageNumbers.has(id) || matches.some(row => discountedCodes.has(row.code))) reason = "GARAGE";
    else if (options.some(row => row.productNo !== id) ||
        !options.some(row => row.availability === inStock)) reason = "META_MATCH_OR_STOCK";
    if (reason) {
      holds.push({ productNo: id, reason });
      continue;
    }
    candidates.push(id);
    for (const option of options) if (option.availability === inStock) expected.add(option.id);
  }
  candidates.sort();
  // The first application is a fixed, operator-approved list: the fresh plan must reproduce it exactly.
  let approvedSha256 = null, listMismatch = null;
  if (mode === "initial") {
    if (!Array.isArray(approvedProducts) || !approvedProducts.length || !approvedProducts.every(productNumber) ||
        new Set(approvedProducts).size !== approvedProducts.length) throw new Error("Initial run needs the approved product list");
    const approvedSorted = [...approvedProducts].sort();
    approvedSha256 = sha256(JSON.stringify(approvedSorted));
    const planned = new Set(candidates), wanted = new Set(approvedSorted);
    const notPlanned = approvedSorted.filter(id => !planned.has(id));
    const notApproved = candidates.filter(id => !wanted.has(id));
    if (notPlanned.length || notApproved.length) {
      listMismatch = { notPlanned: notPlanned.map(id => holds.find(h => h.productNo === id) ?? { productNo: id, reason: "NOT_A_CANDIDATE" }), notApproved };
    }
  }
  const filter = appendVerifiedNumbers(meta.filter, candidates);
  const runDate = kstDate(now);
  // Every non-Meta input as read: any change between the reviewed dry-run and the locked re-plan changes the approval.
  const sourcesSha256 = sha256(JSON.stringify(["ecount", "cafe24", "garage", "discount", "policy"].map(key => [key, sources[key].at, sources[key].rows])));
  const approval = approvalSha256({ mode, runDate, currentFilter: meta.filter, filter, expected, approvedSha256, sourcesSha256 });
  return { runDate, candidates, holds, filter, expected, approval, approvedSha256, sourcesSha256, listMismatch,
    status: listMismatch ? "LIST_MISMATCH" : candidates.length > 50 ? "APPROVAL_REQUIRED" : candidates.length ? "READY" : "NO_CHANGES" };
}

export async function runNewCollection({
  collect, meta, backupDir, mode = "daily", apply = false, approval, approvedProducts,
  env = process.env
}) {
  if (!["initial", "daily"].includes(mode)) throw new Error("Invalid run mode");
  const plan = planNewCollection(await collect(), { mode, approvedProducts });
  if (!apply || plan.status === "NO_CHANGES" || plan.status === "LIST_MISMATCH") return plan;
  const initialMarker = join(backupDir, productSetId + ".initial-verified");
  const initialCompleted = await readFile(initialMarker, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  const enabled = mode === "initial" ? env.NEW_COLLECTION_INITIAL === "on"
    : env.NEW_COLLECTION_AUTOSYNC === "on" && Boolean(initialCompleted);
  if (!enabled) return { ...plan, status: "OFF" };
  if ((mode === "initial" || plan.status === "APPROVAL_REQUIRED") && approval !== plan.approval) {
    return { ...plan, status: "APPROVAL_REQUIRED" };
  }
  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  const lock = join(backupDir, productSetId + ".lock");
  await mkdir(lock, { mode: 0o700 });
  try {
    if (mode === "initial" && await readFile(initialMarker, "utf8").catch(error => {
      if (error.code !== "ENOENT") throw error;
      return "";
    })) throw new Error("Initial application already verified");
    const dailyMarker = join(backupDir, productSetId + "." + plan.runDate + ".attempt");
    // Recollect inside the lock so any changed evidence invalidates the earlier plan.
    const sources = await collect();
    const fresh = planNewCollection(sources, { mode, approvedProducts });
    if (fresh.listMismatch || fresh.approval !== plan.approval) throw new Error("Dry-run changed");
    const before = await meta.readSet();
    const baseline = members(before.rows);
    if (before.filter !== sources.meta.filter ||
        !isDeepStrictEqual(baseline, members(sources.meta.current))) throw new Error("Live set changed");
    const preview = members(await meta.preview(fresh.filter));
    const preflight = compareMembers(baseline, fresh.expected, preview);
    if (!preflight.ok) throw new Error("Meta filter preview diverged");
    const finalRead = await meta.readSet();
    if (finalRead.filter !== before.filter || !isDeepStrictEqual(members(finalRead.rows), baseline)) {
      throw new Error("Live set changed after preview");
    }
    const backup = join(backupDir, Date.now() + "-" + sha256(before.filter) + ".json");
    await writeFile(backup, JSON.stringify({
      catalogId, productSetId, filter: before.filter, sha256: sha256(before.filter),
      proposedSha256: sha256(fresh.filter), baseline: [...baseline], approval: fresh.approval
    }), { mode: 0o600, flag: "wx", flush: true });
    // One attempted write per KST day across both modes keeps the daily cap cumulative.
    await writeFile(dailyMarker, backup, { mode: 0o600, flag: "wx", flush: true });
    try {
      await meta.writeFilter(fresh.filter, { ...fresh, mode, currentFilter: before.filter });
      const after = await meta.readSet();
      const comparison = compareMembers(baseline, fresh.expected, members(after.rows));
      if (!comparison.ok || !isDeepStrictEqual(JSON.parse(after.filter), JSON.parse(fresh.filter))) {
        return { status: "VERIFY_FAILED", backup, comparison, lock };
      }
      if (mode === "initial") {
        await writeFile(initialMarker, backup, { mode: 0o600, flag: "wx", flush: true });
      }
      await rmdir(lock);
      return { status: "VERIFIED", backup, comparison };
    } catch (error) {
      return { status: "VERIFY_FAILED", backup, lock, error: error.message };
    }
  } catch (error) {
    await rmdir(lock);
    throw error;
  }
}
