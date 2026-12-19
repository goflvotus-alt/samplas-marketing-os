// STEP 4-B. The transport is an injected coupon GET adapter. No order or writes API is used.
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";

import { COUPON_READ_PAGE_SIZE as PAGE_SIZE, COUPON_READ_MAX_OFFSET as MAX_OFFSET } from "./coupon-cafe24-read.mjs";
const MAX_REQUESTS = 2000;
const couponId = /^\d{1,30}$/;
const issueId = /^(?:C)?\d{1,40}$/;
const orderId = /^\d{8}-\d{7}$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const time = value => typeof value === "string" && timestamp.test(value) && Number.isFinite(Date.parse(value)) ?
  new Date(value).toISOString() : null;
const countOf = value => /^\d{1,15}$/.test(String(value ?? "")) ? Number(value) : null;
const identifier = (value, pattern) => (typeof value === "string" || Number.isSafeInteger(value)) &&
  pattern.test(String(value)) ? String(value) : null;
const amounts = { actualDiscountCost: null, couponOrderNetSales: null, contributionMargin: null,
  contributionMarginRate: null, incrementalSales: null, causalLift: null };

let nextReadAt = 0;
async function paceReads() {
  const now = Date.now();
  const slot = Math.max(now, nextReadAt);
  nextReadAt = slot + 100; // At most 10 collector requests per second in this process.
  if (slot > now) await wait(slot - now);
}

function boundedGet(get, { pace, sleep, requestLimit }) {
  let requests = 0;
  return async (path, params) => {
    for (let attempt = 0; ; attempt++) {
      if (requests >= requestLimit) throw new Error("REQUEST_BUDGET");
      requests++;
      await pace();
      try {
        return await get(path, params);
      } catch (err) {
        const status = Number(err?.httpStatus ?? err?.status ?? err?.details?.status);
        const retryable = status === 429 || status >= 500 || (!status && err?.retryable === true);
        if (!retryable || attempt === 2) throw new Error(status ? `HTTP_${status}` : "READ_FAILED");
        await sleep((status === 429 ? 1000 : 250) * 2 ** attempt);
      }
    }
  };
}

const sorted = rows => [...rows.entries()].sort(([a], [b]) => a.localeCompare(b));
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

async function inventory(get, shopNo, only, warnings) {
  const rows = new Map();
  try {
    const expected = only ? 1 : countOf((await get("/coupons/count", { shop_no: shopNo }))?.count);
    for (let offset = 0; offset <= MAX_OFFSET; offset += PAGE_SIZE) {
      const body = await get("/coupons", { shop_no: shopNo, limit: PAGE_SIZE, offset, ...(only ? { coupon_no: only } : {}) });
      if (!Array.isArray(body?.coupons) || body.coupons.length > PAGE_SIZE) throw new Error("INVALID_COUPON_PAGE");
      for (const raw of body.coupons) {
        const no = identifier(raw?.coupon_no, couponId);
        if (!no || (raw.shop_no != null && Number(raw.shop_no) !== shopNo)) {
          warnings.add("INVALID_COUPON_IDENTITY");
          continue;
        }
        // A filtered gateway must honor the coupon selector.
        if ((only && no !== only) || rows.has(no)) {
          warnings.add("UNEXPECTED_OR_DUPLICATE_COUPON");
          continue;
        }
        rows.set(no, { coupon_no: no, issued_count: countOf(raw.issued_count),
          issue_type: typeof raw.issue_type === "string" ? raw.issue_type : null,
          issue_sub_type: typeof raw.issue_sub_type === "string" ? raw.issue_sub_type : null });
      }
      if (body.coupons.length < PAGE_SIZE) break;
      if (offset === MAX_OFFSET) warnings.add("COUPON_OFFSET_LIMIT");
    }
    if (expected === null || rows.size !== expected) warnings.add("COUPON_COUNT_MISMATCH");
  } catch (err) {
    warnings.add(err.message);
  }
  return rows;
}

function readIssue(raw, shopNo, couponNo) {
  const no = identifier(raw?.issue_no, issueId);
  if (!no || identifier(raw.coupon_no, couponId) !== couponNo) return null;
  return { shop_no: shopNo, coupon_no: couponNo, issue_no: no,
    issued_at: time(raw.issued_date), expires_at: time(raw.expiration_date),
    used: raw.used_coupon === "T" ? true : raw.used_coupon === "F" ? false : null,
    used_at: time(raw.used_date), order_no: identifier(raw.related_order_id, orderId) };
}

async function scanIssues(get, shopNo, coupon, warnings) {
  const rows = new Map();
  let cursor = null;
  let prev = null;
  let ascending = true;
  const path = `/coupons/${coupon.coupon_no}/issues`;
  try {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const query = cursor === null ? { offset } : { since_issue_no: cursor };
      const body = await get(path, { shop_no: shopNo, limit: PAGE_SIZE, ...query });
      if (!Array.isArray(body?.issues) || body.issues.length > PAGE_SIZE) throw new Error("INVALID_ISSUE_PAGE");
      let clean = true;
      for (const raw of body.issues) {
        const row = readIssue(raw, shopNo, coupon.coupon_no);
        if (!row) { warnings.add("INVALID_ISSUE_IDENTITY"); clean = false; continue; }
        const no = row.issue_no;
        const n = /^\d+$/.test(no) ? BigInt(no) : null;
        if (n === null || (prev !== null && n <= prev)) ascending = false;
        prev = n;
        // In-memory only. Never persist or expose customer identifiers or their digests.
        const fingerprint = createHash("sha256").update(JSON.stringify([row, raw.member_id ?? null])).digest("hex");
        const previous = rows.get(no);
        if (previous) {
          warnings.add(previous.fingerprint === fingerprint ? "DUPLICATE_ISSUE" : "CONFLICTING_ISSUE");
          clean = false;
          continue;
        }
        rows.set(no, { row, fingerprint });
      }
      if (!clean || (cursor !== null && !ascending)) {
        if (cursor !== null) warnings.add("UNVERIFIED_ISSUE_CURSOR");
        break;
      }
      if (body.issues.length < PAGE_SIZE) break;
      if (cursor !== null || offset === MAX_OFFSET) {
        if (!ascending || prev === null) { warnings.add("UNVERIFIED_ISSUE_CURSOR"); break; }
        cursor = body.issues.at(-1).issue_no.toString();
      }
    }
  } catch (err) {
    warnings.add(err.message);
  }
  if (coupon.issued_count === null || rows.size !== coupon.issued_count) warnings.add("ISSUED_COUNT_MISMATCH");
  return rows;
}

export async function collectCouponLedger(get, { shopNo = 1, couponNo = null, campaigns = new Map(),
  testCouponNos = null, source = "CAFE24_GET", now = Date.now, pace = paceReads, sleep = wait,
  requestLimit = MAX_REQUESTS } = {}) {
  if (!Number.isInteger(shopNo) || shopNo < 1 || shopNo > 9999 || (couponNo !== null && (typeof couponNo !== "string" || !couponId.test(couponNo))) ||
      !["CAFE24_GET", "FIXTURE"].includes(source) || !Number.isInteger(requestLimit) || requestLimit < 1 || requestLimit > MAX_REQUESTS) {
    throw new TypeError("Invalid coupon ledger scope or source");
  }
  const started_at = new Date(now()).toISOString();
  const read = boundedGet(get, { pace, sleep, requestLimit });
  const warnings = new Set();
  const before = await inventory(read, shopNo, couponNo, warnings);
  const ledger = [];
  const coupons = [];
  const issueOwners = new Map();
  for (const coupon of before.values()) {
    const problems = new Set();
    if (coupon.issue_sub_type === "T") problems.add("CONDITIONAL_ISSUANCE_NO_FULL_LEDGER");
    const first = await scanIssues(read, shopNo, coupon, problems);
    if (!problems.size) {
      const second = await scanIssues(read, shopNo, coupon, problems);
      if (!same(first, second)) problems.add("LEDGER_CHANGED_DURING_SCAN");
    }
    const no = coupon.coupon_no;
    const campaign_id = campaigns.get(no) ?? null;
    const classification = testCouponNos?.has(no) ? "TEST" : campaign_id ? "CAMPAIGN" : "UNCLASSIFIED";
    const completeness = problems.size ? "PARTIAL" : "COMPLETE";
    coupons.push({ ...coupon, shop_no: shopNo, campaign_id, classification, completeness, warnings: [...problems] });
    for (const { row } of first.values()) {
      if (issueOwners.has(row.issue_no) && issueOwners.get(row.issue_no) !== no) warnings.add("ISSUE_ID_COLLISION_ACROSS_COUPONS");
      issueOwners.set(row.issue_no, no);
      ledger.push(row);
    }
  }
  const after = await inventory(read, shopNo, couponNo, warnings);
  if (!same(before, after)) warnings.add("COUPON_INVENTORY_CHANGED");
  const snapshot_at = new Date(now()).toISOString();
  const completeness = warnings.size || coupons.some(c => c.completeness === "PARTIAL") ? "PARTIAL" : "COMPLETE";
  return { shop_no: shopNo, coupon_no: couponNo, started_at, snapshot_at, as_of: snapshot_at, source, completeness,
    test_classification_verified: testCouponNos !== null, warnings: [...warnings], coupons, issuances: ledger };
}

export function summarizeCouponLedger(snapshot) {
  const unavailable = { issued: null, used: null, usageRate: null, unusedValid: null, unusedExpired: null,
    validityUnverified: null, linkedOrderCount: null, meanHoursToUse: null, timeToUseSampleCount: null, ...amounts };
  if (snapshot.completeness !== "COMPLETE") return { ...unavailable, completeness: "PARTIAL", campaigns: [] };
  const included = new Map(snapshot.coupons.filter(c => c.classification !== "TEST").map(c => [c.coupon_no, c]));
  const summarize = rows => {
    const used = rows.filter(row => row.used === true);
    const uncertain = rows.filter(row => row.used === null).length;
    const unused = rows.filter(row => row.used === false);
    const at = Date.parse(snapshot.as_of);
    const expired = unused.filter(row => row.expires_at && Date.parse(row.expires_at) <= at).length;
    const valid = unused.filter(row => row.expires_at && Date.parse(row.expires_at) > at).length;
    const hours = used.flatMap(row => row.issued_at && row.used_at && row.used_at >= row.issued_at && Date.parse(row.used_at) <= at ?
      [(Date.parse(row.used_at) - Date.parse(row.issued_at)) / 3_600_000] : []);
    return { issued: rows.length, used: uncertain ? null : used.length,
      usageRate: rows.length && !uncertain ? used.length / rows.length : null,
      unusedValid: valid, unusedExpired: expired, validityUnverified: uncertain + unused.length - valid - expired,
      linkedOrderCount: new Set(used.map(row => row.order_no).filter(Boolean)).size,
      meanHoursToUse: hours.length ? hours.reduce((sum, n) => sum + n, 0) / hours.length : null,
      timeToUseSampleCount: hours.length, ...amounts };
  };
  const rows = snapshot.issuances.filter(row => included.has(row.coupon_no));
  // A single directly requested coupon remains queryable, with explicit unknown TEST classification.
  if (!snapshot.coupon_no && !snapshot.test_classification_verified) {
    return { ...unavailable, completeness: "PARTIAL", campaigns: [] };
  }
  const groups = new Map();
  for (const coupon of included.values()) {
    const key = coupon.campaign_id ?? null;
    if (!groups.has(key)) groups.set(key, []);
  }
  for (const row of rows) groups.get(included.get(row.coupon_no).campaign_id ?? null).push(row);
  return { ...summarize(rows), completeness: "COMPLETE",
    campaigns: [...groups].map(([campaignId, entries]) => ({
      campaignId, classification: campaignId === null ? "UNCLASSIFIED" : "CAMPAIGN", ...summarize(entries)
    })) };
}

// Separate analytics file, append-only. The scope distinguishes whole-shop and single-coupon reads.
export function openCouponLedgerStore(path) {
  if (typeof path !== "string" || !path) throw new TypeError("Analytics ledger path required");
  const db = new DatabaseSync(path);
  try {
    // Refuse a foreign SQLite database, in particular the coupon write/approval store.
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
    if (tables.some(({ name }) => name !== "coupon_analytics_snapshots")) throw new Error("Not a coupon analytics database");
    db.exec(`CREATE TABLE IF NOT EXISTS coupon_analytics_snapshots (
      id INTEGER PRIMARY KEY, shop_no INTEGER NOT NULL, coupon_scope TEXT NOT NULL, source TEXT NOT NULL,
      snapshot_at TEXT NOT NULL, completeness TEXT NOT NULL, snapshot TEXT NOT NULL
    );`);
  } catch (error) {
    db.close();
    throw error;
  }
  const latest = db.prepare(`SELECT snapshot FROM coupon_analytics_snapshots WHERE shop_no = ? AND coupon_scope = ?
    AND source = ? AND (? = 0 OR completeness = 'COMPLETE') ORDER BY snapshot_at DESC, id DESC LIMIT 1`);
  return {
    async collect(get, options) {
      const snapshot = await collectCouponLedger(get, options);
      db.prepare(`INSERT INTO coupon_analytics_snapshots (shop_no, coupon_scope, source, snapshot_at, completeness, snapshot)
        VALUES (?, ?, ?, ?, ?, ?)`).run(snapshot.shop_no, snapshot.coupon_no ?? "", snapshot.source, snapshot.snapshot_at,
        snapshot.completeness, JSON.stringify(snapshot));
      return snapshot;
    },
    latest({ shopNo = 1, couponNo = null, source = "CAFE24_GET", completeOnly = false } = {}) {
      const record = latest.get(shopNo, couponNo ?? "", source, completeOnly ? 1 : 0);
      return record ? JSON.parse(record.snapshot) : null;
    },
    close: () => db.close()
  };
}
