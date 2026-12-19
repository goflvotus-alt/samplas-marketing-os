// STEP 07-G-1: the WELCOME engine through the REAL internal client (createUpstream) and the REAL coupon and member
// gateways (handleCouponReadRequest / handleMemberReadRequest, mounted like server.mjs), over a local HTTP server.
// Only Cafe24 itself is simulated. This is the path that failed live (VALIDATION_FAILED on since_issue_no).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COUPON_READ_PREFIX, handleCouponReadRequest } from "../scripts/coupon-read-api.mjs";
import { MEMBER_READ_PREFIX, handleMemberReadRequest } from "../scripts/member-read-api.mjs";
import { createUpstream } from "../scripts/mcp/upstream.mjs";
import { initAnalyticsStore } from "../scripts/promotion-analytics.mjs";
import { WELCOME, collectWelcome } from "../scripts/welcome-performance.mjs";

const COUPON = "coupon-reader:abcdefghijklmnop1234";
const MEMBER = "member-reader:qrstuvwxyzabcdef5678";
const C = WELCOME.couponNo;
const T0 = Date.parse("2026-12-19T01:00:00Z");
const DAY = 86_400_000;
const kst = t => new Date(t + 9 * 3_600_000).toISOString().replace(/\.\d+Z$/, "+09:00");
const issueNo = i => `6087${String(i).padStart(15, "0")}`;

// Simulated Cafe24: issue ledger with member_id and since_issue_no filters (ascending issue numbers), customers, orders.
function cafe24(ledger) {
  const calls = [];
  const get = async (path, params) => {
    calls.push([path, { ...params }]);
    if (path === "/coupons") return { coupons: [{ coupon_no: C, coupon_name: "WELCOME", issued_count: ledger.length }] };
    if (path === `/coupons/${C}/issues`) {
      let rows = ledger;
      if (params.member_id) rows = rows.filter(r => r.member_id === params.member_id);
      if (params.since_issue_no) rows = rows.filter(r => BigInt(r.issue_no) > BigInt(params.since_issue_no));
      const offset = Number(params.offset ?? 0), limit = Number(params.limit ?? 100);
      return { issues: rows.slice(offset, offset + limit) };
    }
    if (path === "/customers") return { customers: ledger.filter(r => r.member_id === params.member_id).slice(0, 1).map(r => ({ shop_no: 1, member_id: r.member_id, created_date: r.signup })) };
    if (path === "/orders") return { orders: [] };
    throw Object.assign(new Error(`unexpected Cafe24 path ${path}`), { status: 404 });
  };
  return { get, calls };
}
async function harness(ledger) {
  const c24 = cafe24(ledger);
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname.startsWith(COUPON_READ_PREFIX)) return handleCouponReadRequest(req, res, url, { credential: COUPON, otherCredentials: [MEMBER], cafe24Get: c24.get });
    if (url.pathname.startsWith(MEMBER_READ_PREFIX)) return handleMemberReadRequest(req, res, url, { credential: MEMBER, otherCredentials: [COUPON], cafe24Get: c24.get });
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const up = createUpstream({ baseUrl: `http://127.0.0.1:${server.address().port}`, couponCredential: COUPON, memberCredential: MEMBER });
  return { up, c24, close: () => new Promise(r => server.close(r)) };
}
const row = (i, member, at) => ({ coupon_no: C, issue_no: issueNo(i), member_id: member, group_no: 1, issued_date: kst(at + 1000), expiration_date: kst(at + 90 * DAY), used_coupon: "F", signup: kst(at) });
const store = () => initAnalyticsStore(join(mkdtempSync(join(tmpdir(), "welcome-up-")), "a.sqlite"));
const issuesCalls = c24 => c24.calls.filter(([p]) => p === `/coupons/${C}/issues`).map(([, q]) => q);

test("createUpstream: since_issue_no reaches Cafe24; a non-digit value is refused by the gateway (400, no Cafe24 call); other params unchanged", async () => {
  const h = await harness([row(1, "cust1", T0), row(2, "cust2", T0)]);
  try {
    const got = await h.up.getCouponJson(`/api/coupon-director/coupons/${C}/issues`, { shop_no: 1, limit: 100, offset: 0, since_issue_no: issueNo(1) });
    assert.deepEqual(got.issues.map(r => r.issue_no), [issueNo(2)]);
    assert.equal(issuesCalls(h.c24).at(-1).since_issue_no, issueNo(1), "passed through to Cafe24");
    const before = h.c24.calls.length;
    for (const bad of ["abc", "-1", "1e5", "1".repeat(31)]) {
      await assert.rejects(h.up.getCouponJson(`/api/coupon-director/coupons/${C}/issues`, { shop_no: 1, limit: 100, offset: 0, since_issue_no: bad }),
        e => e.details?.status === 400, `refused by the gateway (HTTP 400): ${bad}`);
    }
    assert.equal(h.c24.calls.length, before, "an invalid value never reaches Cafe24");
    // Params never approved stay refused by the client itself (no request sent).
    await assert.rejects(h.up.getCouponJson(`/api/coupon-director/coupons/${C}/issues`, { shop_no: 1, sort: "desc" }), e => e.code === "VALIDATION_FAILED");
    // The client list is per client, not per route: the gateway's per-route list refuses it elsewhere (400, no Cafe24 call).
    await assert.rejects(h.up.getCouponJson("/api/coupon-director/coupons", { shop_no: 1, since_issue_no: "1" }), e => e.details?.status === 400,
      "since_issue_no is accepted only where the gateway route allows it");
    await assert.rejects(h.up.getMemberJson("/api/member-director/orders", { shop_no: 1, since_issue_no: "1", start_date: "2026-12-01", end_date: "2026-12-02" }),
      e => e.code === "VALIDATION_FAILED", "member client list unchanged");
    assert.equal(h.c24.calls.length, before);
    // Existing params keep working.
    const coupons = await h.up.getCouponJson("/api/coupon-director/coupons", { shop_no: 1, coupon_no: C, limit: 100, offset: 0 });
    assert.equal(String(coupons.coupons[0].issued_count), "2");
    const one = await h.up.getCouponJson(`/api/coupon-director/coupons/${C}/issues`, { shop_no: 1, member_id: "cust2", limit: 100, offset: 0 });
    assert.deepEqual(one.issues.map(r => [r.member_id, r.issue_no]), [["cust2", issueNo(2)]], "member_id filter: only that member");
  } finally { await h.close(); }
});

test("engine over the real client and gateways: test member only, first FULL then INCREMENTAL runs, all COMPLETE, nothing stored for customers", async () => {
  const ledger = [row(1, "test2", T0)];
  const h = await harness(ledger);
  const db = store();
  try {
    const runs = [];
    for (let d = 1; d <= 3; d++) runs.push(await collectWelcome({ db, up: h.up, now: () => T0 + d * DAY }));
    assert.deepEqual(runs.map(r => [r.status, r.ledgerMode, r.members, r.testMembers, r.inserted, r.read]),
      [["COMPLETE", "FULL", 1, 1, 1, 0], ["COMPLETE", "INCREMENTAL", 1, 1, 0, 0], ["COMPLETE", "INCREMENTAL", 1, 1, 0, 0]]);
    const ledgerReads = issuesCalls(h.c24).filter(q => !q.member_id);
    assert.deepEqual(ledgerReads.map(q => q.since_issue_no ?? null), [null, issueNo(1), issueNo(1)], "runs 2 and 3 read from the checkpoint");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM welcome_members WHERE classification = 'CUSTOMER'").get().n, 0);
  } finally { await h.close(); }
});

test("engine over the real client and gateways: a customer is read (signup date, own issues), a new one arrives incrementally", async () => {
  const ledger = [row(1, "test2", T0), row(2, "cust1", T0)];
  const h = await harness(ledger);
  const db = store();
  try {
    const r1 = await collectWelcome({ db, up: h.up, now: () => T0 + DAY });
    assert.deepEqual([r1.status, r1.ledgerMode, r1.members, r1.read], ["COMPLETE", "FULL", 2, 1]);
    assert.ok(h.c24.calls.some(([p, q]) => p === "/customers" && q.member_id === "cust1"), "signup date read through the member gateway");
    assert.ok(issuesCalls(h.c24).some(q => q.member_id === "cust1"), "own issues read by member_id");
    ledger.push(row(3, "cust2", T0 + 2 * DAY));
    const r2 = await collectWelcome({ db, up: h.up, now: () => T0 + 3 * DAY });
    assert.deepEqual([r2.status, r2.ledgerMode, r2.newIssues, r2.inserted, r2.read], ["COMPLETE", "INCREMENTAL", 1, 1, 1]);
    const rec = JSON.parse(db.prepare("SELECT doc FROM welcome_members WHERE member_id = 'cust2'").get().doc);
    assert.deepEqual([rec.measurable, rec.couponUsed, rec.purchaser], [true, false, false]);
  } finally { await h.close(); }
});
