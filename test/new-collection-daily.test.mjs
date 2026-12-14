import assert from "node:assert/strict";
import test from "node:test";
import { collectRawSources } from "../scripts/run-new-collection-daily.mjs";

const now = new Date("2026-12-14T03:00:00Z"); // 12:00 KST
const html = ids => `<p class="prdCount">등록 제품 : <strong>2</strong></p>` + ids.map(id => `<li id="anchorBoxId_${id}">`).join("");
function fakes({ ecountAt = "2026-12-13T20:00:00Z", itemsTotal = 1, catalogPages = [Array.from({ length: 100 }, (_, i) => ({ product_no: i + 1 })), [{ product_no: 101 }]] } = {}) {
  const calls = [];
  const get = async path => {
    calls.push(path);
    if (path === "/api/pending-brands") return { provenance: { ecountProductsAt: ecountAt } };
    if (path === "/api/inventory/overview") return { itemsTotal, items: [{ prodCd: "AAA263TS001", rawProductName: "x", stockQuantity: 2 }] };
    if (path.startsWith("/api/cafe24/products/full-catalog")) return { products: catalogPages.shift() ?? [] };
    if (path === "/api/brand-master") return { ok: true, brands: [] };
    if (path === "/api/intelligence/commercial-policy") return { ok: true, policies: [] };
    throw new Error("unexpected " + path);
  };
  const pages = [html(["11", "12"]), html([])];
  return { calls, get, fetchPage: async () => pages.shift(), wait: async () => {}, now };
}

test("daily sources: complete catalog paging, today's ECOUNT master, garage total", async () => {
  const f = fakes();
  const raw = await collectRawSources(f);
  assert.equal(raw.cafe24.products.length, 101);
  assert.equal(raw.cafe24.stoppedReason, "end_of_catalog");
  assert.ok(f.calls.includes("/api/cafe24/products/full-catalog?limit=100&since_product_no=100"));
  assert.equal(raw.ecount.total, 1);
  assert.deepEqual(raw.garage.rows.map(r => r.productNo), ["11", "12"]);
  assert.ok(f.calls.every(p => !/refresh|review|POST/i.test(p)), "reads only");
});

test("daily sources stop before any other read when the ECOUNT master is not from today (KST)", async () => {
  const f = fakes({ ecountAt: "2026-12-13T14:59:00Z" }); // 23:59 KST the day before
  await assert.rejects(collectRawSources(f), /ECOUNT_STALE/);
  assert.deepEqual(f.calls, ["/api/pending-brands"]);
});

test("daily sources refuse a paged (incomplete) ECOUNT inventory", async () => {
  await assert.rejects(collectRawSources(fakes({ itemsTotal: 2 })), /ECOUNT inventory incomplete/);
});

test("daily sources refuse a missing or truncated continuation page", async () => {
  for (const response of [{}, { hasMore: true, products: [] }]) {
    const f = fakes();
    const get = path => path.endsWith("since_product_no=100") ? response : f.get(path);
    await assert.rejects(collectRawSources({ ...f, get }), /Cafe24 catalog incomplete/);
  }
});
