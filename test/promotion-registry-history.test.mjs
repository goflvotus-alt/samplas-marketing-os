// STEP 02-B: promotion sales by historical membership (observed history, restored evidence, unverified), category
// reuse, restored-evidence import. Test stores only (temp dirs); no production store, no Cafe24.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  initRegistryStore, openRegistryStore, openRegistryStoreReadOnly, registryStorePath, registerPromotion, recordMembershipObservation, membershipSegments,
  promotionMembershipTimeline, importMembershipEvidence, getPromotion, startCollectionRun, finishCollectionRun, latestMembershipEvidence, membershipHistory, promotionDetail, RegistryError, SCHEMA_VERSION,
  setPromotionRelation
} from "../scripts/promotion-registry.mjs";
import { pickJob } from "../scripts/promotion-registry-scheduler.mjs";
import { runImport } from "../scripts/promotion-registry-import-evidence.mjs";
import { buildHistoricalPromotionSales, promotionOrderTime } from "../server.mjs";

const fresh = () => { const dir = mkdtempSync(join(tmpdir(), "promo-history-")); const path = registryStorePath(dir); return { dir, path, db: initRegistryStore(path) }; };
const who = { actor: "director@test", now: () => Date.parse("2026-12-16T00:00:00Z") };
const code = (c) => (e) => e instanceof RegistryError && e.code === c;
const observe = (db, id, at, nos, cat = 472) => recordMembershipObservation(db, id, { observedAt: at, complete: true, source: "test",
  categories: [{ categoryNo: 471, parentNo: 1, name: "root", depth: 0 }], members: nos.map((productNo) => ({ productNo: String(productNo), categoryNo: cat })) });
const kst = (s) => Date.parse(`${s}+09:00`);
const sets = (s) => ({ kind: s.kind, observed: [...s.observed].sort(), restored: [...s.restored].sort(), unverified: [...s.unverified].sort() });

// Cafe24-shaped orders (same helpers as promotion-sales.test.mjs), each with a KST order time.
const item = (productNo, price, extra = {}) => ({ order_status: "N40", product_no: productNo, product_name: `P${productNo}`, quantity: 1, product_price: String(price), additional_discount_price: "0", ...extra });
const order = (id, at, paid, items, extra = {}) => ({ order_id: id, order_date: `${at}+09:00`, canceled: "F", actual_order_amount: { payment_amount: String(paid), shipping_fee: "0" }, items, ...extra });
const catalog = [1, 2, 3, 4, 9].map((n) => ({ productNo: n, productName: `P${n}`, brand: n === 9 ? "B009" : "B001" }));
const sales = (orders, segments, extra = {}) => buildHistoricalPromotionSales({ orders, segments, catalog, brandMaster: { brands: [] }, productBrandMap: { products: {}, negative: {} }, ...extra });

test("segments: a product in two consecutive reads is observed; one that changed in the gap is unverified, never counted either way", () => {
  const obs = [
    { observedAt: "2026-12-17T00:00:00Z", members: new Set(["1", "2"]) },
    { observedAt: "2026-12-17T03:00:00Z", members: new Set(["1", "3"]) }
  ];
  const { segments } = membershipSegments({ observations: obs, fromMs: kst("2026-12-17T00:00:00"), toMs: kst("2026-12-18T00:00:00") });
  assert.deepEqual(segments.map(sets), [
    { kind: "BEFORE_FIRST_OBSERVATION", observed: [], restored: [], unverified: ["1", "2"] },
    { kind: "BETWEEN_OBSERVATIONS", observed: ["1"], restored: [], unverified: ["2", "3"] },
    { kind: "AFTER_LAST_OBSERVATION", observed: [], restored: [], unverified: ["1", "3"] }
  ]);
  assert.equal(membershipSegments({ observations: [], fromMs: 0, toMs: 1 }).segments, null, "nothing observed and no evidence: no membership at all");
});

test("segments: restored evidence covers unobserved time only; UNCERTAIN and products it does not list stay unverified", () => {
  const evidence = { members: [{ productNo: "1", confidence: "CONFIRMED" }, { productNo: "2", confidence: "UNCERTAIN" }] };
  const obs = [{ observedAt: "2026-12-20T00:00:00Z", members: new Set(["1", "4"]) }, { observedAt: "2026-12-20T03:00:00Z", members: new Set(["1", "4"]) }];
  const { segments } = membershipSegments({ observations: obs, evidence, fromMs: kst("2026-12-17T00:00:00"), toMs: kst("2026-12-21T00:00:00") });
  assert.deepEqual(segments.map(sets), [
    { kind: "BEFORE_FIRST_OBSERVATION", observed: [], restored: ["1"], unverified: ["2", "4"] },
    { kind: "BETWEEN_OBSERVATIONS", observed: ["1", "4"], restored: [], unverified: [] },
    { kind: "AFTER_LAST_OBSERVATION", observed: [], restored: ["1"], unverified: ["2", "4"] }
  ]);
  const only = membershipSegments({ observations: [], evidence, fromMs: 0, toMs: 10 }).segments;
  assert.deepEqual(only.map(sets), [{ kind: "NO_OBSERVATION", observed: [], restored: ["1"], unverified: ["2"] }]);
});

test("sales: orders before the start and after the end are left out; the same product counts for the promotion it belonged to at order time", () => {
  const { db } = fresh();
  registerPromotion(db, { promotionId: "merry-samplas-471", name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", endDate: "2026-12-28", periodSource: "TEST" }, who);
  registerPromotion(db, { promotionId: "new-year-2027-471", name: "NEW YEAR 2027", rootCategoryNo: 471, startDate: "2027-01-01", periodSource: "TEST" }, who);
  for (const at of ["2026-12-16T15:00:00Z", "2026-12-20T00:00:00Z", "2026-12-28T14:00:00Z"]) observe(db, "merry-samplas-471", at, [1, 2]);
  for (const at of ["2026-12-31T15:00:00Z", "2027-01-01T03:00:00Z", "2027-01-02T03:00:00Z"]) observe(db, "new-year-2027-471", at, [2, 3]);
  const orders = [
    order("before", "2026-12-16T10:00:00", 10000, [item(1, 10000)]),
    order("merry", "2026-12-21T10:00:00", 20000, [item(2, 20000)]),
    order("after", "2026-12-29T10:00:00", 30000, [item(1, 30000)]),
    // STEP 02-F-R-4: NEW YEAR's start is a date only, so its whole start day (01-01) is BOUNDARY_UNCONFIRMED; this order
    // is on 01-02, between its two reads.
    order("ny", "2027-01-02T10:00:00", 40000, [item(2, 40000)])
  ];
  const merry = sales(orders, promotionMembershipTimeline(db, "merry-samplas-471").segments);
  assert.equal(merry.productSales.status, "COMPLETE");
  assert.equal(merry.productSales.amount, 20000, "only the 12-21 order; 12-16 and 12-29 are outside 12-17..12-28");
  assert.deepEqual(merry.productSales.byBasis.OBSERVED_HISTORY, { amount: 20000, quantity: 1, orderCount: 1, rule: "IN_BOTH_CONSECUTIVE_COMPLETE_OBSERVATIONS" });
  const ny = sales(orders, promotionMembershipTimeline(db, "new-year-2027-471").segments);
  assert.equal(ny.productSales.confirmedSubtotal, 40000, "product 2 in January belongs to NEW YEAR");
  assert.equal(ny.products.length, 1);
});

test("category reuse: later observations of the reused category never enter the earlier promotion; its history and sales stay the same", () => {
  const { db } = fresh();
  // STEP 02-F-R-5-R: an exact start, so the two reads on 12-17 give MERRY a confirmed span (a date-only start day is
  // BOUNDARY_UNCONFIRMED as a whole and would leave nothing to check). End not confirmed.
  registerPromotion(db, { promotionId: "merry-samplas-471", name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", startAt: "2026-12-17T00:00:00+09:00", periodSource: "TEST" }, who);
  registerPromotion(db, { promotionId: "new-year-2027-471", name: "NEW YEAR 2027", rootCategoryNo: 471, startDate: "2027-01-01", periodSource: "TEST" }, who);
  for (const at of ["2026-12-17T00:00:00Z", "2026-12-17T03:00:00Z"]) observe(db, "merry-samplas-471", at, [1, 2]);
  const orders = [order("m", "2026-12-17T10:00:00", 20000, [item(1, 20000)]), order("n", "2027-01-01T10:00:00", 50000, [item(3, 50000)])];
  const before = promotionMembershipTimeline(db, "merry-samplas-471");
  const salesBefore = sales(orders, before.segments);
  // A read of 471 after the NEW YEAR start (the category now holds NEW YEAR products) stored under MERRY by mistake:
  observe(db, "merry-samplas-471", "2027-01-01T06:00:00Z", [3]);
  observe(db, "merry-samplas-471", "2027-01-01T09:00:00Z", [3]);
  const after = promotionMembershipTimeline(db, "merry-samplas-471");
  assert.equal(after.ignoredObservations, 2);
  assert.deepEqual(after.segments.map(sets), before.segments.map(sets), "membership before the reuse is unchanged");
  assert.deepEqual(sales(orders, after.segments), salesBefore);
  const merry = sales(orders, after.segments);
  assert.equal(merry.productSales.status, "COMPLETE");
  assert.deepEqual(merry.products.map((p) => [p.productNo, p.productSalesAmount]), [["1", 20000]], "the 12-17 sale between the two reads is MERRY's");
  assert.equal(merry.productSales.byBasis.OBSERVED_HISTORY.amount, 20000);
  assert.ok(!merry.products.some((p) => p.productNo === "3"), "a NEW YEAR product never counts for MERRY");
  assert.equal(after.successor.promotionId, "new-year-2027-471");
  // Scheduler: MERRY (ACTIVE, no end date) is no longer picked once NEW YEAR has started; NEW YEAR is.
  const jan2 = Date.parse("2027-01-02T03:00:00Z");
  assert.deepEqual(pickJob(db, jan2), { kind: "MEMBERSHIP", promotionId: "new-year-2027-471" });
  finishCollectionRun(db, startCollectionRun(db, { kind: "MEMBERSHIP", promotionId: "new-year-2027-471", startedAt: new Date(jan2).toISOString() }), { finishedAt: new Date(jan2).toISOString(), status: "COMPLETE" });
  assert.deepEqual(pickJob(db, jan2), { kind: "BANNERS" }, "NEW YEAR just read: MERRY (due, never read by a run) is still not picked");
  assert.deepEqual(pickJob(db, Date.parse("2026-12-30T03:00:00Z")), { kind: "MEMBERSHIP", promotionId: "merry-samplas-471" }, "before the NEW YEAR start MERRY is read");
  assert.equal(promotionDetail(db, "merry-samplas-471", Date.parse("2027-01-02T03:00:00Z")).states.categoryReusedBy.promotionId, "new-year-2027-471");
  assert.equal(promotionDetail(db, "merry-samplas-471", Date.parse("2026-12-30T03:00:00Z")).states.categoryReusedBy, null, "before the NEW YEAR start");
  // Attribution cap: without a confirmed reuse a later MERRY product sale is unverified for MERRY; with REUSED it is
  // past the cap (the NEW YEAR start day, date only) and not MERRY's at all. The confirmed figure stays 20,000.
  const late = order("late", "2027-01-02T10:00:00", 7000, [item(1, 7000)]);
  const uncapped = sales([...orders, late], after.segments);
  assert.deepEqual(uncapped.productSales.byBasis.UNVERIFIED.byReason, { MEMBERSHIP_AFTER_LAST_OBSERVATION: { amount: 7000, quantity: 1, orderCount: 1 } });
  setPromotionRelation(db, "merry-samplas-471", { relatedId: "new-year-2027-471", relation: "REUSED", successorId: "new-year-2027-471", source: "test" },
    { ...who, expectedRevision: getPromotion(db, "merry-samplas-471").revision, relatedExpectedRevision: getPromotion(db, "new-year-2027-471").revision });
  const capped = promotionMembershipTimeline(db, "merry-samplas-471");
  assert.equal(capped.attributionCap.at, "2026-12-31T15:00:00.000Z");
  const merryCapped = sales([...orders, late], capped.segments);
  assert.equal(merryCapped.productSales.confirmedSubtotal, 20000);
  assert.equal(merryCapped.productSales.byBasis.UNVERIFIED.amount, 0, "the 01-02 sale is after the cap: not MERRY's, not even unverified");
  assert.equal(capped.ignoredObservations, 2);
});

test("sales: unverified membership is reported apart and never in the confirmed figures; restored evidence is its own basis", () => {
  const segments = [
    { kind: "NO_OBSERVATION", from: kst("2026-12-17T00:00:00"), to: kst("2026-12-29T00:00:00"), observed: new Set(), restored: new Set(["1"]), unverified: new Set(["2"]) }
  ];
  const result = sales([order("a", "2026-12-20T10:00:00", 30000, [item(1, 10000), item(2, 20000)]), order("b", "2026-12-21T10:00:00", 5000, [item(9, 5000)])], segments);
  assert.equal(result.productSales.status, "PARTIAL");
  assert.deepEqual(result.productSales.unverified, ["MEMBERSHIP_UNVERIFIED_ITEMS"]);
  assert.equal(result.productSales.amount, null);
  assert.equal(result.productSales.confirmedSubtotal, 10000);
  assert.deepEqual(result.productSales.byBasis, {
    OBSERVED_HISTORY: { amount: 0, quantity: 0, orderCount: 0, rule: "IN_BOTH_CONSECUTIVE_COMPLETE_OBSERVATIONS" },
    RESTORED_EVIDENCE: { amount: 10000, quantity: 1, orderCount: 1, rule: "CONFIRMED_IN_RESTORED_EVIDENCE_OUTSIDE_OBSERVED_TIME" },
    UNVERIFIED: { amount: 20000, quantity: 1, productNos: ["2"], orderTimeUnverified: null,
      byReason: { MEMBERSHIP_NO_OBSERVATION: { amount: 20000, quantity: 1, orderCount: 1 } } }
  });
  assert.deepEqual(result.products.map((p) => p.productNo), ["1"]);
  assert.equal(result.revenue, 30000, "whole-order reference total of the one order with a confirmed product");
  assert.equal(sales([], null).productSales.status, "UNAVAILABLE", "no history: no figures, never the current category");
  assert.deepEqual(sales([], null).productSales.unverified, ["MEMBERSHIP_HISTORY_UNAVAILABLE"]);
});

test("sales: a cancel or return after the end lowers the figure (status at query time); membership stays as it was", () => {
  const segments = [{ kind: "BETWEEN_OBSERVATIONS", from: kst("2026-12-17T00:00:00"), to: kst("2026-12-29T00:00:00"), observed: new Set(["1"]), restored: new Set(), unverified: new Set() }];
  const placed = [order("a", "2026-12-20T10:00:00", 10000, [item(1, 10000)]), order("b", "2026-12-21T10:00:00", 15000, [item(1, 15000)])];
  assert.equal(sales(placed, segments).productSales.amount, 25000);
  const later = [placed[0], { ...placed[1], canceled: "T", cancel_date: "2027-01-02" }];
  assert.equal(sales(later, segments).productSales.amount, 10000);
  assert.equal(sales(later, segments).products[0].productNo, "1");
  assert.deepEqual(promotionOrderTime({ order_date: "2026-12-20T10:00:00+09:00" }), { exact: true, from: kst("2026-12-20T10:00:00"), to: kst("2026-12-20T10:00:00") + 1 });
  assert.deepEqual(promotionOrderTime({ order_date: "2026-12-20" }), { exact: false, from: kst("2026-12-20T00:00:00"), to: kst("2026-12-21T00:00:00") }, "a bare date is the whole KST day, never 00:00");
  assert.deepEqual(promotionOrderTime({}), { exact: false, from: -Infinity, to: Infinity });
});

test("sales: two segments of one promotion add up exactly (per-order allocation) and a product sold in both is one product", () => {
  const segments = [
    { kind: "BETWEEN_OBSERVATIONS", from: kst("2026-12-17T00:00:00"), to: kst("2026-12-20T00:00:00"), observed: new Set(["1", "2"]), restored: new Set(), unverified: new Set() },
    { kind: "BETWEEN_OBSERVATIONS", from: kst("2026-12-20T00:00:00"), to: kst("2026-12-29T00:00:00"), observed: new Set(["1"]), restored: new Set(), unverified: new Set() }
  ];
  const result = sales([
    order("a", "2026-12-18T10:00:00", 30000, [item(1, 10000), item(2, 20000)]),
    order("b", "2026-12-22T10:00:00", 12000, [item(1, 12000), item(9, 0)])
  ], segments);
  assert.equal(result.productSales.amount, 42000);
  assert.deepEqual(result.products.map((p) => [p.productNo, p.quantitySold, p.productSalesAmount]), [["1", 2, 22000], ["2", 1, 20000]]);
  assert.deepEqual(result.brands.map((b) => [b.brand_code, b.soldProductCount]), [[result.brands[0].brand_code, 2]]);
  assert.equal(result.orderCount, 2);
});

test("evidence import: validated, append-only, same file twice changes nothing, audited; never becomes an observation", () => {
  const { db } = fresh();
  registerPromotion(db, { promotionId: "merry-samplas-471", name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", periodSource: "TEST" }, who);
  const input = { sourceName: "selection sheet", sourceSha256: "a".repeat(64), members: [
    { productNo: "16123", categoryNo: 474, confidence: "CONFIRMED", evidence: "SELECTION_SHEET_EXACT_NAME" },
    { productNo: "15133", categoryNo: 475, confidence: "CONFIRMED", evidence: "DIRECTOR_PRODUCT_URL" },
    { productNo: "15179", categoryNo: 474, confidence: "UNCERTAIN", evidence: "SELECTION_SHEET_NAME_TWO_PRODUCTS" }
  ] };
  for (const [bad, c] of [[{ ...input, sourceSha256: "x" }, "INVALID_EVIDENCE"], [{ ...input, members: [input.members[0], input.members[0]] }, "INVALID_EVIDENCE"],
    [{ ...input, members: [{ ...input.members[0], confidence: "PROBABLE" }] }, "INVALID_EVIDENCE"], [{ ...input, members: [{ ...input.members[0], evidence: "sheet" }] }, "INVALID_EVIDENCE"]]) {
    assert.throws(() => importMembershipEvidence(db, "merry-samplas-471", bad, who), code(c));
  }
  assert.throws(() => importMembershipEvidence(db, "nope-471", input, who), code("NOT_FOUND"));
  const first = importMembershipEvidence(db, "merry-samplas-471", input, who);
  assert.deepEqual([first.imported, first.memberCount, first.byConfidence, first.byEvidence.DIRECTOR_PRODUCT_URL], [true, 3, { CONFIRMED: 2, UNCERTAIN: 1 }, 1]);
  assert.equal(importMembershipEvidence(db, "merry-samplas-471", input, who).imported, false, "same source file: no second row");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM membership_evidence").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM promotion_events WHERE action = 'EVIDENCE_IMPORTED'").get().n, 1);
  assert.equal(membershipHistory(db, "merry-samplas-471").observations, 0, "evidence is not an observation");
  assert.equal(latestMembershipEvidence(db, "merry-samplas-471").members.find((m) => m.productNo === "15133").evidence, "DIRECTOR_PRODUCT_URL");
  const t = promotionMembershipTimeline(db, "merry-samplas-471");
  // STEP 02-F-R-4: the start is a date only: 12-17 itself is BOUNDARY_UNCONFIRMED, evidence counts from 12-18 00:00 KST.
  assert.deepEqual(t.segments.map(sets), [
    { kind: "NO_OBSERVATION", observed: [], restored: [], unverified: ["15133", "15179", "16123"] },
    { kind: "NO_OBSERVATION", observed: [], restored: ["15133", "16123"], unverified: ["15179"] }
  ]);
  assert.deepEqual(Object.keys(t.segments[0].unverifiedBy), ["BOUNDARY_UNCONFIRMED"]);
  assert.equal(t.segments[1].from, kst("2026-12-18T00:00:00"));
});

test("period: without a confirmed start there are no segments (no figures), whatever was observed", () => {
  const { db } = fresh();
  registerPromotion(db, { promotionId: "merry-samplas-471", name: "MERRY SAMPLAS", rootCategoryNo: 471 }, who);
  observe(db, "merry-samplas-471", "2026-12-28T05:00:00Z", [1]);
  const t = promotionMembershipTimeline(db, "merry-samplas-471");
  assert.equal(t.fromMs, null);
  assert.equal(t.segments, null);
});

test("schema: a version 1 store gains membership_evidence on the next writable open; read-only open refuses it until then", () => {
  const dir = mkdtempSync(join(tmpdir(), "promo-history-"));
  const path = registryStorePath(dir);
  initRegistryStore(path).close();
  const raw = new DatabaseSync(path); raw.exec("DROP TABLE membership_evidence; PRAGMA user_version = 1"); raw.close();
  assert.throws(() => openRegistryStoreReadOnly(path), code("CONFLICT"));
  openRegistryStore(path).close();
  const db = openRegistryStoreReadOnly(path);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, SCHEMA_VERSION);
  db.close();
});

test("import CLI: check mode opens read-only and writes nothing; --apply needs an actor and imports once", () => {
  const { dir, path, db } = fresh();
  registerPromotion(db, { promotionId: "merry-samplas-471", name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", periodSource: "TEST" }, who);
  db.close();
  const file = join(dir, "evidence.json");
  writeFileSync(file, JSON.stringify({ sourceName: "selection sheet", members: [{ productNo: "16123", categoryNo: 474, confidence: "CONFIRMED", evidence: "SELECTION_SHEET_EXACT_NAME" }] }));
  const lines = [];
  const bytes = readFileSync(path);
  assert.deepEqual(runImport(["--store", path, "--promotion", "merry-samplas-471", "--file", file], { out: (l) => lines.push(l) }), { mode: "check", members: 1, confirmed: 1, uncertain: 0 });
  assert.ok(readFileSync(path).equals(bytes), "check mode leaves the store bytes unchanged");
  assert.throws(() => runImport(["--store", path, "--promotion", "merry-samplas-471", "--file", file, "--apply"]), (e) => e.code === "USAGE");
  assert.throws(() => runImport(["--promotion", "merry-samplas-471", "--file", file]), (e) => e.code === "USAGE", "no default store");
  const applied = runImport(["--store", path, "--promotion", "merry-samplas-471", "--file", file, "--apply", "--actor", "director"], { out: (l) => lines.push(l) });
  assert.equal(applied.imported, true);
  const check = openRegistryStoreReadOnly(path);
  assert.equal(latestMembershipEvidence(check, "merry-samplas-471").sourceSha256, createHash("sha256").update(readFileSync(file)).digest("hex"));
  check.close();
  assert.throws(() => runImport(["--store", join(dir, "missing.sqlite"), "--promotion", "x-471", "--file", file, "--apply", "--actor", "d"]), code("NOT_FOUND"), "never creates a store");
});

// STEP 02-F-R-4: the same boundaries given as exact times (12-17 00:00 KST start, 12-29 00:00 KST exclusive end); with
// dates only those two days are BOUNDARY_UNCONFIRMED (see promotion-engine-v3.test.mjs).
test("boundaries: start 00:00 KST in, end+1 00:00 out, an order exactly at a read time counts once; every exact in-period order counted exactly once", () => {
  const { db } = fresh();
  registerPromotion(db, { promotionId: "merry-samplas-471", name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", endDate: "2026-12-29",
    startAt: "2026-12-17T00:00:00+09:00", endAt: "2026-12-29T00:00:00+09:00", periodSource: "TEST" }, who);
  for (const at of ["2026-12-17T03:00:00Z", "2026-12-18T03:00:00Z", "2026-12-19T03:00:00Z"]) observe(db, "merry-samplas-471", at, [1]);
  const evidence = { sourceName: "sheet", sourceSha256: "b".repeat(64), members: [{ productNo: "1", categoryNo: 472, confidence: "CONFIRMED", evidence: "SELECTION_SHEET_EXACT_NAME" }] };
  importMembershipEvidence(db, "merry-samplas-471", evidence, who);
  const { segments } = promotionMembershipTimeline(db, "merry-samplas-471");
  for (let i = 1; i < segments.length; i += 1) assert.equal(segments[i].from, segments[i - 1].to, "segments are contiguous, no gap, no overlap");
  assert.equal(segments[0].from, kst("2026-12-17T00:00:00"));
  assert.equal(segments.at(-1).to, kst("2026-12-29T00:00:00"));
  const at = ["2026-12-17T00:00:00", "2026-12-17T12:00:00", "2026-12-18T12:00:00", "2026-12-19T12:00:00", "2026-12-28T23:59:59"];
  const orders = at.map((t, i) => order(`o${i}`, t, 1000, [item(1, 1000)]))
    .concat([order("pre", "2026-12-16T23:59:59", 1000, [item(1, 1000)]), order("post", "2026-12-29T00:00:00", 1000, [item(1, 1000)])]);
  const result = sales(orders, segments);
  assert.equal(result.productSales.status, "COMPLETE");
  assert.equal(result.quantity, 5, "5 in-period orders, each once; 23:59:59 before the start and 00:00 after the end are out");
  assert.deepEqual([result.productSales.byBasis.RESTORED_EVIDENCE.quantity, result.productSales.byBasis.OBSERVED_HISTORY.quantity], [3, 2],
    "12-17 00:00 (before the first read) and after the last read use the evidence; 12-17 12:00 and 12-18 12:00 are between reads");
  assert.equal(result.productSales.byBasis.OBSERVED_HISTORY.rule, "IN_BOTH_CONSECUTIVE_COMPLETE_OBSERVATIONS", "between reads is an inference, labelled as one");
});

test("order time: an order with only a date is never confirmed; a day that meets a membership change is unverified, not placed at 00:00", () => {
  const segments = [
    { kind: "BETWEEN_OBSERVATIONS", from: kst("2026-12-17T00:00:00"), to: kst("2026-12-20T12:00:00"), observed: new Set(["1", "2"]), restored: new Set(), unverified: new Set() },
    { kind: "BETWEEN_OBSERVATIONS", from: kst("2026-12-20T12:00:00"), to: kst("2026-12-29T00:00:00"), observed: new Set(["1"]), restored: new Set(), unverified: new Set() }
  ];
  const dated = (id, day, items) => ({ order_id: id, order_date: day, canceled: "F", actual_order_amount: { payment_amount: "2000", shipping_fee: "0" }, items });
  const result = sales([dated("d", "2026-12-20", [item(2, 1000), item(1, 1000)]), dated("x", "2026-12-30", [item(1, 2000)]), order("e", "2026-12-21T10:00:00", 500, [item(1, 500)])], segments);
  assert.equal(result.productSales.status, "PARTIAL");
  assert.ok(result.productSales.unverified.includes("ORDER_TIME_UNVERIFIED"));
  assert.ok(!result.productSales.unverified.includes("MEMBERSHIP_UNVERIFIED_ITEMS"));
  assert.equal(result.productSales.confirmedSubtotal, 500, "only the exact-time order is confirmed");
  assert.deepEqual(result.productSales.byBasis.UNVERIFIED.orderTimeUnverified, { orders: 1, amount: 2000, quantity: 2 }, "12-30 is outside the period and left out");
  // If 00:00 KST were assumed, product 2 would have been confirmed in the first segment.
  assert.ok(!result.products.some((p) => p.productNo === "2"));
});

test("operation type: FIXED_PERIOD by default and for existing rows; EVERGREEN only when given; an unknown type is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "promo-history-"));
  const path = registryStorePath(dir);
  initRegistryStore(path).close();
  // A version 1 store (before STEP 02-B): no operation_type column, one promotion.
  const raw = new DatabaseSync(path);
  raw.exec("DROP TABLE membership_evidence; CREATE TABLE p2 AS SELECT promotion_id, name, root_category_no, start_date, end_date, period_source, note, revision, created_at, updated_at, updated_by FROM promotions; DROP TABLE promotions; ALTER TABLE p2 RENAME TO promotions; PRAGMA user_version = 1");
  raw.prepare("INSERT INTO promotions VALUES ('old-sale-300', 'OLD', 300, NULL, NULL, NULL, NULL, 1, 'x', 'x', 'x')").run();
  raw.close();
  const db = openRegistryStore(path);
  assert.equal(getPromotion(db, "old-sale-300").operationType, "FIXED_PERIOD", "existing rows are never made EVERGREEN");
  assert.equal(registerPromotion(db, { promotionId: "merry-samplas-471", name: "MERRY", rootCategoryNo: 471 }, who).operationType, "FIXED_PERIOD");
  assert.equal(registerPromotion(db, { promotionId: "online-garage-sale-425", name: "ONLINE GARAGE SALE", rootCategoryNo: 425, operationType: "EVERGREEN" }, who).operationType, "EVERGREEN");
  assert.throws(() => registerPromotion(db, { promotionId: "x-sale-1", name: "X", rootCategoryNo: 1, operationType: "ALWAYS" }, who), code("INVALID_OPERATION_TYPE"));
  db.close();
});
