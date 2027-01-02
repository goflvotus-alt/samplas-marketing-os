// STEP 03-D-D: automatic promotion registry collection (member products and home banners).
//
// The server calls tick() every 60 seconds. Off unless WORK_DIR/promotion-registry/scheduler/config.json is
// {"enabled": true}. While off a tick reads that one file and nothing else: no store is opened, nothing is created,
// Cafe24 and the homepage are never called. When on, a missing registry store is reported and never created.
//
// Jobs, at most one per tick:
//  - membership: per registered promotion, ACTIVE every 3 h, UPCOMING / period unconfirmed once a day, ENDED never
//    (observationPolicy), and never once a later promotion on the same root category has started (category reuse). Read through the server's fetchCafe24PromotionMembership (validated pages + /count, 10-minute
//    cache); a failed read becomes an INCOMPLETE observation, which changes no member set (registry rule).
//  - banners: the public PC and mobile home pages once a day; slides are identified with the live GA4 banner rule
//    (<pc|mobile>:<cate_no>:<file>). A page that cannot be read or parsed writes nothing; banners are never deleted.
// Safety: an in-process flag plus an exclusive SQLite lock on scheduler/run.lock (dropped by the OS when the process
// ends). Each job writes a RUNNING row before reading; a RUNNING row found under the lock belongs to a process that died
// and is closed as INTERRUPTED. Failed jobs retry after 30 minutes, at most 3 times in a row, then wait a full interval.
// Cafe24 429s are retried with backoff inside the server's cafe24FetchJson.
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  finishCollectionRun, observationPolicy, openRegistryStore, promotionList, recentCollectionRuns, recordBannerSighting, recordMembershipObservation,
  registryStorePath, startCollectionRun, getPromotion, categoryReusedBy, listPromotions, listRelations
} from "./promotion-registry.mjs";

export const SCHEDULER_TAG = "[PROMOTION_REGISTRY_SCHEDULER]";
export const RETRY_MS = 30 * 60 * 1000;
export const MAX_RETRIES = 3;
export const BANNER_EVERY_MS = 24 * 3_600_000;
export const HOSTS = ["samplas.co.kr", "www.samplas.co.kr", "m.samplas.co.kr"];
export const HOME_PAGES = [
  { device: "pc", url: "https://samplas.co.kr/", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36" },
  { device: "mobile", url: "https://m.samplas.co.kr/", userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" }
];
const CODE = /^[A-Z0-9_]{1,64}$/;
const MAX_HTML = 3 * 1024 * 1024;
const iso = (ms) => new Date(ms).toISOString();
const errorCode = (e) => (CODE.test(String(e?.code)) ? e.code : e?.status === 429 ? "RATE_LIMITED" : "READ_FAILED");

// ---- banners --------------------------------------------------------------------------------------------------------

// Same identification as the live GA4 banner code: image /web/upload/main/banner/<pc|mobile>/<file>, link to a
// samplas https page /category/<name>/<no>/ or /product/list.html?cate_no=<no>. Only the slides of the first
// .main_slide .swiper-wrapper count (static HTML: swiper's loop clones are added later by script).
export function parseHomepageBanners(html, pageUrl) {
  const at = html.indexOf("main_slide");
  const wrap = at < 0 ? -1 : html.indexOf("swiper-wrapper", at);
  if (wrap < 0) return { found: false, banners: [], skipped: 0 };
  const slide = /<div class="swiper-slide(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/div>/g;
  slide.lastIndex = html.indexOf(">", wrap) + 1;
  const banners = [];
  let skipped = 0, end = slide.lastIndex;
  for (let m; (m = slide.exec(html));) {
    if (html.slice(end, m.index).replace(/<!--[\s\S]*?-->/g, "").trim()) break; // left the wrapper
    end = slide.lastIndex;
    const href = /<a\s[^>]*href="([^"]+)"/.exec(m[1])?.[1], src = /<img\s[^>]*src="([^"]+)"/.exec(m[1])?.[1];
    const id = href && src ? bannerIdOf(href, src, pageUrl) : null;
    if (id) banners.push(id); else skipped += 1;
  }
  return { found: true, banners: [...new Set(banners)], skipped };
}

function bannerIdOf(href, src, pageUrl) {
  try {
    const asset = new URL(src.replace(/&amp;/g, "&"), pageUrl), dest = new URL(href.replace(/&amp;/g, "&"), pageUrl);
    const image = /^\/web\/upload\/main\/banner\/(pc|mobile)\/([^/]+)$/i.exec(asset.pathname);
    if (!image || dest.protocol !== "https:" || !HOSTS.includes(dest.hostname)) return null;
    const category = /^\/category\/[^/]+\/(\d+)\/?$/.exec(dest.pathname)?.[1] ?? (dest.pathname === "/product/list.html" ? dest.searchParams.get("cate_no") : "");
    if (!/^\d{1,10}$/.test(category || "") || !/^[A-Za-z0-9_.-]{1,70}$/.test(image[2])) return null;
    return `${image[1].toLowerCase()}:${category}:${image[2]}`;
  } catch { return null; }
}

export async function fetchHomepageHtml({ url, userAgent }, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, { headers: { "User-Agent": userAgent, Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
  const final = new URL(response.url || url);
  if (response.status !== 200) throw Object.assign(new Error("home page status"), { code: "HTTP_STATUS" });
  if (final.protocol !== "https:" || !HOSTS.includes(final.hostname)) throw Object.assign(new Error("home page redirected away"), { code: "REDIRECTED_AWAY" });
  if (!/text\/html/i.test(response.headers.get("content-type") || "")) throw Object.assign(new Error("not html"), { code: "NOT_HTML" });
  const html = await response.text();
  if (html.length > MAX_HTML) throw Object.assign(new Error("home page too large"), { code: "TOO_LARGE" });
  return { html, url: final.href };
}

// Each device is written only from a page read and parsed in full; the run is COMPLETE only when both were.
export async function collectBanners(db, { fetchHtml, nowMs }) {
  const runId = startCollectionRun(db, { kind: "BANNERS", startedAt: iso(nowMs) });
  const devices = [];
  for (const page of HOME_PAGES) {
    try {
      const { html, url } = await fetchHtml(page);
      const parsed = parseHomepageBanners(html, url);
      if (!parsed.found || !parsed.banners.length) { devices.push({ device: page.device, status: "NOT_PARSED", code: "NO_SLIDES" }); continue; }
      for (const bannerId of parsed.banners) recordBannerSighting(db, { bannerId, seenAt: iso(nowMs), source: `home:${page.device}` });
      devices.push({ device: page.device, status: "COMPLETE", banners: parsed.banners.length, skipped: parsed.skipped });
    } catch (e) { devices.push({ device: page.device, status: "FAILED", code: errorCode(e) }); }
  }
  const ok = devices.filter((d) => d.status === "COMPLETE").length;
  const status = ok === HOME_PAGES.length ? "COMPLETE" : ok ? "PARTIAL" : "FAILED";
  finishCollectionRun(db, runId, { finishedAt: iso(Date.now()), status, errorCode: status === "COMPLETE" ? null : devices.find((d) => d.code)?.code ?? null });
  return { kind: "BANNERS", status, devices };
}

// ---- membership -----------------------------------------------------------------------------------------------------

export async function collectMembership(db, promotion, { fetchMembership, nowMs }) {
  const runId = startCollectionRun(db, { kind: "MEMBERSHIP", promotionId: promotion.promotionId, startedAt: iso(nowMs) });
  let read;
  try { read = await fetchMembership(promotion.rootCategoryNo); }
  catch (e) {
    const code = errorCode(e);
    recordMembershipObservation(db, promotion.promotionId, { observedAt: iso(nowMs), complete: false, source: "cafe24_admin_api", errorCode: code });
    finishCollectionRun(db, runId, { finishedAt: iso(Date.now()), status: "FAILED", errorCode: code });
    return { kind: "MEMBERSHIP", promotionId: promotion.promotionId, status: "FAILED", code };
  }
  const calls = read.cached ? 0 : read.cafe24Calls;
  // A 10-minute-cached read already stored under its own read time is not stored twice.
  if (db.prepare("SELECT 1 FROM membership_observations WHERE promotion_id = ? AND observed_at = ?").get(promotion.promotionId, read.fetchedAt)) {
    finishCollectionRun(db, runId, { finishedAt: iso(Date.now()), status: "COMPLETE", cafe24Calls: 0, errorCode: "ALREADY_OBSERVED" });
    return { kind: "MEMBERSHIP", promotionId: promotion.promotionId, status: "COMPLETE", duplicate: true };
  }
  const parent = new Map(read.categories.map((c) => [c.categoryNo, c.parentNo]));
  const depthOf = (no) => { let d = 0; for (let n = no; n !== promotion.rootCategoryNo && parent.has(n) && d < 20; n = parent.get(n)) d += 1; return d; };
  recordMembershipObservation(db, promotion.promotionId, {
    observedAt: read.fetchedAt, complete: true, source: read.cached ? "cafe24_admin_api (10-minute cache)" : "cafe24_admin_api", cafe24Calls: calls,
    categories: read.categories.map((c) => ({ categoryNo: c.categoryNo, parentNo: c.parentNo, name: c.name, depth: depthOf(c.categoryNo) })),
    members: [...read.productNos].map((productNo) => ({ productNo, categoryNo: read.productCategory?.get(productNo) ?? promotion.rootCategoryNo }))
  });
  finishCollectionRun(db, runId, { finishedAt: iso(Date.now()), status: "COMPLETE", cafe24Calls: calls });
  return { kind: "MEMBERSHIP", promotionId: promotion.promotionId, status: "COMPLETE", products: read.productNos.size, cafe24Calls: calls };
}

// ---- scheduling -----------------------------------------------------------------------------------------------------

// Next due time from the job's own run rows: a full interval after a COMPLETE run; 30 minutes after a failed,
// partial or interrupted one, until 3 failures in a row, then a full interval again.
export function nextDueMs(runs, everyMs) {
  if (!runs.length) return 0;
  const last = Date.parse(runs[0].started_at);
  let streak = 0;
  while (streak < runs.length && runs[streak].status !== "COMPLETE") streak += 1;
  return last + (streak === 0 || streak >= MAX_RETRIES ? everyMs : RETRY_MS);
}

export function pickJob(db, nowMs) {
  const all = listPromotions(db), relations = listRelations(db);
  for (const p of promotionList(db, nowMs)) {
    const { everyMs } = observationPolicy(p, nowMs, null);
    if (everyMs === null) continue; // ENDED (also ENDED_TIME_UNCONFIRMED): no scheduled observation
    // STEP 02-B / 02-F-R-4: once a later promotion on the same root category has started and the two are REUSED or
    // not confirmed (UNVERIFIED), the category may show its products; reading it for this promotion could write another
    // promotion's products into this one's history. INDEPENDENT promotions keep being read.
    if (categoryReusedBy(all, p, nowMs, relations)) continue;
    if (nowMs >= nextDueMs(recentCollectionRuns(db, "MEMBERSHIP", p.promotionId, MAX_RETRIES), everyMs)) return { kind: "MEMBERSHIP", promotionId: p.promotionId };
  }
  if (nowMs >= nextDueMs(recentCollectionRuns(db, "BANNERS", null, MAX_RETRIES), BANNER_EVERY_MS)) return { kind: "BANNERS" };
  return null;
}

export function createPromotionRegistryScheduler({ workDir, fetchMembership, fetchHtml = (page) => fetchHomepageHtml(page), now = Date.now, log = (line) => console.warn(line) }) {
  const dir = join(workDir, "promotion-registry", "scheduler");
  const storePath = registryStorePath(workDir);
  let running = false, lastNote = null;
  const note = (code) => { if (code !== lastNote) log(`${SCHEDULER_TAG} ${code}`); lastNote = code; return { skipped: code }; };

  return async function tick() {
    let config;
    try { config = JSON.parse(await readFile(join(dir, "config.json"), "utf8")); }
    catch (e) { return e?.code === "ENOENT" ? { skipped: "off" } : note("CONFIG_INVALID"); }
    if (config?.enabled !== true) return { skipped: "off" };
    if (running) return { skipped: "busy" };
    if (!existsSync(storePath)) return note("STORE_MISSING");
    running = true;
    const lock = new DatabaseSync(join(dir, "run.lock"));
    let db;
    try {
      try { lock.exec("BEGIN IMMEDIATE"); } catch { return { skipped: "locked" }; }
      db = openRegistryStore(storePath);
      const nowMs = now();
      db.prepare("UPDATE collection_runs SET finished_at = ?, status = 'INTERRUPTED', error_code = 'INTERRUPTED' WHERE status = 'RUNNING'").run(iso(nowMs));
      const job = pickJob(db, nowMs);
      if (!job) return { skipped: "nothing_due" };
      const result = job.kind === "BANNERS" ? await collectBanners(db, { fetchHtml, nowMs })
        : await collectMembership(db, getPromotion(db, job.promotionId), { fetchMembership, nowMs });
      lastNote = null;
      log(`${SCHEDULER_TAG} ${result.kind}${result.promotionId ? ` ${result.promotionId}` : ""} ${result.status}${result.code ? ` ${result.code}` : ""}`);
      return result;
    } catch (e) {
      return note(e?.code === "CONFLICT" ? "STORE_SCHEMA_MISMATCH" : "RUN_FAILED");
    } finally {
      db?.close();
      try { lock.exec("ROLLBACK"); } catch { /* not held */ }
      lock.close();
      running = false;
    }
  };
}
