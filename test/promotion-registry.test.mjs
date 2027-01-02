import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  initRegistryStore, openRegistryStoreReadOnly, registryStorePath, registerPromotion, updatePromotionPeriod, getPromotion, promotionStatus, defaultPeriod,
  observationPolicy, recordMembershipObservation, membershipHistory, recordBannerSighting, saveResult, resultSchedule, promotionDetail, promotionList, RegistryError
} from "../scripts/promotion-registry.mjs";
import { createPromotionRegistryApi } from "../scripts/promotion-registry-api.mjs";
import { analyticsStorePath } from "../scripts/promotion-analytics.mjs";

const fresh = () => { const dir = mkdtempSync(join(tmpdir(), "promo-registry-")); const path = registryStorePath(dir); return { dir, path, db: initRegistryStore(path) }; };
const T = (iso) => () => Date.parse(iso);
const who = { actor: "director@test", now: T("2026-12-28T06:00:00Z") };
const code = (c) => (e) => e instanceof RegistryError && e.code === c;
const H = 3_600_000;

test("store: separate file from the CRM ledger, created only by init, 0600, read-only open never creates", () => {
  const dir = mkdtempSync(join(tmpdir(), "promo-registry-"));
  const path = registryStorePath(dir);
  assert.notEqual(path, analyticsStorePath(dir));
  assert.throws(() => openRegistryStoreReadOnly(path), code("NOT_FOUND"));
  assert.equal(existsSync(path), false, "a read never creates the store");
  initRegistryStore(path).close();
  assert.equal(statSync(path).mode & 0o777, 0o600);
  openRegistryStoreReadOnly(path).close();
  const raw = new DatabaseSync(path); raw.exec("PRAGMA user_version = 9"); raw.close();
  assert.throws(() => openRegistryStoreReadOnly(path), code("CONFLICT"));
});

test("registration: no guessed period, a period needs its source, end needs start, duplicates refused, every change audited", () => {
  const { db } = fresh();
  const garage = registerPromotion(db, { promotionId: "online-garage-sale", name: "ONLINE GARAGE SALE", rootCategoryNo: 425 }, who);
  assert.deepEqual([garage.startDate, garage.endDate, garage.revision], [null, null, 1]);
  assert.throws(() => registerPromotion(db, { promotionId: "online-garage-sale", name: "X", rootCategoryNo: 425 }, who), code("CONFLICT"));
  assert.throws(() => registerPromotion(db, { promotionId: "merry", name: "M", rootCategoryNo: 471, startDate: "2026-12-17" }, who), code("PERIOD_SOURCE_REQUIRED"));
  assert.throws(() => registerPromotion(db, { promotionId: "merry", name: "M", rootCategoryNo: 471, endDate: "2026-12-31", periodSource: "x" }, who), code("INVALID_PERIOD"));
  assert.throws(() => registerPromotion(db, { promotionId: "merry", name: "M", rootCategoryNo: 471, startDate: "2026-12-32", periodSource: "x" }, who), code("INVALID_PERIOD"));
  assert.throws(() => registerPromotion(db, { promotionId: "Bad ID", name: "M", rootCategoryNo: 471 }, who), code("INVALID_ID"));
  assert.throws(() => registerPromotion(db, { promotionId: "merry", name: "M", rootCategoryNo: 471 }, { now: who.now }), code("ACTOR_REQUIRED"));
  const merry = registerPromotion(db, { promotionId: "merry-samplas", name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", periodSource: "DIRECTOR (STEP 03-C-R)" }, who);
  assert.throws(() => updatePromotionPeriod(db, "merry-samplas", { startDate: "2026-12-17", endDate: "2026-12-31", periodSource: "DIRECTOR" }, { ...who, expectedRevision: 0 }), code("REVISION_CONFLICT"));
  const updated = updatePromotionPeriod(db, "merry-samplas", { startDate: "2026-12-17", endDate: "2026-12-31", periodSource: "DIRECTOR" }, { ...who, expectedRevision: merry.revision });
  assert.deepEqual([updated.endDate, updated.revision], ["2026-12-31", 2]);
  const events = db.prepare("SELECT action, before, after FROM promotion_events WHERE promotion_id = 'merry-samplas' ORDER BY rowid").all();
  assert.deepEqual(events.map((e) => e.action), ["REGISTER", "UPDATE_PERIOD"]);
  assert.equal(JSON.parse(events[1].before).endDate, null);
  assert.equal(JSON.parse(events[1].after).endDate, "2026-12-31");
});

test("status, default period and observation policy follow the entered dates; an unconfirmed period is never guessed", () => {
  const p = (startDate, endDate) => ({ startDate, endDate });
  assert.deepEqual(promotionStatus(p(null, null), "2026-12-28"), { status: "PERIOD_UNCONFIRMED", endOpen: true });
  assert.equal(promotionStatus(p("2027-01-01", "2027-01-10"), "2026-12-28").status, "UPCOMING");
  assert.deepEqual(promotionStatus(p("2026-12-17", null), "2026-12-28"), { status: "ACTIVE", endOpen: true });
  assert.equal(promotionStatus(p("2026-12-17", "2026-12-28"), "2026-12-28").status, "ACTIVE", "the end day is still active");
  assert.equal(promotionStatus(p("2026-12-01", "2026-12-27"), "2026-12-28").status, "ENDED");

  assert.deepEqual(defaultPeriod(p("2026-12-17", null), "2026-12-28"), { since: "2026-12-17", until: "2026-12-28", basis: "PROMOTION_PERIOD" });
  assert.deepEqual(defaultPeriod(p("2026-11-01", "2026-11-30"), "2026-12-28"), { since: "2026-11-01", until: "2026-11-30", basis: "PROMOTION_PERIOD" });
  assert.deepEqual(defaultPeriod(p(null, null), "2026-12-28"), { since: "2026-12-01", until: "2026-12-28", basis: "CURRENT_MONTH_PERIOD_UNCONFIRMED" });
  assert.deepEqual(defaultPeriod(p("2027-01-01", null), "2026-12-28"), { since: null, until: null, basis: "NOT_STARTED" });

  const now = Date.parse("2026-12-28T06:00:00Z");
  const active = observationPolicy(p("2026-12-17", null), now, new Date(now - 2 * H).toISOString());
  assert.deepEqual([active.everyMs, active.due], [3 * H, false]);
  assert.equal(observationPolicy(p("2026-12-17", null), now, new Date(now - 3 * H).toISOString()).due, true);
  assert.equal(observationPolicy(p("2026-12-17", null), now, null).due, true, "never observed: due now");
  assert.deepEqual([observationPolicy(p("2027-01-01", null), now, new Date(now - 23 * H).toISOString()).due, observationPolicy(p("2027-01-01", null), now, null).everyMs], [false, 24 * H]);
  const ended = observationPolicy(p("2026-12-01", "2026-12-20"), now, null);
  assert.deepEqual([ended.everyMs, ended.due, ended.reason], [null, false, "ENDED_NO_SCHEDULED_OBSERVATION"]);
  assert.equal(observationPolicy(p(null, null), now, null).everyMs, 24 * H);

  assert.deepEqual(resultSchedule(p("2026-12-17", "2026-12-31")), [{ point: "CLOSE", dueDay: "2027-01-01" }, { point: "D+7", dueDay: "2027-01-07" }, { point: "D+14", dueDay: "2027-01-14" }]);
  assert.deepEqual(resultSchedule(p("2026-12-17", null)), []);
});

const member = (productNo, categoryNo = 472, name = `P${productNo}`) => ({ productNo, categoryNo, productName: name, productCode: `C${productNo}` });
const merryCats = [{ categoryNo: 471, parentNo: 1, name: "MERRY SAMPLAS", depth: 1 }, { categoryNo: 472, parentNo: 471, name: "THE DINNER PARTY", depth: 2 }];

test("membership: an incomplete read changes nothing; a removal stays PENDING until a second complete read agrees", () => {
  const { db } = fresh();
  registerPromotion(db, { promotionId: "merry-samplas", name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", periodSource: "DIRECTOR" }, who);
  const obs = (at, members, complete = true) => recordMembershipObservation(db, "merry-samplas", { observedAt: at, complete, categories: merryCats, members, source: "test", cafe24Calls: 15 });
  obs("2026-12-28T00:00:00Z", [member(1), member(2), member(3)]);
  const sets = () => db.prepare("SELECT COUNT(*) AS n FROM membership_sets").get().n;
  const facts = () => db.prepare("SELECT COUNT(*) AS n FROM product_facts").get().n;
  // A short, failed read: stored as INCOMPLETE, no member set, no fact, no change.
  assert.deepEqual(obs("2026-12-28T03:00:00Z", [member(1)], false), { completeness: "INCOMPLETE", setHash: null });
  assert.deepEqual([sets(), facts()], [1, 3]);
  let h = membershipHistory(db, "merry-samplas");
  assert.deepEqual([h.changes.length, h.currentProductCount, h.lastObservation.completeness, h.currentConfirmed], [0, 3, "INCOMPLETE", false]);
  // One complete read without product 3: a pending removal only.
  obs("2026-12-28T06:00:00Z", [member(1), member(2)]);
  h = membershipHistory(db, "merry-samplas");
  assert.deepEqual(h.changes, [{ productNo: "3", categoryNo: 472, change: "REMOVED", after: "2026-12-28T00:00:00Z", by: "2026-12-28T06:00:00Z", confirmed: false }]);
  // Product 3 back on the next read: the removal is never confirmed (a flapping read), the re-add is pending.
  obs("2026-12-28T09:00:00Z", [member(1), member(2), member(3)]);
  h = membershipHistory(db, "merry-samplas");
  assert.deepEqual(h.changes.map((c) => [c.change, c.productNo, c.confirmed]), [["REMOVED", "3", false], ["ADDED", "3", false]]);
  obs("2026-12-28T12:00:00Z", [member(1), member(2), member(3)]);
  h = membershipHistory(db, "merry-samplas");
  assert.deepEqual(h.changes.map((c) => [c.change, c.productNo, c.confirmed]), [["REMOVED", "3", false], ["ADDED", "3", true]]);
  assert.equal(h.currentConfirmed, true);
  // A real removal confirmed by two complete reads; the product's facts stay for past results.
  obs("2026-12-28T15:00:00Z", [member(1), member(2)]);
  obs("2026-12-28T18:00:00Z", [member(1), member(2)]);
  h = membershipHistory(db, "merry-samplas");
  assert.deepEqual(h.changes.at(-1), { productNo: "3", categoryNo: 472, change: "REMOVED", after: "2026-12-28T12:00:00Z", by: "2026-12-28T15:00:00Z", confirmed: true });
  assert.equal(db.prepare("SELECT product_name FROM product_facts WHERE product_no = '3'").get().product_name, "P3");
  assert.equal(sets(), 2, "identical sets are stored once");
  assert.throws(() => recordMembershipObservation(db, "unknown-promo", { observedAt: "2026-12-28T00:00:00Z", complete: true, members: [], source: "t" }), code("NOT_FOUND"));
});

test("detail: banners join through the category tree; results keep revisions and the two revenue bases apart; states never read as confirmed", () => {
  const { db } = fresh();
  registerPromotion(db, { promotionId: "merry-samplas", name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", periodSource: "DIRECTOR" }, who);
  registerPromotion(db, { promotionId: "online-garage-sale", name: "ONLINE GARAGE SALE", rootCategoryNo: 425 }, who);
  const now = Date.parse("2026-12-28T06:00:00Z");
  let d = promotionDetail(db, "merry-samplas", now);
  assert.deepEqual(d.states, { period: "END_UNCONFIRMED", startPrecision: "DAY", endPrecision: null, membership: "NOT_OBSERVED", membershipHistoryFrom: null, collection: "NONE", categoryReusedBy: null });
  assert.deepEqual([d.promotion.status, d.promotion.endOpen, d.defaultPeriod.since], ["ACTIVE", true, "2026-12-17"]);
  assert.deepEqual(promotionDetail(db, "online-garage-sale", now).states.period, "UNCONFIRMED");

  recordMembershipObservation(db, "merry-samplas", { observedAt: "2026-12-28T05:21:00Z", complete: true, categories: merryCats, members: [member(1)], source: "test" });
  d = promotionDetail(db, "merry-samplas", now);
  assert.equal(d.states.membership, "HISTORY_MISSING_BEFORE_FIRST_OBSERVATION", "first observed after the 12-17 start");
  assert.equal(d.states.collection, "COMPLETE");
  recordMembershipObservation(db, "merry-samplas", { observedAt: "2026-12-28T05:50:00Z", complete: false, source: "test", errorCode: "COUNT_MISMATCH" });
  assert.equal(promotionDetail(db, "merry-samplas", now).states.collection, "INCOMPLETE");
  assert.equal(promotionDetail(db, "merry-samplas", now + 7 * H).states.collection, "INCOMPLETE");
  recordMembershipObservation(db, "merry-samplas", { observedAt: "2026-12-28T05:55:00Z", complete: true, categories: merryCats, members: [member(1)], source: "test" });
  assert.equal(promotionDetail(db, "merry-samplas", now + 7 * H).states.collection, "STALE", "older than twice the 3-hour interval");

  for (const id of ["pc:471:MS1216W.png", "mobile:471:MS1216M.jpg", "pc:472:X.jpg", "pc:425:GA1214W.jpg"]) recordBannerSighting(db, { bannerId: id, seenAt: "2026-12-28T05:00:00Z", source: "home" });
  assert.throws(() => recordBannerSighting(db, { bannerId: "tv:471:x.png", seenAt: "2026-12-28T05:00:00Z", source: "home" }), code("INVALID_BANNER"));
  d = promotionDetail(db, "merry-samplas", now);
  assert.deepEqual(d.banners.map((b) => b.bannerId), ["mobile:471:MS1216M.jpg", "pc:471:MS1216W.png", "pc:472:X.jpg"]);
  assert.deepEqual(promotionDetail(db, "online-garage-sale", now).banners.map((b) => b.bannerId), ["pc:425:GA1214W.jpg"]);

  const base = { promotionId: "merry-samplas", point: "CLOSE", calcVersion: "v1", asOf: "2027-01-01T00:00:00Z", periodSince: "2026-12-17", periodUntil: "2026-12-31" };
  assert.equal(saveResult(db, { ...base, metricBasis: "PROMOTION_PRODUCT_SALES", completeness: "COMPLETE", payload: { amount: 100 } }), 1);
  assert.equal(saveResult(db, { ...base, metricBasis: "PROMOTION_PRODUCT_SALES", completeness: "COMPLETE", payload: { amount: 90 } }), 2, "a new revision, never an overwrite");
  assert.equal(saveResult(db, { ...base, metricBasis: "GA4_ATTRIBUTED_REVENUE", completeness: "UNAVAILABLE", unverified: ["GA4_NOT_CONNECTED"], payload: { amount: null } }), 1);
  assert.throws(() => saveResult(db, { ...base, metricBasis: "REVENUE", completeness: "COMPLETE", payload: {} }), code("INVALID_METRIC_BASIS"));
  assert.throws(() => saveResult(db, { ...base, point: "D+3", metricBasis: "PROMOTION_PRODUCT_SALES", completeness: "COMPLETE", payload: {} }), code("INVALID_POINT"));
  d = promotionDetail(db, "merry-samplas", now);
  assert.deepEqual(d.results.map((r) => [r.metricBasis, r.revision, r.payload.amount]), [["GA4_ATTRIBUTED_REVENUE", 1, null], ["PROMOTION_PRODUCT_SALES", 1, 100], ["PROMOTION_PRODUCT_SALES", 2, 90]]);

  const list = promotionList(db, now);
  assert.deepEqual(list.map((p) => [p.promotionId, p.status]), [["merry-samplas", "ACTIVE"], ["online-garage-sale", "PERIOD_UNCONFIRMED"]]);
});

function call(api, method, path) {
  return new Promise((resolve) => {
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, writeHead(status, h) { this.status = status; Object.assign(this.headers, h); }, end(body) { resolve({ status: this.status, body: JSON.parse(body) }); } };
    api({ method }, res, new URL(`http://x${path}`));
  });
}

test("API: GET only, authorized only, read-only (store bytes unchanged), 503 without a store and no file created", async () => {
  const dir = mkdtempSync(join(tmpdir(), "promo-registry-"));
  const path = registryStorePath(dir);
  const now = () => Date.parse("2026-12-28T06:00:00Z");
  let api = createPromotionRegistryApi({ authorized: () => true, storePath: path, now });
  assert.deepEqual((await call(api, "GET", "/api/promotion-registry/promotions")).body.error, "STORE_UNAVAILABLE");
  assert.equal(existsSync(path), false);
  const db = initRegistryStore(path);
  registerPromotion(db, { promotionId: "merry-samplas", name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", periodSource: "DIRECTOR" }, who);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); db.close();
  const hash = () => createHash("sha256").update(readFileSync(path)).digest("hex");
  const before = hash();
  assert.equal((await call(createPromotionRegistryApi({ authorized: () => false, storePath: path, now }), "GET", "/api/promotion-registry/promotions")).status, 401);
  assert.equal((await call(api, "POST", "/api/promotion-registry/promotions")).status, 401, "STEP 03-D-E: writes need the separate write permission");
  assert.equal((await call(api, "DELETE", "/api/promotion-registry/promotions/merry-samplas")).status, 405, "no delete");
  assert.equal((await call(api, "GET", "/api/promotion-registry/promotions?x=1")).status, 400);
  assert.equal((await call(api, "GET", "/api/promotion-registry/promotions/Bad%20Id")).status, 400);
  assert.equal((await call(api, "GET", "/api/promotion-registry/promotions/new-year-2027")).status, 404);
  assert.equal((await call(api, "GET", "/api/promotion-registry/other")).status, 404);
  const list = await call(api, "GET", "/api/promotion-registry/promotions");
  assert.deepEqual([list.status, list.body.data.promotions.map((p) => p.promotionId)], [200, ["merry-samplas"]]);
  const detail = await call(api, "GET", "/api/promotion-registry/promotions/merry-samplas");
  assert.deepEqual([detail.status, detail.body.data.promotion.status, detail.body.data.defaultPeriod.since], [200, "ACTIVE", "2026-12-17"]);
  assert.equal(hash(), before, "reads leave the store unchanged");
});

test("scope: the registry imports no finance engine and no CRM ledger; the server mounts it behind the promotion gate", () => {
  const src = readFileSync(new URL("../scripts/promotion-registry.mjs", import.meta.url), "utf8") + readFileSync(new URL("../scripts/promotion-registry-api.mjs", import.meta.url), "utf8");
  assert.deepEqual([...src.matchAll(/from "(\.[^"]+)"/g)].map((m) => m[1]).filter((p) => !p.includes("promotion-registry")), []);
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(server, /if \(url\.pathname\.startsWith\("\/api\/promotion-registry\/"\)\) \{\n\s+if \(!isPromotionDashboardAuthorized\(req\)\)/);
});
