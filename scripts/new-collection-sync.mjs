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
  const parsed = JSON.parse(raw);
  const excluded = parsed?.and?.[1]?.not?.[group]?.is_any;
  let filter = parsed;
  if (excluded !== undefined) {
    if (!Array.isArray(excluded) || !excluded.length || !excluded.every(productNumber) ||
        new Set(excluded).size !== excluded.length ||
        !isDeepStrictEqual(parsed, { and: [parsed.and[0], { not: positive(excluded) }] })) {
      throw new Error("Unrecognized NEW COLLECTION exclusion");
    }
    filter = parsed.and[0];
  }
  if (originalShape(filter)) return { original: filter, added: [], excluded: excluded ?? [] };
  const [original, addition] = filter.or ?? [];
  const added = addition?.and?.[0]?.[group]?.is_any;
  if (!originalShape(original) || !Array.isArray(added) || !added.every(productNumber) ||
      !isDeepStrictEqual(filter, { or: [original, branch(added)] })) {
    throw new Error("Unrecognized NEW COLLECTION filter");
  }
  return { original, added, excluded: excluded ?? [] };
}

export function includedProductNumbers({ original, added }) {
  return new Set([...original.and[0][group].is_any, ...added]);
}

export function additionFilter(ids) {
  return branch(ids);
}

export function appendVerifiedNumbers(raw, numbers, exclusions = []) {
  const { original, added, excluded } = filterParts(raw);
  if (![...numbers, ...exclusions].every(productNumber)) throw new Error("Invalid product number");
  const next = [...new Set([...added, ...numbers])];
  const drops = [...new Set([...excluded, ...exclusions])];
  if (next.length === added.length && drops.length === excluded.length) return raw;
  const base = next.length ? { or: [original, branch(next)] } : original;
  const filter = JSON.stringify(drops.length ? { and: [base, { not: positive(drops) }] } : base);
  if (Buffer.byteLength(filter) > 500 * 1024) throw new Error("Filter exceeds 500 KiB");
  return filter;
}

export function activeSeasons(day) {
  const year = Number(day.slice(0, 4));
  const label = (year, term) => String(year % 100).padStart(2, "0") + term;
  return Number(day.slice(5, 7)) < 7
    ? [label(year, 1), label(year - 1, 3)]
    : [label(year, 3), label(year, 1)];
}

// The season right after the current one (Dec 2026 -> 271): new products registered ahead of their season may join.
// Only this one season; anything later is held as SEASON_NOT_ACTIVE.
export function nextSeason(day) {
  const year = Number(day.slice(0, 4));
  return Number(day.slice(5, 7)) < 7 ? String(year % 100).padStart(2, "0") + "3" : String((year + 1) % 100).padStart(2, "0") + "1";
}

// Finer, non-overlapping cause for every hold (reason stays as before for existing readers).
const holdCause = {
  BRAND_UNREVIEWED: "BRAND_UNREVIEWED", BRAND_POLICY: "SOURCING_UNVERIFIED", SIX_MONTHS_ELAPSED: "SIX_MONTHS_ELAPSED",
  CAFE24_MATCH_OR_RELISTING: "CAFE24_MATCH_FAILED", CAFE24_REGISTRATION_UNKNOWN: "CAFE24_MATCH_FAILED",
  CAFE24_STATUS: "CAFE24_NOT_SELLABLE", GARAGE: "GARAGE", META_AD_ELIGIBILITY: "META_AD_ELIGIBILITY"
};

function barcodeSeason(barcode) {
  return typeof barcode === "string" && !barcode.startsWith("POP")
    ? /^[A-Z0-9]{3}(\d{3})[A-Z]{2}\d+$/.exec(barcode)?.[1] : undefined;
}

export function registrationWindow(value, today) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const stamp = Date.parse(value);
  const civil = Date.parse(value.slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(stamp) || !Number.isFinite(civil) || new Date(civil).toISOString().slice(0, 10) !== value.slice(0, 10)) return null;
  const registered = kstDate(stamp);
  if (registered > today) return null;
  const [y, m, d] = registered.split("-").map(Number);
  const last = new Date(Date.UTC(y, m + 6, 0)).getUTCDate();
  const expires = new Date(Date.UTC(y, m + 5, Math.min(d, last))).toISOString().slice(0, 10);
  return { registered, expires };
}

// One approval binds the live filter it replaces, the new filter, every expected option and the inputs it was
// planned from. The Render write route recomputes it from the same values, so a reviewed SHA cannot be replayed.
export function approvalSha256({ mode, runDate, currentFilter, filter, expected, approvedSha256 = null, sourcesSha256 = null, excludedProducts = [], excludedOptions = [] }) {
  const input = [mode, runDate, currentFilter, filter, [...expected].sort(), approvedSha256, sourcesSha256];
  if (excludedProducts.length || excludedOptions.length) input.push([...excludedProducts].sort(), [...excludedOptions].sort());
  return sha256(JSON.stringify(input));
}

// STEP 10-B: an operator-reviewed target, independent of when the sources were read (sourcesSha256 carries the
// read times, so the approval changes on every collection). Binds the KST run date, the live filter, every current,
// added, excluded and expected option and every added and excluded product number, each sorted.
export function targetSha256({ runDate, currentFilter, current, candidates, additionOptions, excludedProducts, excludedOptions, expected }) {
  const sorted = values => [...values].sort();
  return sha256(JSON.stringify(["new-collection-target-v1", runDate, sha256(currentFilter), sorted(current), sorted(candidates),
    sorted(additionOptions), sorted(excludedProducts), sorted(excludedOptions), sorted(expected)]));
}

// A run is pinned by NEW_COLLECTION_TARGET_SHA256 being present (even empty), in any mode, or in daily mode by the
// explicit argument; for initial that argument is the approval SHA and never a target. Both given must agree.
// An empty, invalid or conflicting pin stays a pin (never undefined), so it fails closed; non-daily pins are refused.
export function pinnedTarget(mode, argument, env) {
  const present = Object.hasOwn(env, "NEW_COLLECTION_TARGET_SHA256");
  const fromEnv = present ? String(env.NEW_COLLECTION_TARGET_SHA256 ?? "") : undefined;
  if (mode !== "daily") argument = undefined;
  if (argument === undefined && !present) return undefined;
  if (argument !== undefined && fromEnv !== undefined && argument !== fromEnv) return "";
  return argument ?? fromEnv ?? "";
}

export function kstDate(value) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(value);
}

export function compareMembers(before, expected, actual, allowed = []) {
  const diff = (left, right) => [...left].filter(id => !right.has(id));
  const approved = new Set(allowed);
  const removed = diff(before, actual).filter(id => !approved.has(id));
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
  const parts = filterParts(meta.filter);
  const catalogOptions = members(meta.rows);
  if ([...members(meta.current)].some(id => !catalogOptions.has(id))) {
    throw new Error("Current set contains options missing from the catalog snapshot");
  }
  const currentGroups = index(meta.current, group);
  const excluded = new Set(parts.excluded);
  // A filter-listed group can have no live options while it is sold out or absent from the feed.
  const added = new Set(parts.added);
  const listed = mode === "daily" ? includedProductNumbers(parts) : added;
  const cafeByNumber = index(cafe24.rows, "productNo");
  const cafeByIdentity = index(cafe24.rows, "identityKey");
  const codes = index(ecount.rows, "code");
  const byProduct = index(ecount.rows, "productNo");
  const metaGroups = index(meta.rows, group);
  const brandRules = index(policy.rows, "brandCode");
  const garageNumbers = new Set(garage.rows.map(row => row.productNo));
  const discountedCodes = new Set(discount.rows.filter(row => row.applied).map(row => row.code));
  const candidates = [];
  const additions = [];
  const removals = [];
  const holds = [];
  const expected = members(meta.current);
  const runDate = kstDate(now);
  const seasons = activeSeasons(runDate);
  const entrySeasons = [...seasons, nextSeason(runDate)];
  for (const id of new Set([...currentGroups.keys(), ...listed, ...byProduct.keys()])) {
    if (!productNumber(id) || excluded.has(id)) continue;
    const current = currentGroups.get(id) ?? [];
    const matches = byProduct.get(id) ?? [];
    const [product] = cafeByNumber.get(id) ?? [];
    const options = metaGroups.get(id) ?? [];
    const soldOut = product?.soldOut === true ||
      (options.length > 0 && options.every(row => row.availability === "out of stock"));
    const existing = current.length > 0 || added.has(id) || (listed.has(id) && soldOut);
    const rules = brandRules.get(product?.brandCode) ?? [];
    const [rule] = rules;
    const tags = new Set(matches.map(row => barcodeSeason(row.barcode)));
    const [season] = tags;
    const seasonOf = row => row.barcode?.startsWith("POP") ? row.barcode.slice(3, 6) : barcodeSeason(row.barcode);
    if (!existing && !matches.some(row => entrySeasons.includes(seasonOf(row)))) {
      // Past seasons stay silent (thousands of old rows); a linked product from a later season is recorded.
      const later = matches.map(seasonOf).filter(tag => /^\d{3}$/.test(tag ?? "") && tag > entrySeasons.at(-1));
      if (!later.length) continue;
      holds.push({ productNo: id, brandCode: product?.brandCode ?? null, name: product?.name ?? null, barcodes: [...new Set(matches.map(row => row.barcode).filter(Boolean))].sort(),
        season: [...new Set(later)].length === 1 ? later[0] : null, registered: null, expires: null, current: false, reason: "ECOUNT_MATCH_OR_SEASON", cause: "SEASON_NOT_ACTIVE" });
      continue;
    }
    const carnet = product?.brandCode === "B00000KU" &&
      Array.isArray(rule?.approvedProductNumbers) && rule.approvedProductNumbers.includes(id);
    const date = registrationWindow(product?.createdDate, runDate);
    const detail = { productNo: id, brandCode: product?.brandCode ?? null, name: product?.name ?? options[0]?.name ?? null,
      barcodes: [...new Set(matches.map(row => row.barcode).filter(Boolean))].sort(),
      season: tags.size === 1 ? season ?? null : null, registered: date?.registered ?? null, expires: date?.expires ?? null };
    let reason, cause;
    if (!product?.identityKey || !product.brandCode || cafeByNumber.get(id).length !== 1 ||
        cafeByIdentity.get(product.identityKey).length !== 1) reason = "CAFE24_MATCH_OR_RELISTING";
    else if (!date || product.registrationConflict === true) reason = "CAFE24_REGISTRATION_UNKNOWN";
    else if (tags.size !== 1 || !season || matches.some(row => row.exact !== true ||
        codes.get(row.code).length !== 1 || barcodeSeason(row.code) !== season)) [reason, cause] = ["ECOUNT_MATCH_OR_SEASON", "ECOUNT_MATCH_FAILED"];
    else if (options.some(row => row.productNo !== id)) [reason, cause] = ["META_MATCH_OR_STOCK", "META_MATCH_FAILED"];
    else if (existing && date.expires <= runDate) {
      removals.push({ ...detail, reason: "SIX_MONTHS_ELAPSED", optionIds: current.map(row => row.id) });
      for (const row of current) expected.delete(row.id);
      continue;
    } else if (existing && (current.length || added.has(id))) continue;
    else if (date.expires <= runDate) reason = "SIX_MONTHS_ELAPSED";
    else if (!entrySeasons.includes(season)) [reason, cause] = ["ECOUNT_MATCH_OR_SEASON", "SEASON_NOT_ACTIVE"];
    else if (matches.some(row => row.consignment !== false)) [reason, cause] = ["ECOUNT_MATCH_OR_SEASON", "SOURCING_UNVERIFIED"];
    else if (rules.length !== 1 || rule.conflict !== false ||
        (!carnet && (rule.master !== "WHOLESALE" || ![null, "WHOLESALE"].includes(rule.commercial)))) reason = "BRAND_POLICY";
    else if (!carnet && rule.reviewed !== true) reason = "BRAND_UNREVIEWED";
    else if (product.display !== true || product.selling !== true || product.soldOut !== false) reason = "CAFE24_STATUS";
    else if (garageNumbers.has(id) || matches.some(row => discountedCodes.has(row.code))) reason = "GARAGE";
    else {
      const stock = options.filter(row => row.availability === inStock);
      if (!stock.length) [reason, cause] = ["META_MATCH_OR_STOCK", options.length ? "META_OUT_OF_STOCK" : "META_CATALOG_MISSING"];
      else if (stock.some(row => row.eligible !== true)) reason = "META_AD_ELIGIBILITY";
      else {
        candidates.push(id);
        additions.push({ ...detail, reason: "VERIFIED_NEW_PRODUCT", optionIds: stock.map(row => row.id) });
        for (const row of stock) expected.add(row.id);
        continue;
      }
    }
    holds.push({ ...detail, current: !!current.length, reason, cause: cause ?? holdCause[reason] });
  }
  candidates.sort();
  const excludedProducts = removals.map(row => row.productNo).sort();
  const excludedOptions = removals.flatMap(row => row.optionIds).sort();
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
  const filter = appendVerifiedNumbers(meta.filter, candidates, excludedProducts);
  // Every non-Meta input as read: any change between the reviewed dry-run and the locked re-plan changes the approval.
  const sourcesSha256 = sha256(JSON.stringify(["ecount", "cafe24", "garage", "discount", "policy"].map(key => [key, sources[key].at, sources[key].rows])));
  const approval = approvalSha256({ mode, runDate, currentFilter: meta.filter, filter, expected, approvedSha256, sourcesSha256, excludedProducts, excludedOptions });
  const target = targetSha256({ runDate, currentFilter: meta.filter, current: members(meta.current), candidates,
    additionOptions: additions.flatMap(row => row.optionIds), excludedProducts, excludedOptions, expected });
  return { runDate, metaAt: sources.meta.at, seasons, candidates, additions, removals, holds, filter, expected, approval, targetSha256: target, approvedSha256, sourcesSha256, listMismatch, excludedProducts, excludedOptions,
    status: listMismatch ? "LIST_MISMATCH" : candidates.length || excludedProducts.length ? "READY" : "NO_CHANGES" };
}

export async function runNewCollection({
  collect, meta, backupDir, mode = "daily", apply = false, approval, approvedProducts, target,
  env = process.env
}) {
  if (!["initial", "daily"].includes(mode)) throw new Error("Invalid run mode");
  const plan = planNewCollection(await collect(), { mode, approvedProducts });
  // A pinned run (any target value given, even empty) writes only the exact reviewed target and never falls back to
  // an unpinned daily write. Without a target the scheduled daily run is unchanged.
  if (apply && target !== undefined && (mode !== "daily" || !/^[0-9a-f]{64}$/.test(target) || target !== plan.targetSha256)) {
    return { ...plan, status: "TARGET_MISMATCH" };
  }
  if (!apply || plan.status === "NO_CHANGES" || plan.status === "LIST_MISMATCH") return plan;
  const initialMarker = join(backupDir, productSetId + ".initial-verified");
  const initialCompleted = await readFile(initialMarker, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  const enabled = mode === "initial" ? env.NEW_COLLECTION_INITIAL === "on"
    : env.NEW_COLLECTION_AUTOSYNC === "on" && Boolean(initialCompleted);
  if (!enabled) return { ...plan, status: "OFF" };
  if (mode === "initial" && approval !== plan.approval) {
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
    // Recollect inside the lock so any changed evidence invalidates the earlier plan.
    const sources = await collect();
    const fresh = planNewCollection(sources, { mode, approvedProducts });
    if (fresh.listMismatch || fresh.approval !== plan.approval ||
        (target !== undefined && fresh.targetSha256 !== target)) throw new Error("Dry-run changed");
    const before = await meta.readSet();
    const baseline = members(before.rows);
    if (before.filter !== sources.meta.filter ||
        !isDeepStrictEqual(baseline, members(sources.meta.current))) throw new Error("Live set changed");
    const preview = members(await meta.preview(fresh.filter, { ...fresh, currentFilter: before.filter }));
    const preflight = compareMembers(baseline, fresh.expected, preview, fresh.excludedOptions);
    if (!preflight.ok) throw new Error("Meta filter preview diverged");
    const finalRead = await meta.readSet();
    if (finalRead.filter !== before.filter || !isDeepStrictEqual(members(finalRead.rows), baseline)) {
      throw new Error("Live set changed after preview");
    }
    const backup = join(backupDir, Date.now() + "-" + sha256(before.filter) + ".json");
    await writeFile(backup, JSON.stringify({
      catalogId, productSetId, filter: before.filter, sha256: sha256(before.filter),
      proposedSha256: sha256(fresh.filter), baseline: [...baseline], approval: fresh.approval, excludedProducts: fresh.excludedProducts, excludedOptions: fresh.excludedOptions
    }), { mode: 0o600, flag: "wx", flush: true });
    // Keep a separate attempt record for each verified preflight and its backup.
    await writeFile(backup + ".attempt", backup, { mode: 0o600, flag: "wx", flush: true });
    try {
      await meta.writeFilter(fresh.filter, { ...fresh, mode, currentFilter: before.filter });
      const after = await meta.readSet();
      const comparison = compareMembers(baseline, fresh.expected, members(after.rows), fresh.excludedOptions);
      if (!comparison.ok || !isDeepStrictEqual(JSON.parse(after.filter), JSON.parse(fresh.filter))) {
        return { status: "VERIFY_FAILED", backup, comparison, lock };
      }
      if (mode === "initial") {
        await writeFile(initialMarker, backup, { mode: 0o600, flag: "wx", flush: true });
      }
      await rmdir(lock);
      return { status: "VERIFIED", backup, comparison, metaAt: fresh.metaAt, additions: fresh.additions,
        excludedProducts: fresh.excludedProducts, excludedOptions: fresh.excludedOptions, holds: fresh.holds };
    } catch (error) {
      return { status: "VERIFY_FAILED", backup, lock, error: error.message };
    }
  } catch (error) {
    await rmdir(lock);
    throw error;
  }
}
