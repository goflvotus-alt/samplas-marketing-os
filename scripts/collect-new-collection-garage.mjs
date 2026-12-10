// Online garage (cate_no 425) product numbers from the public storefront, read-only.
// A fixed sort_method keeps paging stable (the default order shifted rows between pages on 2026-12-08).
// The page's own "등록 제품" total must match the unique rows, or the snapshot is PARTIAL downstream.
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export async function collectGarage({ fetchPage, wait = ms => new Promise(r => setTimeout(r, ms)), delayMs = 6000, maxPages = 60 }) {
  const rows = [], pages = [];
  let total = null;
  for (let page = 1; page <= maxPages; page++) {
    const html = await fetchPage(page);
    const stated = Number(/prdCount">[^<]*<strong>(\d+)/.exec(html)?.[1]);
    if (!Number.isSafeInteger(stated) || (total !== null && stated !== total)) throw new Error("Garage total missing or changed during collection");
    total = stated;
    const ids = [...new Set([...html.matchAll(/anchorBoxId_(\d+)/g)].map(m => m[1]))];
    pages.push(ids.length);
    for (const productNo of ids) rows.push({ productNo, page });
    if (!ids.length) break;
    await wait(delayMs);
  }
  return { at: new Date().toISOString(), total, pages, rows };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [output] = process.argv.slice(2);
  if (!output) throw new Error("Usage: node scripts/collect-new-collection-garage.mjs OUTPUT_JSON");
  const garage = await collectGarage({ async fetchPage(page) {
    const response = await fetch(`https://samplas.co.kr/product/list.html?cate_no=425&sort_method=5&page=${page}`,
      { headers: { "user-agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(30000) });
    if (response.status !== 200) throw new Error(`Garage page ${page}: HTTP ${response.status}`);
    return response.text();
  } });
  await writeFile(output, JSON.stringify(garage), { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ at: garage.at, total: garage.total, rows: garage.rows.length,
    unique: new Set(garage.rows.map(r => r.productNo)).size, pages: garage.pages.join(",") }));
}
