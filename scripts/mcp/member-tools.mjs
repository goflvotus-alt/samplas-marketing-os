// COUPON DIRECTOR STEP 06: member (CRM) read tools. GET only through /api/member-director (MEMBER_READ_BASIC_AUTH).
// No name, e-mail, phone, address or birthday is requested or returned. Every Cafe24 field name used here is
// UNVERIFIED until the first live read (docs tables unreadable 2026-12-02): an absent field is reported in
// fieldsMissing and its value stays null/UNVERIFIED, never guessed.
import { ToolError, envelope } from "./upstream.mjs";
import { orderGroupLabel } from "../coupon-cafe24-read.mjs";

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const strict = (properties, required = []) => ({ type: "object", additionalProperties: false, properties, required });
const memberId = { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_.@-]{1,59}$", description: "Exact Cafe24 member ID (no partial match)" };
const date = description => ({ type: "string", format: "date", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description });
const integer = (min, max, defaultValue) => ({ type: "integer", minimum: min, maximum: max, ...(defaultValue === undefined ? {} : { default: defaultValue }) });
const MEMBER = ["member:read"];
const MEMBER_ORDERS = ["member:read", "member:read_orders"];
const source = "/api/member-director (Cafe24 GET only)";
// One Cafe24 /orders call must stay under 3 calendar months (docs). Live 2026-12-03: 2025-12-03..2026-03-03 failed (502),
// ..2026-03-02 passed. 89 days including the start date is always under 3 calendar months (shortest: Feb 1..Apr 30).
export const WINDOW_DAYS = 89;
const MAX_HISTORY_DAYS = 366; // until at most 365 days after since
const PAGE = 100;

const rowsOf = (body, key) => {
  if (!Array.isArray(body?.[key])) throw new ToolError("UPSTREAM_UNAVAILABLE", "Member gateway returned incomplete data; not reported as zero");
  return body[key];
};
const missing = (body, key, expected) => {
  const seen = body?.cafe24Fields?.[key];
  return Array.isArray(seen) && seen.length ? expected.filter(f => !seen.includes(f)) : [];
};
const yn = value => value === "T" ? true : value === "F" ? false : null;
const day = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
const money = v => { const n = Number(v); return v !== null && v !== undefined && v !== "" && Number.isFinite(n) ? Math.round(n) : null; };
// maxDays counts calendar days including the start date.
function checkWindow(since, until, maxDays = WINDOW_DAYS) {
  const span = (Date.parse(until) - Date.parse(since)) / 86_400_000;
  if (!(span >= 0)) throw new ToolError("VALIDATION_FAILED", "since must be on or before until");
  if (span + 1 > maxDays) throw new ToolError("VALIDATION_FAILED", `period longer than ${maxDays} days (start date included); split it`);
}
// Splits [since, until] into back-to-back windows of at most WINDOW_DAYS days (start date included): no gap, no overlap.
export function splitWindows(since, until) {
  const out = [];
  const iso = t => new Date(t).toISOString().slice(0, 10);
  for (let start = Date.parse(since), end = Date.parse(until); start <= end; start += WINDOW_DAYS * 86_400_000) {
    out.push({ since: iso(start), until: iso(Math.min(start + (WINDOW_DAYS - 1) * 86_400_000, end)) });
  }
  return out;
}

export async function findMember(up, id) {
  let body;
  try {
    body = await up.getMemberJson("/api/member-director/customers", { shop_no: 1, member_id: id });
  } catch (error) {
    if (error.code === "NOT_FOUND") return { status: "NOT_FOUND", row: null, body: null };
    throw error;
  }
  // Exact match only: a search that returns other IDs never counts as this member.
  const exact = rowsOf(body, "customers").filter(row => row.member_id === id);
  if (exact.length > 1) return { status: "CONFLICT", row: null, body };
  return { status: exact.length ? "FOUND" : "NOT_FOUND", row: exact[0] ?? null, body };
}
async function groups(up) {
  const body = await up.getMemberJson("/api/member-director/customergroups", { shop_no: 1 });
  return { rows: rowsOf(body, "customergroups"), body };
}
const groupView = g => ({ groupNo: String(g.group_no), name: g.group_name ?? null, description: g.group_description ?? null,
  // Grade SETTINGS as Cafe24 sends them; meaning checked against the admin screen before use. Never the discount
  // actually applied to a payment: that is per order (initial_order_amount.membership_discount_amount).
  configuredBenefits: { buyBenefits: g.buy_benefits ?? null, shipBenefits: g.ship_benefits ?? null, paymentMethod: g.benefits_paymethod ?? null,
    productAvailability: g.product_availability ?? null, discount: g.discount_information ?? null,
    mobileDiscount: g.mobile_discount_information ?? null, points: g.points_information ?? null } });

// Segment-only order rule (rosterFromOrders is left unchanged for its other callers): an order counts only with
// paid = T and canceled = F exactly, a member_id and an order_id; repeated order IDs count once. A missing amount keeps
// the order but makes the member's paid total null. Partial cancel/refund netting stays UNVERIFIED.
function segmentRoster(rows) {
  const excluded = { unpaidOrPaidUnknown: 0, canceled: 0, cancelStateUnknown: 0, guestOrNoMemberId: 0, missingOrderId: 0, duplicateOrderId: 0 };
  const seen = new Set();
  const members = new Map();
  for (const o of rows) {
    const orderId = o.order_id === undefined || o.order_id === null || o.order_id === "" ? null : String(o.order_id);
    if (!orderId) { excluded.missingOrderId++; continue; }
    if (seen.has(orderId)) { excluded.duplicateOrderId++; continue; }
    seen.add(orderId);
    if (o.paid !== "T") { excluded.unpaidOrPaidUnknown++; continue; }
    if (o.canceled === "T") { excluded.canceled++; continue; }
    if (o.canceled !== "F") { excluded.cancelStateUnknown++; continue; }
    if (typeof o.member_id !== "string" || !o.member_id) { excluded.guestOrNoMemberId++; continue; }
    const m = members.get(o.member_id) || { memberId: o.member_id, orders: 0, paid: 0, last: null, grade: "UNVERIFIED" };
    const amount = money(o.actual_order_amount?.payment_amount);
    m.orders++;
    m.paid = m.paid === null || amount === null ? null : m.paid + amount;
    const d = day(o.order_date);
    if (d && (!m.last || d >= m.last)) { m.last = d; m.grade = orderGroupLabel(o); }
    members.set(o.member_id, m);
  }
  return { roster: [...members.values()], excluded };
}

// Pages /orders inside one window. Every row must belong to the requested member when one is given:
// if Cafe24 ignored the member_id filter the read is refused rather than mixing other customers in.
export async function ordersIn(up, { since, until, member, maxPages }) {
  const rows = [];
  for (let page = 0; page < maxPages; page++) {
    const body = await up.getMemberJson("/api/member-director/orders",
      { shop_no: 1, start_date: since, end_date: until, limit: PAGE, offset: page * PAGE, ...(member ? { member_id: member } : {}) });
    const batch = rowsOf(body, "orders");
    if (member && batch.some(o => o.member_id !== member)) throw new ToolError("UPSTREAM_UNAVAILABLE", "Cafe24 did not apply the member_id filter; history not returned");
    rows.push(...batch);
    if (batch.length < PAGE) return { rows, complete: true };
  }
  return { rows, complete: false };
}

const BENEFIT_NOTE = "configuredBenefits are the grade's raw Cafe24 SETTINGS (meaning UNVERIFIED until matched with the admin screen). They are not the discount actually applied to any payment.";
// Payment totals: paid = T and canceled = F only. Unpaid and fully canceled orders are excluded. Partial claims keep
// actual_order_amount.payment_amount as Cafe24 sends it; whether that is net of a partial refund is UNVERIFIED.
const AMOUNT_NOTE = "paidAmount counts paid, not-canceled orders at actual_order_amount.payment_amount. Unpaid and fully canceled orders are excluded; partial cancel/refund netting is UNVERIFIED.";
// Issue ledger (GET /coupons/{no}/issues?member_id) for each held coupon, at most 10 coupons x 3 pages.
async function ledgerByIssueNo(up, id, rows) {
  const out = new Map();
  const couponNos = [...new Set(rows.map(c => String(c.coupon_no ?? "")).filter(no => /^\d{1,30}$/.test(no)))];
  for (const no of couponNos.slice(0, 10)) {
    const found = [];
    let complete = false;
    try {
      for (let page = 0; page < 3 && !complete; page++) {
        const body = await up.getMemberJson(`/api/member-director/coupons/${no}/issues`, { shop_no: 1, member_id: id, limit: PAGE, offset: page * PAGE });
        const batch = rowsOf(body, "issues");
        if (batch.some(r => r.member_id !== id)) throw new ToolError("UPSTREAM_UNAVAILABLE", "ledger ignored member filter");
        found.push(...batch);
        complete = batch.length < PAGE;
      }
      out.set(no, { complete, rows: found });
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      out.set(no, { complete: false, rows: [], error: error.code });
    }
  }
  return out;
}
function ledgerView(ledger, couponNo, issueNo) {
  const entry = ledger.get(couponNo);
  if (!entry || !issueNo) return { used: null, usedDate: null, ledger: { state: "UNVERIFIED", reason: !issueNo ? "held row has no issue_no" : "ledger not read (more than 10 coupons)" } };
  const match = entry.rows.find(r => String(r.issue_no) === issueNo);
  if (match) return { used: yn(match.used_coupon), usedDate: match.used_date ?? null, ledger: { state: "MATCHED", issueNo } };
  return { used: null, usedDate: null, ledger: { state: entry.complete ? "NOT_IN_LEDGER" : "UNVERIFIED",
    reason: entry.complete ? "issue_no not found in this member's ledger rows" : `ledger read incomplete${entry.error ? ` (${entry.error})` : ""}` } };
}

// Held-list lookup for one coupon_no. It answers "is it in this list", never "is a new issue safe": whether the list
// holds the full issue history, and whether used/expired coupons may be reissued, are UNVERIFIED (STEP 07 must check
// the Cafe24 issue history and keep its own server-side idempotency record).
const DUPLICATE_NOTE = "couponListComplete only says the held-coupon list was read to the end. It is not a duplicate-issue guard: STEP 07 must check the Cafe24 coupon issue history and its own server-side issue record.";
function targetState(couponNo, rows, complete) {
  if (!rows || !complete) return { couponNo, state: "UNVERIFIED", reason: "held-coupon list failed or is partial" };
  const held = rows.filter(c => String(c.coupon_no ?? "") === couponNo);
  if (held.length) return { couponNo, state: "HELD_IN_LIST", heldCount: held.length,
    reason: "already in the held list; reissue policy for used or expired coupons is not inferred" };
  if (rows.some(c => !/^\d{1,30}$/.test(String(c.coupon_no ?? "")))) return { couponNo, state: "UNVERIFIED", reason: "some held rows have no identifiable coupon_no" };
  return { couponNo, state: "NOT_IN_HELD_LIST", reason: "not in the held list; prior issuance is NOT ruled out until the list is live-verified to include full issue history" };
}
const notFoundNote = "Not found: the ID does not exist OR the member has withdrawn. Cafe24 /customers does not tell the two apart (UNVERIFIED); never report as an active member.";

export const MEMBER_TOOLS = [
  {
    name: "get_member_profile", title: "Member grade, join date and SMS consent",
    description: "Look up ONE member by exact Cafe24 member ID: current grade with its membership benefit settings, join date and SMS consent. Returns no name, e-mail, phone or address. Missing fields are UNVERIFIED.",
    input: strict({ memberId }, ["memberId"]), requiredScopes: MEMBER, annotations: read,
    async run({ memberId: id }, up) {
      const found = await findMember(up, id);
      if (found.status !== "FOUND") {
        return envelope("get_member_profile", { memberId: id, status: found.status === "CONFLICT" ? "UNVERIFIED" : "NOT_FOUND_OR_WITHDRAWN" },
          { source, completeness: found.status === "CONFLICT" ? "UNKNOWN" : "COMPLETE", notes: [found.status === "CONFLICT" ? "Several rows matched the exact ID; not resolved." : notFoundNote] });
      }
      const m = found.row;
      const groupNo = m.group_no === undefined || m.group_no === null || m.group_no === "" ? null : String(m.group_no);
      let grade = { state: "UNVERIFIED", reason: "group_no missing from Cafe24 response" };
      const notes = [];
      if (groupNo) {
        try {
          const g = (await groups(up)).rows.find(row => String(row.group_no) === groupNo);
          grade = g ? { state: "VERIFIED", ...groupView(g) } : { state: "UNVERIFIED", groupNo, reason: "group_no not in /customergroups" };
        } catch (error) {
          if (!(error instanceof ToolError)) throw error;
          grade = { state: "UNVERIFIED", groupNo, reason: `grade list unavailable (${error.code})` };
        }
      }
      const sms = yn(m.sms);
      const fieldsMissing = missing(found.body, "customers", ["group_no", "created_date", "sms"]);
      if (fieldsMissing.length) notes.push(`Cafe24 did not send: ${fieldsMissing.join(", ")} (values UNVERIFIED)`);
      notes.push(BENEFIT_NOTE);
      return envelope("get_member_profile", {
        memberId: id, status: "FOUND", grade,
        joinedAt: m.created_date ?? null,
        smsConsent: sms === null ? "UNVERIFIED" : sms ? "OPTED_IN" : "OPTED_OUT",
        blacklisted: yn(m.use_blacklist),
        fieldsMissing
      }, { source, completeness: grade.state === "VERIFIED" && !fieldsMissing.length && sms !== null ? "COMPLETE" : "PARTIAL", notes });
    }
  },
  {
    name: "list_member_grades", title: "Member grades and membership benefits",
    description: "List Cafe24 member grades (customer groups) with their raw membership discount/benefit settings. No member data.",
    input: strict({}), requiredScopes: MEMBER, annotations: read,
    async run(_args, up) {
      const { rows, body } = await groups(up);
      const fieldsMissing = missing(body, "customergroups", ["group_no", "group_name", "discount_information"]);
      return envelope("list_member_grades", { grades: rows.map(groupView), fieldsMissing },
        { source, completeness: rows.length >= PAGE ? "PARTIAL" : "COMPLETE",
          notes: [BENEFIT_NOTE, ...(fieldsMissing.length ? [`Cafe24 did not send: ${fieldsMissing.join(", ")}`] : [])] });
    }
  },
  {
    name: "get_member_orders", title: "One member's purchase history",
    description: "Read one member's orders over at most 365 days (split into Cafe24 calls of at most 89 days including the start date, duplicate order IDs removed): amounts, paid/canceled, grade at order time. No product names, recipients or contact data.",
    input: strict({ memberId, since: date("Start date (KST)"), until: date("End date (KST), at most 365 days after since") }, ["memberId", "since", "until"]),
    requiredScopes: MEMBER_ORDERS, annotations: read,
    async run({ memberId: id, since, until }, up) {
      checkWindow(since, until, MAX_HISTORY_DAYS);
      const rows = [];
      const seen = new Set();
      let complete = true;
      for (const w of splitWindows(since, until)) {
        const part = await ordersIn(up, { ...w, member: id, maxPages: 5 });
        complete &&= part.complete;
        // Windows do not overlap, but an order can still appear twice (paging shift); count each order ID once.
        for (const o of part.rows) if (!seen.has(String(o.order_id))) { seen.add(String(o.order_id)); rows.push(o); }
      }
      const orders = rows.map(o => ({ orderId: String(o.order_id), orderDate: day(o.order_date), paid: yn(o.paid), canceled: yn(o.canceled),
        paymentAmount: money(o.actual_order_amount?.payment_amount), gradeAtOrder: orderGroupLabel(o), firstOrder: yn(o.first_order) }));
      const counted = orders.filter(o => o.paid === true && o.canceled === false);
      const amounts = counted.map(o => o.paymentAmount);
      return envelope("get_member_orders", { memberId: id, period: { since, until }, orders, paidOrderCount: complete ? counted.length : null,
        paidAmount: complete && amounts.every(a => a !== null) ? amounts.reduce((a, b) => a + b, 0) : null },
        { source, completeness: complete ? "COMPLETE" : "PARTIAL",
          notes: [AMOUNT_NOTE, "Zero orders means none in this window only, not 'never purchased'.",
            "An unknown or withdrawn member also returns zero orders; confirm with get_member_profile.",
            ...(complete ? [] : ["More than 500 orders in one 89-day window; totals withheld."])] });
    }
  },
  {
    name: "get_member_coupons", title: "Coupons held by one member",
    description: "List coupons held by one member (used/unused, validity). With couponNo, also reports whether that coupon is in the held list. This is NOT a duplicate-issue guard. Read only; never issues or edits coupons.",
    input: strict({ memberId, couponNo: { type: "string", pattern: "^\\d{1,30}$", description: "Optional: exact coupon_no to look for in the held list" } }, ["memberId"]),
    requiredScopes: MEMBER, annotations: read,
    async run({ memberId: id, couponNo }, up) {
      const rows = [];
      let complete = false;
      for (let page = 0; page < 5 && !complete; page++) {
        let body;
        try {
          body = await up.getMemberJson(`/api/member-director/customers/${id}/coupons`, { shop_no: 1, limit: PAGE, offset: page * PAGE });
        } catch (error) {
          if (error.code !== "NOT_FOUND") throw error;
          return envelope("get_member_coupons", { memberId: id, coupons: null, count: null, couponListComplete: false,
            ...(couponNo ? { targetCoupon: targetState(couponNo, null, false) } : {}) }, { source, completeness: "UNAVAILABLE",
            notes: ["Cafe24 returned 404: member unknown/withdrawn or the customer-coupon endpoint is unavailable (UNVERIFIED). Not 'no coupons'.", DUPLICATE_NOTE] });
        }
        const batch = rowsOf(body, "coupons");
        rows.push(...batch);
        complete = batch.length < PAGE;
      }
      const ledger = await ledgerByIssueNo(up, id, rows);
      return envelope("get_member_coupons", { memberId: id, coupons: rows.map(c => {
        const issueNo = c.issue_no == null || c.issue_no === "" ? null : String(c.issue_no);
        return { couponNo: String(c.coupon_no ?? ""), issueNo, name: c.coupon_name ?? null, issuedDate: c.issued_date ?? null,
          expirationDate: c.expiration_date ?? c.available_end_datetime ?? null,
          // The held-coupon API has no used field (docs); use state comes only from the issue ledger by exact issue_no.
          ...ledgerView(ledger, String(c.coupon_no ?? ""), issueNo) };
      }), count: complete ? rows.length : null,
        couponListComplete: complete, ...(couponNo ? { targetCoupon: targetState(couponNo, rows, complete) } : {}) },
        { source, completeness: complete ? "COMPLETE" : "PARTIAL",
          notes: [DUPLICATE_NOTE, ...(complete ? [] : ["More than 500 coupons; list capped."])] });
    }
  },
  {
    name: "preview_member_segment", title: "Customer segment preview (orders in a window)",
    description: "Preview members who ordered in a window of at most 89 days (start date included), filtered by order count, paid amount, last order date or grade at last order. Counts plus at most 20 member IDs; saves, issues and sends nothing. Members without orders in the window are not visible.",
    input: strict({ since: date("Window start"), until: date("Window end, at most 88 days after since (89 days including since)"),
      minOrders: integer(1, 1000, 1), minPaidAmount: integer(0, 1_000_000_000, 0),
      lastOrderBefore: date("Keep members whose latest order in the window is before this date"),
      gradeNo: { type: "string", pattern: "^[1-9]\\d{0,5}$", description: "Grade (group_no) at the member's latest order" } }, ["since", "until"]),
    requiredScopes: MEMBER_ORDERS, annotations: read,
    async run({ since, until, minOrders, minPaidAmount, lastOrderBefore, gradeNo }, up) {
      checkWindow(since, until);
      const { rows, complete } = await ordersIn(up, { since, until, maxPages: 10 });
      const { roster, excluded } = segmentRoster(rows);
      // A member whose paid total is unknown never passes an amount filter, and never counts as 0.
      const matched = roster.filter(m => m.orders >= minOrders && (minPaidAmount === 0 || (m.paid !== null && m.paid >= minPaidAmount)) &&
        (!lastOrderBefore || (m.last && m.last < lastOrderBefore)) && (!gradeNo || m.grade === `group:${gradeNo}`));
      // Counts are buyers in this window only, never the member total; withheld entirely when the order read was capped.
      return envelope("preview_member_segment", { window: { since, until }, scope: "BUYERS_IN_WINDOW_ONLY",
        buyersInWindow: complete ? roster.length : null, matchedCount: complete ? matched.length : null,
        sampleMemberIds: complete ? matched.slice(0, 20).map(m => m.memberId) : [], saved: false,
        excludedOrders: complete ? excluded : null, membersWithUnknownAmount: complete ? roster.filter(m => m.paid === null).length : null },
        { source, completeness: complete ? "PARTIAL" : "UNAVAILABLE",
          notes: ["buyersInWindow is NOT the total member count: members with no paid order in the window, and long-term non-buyers, are not visible.", AMOUNT_NOTE,
            "Grade is the group at the member's latest order in the window, not the current grade.",
            ...(complete ? [] : ["More than 1,000 orders in the window; counts are not usable."])] });
    }
  }
];
