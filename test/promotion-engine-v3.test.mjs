// STEP 02-F-R-4: promotion engine v3 (exact times, end state, category relations, per-reason unverified sales).
// Temporary stores and synthetic or de-identified orders only; MERRY / NEW YEAR are test cases, the real relation stays
// UNVERIFIED (REUSED / INDEPENDENT are exercised in fixtures only).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import {
  RegistryError, SCHEMA_VERSION, STORE_TABLES, initRegistryStore, openRegistryStore, openRegistryStoreReadOnly, registryStorePath, registerPromotion,
  updatePromotionPeriod, getPromotion, promotionStatus, observationPolicy, recordMembershipObservation, importMembershipEvidence, promotionMembershipTimeline,
  promotionDetail, promotionList, setPromotionRelation, listRelations
} from "../scripts/promotion-registry.mjs";
import { createPromotionRegistryApi } from "../scripts/promotion-registry-api.mjs";
import { pickJob } from "../scripts/promotion-registry-scheduler.mjs";
import { buildHistoricalPromotionSales, buildPromotionSales } from "../server.mjs";

const who = { actor: "director@test", now: () => Date.parse("2027-01-02T03:00:00Z") };
const code = (c) => (e) => e instanceof RegistryError && e.code === c;
const kst = (s) => Date.parse(`${s}+09:00`);
const fresh = () => { const dir = mkdtempSync(join(tmpdir(), "promo-v3-")); const path = registryStorePath(dir); return { dir, path, db: initRegistryStore(path) }; };
const observe = (db, id, at, nos) => recordMembershipObservation(db, id, { observedAt: at, complete: true, source: "test",
  categories: [{ categoryNo: 471, parentNo: 1, name: "root", depth: 0 }], members: nos.map((productNo) => ({ productNo: String(productNo), categoryNo: 472 })) });
const evidence = (db, id, confirmed, uncertain = [], sha = "a") => importMembershipEvidence(db, id, { sourceName: "sheet", sourceSha256: sha.repeat(64),
  members: [...confirmed.map((p) => ({ productNo: String(p), categoryNo: 472, confidence: "CONFIRMED", evidence: "SELECTION_SHEET_EXACT_NAME" })),
    ...uncertain.map((p) => ({ productNo: String(p), categoryNo: 472, confidence: "UNCERTAIN", evidence: "SELECTION_SHEET_NAME_TWO_PRODUCTS" }))] }, who);
const item = (productNo, price, extra = {}) => ({ order_status: "N40", product_no: productNo, product_name: `P${productNo}`, quantity: 1, product_price: String(price), additional_discount_price: "0", ...extra });
const order = (id, at, paid, items) => ({ order_id: id, order_date: `${at}+09:00`, canceled: "F", actual_order_amount: { payment_amount: String(paid), shipping_fee: "0" }, items });
const catalogOf = (nos) => nos.map((n) => ({ productNo: n, productName: `P${n}`, brand: "B001" }));
const sales = (orders, segments, nos) => buildHistoricalPromotionSales({ orders, segments, catalog: catalogOf(nos), brandMaster: { brands: [] }, productBrandMap: { products: {}, negative: {} } });
const MERRY = "merry-samplas-471", NY = "new-year-2027-471", SPRING = "spring-2027-471";
const rev = (db, id) => getPromotion(db, id).revision;
const relate = (db, a, b, relation, successorId = null, source = "online MD check (test)") =>
  setPromotionRelation(db, a, { relatedId: b, relation, successorId, source }, { ...who, expectedRevision: rev(db, a), relatedExpectedRevision: rev(db, b) });

// MERRY: start 12-17 (date only), ended, end time unknown; restored evidence (1, 2, 113 confirmed; 15179 uncertain).
// NEW YEAR: start 2026-12-31 13:00 KST (exact), open, no end; reads on 01-01 and 01-02 hold 113 and 200.
function merryAndNewYear() {
  const s = fresh();
  registerPromotion(s.db, { promotionId: MERRY, name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", endState: "ENDED_TIME_UNCONFIRMED", periodSource: "DIRECTOR" }, who);
  registerPromotion(s.db, { promotionId: NY, name: "NEW YEAR 2027", rootCategoryNo: 471, startDate: "2026-12-31", startAt: "2026-12-31T13:00:00+09:00", periodSource: "DIRECTOR" }, who);
  evidence(s.db, MERRY, [1, 2, 113], [15179]);
  for (const at of ["2026-12-31T22:00:00Z", "2027-01-01T09:00:00Z", "2027-01-02T03:00:00Z"]) observe(s.db, NY, at, [113, 200]);
  return s;
}
// The orders of the STEP 02-F-R-3 repro: 12-31 12:59:59 (55,800, one second before the NEW YEAR open), 13:00 exactly,
// 01-01 11:00 and 01-02 09:00 KST, all of product 113 (in both promotions); one MERRY-only and one NEW YEAR-only sale.
const ORDERS = [
  order("m-1220", "2026-12-20T10:00:00", 10000, [item(1, 10000)]),
  order("pre-open", "2026-12-31T12:59:59", 55800, [item(113, 55800)]),
  order("open", "2026-12-31T13:00:00", 30000, [item(113, 30000)]),
  order("jan1", "2027-01-01T11:00:00", 11000, [item(113, 11000)]),
  order("jan2", "2027-01-02T09:00:00", 9000, [item(113, 9000)]),
  order("ny-only", "2027-01-02T09:30:00", 7000, [item(200, 7000)])
];
const NOS = [1, 2, 113, 200, 15179];
const run = (db, id) => sales(ORDERS, promotionMembershipTimeline(db, id).segments, NOS);
const productAmounts = (result) => Object.fromEntries((result.products || []).map((p) => [p.productNo, p.productSalesAmount]));

// ---- schema v3 and migration ----------------------------------------------------------------------------------------

test("migration v2 -> v3 keeps every row and audit entry, adds no time to a date, and stores no relation (UNVERIFIED)", () => {
  const { path, db } = fresh();
  registerPromotion(db, { promotionId: MERRY, name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", periodSource: "DIRECTOR" }, who);
  db.close();
  // Back to the v2 shape: no start_at / end_at / end_state columns, no promotion_relations.
  const raw = new DatabaseSync(path);
  raw.exec(`DROP TABLE promotion_relations; ALTER TABLE promotions DROP COLUMN start_at; ALTER TABLE promotions DROP COLUMN end_at;
    ALTER TABLE promotions DROP COLUMN end_state; PRAGMA user_version = 2`);
  const before = { rows: raw.prepare("SELECT promotion_id, start_date, end_date, revision FROM promotions").all(), audit: raw.prepare("SELECT * FROM promotion_events").all() };
  raw.close();
  assert.throws(() => openRegistryStoreReadOnly(path), code("CONFLICT"), "old schema: read-only open refuses it until migrated");
  openRegistryStore(path).close();
  const after = new DatabaseSync(path, { readOnly: true });
  assert.equal(after.prepare("PRAGMA user_version").get().user_version, 3);
  assert.deepEqual(after.prepare("SELECT promotion_id, start_date, end_date, revision FROM promotions").all(), before.rows);
  assert.deepEqual(after.prepare("SELECT * FROM promotion_events").all(), before.audit);
  assert.deepEqual({ ...after.prepare("SELECT start_at, end_at, end_state FROM promotions").get() }, { start_at: null, end_at: null, end_state: "OPEN" });
  assert.equal(after.prepare("SELECT COUNT(*) AS n FROM promotion_relations").get().n, 0);
  after.close();
  const ro = openRegistryStoreReadOnly(path);
  assert.deepEqual([getPromotion(ro, MERRY).startPrecision, getPromotion(ro, MERRY).startAt], ["DAY", null], "a date stays a date");
  ro.close();
});

test("migration is atomic: a failure part way leaves columns, tables and user_version of v2 untouched", () => {
  const { path, db } = fresh();
  db.close();
  const raw = new DatabaseSync(path);
  // v2 shape plus an index that takes the new table's name: the migration fails after adding the columns.
  raw.exec(`DROP TABLE promotion_relations; ALTER TABLE promotions DROP COLUMN start_at; ALTER TABLE promotions DROP COLUMN end_at;
    ALTER TABLE promotions DROP COLUMN end_state; CREATE INDEX promotion_relations ON promotions(name); PRAGMA user_version = 2`);
  raw.close();
  assert.throws(() => openRegistryStore(path));
  const check = new DatabaseSync(path, { readOnly: true });
  assert.equal(check.prepare("PRAGMA user_version").get().user_version, 2);
  const columns = check.prepare("PRAGMA table_info(promotions)").all().map((c) => c.name);
  assert.ok(!columns.includes("start_at") && !columns.includes("end_state"), "added columns rolled back");
  check.close();
});

test("a store newer than the code is refused (CONFLICT, the server's 503 STORE_SCHEMA_MISMATCH); v3 tables are required", () => {
  const { path, db } = fresh();
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  db.close();
  assert.throws(() => openRegistryStore(path), code("CONFLICT"));
  assert.throws(() => openRegistryStoreReadOnly(path), code("CONFLICT"));
  assert.ok(STORE_TABLES.includes("promotion_relations"));
});

// ---- period input ---------------------------------------------------------------------------------------------------

test("period: exact times are checked against their dates; contradictions and impossible end states are refused", () => {
  const { db } = fresh();
  const reg = (p) => registerPromotion(db, { promotionId: "x-promo-471", name: "X", rootCategoryNo: 471, periodSource: "T", ...p }, who);
  assert.throws(() => reg({ startDate: "2026-12-31", startAt: "2027-01-01T13:00:00+09:00" }), code("INVALID_PERIOD"), "startAt on another KST day");
  assert.throws(() => reg({ startDate: "2026-12-31", startAt: "2026-12-31T13:00:00" }), code("INVALID_PERIOD"), "a time without its offset");
  assert.throws(() => reg({ startDate: "2026-12-31", startAt: "2026-12-31T13:00:00+09:00", endDate: "2026-12-31", endAt: "2026-12-31T13:00:00+09:00" }), code("INVALID_PERIOD"), "end not after start");
  assert.throws(() => reg({ startDate: "2026-12-17", endDate: "2026-12-20", endState: "ENDED_TIME_UNCONFIRMED" }), code("INVALID_END_STATE"), "an end date and an unknown end at once");
  assert.throws(() => reg({ endState: "ENDED_TIME_UNCONFIRMED" }), code("INVALID_END_STATE"), "ended without a start");
  assert.throws(() => reg({ startDate: "2027-02-01", endState: "ENDED_TIME_UNCONFIRMED" }), code("INVALID_END_STATE"), "ended before it starts");
  assert.throws(() => reg({ startDate: "2026-12-17", endState: "CLOSED" }), code("INVALID_END_STATE"));
  const p = reg({ startDate: "2026-12-31", startAt: "2026-12-31T13:00:00+09:00" });
  assert.deepEqual([p.startAt, p.startPrecision, p.endPrecision, p.endState], ["2026-12-31T04:00:00.000Z", "TIME", null, "OPEN"]);
});

test("status: an exact start switches at the second; an ended promotion with an unknown end is ENDED and never observed", () => {
  const { db } = merryAndNewYear();
  const ny = getPromotion(db, NY), merry = getPromotion(db, MERRY);
  assert.equal(promotionStatus(ny, "2026-12-31", kst("2026-12-31T12:59:59")).status, "UPCOMING");
  assert.equal(promotionStatus(ny, "2026-12-31", kst("2026-12-31T13:00:00")).status, "ACTIVE");
  assert.deepEqual(promotionStatus(merry, "2027-01-02", kst("2027-01-02T12:00:00")), { status: "ENDED", endOpen: true });
  assert.equal(observationPolicy(merry, kst("2027-01-02T12:00:00")).everyMs, null);
  const list = promotionList(db, kst("2027-01-02T12:00:00"));
  assert.deepEqual(list.map((p) => [p.promotionId, p.status, p.operationState]), [[NY, "ACTIVE", "OPEN"], [MERRY, "ENDED", "ENDED_TIME_UNCONFIRMED"]]);
});

// ---- boundaries -----------------------------------------------------------------------------------------------------

test("boundaries: exact start -1s out, exact start in; a date-only start day is unverified as a whole; an order with a date only is never confirmed", () => {
  const { db } = fresh();
  registerPromotion(db, { promotionId: NY, name: "NY", rootCategoryNo: 471, startDate: "2026-12-31", startAt: "2026-12-31T13:00:00+09:00", periodSource: "T" }, who);
  registerPromotion(db, { promotionId: "day-start-300", name: "DAY", rootCategoryNo: 300, startDate: "2026-12-31", periodSource: "T" }, who);
  evidence(db, NY, [5]); evidence(db, "day-start-300", [5], [], "b");
  const orders = [order("m1", "2026-12-31T12:59:59", 100, [item(5, 100)]), order("at", "2026-12-31T13:00:00", 200, [item(5, 200)]),
    order("next", "2027-01-01T00:00:00", 400, [item(5, 400)]),
    { order_id: "dated", order_date: "2027-01-01", canceled: "F", actual_order_amount: { payment_amount: "800", shipping_fee: "0" }, items: [item(5, 800)] }];
  const exact = sales(orders, promotionMembershipTimeline(db, NY).segments, [5]);
  assert.equal(exact.productSales.confirmedSubtotal, 600, "13:00:00 and 01-01 00:00 confirmed; 12:59:59 left out");
  assert.deepEqual(exact.productSales.byBasis.UNVERIFIED.orderTimeUnverified, { orders: 1, amount: 800, quantity: 1 });
  const day = sales(orders, promotionMembershipTimeline(db, "day-start-300").segments, [5]);
  assert.equal(day.productSales.confirmedSubtotal, 400, "12-31 is the date-only start day: 100 and 200 are unverified, 01-01 00:00 is confirmed");
  assert.deepEqual(day.productSales.byBasis.UNVERIFIED.byReason.BOUNDARY_UNCONFIRMED, { amount: 300, quantity: 2, orderCount: 2 });
  assert.ok(day.productSales.unverified.includes("BOUNDARY_UNCONFIRMED"));
});

test("boundaries: an exact end is exclusive (-1s in, exact out); a date-only end day is unverified as a whole", () => {
  const { db } = fresh();
  registerPromotion(db, { promotionId: "t-end-300", name: "T", rootCategoryNo: 300, startDate: "2026-12-01", startAt: "2026-12-01T00:00:00+09:00",
    endDate: "2026-12-20", endAt: "2026-12-20T18:00:00+09:00", periodSource: "T" }, who);
  registerPromotion(db, { promotionId: "d-end-301", name: "D", rootCategoryNo: 301, startDate: "2026-12-01", startAt: "2026-12-01T00:00:00+09:00", endDate: "2026-12-20", periodSource: "T" }, who);
  evidence(db, "t-end-300", [5]); evidence(db, "d-end-301", [5], [], "b");
  const orders = [order("a", "2026-12-19T23:59:59", 1, [item(5, 1)]), order("b", "2026-12-20T17:59:59", 10, [item(5, 10)]), order("c", "2026-12-20T18:00:00", 100, [item(5, 100)])];
  assert.equal(sales(orders, promotionMembershipTimeline(db, "t-end-300").segments, [5]).productSales.confirmedSubtotal, 11);
  const d = sales(orders, promotionMembershipTimeline(db, "d-end-301").segments, [5]);
  assert.equal(d.productSales.confirmedSubtotal, 1);
  assert.deepEqual(d.productSales.byBasis.UNVERIFIED.byReason.BOUNDARY_UNCONFIRMED, { amount: 110, quantity: 2, orderCount: 2 });
});

// ---- relations: the STEP 02-F-R-3 duplicate case ------------------------------------------------------------------

test("UNVERIFIED (default): no order item is confirmed in both; product 113 after the NEW YEAR open is RELATION_UNVERIFIED, MERRY after its last read END_TIME_UNCONFIRMED", () => {
  const { db } = merryAndNewYear();
  assert.deepEqual(listRelations(db), []);
  const merry = run(db, MERRY), ny = run(db, NY);
  // MERRY: ended, end not known, never observed: nothing after its date-only start day is confirmed.
  // STEP 02-F-R-4-R: no span with known membership: no confirmed figure at all (null, never 0).
  assert.equal(merry.productSales.status, "UNAVAILABLE");
  assert.equal(merry.productSales.confirmedSubtotal, null);
  assert.equal(merry.revenue, null);
  assert.ok(merry.productSales.unverified.includes("NO_CONFIRMED_MEMBERSHIP_SPAN"));
  // A (for contrast): NEW YEAR has a confirmed span; with no sale in it the figure is a real 0, COMPLETE.
  const none = sales([], promotionMembershipTimeline(db, NY).segments, NOS);
  assert.deepEqual([none.productSales.status, none.productSales.amount, none.revenue], ["COMPLETE", 0, 0]);
  assert.deepEqual(merry.productSales.byBasis.UNVERIFIED.byReason.END_TIME_UNCONFIRMED, { amount: 10000 + 55800 + 30000 + 11000 + 9000, quantity: 5, orderCount: 5 });
  // NEW YEAR: 113 is also a MERRY product and the relation is not confirmed: never confirmed; 200 is.
  assert.deepEqual(productAmounts(ny), { 200: 7000 });
  assert.deepEqual(ny.productSales.byBasis.UNVERIFIED.byReason.RELATION_UNVERIFIED, { amount: 30000 + 11000 + 9000, quantity: 3, orderCount: 3 });
  assert.ok(ny.productSales.unverified.includes("RELATION_UNVERIFIED"));
  // Pre-open 55,800 (12:59:59): not a NEW YEAR sale at all, unverified for MERRY, confirmed nowhere.
  assert.ok(!ny.productSales.byBasis.UNVERIFIED.productNos.includes("1"));
  const confirmedBoth = Object.keys(productAmounts(merry)).filter((p) => p in productAmounts(ny));
  assert.deepEqual(confirmedBoth, []);
});

test("REUSED (fixture only): the NEW YEAR exact start caps MERRY at 13:00 (end unchanged); 55,800 is MERRY's, 13:00 and later belong to NEW YEAR only", () => {
  const { db } = merryAndNewYear();
  relate(db, MERRY, NY, "REUSED", NY);
  const t = promotionMembershipTimeline(db, MERRY);
  assert.deepEqual(t.attributionCap, { at: "2026-12-31T04:00:00.000Z", precision: "TIME", basis: "REUSED_SUCCESSOR_START", successorId: NY });
  assert.deepEqual([getPromotion(db, MERRY).endDate, getPromotion(db, MERRY).endState], [null, "ENDED_TIME_UNCONFIRMED"], "the end itself is not changed");
  const merry = run(db, MERRY), ny = run(db, NY);
  assert.deepEqual(productAmounts(merry), { 1: 10000, 113: 55800 }, "restored evidence counts up to the cap, the pre-open order included");
  assert.equal(merry.productSales.byBasis.RESTORED_EVIDENCE.amount, 65800);
  assert.deepEqual(productAmounts(ny), { 113: 11000 + 9000, 200: 7000 }, "01-01 11:00 and 01-02 09:00 KST are between NEW YEAR reads");
  assert.deepEqual(ny.productSales.byBasis.UNVERIFIED.byReason, { MEMBERSHIP_BEFORE_FIRST_OBSERVATION: { amount: 30000, quantity: 1, orderCount: 1 } },
    "13:00 exactly is before NEW YEAR's first read and it has no evidence: unverified, never MERRY's");
  assert.equal(merry.productSales.byBasis.UNVERIFIED.byReason.END_TIME_UNCONFIRMED, undefined, "the cap resolves the unknown end");
  // Observations stored under MERRY after the cap are ignored (the category shows NEW YEAR products then).
  observe(db, MERRY, "2027-01-01T05:00:00Z", [200]);
  assert.equal(promotionMembershipTimeline(db, MERRY).ignoredObservations, 1);
  assert.deepEqual(productAmounts(run(db, MERRY)), { 1: 10000, 113: 55800 });
});

test("REUSED with a date-only successor start: that whole day is BOUNDARY_UNCONFIRMED for the predecessor, restored and observed alike", () => {
  const { db } = fresh();
  registerPromotion(db, { promotionId: MERRY, name: "MERRY", rootCategoryNo: 471, startDate: "2026-12-17", startAt: "2026-12-17T00:00:00+09:00", periodSource: "T" }, who);
  registerPromotion(db, { promotionId: NY, name: "NY", rootCategoryNo: 471, startDate: "2026-12-31", periodSource: "T" }, who);
  evidence(db, MERRY, [113]);
  observe(db, MERRY, "2026-12-30T00:00:00Z", [113]); observe(db, MERRY, "2026-12-31T06:00:00Z", [113]);
  relate(db, MERRY, NY, "REUSED", NY);
  const t = promotionMembershipTimeline(db, MERRY);
  assert.equal(t.ignoredObservations, 1, "the read on the cap day is at or after the cap band start");
  const r = sales([order("a", "2026-12-30T12:00:00", 5, [item(113, 5)]), order("b", "2026-12-31T00:30:00", 50, [item(113, 50)]), order("c", "2027-01-01T10:00:00", 500, [item(113, 500)])], t.segments, [113]);
  assert.equal(r.productSales.confirmedSubtotal, 5);
  assert.deepEqual(r.productSales.byBasis.UNVERIFIED.byReason, { BOUNDARY_UNCONFIRMED: { amount: 50, quantity: 1, orderCount: 1 } }, "after the cap day nothing is MERRY's");
});

test("INDEPENDENT (fixture only): both may show the same sale; the relation is stated so the two are never summed as net sales", () => {
  const { db } = merryAndNewYear();
  updatePromotionPeriod(db, MERRY, { startDate: "2026-12-17", endDate: "2027-01-05", endAt: "2027-01-05T00:00:00+09:00", periodSource: "T" }, { ...who, expectedRevision: rev(db, MERRY) });
  relate(db, MERRY, NY, "INDEPENDENT");
  const merry = run(db, MERRY), ny = run(db, NY);
  assert.equal(productAmounts(merry)[113], 55800 + 30000 + 11000 + 9000);
  assert.equal(productAmounts(ny)[113], 11000 + 9000, "the same 11,000 and 9,000 sales show in both");
  assert.equal(promotionDetail(db, NY, kst("2027-01-02T12:00:00")).relations[0].relation, "INDEPENDENT");
});

test("third reuse: MERRY -> NEW YEAR -> SPRING separate cleanly; each cap comes from its own successor", () => {
  const { db } = merryAndNewYear();
  registerPromotion(db, { promotionId: SPRING, name: "SPRING", rootCategoryNo: 471, startDate: "2027-01-02", startAt: "2027-01-02T12:00:00+09:00", periodSource: "T" }, who);
  observe(db, SPRING, "2027-01-02T04:00:00Z", [300]); observe(db, SPRING, "2027-01-02T06:00:00Z", [300]);
  relate(db, MERRY, NY, "REUSED", NY);
  relate(db, NY, SPRING, "REUSED", SPRING);
  assert.equal(promotionMembershipTimeline(db, MERRY).attributionCap.at, "2026-12-31T04:00:00.000Z");
  const nyT = promotionMembershipTimeline(db, NY);
  assert.equal(nyT.attributionCap.at, "2027-01-02T03:00:00.000Z");
  assert.equal(nyT.ignoredObservations, 1, "NEW YEAR's read at 12:00 KST (the SPRING start) is not NEW YEAR's");
  const orders = ORDERS.concat(order("spring", "2027-01-02T14:00:00", 3000, [item(300, 3000)]));
  const nos = NOS.concat(300);
  const ny = sales(orders, nyT.segments, nos), spring = sales(orders, promotionMembershipTimeline(db, SPRING).segments, nos);
  assert.deepEqual(productAmounts(spring), { 300: 3000 });
  assert.ok(!("300" in productAmounts(ny)));
  assert.ok(!("113" in productAmounts(spring)));
});

test("third reuse, carried-over product: MERRY (capped by its confirmed reuse) does not block SPRING's 113; without that cap it does", () => {
  const { db } = merryAndNewYear();
  registerPromotion(db, { promotionId: SPRING, name: "SPRING", rootCategoryNo: 471, startDate: "2027-01-02", startAt: "2027-01-02T12:00:00+09:00", periodSource: "T" }, who);
  observe(db, SPRING, "2027-01-02T04:00:00Z", [113, 300]); observe(db, SPRING, "2027-01-02T06:00:00Z", [113, 300]);
  relate(db, NY, SPRING, "REUSED", SPRING);
  const orders = [order("s113", "2027-01-02T14:00:00", 7000, [item(113, 4000), item(300, 3000)])];
  const nos = NOS.concat(300);
  // MERRY-NEW YEAR still UNVERIFIED: MERRY may still run, so 113 (a MERRY product) is not confirmed for SPRING; 300 is.
  let spring = sales(orders, promotionMembershipTimeline(db, SPRING).segments, nos);
  assert.deepEqual(productAmounts(spring), { 300: 3000 });
  assert.deepEqual(spring.productSales.byBasis.UNVERIFIED.byReason.RELATION_UNVERIFIED, { amount: 4000, quantity: 1, orderCount: 1 });
  // MERRY -> NEW YEAR confirmed: MERRY stopped at the NEW YEAR start, so SPRING's 113 is its own.
  relate(db, MERRY, NY, "REUSED", NY);
  spring = sales(orders, promotionMembershipTimeline(db, SPRING).segments, nos);
  assert.deepEqual(productAmounts(spring), { 113: 4000, 300: 3000 });
});

// STEP 02-F-R-5-R: A -> B REUSED with other same-category promotions starting in between. A (exact start 01-01 10:00,
// open, no end) has evidence 777 CONFIRMED / 888 UNCERTAIN and reads of 777 before C starts (one more, of 555, after).
// C starts 01-05 10:00 (reads of 555), B 01-10 10:00 (reads of 777, the first exactly at its start).
const A = "a-2027-471", B = "b-2027-471", C = "c-2027-471", C2 = "c2-2027-471", D = "d-2027-471";
function reuseWithMiddle({ middle = "UNVERIFIED", second = false, bObserved = true, order: regOrder = [A, C, B] } = {}) {
  const s = fresh();
  const reg = { [A]: ["2027-01-01", "10"], [B]: ["2027-01-10", "10"], [C]: ["2027-01-05", "10"], [C2]: ["2027-01-07", "10"] };
  for (const id of second ? [...regOrder, C2] : regOrder) registerPromotion(s.db, { promotionId: id, name: id, rootCategoryNo: 471, startDate: reg[id][0], startAt: `${reg[id][0]}T${reg[id][1]}:00:00+09:00`, periodSource: "T" }, who);
  evidence(s.db, A, [777], [888]);
  observe(s.db, A, "2027-01-02T03:00:00Z", [777]); observe(s.db, A, "2027-01-03T03:00:00Z", [777]); observe(s.db, A, "2027-01-06T03:00:00Z", [555]);
  observe(s.db, C, "2027-01-05T03:00:00Z", [555]); observe(s.db, C, "2027-01-06T03:00:00Z", [555]);
  if (second) observe(s.db, C2, "2027-01-07T03:00:00Z", [556]);
  if (bObserved) { observe(s.db, B, "2027-01-10T01:00:00Z", [777]); observe(s.db, B, "2027-01-12T03:00:00Z", [777]); }
  relate(s.db, A, B, "REUSED", B);
  if (middle === "INDEPENDENT") relate(s.db, A, C, "INDEPENDENT");
  return s;
}
const MIDDLE_ORDERS = [
  order("obs", "2027-01-02T15:00:00", 1000, [item(777, 1000)]),
  order("mixed", "2027-01-08T12:00:00", 2500, [item(777, 2000), item(888, 500)]),
  order("before-b", "2027-01-10T09:59:59", 3000, [item(777, 3000)]),
  order("at-b", "2027-01-10T10:00:00", 4000, [item(777, 4000)]),
  order("after-b", "2027-01-10T10:00:01", 5000, [item(777, 5000)])
];
const MIDDLE_NOS = [555, 556, 777, 888];
// For every order: each "promotion:product" that confirms one of its items. REUSED never lets an item count twice.
const confirmedBy = (db, ids, orders = MIDDLE_ORDERS) => Object.fromEntries(orders.map((o) => [o.order_id,
  ids.filter((id) => getPromotion(db, id)).flatMap((id) => (sales([o], promotionMembershipTimeline(db, id).segments, MIDDLE_NOS).products || []).map((p) => `${id}:${p.productNo}`))]));
const EXPECTED_MIDDLE = { obs: [`${A}:777`], mixed: [`${A}:777`], "before-b": [`${A}:777`], "at-b": [`${B}:777`], "after-b": [`${B}:777`] };

test("REUSED cap with a promotion in between: UNVERIFIED, INDEPENDENT, two of them or any registration order never drop it; no item confirmed twice", () => {
  for (const opts of [{}, { middle: "INDEPENDENT" }, { second: true }, { order: [B, C, A] }, { order: [C, B, A] }]) {
    const { db } = reuseWithMiddle(opts);
    const label = JSON.stringify(opts);
    const t = promotionMembershipTimeline(db, A);
    assert.deepEqual(t.attributionCap, { at: "2027-01-10T01:00:00.000Z", precision: "TIME", basis: "REUSED_SUCCESSOR_START", successorId: B }, label);
    assert.deepEqual(confirmedBy(db, [A, B, C, C2]), EXPECTED_MIDDLE, label);
    // Observation cutoff is its own rule: C's start (UNVERIFIED) stops A's reads, INDEPENDENT does not.
    assert.equal(t.ignoredObservations, opts.middle === "INDEPENDENT" ? 0 : 1, label);
    assert.equal(t.successor.promotionId, opts.middle === "INDEPENDENT" ? B : C, label);
    const a = sales(MIDDLE_ORDERS, t.segments, MIDDLE_NOS);
    assert.deepEqual(productAmounts(a), { 777: 1000 + 2000 + 3000 }, label);
    assert.deepEqual([a.productSales.byBasis.OBSERVED_HISTORY.amount, a.productSales.byBasis.RESTORED_EVIDENCE.amount], [1000, 5000], `${label}: the cap holds for observed and restored alike`);
    assert.deepEqual(a.productSales.byBasis.UNVERIFIED.byReason, { MEMBERSHIP_AFTER_LAST_OBSERVATION: { amount: 500, quantity: 1, orderCount: 1 } }, `${label}: 888 (UNCERTAIN) of the mixed order only`);
  }
  // The fix alone: before it, C (UNVERIFIED, first later start) hid the cap and 777 of "after-b" counted for A and B.
  const { db } = reuseWithMiddle();
  assert.equal(promotionMembershipTimeline(db, A).cutoffMs, kst("2027-01-05T10:00:00"));
});

test("REUSED cap with a promotion in between: B still needs its own membership; a date-only B start; chain A -> B -> D", () => {
  // No B reads and no B evidence: the orders after the cap are nobody's (A is capped, B has no membership).
  let { db } = reuseWithMiddle({ bObserved: false });
  assert.deepEqual(confirmedBy(db, [A, B, C]), { ...EXPECTED_MIDDLE, "at-b": [], "after-b": [] });
  assert.equal(sales(MIDDLE_ORDERS, promotionMembershipTimeline(db, B).segments, MIDDLE_NOS).productSales.status, "UNAVAILABLE");
  // B start known by date only: 01-10 is BOUNDARY_UNCONFIRMED for both; A stops at 01-10 00:00 KST.
  ({ db } = fresh());
  registerPromotion(db, { promotionId: A, name: A, rootCategoryNo: 471, startDate: "2027-01-01", startAt: "2027-01-01T10:00:00+09:00", periodSource: "T" }, who);
  registerPromotion(db, { promotionId: C, name: C, rootCategoryNo: 471, startDate: "2027-01-05", startAt: "2027-01-05T10:00:00+09:00", periodSource: "T" }, who);
  registerPromotion(db, { promotionId: B, name: B, rootCategoryNo: 471, startDate: "2027-01-10", periodSource: "T" }, who);
  evidence(db, A, [777], [888]);
  observe(db, B, "2027-01-11T03:00:00Z", [777]); observe(db, B, "2027-01-12T03:00:00Z", [777]);
  relate(db, A, B, "REUSED", B);
  assert.deepEqual(promotionMembershipTimeline(db, A).attributionCap, { at: "2027-01-09T15:00:00.000Z", precision: "DAY", basis: "REUSED_SUCCESSOR_START", successorId: B });
  const late = order("b-own", "2027-01-11T15:00:00", 6000, [item(777, 6000)]);
  assert.deepEqual(confirmedBy(db, [A, B, C], [...MIDDLE_ORDERS, late]), { ...EXPECTED_MIDDLE, "before-b": [], "at-b": [], "after-b": [], "b-own": [`${B}:777`] });
  const aBefore = sales([MIDDLE_ORDERS[2]], promotionMembershipTimeline(db, A).segments, MIDDLE_NOS);
  assert.deepEqual(aBefore.productSales.byBasis.UNVERIFIED.byReason, { BOUNDARY_UNCONFIRMED: { amount: 3000, quantity: 1, orderCount: 1 } });
  // Chain: B -> D REUSED (D 01-20 10:00), C still in between for A: each cap is its own successor's start.
  ({ db } = reuseWithMiddle());
  registerPromotion(db, { promotionId: D, name: D, rootCategoryNo: 471, startDate: "2027-01-20", startAt: "2027-01-20T10:00:00+09:00", periodSource: "T" }, who);
  observe(db, B, "2027-01-21T03:00:00Z", [999]);
  observe(db, D, "2027-01-20T01:00:00Z", [777]); observe(db, D, "2027-01-23T03:00:00Z", [777]);
  relate(db, B, D, "REUSED", D);
  assert.equal(promotionMembershipTimeline(db, A).attributionCap.at, "2027-01-10T01:00:00.000Z");
  assert.equal(promotionMembershipTimeline(db, B).attributionCap.at, "2027-01-20T01:00:00.000Z");
  assert.equal(promotionMembershipTimeline(db, B).ignoredObservations, 1, "B's read after the D start is not B's");
  const d = order("d-own", "2027-01-22T12:00:00", 7000, [item(777, 7000)]);
  assert.deepEqual(confirmedBy(db, [A, B, C, D], [...MIDDLE_ORDERS, d]), { ...EXPECTED_MIDDLE, "d-own": [`${D}:777`] });
});

test("REUSED cap with a promotion in between: a relation or period change recomputes it; the scheduler stops A at the first later start", () => {
  const { db } = reuseWithMiddle();
  // Back to UNVERIFIED: no cap; 777 after the B start is now RELATION_UNVERIFIED for both, still never confirmed twice.
  relate(db, A, B, "UNVERIFIED");
  assert.equal(promotionMembershipTimeline(db, A).attributionCap, null);
  assert.deepEqual(confirmedBy(db, [A, B, C]), { ...EXPECTED_MIDDLE, "at-b": [], "after-b": [] });
  // REUSED again, then B moved one day earlier: the cap follows; "before-b" is no longer A's (B has not read it yet).
  relate(db, A, B, "REUSED", B);
  updatePromotionPeriod(db, B, { startDate: "2027-01-09", startAt: "2027-01-09T10:00:00+09:00", periodSource: "T" }, { ...who, expectedRevision: rev(db, B) });
  assert.equal(promotionMembershipTimeline(db, A).attributionCap.at, "2027-01-09T01:00:00.000Z");
  assert.deepEqual(confirmedBy(db, [A, B, C]), { ...EXPECTED_MIDDLE, "before-b": [] });
  const b = sales([MIDDLE_ORDERS[2]], promotionMembershipTimeline(db, B).segments, MIDDLE_NOS);
  assert.deepEqual(b.productSales.byBasis.UNVERIFIED.byReason, { MEMBERSHIP_BEFORE_FIRST_OBSERVATION: { amount: 3000, quantity: 1, orderCount: 1 } });
  // Scheduler: A is read until the first later start that may show other products (C, UNVERIFIED), not until B.
  assert.equal(promotionDetail(db, A, kst("2027-01-04T12:00:00")).states.categoryReusedBy, null);
  assert.deepEqual([promotionDetail(db, A, kst("2027-01-06T12:00:00")).states.categoryReusedBy.promotionId, promotionDetail(db, A, kst("2027-01-06T12:00:00")).states.categoryReusedBy.relation], [C, "UNVERIFIED"]);
  relate(db, A, C, "INDEPENDENT");
  assert.equal(promotionDetail(db, A, kst("2027-01-06T12:00:00")).states.categoryReusedBy, null, "INDEPENDENT C does not stop A");
  assert.deepEqual([promotionDetail(db, A, kst("2027-01-09T12:00:00")).states.categoryReusedBy.promotionId, promotionDetail(db, A, kst("2027-01-09T12:00:00")).states.categoryReusedBy.relation], [B, "REUSED"]);
});

test("relation rules: self, other category, EVERGREEN, missing start, same-day date-only order, reversed order, end after handover, duplicate links, cycle, stale revision, no source", () => {
  const { db } = merryAndNewYear();
  registerPromotion(db, { promotionId: "garage-425", name: "GARAGE", rootCategoryNo: 425, operationType: "EVERGREEN" }, who);
  registerPromotion(db, { promotionId: "same-day-471", name: "SAME DAY", rootCategoryNo: 471, startDate: "2026-12-17", periodSource: "T" }, who);
  registerPromotion(db, { promotionId: "no-start-471", name: "NO START", rootCategoryNo: 471 }, who);
  registerPromotion(db, { promotionId: "g2-425", name: "G2", rootCategoryNo: 425, operationType: "EVERGREEN" }, who);
  assert.throws(() => relate(db, MERRY, MERRY, "REUSED", MERRY), code("INVALID_RELATION"));
  assert.throws(() => relate(db, MERRY, "garage-425", "INDEPENDENT"), code("INVALID_RELATION"), "other category");
  assert.throws(() => relate(db, "garage-425", "g2-425", "INDEPENDENT"), code("INVALID_RELATION"), "EVERGREEN");
  assert.throws(() => relate(db, MERRY, "no-start-471", "REUSED", "no-start-471"), code("INVALID_RELATION"), "missing start");
  assert.throws(() => relate(db, MERRY, "same-day-471", "REUSED", "same-day-471"), code("INVALID_RELATION"), "same date only: order unknown");
  assert.throws(() => relate(db, MERRY, NY, "REUSED", MERRY), code("INVALID_RELATION"), "successor before predecessor");
  assert.throws(() => relate(db, MERRY, NY, "INDEPENDENT", NY), code("INVALID_RELATION"), "only REUSED has a successor");
  assert.throws(() => relate(db, MERRY, NY, "REUSED", NY, "  "), code("RELATION_SOURCE_REQUIRED"));
  assert.throws(() => setPromotionRelation(db, MERRY, { relatedId: NY, relation: "REUSED", successorId: NY, source: "x" }, { ...who, expectedRevision: rev(db, MERRY) - 1, relatedExpectedRevision: rev(db, NY) }), code("REVISION_CONFLICT"));
  registerPromotion(db, { promotionId: "late-end-471", name: "LATE", rootCategoryNo: 471, startDate: "2026-12-01", startAt: "2026-12-01T00:00:00+09:00",
    endDate: "2027-01-03", endAt: "2027-01-03T00:00:00+09:00", periodSource: "T" }, who);
  assert.throws(() => relate(db, "late-end-471", NY, "REUSED", NY), code("INVALID_RELATION"), "its end is after the successor's start");
  relate(db, MERRY, NY, "REUSED", NY);
  registerPromotion(db, { promotionId: SPRING, name: "SPRING", rootCategoryNo: 471, startDate: "2027-01-10", periodSource: "T" }, who);
  assert.throws(() => relate(db, MERRY, SPRING, "REUSED", SPRING), code("INVALID_RELATION"), "MERRY already handed its category over");
  registerPromotion(db, { promotionId: "early-471", name: "EARLY", rootCategoryNo: 471, startDate: "2026-11-01", endDate: "2026-11-30", periodSource: "T" }, who);
  assert.throws(() => relate(db, "early-471", NY, "REUSED", NY), code("INVALID_RELATION"), "NEW YEAR already took its category from MERRY");
  relate(db, NY, SPRING, "REUSED", SPRING);
  assert.throws(() => relate(db, SPRING, MERRY, "REUSED", MERRY), code("INVALID_RELATION"), "a cycle back to MERRY (also out of time order)");
  // A period edit that would break a confirmed reuse is refused.
  assert.throws(() => updatePromotionPeriod(db, NY, { startDate: "2026-12-10", periodSource: "T" }, { ...who, expectedRevision: rev(db, NY) }), code("INVALID_RELATION"));
  // Back to UNVERIFIED: the row goes, both revisions move, both audit trails say so.
  const before = [rev(db, MERRY), rev(db, NY)];
  assert.equal(relate(db, MERRY, NY, "UNVERIFIED").relation, "UNVERIFIED");
  assert.deepEqual([rev(db, MERRY), rev(db, NY)], before.map((r) => r + 1));
  assert.equal(listRelations(db).filter((r) => r.promotionIds.includes(MERRY)).length, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM promotion_events WHERE action = 'SET_RELATION'").get().n, 6);
});

// ---- scheduler ------------------------------------------------------------------------------------------------------

test("scheduler: ended (end time unknown) never observed; a later same-category start stops the earlier one unless INDEPENDENT", () => {
  const { db } = merryAndNewYear();
  const jan2 = kst("2027-01-02T12:00:00");
  assert.deepEqual(pickJob(db, jan2), { kind: "MEMBERSHIP", promotionId: NY });
  // MERRY open again (fixture): with NEW YEAR started and the relation UNVERIFIED it is still not read.
  updatePromotionPeriod(db, MERRY, { startDate: "2026-12-17", periodSource: "T" }, { ...who, expectedRevision: rev(db, MERRY) });
  const picked = [];
  for (let i = 0, at = jan2; i < 3; i += 1) {
    const job = pickJob(db, at);
    picked.push(job ? job.promotionId ?? job.kind : null);
    if (!job) break;
    if (job.kind === "MEMBERSHIP") db.prepare("INSERT INTO collection_runs (kind, promotion_id, started_at, finished_at, status) VALUES ('MEMBERSHIP', ?, ?, ?, 'COMPLETE')").run(job.promotionId, new Date(at).toISOString(), new Date(at).toISOString());
    else db.prepare("INSERT INTO collection_runs (kind, started_at, finished_at, status) VALUES ('BANNERS', ?, ?, 'COMPLETE')").run(new Date(at).toISOString(), new Date(at).toISOString());
  }
  assert.deepEqual(picked, [NY, "BANNERS", null], "MERRY never picked (CATEGORY_SHARED_RELATION_UNVERIFIED)");
  assert.equal(promotionDetail(db, MERRY, jan2).states.categoryReusedBy.relation, "UNVERIFIED");
  relate(db, MERRY, NY, "INDEPENDENT");
  assert.deepEqual(pickJob(db, jan2), { kind: "MEMBERSHIP", promotionId: MERRY }, "INDEPENDENT: MERRY keeps being read");
});

// ---- cancels, returns, exchanges (de-identified real Cafe24 structure) ----------------------------------------------

test("claims: partial cancel, full cancel, partial and full refund, exchange, multi-product over v3 segments equal the shared engine; E40 keeps the figure PARTIAL", () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/cafe24-partial-claims-2026.json", import.meta.url), "utf8"));
  const orders = fixture.orders.map((r) => r.order);
  const nos = [...new Set(orders.flatMap((o) => o.items.map((i) => String(i.product_no))))];
  const catalog = nos.map((n) => ({ productNo: Number(n), productName: `P${n}`, brand: "B001" }));
  const common = { catalog, brandMaster: { brands: [] }, productBrandMap: { products: {}, negative: {} } };
  const all = new Set(nos);
  const mid = kst("2026-05-01T00:00:00");
  const seg = (from, to, observed, unverifiedBy = {}) => ({ kind: "BETWEEN_OBSERVATIONS", from, to, observed, restored: new Set(),
    unverified: new Set(Object.values(unverifiedBy).flatMap((s) => [...s])), unverifiedBy });
  const one = buildHistoricalPromotionSales({ ...common, orders, segments: [seg(kst("2026-01-01T00:00:00"), kst("2026-10-01T00:00:00"), all)] });
  const shared = buildPromotionSales({ ...common, orders, productNos: all });
  assert.equal(one.productSales.confirmedSubtotal, shared.productSales.confirmedSubtotal, "same allocation as the shared engine (unchanged)");
  assert.equal(one.productSales.status, "PARTIAL");
  assert.ok(one.productSales.unverified.includes("EXCHANGE_UNVERIFIED"), "the E40 orders are never shown as fully confirmed");
  assert.equal(one.productSales.amount, null);
  assert.equal(one.productSales.exchangeOrders, 1, "the 2026-08 exchange (T_ANOMALY with E40 is a full claim and excluded)");
  // Two segments split at 05-01 add up exactly (per-order allocation).
  const two = buildHistoricalPromotionSales({ ...common, orders, segments: [seg(kst("2026-01-01T00:00:00"), mid, all), seg(mid, kst("2026-10-01T00:00:00"), all)] });
  assert.equal(two.productSales.confirmedSubtotal, one.productSales.confirmedSubtotal);
  // Full claims and claimed items never carry money.
  const full = orders.filter((o) => o.canceled === "T");
  assert.equal(buildHistoricalPromotionSales({ ...common, orders: full, segments: [seg(kst("2026-01-01T00:00:00"), kst("2026-10-01T00:00:00"), all)] }).productSales.confirmedSubtotal, 0);
  // Per-reason split: moving one multi-product order's products to RELATION_UNVERIFIED moves exactly their amount, once.
  const sample = orders.find((o) => o.order_id === "SAMPLE-20260825-048");
  const moved = new Set(sample.items.map((i) => String(i.product_no)));
  const kept = new Set(nos.filter((n) => !moved.has(n)));
  const split = buildHistoricalPromotionSales({ ...common, orders: [sample], segments: [seg(kst("2026-08-01T00:00:00"), kst("2026-09-01T00:00:00"), kept, { RELATION_UNVERIFIED: moved })] });
  assert.equal(split.productSales.confirmedSubtotal, 0);
  assert.deepEqual(split.productSales.byBasis.UNVERIFIED.byReason, { RELATION_UNVERIFIED: { amount: 230000, quantity: 2, orderCount: 1 } }, "238,000 minus 8,000 shipping; R40 items carry nothing");
});

// ---- API -----------------------------------------------------------------------------------------------------------

function call(handler, method, path, body) {
  return new Promise((resolve) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method, headers: { "content-type": "application/json" } });
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, writeHead(status, h) { this.status = status; Object.assign(this.headers, h); }, end(text) { resolve({ status: this.status, body: JSON.parse(text) }); } };
    handler(req, res, new URL(`http://x${path}`));
  });
}
const fileHash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

test("API: time input becomes an exact instant only when given; relation preview writes nothing; confirm needs the token and both revisions; no write without operator auth", async () => {
  const s = merryAndNewYear();
  s.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); s.db.close();
  const tree = { 471: [{ categoryNo: 471, name: "root", parentNo: 1 }] };
  const h = createPromotionRegistryApi({ authorized: () => true, authorizedWrite: () => true, actorOf: () => "operator", readCategoryTree: async (n) => tree[n] ?? null,
    storePath: s.path, now: () => kst("2027-01-02T12:00:00") });
  const P = "/api/promotion-registry/promotions";
  const bad = await call(h, "POST", P, { name: "T1", rootCategoryNo: 471, startDate: "2027-01-03", startTime: "25:00" });
  assert.deepEqual([bad.status, bad.body.error], [400, "INVALID_PERIOD"]);
  const noDate = await call(h, "POST", P, { name: "T1", rootCategoryNo: 471, endTime: "10:00" });
  assert.deepEqual([noDate.status, noDate.body.error], [400, "INVALID_PERIOD"]);
  const timed = await call(h, "POST", P, { name: "T1", rootCategoryNo: 471, startDate: "2027-01-03", startTime: "09:30" });
  assert.deepEqual([timed.body.data.promotion.startAt, timed.body.data.promotion.startPrecision], ["2027-01-03T00:30:00.000Z", "TIME"]);
  assert.equal(timed.body.data.warnings[0].relation, "UNVERIFIED");
  const dated = await call(h, "POST", P, { name: "T1", rootCategoryNo: 471, startDate: "2027-01-03", startTime: "" });
  assert.deepEqual([dated.body.data.promotion.startAt, dated.body.data.promotion.startPrecision], [null, "DAY"]);

  const R = `${P}/${MERRY}/relation`;
  const body = { relatedId: NY, relation: "REUSED", successorId: NY, source: "online MD (test)", expectedRevision: 1, relatedExpectedRevision: 1 };
  const bytes = fileHash(s.path);
  const preview = await call(h, "POST", R, body);
  assert.deepEqual([preview.status, preview.body.preview, preview.body.data.relationBefore], [200, true, "UNVERIFIED"]);
  assert.equal(preview.body.data.relations.find((r) => r.promotionId === NY).relation, "REUSED", "the preview shows the state after");
  assert.equal(fileHash(s.path), bytes, "a preview changes nothing");
  assert.equal((await call(h, "POST", R, { ...body, confirm: true })).body.error, "PREVIEW_REQUIRED");
  assert.equal((await call(h, "POST", R, { ...body, confirm: true, previewToken: preview.body.data.previewToken, source: "other" })).body.error, "PREVIEW_MISMATCH");
  const stale = await call(h, "POST", R, { ...body, relatedExpectedRevision: 0 });
  assert.deepEqual([stale.status, stale.body.error], [409, "REVISION_CONFLICT"]);
  const done = await call(h, "POST", R, { ...body, confirm: true, previewToken: preview.body.data.previewToken });
  assert.deepEqual([done.status, done.body.preview, done.body.data.promotion.revision], [200, false, 2]);
  const ro = openRegistryStoreReadOnly(s.path);
  assert.deepEqual(listRelations(ro).map((r) => [r.relation, r.successorId, r.confirmedBy]), [["REUSED", NY, "operator"]]);
  ro.close();
  const locked = createPromotionRegistryApi({ authorized: () => true, authorizedWrite: () => false, storePath: s.path });
  assert.equal((await call(locked, "POST", R, body)).status, 401);
});

// ---- summary over HTTP (spawned server, temp WORK_DIR, no Cafe24 credentials) ---------------------------------------

test("relation: a write to either promotion after the preview refuses the confirm (409, nothing stored); a v1 store migrates straight to v3", async () => {
  const s = merryAndNewYear();
  s.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); s.db.close();
  const h = createPromotionRegistryApi({ authorized: () => true, authorizedWrite: () => true, actorOf: () => "operator", readCategoryTree: async () => null,
    storePath: s.path, now: () => kst("2027-01-02T12:00:00") });
  const R = `/api/promotion-registry/promotions/${MERRY}/relation`;
  const body = { relatedId: NY, relation: "REUSED", successorId: NY, source: "online MD (test)", expectedRevision: 1, relatedExpectedRevision: 1 };
  const preview = await call(h, "POST", R, body);
  assert.equal(preview.status, 200);
  // Someone edits NEW YEAR between the preview and the confirm.
  const db = openRegistryStore(s.path);
  updatePromotionPeriod(db, NY, { startDate: "2026-12-31", startAt: "2026-12-31T13:00:00+09:00", periodSource: "DIRECTOR (edited)" }, { ...who, expectedRevision: 1 });
  db.close();
  const late = await call(h, "POST", R, { ...body, confirm: true, previewToken: preview.body.data.previewToken });
  assert.deepEqual([late.status, late.body.error], [409, "REVISION_CONFLICT"]);
  const ro = openRegistryStoreReadOnly(s.path);
  assert.deepEqual(listRelations(ro), []);
  ro.close();

  // v1 shape (before STEP 02-B): no operation_type, no evidence, no v3 columns or relations.
  const v1 = fresh(); v1.db.close();
  const raw = new DatabaseSync(v1.path);
  raw.exec(`DROP TABLE membership_evidence; DROP TABLE promotion_relations;
    CREATE TABLE p2 AS SELECT promotion_id, name, root_category_no, start_date, end_date, period_source, note, revision, created_at, updated_at, updated_by FROM promotions;
    DROP TABLE promotions; ALTER TABLE p2 RENAME TO promotions; PRAGMA user_version = 1`);
  raw.prepare("INSERT INTO promotions VALUES ('old-sale-300', 'OLD', 300, '2026-11-01', '2026-11-30', 'T', NULL, 4, 'x', 'x', 'x')").run();
  raw.close();
  openRegistryStore(v1.path).close();
  const after = openRegistryStoreReadOnly(v1.path);
  assert.equal(after.prepare("PRAGMA user_version").get().user_version, 3);
  const old = getPromotion(after, "old-sale-300");
  assert.deepEqual([old.startDate, old.endDate, old.startAt, old.endAt, old.endState, old.startPrecision, old.endPrecision, old.operationType, old.revision],
    ["2026-11-01", "2026-11-30", null, null, "OPEN", "DAY", "DAY", "FIXED_PERIOD", 4], "dates stay dates, nothing else changes");
  assert.deepEqual(listRelations(after), []);
  after.close();
});

test("summary over HTTP: v3 period, cap, relations and order basis are reported; no orders = null figures with a reason; a newer store answers 503", { timeout: 60000 }, async () => {
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const { createServer, request } = await import("node:http");
  const { fileURLToPath } = await import("node:url");
  const internal = "proxy:correct-internal-secret";
  const root = fileURLToPath(new URL("..", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "promo-v3-http-"));
  await writeFile(join(dir, "brand-master.json"), JSON.stringify({ brands: [] }));
  for (const name of ["product-registry.json", "product-registry-review-queue.json", "brand-commercial-policy.json", "brand-sourcing-master.json"]) {
    await writeFile(join(dir, name), JSON.stringify({ entries: [], brands: [], policies: [] }));
  }
  const db = initRegistryStore(registryStorePath(dir));
  registerPromotion(db, { promotionId: MERRY, name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", endState: "ENDED_TIME_UNCONFIRMED", periodSource: "DIRECTOR" }, who);
  registerPromotion(db, { promotionId: NY, name: "NEW YEAR 2027", rootCategoryNo: 471, startDate: "2026-12-31", startAt: "2026-12-31T13:00:00+09:00", periodSource: "DIRECTOR" }, who);
  evidence(db, MERRY, [1, 113], [15179]);
  relate(db, MERRY, NY, "REUSED", NY);
  db.close();
  const probe = createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening");
  const port = probe.address().port; await new Promise((resolve) => probe.close(resolve));
  const child = spawn(process.execPath, [join(root, "server.mjs")], { cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WORK_DIR: dir, HOST: "127.0.0.1", PORT: String(port), CAFE24_PROXY_BASIC_AUTH: internal, CAFE24_MALL_ID: "", ECOUNT_AUTO_SYNC: "off",
      CAFE24_TOKEN_STORE_DIR: dir, API_READ_AUTH: "", CAFE24_PROXY_BASE_URL: "", META_ACCESS_TOKEN: "", INSTAGRAM_ACCESS_TOKEN: "", DROPBOX_REFRESH_TOKEN: "", NAVER_ADS_API_KEY: "" } });
  const get = (path) => new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { host: "127.0.0.1", authorization: `Basic ${Buffer.from(internal).toString("base64")}` } }, (res) => {
      let body = ""; res.on("data", (chunk) => { body += chunk; }); res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
    });
    req.on("error", reject); req.end();
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("server start timeout")), 20000);
      child.stdout.on("data", (chunk) => { if (String(chunk).includes("running at")) { clearTimeout(timer); resolve(); } });
      let stderr = ""; child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.once("exit", (exitCode) => { clearTimeout(timer); reject(new Error(`server exit ${exitCode}: ${stderr.slice(-500)}`)); });
    });
    const r = await get(`/api/promotion/471/summary?since=2026-12-15&until=2026-12-31&promotionId=${MERRY}`);
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.status, r.body.operationState], ["ENDED", "ENDED_TIME_UNCONFIRMED"]);
    assert.deepEqual(r.body.period.attributionCap, { at: "2026-12-31T04:00:00.000Z", precision: "TIME", basis: "REUSED_SUCCESSOR_START", successorId: NY });
    assert.deepEqual([r.body.period.promotion.endDate, r.body.period.promotion.endState, r.body.period.promotion.startPrecision], [null, "ENDED_TIME_UNCONFIRMED", "DAY"]);
    assert.equal(r.body.period.confirmedFrom, "2026-12-17T15:00:00.000Z", "a date-only start: confirmed from the next day 00:00 KST");
    assert.deepEqual(r.body.period.effective, { since: "2026-12-17", until: "2026-12-31" });
    assert.equal(r.body.relations[0].relation, "REUSED");
    assert.equal(r.body.claimBasis, "ORDER_STATUS_AT_QUERY_TIME");
    assert.deepEqual([r.body.productSales.status, r.body.productSales.amount, r.body.productSales.unverified], ["UNAVAILABLE", null, ["ORDERS_UNAVAILABLE"]], "no Cafe24 here: null, never 0");
    assert.equal(r.body.ordersReadAt, null);
    const raw = new DatabaseSync(registryStorePath(dir)); raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`); raw.close();
    const newer = await get(`/api/promotion/471/summary?since=2026-12-15&until=2026-12-31&promotionId=${MERRY}`);
    assert.deepEqual([newer.status, newer.body.error], [503, "STORE_SCHEMA_MISMATCH"]);
  } finally {
    child.kill("SIGTERM");
  }
});
