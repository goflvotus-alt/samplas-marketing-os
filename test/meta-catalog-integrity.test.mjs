import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as I from "../scripts/meta-catalog-integrity.mjs";

const std = (no, v, extra = {}) => ({ id: `m${no}${v}`, retailer_id: `${no}.P0000AA${v}`, retailer_product_group_id: String(no), availability: "in stock", url: `https://samplas.co.kr/product/detail.html?product_no=${no}&cafe_mkt=gmpfbe_ct&cate_no=63`, ...extra });
const c24 = (no, display = "T", selling = "T", sold_out = "F") => ({ product_no: no, display, selling, sold_out });
const NOW = Date.parse("2026-11-29T12:00:00Z");

test("classification: deleted, status mismatch, legacy duplicate, legacy ID; standard out-of-stock items stay", () => {
  const metaItems = [
    std(1, "A"), std(1, "B", { availability: "out of stock" }),                                       // sellable product: fine
    std(2, "A"),                                                                                         // product deleted in Cafe24
    { id: "x3", retailer_id: "ab12cd34ef", retailer_product_group_id: "zz", availability: "in stock", url: "https://samplas.co.kr/product/slug/3/category/1/display/1/" }, // legacy, hidden
    { id: "x1", retailer_id: "1", availability: "in stock", url: "https://samplas.co.kr/product/detail.html?product_no=1" } // legacy duplicate of 1
  ];
  const rows = I.classifyCatalog({ metaItems, cafe24Products: [c24(1), c24(3, "F", "F", "T")] });
  const by = Object.fromEntries(rows.map((r) => [r.id, r.issues]));
  assert.deepEqual(by.m1A, []); assert.deepEqual(by.m1B, []);
  assert.deepEqual(by.m2A, ["DELETED_REMAINING"]);
  assert.deepEqual(by.x3, ["STATUS_MISMATCH", "LEGACY_ID"]);
  assert.deepEqual(by.x1, ["DUPLICATE", "LEGACY_ID"]);
  const excluded = I.exclusionCandidates(rows).map((r) => r.retailerId).sort();
  assert.deepEqual(excluded, ["1", "2.P0000AAA", "ab12cd34ef"]);
  assert.deepEqual(I.buildExclusionFilter(excluded), { retailer_id: { is_not_any: ["1", "2.P0000AAA", "ab12cd34ef"] } });
  assert.equal(I.buildExclusionFilter([]), null);
});

test("product number comes from group, retailer ID or the legacy URL forms", () => {
  assert.equal(I.productNoOf({ retailer_product_group_id: "77" }), 77);
  assert.equal(I.productNoOf({ retailer_id: "88.P0000X" }), 88);
  assert.equal(I.productNoOf({ retailer_id: "r", url: "https://samplas.co.kr/product/a-b/4302/category/213/display/1/" }), 4302);
  assert.equal(I.productNoOf({ retailer_id: "r", url: "https://samplas.co.kr/product/a-b/10320/" }), 10320);
  assert.equal(I.productNoOf({ retailer_id: "r", url: "https://samplas.co.kr/" }), null);
});

test("incomplete Meta or Cafe24 read: nothing confirmed, no filter, no diff", () => {
  const report = I.buildCatalogIntegrityReport({ meta: { items: [std(2, "A")], complete: false, error: "page limit" }, cafe24: { products: [], complete: true }, now: NOW });
  assert.equal(report.status, "INCOMPLETE"); assert.equal(report.confirmed, false);
  assert.equal(report.exclusionFilter, null); assert.deepEqual(report.products, []); assert.equal(report.diff, null);
  assert.match(report.incomplete[0], /META_CATALOG: page limit/);
  const cafe24Down = I.buildCatalogIntegrityReport({ meta: { items: [std(2, "A")], complete: true }, cafe24: { products: [], complete: false, error: "401" }, now: NOW });
  assert.equal(cafe24Down.status, "INCOMPLETE"); assert.equal(cafe24Down.counts, null);
});

test("readers mark partial reads incomplete instead of throwing", async () => {
  const page = (data, after) => ({ data, paging: after ? { cursors: { after }, next: `https://graph.facebook.com/v25.0/9/products?after=${after}` } : {} });
  let n = 0;
  const ok = await I.fetchMetaCatalog("9", async (path, params) => path === "9" ? { product_count: 2 } : (n++ ? page([{ id: "b" }]) : page([{ id: "a" }], "c1")));
  assert.equal(ok.complete, true); assert.equal(ok.items.length, 2);
  const short = await I.fetchMetaCatalog("9", async (path) => path === "9" ? { product_count: 3 } : page([{ id: "a" }]));
  assert.equal(short.complete, false); assert.match(short.error, /differs/);
  const unsafe = await I.graphCollect(async () => ({ data: [], paging: { cursors: { after: "x" }, next: "https://evil.example/9/products" } }), "9/products", {});
  assert.equal(unsafe.complete, false);
  const thrown = await I.graphCollect(async () => { throw new Error("permission denied"); }, "9/products", {});
  assert.equal(thrown.complete, false); assert.match(thrown.error, /permission/);
  const cafe = await I.fetchCafe24Catalog(async ({ sinceProductNo }) => sinceProductNo === 0 ? [c24(1), c24(2)] : [c24(3)], { limit: 2 });
  assert.equal(cafe.complete, true); assert.equal(cafe.products.length, 3);
  const cafeFail = await I.fetchCafe24Catalog(async ({ sinceProductNo }) => { if (sinceProductNo) throw new Error("proxy 502"); return [c24(1), c24(2)]; }, { limit: 2 });
  assert.equal(cafeFail.complete, false);
  const stuck = await I.fetchCafe24Catalog(async () => [c24(1), c24(1)], { limit: 2 });
  assert.equal(stuck.complete, false);
});

const resp = (status, location) => ({ status, headers: { get: (k) => (k === "location" ? location : null) }, body: null });

test("landing check: home redirect, dropped query, mobile redirect OK, rate limit stops and is not cached", async () => {
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.hostname === "samplas.co.kr" && u.pathname === "/gone") return resp(302, "https://samplas.co.kr/");
    if (u.hostname === "samplas.co.kr" && u.pathname === "/strip") return resp(302, "https://samplas.co.kr/strip2");
    if (u.hostname === "samplas.co.kr" && u.pathname === "/ok") return resp(302, `https://m.samplas.co.kr/ok${u.search}`);
    if (u.pathname === "/blocked") return resp(429);
    return resp(200);
  };
  assert.equal((await I.checkLanding("https://samplas.co.kr/gone?a=1", fetchImpl)).verdict, "REDIRECT_HOME");
  assert.equal((await I.checkLanding("https://samplas.co.kr/strip?a=1", fetchImpl)).verdict, "QUERY_DROPPED");
  assert.equal((await I.checkLanding("https://samplas.co.kr/ok?a=1", fetchImpl)).verdict, "OK");
  const sleeps = [];
  const run = await I.checkLandingUrls(["https://samplas.co.kr/ok?a=1", "https://samplas.co.kr/blocked", "https://samplas.co.kr/gone"], { fetchImpl, now: NOW, sleep: async (ms) => sleeps.push(ms) });
  assert.equal(run.rateLimited, true); assert.equal(run.complete, false);
  assert.equal(run.results["https://samplas.co.kr/blocked"], undefined); assert.equal(run.cache["https://samplas.co.kr/blocked"], undefined);
  assert.equal(run.results["https://samplas.co.kr/gone"], undefined, "no request after a block");
  assert.deepEqual(sleeps, [3000]);
});

test("landing check: cache reuse, TTL expiry, check budget, and planner order", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return resp(200); };
  const fresh = { checkedAt: new Date(NOW - 864e5).toISOString(), verdict: "OK" }, stale = { checkedAt: new Date(NOW - 8 * 864e5).toISOString(), verdict: "OK" };
  const run = await I.checkLandingUrls(["https://samplas.co.kr/a", "https://samplas.co.kr/b", "https://samplas.co.kr/c"], { fetchImpl, cache: { "https://samplas.co.kr/a": fresh, "https://samplas.co.kr/b": stale }, now: NOW, maxChecks: 1, sleep: async () => {} });
  assert.equal(run.fromCache, 1); assert.equal(run.checked, 1); assert.equal(run.unchecked, 1); assert.equal(calls, 1);
  const items = [std(1, "A"), std(2, "A"), { retailer_id: "r", url: "https://samplas.co.kr/product/x/9/" }];
  const plan = I.planLandingChecks(items, { standardSample: 1, cafe24Products: [c24(1), c24(2)],
    cache: { [std(1, "A").url]: { ...fresh, fp: "in stock|TTF" } } });
  assert.deepEqual(plan.urls, ["https://samplas.co.kr/product/x/9/", std(2, "A").url]);
  assert.equal(plan.fingerprints[std(1, "A").url], "in stock|TTF");
  assert.equal(plan.allUrls.length, 3);
});

const ad = (creative, extra = {}) => ({ id: "1", name: "A", effective_status: "ACTIVE", creative, ...extra });
const ID_TAGS = "utm_source=meta&utm_medium=paid&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}";
const NAME_TAGS = "utm_source=meta&utm_campaign={{campaign.name}}&utm_term={{adset.name}}&utm_content={{ad.name}}";

test("ad tracking: ID-based, name-based, missing, partial, duplicate warning, excluded", () => {
  const link = (l) => ({ object_story_spec: { link_data: { link: l } } });
  assert.equal(I.auditAdTracking(ad({ ...link("https://samplas.co.kr/p"), url_tags: ID_TAGS })).status, "OK");
  assert.equal(I.auditAdTracking(ad({ ...link(`https://samplas.co.kr/p?${ID_TAGS}`) })).status, "OK");
  assert.equal(I.auditAdTracking(ad({ ...link("https://samplas.co.kr/p"), url_tags: NAME_TAGS })).status, "NAME_BASED");
  assert.equal(I.auditAdTracking(ad(link("https://samplas.co.kr/p"))).status, "MISSING");
  assert.equal(I.auditAdTracking(ad({ ...link("https://samplas.co.kr/p"), url_tags: "utm_source=meta&utm_content=123" })).status, "NOT_ID_BASED");
  const partial = I.auditAdTracking(ad({ object_story_spec: { link_data: { link: `https://samplas.co.kr/a?${ID_TAGS}`, child_attachments: [{ link: "https://samplas.co.kr/b" }] } } }));
  assert.equal(partial.status, "MISSING"); assert.ok(partial.reasons.includes("PARTIAL"));
  const dup = I.auditAdTracking(ad({ ...link(`https://samplas.co.kr/p?${ID_TAGS}`), url_tags: ID_TAGS }));
  assert.equal(dup.status, "OK_WITH_WARNING"); assert.deepEqual(dup.reasons, ["DUPLICATE_PARAM"]);
  assert.equal(I.auditAdTracking(ad({ call_to_action: { value: { link: "https://www.instagram.com/samplaskr" } } })).status, "EXCLUDED");
  assert.equal(I.auditAdTracking(ad({}, {})).reasons[0], "NO_LINK");
  assert.deepEqual(I.auditAdTracking(ad(link("https://samplas.co.kr/p"), { adset: { end_time: "2026-11-01T00:00:00+0900" } }), { now: NOW }).reasons, ["AD_SET_ENDED"]);
});

test("catalog ads need ID url_tags even when the template link already carries UTM", () => {
  const template = { product_set_id: "9", object_story_spec: { template_data: { link: `https://samplas.co.kr/list?${ID_TAGS}` } } };
  const r = I.auditAdTracking(ad(template));
  assert.equal(r.status, "MISSING"); assert.ok(r.reasons.includes("CATALOG_URL_TAGS_MISSING"));
  assert.equal(I.auditAdTracking(ad({ ...template, url_tags: NAME_TAGS })).status, "NAME_BASED");
  assert.equal(I.auditAdTracking(ad({ product_set_id: "9", object_story_spec: { template_data: { link: "http://samplas.co.kr/" } }, url_tags: ID_TAGS })).status, "OK");
  const collection = I.auditAdTracking(ad({ product_set_id: "9", object_story_spec: { link_data: { link: "https://fb.com/canvas_doc/1" } } }));
  assert.equal(collection.status, "MISSING");
});

test("preflight passes ID-based specs, fails others, ignores ad set end time", () => {
  const spec = { creative: { object_story_spec: { link_data: { link: "https://samplas.co.kr/p" } }, url_tags: ID_TAGS }, adset: { end_time: "2020-01-01T00:00:00Z" } };
  assert.equal(I.preflightAdUtm(spec).pass, true);
  assert.equal(I.preflightAdUtm({ creative: { ...spec.creative, url_tags: NAME_TAGS } }).pass, false);
  assert.equal(I.preflightAdUtm({ creative: { object_story_spec: { link_data: { link: "https://samplas.co.kr/p" } } } }).pass, false);
});

test("report: delivery cost per issue, filter, diff of new and resolved issues, weekly section", () => {
  const meta = { complete: true, items: [std(1, "A"), std(2, "A"), { id: "x", retailer_id: "1", availability: "in stock", url: "https://samplas.co.kr/product/detail.html?product_no=1" }] };
  const cafe24 = { complete: true, products: [c24(1), c24(5)] };
  const delivery = { complete: true, since: "2026-10-31", until: "2026-11-29", byRetailerId: { "2.P0000AAA": { impressions: 10, clicks: 2, spend: 300 } } };
  const first = I.buildCatalogIntegrityReport({ meta, cafe24, delivery, now: NOW });
  assert.equal(first.status, "COMPLETE"); assert.equal(first.counts.DELETED_REMAINING, 1);
  assert.deepEqual(first.costByType.DELETED_REMAINING, { impressions: 10, clicks: 2, spend: 300 });
  assert.equal(first.counts.MISSING_IN_META, 1); assert.equal(first.counts.MISSING_UNCONFIRMED, 1); assert.equal(first.counts.MISSING_SYNC_GAP, 0);
  assert.equal(first.exclusionCount, 2); assert.equal(first.expectedSetSize, 1);
  assert.equal(first.diff.baseline, true);
  const second = I.buildCatalogIntegrityReport({ meta: { ...meta, items: [std(1, "A"), std(3, "A")] }, cafe24, delivery, previous: first, now: NOW });
  assert.deepEqual(second.diff.added, ["DELETED_REMAINING:3.P0000AAA"]);
  assert.ok(second.diff.resolved.includes("DELETED_REMAINING:2.P0000AAA"));
  assert.ok(second.diff.resolved.includes("LEGACY_ID:1"));
  const section = I.weeklyReportSection(second);
  assert.equal(section.title, "META CATALOG INTEGRITY"); assert.match(section.lines[4], /신규 1/);
  assert.match(section.lines[1], /Meta 누락 1/);
  assert.match(I.weeklyReportSection(I.buildCatalogIntegrityReport({ meta: { complete: false, items: [] }, cafe24, now: NOW })).lines[0], /검수 불완전/);
});

test("product delivery aggregates product_id rows by retailer ID", async () => {
  const r = await I.fetchProductDelivery("act_1", async () => ({ data: [
    { product_id: "1.P0000AAA, shirt", impressions: "3", clicks: "1", spend: "10" },
    { product_id: "1.P0000AAA, shirt", impressions: "2", clicks: "0", spend: "5" }] }), { since: "a", until: "b" });
  assert.equal(r.complete, true); assert.deepEqual(r.byRetailerId["1.P0000AAA"], { impressions: 5, clicks: 1, spend: 15 });
});

test("read-only: module and route never write to Meta, Cafe24 or the catalog", async () => {
  const mod = await readFile(new URL("../scripts/meta-catalog-integrity.mjs", import.meta.url), "utf8");
  assert.ok(!/method:\s*"(POST|DELETE|PUT|PATCH)"/i.test(mod));
  assert.ok(!/graphPost|graphDelete|items_batch|\/batch\b/.test(mod));
  const server = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  const start = server.indexOf('if (url.pathname === "/api/diagnostics/meta-catalog-integrity"');
  const route = server.slice(start, server.indexOf('if (url.pathname === "/api/meta-ads/full-report")', start));
  assert.ok(route.indexOf("forbidden") < route.indexOf("startMetaCatalogIntegrityRun"));
  assert.match(route, /req\.method !== "POST"/); assert.match(route, /req\.method !== "GET"/);
  assert.match(route, /isAuthorizedOperatorAction\(req\)/);
  const runner = server.slice(server.indexOf("const CATALOG_INTEGRITY_RUN_BUDGET_MS"), server.indexOf("async function graphUploadAdVideoBuffer"));
  assert.ok(!/graphPost|method:\s*"POST"|cafe24MetaSyncProductRequest|items_batch/.test(runner));
  assert.match(runner, /if \(report\.status === "COMPLETE"\) await writeCatalogIntegrityState\("latest\.json"/);
});

test("landing cache: state change and URL removal invalidate, a block is never cached", async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return resp(200); };
  const a = "https://samplas.co.kr/a", b = "https://samplas.co.kr/b", gone = "https://samplas.co.kr/gone";
  const cache = { [a]: { verdict: "REDIRECT_HOME", checkedAt: new Date(NOW).toISOString(), fp: "in stock|TTF" }, [b]: { verdict: "OK", checkedAt: new Date(NOW).toISOString(), fp: "in stock|TTF" }, [gone]: { verdict: "OK", checkedAt: new Date(NOW).toISOString() } };
  const run = await I.checkLandingUrls([a, b], { fetchImpl, cache, now: NOW, keepUrls: [a, b], fingerprints: { [a]: "out of stock|TTT", [b]: "in stock|TTF" }, sleep: async () => {} });
  assert.equal(calls, 1); assert.equal(run.invalidated, 1); assert.equal(run.fromCache, 1);
  assert.equal(run.results[a].verdict, "OK"); assert.equal(run.cache[a].fp, "out of stock|TTT");
  assert.equal(run.cache[gone], undefined, "URL no longer in the catalog leaves the cache");
});

test("guardedCall: retries Meta throttling and 429, not permission errors; bounds a hung call", async () => {
  const sleeps = [];
  let n = 0;
  const value = await I.guardedCall(async () => { if (++n < 3) throw Object.assign(new Error("User request limit reached"), { code: 17 }); return "ok"; }, { sleep: async (ms) => sleeps.push(ms), backoffMs: 10 });
  assert.equal(value, "ok"); assert.deepEqual(sleeps, [10, 20]);
  n = 0;
  await assert.rejects(I.guardedCall(async () => { n++; throw Object.assign(new Error("denied"), { code: 200 }); }, { sleep: async () => {} }), /denied/);
  assert.equal(n, 1);
  n = 0;
  await assert.rejects(I.guardedCall(async () => { n++; throw Object.assign(new Error("Too Many"), { status: 429 }); }, { sleep: async () => {}, tries: 2 }), /Too Many/);
  assert.equal(n, 2);
  await assert.rejects(I.guardedCall(() => new Promise(() => {}), { timeoutMs: 20, tries: 1 }), /timed out/);
  assert.equal(I.isRetryableError({ code: 80004 }), true); assert.equal(I.isRetryableError({ code: 190 }), false);
  const partial = await I.graphCollect(async () => { throw Object.assign(new Error("Application request limit reached"), { code: 4 }); }, "9/products", {}, { guard: { sleep: async () => {}, tries: 2 } });
  assert.equal(partial.complete, false); assert.match(partial.error, /limit/);
});

test("missing in Meta: private payment pages, price 0 and no sellable option are expected; the rest is a sync gap", async () => {
  const product = (no, extra = {}) => ({ product_no: no, brand_code: "B0000BFA", product_name: `[A] item ${no}`, display: "T", selling: "T", sold_out: "F", price: "100.00", ...extra });
  const cafe24Products = [product(1), product(2, { brand_code: "B0000000", product_name: "홍길동 실장님 개인결제창 26.10.16" }), product(3, { price: "0.00" }), product(4), product(5), product(6, { sold_out: "T" }), product(7)];
  const opt = (display, selling, quantity, use_inventory = "T") => ({ variant_code: "P0000AAA000A", display, selling, quantity, use_inventory });
  const variantsByProduct = { 4: [opt("F", "F", 3)], 5: [opt("T", "T", 0), opt("T", "T", 2)], 1: [opt("T", "T", 0, "F")] };
  const rows = I.missingInMeta({ metaItems: [std(7, "A")], cafe24Products, variantsByProduct });
  const by = Object.fromEntries(rows.map((r) => [r.productNo, r]));
  assert.deepEqual(Object.keys(by).map(Number).sort(), [1, 2, 3, 4, 5], "sold-out and present products are not missing");
  assert.equal(by[2].verdict, "EXPECTED_EXCLUSION"); assert.deepEqual(by[2].reasons, ["PRIVATE_PAYMENT_PAGE"]);
  assert.equal(by[3].verdict, "EXPECTED_EXCLUSION"); assert.deepEqual(by[3].reasons, ["PRICE_ZERO"]);
  assert.equal(by[4].verdict, "EXPECTED_EXCLUSION"); assert.deepEqual(by[4].reasons, ["NO_SELLABLE_OPTION"]);
  assert.equal(by[5].verdict, "SYNC_GAP"); assert.equal(by[5].options.length, 2);
  assert.equal(by[1].verdict, "SYNC_GAP", "an option without inventory tracking is sellable");
  const calls = [];
  const read = await I.fetchMissingVariants({ metaItems: [], cafe24Products: [product(1), product(4), product(8, { brand_code: "B0000BBM" }), product(2, { brand_code: "B0000000", product_name: "개인결제창" })] },
    async (brand, nos) => { calls.push([brand, nos]); if (brand === "B0000BBM") throw new Error("proxy 502"); return nos.map((no) => ({ product_no: no, variants: [opt("T", "T", 1)] })); }, { sleep: async () => {}, guard: { sleep: async () => {}, tries: 1 } });
  assert.deepEqual(calls, [["B0000BBM", [8]], ["B0000BFA", [4, 1]]], "private payment pages cost no call");
  assert.equal(read.requested, 3); assert.equal(read.read, 2); assert.equal(read.complete, false); assert.match(read.errors[0], /B0000BBM/);
});

// The Render graph-read proxy must accept exactly the reads this module sends (same extraction as meta-graph-proxy.test.mjs).
test("graph-read allowlist accepts every Graph read the integrity audit and preflight send", async () => {
  const { runInNewContext } = await import("node:vm");
  const { join } = await import("node:path");
  const { CREATIVE_FIELDS } = await import("../scripts/meta-landing-diagnostics.mjs");
  const source = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  const section = (start, end) => { const i = source.indexOf(start); assert.ok(i >= 0, start); return source.slice(i, source.indexOf(end, i)); };
  const ctx = {
    env: { META_AD_ACCOUNT_ID: "act_111", META_CATALOG_ID: "593883097881439", INSTAGRAM_BUSINESS_ACCOUNT_ID: "1", FACEBOOK_PAGE_ID: "p", META_ACCESS_TOKEN: "LOCAL" },
    join, URL, process, metaAccessTokenEnvFallback: "LOCAL", metaStoredAccessTokenCache: "", metaTokenStoreFile: "/nonexistent/store.json",
    readFile, SAMPLAS_META: { catalogId: "593883097881439" }, LANDING_CREATIVE_FIELDS: CREATIVE_FIELDS,
    resolveMetaAccessToken: async () => "LOCAL", metaTokenGenerationOf: () => "g1"
  };
  runInNewContext([
    section("function cleanAdAccountId() {", "function missingEnv(keys) {"),
    section("function metaGraphProxyMode() {", "function configuredMetaCatalogId() {")
  ].join("\n"), ctx);
  const owned = async (path, params) => Object.fromEntries(String(params.ids).split(",").map((id) => [id, { account_id: "111" }]));
  const sent = [];
  const record = async (path, params) => { sent.push([path, { ...params }]); return path.endsWith("/products") || path.endsWith("/ads") || path.endsWith("/insights") ? { data: [] } : { product_count: 0 }; };
  await I.fetchMetaCatalog("593883097881439", record);
  await I.fetchLiveAds("act_111", record);
  await I.fetchProductDelivery("act_111", record, { since: "2026-11-01", until: "2026-11-29" });
  sent.push(["", { ids: "120247122344870277", fields: I.AD_TRACKING_FIELDS }]); // runMetaAdUtmPreflight
  sent.push(["593883097881439/products", { fields: I.CATALOG_ITEM_FIELDS, limit: 500, after: "c1" }]); // next page
  assert.equal(sent.length, 6);
  for (const [path, params] of sent) {
    const match = await ctx.metaGraphReadMatch(path, Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), owned);
    assert.equal(match.refusal, undefined, `${path} ${params.fields}: ${match.refusal}`);
  }
  // The matcher is live in this harness: a field outside the list is still refused.
  assert.equal((await ctx.metaGraphReadMatch("act_111/ads", { fields: `${I.AD_TRACKING_FIELDS},bid_amount`, limit: "100" }, owned)).refusal, "fields not allowed");
  assert.equal((await ctx.metaGraphReadMatch("593883097881439/products", { fields: `${I.CATALOG_ITEM_FIELDS},price` }, owned)).refusal, "fields not allowed");
});
