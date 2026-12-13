// PROMOTION ANALYTICS STEP 4: purchase conversion, coupon / non-coupon purchase types and repeat purchase.
// Synthetic customers and orders only: fixture results, not live measurements or GARAGE SALE performance.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CALC_VERSION, collectCrmConversion, computeCrmConversion, crmPayload, initialBaselineStatus } from "../scripts/promotion-crm-performance.mjs";
import { computeCouponPerformance } from "../scripts/promotion-performance.mjs";
import { ToolError } from "../scripts/mcp/upstream.mjs";
import { baselineMemberCounts, initAnalyticsStore, registerCampaign, saveBaselineMembers, saveSnapshot, snapshotHistory } from "../scripts/promotion-analytics.mjs";

const COUPON = "6086973523300001311";
const TEST_ISSUE = "6086973556601830181";
const ISSUED = "2026-12-11T15:25:23+09:00", EXPIRES = "2027-03-11T15:25:23+09:00";
const WINDOW = { startAt: ISSUED, endAt: EXPIRES };
const READ = "2026-12-25T00:00:00Z";
const CUSTOMERS = Array.from({ length: 10 }, (_, i) => `cust${String(i + 1).padStart(2, "0")}`);
const issueNo = i => String(6087006700000001000n + BigInt(i));
const audience = () => [
  ...CUSTOMERS.map((m, i) => ({ couponNo: COUPON, issueNo: issueNo(i), memberId: m, classification: "CUSTOMER", issuedAt: ISSUED, expiresAt: EXPIRES })),
  { couponNo: COUPON, issueNo: TEST_ISSUE, memberId: "tester", classification: "TEST", issuedAt: ISSUED, expiresAt: EXPIRES }
];
const baseline = () => new Map(CUSTOMERS.map((m, i) => [m, i === 0 ? "BUYER" : "NON_BUYER"]));
const O = n => `202612${String(12 + n).padStart(2, "0")}-000000${n}`;
const order = (id, member, { pay = 94500, couponTotal = 0, canceled = "F", paid = "T", status = "N40", at = "2026-12-20T10:00:00+09:00", items } = {}) => ({
  order_id: id, member_id: member, paid, canceled, order_date: at,
  initial_order_amount: { payment_amount: String(pay), coupon_discount_price: String(couponTotal) },
  actual_order_amount: { payment_amount: String(pay), coupon_discount_price: String(couponTotal) },
  items: items ?? [{ order_item_code: `${id}-01`, order_status: status, payment_amount: String(pay) }]
});
const couponRow = id => ({ order_id: id, order_item_code: `${id}-01`, coupon_no: COUPON, coupon_value_final: "10500" });
const ledgerRows = () => [
  { coupon_no: COUPON, issue_no: TEST_ISSUE, member_id: "tester", used_coupon: "F" },
  ...CUSTOMERS.map((m, i) => ({ coupon_no: COUPON, issue_no: issueNo(i), member_id: m, used_coupon: "F" }))
];

// World: orders per member (full order objects; the member list uses them as rows, the detail map as details) and
// coupon uses { memberIndex: orderId }.
function world({ orders = {}, uses = {}, aud = audience(), asOf = READ, collectedAt = READ, details, memberOrders, couponResults, base = baseline(), coupon = {}, rowsFor } = {}) {
  const rows = ledgerRows();
  for (const [i, id] of Object.entries(uses)) Object.assign(rows[Number(i) + 1], { used_coupon: "T", used_date: orders[CUSTOMERS[i]].find(o => o.order_id === id).order_date, related_order_id: id });
  const all = Object.values(orders).flat();
  const byId = new Map(all.map(o => [o.order_id, { status: "OK", order: o }]));
  const used = new Set(Object.values(uses));
  const couponRows = rowsFor ?? new Map(all.map(o => [o.order_id, { status: "OK", rows: used.has(o.order_id) ? [couponRow(o.order_id)] : [] }]));
  const step3 = couponResults ?? [computeCouponPerformance({ couponNo: COUPON, audience: aud, ledger: { complete: true, issuedCount: rows.length, rows, ...coupon },
    orders: byId, orderCoupons: couponRows, window: WINDOW, asOf, collectedAt })];
  const lists = memberOrders ?? new Map(CUSTOMERS.map(m => [m, { complete: true, since: "2026-12-11", until: "2027-06-30", orders: orders[m] ?? [] }]));
  return computeCrmConversion({ campaignId: "garage-receipt-final", audience: aud, baselineStatus: base, memberOrders: lists, orderDetails: details ?? byId, orderCoupons: couponRows,
    couponResults: step3, window: WINDOW, asOf, collectedAt });
}
// Synthetic conversion: cust01 (BUYER) coupon order + another order (MIXED, repeat), cust02 coupon only, cust03 no coupon.
const C = { pay: 94500, couponTotal: 10500 };
const scenario = () => ({
  orders: {
    cust01: [order(O(1), "cust01", { ...C, at: "2026-12-13T10:00:00+09:00" }), order(O(2), "cust01", { pay: 50000, at: "2026-12-16T11:00:00+09:00" })],
    cust02: [order(O(3), "cust02", { ...C, at: "2026-12-15T10:00:00+09:00" })],
    cust03: [order(O(4), "cust03", { pay: 120000, at: "2026-12-18T10:00:00+09:00" })]
  },
  uses: { 0: O(1), 1: O(3) }
});

test("no purchase (garage shape: 10 customers, 1 test): conversion 0 over a complete read, every customer NO_PURCHASE", () => {
  const r = world();
  const p = r.payload;
  assert.deepEqual([r.readCompleteness, r.completeness], ["COMPLETE", "COMPLETE"]);
  assert.deepEqual([p.eligibleCustomerCount, p.observedCustomerCount, p.unverifiedCustomerCount, p.purchasingCustomerCount, p.purchaseConversionRate, p.validOrderCount],
    [10, 10, 0, 0, 0, 0]);
  assert.deepEqual([p.noPurchaseCustomerCount, p.couponPurchasingCustomerCount, p.campaignAudiencePaidAmount, p.repeatPurchaseRate, p.averageOrderValue], [10, 0, 0, null, null]);
  assert.deepEqual([p.byBaseline.BUYER.customers, p.byBaseline.NON_BUYER.customers, p.byBaseline.NON_BUYER.conversionRate, p.byBaseline.UNVERIFIED.conversionRate], [1, 9, 0, null]);
});

test("synthetic conversion: 3 of 10 buy, BUYER 1/1, NON_BUYER 2/9, coupon 2, non-coupon 2, MIXED 1, repeat 1 of 3", () => {
  const r = world(scenario());
  const p = r.payload;
  assert.equal(r.completeness, "COMPLETE", r.unverified.join("; "));
  assert.deepEqual([p.purchasingCustomerCount, p.purchaseConversionRate, p.validOrderCount], [3, 0.3, 4]);
  assert.deepEqual([p.byBaseline.BUYER.conversionRate, p.byBaseline.NON_BUYER.conversionRate, p.byBaseline.NON_BUYER.purchasingCustomers], [1, 2 / 9, 2]);
  assert.deepEqual([p.couponOnlyCustomerCount, p.nonCouponOnlyCustomerCount, p.mixedCustomerCount, p.noPurchaseCustomerCount, p.attributionUnverifiedCustomerCount], [1, 1, 1, 7, 0]);
  assert.equal(p.couponOnlyCustomerCount + p.nonCouponOnlyCustomerCount + p.mixedCustomerCount + p.noPurchaseCustomerCount + p.attributionUnverifiedCustomerCount, 10);
  assert.deepEqual([p.couponPurchasingCustomerCount / 10, p.nonCouponPurchasingCustomerCount / 10, p.couponOrderCount, p.nonCouponOrderCount], [0.2, 0.2, 2, 2]);
  assert.deepEqual([p.firstCampaignPurchaseCustomerCount, p.repeatPurchasingCustomerCount, p.repeatPurchaseRate, p.repeatOrderCount, p.repeatPurchasingCustomerCountDistinctDay], [3, 1, 1 / 3, 1, 1]);
  assert.deepEqual([p.campaignAudiencePaidAmount, p.campaignCouponOrderPaidAmount, p.nonCampaignCouponOrderPaidAmount, p.firstPurchasePaidAmount, p.repeatPurchasePaidAmount],
    [359000, 189000, 170000, 309000, 50000]);
  assert.deepEqual([p.averageOrderValue, p.averageSpendPerPurchasingCustomer, p.causalLift, p.byBaseline.BUYER.repeatPurchasingCustomers], [359000 / 4, 359000 / 3, null, 1]);
  // First purchase days after exposure (12-11 15:25:23 KST): 1.8, 3.8, 6.8 days.
  assert.deepEqual([p.averageDaysToFirstPurchase, p.medianDaysToFirstPurchase, p.averageDaysToRepeatPurchase], [4.1, 3.8, 3]);
  // D+7 after each first purchase: cust01 (12-13) matured and repeated; cust02 (12-15) matured; cust03 (12-18 10:00 KST)
  // ends 12-25 10:00 KST, after the 12-25 09:00 KST point: still observing, not counted as no repeat.
  assert.deepEqual(p.repeatWithinDays[7], { maturedCustomers: 2, repeatedCustomers: 1, observingCustomers: 1, alreadyRepeatedObservingCustomers: 0, truncatedCustomers: 0, undecidedCustomers: 0, repeatRate: 1 / 2 });
  assert.deepEqual([p.repeatWithinDays[14].observingCustomers, p.repeatWithinDays[14].maturedCustomers, p.repeatWithinDays[14].repeatRate], [3, 0, null], "not yet observable: never counted as no repeat");
  assert.equal(JSON.stringify(crmPayload(r)).match(/cust\d\d|tester|202612\d\d-|60870067/), null);
  // Reconciliation: coupon 189,000 + non-coupon 170,000 = first 309,000 + repeat 50,000 = 359,000.
  assert.deepEqual([p.amountBreakdownStatus, p.unverifiedAttributionPaidAmount, p.paymentTimeBasis], ["COMPLETE", 0, "CURRENT_PAID_STATE"]);
  assert.equal(p.campaignCouponOrderPaidAmount + p.nonCampaignCouponOrderPaidAmount, p.campaignAudiencePaidAmount);
  assert.equal(p.firstPurchasePaidAmount + p.repeatPurchasePaidAmount, p.campaignAudiencePaidAmount);
});

test("duplicates: the same order twice, split delivery items, two coupons of one customer count once", () => {
  const s = scenario();
  s.orders.cust03.push({ ...s.orders.cust03[0] });
  s.orders.cust02[0] = order(O(3), "cust02", { ...C, at: "2026-12-15T10:00:00+09:00", items: [{ order_item_code: `${O(3)}-01`, order_status: "N40" }, { order_item_code: `${O(3)}-02`, order_status: "N30" }] });
  const r = world(s);
  assert.deepEqual([r.completeness, r.payload.validOrderCount, r.payload.purchasingCustomerCount, r.payload.repeatPurchasingCustomerCount], ["COMPLETE", 4, 3, 1]);
  const aud = audience();
  aud.push({ ...aud[0], couponNo: "6087000000000009999", issueNo: "6087000000000000001" });
  const two = world({ aud });
  assert.deepEqual([two.payload.eligibleCustomerCount, two.completeness], [10, "PARTIAL"], "second coupon without a coupon result: attribution unverified");
  const conflict = scenario();
  const details = new Map(Object.values(conflict.orders).flat().map(o => [o.order_id, { status: "OK", order: o }]));
  conflict.orders.cust03.push({ ...conflict.orders.cust03[0], paid: "F" });
  assert.equal(world({ ...conflict, details }).completeness, "INCONSISTENT", "the same order listed twice with different values");
});

test("baseline groups use the stored first classification; missing or UNVERIFIED baseline is its own group; empty audience", () => {
  const base = baseline();
  base.set("cust02", "UNVERIFIED");
  base.delete("cust03");
  const p = world({ ...scenario(), base }).payload;
  assert.deepEqual([p.byBaseline.UNVERIFIED.customers, p.byBaseline.UNVERIFIED.purchasingCustomers, p.byBaseline.NON_BUYER.customers, p.byBaseline.NON_BUYER.conversionRate], [2, 2, 7, 0]);
  const empty = computeCrmConversion({ audience: [], window: WINDOW, asOf: READ, collectedAt: READ });
  assert.deepEqual([empty.payload.eligibleCustomerCount, empty.payload.purchaseConversionRate, empty.payload.byBaseline.BUYER.conversionRate], [0, null, null]);
});

test("order states: cancel, unpaid, partial claim, exchange or return, unknown state, missing detail, bad amount", () => {
  const one = (o, extra = {}) => world({ orders: { cust04: [o] }, ...extra });
  const canceled = one(order(O(5), "cust04", { canceled: "T", status: "C40" }));
  assert.deepEqual([canceled.payload.purchasingCustomerCount, canceled.completeness], [0, "COMPLETE"]);
  assert.equal(one(order(O(5), "cust04", { paid: "F" })).payload.purchasingCustomerCount, 0);
  const partial = one(order(O(5), "cust04", { canceled: "M", items: [{ order_item_code: "a", order_status: "N40" }, { order_item_code: "b", order_status: "C40" }] }));
  assert.deepEqual([partial.payload.purchasingCustomerCount, partial.payload.campaignAudiencePaidAmount, partial.payload.paidAmountConfirmedSubtotal, partial.payload.financialStatus, partial.completeness],
    [1, null, 0, "UNVERIFIED", "UNVERIFIED"], "purchase confirmed, net amount unverified");
  const returned = one(order(O(5), "cust04", { status: "R40" }));
  assert.deepEqual([returned.payload.purchasingCustomerCount, returned.payload.confirmedPurchasingCustomerCount, returned.payload.unverifiedCustomerCount], [null, 0, 1]);
  const exchange = one(order(O(5), "cust04", { items: [{ order_item_code: "a", order_status: "N40" }, { order_item_code: "b", order_status: "E40" }] }));
  assert.deepEqual([exchange.payload.purchasingCustomerCount, exchange.payload.campaignAudiencePaidAmount], [1, null]);
  assert.equal(one(order(O(5), "cust04", { canceled: "X" })).payload.purchasingCustomerCount, null);
  const o = order(O(5), "cust04");
  const unread = one(o, { details: new Map([[O(5), { status: "FAILED" }]]) });
  assert.deepEqual([unread.readCompleteness, unread.payload.purchasingCustomerCount, unread.payload.purchaseConversionRate], ["PARTIAL", null, null]);
  assert.equal(one(o, { details: new Map([[O(5), { status: "NOT_FOUND" }]]) }).completeness, "INCONSISTENT");
  for (const v of ["", " ", ",", "-1", "abc"]) {
    const bad = order(O(5), "cust04");
    bad.actual_order_amount.payment_amount = v;
    const r = one(bad, { details: new Map([[O(5), { status: "OK", order: { ...bad } }]]) });
    assert.deepEqual([r.payload.purchasingCustomerCount, r.payload.campaignAudiencePaidAmount], [1, null], `amount ${v}`);
  }
});

test("read problems: failed member read, short coverage, foreign row, same order under two members, list and detail differ", () => {
  const s = scenario();
  const lists = new Map(CUSTOMERS.map(m => [m, { complete: true, since: "2026-12-11", until: "2027-06-30", orders: s.orders[m] ?? [] }]));
  const failed = new Map(lists); failed.set("cust05", { complete: false, since: "2026-12-11", until: "2027-06-30", orders: [] });
  const r = world({ ...s, memberOrders: failed });
  assert.deepEqual([r.readCompleteness, r.payload.purchasingCustomerCount, r.payload.confirmedPurchasingCustomerCount, r.payload.unverifiedCustomerCount, r.payload.purchaseConversionRate],
    ["PARTIAL", null, 3, 1, null], "never the rate over the read customers only");
  const short = new Map(lists); short.set("cust05", { complete: true, since: "2026-12-12", until: "2027-06-30", orders: [] });
  assert.equal(world({ ...s, memberOrders: short }).readCompleteness, "PARTIAL");
  const foreign = new Map(lists); foreign.set("cust05", { complete: true, since: "2026-12-11", until: "2027-06-30", orders: [order(O(6), "cust06")] });
  assert.equal(world({ ...s, memberOrders: foreign }).completeness, "INCONSISTENT");
  // A canceled order needs no detail read: only the owner check sees it listed under two members.
  const gone = order(O(7), "cust06", { canceled: "T", status: "C40" });
  const twice = new Map(lists);
  twice.set("cust06", { complete: true, since: "2026-12-11", until: "2027-06-30", orders: [gone] });
  twice.set("cust07", { complete: true, since: "2026-12-11", until: "2027-06-30", orders: [{ ...gone, member_id: "cust07" }] });
  assert.equal(world({ ...s, memberOrders: twice }).completeness, "INCONSISTENT");
  const details = new Map(Object.values(s.orders).flat().map(o => [o.order_id, { status: "OK", order: o }]));
  details.set(O(4), { status: "OK", order: { ...s.orders.cust03[0], actual_order_amount: { payment_amount: "1" } } });
  assert.equal(world({ ...s, details }).completeness, "INCONSISTENT");
  const none = world({ memberOrders: new Map() });
  assert.deepEqual([none.readCompleteness, none.payload.purchasingCustomerCount], ["UNAVAILABLE", null]);
});

test("coupon attribution: unresolved use, missing or failed coupon read, STEP 3 order missing or different", () => {
  const s = scenario();
  // cust03's coupon is marked used without an order: cust03's other order can no longer be called non-coupon.
  const rows = ledgerRows();
  Object.assign(rows[1], { used_coupon: "T", used_date: s.orders.cust01[0].order_date, related_order_id: O(1) });
  Object.assign(rows[2], { used_coupon: "T", used_date: s.orders.cust02[0].order_date, related_order_id: O(3) });
  Object.assign(rows[3], { used_coupon: "T", used_date: "2026-12-18T09:00:00+09:00", related_order_id: null });
  const byId = new Map(Object.values(s.orders).flat().map(o => [o.order_id, { status: "OK", order: o }]));
  const coupons = new Map([O(1), O(3)].map(id => [id, { status: "OK", rows: [{ order_id: id, order_item_code: `${id}-01`, coupon_no: COUPON, coupon_value_final: "10500" }] }]));
  const step3 = computeCouponPerformance({ couponNo: COUPON, audience: audience(), ledger: { complete: true, issuedCount: rows.length, rows }, orders: byId, orderCoupons: coupons, window: WINDOW, asOf: READ, collectedAt: READ });
  const r = world({ ...s, couponResults: [step3] });
  assert.deepEqual([r.payload.purchasingCustomerCount, r.payload.attributionUnverifiedCustomerCount, r.payload.nonCouponPurchasingCustomerCount, r.payload.couponAttributionUnverifiedOrderCount, r.payload.nonCampaignCouponOrderPaidAmount, r.payload.unverifiedAttributionPaidAmount],
    [3, 1, null, 1, null, 120000], "purchase confirmed, coupon class not");
  const missing = world({ ...s, couponResults: [] });
  assert.deepEqual([missing.payload.purchasingCustomerCount, missing.payload.attributionUnverifiedCustomerCount, missing.payload.mixedCustomerCount, missing.readCompleteness], [3, 3, 0, "PARTIAL"]);
  const failedLedger = world({ ...s, coupon: { complete: false } });
  assert.equal(failedLedger.payload.attributionUnverifiedCustomerCount, 3);
  // STEP 3 linked O(1) but the member list lacks it.
  const lists = new Map(CUSTOMERS.map(m => [m, { complete: true, since: "2026-12-11", until: "2027-06-30", orders: m === "cust01" ? [s.orders.cust01[1]] : s.orders[m] ?? [] }]));
  assert.equal(world({ ...s, memberOrders: lists }).completeness, "INCONSISTENT");
  // An incomplete member list that lacks the STEP 3 order proves nothing: PARTIAL, not INCONSISTENT.
  const shortList = new Map(lists); shortList.set("cust01", { ...lists.get("cust01"), complete: false });
  const short = world({ ...s, memberOrders: shortList });
  assert.deepEqual([short.completeness, short.payload.purchaseStatus], ["PARTIAL", "COMPLETE"], "cust01 is a confirmed buyer from the rows read; no false conflict");
  // STEP 3 read the order with another amount than the member list.
  const differ = world({ ...s, details: new Map([...byId, [O(1), { status: "OK", order: { ...s.orders.cust01[0], paid: "F" } }]]) });
  assert.equal(differ.completeness, "INCONSISTENT");
  assert.throws(() => computeCrmConversion({ audience: audience(), couponResults: [step3, step3], window: WINDOW, asOf: READ, collectedAt: READ }), /two coupon results/);
  assert.throws(() => computeCrmConversion({ audience: audience(), couponResults: [{ ...step3, asOf: "2026-12-24T00:00:00.000Z" }], window: WINDOW, asOf: READ, collectedAt: READ }), /another point/);
});

test("repeat: same-day separate order, canceled first order, canceled repeat, open window and undecided order", () => {
  const sameDay = world({ orders: { cust04: [order(O(5), "cust04", { at: "2026-12-14T10:00:00+09:00" }), order(O(6), "cust04", { at: "2026-12-14T18:00:00+09:00" })] } }).payload;
  assert.deepEqual([sameDay.repeatPurchasingCustomerCount, sameDay.repeatPurchasingCustomerCountDistinctDay], [1, 0]);
  const canceledFirst = world({ orders: { cust04: [order(O(5), "cust04", { canceled: "T", status: "C40", at: "2026-12-14T10:00:00+09:00" }), order(O(6), "cust04", { at: "2026-12-16T10:00:00+09:00" })] } }).payload;
  assert.deepEqual([canceledFirst.firstCampaignPurchaseCustomerCount, canceledFirst.repeatPurchasingCustomerCount, canceledFirst.firstPurchasePaidAmount], [1, 0, 94500]);
  const canceledRepeat = world({ orders: { cust04: [order(O(5), "cust04", { at: "2026-12-14T10:00:00+09:00" }), order(O(6), "cust04", { canceled: "T", status: "C40", at: "2026-12-16T10:00:00+09:00" })] } }).payload;
  assert.deepEqual([canceledRepeat.repeatPurchasingCustomerCount, canceledRepeat.repeatWithinDays[7].repeatRate], [0, 0]);
  // Undecided order before the only confirmed purchase: the first purchase is not known.
  const before = world({ orders: { cust04: [order(O(5), "cust04", { status: "R40", at: "2026-12-14T10:00:00+09:00" }), order(O(6), "cust04", { at: "2026-12-16T10:00:00+09:00" })] } }).payload;
  assert.deepEqual([before.confirmedPurchasingCustomerCount, before.firstCampaignPurchaseCustomerCount, before.repeatPurchaseRate], [1, null, null]);
  // Undecided order inside the 7-day window after the first purchase.
  const after = world({ orders: { cust04: [order(O(5), "cust04", { at: "2026-12-14T10:00:00+09:00" }), order(O(6), "cust04", { status: "R40", at: "2026-12-16T10:00:00+09:00" })] } }).payload;
  assert.deepEqual([after.repeatWithinDays[7].undecidedCustomers, after.repeatWithinDays[7].repeatRate, after.repeatPurchasingCustomerCount], [1, null, null]);
  // Exactly 7 days after the first purchase is inside the window; one millisecond later is not.
  const edge = at => world({ orders: { cust04: [order(O(5), "cust04", { at: "2026-12-14T10:00:00+09:00" }), order(O(6), "cust04", { at })] } }).payload.repeatWithinDays[7].repeatedCustomers;
  assert.deepEqual([edge("2026-12-21T10:00:00.000+09:00"), edge("2026-12-21T10:00:00.001+09:00")], [1, 0]);
});

test("time: issue-day orders before the issue, orders after the point, per-customer exposure, later issues, future point, follow-up limit, late reads", () => {
  const before = world({ orders: { cust04: [order(O(5), "cust04", { at: "2026-12-11T15:25:22+09:00" })] } }).payload;
  assert.deepEqual([before.purchasingCustomerCount, before.validOrderCount], [0, 0], "issue day, one second before the issue");
  const kstEdge = world({ orders: { cust04: [order(O(5), "cust04", { at: "2026-12-25T08:59:59+09:00" })] } }).payload;
  assert.equal(kstEdge.purchasingCustomerCount, 1, "12-25 08:59:59 KST is before the 12-25 00:00Z point");
  const afterPoint = world({ orders: { cust04: [order(O(5), "cust04", { at: "2026-12-25T09:00:01+09:00" })] } }).payload;
  assert.equal(afterPoint.purchasingCustomerCount, 0);
  const aud = audience();
  aud[3].issuedAt = "2026-12-20T00:00:00+09:00"; // cust04 issued later: its 12-15 order is before its own exposure
  aud[4].issuedAt = "2026-12-26T00:00:00+09:00"; // cust05 issued after the point: not in this point's denominator
  const later = world({ aud, orders: { cust04: [order(O(5), "cust04", { at: "2026-12-15T10:00:00+09:00" })] } });
  assert.deepEqual([later.payload.eligibleCustomerCount, later.payload.purchasingCustomerCount], [9, 0]);
  const noTime = audience(); noTime[3].issuedAt = null;
  assert.deepEqual([world({ aud: noTime }).payload.unverifiedCustomerCount, world({ aud: noTime }).payload.purchaseConversionRate], [1, null]);
  assert.throws(() => computeCrmConversion({ audience: [], window: WINDOW, asOf: "2026-12-26T00:00:00Z", collectedAt: READ }), /future point/);
  assert.throws(() => computeCrmConversion({ audience: [], window: { startAt: EXPIRES, endAt: ISSUED }, asOf: READ, collectedAt: READ }), /startAt <= endAt/);
  assert.throws(() => computeCrmConversion({ audience: [], window: WINDOW, asOf: "2027-06-10T00:00:00Z", collectedAt: "2027-06-10T00:00:00Z" }), /follow-up/);
  const follow = computeCrmConversion({ audience: [], window: WINDOW, asOf: "2027-04-01T00:00:00Z", collectedAt: "2027-04-01T00:00:00Z" });
  assert.equal(follow.payload.phase, "FOLLOW_UP");
  const late = world({ asOf: "2026-12-24T00:00:00Z", collectedAt: "2026-12-30T00:00:00Z" });
  assert.deepEqual([late.readTiming, late.completeness], ["LATE", "UNVERIFIED"]);
  assert.equal(world({ asOf: "2026-12-24T23:30:00Z" }).readTiming, "WITHIN_GRACE");
});

test("collector: member orders from the exposure day, details once (shared with STEP 3), gateway GETs only", async () => {
  const s = scenario();
  const all = Object.values(s.orders).flat();
  const rows = ledgerRows();
  Object.assign(rows[1], { used_coupon: "T", used_date: s.orders.cust01[0].order_date, related_order_id: O(1) });
  const calls = [];
  const up = {
    async getCouponJson(path, params) {
      calls.push(`${path} ${params.order_id ?? params.offset ?? ""}`);
      if (path === "/api/coupon-director/coupons") return { ok: true, coupons: [{ coupon_no: COUPON, issued_count: "11" }] };
      if (path.endsWith("/issues")) return { ok: true, issues: params.offset ? [] : rows };
      if (path === "/api/coupon-director/orders/coupons") return { ok: true, coupons: params.order_id === O(1) ? [couponRow(O(1))] : [] };
      const o = all.find(x => path.endsWith(x.order_id));
      if (o) return { ok: true, order: o };
      throw new Error(`unexpected ${path}`);
    },
    async getMemberJson(path, params) {
      calls.push(`${path} ${params.member_id} ${params.start_date} ${params.end_date}`);
      return { ok: true, orders: (s.orders[params.member_id] ?? []).map(({ items, ...o }) => o) };
    }
  };
  const r = await collectCrmConversion(up, { campaignId: "c", audience: audience(), baselineStatus: baseline(), window: WINDOW, asOf: READ, now: () => Date.parse(READ) });
  assert.deepEqual([r.payload.purchasingCustomerCount, r.payload.mixedCustomerCount, r.payload.couponOnlyCustomerCount], [3, 1, 0]);
  assert.ok(calls.every(c => c.startsWith("/api/coupon-director/") || c.startsWith("/api/member-director/orders ")));
  assert.equal(calls.filter(c => c.startsWith(`/api/coupon-director/orders/${O(1)}`)).length, 1, "STEP 3 detail reused");
  assert.equal(calls.filter(c => c.startsWith("/api/member-director/")).length, 10);
  assert.ok(calls.filter(c => c.startsWith("/api/member-director/")).every(c => c.endsWith("2026-12-11 2026-12-25")));
  assert.equal(calls.filter(c => c.includes("tester")).length, 0, "TEST issues are never read");
});

test("store protection: the initial classification is read, nothing written; payload is aggregate-only", t => {
  const dir = mkdtempSync(join(tmpdir(), "promo-crm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = initAnalyticsStore(join(dir, "a.sqlite"));
  t.after(() => db.close());
  const id = "garage-receipt-final";
  registerCampaign(db, { campaignId: id, campaignName: "G", campaignType: "CRM_CONVERSION", objective: "o", primaryKpi: "k", coupons: [{ couponNo: COUPON }], campaignStartAt: ISSUED, campaignEndAt: EXPIRES });
  saveSnapshot(db, { campaignId: id, point: "BASELINE", calcVersion: "baseline-v1", asOf: "2026-12-11T06:25:23Z", source: "s", readCompleteness: "COMPLETE", completeness: "COMPLETE",
    payload: { buyers: 1, nonBuyers: 9, paidOrders: 2, paidAmount: 327000 } });
  const period = { since: "2026-09-12", until: "2026-12-10" };
  saveBaselineMembers(db, { campaignId: id, calcVersion: "baseline-v1", period, members: CUSTOMERS.map((m, i) => ({ memberId: m, buyer: i === 0, paidOrders: i === 0 ? 2 : 0, partialClaimOrders: 0 })) });
  // A later revision (cust02 now BUYER) must not change the initial classification used here.
  saveBaselineMembers(db, { campaignId: id, calcVersion: "baseline-v1", period, members: [{ memberId: "cust02", buyer: true, paidOrders: 1, partialClaimOrders: 0 }] });
  const tables = ["campaigns", "campaign_coupons", "audience", "audience_changes", "audience_imports", "baseline_members", "snapshots"];
  const dump = () => tables.map(tb => JSON.stringify(db.prepare(`SELECT * FROM ${tb} ORDER BY 1, 2`).all()));
  const before = dump();
  const status = initialBaselineStatus(db, id);
  assert.deepEqual([status.get("cust01"), status.get("cust02"), [...status.values()].filter(v => v === "NON_BUYER").length], ["BUYER", "NON_BUYER", 9]);
  const r = world({ ...scenario(), base: status });
  assert.deepEqual([r.payload.byBaseline.BUYER.customers, r.payload.byBaseline.NON_BUYER.customers], [1, 9]);
  assert.deepEqual(dump(), before);
  assert.deepEqual(baselineMemberCounts(db, id, "baseline-v1", "initial"), { BUYER: 1, NON_BUYER: 9, UNVERIFIED: 0 });
  assert.deepEqual(snapshotHistory(db, id, "BASELINE", "baseline-v1").map(x => [x.revision, x.payload.paidAmount]), [[1, 327000]]);
  assert.equal(snapshotHistory(db, id, "D+14", CALC_VERSION).length, 0);
  assert.equal(JSON.stringify(crmPayload(r)).match(/cust\d\d|tester|202612\d\d-|60870067/), null);
});

// ---- STEP 4-E review -------------------------------------------------------------------------------------------

test("initial classification: first revision of this campaign and calc version only; missing or odd status is UNVERIFIED", t => {
  const dir = mkdtempSync(join(tmpdir(), "promo-crm-b-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = initAnalyticsStore(join(dir, "a.sqlite"));
  t.after(() => db.close());
  const period = { since: "2026-09-12", until: "2026-12-10" };
  for (const id of ["garage-receipt-final", "other-campaign"]) registerCampaign(db, { campaignId: id, campaignName: id, campaignType: "CRM_CONVERSION", objective: "o", primaryKpi: "k", coupons: [{ couponNo: COUPON }], campaignStartAt: ISSUED, campaignEndAt: EXPIRES });
  saveBaselineMembers(db, { campaignId: "garage-receipt-final", calcVersion: "baseline-v1", period, members: CUSTOMERS.slice(0, 9).map((m, i) => ({ memberId: m, buyer: i === 0, paidOrders: i === 0 ? 1 : 0, partialClaimOrders: 0 })) });
  saveBaselineMembers(db, { campaignId: "garage-receipt-final", calcVersion: "baseline-v1", period, members: [{ memberId: "cust02", buyer: true, paidOrders: 1, partialClaimOrders: 0 }] }); // later revision
  saveBaselineMembers(db, { campaignId: "other-campaign", calcVersion: "baseline-v1", period, members: [{ memberId: "cust10", buyer: true, paidOrders: 1, partialClaimOrders: 0 }] });
  saveBaselineMembers(db, { campaignId: "garage-receipt-final", calcVersion: "baseline-v2", period, members: [{ memberId: "cust10", buyer: true, paidOrders: 1, partialClaimOrders: 0 }, { memberId: "cust03", buyer: true, paidOrders: 1, partialClaimOrders: 0 }] });
  const status = initialBaselineStatus(db, "garage-receipt-final");
  assert.deepEqual([status.get("cust02"), status.get("cust03"), status.has("cust10"), status.size], ["NON_BUYER", "NON_BUYER", false, 9]);
  status.set("cust09", "SOMETHING");
  // cust10 has no classification for this campaign and version; cust09 an odd value: both UNVERIFIED, never NON_BUYER.
  const p = world({ base: status }).payload;
  assert.deepEqual([p.byBaseline.BUYER.customers, p.byBaseline.NON_BUYER.customers, p.byBaseline.UNVERIFIED.customers, p.byBaseline.UNVERIFIED.conversionRate], [1, 7, 2, 0]);
  // Two coupons of one member, TEST and EXCLUDED rows: one customer, test rows ignored.
  const aud = audience();
  aud.push({ ...aud[0], issueNo: "6087006700000009999", issuedAt: "2026-12-12T10:00:00+09:00" }, { ...aud[1], memberId: "ex01", issueNo: "6087006700000009998", classification: "EXCLUDED" });
  assert.equal(world({ aud }).payload.eligibleCustomerCount, 10);
});

test("member order reads: first page, middle page or second window failing, missing array, foreign rows: never a complete history", async () => {
  const orders = [order(O(5), "cust04", { at: "2026-12-14T10:00:00+09:00" })];
  const run = async (memberJson, asOf = READ) => {
    const up = {
      async getCouponJson(path, params) {
        if (path === "/api/coupon-director/coupons") return { ok: true, coupons: [{ coupon_no: COUPON, issued_count: "11" }] };
        if (path.endsWith("/issues")) return { ok: true, issues: params.offset ? [] : ledgerRows() };
        if (path === "/api/coupon-director/orders/coupons") return { ok: true, coupons: [] };
        const o = orders.find(x => path.endsWith(x.order_id));
        if (o) return { ok: true, order: o };
        throw new Error(`unexpected ${path}`);
      },
      getMemberJson: memberJson
    };
    return collectCrmConversion(up, { audience: audience(), baselineStatus: baseline(), window: WINDOW, asOf, now: () => Date.parse(asOf) });
  };
  const fail = () => { throw new ToolError("UPSTREAM_UNAVAILABLE", "x"); };
  const page = (member, rows) => ({ ok: true, orders: rows.filter(o => o.member_id === member) });
  const first = await run(async () => fail());
  assert.deepEqual([first.readCompleteness, first.payload.observedCustomerCount, first.payload.purchaseConversionRate], ["PARTIAL", 0, null], "first page failing is not 0 orders");
  const full = Array.from({ length: 100 }, (_, i) => ({ ...order(`20261214-${String(1000000 + i)}`, "cust04", { paid: "F" }) }));
  const middle = await run(async (path, q) => q.member_id === "cust04" ? (q.offset === 0 ? { ok: true, orders: full } : fail()) : page(q.member_id, []));
  assert.deepEqual([middle.readCompleteness, middle.payload.unverifiedCustomerCount], ["PARTIAL", 1], "middle page failing");
  // asOf 2027-03-20: two 89-day windows; the second fails after the first returned a purchase.
  const late = "2027-03-20T00:00:00Z";
  const second = await run(async (path, q) => q.member_id === "cust04" && q.start_date > "2026-12-11" ? fail() : page(q.member_id, orders), late);
  assert.deepEqual([second.payload.confirmedPurchasingCustomerCount, second.payload.purchasingCustomerCount, second.payload.firstCampaignPurchaseCustomerCount, second.readCompleteness],
    [1, 1, null, "PARTIAL"], "a purchase read before the failure is confirmed; the first purchase and repeat stay unknown");
  const noArray = await run(async (path, q) => q.member_id === "cust04" ? { ok: true } : page(q.member_id, []));
  assert.deepEqual([noArray.readCompleteness, noArray.payload.unverifiedCustomerCount], ["PARTIAL", 1], "missing orders array");
  const empty = await run(async (path, q) => page(q.member_id, []));
  assert.deepEqual([empty.readCompleteness, empty.payload.purchaseConversionRate], ["COMPLETE", 0], "an empty array is a real 0");
  const foreign = await run(async (path, q) => q.member_id === "cust04" ? { ok: true, orders: [order(O(6), "cust05")] } : page(q.member_id, []));
  assert.deepEqual([foreign.readCompleteness, foreign.payload.unverifiedCustomerCount], ["PARTIAL", 1], "member filter not applied");
});

test("order detail: bad items, unknown status, all items canceled or returned, partial cancel without a claim, paid after the point", () => {
  const one = o => world({ orders: { cust04: [o] } }).payload;
  assert.equal(one(order(O(5), "cust04", { items: [{ order_status: "N40" }] })).purchasingCustomerCount, null, "item without a code");
  assert.equal(one(order(O(5), "cust04", { items: [] })).purchasingCustomerCount, null, "no items");
  assert.equal(one(order(O(5), "cust04", { items: [{ order_item_code: "a", order_status: "N40" }, { order_item_code: "b", order_status: "X99" }] })).purchasingCustomerCount, null, "unknown code next to a normal item");
  assert.equal(one(order(O(5), "cust04", { status: "C40" })).purchasingCustomerCount, null, "every item canceled");
  assert.equal(one(order(O(5), "cust04", { status: "R40" })).purchasingCustomerCount, null, "every item returned");
  assert.equal(one(order(O(5), "cust04", { canceled: "M" })).purchasingCustomerCount, null, "canceled M but every item normal");
  const after = order(O(5), "cust04", { at: "2026-12-20T10:00:00+09:00" });
  after.payment_date = "2026-12-26T10:00:00+09:00";
  assert.deepEqual([one(after).purchasingCustomerCount, one(after).validOrderCount], [0, 0], "paid after the point: not a purchase at the point");
  const paidBefore = { ...order(O(5), "cust04"), payment_date: "2026-12-20T10:05:00+09:00" };
  assert.equal(one(paidBefore).paymentTimeBasis, "PAYMENT_DATE");
  assert.equal(one(order(O(5), "cust04")).paymentTimeBasis, "CURRENT_PAID_STATE");
  assert.equal(one(order(O(5), "cust04", { pay: 2 ** 53 })).campaignAudiencePaidAmount, null, "unsafe amount");
  const big = world({ orders: { cust04: [order(O(5), "cust04", { pay: 5e15, at: "2026-12-14T10:00:00+09:00" }), order(O(6), "cust04", { pay: 5e15 })] } }).payload;
  assert.deepEqual([big.purchasingCustomerCount, big.campaignAudiencePaidAmount], [1, null], "a sum beyond the safe integer range is null");
});

test("attribution needs ledger and order coupon rows to agree; purchase stays confirmed when attribution does not", () => {
  const s = scenario();
  const all = Object.values(s.orders).flat();
  const rows = (over = {}) => new Map(all.map(o => [o.order_id, over[o.order_id] ?? { status: "OK", rows: [O(1), O(3)].includes(o.order_id) ? [couponRow(o.order_id)] : [] }]));
  // Ledger links O(1) but its rows show no campaign coupon.
  const noRow = world({ ...s, rowsFor: rows({ [O(1)]: { status: "OK", rows: [] } }) });
  assert.deepEqual([noRow.payload.purchasingCustomerCount, noRow.payload.purchaseConversionRate, noRow.payload.attributionUnverifiedCustomerCount, noRow.payload.couponPurchasingCustomerCount, noRow.payload.attributionStatus],
    [3, 0.3, 1, null, "UNVERIFIED"], "conversion final, coupon split not");
  // Rows show the campaign coupon on O(4) but the ledger has no link (for example used and later restored).
  const restored = world({ ...s, rowsFor: rows({ [O(4)]: { status: "OK", rows: [couponRow(O(4))] } }) });
  assert.deepEqual([restored.payload.nonCouponOnlyCustomerCount, restored.payload.attributionUnverifiedCustomerCount], [0, 1], "current used_coupon F is not proof of non-use");
  const unread = world({ ...s, rowsFor: rows({ [O(4)]: { status: "FAILED" } }) });
  assert.deepEqual([unread.readCompleteness, unread.payload.purchasingCustomerCount, unread.payload.attributionUnverifiedCustomerCount], ["PARTIAL", 3, 1]);
  const full = world({ ...s, rowsFor: rows({ [O(4)]: { status: "OK", rows: Array.from({ length: 100 }, () => ({ order_id: O(4), coupon_no: "1" })) } }) });
  assert.equal(full.payload.attributionUnverifiedCustomerCount, 1, "a full page is not a complete read");
  assert.equal(world({ ...s, rowsFor: rows({ [O(4)]: { status: "OK", rows: [{ ...couponRow(O(2)), coupon_no: "1" }] } }) }).completeness, "INCONSISTENT", "rows naming another order");
  const other = world({ ...s, rowsFor: rows({ [O(4)]: { status: "OK", rows: [{ order_id: O(4), coupon_no: "1" }] } }) });
  assert.equal(other.payload.nonCouponOnlyCustomerCount, 1, "another coupon on the order: still NO_CAMPAIGN_COUPON_ORDER");
  // Exclusive types always add up; amounts partial: total known, class split not.
  for (const r of [noRow, restored, unread, other]) {
    const p = r.payload;
    assert.equal(p.couponOnlyCustomerCount + p.nonCouponOnlyCustomerCount + p.mixedCustomerCount + p.noPurchaseCustomerCount + p.attributionUnverifiedCustomerCount, 10);
  }
  assert.deepEqual([noRow.payload.campaignAudiencePaidAmount, noRow.payload.campaignCouponOrderPaidAmount, noRow.payload.unverifiedAttributionPaidAmount, noRow.payload.amountBreakdownStatus], [359000, null, 94500, "UNVERIFIED"]);
  // Two coupons on one order of one member: one coupon order, one customer.
  const aud = audience();
  aud.push({ ...aud[0], couponNo: "6087000000000009999", issueNo: "6087000000000000001" });
  const twoRows = new Map(all.map(o => [o.order_id, { status: "OK", rows: o.order_id === O(1) ? [couponRow(O(1)), { ...couponRow(O(1)), coupon_no: "6087000000000009999" }] : o.order_id === O(3) ? [couponRow(O(3))] : [] }]));
  const step3 = (couponNo, rows) => computeCouponPerformance({ couponNo, audience: aud, window: WINDOW, asOf: READ, collectedAt: READ,
    ledger: { complete: true, issuedCount: rows.length, rows }, orders: new Map(all.map(o => [o.order_id, { status: "OK", order: o }])), orderCoupons: twoRows });
  const first = ledgerRows();
  Object.assign(first[1], { used_coupon: "T", used_date: s.orders.cust01[0].order_date, related_order_id: O(1) });
  Object.assign(first[2], { used_coupon: "T", used_date: s.orders.cust02[0].order_date, related_order_id: O(3) });
  const secondRows = [{ coupon_no: "6087000000000009999", issue_no: "6087000000000000001", member_id: "cust01", used_coupon: "T", used_date: s.orders.cust01[0].order_date, related_order_id: O(1) }];
  const both = world({ ...s, aud, rowsFor: twoRows, couponResults: [step3(COUPON, first), step3("6087000000000009999", secondRows)] });
  assert.equal(both.completeness, "COMPLETE", both.unverified.join("; "));
  assert.deepEqual([both.payload.eligibleCustomerCount, both.payload.couponOrderCount, both.payload.mixedCustomerCount, both.payload.purchasingCustomerCount], [10, 2, 1, 3]);
});

test("repeat windows: already repeated while observing, truncated by the follow-up limit, same-time orders ordered by ID", () => {
  const p = world({ orders: { cust04: [order(O(5), "cust04", { at: "2026-12-20T10:00:00+09:00" }), order(O(6), "cust04", { at: "2026-12-22T10:00:00+09:00" })] } }).payload;
  assert.deepEqual([p.repeatWithinDays[7].observingCustomers, p.repeatWithinDays[7].alreadyRepeatedObservingCustomers, p.repeatWithinDays[7].repeatRate], [1, 1, null],
    "a repeat inside an open window is reported apart, not as a matured repeat");
  // First purchase on 2027-06-01: its 30-day window ends after EXPIRES + 90 days (2027-06-09): never observable.
  const at = "2027-06-01T10:00:00+09:00", point = "2027-06-05T00:00:00Z";
  const lists = new Map(CUSTOMERS.map(m => [m, { complete: true, since: "2026-12-11", until: "2027-06-30", orders: m === "cust04" ? [order(O(5), "cust04", { at })] : [] }]));
  const t = world({ orders: { cust04: [order(O(5), "cust04", { at })] }, memberOrders: lists, asOf: point, collectedAt: point }).payload;
  assert.deepEqual([t.repeatWithinDays[30].truncatedCustomers, t.repeatWithinDays[7].truncatedCustomers, t.phase], [1, 0, "FOLLOW_UP"]);
  const same = "2026-12-14T10:00:00+09:00";
  const tie = world({ orders: { cust04: [order(O(6), "cust04", { at: same, pay: 2000 }), order(O(5), "cust04", { at: same, pay: 1000 })] } }).payload;
  assert.deepEqual([tie.firstPurchasePaidAmount, tie.repeatPurchasePaidAmount, tie.repeatPurchasingCustomerCountDistinctDay], [1000, 2000, 0], "same time: lower order ID first");
});

// ---- STEP 4-E-A review ------------------------------------------------------------------------------------------

const lists = (orders, over = {}) => new Map(CUSTOMERS.map(m => [m, over[m] ?? { complete: true, since: "2026-12-11", until: "2027-06-30", orders: orders[m] ?? [] }]));
const exclusive = p => p.couponOnlyCustomerCount + p.nonCouponOnlyCustomerCount + p.mixedCustomerCount + p.noPurchaseCustomerCount + p.attributionUnverifiedCustomerCount;

test("BLOCKER 1: purchase decided for everyone, but a buyer's second window failed: conversion final, orders and money only as subtotals", () => {
  const orders = { cust04: [order(O(5), "cust04", { pay: 100000, at: "2026-12-14T10:00:00+09:00" })] };
  const r = world({ orders, memberOrders: lists(orders, { cust04: { complete: false, since: "2026-12-11", until: "2027-06-30", orders: orders.cust04 } }) });
  const p = r.payload;
  assert.deepEqual([p.purchaseStatus, p.purchaseConversionRate, p.purchasingCustomerCount, p.orderHistoryStatus], ["COMPLETE", 0.1, 1, "UNVERIFIED"]);
  assert.deepEqual([p.validOrderCount, p.campaignAudiencePaidAmount, p.campaignAudienceNetSales, p.averageOrderValue, p.averageSpendPerPurchasingCustomer], [null, null, null, null, null]);
  assert.deepEqual([p.confirmedValidOrderCount, p.paidAmountConfirmedSubtotal, p.financialStatus], [1, 100000, "UNVERIFIED"]);
  const g = p.byBaseline.NON_BUYER;
  assert.deepEqual([g.conversionRate, g.validOrders, g.paidAmount, g.confirmedValidOrders, g.paidAmountConfirmedSubtotal], [1 / 9, null, null, 1, 100000]);
  assert.deepEqual([p.firstCampaignPurchaseCustomerCount, p.repeatPurchaseRate, p.repeatOrderCount, p.firstPurchasePaidAmount, p.repeatStatus], [null, null, null, null, "UNVERIFIED"]);
  assert.deepEqual([p.attributionUnverifiedCustomerCount, exclusive(p)], [1, 10], "an incomplete history never makes NON_COUPON_ONLY");
});

// Fake gateway for the collector: counts every real upstream call; the coupon read can change between its two reads.
function gateway({ coupons = [{ coupon_no: COUPON, issued_count: "11", coupon_name: "G" }], ledger = ledgerRows(), orders = {}, couponRows = new Map() } = {}) {
  const calls = [];
  let couponReads = 0;
  const all = Object.values(orders).flat();
  return { calls, up: {
    async getCouponJson(path, params) {
      calls.push(path);
      if (path === "/api/coupon-director/coupons") return { ok: true, coupons: [coupons[Math.min(couponReads++, coupons.length - 1)]] };
      if (path.endsWith("/issues")) return { ok: true, issues: params.offset ? [] : ledger };
      if (path === "/api/coupon-director/orders/coupons") return { ok: true, coupons: couponRows.get(params.order_id) ?? [] };
      const o = all.find(x => path.endsWith(x.order_id));
      if (o) return { ok: true, order: o };
      throw new Error(`unexpected ${path}`);
    },
    async getMemberJson(path, q) { calls.push(path); return { ok: true, orders: (orders[q.member_id] ?? []).map(({ items, ...o }) => o) }; }
  } };
}
const collect = up => collectCrmConversion(up, { audience: audience(), baselineStatus: baseline(), window: WINDOW, asOf: READ, now: () => Date.parse(READ) });
const couponCalls = calls => calls.filter(c => c.startsWith("/api/coupon-director/coupons"));

test("BLOCKER 2: the coupon and ledger reads are never memoised, so collectLedger still sees a change between its reads", async () => {
  const a = gateway();
  const ok = await collect(a.up);
  assert.deepEqual(couponCalls(a.calls), ["/api/coupon-director/coupons", `/api/coupon-director/coupons/${COUPON}/issues`, "/api/coupon-director/coupons"], "2 coupon reads + 1 ledger page, all real");
  assert.deepEqual([ok.completeness, ok.payload.attributionStatus], ["COMPLETE", "COMPLETE"]);
  const buy = { cust04: [order(O(5), "cust04", { at: "2026-12-14T10:00:00+09:00" })] };
  const b = gateway({ coupons: [{ coupon_no: COUPON, issued_count: "11", coupon_name: "G" }, { coupon_no: COUPON, issued_count: "12", coupon_name: "G" }], orders: buy });
  const count = await collect(b.up);
  assert.equal(couponCalls(b.calls).filter(c => c === "/api/coupon-director/coupons").length, 2, "the second read really ran");
  assert.deepEqual([count.payload.purchasingCustomerCount, count.payload.attributionUnverifiedCustomerCount, count.payload.attributionStatus], [1, 1, "UNVERIFIED"],
    "issued_count changed: attribution unverified, the purchase kept");
  const c = gateway({ coupons: [{ coupon_no: COUPON, issued_count: "11", coupon_name: "G" }, { coupon_no: COUPON, issued_count: "11", coupon_name: "G2" }], orders: buy });
  const terms = await collect(c.up);
  assert.deepEqual([terms.payload.purchasingCustomerCount, terms.payload.attributionStatus], [1, "UNVERIFIED"], "coupon terms changed");
  // Order detail and order coupon rows read by STEP 3 are reused; the ledger stability check still runs.
  const s = scenario();
  const ledger = ledgerRows();
  Object.assign(ledger[1], { used_coupon: "T", used_date: s.orders.cust01[0].order_date, related_order_id: O(1) });
  Object.assign(ledger[2], { used_coupon: "T", used_date: s.orders.cust02[0].order_date, related_order_id: O(3) });
  const d = gateway({ ledger, orders: s.orders, couponRows: new Map([[O(1), [couponRow(O(1))]], [O(3), [couponRow(O(3))]]]) });
  const shared = await collect(d.up);
  assert.deepEqual([d.calls.filter(x => x === `/api/coupon-director/orders/${O(1)}`).length, d.calls.filter(x => x === "/api/coupon-director/orders/coupons").length], [1, 4],
    "O(1) detail once; coupon rows once per purchase order (4 orders)");
  assert.equal(d.calls.filter(x => x === "/api/coupon-director/coupons").length, 2);
  assert.deepEqual([shared.completeness, shared.payload.mixedCustomerCount, shared.payload.couponOnlyCustomerCount], ["COMPLETE", 1, 1]);
});

test("several coupons: each coupon's own link and row must agree; identifiers of STEP 3 results must match the audience", () => {
  const B = "6087000000000009999", ISSUE_B = "6087000000000000001";
  const s = scenario();
  const aud = audience();
  aud.push({ ...aud[0], couponNo: B, issueNo: ISSUE_B });
  const all = Object.values(s.orders).flat();
  const byId = new Map(all.map(o => [o.order_id, { status: "OK", order: o }]));
  const step3 = (couponNo, ledger, rowsMap, audience = aud) => computeCouponPerformance({ couponNo, audience, window: WINDOW, asOf: READ, collectedAt: READ,
    ledger: { complete: true, issuedCount: ledger.length, rows: ledger }, orders: byId, orderCoupons: rowsMap });
  const ledgerA = ledgerRows();
  Object.assign(ledgerA[1], { used_coupon: "T", used_date: s.orders.cust01[0].order_date, related_order_id: O(1) });
  Object.assign(ledgerA[2], { used_coupon: "T", used_date: s.orders.cust02[0].order_date, related_order_id: O(3) });
  const ledgerB = used => [{ coupon_no: B, issue_no: ISSUE_B, member_id: "cust01", used_coupon: used ? "T" : "F", ...(used ? { used_date: s.orders.cust01[0].order_date, related_order_id: O(1) } : {}) }];
  const rowsWith = o1 => new Map(all.map(o => [o.order_id, { status: "OK", rows: o.order_id === O(1) ? o1 : o.order_id === O(3) ? [couponRow(O(3))] : [] }]));
  // Coupon A's ledger links O(1); O(1)'s rows show only coupon B (B unused in its ledger): not a campaign coupon order.
  const swap = rowsWith([{ ...couponRow(O(1)), coupon_no: B }]);
  const r = world({ ...s, aud, rowsFor: swap, couponResults: [step3(COUPON, ledgerA, swap), step3(B, ledgerB(false), swap)] });
  assert.deepEqual([r.payload.couponOrderCount, r.payload.couponAttributionUnverifiedOrderCount, r.payload.purchasingCustomerCount, r.payload.attributionStatus], [1, 1, 3, "UNVERIFIED"]);
  // Coupon B's ledger read failed: no purchase order can be called non-coupon.
  const both = rowsWith([couponRow(O(1)), { ...couponRow(O(1)), coupon_no: B }]);
  const failedB = computeCouponPerformance({ couponNo: B, audience: aud, window: WINDOW, asOf: READ, collectedAt: READ, ledger: { complete: false, issuedCount: 1, rows: ledgerB(true) }, orders: byId, orderCoupons: both });
  const f = world({ ...s, aud, rowsFor: both, couponResults: [step3(COUPON, ledgerA, both), failedB] });
  assert.deepEqual([f.payload.nonCouponOrderCount, f.payload.purchaseConversionRate, f.payload.attributionStatus], [0, 0.3, "UNVERIFIED"], "conversion final, attribution not");
  // A STEP 3 result computed over another audience (a customer issue missing): not used, flagged.
  const short = audience().filter(x => x.memberId !== "cust05");
  const missing = world({ ...s, couponResults: [computeCouponPerformance({ couponNo: COUPON, audience: short, window: WINDOW, asOf: READ, collectedAt: READ,
    ledger: { complete: true, issuedCount: 11, rows: ledgerA }, orders: byId, orderCoupons: rowsWith([couponRow(O(1))]) })] });
  assert.deepEqual([missing.completeness, missing.payload.couponOrderCount], ["INCONSISTENT", 0]);
  assert.throws(() => world({ ...s, couponResults: [step3(COUPON, ledgerA, swap), step3(B, ledgerB(false), swap)] }), /outside this campaign/);
  // A row without a coupon number is not "another coupon".
  const blank = world({ ...s, rowsFor: new Map(all.map(o => [o.order_id, { status: "OK", rows: o.order_id === O(4) ? [{ order_id: O(4), coupon_no: "" }] : o.order_id === O(1) ? [couponRow(O(1))] : o.order_id === O(3) ? [couponRow(O(3))] : [] }])) });
  assert.deepEqual([blank.payload.nonCouponOnlyCustomerCount, blank.payload.attributionUnverifiedCustomerCount], [0, 1]);
  // Another customer's issue linked to cust01's order: STEP 3 marks a member conflict, so the result is not used.
  const cross = ledgerRows();
  Object.assign(cross[2], { used_coupon: "T", used_date: s.orders.cust01[0].order_date, related_order_id: O(1) });
  const crossRows = rowsWith([couponRow(O(1))]);
  const x = world({ ...s, rowsFor: crossRows, couponResults: [computeCouponPerformance({ couponNo: COUPON, audience: audience(), window: WINDOW, asOf: READ, collectedAt: READ,
    ledger: { complete: true, issuedCount: 11, rows: cross }, orders: byId, orderCoupons: crossRows })] });
  assert.deepEqual([x.payload.couponOrderCount, x.payload.purchaseConversionRate, x.payload.attributionUnverifiedCustomerCount], [0, 0.3, 3]);
});

test("customer types need the whole history; conflicting orders stay out of every subtotal; exclusive types add up", () => {
  const s = scenario();
  const partial = m => ({ complete: false, since: "2026-12-11", until: "2027-06-30", orders: s.orders[m] });
  const p1 = world({ ...s, memberOrders: lists(s.orders, { cust02: partial("cust02"), cust03: partial("cust03") }) }).payload;
  assert.deepEqual([p1.couponOnlyCustomerCount, p1.nonCouponOnlyCustomerCount, p1.mixedCustomerCount, p1.attributionUnverifiedCustomerCount, p1.purchasingCustomerCount, exclusive(p1)],
    [0, 0, 1, 2, 3, 10], "partial COUPON_ONLY and NON_COUPON_ONLY candidates stay UNVERIFIED");
  // MIXED customer with one more order whose coupon rows are unread.
  const extra = scenario();
  extra.orders.cust01.push(order(O(8), "cust01", { pay: 7000, at: "2026-12-17T10:00:00+09:00" }));
  const all = Object.values(extra.orders).flat();
  const mixed = world({ ...extra, rowsFor: new Map(all.map(o => [o.order_id, o.order_id === O(8) ? { status: "FAILED" } : { status: "OK", rows: [O(1), O(3)].includes(o.order_id) ? [couponRow(o.order_id)] : [] }])) }).payload;
  assert.deepEqual([mixed.mixedCustomerCount, mixed.attributionStatus, mixed.amountBreakdownStatus, mixed.campaignAudiencePaidAmount, mixed.campaignCouponOrderPaidAmount, exclusive(mixed)],
    [1, "UNVERIFIED", "UNVERIFIED", 366000, null, 10]);
  assert.deepEqual(mixed.attributionPaidAmountConfirmedSubtotals, { CAMPAIGN_COUPON_ORDER: 189000, NO_CAMPAIGN_COUPON_ORDER: 170000, COUPON_ATTRIBUTION_UNVERIFIED: 7000 });
  // The same order listed twice with another amount: left out of counts and subtotals.
  const dup = scenario();
  const details = new Map(Object.values(dup.orders).flat().map(o => [o.order_id, { status: "OK", order: o }]));
  dup.orders.cust03.push({ ...dup.orders.cust03[0], actual_order_amount: { payment_amount: "1" } });
  const d = world({ ...dup, details }).payload;
  assert.deepEqual([d.confirmedValidOrderCount, d.paidAmountConfirmedSubtotal, d.campaignAudiencePaidAmount], [3, 239000, null]);
  // One paid order listed under two members: counted for neither.
  const two = scenario();
  const shared = order(O(9), "cust05", { pay: 30000, at: "2026-12-19T10:00:00+09:00" });
  two.orders.cust05 = [shared];
  two.orders.cust06 = [{ ...shared, member_id: "cust06" }];
  const t = world(two).payload;
  assert.deepEqual([t.confirmedValidOrderCount, t.paidAmountConfirmedSubtotal, t.purchaseStatus], [4, 359000, "INCONSISTENT"]);
});

test("payment time, follow-up days, issue outside the window, partial repeat orders, truncated windows", () => {
  const one = (o, extra = {}) => world({ orders: { cust04: [o] }, ...extra }).payload;
  const base = order(O(5), "cust04", { at: "2026-12-14T10:00:00+09:00" });
  const listRow = { ...base, payment_date: "2026-12-14T10:05:00+09:00" };
  const conflict = world({ orders: { cust04: [listRow] }, details: new Map([[O(5), { status: "OK", order: { ...base, payment_date: "2026-12-14T11:00:00+09:00" } }]]) });
  assert.equal(conflict.completeness, "INCONSISTENT", "list and detail payment times differ");
  assert.equal(one({ ...base, payment_date: "abc" }).purchasingCustomerCount, null, "an unreadable payment_date is not 'not provided'");
  assert.equal(one({ ...base, payment_date: "2026-12-14T09:00:00+09:00" }).purchasingCustomerCount, null, "paid before the order was placed");
  assert.deepEqual([one({ ...base, payment_date: "" }).purchasingCustomerCount, one({ ...base, payment_date: "" }).paymentTimeBasis], [1, "CURRENT_PAID_STATE"]);
  for (const f of [1.5, -1, 366, NaN, "30"]) assert.throws(() => computeCrmConversion({ audience: [], window: WINDOW, asOf: READ, collectedAt: READ, followUpDays: f }), /followUpDays/, String(f));
  const aud = audience(); aud[3].issuedAt = "2026-12-10T10:00:00+09:00"; // before the campaign start
  const outside = world({ aud, orders: { cust04: [base] } }).payload;
  assert.deepEqual([outside.eligibleCustomerCount, outside.unverifiedCustomerCount, outside.purchaseConversionRate], [10, 1, null]);
  // Repeat proven, but a later additional order is undecided: repeat customers known, repeat orders and money not.
  const rep = world({ orders: { cust04: [base, order(O(6), "cust04", { pay: 5000, at: "2026-12-16T10:00:00+09:00" }), order(O(7), "cust04", { status: "R40", at: "2026-12-18T10:00:00+09:00" })] } }).payload;
  assert.deepEqual([rep.repeatPurchasingCustomerCount, rep.repeatPurchaseRate, rep.repeatOrderCount, rep.repeatPurchasePaidAmount, rep.repeatStatus], [1, 1, null, null, "UNVERIFIED"]);
  // Truncated and observing are exclusive: a window ending after the follow-up limit is truncated only.
  const at = "2027-06-01T10:00:00+09:00", point = "2027-06-05T00:00:00Z";
  const late = world({ orders: { cust04: [order(O(5), "cust04", { at })] }, memberOrders: lists({ cust04: [order(O(5), "cust04", { at })] }), asOf: point, collectedAt: point }).payload;
  assert.deepEqual([late.repeatWithinDays[30].truncatedCustomers, late.repeatWithinDays[30].observingCustomers, late.repeatWithinDays[7].observingCustomers, late.repeatWithinDays[7].truncatedCustomers], [1, 0, 1, 0]);
});

test("payment time from the order list or the detail: each given time is checked, absent on both sides only is CURRENT_PAID_STATE", () => {
  const base = order(O(5), "cust04", { at: "2026-12-14T10:00:00+09:00" });
  const run = (list, detail) => world({ orders: { cust04: [list] }, details: new Map([[O(5), { status: "OK", order: detail }]]) });
  const listOnly = paid => run({ ...base, payment_date: paid }, { ...base });
  // 1. list paid after the point, detail without a time: not a purchase at the point.
  const after = listOnly("2026-12-26T10:00:00+09:00");
  assert.deepEqual([after.payload.purchasingCustomerCount, after.payload.validOrderCount, after.completeness], [0, 0, "COMPLETE"]);
  // 2. list paid before the point, detail without a time: a valid purchase timed by payment_date.
  const before = listOnly("2026-12-14T10:05:00+09:00");
  assert.deepEqual([before.payload.purchasingCustomerCount, before.payload.paymentTimeBasis, before.completeness], [1, "PAYMENT_DATE", "COMPLETE"]);
  // 3. list time unreadable, detail without a time: purchase undecided, never "not provided".
  const bad = listOnly("abc");
  assert.deepEqual([bad.payload.purchasingCustomerCount, bad.payload.purchaseStatus], [null, "UNVERIFIED"]);
  // 4. list without a time, detail with a valid time: the detail time is used.
  const detailOnly = run({ ...base }, { ...base, payment_date: "2026-12-14T10:05:00+09:00" });
  assert.deepEqual([detailOnly.payload.purchasingCustomerCount, detailOnly.payload.paymentTimeBasis], [1, "PAYMENT_DATE"]);
  const detailAfter = run({ ...base }, { ...base, payment_date: "2026-12-26T10:00:00+09:00" });
  assert.equal(detailAfter.payload.purchasingCustomerCount, 0);
  // 5. both given and different: INCONSISTENT.
  assert.equal(run({ ...base, payment_date: "2026-12-14T10:05:00+09:00" }, { ...base, payment_date: "2026-12-14T11:00:00+09:00" }).completeness, "INCONSISTENT");
  // 6. absent on both sides: current paid state.
  const none = run({ ...base }, { ...base });
  assert.deepEqual([none.payload.purchasingCustomerCount, none.payload.paymentTimeBasis], [1, "CURRENT_PAID_STATE"]);
  // 7. paid before the order was placed (list only): undecided.
  assert.equal(listOnly("2026-12-14T09:00:00+09:00").payload.purchasingCustomerCount, null);
});

test("completeness follows the required totals: a paid total beyond the safe integer range is not COMPLETE", () => {
  const big = world({ orders: { cust04: [order(O(5), "cust04", { pay: 5e15, at: "2026-12-14T10:00:00+09:00" }), order(O(6), "cust04", { pay: 5e15 })] } });
  const p = big.payload;
  assert.deepEqual([p.campaignAudiencePaidAmount, p.financialStatus], [null, "UNVERIFIED"]);
  assert.notEqual(big.completeness, "COMPLETE", big.unverified.join("; "));
  assert.ok(big.unverified.length > 0);
  assert.deepEqual([p.purchasingCustomerCount, p.purchaseConversionRate, p.purchaseStatus], [1, 0.1, "COMPLETE"], "purchase counts and conversion stay");
  const zero = world();
  assert.deepEqual([zero.completeness, zero.payload.financialStatus, zero.payload.repeatStatus, zero.payload.repeatPurchaseRate], ["COMPLETE", "COMPLETE", "COMPLETE", null], "a normal zero read stays COMPLETE");
});
