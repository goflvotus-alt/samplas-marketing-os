// META CATALOG INTEGRITY — read-only comparison of Cafe24 products, the Meta catalog and live ads.
// Every transport is injected (Graph GET, one Cafe24 catalog page, HTTP fetch for landing checks), so this
// module never deletes, edits or publishes anything. It only reports and builds a product-set filter
// that a person can apply by hand.
import { diagnoseAdLanding, CREATIVE_FIELDS } from "./meta-landing-diagnostics.mjs";

export const VERSION = 1;
// Current Cafe24 → Meta sync format: retailer_id "<product_no>.<variant code>", URL carrying the Cafe24 channel code.
export const STANDARD_RETAILER_ID = /^\d+\.P[0-9A-Z]+$/;
export const STANDARD_URL_MARK = "cafe_mkt=gmpfbe_ct";
export const SITE_HOST = /(^|\.)samplas\.co\.kr$/i;
export const ISSUE_TYPES = ["DELETED_REMAINING", "STATUS_MISMATCH", "LANDING_ERROR", "DUPLICATE", "LEGACY_ID"];
export const CATALOG_ITEM_FIELDS = "id,retailer_id,retailer_product_group_id,name,availability,url";
export const AD_TRACKING_FIELDS = `id,name,effective_status,created_time,campaign{id,name},adset{id,name,end_time},creative{${CREATIVE_FIELDS},product_set_id,call_to_action}`;
const LIVE_STATUSES = new Set(["ACTIVE", "PENDING_REVIEW", "IN_PROCESS", "WITH_ISSUES", "PREAPPROVED"]);
const ID_MACROS = { utm_campaign: "{{campaign.id}}", utm_term: "{{adset.id}}", utm_content: "{{ad.id}}" };

// ---------- transport guards: per-call timeout, throttle retry ----------

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Meta throttling codes (app, user, page, custom, ads-management BUC) and HTTP 429/5xx are retried with backoff.
export function isRetryableError(error) {
  const code = Number(error?.code), status = Number(error?.status);
  return [4, 17, 32, 341, 613].includes(code) || (code >= 80000 && code <= 80014) || status === 429 || status >= 500 || error?.name === "TimeoutError";
}
export async function guardedCall(fn, { timeoutMs = 60000, tries = 3, backoffMs = 5000, sleep = defaultSleep } = {}) {
  for (let attempt = 1; ; attempt++) {
    let timer;
    try {
      // The underlying request cannot always be aborted; the timeout bounds how long the run waits for it.
      return await Promise.race([fn(), new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(`Call timed out after ${timeoutMs}ms`), { name: "TimeoutError" })), timeoutMs); })]);
    } catch (error) {
      if (attempt >= tries || !isRetryableError(error)) throw error;
      await sleep(backoffMs * 2 ** (attempt - 1));
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------- collection (paged, completeness-aware) ----------

function isGraphCursor(next, path) {
  try {
    const url = new URL(next);
    return url.protocol === "https:" && url.hostname === "graph.facebook.com" && url.pathname.endsWith(`/${path}`);
  } catch { return false; }
}

// Pages a Graph edge to the end. Never throws for a partial read: the caller gets complete:false instead.
export async function graphCollect(graphGet, path, params, { maxPages = 50, guard = {} } = {}) {
  const rows = [], seen = new Set(), query = { ...params };
  try {
    for (let page = 1; page <= maxPages; page++) {
      const body = await guardedCall(() => graphGet(path, { ...query }), guard);
      if (!body || body.error || !Array.isArray(body.data)) return { rows, complete: false, error: "Meta response is not a data page." };
      rows.push(...body.data);
      if (!body.paging?.next) return { rows, complete: true, error: null };
      const after = body.paging.cursors?.after;
      if (!after || seen.has(after) || !isGraphCursor(body.paging.next, path)) return { rows, complete: false, error: "Unsafe or repeated Meta paging cursor." };
      seen.add(after); query.after = after;
    }
    return { rows, complete: false, error: "Meta page limit reached." };
  } catch (error) {
    return { rows, complete: false, error: String(error?.message || error).slice(0, 200) };
  }
}

export async function fetchMetaCatalog(catalogId, graphGet, { maxPages = 40, guard = {} } = {}) {
  if (!/^\d+$/.test(String(catalogId || ""))) return { items: [], complete: false, error: "Meta catalog ID is missing." };
  let expected = null;
  try { expected = Number((await guardedCall(() => graphGet(String(catalogId), { fields: "id,product_count" }), guard))?.product_count); } catch { /* count is a cross-check only */ }
  const { rows, complete, error } = await graphCollect(graphGet, `${catalogId}/products`, { fields: CATALOG_ITEM_FIELDS, limit: 500 }, { maxPages, guard });
  const unique = new Map(rows.map((row) => [String(row.id), row]));
  // The catalog can change while it is paged; a count gap or repeated rows means the snapshot is not trustworthy.
  const countOk = !Number.isFinite(expected) || expected === unique.size;
  const dupRows = rows.length !== unique.size;
  return {
    items: [...unique.values()], expectedCount: Number.isFinite(expected) ? expected : null,
    complete: complete && countOk && !dupRows,
    error: error || (!countOk ? `Catalog count ${expected} differs from ${unique.size} read items.` : dupRows ? "Catalog paging returned repeated items." : null)
  };
}

// fetchPage({ sinceProductNo, limit }) → array of Cafe24 products ordered by product_no (existing full-catalog reader).
export async function fetchCafe24Catalog(fetchPage, { limit = 100, maxPages = 400, delayMs = 0, sleep = defaultSleep, guard = {} } = {}) {
  const products = [];
  let since = 0;
  try {
    for (let page = 1; page <= maxPages; page++) {
      const rows = await guardedCall(() => fetchPage({ sinceProductNo: since, limit }), { sleep, ...guard });
      if (!Array.isArray(rows)) return { products, complete: false, error: "Cafe24 page is not a list." };
      products.push(...rows);
      if (rows.length < limit) return { products, complete: true, error: null };
      const last = Number(rows[rows.length - 1]?.product_no);
      if (!Number.isFinite(last) || last <= since) return { products, complete: false, error: "Cafe24 paging did not advance." };
      since = last;
      if (delayMs) await sleep(delayMs);
    }
    return { products, complete: false, error: "Cafe24 page limit reached." };
  } catch (error) {
    return { products, complete: false, error: String(error?.message || error).slice(0, 200) };
  }
}

export async function fetchLiveAds(adAccountId, graphGet, { maxPages = 20, guard = {} } = {}) {
  if (!/^act_\d+$/.test(String(adAccountId || ""))) return { ads: [], complete: false, error: "Valid Meta ad account ID is required." };
  const { rows, complete, error } = await graphCollect(graphGet, `${adAccountId}/ads`, { fields: AD_TRACKING_FIELDS, limit: 100 }, { maxPages, guard });
  return { ads: rows.filter((ad) => LIVE_STATUSES.has(ad.effective_status)), complete, error };
}

// Product-level delivery of catalog ads. product_id comes back as "<retailer_id>, <name>".
export async function fetchProductDelivery(adAccountId, graphGet, { since, until, maxPages = 20, guard = {} } = {}) {
  const { rows, complete, error } = await graphCollect(graphGet, `${adAccountId}/insights`, {
    level: "ad", breakdowns: "product_id", fields: "ad_id,impressions,clicks,spend",
    time_range: JSON.stringify({ since, until }), limit: 500
  }, { maxPages, guard });
  const byRetailerId = {};
  for (const row of rows) {
    const retailerId = String(row.product_id || "").split(", ")[0];
    if (!retailerId) continue;
    const slot = byRetailerId[retailerId] ||= { impressions: 0, clicks: 0, spend: 0 };
    slot.impressions += Number(row.impressions) || 0;
    slot.clicks += Number(row.clicks) || 0;
    slot.spend += Number(row.spend) || 0;
  }
  return { byRetailerId, since, until, complete, error };
}

// ---------- landing URL checks (sequential, cached, time-boxed) ----------

function landingVerdict(originalUrl, finalUrl, status) {
  if (status !== 200) return `HTTP_${status}`;
  const from = new URL(originalUrl), to = new URL(finalUrl);
  const home = /^\/(index\.html)?$/.test(to.pathname);
  if (home && !/^\/(index\.html)?$/.test(from.pathname)) return "REDIRECT_HOME";
  for (const key of new Set(from.searchParams.keys())) if (!to.searchParams.has(key)) return "QUERY_DROPPED";
  return "OK";
}

// Follows at most 3 redirects by hand so a redirect to the home page is visible. A Cafe24 restriction page
// (403/429/503) stops the whole run: retrying would only extend the block.
export async function checkLanding(url, fetchImpl, { timeoutMs = 15000 } = {}) {
  const probe = new URL(url);
  probe.searchParams.append("utm_source", "integrity_check");
  let current = probe.href;
  for (let hop = 0; hop <= 3; hop++) {
    const response = await fetchImpl(current, { method: "GET", redirect: "manual", headers: { "user-agent": "Mozilla/5.0 (compatible; SAMPLAS-integrity-check)" }, signal: AbortSignal.timeout(timeoutMs) });
    try { await response.body?.cancel?.(); } catch { /* body is not needed */ }
    if ([403, 429, 503].includes(response.status)) return { verdict: "RATE_LIMITED", status: response.status, finalUrl: current };
    const location = response.headers?.get?.("location");
    if (response.status >= 300 && response.status < 400 && location) { current = new URL(location, current).href; continue; }
    return { verdict: landingVerdict(probe.href, current, response.status), status: response.status, finalUrl: current };
  }
  return { verdict: "TOO_MANY_REDIRECTS", status: null, finalUrl: current };
}

// Checks the given URLs in order. Cached verdicts younger than ttlMs are reused, so repeated runs cover a large
// catalog a slice at a time without hammering the storefront. fingerprints[url] is the item/product state the
// verdict was taken under: when it changes (stock, display, selling) the cached verdict is dropped. URLs no
// longer in the catalog leave the cache, so a changed URL is always checked fresh.
// ponytail: one sequential worker with fixed spacing; a token bucket if checks ever need to run in parallel.
export async function checkLandingUrls(urls, {
  fetchImpl, cache = {}, fingerprints = {}, keepUrls = null, now = Date.now(), ttlMs = 7 * 864e5, maxChecks = 30, spacingMs = 3000, deadlineMs = 120000,
  sleep = defaultSleep, clock = () => Date.now()
} = {}) {
  const results = {}, keep = keepUrls ? new Set(keepUrls) : null;
  const nextCache = Object.fromEntries(Object.entries(cache).filter(([url]) => !keep || keep.has(url)));
  const started = clock();
  let checked = 0, fromCache = 0, invalidated = 0, rateLimited = false;
  for (const url of [...new Set(urls)]) {
    const hit = cache[url];
    const sameState = !hit || hit.fp === undefined || fingerprints[url] === undefined || hit.fp === fingerprints[url];
    if (hit && !sameState) { invalidated++; delete nextCache[url]; }
    else if (hit && now - Date.parse(hit.checkedAt) < ttlMs) { results[url] = hit; fromCache++; continue; }
    if (rateLimited || checked >= maxChecks || clock() - started > deadlineMs) continue;
    if (checked) await sleep(spacingMs);
    let result;
    try { result = await checkLanding(url, fetchImpl); } catch (error) { result = { verdict: "ERROR", status: null, error: String(error?.message || error).slice(0, 120) }; }
    checked++;
    if (result.verdict === "RATE_LIMITED") { rateLimited = true; continue; } // never cache a block as a verdict
    results[url] = nextCache[url] = { ...result, checkedAt: new Date(now).toISOString(), ...(fingerprints[url] === undefined ? {} : { fp: fingerprints[url] }) };
  }
  const unchecked = [...new Set(urls)].filter((url) => !results[url]);
  return { results, cache: nextCache, checked, fromCache, invalidated, unchecked: unchecked.length, rateLimited, complete: !unchecked.length && !rateLimited };
}

// Which URLs to visit this run: every non-standard URL first, then a rotating slice of standard ones (never
// checked or state changed first, then oldest). Also returns the state fingerprint of every catalog URL.
export function planLandingChecks(items, { cache = {}, standardSample = 20, cafe24Products = [] } = {}) {
  const cafe24 = new Map(cafe24Products.map((p) => [Number(p.product_no), p]));
  const odd = [], standard = [], fingerprints = {};
  for (const item of items) {
    const url = String(item.url || "");
    if (!/^https?:\/\//.test(url)) continue;
    const product = cafe24.get(productNoOf(item));
    fingerprints[url] = [fingerprints[url], `${item.availability}|${product ? `${product.display}${product.selling}${product.sold_out}` : "-"}`].filter(Boolean).sort().join(",");
    (isStandardItem(item) ? standard : odd).push(url);
  }
  const age = (url) => (cache[url] && cache[url].fp === fingerprints[url] ? Date.parse(cache[url].checkedAt) || 0 : 0);
  const oldestFirst = [...new Set(standard)].sort((a, b) => age(a) - age(b));
  return { urls: [...new Set(odd), ...oldestFirst.slice(0, standardSample)], fingerprints, allUrls: Object.keys(fingerprints) };
}

// ---------- catalog classification ----------

export function productNoOf(item) {
  const group = String(item.retailer_product_group_id || "");
  if (/^\d+$/.test(group)) return Number(group);
  const fromId = /^(\d+)\./.exec(String(item.retailer_id || ""));
  if (fromId) return Number(fromId[1]);
  const url = String(item.url || "");
  const match = /[?&]product_no=(\d+)/.exec(url) || /\/(\d+)\/category\//.exec(url) || /\/(\d+)\/?(?:[?#]|$)/.exec(url);
  return match ? Number(match[1]) : null;
}

export function isStandardItem(item) {
  return STANDARD_RETAILER_ID.test(String(item.retailer_id || "")) && String(item.url || "").includes(STANDARD_URL_MARK);
}

function cafe24Sellable(product) {
  return Boolean(product) && product.display === "T" && product.selling === "T" && product.sold_out !== "T";
}

// Pure: one row per Meta item with every issue it has. Landing verdicts are optional input.
export function classifyCatalog({ metaItems, cafe24Products, landing = {} }) {
  const cafe24 = new Map(cafe24Products.map((p) => [Number(p.product_no), p]));
  const formatsByProduct = new Map();
  const retailerCount = new Map();
  for (const item of metaItems) {
    const no = productNoOf(item);
    if (no !== null) {
      const slot = formatsByProduct.get(no) || { standard: 0, legacy: 0 };
      slot[isStandardItem(item) ? "standard" : "legacy"]++;
      formatsByProduct.set(no, slot);
    }
    retailerCount.set(item.retailer_id, (retailerCount.get(item.retailer_id) || 0) + 1);
  }
  return metaItems.map((item) => {
    const productNo = productNoOf(item), product = productNo === null ? null : cafe24.get(productNo) || null;
    const standard = isStandardItem(item), issues = [];
    if (productNo === null || !product) issues.push("DELETED_REMAINING");
    else if (item.availability === "in stock" && !cafe24Sellable(product)) issues.push("STATUS_MISMATCH");
    const verdict = landing[item.url]?.verdict;
    if (verdict && verdict !== "OK") issues.push("LANDING_ERROR");
    const formats = productNo === null ? null : formatsByProduct.get(productNo);
    if (retailerCount.get(item.retailer_id) > 1 || (!standard && formats?.standard > 0)) issues.push("DUPLICATE");
    if (!standard) issues.push("LEGACY_ID");
    return {
      id: String(item.id), retailerId: String(item.retailer_id || ""), productNo, name: item.name || null, url: item.url || null,
      metaAvailability: item.availability || null, standard,
      cafe24: product ? { display: product.display, selling: product.selling, soldOut: product.sold_out } : null,
      sellable: cafe24Sellable(product), landing: verdict || null, issues
    };
  });
}

// Items that must not reach ads: product gone from Cafe24, or a legacy item with no sellable product behind it,
// or a legacy duplicate of a product the standard sync already covers. Standard items of sellable products stay
// even when Meta marks them out of stock, because Meta handles variant stock itself.
export function exclusionCandidates(rows) {
  return rows.filter((row) => row.issues.includes("DELETED_REMAINING") || (!row.standard) || row.issues.includes("LANDING_ERROR") && !row.sellable);
}

// ---------- sellable in Cafe24 but absent from Meta ----------

// Private payment pages (개인결제창) are one-off order links on the "no brand" code, never ad products.
export const PRIVATE_PAYMENT_BRAND = "B0000000";
export const PRIVATE_PAYMENT_NAME = /개인\s*결제|payment\s*page/i;
export const MISSING_EXPECTED_REASONS = ["PRIVATE_PAYMENT_PAGE", "PRICE_ZERO", "NO_SELLABLE_OPTION"];

function sellableOption(option) {
  return option.display === "T" && option.selling === "T" && (option.use_inventory !== "T" || Number(option.quantity) > 0);
}

// Products Cafe24 sells (display, selling, not sold out) with no item in the Meta catalog. variantsByProduct holds
// option rows from the existing brand-products reader (projectVariant shape) or null when they could not be read.
// Expected exclusions are kept apart from SYNC_GAP (a product that should be in the catalog and is not).
export function missingInMeta({ metaItems, cafe24Products, variantsByProduct = {} }) {
  const inMeta = new Set(metaItems.map(productNoOf).filter((no) => no !== null));
  return cafe24Products.filter((p) => cafe24Sellable(p) && !inMeta.has(Number(p.product_no))).map((p) => {
    const no = Number(p.product_no), options = variantsByProduct[no];
    const reasons = [];
    if (p.brand_code === PRIVATE_PAYMENT_BRAND || PRIVATE_PAYMENT_NAME.test(String(p.product_name || ""))) reasons.push("PRIVATE_PAYMENT_PAGE");
    if (p.price !== undefined && Number(p.price) <= 0) reasons.push("PRICE_ZERO");
    if (Array.isArray(options) && options.length && !options.some(sellableOption)) reasons.push("NO_SELLABLE_OPTION");
    const expected = reasons.some((r) => MISSING_EXPECTED_REASONS.includes(r));
    // Without option rows a product cannot be called a sync error: it may have no sellable option.
    const verdict = expected ? "EXPECTED_EXCLUSION" : Array.isArray(options) ? "SYNC_GAP" : "UNCONFIRMED";
    return {
      productNo: no, brandCode: p.brand_code || null, name: p.product_name || null,
      display: p.display, selling: p.selling, soldOut: p.sold_out, price: p.price ?? null, marketSync: p.market_sync ?? null,
      createdDate: p.created_date ?? null, updatedDate: p.updated_date ?? null,
      options: Array.isArray(options) ? options.map((o) => ({ code: o.variant_code, display: o.display, selling: o.selling, quantity: o.quantity, useInventory: o.use_inventory })) : null,
      reasons, verdict
    };
  }).sort((a, b) => b.productNo - a.productNo);
}

// Option stock for the missing products that are not already an expected exclusion, through the existing
// brand-products reader (one call per brand, up to 100 products). A failed brand leaves its products UNCONFIRMED.
export async function fetchMissingVariants({ metaItems, cafe24Products }, fetchBrandProducts, { maxProducts = 200, delayMs = 1000, sleep = defaultSleep, guard = {} } = {}) {
  const wanted = missingInMeta({ metaItems, cafe24Products }).filter((row) => row.verdict !== "EXPECTED_EXCLUSION").slice(0, maxProducts);
  const byBrand = new Map();
  for (const row of wanted) byBrand.set(row.brandCode, [...(byBrand.get(row.brandCode) || []), row.productNo]);
  const byProduct = {}, errors = [];
  let first = true;
  for (const [brandCode, productNos] of byBrand) {
    for (let i = 0; i < productNos.length; i += 100) {
      const chunk = productNos.slice(i, i + 100);
      if (!first && delayMs) await sleep(delayMs);
      first = false;
      try {
        const products = await guardedCall(() => fetchBrandProducts(brandCode, chunk), { sleep, ...guard });
        for (const product of products || []) if (chunk.includes(Number(product.product_no)) && Array.isArray(product.variants)) byProduct[Number(product.product_no)] = product.variants;
      } catch (error) {
        errors.push(`${brandCode}: ${String(error?.message || error).slice(0, 120)}`);
      }
    }
  }
  const read = Object.keys(byProduct).length;
  return { byProduct, requested: wanted.length, read, complete: read === wanted.length, errors };
}

export function buildExclusionFilter(retailerIds) {
  const ids = [...new Set(retailerIds.map(String))].sort();
  return ids.length ? { retailer_id: { is_not_any: ids } } : null;
}

// ---------- ad tracking ----------

function utmFindings(urlText) {
  const url = new URL(urlText), findings = [];
  const keys = [...url.searchParams.keys()];
  const utmKeys = keys.filter((key) => key.startsWith("utm_"));
  if (!utmKeys.length) return ["MISSING"];
  if (new Set(utmKeys).size !== utmKeys.length) findings.push("DUPLICATE_PARAM");
  const values = Object.fromEntries(Object.keys(ID_MACROS).map((key) => [key, url.searchParams.getAll(key)]));
  if (Object.values(values).flat().some((value) => /\.name\}\}/.test(value))) findings.push("NAME_BASED");
  else if (!Object.entries(ID_MACROS).every(([key, macro]) => values[key].includes(macro))) findings.push("NOT_ID_BASED");
  return findings;
}

const SEVERITY = ["MISSING", "NAME_BASED", "NOT_ID_BASED", "PARTIAL", "DUPLICATE_PARAM"];

// Pure. Works on a live ad or on a spec of an ad that is not created yet (same creative shape).
export function auditAdTracking(ad, { now = Date.now() } = {}) {
  const creative = ad.creative || {};
  const base = { adId: ad.id || null, adName: ad.name || null, campaignName: ad.campaign?.name || null, effectiveStatus: ad.effective_status || null };
  const endTime = Date.parse(ad.adset?.end_time || "");
  if (Number.isFinite(endTime) && endTime < now) return { ...base, status: "EXCLUDED", reasons: ["AD_SET_ENDED"], links: [] };
  const links = diagnoseAdLanding(ad).destinationUrls;
  const catalog = Boolean(creative.product_set_id) || Boolean(creative.object_story_spec?.template_data);
  const site = links.filter((link) => SITE_HOST.test(new URL(link).hostname) || /fb\.com\/canvas_doc\//.test(link));
  if (!site.length && !catalog) return { ...base, status: "EXCLUDED", reasons: [links.length ? "NO_CAFE24_LINK" : "NO_LINK"], links };
  const perLink = site.map((link) => ({ link, findings: utmFindings(link) }));
  const reasons = new Set(perLink.flatMap((row) => row.findings));
  // Catalog product clicks use the feed URL plus url_tags; a template link with UTM does not cover them.
  if (catalog) for (const finding of utmFindings(`https://samplas.co.kr/?${String(creative.url_tags || "").replace(/^\?/, "")}`)) if (finding !== "DUPLICATE_PARAM") reasons.add(finding === "MISSING" ? "CATALOG_URL_TAGS_MISSING" : `CATALOG_${finding}`);
  const okLinks = perLink.filter((row) => !row.findings.some((f) => f !== "DUPLICATE_PARAM")).length;
  if (okLinks && okLinks < perLink.length) reasons.add("PARTIAL");
  const blocking = [...reasons].filter((reason) => reason !== "DUPLICATE_PARAM");
  const status = !blocking.length ? (reasons.has("DUPLICATE_PARAM") ? "OK_WITH_WARNING" : "OK")
    : blocking.some((r) => /MISSING/.test(r)) ? "MISSING" : blocking.some((r) => /NAME_BASED/.test(r)) ? "NAME_BASED" : blocking.some((r) => /NOT_ID_BASED/.test(r)) ? "NOT_ID_BASED" : "PARTIAL";
  return { ...base, status, reasons: [...reasons].sort((a, b) => SEVERITY.indexOf(a) - SEVERITY.indexOf(b)), links: site };
}

// Pre-launch check for a new or edited ad: pass/fail plus the exact reasons. Same rules as the live audit.
export function preflightAdUtm(adSpec, options) {
  const result = auditAdTracking({ ...adSpec, adset: { ...(adSpec.adset || {}), end_time: undefined } }, options);
  return { ...result, pass: ["OK", "OK_WITH_WARNING", "EXCLUDED"].includes(result.status) };
}

// ---------- report ----------

const issueKey = (type, row) => `${type}:${row.retailerId || row.adId}`;

export function diffWithPrevious(currentKeys, previous) {
  if (!previous?.issueKeys) return { baseline: true, added: [], resolved: [] };
  const before = new Set(previous.issueKeys), now = new Set(currentKeys);
  return { baseline: false, previousRunAt: previous.generatedAt || null, added: [...now].filter((k) => !before.has(k)).sort(), resolved: [...before].filter((k) => !now.has(k)).sort() };
}

export function buildCatalogIntegrityReport({ meta, cafe24, ads, delivery, landing, variants, previous, now = Date.now() }) {
  const incomplete = [];
  if (!meta?.complete) incomplete.push(`META_CATALOG: ${meta?.error || "incomplete"}`);
  if (!cafe24?.complete) incomplete.push(`CAFE24: ${cafe24?.error || "incomplete"}`);
  if (ads && !ads.complete) incomplete.push(`META_ADS: ${ads.error || "incomplete"}`);
  if (delivery && !delivery.complete) incomplete.push(`META_DELIVERY: ${delivery.error || "incomplete"}`);
  const status = incomplete.length ? "INCOMPLETE" : "COMPLETE";
  const generatedAt = new Date(now).toISOString();
  const adRows = (ads?.ads || []).map((ad) => auditAdTracking(ad, { now }));
  const adSummary = Object.fromEntries(["OK", "OK_WITH_WARNING", "MISSING", "NAME_BASED", "NOT_ID_BASED", "PARTIAL", "EXCLUDED"].map((s) => [s, adRows.filter((r) => r.status === s).length]));
  const landingSummary = landing ? { checked: landing.checked, fromCache: landing.fromCache, unchecked: landing.unchecked, rateLimited: landing.rateLimited, complete: landing.complete } : null;
  // Missing either side means a "deleted" product may simply be unread: never confirm product issues then.
  if (!meta?.complete || !cafe24?.complete) {
    return { version: VERSION, generatedAt, status, incomplete, confirmed: false, counts: null, products: [], exclusionFilter: null,
      ads: { summary: adSummary, rows: adRows }, landing: landingSummary, diff: null, issueKeys: null,
      note: "Catalog or Cafe24 read was incomplete; product issues are not confirmed and no filter is produced." };
  }
  const rows = classifyCatalog({ metaItems: meta.items, cafe24Products: cafe24.products, landing: landing?.results || {} });
  const byRetailer = delivery?.byRetailerId || {};
  const problem = rows.filter((row) => row.issues.length).map((row) => ({ ...row, delivery: byRetailer[row.retailerId] || { impressions: 0, clicks: 0, spend: 0 } }));
  const counts = { metaItems: rows.length, cafe24Products: cafe24.products.length, standardItems: rows.filter((r) => r.standard).length };
  const costByType = {};
  for (const type of ISSUE_TYPES) {
    const hit = problem.filter((row) => row.issues.includes(type));
    counts[type] = hit.length;
    costByType[type] = hit.reduce((sum, row) => ({ impressions: sum.impressions + row.delivery.impressions, clicks: sum.clicks + row.delivery.clicks, spend: sum.spend + row.delivery.spend }), { impressions: 0, clicks: 0, spend: 0 });
  }
  // Sellable in Cafe24, absent from Meta. Only SYNC_GAP is an issue; expected exclusions are listed, not flagged.
  const missing = missingInMeta({ metaItems: meta.items, cafe24Products: cafe24.products, variantsByProduct: variants?.byProduct || {} });
  counts.MISSING_IN_META = missing.length;
  counts.MISSING_SYNC_GAP = missing.filter((row) => row.verdict === "SYNC_GAP").length;
  counts.MISSING_EXPECTED = missing.filter((row) => row.verdict === "EXPECTED_EXCLUSION").length;
  counts.MISSING_UNCONFIRMED = missing.filter((row) => row.verdict === "UNCONFIRMED").length;
  const excluded = exclusionCandidates(rows);
  const issueKeys = [
    ...problem.flatMap((row) => row.issues.map((type) => issueKey(type, row))),
    ...missing.filter((row) => row.verdict === "SYNC_GAP").map((row) => `MISSING_IN_META:${row.productNo}`),
    ...adRows.filter((r) => !["OK", "EXCLUDED"].includes(r.status)).map((r) => issueKey(`AD_${r.status}`, r))
  ].sort();
  return {
    version: VERSION, generatedAt, status, incomplete, confirmed: status === "COMPLETE",
    counts, costByType, deliveryWindow: delivery ? { since: delivery.since, until: delivery.until } : null,
    products: problem, missingInMeta: missing, variantsRead: variants ? { requested: variants.requested, read: variants.read, complete: variants.complete } : null,
    exclusionFilter: status === "COMPLETE" ? buildExclusionFilter(excluded.map((row) => row.retailerId)) : null,
    exclusionCount: excluded.length, expectedSetSize: rows.length - excluded.length,
    ads: { summary: adSummary, rows: adRows }, landing: landingSummary,
    diff: status === "COMPLETE" ? diffWithPrevious(issueKeys, previous) : null, issueKeys
  };
}

// A compact section for the weekly ad report. Nothing calls it yet; wiring it in is a separate, approved change.
export function weeklyReportSection(report) {
  if (!report) return null;
  const c = report.counts || {};
  return {
    title: "META CATALOG INTEGRITY", status: report.status, generatedAt: report.generatedAt,
    lines: report.status !== "COMPLETE" ? [`검수 불완전: ${report.incomplete.join(" / ")}`] : [
      `삭제 상품 잔존 ${c.DELETED_REMAINING} · 판매 상태 불일치 ${c.STATUS_MISMATCH} · 랜딩 오류 ${c.LANDING_ERROR} · 중복 ${c.DUPLICATE} · 기존 형식 ID ${c.LEGACY_ID}`,
      `Meta 누락 ${c.MISSING_IN_META}: 동기화 오류 ${c.MISSING_SYNC_GAP} · 정상 제외 ${c.MISSING_EXPECTED} · 미확정 ${c.MISSING_UNCONFIRMED}`,
      `문제 상품 광고 노출 ${Math.round(sumCost(report, "impressions"))} · 클릭 ${Math.round(sumCost(report, "clicks"))} · 지출 ${Math.round(sumCost(report, "spend"))}원`,
      `광고 UTM: 정상 ${report.ads.summary.OK + report.ads.summary.OK_WITH_WARNING} · 누락 ${report.ads.summary.MISSING} · 이름 기반 ${report.ads.summary.NAME_BASED} · ID 아님 ${report.ads.summary.NOT_ID_BASED} · 일부 ${report.ads.summary.PARTIAL}`,
      report.diff && !report.diff.baseline ? `지난 검수 대비 신규 ${report.diff.added.length} · 해결 ${report.diff.resolved.length}` : "첫 검수(비교 기준 없음)"
    ]
  };
}

function sumCost(report, key) {
  // An item with several issues is counted once.
  return (report.products || []).reduce((sum, row) => sum + (row.delivery?.[key] || 0), 0);
}
