import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectCouponLedger, openCouponLedgerStore, summarizeCouponLedger } from "../scripts/coupon-issue-ledger.mjs";

const at = Date.parse("2026-12-04T12:00:00+09:00");
const noop = async () => {};
const options = { source: "FIXTURE", now: () => at, testCouponNos: new Set(), pace: noop, sleep: noop };
const coupon = (coupon_no, issued_count) => ({ shop_no: 1, coupon_no, issued_count });
const row = (number, overrides = {}) => ({
  coupon_no: "101", issue_no: String(60_869_474_274_018_000n + BigInt(number)), member_id: "private-fixture",
  issued_date: "2026-12-01T10:00:00+09:00", expiration_date: "2026-12-10T10:00:00+09:00", used_coupon: "F", ...overrides
});
const rowsOf = n => Array.from({ length: n }, (_, i) => row(i + 1));

function fixture(coupons, rows, intercept = () => undefined) {
  const calls = [];
  const get = async (path, params) => {
    calls.push([path, { ...params }]);
    const override = intercept(path, params, calls);
    if (override !== undefined) return override;
    if (path === "/coupons/count") return { count: coupons.length };
    if (path === "/coupons") return {
      coupons: coupons.filter(c => !params.coupon_no || params.coupon_no === c.coupon_no)
        .slice(params.offset, params.offset + params.limit)
    };
    const no = path.split("/")[2];
    const issues = rows.filter(r => r.coupon_no === no);
    return { issues: params.since_issue_no
      ? issues.filter(r => BigInt(r.issue_no) > BigInt(params.since_issue_no)).slice(0, params.limit)
      : issues.slice(params.offset, params.offset + params.limit) };
  };
  return { get, calls };
}

test("full ledger pages beyond 500 and separates unique orders, TEST and unclassified coupons", async () => {
  const used = { used_coupon: "T", used_date: "2026-12-02T10:00:00+09:00", related_order_id: "20261202-0000001" };
  const issues = [row(1, used), row(2, used), row(3, { expiration_date: "2026-12-04T12:00:00+09:00" }),
    row(4, { expiration_date: null }), ...rowsOf(503).slice(4),
    row(700, { ...used, coupon_no: "102" }), row(701, { ...used, coupon_no: "103" })];
  const coupons = [coupon("101", "503"), coupon("102", 1), coupon("103", 1)];
  for (let i = 0; i < 98; i++) coupons.push(coupon(String(200 + i), 0));
  const { get, calls } = fixture(coupons, issues);
  const snap = await collectCouponLedger(get, { ...options, testCouponNos: new Set(["102"]), campaigns: new Map([["101", "winter"]]) });
  assert.equal(snap.completeness, "COMPLETE");
  assert.equal(snap.issuances.length, 505);
  assert.ok(calls.some(([path, params]) => path === "/coupons" && params.offset === 100));
  assert.ok(calls.some(([path, params]) => path.endsWith("/101/issues") && params.offset === 500));
  assert.ok(!JSON.stringify(snap).includes("private-fixture"));
  const out = summarizeCouponLedger(snap);
  assert.deepEqual([out.issued, out.used, out.usageRate, out.unusedValid, out.unusedExpired, out.validityUnverified,
    out.linkedOrderCount, out.meanHoursToUse, out.timeToUseSampleCount], [504, 3, 3 / 504, 499, 1, 1, 1, 24, 3]);
  assert.ok(out.campaigns.some(c => c.classification === "UNCLASSIFIED" && c.used === 1));
  assert.ok(out.campaigns.some(c => c.campaignId === "winter" && c.issued === 503));
  for (const k of ["actualDiscountCost", "couponOrderNetSales", "contributionMargin", "contributionMarginRate", "incrementalSales"]) {
    assert.equal(out[k], null, k);
  }
});

test("offset 8000 can continue only with the official strictly advancing identifier cursor", async () => {
  const rows = rowsOf(8201);
  const official = fixture([coupon("101", rows.length)], rows);
  const snap = await collectCouponLedger(official.get, { ...options, couponNo: "101" });
  assert.equal(snap.completeness, "COMPLETE");
  assert.equal(snap.issuances.length, 8201);
  assert.ok(official.calls.every(([, p]) => p.offset === undefined || p.offset <= 8000));
  assert.ok(official.calls.some(([, p]) => p.since_issue_no === rows[8099].issue_no && !Object.hasOwn(p, "offset")));
  const stalled = fixture([coupon("101", rows.length)], rows, (_p, q) =>
    q.since_issue_no ? { issues: rows.slice(8000, 8100) } : undefined);
  const bad = await collectCouponLedger(stalled.get, { ...options, couponNo: "101" });
  assert.equal(bad.completeness, "PARTIAL");
  assert.ok(bad.coupons[0].warnings.includes("UNVERIFIED_ISSUE_CURSOR"));
  assert.equal(summarizeCouponLedger(bad).issued, null);
  const reversed = fixture([coupon("101", rows.length)], [...rows].reverse());
  const unordered = await collectCouponLedger(reversed.get, { ...options, couponNo: "101" });
  assert.equal(unordered.completeness, "PARTIAL");
  assert.ok(reversed.calls.every(([, p]) => p.since_issue_no === undefined));
});

test("coupon inventory stops at the documented offset ceiling", async () => {
  const couponRows = Array.from({ length: 8100 }, (_, i) => coupon(String(i + 1), 0));
  const { get, calls } = fixture(couponRows, []);
  // The collection budget ends before issue scans can complete, but the inventory ceiling is distinguishable.
  const snap = await collectCouponLedger(get, { ...options, requestLimit: 82 });
  assert.equal(snap.completeness, "PARTIAL");
  assert.ok(snap.warnings.includes("COUPON_OFFSET_LIMIT"));
  assert.ok(calls.every(([, p]) => p.offset === undefined || p.offset <= 8000));
});

test("gaps, duplicates, conflicting IDs and mutations suppress confirmed metrics", async () => {
  const rows = rowsOf(120);
  for (const [label, intercept, warning] of [
    ["missing page", (p, q) => p.endsWith("/issues") && q.offset === 100 ? { issues: [] } : undefined, "ISSUED_COUNT_MISMATCH"],
    ["duplicate", (p, q) => p.endsWith("/issues") && q.offset === 100 ? { issues: [rows[0], ...rows.slice(101)] } : undefined, "DUPLICATE_ISSUE"],
    ["conflict", (p, q) => p.endsWith("/issues") && q.offset === 100 ?
      { issues: [{ ...rows[0], used_coupon: "T" }, ...rows.slice(101)] } : undefined, "CONFLICTING_ISSUE"],
    ["in-flight redemption", (p, q, calls) => p.endsWith("/issues") && q.offset === 0 && calls.filter(([path]) => path === p).length > 2 ?
      { issues: [{ ...rows[0], used_coupon: "T" }, ...rows.slice(1, 100)] } : undefined, "LEDGER_CHANGED_DURING_SCAN"]
  ]) {
    const { get } = fixture([coupon("101", rows.length)], rows, intercept);
    const snap = await collectCouponLedger(get, { ...options, couponNo: "101" });
    assert.equal(snap.completeness, "PARTIAL", label);
    assert.ok(snap.coupons[0].warnings.includes(warning), label);
    assert.equal(summarizeCouponLedger(snap).issued, null, label);
  }
});

test("a changing coupon count or membership leaves the sheet partial", async () => {
  const { get } = fixture([coupon("101", 1)], [row(1)], (p, _q, calls) => p === "/coupons" && calls.length > 2 ?
    { coupons: [coupon("101", 2)] } : undefined);
  const snap = await collectCouponLedger(get, { ...options, couponNo: "101" });
  assert.equal(snap.completeness, "PARTIAL");
  assert.ok(snap.warnings.includes("COUPON_INVENTORY_CHANGED"));
  assert.equal(summarizeCouponLedger(snap).linkedOrderCount, null);
});

test("bounded retries preserve the previous complete snapshot and never store provider error text", async t => {
  const dir = mkdtempSync(join(tmpdir(), "coupon-ledger-"));
  const path = join(dir, "analytics.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let store = openCouponLedgerStore(path);
  await store.collect(fixture([coupon("101", 1)], [row(1)]).get, options);
  const delays = [];
  const { get, calls } = fixture([coupon("101", 1)], [], p => {
    if (p.endsWith("/issues")) throw Object.assign(new Error("private-error-text"), { httpStatus: 429 });
  });
  await store.collect(get, { ...options, now: () => at + 1000, sleep: async ms => { delays.push(ms); } });
  assert.deepEqual(delays, [1000, 2000]);
  assert.equal(calls.filter(([p]) => p.endsWith("/issues")).length, 3);
  store.close();
  store = openCouponLedgerStore(path);
  try {
    const latest = store.latest({ source: "FIXTURE" });
    assert.equal(latest.completeness, "PARTIAL");
    assert.ok(latest.coupons[0].warnings.includes("HTTP_429"));
    assert.ok(!JSON.stringify(latest).includes("private-error-text"));
    assert.equal(store.latest({ source: "FIXTURE", completeOnly: true }).issuances.length, 1);
    assert.equal(store.latest(), null);
  } finally { store.close(); }
});

test("unknown use state suppresses usage rate and condition-based coupon rows stay partial", async () => {
  const normal = await collectCouponLedger(fixture([coupon("101", 1)], [row(1, { used_coupon: null })]).get, options);
  const out = summarizeCouponLedger(normal);
  assert.deepEqual([out.issued, out.used, out.usageRate, out.validityUnverified], [1, null, null, 1]);
  const condition = await collectCouponLedger(fixture([{ ...coupon("101", 1), issue_sub_type: "T" }], [row(1)]).get, options);
  assert.equal(condition.completeness, "PARTIAL");
  assert.ok(condition.coupons[0].warnings.includes("CONDITIONAL_ISSUANCE_NO_FULL_LEDGER"));
});
