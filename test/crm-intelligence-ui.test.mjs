// CRM INTELLIGENCE STEP 02-A: stored CRM campaign view (STEP 03-B: plus the live REFRESH moved from Promotion Analytics). The view code is taken from the page script and run with a
// stub fetch and a minimal DOM (same harness as promotion-analytics-ui). Synthetic data in the API response shapes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const js = fs.readFileSync(new URL("../outputs/samplas-marketing-os.js", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../outputs/samplas-marketing-os.html", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../outputs/samplas-marketing-os.css", import.meta.url), "utf8");

const START = "// ---- PROMOTION ANALYTICS (STEP 5-C)";
const CI = "// ---- CRM INTELLIGENCE (STEP 02-A)";
const END = "// STEP65-3/STEP65-4: Promotion Intelligence.";
const block = js.slice(js.indexOf(START), js.indexOf(END));
const ciBlock = js.slice(js.indexOf(CI), js.indexOf(END));
const escSource = js.slice(js.indexOf("function esc(value)"), js.indexOf("}", js.indexOf("function esc(value)")) + 1);

function node(id) {
  return { id, innerHTML: "", textContent: "", hidden: false, disabled: false, className: "", value: "", dataset: {}, attrs: {},
    parentElement: { hidden: true }, listeners: {}, classList: { toggle() {} }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { this.listeners[t] = f; } };
}

function load(respond) {
  const nodes = Object.fromEntries(["ciCampaignSelect", "ciDaySelect", "ciCampaignName", "ciStatusBanner", "ciBody"].map((id) => [`#${id}`, node(id)]));
  const calls = [];
  const fetchWithOperatorSession = (url, init) => { calls.push(url); return respond(url, init); };
  const $ = (s) => nodes[s] || null;
  const $$ = () => [];
  const api = new Function("fetchWithOperatorSession", "$", "$$", `${escSource}\n${block}\nreturn { ciState, ciRender, ciSelectCampaign, renderCrmIntelligenceView, ciLatestValid, ciRefreshObservation };`)(fetchWithOperatorSession, $, $$);
  return { ...api, nodes, calls, body: () => nodes["#ciBody"].innerHTML, banner: () => nodes["#ciStatusBanner"] };
}

const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
const later = () => { let release; const p = new Promise((r) => { release = r; }); return { p, release }; };

const campaigns = [
  { campaignId: "garage-receipt-final", campaignName: "GARAGE RECEIPT", campaignType: "CRM_CONVERSION", campaignStatus: "ACTIVE", campaignStartAt: "2026-12-11T06:25:23.000Z", campaignEndAt: "2027-03-11T06:25:23.000Z" },
  { campaignId: "other-promo", campaignName: "PROMO", campaignType: "PRODUCT_PROMOTION", campaignStatus: "ACTIVE", campaignStartAt: "2026-12-01T00:00:00.000Z", campaignEndAt: null },
  { campaignId: "welcome-signup", campaignName: "WELCOME signup coupon", campaignType: "SIGNUP", campaignStatus: "ACTIVE", campaignStartAt: "2026-12-18T15:00:00.000Z", campaignEndAt: null }
];
const garageDetail = { campaign: campaigns[0], coupons: [], audienceSummary: { audienceStatus: "IMPORTED", uniqueCustomerCount: 10, testIssueCount: 1 },
  baseline: { status: "STORED", completeness: "COMPLETE", unverified: [], revision: 1, collectedAt: "2026-12-11T06:30:00.000Z",
    payload: { period: { since: "2026-09-12", until: "2026-12-10" } }, initialMemberStatus: { BUYER: 4, NON_BUYER: 6, UNVERIFIED: 0 } }, reportingPoints: [] };
const crmPayload = (over = {}) => ({ eligibleCustomerCount: 10, purchasingCustomerCount: 0, purchaseConversionRate: 0, campaignAudiencePaidAmount: 0,
  firstCampaignPurchaseCustomerCount: 0, repeatPurchaseRate: null, couponOnlyCustomerCount: 0, nonCouponOnlyCustomerCount: 0, mixedCustomerCount: 0,
  noPurchaseCustomerCount: 10, attributionUnverifiedCustomerCount: 0, attributionStatus: "COMPLETE", financialStatus: "COMPLETE", ...over });
const snap = (point, calcVersion, completeness, payload, revision = 1) => ({ point, calcVersion, revision, asOf: `2026-12-${point === "D+7" ? "18" : "25"}T06:25:23.000Z`,
  collectedAt: `2026-12-${point === "D+7" ? "18" : "25"}T06:25:40.000Z`, source: "s", readCompleteness: "COMPLETE", completeness, unverified: [], payload });
const garageHistory = (snapshots) => ({ campaignId: "garage-receipt-final", snapshots: [snap("BASELINE", "baseline-v1", "COMPLETE", {}), ...snapshots],
  reportingPoints: [{ point: "D+7", asOf: "2026-12-18T06:25:23.000Z", reached: true, stored: snapshots.some((s) => s.point === "D+7") },
    { point: "D+30", asOf: "2027-01-10T06:25:23.000Z", reached: false, stored: false }] });
const d7 = [snap("D+7", "coupon-usage-v1", "COMPLETE", { issuedCouponCount: 10, usedCouponCount: 0, couponUsageRate: 0 }), snap("D+7", "crm-conversion-v1", "COMPLETE", crmPayload())];

const daily = (day, over = {}) => ({ reportDay: day, isToday: false, reportable: true,
  scheduler: { status: "SUCCEEDED", config: "ENABLED", endedAt: `${day}T02:00:57.953Z`, collectionAsOf: `${day}T02:00:52.144Z`, reasons: [] },
  snapshot: { point: `DAILY:${day}`, revision: 1, origin: "SCHEDULED", asOf: `${day}T02:00:52.144Z`, collectedAt: `${day}T02:00:57.000Z`, readCompleteness: "COMPLETE", completeness: "COMPLETE", unverified: [] },
  latestCollection: { day, revision: 1, asOf: `${day}T02:00:52.144Z`, completeness: "COMPLETE" },
  issues: { status: "COLLECTED", totalIssues: 15, testIssues: 1, customerIssues: 14, newIssues: 2, newTestIssues: 0, newCustomerIssues: 2 },
  performance: { status: "COLLECTED", testMembersExcluded: true, customerCohortMembers: 14, signupUnverifiedMembers: 0, couponUsers: 3, couponUsageUndecided: 0,
    couponUsageRate: 3 / 14, couponUsageDenominator: 14, firstPurchaseRateToDate: { firstPurchaseMembers: 5, members: 14, undecidedMembers: 0, rate: 5 / 14, status: "COMPLETE" },
    couponOrderPaid: { orders: 3, shippingIncluded: true, paidAmountConfirmedSubtotal: 972300, amountUnverifiedOrders: 0, attributionUnverifiedOrders: 0, usesWithoutAttributedOrder: 0, status: "COMPLETE" },
    allSignups: { value: null, status: "NOT_COLLECTED" },
    conversion: { "D+7": { maturedMembers: 10, convertedMembers: 2, undecidedMembers: 0, conversionRate: 0.2, status: "DECIDED" },
      "D+30": { maturedMembers: 0, convertedMembers: 0, undecidedMembers: 0, conversionRate: null, status: "NO_MATURED_MEMBERS" } },
    financial: { discountConfirmedSubtotal: 97230, discountUnconfirmedUses: 0, discountBurdenAfterClaims: null, couponOrderNetSales: null, financialStatus: "UNVERIFIED" }, ...over } });
const v2Financial = (status, burden, net) => ({ discountConfirmedSubtotal: 97230, discountUnconfirmedUses: 0, discountBurdenAfterClaims: burden, couponOrderNetSales: net,
  financialStatus: status, calcVersion: "welcome-cohort-v2", liveVerification: "UNVERIFIED",
  coupon: { status, discountBurdenConfirmedSubtotal: 80000, discountBurdenUnconfirmedOrders: status === "COMPLETE" ? 0 : 1, paidAfterClaimsConfirmedSubtotal: 700000, paidAfterClaimsUnconfirmedOrders: status === "COMPLETE" ? 0 : 1 } });
const liveObservation = (over = {}, meta = {}) => ({ ok: true,
  data: { campaignId: "garage-receipt-final", coupons: [{ couponNo: "6086973523300001311", completeness: "COMPLETE", unverified: [], performance: { issuedCouponCount: 10, uniqueCustomerCount: 10, usedCouponCount: 3, couponUsageRate: 0.3 } }],
    crm: { completeness: "COMPLETE", performance: { ...crmPayload({ purchasingCustomerCount: 4, purchaseConversionRate: 0.4, campaignAudiencePaidAmount: 880000 }), byBaseline: {}, repeatWithinDays: {},
      purchaseStatus: "COMPLETE", orderHistoryStatus: "COMPLETE", repeatStatus: "COMPLETE", ...over } },
    load: { upstreamCalls: 12, maxUpstreamCalls: 300, elapsedMs: 900, maxDurationMs: 90000, timeExceeded: false, budgetReached: false } },
  meta: { completeness: "COMPLETE", collectedAt: "2026-12-28T05:00:00.000Z", collectionMode: "INDEPENDENT_LEDGER_READS_SAME_ASOF", ledgerAgreement: "SAME", baselineStatus: "STORED", unverified: [], ...meta } });
const welcomeHistory = (rows) => ({ campaignId: "welcome-signup", snapshots: rows.map(([day, v, rev = 1]) => ({ point: `DAILY:${day}`, calcVersion: v, revision: rev,
  asOf: `${day}T02:00:52.144Z`, collectedAt: `${day}T02:00:57.000Z`, completeness: "COMPLETE", payload: {} })), reportingPoints: [{ point: "D+7", reached: true, stored: false }] });

function server({ garage = garageHistory(d7), welcome = welcomeHistory([["2026-12-24", "welcome-cohort-v1"], ["2026-12-25", "welcome-cohort-v1", 2]]), days = {}, extra = {} } = {}) {
  return (url) => {
    if (extra[url]) return extra[url]();
    if (url === "/api/promotion-analytics/campaigns") return reply({ ok: true, data: { campaigns } });
    if (url.endsWith("/garage-receipt-final")) return reply({ ok: true, data: garageDetail });
    if (url.endsWith("/garage-receipt-final/history")) return reply({ ok: true, data: garage });
    if (url.endsWith("/garage-receipt-final/observation")) return reply(liveObservation());
    if (url.endsWith("/welcome-signup/history")) return reply({ ok: true, data: welcome });
    const m = /welcome-signup\/daily\?day=(\d{4}-\d{2}-\d{2})$/.exec(url);
    if (m) return reply({ ok: true, data: days[m[1]] ?? daily(m[1]) });
    return reply({ ok: false, error: "NOT_FOUND" }, 404);
  };
}

test("menu, hash and route: CRM Intelligence is a management item after Promotion Analytics; existing items kept", () => {
  const items = js.slice(0, js.indexOf("];"));
  const pa = items.indexOf('{ view: "PromotionAnalytics", label: "Promotion Analytics", hash: "promotion-analytics", group: "management", hidden: false }');
  const ci = items.indexOf('{ view: "CrmIntelligence", label: "CRM Intelligence", hash: "crm-intelligence", group: "management", hidden: false }');
  assert.ok(pa > 0 && ci > pa);
  assert.match(items, /\{ view: "BrandDashboard", label: "Brand Intelligence", hash: "brand-dashboard", group: "management", hidden: false \}/);
  assert.match(items, /\{ view: "PromotionAnalytics", label: "Promotion Analytics", hash: "promotion-summary", group: "management", hidden: true \}/);
  assert.match(js, /CrmIntelligence: "crm-intelligence",/);
  assert.match(js, /if \(targetView === "CrmIntelligence" && shouldLoadRoute\) renderCrmIntelligenceView\(\);/);
  assert.match(js, /if \(targetView === "PromotionAnalytics" && shouldLoadRoute\) renderPromotionSummaryView\(\);/);
  assert.match(html, /<section id="CrmIntelligence" class="view crm-intelligence">/);
  for (const id of ["ciCampaignSelect", "ciDaySelect", "ciCampaignName", "ciStatusBanner", "ciBody"]) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /<section id="PromotionAnalytics" class="view promotion-analytics">/);
});

test("new CSS is scoped to #CrmIntelligence; the view reads only, keeps no storage, sends no credential; observation only in ciRefreshObservation", () => {
  const added = css.slice(css.indexOf("/* CRM INTELLIGENCE STEP 02-A"), css.indexOf("/* PROMOTION ANALYTICS STEP 5-C"));
  const selectors = added.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+(?=\{)/g).map((s) => s.trim()).filter((s) => !s.startsWith("@media"));
  assert.ok(selectors.length > 10);
  for (const s of selectors) for (const part of s.split(",")) assert.match(part.trim(), /^#CrmIntelligence\b/, part);
  const code = ciBlock.replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|document\.cookie|method:|Authorization|Basic /);
  assert.equal((code.match(/\/observation/g) || []).length, 1, "one observation call site");
  const fn = code.slice(code.indexOf("async function ciRefreshObservation"), code.indexOf("function ciBannerHtml"));
  assert.match(fn, /\/observation/);
  assert.match(code, /if \(event\.target\?\.closest\?\.\("\[data-ci-refresh\]"\)\) \{ ciRefreshObservation\(\); return; \}/, "only a click on the REFRESH button starts it");
});

test("entry lists CRM campaigns only, opens the first ACTIVE one from stored data, never calls observation", async () => {
  const ui = load(server());
  await ui.renderCrmIntelligenceView();
  assert.deepEqual(ui.ciState.campaigns.map((c) => c.campaignId), ["garage-receipt-final", "welcome-signup"]);
  assert.deepEqual(ui.calls, ["/api/promotion-analytics/campaigns", "/api/promotion-analytics/campaigns/garage-receipt-final", "/api/promotion-analytics/campaigns/garage-receipt-final/history"]);
  assert.doesNotMatch(ui.nodes["#ciCampaignSelect"].innerHTML, /PROMO/);
  await ui.renderCrmIntelligenceView();
  assert.equal(ui.calls.length, 3, "re-entry reuses loaded data");
  assert.equal(ui.calls.filter((u) => u.includes("/observation")).length, 0);
});

// KPI articles hold no <div>, so the first </div> after the grid start closes the grid.
const kpiGrid = (b) => b.slice(b.indexOf("pa-kpi-grid"), b.indexOf("</div>", b.indexOf("pa-kpi-grid")));
const auxBlock = (b) => b.slice(b.indexOf("ci-aux"), b.indexOf("</div>", b.indexOf("현재 원장 발급 현황") + 400));
async function welcome(opts, day) {
  const ui = load(server(opts));
  await ui.renderCrmIntelligenceView();
  await ui.ciSelectCampaign("welcome-signup", day);
  return ui;
}

test("GARAGE: Overview shows the latest COMPLETE stored D+n snapshot with asOf, collection time, completeness and a normal-state notice", async () => {
  const ui = load(server({ garage: garageHistory([...d7, snap("D+14", "crm-conversion-v1", "PARTIAL", crmPayload({ eligibleCustomerCount: 99 })), snap("D+14", "coupon-usage-v1", "COMPLETE", {})]) }));
  await ui.renderCrmIntelligenceView();
  let b = ui.body();
  assert.match(b, /Stored D\+7/);
  assert.match(b, /2026-12-18 15:25 KST/, "asOf and collection time in KST");
  assert.match(kpiGrid(b), /10명/);
  assert.doesNotMatch(b, /99명/, "a PARTIAL newer point is not used");
  assert.match(b, /D\+14 스냅샷은 PARTIAL 상태라 표시하지 않았습니다/);
  assert.match(kpiGrid(b), /0\.0%/, "real 0 stays 0");
  assert.match(kpiGrid(b), /0원/, "verified 0 amount stays 0");
  assert.match(b, /2026-09-12 ~ 2026-12-10/);
  assert.match(b, /D\+30[\s\S]*수집 예정/);
  assert.match(b, /D\+7[\s\S]*저장됨/);
  assert.match(b, /ci-grid-3/, "6 KPIs in a 3-column grid");
  const clean = load(server());
  await clean.renderCrmIntelligenceView();
  b = clean.body();
  assert.match(b, /정상 수집 완료/);
  assert.match(b, /D\+7 스냅샷\(쿠폰·CRM\)이 모두 COMPLETE로 저장되었습니다/);
});

test("GARAGE: a reached point without a snapshot (D+0) shows 미수집 · 수집 일정 미확인, never late, failed, 저장됨 or 0", async () => {
  const h = garageHistory(d7);
  h.reportingPoints.unshift({ point: "D+0", asOf: "2026-12-11T06:25:23.000Z", reached: true, stored: false });
  const ui = load(server({ garage: h }));
  await ui.renderCrmIntelligenceView();
  const b = ui.body();
  assert.match(b, /D\+0<\/td><td>2026-12-11 15:25 KST<\/td><td><span class="pa-null">미수집 · 수집 일정 미확인/);
  assert.match(b, /수집 지연이나 실패를 뜻하지 않습니다/);
  assert.doesNotMatch(b, /수집 기한 지남|수집 대기|지연됨|실패함/);
  assert.match(b, /D\+30<\/td><td>2027-01-10 15:25 KST<\/td><td><span class="pa-null">수집 예정/);
});

test("GARAGE: no stored snapshot shows 미수집, never 0; a coupon snapshot that is not COMPLETE is not used; PARTIAL amount is 부분 확인", async () => {
  let ui = load(server({ garage: garageHistory([]) }));
  await ui.renderCrmIntelligenceView();
  let b = ui.body();
  assert.match(b, /저장된 완료\(COMPLETE\) 성과 스냅샷이 없습니다/);
  assert.doesNotMatch(kpiGrid(b), /0원|0\.0%|>0명/);
  assert.equal((kpiGrid(b).match(/미수집/g) || []).length, 6, "every KPI is 미수집");
  ui = load(server({ garage: garageHistory([snap("D+7", "coupon-usage-v1", "PARTIAL", { couponUsageRate: 0.5 }), d7[1]]) }));
  await ui.renderCrmIntelligenceView();
  b = ui.body();
  assert.doesNotMatch(b, /50\.0%/);
  assert.match(b, /쿠폰 스냅샷이 PARTIAL 상태라 쿠폰 지표를 표시하지 않았습니다/);
  assert.match(b, /일부 지표 없음/);
  ui = load(server({ garage: garageHistory([d7[0], snap("D+7", "crm-conversion-v1", "COMPLETE", crmPayload({ campaignAudiencePaidAmount: null, paidAmountConfirmedSubtotal: 120000 }))]) }));
  await ui.renderCrmIntelligenceView();
  assert.match(ui.body(), /부분 확인<\/span> <small class="pa-note">확인된 부분합 120,000원/);
});

test("data states: absent field = 미수집, explicit null = 미확정, 0 = 0", async () => {
  const payload = crmPayload({ purchaseConversionRate: null });
  delete payload.purchasingCustomerCount;
  const ui = load(server({ garage: garageHistory([d7[0], snap("D+7", "crm-conversion-v1", "COMPLETE", payload)]) }));
  await ui.renderCrmIntelligenceView();
  const g = kpiGrid(ui.body());
  assert.match(g, /구매 전환율<\/span><strong><span class="pa-null">미확정/);
  assert.match(g, /구매 고객<\/span><strong><span class="pa-null">미수집/);
  assert.match(g, /대상 고객<\/span><strong>10명/);
  assert.match(g, /대상 고객 결제액<\/span><strong>0원/);
});

test("Korean KPI labels in both views; no English KPI label", async () => {
  const ui = load(server());
  await ui.renderCrmIntelligenceView();
  const garage = ui.body();
  await ui.ciSelectCampaign("welcome-signup");
  for (const b of [garage, ui.body()]) assert.doesNotMatch(kpiGrid(b), /Target customers|Coupon usage rate|Purchase conversion|Purchasing customers|Audience paid amount|Repeat purchase rate/);
  assert.match(kpiGrid(garage), /대상 고객[\s\S]*쿠폰 사용률[\s\S]*구매 전환율[\s\S]*구매 고객[\s\S]*대상 고객 결제액[\s\S]*재구매율/);
});

test("WELCOME: reads history then the latest stored day; main KPIs from one snapshot; issue counts apart; no audience or D+n rule", async () => {
  const ui = await welcome({});
  assert.deepEqual(ui.calls.slice(3), ["/api/promotion-analytics/campaigns/welcome-signup/history", "/api/promotion-analytics/campaigns/welcome-signup/daily?day=2026-12-25"]);
  assert.ok(!ui.calls.includes("/api/promotion-analytics/campaigns/welcome-signup"), "general detail (audience) not read");
  const b = ui.body();
  const g = kpiGrid(b);
  assert.match(g, /성과 집계 대상 고객<\/span><strong>14명/);
  assert.match(g, /35\.7%[\s\S]*첫 구매 5명 \/ 대상 14명/);
  assert.match(g, /21\.4%[\s\S]*사용 3명 \/ 대상 14명/);
  assert.match(g, /972,300원/);
  assert.match(b, /ci-grid-4/, "4 main KPIs in a 4-column grid");
  assert.doesNotMatch(g, /건<\/strong>/, "no issue count (건) among the main KPIs");
  assert.match(auxBlock(b), /실제 고객 발급 건수\(기준일 23:59까지\)<\/td><td>14건/);
  assert.match(auxBlock(b), /테스트 발급 건수\(모든 KPI에서 제외\)<\/td><td>1건/);
  assert.match(b, /정상 수집 완료/);
  assert.match(b, /보고 가능/);
  assert.match(b, /2026-12-25 11:00 KST/);
  assert.match(b, /D\+30[\s\S]*산출 대상 없음/);
  assert.doesNotMatch(b, /미등록|AUDIENCE_NOT_IMPORTED/);
  assert.match(ui.nodes["#ciDaySelect"].innerHTML, /2026-12-24/);
});

// Production 2026-12-20..25 (read-only check, STEP 02-A-R): issues up to 23:59 in the current store vs the 11:00 snapshot cohort.
const PRODUCTION = [["2026-12-20", 3, 3, 0, 0], ["2026-12-21", 4, 3, 0, 0], ["2026-12-22", 6, 4, 0, 0], ["2026-12-23", 10, 8, 3, 2], ["2026-12-24", 13, 11, 4, 4], ["2026-12-25", 14, 14, 6, 6]];
test("WELCOME production pattern 12-20..12-25: main KPI cohort = rate denominators; the larger issue count stays in the supplementary block", async () => {
  for (const [day, issues, cohort, users, buyers] of PRODUCTION) {
    const data = daily(day, { customerCohortMembers: cohort, couponUsers: users, couponUsageDenominator: cohort, couponUsageRate: users / cohort,
      firstPurchaseRateToDate: { firstPurchaseMembers: buyers, members: cohort, undecidedMembers: 0, rate: buyers / cohort, status: "COMPLETE" } });
    data.issues = { ...data.issues, customerIssues: issues };
    const ui = await welcome({ days: { [day]: data } }, day);
    const b = ui.body();
    const g = kpiGrid(b);
    assert.match(g, new RegExp(`성과 집계 대상 고객</span><strong>${cohort}명`), day);
    assert.match(g, new RegExp(`대상 ${cohort}명 · D\\+n`), `${day} first purchase denominator`);
    assert.match(g, new RegExp(`사용 ${users}명 / 대상 ${cohort}명`), `${day} coupon usage denominator`);
    if (issues !== cohort) assert.doesNotMatch(g, new RegExp(`>${issues}(명|건)<`), `${day} issue count not in main KPIs`);
    assert.match(auxBlock(b), new RegExp(`23:59까지\\)</td><td>${issues}건`), day);
  }
});

test("WELCOME: PARTIAL is 부분 확인 with the confirmed subtotal; explicit null is 미확정; a field the snapshot predates is 미수집", async () => {
  const day = daily("2026-12-25", { firstPurchaseRateToDate: { firstPurchaseMembers: 4, members: 14, undecidedMembers: 2, rate: null, status: "PARTIAL" },
    couponOrderPaid: { orders: 2, paidAmountConfirmedSubtotal: 232500, amountUnverifiedOrders: 1, status: "PARTIAL" }, couponUsageRate: null, couponUsageUndecided: 1 });
  let ui = await welcome({ days: { "2026-12-25": day } });
  let g = kpiGrid(ui.body());
  assert.match(g, /첫 구매율\(누적\)<\/span><strong><span class="pa-null">부분 확인[\s\S]*미확정 2명/);
  assert.match(g, /부분 확인<\/span> <small class="pa-note">확인된 부분합 232,500원/);
  assert.match(g, /쿠폰 사용률<\/span><strong><span class="pa-null">미확정/);
  // 12-20-like snapshot before STEP 07-J-6: the API returns null for these added fields ("not in this snapshot").
  const old = daily("2026-12-20", { firstPurchaseRateToDate: null, couponOrderPaid: null, transactionCouponOrders: null });
  ui = await welcome({ days: { "2026-12-20": old } }, "2026-12-20");
  g = kpiGrid(ui.body());
  assert.match(g, /첫 구매율\(누적\)<\/span><strong><span class="pa-null">미수집/);
  assert.match(g, /결제액<\/span><strong><span class="pa-null">미수집/);
  assert.doesNotMatch(g, /첫 구매율\(누적\)<\/span><strong><span class="pa-null">미확정/);
  const noRate = daily("2026-12-20", { couponUsageRate: null, couponUsageUndecided: 0 });
  ui = await welcome({ days: { "2026-12-20": noRate } }, "2026-12-20");
  assert.match(kpiGrid(ui.body()), /쿠폰 사용률<\/span><strong><span class="pa-null">미수집/, "null rate without an undecided member = not in this snapshot");
});

test("WELCOME v1 and v2 (PR #148) financial figures: v1 claim figures 미수집, v2 final only when COMPLETE, PARTIAL 부분 확인", async () => {
  let ui = await welcome({});
  let b = ui.body();
  assert.match(b, /재무 지표[\s\S]*UNVERIFIED/);
  assert.match(b, /쿠폰 할인 부담\(클레임 반영\)<\/td><td><span class="pa-null">미수집/);
  assert.match(b, /확인된 쿠폰 할인 합계\(클레임 미반영\)<\/td><td>97,230원/);
  assert.match(b, /이 스냅샷\(v1\)에는 클레임 반영 재무 지표가 없습니다/);
  assert.match(b, /welcome-cohort-v1/);
  ui = await welcome({ welcome: welcomeHistory([["2026-12-25", "welcome-cohort-v1"], ["2026-12-25", "welcome-cohort-v2"]]), days: { "2026-12-25": daily("2026-12-25", { financial: v2Financial("COMPLETE", 80000, 700000) }) } });
  b = ui.body();
  assert.match(b, /쿠폰 할인 부담\(클레임 반영\)<\/td><td>80,000원/);
  assert.match(b, /순결제액\(클레임 반영\)<\/td><td>700,000원/);
  assert.match(b, /실데이터 검증 전/);
  assert.match(b, /계산 버전 2종/);
  ui = await welcome({ days: { "2026-12-25": daily("2026-12-25", { financial: v2Financial("PARTIAL", null, null) }) } });
  b = ui.body();
  assert.match(b, /부분 확인<\/span> <small class="pa-note">확인된 부분합 80,000원 · 미확정 1건/);
  assert.doesNotMatch(b, /<td>80,000원/);
  assert.match(b, /PARTIAL<small>부분 확인/);
});

test("WELCOME DAILY history shows the latest 7 days and the full history on request", async () => {
  const days = Array.from({ length: 9 }, (_, i) => [`2026-12-${String(17 + i).padStart(2, "0")}`, "welcome-cohort-v1"]);
  const ui = await welcome({ welcome: welcomeHistory(days) });
  let b = ui.body();
  const hist = (x) => x.slice(x.indexOf("DAILY 스냅샷 이력"));
  assert.match(b, /DAILY 스냅샷 이력 \(최근 7일\)/);
  assert.match(hist(b), /2026-12-19/);
  assert.doesNotMatch(hist(b), /2026-12-18|2026-12-17/);
  assert.match(b, /전체 이력 보기 \(9일\)/);
  ui.nodes["#ciBody"].listeners.click({ target: { closest: (s) => (s === "[data-ci-history-toggle]" ? {} : null) } });
  b = ui.body();
  assert.match(b, /DAILY 스냅샷 이력 \(전체\)/);
  assert.match(hist(b), /2026-12-17/);
  assert.match(b, /최근 7일만 보기/);
});

test("WELCOME: a day without a snapshot shows 미수집 and the latest collection; errors are shown in Korean", async () => {
  const empty = { ...daily("2026-12-26"), reportable: false, snapshot: null, scheduler: { status: "NOT_RUN" },
    latestCollection: { day: "2026-12-25", revision: 1, asOf: "2026-12-25T02:00:52.144Z", completeness: "COMPLETE" },
    performance: { status: "NOT_COLLECTED", customerCohortMembers: null, couponUsageRate: null, couponUsageDenominator: null, firstPurchaseRateToDate: null, couponOrderPaid: null, conversion: {},
      financial: { financialStatus: "UNVERIFIED" }, allSignups: { status: "NOT_COLLECTED" } } };
  let ui = await welcome({ days: { "2026-12-26": empty } }, "2026-12-26");
  let b = ui.body();
  assert.match(b, /아직 실행 전/);
  assert.match(b, /가장 최근 수집은 2026-12-25/);
  assert.equal((kpiGrid(b).match(/미수집/g) || []).length, 4, "every main KPI is 미수집");
  assert.doesNotMatch(b, /정상 수집 완료|보고 가능/);
  ui = await welcome({ extra: { "/api/promotion-analytics/campaigns/welcome-signup/daily?day=2026-12-25": () => reply({ ok: false, error: "STORE_UNAVAILABLE" }, 503) } });
  assert.match(ui.banner().innerHTML, /분석 원장을 찾을 수 없습니다/);
  assert.match(ui.body(), /불러오지 못했습니다/);
  ui = load(() => reply({ ok: false, error: "UNAUTHORIZED" }, 401));
  await ui.renderCrmIntelligenceView();
  assert.match(ui.banner().innerHTML, /운영자 인증이 필요합니다/);
  assert.equal(ui.body(), "");
});

test("a late answer for an earlier selection is dropped", async () => {
  const slow = later();
  const ui = load(server({ extra: { "/api/promotion-analytics/campaigns/garage-receipt-final/history": () => slow.p.then(() => reply({ ok: true, data: garageHistory([snap("D+7", "crm-conversion-v1", "COMPLETE", crmPayload({ eligibleCustomerCount: 77 }))]) })) } }));
  const entry = ui.renderCrmIntelligenceView();
  await new Promise((r) => setTimeout(r, 0));
  await ui.ciSelectCampaign("welcome-signup");
  slow.release();
  await entry;
  assert.equal(ui.ciState.selectedId, "welcome-signup");
  assert.doesNotMatch(ui.body(), /77명/);
  assert.match(ui.body(), /WELCOME · Signup Cohort/);
});

test("all server text is escaped", async () => {
  const evil = "<img src=x onerror=alert(1)>";
  const c = campaigns.map((x) => ({ ...x, campaignName: evil }));
  const ui = load((url) => (url.endsWith("/campaigns") ? reply({ ok: true, data: { campaigns: c } })
    : url.endsWith("/history") ? reply({ ok: true, data: garageHistory([snap("D+7", evil, "COMPLETE", crmPayload())]) })
    : reply({ ok: true, data: { ...garageDetail, baseline: { ...garageDetail.baseline, status: evil } } })));
  await ui.renderCrmIntelligenceView();
  assert.doesNotMatch(ui.nodes["#ciCampaignSelect"].innerHTML + ui.body(), /<img/);
});

// ---- STEP 03-B: live observation (REFRESH) moved from Promotion Analytics ----
const obsCount = (calls) => calls.filter((u) => u.endsWith("/observation")).length;
const live = (b) => b.slice(b.indexOf("ci-live"));
const stored = (b) => b.slice(0, b.indexOf("ci-live"));
const click = (ui, selector) => ui.nodes["#ciBody"].listeners.click({ target: { closest: (s) => (s === selector ? {} : null) } });

test("REFRESH: never automatic (entry, re-entry, campaign and day change, history toggle); only a click on the button reads the observation", async () => {
  const ui = load(server());
  await ui.renderCrmIntelligenceView();
  await ui.renderCrmIntelligenceView();
  await ui.ciSelectCampaign("welcome-signup");
  await ui.ciSelectCampaign("welcome-signup", "2026-12-24");
  click(ui, "[data-ci-history-toggle]");
  await ui.ciSelectCampaign("garage-receipt-final");
  assert.equal(obsCount(ui.calls), 0, "no observation without a click");
  assert.match(live(ui.body()), /아직 조회하지 않았습니다[\s\S]*REFRESH PERFORMANCE를 누를 때만/);
  assert.match(ui.body(), /data-ci-refresh>REFRESH PERFORMANCE</);
  click(ui, "[data-ci-refresh]");
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(obsCount(ui.calls), 1);
  assert.deepEqual(ui.calls.filter((u) => u.endsWith("/observation")), ["/api/promotion-analytics/campaigns/garage-receipt-final/observation"]);
});

test("REFRESH: stored and live figures stay apart; the live result is labelled as not stored with its own time", async () => {
  const ui = load(server());
  await ui.renderCrmIntelligenceView();
  await ui.ciRefreshObservation();
  const b = ui.body();
  assert.match(kpiGrid(stored(b)), /구매 전환율<\/span><strong>0\.0%/, "stored D+7 figure unchanged");
  assert.doesNotMatch(stored(b), /40\.0%|880,000원/, "live figures never in the stored block");
  assert.match(live(b), /실시간 조회 \(저장되지 않음\)/);
  assert.match(live(b), /조회 시각 2026-12-28 14:00 KST/);
  assert.match(kpiGrid(live(b)), /구매 전환율<\/span><strong>40\.0%/);
  assert.match(kpiGrid(live(b)), /대상 고객 결제액<\/span><strong>880,000원/);
  assert.match(kpiGrid(live(b)), /쿠폰 사용률<\/span><strong>30\.0%/);
  assert.match(live(b), /쿠폰별 성과/);
  assert.match(live(b), /기존 구매 여부별 전환/);
  assert.match(live(b), /쿠폰 귀속 고객 유형/);
  assert.match(live(b), /재구매/);
  assert.match(live(b), /위 저장 스냅샷과 기준 시각이 달라 서로 비교하거나 더하지 않습니다/);
});

test("REFRESH: coupon detail, prior-purchase conversion and repeat tables are shown before a read, as 미수집, never 0", async () => {
  const ui = load(server());
  await ui.renderCrmIntelligenceView();
  const l = live(ui.body());
  assert.match(l, /쿠폰별 성과/);
  assert.match(l, /BUYER<\/td><td><span class="pa-null">미수집/);
  assert.match(l, /재구매율<\/span><strong><span class="pa-null">미수집/);
  assert.doesNotMatch(l, /ci-grid-3/, "no live KPI grid before a read");
});

test("REFRESH: not offered for WELCOME and refused there", async () => {
  const ui = load(server());
  await ui.renderCrmIntelligenceView();
  await ui.ciSelectCampaign("welcome-signup");
  assert.doesNotMatch(ui.body(), /data-ci-refresh|실시간 조회/);
  await ui.ciRefreshObservation();
  assert.equal(obsCount(ui.calls), 0);
});

test("REFRESH: one at a time; a late answer stays with its campaign; a failure keeps the earlier result as a past value", async () => {
  const slow = later();
  let fail = false;
  const ui = load(server({ extra: { "/api/promotion-analytics/campaigns/garage-receipt-final/observation": () => (fail ? reply({ ok: false, error: "TIMEOUT" }, 504) : slow.p.then(() => reply(liveObservation()))) } }));
  await ui.renderCrmIntelligenceView();
  const first = ui.ciRefreshObservation();
  await ui.ciRefreshObservation();
  assert.equal(obsCount(ui.calls), 1, "a second click while reading is ignored");
  assert.match(ui.body(), /현재 성과를 조회하는 중입니다/);
  await ui.ciSelectCampaign("welcome-signup");
  slow.release();
  await first;
  assert.doesNotMatch(ui.body(), /40\.0%/, "not shown under WELCOME");
  await ui.ciSelectCampaign("garage-receipt-final");
  assert.match(kpiGrid(live(ui.body())), /40\.0%/, "kept under its own campaign");
  fail = true;
  await ui.ciRefreshObservation();
  const b = live(ui.body());
  assert.match(b, /현재 성과 조회에 실패했습니다[\s\S]*응답 시간이 초과되었습니다[\s\S]*2026-12-28 14:00 KST에 조회한 과거 값/);
  assert.match(kpiGrid(b), /40\.0%/);
});

test("REFRESH: a ledger mismatch keeps live figures unconfirmed", async () => {
  const ui = load(server({ extra: { "/api/promotion-analytics/campaigns/garage-receipt-final/observation": () => reply(liveObservation({}, { ledgerAgreement: "DIFFERENT", completeness: "INCONSISTENT" })) } }));
  await ui.renderCrmIntelligenceView();
  await ui.ciRefreshObservation();
  const l = live(ui.body());
  assert.match(l, /쿠폰·CRM 결합 성과는 확정값이 아닙니다/);
  assert.match(l, /COUPON_ONLY<\/td><td>0명 <em class="pa-flag">미확정/);
});

test("REFRESH: an answer carrying another campaign ID is not stored", async () => {
  const other = liveObservation();
  other.data.campaignId = "welcome-signup";
  const ui = load(server({ extra: { "/api/promotion-analytics/campaigns/garage-receipt-final/observation": () => reply(other) } }));
  await ui.renderCrmIntelligenceView();
  await ui.ciRefreshObservation();
  assert.equal(ui.ciState.observations.size, 0);
  assert.match(live(ui.body()), /현재 성과 조회에 실패했습니다[\s\S]*응답을 읽지 못했습니다/);
});

test("REFRESH: the WELCOME block holds on its own, even when detail data is present for it", async () => {
  const ui = load(server());
  await ui.renderCrmIntelligenceView();
  await ui.ciSelectCampaign("welcome-signup");
  ui.ciState.detail.set("welcome-signup", { data: garageDetail }); // the other guard (no detail) cannot stop it here
  await ui.ciRefreshObservation();
  assert.equal(obsCount(ui.calls), 0);
  assert.equal(ui.ciState.observing, null);
  assert.doesNotMatch(ui.body(), /data-ci-refresh|실시간 조회/);
});

test("REFRESH: a PARTIAL live result shows 부분 확인 with the confirmed subtotal, never 0", async () => {
  const partial = liveObservation({ purchaseConversionRate: null, purchasingCustomerCount: null, campaignAudiencePaidAmount: null, paidAmountConfirmedSubtotal: 12000 }, { completeness: "PARTIAL" });
  const ui = load(server({ extra: { "/api/promotion-analytics/campaigns/garage-receipt-final/observation": () => reply(partial) } }));
  await ui.renderCrmIntelligenceView();
  await ui.ciRefreshObservation();
  const g = kpiGrid(live(ui.body()));
  assert.match(g, /구매 전환율<\/span><strong><span class="pa-null">미확정/);
  assert.match(g, /대상 고객 결제액<\/span><strong><span class="pa-null">부분 확인<\/span> <small class="pa-note">확인된 부분합 12,000원/);
  assert.doesNotMatch(g, /대상 고객 결제액<\/span><strong>0원/);
  assert.match(live(ui.body()), /PARTIAL/);
});

test("REFRESH: several coupons are not summed; coupon usage rate points to the per-coupon cards", async () => {
  const two = liveObservation();
  two.data.coupons.push({ couponNo: "6086973523300009999", completeness: "COMPLETE", unverified: [], performance: { issuedCouponCount: 5, usedCouponCount: 2, couponUsageRate: 0.4 } });
  const ui = load(server({ extra: { "/api/promotion-analytics/campaigns/garage-receipt-final/observation": () => reply(two) } }));
  await ui.renderCrmIntelligenceView();
  await ui.ciRefreshObservation();
  const l = live(ui.body());
  assert.match(kpiGrid(l), /쿠폰 사용률<\/span><strong><span class="pa-null">쿠폰별 확인/);
  const tile = kpiGrid(l).match(/쿠폰 사용률<\/span>[\s\S]*?<\/article>/)[0];
  assert.doesNotMatch(tile, /%|건/, "no combined rate or count");
  assert.match(l, /쿠폰이 여러 개라 쿠폰 사용률은 쿠폰별 성과에서 확인합니다/);
});

test("stored BASELINE keeps its meaning note, and a BASELINE that is not STORED is warned", async () => {
  let ui = load(server());
  await ui.renderCrmIntelligenceView();
  assert.match(stored(ui.body()), /생애 최초 구매나 휴면 고객을 뜻하지 않습니다/);
  assert.doesNotMatch(ui.body(), /BASELINE이 검증 완료 상태가 아닙니다/);
  const bad = { ...garageDetail, baseline: { ...garageDetail.baseline, status: "UNVERIFIED", unverified: ["BASELINE not stored"] } };
  ui = load(server({ extra: { "/api/promotion-analytics/campaigns/garage-receipt-final": () => reply({ ok: true, data: bad }) } }));
  await ui.renderCrmIntelligenceView();
  assert.match(stored(ui.body()), /BASELINE이 검증 완료 상태가 아닙니다[\s\S]*기존 구매 여부별 그룹 분석은 확정값이 아닙니다[\s\S]*BASELINE이 저장되지 않았습니다/);
  assert.match(live(ui.body()), /BASELINE 미확정/);
});
