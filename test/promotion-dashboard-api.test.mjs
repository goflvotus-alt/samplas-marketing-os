// PROMOTION ANALYTICS STEP 5-B: dashboard read-only API. Synthetic store and fake upstream only: no live Cafe24 call,
// no production store.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPromotionDashboardApi } from "../scripts/promotion-dashboard-api.mjs";
import { ToolError } from "../scripts/mcp/upstream.mjs";
import { backupAnalyticsStore, initAnalyticsStore, openAnalyticsStoreReadOnly, registerCampaign, saveBaselineMembers, saveSnapshot } from "../scripts/promotion-analytics.mjs";

const ID = "garage-receipt-final";
const COUPON = "6086973523300001311";
const TEST_ISSUE = "6086973556601830181";
const ISSUED = "2026-12-11T06:25:23.000Z", EXPIRES = "2027-03-11T06:25:23.000Z";
const READ = "2026-12-25T00:00:00.000Z";
const CUSTOMERS = Array.from({ length: 10 }, (_, i) => `cust${String(i + 1).padStart(2, "0")}`);
const issueNo = i => String(6087006700000001000n + BigInt(i));
const TABLES = ["campaigns", "campaign_coupons", "audience", "audience_changes", "audience_imports", "baseline_members", "snapshots"];
const PRIVATE = /cust\d\d|tester|6087006700|6086973556601830181|2026\d{4}-\d{7}|Basic |secret/;

function makeStore(dir, { baseline = true, audience = true, extraCampaign = false, snapshot = {}, members = null } = {}) {
  const path = join(dir, "promotion-analytics", "promotion-analytics.sqlite");
  const db = initAnalyticsStore(path);
  const terms = { couponNo: COUPON, name: "GARAGE", benefit: { type: "A", percent: "10.00" }, notifications: { sms: "T" }, internalNote: "secret" };
  registerCampaign(db, { campaignId: ID, campaignName: "GARAGE SALE", campaignType: "CRM_CONVERSION", campaignStatus: "ACTIVE", primaryKpi: "conversion",
    targetDefinition: { actionIds: ["secret-action"] }, coupons: [{ couponNo: COUPON, termsSnapshot: terms }], campaignStartAt: ISSUED, campaignEndAt: EXPIRES },
  Date.parse("2026-12-11T07:00:00Z"));
  if (extraCampaign) registerCampaign(db, { campaignId: "other-campaign", campaignName: "OTHER", campaignType: "OTHER", primaryKpi: "k", campaignStartAt: ISSUED, campaignEndAt: EXPIRES });
  if (audience) {
    const ins = db.prepare("INSERT INTO audience VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const at = "2026-12-11T07:00:00.000Z";
    CUSTOMERS.forEach((m, i) => ins.run(COUPON, issueNo(i), ID, "act", m, ISSUED, EXPIRES, "CUSTOMER", 0, null, "test", at, at, "test"));
    ins.run(COUPON, TEST_ISSUE, ID, "act", "tester", ISSUED, EXPIRES, "TEST", 1, "test issue", "test", at, at, "test");
    db.prepare("INSERT INTO audience_imports VALUES (?, ?, ?, ?, ?)").run(ID, "act", COUPON, at, "{}");
  }
  if (baseline) {
    const period = { since: "2026-09-12", until: "2026-12-10" };
    const { payload: over = {}, ...states } = snapshot;
    saveSnapshot(db, { campaignId: ID, point: "BASELINE", calcVersion: "baseline-v1", asOf: ISSUED, source: "s", readCompleteness: "COMPLETE", completeness: "COMPLETE", ...states,
      payload: { period, issuedCouponCount: 10, uniqueCustomerCount: 10, testIssueCount: 1, excludedIssueCount: 0, buyers: 1, nonBuyers: 9, paidOrders: 2, paidAmount: 327000, partialClaimOrders: 0, ...over },
      now: Date.parse("2026-12-11T07:00:00Z") });
    saveBaselineMembers(db, { campaignId: ID, calcVersion: "baseline-v1", period, members: members ?? CUSTOMERS.map((m, i) => ({ memberId: m, buyer: i === 0, paidOrders: i === 0 ? 2 : 0, partialClaimOrders: 0 })) });
    // Later revision: the initial classification must stay 1 / 9 / 0.
    saveBaselineMembers(db, { campaignId: ID, calcVersion: "baseline-v1", period, members: [{ memberId: "cust02", buyer: true, paidOrders: 1, partialClaimOrders: 0 }] });
  }
  db.close();
  return path;
}
const logicalHash = path => {
  const db = openAnalyticsStoreReadOnly(path);
  try { return createHash("sha256").update(JSON.stringify(TABLES.map(t => db.prepare(`SELECT * FROM ${t}`).all().map(r => JSON.stringify(r)).sort()))).digest("hex"); }
  finally { db.close(); }
};

// Fake gateway: coupon ledger (11 rows, 1 test), member order lists; every call counted.
function fakeUpstream({ orders = {}, issuedCount = () => "11", memberFail = () => false, couponFail = false, usedOnSecondRead = false, issues = null, onMember = () => {} } = {}) {
  const calls = { coupon: 0, issues: 0, orderDetail: 0, orderCoupons: 0, member: 0 };
  const ledger = [{ coupon_no: COUPON, issue_no: TEST_ISSUE, member_id: "tester", used_coupon: "F" },
    ...CUSTOMERS.map((m, i) => ({ coupon_no: COUPON, issue_no: issueNo(i), member_id: m, used_coupon: "F" }))];
  const all = Object.values(orders).flat();
  const up = {
    async getCouponJson(path, params) {
      if (path === "/api/coupon-director/coupons") {
        calls.coupon++;
        if (couponFail) throw new ToolError("UPSTREAM_UNAVAILABLE", "x");
        return { ok: true, coupons: [{ coupon_no: COUPON, issued_count: issuedCount(calls.coupon) }] };
      }
      if (path.endsWith("/issues")) {
        calls.issues++;
        if (issues) return { ok: true, issues: issues(params, ledger) };
        if (params.offset) return { ok: true, issues: [] };
        // The CRM engine's own ledger read sees cust05's coupon used (no linked order): a change between the reads.
        return { ok: true, issues: usedOnSecondRead && calls.issues > 1 ? ledger.map(r => r.member_id === "cust05" ? { ...r, used_coupon: "T", used_date: "2026-12-20T10:00:00+09:00" } : r) : ledger };
      }
      if (path === "/api/coupon-director/orders/coupons") { calls.orderCoupons++; return { ok: true, coupons: [] }; }
      calls.orderDetail++;
      const o = all.find(x => path.endsWith(x.order_id));
      if (o) return { ok: true, order: o };
      throw new ToolError("UPSTREAM_UNAVAILABLE", "x", { details: { status: 404 } });
    },
    async getMemberJson(path, q) {
      calls.member++;
      onMember(q.member_id);
      if (memberFail(q.member_id)) throw new ToolError("UPSTREAM_UNAVAILABLE", "x");
      return { ok: true, orders: (orders[q.member_id] ?? []) };
    }
  };
  return { up, calls };
}
const order = (id, member, at, pay = 50000) => ({ order_id: id, member_id: member, paid: "T", canceled: "F", order_date: at,
  initial_order_amount: { payment_amount: String(pay), coupon_discount_price: "0" }, actual_order_amount: { payment_amount: String(pay), coupon_discount_price: "0" },
  items: [{ order_item_code: `${id}-01`, order_status: "N40", payment_amount: String(pay) }] });

function call(api, path, { method = "GET" } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    let status = null;
    const res = { setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
      writeHead: (s, h) => { status = s; for (const [k, v] of Object.entries(h)) headers[k.toLowerCase()] = v; },
      end: body => resolve({ status, headers, text: body, body: JSON.parse(body) }) };
    api({ method, headers: {} }, res, new URL(path, "http://127.0.0.1")).catch(reject);
  });
}
function setup(t, { store = {}, upstream = fakeUpstream(), limits, authorized = () => true, now = () => Date.parse(READ) } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "promo-dash-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storePath = store === null ? join(dir, "promotion-analytics", "promotion-analytics.sqlite") : makeStore(dir, store);
  let made = 0;
  const api = createPromotionDashboardApi({ authorized, storePath, upstream: () => { made++; return upstream.up; }, now, ...(limits ? { limits } : {}) });
  return { api, dir, storePath, calls: upstream.calls, made: () => made };
}
const P = "/api/promotion-analytics/campaigns";

test("access: not authorized, a truthy non-true answer, a throwing check: 401; non-GET 405; query parameters and bad paths refused", async t => {
  for (const authorized of [() => false, () => "yes", null]) {
    const { api } = setup(t, { authorized });
    const r = await call(api, P);
    assert.deepEqual([r.status, r.body.ok, r.body.error, r.body.data], [401, false, "UNAUTHORIZED", null]);
  }
  const { api } = setup(t, { authorized: () => { throw new Error("secret detail"); } });
  const thrown = await call(api, P);
  assert.deepEqual([thrown.status, thrown.body.error], [500, "INTERNAL_ERROR"]);
  assert.doesNotMatch(thrown.text, /secret/);
  const ok = setup(t);
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]) {
    const r = await call(ok.api, `${P}/${ID}`, { method });
    assert.deepEqual([r.status, r.headers.allow, r.headers["cache-control"]], [405, "GET", "no-store"], method);
  }
  assert.equal((await call(ok.api, `${P}/${ID}/observation?asOf=2026-12-20T00:00:00Z`)).body.error, "QUERY_NOT_ACCEPTED", "no past asOf");
  assert.equal((await call(ok.api, `${P}?path=/etc/passwd`)).status, 400);
  assert.equal((await call(ok.api, `${P}/bad id!`)).status, 400);
  assert.equal((await call(ok.api, `${P}/../../x`)).status, 404);
  assert.equal((await call(ok.api, `${P}/${ID}/members`)).status, 404);
  assert.equal((await call(ok.api, "/api/promotion-analytics/other")).status, 404);
  assert.equal((await call(ok.api, `${P}/no-such-campaign`)).status, 404);
  assert.equal((await call(ok.api, `${P}/no-such-campaign/history`)).body.error, "CAMPAIGN_NOT_FOUND");
  assert.equal(ok.made(), 0, "no upstream for refused requests");
});

test("store protection: a missing store is not created, a wrong schema is refused, reads leave store and backup logically unchanged", async t => {
  const missing = setup(t, { store: null });
  for (const path of [P, `${P}/${ID}`, `${P}/${ID}/history`, `${P}/${ID}/observation`]) {
    const r = await call(missing.api, path);
    assert.deepEqual([r.status, r.body.error, r.body.meta.completeness], [503, "STORE_UNAVAILABLE", "UNAVAILABLE"], path);
  }
  assert.equal(existsSync(join(missing.dir, "promotion-analytics")), false, "no folder or file created");
  // Wrong schema: an empty SQLite file (user_version 0, no tables) and a newer user_version.
  const dir = mkdtempSync(join(tmpdir(), "promo-dash-schema-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const version of [0, 2]) {
    const path = join(dir, `s${version}.sqlite`);
    const db = new DatabaseSync(path); db.exec(`CREATE TABLE campaigns (x); PRAGMA user_version = ${version}`); db.close();
    const bytes = readFileSync(path);
    const api = createPromotionDashboardApi({ authorized: () => true, storePath: path, upstream: () => assert.fail("no upstream"), now: () => Date.parse(READ) });
    const r = await call(api, P);
    assert.deepEqual([r.status, r.body.error], [503, "STORE_SCHEMA_MISMATCH"]);
    assert.deepEqual(readFileSync(path), bytes, "not migrated");
  }
  // Logical invariance of the store and a backup over every route.
  const s = setup(t);
  const db = new DatabaseSync(s.storePath);
  const backup = backupAnalyticsStore(db, join(s.dir, "promotion-analytics", "backups", "b.sqlite"));
  db.close();
  const before = [logicalHash(s.storePath), logicalHash(backup), readdirSync(join(s.dir, "promotion-analytics", "backups")).join()];
  for (const path of [P, `${P}/${ID}`, `${P}/${ID}/history`, `${P}/${ID}/observation`]) assert.equal((await call(s.api, path)).status, 200, path);
  assert.deepEqual([logicalHash(s.storePath), logicalHash(backup), readdirSync(join(s.dir, "promotion-analytics", "backups")).join()], before);
  assert.equal(readdirSync(join(s.dir, "promotion-analytics")).filter(f => f.endsWith(".sqlite")).length, 1, "no new store or backup file");
});

test("campaign list and detail: store only, allowlisted fields, test issue excluded, initial BASELINE 1 / 9 / 0 kept after a later revision", async t => {
  const s = setup(t, { store: { extraCampaign: true } });
  const list = await call(s.api, P);
  assert.deepEqual([list.status, list.headers["cache-control"], list.body.meta.source, list.body.meta.completeness], [200, "no-store", "promotion-analytics store (read-only)", "COMPLETE"]);
  const [garage, other] = list.body.data.campaigns;
  assert.deepEqual(Object.keys(garage).sort(), ["audienceSummary", "campaignEndAt", "campaignId", "campaignName", "campaignStartAt", "campaignStatus", "campaignType"]);
  assert.deepEqual([garage.campaignId, garage.campaignStatus, garage.audienceSummary], [ID, "ACTIVE",
    { audienceStatus: "IMPORTED", issuedCouponCount: 10, uniqueCustomerCount: 10, testIssueCount: 1, excludedIssueCount: 0 }]);
  assert.deepEqual([other.campaignId, other.audienceSummary.audienceStatus, other.audienceSummary.uniqueCustomerCount], ["other-campaign", "NOT_IMPORTED", null], "not imported is null, not 0");
  const d = await call(s.api, `${P}/${ID}`);
  const b = d.body.data.baseline;
  assert.deepEqual([b.status, b.revision, b.revisionCount, b.initialMemberStatus, b.payload.buyers, b.payload.nonBuyers, b.payload.paidAmount],
    ["STORED", 1, 1, { BUYER: 1, NON_BUYER: 9, UNVERIFIED: 0 }, 1, 9, 327000]);
  assert.deepEqual(d.body.data.coupons, [{ couponNo: COUPON, terms: { couponNo: COUPON, name: "GARAGE", benefit: { type: "A", percent: "10.00" } } }]);
  assert.equal(d.body.data.campaign.targetDefinition, undefined);
  assert.deepEqual(d.body.data.reportingPoints.map(p => [p.point, p.reached]), [["D+0", true], ["D+7", true], ["D+14", false], ["D+30", false], ["D+60", false], ["D+90", false]]);
  assert.equal(d.body.meta.completeness, "COMPLETE");
  assert.doesNotMatch(list.text + d.text, PRIVATE);
  assert.equal(s.made(), 0, "no Cafe24 call for list or detail");
  const none = setup(t, { store: { baseline: false, audience: false } });
  const nd = await call(none.api, `${P}/${ID}`);
  assert.deepEqual([nd.body.data.baseline.status, nd.body.data.baseline.initialMemberStatus, nd.body.data.audienceSummary.issuedCouponCount, nd.body.meta.completeness],
    ["UNAVAILABLE", null, null, "UNVERIFIED"]);
  assert.deepEqual(nd.body.meta.unverified, ["audience not imported", "BASELINE not stored"]);
});

test("history: stored snapshots only; points never collected are listed without values; payload allowlisted", async t => {
  const s = setup(t);
  const h = await call(s.api, `${P}/${ID}/history`);
  assert.deepEqual(h.body.data.snapshots.map(x => [x.point, x.calcVersion, x.revision, x.completeness]), [["BASELINE", "baseline-v1", 1, "COMPLETE"]]);
  assert.ok(h.body.data.reportingPoints.every(p => p.stored === false && !("payload" in p)), "D+n never generated");
  const w = initAnalyticsStore(s.storePath);
  saveSnapshot(w, { campaignId: ID, point: "D+7", calcVersion: "crm-conversion-v1", asOf: "2026-12-18T06:25:23Z", source: "s", readCompleteness: "PARTIAL", completeness: "PARTIAL",
    unverified: ["x"], payload: { purchasingCustomerCount: null, confirmedPurchasingCustomerCount: 0, notAField: "secret" } });
  w.close();
  const h2 = await call(s.api, `${P}/${ID}/history`);
  const d7 = h2.body.data.snapshots.find(x => x.point === "D+7");
  assert.deepEqual([d7.asOf, d7.collectedAt != null, d7.readCompleteness, d7.payload], ["2026-12-18T06:25:23.000Z", true, "PARTIAL", { purchasingCustomerCount: null, confirmedPurchasingCustomerCount: 0 }]);
  assert.deepEqual(h2.body.data.reportingPoints.filter(p => p.stored).map(p => p.point), ["D+7"]);
  assert.doesNotMatch(h2.text, PRIVATE);
  assert.equal(s.made(), 0);
});

test("observation: one asOf for coupon and CRM, a real 0 is COMPLETE, coupons kept apart, nothing private returned", async t => {
  const s = setup(t);
  const r = await call(s.api, `${P}/${ID}/observation`);
  const { data, meta } = r.body;
  assert.equal(r.status, 200);
  assert.deepEqual([meta.asOf, data.asOf, data.coupons[0].asOf, data.crm.asOf], [READ, READ, READ, READ]);
  assert.deepEqual([meta.readCompleteness, meta.completeness, data.crm.completeness, data.coupons[0].completeness], ["COMPLETE", "COMPLETE", "COMPLETE", "COMPLETE"]);
  const p = data.crm.performance;
  assert.deepEqual([p.eligibleCustomerCount, p.purchasingCustomerCount, p.purchaseConversionRate, p.campaignAudiencePaidAmount, p.causalLift], [10, 0, 0, 0, null], "real zero");
  assert.deepEqual([p.byBaseline.BUYER.customers, p.byBaseline.NON_BUYER.customers], [1, 9], "initial classification");
  assert.deepEqual([data.coupons[0].performance.issuedCouponCount, data.coupons[0].performance.usedCouponCount], [10, 0], "test issue excluded");
  assert.ok("campaignCouponOrderPaidAmount" in p && "campaignAudiencePaidAmount" in p, "audience and coupon-attributed sales apart");
  assert.equal(data.load.customerCount, 10);
  assert.doesNotMatch(r.text, PRIVATE);
  // Ledger cache regression: the coupon is read before and after the pages in each engine; never served from a cache.
  assert.deepEqual([s.calls.coupon, s.calls.issues], [4, 2]);
  assert.deepEqual([meta.collectionMode, meta.ledgerAgreement], ["INDEPENDENT_LEDGER_READS_SAME_ASOF", "SAME"]);
});

test("observation: the coupon and CRM engines read the ledger independently; a difference between the reads is never a confirmed result", async t => {
  const s = setup(t, { upstream: fakeUpstream({ usedOnSecondRead: true }) });
  const { data, meta } = (await call(s.api, `${P}/${ID}/observation`)).body;
  assert.deepEqual([data.coupons[0].performance.usedCouponCount, meta.collectionMode, meta.ledgerAgreement], [0, "INDEPENDENT_LEDGER_READS_SAME_ASOF", "DIFFERENT"]);
  assert.equal(meta.completeness, "INCONSISTENT");
  assert.ok(meta.unverified.includes("coupon ledger differed between the coupon and CRM reads"));
  const moved = setup(t, { upstream: fakeUpstream({ issuedCount: n => (n <= 2 ? "11" : "12") }) });
  const mv = (await call(moved.api, `${P}/${ID}/observation`)).body.meta;
  assert.deepEqual([mv.ledgerAgreement, mv.completeness === "COMPLETE"], ["DIFFERENT", false], "issued count moved between the engines");
  const failed = setup(t, { upstream: fakeUpstream({ couponFail: true }) });
  const fl = (await call(failed.api, `${P}/${ID}/observation`)).body.meta;
  assert.deepEqual([fl.ledgerAgreement, fl.completeness], ["UNKNOWN", "UNAVAILABLE"]);
});

test("observation: a coupon changing during the read, failed member or ledger reads and the call budget are never final", async t => {
  const moving = setup(t, { upstream: fakeUpstream({ issuedCount: n => (n === 1 ? "11" : "12") }) });
  const m = (await call(moving.api, `${P}/${ID}/observation`)).body;
  assert.notEqual(m.data.coupons[0].completeness, "COMPLETE", "issued_count changed between the two coupon reads");
  assert.notEqual(m.meta.completeness, "COMPLETE");
  const member = setup(t, { upstream: fakeUpstream({ memberFail: id => id === "cust04" }) });
  const mb = (await call(member.api, `${P}/${ID}/observation`)).body;
  assert.deepEqual([mb.meta.readCompleteness, mb.data.crm.performance.purchaseConversionRate, mb.data.crm.performance.unverifiedCustomerCount], ["PARTIAL", null, 1], "failure is not 0");
  const ledger = setup(t, { upstream: fakeUpstream({ couponFail: true }) });
  const lg = (await call(ledger.api, `${P}/${ID}/observation`)).body;
  assert.deepEqual([lg.data.coupons[0].completeness, lg.data.coupons[0].performance, lg.meta.completeness], ["UNAVAILABLE", null, "UNAVAILABLE"]);
  assert.equal(lg.data.crm.performance.purchaseConversionRate, 0, "purchase figures still read; only attribution unverified");
  assert.equal(lg.data.crm.readCompleteness, "PARTIAL", "coupon result missing in CRM");
  const budget = setup(t, { limits: { maxCustomers: 20, maxUpstreamCalls: 8, maxDurationMs: 90_000 } });
  const bg = (await call(budget.api, `${P}/${ID}/observation`)).body;
  assert.deepEqual([bg.data.load.budgetReached, bg.data.load.upstreamCalls, bg.meta.readCompleteness], [true, 8, "PARTIAL"]);
  assert.notEqual(bg.meta.completeness, "COMPLETE");
  assert.equal(bg.data.crm.performance.purchaseConversionRate, null);
  assert.ok(bg.meta.unverified.includes("observation read budget reached: figures are not final"));
  // The budget is per observation: a later request gets a new one (and is limited again).
  const again = (await call(budget.api, `${P}/${ID}/observation`)).body;
  assert.deepEqual([again.data.load.upstreamCalls, again.data.load.budgetReached, again.meta.completeness === "COMPLETE", budget.made()], [8, true, false, 2]);
  const stopped = setup(t, { limits: { maxCustomers: 20, maxUpstreamCalls: 300, maxDurationMs: -1 } });
  const st = (await call(stopped.api, `${P}/${ID}/observation`)).body;
  assert.deepEqual([st.data.load.upstreamCalls, st.data.load.budgetReached, st.meta.readCompleteness], [0, true, "UNAVAILABLE"], "deadline passed: no call");
  assert.notEqual(st.meta.completeness, "COMPLETE");
  assert.equal(st.data.crm.performance.purchaseConversionRate, null);
});

test("observation load limits: too many customers, no audience or BASELINE refused before any call; duplicate requests share one read", async t => {
  const big = setup(t, { limits: { maxCustomers: 5, maxUpstreamCalls: 300, maxDurationMs: 90_000 } });
  const r = await call(big.api, `${P}/${ID}/observation`);
  assert.deepEqual([r.status, r.body.error, r.body.meta.completeness, big.made()], [422, "CAMPAIGN_TOO_LARGE", "UNAVAILABLE", 0]);
  const noBase = setup(t, { store: { baseline: false } });
  assert.deepEqual([(await call(noBase.api, `${P}/${ID}/observation`)).body.error, noBase.made()], ["BASELINE_NOT_STORED", 0]);
  const noAud = setup(t, { store: { audience: false } });
  assert.deepEqual([(await call(noAud.api, `${P}/${ID}/observation`)).body.error, noAud.made()], ["AUDIENCE_NOT_IMPORTED", 0]);
  // Same campaign twice at once: one upstream read; another campaign meanwhile: 429.
  const s = setup(t, { store: { extraCampaign: true } });
  const [a, b, c] = await Promise.all([call(s.api, `${P}/${ID}/observation`), call(s.api, `${P}/${ID}/observation`), call(s.api, `${P}/other-campaign/observation`)]);
  assert.deepEqual([a.status, b.status, c.status, c.body.error, s.made(), s.calls.coupon], [200, 200, 429, "OBSERVATION_BUSY", 1, 4]);
  assert.equal(a.body.meta.asOf, b.body.meta.asOf);
  const after = await call(s.api, `${P}/${ID}/observation`);
  assert.deepEqual([after.status, s.made()], [200, 2], "the slot frees after the read");
});

test("observation with a purchase: CRM counts the buyer; no member or order ID in the response", async t => {
  const s = setup(t, { upstream: fakeUpstream({ orders: { cust04: [order("20261214-0000005", "cust04", "2026-12-14T10:00:00+09:00")] } }) });
  const r = await call(s.api, `${P}/${ID}/observation`);
  const p = r.body.data.crm.performance;
  assert.deepEqual([p.purchasingCustomerCount, p.purchaseConversionRate, p.campaignAudiencePaidAmount, p.nonCampaignCouponOrderPaidAmount, r.body.meta.completeness],
    [1, 0.1, 50000, 50000, "COMPLETE"]);
  assert.doesNotMatch(r.text, PRIVATE);
});

// Server wiring: the route-level gate holds even with API_READ_AUTH=off; the production store path is never created.
import { spawn } from "node:child_process";
import { request, createServer } from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
const basic = v => `Basic ${Buffer.from(v).toString("base64")}`;
function http(port, path, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { host: "production.example", ...headers } }, res => {
      let body = ""; res.on("data", c => { body += c; }); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject); req.end();
  });
}
async function startServer(t, extraEnv, execArgv = []) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "promo-dash-server-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "brand-master.json"), JSON.stringify({ brands: [] }));
  for (const name of ["product-registry.json", "product-registry-review-queue.json", "brand-commercial-policy.json", "brand-sourcing-master.json"]) writeFileSync(join(dir, name), JSON.stringify({ entries: [], brands: [], policies: [] }));
  const probe = createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening");
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const child = spawn(process.execPath, [...execArgv, join(root, "server.mjs")], { cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ECOUNT_AUTO_SYNC: "off", WORK_DIR: dir, HOST: "127.0.0.1", PORT: String(port), CAFE24_PROXY_BASIC_AUTH: "proxy:correct", SAMPLAS_OPERATOR_BASIC_AUTH: "op:correct",
      COUPON_READ_BASIC_AUTH: "", MEMBER_READ_BASIC_AUTH: "", CAFE24_PROXY_BASE_URL: "", META_ACCESS_TOKEN: "", INSTAGRAM_ACCESS_TOKEN: "", DROPBOX_REFRESH_TOKEN: "", NAVER_ADS_API_KEY: "", ...extraEnv } });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server start timeout")), 15000);
    child.stdout.on("data", c => { if (String(c).includes("running at")) { clearTimeout(timer); resolve(); } });
    child.once("exit", code => { clearTimeout(timer); reject(new Error(`server exit ${code}`)); });
  });
  let stderr = "";
  child.stderr.on("data", c => { stderr += c; });
  return { port, dir, stderr: () => stderr };
}

test("HTTP: anonymous, wrong Basic, forged cookie and the coupon/operator credentials are refused even with API_READ_AUTH=off", { timeout: 60000 }, async t => {
  for (const readAuth of ["", "off"]) {
    const { port, dir } = await startServer(t, { API_READ_AUTH: readAuth, COUPON_READ_BASIC_AUTH: "coupon:correct-coupon-secret" });
    for (const headers of [{}, { authorization: basic("proxy:wrong") }, { cookie: "samplas_operator=forged" }, { authorization: basic("coupon:correct-coupon-secret") },
      { authorization: basic("op:correct") }]) {
      const r = await http(port, P, { headers });
      assert.equal(r.status, 401, `${readAuth} ${JSON.stringify(Object.keys(headers))}`);
      assert.doesNotMatch(r.body, /correct|secret/);
    }
    const ok = await http(port, P, { headers: { authorization: basic("proxy:correct") } });
    assert.deepEqual([ok.status, JSON.parse(ok.body).error, ok.headers["cache-control"]], [503, "STORE_UNAVAILABLE", "no-store"]);
    assert.equal((await http(port, P, { method: "POST", headers: { authorization: basic("proxy:correct") } })).status, 405);
    const local = await http(port, P, { headers: { host: "127.0.0.1" } });
    assert.equal(local.status, 503, "real loopback socket with a local Host");
    const login = await http(port, "/api/operator/session", { method: "POST", headers: { authorization: basic("op:correct") } });
    const cookie = String(login.headers["set-cookie"]).split(";")[0];
    assert.equal((await http(port, `${P}/${ID}`, { headers: { cookie } })).status, 503, "operator session");
    assert.equal(existsSync(join(dir, "promotion-analytics")), false, "store folder never created");
  }
});

test("HTTP: server start creates no store; an unauthorized request loads neither the dashboard module nor the store, even with API_READ_AUTH=off", { timeout: 60000 }, async t => {
  // Resolve hook in the server process: prints a marker when the dashboard module is resolved.
  const hookDir = mkdtempSync(join(tmpdir(), "promo-dash-hook-"));
  t.after(() => rmSync(hookDir, { recursive: true, force: true }));
  const hook = join(hookDir, "hook.mjs");
  writeFileSync(hook, `import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) { const r = next(specifier, context); if (/promotion-(dashboard-api|analytics)/.test(r.url)) process.stderr.write("LOADED " + r.url.split("/").pop() + "\\n"); return r; } });
`);
  const { port, dir, stderr } = await startServer(t, { API_READ_AUTH: "off" }, ["--import", hook]);
  assert.equal(existsSync(join(dir, "promotion-analytics")), false, "server start alone creates no store folder");
  for (const path of [P, `${P}/${ID}`, `${P}/${ID}/observation`, `${P}/${ID}/history`]) {
    for (const method of ["GET", "POST"]) assert.equal((await http(port, path, { method, headers: { authorization: basic("proxy:wrong") } })).status, 401);
  }
  assert.equal((await http(port, "/api/brand-master")).status === 401, false, "API_READ_AUTH=off is in force for other routes");
  assert.doesNotMatch(stderr(), /LOADED/, "nothing loaded by unauthorized requests");
  assert.equal(existsSync(join(dir, "promotion-analytics")), false);
  assert.equal((await http(port, P, { headers: { authorization: basic("proxy:correct") } })).status, 503);
  assert.match(stderr(), /LOADED promotion-dashboard-api\.mjs/, "the hook sees the module once authorized");
  assert.equal(existsSync(join(dir, "promotion-analytics")), false, "authorized read of a missing store creates nothing");
});

// ---- STEP 5-B final review ----
test("time limit: a last call that starts before the deadline and ends after it is recorded; a read inside the limit is unchanged", async t => {
  let clock = Date.parse(READ);
  const slow = fakeUpstream({ onMember: id => { if (id === "cust10") clock += 2_000; } });
  const s = setup(t, { upstream: slow, now: () => clock, limits: { maxCustomers: 20, maxUpstreamCalls: 300, maxDurationMs: 1_000 } });
  const r = (await call(s.api, `${P}/${ID}/observation`)).body;
  assert.deepEqual([r.data.load.timeExceeded, r.data.load.budgetReached, r.data.load.elapsedMs, r.data.load.maxDurationMs], [true, true, 2_000, 1_000]);
  assert.notEqual(r.meta.completeness, "COMPLETE");
  assert.equal(r.meta.readCompleteness, "PARTIAL");
  assert.ok(r.meta.unverified.includes("observation time limit exceeded: figures are not final"));
  const fast = setup(t, { limits: { maxCustomers: 20, maxUpstreamCalls: 300, maxDurationMs: 90_000 } });
  const f = (await call(fast.api, `${P}/${ID}/observation`)).body;
  assert.deepEqual([f.data.load.timeExceeded, f.data.load.budgetReached, f.meta.completeness], [false, false, "COMPLETE"]);
});

test("ledger agreement: SAME only for two verified ledgers; identical invalid or incomplete reads are UNKNOWN", async t => {
  const agree = async upstream => (await call(setup(t, { upstream }).api, `${P}/${ID}/observation`)).body.meta;
  assert.equal((await agree(fakeUpstream())).ledgerAgreement, "SAME");
  assert.equal((await agree(fakeUpstream({ usedOnSecondRead: true }))).ledgerAgreement, "DIFFERENT");
  assert.equal((await agree(fakeUpstream({ issuedCount: n => (n <= 2 ? "11" : "12") }))).ledgerAgreement, "DIFFERENT");
  // Same wrong answer on both sides: never SAME.
  for (const [name, up] of [
    ["issued_count differs from the rows", fakeUpstream({ issuedCount: () => "12" })],
    ["unreadable issued_count", fakeUpstream({ issuedCount: () => "abc" })],
    ["duplicate issue row", fakeUpstream({ issues: (q, l) => (q.offset ? [] : [...l, l[1]]), issuedCount: () => "12" })],
    ["foreign coupon row", fakeUpstream({ issues: (q, l) => (q.offset ? [] : l.map((r, i) => (i === 2 ? { ...r, coupon_no: "1" } : r))) })],
    ["issues without an array", fakeUpstream({ issues: () => undefined })],
    ["every page full (incomplete)", fakeUpstream({ issues: q => Array.from({ length: 100 }, (_, i) => ({ coupon_no: COUPON, issue_no: String(7000000000000000000n + BigInt(q.offset + i)), member_id: "x", used_coupon: "F" })), issuedCount: () => "8100" })],
    ["ledger read failure", fakeUpstream({ couponFail: true })]
  ]) {
    const m = await agree(up);
    assert.equal(m.ledgerAgreement, "UNKNOWN", name);
    assert.notEqual(m.completeness, "COMPLETE", name);
  }
});

test("BASELINE status: incomplete snapshot, UNVERIFIED members and classification mismatches reach the detail; observation keeps them apart", async t => {
  const detail = async store => (await call(setup(t, { store }).api, `${P}/${ID}`)).body;
  const ok = await detail({});
  assert.deepEqual([ok.data.baseline.status, ok.meta.completeness, ok.data.baseline.initialMemberStatus], ["STORED", "COMPLETE", { BUYER: 1, NON_BUYER: 9, UNVERIFIED: 0 }]);
  const partial = await detail({ snapshot: { readCompleteness: "PARTIAL", completeness: "PARTIAL", payload: { buyers: null, nonBuyers: null } } });
  assert.deepEqual([partial.data.baseline.status, partial.meta.completeness, partial.data.baseline.revision], ["PARTIAL", "PARTIAL", 1]);
  assert.ok(partial.meta.unverified.includes("initial BASELINE snapshot is PARTIAL"));
  const members = CUSTOMERS.map((m, i) => ({ memberId: m, buyer: i === 0 ? true : i === 9 ? null : false, paidOrders: i === 9 ? null : 0, partialClaimOrders: i === 9 ? null : 0 }));
  const unv = await detail({ members, snapshot: { completeness: "UNVERIFIED", payload: { buyers: null, nonBuyers: null } } });
  assert.deepEqual([unv.data.baseline.status, unv.data.baseline.initialMemberStatus, unv.meta.completeness], ["UNVERIFIED", { BUYER: 1, NON_BUYER: 8, UNVERIFIED: 1 }, "UNVERIFIED"]);
  const count = await detail({ snapshot: { payload: { uniqueCustomerCount: 11 } } });
  assert.deepEqual([count.data.baseline.status, count.meta.completeness], ["INCONSISTENT", "INCONSISTENT"]);
  assert.ok(count.meta.unverified.includes("BASELINE uniqueCustomerCount differs from the initial classifications"));
  const missing = await detail({ members: CUSTOMERS.slice(0, 9).map((m, i) => ({ memberId: m, buyer: i === 0, paidOrders: 0, partialClaimOrders: 0 })), snapshot: { payload: { uniqueCustomerCount: 9, nonBuyers: 8 } } });
  assert.deepEqual([missing.data.baseline.status, missing.data.baseline.missingClassificationCount, missing.data.baseline.extraClassificationCount, missing.meta.completeness],
    ["INCONSISTENT", 1, 0, "INCONSISTENT"]);
  assert.deepEqual(missing.data.baseline.initialMemberStatus, { BUYER: 1, NON_BUYER: 8, UNVERIFIED: 0 }, "partial counts kept");
  assert.doesNotMatch(JSON.stringify([partial, unv, count, missing]), PRIVATE);
  // Observation: the purchase figures keep their own status; the BASELINE group state is reported beside them.
  const s = setup(t, { store: { members, snapshot: { completeness: "UNVERIFIED", payload: { buyers: null, nonBuyers: null } } } });
  const o = (await call(s.api, `${P}/${ID}/observation`)).body;
  assert.deepEqual([o.data.crm.performance.purchaseStatus, o.data.baseline.status, o.meta.baselineStatus], ["COMPLETE", "UNVERIFIED", "UNVERIFIED"]);
  assert.equal(o.data.crm.performance.byBaseline.UNVERIFIED.customers, 1);
});
