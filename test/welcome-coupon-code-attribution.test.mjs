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
import { WELCOME, aggregate, collectWelcome, isDue, loadRecords } from "../scripts/welcome-performance.mjs";
import { ToolError } from "../scripts/mcp/upstream.mjs";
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
// hook(kind, params) runs before each read and may throw (a failed read); calls counts reads per member.
function world({ coupons = id => LIVE.coupons[id] ?? [], order = o => o, hook = () => {}, extraLedger = [], extraOrders = [] } = {}) {
  const orders = [...Object.values(LIVE.orders), ...SYNTH, ...extraOrders].map(clone); // order() applies at read time
  const calls = [];
  let now = 0;
  const ledger = () => [...LIVE.ledger, ...extraLedger].filter(r => Date.parse(r.issued_date) <= now)
    .map(r => (r.used_coupon === "T" && Date.parse(r.used_date) > now ? { ...r, used_coupon: "F", used_date: null, related_order_id: null } : r));
  const seen = () => orders.filter(o => Date.parse(o.order_date) <= now).map(o => order(clone(o)));
  const up = {
    async getCouponJson(path, p) {
      calls.push({ path, member: p?.member_id ?? null, order: p?.order_id ?? path.match(/\d{8}-\d{7}$/)?.[0] ?? null });
      hook(path, p);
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
      calls.push({ path, member: p?.member_id ?? null });
      hook(path, p);
      if (path === "/api/member-director/customers") {
        const r = [...LIVE.ledger, ...extraLedger].find(x => x.member_id === p.member_id);
        return { customers: r ? [{ member_id: r.member_id, created_date: r.issued_date }] : [] }; // signup = issue time (auto-issue)
      }
      const s = Date.parse(`${p.start_date}T00:00:00+09:00`), e = Date.parse(`${p.end_date}T23:59:59+09:00`);
      const rows = seen().filter(o => o.member_id === p.member_id && Date.parse(o.order_date) >= s && Date.parse(o.order_date) <= e).map(({ items, ...o }) => o);
      return { orders: rows.slice(p.offset, p.offset + p.limit) };
    }
  };
  const db = initAnalyticsStore(join(mkdtempSync(join(tmpdir(), "welcome-attr-")), "a.sqlite"));
  const run = async (at, opts = {}) => {
    now = at;
    calls.length = 0;
    const out = await collectWelcome({ db, up, now: () => at, testMembers: [TEST_MEMBER], ...opts });
    // Same cumulative aggregation as the run's DAILY snapshot payload.
    const agg = aggregate(loadRecords(db).map(r => ({ ...r, asOf: out.asOf })), { from: "2026-12-19", to: "2026-12-23" });
    return { out, agg };
  };
  return { run, db, calls };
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

// ---- STEP 07-J-9-D: undecided members re-read once per KST day before D+7 ------------------------------------------
// Day-1 records are made undecided the way production got them: the /orders/coupons read of the LIVE coupon orders
// fails (SYNTHETIC failure), so their attribution and discount stay unverified; other orders read normally. Later runs read the LIVE rows.
const kstAt = s => Date.parse(`${s}+09:00`);
const COUPON_MEMBERS = [...new Set(Object.values(LIVE.orders).map(o => o.member_id))];
const LATE_MEMBER = LIVE.orders["20261223-8000004"].member_id; // issued 11:22, after the 11:00 run
const EARLY = COUPON_MEMBERS.filter(m => m !== LATE_MEMBER);
const breakable = (extra = {}) => {
  const state = { broken: true, failIssuesOf: null };
  const w = world({ ...extra, hook: (path, p) => {
    if (state.broken && path === "/api/coupon-director/orders/coupons" && p.order_id in LIVE.orders) throw new ToolError("UPSTREAM_UNAVAILABLE", "coupon rows unavailable");
    if (path.endsWith("/issues") && p.member_id && p.member_id === state.failIssuesOf) throw new ToolError("UPSTREAM_UNAVAILABLE", "issues unavailable");
  } });
  return { ...w, state };
};
const readMembers = calls => [...new Set(calls.filter(c => c.path.endsWith("/issues") && c.member).map(c => c.member))].sort();
const docOf = (db, m) => db.prepare("SELECT doc, last_read_at FROM welcome_members WHERE member_id = ?").get(m);

test("undecided members are re-read the next KST day (run earlier than yesterday's), then confirmed and left alone", async () => {
  const w = breakable();
  const d1 = await w.run(kstAt("2026-12-23T11:00:26"));
  assert.deepEqual([pick(d1.agg).couponOrders, pick(d1.agg).attributionUnverifiedOrders, pick(d1.agg).discountUnconfirmedUses], [0, 3, 3]);
  assert.deepEqual([pick(d1.agg).firstPurchaseMembers, pick(d1.agg).firstPurchaseAmount], [4, 913800]); // amounts kept, never 0
  const snap1 = JSON.stringify(w.db.prepare("SELECT * FROM snapshots ORDER BY rowid").all());

  w.state.broken = false;
  const d1b = await w.run(kstAt("2026-12-23T12:40:00")); // same KST day: no re-read, the new member is read
  assert.deepEqual(readMembers(w.calls), [LATE_MEMBER]);
  assert.equal(d1b.out.read, 1);

  const d2 = await w.run(kstAt("2026-12-24T11:00:20")); // 20 s earlier in the day than day 1: still re-read
  assert.deepEqual(readMembers(w.calls), [...EARLY].sort()); // only the 3 undecided members; settled and no-purchase members are not read
  assert.deepEqual(pick(d2.agg), { firstPurchaseMembers: 5, firstPurchaseAmount: 972300, couponUsers: 4, couponOrders: 4, couponOrderPaid: 798300,
    discount: 88700, attributionUnverifiedOrders: 0, usesWithoutAttributedOrder: 0, discountUnconfirmedUses: 0 });
  // Earlier snapshots are never rewritten (each run adds its own point).
  const now = w.db.prepare("SELECT * FROM snapshots ORDER BY rowid").all();
  assert.equal(JSON.stringify(now.slice(0, JSON.parse(snap1).length)), snap1);

  const d3 = await w.run(kstAt("2026-12-25T11:00:30")); // confirmed now: no extra read
  assert.equal(d3.out.read, 0);
  assert.deepEqual(readMembers(w.calls), []);
});

test("persistently undecided: one read per KST day until D+7, then only the milestone schedule", async () => {
  // Undecided at the source (SYNTHETIC): every read succeeds, but the coupon rows of the LIVE orders carry no coupon number.
  const w = world({ coupons: id => (LIVE.coupons[id] ?? []).map(r => (id in LIVE.orders ? { ...r, coupon_code: null } : r)) });
  const m = LIVE.orders["20261222-8000001"].member_id; // signed up 2026-12-22 20:20 KST: D+7 = 2026-12-29 20:20 KST
  const days = [];
  for (const day of ["23", "24", "25", "26", "27", "28", "29", "30", "31"]) {
    await w.run(kstAt(`2026-12-${day}T11:00:00`));
    if (readMembers(w.calls).includes(m)) days.push(day);
    if (day === "24") { await w.run(kstAt("2026-12-24T18:00:00")); assert.ok(!readMembers(w.calls).includes(m)); } // twice a day: once
  }
  // 23 first read, 24..29 once a day before D+7, 30 the D+7 milestone read, 31 nothing.
  assert.deepEqual(days, ["23", "24", "25", "26", "27", "28", "29", "30"]);
});

test("a failed re-read keeps the stored record and the member stays due the next day", async () => {
  const w = breakable();
  await w.run(kstAt("2026-12-23T11:00:26"));
  w.state.broken = false;
  const m = EARLY[0];
  const stored = docOf(w.db, m);
  w.state.failIssuesOf = m;
  const d2 = await w.run(kstAt("2026-12-24T11:00:20"));
  assert.ok(d2.out.reasons.includes("MEMBER_READ_FAILED"));
  assert.deepEqual(docOf(w.db, m), stored); // not overwritten, not marked read
  assert.equal(JSON.parse(stored.doc).purchases[0].coupon, null); // still undecided, never confirmed or zeroed
  w.state.failIssuesOf = null;
  await w.run(kstAt("2026-12-25T11:00:30"));
  assert.deepEqual(readMembers(w.calls), [m]);
  assert.equal(JSON.parse(docOf(w.db, m).doc).purchases[0].coupon, true);
});

test("new members are read before re-checks and the batch limit still applies", async () => {
  const extraLedger = [{ coupon_no: C, issue_no: "6087900000000000011", member_id: "member11", issued_date: "2026-12-24T09:00:00+09:00",
    expiration_date: "2027-03-24T09:00:00+09:00", used_coupon: "F", used_date: null, related_order_id: null }]; // SYNTHETIC new signup
  const w = breakable({ extraLedger });
  await w.run(kstAt("2026-12-23T11:00:26"));
  w.state.broken = false;
  await w.run(kstAt("2026-12-23T12:40:00"));
  const d2 = await w.run(kstAt("2026-12-24T11:00:20"), { maxMembers: 1 });
  assert.deepEqual(readMembers(w.calls), ["member11"]);
  assert.ok(d2.out.reasons.includes("BATCH_LIMIT_MORE_MEMBERS_PENDING"));
  await w.run(kstAt("2026-12-24T11:30:00"));
  assert.deepEqual(readMembers(w.calls), [...EARLY].sort());
});

test("isDue re-check: only OPEN customers with an undecided coupon order, use or discount, before D+7", () => {
  const issued = "2026-12-22T11:20:39.000Z", signup = issued, last = "2026-12-23T02:00:26.000Z", now = kstAt("2026-12-24T11:00:20");
  const doc = o => JSON.stringify({ purchases: [{ at: "2026-12-22T11:25:23.000Z", amount: 264600, coupon: true }], couponUseCount: 1, discountUnconfirmedUses: 0, ...o });
  const row = o => ({ classification: "CUSTOMER", status: "OPEN", signup_at: signup, last_read_at: last, issues: JSON.stringify([{ issueNo: "1", issuedAt: issued }]), doc: doc(), ...o });
  const undecided = doc({ purchases: [{ at: "2026-12-22T11:25:23.000Z", amount: 264600, coupon: null }] });
  assert.equal(isDue(row({ doc: undecided }), now), true);
  assert.equal(isDue(row({ doc: doc({ discountUnconfirmedUses: 1 }) }), now), true);
  assert.equal(isDue(row({ doc: doc({ purchases: [] }) }), now), true); // a use with no attributed order
  assert.equal(isDue(row(), now), false); // decided
  assert.equal(isDue(row({ doc: doc({ purchases: [], couponUseCount: 0 }) }), now), false); // no purchase, no use
  assert.equal(isDue(row({ doc: doc({ financialStatus: "UNVERIFIED", netSales: null }) }), now), false); // refund / net only: not a reason
  assert.equal(isDue(row({ doc: undecided, classification: "TEST" }), now), false);
  for (const status of ["CLOSED", "UNDECIDED_CLOSED", "FINAL"]) assert.equal(isDue(row({ doc: undecided, status }), now), false);
  assert.equal(isDue(row({ doc: undecided, issues: JSON.stringify([{ issueNo: "1", issuedAt: issued, missing: true }]) }), now), false);
  assert.equal(isDue(row({ doc: undecided }), kstAt("2026-12-23T23:59:59")), false); // same KST day as the last read
  assert.equal(isDue(row({ doc: undecided, last_read_at: "2026-12-29T02:00:00.000Z" }), kstAt("2026-12-30T11:00:00")), true); // D+7 milestone
  assert.equal(isDue(row({ doc: undecided, last_read_at: "2026-12-30T02:00:00.000Z" }), kstAt("2026-12-31T11:00:00")), false); // past D+7: no daily re-check
});

// ---- STEP 07-J-9-D-3-A: a read that fails part-way never replaces a stored record ----------------------------------
// Day 1 reads everything (SYNTHETIC: confirmed records). On a later re-read one gateway path fails for every member.
const FAIL = {
  memberIssues: (path, p) => path.endsWith("/issues") && Boolean(p.member_id),
  orderList: path => path === "/api/member-director/orders",
  orderDetail: path => /\/api\/coupon-director\/orders\/\d{8}-\d{7}$/.test(path),
  couponRows: path => path === "/api/coupon-director/orders/coupons",
};
const failing = (extra = {}) => {
  const st = { fail: null };
  const w = world({ ...extra, hook: (path, p) => { if (st.fail && st.fail(path, p ?? {})) throw new ToolError("UPSTREAM_UNAVAILABLE", "x"); } });
  return { ...w, st };
};
// Purchasers (stored records with a purchase): the records a failed read could damage.
const BUYERS = [...COUPON_MEMBERS, NON_COUPON].sort();
const allDocs = db => JSON.stringify(BUYERS.map(m => db.prepare("SELECT member_id, doc, status, last_read_at FROM welcome_members WHERE member_id = ?").get(m)));
const CONFIRMED = { firstPurchaseMembers: 5, firstPurchaseAmount: 972300, couponUsers: 4, couponOrders: 4, couponOrderPaid: 798300,
  discount: 88700, attributionUnverifiedOrders: 0, usesWithoutAttributedOrder: 0, discountUnconfirmedUses: 0 };

for (const [kind, match] of Object.entries(FAIL)) {
  test(`D+7 re-read with ${kind} failing keeps every stored record, last_read_at and the confirmed figures`, async () => {
    const w = failing();
    await w.run(kstAt("2026-12-23T12:40:00"));
    const before = allDocs(w.db);
    w.st.fail = match;
    const d = await w.run(kstAt("2026-12-30T12:00:00")); // past D+7 of every purchaser: all of them are due
    for (const m of BUYERS) assert.ok(readMembers(w.calls).includes(m), m); // read (and failed)
    assert.equal(allDocs(w.db), before);
    // Members without orders (SYNTHETIC non-buyers) are unaffected by order-level failures and are written as before.
    assert.equal(d.out.read, ["memberIssues", "orderList"].includes(kind) ? 0 : readMembers(w.calls).filter(m => !BUYERS.includes(m)).length);
    assert.equal(d.out.status, "PARTIAL");
    assert.ok(d.out.reasons.some(r => ["MEMBER_READ_FAILED", "MEMBER_ISSUES_UNREAD", "MEMBER_READ_PARTIAL"].includes(r)), d.out.reasons.join());
    assert.deepEqual(pick(d.agg), CONFIRMED);
    const snap = w.db.prepare("SELECT read_completeness, completeness, unverified FROM snapshots WHERE point = 'DAILY:2026-12-30'").get();
    assert.equal(snap.completeness, "PARTIAL");
    // The next good read replaces the records and they are read again only at the next milestone.
    w.st.fail = null;
    const ok = await w.run(kstAt("2026-12-31T11:00:00"));
    for (const m of BUYERS) assert.ok(readMembers(w.calls).includes(m), m);
    assert.deepEqual(pick(ok.agg), CONFIRMED);
    assert.equal((await w.run(kstAt("2027-01-01T11:00:00"))).out.read, 0);
  });
}

test("order list failing for every member: stored records kept, run PARTIAL", async () => {
  const w = failing();
  await w.run(kstAt("2026-12-23T12:40:00"));
  const before = allDocs(w.db);
  w.st.fail = FAIL.orderList;
  const d = await w.run(kstAt("2026-12-30T12:00:00"));
  assert.ok(d.out.reasons.includes("CRM_READ_PARTIAL") && d.out.reasons.includes("MEMBER_READ_PARTIAL"), d.out.reasons.join());
  assert.equal(allDocs(w.db), before);
});

test("a complete read still applies a cancel: the stored purchase is replaced", async () => {
  let cancel = false;
  const w = failing({ order: o => (cancel && o.order_id === "20261222-8000002" ? { ...o, canceled: "T" } : o) });
  await w.run(kstAt("2026-12-23T12:40:00"));
  const id = "20261222-8000002", m = LIVE.orders[id].member_id;
  cancel = true; // SYNTHETIC cancel of one coupon order: list and detail both say canceled
  {
    const d = await w.run(kstAt("2026-12-30T12:00:00"));
    const doc = JSON.parse(docOf(w.db, m).doc);
    assert.deepEqual(doc.purchases, []);
    assert.equal(d.out.reasons.includes("MEMBER_READ_PARTIAL"), false);
    assert.equal(pick(d.agg).couponOrders, 3);
  }
});

test("a member without a stored record is written on a partial read, then re-read the next day", async () => {
  const w = failing();
  w.st.fail = FAIL.couponRows;
  const d1 = await w.run(kstAt("2026-12-23T12:40:00"));
  assert.ok(d1.out.read > 0); // first read: written as before (attribution unverified, amounts kept)
  assert.deepEqual([pick(d1.agg).firstPurchaseMembers, pick(d1.agg).firstPurchaseAmount, pick(d1.agg).couponOrders], [5, 972300, 0]);
  w.st.fail = null;
  const d2 = await w.run(kstAt("2026-12-24T11:00:00"));
  assert.deepEqual(pick(d2.agg), CONFIRMED);
});

test("persistent read failure: the member stays due once per scheduler day and is never written", async () => {
  const w = breakable();
  await w.run(kstAt("2026-12-23T11:00:26"));
  const m = EARLY[0], stored = docOf(w.db, m);
  for (const day of ["24", "25", "30", "31"]) {
    await w.run(kstAt(`2026-12-${day}T11:00:00`));
    assert.ok(readMembers(w.calls).includes(m), day);
    assert.deepEqual(docOf(w.db, m), stored, day);
  }
});
