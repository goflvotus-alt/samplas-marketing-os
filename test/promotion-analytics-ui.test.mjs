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
  "promotionSelectorDropdown", "promotionSelectorTrigger", "promotionSinceInput", "promotionUntilInput", "promotionSummaryBasisNote",
  "promotionRegistryMeta", "promotionRegistryNotice", "promotionRegistryAdminBody",
  "prRegName", "prRegCategory", "prRegStart", "prRegEnd", "prRegNote", "prRegType", "prPerStart", "prPerEnd", "prAcknowledge",
  // STEP 02-F-R-4
  "prRegStartTime", "prRegEndTime", "prRegEndState", "prPerStartTime", "prPerEndTime", "prPerEndState", "prRelOther", "prRelType", "prRelSuccessor", "prRelSource"];
// STEP 03-D-E: registry reads go to `registry` (default: no store yet, as in production today), writes to `post`.
const NO_STORE = () => ({ ok: false, error: "STORE_UNAVAILABLE", data: null });
function loadPromotion(search, respond, { registry = NO_STORE, post = async () => ({ error: "no post" }) } = {}) {
  const nodes = Object.fromEntries(PI_IDS.map((id) => [`#${id}`, node(id)]));
  const calls = [];
  const url = { href: `https://os.example/${search}#promotion-analytics`, search, hash: "#promotion-analytics" };
  const window = { location: url, history: { pushState(_s, _t, next) { url.search = new URL(next, url.href).search; }, replaceState(_s, _t, next) { url.search = new URL(next, url.href).search; } } };
  const registryCalls = [], posts = [];
  const getJson = async (path) => {
    if (path.startsWith("/api/promotion-registry/")) { registryCalls.push(path); return registry(path); }
    calls.push(path); return respond(path);
  };
  const postJson = async (path, payload) => { posts.push([path, payload]); return post(path, payload); };
  const won = (v) => `${Number(v || 0).toLocaleString("en-US")}원`;
  const apiNum = (v) => Number(v || 0).toLocaleString("en-US");
  const hasApiValue = (v) => v !== null && v !== undefined && v !== "";
  const api = new Function("$", "$$", "window", "document", "getJson", "postJson", "won", "apiNum", "brandCanonicalDisplayName", "todayDateKey", "hasApiValue",
    `${escSource}\n${piBlock}\nreturn { renderPromotionSummaryView, PROMOTION_CATALOG, PROMOTION_SELECTABLE, promotionRegistry, promotionRegistryAction, renderPromotionSelectorList };`)(
    (s) => nodes[s] || null, () => [], window, {}, getJson, postJson, won, apiNum, (b) => b.brand_name || b.brand_code, () => "2026-12-28", hasApiValue);
  return { ...api, nodes, calls, registryCalls, posts, url };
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
  assert.equal((html.match(/class="promotion-unaggregated">미연결/g) || []).length, 6, "GA4 banner, click, CTR, inflow, promotion-inflow revenue and Instagram revenue (STEP 02-B): 미연결, never 0");
  assert.match(html, /Instagram 귀속 매출도 연결 후 각각 별도 지표/);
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
  let ui = loadPromotion("?promotion=online-garage&since=2026-12-15&until=2026-12-25", () => summary);
  await ui.renderPromotionSummaryView();
  assert.deepEqual(ui.calls, ["/api/promotion/425/summary?since=2026-12-15&until=2026-12-25"]);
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

test("437 is no longer offered but kept: an old ?promotion=irun-ssb link opens it, says the category is gone and requests nothing", async () => {
  const ui = loadPromotion("?promotion=irun-ssb", () => ({ ...summary, categoryNo: 437 }));
  assert.deepEqual(ui.PROMOTION_SELECTABLE.map((e) => e.categoryNo), ["425", "471"], "ONLINE GARAGE and MERRY SAMPLAS; no NEW YEAR 2027 until it is registered");
  assert.ok(ui.PROMOTION_CATALOG.some((e) => e.categoryNo === "437" && e.ended));
  await ui.renderPromotionSummaryView();
  assert.doesNotMatch(ui.nodes["#promotionSelectorList"].innerHTML, /irun-ssb|이런/);
  assert.deepEqual(ui.calls, [], "no request for a deleted category, no other category's figures");
  assert.equal(ui.nodes["#promotionSummaryName"].textContent, "이런 ㅅㅂ");
  assert.equal(ui.nodes["#promotionSummaryStatusBadgeText"].textContent, "종료 · 조회 불가");
  assert.match(ui.nodes["#promotionSummaryStatusBanner"].innerHTML, /판매액은 미집계입니다[\s\S]*카테고리 437이 삭제되어[\s\S]*대신하지 않습니다/);
  assert.doesNotMatch(ui.nodes["#promotionSummaryTierOne"].innerHTML + ui.nodes["#promotionSummaryTierTwo"].innerHTML, /0원/);
  assert.equal(ui.url.search, "?promotion=irun-ssb", "not moved to another promotion");
});

test("STEP 02-F-R-2: MERRY SAMPLAS is kept in the list but its 471 figures are not shown while unregistered (471 is NEW YEAR's now)", async () => {
  const ui = loadPromotion("?promotion=merry-samplas&since=2026-12-17&until=2026-12-28", () => ({ ...summary, categoryNo: 471 }));
  await ui.renderPromotionSummaryView();
  assert.deepEqual(ui.calls, [], "no current-category request for MERRY");
  assert.match(ui.nodes["#promotionSelectorList"].innerHTML, /class="active" data-promotion-id="merry-samplas"/);
  assert.equal(ui.nodes["#promotionSummaryStatusBadgeText"].textContent, "미집계");
  assert.match(ui.nodes["#promotionSummaryStatusBanner"].innerHTML, /MERRY SAMPLAS 판매액은 미집계입니다[\s\S]*NEW YEAR 2027 기획전이 사용[\s\S]*집계하지 않습니다/);
  assert.doesNotMatch(ui.nodes["#promotionSummaryTierOne"].innerHTML, /원/);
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

// ---- STEP 03-D-E: registry-backed selector, badges, notices, panel and DIRECTOR writes ----
const reg = (id, name, root, status, startDate, endDate, collection = "COMPLETE") => ({ promotionId: id, name, rootCategoryNo: root, startDate, endDate, status, endOpen: !endDate,
  defaultPeriod: status === "PERIOD_UNCONFIRMED" ? { since: "2026-12-01", until: "2026-12-28", basis: "CURRENT_MONTH_PERIOD_UNCONFIRMED" }
    : status === "UPCOMING" ? { since: null, until: null, basis: "NOT_STARTED" } : { since: startDate, until: endDate && endDate < "2026-12-28" ? endDate : "2026-12-28", basis: "PROMOTION_PERIOD" },
  states: { period: startDate ? (endDate ? "CONFIRMED" : "END_UNCONFIRMED") : "UNCONFIRMED", membership: "OBSERVED", membershipHistoryFrom: "2026-12-28T00:00:00.000Z", collection } });
const LIST = [reg("merry-samplas-471", "MERRY SAMPLAS", 471, "ACTIVE", "2026-12-17", null), reg("new-year-2027-480", "NEW YEAR TEST", 480, "UPCOMING", "2027-01-01", "2027-01-10"),
  reg("online-garage-sale-425", "ONLINE GARAGE SALE", 425, "PERIOD_UNCONFIRMED", null, null), reg("old-sale-300", "OLD SALE", 300, "ENDED", "2026-11-01", "2026-11-30")];
const detailOf = (p, over = {}) => ({ promotion: { ...p, periodSource: p.startDate ? "DIRECTOR (Marketing OS)" : null, note: null, revision: 3 }, defaultPeriod: p.defaultPeriod, states: p.states,
  observation: { policy: { status: p.status, everyMs: 10800000, due: false, nextAt: "2026-12-28T09:00:00.000Z" }, observations: 3, completeObservations: 2, firstCompleteAt: "2026-12-28T00:00:00.000Z",
    lastCompleteAt: "2026-12-28T03:00:00.000Z", lastObservation: { at: "2026-12-28T06:00:00.000Z", completeness: "INCOMPLETE", errorCode: "COUNT_MISMATCH" }, currentProductCount: 120, currentConfirmed: false,
    changes: [{ productNo: "15001", categoryNo: 472, change: "REMOVED", after: "2026-12-28T00:00:00.000Z", by: "2026-12-28T03:00:00.000Z", confirmed: false }] },
  categories: [{ categoryNo: p.rootCategoryNo, parentNo: 1, name: p.name, depth: 0 }, { categoryNo: 472, parentNo: p.rootCategoryNo, name: "THE DINNER PARTY", depth: 1 }],
  banners: [{ bannerId: `pc:${p.rootCategoryNo}:MS1216W.png`, device: "pc", categoryNo: p.rootCategoryNo, creative: "MS1216W.png", firstSeenAt: "2026-12-28T00:00:00.000Z", lastSeenAt: "2026-12-28T00:00:00.000Z" },
    { bannerId: `mobile:${p.rootCategoryNo}:MS1216M.jpg`, device: "mobile", categoryNo: p.rootCategoryNo, creative: "MS1216M.jpg", firstSeenAt: "2026-12-28T00:00:00.000Z", lastSeenAt: "2026-12-28T00:00:00.000Z" }],
  resultSchedule: p.endDate ? [{ point: "CLOSE", dueDay: "2026-12-01" }] : [], results: [],
  collectionRuns: { membership: [{ kind: "MEMBERSHIP", startedAt: "2026-12-28T06:00:00.000Z", finishedAt: "2026-12-28T06:00:01.000Z", status: "FAILED", cafe24Calls: null, errorCode: "COUNT_MISMATCH" }], banners: [] }, ...over });
function registryOk(list = LIST, over = {}) {
  return (path) => {
    if (path === "/api/promotion-registry/promotions") return { ok: true, data: { promotions: list } };
    const p = list.find((x) => path.endsWith(`/${x.promotionId}`));
    return p ? { ok: true, data: detailOf(p, over[p.promotionId]) } : { ok: false, error: "PROMOTION_NOT_FOUND", data: null };
  };
}

test("registry: selector in registry order with status labels; a registered start date is the default period; badges and panel show period source, basis, collection", async () => {
  const ui = loadPromotion("", () => ({ ...summary, categoryNo: 471 }), { registry: registryOk() });
  await ui.renderPromotionSummaryView();
  const list = ui.nodes["#promotionSelectorList"].innerHTML;
  const order = ["MERRY SAMPLAS", "NEW YEAR TEST", "ONLINE GARAGE SALE", "OLD SALE"].map((n) => list.indexOf(n));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "ACTIVE, UPCOMING, PERIOD_UNCONFIRMED, ENDED");
  assert.match(list, /MERRY SAMPLAS <span class="muted">진행 중[\s\S]*시작 전[\s\S]*기간 미확인[\s\S]*종료/);
  assert.match(list, /OLD SALE[\s\S]*data-promotion-id="online-garage"[^>]*>ONLINE GARAGE<\/li>/, "unregistered built-in ONLINE GARAGE after the registered ones, without a status label");
  assert.equal((list.match(/MERRY SAMPLAS/g) || []).length, 1, "merry-samplas-471 is registered, so the built-in MERRY is not listed twice");
  assert.doesNotMatch(list, /이런/, "ended built-in stays out of the selector");
  assert.deepEqual(ui.calls, ["/api/promotion/471/summary?since=2026-12-17&until=2026-12-28&promotionId=merry-samplas-471"], "default: the promotion's own start date");
  assert.equal(ui.url.search, "?promotion=merry-samplas-471");
  assert.equal(ui.nodes["#promotionSummaryStatusBadgeText"].textContent, "진행 중");
  const meta = ui.nodes["#promotionRegistryMeta"].innerHTML;
  for (const text of ["기획전 기간 2026-12-17(시각 미확인) ~ 종료일 미정", "기간 출처 DIRECTOR (Marketing OS)", "소속 기준 기획전 소속 이력(주문 시점)", "마지막 수집 2026-12-28 03:00 UTC", "최근 수집 완료"]) assert.ok(meta.includes(text), text);
  const panel = ui.nodes["#promotionRegistryAdminBody"].innerHTML;
  for (const text of ["PC 배너", "pc:471:MS1216W.png", "MOBILE 배너", "mobile:471:MS1216M.jpg", "15001", "확인 대기", "COUNT_MISMATCH", "저장된 확정 성과 없음", "THE DINNER PARTY(472)", "신규 기획전 등록", "기간 수정 · MERRY SAMPLAS", "현재 상품 120개 (연속 확인 전)"]) assert.ok(panel.includes(text), text);
  assert.match(html, /<details id="promotionRegistryAdmin" class="section-block director-more">/, "collapsed by default (no open attribute)");
  assert.match(html, /기획전 유입 귀속 매출<\/span><strong class="promotion-unaggregated">미연결/);
});

test("registry states: ENDED without stored results is never shown as a confirmed result; UPCOMING, unconfirmed period and incomplete collection are spelled out", async () => {
  const cases = [
    ["old-sale-300", {}, /저장된 확정 성과\(CLOSE \/ D\+7 \/ D\+14\)가 없습니다[\s\S]*확정 성과가 아닙니다/, "/api/promotion/300/summary?since=2026-11-01&until=2026-11-30&promotionId=old-sale-300"],
    ["old-sale-300", { "old-sale-300": { results: [{ point: "CLOSE", metricBasis: "PROMOTION_PRODUCT_SALES", calcVersion: "v1", revision: 1, asOf: "2026-12-01T00:00:00Z", periodSince: "2026-11-01", periodUntil: "2026-11-30", completeness: "COMPLETE", unverified: [], payload: {} }] } }, /저장된 확정 성과는 관리 상세/, null],
    ["new-year-2027-480", {}, /시작 전 기획전입니다\(시작일 2027-01-01\)/, "/api/promotion/480/summary?since=2026-12-01&until=2026-12-28&promotionId=new-year-2027-480"],
    ["online-garage-sale-425", {}, /운영 기간이 확정되지 않아 판매액을 집계하지 않습니다/, "/api/promotion/425/summary?since=2026-12-01&until=2026-12-28&promotionId=online-garage-sale-425"]
  ];
  for (const [id, over, notice, call] of cases) {
    const ui = loadPromotion(`?promotion=${id}`, () => summary, { registry: registryOk(LIST, over) });
    await ui.renderPromotionSummaryView();
    assert.match(ui.nodes["#promotionRegistryNotice"].innerHTML, notice, id);
    if (call) assert.deepEqual(ui.calls, [call], id);
  }
  const incomplete = LIST.map((p) => (p.promotionId === "merry-samplas-471" ? { ...p, states: { ...p.states, collection: "INCOMPLETE" } } : p));
  const ui = loadPromotion("?promotion=merry-samplas-471", () => summary, { registry: registryOk(incomplete) });
  await ui.renderPromotionSummaryView();
  assert.match(ui.nodes["#promotionRegistryNotice"].innerHTML, /최근 수집 불완전/);
  assert.match(ui.nodes["#promotionRegistryMeta"].innerHTML, /최근 수집 불완전/);
});

test("registry: STORE_UNAVAILABLE and an empty registry both keep the built-in list; auth, network and server errors show an error", async () => {
  const fallback = loadPromotion("", () => summary);
  await fallback.renderPromotionSummaryView();
  assert.match(fallback.nodes["#promotionSelectorList"].innerHTML, /ONLINE GARAGE[\s\S]*MERRY SAMPLAS/);
  assert.match(fallback.nodes["#promotionRegistryNotice"].innerHTML, /기획전 원장 미생성/);
  assert.match(fallback.nodes["#promotionRegistryAdminBody"].innerHTML, /STORE_UNAVAILABLE/);
  assert.deepEqual(fallback.calls, ["/api/promotion/425/summary?since=2026-12-01&until=2026-12-28"]);

  const empty = loadPromotion("", () => summary, { registry: () => ({ ok: true, data: { promotions: [] } }) });
  await empty.renderPromotionSummaryView();
  assert.deepEqual(empty.calls, ["/api/promotion/425/summary?since=2026-12-01&until=2026-12-28"], "same built-in request as without a store (no promotionId)");
  assert.match(empty.nodes["#promotionSelectorList"].innerHTML, /ONLINE GARAGE[\s\S]*MERRY SAMPLAS/);
  assert.doesNotMatch(empty.nodes["#promotionSelectorList"].innerHTML, /<span class="muted">/, "no registry status label on a built-in entry");
  assert.match(empty.nodes["#promotionRegistryNotice"].innerHTML, /기획전 원장 미등록/);
  assert.match(empty.nodes["#promotionRegistryAdminBody"].innerHTML, /신규 기획전 등록/);
  assert.doesNotMatch(empty.nodes["#promotionRegistryAdminBody"].innerHTML, /상세를 불러오는 중|기간 수정 ·/, "no registry detail or period edit for a built-in entry");
  assert.match(empty.nodes["#promotionSummaryTierOne"].innerHTML, /400,000원/, "ONLINE GARAGE figures as before");

  for (const answer of [{ ok: false, error: "UNAUTHORIZED", data: null }, { error: "응답 지연" }, { ok: false, error: "INTERNAL_ERROR", data: null }, { ok: false, error: "STORE_SCHEMA_MISMATCH", data: null }, { ok: true, data: {} }]) {
    const ui = loadPromotion("?promotion=online-garage", () => summary, { registry: () => answer });
    await ui.renderPromotionSummaryView();
    assert.deepEqual(ui.calls, [], JSON.stringify(answer));
    assert.match(ui.nodes["#promotionSummaryStatusBanner"].innerHTML, /기획전 목록을 불러오지 못했습니다[\s\S]*기존 목록으로 대체하지 않습니다/);
    assert.doesNotMatch(ui.nodes["#promotionSelectorList"].innerHTML, /ONLINE GARAGE/);
    assert.match(ui.nodes["#promotionRegistryAdminBody"].innerHTML, /등록·수정을 할 수 없습니다/);
  }
});
test("registry: an old ?promotion= link follows its explicit registry id, never the category number, and keeps the URL and the date filter", async () => {
  // online-garage-sale-425 shares category 425 but is another promotion: the old link keeps the built-in ONLINE GARAGE.
  const other = loadPromotion("?promotion=online-garage&since=2026-12-05&until=2026-12-20", () => summary, { registry: registryOk() });
  await other.renderPromotionSummaryView();
  assert.deepEqual(other.calls, ["/api/promotion/425/summary?since=2026-12-05&until=2026-12-20"], "built-in request, no promotionId");
  assert.equal(other.nodes["#promotionSummaryName"].textContent, "ONLINE GARAGE");
  assert.match(other.nodes["#promotionSelectorList"].innerHTML, /class="active" data-promotion-id="online-garage"/);
  // Registered under the id the registry derives (online-garage-425): the old link opens it, URL unchanged.
  const garage = { ...reg("online-garage-425", "ONLINE GARAGE", 425, "PERIOD_UNCONFIRMED", null, null), operationType: "EVERGREEN" };
  const ui = loadPromotion("?promotion=online-garage&since=2026-12-05&until=2026-12-20", () => summary, { registry: registryOk([...LIST, garage]) });
  await ui.renderPromotionSummaryView();
  assert.deepEqual(ui.calls, ["/api/promotion/425/summary?since=2026-12-05&until=2026-12-20&promotionId=online-garage-425"]);
  assert.equal(ui.url.search, "?promotion=online-garage&since=2026-12-05&until=2026-12-20", "URL unchanged");
  assert.match(ui.nodes["#promotionSelectorList"].innerHTML, /class="active" data-promotion-id="online-garage-425"/);
  assert.equal((ui.nodes["#promotionSelectorList"].innerHTML.match(/>ONLINE GARAGE </g) || []).length, 1, "listed once (registered), not again as a built-in");
  const own = loadPromotion("?promotion=merry-samplas-471&since=2026-12-20&until=2026-12-25", () => summary, { registry: registryOk() });
  await own.renderPromotionSummaryView();
  assert.deepEqual(own.calls, ["/api/promotion/471/summary?since=2026-12-20&until=2026-12-25&promotionId=merry-samplas-471"], "a date filter in the URL wins over the registered period");
});
test("DIRECTOR writes: preview first, then an explicit confirm of the previewed payload; warnings need the checkbox; one request at a time", async () => {
  const answers = [];
  const post = async (path, payload) => answers.shift()?.(path, payload) ?? { error: "unexpected" };
  const list = [...LIST];
  const ui = loadPromotion("?promotion=merry-samplas-471", () => summary, { registry: (path) => registryOk(list)(path), post });
  await ui.renderPromotionSummaryView();
  const set = (values) => { for (const [id, v] of Object.entries(values)) ui.nodes[`#${id}`].value = v; };
  set({ prRegName: "MERRY TWO", prRegCategory: "471", prRegStart: "2026-12-20", prRegEnd: "2026-12-31", prRegNote: "" });
  const warn = [{ code: "SAME_CATEGORY_PERIOD_OVERLAP", promotionId: "merry-samplas-471", name: "MERRY SAMPLAS", startDate: "2026-12-17", endDate: null }];
  const previewData = { ...detailOf({ ...LIST[0], promotionId: "merry-two-471", name: "MERRY TWO", startDate: "2026-12-20", endDate: "2026-12-31" }), cafe24Category: { root: { categoryNo: 471, name: "MERRY SAMPLAS" }, children: [] }, warnings: warn, previewToken: "t1" };
  answers.push(() => ({ ok: true, preview: true, data: previewData }));
  await ui.promotionRegistryAction("confirm-register");
  assert.equal(ui.posts.length, 0, "no confirm without a preview");
  await ui.promotionRegistryAction("preview-register");
  assert.deepEqual(ui.posts[0], ["/api/promotion-registry/promotions", { name: "MERRY TWO", rootCategoryNo: 471, startDate: "2026-12-20", endDate: "2026-12-31", note: "", operationType: "FIXED_PERIOD",
    startTime: "", endTime: "", endState: "OPEN" }]); // STEP 02-F-R-4: no time entered = date only (sent empty, never a made-up time)
  const panel = ui.nodes["#promotionRegistryAdminBody"].innerHTML;
  assert.match(panel, /미리보기 · 아직 저장되지 않았습니다[\s\S]*merry-two-471[\s\S]*같은 카테고리·기간 중첩[\s\S]*id="prAcknowledge"[\s\S]*위 내용으로 등록/);
  // Confirm without the checkbox: the server refuses; the preview stays for a second try.
  answers.push(() => ({ ok: false, error: "WARNINGS_NOT_ACKNOWLEDGED", preview: true, data: previewData }));
  await ui.promotionRegistryAction("confirm-register");
  assert.deepEqual(ui.posts[1][1], { name: "MERRY TWO", rootCategoryNo: 471, startDate: "2026-12-20", endDate: "2026-12-31", note: "", operationType: "FIXED_PERIOD", startTime: "", endTime: "", endState: "OPEN", previewToken: "t1", confirm: true });
  assert.match(ui.nodes["#promotionRegistryAdminBody"].innerHTML, /경고 확인란을 선택한 뒤 다시 확정하세요/);
  ui.nodes["#prAcknowledge"].checked = true;
  let release;
  answers.push(() => new Promise((r) => { release = () => { list.push(reg("merry-two-471", "MERRY TWO", 471, "ACTIVE", "2026-12-20", "2026-12-31")); r({ ok: true, preview: false, data: previewData }); }; }));
  const first = ui.promotionRegistryAction("confirm-register");
  await ui.promotionRegistryAction("confirm-register"); // double click while the first is in flight
  assert.equal(ui.posts.length, 3, "the second click sent nothing");
  assert.equal(ui.posts[2][1].acknowledgeWarnings, true);
  release();
  await first;
  assert.equal(ui.url.search, "?promotion=merry-two-471", "the new promotion is selected");
  assert.ok(ui.registryCalls.filter((p) => p === "/api/promotion-registry/promotions").length >= 2, "list reloaded after the write");
  assert.match(ui.nodes["#promotionRegistryAdminBody"].innerHTML, /등록 완료: MERRY TWO \(merry-two-471/);
});

test("DIRECTOR period edit sends the revision it showed; a revision conflict reloads and says so", async () => {
  const answers = [];
  const ui = loadPromotion("?promotion=merry-samplas-471", () => summary, { registry: registryOk(), post: async (path, payload) => answers.shift()(path, payload) });
  await ui.renderPromotionSummaryView();
  ui.nodes["#prPerStart"].value = "2026-12-17";
  ui.nodes["#prPerEnd"].value = "2026-12-31";
  answers.push(() => ({ ok: true, preview: true, data: { ...detailOf({ ...LIST[0], endDate: "2026-12-31" }), before: { ...LIST[0], revision: 3 }, warnings: [], previewToken: "p1" } }));
  await ui.promotionRegistryAction("preview-period");
  assert.deepEqual(ui.posts[0], ["/api/promotion-registry/promotions/merry-samplas-471/period", { startDate: "2026-12-17", endDate: "2026-12-31", expectedRevision: 3, startTime: "", endTime: "", endState: "OPEN" }]);
  assert.match(ui.nodes["#promotionRegistryAdminBody"].innerHTML, /변경 전 기간[\s\S]*2026-12-17\(시각 미확인\) ~ 종료일 미정[\s\S]*2026-12-17\(시각 미확인\) ~ 2026-12-31\(시각 미확인\)[\s\S]*위 기간으로 수정/);
  answers.push(() => ({ ok: false, error: "REVISION_CONFLICT", message: "changed" }));
  await ui.promotionRegistryAction("confirm-period");
  assert.deepEqual(ui.posts[1][1], { startDate: "2026-12-17", endDate: "2026-12-31", expectedRevision: 3, startTime: "", endTime: "", endState: "OPEN", previewToken: "p1", confirm: true });
  assert.match(ui.nodes["#promotionRegistryAdminBody"].innerHTML, /다른 곳에서 먼저 수정했습니다[\s\S]*REVISION_CONFLICT/);
  assert.doesNotMatch(ui.nodes["#promotionRegistryAdminBody"].innerHTML, /위 기간으로 수정/, "the stale preview is gone");
  const code = piBlock.replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /DELETE|localStorage|sessionStorage/, "no delete, no browser storage");
});

// ---- STEP 03-D-E-F: a stale preview is replaced, never resent; old links with 2+ promotions on one category ask the user ----
test("DIRECTOR writes: a 409 with a fresh preview voids the old approval, shows the new warnings with an unchecked box and the new token, and sends nothing by itself", async () => {
  const answers = [];
  const ui = loadPromotion("?promotion=merry-samplas-471", () => summary, { registry: registryOk(), post: async (path, payload) => answers.shift()(path, payload) });
  await ui.renderPromotionSummaryView();
  const set = (values) => { for (const [id, v] of Object.entries(values)) ui.nodes[`#${id}`].value = v; };
  set({ prRegName: "MERRY TWO", prRegCategory: "471", prRegStart: "2026-12-20", prRegEnd: "2026-12-31", prRegNote: "" });
  const w1 = { code: "SAME_CATEGORY_PERIOD_OVERLAP", promotionId: "merry-samplas-471", name: "MERRY SAMPLAS", startDate: "2026-12-17", endDate: null };
  const w2 = { code: "SAME_CATEGORY_PERIOD_OVERLAP", promotionId: "merry-three-471", name: "MERRY THREE", startDate: "2026-12-22", endDate: "2026-12-30" };
  const shown = (warnings, previewToken) => ({ ...detailOf({ ...LIST[0], promotionId: "merry-two-471", name: "MERRY TWO", startDate: "2026-12-20", endDate: "2026-12-31" }), cafe24Category: { root: { categoryNo: 471, name: "MERRY SAMPLAS" }, children: [] }, warnings, previewToken });
  answers.push(() => ({ ok: true, preview: true, data: shown([w1], "old") }));
  await ui.promotionRegistryAction("preview-register");
  ui.nodes["#prAcknowledge"].checked = true;
  answers.push(() => ({ ok: false, error: "PREVIEW_MISMATCH", preview: true, data: shown([w1, w2], "new") }));
  await ui.promotionRegistryAction("confirm-register");
  assert.equal(ui.posts.length, 2, "no automatic resend");
  assert.deepEqual([ui.posts[1][1].previewToken, ui.posts[1][1].acknowledgeWarnings], ["old", true]);
  const panel = ui.nodes["#promotionRegistryAdminBody"].innerHTML;
  assert.match(panel, /미리보기 이후 경고·입력·리비전이 바뀌었습니다[\s\S]*PREVIEW_MISMATCH/);
  assert.match(panel, /경고 2건[\s\S]*MERRY THREE \(merry-three-471/, "the new warning is shown");
  assert.match(panel, /<input type="checkbox" id="prAcknowledge">/, "the box is rendered unchecked");
  assert.equal(ui.promotionRegistry.pending.token, "new");
  ui.nodes["#prAcknowledge"].checked = false; // a re-render resets the real checkbox; the stub keeps its old value
  answers.push(() => ({ ok: false, error: "WARNINGS_NOT_ACKNOWLEDGED", preview: true, data: shown([w1, w2], "new") }));
  await ui.promotionRegistryAction("confirm-register");
  assert.deepEqual([ui.posts[2][1].previewToken, "acknowledgeWarnings" in ui.posts[2][1]], ["new", false], "confirming the new preview needs the box again");
  // PREVIEW_REQUIRED (e.g. a server restart) also brings a fresh preview; other errors drop the preview.
  answers.push(() => ({ ok: false, error: "PREVIEW_REQUIRED", preview: true, data: shown([w1, w2], "newer") }));
  await ui.promotionRegistryAction("confirm-register");
  assert.equal(ui.promotionRegistry.pending.token, "newer");
  answers.push(() => ({ ok: false, error: "CATEGORY_NOT_FOUND", data: null }));
  await ui.promotionRegistryAction("confirm-register");
  assert.equal(ui.promotionRegistry.pending, null);
  assert.doesNotMatch(ui.nodes["#promotionRegistryAdminBody"].innerHTML, /위 내용으로 등록/);
});

test("STEP 02-F-R-2: MERRY and NEW YEAR share 471 but stay apart; an unknown id is reported, never replaced by the first promotion", async () => {
  const both = [reg("merry-samplas-471", "MERRY SAMPLAS", 471, "ACTIVE", "2026-12-17", null), reg("new-year-2027-471", "NEW YEAR 2027", 471, "ACTIVE", "2026-12-31", null),
    { ...reg("online-garage-425", "ONLINE GARAGE", 425, "PERIOD_UNCONFIRMED", null, null), operationType: "EVERGREEN" }];
  const merry = loadPromotion("?promotion=merry-samplas&since=2026-12-17&until=2026-12-28", () => summary, { registry: registryOk(both) });
  await merry.renderPromotionSummaryView();
  assert.deepEqual(merry.calls, ["/api/promotion/471/summary?since=2026-12-17&until=2026-12-28&promotionId=merry-samplas-471"], "the old MERRY link opens MERRY, no chooser");
  assert.equal(merry.nodes["#promotionSummaryName"].textContent, "MERRY SAMPLAS");
  const list = merry.nodes["#promotionSelectorList"].innerHTML;
  assert.match(list, /data-promotion-id="merry-samplas-471"[\s\S]*data-promotion-id="new-year-2027-471"/);
  assert.equal((list.match(/MERRY SAMPLAS/g) || []).length, 1);
  const year = loadPromotion("?promotion=new-year-2027-471", () => summary, { registry: registryOk(both) });
  await year.renderPromotionSummaryView();
  assert.ok(year.calls.every((c) => c.includes("promotionId=new-year-2027-471")), "NEW YEAR is read by its own id, never as MERRY");
  assert.equal(year.nodes["#promotionSummaryName"].textContent, "NEW YEAR 2027");
  for (const [search, registry] of [["?promotion=no-such-promotion", NO_STORE], ["?promotion=no-such-promotion", registryOk(both)], ["?promotion=merry-samplas-999", () => ({ ok: true, data: { promotions: [] } })]]) {
    const ui = loadPromotion(search, () => summary, { registry });
    await ui.renderPromotionSummaryView();
    assert.deepEqual(ui.calls, [], search);
    assert.equal(ui.url.search, search, "URL unchanged, not moved to ONLINE GARAGE");
    assert.equal(ui.nodes["#promotionSummaryName"].textContent, "기획전을 찾을 수 없습니다");
    assert.match(ui.nodes["#promotionSummaryStatusBanner"].innerHTML, /찾을 수 없습니다[\s\S]*다른 기획전으로 바꾸어 표시하지 않습니다/);
    assert.doesNotMatch(ui.nodes["#promotionSelectorList"].innerHTML, /class="active"/);
  }
  const irun = loadPromotion("?promotion=irun-ssb", () => summary, { registry: registryOk(both) });
  await irun.renderPromotionSummaryView();
  assert.deepEqual(irun.calls, []);
  assert.equal(irun.nodes["#promotionSummaryName"].textContent, "이런 ㅅㅂ", "not ONLINE GARAGE");
});
test("STEP 02-B: a registered promotion shows the history basis, each basis amount, unverified sales apart, reuse and the clipped period", async () => {
  const history = { ...summary, categoryNo: 471, promotionId: "merry-samplas-471",
    period: { requested: { since: "2026-12-15", until: "2026-12-28" }, promotion: { startDate: "2026-12-17", endDate: "2026-12-28" }, effective: { since: "2026-12-17", until: "2026-12-28" } },
    productSales: { status: "PARTIAL", amount: null, confirmedSubtotal: 400000, unverified: ["MEMBERSHIP_UNVERIFIED_ITEMS"],
      byBasis: { OBSERVED_HISTORY: { amount: 300000, quantity: 3, orderCount: 2 }, RESTORED_EVIDENCE: { amount: 100000, quantity: 1, orderCount: 1 }, UNVERIFIED: { amount: 50000, quantity: 1, productNos: ["9"] } } },
    membership: { basis: "REGISTERED_HISTORY", source: "promotion_registry", successor: { promotionId: "new-year-2027-471", name: "NEW YEAR 2027", startDate: "2027-01-01" }, ignoredObservations: 2,
      evidence: { sourceName: "selection sheet", memberCount: 120, importedAt: "2027-01-02T00:00:00.000Z" }, segments: [{ kind: "BEFORE_FIRST_OBSERVATION" }, { kind: "BETWEEN_OBSERVATIONS" }] } };
  const ui = loadPromotion("?promotion=merry-samplas-471&since=2026-12-15&until=2026-12-28", () => history, { registry: registryOk() });
  await ui.renderPromotionSummaryView();
  const note = ui.nodes["#promotionSummaryBasisNote"].textContent;
  for (const text of ["기획전 상품 소속 이력(주문 시점 소속)", "현재 카테고리로 대체하지 않습니다", "운영 기간(2026-12-17 ~ 2026-12-28) 밖의 주문은 제외", "관측 이력 300,000원 · 복원 근거 100,000원",
    "소속 미확인 판매 50,000원(1개, 확정 실적 제외)", "복원 근거: selection sheet (120개", "NEW YEAR 2027(2027-01-01 시작)", "관측 2건 제외", "첫 관측 전", "취소·반품은 조회 시점 상태"]) assert.ok(note.includes(text), text);
  assert.equal(ui.nodes["#promotionSummaryPeriodBadge"].textContent, "집계 2026-12-17 ~ 2026-12-28");
});

test("STEP 02-B-R: an EVERGREEN promotion keeps the current-category view and says its past membership is not preserved", async () => {
  const garage = { ...reg("online-garage-sale-425", "ONLINE GARAGE SALE", 425, "PERIOD_UNCONFIRMED", null, null), operationType: "EVERGREEN" };
  const ui = loadPromotion("?promotion=online-garage-sale-425", () => summary, { registry: registryOk([garage]) });
  await ui.renderPromotionSummaryView();
  assert.deepEqual(ui.calls, ["/api/promotion/425/summary?since=2026-12-01&until=2026-12-28&promotionId=online-garage-sale-425"]);
  assert.ok(ui.nodes["#promotionRegistryMeta"].innerHTML.includes("상시 운영형 · 소속 기준 조회 시점 Cafe24 카테고리(과거 소속 미보존)"));
  assert.doesNotMatch(ui.nodes["#promotionRegistryMeta"].innerHTML, /기획전 소속 이력/);
  assert.match(ui.nodes["#promotionRegistryNotice"].innerHTML + ui.nodes["#promotionRegistryNotice"].textContent, /상시 운영형입니다[\s\S]*과거 소속 이력은 보존되지 않습니다/);
  assert.doesNotMatch(ui.nodes["#promotionRegistryNotice"].innerHTML + ui.nodes["#promotionRegistryNotice"].textContent, /집계하지 않습니다/);
  assert.match(ui.nodes["#promotionSummaryBasisNote"].textContent, /조회 시점의 Cafe24 카테고리 소속 상품/, "the existing current-category basis text, unchanged");
  assert.match(ui.nodes["#promotionSummaryTierOne"].innerHTML, /400,000원/, "same sales figure as before");
});

test("STEP 02-B-R-2: the registration form offers the operation type (FIXED_PERIOD by default) with each basis explained; EVERGREEN is sent and shown in the preview", async () => {
  assert.match(js, /<select id="prRegType"><option value="FIXED_PERIOD" selected>기간 한정형 \(FIXED_PERIOD\)<\/option><option value="EVERGREEN">상시 운영형 \(EVERGREEN\)<\/option><\/select>/);
  const posts = [];
  const garage = { ...detailOf({ ...LIST[2], promotionId: "garage-two-425", name: "GARAGE TWO" }), cafe24Category: { root: { categoryNo: 425, name: "ONLINE GARAGE" }, children: [] }, warnings: [], previewToken: "t1" };
  garage.promotion.operationType = "EVERGREEN";
  const ui = loadPromotion("?promotion=merry-samplas-471", () => summary, { registry: registryOk(), post: async (path, payload) => { posts.push(payload); return { ok: true, preview: true, data: garage }; } });
  await ui.renderPromotionSummaryView();
  const panel = ui.nodes["#promotionRegistryAdminBody"].innerHTML;
  for (const text of ["운영 유형", "기간 한정형: 운영 기간 안의 주문을 주문 시점의 상품 소속 이력으로 집계합니다", "상시 운영형: 조회 시점 Cafe24 카테고리 소속으로 집계하며, 과거 상품 소속은 보존하지 않습니다", "운영 유형은 등록 후 바꿀 수 없습니다"]) assert.ok(panel.includes(text), text);
  for (const [id, v] of Object.entries({ prRegName: "GARAGE TWO", prRegCategory: "425", prRegStart: "", prRegEnd: "", prRegNote: "", prRegType: "EVERGREEN" })) ui.nodes[`#${id}`].value = v;
  await ui.promotionRegistryAction("preview-register");
  assert.equal(posts[0].operationType, "EVERGREEN");
  assert.match(ui.nodes["#promotionRegistryAdminBody"].innerHTML, /운영 유형<\/td><td>상시 운영형 \(EVERGREEN\)[\s\S]*과거 상품 소속은 보존하지 않습니다/);
  ui.nodes["#prRegType"].value = "";
  await ui.promotionRegistryAction("preview-register");
  assert.equal(posts[1].operationType, "FIXED_PERIOD", "no choice sends the default");
});

// ---- STEP 02-F-R-4: exact times, end state, relations, per-reason unverified sales ----
test("STEP 02-F-R-4: an ended promotion with an unknown end reads 종료 · 종료 시각 미확인 (never active); dates without a time say so; times are KST", async () => {
  const merry = { ...reg("merry-samplas-471", "MERRY SAMPLAS", 471, "ENDED", "2026-12-17", null), endState: "ENDED_TIME_UNCONFIRMED", operationState: "ENDED_TIME_UNCONFIRMED", operationType: "FIXED_PERIOD" };
  const ny = { ...reg("new-year-2027-471", "NEW YEAR 2027", 471, "ACTIVE", "2026-12-31", null), startAt: "2026-12-31T04:00:00.000Z", endState: "OPEN", operationState: "OPEN", operationType: "FIXED_PERIOD" };
  const relations = [{ promotionId: "new-year-2027-471", name: "NEW YEAR 2027", relation: "UNVERIFIED", revision: 5, source: null, confirmedBy: null, confirmedAt: null }];
  const ui = loadPromotion("?promotion=merry-samplas-471", () => summary, { registry: registryOk([ny, merry], { "merry-samplas-471": { relations } }) });
  await ui.renderPromotionSummaryView();
  assert.match(ui.nodes["#promotionSelectorList"].innerHTML, /MERRY SAMPLAS <span class="muted">종료 · 종료 시각 미확인<\/span>/);
  assert.match(ui.nodes["#promotionSelectorList"].innerHTML, /NEW YEAR 2027 <span class="muted">진행 중<\/span>/);
  assert.equal(ui.nodes["#promotionSummaryStatusBadgeText"].textContent, "종료 · 종료 시각 미확인");
  const meta = ui.nodes["#promotionRegistryMeta"].innerHTML;
  assert.ok(meta.includes("기획전 기간 2026-12-17(시각 미확인) ~ 종료(종료 시각 미확인)"), meta);
  const notice = ui.nodes["#promotionRegistryNotice"].innerHTML;
  assert.match(notice, /NEW YEAR 2027과의 관계가 확인되지 않았습니다/);
  assert.match(notice, /종료 시각이 확인되지 않았습니다/);
  const panel = ui.nodes["#promotionRegistryAdminBody"].innerHTML;
  assert.match(panel, /<input type="time" id="prPerStartTime" value="">/, "no time invented for a date-only start");
  assert.match(panel, /<option value="ENDED_TIME_UNCONFIRMED" selected>종료 · 종료 시각 미확인<\/option>/);
  assert.match(panel, /같은 카테고리 기획전 관계 · MERRY SAMPLAS[\s\S]*관계 미확인 \(UNVERIFIED\)/);
  const nyUi = loadPromotion("?promotion=new-year-2027-471&since=2026-12-20&until=2026-12-28", () => summary, { registry: registryOk([ny, merry]) });
  await nyUi.renderPromotionSummaryView();
  assert.ok(nyUi.nodes["#promotionRegistryMeta"].innerHTML.includes("2026-12-31 13:00 KST ~ 종료일 미정"));
  assert.match(nyUi.nodes["#promotionRegistryAdminBody"].innerHTML, /<input type="time" id="prPerStartTime" value="13:00">/);
});

test("STEP 02-F-R-4: relation preview sends both revisions and the source; the confirm resends only the previewed payload with its token", async () => {
  const merry = { ...reg("merry-samplas-471", "MERRY SAMPLAS", 471, "ENDED", "2026-12-17", null), endState: "ENDED_TIME_UNCONFIRMED", operationState: "ENDED_TIME_UNCONFIRMED", operationType: "FIXED_PERIOD" };
  const ny = { ...reg("new-year-2027-471", "NEW YEAR 2027", 471, "ACTIVE", "2026-12-31", null), startAt: "2026-12-31T04:00:00.000Z", operationType: "FIXED_PERIOD" };
  const relations = [{ promotionId: "new-year-2027-471", name: "NEW YEAR 2027", relation: "UNVERIFIED", revision: 5 }];
  const answers = [];
  const ui = loadPromotion("?promotion=merry-samplas-471", () => summary, { registry: registryOk([ny, merry], { "merry-samplas-471": { relations } }), post: async (path, payload) => answers.shift()(path, payload) });
  await ui.renderPromotionSummaryView();
  Object.assign(ui.nodes["#prRelOther"], { value: "new-year-2027-471" });
  Object.assign(ui.nodes["#prRelType"], { value: "REUSED" });
  Object.assign(ui.nodes["#prRelSuccessor"], { value: "other" });
  Object.assign(ui.nodes["#prRelSource"], { value: "온라인 MD 확인 (테스트)" });
  const after = [{ ...relations[0], relation: "REUSED", role: "SUCCESSOR", source: "온라인 MD 확인 (테스트)" }];
  answers.push(() => ({ ok: true, preview: true, data: { ...detailOf(merry), relations: after, relationBefore: "UNVERIFIED", related: { promotionId: "new-year-2027-471", name: "NEW YEAR 2027" }, warnings: [], previewToken: "r1" } }));
  await ui.promotionRegistryAction("preview-relation");
  assert.deepEqual(ui.posts[0], ["/api/promotion-registry/promotions/merry-samplas-471/relation",
    { relatedId: "new-year-2027-471", relation: "REUSED", successorId: "new-year-2027-471", source: "온라인 MD 확인 (테스트)", expectedRevision: 3, relatedExpectedRevision: 5 }]);
  const html = ui.nodes["#promotionRegistryAdminBody"].innerHTML;
  assert.match(html, /변경 전 관계[\s\S]*관계 미확인[\s\S]*변경 후 관계[\s\S]*카테고리 재사용 \(REUSED\)[\s\S]*후속 기획전[\s\S]*NEW YEAR 2027[\s\S]*귀속 상한이 됩니다[\s\S]*위 관계로 확정/);
  answers.push(() => ({ ok: true, preview: false, data: { ...detailOf(merry), relations: after } }));
  await ui.promotionRegistryAction("confirm-relation");
  assert.deepEqual(ui.posts[1][1], { ...ui.posts[0][1], previewToken: "r1", confirm: true });
});

test("STEP 02-F-R-4: the basis note lists unverified sales by reason, the attribution cap apart from the end, last read and order basis", async () => {
  const history = { ...summary, categoryNo: 471, promotionId: "merry-samplas-471", ordersBasis: "CACHE", ordersReadAt: null,
    period: { requested: { since: "2026-12-15", until: "2027-01-02" }, promotion: { startDate: "2026-12-17", endDate: null }, effective: { since: "2026-12-17", until: "2026-12-31" },
      attributionCap: { at: "2026-12-31T04:00:00.000Z", precision: "TIME", basis: "REUSED_SUCCESSOR_START" }, confirmedFrom: "2026-12-17T15:00:00.000Z", confirmedUntil: "2026-12-31T04:00:00.000Z" },
    relations: [{ promotionId: "x-471", name: "X", relation: "INDEPENDENT" }],
    productSales: { status: "PARTIAL", amount: null, confirmedSubtotal: 65800, unverified: ["BOUNDARY_UNCONFIRMED", "RELATION_UNVERIFIED"],
      byBasis: { OBSERVED_HISTORY: { amount: 0, quantity: 0, orderCount: 0 }, RESTORED_EVIDENCE: { amount: 65800, quantity: 2, orderCount: 2 },
        UNVERIFIED: { amount: 13000, quantity: 2, productNos: ["1"], byReason: { BOUNDARY_UNCONFIRMED: { amount: 3000, quantity: 1, orderCount: 1 }, RELATION_UNVERIFIED: { amount: 10000, quantity: 1, orderCount: 1 }, END_TIME_UNCONFIRMED: { amount: 0, quantity: 0, orderCount: 0 } } } } },
    membership: { basis: "REGISTERED_HISTORY", lastCompleteAt: null, segments: [] } };
  const ui = loadPromotion("?promotion=merry-samplas-471&since=2026-12-15&until=2026-12-28", () => history, { registry: registryOk() });
  await ui.renderPromotionSummaryView();
  const note = ui.nodes["#promotionSummaryBasisNote"].textContent;
  for (const text of ["미확정 사유별(각 판매는 한 사유에만): 경계 날짜만 확인 3,000원(1개) · 기획전 관계 미확인 10,000원(1개)", "귀속 상한: 2026-12-31 13:00 KST", "종료일과는 별개",
    "독립 운영 기획전(X)", "순매출로 합산하지 않습니다", "마지막 완전 소속 관측: 없음", "주문 기준: CACHE(저장 시각 미확인)"]) assert.ok(note.includes(text), text);
  assert.ok(!note.includes("종료 시각 미확인 0원"), "a reason with no sale is not listed");
  assert.match(ui.nodes["#promotionSummaryTierOne"].innerHTML, /부분 확인/, "never a total while anything is unverified");
});
