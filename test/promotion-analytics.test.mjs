// PROMOTION ANALYTICS STEP 2: local fixtures only. No Cafe24 call; the coupon store is a fixture file opened read-only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "../scripts/coupon-write-flow.mjs";
import {
  analyticsStorePath, audienceSummary, backupAnalyticsStore, baselinePeriod, campaignAudience, computeBaseline, getCampaign,
  importCampaignAudience, initAnalyticsStore, openAnalyticsStore, registerCampaign, reportingPoints, saveSnapshot, snapshotHistory, updateCampaign
} from "../scripts/promotion-analytics.mjs";

const COUPON = "6086973523300001311";
const ACTION = "31a160a2-d716-4795-a6a9-60e2ff223939";
const TEST_ISSUE = "6086973556601830181";
const ISSUED_AT = "2026-12-11T06:25:23.000Z"; // 15:25:23 KST
const CUSTOMERS = Array.from({ length: 10 }, (_, i) => `cust${String(i + 1).padStart(2, "0")}`);
const issueNo = i => String(6087006700000001000n + BigInt(i));

const GARAGE = {
  campaignId: "garage-receipt-final", campaignName: "GARAGE SALE 26AW RECEIPT EVENT", campaignType: "CRM_CONVERSION",
  objective: "Online purchase conversion of receipt-event customers", primaryKpi: "online purchase conversion rate of the audience",
  secondaryKpis: ["conversion of members without an online order in the 90 days before issue", "coupon use rate", "coupon order sales", "repurchase rate"],
  targetDefinition: { source: "COUPON DIRECTOR approved issue action", actionIds: [ACTION] },
  coupons: [{ couponNo: COUPON, termsSnapshot: { benefit: "10%", amountBasis: "I", validDays: 90 } }],
  campaignStartAt: "2026-12-11T15:25:23+09:00", campaignEndAt: "2027-03-11T15:25:23+09:00",
  baselinePeriod: { since: "2026-09-12", until: "2026-12-10" }
};

// A coupon store as COUPON DIRECTOR leaves it: the approved action with ten verified items, plus a second action of the
// same campaign whose items are not verified.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "promo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const couponStorePath = join(dir, "coupon-write.sqlite");
  const store = openStore(couponStorePath);
  const action = (id, campaign, members) => store.prepare("INSERT INTO actions (id, kind, campaign, requester, input, terms, request_hash, created, expires, state, consumed) VALUES (?, 'issue', ?, 'op', '{}', ?, 'h', 0, 0, 'done', 1)")
    .run(id, campaign, JSON.stringify({ couponNo: COUPON, memberIds: members, nativeBulk: true }));
  const item = (actionId, seq, memberId, status, verification) => store.prepare("INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, result, updated) VALUES (?, ?, ?, ?, 'POST', 'p', '{}', 'h', ?, ?, ?)")
    .run(`issue:${COUPON}:${memberId}`, actionId, seq, JSON.stringify({ couponNo: COUPON, memberId }), status, JSON.stringify({ verification }), Date.parse(ISSUED_AT) + 60_000);
  action(ACTION, "garage-receipt-final", CUSTOMERS);
  CUSTOMERS.forEach((m, i) => item(ACTION, i, m, "verified", { issueNo: issueNo(i), issuedDate: "2026-12-11T15:25:23+09:00" }));
  action("later-action", "garage-receipt-final", ["late01", "late02", "late03", "late04"]);
  [["late01", "submitted"], ["late02", "failed"], ["late03", "uncertain"], ["late04", "not_sent"]].forEach(([m, st], i) => item("later-action", i, m, st, {}));
  action("other-campaign-action", "other-campaign", ["cust99"]);
  store.close();
  const ledgerRow = (no, member, date = "2026-12-11T15:25:23+09:00") => ({ coupon_no: COUPON, issue_no: no, member_id: member, issued_date: date, expiration_date: "2027-03-11T15:25:23+09:00" });
  const ledger = { complete: true, issuedCount: 11, rows: [ledgerRow(TEST_ISSUE, "goflvotus", "2026-12-08T10:00:00+09:00"), ...CUSTOMERS.map((m, i) => ledgerRow(issueNo(i), m))] };
  const db = initAnalyticsStore(analyticsStorePath(join(dir, "work")));
  return { dir, couponStorePath, db, ledger, ledgerRow, action, item: null };
}
const garageImport = (f, extra = {}) => importCampaignAudience(f.db, { couponStorePath: f.couponStorePath, campaignId: GARAGE.campaignId, actionId: ACTION,
  ledger: f.ledger, testMemberIds: ["goflvotus", "test1234", "test12345"], excludeIssueNos: { [TEST_ISSUE]: "test issue before the campaign (goflvotus)" }, ...extra });
const fileHash = path => createHash("sha256").update(readFileSync(path)).digest("hex");

test("campaign ledger: registering the same campaign twice is a no-op; other settings need an update with the read version", t => {
  const f = fixture(t);
  const first = registerCampaign(f.db, GARAGE, Date.parse("2026-12-12T00:00:00Z"));
  assert.equal(first.created, true);
  assert.deepEqual([first.campaign.schemaVersion, first.campaign.reportingWindows, first.campaign.campaignStatus], [1, [0, 7, 14, 30, 60, 90], "DRAFT"]);
  assert.equal(registerCampaign(f.db, GARAGE).created, false);
  assert.throws(() => registerCampaign(f.db, { ...GARAGE, primaryKpi: "other" }), /already exists with other settings/);
  // A promotion without a coupon is accepted.
  assert.equal(registerCampaign(f.db, { campaignId: "winter-vip-event", campaignName: "VIP", campaignType: "VIP", primaryKpi: "VIP repurchase",
    campaignStartAt: "2027-01-01T00:00:00+09:00" }).campaign.coupons.length, 0);
  assert.throws(() => registerCampaign(f.db, { ...GARAGE, campaignId: "x" }), /campaignId/);
  assert.throws(() => registerCampaign(f.db, { ...GARAGE, campaignId: "bad-type", campaignType: "FLASH" }), /campaignType/);
  const read = getCampaign(f.db, GARAGE.campaignId);
  const updated = updateCampaign(f.db, { ...GARAGE, campaignStatus: "ACTIVE" }, read.updatedAt, Date.parse("2026-12-13T00:00:00Z"));
  assert.equal(updated.campaignStatus, "ACTIVE");
  assert.throws(() => updateCampaign(f.db, GARAGE, read.updatedAt), /changed since it was read/);
});

test("audience: ten verified customers and the one test issue are fixed apart; a re-import adds nothing; the coupon store is untouched", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  const before = fileHash(f.couponStorePath);
  const first = garageImport(f);
  assert.deepEqual([first.inserted, first.unchanged, first.conflicts], [11, 0, []]);
  const rows = campaignAudience(f.db, GARAGE.campaignId);
  const customers = rows.filter(r => r.classification === "CUSTOMER");
  assert.deepEqual(customers.map(r => r.memberId), CUSTOMERS);
  assert.ok(customers.every(r => r.actionId === ACTION && r.source === "coupon-director-verified" && r.verifiedAt && r.expiresAt === "2027-03-11T06:25:23.000Z"));
  const testRow = rows.find(r => r.issueNo === TEST_ISSUE);
  assert.deepEqual([testRow.classification, testRow.testIssue, testRow.actionId, testRow.exclusionReason], ["TEST", true, null, "test issue before the campaign (goflvotus)"]);
  const again = garageImport(f);
  assert.deepEqual([again.inserted, again.unchanged, again.conflicts], [0, 11, []]);
  assert.equal(campaignAudience(f.db, GARAGE.campaignId).length, 11);
  assert.equal(fileHash(f.couponStorePath), before, "the coupon write store is only read");
  // Only member IDs: no name, contact or address column exists.
  assert.deepEqual(f.db.prepare("SELECT name FROM pragma_table_info('audience')").all().map(c => c.name),
    ["coupon_no", "issue_no", "campaign_id", "action_id", "member_id", "issued_at", "expires_at", "classification", "test_issue",
      "exclusion_reason", "source", "verified_at", "imported_at", "import_basis"]);
});

test("audience: unverified, failed, uncertain and unsent items are never issued audience; a later verify lets them be claimed", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  garageImport(f);
  // late01 was in fact issued (ledger shows it) but the store still says submitted.
  f.ledger.rows.push(f.ledgerRow("7000000000000000001", "late01"));
  f.ledger.issuedCount = f.ledger.rows.length;
  const r = importCampaignAudience(f.db, { couponStorePath: f.couponStorePath, campaignId: GARAGE.campaignId, actionId: "later-action", ledger: f.ledger, testMemberIds: [] });
  assert.deepEqual(r.skipped, { submitted: 1, failed: 1, uncertain: 1, not_sent: 1 });
  const late = campaignAudience(f.db, GARAGE.campaignId).find(x => x.memberId === "late01");
  assert.deepEqual([late.classification, late.actionId, late.exclusionReason], ["EXCLUDED", null, "not issued by this campaign action"]);
  assert.equal(campaignAudience(f.db, GARAGE.campaignId).filter(x => x.classification === "CUSTOMER").length, 10);
  // Verify later marks it verified: the ledger-only row is claimed by the action.
  const store = openStore(f.couponStorePath);
  store.prepare("UPDATE items SET status = 'verified', result = ? WHERE key = ?").run(JSON.stringify({ verification: { issueNo: "7000000000000000001" } }), `issue:${COUPON}:late01`);
  store.close();
  const claimed = importCampaignAudience(f.db, { couponStorePath: f.couponStorePath, campaignId: GARAGE.campaignId, actionId: "later-action", ledger: f.ledger, testMemberIds: [] });
  assert.equal(claimed.claimed, 1);
  const now = campaignAudience(f.db, GARAGE.campaignId).find(x => x.memberId === "late01");
  assert.deepEqual([now.classification, now.actionId], ["CUSTOMER", "later-action"]);
});

test("audience: a later change of the test member list never changes stored classifications", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  garageImport(f);
  // Test list emptied, and a real customer added to it by mistake: the stored rows stay as first fixed.
  const r = garageImport(f, { testMemberIds: ["cust01"], excludeIssueNos: {} });
  assert.equal(r.inserted, 0);
  assert.deepEqual(r.conflicts.map(c => [c.kept, c.offered]).sort(), [["CUSTOMER", "TEST"], ["TEST", "EXCLUDED"]]);
  const rows = campaignAudience(f.db, GARAGE.campaignId);
  assert.equal(rows.find(x => x.memberId === "cust01").classification, "CUSTOMER");
  assert.equal(rows.find(x => x.issueNo === TEST_ISSUE).classification, "TEST");
  assert.equal(rows.filter(x => x.classification === "CUSTOMER").length, 10);
});

test("audience: attribution only through the campaign's own action, a complete ledger and matching issue numbers", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  assert.throws(() => importCampaignAudience(f.db, { couponStorePath: f.couponStorePath, campaignId: GARAGE.campaignId, actionId: "other-campaign-action", ledger: f.ledger }), /not an issue action of this campaign/);
  assert.throws(() => garageImport(f, { ledger: { complete: false, issuedCount: 11, rows: f.ledger.rows } }), /read completely/);
  assert.throws(() => garageImport(f, { ledger: { complete: true, issuedCount: 12, rows: [...f.ledger.rows, f.ledger.rows[1]] } }), /duplicate identities/);
  // A page missing (rows short of issued_count) or no issued_count at all: nothing is aggregated.
  assert.throws(() => garageImport(f, { ledger: { complete: true, issuedCount: 12, rows: f.ledger.rows } }), /do not match the coupon issued_count \(12\)/);
  assert.throws(() => garageImport(f, { ledger: { complete: true, rows: f.ledger.rows } }), /issued_count \(missing\)/);
  assert.equal(campaignAudience(f.db, GARAGE.campaignId).length, 0);
  assert.throws(() => importCampaignAudience(f.db, { couponStorePath: f.couponStorePath, campaignId: "nope", actionId: ACTION, ledger: f.ledger }), /register the campaign first/);
  // A verified record whose issue is missing from the ledger (or shows another member) is not counted.
  const rows = f.ledger.rows.filter(x => x.member_id !== "cust03").map(x => x.member_id === "cust04" ? { ...x, member_id: "someone" } : x);
  const r = garageImport(f, { ledger: { complete: true, issuedCount: rows.length, rows } });
  assert.equal(r.skipped.verifiedNotInLedger, 2);
  assert.equal(campaignAudience(f.db, GARAGE.campaignId).filter(x => x.classification === "CUSTOMER").length, 8);
});

test("baseline: 90 whole KST days before the issue day; reproduces 1 buyer, 9 non-buyers, 2 orders, 327,000 from order rows", t => {
  const period = baselinePeriod(ISSUED_AT);
  assert.deepEqual([period.since, period.until], ["2026-09-12", "2026-12-10"]);
  const audience = [...CUSTOMERS.map(memberId => ({ memberId, classification: "CUSTOMER" })), { memberId: "goflvotus", classification: "TEST" }];
  const order = (id, date, amount, extra = {}) => ({ order_id: id, order_date: `${date}T12:00:00+09:00`, paid: "T", canceled: "F", actual_order_amount: { payment_amount: String(amount) }, ...extra });
  const orders = new Map(CUSTOMERS.map(m => [m, { complete: true, orders: [] }]));
  orders.set("cust01", { complete: true, orders: [order("20261001-0000001", "2026-10-01", 200000), order("20261120-0000002", "2026-11-20", 127000),
    order("20261120-0000002", "2026-11-20", 127000), // the same order twice counts once
    order("20261105-0000003", "2026-11-05", 90000, { canceled: "T" }), order("20261211-0000004", "2026-12-11", 50000), // issue day: outside
    order("20260911-0000005", "2026-09-11", 70000), order("20261102-0000006", "2026-11-02", 30000, { paid: "F" })] });
  orders.set("goflvotus", { complete: true, orders: [order("20261010-0000009", "2026-10-10", 999000)] }); // test account: not counted
  const b = computeBaseline(audience, orders, period, { includeMembers: true });
  assert.equal(computeBaseline(audience, orders, period).members, undefined, "member rows only on request");
  assert.deepEqual([b.issuedCouponCount, b.uniqueCustomerCount, b.buyers, b.nonBuyers, b.paidOrders, b.paidAmount, b.readCompleteness, b.completeness],
    [10, 10, 1, 9, 2, 327000, "COMPLETE", "COMPLETE"]);
  assert.ok(b.unverified.some(u => /partial cancel\/refund netting is UNVERIFIED/.test(u)));
  // An incomplete read for one member: buyer counts and totals are null, never 0.
  orders.set("cust05", { complete: false, orders: [] });
  const partial = computeBaseline(audience, orders, period, { includeMembers: true });
  assert.deepEqual([partial.buyers, partial.nonBuyers, partial.paidOrders, partial.paidAmount, partial.readCompleteness, partial.completeness], [null, null, null, null, "PARTIAL", "PARTIAL"]);
  assert.equal(partial.members.find(m => m.memberId === "cust05").buyer, null);
  // A counted order without a payment amount: the amount is null, the order count stays.
  orders.set("cust05", { complete: true, orders: [order("20261012-0000007", "2026-10-12", 1, { actual_order_amount: {} })] });
  const noAmount = computeBaseline(audience, orders, period);
  assert.deepEqual([noAmount.buyers, noAmount.paidOrders, noAmount.paidAmount], [2, 3, null]);
});

test("snapshots: the same point and calc version re-collected adds nothing; a later change is a new revision; history stays", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  const base = { campaignId: GARAGE.campaignId, point: "D+7", calcVersion: "v1", asOf: "2026-12-18T06:25:23Z", source: "cafe24 member orders", readCompleteness: "COMPLETE", completeness: "COMPLETE" };
  assert.deepEqual(saveSnapshot(f.db, { ...base, payload: { buyers: 1, paidAmount: 50000 } }), { saved: true, revision: 1 });
  assert.deepEqual(saveSnapshot(f.db, { ...base, payload: { buyers: 1, paidAmount: 50000 } }), { saved: false, revision: 1 });
  assert.deepEqual(saveSnapshot(f.db, { ...base, payload: { buyers: 0, paidAmount: 0 }, unverified: ["order 20261215-0000001 canceled after the first read"] }), { saved: true, revision: 2 });
  assert.deepEqual(saveSnapshot(f.db, { ...base, calcVersion: "v2", payload: { buyers: 1 } }), { saved: true, revision: 1 });
  const history = snapshotHistory(f.db, GARAGE.campaignId, "D+7", "v1");
  assert.deepEqual(history.map(h => [h.revision, h.payload.buyers]), [[1, 1], [2, 0]]);
  assert.deepEqual(history[1].unverified, ["order 20261215-0000001 canceled after the first read"]);
  assert.throws(() => saveSnapshot(f.db, { ...base, point: "D+x", payload: {} }), /point must be/);
  assert.throws(() => saveSnapshot(f.db, { ...base, completeness: "OK", payload: {} }), /completeness/);
  assert.throws(() => saveSnapshot(f.db, { ...base, campaignId: "unknown-campaign", payload: {} }), /unknown campaign/);
  assert.deepEqual(reportingPoints(ISSUED_AT).map(p => p.point), ["D+0", "D+7", "D+14", "D+30", "D+60", "D+90"]);
  assert.equal(reportingPoints(ISSUED_AT).at(-1).asOf, "2027-03-11T06:25:23.000Z");
});

// ---- STEP 2-A review ----
test("store: never created by opening; explicit init only; 0600 files (with WAL/SHM), 0700 folder; newer schema refused; server start does not load it", t => {
  const dir = mkdtempSync(join(tmpdir(), "promo-store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = analyticsStorePath(join(dir, "work"));
  assert.equal(path, join(dir, "work", "promotion-analytics", "promotion-analytics.sqlite"));
  assert.throws(() => openAnalyticsStore(path), /does not exist .*initialise it explicitly/);
  assert.equal(existsSync(path), false);
  const db = initAnalyticsStore(path);
  registerCampaign(db, GARAGE);
  const mode = p => statSync(p).mode & 0o777;
  assert.deepEqual([mode(path), mode(`${path}-wal`), mode(`${path}-shm`), mode(join(dir, "work", "promotion-analytics"))], [0o600, 0o600, 0o600, 0o700]);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 1);
  db.exec("PRAGMA user_version = 2");
  db.close();
  assert.throws(() => openAnalyticsStore(path), /schema 2 is newer than this code \(1\)/);
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  // STEP 5-B: the only reference is the dashboard route prefix, served by a lazy import (nothing loaded at start).
  assert.equal(/promotion-analytics/.test(server.replace('url.pathname.startsWith("/api/promotion-analytics/")', "")), false, "server.mjs does not import or open the analytics store");
  assert.doesNotMatch(server, /^import .*promotion-/m);
});

test("store: a backup keeps campaigns, audience classifications and every snapshot revision", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  garageImport(f);
  const base = { campaignId: GARAGE.campaignId, point: "D+0", calcVersion: "v1", asOf: ISSUED_AT, source: "fixture", readCompleteness: "COMPLETE", completeness: "COMPLETE" };
  saveSnapshot(f.db, { ...base, payload: { buyers: 0 } });
  saveSnapshot(f.db, { ...base, payload: { buyers: 1 } });
  const copy = backupAnalyticsStore(f.db, join(f.dir, "backup", "promotion-analytics-20261211.sqlite"));
  assert.throws(() => backupAnalyticsStore(f.db, copy), /already exists/);
  assert.equal(statSync(copy).mode & 0o777, 0o600);
  const restored = openAnalyticsStore(copy);
  assert.deepEqual(campaignAudience(restored, GARAGE.campaignId), campaignAudience(f.db, GARAGE.campaignId));
  assert.deepEqual(snapshotHistory(restored, GARAGE.campaignId, "D+0", "v1").map(h => h.revision), [1, 2]);
  assert.deepEqual(getCampaign(restored, GARAGE.campaignId), getCampaign(f.db, GARAGE.campaignId));
});

test("integrity: a customer issue is never attributed to two campaigns; a TEST issue never turns CUSTOMER when an action claims it", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  registerCampaign(f.db, { ...GARAGE, campaignId: "second-campaign", campaignName: "SECOND" });
  garageImport(f);
  // The second campaign's action claims to have verified cust01's issue and the test issue.
  const store = openStore(f.couponStorePath);
  store.prepare("INSERT INTO actions (id, kind, campaign, requester, input, terms, request_hash, created, expires, state, consumed) VALUES ('second-action', 'issue', 'second-campaign', 'op', '{}', ?, 'h', 0, 0, 'done', 1)")
    .run(JSON.stringify({ couponNo: COUPON }));
  const add = (key, memberId, no) => store.prepare("INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, result, updated) VALUES (?, 'second-action', 0, ?, 'POST', 'p', '{}', 'h', 'verified', ?, 0)")
    .run(key, JSON.stringify({ couponNo: COUPON, memberId }), JSON.stringify({ verification: { issueNo: no } }));
  add("second:cust01", "cust01", issueNo(0));
  add("second:goflvotus", "goflvotus", TEST_ISSUE);
  store.close();
  const r = importCampaignAudience(f.db, { couponStorePath: f.couponStorePath, campaignId: "second-campaign", actionId: "second-action", ledger: f.ledger, testMemberIds: [] });
  assert.ok(r.conflicts.some(c => c.issueNo === issueNo(0)), "cust01 stays with the first campaign");
  const all = [...campaignAudience(f.db, GARAGE.campaignId), ...campaignAudience(f.db, "second-campaign")];
  assert.equal(all.filter(x => x.issueNo === issueNo(0)).length, 1);
  assert.equal(all.find(x => x.issueNo === issueNo(0)).actionId, ACTION);
  // The TEST issue of the first campaign stays there, unclaimed: another campaign's claim is a conflict.
  assert.ok(r.conflicts.some(c => c.issueNo === TEST_ISSUE));
  const testRow = campaignAudience(f.db, GARAGE.campaignId).find(x => x.issueNo === TEST_ISSUE);
  assert.deepEqual([testRow.classification, testRow.testIssue, testRow.actionId, testRow.exclusionReason], ["TEST", true, null, "test issue before the campaign (goflvotus)"]);
  const { asOf, ...counts } = audienceSummary(f.db, GARAGE.campaignId);
  assert.deepEqual(counts, { campaignId: GARAGE.campaignId, audienceStatus: "IMPORTED", issuedCouponCount: 10, uniqueCustomerCount: 10, testIssueCount: 1, excludedIssueCount: 0 });
  assert.equal(audienceSummary(f.db, "second-campaign").issuedCouponCount, 0);
});

test("privacy: snapshots refuse member IDs as keys or values; the default summaries carry counts only", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  garageImport(f);
  const base = { campaignId: GARAGE.campaignId, point: "D+7", calcVersion: "v1", asOf: "2026-12-18T06:25:23Z", source: "fixture", readCompleteness: "COMPLETE", completeness: "COMPLETE" };
  assert.throws(() => saveSnapshot(f.db, { ...base, payload: { buyers: [{ memberId: "x" }] } }), /must not carry member IDs/);
  assert.throws(() => saveSnapshot(f.db, { ...base, payload: { buyerList: ["cust02"] } }), /must not carry member IDs/);
  assert.equal(saveSnapshot(f.db, { ...base, payload: { buyers: 1, paidAmount: 50000 } }).saved, true);
  assert.equal(/cust\d\d|goflvotus/.test(JSON.stringify(audienceSummary(f.db, GARAGE.campaignId))), false);
});

// ---- STEP 2-A final review ----
test("counts: one member holding two coupons of a campaign is one customer and two coupons; orders and amounts count once", t => {
  const f = fixture(t);
  const OTHER = "6086973523300009999";
  registerCampaign(f.db, { ...GARAGE, coupons: [...GARAGE.coupons, { couponNo: OTHER, termsSnapshot: null }] });
  garageImport(f);
  const store = openStore(f.couponStorePath);
  store.prepare("INSERT INTO actions (id, kind, campaign, requester, input, terms, request_hash, created, expires, state, consumed) VALUES ('coupon2-action', 'issue', 'garage-receipt-final', 'op', '{}', ?, 'h', 0, 0, 'done', 1)")
    .run(JSON.stringify({ couponNo: OTHER }));
  store.prepare("INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, result, updated) VALUES ('c2:cust01', 'coupon2-action', 0, ?, 'POST', 'p', '{}', 'h', 'verified', ?, 0)")
    .run(JSON.stringify({ couponNo: OTHER, memberId: "cust01" }), JSON.stringify({ verification: { issueNo: "8000000000000000001" } }));
  store.close();
  const r = importCampaignAudience(f.db, { couponStorePath: f.couponStorePath, campaignId: GARAGE.campaignId, actionId: "coupon2-action", testMemberIds: [],
    ledger: { complete: true, issuedCount: 1, rows: [{ coupon_no: OTHER, issue_no: "8000000000000000001", member_id: "cust01", issued_date: ISSUED_AT }] } });
  assert.equal(r.inserted, 1);
  const summary = audienceSummary(f.db, GARAGE.campaignId);
  assert.deepEqual([summary.issuedCouponCount, summary.uniqueCustomerCount, summary.testIssueCount], [11, 10, 1]);
  const order = (id, amount) => ({ order_id: id, order_date: "2026-10-01T12:00:00+09:00", paid: "T", canceled: "F", actual_order_amount: { payment_amount: String(amount) } });
  const orders = new Map(CUSTOMERS.map(m => [m, { complete: true, orders: [] }]));
  orders.set("cust01", { complete: true, orders: [order("20261001-0000001", 200000), order("20261001-0000002", 127000)] });
  const b = computeBaseline(campaignAudience(f.db, GARAGE.campaignId), orders, baselinePeriod(ISSUED_AT));
  assert.deepEqual([b.issuedCouponCount, b.uniqueCustomerCount, b.buyers, b.nonBuyers, b.paidOrders, b.paidAmount, b.completeness], [11, 10, 1, 9, 2, 327000, "COMPLETE"]);
});

test("baseline: the same order ID under two members is not summed; unknown paid or canceled state, partial cancel and bad amounts are never COMPLETE", () => {
  const period = baselinePeriod(ISSUED_AT);
  const audience = ["a01", "a02", "a03"].map(memberId => ({ memberId, classification: "CUSTOMER" }));
  const order = (id, extra = {}) => ({ order_id: id, order_date: "2026-10-01T12:00:00+09:00", paid: "T", canceled: "F", actual_order_amount: { payment_amount: "1000" }, ...extra });
  const run = byMember => computeBaseline(audience, new Map(Object.entries({ a01: [], a02: [], a03: [], ...byMember }).map(([m, o]) => [m, { complete: true, orders: o }])), period, { includeMembers: true });
  const shared = run({ a01: [order("O-1")], a02: [order("O-1")] });
  assert.deepEqual([shared.buyers, shared.paidOrders, shared.paidAmount, shared.completeness], [null, null, null, "INCONSISTENT"]);
  assert.ok(shared.unverified.includes("the same order_id appears under different members"));
  for (const [extra, reason] of [[{ paid: "M" }, /paid state/], [{ paid: undefined }, /paid state/], [{ canceled: undefined }, /canceled state/], [{ canceled: "X" }, /canceled state/]]) {
    const b = run({ a02: [order("O-2", extra)] });
    assert.deepEqual([b.buyers, b.paidOrders, b.paidAmount, b.completeness], [null, null, null, "UNVERIFIED"], JSON.stringify(extra));
    assert.ok(b.unverified.some(u => reason.test(u)));
  }
  // A member with a counted order is a buyer even if another of its orders is undecided; counts and amounts stay null.
  const mixed = run({ a02: [order("O-3"), order("O-4", { canceled: "M" })] });
  assert.deepEqual([mixed.buyers, mixed.nonBuyers, mixed.paidOrders, mixed.paidAmount, mixed.partialClaimOrders, mixed.completeness], [1, 2, null, null, 1, "UNVERIFIED"]);
  assert.ok(mixed.unverified.some(u => /canceled = M/.test(u)));
  for (const amount of [undefined, "", "abc", "-5"]) {
    const b = run({ a03: [order("O-5", { actual_order_amount: { payment_amount: amount } })] });
    assert.deepEqual([b.buyers, b.paidOrders, b.paidAmount, b.completeness], [1, 1, null, "UNVERIFIED"], String(amount));
  }
});

test("attribution: another campaign's verified action may claim a ledger-only issue; the earlier exclusion stays reproducible; no double counting", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  registerCampaign(f.db, { ...GARAGE, campaignId: "second-campaign", campaignName: "SECOND" });
  f.ledger.rows.push(f.ledgerRow("7000000000000000009", "newcust"));
  f.ledger.issuedCount = f.ledger.rows.length;
  garageImport(f, { now: Date.parse("2026-12-12T00:00:00Z") });
  assert.equal(audienceSummary(f.db, GARAGE.campaignId, { asOf: "2026-12-13T00:00:00Z" }).excludedIssueCount, 1);
  const store = openStore(f.couponStorePath);
  store.prepare("INSERT INTO actions (id, kind, campaign, requester, input, terms, request_hash, created, expires, state, consumed) VALUES ('second-action', 'issue', 'second-campaign', 'op', '{}', ?, 'h', 0, 0, 'done', 1)")
    .run(JSON.stringify({ couponNo: COUPON }));
  store.prepare("INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, result, updated) VALUES ('s:newcust', 'second-action', 0, ?, 'POST', 'p', '{}', 'h', 'verified', ?, 0)")
    .run(JSON.stringify({ couponNo: COUPON, memberId: "newcust" }), JSON.stringify({ verification: { issueNo: "7000000000000000009" } }));
  store.close();
  const r = importCampaignAudience(f.db, { couponStorePath: f.couponStorePath, campaignId: "second-campaign", actionId: "second-action", ledger: f.ledger, testMemberIds: [], now: Date.parse("2026-12-20T00:00:00Z") });
  assert.equal(r.claimed, 1);
  const later = { asOf: "2026-12-21T00:00:00Z" };
  const now = [audienceSummary(f.db, GARAGE.campaignId, later), audienceSummary(f.db, "second-campaign", later)];
  assert.deepEqual(now.map(x => [x.issuedCouponCount, x.excludedIssueCount, x.testIssueCount]), [[10, 0, 1], [1, 0, 0]]);
  // As of before the claim: the first campaign's exclusion is reproduced and the second campaign has nothing.
  const before = [audienceSummary(f.db, GARAGE.campaignId, { asOf: "2026-12-15T00:00:00Z" }), audienceSummary(f.db, "second-campaign", { asOf: "2026-12-15T00:00:00Z" })];
  // The second campaign had no audience import yet: no data, not zero.
  assert.deepEqual(before.map(x => [x.audienceStatus, x.issuedCouponCount, x.excludedIssueCount, x.testIssueCount]), [["IMPORTED", 10, 1, 1], ["NOT_IMPORTED", null, null, null]]);
  // Before the first campaign's own import: no data either.
  assert.equal(audienceSummary(f.db, GARAGE.campaignId, { asOf: "2026-12-11T00:00:00Z" }).audienceStatus, "NOT_IMPORTED");
  // The issue is a customer of exactly one campaign; CUSTOMER rows never move.
  const all = [...campaignAudience(f.db, GARAGE.campaignId), ...campaignAudience(f.db, "second-campaign")];
  assert.equal(all.filter(x => x.issueNo === "7000000000000000009").length, 1);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM audience_changes").get().n, 1);
});
