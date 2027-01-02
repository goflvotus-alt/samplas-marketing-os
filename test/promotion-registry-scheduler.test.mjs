import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initRegistryStore, registryStorePath, registerPromotion, membershipHistory, promotionDetail, openRegistryStoreReadOnly } from "../scripts/promotion-registry.mjs";
import { createPromotionRegistryScheduler, parseHomepageBanners, fetchHomepageHtml, nextDueMs, RETRY_MS } from "../scripts/promotion-registry-scheduler.mjs";
import { fetchCafe24PromotionMembership, clearPromotionMembershipCache } from "../server.mjs";

const H = 3_600_000;
const who = { actor: "test", now: () => Date.parse("2026-12-20T00:00:00Z") };
const slide = (href, src) => `<div class="swiper-slide"><a href="${href}"><img data-u="image" src="${src}" alt=""></a></div>`;
const home = (device, extra = "") => `<html><div class="main_slide aaaaa"> <div class="swiper-container"> <!-- Slides --> <div class="swiper-wrapper"> <!-- Slides -->
  ${slide("/category/MERRY%20SAMPLAS/471/", `/web/upload/main/banner/${device}/MS1216.png`)}
  ${slide("/category/ONLINE%20GARAGE/425/", `/web/upload/main/banner/${device}/GA1214.jpg`)}
  ${slide("/product/list.html?cate_no=472", `/web/upload/main/banner/${device}/D472.jpg`)}
  ${slide("https://evil.example/category/X/471/", `/web/upload/main/banner/${device}/EV.jpg`)}
  ${slide("/category/NEW/63/", "/web/upload/other/63.jpg")}${extra}
  </div><div class="swiper-pagination"></div></div></div>
  <div class="other"><div class="swiper-wrapper">${slide("/category/X/999/", `/web/upload/main/banner/${device}/LATER.jpg`)}</div></div></html>`;
const htmlOk = async ({ device, url }) => ({ html: home(device), url });

function setup({ enabled = true, store = true } = {}) {
  const workDir = mkdtempSync(join(tmpdir(), "promo-registry-sched-"));
  if (enabled !== null) { mkdirSync(join(workDir, "promotion-registry", "scheduler"), { recursive: true }); writeFileSync(join(workDir, "promotion-registry", "scheduler", "config.json"), JSON.stringify({ enabled })); }
  let db = null;
  if (store) {
    db = initRegistryStore(registryStorePath(workDir));
    registerPromotion(db, { promotionId: "merry-samplas", name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", periodSource: "test" }, who);
    registerPromotion(db, { promotionId: "online-garage-sale", name: "ONLINE GARAGE SALE", rootCategoryNo: 425 }, who);
    registerPromotion(db, { promotionId: "old-sale", name: "OLD", rootCategoryNo: 300, startDate: "2026-11-01", endDate: "2026-11-30", periodSource: "test" }, who);
  }
  return { workDir, db };
}
// Membership source shaped like fetchCafe24PromotionMembership's result.
function membershipSource(sets = { 471: ["1", "2"], 425: ["7"] }) {
  const calls = [];
  const fetchMembership = async (rootNo) => {
    calls.push(rootNo);
    const s = typeof sets === "function" ? sets(rootNo, calls.length) : sets[rootNo];
    if (s instanceof Error) throw s;
    return { categories: [{ categoryNo: rootNo, parentNo: 1, name: `C${rootNo}` }, ...(rootNo === 471 ? [{ categoryNo: 472, parentNo: 471, name: "C472" }] : [])], productNos: new Set(s), productCategory: new Map(s.map((no) => [no, rootNo])),
      cafe24Calls: 5, fetchedAt: new Date(clock.t).toISOString(), cached: false };
  };
  return { fetchMembership, calls };
}
const clock = { t: Date.parse("2026-12-28T00:00:00Z") };
const sched = (workDir, extra = {}) => createPromotionRegistryScheduler({ workDir, fetchHtml: htmlOk, now: () => clock.t, log: () => {}, ...extra });

test("off: without config.json (or enabled not true) a tick touches nothing; an enabled tick never creates a missing store", async () => {
  for (const enabled of [null, false, "true", 1]) {
    const { workDir } = setup({ enabled, store: false });
    const src = membershipSource();
    const before = readdirSync(workDir, { recursive: true }).sort();
    assert.deepEqual(await sched(workDir, src)(), { skipped: "off" });
    assert.deepEqual(readdirSync(workDir, { recursive: true }).sort(), before, "no file or folder created");
    assert.equal(src.calls.length, 0);
  }
  const { workDir } = setup({ enabled: true, store: false });
  const src = membershipSource();
  let fetched = 0;
  assert.deepEqual(await sched(workDir, { ...src, fetchHtml: async () => { fetched += 1; } })(), { skipped: "STORE_MISSING" });
  assert.equal(existsSync(registryStorePath(workDir)), false);
  assert.deepEqual([src.calls.length, fetched], [0, 0]);
  writeFileSync(join(workDir, "promotion-registry", "scheduler", "config.json"), "{not json");
  assert.deepEqual(await sched(workDir, src)(), { skipped: "CONFIG_INVALID" });
});

test("policy: ACTIVE every 3 h, unconfirmed period daily, ENDED never, banners daily, one job per tick", async () => {
  clock.t = Date.parse("2026-12-28T00:00:00Z");
  const { workDir } = setup();
  const src = membershipSource();
  const tick = sched(workDir, src);
  const kinds = [];
  for (let i = 0; i < 4; i += 1) { const r = await tick(); kinds.push(r.skipped ?? `${r.kind}:${r.promotionId ?? ""}:${r.status}`); }
  assert.deepEqual(kinds, ["MEMBERSHIP:merry-samplas:COMPLETE", "MEMBERSHIP:online-garage-sale:COMPLETE", "BANNERS::COMPLETE", "nothing_due"]);
  assert.deepEqual(src.calls, [471, 425], "the ENDED promotion is never read");
  clock.t += 3 * H - 1;
  assert.deepEqual(await tick(), { skipped: "nothing_due" });
  clock.t += 1;
  assert.equal((await tick()).promotionId, "merry-samplas");
  assert.deepEqual(await tick(), { skipped: "nothing_due" });
  clock.t = Date.parse("2026-12-29T00:00:00Z");
  const next = [(await tick()).promotionId, (await tick()).promotionId, (await tick()).kind];
  assert.deepEqual(next, ["merry-samplas", "online-garage-sale", "BANNERS"]);
  const db = openRegistryStoreReadOnly(registryStorePath(workDir));
  const d = promotionDetail(db, "merry-samplas", clock.t);
  assert.deepEqual(d.banners.map((b) => b.bannerId), ["mobile:471:MS1216.png", "mobile:472:D472.jpg", "pc:471:MS1216.png", "pc:472:D472.jpg"], "child category 472 links to MERRY via the tree");
  assert.equal(d.states.collection, "COMPLETE");
  db.close();
});

test("failure: an incomplete read keeps the last member set, retries after 30 min up to 3 times, then waits a full interval", async () => {
  clock.t = Date.parse("2026-12-28T00:00:00Z");
  const { workDir } = setup();
  let fail = false;
  const src = membershipSource((rootNo) => (fail && rootNo === 471 ? Object.assign(new Error("short"), { code: "COUNT_MISMATCH" }) : { 471: ["1", "2", "3"], 425: ["7"] }[rootNo]));
  const tick = sched(workDir, src);
  await tick(); await tick(); await tick(); // merry, garage, banners
  fail = true;
  const at = [];
  for (const step of [3 * H, RETRY_MS, RETRY_MS]) { clock.t += step; const r = await tick(); at.push(`${r.status}:${r.code}`); clock.t += 1; assert.deepEqual(await tick(), { skipped: "nothing_due" }); clock.t -= 1; }
  assert.deepEqual(at, ["FAILED:COUNT_MISMATCH", "FAILED:COUNT_MISMATCH", "FAILED:COUNT_MISMATCH"]);
  clock.t += RETRY_MS;
  assert.deepEqual(await tick(), { skipped: "nothing_due" }, "3 failures in a row: back to the full 3-hour interval");
  clock.t += 3 * H - RETRY_MS;
  assert.equal((await tick()).status, "FAILED");
  const db = openRegistryStoreReadOnly(registryStorePath(workDir));
  const h = membershipHistory(db, "merry-samplas");
  assert.deepEqual([h.currentProductCount, h.changes.length, h.lastObservation.completeness, h.lastObservation.errorCode], [3, 0, "INCOMPLETE", "COUNT_MISMATCH"]);
  assert.equal(promotionDetail(db, "merry-samplas", clock.t).states.collection, "INCOMPLETE");
  db.close();
  assert.equal(nextDueMs([], 1), 0);
});

test("restart and concurrency: a RUNNING row left by a dead process is closed as INTERRUPTED; a second tick or process waits", async () => {
  clock.t = Date.parse("2026-12-28T00:00:00Z");
  const { workDir, db } = setup();
  db.prepare("INSERT INTO collection_runs (kind, promotion_id, started_at, status) VALUES ('MEMBERSHIP', 'merry-samplas', ?, 'RUNNING')").run(new Date(clock.t - 10 * 60_000).toISOString());
  let release;
  const gate = new Promise((r) => { release = r; });
  const src = membershipSource();
  const slow = { fetchMembership: async (no) => { await gate; return src.fetchMembership(no); } };
  const a = sched(workDir, slow), b = sched(workDir, slow);
  const first = a();
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(await a(), { skipped: "busy" });
  assert.deepEqual(await b(), { skipped: "locked" }, "another process holds scheduler/run.lock");
  release();
  const r = await first;
  assert.equal(r.promotionId, "online-garage-sale", "merry's interrupted run counts as a failed attempt (retry in 30 min)");
  const rows = db.prepare("SELECT status, error_code FROM collection_runs WHERE promotion_id = 'merry-samplas' ORDER BY rowid").all().map((x) => `${x.status}:${x.error_code}`);
  assert.deepEqual(rows, ["INTERRUPTED:INTERRUPTED"]);
  clock.t += RETRY_MS;
  assert.equal((await a()).promotionId, "merry-samplas");
});

test("banners: GA4 rule, only the main slider, a page that fails or does not parse writes nothing for that device", async () => {
  const parsed = parseHomepageBanners(home("pc"), "https://samplas.co.kr/");
  assert.deepEqual(parsed, { found: true, banners: ["pc:471:MS1216.png", "pc:425:GA1214.jpg", "pc:472:D472.jpg"], skipped: 2 });
  assert.deepEqual(parseHomepageBanners("<html>maintenance</html>", "https://samplas.co.kr/"), { found: false, banners: [], skipped: 0 });

  clock.t = Date.parse("2026-12-28T00:00:00Z");
  const { workDir, db } = setup();
  db.exec("DELETE FROM promotions WHERE promotion_id <> 'old-sale'"); // only banners due
  const partial = await sched(workDir, { ...membershipSource(), fetchHtml: async (p) => (p.device === "pc" ? { html: home("pc"), url: p.url } : { html: "<html>down</html>", url: p.url }) })();
  assert.deepEqual([partial.status, partial.devices.map((d) => d.status)], ["PARTIAL", ["COMPLETE", "NOT_PARSED"]]);
  assert.deepEqual(db.prepare("SELECT banner_id FROM banners ORDER BY banner_id").all().map((r) => r.banner_id), ["pc:425:GA1214.jpg", "pc:471:MS1216.png", "pc:472:D472.jpg"]);
  clock.t += RETRY_MS;
  const failed = await sched(workDir, { ...membershipSource(), fetchHtml: async () => { throw Object.assign(new Error("x"), { code: "HTTP_STATUS" }); } })();
  assert.equal(failed.status, "FAILED");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM banners").get().n, 3, "kept, never deleted");
  assert.equal(db.prepare("SELECT last_seen_at FROM banners WHERE banner_id = 'pc:471:MS1216.png'").get().last_seen_at, "2026-12-28T00:00:00.000Z");

  const res = (status, url, type = "text/html; charset=utf-8") => async () => ({ status, url, headers: new Headers({ "content-type": type }), text: async () => "<html></html>" });
  const page = { url: "https://samplas.co.kr/", userAgent: "t" };
  await assert.rejects(fetchHomepageHtml(page, { fetchImpl: res(503, page.url) }), { code: "HTTP_STATUS" });
  await assert.rejects(fetchHomepageHtml(page, { fetchImpl: res(200, "https://login.example/") }), { code: "REDIRECTED_AWAY" });
  await assert.rejects(fetchHomepageHtml(page, { fetchImpl: res(200, page.url, "application/json") }), { code: "NOT_HTML" });
  assert.equal((await fetchHomepageHtml(page, { fetchImpl: res(200, "https://m.samplas.co.kr/") })).url, "https://m.samplas.co.kr/");
});

test("membership through the server's own validated Cafe24 reader: child categories, per-product category, short read refused", async () => {
  clearPromotionMembershipCache();
  clock.t = Date.parse("2026-12-28T00:00:00Z");
  const cats = [{ category_no: 471, parent_category_no: 1, category_name: "MERRY" }, { category_no: 472, parent_category_no: 471, category_name: "C472" }, { category_no: 425, parent_category_no: 1, category_name: "GARAGE" }];
  let short = false;
  const fetchJson = async (url) => {
    const key = `${url.pathname.replace(/^\/api\/v2\/admin/, "")}?${url.searchParams.toString()}`;
    if (/\/count$/.test(url.pathname) && url.searchParams.has("fields")) return {};
    if (/^\/categories\?/.test(key)) return { categories: cats };
    if (/^\/categories\/count/.test(key)) return { count: 3 };
    const cat = url.searchParams.get("category");
    const rows = { 471: [{ product_no: 1 }], 472: [{ product_no: 1 }, { product_no: 2 }], 425: [{ product_no: 7 }] }[cat];
    if (/\/count$/.test(url.pathname)) return { count: short && cat === "472" ? 3 : rows.length };
    return { products: rows };
  };
  const fetchMembership = (no) => fetchCafe24PromotionMembership(no, { fetchJson, now: () => clock.t });
  const { workDir, db } = setup();
  const tick = sched(workDir, { fetchMembership });
  const r = await tick();
  assert.deepEqual([r.promotionId, r.status, r.products], ["merry-samplas", "COMPLETE", 2]);
  assert.deepEqual(db.prepare("SELECT category_no, parent_no, depth FROM promotion_categories WHERE promotion_id = 'merry-samplas' ORDER BY category_no").all().map((c) => [c.category_no, c.parent_no, c.depth]), [[471, 1, 0], [472, 471, 1]]);
  const set = JSON.parse(db.prepare("SELECT members FROM membership_sets").get().members);
  assert.deepEqual(set, [["1", 471], ["2", 472]], "a product in root and child keeps the first category read");
  clearPromotionMembershipCache();
  short = true;
  clock.t += 3 * H;
  const again = await tick(); // garage and banners are daily: not due yet
  assert.deepEqual([again.promotionId, again.status, again.code], ["merry-samplas", "FAILED", "COUNT_MISMATCH"]);
  assert.equal(membershipHistory(db, "merry-samplas").currentProductCount, 2);
});
