import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { createMcpRoute } from "../scripts/mcp/mcp-route.mjs";
import { createPromotionDashboardApi } from "../scripts/promotion-dashboard-api.mjs";
import { initAnalyticsStore, openAnalyticsStore, saveSnapshot } from "../scripts/promotion-analytics.mjs";
import { WELCOME, CALC_VERSION, aggregate, runCli } from "../scripts/welcome-performance.mjs";
import { createWelcomeDailyScheduler } from "../scripts/welcome-daily-scheduler.mjs";
import { createObservationGate } from "../scripts/promotion-dashboard-api.mjs";
import { READ_TOOLS } from "../scripts/mcp/read-tools.mjs";

const KST = s => Date.parse(`${s}+09:00`);
const ISSUER = "https://samplas-test.auth0.example/";
const SUBJECT = "auth0|operator";
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

// The WELCOME ledger as Cafe24 would return it: one test member (test2), plus customers without orders when asked.
function cafe24({ customers = [] } = {}) {
  const rows = [{ member_id: "test2", issue_no: "6087000000000000001", issued_date: "2026-12-19T17:35:00+09:00" },
    ...customers.map((c, i) => ({ member_id: c.id, issue_no: `60870000000000001${10 + i}`, issued_date: c.issued }))]
    .map(r => ({ coupon_no: WELCOME.couponNo, expiration_date: "2027-03-19T23:59:59+09:00", used_coupon: "F", ...r }));
  return {
    async getCouponJson(path, p) {
      if (path === "/api/coupon-director/coupons") return { coupons: [{ coupon_no: WELCOME.couponNo, issued_count: String(rows.length) }] };
      if (path.endsWith("/issues")) {
        let r = rows.filter(x => !p.member_id || x.member_id === p.member_id);
        if (p.since_issue_no) r = r.filter(x => BigInt(x.issue_no) > BigInt(p.since_issue_no));
        return { issues: r.slice(p.offset, p.offset + p.limit) };
      }
      if (path === "/api/coupon-director/orders/coupons") return { coupons: [] };
      throw new Error(`unexpected ${path}`);
    },
    async getMemberJson(path, p) {
      if (path === "/api/member-director/customers") return { customers: customers.filter(c => c.id === p.member_id).map(c => ({ member_id: c.id, created_date: c.signup })) };
      if (path === "/api/member-director/orders") return { orders: [] };
      throw new Error(`unexpected ${path}`);
    }
  };
}

function world() {
  const workDir = mkdtempSync(join(tmpdir(), "welcome-status-"));
  const dir = join(workDir, "promotion-analytics");
  mkdirSync(dir, { recursive: true });
  const storePath = join(dir, "promotion-analytics.sqlite");
  initAnalyticsStore(storePath).close();
  const clock = { t: KST("2026-12-20T09:00:00") };
  const api = createPromotionDashboardApi({ authorized: () => true, storePath, upstream: () => { throw new Error("no live read"); }, now: () => clock.t });
  const get = async path => {
    const res = { headers: {}, setHeader() {}, writeHead(s) { this.status = s; }, end(b) { this.body = JSON.parse(b); } };
    await api({ method: "GET" }, res, new URL(`http://127.0.0.1${path}`));
    return res;
  };
  const daily = day => get(`/api/promotion-analytics/campaigns/welcome-signup/daily${day ? `?day=${day}` : ""}`);
  const config = c => writeFileSync(join(dir, "welcome-scheduler.json"), typeof c === "string" ? c : JSON.stringify(c));
  const state = (day, s) => { const d = join(dir, "scheduler", "runs", "welcome-signup", "daily"); mkdirSync(d, { recursive: true }); writeFileSync(join(d, `${day}.json`), typeof s === "string" ? s : JSON.stringify({ day, ...s })); };
  const manual = (up = cafe24()) => runCli(["collect", "--execute"], { env: { WORK_DIR: workDir }, upstream: up, now: () => clock.t });
  const scheduler = (up = cafe24()) => createWelcomeDailyScheduler({ workDir, env: {}, now: () => clock.t, log: { log() {}, error() {} },
    load: async () => ({ gate: createObservationGate() }), collect: opts => runCli(["collect", "--execute"], { ...opts, upstream: up }) });
  return { workDir, dir, storePath, clock, get, daily, config, state, manual, scheduler };
}

test("disabled, before the run time, not run, and no data: never shown as collected", async () => {
  const w = world();
  let r = await w.daily();
  assert.equal(r.status, 200);
  assert.equal(r.body.data.reportDay, "2026-12-20");
  assert.equal(r.body.data.scheduler.status, "DISABLED");
  assert.equal(r.body.data.scheduler.config, "ABSENT");
  assert.equal(r.body.data.snapshot, null);
  assert.equal(r.body.data.reportable, false);
  assert.equal(r.body.data.issues.status, "NOT_COLLECTED");
  assert.equal(r.body.data.issues.customerIssues, null, "not collected is null, not 0");
  assert.equal(r.body.data.performance.customerCohortMembers, null);
  assert.equal(r.body.data.performance.conversion["D+7"].status, "NOT_COLLECTED");
  assert.equal(r.body.meta.completeness, "UNAVAILABLE");
  w.config({ enabled: false });
  assert.equal((await w.daily()).body.data.scheduler.status, "DISABLED");
  w.config({ enabled: true });
  r = await w.daily();
  assert.equal(r.body.data.scheduler.status, "NOT_RUN");
  assert.equal(r.body.data.scheduler.scheduledTimePassed, false, "09:00 KST: scheduled, not yet due");
  assert.equal(r.body.data.scheduler.scheduledAt, "2026-12-20T02:00:00.000Z");
  w.clock.t = KST("2026-12-20T12:15:00");
  r = await w.daily();
  assert.equal(r.body.data.scheduler.status, "NOT_RUN");
  assert.equal(r.body.data.scheduler.scheduledTimePassed, true, "12:15 KST: due and still not run");
  for (const bad of ["{", '{"enabled":"yes"}', '{"enabled":true,"x":1}']) {
    w.config(bad);
    assert.equal((await w.daily()).body.data.scheduler.status, "CONFIG_INVALID", bad);
  }
});

test("scheduled run SUCCEEDED: reportable, figures without test members, 0 customers is 0 not null", async () => {
  const w = world();
  w.config({ enabled: true });
  w.clock.t = KST("2026-12-20T11:00:00");
  await w.scheduler()();
  w.clock.t = KST("2026-12-20T12:15:00");
  const r = await w.daily();
  const d = r.body.data;
  assert.equal(d.scheduler.status, "SUCCEEDED");
  assert.equal(d.scheduler.ledgerMode, "FULL");
  assert.equal(d.snapshot.origin, "SCHEDULED");
  assert.equal(d.snapshot.completeness, "COMPLETE");
  assert.equal(d.reportable, true);
  assert.deepEqual(d.issues, { status: "COLLECTED", source: "welcome_members (current store)", totalIssues: 1, testIssues: 1, customerIssues: 0,
    newIssues: 0, newTestIssues: 0, newCustomerIssues: 0, missingFromLedgerIssues: 0, issuedAtUnknownIssues: 0 }, "the 12-19 test issue is not new on 12-20");
  assert.equal(d.performance.status, "COLLECTED");
  assert.equal(d.performance.customerCohortMembers, 0, "test member excluded; a real 0");
  assert.equal(d.performance.firstPurchaseMembers, 0);
  assert.equal(d.performance.financialStatus, "COMPLETE", "0 customer coupon uses, complete ledger: a real 0");
  assert.equal(d.performance.netSales, null);
  assert.deepEqual(d.performance.allSignups, { value: null, status: "NOT_COLLECTED" });
  assert.equal(d.performance.conversion["D+7"].status, "NO_MATURED_MEMBERS");
  assert.equal(d.performance.conversion["D+7"].conversionRate, null);
  assert.equal(d.performance.conversion["D+7"].maturedMembers, 0);
  assert.deepEqual(Object.keys(d.performance.conversion), ["D+7", "D+14", "D+30", "D+60", "D+90", "D+120"]);
  assert.equal(d.performance.conversion["D+120"].status, "NOT_COLLECTED", "the engine has no D+120 window");
  // The day of the test issue counts it as new, split as a test issue.
  const prev = (await w.daily("2026-12-19")).body.data.issues;
  assert.deepEqual([prev.newIssues, prev.newTestIssues, prev.newCustomerIssues], [1, 1, 0]);
});

test("today failed after a COMPLETE yesterday: yesterday is never today's result", async () => {
  const w = world();
  w.config({ enabled: true });
  w.clock.t = KST("2026-12-19T11:00:00");
  await w.scheduler()();
  w.clock.t = KST("2026-12-20T11:00:00");
  const failing = { ...cafe24(), async getCouponJson() { throw Object.assign(new Error("down"), { code: "UPSTREAM_UNAVAILABLE" }); } };
  await w.scheduler(failing)();
  const d = (await w.daily()).body.data;
  assert.equal(d.reportDay, "2026-12-20");
  assert.equal(d.scheduler.status, "FAILED");
  assert.equal(d.scheduler.code, "UPSTREAM_UNAVAILABLE");
  assert.equal(d.snapshot, null);
  assert.equal(d.reportable, false);
  assert.equal(d.performance.status, "NOT_COLLECTED");
  assert.deepEqual(d.latestCollection && [d.latestCollection.day, d.latestCollection.completeness], ["2026-12-19", "COMPLETE"], "shown apart, with its own day");
  assert.equal((await w.daily("2026-12-19")).body.data.reportable, true);
});

test("manual snapshot vs scheduled success; several revisions on one day", async () => {
  const w = world();
  w.clock.t = KST("2026-12-20T10:00:00");
  await w.manual();
  let d = (await w.daily()).body.data;
  assert.equal(d.snapshot.origin, "MANUAL");
  assert.equal(d.scheduler.status, "DISABLED");
  assert.equal(d.reportable, false, "a manual collection is not the daily run");
  w.config({ enabled: true });
  w.clock.t = KST("2026-12-20T11:00:00");
  await w.scheduler()();
  w.clock.t = KST("2026-12-20T11:30:00");
  await w.manual(); // a later manual run on the same day
  d = (await w.daily()).body.data;
  assert.deepEqual(d.snapshot.revisions.map(s => [s.revision, s.origin]), [[1, "MANUAL"], [2, "SCHEDULED"], [3, "MANUAL"]]);
  assert.equal(d.snapshot.revision, 2, "the scheduled revision is the day's result");
  assert.equal(d.snapshot.asOf, d.scheduler.collectionAsOf);
  assert.equal(d.reportable, true);
});

test("RUNNING, PARTIAL, UNVERIFIED, NEEDS_REVIEW and broken state files are told apart", async () => {
  const w = world();
  w.config({ enabled: true });
  w.clock.t = KST("2026-12-20T12:15:00");
  const cases = [
    [{ state: "RUNNING", startedAt: "2026-12-20T02:00:00.000Z" }, "RUNNING"],
    [{ state: "PARTIAL", code: "PARTIAL", result: { asOf: "2026-12-20T02:00:01.000Z", reasons: ["LEDGER_INCOMPLETE"] } }, "PARTIAL"],
    [{ state: "UNVERIFIED", code: "UNVERIFIED", result: { asOf: "2026-12-20T02:00:01.000Z", reasons: [] } }, "UNVERIFIED"],
    [{ state: "NEEDS_REVIEW", code: "INTERRUPTED" }, "NEEDS_REVIEW"],
    [{ state: "FAILED", code: "UPSTREAM_UNAVAILABLE" }, "FAILED"],
    ["{broken", "STATE_INVALID"],
    [{ state: "DONE" }, "STATE_INVALID"]
  ];
  for (const [s, want] of cases) {
    w.state("2026-12-20", s);
    const d = (await w.daily()).body.data;
    assert.equal(d.scheduler.status, want, JSON.stringify(s));
    assert.equal(d.reportable, false);
  }
  w.state("2026-12-20", { state: "PARTIAL", code: "bad code /var/data", result: { reasons: ["LEDGER_INCOMPLETE", "secret text"] } });
  const d = (await w.daily()).body.data;
  assert.equal(d.scheduler.code, null, "only codes pass");
  assert.deepEqual(d.scheduler.reasons, ["LEDGER_INCOMPLETE"]);
  // A state for another day in the file is not this day's state.
  w.state("2026-12-20", JSON.stringify({ day: "2026-12-19", state: "SUCCEEDED" }));
  assert.equal((await w.daily()).body.data.scheduler.status, "STATE_INVALID");
});

test("decided rates, undecided null and amounts from a stored snapshot", async () => {
  const w = world();
  w.clock.t = KST("2026-12-20T10:00:00");
  await w.manual(); // registers the campaign
  const asOf = "2027-02-01T02:00:00.000Z";
  const rec = (signup, conv, extra = {}) => ({ classification: "CUSTOMER", signupAt: signup, issuedAt: signup, measurable: true, asOf, conversions: conv, ...extra });
  const payload = aggregate([
    rec("2026-12-21T10:00:00+09:00", { 7: true, 14: true, 30: true }, { purchaser: true, couponUsed: true, firstPurchaseAt: "2026-12-22T10:00:00+09:00", firstPurchaseAmount: 50000, purchases: [{ at: "2026-12-22T10:00:00+09:00", amount: 50000, coupon: true }] }),
    rec("2026-12-22T10:00:00+09:00", { 7: false, 14: null, 30: false }, { purchaser: false, couponUsed: null }),
    { classification: "TEST", signupAt: "2026-12-21T10:00:00+09:00", issuedAt: "2026-12-21T10:00:00+09:00", measurable: true, asOf, conversions: { 7: true }, purchaser: true, couponUsed: true }
  ], { from: "2026-12-19", to: "2027-02-01" });
  const db = openAnalyticsStore(w.storePath);
  saveSnapshot(db, { campaignId: WELCOME.campaignId, point: "DAILY:2027-02-01", calcVersion: CALC_VERSION, asOf, source: "test",
    readCompleteness: "COMPLETE", completeness: "COMPLETE", unverified: [], payload, now: Date.parse(asOf) });
  db.close();
  w.clock.t = KST("2027-02-01T12:00:00");
  const p = (await w.daily("2027-02-01")).body.data.performance;
  assert.equal(p.customerCohortMembers, 2, "the test member is not in the figures");
  assert.equal(p.couponUsers, 1);
  assert.equal(p.couponUsageUndecided, 1);
  assert.equal(p.firstPurchaseMembers, 1);
  assert.equal(p.firstPurchaseAmountConfirmedSubtotal, 50000);
  assert.equal(p.financialStatus, "UNVERIFIED");
  assert.deepEqual(p.conversion["D+7"], { maturedMembers: 2, convertedMembers: 1, undecidedMembers: 0, conversionRate: 0.5, status: "DECIDED" });
  assert.equal(p.conversion["D+14"].status, "UNDECIDED");
  assert.equal(p.conversion["D+14"].conversionRate, null);
  assert.equal(p.conversion["D+14"].undecidedMembers, 1);
  assert.equal(p.conversion["D+30"].conversionRate, 0.5);
});

test("day input: default today (KST), malformed, impossible, future and extra queries refused", async () => {
  const w = world();
  w.clock.t = Date.parse("2026-12-19T15:30:00Z"); // 00:30 KST on the 20th
  assert.equal((await w.daily()).body.data.reportDay, "2026-12-20");
  for (const q of ["?day=2026-13-01", "?day=2026-02-30", "?day=20261220", "?day=2026-12-21", "?day=", "?day=2026-12-20&day=2026-12-19", "?day=2026-12-20&x=1", "?from=2026-12-01"]) {
    const r = await w.get(`/api/promotion-analytics/campaigns/welcome-signup/daily${q}`);
    assert.equal(r.status, 400, q);
    assert.equal(r.body.ok, false);
  }
  assert.equal((await w.get("/api/promotion-analytics/campaigns/garage-receipt-final/daily")).status, 404, "daily is WELCOME only");
  assert.equal((await w.get("/api/promotion-analytics/campaigns/welcome-signup/history?day=2026-12-20")).status, 400, "other routes still take no query");
});

test("history: WELCOME snapshots carry the WELCOME figures; no member, issue, path or credential anywhere", async () => {
  const w = world();
  w.config({ enabled: true });
  w.clock.t = KST("2026-12-20T11:00:00");
  await w.scheduler()();
  const h = await w.get("/api/promotion-analytics/campaigns/welcome-signup/history");
  assert.equal(h.status, 200);
  const snap = h.body.data.snapshots.find(s => s.point === "DAILY:2026-12-20");
  assert.deepEqual(Object.keys(snap.payload), ["from", "to", "cohort", "transaction", "allSignupsReference", "financialStatus", "netSales", "causalLift"]);
  const text = JSON.stringify(h.body) + JSON.stringify((await w.daily()).body);
  for (const secret of ["test2", "6087000000000000001", w.workDir, "welcome-scheduler.json", "Basic "]) assert.equal(text.includes(secret), false, secret);
});

// The real MCP route (OAuth, JSON-RPC tools/call) -> real upstream client -> real dashboard API over loopback HTTP.
test("MCP get_welcome_daily_status through the real route and client", async () => {
  const w = world();
  w.config({ enabled: true });
  w.clock.t = KST("2026-12-20T11:00:00");
  await w.scheduler()();
  w.clock.t = KST("2026-12-20T12:15:00");
  const api = createPromotionDashboardApi({ storePath: w.storePath, upstream: () => { throw new Error("no live read"); }, now: () => w.clock.t,
    authorized: req => String(req.headers.host || "").split(":")[0] === "127.0.0.1" && LOOPBACK.has(req.socket?.remoteAddress) });
  const servers = [];
  const listen = async handler => {
    const s = createServer(handler);
    await new Promise(r => s.listen(0, "127.0.0.1", r));
    servers.push(s);
    return `http://127.0.0.1:${s.address().port}`;
  };
  const seen = [];
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const jwks = await listen((req, res) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ keys: [jwk] })); });
  const upstream = await listen((req, res) => { const u = new URL(req.url, "http://127.0.0.1"); seen.push(u.pathname + u.search); return api(req, res, u); });
  const handler = { fn: null };
  const app = await listen(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (!(await handler.fn(req, res, url))) { res.writeHead(404); res.end(); }
  });
  const resourceUrl = `${app}/mcp`;
  handler.fn = createMcpRoute({ upstreamBaseUrl: upstream, timeoutMs: 5000,
    auth: { resourceUrl, issuer: ISSUER, audience: resourceUrl, jwksUrl: `${jwks}/jwks.json`, allowedSubjects: [SUBJECT], mode: "oauth", isRender: false } });
  const token = await new SignJWT({ scope: "openid samplas.read" }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(ISSUER).setAudience(resourceUrl)
    .setSubject(SUBJECT).setIssuedAt().setExpirationTime("5m").sign(privateKey);
  const rpc = async body => (await fetch(resourceUrl, { method: "POST", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` } })).json();
  const call = async args => {
    const r = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_welcome_daily_status", arguments: args } });
    return JSON.parse(r.result.content[0].text);
  };
  try {
    const tools = (await rpc({ jsonrpc: "2.0", id: 9, method: "tools/list", params: {} })).result.tools;
    const tool = tools.find(t => t.name === "get_welcome_daily_status");
    assert.ok(tool, "listed for a samplas.read token");
    assert.equal(tool.inputSchema.additionalProperties, false);
    let out = await call({});
    assert.equal(out.ok, true);
    assert.equal(out.data.reportDay, "2026-12-20");
    assert.equal(out.data.reportable, true);
    assert.equal(out.data.scheduler.status, "SUCCEEDED");
    assert.equal(out.meta.completeness, "COMPLETE");
    assert.deepEqual(seen.at(-1), "/api/promotion-analytics/campaigns/welcome-signup/daily", "no day: the server's KST today");
    out = await call({ day: "2026-12-19" });
    assert.equal(out.data.reportDay, "2026-12-19");
    assert.equal(out.data.reportable, false);
    assert.equal(out.meta.completeness, "UNAVAILABLE");
    for (const bad of [{ day: "2026/12/19" }, { day: "x" }, { other: 1 }]) {
      const r = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_welcome_daily_status", arguments: bad } });
      const body = r.result ? JSON.parse(r.result.content[0].text) : r;
      assert.equal(body.ok ?? false, false, JSON.stringify(bad));
    }
    const future = await call({ day: "2026-12-21" });
    assert.equal(future.ok, false);
    assert.equal(future.error.code, "VALIDATION_FAILED");
    assert.equal(JSON.stringify(out).includes(w.workDir), false);
  } finally {
    for (const s of servers) { s.closeAllConnections(); await new Promise(r => s.close(r)); }
  }
});

test("07-J-6 added fields: new snapshot exposes A/B/C, an old snapshot keeps old fields and gives null for the new ones", async () => {
  const w = world();
  w.clock.t = KST("2026-12-20T10:00:00");
  await w.manual();
  const asOf = "2026-12-20T03:47:00.000Z";
  const rec = (x = {}) => ({ classification: "CUSTOMER", signupAt: "2026-12-19T21:15:00+09:00", issuedAt: "2026-12-19T21:15:00+09:00", measurable: true, asOf, conversions: {}, purchaser: false, couponUsed: false, couponUseCount: 0, purchases: [], ...x });
  const payload = aggregate([rec(), rec({ purchaser: true, firstPurchaseAt: "2026-12-20T01:28:00+09:00", firstPurchaseAmount: 174000,
    purchases: [{ at: "2026-12-20T01:28:00+09:00", amount: 174000, coupon: false }] }), rec()], { from: "2026-12-19", to: "2026-12-20" });
  const { firstPurchaseRateToDate, couponOrderPaid, financial, ...oldCohort } = payload.cohort;
  const db = openAnalyticsStore(w.storePath);
  const save = (point, pl, calcVersion = CALC_VERSION) => saveSnapshot(db, { campaignId: WELCOME.campaignId, point, calcVersion, asOf, source: "test",
    readCompleteness: "COMPLETE", completeness: "COMPLETE", unverified: [], payload: pl, now: Date.parse(asOf) });
  save("DAILY:2026-12-20", payload);
  save("DAILY:2026-12-19", { ...payload, cohort: oldCohort, financialStatus: "UNVERIFIED" }, "welcome-cohort-v1"); // a real stored v1 snapshot
  db.close();
  w.clock.t = KST("2026-12-20T12:00:00");
  const p = (await w.daily("2026-12-20")).body.data.performance;
  assert.equal(p.firstPurchaseMembers, 1, "old fields unchanged");
  assert.deepEqual(p.firstPurchaseRateToDate, { firstPurchaseMembers: 1, members: 3, undecidedMembers: 0, rate: 1 / 3, status: "COMPLETE" });
  assert.deepEqual([p.couponUsageRate, p.couponUsageDenominator, p.couponUsageUndecided, p.transactionCouponOrders], [0, 3, 0, 0], "real zeros");
  assert.deepEqual([p.couponOrderPaid.orders, p.couponOrderPaid.paidAmountConfirmedSubtotal, p.couponOrderPaid.status], [0, 0, "COMPLETE"]);
  // STEP 07-K-5: 0 coupon uses with a complete ledger and attribution is a real COMPLETE 0; live check stays UNVERIFIED.
  const { coupon, ...fin } = p.financial;
  assert.deepEqual(fin, { discountConfirmedSubtotal: 0, discountUnconfirmedUses: 0, discountBurdenAfterClaims: 0, couponOrderNetSales: 0, financialStatus: "COMPLETE",
    calcVersion: CALC_VERSION, liveVerification: "UNVERIFIED" });
  assert.deepEqual([coupon.historicalCouponOrders, coupon.validCouponOrders, coupon.status], [0, 0, "COMPLETE"]);
  assert.equal(p.netSales, null);
  const old = (await w.daily("2026-12-19")).body.data.performance;
  assert.equal(old.firstPurchaseMembers, 1);
  assert.deepEqual([old.firstPurchaseRateToDate, old.couponOrderPaid], [null, null], "not in the old snapshot: null, never 0");
  assert.equal(old.couponUsageRate, 0);
  assert.deepEqual([old.financial.coupon, old.financial.discountBurdenAfterClaims, old.financial.couponOrderNetSales, old.financial.financialStatus, old.financial.calcVersion],
    [null, null, null, "UNVERIFIED", "welcome-cohort-v1"], "v1 snapshot still read; no financial block: null");
  const none = (await w.daily("2026-12-18")).body.data.performance;
  assert.deepEqual([none.status, none.couponUsageRate, none.transactionCouponOrders, none.couponOrderPaid, none.financial.financialStatus], ["NOT_COLLECTED", null, null, null, "UNVERIFIED"]);
});

// STEP 07-K-5-R-3: a day whose run kept a coupon member's record (PR #147): dashboard and MCP never show its last
// finance as current; a subtotal with nothing confirmed is null (not 0); a confirmed 0 stays 0.
test("kept member: dashboard and MCP show no current figure for its last finance; null is not 0", async () => {
  const w = world();
  w.clock.t = KST("2026-12-20T10:00:00");
  await w.manual();
  const asOf = "2026-12-20T03:47:00.000Z";
  const order = (hash, paid, discount) => ({ hash, current: true, linked: true, state: "VALID", initialPaid: paid, paid, paidExShipping: paid, initialDiscount: discount, discount, pointIncentive: 0 });
  const buyer = (memberId, o) => ({ memberId, classification: "CUSTOMER", signupAt: "2026-12-19T21:15:00+09:00", issuedAt: "2026-12-19T21:15:00+09:00", measurable: true, asOf,
    conversions: {}, purchaser: true, couponUsed: true, couponUseCount: 1, couponUseUnlinked: 0, firstPurchaseAt: "2026-12-20T01:28:00+09:00", firstPurchaseAmount: o.paid,
    purchases: [{ at: "2026-12-20T01:28:00+09:00", amount: o.paid, coupon: true }], couponOrders: [o] });
  const recs = [buyer("a", order("h1", 90000, 10000)), buyer("b", order("h2", 45000, 5000))];
  const range = { from: "2026-12-19", to: "2026-12-20" };
  const db = openAnalyticsStore(w.storePath);
  const save = (point, pl) => saveSnapshot(db, { campaignId: WELCOME.campaignId, point, calcVersion: CALC_VERSION, asOf, source: "test",
    readCompleteness: "PARTIAL", completeness: "PARTIAL", unverified: ["MEMBER_READ_PARTIAL"], payload: pl, now: Date.parse(asOf) });
  save("DAILY:2026-12-20", aggregate(recs, range, { keptMembers: new Set(["a"]) }));
  save("DAILY:2026-12-19", aggregate(recs, range, { keptMembers: new Set(["a", "b"]) }));
  db.close();
  w.clock.t = KST("2026-12-20T12:00:00");
  const body = (await w.daily("2026-12-20")).body;
  const p = body.data.performance;
  assert.deepEqual([p.financial.couponOrderNetSales, p.financial.discountBurdenAfterClaims, p.financial.financialStatus], [null, null, "PARTIAL"]);
  const c = p.financial.coupon;
  assert.deepEqual([c.paidAfterClaimsConfirmedSubtotal, c.discountBurdenConfirmedSubtotal, c.paidAfterClaimsUnconfirmedOrders, c.keptMembers, c.keptOrders, c.validCouponOrders, c.validCouponMembers, c.status],
    [45000, 5000, 1, 1, 1, null, null, "PARTIAL"], "only member b is current");
  const all = (await w.daily("2026-12-19")).body.data.performance.financial.coupon;
  assert.deepEqual([all.paidAfterClaimsConfirmedSubtotal, all.discountBurdenConfirmedSubtotal, all.paidExShippingConfirmedSubtotal, all.keptMembers, all.status], [null, null, null, 2, "PARTIAL"], "nothing current: null, not 0");
  // MCP get_welcome_daily_status returns the dashboard data unchanged.
  const tool = READ_TOOLS.find(t => t.name === "get_welcome_daily_status");
  const out = await tool.run({ day: "2026-12-20" }, { getJson: async () => body });
  const mc = out.data.performance.financial;
  assert.deepEqual([mc.couponOrderNetSales, mc.coupon.paidAfterClaimsConfirmedSubtotal, mc.coupon.keptMembers, mc.coupon.validCouponOrders], [null, 45000, 1, null]);
});

test("R-5-B: dashboard and MCP: v1/attribution-open and BATCH_LIMIT days expose no final figure; v1-only is null, not 0", async () => {
  const w = world();
  w.clock.t = KST("2026-12-20T10:00:00");
  await w.manual();
  const asOf = "2026-12-20T03:47:00.000Z";
  const v1 = memberId => ({ memberId, classification: "CUSTOMER", signupAt: "2026-12-19T21:15:00+09:00", issuedAt: "2026-12-19T21:15:00+09:00", measurable: true, asOf,
    conversions: {}, purchaser: true, couponUsed: true, couponUseCount: 1, firstPurchaseAt: "2026-12-20T01:28:00+09:00", firstPurchaseAmount: 90000,
    purchases: [{ at: "2026-12-20T01:28:00+09:00", amount: 90000, coupon: true }] });
  const range = { from: "2026-12-19", to: "2026-12-20" };
  const db = openAnalyticsStore(w.storePath);
  const save = (point, pl, c) => saveSnapshot(db, { campaignId: WELCOME.campaignId, point, calcVersion: CALC_VERSION, asOf, source: "test",
    readCompleteness: c, completeness: c, unverified: c === "COMPLETE" ? [] : ["BATCH_LIMIT_MORE_MEMBERS_PENDING"], payload: pl, now: Date.parse(asOf) });
  save("DAILY:2026-12-20", aggregate([v1("a")], range), "COMPLETE");
  // BATCH_LIMIT day: a COMPLETE aggregate downgraded by the partial run (collectWelcome), as stored.
  const o = { hash: "h", current: true, linked: true, state: "VALID", initialPaid: 45000, paid: 45000, paidExShipping: 45000, initialDiscount: 5000, discount: 5000, pointIncentive: 0 };
  const batch = aggregate([{ ...v1("b"), couponUseUnlinked: 0, couponOrders: [o] }], range);
  assert.equal(batch.cohort.financial.status, "COMPLETE");
  batch.cohort.financial.status = "PARTIAL"; batch.financialStatus = "PARTIAL";
  save("DAILY:2026-12-19", batch, "PARTIAL");
  db.close();
  w.clock.t = KST("2026-12-20T12:00:00");
  const body = (await w.daily("2026-12-20")).body;
  const f = body.data.performance.financial;
  assert.deepEqual([f.couponOrderNetSales, f.discountBurdenAfterClaims, f.coupon.paidAfterClaimsConfirmedSubtotal, f.coupon.discountBurdenConfirmedSubtotal,
    f.coupon.initialPaidConfirmedSubtotal, f.coupon.validCouponOrders, f.coupon.membersWithoutFinance, f.coupon.status], [null, null, null, null, null, null, 1, "UNVERIFIED"]);
  const b = (await w.daily("2026-12-19")).body.data.performance.financial;
  assert.deepEqual([b.couponOrderNetSales, b.discountBurdenAfterClaims, b.financialStatus, b.coupon.status], [null, null, "PARTIAL", "PARTIAL"], "batch day: no final figure");
  const tool = READ_TOOLS.find(t => t.name === "get_welcome_daily_status");
  const out = await tool.run({ day: "2026-12-20" }, { getJson: async () => body });
  assert.deepEqual(out.data.performance.financial, f, "MCP returns the dashboard data unchanged");
});
