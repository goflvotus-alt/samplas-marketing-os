// PROMOTION ANALYTICS STEP 3: coupon use, linked orders, discount and order state. Synthetic customers and orders only;
// these results are fixture results, not live measurements.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CALC_VERSION, collectCouponPerformance, combineCampaignOrders, computeCouponPerformance, performancePayload } from "../scripts/promotion-performance.mjs";
import { baselineMemberCounts, initAnalyticsStore, registerCampaign, saveBaselineMembers, saveSnapshot, snapshotHistory } from "../scripts/promotion-analytics.mjs";

const COUPON = "6086973523300001311";
const OTHER = "6087000000000009999";
const TEST_ISSUE = "6086973556601830181";
const CUSTOMERS = Array.from({ length: 10 }, (_, i) => `cust${String(i + 1).padStart(2, "0")}`);
const issueNo = i => String(6087006700000001000n + BigInt(i));
const audience = () => [
  ...CUSTOMERS.map((m, i) => ({ couponNo: COUPON, issueNo: issueNo(i), memberId: m, classification: "CUSTOMER" })),
  { couponNo: COUPON, issueNo: TEST_ISSUE, memberId: "tester", classification: "TEST" }
];
const ledgerRows = () => [
  { coupon_no: COUPON, issue_no: TEST_ISSUE, member_id: "tester", used_coupon: "F" },
  ...CUSTOMERS.map((m, i) => ({ coupon_no: COUPON, issue_no: issueNo(i), member_id: m, used_coupon: "F", used_date: null, related_order_id: null }))
];
const use = (rows, i, orderId) => Object.assign(rows[i + 1], { used_coupon: "T", used_date: "2026-12-20T10:00:00+09:00", related_order_id: orderId });
const order = (id, member, { pay = 94500, couponTotal = 10500, canceled = "F", paid = "T", status = "N40" } = {}) => ({
  status: "OK", order: { order_id: id, member_id: member, paid, canceled, order_date: "2026-12-20T10:00:00+09:00",
    initial_order_amount: { payment_amount: String(pay), coupon_discount_price: String(couponTotal) },
    actual_order_amount: { payment_amount: String(pay), coupon_discount_price: String(couponTotal) },
    items: [{ order_item_code: `${id}-01`, order_status: status, payment_amount: String(pay), coupon_discount_price: String(couponTotal) }] }
});
const coupons = (...rows) => ({ status: "OK", rows });
const mine = (id, value = 10500) => ({ order_id: id, order_item_code: `${id}-01`, coupon_no: COUPON, coupon_value_final: String(value) });
const WINDOW = { startAt: "2026-12-11T15:25:23+09:00", endAt: "2027-03-11T15:25:23+09:00" };
const run = ({ rows = ledgerRows(), complete = true, orders = [], details = [], asOf, collectedAt } = {}) =>
  computeCouponPerformance({ couponNo: COUPON, audience: audience(), ledger: { complete, rows }, orders: new Map(orders), orderCoupons: new Map(details),
    window: WINDOW, asOf, collectedAt });
const O1 = "20261220-0000001", O2 = "20261221-0000002", O3 = "20261222-0000003";

test("garage as of the last live read: 10 customers, 1 test, no use: counts 0, money 0 over a complete read, method still unverified", () => {
  const r = run();
  assert.equal(r.readCompleteness, "COMPLETE");
  assert.equal(r.completeness, "COMPLETE");
  const p = r.payload;
  assert.deepEqual([p.issuedCouponCount, p.uniqueCustomerCount, p.usedCouponCount, p.unusedCouponCount, p.unknownUsageCount, p.couponUsageRate],
    [10, 10, 0, 10, 0, 0]);
  assert.deepEqual([p.linkedCouponOrderCount, p.validCouponOrderCount, p.couponOrderPaidAmount, p.actualCouponDiscountAmount, p.verifiedRefundAmount], [0, 0, 0, 0, 0]);
  assert.equal(p.financialMethod, "UNVERIFIED_NO_LIVE_COUPON_ORDER");
});

test("one customer order (210,000 at 50% = 105,000; coupon 10,500; paid 94,500): linked, discount from this coupon's detail", () => {
  const rows = ledgerRows();
  use(rows, 0, O1);
  const r = run({ rows, orders: [[O1, order(O1, "cust01")]], details: [[O1, coupons(mine(O1))]] });
  const p = r.payload;
  assert.equal(r.completeness, "COMPLETE");
  assert.deepEqual([p.usedCouponCount, p.uniqueCouponUsers, p.couponUsageRate, p.linkedCouponOrderCount, p.validCouponOrderCount, p.uniqueCouponOrderCustomers],
    [1, 1, 0.1, 1, 1, 1]);
  assert.deepEqual([p.couponOrderPaidAmount, p.couponOrderNetSales, p.actualCouponDiscountAmount, p.verifiedRefundAmount], [94500, 94500, 10500, 0]);
});

test("several customers, other coupons in the same order, discount not equal to 10%: only this coupon's amount counts", () => {
  const rows = ledgerRows();
  use(rows, 0, O1); use(rows, 1, O2);
  const r = run({ rows, orders: [[O1, order(O1, "cust01", { couponTotal: 15500 })], [O2, order(O2, "cust02", { pay: 50000, couponTotal: 3000 })]],
    details: [[O1, coupons(mine(O1), { order_id: O1, coupon_no: OTHER, coupon_value_final: "5000" })], [O2, coupons(mine(O2, 3000))]] });
  assert.deepEqual([r.payload.actualCouponDiscountAmount, r.payload.couponOrderPaidAmount, r.payload.uniqueCouponUsers], [13500, 144500, 2]);
});

test("TEST and EXCLUDED use is not counted; ledger outside the audience is ignored", () => {
  const rows = ledgerRows();
  Object.assign(rows[0], { used_coupon: "T", related_order_id: O3 });
  rows.push({ coupon_no: COUPON, issue_no: "6087999999999999999", member_id: "later", used_coupon: "T", related_order_id: O2 });
  const r = run({ rows });
  assert.deepEqual([r.payload.usedCouponCount, r.payload.linkedCouponOrderCount, r.completeness], [0, 0, "COMPLETE"]);
});

test("incomplete or duplicated ledger and unknown used_coupon: usage is null, never 0", () => {
  const partial = run({ complete: false });
  assert.deepEqual([partial.readCompleteness, partial.completeness, partial.payload.usedCouponCount, partial.payload.couponUsageRate], ["PARTIAL", "PARTIAL", null, null]);
  const rows = ledgerRows();
  rows.push({ ...rows[3] });
  const dup = run({ rows });
  assert.deepEqual([dup.completeness, dup.payload.usedCouponCount, dup.payload.unknownUsageCount], ["INCONSISTENT", null, null]);
  const odd = ledgerRows();
  odd[4].used_coupon = "";
  const u = run({ rows: odd });
  assert.deepEqual([u.completeness, u.payload.usedCouponCount, u.payload.unknownUsageCount], ["UNVERIFIED", null, 1]);
  const missing = ledgerRows().filter(r => r.issue_no !== issueNo(5));
  assert.equal(run({ rows: missing }).completeness, "INCONSISTENT");
});

test("link problems: no related order, order not found, unread, other member, coupon detail missing or another coupon", () => {
  const cases = [
    [rows => { use(rows, 0, null); }, [], [], "unlinkedUsedCouponCount", 1, "UNVERIFIED"],
    [rows => use(rows, 0, O1), [[O1, { status: "NOT_FOUND" }]], [], "unlinkedUsedCouponCount", 1, "UNVERIFIED"],
    [rows => use(rows, 0, O1), [[O1, { status: "FAILED" }]], [], "unverifiedOrderCount", 1, "PARTIAL"],
    [rows => use(rows, 0, O1), [[O1, order(O1, "cust09")]], [[O1, coupons(mine(O1))]], "unlinkedUsedCouponCount", 1, "INCONSISTENT"],
    [rows => use(rows, 0, O1), [[O1, order(O1, "cust01")]], [[O1, { status: "FAILED" }]], "unverifiedOrderCount", 1, "UNVERIFIED"],
    [rows => use(rows, 0, O1), [[O1, order(O1, "cust01")]], [[O1, coupons({ order_id: O1, coupon_no: OTHER, coupon_value_final: "10500" })]], "unverifiedOrderCount", 1, "UNVERIFIED"],
    [rows => use(rows, 0, O1), [[O1, order(O1, "cust01")]], [[O1, coupons({ ...mine(O1), coupon_value_final: null })]], "unverifiedOrderCount", 1, "UNVERIFIED"]
  ];
  for (const [mutate, orders, details, field, value, state] of cases) {
    const rows = ledgerRows();
    mutate(rows);
    const r = run({ rows, orders, details });
    assert.equal(r.payload[field], value, field);
    assert.equal(r.completeness, state);
    assert.deepEqual([r.payload.couponOrderPaidAmount, r.payload.actualCouponDiscountAmount, r.payload.couponOrderNetSales], [null, null, null], "no money total over an unresolved use");
  }
});

test("order states: full cancel excluded (no subtraction), partial claim and exchange unverified, unpaid excluded", () => {
  const one = (o, d = coupons(mine(O1))) => { const rows = ledgerRows(); use(rows, 0, O1); return run({ rows, orders: [[O1, o]], details: [[O1, d]] }); };
  const canceled = one(order(O1, "cust01", { canceled: "T", status: "C40" }));
  assert.deepEqual([canceled.payload.canceledCouponOrderCount, canceled.payload.validCouponOrderCount, canceled.payload.couponOrderPaidAmount, canceled.payload.actualCouponDiscountAmount],
    [1, 0, 0, 0]);
  assert.equal(canceled.payload.verifiedRefundAmount, null, "a cancel's refund amount is not read, so not 0");
  const partial = one(order(O1, "cust01", { canceled: "M" }));
  assert.deepEqual([partial.payload.partialClaimOrderCount, partial.payload.couponOrderNetSales, partial.payload.couponOrderPaidAmount, partial.completeness], [1, null, null, "UNVERIFIED"]);
  for (const status of ["E40", "R00", "C48"]) assert.equal(one(order(O1, "cust01", { status })).payload.couponOrderPaidAmount, null, status);
  const unpaid = one(order(O1, "cust01", { paid: "F" }));
  assert.deepEqual([unpaid.payload.validCouponOrderCount, unpaid.payload.couponOrderPaidAmount], [0, 0]);
  assert.equal(one(order(O1, "cust01", { canceled: "X" })).completeness, "UNVERIFIED");
  // Discount above the order's total coupon discount is refused.
  assert.equal(one(order(O1, "cust01", { couponTotal: 5000 })).payload.actualCouponDiscountAmount, null);
});

test("de-duplication: repeated reads, two issues on one order, one customer with two coupons, input order", () => {
  const rows = ledgerRows();
  use(rows, 0, O1); use(rows, 1, O1);
  const shared = run({ rows, orders: [[O1, order(O1, "cust01")]], details: [[O1, coupons(mine(O1))]] });
  assert.deepEqual([shared.payload.linkedCouponOrderCount, shared.completeness, shared.payload.couponOrderPaidAmount], [1, "INCONSISTENT", null]);
  // Same member, two coupons: one customer, two issues, one order counted once.
  const aud = audience();
  aud[1].memberId = "cust01";
  const r2 = ledgerRows();
  r2[2].member_id = "cust01";
  use(r2, 0, O1); use(r2, 1, O1);
  const same = computeCouponPerformance({ couponNo: COUPON, audience: aud, ledger: { complete: true, rows: r2 },
    orders: new Map([[O1, order(O1, "cust01")]]), orderCoupons: new Map([[O1, coupons(mine(O1))]]), window: WINDOW });
  assert.deepEqual([same.payload.issuedCouponCount, same.payload.uniqueCustomerCount, same.payload.usedCouponCount, same.payload.uniqueCouponUsers, same.payload.validCouponOrderCount, same.payload.couponOrderPaidAmount],
    [10, 9, 2, 1, 1, 94500]);
  const a = ledgerRows(); use(a, 0, O1); use(a, 1, O2);
  const args = { orders: [[O1, order(O1, "cust01")], [O2, order(O2, "cust02")]], details: [[O1, coupons(mine(O1))], [O2, coupons(mine(O2))]] };
  assert.deepEqual(run({ rows: a, ...args }).payload, run({ rows: [...a].reverse(), orders: [...args.orders].reverse(), details: [...args.details].reverse() }).payload);
});

test("several campaigns: an order linked by two campaigns counts once and is reported unresolved", () => {
  const rows = ledgerRows(); use(rows, 0, O1); use(rows, 1, O2);
  const args = { rows, orders: [[O1, order(O1, "cust01")], [O2, order(O2, "cust02", { pay: 50000 })]], details: [[O1, coupons(mine(O1))], [O2, coupons(mine(O2, 3000))]] };
  const b = ledgerRows(); use(b, 0, O1);
  const c = combineCampaignOrders({ garage: run(args), other: run({ rows: b, orders: [[O1, order(O1, "cust01")]], details: [[O1, coupons(mine(O1))]] }) });
  assert.deepEqual(c, { uniqueOrderCount: 2, validOrderCount: 2, validPaidAmount: 144500, attributionUnresolvedOrderCount: 1, conflictingOrderCount: 0 });
  // The same order read with another state in the other result: no copy is picked.
  const x = combineCampaignOrders({ garage: run(args), other: run({ rows: b, orders: [[O1, order(O1, "cust01", { canceled: "T", status: "C40" })]], details: [[O1, coupons(mine(O1))]] }) });
  assert.deepEqual([x.conflictingOrderCount, x.validPaidAmount, x.validOrderCount], [1, null, null]);
});

test("collector: reads only gateway GETs, 404 is NOT_FOUND, other failures make the read PARTIAL", async () => {
  const rows = ledgerRows(); use(rows, 0, O1); use(rows, 1, O2); use(rows, 2, O3);
  const calls = [];
  const up = { async getCouponJson(path, params) {
    calls.push(path);
    if (path === "/api/coupon-director/coupons") return { ok: true, coupons: [{ coupon_no: COUPON, issued_count: "11", coupon_name: "G" }] };
    if (path.endsWith("/issues")) return { ok: true, issues: params.offset ? [] : rows };
    if (path.endsWith(O2)) throw Object.assign(new Error("x"), { details: { status: 404 } });
    if (path.endsWith(O3)) throw Object.assign(new Error("x"), { details: { status: 502 } });
    if (path.endsWith(O1)) return { ok: true, order: order(O1, "cust01").order };
    if (path === "/api/coupon-director/orders/coupons") return { ok: true, coupons: params.order_id === O1 ? [mine(O1)] : [] };
    throw new Error(`unexpected ${path}`);
  } };
  const r = await collectCouponPerformance(up, { couponNo: COUPON, audience: audience(), window: WINDOW });
  assert.equal(r.readCompleteness, "PARTIAL");
  assert.deepEqual([r.payload.usedCouponCount, r.payload.unlinkedUsedCouponCount, r.payload.couponOrderPaidAmount, r.payload.couponOrderPaidAmountConfirmedSubtotal], [3, 1, null, 94500]);
  assert.ok(calls.every(p => p.startsWith("/api/coupon-director/")));
});

test("store protection: a D+N performance snapshot leaves the BASELINE, member classification and campaign untouched; payload has no IDs", t => {
  const dir = mkdtempSync(join(tmpdir(), "promo-perf-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = initAnalyticsStore(join(dir, "a.sqlite"));
  t.after(() => db.close());
  const id = "garage-receipt-final";
  registerCampaign(db, { campaignId: id, campaignName: "G", campaignType: "CRM_CONVERSION", objective: "o", primaryKpi: "k",
    coupons: [{ couponNo: COUPON }], campaignStartAt: "2026-12-11T15:25:23+09:00", campaignEndAt: "2027-03-11T15:25:23+09:00" });
  const ins = db.prepare("INSERT INTO audience VALUES (?, ?, ?, NULL, ?, NULL, NULL, ?, ?, NULL, 's', NULL, 't', 'b')");
  for (const a of audience()) ins.run(COUPON, a.issueNo, id, a.memberId, a.classification, a.classification === "TEST" ? 1 : 0);
  const base = { campaignId: id, point: "BASELINE", calcVersion: "baseline-v1", asOf: "2026-12-11T06:25:23Z", source: "s", readCompleteness: "COMPLETE", completeness: "COMPLETE" };
  saveSnapshot(db, { ...base, payload: { buyers: 1, nonBuyers: 9, paidOrders: 2, paidAmount: 327000 } });
  saveBaselineMembers(db, { campaignId: id, calcVersion: "baseline-v1", period: { since: "2026-09-12", until: "2026-12-10" },
    members: CUSTOMERS.map((m, i) => ({ memberId: m, buyer: i === 0, paidOrders: i === 0 ? 2 : 0, partialClaimOrders: 0 })) });
  const tables = ["campaigns", "campaign_coupons", "audience", "audience_changes", "audience_imports", "baseline_members", "snapshots"];
  const dump = () => tables.map(tb => JSON.stringify(db.prepare(`SELECT * FROM ${tb} ORDER BY 1, 2`).all()));
  const before = dump();
  const rows = ledgerRows(); use(rows, 0, O1);
  const r = run({ rows, orders: [[O1, order(O1, "cust01")]], details: [[O1, coupons(mine(O1))]] });
  const payload = performancePayload(r);
  assert.equal(/cust\d\d|tester|2026122\d-|60870067/.test(JSON.stringify(payload)), false);
  assert.deepEqual(saveSnapshot(db, { ...base, point: "D+7", calcVersion: CALC_VERSION, asOf: "2026-12-18T06:25:23Z", readCompleteness: r.readCompleteness, completeness: r.completeness, unverified: r.unverified, payload }), { saved: true, revision: 1 });
  // A later cancel is a new revision; the earlier one stays.
  const cancel = run({ rows, orders: [[O1, order(O1, "cust01", { canceled: "T", status: "C40" })]], details: [[O1, coupons(mine(O1))]] });
  assert.deepEqual(saveSnapshot(db, { ...base, point: "D+7", calcVersion: CALC_VERSION, asOf: "2026-12-18T06:25:23Z", readCompleteness: r.readCompleteness, completeness: r.completeness, unverified: r.unverified, payload }), { saved: false, revision: 1 });
  assert.throws(() => saveSnapshot(db, { ...base, calcVersion: CALC_VERSION, payload }), /outside BASELINE_FIELDS/);
  assert.equal(saveSnapshot(db, { ...base, point: "D+7", calcVersion: CALC_VERSION, asOf: "2026-12-18T06:25:23Z", readCompleteness: cancel.readCompleteness, completeness: cancel.completeness, unverified: cancel.unverified, payload: performancePayload(cancel) }).revision, 2);
  assert.deepEqual(snapshotHistory(db, id, "D+7", CALC_VERSION).map(s => s.payload.couponOrderPaidAmount), [94500, 0]);
  const after = dump();
  assert.deepEqual(after.slice(0, 6), before.slice(0, 6));
  assert.deepEqual(snapshotHistory(db, id, "BASELINE", "baseline-v1").map(s => [s.revision, s.payload.paidAmount]), [[1, 327000]]);
  assert.deepEqual(baselineMemberCounts(db, id, "baseline-v1", "initial"), { BUYER: 1, NON_BUYER: 9, UNVERIFIED: 0 });
  assert.throws(() => saveSnapshot(db, { ...base, point: "D+14", calcVersion: CALC_VERSION, payload: { ...payload, memberId: "cust01" } }), /member IDs/);
});

test("time attribution: use or order time missing or outside the campaign is not attributed; a point leaves out later uses; a late read stays unverified", () => {
  const point = (mut, o = order(O1, "cust01"), extra = {}) => { const rows = ledgerRows(); use(rows, 0, O1); mut(rows[1], o.order); return run({ rows, orders: [[O1, o]], details: [[O1, coupons(mine(O1))]], ...extra }); };
  const noUseTime = point(r => { r.used_date = ""; });
  assert.deepEqual([noUseTime.payload.usedCouponCount, noUseTime.completeness], [null, "UNVERIFIED"]);
  assert.equal(point(r => { r.used_date = "2026-12-10T10:00:00+09:00"; }).completeness, "INCONSISTENT");
  const noOrderTime = point((r, o) => { o.order_date = null; });
  assert.deepEqual([noOrderTime.payload.couponOrderPaidAmount, noOrderTime.payload.unverifiedOrderCount], [null, 1]);
  // D+7 point (2026-12-18): a use on 12-20 is after the point, so not counted for it.
  const d7 = point(() => {}, order(O1, "cust01"), { asOf: "2026-12-18T06:25:23Z", collectedAt: Date.parse("2026-12-18T06:30:00Z") });
  assert.deepEqual([d7.payload.usedCouponCount, d7.payload.unusedCouponCount, d7.payload.couponOrderPaidAmount, d7.completeness], [0, 10, 0, "COMPLETE"]);
  // Use before the point but order after it: the order is not attributed to the point.
  const split = point((r, o) => { r.used_date = "2026-12-17T10:00:00+09:00"; o.order_date = "2026-12-19T10:00:00+09:00"; }, order(O1, "cust01"), { asOf: "2026-12-18T06:25:23Z", collectedAt: Date.parse("2026-12-18T06:30:00Z") });
  assert.deepEqual([split.payload.couponOrderPaidAmount, split.completeness], [null, "UNVERIFIED"]);
  // Re-collecting a past point from today's state: not final.
  const late = point(() => {}, order(O1, "cust01"), { asOf: "2026-12-18T06:25:23Z", collectedAt: Date.parse("2027-01-05T00:00:00Z") });
  assert.equal(late.completeness, "UNVERIFIED");
  assert.ok(late.unverified.some(u => /read after the point/.test(u)));
});

test("amount checks: repeated detail rows once, conflicting rows refused, initial and actual coupon discount must agree, bad numbers never 0, fallback amount not verified", () => {
  const one = (o, d) => { const rows = ledgerRows(); use(rows, 0, O1); return run({ rows, orders: [[O1, o]], details: [[O1, d]] }).payload; };
  assert.equal(one(order(O1, "cust01"), coupons(mine(O1), mine(O1))).actualCouponDiscountAmount, 10500, "same row twice counts once");
  assert.equal(one(order(O1, "cust01"), coupons(mine(O1), mine(O1, 9000))).actualCouponDiscountAmount, null, "two values for one item");
  const differ = order(O1, "cust01");
  differ.order.actual_order_amount.coupon_discount_price = "0";
  assert.equal(one(differ, coupons(mine(O1))).actualCouponDiscountAmount, null, "initial and actual differ");
  for (const v of ["", "abc", "-100", undefined]) assert.equal(one(order(O1, "cust01"), coupons({ ...mine(O1), coupon_value_final: v })).actualCouponDiscountAmount, null, String(v));
  for (const v of ["", "abc", undefined]) {
    const o = order(O1, "cust01");
    o.order.actual_order_amount.payment_amount = v;
    const p = one(o, coupons(mine(O1)));
    assert.deepEqual([p.couponOrderPaidAmount, p.unverifiedOrderCount], [null, 1], String(v));
  }
  // payment_amount 0 paid with points: cafe24OrderAmount restores another amount, which is not a verified paid amount.
  const points = order(O1, "cust01", { pay: 0 });
  Object.assign(points.order, { payment_method_name: ["적립금"] });
  points.order.actual_order_amount.order_price_amount = "105000";
  assert.equal(one(points, coupons(mine(O1))).couponOrderPaidAmount, null);
  // Ledger rows differ from issued_count: not complete.
  const r = computeCouponPerformance({ couponNo: COUPON, audience: audience(), ledger: { complete: true, issuedCount: 12, rows: ledgerRows() }, window: WINDOW });
  assert.deepEqual([r.completeness, r.payload.usedCouponCount], ["INCONSISTENT", null]);
});
