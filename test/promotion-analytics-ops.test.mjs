// PROMOTION ANALYTICS STEP 2-C: operator commands against a local fixture (temporary folders, a fixture COUPON DIRECTOR
// store and a fake Cafe24 gateway). These are fixture results, not live production checks.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { couponTermsOf, openStore } from "../scripts/coupon-write-flow.mjs";
import { ToolError } from "../scripts/mcp/upstream.mjs";
import { audienceSummary, baselineMemberCounts, campaignAudience, getCampaign, openAnalyticsStore, saveBaselineMembers, saveSnapshot, snapshotHistory } from "../scripts/promotion-analytics.mjs";
import { buildPlan, preflight, registerPlan, runCli } from "../scripts/promotion-analytics-ops.mjs";

const INPUT_FILE = new URL("../docs/promotion-campaigns/garage-receipt-final.json", import.meta.url);
const INPUT = JSON.parse(readFileSync(INPUT_FILE, "utf8"));
const COUPON = INPUT.couponNo;
const ACTION = INPUT.actionId;
const TEST_ISSUE = Object.keys(INPUT.excludeIssueNos)[0];
const CUSTOMERS = Array.from({ length: 10 }, (_, i) => `cust${String(i + 1).padStart(2, "0")}`);
const ISSUED = "2026-12-11T15:25:23+09:00";
const COUPON_ROW = { coupon_no: COUPON, coupon_name: "GARAGE SALE 26AW RECEIPT 10%", benefit_type: "B", benefit_percentage: "10",
  benefit_percentage_max_price: "10000000", available_amount_type: "I", available_period_type: "R", available_day_from_issued: "90",
  available_site: "W,M", available_coupon_count_by_order: "S", send_sms_for_issue: "F", send_email_for_issue: "F", use_notification_when_login: "F" };
const fileHash = p => createHash("sha256").update(readFileSync(p)).digest("hex");
const tree = dir => readdirSync(dir, { recursive: true }).sort();
const NO_MEMBER = /cust\d\d|goflvotus/;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "promo-ops-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const workDir = join(dir, "disk", "work");
  mkdirSync(join(workDir, "coupon-director"), { recursive: true });
  const couponWriteDb = join(workDir, "coupon-director", "coupon-write.sqlite");
  const store = openStore(couponWriteDb);
  store.prepare("INSERT INTO actions (id, kind, campaign, requester, input, terms, request_hash, created, expires, state, consumed) VALUES (?, 'issue', 'garage-receipt-final', 'op', '{}', ?, 'h', 0, 0, 'done', 1)")
    .run(ACTION, JSON.stringify({ couponNo: COUPON, coupon: couponTermsOf(COUPON_ROW), memberIds: CUSTOMERS, nativeBulk: true }));
  CUSTOMERS.forEach((m, i) => store.prepare("INSERT INTO items (key, action_id, seq, target, method, path, body, payload_hash, status, result, updated) VALUES (?, ?, ?, ?, 'POST', 'p', '{}', 'h', 'verified', ?, ?)")
    .run(`issue:${COUPON}:${m}`, ACTION, i, JSON.stringify({ couponNo: COUPON, memberId: m }), JSON.stringify({ verification: { issueNo: String(6087006700000001000n + BigInt(i)), issuedDate: ISSUED } }), Date.parse(ISSUED) + 60_000));
  store.close();
  const issue = (no, member, date = ISSUED) => ({ coupon_no: COUPON, issue_no: no, member_id: member, issued_date: date, expiration_date: "2027-03-11T15:25:23+09:00", used_coupon: "F", used_date: null, related_order_id: null });
  const order = (id, date, amount) => ({ order_id: id, member_id: "cust01", order_date: `${date}T12:00:00+09:00`, paid: "T", canceled: "F", actual_order_amount: { payment_amount: String(amount) } });
  const state = {
    coupon: { ...COUPON_ROW }, issuedCount: null,
    issues: [issue(TEST_ISSUE, "goflvotus", "2026-12-08T10:00:00+09:00"), ...CUSTOMERS.map((m, i) => issue(String(6087006700000001000n + BigInt(i)), m))],
    orders: { cust01: [order("20261001-0000001", "2026-10-01", 200000), order("20261120-0000002", "2026-11-20", 127000), order("20261211-0000003", "2026-12-11", 50000)] },
    failOrders: new Set()
  };
  const upstream = {
    async getCouponJson(path, params) {
      if (path === "/api/coupon-director/coupons") state.onCouponRead?.();
      if (path === "/api/coupon-director/coupons") return { ok: true, coupons: [{ ...state.coupon, issued_count: String(state.issuedCount ?? state.issues.length) }] };
      return { ok: true, issues: state.issues.slice(params.offset, params.offset + params.limit) };
    },
    async getMemberJson(path, params) {
      if (state.failOrders.has(params.member_id)) throw new ToolError("UPSTREAM_UNAVAILABLE", "gateway error");
      const rows = (state.orders[params.member_id] ?? []).filter(o => o.order_date.slice(0, 10) >= params.start_date && o.order_date.slice(0, 10) <= params.end_date);
      return { ok: true, orders: rows.slice(params.offset, params.offset + params.limit) };
    }
  };
  const inputPath = join(dir, "campaign.json");
  writeFileSync(inputPath, JSON.stringify(INPUT));
  const env = { WORK_DIR: workDir, COUPON_TEST_RELEASE_MEMBERS: "goflvotus,test1234,test12345" };
  const cli = (...argv) => runCli([...argv, "--persistent-root", join(dir, "disk")], { env, upstream });
  const storePath = join(workDir, "promotion-analytics", "promotion-analytics.sqlite");
  const plan = () => buildPlan({ up: upstream, input: INPUT, couponStorePath: couponWriteDb, testMemberIds: ["goflvotus", "test1234", "test12345"] });
  return { dir, workDir, couponWriteDb, state, upstream, inputPath, env, cli, storePath, plan };
}

test("preflight: read-only, no file or folder created (with and without a store); blockers for paths, disk and permissions", async t => {
  const f = fixture(t);
  const before = tree(f.dir);
  const pf = await f.cli("preflight");
  assert.equal(pf.ok, true, JSON.stringify(pf.blockers));
  assert.deepEqual([pf.checks.onPersistentDisk, pf.checks.store.exists, pf.checks.couponWriteStore.exists, pf.checks.backupPossible], [true, false, true, true]);
  assert.match(pf.checks.sqliteVersion, /^3\.\d+/);
  assert.deepEqual(tree(f.dir), before, "preflight creates nothing");
  await f.cli("initialize", "--execute");
  const withStore = tree(f.dir);
  const again = await f.cli("preflight");
  assert.deepEqual([again.checks.store.exists, again.checks.store.schemaVersion, again.checks.store.mode, again.checks.analyticsFolder.mode], [true, 1, "600", "700"]);
  assert.deepEqual(tree(f.dir), withStore, "no -wal/-shm from the schema check");
  // Outside the persistent disk, too little space, a missing WORK_DIR, a store open to others.
  const base = { env: f.env, root: f.dir };
  assert.match(preflight({ ...base, persistentRoot: join(f.dir, "other") }).blockers.join(), /not inside the persistent disk/);
  assert.match(preflight({ ...base, persistentRoot: join(f.dir, "disk"), statfs: () => ({ blocks: 1000, bsize: 4096, bavail: 10 }) }).blockers.join(), /below 104857600 B/);
  assert.match(preflight({ ...base, persistentRoot: join(f.dir, "disk"), statfs: () => { throw new Error("x"); } }).blockers.join(), /could not be read/);
  assert.match(preflight({ env: { WORK_DIR: join(f.dir, "disk", "missing") }, root: f.dir, persistentRoot: join(f.dir, "disk") }).blockers.join(), /WORK_DIR does not exist/);
  assert.match(preflight({ env: { ...f.env, COUPON_WRITE_DB: f.storePath }, root: f.dir, persistentRoot: join(f.dir, "disk") }).blockers.join(), /collides/);
  assert.match(preflight({ env: { ...f.env, COUPON_WRITE_DB: join(f.dir, "none.sqlite") }, root: f.dir, persistentRoot: join(f.dir, "disk") }).blockers.join(), /coupon write store does not exist/);
  writeFileSync(join(f.dir, "not-sqlite.sqlite"), "x".repeat(100));
  assert.match(preflight({ env: { ...f.env, COUPON_WRITE_DB: join(f.dir, "not-sqlite.sqlite") }, root: f.dir, persistentRoot: join(f.dir, "disk") }).blockers.join(), /not a readable SQLite file/);
  // Symbolic links: a WORK_DIR link that leaves the disk, and a linked analytics folder.
  mkdirSync(join(f.dir, "outside"));
  symlinkSync(join(f.dir, "outside"), join(f.dir, "disk", "linked-work"));
  assert.match(preflight({ env: { WORK_DIR: join(f.dir, "disk", "linked-work") }, root: f.dir, persistentRoot: join(f.dir, "disk") }).blockers.join(), /not inside the persistent disk/);
  const linkWork = join(f.dir, "disk", "work2");
  mkdirSync(linkWork);
  symlinkSync(join(f.dir, "outside"), join(linkWork, "promotion-analytics"));
  assert.match(preflight({ env: { WORK_DIR: linkWork }, root: f.dir, persistentRoot: join(f.dir, "disk") }).blockers.join(), /promotion-analytics is a symbolic link/);
});

test("initialize: needs --execute and a clean preflight; never creates the store on any other command", async t => {
  const f = fixture(t);
  await assert.rejects(f.cli("initialize"), /add --execute after approval/);
  await assert.rejects(f.cli("register", "--input", f.inputPath, "--plan-hash", "0".repeat(64), "--execute"), /does not exist .*initialise it explicitly/);
  await assert.rejects(f.cli("verify", "--input", f.inputPath), /does not exist/);
  await assert.rejects(f.cli("backup", "--execute"), /does not exist/);
  await assert.rejects(runCli(["initialize", "--execute", "--persistent-root", join(f.dir, "elsewhere")], { env: f.env, upstream: f.upstream }), /preflight: WORK_DIR is not inside/);
  assert.equal(readdirSync(f.workDir).includes("promotion-analytics"), false);
  const r = await f.cli("initialize", "--execute");
  assert.equal(r.created, f.storePath);
  assert.equal(statSync(f.storePath).mode & 0o777, 0o600);
  await assert.rejects(f.cli("initialize", "--execute"), /already exists/);
});

test("preview: 11 issues, 10 customer issues, 10 customers, 1 test issue; baseline 1 / 9 / 2 / 327,000 (fixture); writes nothing; no member IDs", async t => {
  const f = fixture(t);
  const before = [fileHash(f.couponWriteDb), tree(f.dir)];
  const p = await f.cli("preview", "--input", f.inputPath);
  assert.deepEqual(p.blockers, []);
  assert.deepEqual(p.counts, { ledgerIssues: 11, customerIssues: 10, uniqueCustomers: 10, testIssues: 1, excludedIssues: 0 });
  assert.deepEqual([p.baseline.buyers, p.baseline.nonBuyers, p.baseline.paidOrders, p.baseline.paidAmount, p.readCompleteness, p.completeness], [1, 9, 2, 327000, "COMPLETE", "COMPLETE"]);
  assert.deepEqual(p.baseline.period, { since: "2026-09-12", until: "2026-12-10", days: 90 });
  assert.deepEqual(p.baselineMembers, { BUYER: 1, NON_BUYER: 9, UNVERIFIED: 0 });
  assert.deepEqual([p.currentCouponUsage.used, p.currentCouponUsage.unused, p.currentCouponUsage.unverified], [0, 10, 0]);
  assert.equal("couponUsage" in p.baseline, false, "coupon use is not part of the BASELINE");
  assert.match(p.planHash, /^[0-9a-f]{64}$/);
  assert.equal(NO_MEMBER.test(JSON.stringify(p)), false);
  // The coupon store file is unchanged. A read-only SQLite reader of a WAL database may add the -wal/-shm side files
  // (the running server keeps them anyway); no analytics file or folder appears.
  assert.equal(fileHash(f.couponWriteDb), before[0]);
  assert.deepEqual(tree(f.dir).filter(x => !/coupon-write\.sqlite-(wal|shm)$/.test(x)), before[1]);
  assert.equal(tree(f.dir).some(x => x.includes("promotion-analytics")), false);
  // used_coupon other than T/F stays unverified.
  f.state.issues[1].used_coupon = "";
  const later = (await f.cli("preview", "--input", f.inputPath)).currentCouponUsage;
  assert.deepEqual([later.used, later.unused, later.unverified], [0, 9, 1]);
});

test("register: one plan hash, all-or-nothing; re-run adds nothing; verify matches; changes after preview are refused", async t => {
  const f = fixture(t);
  await f.cli("initialize", "--execute");
  const p = await f.cli("preview", "--input", f.inputPath);
  await assert.rejects(f.cli("register", "--input", f.inputPath, "--plan-hash", p.planHash), /add --execute/);
  // A ledger change after PREVIEW (one more issue) changes the plan: refused, nothing stored.
  f.state.issues.push({ ...f.state.issues[1], issue_no: "7000000000000000001", member_id: "late01" });
  await assert.rejects(f.cli("register", "--input", f.inputPath, "--plan-hash", p.planHash, "--execute"), /plan changed since PREVIEW/);
  f.state.issues.pop();
  // An order change after PREVIEW is refused too; so is a coupon terms change.
  f.state.orders.cust02 = [{ order_id: "20261010-0000009", member_id: "cust02", order_date: "2026-10-10T10:00:00+09:00", paid: "T", canceled: "F", actual_order_amount: { payment_amount: "1000" } }];
  await assert.rejects(f.cli("register", "--input", f.inputPath, "--plan-hash", p.planHash, "--execute"), /plan changed since PREVIEW/);
  delete f.state.orders.cust02;
  f.state.coupon.benefit_percentage = "20";
  await assert.rejects(f.cli("register", "--input", f.inputPath, "--plan-hash", p.planHash, "--execute"), /plan changed since PREVIEW/);
  f.state.coupon.benefit_percentage = "10";
  let db = openAnalyticsStore(f.storePath);
  assert.equal(getCampaign(db, "garage-receipt-final"), null);
  db.close();

  const couponBefore = fileHash(f.couponWriteDb);
  const r = await f.cli("register", "--input", f.inputPath, "--plan-hash", p.planHash, "--execute");
  assert.deepEqual([r.campaignCreated, r.audience.inserted, r.snapshot], [true, 11, { saved: true, revision: 1 }]);
  assert.equal(NO_MEMBER.test(JSON.stringify(r)), false);
  const again = await f.cli("register", "--input", f.inputPath, "--plan-hash", p.planHash, "--execute");
  assert.deepEqual([again.campaignCreated, again.audience.inserted, again.audience.unchanged, again.snapshot], [false, 0, 11, { saved: false, revision: 1 }]);
  assert.equal(fileHash(f.couponWriteDb), couponBefore);
  db = openAnalyticsStore(f.storePath);
  const s = audienceSummary(db, "garage-receipt-final");
  assert.deepEqual([s.issuedCouponCount, s.uniqueCustomerCount, s.testIssueCount, s.excludedIssueCount], [10, 10, 1, 0]);
  const testRow = campaignAudience(db, "garage-receipt-final").find(x => x.issueNo === TEST_ISSUE);
  assert.deepEqual([testRow.classification, testRow.exclusionReason], ["TEST", INPUT.excludeIssueNos[TEST_ISSUE]]);
  const [snap] = snapshotHistory(db, "garage-receipt-final", "BASELINE", "baseline-v1");
  assert.deepEqual([snap.readCompleteness, snap.completeness, snap.payload.paidAmount, snap.asOf], ["COMPLETE", "COMPLETE", 327000, "2026-12-11T06:25:23.000Z"]);
  assert.equal(getCampaign(db, "garage-receipt-final").coupons[0].termsSnapshot.benefit.percent, "10", "terms snapshot from the live coupon");
  db.close();
  const v = await f.cli("verify", "--input", f.inputPath);
  assert.deepEqual([v.match, v.differences], [true, []]);
  // Later a cancel: verify reports the difference; the stored baseline is not overwritten by verify.
  f.state.orders.cust01[1].canceled = "T";
  const changed = await f.cli("verify", "--input", f.inputPath);
  assert.equal(changed.match, false);
  assert.ok(changed.differences.includes("baseline paidAmount"));
  db = openAnalyticsStore(f.storePath);
  assert.equal(snapshotHistory(db, "garage-receipt-final", "BASELINE", "baseline-v1").length, 1);
  db.close();
});

test("plan blockers: incomplete or inconsistent ledger, wrong action, unverified items, expected figures, terms and partial order reads", async t => {
  const f = fixture(t);
  f.state.issuedCount = 12; // issued_count above the rows read
  await assert.rejects(f.plan(), /do not match the coupon issued_count \(12\)/);
  f.state.issuedCount = null;
  f.state.issues[2] = { ...f.state.issues[2], member_id: "someone" }; // a verified issue under another member
  assert.match((await f.plan()).blockers.join(), /items of the action that are not verified: \{"verifiedNotInLedger":1\}/);
  f.state.issues[2] = { ...f.state.issues[2], member_id: "cust02" };
  await assert.rejects(buildPlan({ up: f.upstream, input: { ...INPUT, actionId: "unknown-action" }, couponStorePath: f.couponWriteDb, testMemberIds: [] }), /unknown coupon action/);
  // Live data that differs from the expected figures: held, never adjusted.
  f.state.orders.cust01[1].actual_order_amount.payment_amount = "100000";
  const p = await f.plan();
  assert.ok(p.blockers.includes("baseline paidAmount: expected 327000, computed 300000"));
  await assert.rejects(f.cli("initialize", "--execute").then(() => f.cli("register", "--input", f.inputPath, "--plan-hash", p.hash, "--execute")), /the plan has blockers/);
  f.state.orders.cust01[1].actual_order_amount.payment_amount = "127000";
  f.state.coupon.benefit_percentage = "20";
  assert.match((await f.plan()).blockers.join(), /coupon terms differ from the approved issue action: benefit/);
  f.state.coupon.benefit_percentage = "10";
  // The coupon changes between the read before and after the issue pages: not a stable ledger read.
  let reads = 0;
  f.state.onCouponRead = () => { if (++reads === 2) f.state.coupon.coupon_name = "RENAMED"; };
  await assert.rejects(f.plan(), /must be read completely before import/);
  f.state.onCouponRead = null;
  f.state.coupon.coupon_name = COUPON_ROW.coupon_name;
  f.state.failOrders.add("cust05");
  const partial = await f.plan();
  assert.deepEqual([partial.summary.readCompleteness, partial.summary.completeness, partial.summary.baseline.buyers, partial.summary.baseline.paidAmount], ["PARTIAL", "PARTIAL", null, null]);
  assert.ok(partial.blockers.includes("member order history incomplete"));
});

test("snapshot states: PARTIAL, UNVERIFIED and INCONSISTENT are stored as such; COMPLETE over a partial read and extra BASELINE fields are refused", async t => {
  const f = fixture(t);
  await f.cli("initialize", "--execute");
  const p = await f.cli("preview", "--input", f.inputPath);
  await f.cli("register", "--input", f.inputPath, "--plan-hash", p.planHash, "--execute");
  const db = openAnalyticsStore(f.storePath);
  t.after(() => db.close());
  const base = { campaignId: "garage-receipt-final", point: "D+7", calcVersion: "v1", asOf: "2026-12-18T06:25:23Z", source: "fixture" };
  for (const [read, calc] of [["PARTIAL", "PARTIAL"], ["COMPLETE", "UNVERIFIED"], ["COMPLETE", "INCONSISTENT"]]) {
    saveSnapshot(db, { ...base, readCompleteness: read, completeness: calc, payload: { buyers: null, state: calc } });
  }
  assert.deepEqual(snapshotHistory(db, "garage-receipt-final", "D+7", "v1").map(h => [h.readCompleteness, h.completeness]), [["PARTIAL", "PARTIAL"], ["COMPLETE", "UNVERIFIED"], ["COMPLETE", "INCONSISTENT"]]);
  assert.throws(() => saveSnapshot(db, { ...base, readCompleteness: "PARTIAL", completeness: "COMPLETE", payload: {} }), /cannot be COMPLETE over a read/);
  assert.throws(() => saveSnapshot(db, { ...base, point: "BASELINE", readCompleteness: "COMPLETE", completeness: "COMPLETE", payload: { buyers: 1, orderRows: [] } }), /outside BASELINE_FIELDS/);
});

test("recovery: a failure inside register leaves no campaign, audience or snapshot; the same plan then registers; backup restores the same results", async t => {
  const f = fixture(t);
  await f.cli("initialize", "--execute");
  const plan = await f.plan();
  const db = openAnalyticsStore(f.storePath);
  const broken = { ...plan, snapshot: { ...plan.snapshot, payload: { ...plan.snapshot.payload, buyerList: ["cust01"] } } };
  assert.throws(() => registerPlan(db, broken, { planHash: plan.hash, couponStorePath: f.couponWriteDb }), /BASELINE_FIELDS|member IDs/);
  assert.equal(getCampaign(db, "garage-receipt-final"), null);
  assert.deepEqual(["audience", "audience_imports", "baseline_members", "snapshots", "campaigns"].map(tb => db.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get().n), [0, 0, 0, 0, 0]);
  assert.equal(audienceSummary(db, "garage-receipt-final").audienceStatus, "NOT_IMPORTED");
  registerPlan(db, plan, { planHash: plan.hash, couponStorePath: f.couponWriteDb });
  const summary = audienceSummary(db, "garage-receipt-final");
  const history = snapshotHistory(db, "garage-receipt-final", "BASELINE", "baseline-v1");
  db.close();
  const b = await f.cli("backup", "--execute");
  assert.equal(statSync(b.backup).mode & 0o777, 0o600);
  const copy = openAnalyticsStore(b.backup);
  t.after(() => copy.close());
  assert.deepEqual(audienceSummary(copy, "garage-receipt-final", { asOf: summary.asOf }), summary);
  assert.deepEqual(snapshotHistory(copy, "garage-receipt-final", "BASELINE", "baseline-v1"), history);
  assert.equal(NO_MEMBER.test(JSON.stringify(b)), false);
});

test("server start is unchanged: server.mjs loads neither the analytics store nor the operator commands", () => {
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  // STEP 5-B: the only reference is the dashboard route prefix, served by a lazy import (nothing loaded at start).
  assert.equal(/promotion-analytics/.test(server.replace('url.pathname.startsWith("/api/promotion-analytics/")', "")), false);
  assert.doesNotMatch(server, /^import .*promotion-/m);
});

// ---- STEP 2-C-A final review ----
const registered = async f => {
  await f.cli("initialize", "--execute");
  const p = await f.cli("preview", "--input", f.inputPath);
  await f.cli("register", "--input", f.inputPath, "--plan-hash", p.planHash, "--execute");
  return p;
};

test("verify: strictly read-only (database file and mode unchanged); refuses a missing store or a store without the expected schema", async t => {
  const f = fixture(t);
  await assert.rejects(f.cli("verify", "--input", f.inputPath), /does not exist/);
  await registered(f);
  const before = [fileHash(f.storePath), statSync(f.storePath).mode];
  const v = await f.cli("verify", "--input", f.inputPath);
  assert.equal(v.match, true, JSON.stringify(v.differences));
  assert.deepEqual([fileHash(f.storePath), statSync(f.storePath).mode], before);
  const db = openAnalyticsStore(f.storePath);
  db.exec("DROP TABLE baseline_members");
  db.close();
  await assert.rejects(f.cli("verify", "--input", f.inputPath), /tables do not match this code/);
});

test("plan hash: order rows are fingerprinted (order ID, date, status, amount, completeness); row order alone does not change it", async t => {
  const f = fixture(t);
  const hash = async () => (await f.plan()).hash;
  const h0 = await hash();
  f.state.orders.cust01.reverse();
  assert.equal(await hash(), h0, "same orders in another order: same hash");
  const o = f.state.orders.cust01.find(x => x.order_id === "20261001-0000001");
  o.order_id = "20261001-0000099"; // same counts and amounts
  const h1 = await hash();
  assert.notEqual(h1, h0);
  o.order_date = "2026-10-01T18:30:00+09:00";
  const h2 = await hash();
  assert.notEqual(h2, h1);
  o.canceled = "M";
  assert.notEqual(await hash(), h2);
  // The fingerprint never reaches the output.
  assert.equal(/2026100[1-9]-|order_id/.test(JSON.stringify((await f.plan()).summary)), false);
});

test("audience: same counts but other members or attribution are refused at register and reported by verify (kinds and counts only)", async t => {
  const f = fixture(t);
  await f.cli("initialize", "--execute");
  const plan = await f.plan();
  const db = openAnalyticsStore(f.storePath);
  const swapped = { ...plan, audience: plan.audience.map(r => r.memberId === "cust03" ? { ...r, memberId: "other" } : r) };
  assert.throws(() => registerPlan(db, swapped, { planHash: plan.hash, couponStorePath: f.couponWriteDb }), /stored audience differs from the approved plan: \{"audience member":1\}/);
  assert.equal(getCampaign(db, "garage-receipt-final"), null);
  registerPlan(db, plan, { planHash: plan.hash, couponStorePath: f.couponWriteDb });
  db.prepare("UPDATE audience SET member_id = 'someone', exclusion_reason = 'edited' WHERE classification = 'TEST'").run();
  db.close();
  const v = await f.cli("verify", "--input", f.inputPath);
  assert.equal(v.match, false);
  assert.deepEqual(v.differences.filter(d => d.startsWith("audience") || d.startsWith("test")).sort(), ["audience member (1)", "test exclusion reason (1)"]);
  assert.equal(/cust\d\d|goflvotus|someone/.test(JSON.stringify(v)), false);
});

test("verify never matches over a live plan with blockers or an incomplete read", async t => {
  const f = fixture(t);
  await registered(f);
  f.state.coupon.coupon_name = "RENAMED";
  const v = await f.cli("verify", "--input", f.inputPath);
  assert.equal(v.match, false);
  assert.ok(v.differences.some(d => /live plan has \d+ blockers/.test(d)));
  f.state.coupon.coupon_name = COUPON_ROW.coupon_name;
  f.state.failOrders.add("cust04");
  const partial = await f.cli("verify", "--input", f.inputPath);
  assert.equal(partial.match, false);
  assert.ok(partial.differences.includes("live read or calculation not COMPLETE"));
});

test("exact times: the issue time must equal the approved verification and campaignStartAt; the expiry must equal campaignEndAt", async t => {
  const f = fixture(t);
  f.state.issues[3].expiration_date = "2027-03-11T23:59:59+09:00";
  assert.ok((await f.plan()).blockers.includes("1 customer expiry times differ from campaignEndAt"));
  f.state.issues[3].expiration_date = "2027-03-11T15:25:23+09:00";
  f.state.issues.slice(1).forEach(r => { r.issued_date = "2026-12-11T15:25:24+09:00"; });
  const p = await f.plan();
  assert.ok(p.blockers.includes("10 customer issues differ from (or lack) the issue time the approved action verified"));
  assert.ok(p.blockers.includes("10 customer issue times differ from campaignStartAt"));
});

test("BASELINE holds no coupon use: use before or after registration changes neither the plan hash nor the stored BASELINE", async t => {
  const f = fixture(t);
  f.state.issues[1].used_coupon = "T"; // used before the registration
  const p = await registered(f);
  const db0 = openAnalyticsStore(f.storePath);
  const [snap] = snapshotHistory(db0, "garage-receipt-final", "BASELINE", "baseline-v1");
  db0.close();
  assert.equal(JSON.stringify(snap.payload).includes("used"), false);
  assert.equal(snap.asOf, "2026-12-11T06:25:23.000Z");
  assert.notEqual(snap.collectedAt, snap.asOf);
  f.state.issues[2].used_coupon = "T"; // used after the registration
  const again = await f.cli("preview", "--input", f.inputPath);
  assert.equal(again.planHash, p.planHash);
  assert.equal(again.currentCouponUsage.used, 2);
  const r = await f.cli("register", "--input", f.inputPath, "--plan-hash", p.planHash, "--execute");
  assert.deepEqual(r.snapshot, { saved: false, revision: 1 });
});

test("baseline member status: one row per distinct customer (BUYER 1, NON_BUYER 9); re-run adds nothing; a correction is a new revision, the first stays", async t => {
  const f = fixture(t);
  await f.cli("initialize", "--execute");
  const plan = await f.plan();
  const db = openAnalyticsStore(f.storePath);
  t.after(() => db.close());
  const first = registerPlan(db, plan, { planHash: plan.hash, couponStorePath: f.couponWriteDb });
  assert.deepEqual([first.baselineMembers.added, first.baselineMembers.initial], [10, { BUYER: 1, NON_BUYER: 9, UNVERIFIED: 0 }]);
  assert.equal(db.prepare("SELECT COUNT(DISTINCT member_id) AS n FROM baseline_members").get().n, 10);
  const again = registerPlan(db, plan, { planHash: plan.hash, couponStorePath: f.couponWriteDb });
  assert.deepEqual([again.baselineMembers.added, again.baselineMembers.unchanged, again.baselineMembers.revised], [0, 10, 0]);
  // A past order canceled afterwards: the corrected status is a new revision; the initial classification is kept.
  const corrected = plan.members.map(m => m.buyer ? { ...m, buyer: false, paidOrders: 0, paidAmount: 0 } : m);
  assert.equal(saveBaselineMembers(db, { campaignId: "garage-receipt-final", calcVersion: "baseline-v1", period: plan.period, members: corrected }).revised, 1);
  assert.deepEqual(baselineMemberCounts(db, "garage-receipt-final", "baseline-v1", "initial"), { BUYER: 1, NON_BUYER: 9, UNVERIFIED: 0 });
  assert.deepEqual(baselineMemberCounts(db, "garage-receipt-final", "baseline-v1", "latest"), { BUYER: 0, NON_BUYER: 10, UNVERIFIED: 0 });
});
