// Read-only client from the MCP module to existing Marketing OS GET routes.
// GET only, fixed path allowlist, no caller-supplied URL. Upstream bodies are never forwarded
// on error: an HTML 502 page from Render becomes a structured UPSTREAM_UNAVAILABLE.

export const NEW_COLLECTION_STATUS_PATH = "/api/meta/new-collection/status";
export const CAFE24_ANALYTICS_ORDER_PATH = "/api/diagnostics/cafe24-analytics-orderdetails";
export const WELCOME_DAILY_PATH = "/api/promotion-analytics/campaigns/welcome-signup/daily";

export const ALLOWED_UPSTREAM_PATHS = new Set([
  "/api/sales/total",
  "/api/reports/monthly",
  "/api/intelligence/clients",
  "/api/intelligence/brands/resolve",
  "/api/brand-master",
  "/api/intelligence/commercial-policy",
  "/api/brands/new",
  "/api/pending-brands",
  "/api/inventory/overview",
  "/api/advertising/overview",
  CAFE24_ANALYTICS_ORDER_PATH,
  NEW_COLLECTION_STATUS_PATH,
  WELCOME_DAILY_PATH,
  "/api/crm/monthly",
  "/api/crm/cohort",
  "/api/crm/acquisition",
  "/api/crm/data-quality"
]);

export class ToolError extends Error {
  constructor(code, message, { retryable = false, details = {} } = {}) {
    super(message);
    this.code = code;
    this.retryable = retryable;
    this.details = details;
  }
  toJSON() {
    return { ok: false, error: { code: this.code, message: this.message, retryable: this.retryable, details: this.details } };
  }
}

export function assertSafeUpstreamRequest(method, path) {
  if (method !== "GET") throw new ToolError("VALIDATION_FAILED", "MCP upstream is GET only");
  if (!ALLOWED_UPSTREAM_PATHS.has(path)) throw new ToolError("VALIDATION_FAILED", `Upstream path not allowed: ${String(path).slice(0, 80)}`);
}

export function createUpstream({ baseUrl, timeoutMs = 20_000, couponCredential = '', memberCredential = '', writeCredential = '', newCollectionBaseUrl, newCollectionCredential = '' }) {
  async function getJson(path, params = {}) {
    assertSafeUpstreamRequest("GET", path);
    const statusRead = path === NEW_COLLECTION_STATUS_PATH;
    if (statusRead && (!newCollectionBaseUrl || !newCollectionCredential)) {
      throw new ToolError("UPSTREAM_UNAVAILABLE", "NEW COLLECTION status is unavailable");
    }
    const url = new URL(path, statusRead ? newCollectionBaseUrl : baseUrl);
    const headers = { Accept: "application/json" };
    if (statusRead) headers.Authorization = `Basic ${Buffer.from(newCollectionCredential).toString("base64")}`;
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
    }
    let response;
    try {
      response = await fetch(url, { method: "GET", headers, ...(statusRead ? { redirect: "error" } : {}), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      const timedOut = error?.name === "TimeoutError";
      throw new ToolError("UPSTREAM_UNAVAILABLE", timedOut ? `Marketing OS timed out after ${timeoutMs} ms` : "Marketing OS is unreachable", { retryable: true, details: { path } });
    }
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch { /* non-JSON (HTML error page) */ }
    if (statusRead && (!response.ok || !body || body.ok === false)) {
      throw new ToolError("UPSTREAM_UNAVAILABLE", "NEW COLLECTION status is unavailable");
    }
    const upstreamMessage = path !== CAFE24_ANALYTICS_ORDER_PATH && typeof body?.error === "string" ? body.error.slice(0, 200) : null;
    if (response.status === 400) throw new ToolError("VALIDATION_FAILED", upstreamMessage || "Invalid request", { details: { path, status: 400 } });
    if (response.status === 404) throw new ToolError("NOT_FOUND", upstreamMessage || "Not found", { details: { path, status: 404 } });
    if (!response.ok || body === null || typeof body !== "object") {
      throw new ToolError("UPSTREAM_UNAVAILABLE", `Marketing OS returned ${response.ok ? "a non-JSON response" : `HTTP ${response.status}`}`, {
        retryable: response.status >= 500 || response.status === 429,
        details: { path, status: response.status }
      });
    }
    if (body.ok === false) throw new ToolError("UPSTREAM_UNAVAILABLE", upstreamMessage || "Marketing OS reported an error", { details: { path, status: response.status } });
    return body;
  }

  // Dedicated credentials are attached only to fixed Cafe24 read endpoints (coupon and, since STEP 06, member).
  async function gatedGet(label, path, params, credential, allowed) {
    if (typeof credential !== "string" || !/^[^:]+:.{16,}$/.test(credential))
      throw new ToolError("UPSTREAM_UNAVAILABLE", `${label} gateway credential is not configured`);
    const url = new URL(path, baseUrl);
    for (const [key, value] of Object.entries(params)) {
      if (!allowed.includes(key)) throw new ToolError("VALIDATION_FAILED", `Unapproved ${label.toLowerCase()} query`);
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    let response;
    try {
      response = await fetch(url, {
        method: "GET", redirect: "manual",
        headers: { Accept: "application/json", Authorization: "Basic " + Buffer.from(credential).toString("base64") },
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch {
      throw new ToolError("UPSTREAM_UNAVAILABLE", `${label} gateway unreachable`, { retryable: true });
    }
    let body;
    try { body = await response.json(); } catch { body = null; }
    if (response.status !== 200 || body?.ok !== true) {
      const status = response.status;
      throw new ToolError(status === 401 || status === 403 ? "ACCESS_DENIED" : status === 429 ? "RATE_LIMITED" : status === 404 ? "NOT_FOUND" : "UPSTREAM_UNAVAILABLE",
        `${label} gateway returned an error`, { retryable: status === 429 || status >= 500, details: { status } });
    }
    return body;
  }

  async function getCouponJson(path, params = {}) {
    const fixedPath = path === "/api/coupon-director/coupons" ||
      path === "/api/coupon-director/orders/coupons" ||
      /^\/api\/coupon-director\/coupons\/\d{1,30}\/issues$/.test(path) ||
      /^\/api\/coupon-director\/orders\/\d{8}-\d{7}$/.test(path);
    if (!fixedPath) throw new ToolError("VALIDATION_FAILED", "Invalid fixed coupon upstream path");
    try {
      return await gatedGet("Coupon", path, params, couponCredential, ["shop_no", "limit", "offset", "order_id", "embed", "member_id", "coupon_no", "start_date", "end_date", "since_issue_no"]);
    } catch (error) {
      // Coupon callers predate the 404/429 codes: keep their original UPSTREAM_UNAVAILABLE contract.
      if (error.code === "NOT_FOUND" || error.code === "RATE_LIMITED") error.code = "UPSTREAM_UNAVAILABLE";
      throw error;
    }
  }

  async function getMemberJson(path, params = {}) {
    const fixedPath = ["/api/member-director/customers", "/api/member-director/customergroups", "/api/member-director/orders"].includes(path) ||
      /^\/api\/member-director\/customers\/[A-Za-z0-9][A-Za-z0-9_.@-]{1,59}\/coupons$/.test(path) ||
      /^\/api\/member-director\/coupons\/\d{1,30}\/issues$/.test(path);
    if (!fixedPath) throw new ToolError("VALIDATION_FAILED", "Invalid fixed member upstream path");
    return gatedGet("Member", path, params, memberCredential, ["shop_no", "member_id", "limit", "offset", "start_date", "end_date"]);
  }
  // STEP 07: one write through the dedicated write gateway. Never retried here. Returns the gateway outcome
  // (submitted / rejected / uncertain); a network error or timeout is "uncertain", never "failed".
  async function sendCouponWrite(method, path, body, actionKey) {
    const fixed = (method === "POST" && (path === "/api/coupon-writer/coupons" || /^\/api\/coupon-writer\/coupons\/\d{1,30}\/issues$/.test(path))) ||
      (method === "PUT" && /^\/api\/coupon-writer\/coupons\/\d{1,30}$/.test(path));
    if (!fixed) throw new ToolError("VALIDATION_FAILED", "Invalid fixed coupon write path");
    if (typeof writeCredential !== "string" || !/^[^:]+:.{16,}$/.test(writeCredential)) throw new ToolError("UPSTREAM_UNAVAILABLE", "Coupon write credential is not configured");
    let response;
    try {
      response = await fetch(new URL(path, baseUrl), { method, redirect: "manual", signal: AbortSignal.timeout(Math.max(timeoutMs, 30_000)),
        headers: { Accept: "application/json", "Content-Type": "application/json", "x-coupon-action-key": actionKey,
          Authorization: "Basic " + Buffer.from(writeCredential).toString("base64") }, body: JSON.stringify(body) });
    } catch {
      return { outcome: "uncertain", httpStatus: null, error: "write gateway unreachable or timed out" };
    }
    let parsed = null;
    try { parsed = await response.json(); } catch { /* non-JSON */ }
    if (parsed && ["submitted", "rejected", "uncertain"].includes(parsed.outcome)) return parsed;
    // The gateway refuses before calling Cafe24 with 400/401/405/409/503: nothing was sent.
    if ([400, 401, 405, 409, 503].includes(response.status)) return { outcome: "rejected", httpStatus: response.status, error: parsed?.error ?? "write gateway refused" };
    return { outcome: "uncertain", httpStatus: response.status, error: "unexpected write gateway response" };
  }
  return { getJson, getCouponJson, getMemberJson, sendCouponWrite };
}

// meta.completeness: COMPLETE | PARTIAL | UNAVAILABLE | UNKNOWN (no coverage info upstream).
export function envelope(tool, data, { source, dataAsOf = null, coverage = null, completeness = "UNKNOWN", requestedPeriod, availablePeriod, notes = [] }) {
  const allNotes = [...notes];
  if (completeness === "PARTIAL" || completeness === "UNAVAILABLE") allNotes.unshift(`COVERAGE_INCOMPLETE: data is ${completeness.toLowerCase()} for the requested scope`);
  const meta = { dataAsOf, source, coverage, completeness, notes: allNotes };
  if (requestedPeriod) meta.requestedPeriod = requestedPeriod;
  if (availablePeriod) meta.availablePeriod = availablePeriod;
  return { ok: true, tool, data, meta };
}

function largestArray(node, path = []) {
  let best = null;
  if (Array.isArray(node)) best = { path, length: node.length, size: JSON.stringify(node).length };
  if (node && typeof node === "object") {
    for (const [key, child] of Object.entries(node)) {
      const found = largestArray(child, [...path, key]);
      if (found && (!best || found.size > best.size)) best = found;
    }
  }
  return best;
}

// Last-resort guard: halves the largest array until the serialized result fits.
export function capPayload(result, maxBytes = 200_000) {
  let out = result;
  while (JSON.stringify(out).length > maxBytes) {
    const target = largestArray(out.data, ["data"]);
    if (!target || target.length <= 1) break;
    out = structuredClone(out);
    const parent = target.path.slice(0, -1).reduce((node, key) => node[key], out);
    const key = target.path.at(-1);
    const original = out.meta.truncatedFrom?.[target.path.join(".")] ?? target.length;
    parent[key] = parent[key].slice(0, Math.floor(parent[key].length / 2));
    out.meta.truncatedFrom = { ...out.meta.truncatedFrom, [target.path.join(".")]: original };
    out.meta.notes = [...out.meta.notes.filter((n) => !n.startsWith(`truncated: ${key} `)), `truncated: ${key} ${parent[key].length} of ${original}`];
  }
  return out;
}
