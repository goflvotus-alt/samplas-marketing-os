import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initAnalyticsStore, snapshotHistory } from "../scripts/promotion-analytics.mjs";
import { WELCOME, CALC_VERSION, aggregate, collectWelcome, loadRecords, periodRange } from "../scripts/welcome-performance.mjs";
import { ToolError } from "../scripts/mcp/upstream.mjs";

const C = WELCOME.couponNo;
const DAY = 86_400_000;
const T0 = Date.parse("2026-12-19T01:00:00Z");
const kst = t => new Date(t + 9 * 3_600_000).toISOString().replace("Z", "+09:00");
const issueNo = i => `6087${String(i).padStart(15, "0")}`;
const member = i => `cust${i}`;
let seq = 0;
const order = (m, at, { pay = 100000, canceled = "F", status = "N40", coupon = 0 } = {}) => {
  seq++;
  const id = `20261220-${String(seq).padStart(7, "0")}`;
  return { order_id: id, member_id: m, paid: "T", canceled, order_date: kst(at),
    initial_order_amount: { payment_amount: String(pay), coupon_discount_price: String(coupon) },
    actual_order_amount: { payment_amount: String(pay), coupon_discount_price: String(coupon) },
    items: [{ order_item_code: `${id}-01`, order_status: status, payment_amount: String(pay) }] };
};

// Fake gateways. Members: [{ id, signup, orders, use: orderId }]. Ledger paging honours the gateway offset cap (8000).
function world(members, { extraLedger = [], failPage = null, since = "ok" } = {}) {
  const calls = { total: 0, customers: 0, ledgerPages: 0 };
  const ledger = () => [...members.map((m, i) => {
    const used = m.use ? m.orders.find(o => o.order_id === m.use) : null;
    return { coupon_no: C, issue_no: m.issue ?? issueNo(i), member_id: m.id, issued_date: kst(m.signup + 1000), expiration_date: kst(m.signup + 90 * DAY),
      used_coupon: used ? "T" : "F", ...(used ? { used_date: used.order_date, related_order_id: used.order_id } : {}) };
  }), ...extraLedger].filter(r => !r.deleted);
  const orders = () => members.flatMap(m => m.orders);
  const up = {
    async getCouponJson(path, p) {
      calls.total++;
      if (path === "/api/coupon-director/coupons") return { coupons: [{ coupon_no: C, coupon_name: "WELCOME", issued_count: String(ledger().length) }] };
      if (path.endsWith("/issues")) {
        if (p.offset > 8000) throw new Error("offset over gateway cap");
        let rows = ledger();
        if (p.member_id) rows = rows.filter(r => r.member_id === p.member_id);
        else calls.ledgerPages++;
        if (p.since_issue_no && since === "ok") rows = rows.filter(r => BigInt(r.issue_no) > BigInt(p.since_issue_no));
        if (failPage !== null && !p.member_id && p.offset === failPage) { failPage = null; return { issues: [] }; } // a page lost once
        return { issues: rows.slice(p.offset, p.offset + p.limit) };
      }
      if (path === "/api/coupon-director/orders/coupons") {
        const m = members.find(x => x.use === p.order_id);
        const o = orders().find(x => x.order_id === p.order_id);
        return { coupons: m ? [{ order_id: o.order_id, order_item_code: `${o.order_id}-01`, coupon_no: C, coupon_value_final: o.actual_order_amount.coupon_discount_price }] : [] };
      }
      const o = orders().find(x => path.endsWith(x.order_id));
      // Claim arrays come only with the claim embed (STEP 07-K-5-R-1: its own read); the items read has none.
      if (o) return { order: p?.embed === CLAIM_EMBED ? { cancellation: [], return: [], refunds: [], ...o } : (({ cancellation, return: r, refunds, ...x }) => x)(o) };
      throw new Error(`unexpected ${path}`);
    },
    async getMemberJson(path, p) {
      calls.total++;
      if (path === "/api/member-director/customers") {
        calls.customers++;
        const m = members.find(x => x.id === p.member_id);
        return { customers: m ? [{ member_id: m.id, created_date: kst(m.signup) }] : [] };
      }
      const s = Date.parse(`${p.start_date}T00:00:00+09:00`), e = Date.parse(`${p.end_date}T23:59:59+09:00`);
      const rows = orders().filter(o => o.member_id === p.member_id && Date.parse(o.order_date) >= s && Date.parse(o.order_date) <= e)
        .map(({ items, ...o }) => o);
      return { orders: rows.slice(p.offset, p.offset + p.limit) };
    }
  };
  return { up, calls, ledger };
}
const store = () => {
  const db = initAnalyticsStore(join(mkdtempSync(join(tmpdir(), "welcome-")), "a.sqlite"));
  return db;
};
const run = (db, up, at, opts = {}) => collectWelcome({ db, up, now: () => at, ...opts });
const many = n => Array.from({ length: n }, (_, i) => ({ id: member(i), signup: T0 + (i % 50) * 3_600_000, orders: [] }));

test("0 members: COMPLETE, empty cohort, rates null (never 0 of 0)", async () => {
  const db = store();
  const r = await run(db, world([]).up, T0 + DAY);
  assert.equal(r.status, "COMPLETE");
  const p = snapshotHistory(db, WELCOME.campaignId, `DAILY:2026-12-20`, CALC_VERSION)[0].payload;
  assert.deepEqual([p.cohort.welcomeIssuedMembers, p.cohort.couponUsageRate, p.cohort.conversionWithinDays[7].conversionRate], [0, null, null]);
  assert.deepEqual(p.allSignupsReference, { value: null, status: "NOT_COLLECTED" });
});

test("1 member: coupon purchase on D+3, refund-free; D+7 decided only after maturity; discount confirmed", async () => {
  const db = store();
  const m = { id: "cust1", signup: T0, orders: [] };
  m.orders.push(order("cust1", T0 + 3 * DAY, { pay: 90000, coupon: 10000 }));
  m.use = m.orders[0].order_id;
  const w = world([m]);
  await run(db, w.up, T0 + 5 * DAY);
  let rec = loadRecords(db)[0];
  assert.deepEqual([rec.couponUsed, rec.firstPurchaseAmount, rec.conversions[7], rec.discountConfirmedSubtotal], [true, 90000, null, 10000]);
  let agg = aggregate(loadRecords(db).map(r => ({ ...r, asOf: new Date(T0 + 5 * DAY).toISOString() })), { from: "2026-12-19", to: "2026-12-31" });
  assert.equal(agg.cohort.conversionWithinDays[7].maturedMembers, 0, "D+7 not matured: not in the denominator");
  // matured later but not re-read yet: undecided, rate null
  agg = aggregate(loadRecords(db).map(r => ({ ...r, asOf: new Date(T0 + 8 * DAY).toISOString() })), { from: "2026-12-19", to: "2026-12-31" });
  assert.deepEqual([agg.cohort.conversionWithinDays[7].undecidedMembers, agg.cohort.conversionWithinDays[7].conversionRate], [1, null]);
  await run(db, w.up, T0 + 8 * DAY);
  rec = loadRecords(db)[0];
  assert.equal(rec.conversions[7], true);
  assert.equal(w.calls.customers, 1, "signup date read once, not every run");
  agg = aggregate(loadRecords(db).map(r => ({ ...r, asOf: new Date(T0 + 8 * DAY).toISOString() })), { from: "2026-12-19", to: "2026-12-31" });
  assert.deepEqual([agg.cohort.conversionWithinDays[7].conversionRate, agg.cohort.couponUserGroup.purchasingMembers, agg.financialStatus, agg.causalLift], [1, 1, "COMPLETE", null]);
  assert.deepEqual([agg.cohort.financial.paidAfterClaimsConfirmedSubtotal, agg.cohort.financial.discountBurdenConfirmedSubtotal, agg.cohort.financial.liveVerification], [90000, 10000, "UNVERIFIED"]);
});

test("cancel and partial claim: canceled order is no purchase; partial claim counts as purchase with amount unverified", async () => {
  const db = store();
  const a = { id: "cust1", signup: T0, orders: [order("cust1", T0 + DAY, { canceled: "T" })] };
  const b = { id: "cust2", signup: T0, orders: [] };
  const o = order("cust2", T0 + DAY, { canceled: "M" });
  o.items.push({ order_item_code: `${o.order_id}-02`, order_status: "C40", payment_amount: "1" });
  b.orders.push(o);
  await run(db, world([a, b]).up, T0 + 10 * DAY);
  const [ra, rb] = loadRecords(db);
  assert.deepEqual([ra.purchaser, ra.conversions[7]], [false, false]);
  assert.deepEqual([rb.purchaser, rb.purchases[0].amount, rb.conversions[7]], [true, null, true]);
  const agg = aggregate(loadRecords(db).map(r => ({ ...r, asOf: new Date(T0 + 10 * DAY).toISOString() })), { from: "2026-12-19", to: "2026-12-19" });
  assert.equal(agg.cohort.nonCouponUserGroup.amountUnverifiedOrders, 1);
});

test("test members and duplicate issues: test2/test1234/test12345 never aggregated; one member with two issues counted once", async () => {
  const db = store();
  const ms = [{ id: "test2", signup: T0, orders: [] }, { id: "test1234", signup: T0, orders: [] }, { id: "test12345", signup: T0, orders: [] },
    { id: "cust1", signup: T0, orders: [] }];
  const w = world(ms, { extraLedger: [{ coupon_no: C, issue_no: issueNo(99), member_id: "cust1", issued_date: kst(T0 + 2000), expiration_date: kst(T0 + 90 * DAY), used_coupon: "F" }] });
  const r = await run(db, w.up, T0 + DAY);
  assert.deepEqual([r.members, r.testMembers, r.duplicateIssues, r.read], [4, 3, 1, 1]);
  const p = snapshotHistory(db, WELCOME.campaignId, "DAILY:2026-12-20", CALC_VERSION)[0].payload;
  assert.equal(p.cohort.welcomeIssuedMembers, 1);
  assert.equal(JSON.stringify(p).includes("cust1"), false, "no member ID in the snapshot");
});

test("missing page and rerun: a lost ledger page makes the run PARTIAL and stores nothing from it; the rerun completes without duplicates", async () => {
  const db = store();
  const w = world(many(300), { failPage: 200 });
  const r1 = await run(db, w.up, T0 + DAY, { maxMembers: 300 });
  assert.equal(r1.status, "PARTIAL");
  assert.ok(r1.reasons.includes("LEDGER_INCOMPLETE"));
  const r2 = await run(db, w.up, T0 + DAY + 60_000, { maxMembers: 300 });
  assert.deepEqual([r2.members, r2.missingFromLedger], [300, 0]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM welcome_members").get().n, 300, "no duplicates after rerun");
});

test("interrupted run: a failure mid-collection writes no member records; the next run reads them", async () => {
  const db = store();
  const w = world(many(5));
  const broken = { ...w.up, async getMemberJson(path, p) { if (path.endsWith("/orders")) throw new Error("network down"); return w.up.getMemberJson(path, p); } };
  await assert.rejects(run(db, broken, T0 + DAY));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM welcome_members WHERE doc IS NOT NULL").get().n, 0);
  const r = await run(db, w.up, T0 + DAY);
  assert.equal(r.read, 5);
});

test("batch limit and incremental: 1,000 members over runs; PARTIAL until all read; later runs read the ledger from the checkpoint only", async () => {
  const db = store();
  const w = world(many(1000));
  const r1 = await run(db, w.up, T0 + DAY, { maxMembers: 400 });
  assert.deepEqual([r1.status, r1.ledgerMode, r1.read, r1.pending], ["PARTIAL", "FULL", 400, 600]);
  await run(db, w.up, T0 + DAY + 1, { maxMembers: 400 });
  const pagesBefore = w.calls.ledgerPages;
  const r3 = await run(db, w.up, T0 + DAY + 2, { maxMembers: 400 });
  assert.deepEqual([r3.ledgerMode, r3.newIssues, w.calls.ledgerPages - pagesBefore], ["INCREMENTAL", 0, 1], "one page from the checkpoint, not 11");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM welcome_members WHERE last_read_at IS NULL").get().n, 0, "every member read once after 3 runs");
  assert.equal(r3.status, "COMPLETE");
});

test("milestone schedule: members are re-read only after a milestone (D+7, 14, 30, 60, 90, 120), not every run", async () => {
  const db = store();
  const w = world(many(10));
  assert.equal((await run(db, w.up, T0 + 3 * DAY)).read, 10);
  assert.equal((await run(db, w.up, T0 + 4 * DAY)).read, 0, "no milestone passed");
  assert.equal((await run(db, w.up, T0 + 9 * DAY)).read, 10, "D+7 passed");
  assert.equal((await run(db, w.up, T0 + 10 * DAY)).read, 0);
});

test("after D+120: non-purchaser CLOSED; purchaser FINAL, a later refund is picked up by the monthly re-read; CLOSED after D+365", async () => {
  const db = store();
  const buyer = { id: "cust1", signup: T0, orders: [order("cust1", T0 + 5 * DAY)] };
  const none = { id: "cust2", signup: T0, orders: [] };
  const w = world([buyer, none]);
  await run(db, w.up, T0 + 125 * DAY);
  let rs = loadRecords(db);
  assert.deepEqual(rs.map(r => r.status), ["FINAL", "CLOSED"]);
  assert.equal(rs[0].conversions[7], true);
  buyer.orders[0].canceled = "T"; // refunded at D+140
  assert.equal((await run(db, w.up, T0 + 140 * DAY)).read, 0, "within 30 days of the last read");
  assert.equal((await run(db, w.up, T0 + 156 * DAY)).read, 1, "monthly re-read of the purchaser only");
  rs = loadRecords(db);
  assert.deepEqual([rs[0].conversions[7], rs[0].purchaser], [false, false], "the cancel changes the conversion after FINAL");
  assert.equal(rs[0].status, "CLOSED", "no purchase left: closed");
  const b2 = { id: "cust3", signup: T0, orders: [order("cust3", T0 + 5 * DAY)] };
  const db2 = store();
  const w2 = world([b2]);
  await run(db2, w2.up, T0 + 125 * DAY);
  await run(db2, w2.up, T0 + 366 * DAY);
  assert.equal(loadRecords(db2)[0].status, "CLOSED", "re-read up to D+365, then closed");
  assert.equal((await run(db2, w2.up, T0 + 400 * DAY)).read, 0);
});

test("8,000 members: ledger fully read within the gateway offset cap", async () => {
  const db = store();
  const r = await run(db, world(many(8000)).up, T0 + DAY, { maxMembers: 1 });
  assert.equal(r.reasons.some(x => x.startsWith("LEDGER")), false);
  assert.deepEqual([r.newIssues, r.members], [8000, 8000]);
});

test("10,000 members: past the offset cap, since_issue_no continues the read when Cafe24 applies it; if not, PARTIAL", async () => {
  const ok = await run(store(), world(many(10000)).up, T0 + DAY, { maxMembers: 1 });
  assert.equal(ok.reasons.some(x => x.startsWith("LEDGER")), false);
  assert.deepEqual([ok.newIssues, ok.members], [10000, 10000]);
  const db = store();
  const bad = await run(db, world(many(10000), { since: "ignored" }).up, T0 + DAY, { maxMembers: 1 });
  assert.equal(bad.status, "PARTIAL");
  assert.ok(bad.reasons.includes("LEDGER_OVER_OFFSET_LIMIT"));
  assert.equal(bad.members, 0, "nothing stored from an unverified read");
});

test("since_issue_no not applied but within the offset range: falls back to the full read (reconciliation); a deleted issue is reported", async () => {
  const db = store();
  const ms = many(50);
  const w = world(ms, { since: "ignored" });
  await run(db, w.up, T0 + DAY);
  ms.push({ id: "cust50", signup: T0 + 2 * DAY, orders: [] });
  const r = await run(db, w.up, T0 + 3 * DAY);
  assert.deepEqual([r.ledgerMode, r.newIssues, r.status === "PARTIAL"], ["FULL_RECONCILE", 1, false]);
  ms[0].issue = "6087999999999999999"; ms[0].deleted = true; // issue removed from the ledger
  const w2 = world(ms);
  const r2 = await run(db, w2.up, T0 + 4 * DAY);
  assert.ok(r2.reasons.includes("STORED_ISSUE_MISSING_FROM_LEDGER"));
});

// Ledger view without some issue numbers (e.g. recalled by the admin): issued_count and every page drop them.
const without = (up, gone) => ({ ...up, async getCouponJson(path, p) {
  const b = await up.getCouponJson(path, path.endsWith("/issues") ? { ...p, offset: 0, limit: 1e6 } : p);
  if (b.coupons) return { coupons: b.coupons.map(c => ({ ...c, issued_count: String(Number(c.issued_count) - gone.size) })) };
  if (b.issues) return { issues: b.issues.filter(r => !gone.has(r.issue_no)).slice(p.offset, p.offset + p.limit) };
  return b;
} });

test("defect A: a stored issue removed from the ledger is marked missing (kept), new members keep being stored, later runs go back to incremental", async () => {
  const db = store();
  const ms = many(3);
  await run(db, world(ms).up, T0 + DAY);
  ms.push({ id: "cust3", signup: T0 + 2 * DAY, orders: [] });
  const gone = new Set([issueNo(0)]);
  const w = world(ms);
  const r1 = await run(db, without(w.up, gone), T0 + 3 * DAY);
  assert.deepEqual([r1.ledgerMode, r1.inserted, r1.members, r1.storedIssues, r1.missingFromLedger, r1.issuedCount], ["FULL_RECONCILE", 1, 4, 4, 1, 3],
    "cumulative stored issues 4, current ledger 3, one missing");
  assert.equal(r1.status, "UNVERIFIED", "missing issue: reported, not PARTIAL (a complete read)");
  assert.ok(r1.reasons.includes("STORED_ISSUE_MISSING_FROM_LEDGER"));
  const row = db.prepare("SELECT issues FROM welcome_members WHERE member_id = 'cust0'").get();
  assert.equal(JSON.parse(row.issues)[0].missing, true, "history kept, only marked");
  ms.push({ id: "cust4", signup: T0 + 4 * DAY, orders: [] });
  const r2 = await run(db, without(w.up, gone), T0 + 5 * DAY);
  assert.deepEqual([r2.ledgerMode, r2.inserted, r2.members, r2.missingFromLedger], ["INCREMENTAL", 1, 5, 1], "repeated runs: incremental again, no reconcile loop");
  const r3 = await run(db, without(w.up, gone), T0 + 9 * DAY);
  assert.deepEqual([r3.due, r3.read], [3, 3], "cust1-3 past D+7 are read; the missing-only cust0 is not due and blocks nobody");
});

test("defect A: a missing issue that reappears is unmarked, never stored twice", async () => {
  const db = store();
  const ms = many(3);
  const w = world(ms);
  await run(db, w.up, T0 + DAY);
  await run(db, without(w.up, new Set([issueNo(1)])), T0 + 2 * DAY);
  const r = await run(db, w.up, T0 + 3 * DAY);
  assert.deepEqual([r.ledgerMode, r.reappeared, r.missingFromLedger, r.storedIssues, r.inserted], ["FULL_RECONCILE", 1, 0, 3, 0]);
  assert.equal(JSON.parse(db.prepare("SELECT issues FROM welcome_members WHERE member_id = 'cust1'").get().issues).length, 1);
});

test("defect A: a transient API failure or short read is not a missing issue: nothing marked, nothing stored", async () => {
  const db = store();
  const ms = many(250);
  await run(db, world(ms).up, T0 + DAY, { maxMembers: 1000 });
  ms.push({ id: "cust250", signup: T0 + 2 * DAY, orders: [] });
  // since_issue_no not applied, and the page at offset 100 comes back empty on every read: the full read is short
  const base = world(ms, { since: "ignored" }).up;
  const lossy = { ...base, async getCouponJson(path, p) { return path.endsWith("/issues") && !p.member_id && p.offset === 100 ? { issues: [] } : base.getCouponJson(path, p); } };
  const r = await run(db, lossy, T0 + 3 * DAY, { maxMembers: 1000 });
  assert.deepEqual([r.status, r.missingFromLedger, r.inserted, r.members], ["PARTIAL", 0, 0, 250]);
  assert.ok(r.reasons.includes("LEDGER_INCOMPLETE"));
  const failing = { ...world(ms).up, async getCouponJson(path, p) { if (path.endsWith("/issues") && !p.member_id) throw new ToolError("UPSTREAM_UNAVAILABLE", "down"); return world(ms).up.getCouponJson(path, p); } };
  await assert.rejects(run(db, failing, T0 + 4 * DAY));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM welcome_members").get().n, 250);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM welcome_members WHERE issues LIKE '%missing%'").get().n, 0);
});

test("defect B: undecided at D+120 stays OPEN (null, never false), is re-read monthly and recovers when decided", async () => {
  const db = store();
  const m = { id: "cust1", signup: T0, orders: [] };
  const o = order("cust1", T0 + 5 * DAY);
  o.items[0].order_status = "X99"; // unknown status: undecided
  m.orders.push(o);
  const w = world([m]);
  await run(db, w.up, T0 + 125 * DAY);
  let rec = loadRecords(db)[0];
  assert.deepEqual([rec.status, rec.conversions[7], rec.purchaser], ["OPEN", null, null]);
  assert.equal((await run(db, w.up, T0 + 140 * DAY)).read, 0, "not within 30 days");
  o.items[0].order_status = "N40";
  assert.equal((await run(db, w.up, T0 + 156 * DAY)).read, 1, "monthly re-read");
  rec = loadRecords(db)[0];
  assert.deepEqual([rec.status, rec.conversions[7]], ["FINAL", true]);
});

test("defect B: still undecided at D+365 ends as UNDECIDED_CLOSED (apart from CLOSED), conversions stay null, no more reads", async () => {
  const db = store();
  const m = { id: "cust1", signup: T0, orders: [] };
  const o = order("cust1", T0 + 5 * DAY);
  o.items[0].order_status = "X99";
  m.orders.push(o);
  const w = world([m, { id: "cust2", signup: T0, orders: [] }]);
  await run(db, w.up, T0 + 125 * DAY);
  const r = await run(db, w.up, T0 + 366 * DAY);
  const rec = loadRecords(db).find(x => x.memberId === "cust1");
  assert.deepEqual([rec.status, rec.conversions[7]], ["UNDECIDED_CLOSED", null]);
  assert.deepEqual(r.byStatus, { OPEN: 0, FINAL: 0, CLOSED: 1, UNDECIDED_CLOSED: 1 });
  assert.equal((await run(db, w.up, T0 + 400 * DAY)).read, 0);
});

test("periods: months add up to the quarter and the year for counts; rates recomputed from numerator/denominator", () => {
  const recs = [];
  const asOf = "2028-01-01T00:00:00.000Z";
  const days = ["2027-01-05", "2027-02-10", "2027-02-11", "2027-03-30", "2027-07-01"];
  days.forEach((d, i) => recs.push({ memberId: `m${i}`, classification: "CUSTOMER", measurable: true, signupAt: `${d}T03:00:00.000Z`, asOf,
    couponUsed: i % 2 === 0, conversions: { 7: i < 2, 14: i < 2, 30: i < 3, 60: i < 3, 90: i < 3 }, purchaser: i < 3,
    purchases: i < 3 ? [{ at: `${d}T05:00:00.000Z`, amount: 1000 * (i + 1), coupon: i % 2 === 0 }] : [], firstPurchaseAt: i < 3 ? `${d}T05:00:00.000Z` : null,
    firstPurchaseAmount: i < 3 ? 1000 * (i + 1) : null, repeatCount: i < 3 ? 0 : null, discountConfirmedSubtotal: 0, discountUnconfirmedUses: 0 }));
  recs.push({ memberId: "test2", classification: "TEST", measurable: true, signupAt: "2027-01-06T00:00:00.000Z", asOf, couponUsed: true, conversions: { 7: true }, purchases: [] });
  const of = r => aggregate(recs, r);
  const months = ["2027-01-15", "2027-02-15", "2027-03-15"].map(d => of(periodRange("month", d)));
  const q = of(periodRange("quarter", "2027-02-15"));
  const y = of(periodRange("year", "2027-06-01"));
  const s = (xs, f) => xs.reduce((a, x) => a + f(x), 0);
  assert.equal(s(months, m => m.cohort.welcomeIssuedMembers), q.cohort.welcomeIssuedMembers);
  assert.equal(s(months, m => m.cohort.conversionWithinDays[30].convertedMembers), q.cohort.conversionWithinDays[30].convertedMembers);
  assert.equal(s(months, m => m.transaction.paidAmountConfirmedSubtotal), q.transaction.paidAmountConfirmedSubtotal);
  assert.equal(q.cohort.conversionWithinDays[7].conversionRate, 2 / 4, "pooled 2/4, not the mean of monthly rates (1, 0.5, 0)");
  assert.equal(y.cohort.welcomeIssuedMembers, 5, "test member excluded");
  assert.deepEqual(of({ from: "2027-02-10", to: "2027-02-10" }).cohort.welcomeIssuedMembers, 1, "custom range");
});

test("store: the welcome table is added to the existing analytics store, no other table changed", () => {
  const db = store();
  const before = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
  return run(db, world([]).up, T0).then(() => {
    const after = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
    assert.deepEqual(after.filter(n => !before.includes(n)), ["welcome_members"]);
    assert.ok(db instanceof DatabaseSync);
  });
});

// ---- STEP 07-J-6: first purchase vs coupon use vs financial fields ----------------------------------------------
const aggAt = (db, at) => aggregate(loadRecords(db).map(r => ({ ...r, asOf: new Date(at).toISOString() })), { from: "2026-12-19", to: "2026-12-31" }).cohort;

test("07-J-6 0 issued members: coupon orders 0 (COMPLETE), first purchase rate null (NO_MEMBERS)", async () => {
  const db = store();
  await run(db, world([]).up, T0 + DAY);
  const c = aggAt(db, T0 + DAY);
  assert.deepEqual(c.firstPurchaseRateToDate, { firstPurchaseMembers: 0, members: 0, undecidedMembers: 0, rate: null, status: "NO_MEMBERS" });
  assert.deepEqual(c.couponOrderPaid, { orders: 0, shippingIncluded: true, paidAmountConfirmedSubtotal: 0, amountUnverifiedOrders: 0,
    attributionUnverifiedOrders: 0, usesWithoutAttributedOrder: 0, status: "COMPLETE" });
});

test("07-J-6 3 members, 1 first purchase 174,000 without coupon, 0 coupon use: first purchase only, coupon 0", async () => {
  const db = store();
  const ms = many(3);
  ms[1].orders.push(order(ms[1].id, T0 + 2 * 3_600_000, { pay: 174000 }));
  await run(db, world(ms).up, T0 + DAY);
  const c = aggAt(db, T0 + DAY);
  assert.deepEqual([c.firstPurchaseMembers, c.firstPurchaseAmountConfirmedSubtotal, c.couponUsers, c.couponUsageRate], [1, 174000, 0, 0]);
  assert.deepEqual(c.firstPurchaseRateToDate, { firstPurchaseMembers: 1, members: 3, undecidedMembers: 0, rate: 1 / 3, status: "COMPLETE" });
  assert.equal(c.couponOrderPaid.orders, 0);
  assert.equal(c.couponOrderPaid.paidAmountConfirmedSubtotal, 0);
  assert.equal(c.couponOrderPaid.status, "COMPLETE");
  assert.equal(c.discountConfirmedSubtotal, 0);
  assert.equal(c.conversionWithinDays[7].conversionRate, null, "D+n unchanged: D+7 not matured");
});

test("07-J-6 only the WELCOME coupon order counts: the user's other order, other coupons' orders and test members are out", async () => {
  const db = store();
  const user = { id: "cust1", signup: T0, orders: [] };
  user.orders.push(order("cust1", T0 + 3_600_000, { pay: 90000, coupon: 10000 }), order("cust1", T0 + 7_200_000, { pay: 50000 }));
  user.use = user.orders[0].order_id;
  const other = { id: "cust2", signup: T0, orders: [order("cust2", T0 + 3_600_000, { pay: 70000, coupon: 7000 })] };
  const tester = { id: "test2", signup: T0, orders: [order("test2", T0 + 3_600_000, { pay: 30000, coupon: 3000 })] };
  tester.use = tester.orders[0].order_id;
  const w = world([user, other, tester]);
  const base = w.up.getCouponJson;
  w.up.getCouponJson = async (path, p) => path === "/api/coupon-director/orders/coupons" && p.order_id === other.orders[0].order_id
    ? { coupons: [{ order_id: p.order_id, order_item_code: `${p.order_id}-01`, coupon_no: "6000000000000000001", coupon_value_final: "7000" }] }
    : base(path, p);
  await run(db, w.up, T0 + DAY);
  const c = aggAt(db, T0 + DAY);
  assert.equal(c.welcomeIssuedMembers, 2, "test member not aggregated");
  assert.deepEqual([c.couponOrderPaid.orders, c.couponOrderPaid.paidAmountConfirmedSubtotal, c.couponOrderPaid.status], [1, 90000, "COMPLETE"]);
  assert.equal(c.discountConfirmedSubtotal, 10000, "coupon discount kept apart from the paid amount");
  assert.equal(c.couponUsers, 1);
  assert.equal(c.firstPurchaseRateToDate.firstPurchaseMembers, 2, "first purchase counts any order, coupon or not");
});

test("07-J-6 partial claim, full cancel and unread order: never 0, PARTIAL with unverified counts", async () => {
  const db = store();
  const part = { id: "cust1", signup: T0, orders: [order("cust1", T0 + 3_600_000, { pay: 90000, coupon: 10000 })] };
  part.orders[0].canceled = "M";
  part.orders[0].items.push({ order_item_code: `${part.orders[0].order_id}-02`, order_status: "R40", payment_amount: "10000" });
  part.use = part.orders[0].order_id;
  const cancel = { id: "cust2", signup: T0, orders: [order("cust2", T0 + 3_600_000, { pay: 80000, coupon: 8000, canceled: "T" })] };
  cancel.use = cancel.orders[0].order_id;
  const w = world([part, cancel]);
  await run(db, w.up, T0 + DAY);
  const c = aggAt(db, T0 + DAY);
  assert.equal(c.couponOrderPaid.orders, 1, "the partially claimed order is a coupon purchase; the canceled one is not");
  assert.equal(c.couponOrderPaid.amountUnverifiedOrders, 1);
  assert.equal(c.couponOrderPaid.paidAmountConfirmedSubtotal, 0);
  assert.equal(c.couponOrderPaid.usesWithoutAttributedOrder, 1, "the canceled order's use has no purchase");
  assert.equal(c.couponOrderPaid.status, "PARTIAL");
  // an order whose detail cannot be read: purchase undecided, rate null
  const db2 = store();
  const u = { id: "cust3", signup: T0, orders: [order("cust3", T0 + 3_600_000, { pay: 60000 })] };
  const w2 = world([u]);
  const base = w2.up.getCouponJson;
  w2.up.getCouponJson = async (path, p) => { if (path.endsWith(u.orders[0].order_id)) throw new ToolError("UPSTREAM_UNAVAILABLE", "down"); return base(path, p); };
  await run(db2, w2.up, T0 + DAY);
  const c2 = aggAt(db2, T0 + DAY);
  assert.deepEqual([c2.firstPurchaseRateToDate.rate, c2.firstPurchaseRateToDate.status, c2.firstPurchaseRateToDate.undecidedMembers], [null, "PARTIAL", 1]);
});

test("07-J-6 pure aggregate: undecided usage, duplicate order rows and old records without the new fields", () => {
  const asOf = "2026-12-21T00:00:00.000Z";
  const rec = (x = {}) => ({ classification: "CUSTOMER", signupAt: "2026-12-19T10:00:00.000Z", issuedAt: "2026-12-19T10:00:00.000Z", measurable: true, asOf, conversions: {}, ...x });
  const c = aggregate([rec({ couponUsed: null, purchaser: null })], { from: "2026-12-19", to: "2026-12-31" }).cohort;
  assert.deepEqual([c.couponUsageRate, c.couponUsageUndecided, c.couponOrderPaid.status, c.firstPurchaseRateToDate.status], [null, 1, "PARTIAL", "PARTIAL"]);
  // an old record (no couponUseCount) that used the coupon but has no attributed purchase stays PARTIAL
  const old = aggregate([rec({ couponUsed: true, purchaser: false, purchases: [] })], { from: "2026-12-19", to: "2026-12-31" }).cohort;
  assert.deepEqual([old.couponOrderPaid.usesWithoutAttributedOrder, old.couponOrderPaid.status], [1, "PARTIAL"]);
});

test("07-J-6 memberRecord: a repeated order row is one purchase", async () => {
  const { memberRecord } = await import("../scripts/welcome-performance.mjs");
  const o = { orderId: "20261220-0000001", at: T0 + 3_600_000, state: "VALID", amount: 90000, attribution: "CAMPAIGN_COUPON_ORDER" };
  const r = memberRecord({ memberId: "cust1", issueNos: ["1"], signupAt: new Date(T0).toISOString(), asOf: new Date(T0 + DAY).toISOString(),
    crm: { orders: [o, { ...o }], historyComplete: true, purchaser: true, first: o, repeats: [] },
    issues: [{ issueNo: "1", usage: "USED", order: "VALID", detail: "CONFIRMED", discount: 10000 }],
    ledgerRows: [{ issue_no: "1", issued_date: new Date(T0 + 1000).toISOString(), used_date: new Date(T0 + 3_600_000).toISOString() }] });
  assert.equal(r.purchases.length, 1);
  assert.equal(r.couponUseCount, 1);
  const c = aggregate([{ ...r, classification: "CUSTOMER", asOf: new Date(T0 + DAY).toISOString() }], { from: "2026-12-19", to: "2026-12-31" }).cohort;
  assert.deepEqual([c.couponOrderPaid.orders, c.couponOrderPaid.paidAmountConfirmedSubtotal, c.couponOrderPaid.status], [1, 90000, "COMPLETE"]);
});

// ---- STEP 07-K-5: coupon order financial figures ------------------------------------------------------------------
import { couponOrderFinance, mergeCouponOrders, orderHash } from "../scripts/welcome-performance.mjs";
import { CLAIM_EMBED } from "../scripts/coupon-read-api.mjs";
// Initial discount as STEP 3 confirms it (07-K-5-R-1: couponOrderFinance takes the value, it parses no coupon row).
const discOf = o => Number(o.initial_order_amount.coupon_discount_price);
// A claim-embed read of an order with no claim: empty claim arrays.
const claimFree = o => Object.assign(o, { cancellation: [], return: [], refunds: [] });
const AT = new Date(T0 + 30 * DAY).toISOString();
const RANGE = { from: "2026-12-19", to: "2026-12-31" };
const rowsFor = (o, value = o.initial_order_amount.coupon_discount_price, no = C) => [{ order_id: o.order_id, order_item_code: o.items[0].order_item_code, coupon_no: no, coupon_value_final: value }];
// Partial claim: 2 items (60,000 kept + 40,000 canceled), 90,000 paid after a 10,000 coupon; 36,000 refunded, 4,000 coupon returned.
const partial = ({ refundStatus = "T", refund = "36000", undone = "F", claimStatus = "C40", refunds = true } = {}) => {
  const o = order("cust9", T0 + DAY, { pay: 90000, canceled: "M", coupon: 10000 });
  o.items = [{ order_item_code: `${o.order_id}-01`, order_status: "N40" }, { order_item_code: `${o.order_id}-02`, order_status: claimStatus }];
  o.actual_order_amount = { payment_amount: "54000", coupon_discount_price: "6000" };
  o.cancellation = [{ claim_code: "C1", undone, coupon_discount_amount: "-4000" }];
  o.return = [];
  if (refunds) o.refunds = [{ refund_code: "R1", status: refundStatus, refund_amount: refund }];
  return o;
};
const full = () => {
  const o = order("cust9", T0 + DAY, { pay: 90000, canceled: "T", status: "C40", coupon: 10000 });
  // R-5-B: a completed full cancel leaves 0 actual payment and 0 actual coupon discount (live full cancel, 2026-12-28).
  // The claim's coupon discount is negative, as Cafe24 sends it.
  Object.assign(o, { actual_order_amount: { payment_amount: "0", coupon_discount_price: "0" },
    cancellation: [{ claim_code: "C1", undone: "F", coupon_discount_amount: "-10000" }], return: [], refunds: [{ status: "T", refund_amount: "90000" }] });
  return o;
};
const rec = (couponOrders, extra = {}) => ({ memberId: "cust9", classification: "CUSTOMER", signupAt: new Date(T0).toISOString(), issuedAt: new Date(T0).toISOString(),
  measurable: true, couponUsed: true, couponUseCount: 1, couponUseUnlinked: 0, purchases: [], conversions: {}, asOf: AT, couponOrders, ...extra });
const fin = (...records) => aggregate(records, RANGE).cohort.financial;

test("K-5 #1 non-coupon first purchase, then a coupon repeat: first purchase and coupon order stay apart", async () => {
  const db = store();
  const m = { id: "cust1", signup: T0, orders: [order("cust1", T0 + DAY, { pay: 100000 }), order("cust1", T0 + 3 * DAY, { pay: 90000, coupon: 10000 })] };
  m.use = m.orders[1].order_id;
  await run(db, world([m]).up, T0 + 5 * DAY);
  const agg = aggregate(loadRecords(db).map(r => ({ ...r, asOf: new Date(T0 + 5 * DAY).toISOString() })), RANGE);
  assert.deepEqual([agg.cohort.firstPurchaseAmountConfirmedSubtotal, agg.cohort.couponOrderPaid.paidAmountConfirmedSubtotal], [100000, 90000]);
  const f = agg.cohort.financial;
  assert.deepEqual([f.historicalCouponOrders, f.validCouponOrders, f.paidAfterClaimsConfirmedSubtotal, f.discountBurdenConfirmedSubtotal, f.status], [1, 1, 90000, 10000, "COMPLETE"]);
  assert.equal(loadRecords(db)[0].couponOrders[0].hash, orderHash(m.use), "order kept as a hash only");
  assert.ok(!JSON.stringify(loadRecords(db)).includes(m.use), "no order ID stored");
});

test("K-5 #2 ledger and order coupon rows disagree: UNVERIFIED, no confirmed discount", async () => {
  const db = store();
  const m = { id: "cust1", signup: T0, orders: [order("cust1", T0 + DAY, { pay: 90000, coupon: 10000 })] };
  m.use = m.orders[0].order_id;
  const w = world([m]);
  const get = w.up.getCouponJson;
  w.up.getCouponJson = async (path, p) => path === "/api/coupon-director/orders/coupons"
    ? { coupons: rowsFor(m.orders[0], "10000", "9999999999") } : get(path, p);
  await run(db, w.up, T0 + 5 * DAY);
  const agg = aggregate(loadRecords(db).map(r => ({ ...r, asOf: new Date(T0 + 5 * DAY).toISOString() })), RANGE);
  assert.equal(agg.cohort.financial.status, "UNVERIFIED");
  assert.equal(agg.financialStatus, "UNVERIFIED");
  assert.equal(agg.cohort.financial.discountBurdenConfirmedSubtotal, null, "nothing confirmed: no figure, not 0");
});

test("K-5 #3 coupon discount unknown: paid confirmed, discount null, PARTIAL", () => {
  const o = claimFree(order("cust9", T0 + DAY, { pay: 90000, coupon: 10000 }));
  const e = couponOrderFinance(o, null);
  assert.deepEqual([e.state, e.paid, e.discount, e.initialDiscount], ["VALID", 90000, null, null]);
  const f = fin(rec([{ hash: "h", ...e }]));
  assert.deepEqual([f.status, f.paidAfterClaimsConfirmedSubtotal, f.discountBurdenUnconfirmedOrders], ["PARTIAL", 90000, 1]);
});

test("K-5 #4 partial refund complete: paid = initial - refund, discount = initial - claimed coupon discount", () => {
  const o = partial();
  const e = couponOrderFinance(o, discOf(o));
  assert.deepEqual([e.state, e.initialPaid, e.paid, e.initialDiscount, e.discount, e.reason], ["PARTIAL_CLAIM", 90000, 54000, 10000, 6000, null]);
  const f = fin(rec([{ hash: "h", ...e }]));
  assert.deepEqual([f.partialClaimOrders, f.validCouponOrders, f.paidAfterClaimsConfirmedSubtotal, f.discountBurdenConfirmedSubtotal, f.status], [1, 1, 54000, 6000, "COMPLETE"]);
});

test("K-5 #5 full refund complete: 0 paid, 0 discount, kept in history, out of valid orders and members", () => {
  const o = full();
  const e = couponOrderFinance(o, discOf(o));
  assert.deepEqual([e.state, e.paid, e.discount, e.initialDiscount], ["FULL_CLAIM", 0, 0, 10000]);
  const f = fin(rec([{ hash: "h", ...e }]));
  assert.deepEqual([f.historicalCouponOrders, f.historicalCouponMembers, f.validCouponOrders, f.validCouponMembers, f.fullClaimOrders, f.status], [1, 1, 0, 0, 1, "COMPLETE"]);
});

test("K-5 #6 coupon restored after a full cancel and used again: old order 0, new order counted, no double count", async () => {
  const db = store();
  const a = order("cust1", T0 + DAY, { pay: 90000, coupon: 10000 });
  const m = { id: "cust1", signup: T0, orders: [a], use: a.order_id };
  const w = world([m]);
  await run(db, w.up, T0 + 2 * DAY);
  assert.equal(loadRecords(db)[0].couponOrders[0].state, "VALID");
  // A fully canceled and refunded; the coupon comes back and is used on B.
  Object.assign(a, full(), { order_id: a.order_id, member_id: "cust1", order_date: a.order_date });
  a.items = [{ order_item_code: `${a.order_id}-01`, order_status: "C40" }];
  const b = order("cust1", T0 + 6 * DAY, { pay: 45000, coupon: 5000 });
  m.orders.push(b);
  m.use = b.order_id;
  await run(db, w.up, T0 + 8 * DAY);
  const orders = loadRecords(db)[0].couponOrders;
  assert.deepEqual(orders.map(e => [e.linked, e.state]), [[false, "FULL_CLAIM"], [true, "VALID"]]);
  const f = aggregate(loadRecords(db).map(r => ({ ...r, asOf: new Date(T0 + 8 * DAY).toISOString() })), RANGE).cohort.financial;
  assert.deepEqual([f.historicalCouponOrders, f.validCouponOrders, f.validCouponMembers, f.fullClaimOrders, f.paidAfterClaimsConfirmedSubtotal, f.discountBurdenConfirmedSubtotal],
    [2, 1, 1, 1, 45000, 5000]);
  await run(db, w.up, T0 + 15 * DAY); // re-collection: same orders, no duplicate
  assert.equal(loadRecords(db)[0].couponOrders.length, 2);
});

test("K-5 #7 refund in progress: not a refund; amounts null, order still valid, PARTIAL", () => {
  const o = partial({ refundStatus: "F" });
  const e = couponOrderFinance(o, discOf(o));
  assert.deepEqual([e.state, e.paid, e.discount, e.reason], ["CLAIM_IN_PROGRESS", null, null, "CLAIM_NOT_COMPLETE"]);
  const c = full();
  c.refunds[0].status = "F";
  assert.deepEqual([couponOrderFinance(c, discOf(c)).state, couponOrderFinance(c, discOf(c)).paid], ["CLAIM_IN_PROGRESS", null], "canceled T but refund not done");
  const f = fin(rec([{ hash: "h", ...e }]));
  assert.deepEqual([f.validCouponOrders, f.claimInProgressOrders, f.status], [1, 1, "PARTIAL"]);
});

test("K-5 #8 refund amount mismatch: paid null, discount judged on its own", () => {
  const o = partial({ refund: "30000" });
  const e = couponOrderFinance(o, discOf(o));
  assert.deepEqual([e.state, e.paid, e.discount, e.reason], ["PARTIAL_CLAIM", null, 6000, "REFUND_AMOUNT_MISMATCH"]);
  assert.equal(fin(rec([{ hash: "h", ...e }])).status, "PARTIAL");
});

test("K-5 #9 claim withdrawn: amounts null", () => {
  const o = partial({ undone: "T" });
  const e = couponOrderFinance(o, discOf(o));
  assert.deepEqual([e.paid, e.discount, e.reason], [null, null, "CLAIM_WITHDRAWN"]);
});

test("K-5 regressions: missing refund fields, point incentive apart, test members out, merge keeps history", () => {
  const o = partial({ refunds: false });
  assert.deepEqual([couponOrderFinance(o, discOf(o)).paid, couponOrderFinance(o, discOf(o)).reason], [null, "CLAIM_DETAIL_UNREAD"]);
  assert.equal(couponOrderFinance(null, null).state, "UNREAD");
  const v = claimFree(order("cust9", T0 + DAY, { pay: 90000, coupon: 10000 }));
  v.actual_order_amount.point_incentive_amount = "900";
  const e = couponOrderFinance(v, discOf(v));
  const f = fin(rec([{ hash: "h", ...e }]), rec([{ hash: "t", ...e }], { classification: "TEST" }));
  assert.deepEqual([f.pointIncentiveSubtotal, f.discountBurdenConfirmedSubtotal, f.historicalCouponOrders], [900, 10000, 1], "적립 예정액 apart; test member out");
  assert.deepEqual(mergeCouponOrders([{ hash: "a", state: "FULL_CLAIM" }], [{ hash: "b", state: "VALID" }, { hash: "b", state: "VALID" }]).map(x => [x.hash, x.linked]), [["a", false], ["b", true]]);
  assert.equal(fin(rec([{ hash: "h", ...e }], { couponUseUnlinked: 1 })).status, "UNVERIFIED", "a use without a linked order");
});

// ---- STEP 07-K-5-R-5-B: unconfirmed is null (not 0); full and partial claims need their own source -----------------
const v2o = (hash, paid, disc, state = "VALID") => ({ hash, current: true, state, initialPaid: paid, paid, paidExShipping: paid, initialDiscount: disc, discount: disc, pointIncentive: 0 });
const v1rec = memberId => { const { couponOrders: _, couponUseUnlinked: __, ...r } = rec([], { memberId, purchases: [{ at: new Date(T0 + DAY).toISOString(), amount: 90000, coupon: true }] }); return r; };
const money = f => [f.initialPaidConfirmedSubtotal, f.paidAfterClaimsConfirmedSubtotal, f.paidExShippingConfirmedSubtotal, f.initialDiscountConfirmedSubtotal, f.discountBurdenConfirmedSubtotal];

test("R-5-B ①: v1-only coupon members: every confirmed figure null, counts null, no guessed order count", () => {
  const f = fin(v1rec("a"), v1rec("b"));
  assert.deepEqual(money(f), [null, null, null, null, null]);
  assert.deepEqual([f.validCouponOrders, f.validCouponMembers, f.membersWithoutFinance, f.paidAfterClaimsUnconfirmedOrders, f.discountBurdenUnconfirmedOrders, f.status],
    [null, null, 2, 0, 0, "UNVERIFIED"], "v1 members stay in membersWithoutFinance, never added to the order counts");
});

test("R-5-B ①: v1 and v2 mixed: the confirmed v2 subtotal stays, the v1 member is its own indicator", () => {
  const f = fin(v1rec("a"), rec([v2o("h", 81000, 9000)], { memberId: "b" }));
  assert.deepEqual(money(f), [81000, 81000, 81000, 9000, 9000]);
  assert.deepEqual([f.membersWithoutFinance, f.paidAfterClaimsUnconfirmedOrders, f.validCouponOrders, f.status], [1, 0, null, "UNVERIFIED"]);
});

test("R-5-B ①: attribution undecided only: null figures and null counts; indicators not double-counted", () => {
  const r = fin(rec([], { memberId: "a", couponUsed: null, couponUseCount: 0 }), rec([], { memberId: "b", couponUseUnlinked: 1 }),
    rec([], { memberId: "c", couponUseCount: 0, couponUsed: false, purchases: [{ at: new Date(T0 + DAY).toISOString(), amount: 50000, coupon: null }] }));
  const all = aggregate([rec([], { memberId: "a", couponUsed: null, couponUseCount: 0 }), rec([], { memberId: "b", couponUseUnlinked: 1 }),
    rec([], { memberId: "c", couponUseCount: 0, couponUsed: false, purchases: [{ at: new Date(T0 + DAY).toISOString(), amount: 50000, coupon: null }] })], RANGE).cohort;
  assert.deepEqual(money(r), [null, null, null, null, null]);
  assert.deepEqual([r.validCouponOrders, r.validCouponMembers, r.paidAfterClaimsUnconfirmedOrders, r.status], [null, null, 0, "UNVERIFIED"]);
  // One use without an attributed order (b) and one undecided purchase (c): each counted once, in its own indicator.
  assert.deepEqual([all.couponOrderPaid.usesWithoutAttributedOrder, all.couponOrderPaid.attributionUnverifiedOrders], [1, 1]);
});

test("R-5-B ①: real 0 stays 0: no-use members, and a full refund confirmed by its source", () => {
  assert.deepEqual(money(fin(rec([], { memberId: "a", couponUsed: false, couponUseCount: 0 }), rec([], { memberId: "b", couponUsed: false, couponUseCount: 0 }))), [0, 0, 0, 0, 0]);
  const e = couponOrderFinance(full(), 10000);
  const f = fin(rec([{ hash: "h", ...e }]));
  assert.deepEqual([f.paidAfterClaimsConfirmedSubtotal, f.paidExShippingConfirmedSubtotal, f.discountBurdenConfirmedSubtotal, f.status], [0, 0, 0, "COMPLETE"]);
});

test("R-5-B ③: full cancel: paid 0 only when refunds equal the initial payment and the actual payment is 0", () => {
  const p = (mut = o => o) => { const e = couponOrderFinance(mut(full()), 10000); return [e.state, e.paid, e.paidExShipping, e.discount, e.reason]; };
  assert.deepEqual(p(), ["FULL_CLAIM", 0, 0, 0, null], "90,000 of 90,000 refunded");
  assert.deepEqual(p(o => ({ ...o, refunds: [{ status: "T", refund_amount: "50000" }] })), ["FULL_CLAIM", null, null, 0, "REFUND_AMOUNT_MISMATCH"], "50,000 of 90,000");
  assert.deepEqual(p(o => ({ ...o, refunds: [{ status: "T" }] })), ["FULL_CLAIM", null, null, 0, "REFUND_AMOUNT_MISMATCH"], "refund amount missing");
  assert.deepEqual(p(o => ({ ...o, refunds: [{ status: "T", refund_amount: "40000" }, { status: "T", refund_amount: "40000" }] })), ["FULL_CLAIM", null, null, 0, "REFUND_AMOUNT_MISMATCH"], "refunds add up to 80,000");
  assert.deepEqual(p(o => ({ ...o, actual_order_amount: { payment_amount: "40000", coupon_discount_price: "0" } })), ["FULL_CLAIM", null, null, 0, "REFUND_AMOUNT_MISMATCH"], "actual payment not 0");
});

test("R-5-B ③: full cancel: discount 0 only with claims whose coupon discount equals the initial and 0 actual; paid and discount apart", () => {
  const p = (mut = o => o) => { const e = couponOrderFinance(mut(full()), 10000); return [e.state, e.paid, e.discount, e.reason]; };
  assert.deepEqual(p(o => ({ ...o, cancellation: [], return: [] })), ["FULL_CLAIM", 0, null, "COUPON_DISCOUNT_UNCONFIRMED"], "no claim record: paid only");
  assert.deepEqual(p(o => ({ ...o, cancellation: [{ undone: "F", coupon_discount_amount: "-3000" }] })), ["FULL_CLAIM", 0, null, "COUPON_DISCOUNT_UNCONFIRMED"], "claimed 3,000 of 10,000");
  assert.deepEqual(p(o => ({ ...o, actual_order_amount: { payment_amount: "0", coupon_discount_price: "10000" } })), ["FULL_CLAIM", 0, null, "COUPON_DISCOUNT_UNCONFIRMED"], "actual coupon discount left");
  assert.deepEqual(p(o => ({ ...o, refunds: [{ status: "T", refund_amount: "50000" }] })), ["FULL_CLAIM", null, 0, "REFUND_AMOUNT_MISMATCH"], "discount only");
  const f = fin(rec([{ hash: "h", ...couponOrderFinance({ ...full(), cancellation: [], return: [] }, 10000) }]));
  assert.deepEqual([f.paidAfterClaimsConfirmedSubtotal, f.discountBurdenConfirmedSubtotal, f.discountBurdenUnconfirmedOrders, f.validCouponOrders, f.status], [0, null, 1, 0, "PARTIAL"]);
});

test("R-5-B ③: partial cancel: discount needs a claim and must equal the actual coupon discount; paid check unchanged", () => {
  const e = mut => { const o = partial(); mut(o); return couponOrderFinance(o, 10000); };
  const none = e(o => { o.cancellation = []; });
  assert.deepEqual([none.state, none.paid, none.discount, none.reason], ["PARTIAL_CLAIM", 54000, null, "COUPON_DISCOUNT_UNCONFIRMED"], "no claim: never the full initial discount");
  const off = e(o => { o.actual_order_amount.coupon_discount_price = "8000"; });
  assert.deepEqual([off.paid, off.discount, off.reason], [54000, null, "COUPON_DISCOUNT_UNCONFIRMED"], "10,000 - 4,000 = 6,000 is not the actual 8,000");
  const bad = e(o => { o.refunds[0].refund_amount = "30000"; });
  assert.deepEqual([bad.paid, bad.discount, bad.reason], [null, 6000, "REFUND_AMOUNT_MISMATCH"], "paid and discount judged apart");
});

// ---- STEP 07-K-FIX: Cafe24 sends the coupon discount a claim cancels as a negative amount ------------------------------
// LIVE shape: the first real full cancel of a WELCOME coupon order (read 2026-12-28 with CLAIM_EMBED). Amounts, states,
// types and signs as returned; claim, refund and item codes replaced.
const liveFull = () => ({ paid: "T", canceled: "T",
  initial_order_amount: { order_price_amount: "380000.00", shipping_fee: "0.00", coupon_discount_price: "38000.00", payment_amount: "342000.00" },
  actual_order_amount: { order_price_amount: "0.00", shipping_fee: "0.00", coupon_discount_price: "0.00", payment_amount: "0.00" },
  items: [{ order_item_code: "20261224-9000001-01", order_status: "C40", coupon_discount_price: "0.00", payment_amount: null }],
  cancellation: [{ claim_code: "C20261228-9000001", undone: "F", coupon_discount_amount: "-38000.00", refund_amounts: [{ payment_method: "card", amount: "342000.00" }],
    point_used: "0.00", credit_used: "0.00", items: [{ order_item_code: "20261224-9000001-01", order_status: "C40", status_code: "C2", claim_quantity: 0 }] }],
  return: [],
  refunds: [{ refund_code: "C20261228-9000001", status: "T", refund_date: "2026-12-28T16:22:33+09:00", refund_amount: "342000.00", changed_refund_amount: "0.00",
    refund_shipping_fee: "0.00", coupon_discount_amount: "-38000.00" }] });
const money2 = e => [e.state, e.paid, e.discount, e.reason];

test("K-FIX LIVE shape: full cancel 342,000 paid with -38,000 claimed discount is 0 paid, 0 burden, COMPLETE", () => {
  const e = couponOrderFinance(liveFull(), 38000);
  assert.deepEqual([...money2(e), e.initialPaid, e.initialDiscount], ["FULL_CLAIM", 0, 0, null, 342000, 38000]);
  const f = fin(rec([{ hash: "h", ...e }]));
  assert.deepEqual([f.paidAfterClaimsConfirmedSubtotal, f.discountBurdenConfirmedSubtotal, f.discountBurdenUnconfirmedOrders, f.fullClaimOrders, f.validCouponOrders, f.status], [0, 0, 0, 1, 0, "COMPLETE"]);
});

test("K-FIX: missing, positive or malformed claimed discount stays unconfirmed; the paid figure is judged on its own", () => {
  for (const v of [undefined, null, "", "38000.00", 38000, "--38000", "- 38000", "-", "-abc", "-38000.00 KRW", -Infinity, NaN, true, "-37999.00", "0.00"]) {
    const o = liveFull();
    if (v === undefined) delete o.cancellation[0].coupon_discount_amount; else o.cancellation[0].coupon_discount_amount = v;
    const e = couponOrderFinance(o, 38000);
    assert.deepEqual(money2(e), ["FULL_CLAIM", 0, null, "COUPON_DISCOUNT_UNCONFIRMED"], String(v));
    const f = fin(rec([{ hash: "h", ...e }]));
    assert.deepEqual([f.discountBurdenConfirmedSubtotal, f.status], [null, "PARTIAL"], String(v));
    const p = partial();
    if (v === undefined) delete p.cancellation[0].coupon_discount_amount; else p.cancellation[0].coupon_discount_amount = v;
    assert.deepEqual(money2(couponOrderFinance(p, 10000)), ["PARTIAL_CLAIM", 54000, null, "COUPON_DISCOUNT_UNCONFIRMED"], `partial ${v}`);
  }
});

test("K-FIX: only the claimed discount may be negative: a negative refund, payment or order discount is never confirmed", () => {
  const p = mut => { const o = liveFull(); mut(o); return money2(couponOrderFinance(o, 38000)); };
  assert.deepEqual(p(o => { o.refunds[0].refund_amount = "-342000.00"; }), ["FULL_CLAIM", null, 0, "REFUND_AMOUNT_MISMATCH"]);
  assert.deepEqual(p(o => { o.actual_order_amount.payment_amount = "-342000.00"; }), ["FULL_CLAIM", null, 0, "REFUND_AMOUNT_MISMATCH"]);
  assert.deepEqual(p(o => { o.actual_order_amount.coupon_discount_price = "-38000.00"; }), ["FULL_CLAIM", 0, null, "COUPON_DISCOUNT_UNCONFIRMED"]);
  assert.equal(p(o => { o.initial_order_amount.coupon_discount_price = "-38000.00"; })[2], null);
  // Claim read failed (no claim arrays) or claim withdrawn: nothing confirmed.
  assert.deepEqual(p(o => { delete o.cancellation; delete o.return; delete o.refunds; }), ["CLAIM_IN_PROGRESS", null, null, "CLAIM_DETAIL_UNREAD"]);
  assert.deepEqual(p(o => { o.cancellation[0].undone = "T"; }), ["CLAIM_IN_PROGRESS", null, null, "CLAIM_WITHDRAWN"]);
});

test("K-FIX SYNTHETIC partial cancels: remaining payment and coupon burden, one claim or a cancel plus a return", () => {
  // No live partial cancel exists: the sign is the live full cancel's, the rest is assumed. 380,000 - 38,000 = 342,000 paid.
  const make = (items, claims, refunds, paid, disc) => ({ ...liveFull(), canceled: "M", items: items.map((s, i) => ({ order_item_code: `x-0${i}`, order_status: s })), ...claims, refunds,
    actual_order_amount: { shipping_fee: "0.00", payment_amount: paid, coupon_discount_price: disc } });
  const c = v => ({ claim_code: v, undone: "F", coupon_discount_amount: v }), r = v => ({ status: "T", refund_amount: v });
  const one = make(["N40", "C40"], { cancellation: [c("-15000.00")], return: [] }, [r("135000.00")], "207000.00", "23000.00");
  assert.deepEqual(money2(couponOrderFinance(one, 38000)), ["PARTIAL_CLAIM", 207000, 23000, null]);
  const two = make(["N40", "C40", "R40"], { cancellation: [c("-15000.00")], return: [c("-8000.00")] }, [r("135000.00"), r("72000.00")], "135000.00", "15000.00");
  assert.deepEqual(money2(couponOrderFinance(two, 38000)), ["PARTIAL_CLAIM", 135000, 15000, null]);
  const zero = make(["N40", "C40"], { cancellation: [c("0.00")], return: [] }, [r("135000.00")], "207000.00", "38000.00");
  assert.deepEqual(money2(couponOrderFinance(zero, 38000)), ["PARTIAL_CLAIM", 207000, 38000, null], "a claim that cancels no coupon discount");
  const over = make(["N40", "C40"], { cancellation: [c("-39000.00")], return: [] }, [r("135000.00")], "207000.00", "0.00");
  assert.deepEqual(money2(couponOrderFinance(over, 38000)), ["PARTIAL_CLAIM", 207000, null, "COUPON_DISCOUNT_UNCONFIRMED"], "more than the initial discount");
  const f = fin(rec([{ hash: "h", ...couponOrderFinance(two, 38000) }]));
  assert.deepEqual([f.paidAfterClaimsConfirmedSubtotal, f.discountBurdenConfirmedSubtotal, f.validCouponOrders, f.status], [135000, 15000, 1, "COMPLETE"]);
});

test("K-FIX: stored order fully canceled in the live shape, coupon restored, then reused: COMPLETE each time, counted once", async () => {
  const db = store();
  const a = order("cust1", T0 + DAY, { pay: 342000, coupon: 38000 });
  const m = { id: "cust1", signup: T0, orders: [a], use: a.order_id };
  const w = world([m]);
  const finance = async day => {
    const out = await run(db, w.up, T0 + day * DAY);
    const f = aggregate(loadRecords(db).map(r => ({ ...r, asOf: new Date(T0 + day * DAY).toISOString() })), RANGE).cohort.financial;
    return [f.historicalCouponOrders, f.validCouponOrders, f.fullClaimOrders, f.paidAfterClaimsConfirmedSubtotal, f.discountBurdenConfirmedSubtotal, f.status, out.status];
  };
  assert.deepEqual(await finance(2), [1, 1, 0, 342000, 38000, "COMPLETE", "COMPLETE"]);
  const { order_id, member_id, order_date } = a;
  Object.assign(a, liveFull(), { order_id, member_id, order_date });
  m.use = null; // restored, unused
  assert.deepEqual(await finance(8), [1, 0, 1, 0, 0, "COMPLETE", "COMPLETE"]);
  const b = order("cust1", T0 + 10 * DAY, { pay: 90000, coupon: 10000 });
  m.orders.push(b);
  m.use = b.order_id;
  assert.deepEqual(await finance(15), [2, 1, 1, 90000, 10000, "COMPLETE", "COMPLETE"]);
  assert.deepEqual(await finance(31), [2, 1, 1, 90000, 10000, "COMPLETE", "COMPLETE"]);
  assert.equal(loadRecords(db)[0].couponOrders.length, 2);
});
