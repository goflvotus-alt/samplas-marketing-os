import assert from "node:assert/strict";
import { readFile, readdir, mkdtemp, rm, mkdir, writeFile, rename } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { createGraphClient } from "../scripts/instagram-product-tags.mjs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import test from "node:test";

// Same source-extraction pattern as meta-oauth-reconnect.test.mjs: real server.mjs code in a vm, Graph mocked.
const source = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
const section = (start, end) => {
  const i = source.indexOf(start);
  assert.ok(i >= 0, `missing marker: ${start}`);
  return source.slice(i, source.indexOf(end, i));
};
const fn = (name) => {
  const i = source.search(new RegExp(`^(?:async )?function ${name}\\(`, "m"));
  assert.ok(i >= 0, name);
  return source.slice(i, source.indexOf("\n}\n", i) + 3);
};
const code = [
  section("const META_OAUTH_SCOPES = [", "async function updateEnvFile(values) {"),
  section("function cleanAdAccountId() {", "function missingEnv(keys) {"),
  section("function safeErrorMessage(error) {", "function apiErrorPayload(error) {"),
  section("// What each automation needs", "async function graphGet(path, params = {}) {"),
  section("async function graphGet(path, params = {}) {", "// 캠페인 목록/Insights처럼")
].join("\n");
const unwrap = (value) => JSON.parse(JSON.stringify(value));

let tempDir;
test.before(async () => { tempDir = await mkdtemp(join(tmpdir(), "meta-graph-proxy-")); });
test.after(() => rm(tempDir, { recursive: true, force: true }));

const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const expired = { error: { message: "Error validating access token", type: "OAuthException", code: 190, error_subcode: 460 } };
const IG = "17841400194524814";
const META = { appId: "1532479555032402", igUserId: IG, username: "samplaskr", businessId: "459892487785528", catalogId: "593883097881439" };

function context(env = {}, fetchImpl = async () => reply({ id: "1" })) {
  const ctx = {
    env: { INSTAGRAM_BUSINESS_ACCOUNT_ID: IG, META_AD_ACCOUNT_ID: "act_111", FACEBOOK_PAGE_ID: "page1", META_CATALOG_ID: META.catalogId, ...env },
    join, mkdir, readFile, writeFile, rename, randomUUID, createHash, URL, process, fetch: fetchImpl,
    graphVersion: "v25.0", host: "127.0.0.1", port: 8787,
    metaAccessTokenEnvFallback: env.META_ACCESS_TOKEN || "", metaStoredAccessTokenCache: "",
    metaTokenStoreDir: tempDir, metaTokenStoreFile: join(tempDir, `store-${randomUUID()}.json`),
    cafe24ProxyHeaders: () => ({ Authorization: "Basic INTERNAL" }),
    SAMPLAS_META: META, LANDING_CREATIVE_FIELDS: "id,object_story_spec,link_url"
  };
  runInNewContext(code, ctx);
  return ctx;
}
const PROXY = { META_GRAPH_PROXY: "on", CAFE24_PROXY_BASE_URL: "https://render.example/", META_ACCESS_TOKEN: "EXPIRED_LOCAL" };

test("P0: credential-named keys are dropped at any depth, paging URLs lose their token, cursors stay", () => {
  const ctx = context();
  const body = unwrap(ctx.sanitizeGraphResponse({
    data: [{ id: "p1", access_token: "PAGE_SECRET", instagram_business_account: { id: IG }, nested: [{ page_access_token: "X", client_secret: "Y", ok: 1 }] }],
    paging: { cursors: { before: "B", after: "A" }, next: "https://graph.facebook.com/v25.0/me/accounts?access_token=USER_SECRET&after=A" }
  }));
  const text = JSON.stringify(body);
  for (const secret of ["PAGE_SECRET", "USER_SECRET", "\"X\"", "\"Y\""]) assert.equal(text.includes(secret), false, secret);
  assert.deepEqual(body.data[0].nested, [{ ok: 1 }]);
  assert.deepEqual(body.paging.cursors, { before: "B", after: "A" });
  assert.equal(new URL(body.paging.next).searchParams.get("after"), "A");
});

test("P0/P1: only rule-listed path, query keys and fields of SAMPLAS assets pass", async () => {
  const lookups = [];
  const get = async (path, params) => {
    lookups.push(path || params.ids);
    if (path === "999") return { owner: { id: IG } };
    if (path === "888") return { owner: { id: "someone_else" } };
    if (path === "") return Object.fromEntries(params.ids.split(",").map((id) => [id, { account_id: id === "5" ? "222" : "111" }]));
    throw Object.assign(new Error("down"), { status: 0 });
  };
  const ctx = context();
  const refuse = (path, params = {}) => ctx.metaGraphReadRefusal(path, params, get);
  assert.equal(await refuse(IG, { fields: "id,username,followers_count" }), null);
  assert.equal(await refuse(`${IG}/media`, { fields: "id,timestamp,children{media_url}", limit: "100", after: "C" }), null);
  assert.equal(await refuse("me/accounts", { fields: "id,tasks,instagram_business_account" }), null);
  assert.equal(await refuse("act_111/insights", { fields: "campaign_id,spend,actions", level: "campaign", time_range: "{}" }), null);
  assert.equal(await refuse("me/accounts"), "fields not allowed", "default fields of me/accounts include the Page token");
  assert.equal(await refuse("me/accounts", { fields: "id,access_token" }), "fields not allowed");
  assert.equal(await refuse(IG, { fields: "id,business_discovery.username(x){followers_count}" }), "fields not allowed");
  assert.equal(await refuse(`${IG}/media`, { fields: "id,children.limit(5){id}" }), "fields not allowed");
  assert.equal(await refuse(IG, { fields: "id", access_token: "x" }), "query not allowed");
  assert.equal(await refuse(IG, { fields: "id", appsecret_proof: "x" }), "query not allowed");
  for (const path of ["123456", "123456/feed", "act_222/insights", "me", "me/adaccounts", "oauth/access_token", "debug_token", `${IG}/media_publish`, "../me"]) {
    assert.equal(await refuse(path, { fields: "id" }), "path not allowed", path);
  }
  assert.equal(await refuse("999/insights", { metric: "reach" }), null);
  assert.equal(await refuse("888/insights", { metric: "reach" }), "asset not owned");
  assert.equal(await refuse("777/insights", { metric: "reach" }), "asset not owned", "failed lookup refuses");
  const before = lookups.length;
  assert.equal(await refuse("999/insights", { metric: "reach" }), null);
  assert.equal(lookups.length, before, "owned media is cached");
  await refuse("777/insights", { metric: "reach" });
  assert.equal(lookups.length, before + 1, "a failed lookup is not cached");
  assert.equal(await refuse("", { ids: "1,2", fields: "objective,effective_status" }), null);
  assert.equal(await refuse("", { ids: "1,5", fields: "objective" }), "asset not owned");
  assert.equal(await refuse("", { ids: "1,x", fields: "objective" }), "ids not allowed");
});

test("NEW COLLECTION: only GET 648461198260362?fields=filter is added; other sets and fields stay refused", async () => {
  const ctx = context();
  const refuse = (path, params = {}) => ctx.metaGraphReadRefusal(path, params, async () => { throw new Error("no lookup expected"); });
  const set = "648461198260362";
  assert.equal(await refuse(set, { fields: "filter" }), null);
  assert.equal(await refuse(set), "fields not allowed");
  for (const fields of ["id,name,product_count,filter", "filter,products", "filter{x}", "name"]) assert.equal(await refuse(set, { fields }), "fields not allowed", fields);
  for (const params of [{ fields: "filter", limit: "1" }, { fields: "filter", access_token: "x" }, { fields: "filter", method: "POST" }]) assert.equal(await refuse(set, params), "query not allowed");
  for (const path of ["1729035771952716", `${META.catalogId}/product_sets`, `${set}/`, "1729035771952716/products"]) assert.equal(await refuse(path, { fields: "filter" }), "path not allowed", path);
  // Members of this one set (STEP 11 preview/verification): option fields only, paging only.
  assert.equal(await refuse(`${set}/products`, { fields: "id,retailer_product_group_id,availability,url", limit: "500", after: "c" }), null);
  assert.equal(await refuse(`${set}/products`, { fields: "id,price" }), "fields not allowed");
  assert.equal(await refuse(`${set}/products`, { fields: "id", filter: "{}" }), "query not allowed");
  const rule = ctx.metaGraphReadRules().find((r) => r.path === set);
  assert.deepEqual(unwrap(ctx.projectGraphResponse(rule, { fields: "filter" }, { id: set, name: "NEW COLLECTION", filter: "{\"a\":1}", product_count: 9 })), { id: set, filter: "{\"a\":1}" });
});

test("graph-read route: internal Basic and GET first, refusal before any Graph call, sanitized response", () => {
  const route = section('if (url.pathname === "/api/meta/graph-read") {', 'if (url.pathname === "/api/meta/permissions-check") {');
  assert.match(route, /req\.method !== "GET" \|\| !env\.CAFE24_PROXY_BASIC_AUTH \|\| !isAuthorizedInternalRequest\(req\)/);
  assert.match(route, /if \(metaGraphProxyMode\(\)\) return json\(res, .*409\)/);
  assert.ok(route.indexOf("metaGraphReadMatch(path, params)") < route.indexOf("projectGraphResponse(rule, params, await graphGet(path, params))"));
});

test("P2: permissions-check has its own gate that API_READ_AUTH=off does not open", () => {
  const route = section('if (url.pathname === "/api/meta/permissions-check") {', 'if (url.pathname === "/api/diagnostics/meta-token-store") {');
  assert.match(route, /if \(!\(isLocalRequest\(req\) \|\| hasOperatorSession\(req\) \|\| \(Boolean\(env\.CAFE24_PROXY_BASIC_AUTH\) && isAuthorizedInternalRequest\(req\)\)\)\) return json\(res, \{ ok: false, error: "forbidden" \}, 403\)/);
  assert.ok(route.indexOf("forbidden") < route.indexOf("metaPermissionsCheck()"));
});

test("proxy mode: reads go to Production with internal auth; the local token is never sent or used", async () => {
  const calls = [];
  const ctx = context(PROXY, async (url, init) => { calls.push({ url: new URL(url), init }); return reply({ id: IG }); });
  await ctx.graphGet(IG, { fields: "id,username" });
  assert.equal(calls[0].url.origin + calls[0].url.pathname, "https://render.example/api/meta/graph-read");
  assert.equal(calls[0].url.searchParams.get("path"), IG);
  assert.equal(calls[0].url.searchParams.has("access_token"), false);
  assert.equal(calls[0].init.headers.Authorization, "Basic INTERNAL");
  assert.equal(JSON.stringify(calls).includes("EXPIRED_LOCAL"), false);
  assert.equal(await ctx.resolveMetaAccessToken(), "", "tag/upload writes get no local token");
});

test("proxy mode: tokenless paging URLs replay through the proxy", async () => {
  const calls = [];
  const ctx = context(PROXY, async (url) => { calls.push(new URL(url)); return reply({ data: [] }); });
  await ctx.graphGetRawUrl(`https://graph.facebook.com/v25.0/${IG}/media?fields=id&after=CUR`);
  assert.equal(calls[0].searchParams.get("path"), `${IG}/media`);
  assert.equal(calls[0].searchParams.get("after"), "CUR");
  await assert.rejects(ctx.graphGetRawUrl("https://evil.example/v25.0/me"));
});

test("P2: proxy status is unverified before a Graph answer, unavailable on a broken proxy, reconnect on 190", async () => {
  let next;
  const ctx = context(PROXY, async () => next());
  const status = async () => unwrap(await ctx.metaConnectionStatus());
  assert.equal((await status()).status, "unverified");
  next = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("<html>"); } });
  await assert.rejects(ctx.graphGet("me/permissions"));
  assert.equal((await status()).status, "unavailable", "an HTML 200 is not a working connection");
  next = async () => reply([1, 2]);
  await assert.rejects(ctx.graphGet("me/permissions"));
  assert.equal((await status()).status, "unavailable");
  next = async () => reply(expired, 400);
  await assert.rejects(ctx.graphGet("me/permissions"), (error) => error.code === 190);
  let s = await status();
  assert.equal(s.status, "reconnect_required");
  assert.equal(s.health.subcode, 460);
  next = async () => { throw new Error("ECONNRESET"); };
  await assert.rejects(ctx.graphGet("me/permissions"));
  assert.equal((await status()).status, "reconnect_required", "an outage does not hide a known dead token");
  next = async () => reply({ error: { message: "(#10) not allowed", code: 10 } }, 400);
  await assert.rejects(ctx.graphGet("me/permissions"));
  s = await status();
  assert.equal(s.status, "connected", "a permission error still proves the token answers");
  assert.ok(s.health.lastOkAt);
});

test("P2: direct mode records 190 from paging URLs too, and a later success clears it", async () => {
  let fail = true;
  const ctx = context({ META_ACCESS_TOKEN: "ENV" }, async () => (fail ? reply(expired, 400) : reply({ data: [] })));
  ctx.metaAccessTokenEnvFallback = "ENV";
  assert.equal(unwrap(await ctx.metaConnectionStatus()).status, "unverified");
  await assert.rejects(ctx.graphGetRawUrl("https://graph.facebook.com/v25.0/1/media?after=A&access_token=ENV"));
  assert.equal(unwrap(await ctx.metaConnectionStatus()).status, "reconnect_required");
  fail = false;
  await ctx.graphGetRawUrl("https://graph.facebook.com/v25.0/1/media?after=A&access_token=ENV");
  assert.equal(unwrap(await ctx.metaConnectionStatus()).status, "connected");
});

test("a 190 on the env fallback does not mark a newly stored token", async () => {
  const ctx = context({ META_ACCESS_TOKEN: "ENV" }, async () => reply(expired, 400));
  await assert.rejects(ctx.graphGet("me"));
  await ctx.writeMetaTokenRecord({ accessToken: "NEW", expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() });
  const s = unwrap(await ctx.metaConnectionStatus());
  assert.equal(s.source, "persistent_store");
  assert.equal(s.status, "unverified");
});

function permissionsGraph({ granted, appId = META.appId, tasks = ["MANAGE", "CREATE_CONTENT"], quota = { quota_usage: 3, config: { quota_total: 100 } }, eligible = true, pages } = {}) {
  const gets = [];
  const get = async (path) => {
    gets.push(path);
    if (path === "app") return { id: appId };
    if (path === "me/permissions") return { data: granted.map((permission) => ({ permission, status: "granted" })) };
    if (path === IG) return { id: IG, username: "samplaskr", shopping_product_tag_eligibility: eligible };
    if (path === "me/accounts") return { data: pages ?? [{ id: "page1", tasks, instagram_business_account: { id: IG } }] };
    if (path === META.catalogId) return { id: META.catalogId, business: { id: META.businessId } };
    if (path.endsWith("/available_catalogs")) return { data: [{ catalog_id: META.catalogId }] };
    if (path.endsWith("/content_publishing_limit")) return { data: quota ? [quota] : [] };
    throw new Error(`unexpected ${path}`);
  };
  return { get, gets };
}
const ALL = ["pages_show_list", "pages_read_engagement", "ads_read", "business_management", "instagram_basic", "instagram_manage_insights", "instagram_content_publish", "instagram_shopping_tag_products", "catalog_management"];

test("P1: readiness needs Page link and tasks, a usable quota, both Page permissions and the SAMPLAS app", async () => {
  const ctx = context({ FACEBOOK_PAGE_ID: "page1" });
  const check = async (options, pageToken = async () => ({ checked: true, usable: true })) => { const g = permissionsGraph(options); const r = unwrap(await ctx.metaPermissionsCheck(g.get, META, pageToken)); return { r, gets: g.gets }; };
  let { r, gets } = await check({ granted: ALL });
  assert.deepEqual(r.readiness, { read: true, publish: true, productTags: true });
  assert.equal(gets.some((p) => /media_publish|product_tags/.test(p)), false, "GET only");
  assert.equal((await check({ granted: ALL, quota: null })).r.readiness.publish, false, "empty quota response");
  assert.equal((await check({ granted: ALL, quota: { quota_usage: 100, config: { quota_total: 100 } } })).r.readiness.publish, false, "quota reached");
  assert.equal((await check({ granted: ALL, tasks: ["ANALYZE"] })).r.readiness.publish, false, "no publishing task on the Page");
  ({ r } = await check({ granted: ALL.filter((p) => p !== "pages_read_engagement") }));
  assert.deepEqual(r.readiness, { read: false, publish: false, productTags: false });
  assert.deepEqual(r.groups.productTags.missing, ["pages_read_engagement"]);
  assert.deepEqual((await check({ granted: ALL, appId: "other" })).r.readiness, { read: false, publish: false, productTags: false });
  assert.equal((await check({ granted: ALL, eligible: false })).r.readiness.productTags, false);
});

test("permissions check uses only reads the graph-read rules allow", async () => {
  const ctx = context({ FACEBOOK_PAGE_ID: "page1" });
  const seen = [];
  const g = permissionsGraph({ granted: ALL });
  await ctx.metaPermissionsCheck(async (path, params = {}) => { seen.push([path, params]); return g.get(path); }, META, async () => ({ checked: true, usable: true }));
  for (const [path, params] of seen) assert.equal(await ctx.metaGraphReadRefusal(path, params, async () => ({})), null, path);
});

// ---- STEP 12-1E findings: each test fails on the v2 code and passes after the fix ----

test("12-1E A1: me/accounts returns only the configured SAMPLAS Page; refused without FACEBOOK_PAGE_ID", async () => {
  const ctx = context();
  const rule = { path: "me/accounts", fields: "id,name,tasks,instagram_business_account", onlyConfiguredPage: true };
  const out = unwrap(ctx.projectGraphResponse(rule, { fields: "id,name,tasks,instagram_business_account" }, { data: [
    { id: "page1", name: "SAMPLAS", tasks: ["MANAGE"], instagram_business_account: { id: IG }, access_token: "P1" },
    { id: "page2", name: "Other business", tasks: ["MANAGE"], instagram_business_account: { id: "999" }, access_token: "P2" }
  ], paging: { cursors: { before: "b", after: "a" } } }));
  assert.deepEqual(out.data.map((p) => p.id), ["page1"]);
  assert.equal(JSON.stringify(out).includes("Other business"), false);
  const none = context({ FACEBOOK_PAGE_ID: "" });
  assert.equal(await none.metaGraphReadRefusal("me/accounts", { fields: "id,tasks" }, async () => ({})), "FACEBOOK_PAGE_ID not configured");
});

test("12-1E A2: responses keep only the rule's fields per path (nodes, edges, nested edges, insights, ids)", async () => {
  const ctx = context();
  const match = async (path, params) => unwrap(await ctx.metaGraphReadMatch(path, params, async (id) => (id === "" ? { 1: { account_id: "111" } } : { owner: { id: IG } }))).rule;
  const project = async (path, params, body) => unwrap(ctx.projectGraphResponse(await match(path, params), params, body));
  assert.deepEqual(await project(IG, { fields: "id,followers_count" }, { id: IG, followers_count: 5, biography: "x", website: "y", business_discovery: { id: "z" } }), { id: IG, followers_count: 5 });
  const media = await project(`${IG}/media`, { fields: "id,timestamp,children{media_url}" }, { data: [{ id: "m", timestamp: "t", caption: "hidden", owner: { id: IG }, children: { data: [{ id: "c", media_url: "u", username: "hidden" }], paging: { next: "n" } } }], paging: { cursors: { after: "A", extra: 1 }, next: "https://graph.facebook.com/v25.0/x?after=A" } });
  assert.deepEqual(media, { data: [{ id: "m", timestamp: "t", children: { data: [{ id: "c", media_url: "u" }] } }], paging: { cursors: { after: "A" }, next: "https://graph.facebook.com/v25.0/x?after=A" } });
  const ads = await project("act_111/insights", { fields: "campaign_id,spend,actions", level: "campaign" }, { data: [{ campaign_id: "1", spend: "2", actions: [{ action_type: "purchase", value: "1" }], date_start: "2026-11-01", date_stop: "2026-11-01", account_name: "hidden" }] });
  assert.deepEqual(ads.data[0], { campaign_id: "1", spend: "2", actions: [{ action_type: "purchase", value: "1" }], date_start: "2026-11-01", date_stop: "2026-11-01" });
  const insights = await project(`${IG}/insights`, { metric: "reach", metric_type: "total_value" }, { data: [{ name: "reach", period: "day", total_value: { value: 3 }, id: "i", owner: "hidden" }] });
  assert.deepEqual(insights.data[0], { name: "reach", period: "day", total_value: { value: 3 }, id: "i" });
  const perms = await project("me/permissions", {}, { data: [{ permission: "ads_read", status: "granted", user_id: "hidden" }] });
  assert.deepEqual(perms.data, [{ permission: "ads_read", status: "granted" }]);
  const ids = await project("", { ids: "1", fields: "objective" }, { 1: { id: "1", objective: "SALES", account_id: "hidden", name: "hidden" } });
  assert.deepEqual(ids, { 1: { id: "1", objective: "SALES" } });
});

test("12-1E A3: ownership answers expire after the TTL and never carry over to a new token", async () => {
  const ctx = context({ META_ACCESS_TOKEN: "TOKEN_A" });
  ctx.metaAccessTokenEnvFallback = "TOKEN_A";
  let owner = IG, lookups = 0;
  const get = async () => { lookups += 1; return { owner: { id: owner } }; };
  const t0 = Date.now();
  assert.equal(await ctx.metaGraphOwned("media", ["9"], get, t0), true);
  assert.equal(await ctx.metaGraphOwned("media", ["9"], get, t0 + 60_000), true);
  assert.equal(lookups, 1, "cached within the TTL");
  owner = "other";
  assert.equal(await ctx.metaGraphOwned("media", ["9"], get, t0 + 11 * 60_000), false, "re-checked after the TTL");
  owner = IG;
  ctx.metaAccessTokenEnvFallback = "TOKEN_B";
  const before = lookups;
  assert.equal(await ctx.metaGraphOwned("media", ["9"], get, t0 + 11 * 60_000 + 1), true);
  assert.equal(lookups, before + 1, "a new token generation looks up again");
});

test("12-1E A4: direct and proxied paging accept only https://graph.facebook.com/v*/ URLs, replayed via graphGet", async () => {
  for (const env of [{ META_ACCESS_TOKEN: "ENV" }, PROXY]) {
    const calls = [];
    const ctx = context(env, async (url) => { calls.push(new URL(url)); return reply({ data: [] }); });
    ctx.metaAccessTokenEnvFallback = env.META_ACCESS_TOKEN;
    for (const bad of ["http://graph.facebook.com/v25.0/1/media?after=A", "https://graph.facebook.com.evil.example/v25.0/1/media", "https://evil.example/v25.0/1/media",
      "https://graph.facebook.com:8443/v25.0/1/media", "https://user@graph.facebook.com/v25.0/1/media", "https://graph.facebook.com/1/media", "not a url"]) {
      await assert.rejects(ctx.graphGetRawUrl(bad), /Unexpected Graph paging URL/, bad);
    }
    assert.equal(calls.length, 0, "nothing fetched for a rejected URL");
    await ctx.graphGetRawUrl("https://graph.facebook.com/v25.0/1/media?after=A&access_token=URL_TOKEN&pretty=0");
    const sent = calls[0];
    assert.equal(JSON.stringify(calls).includes("URL_TOKEN"), false, "the token inside a paging URL is never used");
    assert.equal(sent.searchParams.get("after"), "A");
    assert.equal(sent.searchParams.has("pretty"), false);
    if (env === PROXY) assert.equal(sent.searchParams.get("path"), "1/media");
    else assert.equal(sent.searchParams.get("access_token"), "ENV");
  }
});

test("12-1E A5/A6: readiness needs the configured Page explicitly and a usable Page token for publishing", async () => {
  const ok = async () => ({ checked: true, usable: true });
  // pageToken null = the real checkMetaPageToken
  const run = async (env, options, pageToken = ok) => unwrap(await context(env).metaPermissionsCheck(permissionsGraph({ granted: ALL, ...options }).get, META, pageToken ?? undefined));
  assert.deepEqual((await run({}, {})).readiness, { read: true, publish: true, productTags: true });
  let r = await run({ FACEBOOK_PAGE_ID: "" }, {});
  assert.deepEqual(r.readiness, { read: true, publish: false, productTags: false }, "no configured Page");
  r = await run({}, { pages: [{ id: "page2", tasks: ["MANAGE"], instagram_business_account: { id: IG } }] });
  assert.deepEqual(r.readiness, { read: true, publish: false, productTags: false }, "the IG account linked to another Page");
  r = await run({}, { pages: [{ id: "page1", tasks: ["MANAGE"], instagram_business_account: { id: "999" } }] });
  assert.equal(r.readiness.productTags, false, "configured Page not linked to the IG account");
  r = await run({}, {}, async () => ({ checked: true, usable: false, reason: "no Page token for FACEBOOK_PAGE_ID" }));
  assert.equal(r.readiness.publish, false);
  assert.equal(r.readiness.productTags, true);
  r = await run(PROXY, {}, null);
  assert.equal(r.pageToken.checked, false, "through the proxy the Page token is not visible");
  assert.equal(r.readiness.publish, false);
});

test("12-1E A6: the Page token check uses the token on the server and returns booleans only", async () => {
  const calls = [];
  const ctx = context({ META_ACCESS_TOKEN: "USER" }, async (url) => {
    const u = new URL(url); calls.push(u);
    if (u.pathname.endsWith("/me/accounts")) return reply({ data: [{ id: "page2", access_token: "OTHER_PAGE" }, { id: "page1", access_token: "PAGE_SECRET" }] });
    if (u.pathname.endsWith(`/${IG}`)) return reply({ id: IG });
    throw new Error(`unexpected ${u}`);
  });
  ctx.metaAccessTokenEnvFallback = "USER";
  const result = unwrap(await ctx.checkMetaPageToken(META));
  assert.deepEqual(result, { checked: true, usable: true });
  assert.equal(calls.at(-1).searchParams.get("access_token"), "PAGE_SECRET", "IG read with the configured Page's token");
  assert.equal(JSON.stringify(result).includes("SECRET"), false);
});

test("12-1E A7: network, JSON and 190 errors are recorded the same way on direct GET and the tag client, per token", async () => {
  let next = async () => reply({ id: "1" });
  const ctx = context({ META_ACCESS_TOKEN: "TOKEN_A" }, async () => next());
  ctx.metaAccessTokenEnvFallback = "TOKEN_A";
  const status = async () => unwrap(await ctx.metaConnectionStatus()).status;
  await ctx.graphGet("me");
  assert.equal(await status(), "connected");
  next = async () => { throw new Error("ECONNRESET"); };
  await assert.rejects(ctx.graphGet("me"), (error) => error.status === 0);
  assert.equal(await status(), "unavailable", "a network failure no longer leaves the previous ok");
  next = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("<html>"); } });
  await assert.rejects(ctx.graphGet("me"));
  assert.equal(await status(), "unavailable", "a JSON failure too");
  next = async () => reply({ id: "1" });
  await ctx.graphGet("me");
  ctx.metaAccessTokenEnvFallback = "TOKEN_B";
  assert.equal(await status(), "unverified", "a new token does not inherit the old token's state");
  const tags = createGraphClient({ getToken: async () => "TOKEN_B", fetchImpl: async () => reply(expired, 400), onResult: ctx.noteMetaTokenResult });
  await assert.rejects(tags.get("me/permissions"));
  assert.equal(await status(), "reconnect_required", "the tag client reports 190 for the same token");
  const network = createGraphClient({ getToken: async () => "TOKEN_B", fetchImpl: async () => { throw new Error("down"); }, onResult: ctx.noteMetaTokenResult });
  await assert.rejects(network.get("me"));
  assert.equal(await status(), "reconnect_required", "an outage does not hide the known 190");
});

test("12-1E A8: permissions-check requires a configured Basic credential, not a loopback HOST setting", () => {
  const route = section('if (url.pathname === "/api/meta/permissions-check") {', 'if (url.pathname === "/api/diagnostics/meta-token-store") {');
  assert.doesNotMatch(route.replace("(Boolean(env.CAFE24_PROXY_BASIC_AUTH) && isAuthorizedInternalRequest(req))", ""), /isAuthorizedInternalRequest\(req\)/);
});

test("12-1E A9: the read-only check never approves a write and no write path reads it", async () => {
  const r = unwrap(await context({ INSTAGRAM_PRODUCT_TAG_WRITES: "on" }).metaPermissionsCheck(permissionsGraph({ granted: ALL }).get, META, async () => ({ checked: true, usable: true })));
  assert.deepEqual(r.writeApproval, { grantedByThisCheck: false, productTagWrites: "on", productTagAutorun: "off" });
  assert.equal((source.match(/metaPermissionsCheck\(/g) || []).length, 2, "definition and the diagnostics route only");
  for (const file of ["instagram-product-tag-runner.mjs", "instagram-product-tags.mjs"]) {
    const text = await readFile(new URL(`../scripts/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /permissions-check|metaPermissionsCheck|readiness/, file);
  }
});


test("12-1G P1: Page token errors expose only HTTP status, Graph code and a fixed message", async () => {
  const secret = "SYNTHETIC_PAGE_SECRET";
  for (const failure of ["response", "transport", "page-list"]) {
    const ctx = context({ META_ACCESS_TOKEN: "USER" }, async (url) => {
      if (new URL(url).pathname.endsWith("/me/accounts")) {
        if (failure === "page-list") return reply({ error: { code: 10, message: secret } }, 403);
        return reply({ data: [{ id: "page1", access_token: secret }] });
      }
      if (failure === "transport") throw new Error(secret);
      return reply({ error: { code: 190, message: secret } }, 401);
    });
    const result = unwrap(await ctx.metaPermissionsCheck(permissionsGraph({ granted: ALL }).get, META));
    assert.equal(JSON.stringify(result).includes(secret), false);
    const [status, code] = failure === "response" ? [401, 190] : failure === "transport" ? [null, null] : [403, 10];
    assert.deepEqual(result.pageToken, { ok: false, status, code, error: "Page token verification failed" });
    assert.equal(result.readiness.publish, false);
  }
});

test("12-1G P1: catalog availability exposes no catalog metadata and unknown stays unknown", async () => {
  const path = `${IG}/available_catalogs`;
  const params = { fields: "catalog_id" };
  const rows = [{ catalog_id: META.catalogId, catalog_name: "SAMPLAS" }, { catalog_id: "987654", catalog_name: "FOREIGN_SHOP" }];
  for (const [configured, body, available] of [
    [META.catalogId, { data: rows }, true],
    [META.catalogId, { data: rows.slice(1) }, false],
    [META.catalogId, { data: rows.slice(1), paging: { next: "https://graph.facebook.com/fixture" } }, null],
    [META.catalogId, {}, null],
    ["", { data: rows }, null]
  ]) {
    const ctx = context({ META_CATALOG_ID: configured });
    const { rule } = await ctx.metaGraphReadMatch(path, params);
    assert.deepEqual(unwrap(ctx.projectGraphResponse(rule, params, body)), { availableToInstagram: available });
  }
  for (const [env, response, available] of [
    [{}, { data: rows }, true],
    [{}, { data: rows.slice(1) }, false],
    [PROXY, { availableToInstagram: true }, true],
    [PROXY, { availableToInstagram: null }, null],
    [{ META_CATALOG_ID: "" }, { data: rows }, null]
  ]) {
    const ctx = context(env);
    const g = permissionsGraph({ granted: ALL });
    const calls = [];
    const get = async (p) => { calls.push(p); return p === path ? response : g.get(p); };
    const result = unwrap(await ctx.metaPermissionsCheck(get, META, async () => ({ usable: true })));
    assert.equal(result.catalog.availableToInstagram, available);
    assert.equal(result.readiness.productTags, available === true);
    if (env.META_CATALOG_ID === "") assert.equal(calls.some(p => p === path || p === META.catalogId), false);
  }
});
