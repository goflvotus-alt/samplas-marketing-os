// PROMOTION ANALYTICS STEP 3: coupon use, linked orders, discount and order state. Synthetic customers and orders only;
// these results are fixture results, not live measurements.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CALC_VERSION, collectCouponPerformance, combineCampaignOrders, computeCouponPerformance, performancePayload, savePerformanceSnapshot, strictMoney } from "../scripts/promotion-performance.mjs";
import { baselineMemberCounts, initAnalyticsStore, registerCampaign, saveBaselineMembers, saveSnapshot, snapshotHistory } from "../scripts/promotion-analytics.mjs";

const COUPON = "6086973523300001311";
const OTHER = "6087000000000009999";
const TEST_ISSUE = "6086973556601830181";
const ISSUED = "2026-12-11T15:25:23+09:00", EXPIRES = "2027-03-11T15:25:23+09:00";
const WINDOW = { startAt: ISSUED, endAt: EXPIRES };
const READ = "2026-12-25T00:00:00Z"; // default read time: at the point
const CUSTOMERS = Array.from({ length: 10 }, (_, i) => `cust${String(i + 1).padStart(2, "0")}`);
const issueNo = i => String(6087006700000001000n + BigInt(i));
const audience = () => [
  ...CUSTOMERS.map((m, i) => ({ couponNo: COUPON, issueNo: issueNo(i), memberId: m, classification: "CUSTOMER", issuedAt: ISSUED, expiresAt: EXPIRES })),
  { couponNo: COUPON, issueNo: TEST_ISSUE, memberId: "tester", classification: "TEST", issuedAt: ISSUED, expiresAt: EXPIRES }
];
const ledgerRows = () => [
  { coupon_no: COUPON, issue_no: TEST_ISSUE, member_id: "tester", used_coupon: "F" },
  ...CUSTOMERS.map((m, i) => ({ coupon_no: COUPON, issue_no: issueNo(i), member_id: m, used_coupon: "F", used_date: null, related_order_id: null }))
];
const use = (rows, i, orderId, at = "2026-12-20T10:00:00+09:00") => Object.assign(rows[i + 1], { used_coupon: "T", used_date: at, related_order_id: orderId });
const order = (id, member, { pay = 94500, couponTotal = 10500, canceled = "F", paid = "T", status = "N40", at = "2026-12-20T10:00:00+09:00" } = {}) => ({
  status: "OK", order: { order_id: id, member_id: member, paid, canceled, order_date: at,
    initial_order_amount: { payment_amount: String(pay), coupon_discount_price: String(couponTotal) },
    actual_order_amount: { payment_amount: String(pay), coupon_discount_price: String(couponTotal) },
    items: [{ order_item_code: `${id}-01`, order_status: status, payment_amount: String(pay), coupon_discount_price: String(couponTotal) }] }
});
const coupons = (...rows) => ({ status: "OK", rows });
const mine = (id, value = 10500, item = `${id}-01`) => ({ order_id: id, order_item_code: item, coupon_no: COUPON, coupon_value_final: String(value) });
const ledger = (rows, extra = {}) => ({ complete: true, issuedCount: rows.length, rows, ...extra });
const run = ({ rows = ledgerRows(), led, orders = [], details = [], aud = audience(), asOf = READ, collectedAt = READ } = {}) =>
  computeCouponPerformance({ couponNo: COUPON, audience: aud, ledger: led ?? ledger(rows), orders: new Map(orders), orderCoupons: new Map(details),
    window: WINDOW, asOf, collectedAt });
const O1 = "20261220-0000001", O2 = "20261221-0000002", O3 = "20261222-0000003";
const oneOrder = (o, d = coupons(mine(O1)), extra = {}) => { const rows = ledgerRows(); use(rows, 0, O1); return run({ rows, orders: [[O1, o]], details: [[O1, d]], ...extra }); };

test("garage as of the last live read: 10 customers, 1 test, no use: counts 0, money 0 over a complete read, method still unverified", () => {
  const r = run();
  assert.deepEqual([r.readCompleteness, r.completeness, r.readTiming], ["COMPLETE", "COMPLETE", "AT_POINT"]);
  const p = r.payload;
  assert.deepEqual([p.issuedCouponCount, p.uniqueCustomerCount, p.usedCouponCount, p.unusedCouponCount, p.unknownUsageCount, p.couponUsageRate],
    [10, 10, 0, 10, 0, 0]);
  assert.deepEqual([p.linkedCouponOrderCount, p.validCouponOrderCount, p.couponOrderPaidAmount, p.actualCouponDiscountAmount, p.verifiedRefundAmount], [0, 0, 0, 0, 0]);
  assert.deepEqual([p.financialMethod, p.amountScope], ["UNVERIFIED_NO_LIVE_COUPON_ORDER", "VALID_ORDERS_ONLY"]);
});

test("one customer order (210,000 at 50% = 105,000; coupon 10,500; paid 94,500): linked, discount from this coupon's detail", () => {
  const r = oneOrder(order(O1, "cust01"));
  const p = r.payload;
  assert.equal(r.completeness, "COMPLETE");
  assert.deepEqual([p.usedCouponCount, p.uniqueCouponUsers, p.couponUsageRate, p.linkedCouponOrderCount, p.validCouponOrderCount, p.uniqueCouponOrderCustomers],
    [1, 1, 0.1, 1, 1, 1]);
  // STEP 07-J-9-B-1: no verified refund source, so net sales and refund stay null; paid and discount stay confirmed.
  assert.deepEqual([p.couponOrderPaidAmount, p.couponOrderNetSales, p.actualCouponDiscountAmount, p.verifiedRefundAmount], [94500, null, 10500, null]);
});

test("several customers, another coupon on the same item, discount not equal to 10%: only this coupon's amount counts", () => {
  const rows = ledgerRows();
  use(rows, 0, O1); use(rows, 1, O2);
  const r = run({ rows, orders: [[O1, order(O1, "cust01", { couponTotal: 15500 })], [O2, order(O2, "cust02", { pay: 50000, couponTotal: 3000 })]],
    details: [[O1, coupons(mine(O1), { order_id: O1, order_item_code: `${O1}-01`, coupon_no: OTHER, coupon_value_final: "5000" })], [O2, coupons(mine(O2, 3000))]] });
  assert.deepEqual([r.payload.actualCouponDiscountAmount, r.payload.couponOrderPaidAmount, r.payload.uniqueCouponUsers, r.completeness], [13500, 144500, 2, "COMPLETE"]);
});

test("TEST and EXCLUDED use is not counted; a foreign or invalid ledger row is not a normal ledger", () => {
  const rows = ledgerRows();
  Object.assign(rows[0], { used_coupon: "T", related_order_id: O3 });
  const r = run({ rows });
  assert.deepEqual([r.payload.usedCouponCount, r.payload.linkedCouponOrderCount, r.completeness], [0, 0, "COMPLETE"]);
  const foreign = ledgerRows();
  foreign.push({ coupon_no: OTHER, issue_no: "6087999999999999999", member_id: "later", used_coupon: "F" });
  assert.deepEqual([run({ rows: foreign }).completeness, run({ rows: foreign }).payload.usedCouponCount], ["INCONSISTENT", null]);
  const bad = ledgerRows();
  bad[3].issue_no = "abc";
  assert.equal(run({ rows: bad }).completeness, "INCONSISTENT");
});

test("ledger contract: issued_count required and equal to the rows, rows an array, no duplicates; unknown used_coupon stays unknown", () => {
  const rows = ledgerRows();
  for (const [led, read, calc] of [
    [{ complete: true, rows }, "PARTIAL", "PARTIAL"],
    [{ complete: true, issuedCount: "11", rows }, "PARTIAL", "PARTIAL"],
    [{ complete: true, issuedCount: -1, rows }, "PARTIAL", "PARTIAL"],
    [{ complete: true, issuedCount: 1.5, rows }, "PARTIAL", "PARTIAL"],
    [{ complete: true, issuedCount: 12, rows }, "COMPLETE", "INCONSISTENT"],
    [{ complete: true, issuedCount: 11 }, "UNAVAILABLE", "UNAVAILABLE"],
    [{ complete: false, issuedCount: 11, rows }, "PARTIAL", "PARTIAL"]
  ]) {
    const r = run({ led });
    assert.deepEqual([r.readCompleteness, r.completeness, r.payload.usedCouponCount, r.payload.couponUsageRate], [read, calc, null, null], JSON.stringify(Object.keys(led)) + led.issuedCount);
  }
  const dup = ledgerRows();
  dup.push({ ...dup[3] });
  assert.deepEqual([run({ rows: dup }).completeness, run({ rows: dup }).payload.unknownUsageCount], ["INCONSISTENT", null]);
  const odd = ledgerRows();
  Object.assign(odd[4], { used_coupon: "Y", used_date: "2026-12-20T10:00:00+09:00" });
  const u = run({ rows: odd });
  assert.deepEqual([u.completeness, u.payload.usedCouponCount, u.payload.unknownUsageCount], ["UNVERIFIED", null, 1]);
  assert.equal(run({ rows: ledgerRows().filter(r => r.issue_no !== issueNo(5)), led: undefined }).completeness, "INCONSISTENT");
  const twice = audience();
  twice.push({ ...twice[2] });
  assert.equal(run({ aud: twice }).completeness, "INCONSISTENT", "stored audience repeats a customer issue");
});

test("identifiers: returned order ID, member, coupon detail order and item must all match", () => {
  const otherId = order(O2, "cust01"); // same member, another order returned for O1
  const idMismatch = oneOrder(otherId);
  assert.deepEqual([idMismatch.completeness, idMismatch.payload.unlinkedUsedCouponCount, idMismatch.payload.couponOrderPaidAmount], ["INCONSISTENT", 1, null]);
  const member = oneOrder(order(O1, "cust09"));
  assert.deepEqual([member.completeness, member.payload.unlinkedUsedCouponCount], ["INCONSISTENT", 1]);
  const detailOrder = oneOrder(order(O1, "cust01"), coupons({ ...mine(O1), order_id: O2 }));
  assert.deepEqual([detailOrder.completeness, detailOrder.payload.actualCouponDiscountAmount], ["INCONSISTENT", null]);
  const ghostItem = oneOrder(order(O1, "cust01"), coupons(mine(O1, 10500, `${O1}-99`)));
  assert.deepEqual([ghostItem.completeness, ghostItem.payload.actualCouponDiscountAmount], ["INCONSISTENT", null]);
  const orderLevel = oneOrder(order(O1, "cust01"), coupons({ ...mine(O1), order_item_code: undefined }));
  assert.deepEqual([orderLevel.completeness, orderLevel.payload.actualCouponDiscountAmount], ["UNVERIFIED", null]);
  const broken = oneOrder({ status: "OK", order: { order_id: O1, member_id: "cust01", items: [{}] } });
  assert.deepEqual([broken.readCompleteness, broken.payload.couponOrderPaidAmount], ["PARTIAL", null]);
  const otherCoupon = oneOrder(order(O1, "cust01"), coupons({ ...mine(O1), coupon_no: OTHER }));
  assert.deepEqual([otherCoupon.completeness, otherCoupon.payload.actualCouponDiscountAmount], ["UNVERIFIED", null]);
});

test("link and read problems: unlinked, not found, order unread, detail unread or a full page; usage counts stay", () => {
  const unlinked = (() => { const rows = ledgerRows(); use(rows, 0, null); return run({ rows }); })();
  assert.deepEqual([unlinked.payload.usedCouponCount, unlinked.payload.unlinkedUsedCouponCount, unlinked.completeness, unlinked.payload.couponOrderPaidAmount], [1, 1, "UNVERIFIED", null]);
  const notFound = oneOrder({ status: "NOT_FOUND" });
  assert.deepEqual([notFound.payload.unlinkedUsedCouponCount, notFound.completeness, notFound.readCompleteness], [1, "UNVERIFIED", "COMPLETE"]);
  const unread = oneOrder({ status: "FAILED" });
  assert.deepEqual([unread.payload.usedCouponCount, unread.readCompleteness, unread.payload.couponOrderPaidAmount], [1, "PARTIAL", null]);
  const detailFail = oneOrder(order(O1, "cust01"), { status: "FAILED" });
  assert.deepEqual([detailFail.payload.usedCouponCount, detailFail.readCompleteness, detailFail.completeness, detailFail.payload.actualCouponDiscountAmount], [1, "PARTIAL", "PARTIAL", null]);
  const fullPage = oneOrder(order(O1, "cust01"), coupons(...Array.from({ length: 100 }, () => mine(O1))));
  assert.deepEqual([fullPage.readCompleteness, fullPage.payload.actualCouponDiscountAmount], ["PARTIAL", null]);
});

test("strict amounts: blank, comma-only, boolean, malformed, negative, non-finite and unsafe values are never 0", () => {
  for (const v of [null, undefined, "", "   ", ",", ",,", true, false, "abc", "1e3", "-100", -1, NaN, Infinity, "12,34", 2 ** 60, {}]) assert.equal(strictMoney(v), null, String(v));
  assert.deepEqual([strictMoney("94500"), strictMoney("94,500"), strictMoney("94500.00"), strictMoney(0), strictMoney("0")], [94500, 94500, 94500, 0, 0]);
  for (const v of ["", "   ", ",", "abc", "-100", true]) {
    const pay = order(O1, "cust01");
    pay.order.actual_order_amount.payment_amount = v;
    assert.deepEqual([oneOrder(pay).payload.couponOrderPaidAmount, oneOrder(pay).payload.unverifiedOrderCount], [null, 1], `payment ${v}`);
    assert.equal(oneOrder(order(O1, "cust01"), coupons({ ...mine(O1), coupon_value_final: v })).payload.actualCouponDiscountAmount, null, `coupon ${v}`);
    for (const field of ["initial_order_amount", "actual_order_amount"]) {
      const o = order(O1, "cust01");
      o.order[field].coupon_discount_price = v;
      assert.equal(oneOrder(o).payload.actualCouponDiscountAmount, null, `${field} ${v}`);
    }
  }
  // Repeated detail rows once; two values for one item refused; detail sum below the order total = possibly incomplete.
  assert.equal(oneOrder(order(O1, "cust01"), coupons(mine(O1), mine(O1))).payload.actualCouponDiscountAmount, 10500);
  assert.equal(oneOrder(order(O1, "cust01"), coupons(mine(O1), mine(O1, 9000))).payload.actualCouponDiscountAmount, null);
  assert.equal(oneOrder(order(O1, "cust01", { couponTotal: 9000 }), coupons(mine(O1), mine(O1, 9000))).payload.actualCouponDiscountAmount, null, "the later value is not picked even when it matches the total");
  assert.equal(oneOrder(order(O1, "cust01", { couponTotal: 15500 })).payload.actualCouponDiscountAmount, null, "detail sum below the order total");
  assert.equal(oneOrder(order(O1, "cust01", { couponTotal: 5000 })).payload.actualCouponDiscountAmount, null, "detail sum above the order total");
  const differ = order(O1, "cust01");
  differ.order.actual_order_amount.coupon_discount_price = "0";
  assert.equal(oneOrder(differ).payload.actualCouponDiscountAmount, null, "initial and actual differ");
  // payment_amount 0 paid with points: cafe24OrderAmount restores another amount, which is not a verified paid amount.
  const points = order(O1, "cust01", { pay: 0 });
  Object.assign(points.order, { payment_method_name: ["적립금"] });
  points.order.actual_order_amount.order_price_amount = "105000";
  assert.equal(oneOrder(points).payload.couponOrderPaidAmount, null);
});

test("order states: full cancel left out (discount not asserted 0, refund null), partial claim and exchange unverified, unpaid excluded", () => {
  const canceled = oneOrder(order(O1, "cust01", { canceled: "T", status: "C40" }));
  assert.deepEqual([canceled.payload.canceledCouponOrderCount, canceled.payload.validCouponOrderCount, canceled.payload.couponOrderPaidAmount, canceled.payload.actualCouponDiscountAmount, canceled.payload.amountScope],
    [1, 0, 0, 0, "VALID_ORDERS_ONLY"]);
  assert.equal(canceled.payload.verifiedRefundAmount, null);
  const partial = oneOrder(order(O1, "cust01", { canceled: "M" }));
  assert.deepEqual([partial.payload.partialClaimOrderCount, partial.payload.couponOrderNetSales, partial.payload.couponOrderPaidAmount, partial.completeness], [1, null, null, "UNVERIFIED"]);
  for (const status of ["E40", "R00", "C48"]) assert.equal(oneOrder(order(O1, "cust01", { status })).payload.couponOrderPaidAmount, null, status);
  const unpaid = oneOrder(order(O1, "cust01", { paid: "F" }));
  assert.deepEqual([unpaid.payload.validCouponOrderCount, unpaid.payload.couponOrderPaidAmount], [0, 0]);
  assert.equal(oneOrder(order(O1, "cust01", { canceled: "X" })).completeness, "UNVERIFIED");
});

test("time: this issue's own issue and expiry time, order time, point cut, future point, grace and late reads", () => {
  const usedAt = at => { const rows = ledgerRows(); use(rows, 0, O1, at); return run({ rows, orders: [[O1, order(O1, "cust01")]], details: [[O1, coupons(mine(O1))]] }); };
  assert.deepEqual([usedAt("").completeness, usedAt("").payload.usedCouponCount], ["UNVERIFIED", null]);
  // The coupon's own issue time is later than the campaign start: a use between them is before the issue.
  const late = audience();
  late[0].issuedAt = "2026-12-15T00:00:00+09:00";
  const rows = ledgerRows(); use(rows, 0, O1, "2026-12-12T10:00:00+09:00");
  assert.equal(run({ rows, aud: late, orders: [[O1, order(O1, "cust01", { at: "2026-12-12T10:00:00+09:00" })]], details: [[O1, coupons(mine(O1))]] }).completeness, "INCONSISTENT");
  const early = audience();
  early[0].expiresAt = "2026-12-15T00:00:00+09:00";
  const r2 = ledgerRows(); use(r2, 0, O1);
  assert.equal(run({ rows: r2, aud: early, orders: [[O1, order(O1, "cust01")]], details: [[O1, coupons(mine(O1))]] }).completeness, "INCONSISTENT", "use after expiry");
  const noIssueTime = audience(); noIssueTime[0].issuedAt = null;
  assert.equal(run({ rows: r2, aud: noIssueTime, orders: [[O1, order(O1, "cust01")]], details: [[O1, coupons(mine(O1))]] }).payload.usedCouponCount, null);
  const noOrderTime = oneOrder(order(O1, "cust01", { at: null }));
  assert.deepEqual([noOrderTime.payload.couponOrderPaidAmount, noOrderTime.payload.unverifiedOrderCount], [null, 1]);
  // D+7 point (2026-12-18T06:25:23Z): a use on 12-20 is after the point.
  const d7 = oneOrder(order(O1, "cust01"), coupons(mine(O1)), { asOf: "2026-12-18T06:25:23Z", collectedAt: "2026-12-18T06:30:00Z" });
  assert.deepEqual([d7.payload.usedCouponCount, d7.payload.couponOrderPaidAmount, d7.completeness, d7.readTiming], [0, 0, "COMPLETE", "WITHIN_GRACE"]);
  const split = (() => { const r = ledgerRows(); use(r, 0, O1, "2026-12-17T10:00:00+09:00");
    return run({ rows: r, orders: [[O1, order(O1, "cust01", { at: "2026-12-19T10:00:00+09:00" })]], details: [[O1, coupons(mine(O1))]], asOf: "2026-12-18T06:25:23Z", collectedAt: "2026-12-18T06:30:00Z" }); })();
  assert.deepEqual([split.payload.couponOrderPaidAmount, split.completeness], [null, "UNVERIFIED"], "use before the point, order after it");
  const lateRead = oneOrder(order(O1, "cust01"), coupons(mine(O1)), { asOf: "2026-12-18T06:25:23Z", collectedAt: "2027-01-05T00:00:00Z" });
  assert.deepEqual([lateRead.readTiming, lateRead.completeness, lateRead.payload.usedCouponCount], ["LATE", "UNVERIFIED", 0], "late: an observation only");
  assert.throws(() => run({ asOf: "2026-12-26T00:00:00Z", collectedAt: READ }), /future point/);
  assert.throws(() => run({ asOf: "nope" }), /asOf/);
  assert.throws(() => computeCouponPerformance({ couponNo: COUPON, audience: audience(), ledger: ledger(ledgerRows()), window: { startAt: EXPIRES, endAt: ISSUED } }), /startAt <= endAt/);
  assert.throws(() => run({ collectedAt: "x" }), /collectedAt/);
});

test("de-duplication: two issues of one customer on one order, input order", () => {
  const aud = audience();
  aud[1].memberId = "cust01";
  const rows = ledgerRows();
  rows[2].member_id = "cust01";
  use(rows, 0, O1); use(rows, 1, O1);
  const same = run({ rows, aud, orders: [[O1, order(O1, "cust01")]], details: [[O1, coupons(mine(O1))]] });
  assert.deepEqual([same.payload.issuedCouponCount, same.payload.uniqueCustomerCount, same.payload.usedCouponCount, same.payload.uniqueCouponUsers, same.payload.validCouponOrderCount, same.payload.couponOrderPaidAmount, same.payload.actualCouponDiscountAmount],
    [10, 9, 2, 1, 1, 94500, 10500]);
  const a = ledgerRows(); use(a, 0, O1); use(a, 1, O2);
  const args = { orders: [[O1, order(O1, "cust01")], [O2, order(O2, "cust02")]], details: [[O1, coupons(mine(O1))], [O2, coupons(mine(O2))]] };
  assert.deepEqual(run({ rows: a, ...args }).payload, run({ rows: [...a].reverse(), orders: [...args.orders].reverse(), details: [...args.details].reverse() }).payload);
});

test("several campaigns: totals only when every result is complete, at one point and without conflict; each order once", () => {
  const rows = ledgerRows(); use(rows, 0, O1); use(rows, 1, O2);
  const good = run({ rows, orders: [[O1, order(O1, "cust01")], [O2, order(O2, "cust02", { pay: 50000, couponTotal: 3000 })]], details: [[O1, coupons(mine(O1))], [O2, coupons(mine(O2, 3000))]] });
  const b = ledgerRows(); use(b, 0, O1);
  const shared = run({ rows: b, orders: [[O1, order(O1, "cust01")]], details: [[O1, coupons(mine(O1))]] });
  const c = combineCampaignOrders({ garage: good, other: shared });
  assert.deepEqual([c.uniqueOrderCount, c.validOrderCount, c.validPaidAmount, c.attributionUnresolvedOrderCount, c.conflictingOrderCount, c.completeness, c.financialMethod],
    [2, 2, 144500, 1, 0, "COMPLETE", "UNVERIFIED_NO_LIVE_COUPON_ORDER"]);
  const partner = {
    "ledger read failed": run({ led: { complete: false, issuedCount: 11, rows: ledgerRows() } }),
    "linked order missing": (() => { const r = ledgerRows(); use(r, 2, O3); return run({ rows: r, orders: [[O3, { status: "NOT_FOUND" }]] }); })(),
    "partial claim": (() => { const r = ledgerRows(); use(r, 2, O3); return run({ rows: r, orders: [[O3, order(O3, "cust03", { canceled: "M" })]], details: [[O3, coupons(mine(O3))]] }); })(),
    "other point": run({ asOf: "2026-12-24T23:30:00Z" }) // COMPLETE (within the grace) but another point
  };
  assert.equal(partner["other point"].completeness, "COMPLETE");
  for (const [name, r] of Object.entries(partner)) {
    const x = combineCampaignOrders({ garage: good, other: r });
    assert.deepEqual([x.validPaidAmount, x.validOrderCount, x.completeness, x.validPaidAmountConfirmedSubtotal, x.confirmedValidOrderCount], [null, null, "UNVERIFIED", 144500, 2], name);
  }
  for (const [name, o] of [["member", order(O1, "cust02")], ["amount", order(O1, "cust01", { pay: 90000 })], ["state", order(O1, "cust01", { canceled: "T", status: "C40" })]]) {
    // A copy of O1 read differently in the other result (fed straight to combine: compute would already refuse a member mismatch).
    const copy = { ...shared, internal: { ...shared.internal, orders: [{ ...shared.internal.orders[0], memberId: o.order.member_id, paid: o.order,
      state: name === "state" ? "CANCELED" : "VALID" }] } };
    const x = combineCampaignOrders({ garage: good, other: copy });
    assert.deepEqual([x.conflictingOrderCount, x.validPaidAmount, x.validPaidAmountConfirmedSubtotal], [1, null, 50000], name);
  }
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
  const r = await collectCouponPerformance(up, { couponNo: COUPON, audience: audience(), window: WINDOW, now: () => Date.parse(READ) });
  assert.equal(r.readCompleteness, "PARTIAL");
  assert.deepEqual([r.payload.usedCouponCount, r.payload.unlinkedUsedCouponCount, r.payload.couponOrderPaidAmount, r.payload.couponOrderPaidAmountConfirmedSubtotal], [3, 1, null, 94500]);
  assert.ok(calls.every(p => p.startsWith("/api/coupon-director/")));
});

test("snapshots: only at the result's own point; BASELINE, other points and late overwrites refused; BASELINE and member status untouched", t => {
  const dir = mkdtempSync(join(tmpdir(), "promo-perf-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = initAnalyticsStore(join(dir, "a.sqlite"));
  t.after(() => db.close());
  const id = "garage-receipt-final";
  registerCampaign(db, { campaignId: id, campaignName: "G", campaignType: "CRM_CONVERSION", objective: "o", primaryKpi: "k",
    coupons: [{ couponNo: COUPON }], campaignStartAt: ISSUED, campaignEndAt: EXPIRES });
  const ins = db.prepare("INSERT INTO audience VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, 's', NULL, 't', 'b')");
  for (const a of audience()) ins.run(COUPON, a.issueNo, id, a.memberId, a.issuedAt, a.expiresAt, a.classification, a.classification === "TEST" ? 1 : 0);
  const base = { campaignId: id, point: "BASELINE", calcVersion: "baseline-v1", asOf: "2026-12-11T06:25:23Z", source: "s", readCompleteness: "COMPLETE", completeness: "COMPLETE" };
  saveSnapshot(db, { ...base, payload: { buyers: 1, nonBuyers: 9, paidOrders: 2, paidAmount: 327000 } });
  saveBaselineMembers(db, { campaignId: id, calcVersion: "baseline-v1", period: { since: "2026-09-12", until: "2026-12-10" },
    members: CUSTOMERS.map((m, i) => ({ memberId: m, buyer: i === 0, paidOrders: i === 0 ? 2 : 0, partialClaimOrders: 0 })) });
  const tables = ["campaigns", "campaign_coupons", "audience", "audience_changes", "audience_imports", "baseline_members", "snapshots"];
  const dump = () => tables.map(tb => JSON.stringify(db.prepare(`SELECT * FROM ${tb} ORDER BY 1, 2`).all()));
  const before = dump();
  const D7 = "2026-12-18T06:25:23.000Z", D14 = "2026-12-25T06:25:23.000Z";
  const at = (asOf, collectedAt, o = order(O1, "cust01")) => oneOrder(o, coupons(mine(O1)), { asOf, collectedAt });
  // The 12-20 order belongs to D+14, not D+7: a D+14 result cannot be saved as D+7.
  const r14 = at(D14, "2026-12-25T06:40:00Z");
  assert.throws(() => savePerformanceSnapshot(db, { campaignId: id, point: "D+7", result: r14 }), /not the time of D\+7/);
  assert.throws(() => savePerformanceSnapshot(db, { campaignId: id, point: "BASELINE", result: r14 }), /never BASELINE/);
  assert.throws(() => savePerformanceSnapshot(db, { campaignId: id, point: "DAILY:2026-12-24", result: r14 }), /not on DAILY/);
  assert.throws(() => savePerformanceSnapshot(db, { campaignId: id, point: "D+14", result: { ...r14, asOf: D7 } }), /not the time of D\+14/);
  const r7 = at(D7, "2026-12-18T06:30:00Z");
  assert.equal(r7.payload.usedCouponCount, 0, "the 12-20 use is after D+7");
  assert.deepEqual(savePerformanceSnapshot(db, { campaignId: id, point: "D+7", result: r7 }), { saved: true, revision: 1 });
  assert.deepEqual(savePerformanceSnapshot(db, { campaignId: id, point: "D+7", result: r7 }), { saved: false, revision: 1 });
  assert.deepEqual(savePerformanceSnapshot(db, { campaignId: id, point: "D+14", result: r14 }), { saved: true, revision: 1 });
  assert.equal(JSON.stringify(snapshotHistory(db, id, "D+14", CALC_VERSION)[0].payload).match(/cust\d\d|tester|2026122\d-|60870067/), null);
  // A later cancel read within the grace is a new revision; the earlier one stays.
  const cancel = at(D14, "2026-12-25T06:50:00Z", order(O1, "cust01", { canceled: "T", status: "C40" }));
  assert.equal(savePerformanceSnapshot(db, { campaignId: id, point: "D+14", result: cancel }).revision, 2);
  assert.deepEqual(snapshotHistory(db, id, "D+14", CALC_VERSION).map(s => s.payload.couponOrderPaidAmount), [94500, 0]);
  // A late read never replaces an existing point.
  assert.throws(() => savePerformanceSnapshot(db, { campaignId: id, point: "D+7", result: at(D7, "2027-01-10T00:00:00Z") }), /LATE read/);
  assert.deepEqual(dump().slice(0, 6), before.slice(0, 6));
  assert.deepEqual(snapshotHistory(db, id, "BASELINE", "baseline-v1").map(s => [s.revision, s.payload.paidAmount]), [[1, 327000]]);
  assert.deepEqual(baselineMemberCounts(db, id, "baseline-v1", "initial"), { BUYER: 1, NON_BUYER: 9, UNVERIFIED: 0 });
  assert.throws(() => saveSnapshot(db, { ...base, calcVersion: CALC_VERSION, payload: performancePayload(r7) }), /outside BASELINE_FIELDS/);
  assert.throws(() => saveSnapshot(db, { ...base, point: "D+30", calcVersion: CALC_VERSION, payload: { ...performancePayload(r7), memberId: "cust01" } }), /member IDs/);
});
