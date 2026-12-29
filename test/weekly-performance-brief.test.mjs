// 02 주간성과보고서 generator (STEP 02-C). All numbers here are synthetic; the real weekly values never enter this repository.
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateBrief, formatMetric, metricStatus, renderWeeklyPerformanceBrief, EXECUTIVE_KPIS } from "../scripts/weekly-performance-brief.mjs";

const block = (over = {}) => ({
  tag: "광고", tone: "blue", sentence: "판매 광고는 클릭이 늘었지만 구매가 줄었다.",
  evidence: [{ label: "클릭", metric: "clicks" }, { label: "집계 구매", metric: "purchases" }],
  action: "구매 과정을 점검한다.", doneWhen: "점검 결과 기록", ...over
});
function brief() {
  return {
    week: { since: "2027-01-04", until: "2027-01-10" },
    sourceLine: "테스트 조회",
    lastWeekPlan: { approved: false },
    metrics: {
      signups: { value: null, unit: "명" },
      netFollowers: { value: 10, unit: "명", signed: true },
      payment: { value: 1000000, unit: "원" },
      paymentPrev: { value: 2000000, unit: "원", status: "partial" },
      paymentChange: { value: -50, unit: "%", signed: true, from: ["payment", "paymentPrev"] },
      onlinePayment: { value: 1000000, unit: "원" },
      welcomeFirstPurchaseRate: { value: 25, unit: "%", status: "provisional" },
      clicks: { value: 12.5, unit: "%", signed: true },
      purchases: { value: -40, unit: "%", signed: true, status: "provisional" },
      unknown: { value: null, unit: "" }
    },
    pages: [
      { headline: "요약 문장.", notes: ["각주"], kpis: EXECUTIVE_KPIS.map(metric => ({ metric, label: metric, sub: "전주 대비 {paymentChange}" })), blocks: [block()] },
      { headline: "콘텐츠.", notes: [], blocks: [block({ tone: "red" })] },
      { headline: "광고.", notes: [], blocks: [block(), block({ tone: "green" })] },
      { headline: "CRM.", notes: [], blocks: [block()] },
      { headline: "다음 주.", notes: [], checks: [{ item: "지난주 계획", status: "미확인", detail: "승인 계획 없음" }],
        plans: [{ area: "광고", tone: "navy", items: [{ action: "점검", doneWhen: "결과 기록" }] }] }
    ]
  };
}

test("valid brief renders five A4 pages", async () => {
  assert.deepEqual(validateBrief(brief()), []);
  const pdf = (await renderWeeklyPerformanceBrief(brief())).toString("latin1");
  assert.equal((pdf.match(/\/Type \/Page\b/g) || []).length, 5);
});

test("numbers come only from metrics: a hand-typed number in a judgment is rejected, dates and Cafe24 are not", () => {
  const b = brief();
  b.pages[1].blocks[0].sentence = "도달이 35% 줄었다.";
  b.pages[2].blocks[0].sentence = "12/21 게시물은 Cafe24 결제로 이어졌다.";
  b.pages[3].blocks[0].evidence[0].label = "클릭 1,200회";
  const errors = validateBrief(b);
  assert.ok(errors.some(e => /page 2 block 1 sentence: number typed by hand/.test(e)));
  assert.ok(errors.some(e => /page 4 block 1 evidence 1 label: number typed by hand/.test(e)));
  assert.ok(!errors.some(e => /page 3/.test(e)));
});

test("status: missing shows 미확인, partial source makes the derived change provisional, small sample is not compared", () => {
  const { metrics } = brief();
  assert.equal(formatMetric(metrics, "signups"), "미확인");
  assert.equal(metricStatus(metrics, "paymentChange"), "partial");
  assert.equal(formatMetric(metrics, "paymentChange"), "−50.0% (잠정)");
  assert.equal(formatMetric(metrics, "payment"), "1,000,000원");
  assert.equal(formatMetric({ r: { value: 33.3, unit: "%", status: "small_sample" } }, "r"), "표본 부족");
});

test("rules v3: fixed executive KPIs, no judgment without data, completion criteria, approved-plan checks", () => {
  const b = brief();
  b.pages[0].kpis[0].metric = "payment";
  b.pages[1].blocks[0].evidence = [{ label: "a", metric: "signups" }, { label: "b", metric: "unknown" }];
  b.pages[2].blocks[0].doneWhen = "";
  b.pages[4].checks[0].status = "확인";
  b.pages[4].checks[0].record = "게시 기록";
  const errors = validateBrief(b);
  assert.ok(errors.some(e => /page 1 KPIs must be/.test(e)));
  assert.ok(errors.some(e => /page 2 block 1: no evidence with data/.test(e)));
  assert.ok(errors.some(e => /page 3 block 1 doneWhen: empty/.test(e)));
  assert.ok(errors.some(e => /check 1: 확인 needs an approved plan/.test(e)));
  b.lastWeekPlan.approved = true;
  assert.ok(!validateBrief(b).some(e => /check 1/.test(e)));
});

test("week must be Monday-Sunday and content that does not fit fails instead of spilling", async () => {
  const b = brief();
  b.week = { since: "2027-01-05", until: "2027-01-11" };
  assert.ok(validateBrief(b).includes("week must be one Monday-Sunday"));
  const long = brief();
  long.pages[2].blocks = [1, 2, 3].map(() => block({ sentence: "길게 쓴 판단 문장이다. ".repeat(20) }));
  await assert.rejects(renderWeeklyPerformanceBrief(long), { code: "PAGE_OVERFLOW" });
  const bad = brief();
  bad.pages[0].headline = "도달 100% 증가";
  await assert.rejects(renderWeeklyPerformanceBrief(bad), { code: "BRIEF_INVALID" });
});
