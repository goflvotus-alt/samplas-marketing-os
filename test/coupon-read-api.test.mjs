import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { handleCouponReadRequest, isAuthorizedCouponRead } from "../scripts/coupon-read-api.mjs";

const credential = "coupon-reader:0123456789abcdef-strong";
const internal = "proxy:correct-internal-secret";
const basic = value => `Basic ${Buffer.from(value).toString("base64")}`;
const couponNo = "6086921361800001302";

function fakeRes() {
  return { status: null, headers: null, body: null,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(text) { this.body = JSON.parse(text); } };
}
async function call(path, { method = "GET", auth = basic(credential), cafe24Get, configured = credential } = {}) {
  const calls = [];
  const res = fakeRes();
  await handleCouponReadRequest({ method, headers: auth ? { authorization: auth } : {} }, res, new URL(path, "http://x"), {
    credential: configured, otherCredentials: [internal],
    cafe24Get: cafe24Get ?? (async (p, params) => { calls.push([p, params]); return cafe24Body(p); })
  });
  return { ...res, calls };
}
function cafe24Body(path) {
  if (path === "/coupons") return { coupons: [{ coupon_no: couponNo, coupon_name: "First", issue_type: "M", issued_count: 3, secret_field: "x" }] };
  if (path.endsWith("/issues")) return { issues: [{ coupon_no: couponNo, issue_no: "1", member_id: "alice", used_coupon: "F", member_email: "a@example.com" }] };
  if (path === "/orders/coupons") return { coupons: [{ order_id: "20270110-0000001", coupon_code: couponNo, coupon_value: "10000" }] };
  return { order: { order_id: "20270110-0000001", member_id: "alice", member_email: "a@example.com", billing_name: "Kim", customer_group_no_when_ordering: "2",
    paid: "T", items: [{ order_item_code: "20270110-0000001-01", product_name: "Shirt", refund_bank_account_no: "123", coupon_discount_price: "0.00" }] } };
}

test("credential: dedicated only, fail closed, never the generic internal or operator credential", () => {
  const req = auth => ({ headers: { authorization: auth } });
  assert.equal(isAuthorizedCouponRead(req(basic(credential)), credential, [internal]), true);
  assert.equal(isAuthorizedCouponRead(req(basic(internal)), credential, [internal]), false);
  assert.equal(isAuthorizedCouponRead(req(basic(credential)), undefined, []), false);
  assert.equal(isAuthorizedCouponRead(req(basic("a:short")), "a:short", []), false);
  assert.equal(isAuthorizedCouponRead(req(basic(internal)), internal, [internal]), false, "shared credential is refused");
  assert.equal(isAuthorizedCouponRead({ headers: {} }, credential, []), false);
});

test("routes: GET only, allow-listed paths and parameters, Cafe24 path mapping", async () => {
  assert.equal((await call("/api/coupon-director/coupons", { auth: basic(internal) })).status, 401);
  assert.equal((await call("/api/coupon-director/coupons", { configured: "" })).status, 401);
  for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
    const result = await call(`/api/coupon-director/coupons/${couponNo}/issues`, { method });
    assert.equal(result.status, 405, method);
    assert.equal(result.calls.length, 0);
  }
  for (const path of ["/api/coupon-director/coupons/abc/issues", "/api/coupon-director/customers/alice/coupons",
    "/api/coupon-director/orders/20270110-0000001/items", "/api/coupon-director/benefits"]) {
    assert.equal((await call(path)).status, 404, path);
  }
  for (const path of ["/api/coupon-director/coupons?limit=500", "/api/coupon-director/coupons?offset=8100",
    "/api/coupon-director/coupons?member_id=alice", "/api/coupon-director/orders/coupons",
    "/api/coupon-director/orders/20270110-0000001?embed=receivers", "/api/coupon-director/coupons?limit=1&limit=2"]) {
    assert.equal((await call(path)).status, 400, path);
  }
  const ok = await call(`/api/coupon-director/coupons/${couponNo}/issues?shop_no=1&limit=100&offset=8000`);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.calls, [[`/coupons/${couponNo}/issues`, { shop_no: "1", limit: "100", offset: "8000" }]]);
  assert.equal(ok.headers["Cache-Control"], "no-store");
});

test("responses are projected: no e-mail, names, product names or bank data", async () => {
  const issues = await call(`/api/coupon-director/coupons/${couponNo}/issues`);
  assert.deepEqual(issues.body.issues, [{ coupon_no: couponNo, issue_no: "1", member_id: "alice", used_coupon: "F" }]);
  const order = await call("/api/coupon-director/orders/20270110-0000001?embed=items");
  const text = JSON.stringify(order.body);
  for (const leaked of ["a@example.com", "Kim", "Shirt", "123\""]) assert.ok(!text.includes(leaked), leaked);
  assert.equal(order.body.order.items[0].coupon_discount_price, "0.00");
  // Field names only: raw keys are listed for schema checks, their values never leave the server.
  assert.ok(order.body.cafe24Fields.order.includes("member_email"));
  assert.ok(order.body.cafe24Fields.items.includes("refund_bank_account_no"));
  assert.deepEqual(issues.body.cafe24Fields.issues, ["coupon_no", "issue_no", "member_email", "member_id", "used_coupon"]);
  assert.equal((await call("/api/coupon-director/coupons")).body.coupons[0].secret_field, undefined);
  assert.equal((await call("/api/coupon-director/orders/coupons?order_id=20270110-0000001")).body.count, 1);
});

test("Cafe24 failure keeps its status; a missing array is a failure, not an empty result", async () => {
  const denied = await call("/api/coupon-director/coupons", { cafe24Get: async () => { throw Object.assign(new Error("insufficient_scope"), { status: 403 }); } });
  assert.deepEqual([denied.status, denied.body.status, denied.body.ok], [403, "denied", false]);
  const odd = await call("/api/coupon-director/coupons", { cafe24Get: async () => ({}) });
  assert.deepEqual([odd.status, odd.body.status], [502, "failed"]);
  const empty = await call("/api/coupon-director/coupons", { cafe24Get: async () => ({ coupons: [] }) });
  assert.deepEqual([empty.status, empty.body.count], [200, 0]);
});

test("server: coupon routes ignore generic /api credentials and refuse without a Cafe24 call", { timeout: 30000 }, async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "coupon-read-api-"));
  await writeFile(join(dir, "brand-master.json"), JSON.stringify({ brands: [] }));
  for (const name of ["product-registry.json", "product-registry-review-queue.json", "brand-commercial-policy.json", "brand-sourcing-master.json"]) {
    await writeFile(join(dir, name), JSON.stringify({ entries: [], brands: [], policies: [] }));
  }
  const probe = createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening");
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, [join(root, "server.mjs")], { cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WORK_DIR: dir, HOST: "127.0.0.1", PORT: String(port), CAFE24_PROXY_BASIC_AUTH: internal,
      SAMPLAS_OPERATOR_BASIC_AUTH: "op:correct-operator-secret", COUPON_READ_BASIC_AUTH: credential, CAFE24_MALL_ID: "", ECOUNT_AUTO_SYNC: "off",
      CAFE24_TOKEN_STORE_DIR: dir, API_READ_AUTH: "", CAFE24_PROXY_BASE_URL: "", META_ACCESS_TOKEN: "",
      INSTAGRAM_ACCESS_TOKEN: "", DROPBOX_REFRESH_TOKEN: "", NAVER_ADS_API_KEY: "" } });
  const get = (path, headers = {}, method = "GET") => new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { host: "production.example", ...headers } }, res => {
      let body = ""; res.on("data", chunk => { body += chunk; }); res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject); req.end();
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("server start timeout")), 15000);
      child.stdout.on("data", chunk => { if (String(chunk).includes("running at")) { clearTimeout(timer); resolve(); } });
      let stderr = ""; child.stderr.on("data", chunk => { stderr += chunk; });
      child.once("exit", code => { clearTimeout(timer); reject(new Error(`server exit ${code}: ${stderr.slice(-500)}`)); });
    });
    const path = `/api/coupon-director/coupons/${couponNo}/issues`;
    assert.equal((await get(path)).status, 401);
    assert.equal((await get(path, { authorization: basic(internal) })).status, 401);
    assert.equal((await get(path, { authorization: basic("op:correct-operator-secret") })).status, 401);
    assert.equal((await get(path, { host: "127.0.0.1" })).status, 401, "loopback is not enough");
    assert.equal((await get(path, { authorization: basic(credential) }, "POST")).status, 405);
    // Authorized, but this instance has no mall ID: refused as a failure, never an empty list.
    const refused = await get(path, { authorization: basic(credential) });
    assert.equal(refused.status, 502);
    assert.equal(JSON.parse(refused.body).ok, false);
    // The generic gate is unchanged for other routes.
    assert.equal((await get("/api/brand-master", { authorization: basic(internal) })).status, 200);
    assert.equal((await get("/api/brand-master", { authorization: basic(credential) })).status, 401);
  } finally {
    child.kill("SIGTERM");
    await rm(dir, { recursive: true, force: true });
  }
});

test("issued_count and both order-time group field names pass through; the rest of the shape is unchanged", async () => {
  const coupons = await call("/api/coupon-director/coupons");
  assert.deepEqual(coupons.body.coupons, [{ coupon_no: couponNo, coupon_name: "First", issue_type: "M", issued_count: 3 }]);
  assert.deepEqual(Object.keys(coupons.body), ["ok", "source", "coupons", "count", "cafe24Fields"]);
  const single = await call("/api/coupon-director/orders/20270110-0000001?embed=items");
  assert.equal(single.body.order.customer_group_no_when_ordering, "2");
  assert.equal(Object.hasOwn(single.body.order, "group_no_when_ordering"), false);
  const listStyle = await call("/api/coupon-director/orders/20270110-0000001", {
    cafe24Get: async () => ({ order: { order_id: "20270110-0000001", group_no_when_ordering: 1 } })
  });
  assert.equal(listStyle.body.order.group_no_when_ordering, 1);
});

test("coupon route passes the raw issuance-status fields and keeps the response shape", async () => {
  const raw = { coupon_no: couponNo, is_stopped_issued_coupon: "F", issue_status: "S", pause_begin_datetime: "2026-12-01T00:00:00+09:00",
    pause_end_datetime: null, issue_reserved: "F", issue_reserved_date: null, admin_memo: "x" };
  const result = await call("/api/coupon-director/coupons", { cafe24Get: async () => ({ coupons: [raw] }) });
  assert.equal(result.status, 200);
  assert.deepEqual(Object.keys(result.body), ["ok", "source", "coupons", "count", "cafe24Fields"]);
  const { admin_memo, ...expected } = raw;
  assert.deepEqual(result.body.coupons[0], expected);
  // Missing status fields stay absent; nothing is defaulted.
  const bare = await call("/api/coupon-director/coupons", { cafe24Get: async () => ({ coupons: [{ coupon_no: couponNo }] }) });
  assert.deepEqual(bare.body.coupons[0], { coupon_no: couponNo });
});

test("STEP 07-K-5 claim embed: only the fixed list is allowed; claim and refund money projected, bank and reason data dropped", async () => {
  for (const embed of ["items,cancellation", "items,refunds,return,cancellation", "items,cancellation,return,refunds,buyer"]) {
    assert.equal((await call(`/api/coupon-director/orders/20270110-0000001?embed=${encodeURIComponent(embed)}`)).status, 400, embed);
  }
  const body = { order: { order_id: "20270110-0000001", member_id: "alice", paid: "T", canceled: "M", billing_name: "Kim",
    items: [{ order_item_code: "20270110-0000001-01", order_status: "C40" }],
    shipping_fee_detail: [{ shipping_fee: "3000.00", cancel_shipping_fee: "0.00", receiver_name: "Lee" }],
    cancellation: [{ claim_code: "C1", status: "complete", undone: "F", coupon_discount_amount: "4000.00", refund_bank_account_no: "123", claim_reason: "size",
      refund_amounts: [{ payment_method: "card", amount: "36000.00", bank_account_no: "999" }], items: [{ order_item_code: "20270110-0000001-01", status_code: "C40", product_name: "Shirt" }] }],
    return: [], refunds: [{ refund_code: "R1", status: "T", refund_amount: "36000.00", refund_bank_name: "Bank", account_holder: "Kim" }] } };
  const r = await call("/api/coupon-director/orders/20270110-0000001?embed=items,cancellation,return,refunds", { cafe24Get: async (p, params) => {
    assert.deepEqual([p, params.embed], ["/orders/20270110-0000001", "items,cancellation,return,refunds"]);
    return body;
  } });
  assert.equal(r.status, 200);
  const o = r.body.order;
  assert.deepEqual(o.cancellation, [{ claim_code: "C1", status: "complete", undone: "F", coupon_discount_amount: "4000.00",
    refund_amounts: [{ payment_method: "card", amount: "36000.00" }], items: [{ order_item_code: "20270110-0000001-01", status_code: "C40" }] }]);
  assert.deepEqual(o.refunds, [{ refund_code: "R1", status: "T", refund_amount: "36000.00" }]);
  assert.deepEqual([o.return, o.shipping_fee_detail], [[], [{ shipping_fee: "3000.00", cancel_shipping_fee: "0.00" }]]);
  const text = JSON.stringify(o);
  for (const leaked of ["Kim", "Lee", "Shirt", "\"123\"", "Bank", "size", "999"]) assert.ok(!text.includes(leaked), leaked);
  const plain = await call("/api/coupon-director/orders/20270110-0000001?embed=items");
  assert.equal(plain.body.order.refunds, undefined, "embed=items answers as before");
});
