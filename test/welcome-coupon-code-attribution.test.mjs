// STEP 07-J-9-B: coupon number from Cafe24's coupon_code and order-level coupon discounts.
// LIVE fixture: the WELCOME issue ledger, 4 coupon orders and their /orders/coupons rows as Cafe24 returned them on
// 2026-12-23. Kept as returned: field names, types, nulls, amounts, times and states. Replaced: member IDs (labels
// member01..member10) and order, item and issue numbers (made-up numbers of the same format, references and order
// kept). Order fields trimmed. SYNTHETIC: the non-coupon first purchase (174,000, time and amount from the stored
// member record, order ID and items made up), the test member's order and every variant below; each is marked where
// it is built.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initAnalyticsStore } from "../scripts/promotion-analytics.mjs";
import { WELCOME, aggregate, collectWelcome, loadRecords } from "../scripts/welcome-performance.mjs";
import { computeCouponPerformance, rowCouponNo } from "../scripts/promotion-performance.mjs";

const C = WELCOME.couponNo;
const LIVE = JSON.parse(readFileSync(new URL("./fixtures/welcome-live-coupon-orders-2026-12-23.json", import.meta.url), "utf8"));
const AT_11 = Date.parse("2026-12-23T11:00:00+09:00"), AT_LATEST = Date.parse("2026-12-23T12:40:00+09:00");
const TEST_MEMBER = "member03", NON_COUPON = "member09";
const O29 = "20261222-8000001";
const clone = v => structuredClone(v);

// SYNTHETIC orders: the non-coupon first purchase (stored record: 2026-12-19T16:28:41Z, 174,000, coupon false) and an
// order of the test member (must never count).
const synth = (id, memberId, at, pay) => ({ order_id: id, member_id: memberId, paid: "T", canceled: "F", order_date: at, payment_date: at,
  initial_order_amount: { order_price_amount: String(pay), coupon_discount_price: "0.00", payment_amount: `${pay}.00` },
  actual_order_amount: { order_price_amount: String(pay), coupon_discount_price: "0.00", payment_amount: `${pay}.00` },
  items: [{ order_item_code: `${id}-01`, order_status: "N40", coupon_discount_price: "0.00", payment_amount: null }] });
const SYNTH = [synth("20261220-9000001", NON_COUPON, "2026-12-20T01:28:41+09:00", 174000), synth("20261221-9000002", TEST_MEMBER, "2026-12-21T12:00:00+09:00", 50000)];

// Fake gateways over the fixture. Ledger rows and orders appear at their own times (a run sees only what existed).
function world({ coupons = id => LIVE.coupons[id] ?? [], order = o => o } = {}) {
  const orders = [...Object.values(LIVE.orders), ...SYNTH].map(o => order(clone(o)));
  let now = 0;
  const ledger = () => LIVE.ledger.filter(r => Date.parse(r.issued_date) <= now)
    .map(r => (r.used_coupon === "T" && Date.parse(r.used_date) > now ? { ...r, used_coupon: "F", used_date: null, related_order_id: null } : r));
  const seen = () => orders.filter(o => Date.parse(o.order_date) <= now);
  const up = {
    async getCouponJson(path, p) {
      if (path === "/api/coupon-director/coupons") return { coupons: [{ coupon_no: C, issued_count: String(ledger().length) }] };
      if (path.endsWith("/issues")) {
        let rows = ledger();
        if (p.member_id) rows = rows.filter(r => r.member_id === p.member_id);
        if (p.since_issue_no) rows = rows.filter(r => BigInt(r.issue_no) > BigInt(p.since_issue_no));
        return { issues: rows.slice(p.offset, p.offset + p.limit) };
      }
      if (path === "/api/coupon-director/orders/coupons") return { coupons: clone(coupons(p.order_id)) };
      const o = seen().find(x => path.endsWith(x.order_id));
      if (o) return { order: clone(o) };
      throw new Error(`unexpected ${path}`);
    },
    async getMemberJson(path, p) {
      if (path === "/api/member-director/customers") {
        const r = LIVE.ledger.find(x => x.member_id === p.member_id);
        return { customers: r ? [{ member_id: r.member_id, created_date: r.issued_date }] : [] }; // signup = issue time (auto-issue)
      }
      const s = Date.parse(`${p.start_date}T00:00:00+09:00`), e = Date.parse(`${p.end_date}T23:59:59+09:00`);
      const rows = seen().filter(o => o.member_id === p.member_id && Date.parse(o.order_date) >= s && Date.parse(o.order_date) <= e).map(({ items, ...o }) => o);
      return { orders: rows.slice(p.offset, p.offset + p.limit) };
    }
  };
  const db = initAnalyticsStore(join(mkdtempSync(join(tmpdir(), "welcome-attr-")), "a.sqlite"));
  const run = async at => {
    now = at;
    const out = await collectWelcome({ db, up, now: () => at, testMembers: [TEST_MEMBER] });
    // Same cumulative aggregation as the run's DAILY snapshot payload.
    const agg = aggregate(loadRecords(db).map(r => ({ ...r, asOf: out.asOf })), { from: "2026-12-19", to: "2026-12-23" });
    return { out, agg };
  };
  return { run };
}
const pick = agg => {
  const c = agg.cohort, p = c.couponOrderPaid;
  return { firstPurchaseMembers: c.firstPurchaseMembers, firstPurchaseAmount: c.firstPurchaseAmountConfirmedSubtotal, couponUsers: c.couponUsers,
    couponOrders: p.orders, couponOrderPaid: p.paidAmountConfirmedSubtotal, discount: c.discountConfirmedSubtotal,
    attributionUnverifiedOrders: p.attributionUnverifiedOrders, usesWithoutAttributedOrder: p.usesWithoutAttributedOrder, discountUnconfirmedUses: c.discountUnconfirmedUses };
};

test("rowCouponNo: coupon_no or coupon_code, digit strings only, both must agree", () => {
  assert.equal(rowCouponNo({ coupon_code: C }), C);
  assert.equal(rowCouponNo({ coupon_no: C }), C);
  assert.equal(rowCouponNo({ coupon_no: C, coupon_code: C }), C);
  assert.equal(rowCouponNo({ coupon_no: C, coupon_code: "6087075958800001338" }), null);
  assert.equal(rowCouponNo({ coupon_code: Number(C) }), null); // 19 digits as a Number lose precision
  assert.equal(rowCouponNo({ coupon_code: "WELCOME" }), null);
  assert.equal(rowCouponNo({ coupon_no: C, coupon_code: " " }), null);
  assert.equal(rowCouponNo({ coupon_no: null, coupon_code: "" }), null);
  assert.equal(rowCouponNo({ issue_no: "6087900000000000006" }), null); // an issue number is never a coupon number
});

test("LIVE fixture: 11:00 and 12:40 runs give the directly checked figures", async () => {
  const w = world();
  const { out, agg } = await w.run(AT_11);
  assert.deepEqual(pick(agg), { firstPurchaseMembers: 4, firstPurchaseAmount: 913800, couponUsers: 3, couponOrders: 3, couponOrderPaid: 739800,
    discount: 82200, attributionUnverifiedOrders: 0, usesWithoutAttributedOrder: 0, discountUnconfirmedUses: 0 });
  assert.equal(agg.cohort.couponOrderPaid.status, "COMPLETE");
  assert.equal(out.testMembers, 1); // the test member's 50,000 order is in no figure
  assert.equal(agg.financialStatus, "UNVERIFIED"); assert.equal(agg.netSales, null);
  const later = await w.run(AT_LATEST);
  assert.deepEqual(pick(later.agg), { firstPurchaseMembers: 5, firstPurchaseAmount: 972300, couponUsers: 4, couponOrders: 4, couponOrderPaid: 798300,
    discount: 88700, attributionUnverifiedOrders: 0, usesWithoutAttributedOrder: 0, discountUnconfirmedUses: 0 });
  // The non-coupon first purchase stays out of the coupon-order amount (972,300 - 798,300 = 174,000).
  assert.equal(later.agg.cohort.firstPurchaseAmountConfirmedSubtotal - later.agg.cohort.couponOrderPaid.paidAmountConfirmedSubtotal, 174000);
  assert.equal(later.agg.financialStatus, "UNVERIFIED"); assert.equal(later.agg.netSales, null);
});

// SYNTHETIC variants of order 20261222-8000001 (one of the 3 coupon orders at 11:00).
const variant = (rows, order) => world({ coupons: id => (id === O29 ? rows(clone(LIVE.coupons[id])) : LIVE.coupons[id] ?? []), order: o => (o.order_id === O29 && order ? order(o) : o) });
const live29 = { attributionUnverifiedOrders: 0, discountUnconfirmedUses: 0, couponOrders: 3, discount: 82200 };
const cases = [
  ["coupon_no only", rs => rs.map(({ coupon_code, ...r }) => ({ ...r, coupon_no: coupon_code })), null, live29],
  ["coupon_no and coupon_code equal", rs => rs.map(r => ({ ...r, coupon_no: r.coupon_code })), null, live29],
  ["coupon_no and coupon_code differ", rs => rs.map(r => ({ ...r, coupon_no: "6087075958800001338" })), null, { attributionUnverifiedOrders: 1, discountUnconfirmedUses: 1, couponOrders: 2, discount: 52800 }],
  ["coupon number as a JS Number", rs => rs.map(r => ({ ...r, coupon_code: Number(r.coupon_code) })), null, { attributionUnverifiedOrders: 1, discountUnconfirmedUses: 1, couponOrders: 2, discount: 52800 }],
  ["row of another coupon only (ledger link without a WELCOME row)", rs => rs.map(r => ({ ...r, coupon_code: "6000000000000000001" })), null, { attributionUnverifiedOrders: 1, discountUnconfirmedUses: 1, couponOrders: 2, discount: 52800 }],
  // A row naming another order is a conflict (INCONSISTENT): the existing rule then attributes no order of the campaign.
  ["row naming another order", rs => rs.map(r => ({ ...r, order_id: "20261222-8000099" })), null, { attributionUnverifiedOrders: 4, discountUnconfirmedUses: 1, couponOrders: 0, discount: 52800 }],
  ["WELCOME plus another order-level coupon: attributed, discount unconfirmed", rs => [...rs, { ...rs[0], coupon_code: "6000000000000000001", coupon_name: "OTHER", coupon_value: "1000.00" }],
    o => ({ ...o, initial_order_amount: { ...o.initial_order_amount, coupon_discount_price: "30400.00" }, actual_order_amount: { ...o.actual_order_amount, coupon_discount_price: "30400.00" } }),
    { attributionUnverifiedOrders: 0, discountUnconfirmedUses: 1, couponOrders: 3, discount: 52800 }],
  ["duplicate order-level row", rs => [...rs, ...rs], null, { attributionUnverifiedOrders: 0, discountUnconfirmedUses: 1, couponOrders: 3, discount: 52800 }],
  ["coupon_value missing", rs => rs.map(r => ({ ...r, coupon_value: null })), null, { attributionUnverifiedOrders: 0, discountUnconfirmedUses: 1, couponOrders: 3, discount: 52800 }],
  ["coupon_value differs from the order coupon discount", rs => rs.map(r => ({ ...r, coupon_value: "29000.00" })), null, { attributionUnverifiedOrders: 0, discountUnconfirmedUses: 1, couponOrders: 3, discount: 52800 }],
  ["order coupon discount changed since the order", rs => rs, o => ({ ...o, actual_order_amount: { ...o.actual_order_amount, coupon_discount_price: "29000.00" } }), { attributionUnverifiedOrders: 0, discountUnconfirmedUses: 1, couponOrders: 3, discount: 52800 }],
  ["item coupon_discount_price missing (never read as 0)", rs => rs, o => ({ ...o, items: o.items.map((i, n) => (n ? i : { ...i, coupon_discount_price: null })) }), { attributionUnverifiedOrders: 0, discountUnconfirmedUses: 1, couponOrders: 3, discount: 52800 }],
  ["item coupon_discount_price not 0 (allocated to items)", rs => rs, o => ({ ...o, items: o.items.map((i, n) => (n ? i : { ...i, coupon_discount_price: "29400.00" })) }), { attributionUnverifiedOrders: 0, discountUnconfirmedUses: 1, couponOrders: 3, discount: 52800 }],
  ["coupon_value_final given on an order-level row", rs => rs.map(r => ({ ...r, coupon_value_final: "29400.00" })), null, { attributionUnverifiedOrders: 0, discountUnconfirmedUses: 1, couponOrders: 3, discount: 52800 }],
  ["order_item_code key absent (not an explicit null)", rs => rs.map(({ order_item_code, ...r }) => r), null, { attributionUnverifiedOrders: 0, discountUnconfirmedUses: 1, couponOrders: 3, discount: 52800 }],
  ["order-level and item-level rows mixed", rs => [...rs, { ...rs[0], order_item_code: `${O29}-01`, coupon_value: "0.00", coupon_value_final: "0.00" }], null, { attributionUnverifiedOrders: 0, discountUnconfirmedUses: 1, couponOrders: 3, discount: 52800 }],
  ["item-level WELCOME rows (existing rule) still confirmed", rs => [{ ...rs[0], order_item_code: `${O29}-01`, coupon_value: "8800.00", coupon_value_final: "8800.00" },
    { ...rs[0], order_item_code: `${O29}-02`, coupon_value: "9800.00", coupon_value_final: "9800.00" }, { ...rs[0], order_item_code: `${O29}-03`, coupon_value: "10800.00", coupon_value_final: "10800.00" }],
    o => ({ ...o, items: o.items.map((i, n) => ({ ...i, coupon_discount_price: ["8800.00", "9800.00", "10800.00"][n] })) }), live29],
];
for (const [name, rows, order, want] of cases) {
  test(`SYNTHETIC ${name}`, async () => {
    const { agg } = await variant(rows, order).run(AT_11);
    const got = pick(agg);
    assert.deepEqual({ attributionUnverifiedOrders: got.attributionUnverifiedOrders, discountUnconfirmedUses: got.discountUnconfirmedUses, couponOrders: got.couponOrders, discount: got.discount }, want);
    assert.equal(got.firstPurchaseMembers, 4); assert.equal(got.firstPurchaseAmount, 913800); // first purchases never depend on attribution
  });
}

test("SYNTHETIC full and partial cancel of a coupon order: no coupon order amount, no confirmed discount", async () => {
  const full = await variant(rs => rs, o => ({ ...o, canceled: "T", items: o.items.map(i => ({ ...i, order_status: "C40" })) })).run(AT_11);
  assert.equal(pick(full.agg).couponOrders, 2); assert.equal(pick(full.agg).discount, 52800);
  const part = await variant(rs => rs, o => ({ ...o, canceled: "M", items: o.items.map((i, n) => ({ ...i, order_status: n ? i.order_status : "C40" })) })).run(AT_11);
  assert.equal(pick(part.agg).discount, 52800); assert.equal(part.agg.cohort.couponOrderPaid.status, "PARTIAL");
});

test("LIVE fixture, STEP 3 payload: paid and discount confirmed, net sales and refund null without a verified refund source", () => {
  const asOf = new Date(AT_LATEST).toISOString();
  const rows = LIVE.ledger.filter(r => r.used_coupon === "T");
  const audience = rows.map(r => ({ couponNo: C, issueNo: r.issue_no, memberId: r.member_id, issuedAt: r.issued_date, expiresAt: r.expiration_date, classification: "CUSTOMER" }));
  const r = computeCouponPerformance({ couponNo: C, audience, ledger: { complete: true, issuedCount: rows.length, rows },
    orders: new Map(Object.entries(LIVE.orders).map(([k, o]) => [k, { status: "OK", order: o }])),
    orderCoupons: new Map(Object.entries(LIVE.coupons).map(([k, c]) => [k, { status: "OK", rows: c }])),
    window: { startAt: WELCOME.startAt, endAt: asOf }, asOf, collectedAt: asOf });
  const p = r.payload;
  assert.deepEqual([p.validCouponOrderCount, p.couponOrderPaidAmount, p.actualCouponDiscountAmount], [4, 798300, 88700]);
  assert.deepEqual([p.couponOrderNetSales, p.verifiedRefundAmount, p.financialMethod], [null, null, "UNVERIFIED_NO_LIVE_COUPON_ORDER"]);
});
