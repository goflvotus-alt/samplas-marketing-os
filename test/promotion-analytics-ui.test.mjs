// PROMOTION ANALYTICS UI (STEP 5-C, merged with Promotion Intelligence in STEP 03-B).
// - Menu: Promotion Analytics is the promotion (category) sales view; #promotion-summary is a hidden alias of it.
// - The shared GET /api/promotion-analytics/* panels (coupon, CRM, observation verdict) are tested here as pure
//   functions; the campaign dashboard that uses them now lives in CRM Intelligence (crm-intelligence-ui.test.mjs).
// The page code is taken from the page script and run with a stub fetch and a minimal DOM. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const js = fs.readFileSync(new URL("../outputs/samplas-marketing-os.js", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../outputs/samplas-marketing-os.html", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../outputs/samplas-marketing-os.css", import.meta.url), "utf8");

const START = "// ---- PROMOTION ANALYTICS (STEP 5-C)";
const CRM = "// ---- CRM INTELLIGENCE (STEP 02-A)";
const PI = "// STEP65-3/STEP65-4: Promotion Intelligence.";
const block = js.slice(js.indexOf(START), js.indexOf(CRM));
const piBlock = js.slice(js.indexOf(PI), js.indexOf("async function renderOverviewLiveData"));
const escSource = js.slice(js.indexOf("function esc(value)"), js.indexOf("}", js.indexOf("function esc(value)")) + 1);

function panels() {
  const fetchWithOperatorSession = () => { throw new Error("no fetch in pure panel tests"); };
  return new Function("fetchWithOperatorSession", "$", "$$", `${escSource}\n${block}\nreturn { paCouponHtml, paCrmHtml, paLimitsHtml, paObservationVerdict, paShow, paRate, paCount };`)(fetchWithOperatorSession, () => null, () => []);
}

const campaign = (id) => ({ campaignId: id, campaignName: `NAME ${id}`, campaignType: "CRM_CONVERSION", campaignStatus: "ACTIVE",
  campaignStartAt: "2026-12-01T01:00:00.000Z", campaignEndAt: "2027-03-01T01:00:00.000Z" });
const detail = (id, baselineStatus = "STORED") => ({ campaign: campaign(id), coupons: [{ couponNo: "7000000000000000001", terms: { name: "T", benefit: { percent: "10.00" } } }],
  audienceSummary: { audienceStatus: "IMPORTED", issuedCouponCount: 5, uniqueCustomerCount: 5, testIssueCount: 1, excludedIssueCount: 0 },
  baseline: { status: baselineStatus, completeness: baselineStatus === "STORED" ? "COMPLETE" : baselineStatus, unverified: [], revision: 1,
    payload: { period: { since: "2026-09-01", until: "2026-11-30" } }, initialMemberStatus: { BUYER: 2, NON_BUYER: 3, UNVERIFIED: 0 } } });
const crmPerf = (over = {}) => ({ eligibleCustomerCount: 5, purchasingCustomerCount: 0, purchaseConversionRate: 0, campaignAudiencePaidAmount: 0,
  firstCampaignPurchaseCustomerCount: 0, repeatPurchasingCustomerCount: 0, repeatPurchaseRate: null, couponOnlyCustomerCount: 0, nonCouponOnlyCustomerCount: 0,
  mixedCustomerCount: 0, noPurchaseCustomerCount: 5, attributionUnverifiedCustomerCount: 0, byBaseline: {}, repeatWithinDays: {},
  purchaseStatus: "COMPLETE", orderHistoryStatus: "COMPLETE", financialStatus: "COMPLETE", attributionStatus: "COMPLETE", repeatStatus: "COMPLETE", ...over });
const observation = (id, meta = {}, over = {}) => ({
  data: { campaignId: id, coupons: [{ couponNo: "7000000000000000001", completeness: "COMPLETE", unverified: [], performance: { issuedCouponCount: 5, uniqueCustomerCount: 5, usedCouponCount: 0, couponUsageRate: 0, uniqueCouponUsers: 0 } }],
    crm: { completeness: "COMPLETE", performance: crmPerf(over) }, load: { upstreamCalls: 10, maxUpstreamCalls: 300, elapsedMs: 100, maxDurationMs: 90000, timeExceeded: false, budgetReached: false } },
  meta: { completeness: "COMPLETE", collectedAt: "2026-12-13T09:00:00.000Z", collectionMode: "INDEPENDENT_LEDGER_READS_SAME_ASOF", ledgerAgreement: "SAME", baselineStatus: "STORED", unverified: [], ...meta } });

// ---- Promotion (category) view harness ----
function node(id) {
  return { id, innerHTML: "", textContent: "", className: "", attrs: { hidden: "" }, listeners: {},
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; }, addEventListener(t, f) { this.listeners[t] = f; } };
}
const PI_IDS = ["promotionSummaryName", "promotionSummaryStatusBadge", "promotionSummaryStatusBadgeText", "promotionSummaryMeta", "promotionSummaryPeriodBadge",
  "promotionSummaryProductBadge", "promotionSummaryBrandBadge", "promotionSummaryStatusBanner", "promotionSummaryInsight", "promotionSummaryInsightText",
  "promotionSummaryTierOneBlock", "promotionSummaryTierOne", "promotionSummaryTierTwoBlock", "promotionSummaryTierTwo", "promotionSummaryBrandsBlock",
  "promotionSummaryTopBrandsList", "promotionSummaryProductsBlock", "promotionSummaryTopProductsList", "promotionSelectorTriggerLabel", "promotionSelectorList",
  "promotionSelectorDropdown", "promotionSelectorTrigger", "promotionSinceInput", "promotionUntilInput", "promotionSummaryBasisNote"];
function loadPromotion(search, respond) {
  const nodes = Object.fromEntries(PI_IDS.map((id) => [`#${id}`, node(id)]));
  const calls = [];
  const url = { href: `https://os.example/${search}#promotion-analytics`, search, hash: "#promotion-analytics" };
  const window = { location: url, history: { pushState(_s, _t, next) { url.search = new URL(next, url.href).search; }, replaceState(_s, _t, next) { url.search = new URL(next, url.href).search; } } };
  const getJson = async (path) => { calls.push(path); return respond(path); };
  const won = (v) => `${Number(v || 0).toLocaleString("en-US")}원`;
  const apiNum = (v) => Number(v || 0).toLocaleString("en-US");
  const hasApiValue = (v) => v !== null && v !== undefined && v !== "";
  const api = new Function("$", "$$", "window", "document", "getJson", "won", "apiNum", "brandCanonicalDisplayName", "todayDateKey", "hasApiValue",
    `${escSource}\n${piBlock}\nreturn { renderPromotionSummaryView, PROMOTION_CATALOG, PROMOTION_SELECTABLE };`)(
    (s) => nodes[s] || null, () => [], window, {}, getJson, won, apiNum, (b) => b.brand_name || b.brand_code, () => "2026-12-28", hasApiValue);
  return { ...api, nodes, calls, url };
}
const summary = { ok: true, categoryNo: 425, status: "UNKNOWN", since: "2026-12-01", until: "2026-12-28", productCount: 515, soldProductCount: 2, brandCount: 2,
  productSales: { status: "COMPLETE", amount: 400000, confirmedSubtotal: 400000, unverified: [] },
  membership: { basis: "CURRENT_CATEGORY", source: "cafe24_admin_api", fetchedAt: "2026-12-28T03:00:00.000Z", categories: [{ categoryNo: 425, name: "ONLINE GARAGE" }] },
  revenue: 1000000, orderCount: 4, quantity: 6, averageOrderValue: 250000,
  topBrands: [{ brand_code: "B1", brand_name: "BRAND ONE", salesAmount: 330000, productSalesAmount: 300000, quantitySold: 3, orderCount: 2 },
    { brand_code: "B2", brand_name: "BRAND TWO", salesAmount: 110000, productSalesAmount: 100000, quantitySold: 1, orderCount: 1 }],
  topProducts: [{ productNo: "1", productName: "P1", brand_code: "B1", brand_name: "BRAND ONE", quantitySold: 3, salesAmount: 330000, productSalesAmount: 300000 }] };

test("menu: Promotion Intelligence is merged into Promotion Analytics; #promotion-summary is a hidden alias; CRM Intelligence and Brand Intelligence stay", () => {
  const items = js.slice(0, js.indexOf("];"));
  assert.match(items, /\{ view: "BrandDashboard", label: "Brand Intelligence", hash: "brand-dashboard", group: "management", hidden: false \}/);
  assert.doesNotMatch(items, /label: "Promotion Intelligence"/, "no separate Promotion Intelligence menu");
  assert.doesNotMatch(items, /view: "PromotionSummary"/);
  assert.match(items, /\{ view: "PromotionAnalytics", label: "Promotion Analytics", hash: "promotion-summary", group: "management", hidden: true \}/);
  assert.match(items, /\{ view: "PromotionAnalytics", label: "Promotion Analytics", hash: "promotion-analytics", group: "management", hidden: false \}/);
  assert.match(items, /\{ view: "CrmIntelligence", label: "CRM Intelligence", hash: "crm-intelligence", group: "management", hidden: false \}/);
  assert.match(js, /PromotionAnalytics: "promotion-analytics",/);
  assert.match(js, /"promotion-summary": "PromotionAnalytics"/, "old address maps to the merged view");
  assert.match(js, /if \(targetView === "PromotionAnalytics" && shouldLoadRoute\) renderPromotionSummaryView\(\);/);
  assert.doesNotMatch(js, /targetView === "PromotionSummary"|renderPromotionAnalyticsView/);
  assert.doesNotMatch(html, /<section id="PromotionSummary"/);
  const section = html.slice(html.indexOf('<section id="PromotionAnalytics"'), html.indexOf('<section id="CrmIntelligence"'));
  for (const id of ["promotionSelectorTrigger", "promotionSummaryTierOne", "promotionSummaryTopBrandsList", "promotionSummaryTopProductsList", "promotionGa4Block"]) assert.match(section, new RegExp(`id="${id}"`), id);
  assert.match(section, /href="#crm-intelligence"/);
  assert.doesNotMatch(section, /paCampaignSelect|paRefreshButton|data-pa-tab/, "no CRM campaign dashboard left in Promotion Analytics");
});

test("CSS stays scoped and the shared block keeps no browser storage and only reads", () => {
  const added = css.slice(css.indexOf("/* PROMOTION ANALYTICS STEP 5-C"));
  const selectors = added.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+(?=\{)/g).map((s) => s.trim()).filter((s) => !s.startsWith("@media"));
  assert.ok(selectors.length > 10);
  for (const s of selectors) for (const part of s.split(",")) assert.match(part.trim(), /^#PromotionAnalytics\b/, part);
  const code = block.replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|document\.cookie/);
  assert.doesNotMatch(block, /method:\s*"(POST|PUT|PATCH|DELETE)"/i);
  assert.doesNotMatch(block, /Authorization|Basic /);
  assert.doesNotMatch(block, /\/observation/, "the shared block never starts an observation itself");
});

test("promotion view: promotion-product sales lead, the whole-order total is a reference figure, brand shares use promotion-product sales", async () => {
  const ui = loadPromotion("", () => summary);
  await ui.renderPromotionSummaryView();
  assert.deepEqual(ui.calls, ["/api/promotion/425/summary?since=2026-12-01&until=2026-12-28"], "default period: this month to today (KST)");
  assert.equal(ui.url.search, "?promotion=online-garage", "default selection");
  const one = ui.nodes["#promotionSummaryTierOne"].innerHTML;
  assert.match(one, /^<article[^>]*><span>기획전 상품 판매액<\/span><strong>400,000원/, "first core KPI");
  assert.match(one, /배송비·취소·반품 제외/);
  assert.doesNotMatch(one, /총결제액/, "the whole-order total is not a core KPI");
  const two = ui.nodes["#promotionSummaryTierTwo"].innerHTML;
  assert.match(two, /참고 · 포함 주문 총결제액<\/span><strong>1,000,000원[\s\S]*같은 주문의 다른 상품·배송비 포함/);
  assert.match(two, /소속 상품 수<\/span><strong>515[\s\S]*판매 상품 2개/);
  assert.doesNotMatch(one + two, /<span>매출<\/span>/, "no bare 매출 label");
  const brands = ui.nodes["#promotionSummaryTopBrandsList"].innerHTML;
  assert.match(brands, /BRAND ONE[\s\S]*300,000원 \(75\.0%\)[\s\S]*기획전 상품 판매액 대비/, "300,000 / 400,000, not / 1,000,000");
  assert.match(brands, /BRAND TWO[\s\S]*100,000원 \(25\.0%\)/);
  assert.match(ui.nodes["#promotionSummaryTopProductsList"].innerHTML, /P1[\s\S]*300,000원/);
  assert.match(ui.nodes["#promotionSummaryInsightText"].textContent, /1위 브랜드는 BRAND ONE\(기획전 상품 판매액의 75\.0%\)/);
  assert.match(ui.nodes["#promotionSummaryBasisNote"].textContent, /조회 시점의 Cafe24 카테고리 소속 상품[\s\S]*현재 소속으로 집계/);
  assert.match(html, /<strong class="promotion-unaggregated">미연결<\/strong>/);
  assert.equal((html.match(/class="promotion-unaggregated">미연결/g) || []).length, 4, "GA4 banner, click, CTR, inflow: 미연결, never 0");
  assert.match(html, /유입 귀속 매출도 연결 후 별도 지표/);
});

test("PARTIAL or unavailable promotion-product sales are never a total or 0, and brand shares are not computed", async () => {
  let ui = loadPromotion("", () => ({ ...summary, productSales: { status: "PARTIAL", amount: null, confirmedSubtotal: 380000, unverified: ["ORDER_LIMIT_REACHED"] } }));
  await ui.renderPromotionSummaryView();
  let one = ui.nodes["#promotionSummaryTierOne"].innerHTML;
  assert.match(one, /기획전 상품 판매액<\/span><strong><span class="promotion-unaggregated">부분 확인<\/span> <small class="hint-text">확인된 부분합 380,000원/);
  assert.match(one, /조회 상한\(500건\)/);
  assert.match(ui.nodes["#promotionSummaryTopBrandsList"].innerHTML, /300,000원 \(구성비 미확정\)/);
  ui = loadPromotion("", () => ({ ...summary, productCount: null, membership: { source: "product_cache" }, productSales: { status: "UNAVAILABLE", amount: null, confirmedSubtotal: null, unverified: ["CATEGORY_MEMBERSHIP_UNAVAILABLE"] } }));
  await ui.renderPromotionSummaryView();
  one = ui.nodes["#promotionSummaryTierOne"].innerHTML;
  assert.match(one, /기획전 상품 판매액<\/span><strong><span class="promotion-unaggregated">미집계<\/span>[\s\S]*카테고리 소속 상품을 조회하지 못했습니다/);
  assert.doesNotMatch(one, /기획전 상품 판매액<\/span><strong>0원/);
  assert.match(ui.nodes["#promotionSummaryTierTwo"].innerHTML, /소속 상품 수<\/span><strong><span class="promotion-unaggregated">미확인/);
  assert.equal(ui.nodes["#promotionSummaryProductBadge"].textContent, "상품 수 미확인");
  assert.match(ui.nodes["#promotionSummaryBasisNote"].textContent, /소속을 확인하지 못해/);
});

test("period: kept in the URL, sent to the API, and a bad period makes no request", async () => {
  let ui = loadPromotion("?promotion=merry-samplas&since=2026-12-15&until=2026-12-25", () => ({ ...summary, categoryNo: 471 }));
  await ui.renderPromotionSummaryView();
  assert.deepEqual(ui.calls, ["/api/promotion/471/summary?since=2026-12-15&until=2026-12-25"]);
  assert.equal(ui.nodes["#promotionSinceInput"].value, "2026-12-15");
  assert.equal(ui.nodes["#promotionUntilInput"].max, "2026-12-28");
  for (const [search, message] of [["since=2026-12-20&until=2026-12-10", /시작일이 종료일보다 늦습니다/], ["since=2026-12-01&until=2026-12-29", /오늘 이후/], ["since=2026-02-30&until=2026-03-01", /YYYY-MM-DD/]]) {
    ui = loadPromotion(`?promotion=online-garage&${search}`, () => summary);
    await ui.renderPromotionSummaryView();
    assert.deepEqual(ui.calls, [], search);
    assert.match(ui.nodes["#promotionSummaryStatusBanner"].innerHTML, message);
  }
  const form = js.slice(js.indexOf('$("#promotionPeriodForm")'), js.indexOf("const PROMOTION_SALES_REASON"));
  assert.match(form, /preventDefault\(\)[\s\S]*since: \$\("#promotionSinceInput"\)\?\.value, until: \$\("#promotionUntilInput"\)\?\.value[\s\S]*renderPromotionSummaryView\(\)/);
  assert.match(html, /<form id="promotionPeriodForm"[\s\S]*type="date" id="promotionSinceInput"[\s\S]*type="date" id="promotionUntilInput"/);
});

test("437 is no longer offered but kept: an old ?promotion=irun-ssb link still opens it", async () => {
  const ui = loadPromotion("?promotion=irun-ssb", () => ({ ...summary, categoryNo: 437 }));
  assert.deepEqual(ui.PROMOTION_SELECTABLE.map((e) => e.categoryNo), ["425", "471"], "ONLINE GARAGE and MERRY SAMPLAS; no NEW YEAR 2027 until its category exists");
  assert.ok(ui.PROMOTION_CATALOG.some((e) => e.categoryNo === "437" && e.ended));
  await ui.renderPromotionSummaryView();
  assert.doesNotMatch(ui.nodes["#promotionSelectorList"].innerHTML, /irun-ssb|이런/);
  assert.deepEqual(ui.calls, ["/api/promotion/437/summary?since=2026-12-01&until=2026-12-28"]);
});

test("summary error is shown, no figures", async () => {
  const ui = loadPromotion("", () => ({ ok: false, error: "Cafe24 unavailable" }));
  await ui.renderPromotionSummaryView();
  assert.match(ui.nodes["#promotionSummaryStatusBanner"].innerHTML, /데이터를 불러오지 못했습니다[\s\S]*Cafe24 unavailable/);
  assert.equal(ui.nodes["#promotionSummaryTierOne"].innerHTML.includes("원"), false);
});

test("shared panels: null is never shown as 0, a real 0 stays 0", () => {
  const ui = panels();
  assert.equal(ui.paRate(null), null);
  assert.equal(ui.paCount(undefined), null);
  assert.equal(ui.paRate(0), "0.0%");
  assert.equal(ui.paCount(0, "명"), "0명");
  assert.match(ui.paShow(null, "미수집"), /pa-null">미수집/);
  const base = { campaign: campaign("a"), detail: { data: detail("a") } };
  const none = ui.paCrmHtml(base);
  assert.match(none, /BUYER<\/td><td><span class="pa-null">미수집/, "no observation: 미수집");
  const zero = ui.paCrmHtml({ ...base, obs: observation("a") });
  assert.match(zero, /NO_PURCHASE<\/td><td>5명/);
  assert.match(zero, /재구매율<\/span><strong><span class="pa-null">산출 대상 없음/);
});

test("shared panels: ledger mismatch, budget and time limits block a confirmed state; combined CRM figures are flagged", () => {
  const ui = panels();
  const v = (meta, load = {}) => { const o = observation("a", meta); Object.assign(o.data.load, load); return ui.paObservationVerdict(o); };
  assert.deepEqual([v({}).confirmed, v({}).combinedConfirmed], [true, true]);
  assert.equal(v({ ledgerAgreement: "DIFFERENT" }).state, "INCONSISTENT");
  assert.equal(v({ ledgerAgreement: "UNKNOWN" }).combinedConfirmed, false);
  assert.equal(v({ ledgerAgreement: undefined }).confirmed, false);
  assert.equal(v({}, { budgetReached: true }).confirmed, false);
  assert.equal(v({}, { timeExceeded: true }).confirmed, false);
  const base = { campaign: campaign("a"), detail: { data: detail("a") } };
  const bad = { ...base, obs: observation("a", { ledgerAgreement: "DIFFERENT", completeness: "INCONSISTENT" }) };
  assert.match(ui.paCrmHtml(bad), /COUPON_ONLY<\/td><td>0명 <em class="pa-flag">미확정/);
  assert.match(ui.paLimitsHtml(bad), /쿠폰·CRM 결합 성과는 확정값이 아닙니다/);
  assert.match(ui.paLimitsHtml(bad), /각각 따로 읽은 쿠폰 원장/);
  assert.doesNotMatch(ui.paCrmHtml({ ...base, obs: observation("a") }), /pa-flag">미확정/);
});

test("shared panels: BASELINE not STORED keeps the prior-purchase groups unconfirmed", () => {
  const ui = panels();
  const crm = ui.paCrmHtml({ campaign: campaign("a"), detail: { data: detail("a", "UNVERIFIED") }, obs: observation("a", { baselineStatus: "UNVERIFIED" }) });
  assert.match(crm, /BASELINE 미확정/);
  assert.match(crm, /BASELINE 상태는 확정으로 바뀌지 않습니다/);
});

test("shared panels: coupon figures are per coupon and never summed", () => {
  const ui = panels();
  const d = detail("a");
  d.coupons.push({ couponNo: "7000000000000000002", terms: null });
  const obs = observation("a");
  obs.data.coupons.push({ couponNo: "7000000000000000002", completeness: "COMPLETE", unverified: [], performance: { issuedCouponCount: 5, usedCouponCount: 2, couponUsageRate: 0.4 } });
  const coupons = ui.paCouponHtml({ campaign: campaign("a"), detail: { data: d }, obs });
  assert.equal(coupons.match(/class="pa-card"/g).length, 2);
  assert.match(coupons, /쿠폰명 미저장/);
  assert.match(coupons, /40\.0%/);
  assert.doesNotMatch(coupons, /10건|20\.0%/, "no added total");
  assert.match(coupons, /공헌이익과 증분 매출은 확정 지표가 아닙니다/);
});

test("all server text is escaped in the shared panels and the promotion view", async () => {
  const evil = "<img src=x onerror=alert(1)>";
  const ui = panels();
  const d = detail("a"); d.coupons[0].terms.name = evil;
  const out = ui.paCouponHtml({ campaign: campaign("a"), detail: { data: d }, obs: observation("a", { unverified: [evil] }) })
    + ui.paLimitsHtml({ obs: observation("a", { unverified: [evil] }) });
  assert.doesNotMatch(out, /<img/);
  assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;/);
  const pv = loadPromotion("", () => ({ ...summary, topBrands: [{ ...summary.topBrands[0], brand_name: evil }], topProducts: [{ ...summary.topProducts[0], productName: evil }] }));
  await pv.renderPromotionSummaryView();
  assert.doesNotMatch(pv.nodes["#promotionSummaryTopBrandsList"].innerHTML + pv.nodes["#promotionSummaryTopProductsList"].innerHTML, /<img/);
});

test("saved-order and exchange reasons are spelled out next to 부분 확인", async () => {
  const ui = loadPromotion("", () => ({ ...summary, ordersBasis: "CACHE", productSales: { status: "PARTIAL", amount: null, confirmedSubtotal: 120000, unverified: ["ORDERS_FROM_CACHE", "EXCHANGE_UNVERIFIED"] } }));
  await ui.renderPromotionSummaryView();
  const one = ui.nodes["#promotionSummaryTierOne"].innerHTML;
  assert.match(one, /부분 확인<\/span> <small class="hint-text">확인된 부분합 120,000원/);
  assert.match(one, /저장된 주문 기준이라 주문 누락·최신 상태를 확인할 수 없습니다 · 교환 주문은 상품별 금액을 확정할 수 없어 부분합에서 제외했습니다/);
  assert.doesNotMatch(one, /기획전 상품 판매액<\/span><strong>120,000원/);
});

test("a failed lookup is 미집계 everywhere and never reads as no sales; a confirmed 0 and a partial 0 are told apart", async () => {
  const failed = { ...summary, productCount: null, soldProductCount: null, brandCount: null, revenue: null, orderCount: null, quantity: null, averageOrderValue: null, topBrands: null, topProducts: null,
    membership: { source: "product_cache" }, productSales: { status: "UNAVAILABLE", amount: null, confirmedSubtotal: null, unverified: ["CATEGORY_MEMBERSHIP_UNAVAILABLE"] } };
  let ui = loadPromotion("", () => failed);
  await ui.renderPromotionSummaryView();
  const one = ui.nodes["#promotionSummaryTierOne"].innerHTML;
  const two = ui.nodes["#promotionSummaryTierTwo"].innerHTML;
  for (const label of ["판매 수량", "포함 주문 수"]) assert.match(one, new RegExp(`${label}</span><strong><span class="promotion-unaggregated">미집계`), label);
  for (const label of ["참고 · 포함 주문 총결제액", "포함 주문 객단가", "판매 브랜드 수"]) assert.match(two, new RegExp(`${label}</span><strong><span class="promotion-unaggregated">미집계`), label);
  assert.match(two, /판매 상품 미집계/);
  assert.doesNotMatch(one + two, /<strong>0(원)?<\/strong>/);
  assert.equal(ui.nodes["#promotionSummaryBrandBadge"].textContent, "브랜드 미집계");
  let insight = ui.nodes["#promotionSummaryInsightText"].textContent;
  assert.match(insight, /판매 실적을 집계하지 못했습니다\. Cafe24 카테고리 소속 상품을 조회하지 못했습니다\. 판매가 없다는 뜻이 아닙니다/);
  assert.doesNotMatch(insight, /판매된 상품이 없습니다|아직 없습니다/);
  assert.equal(ui.nodes["#promotionSummaryTopBrandsList"].innerHTML, `<p class="hint-text">미집계</p>`);
  assert.equal(ui.nodes["#promotionSummaryTopProductsList"].innerHTML, `<p class="hint-text">미집계</p>`);

  const zero = { ...summary, soldProductCount: 0, brandCount: 0, revenue: 0, orderCount: 0, quantity: 0, averageOrderValue: 0, topBrands: [], topProducts: [],
    productSales: { status: "COMPLETE", amount: 0, confirmedSubtotal: 0, unverified: [] } };
  ui = loadPromotion("", () => zero);
  await ui.renderPromotionSummaryView();
  assert.match(ui.nodes["#promotionSummaryTierOne"].innerHTML, /기획전 상품 판매액<\/span><strong>0원/);
  assert.match(ui.nodes["#promotionSummaryTierOne"].innerHTML, /포함 주문 수<\/span><strong>0<\/strong>/);
  assert.match(ui.nodes["#promotionSummaryTierTwo"].innerHTML, /포함 주문 객단가<\/span><strong>산출 대상 없음<\/strong>/);
  assert.doesNotMatch(ui.nodes["#promotionSummaryTierOne"].innerHTML + ui.nodes["#promotionSummaryTierTwo"].innerHTML, /부분 확인/);
  assert.match(ui.nodes["#promotionSummaryInsightText"].textContent, /판매된 상품이 없습니다\(판매 0건 확인\)/);
  assert.equal(ui.nodes["#promotionSummaryTopBrandsList"].innerHTML, `<p class="hint-text">데이터 없음</p>`);

  ui = loadPromotion("", () => ({ ...zero, productSales: { status: "PARTIAL", amount: null, confirmedSubtotal: 0, unverified: ["ORDERS_FROM_CACHE"] } }));
  await ui.renderPromotionSummaryView();
  insight = ui.nodes["#promotionSummaryInsightText"].textContent;
  assert.match(insight, /판매 0건으로 확정할 수 없습니다/);
  assert.doesNotMatch(insight, /0건 확인/);
});

test("PARTIAL marks every order-based figure 부분 확인; a COMPLETE result carries no such mark", async () => {
  let ui = loadPromotion("", () => ({ ...summary, productSales: { status: "PARTIAL", amount: null, confirmedSubtotal: 400000, unverified: ["ORDERS_FROM_CACHE"] } }));
  await ui.renderPromotionSummaryView();
  const one = ui.nodes["#promotionSummaryTierOne"].innerHTML, two = ui.nodes["#promotionSummaryTierTwo"].innerHTML;
  const mark = ' <span class="promotion-unaggregated">부분 확인</span></strong>';
  assert.ok(one.includes(`판매 수량</span><strong>6${mark}`) && one.includes(`포함 주문 수</span><strong>4${mark}`), one);
  for (const piece of [`참고 · 포함 주문 총결제액</span><strong>1,000,000원${mark}`, `포함 주문 객단가</span><strong>250,000원${mark}`, `판매 브랜드 수</span><strong>2${mark}`, "판매 상품 2개 (부분 확인)"]) assert.ok(two.includes(piece), piece);
  assert.ok(two.includes("소속 상품 수</span><strong>515</strong>"), "membership is complete, so no mark");
  ui = loadPromotion("", () => summary);
  await ui.renderPromotionSummaryView();
  assert.doesNotMatch(ui.nodes["#promotionSummaryTierOne"].innerHTML + ui.nodes["#promotionSummaryTierTwo"].innerHTML, /부분 확인/);
  assert.match(ui.nodes["#promotionSummaryTierTwo"].innerHTML, /포함 주문 객단가<\/span><strong>250,000원<\/strong>/);
});
