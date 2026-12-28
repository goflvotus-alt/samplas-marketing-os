import test from "node:test";
import assert from "node:assert/strict";
import { buildPromotionSales, promotionCategoryTree, promotionPeriodError, fetchCafe24PromotionMembership, clearPromotionMembershipCache, promotionLiveOrderRead, resolvePromotionOrders } from "../server.mjs";

// Cafe24-shaped fixtures. Product 1 and 2 are in the promotion, 9 is not.
const item = (productNo, price, extra = {}) => ({ order_status: "N40", product_no: productNo, product_name: `P${productNo}`, quantity: 1, product_price: String(price), additional_discount_price: "0", ...extra });
const order = (id, paid, items, shipping = 0, extra = {}) => ({ order_id: id, order_date: "2026-12-10", canceled: "F", actual_order_amount: { payment_amount: String(paid), shipping_fee: String(shipping) }, items, ...extra });
const catalog = [
  { productNo: 1, productName: "P1", brand: "B001" },
  { productNo: 2, productName: "P2", brand: "B002" },
  { productNo: 9, productName: "P9", brand: "B001" }
];
const promo = new Set(["1", "2"]);
const run = (orders, extra = {}) => buildPromotionSales({ orders, catalog, productNos: promo, brandMaster: { brands: [] }, productBrandMap: { products: {}, negative: {} }, ...extra });
const product = (result, no) => result.products.find((row) => row.productNo === String(no));
const sum = (rows) => rows.reduce((total, row) => total + row.productSalesAmount, 0);

test("mixed order: promotion product gets its allocated share; the order total stays a reference figure", () => {
  // 100,000 + 50,000 items, 3,000 shipping, 15,000 order-level discount: 138,000 paid.
  const result = run([order("A", 138000, [item(1, 100000), item(9, 50000)], 3000)]);
  assert.equal(result.productSales.status, "COMPLETE");
  assert.equal(result.productSales.amount, 90000, "(138,000 - 3,000 shipping) x 100/150");
  assert.equal(result.revenue, 138000, "whole order, shipping and the other product included");
  assert.equal(result.orderCount, 1);
  assert.equal(product(result, 9), undefined);
});

test("product discount comes off the item; order discount is spread by item net; shipping never counts", () => {
  // item 1: 100,000 with 20,000 product discount (net 80,000); item 2: 20,000. Paid 95,000 incl. 5,000 shipping.
  const result = run([order("B", 95000, [item(1, 100000, { additional_discount_price: "20000" }), item(2, 20000)], 5000)]);
  assert.equal(product(result, 1).productSalesAmount, 72000);
  assert.equal(product(result, 2).productSalesAmount, 18000);
  assert.equal(result.productSales.amount, 90000);
});

test("canceled and returned: full cancel and refund drop the order, claimed items drop out of a partial order", () => {
  const result = run([
    order("C1", 50000, [item(1, 50000)], 0, { canceled: "T", cancel_date: "2026-12-11" }),
    order("C2", 30000, [item(1, 30000)], 0, { refund_date: "2026-12-12" }),
    order("C3", 40000, [item(1, 60000, { order_status: "C40" }), item(2, 40000)], 0, { canceled: "M" }),
    order("C4", 25000, [item(1, 25000, { order_status: "R40" }), item(2, 25000)])
  ]);
  assert.equal(product(result, 1), undefined, "product 1 was canceled or returned everywhere");
  assert.equal(product(result, 2).productSalesAmount, 65000, "40,000 left on C3 plus all of C4's 25,000 on the kept item");
  assert.equal(result.orderCount, 2);
});

test("brand and product rows add up to the promotion product sales total", () => {
  const result = run([
    order("D1", 123457, [item(1, 70001), item(2, 30001), item(9, 33333)], 2500),
    order("D2", 9999, [item(2, 10000)]),
    order("D3", 77777, [item(1, 50000, { quantity: 2 }), item(9, 1)])
  ]);
  assert.equal(result.productSales.status, "COMPLETE");
  assert.equal(sum(result.products), result.productSales.amount);
  assert.equal(sum(result.brands), result.productSales.amount);
  assert.equal(result.quantity, 5);
});

test("the same product sold twice in one order is one row; duplicates in the membership do not double it", () => {
  const result = run([order("E", 60000, [item(1, 30000), item(1, 30000)])], { productNos: new Set(["1", "1", "2"]) });
  assert.equal(result.products.length, 1);
  assert.equal(product(result, 1).quantitySold, 2);
  assert.equal(product(result, 1).orderCount, 1);
  assert.equal(result.productSales.amount, 60000);
});

test("a promotion product missing from the product cache is still counted", () => {
  const result = run([order("F", 40000, [item(5, 40000)])], { productNos: new Set(["5"]) });
  assert.equal(result.productSales.amount, 40000);
  assert.equal(product(result, 5).brand_code, "UNASSIGNED");
});

test("unknown amounts are not guessed: missing items or the order cap give PARTIAL with no total", () => {
  let result = run([order("G1", 10000, [item(1, 10000)]), order("G2", 99000, [])]);
  assert.equal(result.productSales.status, "PARTIAL");
  assert.equal(result.productSales.amount, null);
  assert.equal(result.productSales.confirmedSubtotal, 10000);
  assert.deepEqual(result.productSales.unverified, ["ORDER_ITEMS_MISSING"]);
  result = run([order("H", 10000, [item(1, 10000)])], { orderLimitReached: true });
  assert.deepEqual(result.productSales.unverified, ["ORDER_LIMIT_REACHED"]);
  assert.equal(result.productSales.amount, null);
  result = run([]);
  assert.equal(result.productSales.amount, 0, "real zero when every order was read and none had promotion products");
});

test("category tree: MERRY parent with children and a grandchild, nothing from other trees", () => {
  const categories = [
    { category_no: 1, parent_category_no: 0, category_name: "ROOT" },
    { category_no: 471, parent_category_no: 1, category_name: "MERRY SAMPLAS" },
    ...[472, 473, 474, 475, 476].map((no) => ({ category_no: no, parent_category_no: 471, category_name: `C${no}` })),
    { category_no: 490, parent_category_no: 476, category_name: "GRANDCHILD" },
    { category_no: 477, parent_category_no: 467, category_name: "OTHER" },
    { category_no: 425, parent_category_no: 1, category_name: "ONLINE GARAGE" }
  ];
  assert.deepEqual(promotionCategoryTree(categories, 471).map((row) => row.categoryNo), [471, 472, 473, 474, 475, 476, 490]);
  assert.deepEqual(promotionCategoryTree(categories, 425).map((row) => row.categoryNo), [425]);
  assert.equal(promotionCategoryTree(categories, 999), null);
});

test("period: inclusive day bounds, no reversed range, no future end, real calendar dates", () => {
  assert.equal(promotionPeriodError("2026-12-01", "2026-12-01", "2026-12-28"), null, "single day");
  assert.equal(promotionPeriodError("2026-11-15", "2026-12-28", "2026-12-28"), null, "across months up to today");
  assert.match(promotionPeriodError("2026-12-10", "2026-12-09", "2026-12-28"), /on or before/);
  assert.match(promotionPeriodError("2026-12-01", "2026-12-29", "2026-12-28"), /after today/);
  assert.match(promotionPeriodError("2026-02-30", "2026-03-01", "2026-12-28"), /YYYY-MM-DD/);
  assert.match(promotionPeriodError("2026-12-1", "2026-12-28", "2026-12-28"), /YYYY-MM-DD/);
});

test("order basis: saved orders are never COMPLETE; no orders at all is 미집계; a live read with no sales is a real 0", () => {
  const orders = [order("K", 50000, [item(1, 50000)])];
  let result = run(orders, { ordersBasis: "CACHE" });
  assert.equal(result.productSales.status, "PARTIAL");
  assert.equal(result.productSales.amount, null);
  assert.equal(result.productSales.confirmedSubtotal, 50000);
  assert.deepEqual(result.productSales.unverified, ["ORDERS_FROM_CACHE"]);
  result = run(orders, { ordersBasis: "CACHE", orderLimitReached: true });
  assert.deepEqual(result.productSales.unverified, ["ORDERS_FROM_CACHE"], "the 500 cap is a live-read signal only");
  result = run([], { ordersBasis: "NONE" });
  assert.deepEqual(result.productSales, { status: "UNAVAILABLE", amount: null, confirmedSubtotal: null, unverified: ["ORDERS_UNAVAILABLE"], ordersWithoutItems: 0, exchangeOrders: 0 });
  result = run(orders, { membershipAvailable: false });
  assert.equal(result.productSales.status, "UNAVAILABLE");
  assert.equal(result.productSales.confirmedSubtotal, null);
  result = run([order("L", 9000, [item(9, 9000)])], { ordersBasis: "LIVE" });
  assert.deepEqual([result.productSales.status, result.productSales.amount], ["COMPLETE", 0]);
});

test("exchange: an order with a promotion product and an exchange is kept out of item figures and makes the result PARTIAL", () => {
  // Real Cafe24 shape: original item E40 stays next to its replacement (N40), both at 188,000; paid 396,000.
  const exchanged = order("X", 396000, [item(1, 188000, { order_status: "E40" }), item(9, 208000), item(1, 188000)]);
  const result = run([exchanged, order("Y", 70000, [item(2, 70000)])]);
  assert.equal(result.productSales.status, "PARTIAL");
  assert.deepEqual(result.productSales.unverified, ["EXCHANGE_UNVERIFIED"]);
  assert.equal(result.productSales.exchangeOrders, 1);
  assert.equal(result.productSales.confirmedSubtotal, 70000, "only the order without an exchange");
  assert.equal(product(result, 1), undefined, "no double-counted exchange item");
  assert.equal(sum(result.products), 70000);
  assert.equal(sum(result.brands), 70000);
  assert.equal(result.revenue, 466000, "order totals stay exact, so the reference total keeps the exchange order");
  assert.equal(result.orderCount, 2);
  const outside = run([order("Z", 208000, [item(9, 100000, { order_status: "E40" }), item(9, 100000)]), order("Y", 70000, [item(2, 70000)])]);
  assert.equal(outside.productSales.status, "COMPLETE", "an exchange without promotion products does not matter");
  assert.equal(outside.productSales.amount, 70000);
});

// Membership reads: a fake Cafe24 keyed by path + query, so failures can be placed on any page.
function cafe24(routes) {
  const calls = [];
  const fetchJson = async (url) => {
    const key = `${url.pathname.replace(/^\/api\/v2\/admin/, "")}?${url.searchParams.toString()}`;
    calls.push(key);
    // Real Cafe24 (checked in production 2026-12-28): /count with `fields` answers 200 {} and no count.
    if (/\/count$/.test(url.pathname) && url.searchParams.has("fields")) return {};
    const route = routes.find(([pattern]) => pattern.test(key));
    return route ? route[1](key) : { error: Object.assign(new Error(`no route ${key}`), { status: 404 }) };
  };
  return { fetchJson, calls };
}
const cats = [{ category_no: 471, parent_category_no: 1, category_name: "MERRY" }, { category_no: 472, parent_category_no: 471, category_name: "C472" }];
const page = (from, n) => Array.from({ length: n }, (_, i) => ({ product_no: from + i }));
const okRoutes = () => [
  [/^\/categories\?limit/, () => ({ categories: cats })],
  [/^\/categories\/count/, () => ({ count: 2 })],
  [/^\/products\?category=471.*offset=0/, () => ({ products: [] })],
  [/^\/products\/count\?category=471/, () => ({ count: 0 })],
  [/^\/products\?category=472.*offset=0/, () => ({ products: page(1, 100) })],
  [/^\/products\?category=472.*offset=100/, () => ({ products: page(101, 30) })],
  [/^\/products\/count\?category=472/, () => ({ count: 130 })]
];

test("membership: pages and counts agree, child categories included, result cached", async () => {
  clearPromotionMembershipCache();
  const fake = cafe24(okRoutes());
  const first = await fetchCafe24PromotionMembership("471", { fetchJson: fake.fetchJson });
  assert.equal(first.productNos.size, 130);
  assert.deepEqual(first.categories.map((c) => [c.categoryNo, c.productCount]), [[471, 0], [472, 130]]);
  assert.equal(first.cached, false);
  const again = await fetchCafe24PromotionMembership("471", { fetchJson: fake.fetchJson });
  assert.equal(again.cached, true);
  assert.equal(fake.calls.length, first.cafe24Calls, "the second read made no call");
  assert.ok(fake.calls.filter((key) => key.startsWith("/products?")).every((key) => key.includes("fields=product_no")), "list pages ask only for product_no");
  assert.deepEqual(fake.calls.filter((key) => key.includes("/count")), ["/categories/count?", "/products/count?category=471", "/products/count?category=472"], "count calls carry no fields");
});

test("membership: a broken or short read throws and is never cached", async () => {
  // Each failure must be caught by its own check (the expected error), not only by a later one.
  const rateLimited = Object.assign(new Error("rate limited"), { status: 429 });
  const failures = {
    "categories page without its array": [[/^\/categories\?limit/, () => ({ data: cats })], { code: "BAD_PAGE" }],
    "categories error page": [[/^\/categories\?limit/, () => ({ error: rateLimited })], (error) => error === rateLimited],
    "categories count disagrees": [[/^\/categories\/count/, () => ({ count: 3 })], { code: "COUNT_MISMATCH" }],
    "categories count missing": [[/^\/categories\/count/, () => ({})], { code: "COUNT_MISMATCH" }],
    "product page error mid-pagination": [[/^\/products\?category=472.*offset=100/, () => ({ error: rateLimited })], (error) => error === rateLimited],
    "product page malformed": [[/^\/products\?category=472.*offset=100/, () => ({ products: null })], { code: "BAD_PAGE" }],
    "product rows short of count": [[/^\/products\/count\?category=472/, () => ({ count: 131 })], { code: "COUNT_MISMATCH" }]
  };
  for (const [name, [broken, expected]] of Object.entries(failures)) {
    clearPromotionMembershipCache();
    const routes = [broken, ...okRoutes()];
    await assert.rejects(fetchCafe24PromotionMembership("471", { fetchJson: cafe24(routes).fetchJson }), expected, name);
    const after = cafe24(okRoutes());
    const fresh = await fetchCafe24PromotionMembership("471", { fetchJson: after.fetchJson });
    assert.equal(fresh.cached, false, `${name}: nothing was cached`);
    assert.equal(fresh.productNos.size, 130, name);
  }
});

test("membership: an unknown category is an error, not an empty promotion", async () => {
  clearPromotionMembershipCache();
  await assert.rejects(fetchCafe24PromotionMembership("999", { fetchJson: cafe24(okRoutes()).fetchJson }), /not found/);
});

test("order source: only this request's own Cafe24 read counts as live", () => {
  assert.equal(promotionLiveOrderRead({ source: "cafe24_admin_api", orders: [] }), true, "live read with no orders");
  assert.equal(promotionLiveOrderRead({ source: "cafe24_canonical_cache_cached", cacheMode: "past_month_cache_only", orders: [{}] }), false, "past month");
  assert.equal(promotionLiveOrderRead({ source: "cafe24_canonical_cache_cached", cacheMode: "fallback_after_error", cacheWarning: "500", orders: [{}] }), false, "fallback after a Cafe24 error");
  assert.equal(promotionLiveOrderRead({ source: "csv_required", orders: [] }), false);
  assert.equal(promotionLiveOrderRead({ error: "timeout", orders: [] }), false);
  assert.equal(promotionLiveOrderRead({ error: "partial page failure", source: "cafe24_admin_api", orders: [{}] }), false, "an error always wins over the source label");
});

test("a live read with 0 orders is final: saved orders are not read, and the result is COMPLETE 0", async () => {
  let cacheReads = 0;
  const savedOrders = async () => { cacheReads += 1; return { source: "cafe24_canonical_cache", orders: [order("OLD", 50000, [item(1, 50000)])] }; };
  const live = await resolvePromotionOrders({ source: "cafe24_admin_api", orders: [] }, savedOrders);
  assert.equal(cacheReads, 0, "no fallback to saved orders after a good live read");
  assert.deepEqual([live.orders.length, live.ordersSource, live.ordersBasis], [0, "cafe24_admin_api", "LIVE"]);
  const result = run(live.orders, { ordersBasis: live.ordersBasis });
  assert.deepEqual([result.productSales.status, result.productSales.amount, result.revenue], ["COMPLETE", 0, 0]);

  const failed = await resolvePromotionOrders({ error: "Cafe24 500", orders: [] }, savedOrders);
  assert.equal(cacheReads, 1, "after a failed live read the saved orders are read");
  assert.deepEqual([failed.orders.length, failed.ordersSource, failed.ordersBasis], [1, "cafe24_canonical_cache", "CACHE"]);
  assert.equal(run(failed.orders, { ordersBasis: failed.ordersBasis }).productSales.status, "PARTIAL");

  const none = await resolvePromotionOrders({ source: "csv_required", orders: [] }, async () => null);
  assert.equal(none.ordersBasis, "NONE");
  assert.equal(run(none.orders, { ordersBasis: none.ordersBasis }).productSales.status, "UNAVAILABLE");
});

test("no membership or no orders: every figure is null, never a cache-based number or 0", () => {
  const orders = [order("A", 138000, [item(1, 100000), item(9, 50000)], 3000)];
  for (const extra of [{ membershipAvailable: false, productNos: new Set() }, { ordersBasis: "NONE" }]) {
    const result = run(extra.ordersBasis ? [] : orders, extra);
    assert.equal(result.productSales.status, "UNAVAILABLE");
    assert.deepEqual([result.revenue, result.orderCount, result.quantity, result.averageOrderValue, result.brands, result.products], [null, null, null, null, null, null]);
  }
});
