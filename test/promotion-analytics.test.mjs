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
  assert.deepEqual([b.targets, b.buyers, b.nonBuyers, b.paidOrders, b.paidAmount, b.completeness], [10, 1, 9, 2, 327000, "COMPLETE"]);
  assert.ok(b.unverified.some(u => /partial cancel\/refund netting is UNVERIFIED/.test(u)));
  // An incomplete read for one member: buyer counts and totals are null, never 0.
  orders.set("cust05", { complete: false, orders: [] });
  const partial = computeBaseline(audience, orders, period, { includeMembers: true });
  assert.deepEqual([partial.buyers, partial.nonBuyers, partial.paidOrders, partial.paidAmount, partial.completeness], [null, null, null, null, "PARTIAL"]);
  assert.equal(partial.members.find(m => m.memberId === "cust05").buyer, null);
  // A counted order without a payment amount: the amount is null, the order count stays.
  orders.set("cust05", { complete: true, orders: [order("20261012-0000007", "2026-10-12", 1, { actual_order_amount: {} })] });
  const noAmount = computeBaseline(audience, orders, period);
  assert.deepEqual([noAmount.buyers, noAmount.paidOrders, noAmount.paidAmount], [2, 3, null]);
});

test("snapshots: the same point and calc version re-collected adds nothing; a later change is a new revision; history stays", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  const base = { campaignId: GARAGE.campaignId, point: "D+7", calcVersion: "v1", asOf: "2026-12-18T06:25:23Z", source: "cafe24 member orders", completeness: "COMPLETE" };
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
  assert.equal(/promotion-analytics/.test(server), false, "server.mjs does not import or open the analytics store");
});

test("store: a backup keeps campaigns, audience classifications and every snapshot revision", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  garageImport(f);
  const base = { campaignId: GARAGE.campaignId, point: "D+0", calcVersion: "v1", asOf: ISSUED_AT, source: "fixture", completeness: "COMPLETE" };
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
  const testRow = all.find(x => x.issueNo === TEST_ISSUE);
  assert.deepEqual([testRow.classification, testRow.testIssue, testRow.actionId], ["TEST", true, "second-action"]);
  assert.deepEqual(audienceSummary(f.db, GARAGE.campaignId), { campaignId: GARAGE.campaignId, customers: 10, testIssues: 0, excluded: 0 });
  assert.equal(audienceSummary(f.db, "second-campaign").customers, 0);
});

test("privacy: snapshots refuse member IDs as keys or values; the default summaries carry counts only", t => {
  const f = fixture(t);
  registerCampaign(f.db, GARAGE);
  garageImport(f);
  const base = { campaignId: GARAGE.campaignId, point: "D+7", calcVersion: "v1", asOf: "2026-12-18T06:25:23Z", source: "fixture", completeness: "COMPLETE" };
  assert.throws(() => saveSnapshot(f.db, { ...base, payload: { buyers: [{ memberId: "x" }] } }), /must not carry member IDs/);
  assert.throws(() => saveSnapshot(f.db, { ...base, payload: { buyerList: ["cust02"] } }), /must not carry member IDs/);
  assert.equal(saveSnapshot(f.db, { ...base, payload: { buyers: 1, paidAmount: 50000 } }).saved, true);
  assert.equal(/cust\d\d|goflvotus/.test(JSON.stringify(audienceSummary(f.db, GARAGE.campaignId))), false);
});
