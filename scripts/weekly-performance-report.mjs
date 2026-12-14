// Weekly performance PDF data: the Monday-Sunday week as of the Sunday 18:00 KST run, built ONLY from the existing
// weekly report fetchers and models (buildWeeklyMetaReportModel, buildWeeklyReportModel,
// buildWeeklyInstagramReportModel, buildRevenueEvidence). No metric is recomputed here; this file only fetches the two
// periods, runs the existing models and records, per platform, whether the source data was complete.
import { fetchAllMetaLevels, buildWeeklyMetaReportModel } from "./meta-ads-weekly-report.mjs";
import { buildWeeklyReportModel, previousWeekRange } from "./naver-ads-weekly-report.mjs";
import { buildWeeklyInstagramReportModel } from "./instagram-weekly-report.mjs";
import { buildRevenueEvidence } from "./meta-weekly-revenue.mjs";

// Same completeness test the existing generators apply with requireCompleteData.
export function sourceComplete(data, since, until, ok) {
  return Boolean(ok(data)) && data.partial !== true && data.coverage?.completeness !== "PARTIAL" &&
    (!data.since || data.since === since) && (!data.until || data.until === until);
}
const rowsOk = (d) => Boolean(d) && d.ok !== false && Array.isArray(d.rows);
const naverOk = (d) => d?.ok === true && Array.isArray(d.campaigns);
const instagramOk = (d) => d?.ok === true && Array.isArray(d.posts);
const why = (e) => String(e?.message ?? e).slice(0, 160);

async function platform(name, run) {
  try { return await run(); } catch (e) { return { name, status: "FAILED", reasons: [`조회 실패: ${why(e)}`], model: null }; }
}

async function meta(f, p) {
  const [current, previous] = await Promise.all([fetchAllMetaLevels(p.since, p.until, f.fetchByLevel), fetchAllMetaLevels(p.previousSince, p.previousUntil, f.fetchByLevel)]);
  const levels = ["campaign", "adset", "ad"];
  const reasons = [];
  for (const [label, data, s, u] of [["이번 주", current, p.since, p.until], ["전주", previous, p.previousSince, p.previousUntil]])
    for (const l of levels) if (!sourceComplete(data[l], s, u, rowsOk)) reasons.push(`${label} ${l} 데이터 불완전`);
  const orders = async (s, u) => { try { return await f.fetchActualOrders?.(s, u, { includeAnalyticsOrders: true }); } catch { return { ok: false }; } };
  const analytics = async (s, u) => { try { return await f.fetchActualAnalytics?.(s, u); } catch { return { ok: false }; } };
  const [actualOrders, actualAnalytics, previousOrders, previousAnalytics] = await Promise.all([orders(p.since, p.until), analytics(p.since, p.until), orders(p.previousSince, p.previousUntil), analytics(p.previousSince, p.previousUntil)]);
  const model = buildWeeklyMetaReportModel({ current, previous, since: p.since, until: p.until, previousSince: p.previousSince, previousUntil: p.previousUntil, actualOrders, actualAnalytics });
  model.revenueEvidence = {
    current: buildRevenueEvidence({ since: p.since, until: p.until, paymentOrders: actualOrders?.paymentOrders, analytics: actualAnalytics, metaAds: current.ad?.rows || [] }),
    previous: buildRevenueEvidence({ since: p.previousSince, until: p.previousUntil, paymentOrders: previousOrders?.paymentOrders, analytics: previousAnalytics, metaAds: previous.ad?.rows || [] })
  };
  if (model.revenueEvidence.current.onlineRevenue === null) reasons.push("Cafe24 결제일 매출 미확인");
  return { name: "meta", status: !model.summary ? "FAILED" : reasons.length ? "PARTIAL" : "OK", reasons, model };
}

async function naver(f, p) {
  const [current, previous] = await Promise.all([f.naver(p.since, p.until), f.naver(p.previousSince, p.previousUntil)]);
  const reasons = [["이번 주", current, p.since, p.until], ["전주", previous, p.previousSince, p.previousUntil]]
    .filter(([, d, s, u]) => !sourceComplete(d, s, u, naverOk)).map(([label]) => `${label} 데이터 불완전`);
  const model = buildWeeklyReportModel({ current, previous, since: p.since, until: p.until, previousSince: p.previousSince, previousUntil: p.previousUntil });
  return { name: "naver", status: !model.ok ? "FAILED" : reasons.length ? "PARTIAL" : "OK", reasons, model };
}

async function instagram(f, p) {
  const [current, previous] = await Promise.all([f.instagram(p.since, p.until), f.instagram(p.previousSince, p.previousUntil)]);
  const reasons = [["이번 주", current, p.since, p.until], ["전주", previous, p.previousSince, p.previousUntil]]
    .filter(([, d, s, u]) => !sourceComplete(d, s, u, instagramOk)).map(([label]) => `${label} 데이터 불완전`);
  const model = buildWeeklyInstagramReportModel({ current, previous, since: p.since, until: p.until, previousSince: p.previousSince, previousUntil: p.previousUntil });
  return { name: "instagram", status: !model.ok ? "FAILED" : reasons.length ? "PARTIAL" : "OK", reasons, model };
}

// range = { since: Monday, until: Sunday } (KST). Platforms are independent: one failing never hides the others.
export async function collectPerformance({ range, fetchers, now = new Date() }) {
  const prev = previousWeekRange(range);
  const p = { since: range.since, until: range.until, previousSince: prev.since, previousUntil: prev.until };
  const [m, n, i] = await Promise.all([
    platform("meta", () => meta(fetchers.meta, p)), platform("naver", () => naver(fetchers, p)), platform("instagram", () => instagram(fetchers, p))
  ]);
  return { ...p, queriedAt: now.toISOString(), meta: m, naver: n, instagram: i,
    complete: [m, n, i].every(x => x.status === "OK") };
}
