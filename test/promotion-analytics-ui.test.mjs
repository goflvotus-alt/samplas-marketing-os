// PROMOTION ANALYTICS STEP 5-C: dashboard UI. The view code is taken from the page script and run with a stub
// fetch and a minimal DOM, so no browser is needed. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const js = fs.readFileSync(new URL("../outputs/samplas-marketing-os.js", import.meta.url), "utf8");
const html = fs.readFileSync(new URL("../outputs/samplas-marketing-os.html", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../outputs/samplas-marketing-os.css", import.meta.url), "utf8");

const START = "// ---- PROMOTION ANALYTICS (STEP 5-C)";
const END = "// STEP65-3/STEP65-4: Promotion Intelligence.";
const block = js.slice(js.indexOf(START), js.indexOf(END));
const escSource = js.slice(js.indexOf("function esc(value)"), js.indexOf("}", js.indexOf("function esc(value)")) + 1);

function node(id) {
  return { id, innerHTML: "", textContent: "", hidden: false, disabled: false, className: "", value: "", dataset: {}, attrs: {},
    listeners: {}, classList: { toggle() {} }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(t, f) { this.listeners[t] = f; } };
}

function load(respond) {
  const nodes = Object.fromEntries(["paCampaignSelect", "paCampaignName", "paHeaderMeta", "paStatusBanner", "paRefreshButton"].map((id) => [`#${id}`, node(id)]));
  const tabs = ["Overview", "Coupon", "CRM", "History"].map((t) => Object.assign(node(t), { dataset: { paTab: t } }));
  const panels = ["Overview", "Coupon", "CRM", "History"].map((t) => Object.assign(node(t), { dataset: { paPanel: t } }));
  const calls = [];
  const fetchWithOperatorSession = (url, init) => { calls.push(url); return respond(url, init); };
  const $ = (s) => nodes[s] || null;
  const $$ = (s) => (s === "[data-pa-tab]" ? tabs : s === "[data-pa-panel]" ? panels : []);
  const api = new Function("fetchWithOperatorSession", "$", "$$", `${escSource}\n${block}\nreturn { paState, paRender, paSelectCampaign, paRefreshObservation, renderPromotionAnalyticsView, paOverviewHtml, paCouponHtml, paCrmHtml, paHistoryHtml, paHeaderHtml, paObservationVerdict, paContext, paShow, paRate, paCount };`)(fetchWithOperatorSession, $, $$);
  return { ...api, nodes, tabs, panels, calls };
}

const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
const campaign = (id, status, extra = {}) => ({ campaignId: id, campaignName: `NAME ${id}`, campaignType: "CRM_CONVERSION", campaignStatus: status,
  campaignStartAt: "2026-12-01T01:00:00.000Z", campaignEndAt: "2027-03-01T01:00:00.000Z",
  audienceSummary: { audienceStatus: "IMPORTED", issuedCouponCount: 5, uniqueCustomerCount: 5, testIssueCount: 1, excludedIssueCount: 0 }, ...extra });
const detail = (id, baselineStatus = "STORED") => ({ campaign: campaign(id, "ACTIVE"), coupons: [{ couponNo: "7000000000000000001", terms: { name: "T", benefit: { percent: "10.00" } } }],
  audienceSummary: campaign(id).audienceSummary,
  baseline: { status: baselineStatus, completeness: baselineStatus === "STORED" ? "COMPLETE" : baselineStatus, unverified: [], revision: 1,
    payload: { period: { since: "2026-09-01", until: "2026-11-30" } }, initialMemberStatus: { BUYER: 2, NON_BUYER: 3, UNVERIFIED: 0 } },
  reportingPoints: [{ point: "D+0", asOf: "2026-12-01T01:00:00.000Z", reached: true }] });
const history = (id) => ({ campaignId: id, snapshots: [], reportingPoints: [{ point: "D+0", asOf: "2026-12-01T01:00:00.000Z", reached: true, stored: false }, { point: "D+90", asOf: "2027-03-01T01:00:00.000Z", reached: false, stored: false }] });
const crmPerf = (over = {}) => ({ eligibleCustomerCount: 5, purchasingCustomerCount: 0, purchaseConversionRate: 0, campaignAudiencePaidAmount: 0,
  firstCampaignPurchaseCustomerCount: 0, repeatPurchasingCustomerCount: 0, repeatPurchaseRate: null, couponOnlyCustomerCount: 0, nonCouponOnlyCustomerCount: 0,
  mixedCustomerCount: 0, noPurchaseCustomerCount: 5, attributionUnverifiedCustomerCount: 0, byBaseline: {}, repeatWithinDays: {},
  purchaseStatus: "COMPLETE", orderHistoryStatus: "COMPLETE", financialStatus: "COMPLETE", attributionStatus: "COMPLETE", repeatStatus: "COMPLETE", ...over });
const observation = (id, meta = {}, over = {}) => ({ ok: true,
  data: { campaignId: id, coupons: [{ couponNo: "7000000000000000001", completeness: "COMPLETE", unverified: [], performance: { issuedCouponCount: 5, uniqueCustomerCount: 5, usedCouponCount: 0, couponUsageRate: 0, uniqueCouponUsers: 0 } }],
    crm: { completeness: "COMPLETE", performance: crmPerf(over) }, load: { upstreamCalls: 10, maxUpstreamCalls: 300, elapsedMs: 100, maxDurationMs: 90000, timeExceeded: false, budgetReached: false } },
  meta: { completeness: "COMPLETE", collectedAt: "2026-12-13T09:00:00.000Z", collectionMode: "INDEPENDENT_LEDGER_READS_SAME_ASOF", ledgerAgreement: "SAME", baselineStatus: "STORED", unverified: [], ...meta } });

function stdServer(extra = {}) {
  return (url) => {
    if (url === "/api/promotion-analytics/campaigns") return reply({ ok: true, data: { campaigns: [campaign("draft-one", "DRAFT"), campaign("active-one", "ACTIVE"), campaign("active-two", "ACTIVE")] } });
    const m = /campaigns\/([^/]+)(\/history|\/observation)?$/.exec(url);
    if (extra[url]) return extra[url]();
    if (m[2] === "/history") return reply({ ok: true, data: history(m[1]) });
    if (m[2] === "/observation") return reply(observation(m[1]));
    return reply({ ok: true, data: detail(m[1]) });
  };
}
const obsCalls = (calls) => calls.filter((u) => u.endsWith("/observation")).length;

test("menu, hash and route are wired directly below Promotion Intelligence", () => {
  const items = js.slice(0, js.indexOf("];"));
  const summary = items.indexOf('view: "PromotionSummary"');
  const analytics = items.indexOf('{ view: "PromotionAnalytics", label: "Promotion Analytics", hash: "promotion-analytics", group: "management", hidden: false }');
  assert.ok(summary > 0 && analytics > summary);
  assert.equal((items.slice(summary, analytics).match(/\{ view:/g) || []).length, 0, "no other item between them");
  assert.match(js, /PromotionAnalytics: "promotion-analytics",/);
  assert.match(js, /if \(targetView === "PromotionAnalytics" && shouldLoadRoute\) renderPromotionAnalyticsView\(\);/);
  assert.match(js, /if \(targetView === "PromotionSummary" && shouldLoadRoute\) renderPromotionSummaryView\(\);/);
  assert.match(html, /<section id="PromotionAnalytics" class="view promotion-analytics">/);
  assert.match(html, /<section id="PromotionSummary"/);
});

test("new CSS is scoped to the view and the page keeps no browser storage", () => {
  const added = css.slice(css.indexOf("/* PROMOTION ANALYTICS STEP 5-C"));
  const selectors = added.replace(/\/\*[\s\S]*?\*\//g, "").match(/[^{}]+(?=\{)/g).map((s) => s.trim()).filter((s) => !s.startsWith("@media"));
  assert.ok(selectors.length > 10);
  for (const s of selectors) for (const part of s.split(",")) assert.match(part.trim(), /^#PromotionAnalytics\b/, part);
  const code = block.replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|document\.cookie/);
  assert.doesNotMatch(block, /method:\s*"(POST|PUT|PATCH|DELETE)"/i);
  assert.doesNotMatch(block, /Authorization|Basic /);
});

test("entry loads campaigns, picks the first ACTIVE one, reads detail and history only", async () => {
  const ui = load(stdServer());
  await ui.renderPromotionAnalyticsView();
  assert.equal(ui.paState.selectedId, "active-one");
  assert.deepEqual(ui.calls, ["/api/promotion-analytics/campaigns", "/api/promotion-analytics/campaigns/active-one", "/api/promotion-analytics/campaigns/active-one/history"]);
  for (const t of ui.tabs) { t.listeners.click(); }
  await ui.renderPromotionAnalyticsView();
  assert.equal(obsCalls(ui.calls), 0, "no observation on entry, re-entry or tab change");
  assert.match(ui.nodes["#paStatusBanner"].innerHTML, /아직 조회하지 않았습니다/);
  assert.match(ui.panels[0].innerHTML, /미수집/);
});

test("campaign select reads detail and history only; observation runs only on REFRESH and is deduplicated", async () => {
  let release;
  const ui = load(stdServer({ "/api/promotion-analytics/campaigns/active-two/observation": () => new Promise((r) => { release = () => r(reply(observation("active-two")).then((x) => x)); }) }));
  await ui.renderPromotionAnalyticsView();
  ui.nodes["#paCampaignSelect"].listeners.change({ target: { value: "active-two" } });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(obsCalls(ui.calls), 0);
  const first = ui.paRefreshObservation();
  ui.nodes["#paRefreshButton"].listeners.click();
  ui.paRefreshObservation();
  assert.equal(obsCalls(ui.calls), 1, "duplicate clicks do not send a second request");
  assert.equal(ui.nodes["#paRefreshButton"].disabled, true);
  assert.match(ui.nodes["#paStatusBanner"].innerHTML, /조회하는 중/);
  release();
  await first;
  assert.equal(ui.nodes["#paRefreshButton"].disabled, false);
  assert.ok(ui.paState.observations.get("active-two"));
});

test("a late observation never shows under another campaign, a late detail is dropped", async () => {
  let releaseObs, releaseDetail;
  const ui = load(stdServer({
    "/api/promotion-analytics/campaigns/active-one/observation": () => new Promise((r) => { releaseObs = () => r(reply(observation("active-one"))); }),
    "/api/promotion-analytics/campaigns/draft-one": () => new Promise((r) => { releaseDetail = () => r(reply({ ok: true, data: detail("draft-one") })); })
  }));
  await ui.renderPromotionAnalyticsView();
  const obs = ui.paRefreshObservation();
  const slow = ui.paSelectCampaign("draft-one");
  await ui.paSelectCampaign("active-two");
  releaseObs(); await obs;
  releaseDetail(); await slow;
  assert.equal(ui.paState.selectedId, "active-two");
  assert.equal(ui.paState.detail.has("draft-one"), false, "late detail of an old selection is dropped");
  assert.ok(ui.paState.observations.get("active-one"), "kept under its own campaign");
  assert.equal(ui.paContext().obs, null, "not shown for the selected campaign");
  assert.doesNotMatch(ui.panels[0].innerHTML, /pa-kpi[^]*0\.0%/);
});

test("an observation answer for another campaign ID is not stored", async () => {
  const ui = load(stdServer({ "/api/promotion-analytics/campaigns/active-one/observation": () => reply(observation("active-two")) }));
  await ui.renderPromotionAnalyticsView();
  await ui.paRefreshObservation();
  assert.equal(ui.paState.observations.size, 0);
  assert.equal(ui.paState.observationErrors.get("active-one").error, "BAD_RESPONSE");
});

test("timeout and errors are shown in Korean; a failure keeps the earlier result as a past observation", async () => {
  let mode = "ok";
  const ui = load(stdServer({ "/api/promotion-analytics/campaigns/active-one/observation": () => {
    if (mode === "ok") return reply(observation("active-one"));
    if (mode === "busy") return reply({ ok: false, error: "OBSERVATION_BUSY", data: null }, 429);
    const e = new Error("aborted"); e.name = "AbortError"; return Promise.reject(e);
  } }));
  await ui.renderPromotionAnalyticsView();
  await ui.paRefreshObservation();
  mode = "timeout";
  await ui.paRefreshObservation();
  assert.match(ui.nodes["#paStatusBanner"].innerHTML, /응답 시간이 초과되었습니다/);
  assert.match(ui.nodes["#paStatusBanner"].innerHTML, /과거 값/);
  assert.match(ui.nodes["#paHeaderMeta"].innerHTML, /과거 관측/);
  assert.ok(ui.paState.observations.get("active-one"), "earlier success kept");
  mode = "busy";
  await ui.paRefreshObservation();
  assert.match(ui.nodes["#paStatusBanner"].innerHTML, /다른 캠페인의 성과를 조회하는 중/);
  assert.match(block, /PA_OBSERVATION_TIMEOUT_MS = 125000/);
});

test("campaign list failure shows an error without numbers", async () => {
  const ui = load(() => reply({ ok: false, error: "STORE_UNAVAILABLE", data: null }, 503));
  await ui.renderPromotionAnalyticsView();
  assert.match(ui.nodes["#paStatusBanner"].innerHTML, /분석 원장을 찾을 수 없습니다/);
  assert.equal(ui.paState.selectedId, null);
});

test("null is never shown as 0, and a real 0 stays 0", () => {
  const ui = load(stdServer());
  assert.equal(ui.paRate(null), null);
  assert.equal(ui.paCount(undefined), null);
  assert.equal(ui.paRate(0), "0.0%");
  assert.equal(ui.paCount(0, "명"), "0명");
  assert.match(ui.paShow(null, "미수집"), /pa-null">미수집/);
  const base = { id: "a", campaign: campaign("a", "ACTIVE"), detail: { data: detail("a") } };
  const zero = ui.paOverviewHtml({ ...base, obs: observation("a") });
  assert.match(zero, /0\.0%/, "COMPLETE 0 conversion is shown as 0");
  assert.match(zero, /산출 대상 없음/, "repeat rate with no first purchasers");
  const partial = ui.paOverviewHtml({ ...base, obs: observation("a", { completeness: "PARTIAL" }, { purchaseConversionRate: null, purchasingCustomerCount: null, campaignAudiencePaidAmount: null, paidAmountConfirmedSubtotal: 12000, confirmedPurchasingCustomerCount: 1 }) });
  assert.match(partial, /Purchase conversion<\/span><strong><span class="pa-null">미확정/);
  assert.match(partial, /확인된 부분합 12,000원 \(확정 아님\)/);
  assert.doesNotMatch(partial, /Audience paid amount<\/span><strong>0원/);
});

test("ledger mismatch, budget and time limits block a confirmed state; combined CRM figures are flagged", () => {
  const ui = load(stdServer());
  const v = (meta, load = {}) => { const o = observation("a", meta); Object.assign(o.data.load, load); return ui.paObservationVerdict(o); };
  assert.deepEqual([v({}).confirmed, v({}).combinedConfirmed], [true, true]);
  assert.equal(v({ ledgerAgreement: "DIFFERENT" }).state, "INCONSISTENT");
  assert.equal(v({ ledgerAgreement: "UNKNOWN" }).combinedConfirmed, false);
  assert.equal(v({ ledgerAgreement: undefined }).confirmed, false);
  assert.equal(v({}, { budgetReached: true }).confirmed, false);
  assert.equal(v({}, { timeExceeded: true }).confirmed, false);
  const base = { id: "a", campaign: campaign("a", "ACTIVE"), detail: { data: detail("a") } };
  const crm = ui.paCrmHtml({ ...base, obs: observation("a", { ledgerAgreement: "DIFFERENT", completeness: "INCONSISTENT" }) });
  assert.match(crm, /COUPON_ONLY<\/td><td>0명 <em class="pa-flag">미확정/);
  assert.match(crm, /쿠폰·CRM 결합 성과는 확정값이 아닙니다/);
  assert.match(crm, /INDEPENDENT|각각 따로 읽은 쿠폰 원장/);
  const ok = ui.paCrmHtml({ ...base, obs: observation("a") });
  assert.doesNotMatch(ok, /pa-flag">미확정/);
});

test("BASELINE not STORED is warned and stays unconfirmed even with a COMPLETE purchase result", () => {
  const ui = load(stdServer());
  const ctx = { id: "a", campaign: campaign("a", "ACTIVE"), detail: { data: detail("a", "UNVERIFIED") }, obs: observation("a", { baselineStatus: "UNVERIFIED" }) };
  const crm = ui.paCrmHtml(ctx);
  assert.match(crm, /BASELINE이 검증 완료 상태가 아닙니다/);
  assert.match(crm, /BASELINE 미확정/);
  assert.match(crm, /BASELINE 상태는 확정으로 바뀌지 않습니다/);
  assert.doesNotMatch(crm, /pa-status pa-tone-good">STORED/);
  assert.match(crm, /생애 최초 구매나 휴면 고객을 뜻하지 않습니다/);
});

test("history shows stored snapshots only; 0 performance snapshots is normal; points are 미수집 / 수집 예정", () => {
  const ui = load(stdServer());
  const out = ui.paHistoryHtml({ id: "a", campaign: campaign("a", "ACTIVE"), history: { data: history("a") }, obs: observation("a") });
  assert.match(out, /저장된 성과 스냅샷 0건/);
  assert.match(out, /정상 상태입니다/);
  assert.match(out, /D\+0<\/td><td>[^]*?미수집/);
  assert.match(out, /D\+90<\/td><td>[^]*?수집 예정/);
  assert.match(out, /저장되지 않으며 이 기록에 나타나지 않습니다/);
  assert.doesNotMatch(out, /2026-12-13 18:00/, "current observation is not listed as a snapshot");
  const two = history("a");
  two.snapshots = [{ point: "D+7", calcVersion: "perf-v1", revision: 1, completeness: "COMPLETE" }, { point: "D+14", calcVersion: "perf-v2", revision: 1, completeness: "PARTIAL" }];
  assert.match(ui.paHistoryHtml({ id: "a", campaign: campaign("a", "ACTIVE"), history: { data: two } }), /계산 버전 2종: perf-v1, perf-v2/);
});

test("coupon figures are per coupon and never summed", () => {
  const ui = load(stdServer());
  const d = detail("a");
  d.coupons.push({ couponNo: "7000000000000000002", terms: null });
  const obs = observation("a");
  obs.data.coupons.push({ couponNo: "7000000000000000002", completeness: "COMPLETE", unverified: [], performance: { issuedCouponCount: 5, usedCouponCount: 2, couponUsageRate: 0.4 } });
  const ctx = { id: "a", campaign: campaign("a", "ACTIVE"), detail: { data: d }, obs };
  assert.match(ui.paOverviewHtml(ctx), /Coupon usage rate<\/span><strong><span class="pa-null">쿠폰별 확인/);
  const coupons = ui.paCouponHtml(ctx);
  assert.equal(coupons.match(/class="pa-card"/g).length, 2);
  assert.match(coupons, /쿠폰명 미저장/);
  assert.match(coupons, /40\.0%/);
  assert.doesNotMatch(coupons, /10건|20\.0%/, "no added total");
  assert.match(coupons, /공헌이익과 증분 매출은 확정 지표가 아닙니다/);
});

test("all server text is escaped", async () => {
  const evil = "<img src=x onerror=alert(1)>";
  const ui = load((url) => {
    if (url === "/api/promotion-analytics/campaigns") return reply({ ok: true, data: { campaigns: [campaign("x-1", "ACTIVE", { campaignName: evil, campaignType: evil })] } });
    if (url.endsWith("/history")) return reply({ ok: true, data: { ...history("x-1"), snapshots: [{ point: evil, calcVersion: evil, completeness: evil }] } });
    if (url.endsWith("/observation")) return reply(observation("x-1", { unverified: [evil] }));
    const d = detail("x-1"); d.coupons[0].terms.name = evil; return reply({ ok: true, data: d });
  });
  await ui.renderPromotionAnalyticsView();
  await ui.paRefreshObservation();
  const all = () => [ui.nodes["#paCampaignSelect"].innerHTML, ui.nodes["#paHeaderMeta"].innerHTML, ...ui.panels.map((p) => p.innerHTML)].join("");
  for (const tab of ["Overview", "Coupon", "CRM", "History"]) { ui.paState.tab = tab; ui.paRender(); assert.doesNotMatch(all(), /<img/, tab); }
  assert.match(all(), /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.equal(ui.nodes["#paCampaignName"].textContent, evil, "name set as text, not HTML");
});
