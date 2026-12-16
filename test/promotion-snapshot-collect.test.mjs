// PROMOTION ANALYTICS STEP 6-A: D+n performance collection and snapshot persistence. Synthetic SQLite store and a fake
// Cafe24 gateway only: no live Cafe24 call, no production store, no scheduler.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { collectPerformanceSnapshot, SNAPSHOT_SOURCE, _internal } from "../scripts/promotion-snapshot-collect.mjs";
import { createObservationGate, createPromotionDashboardApi, DASHBOARD_LIMITS } from "../scripts/promotion-dashboard-api.mjs";
import { ToolError } from "../scripts/mcp/upstream.mjs";
import { COLLECT_GRACE_MS } from "../scripts/promotion-performance.mjs";
import { getCampaign, initAnalyticsStore, openAnalyticsStore, openAnalyticsStoreReadOnly, registerCampaign, saveBaselineMembers, saveSnapshot, updateCampaign } from "../scripts/promotion-analytics.mjs";

const ID = "garage-receipt-final";
const COUPON = "6086973523300001311";
const COUPON2 = "6086973523300009999";
const TEST_ISSUE = "6086973556601830181";
const ISSUED = "2026-12-11T06:25:23.000Z", EXPIRES = "2027-03-11T06:25:23.000Z";
const D7 = Date.parse("2026-12-18T06:25:23.000Z");
const CUSTOMERS = Array.from({ length: 10 }, (_, i) => `cust${String(i + 1).padStart(2, "0")}`);
const issueNo = i => String(6087006700000001000n + BigInt(i));
const TABLES = ["campaigns", "campaign_coupons", "audience", "audience_changes", "audience_imports", "baseline_members", "snapshots"];
const PRIVATE = /cust\d\d|tester|6087006700|6086973556601830181|2026\d{4}-\d{7}|Basic |secret/;
const ORDER_ID = "20261215-0000001";

function makeStore(dir, { baseline = {}, customers = CUSTOMERS, status = "ACTIVE" } = {}) {
  const path = join(dir, "promotion-analytics", "promotion-analytics.sqlite");
  const db = initAnalyticsStore(path);
  registerCampaign(db, { campaignId: ID, campaignName: "GARAGE SALE 26AW RECEIPT EVENT", campaignType: "CRM_CONVERSION", campaignStatus: status, primaryKpi: "conversion",
    coupons: [{ couponNo: COUPON, termsSnapshot: { couponNo: COUPON, name: "GARAGE" } }], campaignStartAt: ISSUED, campaignEndAt: EXPIRES }, Date.parse("2026-12-11T07:00:00Z"));
  const ins = db.prepare("INSERT INTO audience VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const at = "2026-12-11T07:00:00.000Z";
  customers.forEach((m, i) => ins.run(COUPON, issueNo(i), ID, "act", m, ISSUED, EXPIRES, "CUSTOMER", 0, null, "test", at, at, "test"));
  ins.run(COUPON, TEST_ISSUE, ID, "act", "tester", ISSUED, EXPIRES, "TEST", 1, "test issue", "test", at, at, "test");
  db.prepare("INSERT INTO audience_imports VALUES (?, ?, ?, ?, ?)").run(ID, "act", COUPON, at, "{}");
  const period = { since: "2026-09-12", until: "2026-12-10" };
  saveSnapshot(db, { campaignId: ID, point: "BASELINE", calcVersion: "baseline-v1", asOf: ISSUED, source: "s", readCompleteness: "COMPLETE", completeness: "COMPLETE", ...baseline,
    payload: { period, issuedCouponCount: customers.length, uniqueCustomerCount: customers.length, testIssueCount: 1, excludedIssueCount: 0, buyers: 1, nonBuyers: customers.length - 1,
      paidOrders: 2, paidAmount: 327000, partialClaimOrders: 0 }, now: Date.parse(at) });
  saveBaselineMembers(db, { campaignId: ID, calcVersion: "baseline-v1", period, members: customers.map((m, i) => ({ memberId: m, buyer: i === 0, paidOrders: i === 0 ? 2 : 0, partialClaimOrders: 0 })) });
  db.close();
  return path;
}
const logicalHash = path => {
  const db = openAnalyticsStoreReadOnly(path);
  try { return createHash("sha256").update(JSON.stringify(TABLES.map(t => db.prepare(`SELECT * FROM ${t}`).all().map(r => JSON.stringify(r)).sort()))).digest("hex"); }
  finally { db.close(); }
};
const rows = (path, point = "D+7") => {
  const db = openAnalyticsStoreReadOnly(path);
  try { return db.prepare("SELECT * FROM snapshots WHERE campaign_id = ? AND point = ? ORDER BY calc_version, revision").all(ID, point); } finally { db.close(); }
};

const purchase = { order_id: ORDER_ID, member_id: "cust03", paid: "T", canceled: "F", order_date: "2026-12-15T10:00:00+09:00",
  initial_order_amount: { payment_amount: "50000", coupon_discount_price: "0" }, actual_order_amount: { payment_amount: "50000", coupon_discount_price: "0" },
  items: [{ order_item_code: `${ORDER_ID}-01`, order_status: "N40", payment_amount: "50000" }] };

// Fake gateway as in the dashboard tests: 11 ledger rows (1 test), member order lists, every call counted.
function fakeUpstream({ orders = { cust03: [purchase] }, issuedCount = () => "11", memberFail = () => false, usedOnSecondRead = false, onMember = async () => {} } = {}) {
  const calls = { coupon: 0, issues: 0, orderDetail: 0, orderCoupons: 0, member: 0 };
  const ledger = [{ coupon_no: COUPON, issue_no: TEST_ISSUE, member_id: "tester", used_coupon: "F" },
    ...CUSTOMERS.map((m, i) => ({ coupon_no: COUPON, issue_no: issueNo(i), member_id: m, used_coupon: "F" }))];
  const all = Object.values(orders).flat();
  const up = {
    async getCouponJson(path, params) {
      if (path === "/api/coupon-director/coupons") { calls.coupon++; return { ok: true, coupons: [{ coupon_no: COUPON, issued_count: issuedCount(calls.coupon) }] }; }
      if (path.endsWith("/issues")) {
        calls.issues++;
        if (params.offset) return { ok: true, issues: [] };
        return { ok: true, issues: usedOnSecondRead && calls.issues > 1 ? ledger.map(r => r.member_id === "cust05" ? { ...r, used_coupon: "T", used_date: "2026-12-14T10:00:00+09:00" } : r) : ledger };
      }
      if (path === "/api/coupon-director/orders/coupons") { calls.orderCoupons++; return { ok: true, coupons: [] }; }
      calls.orderDetail++;
      const o = all.find(x => path.endsWith(x.order_id));
      if (o) return { ok: true, order: o };
      throw new ToolError("UPSTREAM_UNAVAILABLE", "x", { details: { status: 404 } });
    },
    async getMemberJson(path, q) {
      calls.member++;
      await onMember(q.member_id, calls.member);
      if (memberFail(q.member_id)) throw new ToolError("UPSTREAM_UNAVAILABLE", "x");
      return { ok: true, orders: (orders[q.member_id] ?? []) };
    }
  };
  return { up, calls };
}

function setup(t, { store = {}, upstream = fakeUpstream(), at = D7 + 60_000, gate = createObservationGate() } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "promo-snap-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storePath = makeStore(dir, store);
  const clock = { t: at };
  let made = 0;
  const up = () => { made++; return upstream.up; };
  const collect = (opts = {}) => collectPerformanceSnapshot({ storePath, upstream: up, gate, campaignId: ID, point: "D+7", now: () => clock.t, ...opts });
  return { dir, storePath, clock, gate, calls: upstream.calls, made: () => made, collect, up };
}

test("normal D+7: coupon and CRM snapshots saved together at the point's asOf; collectedAt kept apart; aggregates only", async t => {
  const s = setup(t, { at: D7 + 10 * 60_000 });
  const before = logicalHash(s.storePath);
  const r = await s.collect();
  assert.equal(r.status, "SAVED", JSON.stringify(r));
  assert.deepEqual(r.revisions, { "coupon-usage-v1": 1, "crm-conversion-v1": 1 });
  assert.equal(r.asOf, "2026-12-18T06:25:23.000Z");
  const saved = rows(s.storePath);
  assert.deepEqual(saved.map(x => [x.calc_version, x.revision, x.as_of, x.read_completeness, x.completeness, x.source]),
    [["coupon-usage-v1", 1, r.asOf, "COMPLETE", "COMPLETE", SNAPSHOT_SOURCE], ["crm-conversion-v1", 1, r.asOf, "COMPLETE", "COMPLETE", SNAPSHOT_SOURCE]]);
  // asOf (the point) and the read and save times are separate values.
  for (const x of saved) {
    assert.equal(x.collected_at, new Date(D7 + 10 * 60_000).toISOString(), "row collected_at = save time");
    assert.equal(JSON.parse(x.payload).collectedAt, new Date(D7 + 10 * 60_000).toISOString(), "payload collectedAt = read time");
    assert.equal(JSON.parse(x.payload).readTiming, "WITHIN_GRACE");
    assert.doesNotMatch(x.payload, PRIVATE, "no member, issue or order ID");
    assert.doesNotMatch(x.unverified, PRIVATE);
  }
  const crm = JSON.parse(saved[1].payload);
  assert.deepEqual([crm.eligibleCustomerCount, crm.purchasingCustomerCount, crm.validOrderCount, crm.campaignAudiencePaidAmount], [10, 1, 1, 50000]);
  assert.doesNotMatch(JSON.stringify(r), PRIVATE);
  // Only the two snapshot rows were added: campaign, audience, BASELINE untouched.
  const db = openAnalyticsStoreReadOnly(s.storePath);
  try { assert.equal(db.prepare("SELECT COUNT(*) AS n FROM snapshots WHERE point <> 'BASELINE'").get().n, 2); } finally { db.close(); }
  assert.notEqual(logicalHash(s.storePath), before);
});

test("normal undecided figures stay null (repeat rates not matured), required figures are present", async t => {
  const s = setup(t);
  assert.equal((await s.collect()).status, "SAVED");
  const crm = JSON.parse(rows(s.storePath)[1].payload);
  for (const k of ["averageDaysToRepeatPurchase", "causalLift"]) assert.ok(Object.hasOwn(crm, k) && crm[k] === null, k);
  assert.deepEqual([crm.repeatWithinDays["7"].maturedCustomers, crm.repeatWithinDays["7"].repeatRate], [0, null], "a 7-day window not matured yet is null, not 0");
  assert.equal(crm.byBaseline.UNVERIFIED.conversionRate, null, "a group without customers has no rate");
  for (const k of _internal.CRM_REQUIRED) assert.notEqual(crm[k], null, k);
  const coupon = JSON.parse(rows(s.storePath)[0].payload);
  for (const k of _internal.COUPON_REQUIRED) assert.notEqual(coupon[k], null, k);
});

test("before the point: NOT_DUE, nothing read; grace boundary: exactly +1h saves, +1h+1ms is refused; D+0 already passed is never back-filled", async t => {
  let s = setup(t, { at: D7 - 1 });
  assert.deepEqual([(await s.collect()).status, s.made(), rows(s.storePath).length], ["NOT_DUE", 0, 0]);
  s = setup(t, { at: D7 + COLLECT_GRACE_MS });
  assert.equal((await s.collect()).status, "SAVED");
  s = setup(t, { at: D7 });
  const at = await s.collect();
  assert.equal(at.status, "SAVED");
  assert.equal(JSON.parse(rows(s.storePath)[0].payload).readTiming, "AT_POINT");
  s = setup(t, { at: D7 + COLLECT_GRACE_MS + 1 });
  assert.deepEqual([(await s.collect()).code, s.made(), rows(s.storePath).length], ["POINT_PASSED_GRACE", 0, 0]);
  s = setup(t);
  assert.deepEqual([(await s.collect({ point: "D+0" })).code, s.made()], ["POINT_PASSED_GRACE", 0]);
  assert.equal((await s.collect({ point: "D+8" })).code, "POINT_NOT_A_REPORTING_POINT");
  for (const point of ["BASELINE", "DAILY:2026-12-18", "D+7; DROP", "", null]) assert.equal((await s.collect({ point })).code, "INVALID_POINT");
  assert.equal((await s.collect({ campaignId: "../x" })).code, "INVALID_CAMPAIGN_ID");
});

test("a run that starts in time but ends after the grace is not saved", async t => {
  const upstream = fakeUpstream({ onMember: async () => { s.clock.t += 2000; } });
  const s = setup(t, { upstream, at: D7 + COLLECT_GRACE_MS - 5000 });
  const r = await s.collect();
  assert.equal(r.status, "NOT_SAVED");
  assert.ok(r.reasons.includes("COLLECTION_LATE"), r.reasons);
  assert.equal(rows(s.storePath).length, 0);
});

test("ledger DIFFERENT or UNKNOWN between the coupon and CRM reads: not saved", async t => {
  let s = setup(t, { upstream: fakeUpstream({ usedOnSecondRead: true }) });
  let r = await s.collect();
  assert.equal(r.status, "NOT_SAVED");
  assert.ok(r.reasons.includes("LEDGER_DIFFERENT"), r.reasons);
  // The CRM engine's ledger read sees an unreadable issued_count: no second verified read.
  s = setup(t, { upstream: fakeUpstream({ issuedCount: n => (n === 3 ? "?" : "11") }) });
  r = await s.collect();
  assert.equal(r.status, "NOT_SAVED");
  assert.ok(r.reasons.includes("LEDGER_UNKNOWN"), r.reasons);
  assert.equal(rows(s.storePath).length, 0);
});

test("an incomplete part (one member's orders unread) blocks the save of both", async t => {
  const s = setup(t, { upstream: fakeUpstream({ memberFail: m => m === "cust04" }) });
  const r = await s.collect();
  assert.equal(r.status, "NOT_SAVED");
  assert.ok(r.reasons.some(x => x.startsWith("CRM_")), r.reasons);
  assert.ok(r.reasons.includes("OVERALL_PARTIAL") || r.reasons.includes("READ_PARTIAL"), r.reasons);
  assert.equal(rows(s.storePath).length, 0, "the COMPLETE coupon result is not saved alone");
});

test("required figures missing or a part not COMPLETE is refused even when everything else says COMPLETE", () => {
  const asOf = D7;
  const res = (payload, extra = {}) => ({ asOf: new Date(asOf).toISOString(), readTiming: "AT_POINT", readCompleteness: "COMPLETE", completeness: "COMPLETE", payload, ...extra });
  const coupon = Object.fromEntries(_internal.COUPON_REQUIRED.map(k => [k, 0]));
  const crm = { ...Object.fromEntries(_internal.CRM_REQUIRED.map(k => [k, 0])), purchaseStatus: "COMPLETE", orderHistoryStatus: "COMPLETE", attributionStatus: "COMPLETE", financialStatus: "COMPLETE", repeatStatus: "COMPLETE" };
  const live = (c, r, more = {}) => ({ coupons: [{ couponNo: COUPON, result: res(c) }], crm: res(r), readCompleteness: "COMPLETE", completeness: "COMPLETE", ledgerAgreement: "SAME",
    load: { budgetReached: false, timeExceeded: false }, ...more });
  const v = (l, start = asOf, end = asOf) => _internal.verdict(l, COUPON, asOf, start, end);
  assert.deepEqual(v(live(coupon, crm)), []);
  assert.deepEqual(v(live({ ...coupon, couponOrderPaidAmount: null }, crm)), ["COUPON_FIGURES_MISSING"]);
  assert.deepEqual(v(live({ ...coupon, unknownUsageCount: 1 }, crm)), ["COUPON_FIGURES_MISSING"]);
  assert.deepEqual(v(live(coupon, { ...crm, purchaseConversionRate: null })), ["CRM_FIGURES_MISSING"]);
  assert.deepEqual(v(live(coupon, { ...crm, financialStatus: "UNVERIFIED" })), ["CRM_FIGURES_MISSING"]);
  assert.deepEqual(v(live(coupon, { ...crm, unverifiedCustomerCount: 1 })), ["CRM_FIGURES_MISSING"]);
  const partCrm = { ...live(coupon, crm) };
  partCrm.crm = { ...partCrm.crm, completeness: "UNVERIFIED" };
  assert.deepEqual(v(partCrm), ["CRM_UNVERIFIED"]);
  const partCoupon = live(coupon, crm);
  partCoupon.coupons[0].result = { ...partCoupon.coupons[0].result, readCompleteness: "PARTIAL", completeness: "PARTIAL" };
  assert.deepEqual(v(partCoupon), ["COUPON_READ_PARTIAL", "COUPON_PARTIAL"]);
  assert.deepEqual(v(live(coupon, crm, { completeness: "INCONSISTENT" })), ["OVERALL_INCONSISTENT"]);
  assert.deepEqual(v(live(coupon, crm, { coupons: [] })), ["COUPON_RESULT_MISSING"]);
  assert.deepEqual(v(live(coupon, crm), asOf + COLLECT_GRACE_MS - 10, asOf + COLLECT_GRACE_MS + 1), ["COLLECTION_LATE"]);
  assert.deepEqual(v(live(coupon, crm), asOf + 1000, asOf + 500), ["CLOCK_WENT_BACKWARDS"]);
  assert.deepEqual(v(live(coupon, crm), asOf, asOf - 1), ["CLOCK_WENT_BACKWARDS"]);
  assert.deepEqual(v(live(coupon, crm), asOf, asOf + DASHBOARD_LIMITS.maxDurationMs + 1), ["TIME_EXCEEDED"]);
  const late = live(coupon, crm);
  late.crm = { ...late.crm, readTiming: "LATE" };
  assert.deepEqual(v(late), ["CRM_READ_LATE"]);
});

test("call budget and time limit reached: not saved; limits above the approved ones are refused", async t => {
  let s = setup(t);
  let r = await s.collect({ limits: { ...DASHBOARD_LIMITS, maxUpstreamCalls: 5 } });
  assert.equal(r.status, "NOT_SAVED");
  assert.ok(r.reasons.includes("BUDGET_REACHED"), r.reasons);
  s = setup(t, { upstream: fakeUpstream({ onMember: async () => { s.clock.t += 50; } }) });
  r = await s.collect({ limits: { ...DASHBOARD_LIMITS, maxDurationMs: 100 } });
  assert.equal(r.status, "NOT_SAVED");
  assert.ok(r.reasons.includes("TIME_EXCEEDED") && r.reasons.includes("BUDGET_REACHED"), r.reasons);
  assert.equal(rows(s.storePath).length, 0);
  for (const over of [{ maxCustomers: 21 }, { maxUpstreamCalls: 301 }, { maxDurationMs: 90_001 }]) {
    assert.equal((await s.collect({ limits: { ...DASHBOARD_LIMITS, ...over } })).code, "LIMITS_ABOVE_APPROVED");
  }
});

test("BASELINE not verified, campaign not collectable, no coupon, several coupons or more than 20 customers: refused before any read", async t => {
  let s = setup(t, { store: { baseline: { readCompleteness: "PARTIAL", completeness: "PARTIAL" } } });
  assert.deepEqual([(await s.collect()).code, s.made()], ["BASELINE_NOT_VERIFIED", 0]);
  for (const status of ["DRAFT", "CANCELED"]) {
    s = setup(t, { store: { status } });
    assert.deepEqual([(await s.collect()).code, s.made()], ["CAMPAIGN_STATUS_NOT_COLLECTABLE", 0]);
  }
  s = setup(t, { store: { customers: Array.from({ length: 21 }, (_, i) => `cust${String(i + 1).padStart(2, "0")}`) } });
  assert.deepEqual([(await s.collect()).code, s.made()], ["CAMPAIGN_TOO_LARGE", 0]);
  for (const coupons of [[], [{ couponNo: COUPON, termsSnapshot: null }, { couponNo: COUPON2, termsSnapshot: null }]]) {
    s = setup(t);
    const db = openAnalyticsStore(s.storePath);
    const c = getCampaign(db, ID);
    try { updateCampaign(db, { ...c, coupons }, c.updatedAt); } catch { /* a coupon with audience rows cannot be dropped: write the doc directly */
      const doc = { ...JSON.parse(db.prepare("SELECT doc FROM campaigns WHERE campaign_id = ?").get(ID).doc), coupons };
      db.prepare("UPDATE campaigns SET doc = ? WHERE campaign_id = ?").run(JSON.stringify(doc), ID);
    }
    db.close();
    assert.deepEqual([(await s.collect()).code, s.made()], [coupons.length ? "MULTI_COUPON_CAMPAIGN" : "NO_COUPON_CAMPAIGN", 0]);
  }
});

test("the same point is collected once: a repeat is ALREADY_COLLECTED without reading; a concurrent second run is BUSY", async t => {
  const s = setup(t);
  assert.equal((await s.collect()).status, "SAVED");
  const made = s.made();
  s.clock.t += 60_000;
  assert.equal((await s.collect()).status, "ALREADY_COLLECTED");
  assert.equal(s.made(), made, "no second Cafe24 read");
  assert.equal(rows(s.storePath).length, 2, "no new revision although the read time differs");

  let release;
  const held = new Promise(r => { release = r; });
  const s2 = setup(t, { upstream: fakeUpstream({ onMember: (m, n) => (n === 1 ? held : undefined) }) });
  const first = s2.collect();
  await new Promise(r => setImmediate(r));
  const second = await s2.collect();
  assert.equal(second.status, "BUSY");
  release();
  assert.equal((await first).status, "SAVED");
  assert.equal(rows(s2.storePath).length, 2);
});

test("a failing CRM save after the coupon save rolls both back", async t => {
  const s = setup(t);
  const db = new DatabaseSync(s.storePath);
  db.exec("CREATE TRIGGER fail_crm BEFORE INSERT ON snapshots WHEN NEW.calc_version = 'crm-conversion-v1' BEGIN SELECT RAISE(ABORT, 'crm write failed'); END;");
  db.close();
  const r = await s.collect();
  assert.deepEqual([r.status, r.code], ["NOT_SAVED", "SAVE_FAILED_ROLLED_BACK"]);
  assert.doesNotMatch(JSON.stringify(r), /crm write failed/);
  assert.equal(rows(s.storePath).length, 0, "the coupon row inserted first was rolled back");
});

test("campaign, audience or BASELINE changed during the collection: not saved", async t => {
  const changes = {
    campaign: db => db.prepare("UPDATE campaigns SET updated_at = ? WHERE campaign_id = ?").run("2026-12-18T06:30:00.000Z", ID),
    audience: db => db.prepare("UPDATE audience SET classification = 'EXCLUDED' WHERE issue_no = ?").run(issueNo(9)),
    baseline: db => saveBaselineMembers(db, { campaignId: ID, calcVersion: "baseline-v1", period: { since: "2026-09-12", until: "2026-12-10" },
      members: [{ memberId: "cust02", buyer: true, paidOrders: 1, partialClaimOrders: 0 }] }),
    snapshot: db => saveSnapshot(db, { campaignId: ID, point: "D+7", calcVersion: "crm-conversion-v1", asOf: "2026-12-18T06:25:23.000Z", source: "manual",
      readCompleteness: "PARTIAL", completeness: "PARTIAL", payload: {} })
  };
  for (const [name, change] of Object.entries(changes)) {
    const s = setup(t, { upstream: fakeUpstream({ onMember: (m, n) => { if (n === 1) { const db = openAnalyticsStore(s.storePath); try { change(db); } finally { db.close(); } } } }) });
    const r = await s.collect();
    assert.deepEqual([r.status, r.code], ["REFUSED", "STORE_CHANGED_DURING_COLLECTION"], name);
    assert.equal(rows(s.storePath).filter(x => x.source === SNAPSHOT_SOURCE).length, 0, name);
  }
});

test("one side only, another source or several revisions at the point: left for a person, never repaired", async t => {
  const variants = {
    couponOnly: db => saveSnapshot(db, { campaignId: ID, point: "D+7", calcVersion: "coupon-usage-v1", asOf: "2026-12-18T06:25:23.000Z", source: SNAPSHOT_SOURCE,
      readCompleteness: "COMPLETE", completeness: "COMPLETE", payload: { couponNo: COUPON } }),
    manualPair: db => { for (const v of ["coupon-usage-v1", "crm-conversion-v1"]) saveSnapshot(db, { campaignId: ID, point: "D+7", calcVersion: v, asOf: "2026-12-18T06:25:23.000Z", source: "manual",
      readCompleteness: "COMPLETE", completeness: "COMPLETE", payload: {} }); }
  };
  for (const [name, seed] of Object.entries(variants)) {
    const s = setup(t);
    const db = openAnalyticsStore(s.storePath);
    seed(db);
    db.close();
    const before = logicalHash(s.storePath);
    const r = await s.collect();
    assert.deepEqual([r.status, r.code, s.made()], ["REFUSED", "EXISTING_SNAPSHOT_NEEDS_REVIEW", 0], name);
    assert.equal(logicalHash(s.storePath), before, name);
  }
  assert.equal(_internal.pointState([]), "EMPTY");
});

test("history API returns both saved results; the observation GET stays read-only", async t => {
  const s = setup(t);
  assert.equal((await s.collect()).status, "SAVED");
  const api = createPromotionDashboardApi({ authorized: () => true, storePath: s.storePath, upstream: s.up, now: () => s.clock.t, gate: s.gate });
  const get = path => new Promise((resolve, reject) => {
    const res = { setHeader() {}, writeHead() {}, end: body => resolve(JSON.parse(body)) };
    api({ method: "GET", headers: {} }, res, new URL(path, "http://127.0.0.1")).catch(reject);
  });
  const h = await get(`/api/promotion-analytics/campaigns/${ID}/history`);
  const d7 = h.data.snapshots.filter(x => x.point === "D+7");
  assert.deepEqual(d7.map(x => [x.calcVersion, x.revision, x.completeness]), [["coupon-usage-v1", 1, "COMPLETE"], ["crm-conversion-v1", 1, "COMPLETE"]]);
  assert.equal(h.data.reportingPoints.find(x => x.point === "D+7").stored, true);
  assert.equal(d7[1].payload.purchasingCustomerCount, 1);
  const before = logicalHash(s.storePath);
  s.clock.t = D7 + 2 * 86_400_000;
  const obs = await get(`/api/promotion-analytics/campaigns/${ID}/observation`);
  assert.equal(obs.ok, true);
  assert.equal(logicalHash(s.storePath), before, "observation saves nothing");
});

test("manual observation and snapshot collection on one gate never run Cafe24 reads at the same time", async t => {
  let release;
  let held = new Promise(r => { release = r; });
  let hold = true;
  const s = setup(t, { upstream: fakeUpstream({ onMember: () => (hold ? held : undefined) }) });
  const api = createPromotionDashboardApi({ authorized: () => true, storePath: s.storePath, upstream: s.up, now: () => s.clock.t, gate: s.gate });
  const get = path => new Promise((resolve, reject) => {
    const res = { setHeader() {}, writeHead() {}, end: body => resolve(JSON.parse(body)) };
    api({ method: "GET", headers: {} }, res, new URL(path, "http://127.0.0.1")).catch(reject);
  });
  // A manual observation is running: the collector does not start a second collection.
  const obs = get(`/api/promotion-analytics/campaigns/${ID}/observation`);
  await new Promise(r => setImmediate(r));
  const made = s.made();
  assert.equal((await s.collect()).status, "BUSY");
  assert.equal(s.made(), made, "no second upstream opened");
  hold = false;
  release();
  assert.equal((await obs).ok, true);
  // The collector is running: a manual observation is refused (429), not merged into the run of another asOf.
  hold = true;
  held = new Promise(r => { release = r; });
  const run = s.collect();
  await new Promise(r => setImmediate(r));
  const busy = await get(`/api/promotion-analytics/campaigns/${ID}/observation`);
  assert.deepEqual([busy.ok, busy.error], [false, "OBSERVATION_BUSY"]);
  hold = false;
  release();
  assert.equal((await run).status, "SAVED");
  assert.equal(rows(s.storePath).length, 2);
});

test("source: no timer, no HTTP route and no write outside the snapshot transaction; the server reaches it only through the STEP 6-B scheduler", () => {
  const src = readFileSync(new URL("../scripts/promotion-snapshot-collect.mjs", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(src, /setInterval|setTimeout|createServer|child_process|process\.env/);
  assert.equal((src.match(/openAnalyticsStore\(/g) ?? []).length, 1, "one write connection");
  assert.doesNotMatch(src, /INSERT|UPDATE|DELETE/, "writes only through saveSnapshot / savePerformanceSnapshot");
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(server, /promotion-snapshot-collect|collectPerformanceSnapshot/, "no direct use: only the scheduler module calls the collector");
});

// ---- STEP 6-A FIX: point identity, completed-state rules, one read snapshot, limits and clock -------------------------
const seedRows = (s, rows) => {
  const db = new DatabaseSync(s.storePath);
  const ins = db.prepare("INSERT INTO snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const r of rows) ins.run(ID, "D+7", r.v, r.revision ?? 1, r.asOf ?? "2026-12-18T06:25:23.000Z", "2026-12-18T06:30:00.000Z", r.source ?? SNAPSHOT_SOURCE,
    r.read ?? "COMPLETE", r.calc ?? "COMPLETE", "[]", "{}", `h${r.v}${r.revision ?? 1}`);
  db.close();
};
const pair = (over = {}) => [{ v: "coupon-usage-v1", ...over }, { v: "crm-conversion-v1", ...over }];

test("FIX 01: only the canonical point is accepted; D+07 / D+007 never make a second key and never read Cafe24", async t => {
  const s = setup(t);
  assert.equal((await s.collect()).status, "SAVED");
  const made = s.made();
  for (const point of ["D+07", "D+007", "D+00", "d+7", "D+7 ", " D+7", "D+-7", "D+1000", "D+7.0"]) {
    const r = await s.collect({ point });
    assert.deepEqual([r.status, r.code], ["REFUSED", "INVALID_POINT"], point);
  }
  for (const point of [7, ["D+7"], { toString: () => "D+7" }]) assert.equal((await s.collect({ point })).code, "INVALID_POINT", String(point));
  for (const campaignId of [{ toString: () => ID }, [ID], 123]) assert.equal((await s.collect({ campaignId })).code, "INVALID_CAMPAIGN_ID");
  assert.equal(s.made(), made, "no Cafe24 read for a refused point");
  assert.deepEqual(rows(s.storePath).map(x => x.point), ["D+7", "D+7"]);
  const db = openAnalyticsStoreReadOnly(s.storePath);
  try { assert.equal(db.prepare("SELECT COUNT(*) AS n FROM snapshots WHERE point LIKE 'D+0%'").get().n, 0); } finally { db.close(); }
});

test("FIX 02: ALREADY_COLLECTED only for one revision-1 pair from this collector, read and calc COMPLETE, at the point's asOf", async t => {
  const cases = [
    ["normal pair", pair(), "ALREADY_COLLECTED"],
    ["revision 2 only", pair({ revision: 2 }), "EXISTING_SNAPSHOT_NEEDS_REVIEW"],
    ["read PARTIAL", pair({ read: "PARTIAL" }), "EXISTING_SNAPSHOT_NEEDS_REVIEW"],
    ["calc UNVERIFIED", pair({ calc: "UNVERIFIED" }), "EXISTING_SNAPSHOT_NEEDS_REVIEW"],
    ["other asOf", pair({ asOf: "2026-12-18T06:25:24.000Z" }), "EXISTING_SNAPSHOT_NEEDS_REVIEW"],
    ["other source", pair({ source: "manual" }), "EXISTING_SNAPSHOT_NEEDS_REVIEW"],
    ["extra revision", [...pair(), { v: "crm-conversion-v1", revision: 2 }], "EXISTING_SNAPSHOT_NEEDS_REVIEW"],
    ["crm only", [{ v: "crm-conversion-v1" }], "EXISTING_SNAPSHOT_NEEDS_REVIEW"]
  ];
  for (const [name, seed, want] of cases) {
    const s = setup(t);
    seedRows(s, seed);
    const before = logicalHash(s.storePath);
    const r = await s.collect();
    assert.equal(want === "ALREADY_COLLECTED" ? r.status : r.code, want, name);
    assert.equal(s.made(), 0, `${name}: no Cafe24 read`);
    assert.equal(rows(s.storePath).length, seed.length, `${name}: rows unchanged`);
    assert.equal(logicalHash(s.storePath), before, `${name}: nothing written`);
  }
});

test("FIX 03: input, point rows and fingerprint come from one read transaction, closed before the network", async t => {
  const src = readFileSync(new URL("../scripts/promotion-snapshot-collect.mjs", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("function readStore"), src.indexOf("function pointAsOf"));
  assert.match(body, /db\.exec\("BEGIN"\)[\s\S]*observationInputOf\(db, campaignId\)[\s\S]*pointRows\(db[\s\S]*fingerprint\(db[\s\S]*db\.exec\("COMMIT"\)[\s\S]*db\.close\(\)/);
  assert.doesNotMatch(src, /readObservationInput/, "no second connection for the input");
  // A change made between the read and the save (here: during the first member read) is caught by the in-transaction check,
  // and the store holds no read lock during the network calls (the writer is not blocked).
  let wrote = false;
  const s = setup(t, { upstream: fakeUpstream({ onMember: (m, n) => { if (n === 1) { const db = openAnalyticsStore(s.storePath); try { db.prepare("UPDATE campaigns SET updated_at = ? WHERE campaign_id = ?").run("2026-12-18T06:26:00.000Z", ID); wrote = true; } finally { db.close(); } } } }) });
  const r = await s.collect();
  assert.equal(wrote, true, "a writer could write while the collection was reading Cafe24");
  assert.deepEqual([r.status, r.code, rows(s.storePath).length], ["REFUSED", "STORE_CHANGED_DURING_COLLECTION", 0]);
});

test("limits: missing, null, NaN, Infinity, strings, fractions, zero, negative or above the approved values are refused before any read; defaults work", async t => {
  const s = setup(t);
  const bad = [null, "x", 5, [], {}, { maxCustomers: 20, maxUpstreamCalls: 300 }];
  for (const k of ["maxCustomers", "maxUpstreamCalls", "maxDurationMs"]) {
    for (const v of [null, undefined, NaN, Infinity, -Infinity, "20", 1.5, 0, -1, 2 ** 53]) bad.push({ ...DASHBOARD_LIMITS, [k]: v });
  }
  for (const limits of bad) {
    const r = await s.collect({ limits });
    assert.equal(r.status, "REFUSED", JSON.stringify(limits));
    assert.ok(["INVALID_LIMITS", "LIMITS_ABOVE_APPROVED"].includes(r.code), r.code);
  }
  assert.equal((await s.collect({ limits: { ...DASHBOARD_LIMITS, maxCustomers: 21 } })).code, "LIMITS_ABOVE_APPROVED");
  assert.deepEqual([s.made(), rows(s.storePath).length], [0, 0]);
  assert.equal((await s.collect({ limits: undefined })).status, "SAVED", "omitted limits use DASHBOARD_LIMITS");
});

test("clock: an end before the start, a save before the end or before the point, or an unreadable time is never saved", async t => {
  // End of collection read before the start.
  let s = setup(t, { at: D7 + 60_000 });
  let reads = 0;
  let r = await s.collect({ now: () => (reads++ === 0 ? D7 + 60_000 : D7 + 30_000) });
  assert.equal(r.status, "NOT_SAVED");
  assert.ok(r.reasons.includes("CLOCK_WENT_BACKWARDS"), r.reasons);
  assert.equal(rows(s.storePath).length, 0);
  // Clock goes back before the point during the read: the engines refuse or the verdict does; nothing saved.
  s = setup(t);
  reads = 0;
  r = await s.collect({ now: () => (reads++ === 0 ? D7 + 60_000 : D7 - 1000) });
  assert.equal(r.status, "NOT_SAVED");
  assert.equal(rows(s.storePath).length, 0);
  // The save-time reading goes back (before the end of the read, or before the point): refused inside the transaction.
  for (const [label, back] of [["before the end", D7 + 30_000], ["before the point", D7 - 1]]) {
    s = setup(t);
    let phase = "collect";
    const gate = { run: (key, joinable, fn) => s.gate.run(key, joinable, fn).then(v => { phase = "end"; return v; }) };
    r = await collectPerformanceSnapshot({ storePath: s.storePath, upstream: s.up, gate, campaignId: ID, point: "D+7",
      now: () => { if (phase === "end") { phase = "save"; return D7 + 60_000; } return phase === "save" ? back : D7 + 60_000; } });
    assert.deepEqual([r.status, r.code], ["REFUSED", "CLOCK_WENT_BACKWARDS"], label);
    assert.equal(rows(s.storePath).length, 0, label);
  }
  // Unreadable clock values.
  for (const bad of [NaN, Infinity, "2026-12-18", null]) {
    s = setup(t);
    r = await s.collect({ now: () => bad });
    assert.deepEqual([r.status, r.code, s.made(), rows(s.storePath).length], ["REFUSED", "INVALID_TIME", 0, 0], String(bad));
  }
});

test("boundaries kept: exactly at the point and exactly +1h save; the save inside the grace is required", async t => {
  for (const at of [D7, D7 + COLLECT_GRACE_MS]) {
    const s = setup(t, { at });
    assert.equal((await s.collect()).status, "SAVED", String(at - D7));
    assert.deepEqual(rows(s.storePath).map(x => x.as_of), ["2026-12-18T06:25:23.000Z", "2026-12-18T06:25:23.000Z"]);
  }
  // Read ends exactly at +1h, the save reads +1h+1ms: refused, nothing written.
  const s = setup(t);
  let phase = "collect";
  const gate = { run: (key, joinable, fn) => s.gate.run(key, joinable, fn).then(v => { phase = "end"; return v; }) };
  const r = await collectPerformanceSnapshot({ storePath: s.storePath, upstream: s.up, gate, campaignId: ID, point: "D+7",
    now: () => { if (phase === "end") { phase = "save"; return D7 + COLLECT_GRACE_MS; } return phase === "save" ? D7 + COLLECT_GRACE_MS + 1 : D7 + COLLECT_GRACE_MS - 1000; } });
  assert.deepEqual([r.status, r.code, rows(s.storePath).length], ["REFUSED", "COLLECTION_LATE", 0]);
});

// ---- STEP 6-C FIX 03: expectedAsOf is a check only ---------------------------------------------------------------------
test("FIX 03 (20-21): a planned asOf that differs from the stored campaign's is refused before any Cafe24 read, ALREADY_COLLECTED or write", async t => {
  const s = setup(t);
  const before = logicalHash(s.storePath);
  for (const expectedAsOf of ["2026-12-18T06:25:24.000Z", "2026-12-25T06:25:23.000Z"]) {
    const r = await s.collect({ expectedAsOf });
    assert.deepEqual([r.status, r.code], ["REFUSED", "EXPECTED_ASOF_MISMATCH"]);
  }
  for (const expectedAsOf of [null, 0, Date.parse("2026-12-18T06:25:23.000Z"), "2026-12-18", "2026-12-18T06:25:23Z", "2026-12-18T15:25:23.000+09:00", "x"]) {
    assert.equal((await s.collect({ expectedAsOf })).code, "INVALID_EXPECTED_ASOF", String(expectedAsOf));
  }
  assert.deepEqual([s.made(), rows(s.storePath).length, logicalHash(s.storePath)], [0, 0, before]);
  const ok = await s.collect({ expectedAsOf: "2026-12-18T06:25:23.000Z" });
  assert.deepEqual([ok.status, ok.asOf], ["SAVED", "2026-12-18T06:25:23.000Z"], "the asOf used is the computed one");
  // A completed pair is not reported as ALREADY_COLLECTED for another planned time.
  const made = s.made();
  assert.equal((await s.collect({ expectedAsOf: "2026-12-18T06:25:24.000Z" })).code, "EXPECTED_ASOF_MISMATCH");
  assert.equal((await s.collect({ expectedAsOf: "2026-12-18T06:25:23.000Z" })).status, "ALREADY_COLLECTED");
  assert.equal((await s.collect()).status, "ALREADY_COLLECTED", "without expectedAsOf the behaviour is unchanged");
  assert.deepEqual([s.made(), rows(s.storePath).length], [made, 2]);
});
