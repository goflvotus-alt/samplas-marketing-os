// SYSTEM DIRECTOR STEP 3: the five system tools over the real MCP route with local test JWTs, a synthetic store and a
// fake loopback Promotion API. No production OAuth, API or database.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { createMcpRoute, MAX_CONCURRENT } from "../scripts/mcp/mcp-route.mjs";
import { runReadTool } from "../scripts/mcp/read-tools.mjs";
import { initAnalyticsStore, registerCampaign, saveSnapshot, saveBaselineMembers, analyticsStorePath } from "../scripts/promotion-analytics.mjs";

const ISSUER = "https://samplas-test.auth0.example/";
const SUBJECT = "auth0|operator";
const MEMBER = "member-private-01";
const SYSTEM_TOOLS = ["get_system_health", "check_database_integrity", "check_backup_integrity", "get_scheduler_status", "check_promotion_api"];

async function listen(handler) {
  const server = createServer(handler);
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  return { port: server.address().port, base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); return new Promise(r => server.close(r)); } };
}

function seed(workDir) {
  const db = initAnalyticsStore(analyticsStorePath(workDir));
  const START = "2026-12-01T01:00:00.000Z";
  registerCampaign(db, { campaignId: "demo-crm", campaignName: "DEMO", campaignType: "CRM_CONVERSION", campaignStatus: "ACTIVE", primaryKpi: "conversion",
    coupons: [{ couponNo: "7000000000000000001", termsSnapshot: { couponNo: "7000000000000000001" } }], campaignStartAt: START, campaignEndAt: "2027-03-01T01:00:00.000Z",
    baselinePeriod: { since: "2026-09-01", until: "2026-11-30" } }, Date.parse(START));
  const period = { since: "2026-09-01", until: "2026-11-30" };
  saveSnapshot(db, { campaignId: "demo-crm", point: "BASELINE", calcVersion: "baseline-v1", asOf: START, source: "f", readCompleteness: "COMPLETE", completeness: "COMPLETE", now: Date.parse(START),
    payload: { period, issuedCouponCount: 1, uniqueCustomerCount: 1, testIssueCount: 0, excludedIssueCount: 0, buyers: 1, nonBuyers: 0, paidOrders: 1, paidAmount: 1, partialClaimOrders: 0 } });
  saveBaselineMembers(db, { campaignId: "demo-crm", calcVersion: "baseline-v1", period, now: Date.parse(START), members: [{ memberId: MEMBER, buyer: true, paidOrders: 1, partialClaimOrders: 0 }] });
  db.close();
}

async function setup(t, { authMode = "oauth", configured = true, withWorkDir = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "sysmcp-"));
  const workDir = join(root, "work");
  mkdirSync(workDir);
  seed(workDir);
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const jwks = await listen((req, res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ keys: [jwk] })); });
  // Fake Marketing OS: the Promotion API (diagnostics loopback) and the legacy upstream on one port.
  const api = { calls: [] };
  const os = await listen((req, res) => {
    api.calls.push(req.url);
    const send = body => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    const u = req.url;
    if (u === "/api/promotion-analytics/campaigns") return send({ ok: true, data: { campaigns: [{ campaignId: "demo-crm" }] }, meta: { completeness: "COMPLETE" } });
    if (u.endsWith("/history")) return send({ ok: true, data: { snapshots: [] }, meta: { completeness: "COMPLETE" } });
    if (u.endsWith("/observation")) return send({ ok: true, data: { crm: { completeness: "COMPLETE", performance: { eligibleCustomerCount: 1, purchasingCustomerCount: 0, purchaseConversionRate: 0, members: [MEMBER] } }, load: { upstreamCalls: 3, elapsedMs: 10, timeExceeded: false, budgetReached: false } }, meta: { completeness: "COMPLETE", ledgerAgreement: "SAME", baselineStatus: "STORED" } });
    if (u === "/api/promotion-analytics/campaigns/demo-crm") return send({ ok: true, data: { campaign: { campaignId: "demo-crm" }, baseline: { status: "STORED", revision: 1, initialMemberStatus: { BUYER: 1, NON_BUYER: 0, UNVERIFIED: 0 } } }, meta: { completeness: "COMPLETE" } });
    res.writeHead(404, { "Content-Type": "application/json" }); res.end("{}");
  });
  const handler = { fn: null };
  const app = await listen(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (!(await handler.fn(req, res, url))) { res.writeHead(404); res.end(); }
  });
  const resourceUrl = `${app.base}/mcp`;
  handler.fn = createMcpRoute({
    upstreamBaseUrl: os.base, timeoutMs: 2000, workDir: withWorkDir ? workDir : "", serverPort: os.port,
    auth: configured ? { resourceUrl, issuer: ISSUER, audience: resourceUrl, jwksUrl: `${jwks.base}/jwks.json`, allowedSubjects: [SUBJECT], mode: authMode }
      : { mode: authMode, allowedSubjects: [] }
  });
  const sign = (scope, { sub = SUBJECT, iss = ISSUER, aud = resourceUrl, exp = "5m", permissions } = {}) =>
    new SignJWT({ scope, ...(permissions ? { permissions } : {}) }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(iss).setAudience(aud).setSubject(sub).setIssuedAt().setExpirationTime(exp).sign(privateKey);
  let id = 0;
  const rpc = async (token, method, params = {}) => {
    const res = await fetch(resourceUrl, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    return { status: res.status, body: res.status === 202 ? null : await res.json() };
  };
  const list = async token => (await rpc(token, "tools/list")).body.result.tools.map(x => x.name);
  const call = async (token, name, args = {}) => (await rpc(token, "tools/call", { name, arguments: args })).body;
  t.after(async () => { await Promise.all([jwks.close(), os.close(), app.close()]); rmSync(root, { recursive: true, force: true }); });
  return { workDir, api, sign, rpc, list, call };
}

const files = workDir => readdirSync(join(workDir, "promotion-analytics")).sort();

test("system:read lists and runs exactly the five system tools; other scopes see none of them", async t => {
  const s = await setup(t);
  const system = await s.sign("openid system:read");
  assert.deepEqual(await s.list(system), SYSTEM_TOOLS, "system:read alone sees only the system tools");
  const tools = (await s.rpc(system, "tools/list")).body.result.tools;
  for (const x of tools) {
    assert.deepEqual(x.securitySchemes, [{ type: "oauth2", scopes: ["system:read"] }], x.name);
    assert.deepEqual([x.annotations.readOnlyHint, x.annotations.destructiveHint], [true, false], x.name);
    assert.equal(x.inputSchema.additionalProperties, false, x.name);
  }
  for (const name of SYSTEM_TOOLS) {
    const r = await s.call(system, name, name === "check_promotion_api" ? { campaignId: "demo-crm" } : {});
    assert.ok(r.result, name);
    const out = r.result.structuredContent;
    assert.equal(out.tool, name);
    assert.ok(["COMPLETE", "PARTIAL", "UNAVAILABLE"].includes(out.meta.completeness), name);
    assert.ok(Array.isArray(out.meta.notes) && out.meta.notes[0]?.startsWith("diagnostic result") || out.meta.notes.some(n => n.startsWith("diagnostic result")), name);
    assert.ok(!JSON.stringify(r).includes(MEMBER), `${name} leaks no member ID`);
  }
  const permissionsClaim = await s.sign("openid", { permissions: ["system:read"] });
  assert.deepEqual(await s.list(permissionsClaim), SYSTEM_TOOLS, "Auth0 RBAC permissions claim");

  for (const [label, scope] of [["samplas.read", "openid samplas.read"], ["coupon read", "openid coupon:read coupon:read_members coupon:read_orders"],
    ["member read", "openid member:read member:read_orders"], ["coupon writes", "openid coupon:create coupon:update coupon:issue"]]) {
    const token = await s.sign(scope);
    const names = await s.list(token);
    assert.ok(!names.some(n => SYSTEM_TOOLS.includes(n)), `${label} lists no system tool`);
    for (const name of SYSTEM_TOOLS) {
      const r = await s.call(token, name, name === "check_promotion_api" ? { campaignId: "demo-crm" } : {});
      assert.match(r.error?.message ?? "", /Unknown tool/, `${label} cannot call ${name} directly`);
    }
  }
  const combined = await s.list(await s.sign("openid samplas.read system:read"));
  for (const name of [...SYSTEM_TOOLS, "get_new_collection_sync_status"]) assert.ok(combined.includes(name), name);
  // system:read never opens a business, coupon, member or coupon-write tool.
  for (const name of ["get_sales_summary", "get_new_collection_sync_status", "list_coupon_campaigns", "get_member_profile", "preview_coupon_create", "execute_coupon_action", "verify_coupon_action"]) {
    assert.match((await s.call(system, name, {})).error?.message ?? "", /Unknown tool/, name);
  }
});

test("subject, expiry, issuer and audience are still checked for system:read tokens", async t => {
  const s = await setup(t);
  const cases = {
    "wrong subject": await s.sign("system:read", { sub: "auth0|someone-else" }),
    expired: await s.sign("system:read", { exp: Math.floor(Date.now() / 1000) - 3600 }),
    "wrong issuer": await s.sign("system:read", { iss: "https://evil.example/" }),
    "wrong audience": await s.sign("system:read", { aud: "https://other.example/mcp" }),
    "unknown scope only": await s.sign("system:write")
  };
  for (const [label, token] of Object.entries(cases)) {
    const r = await s.rpc(token, "tools/call", { name: "get_system_health", arguments: {} });
    assert.equal(r.status, 401, label);
  }
  assert.equal(s.api.calls.length, 0);
});

test("none and dev-noauth modes neither list nor run system tools", async t => {
  for (const authMode of ["none", "dev-noauth"]) {
    const s = await setup(t, { authMode, configured: false });
    const names = await s.list(null);
    assert.ok(names.length > 0, `${authMode} still lists the legacy tools`);
    assert.ok(!names.some(n => SYSTEM_TOOLS.includes(n)), `${authMode} lists no system tool`);
    for (const name of SYSTEM_TOOLS) assert.match((await s.call(null, name, { campaignId: "demo-crm" })).error?.message ?? "", /Unknown tool/, `${authMode} ${name}`);
    assert.ok(!s.api.calls.some(u => u.startsWith("/api/promotion-analytics")));
  }
});

test("direct dispatch without system:read gets FORBIDDEN; without a configured engine nothing runs", async () => {
  let opened = 0;
  const engine = async () => { opened += 1; return async () => ({ ok: true, data: { result: "PASS", checks: [] }, meta: { source: "x", asOf: "t", completeness: "COMPLETE", notes: [] } }); };
  for (const scopes of [[], ["samplas.read"], ["coupon:read", "member:read"], ["coupon:create", "coupon:update", "coupon:issue"]]) {
    for (const name of SYSTEM_TOOLS) {
      const r = await runReadTool(name, name === "check_promotion_api" ? { campaignId: "demo-crm" } : {}, null, { scopes, systemDiagnostics: engine });
      assert.deepEqual([r.ok, r.error.code], [false, "FORBIDDEN"], `${name} ${scopes}`);
    }
  }
  assert.equal(opened, 0, "the engine is never created without the grant");
  const none = await runReadTool("get_system_health", {}, null, { scopes: ["system:read"] });
  assert.equal(none.error.code, "UPSTREAM_UNAVAILABLE");
});

test("the engine loads on the first system call only; listing opens nothing; work folder and port come from the server", async t => {
  const s = await setup(t);
  const before = files(s.workDir);
  const token = await s.sign("system:read");
  await s.list(token);
  assert.deepEqual(files(s.workDir), before, "tools/list opens no store");
  await s.call(token, "check_database_integrity");
  const route = readFileSync(new URL("../scripts/mcp/mcp-route.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(route, /^import .*system-diagnostics/m, "no static import");
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(server, /system-diagnostics|createSystemDiagnostics/, "server start never loads or runs diagnostics");
  assert.match(server, /m\.createMcpRoute\(\{ \.\.\.m\.mcpConfigFromEnv\(env, port\), couponWriteDb, workDir \}\)/);
  assert.equal(MAX_CONCURRENT, 2, "MCP concurrency limit unchanged");
  const noWork = await setup(t, { withWorkDir: false });
  assert.equal((await noWork.call(await noWork.sign("system:read"), "get_system_health")).result.structuredContent.error.code, "UPSTREAM_UNAVAILABLE");
});

test("check_promotion_api: observe defaults to false (0 observation calls); observe true calls it once; bad input is refused before any call", async t => {
  const s = await setup(t);
  const token = await s.sign("system:read");
  let r = (await s.call(token, "check_promotion_api", { campaignId: "demo-crm" })).result.structuredContent;
  assert.equal(r.ok, true);
  assert.equal(s.api.calls.filter(u => u.endsWith("/observation")).length, 0);
  assert.equal(r.data.checks.find(c => c.name === "observation").status, "NOT_REQUESTED");
  r = (await s.call(token, "check_promotion_api", { campaignId: "demo-crm", observe: true })).result.structuredContent;
  assert.equal(s.api.calls.filter(u => u.endsWith("/observation")).length, 1);
  assert.equal(r.data.checks.find(c => c.name === "observation").ledgerAgreement, "SAME");
  assert.ok(!JSON.stringify(r).includes(MEMBER));
  const callsBefore = s.api.calls.length;
  const bad = [
    ["check_promotion_api", { campaignId: "../../etc/passwd" }], ["check_promotion_api", { campaignId: "demo-crm", observe: "true" }],
    ["check_promotion_api", { campaignId: "demo-crm", url: "http://169.254.169.254/" }], ["check_promotion_api", { campaignId: "x; rm -rf /" }],
    ["check_promotion_api", {}], ["check_database_integrity", { sql: "DELETE FROM campaigns" }], ["check_backup_integrity", { path: "/etc" }],
    ["get_system_health", { command: "env" }], ["get_scheduler_status", { workDir: "/tmp" }], ["check_promotion_api", { campaignId: "demo-crm", port: 22 }]
  ];
  for (const [name, args] of bad) {
    const out = (await s.call(token, name, args)).result.structuredContent;
    assert.deepEqual([out.ok, out.error.code], [false, "VALIDATION_FAILED"], `${name} ${JSON.stringify(args)}`);
  }
  assert.equal(s.api.calls.length, callsBefore, "no API call for refused input");
});

test("PII masking keeps SHA and SHA-256 values intact and still masks a phone number", async () => {
  const hash = "ab01012345678" + "c".repeat(51);
  const sha = "01012345678" + "d".repeat(29);
  const engine = async () => async () => ({ ok: true, data: { result: "PASS", checks: [{ name: "x", result: "PASS", logicalHash: hash, value: sha, note: "call 010-1234-5678" }] },
    meta: { source: "s", asOf: "2026-12-16T00:00:00.000Z", completeness: "COMPLETE", notes: [] } });
  const r = await runReadTool("check_database_integrity", {}, null, { scopes: ["system:read"], systemDiagnostics: engine });
  assert.equal(r.ok, true);
  assert.deepEqual([r.data.checks[0].logicalHash, r.data.checks[0].value], [hash, sha]);
  assert.equal(r.data.checks[0].note, "call [비공개]");
  assert.deepEqual([r.meta.dataAsOf, r.meta.completeness, r.meta.notes[0]], ["2026-12-16T00:00:00.000Z", "COMPLETE", "diagnostic result PASS"]);
});
