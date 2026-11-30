// Month-end report sources: Naver attribution order evidence and Meta insight cache settlement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import { createNaverAttributionService } from '../scripts/naver-attribution-service.mjs';
import { metaReportCacheSettled } from '../scripts/weekly-data-completeness.mjs';
import { addWeeklySalesTraceSheets } from '../scripts/meta-weekly-sales-trace.mjs';

const mapping = [{ groupId:'grp', brandCode:'B', brandName:'Brand', content:'grp~nad', startDay:'2026-11-24', logicalId:'nad' }];
const order = (id, day, amount = '100000') => ({ order_id:id, order_date:`${day}T12:00:00+09:00`, paid:'T', canceled:'F',
  actual_order_amount:{ payment_amount:amount }, items:[{ product_no:1, product_name:'P', quantity:1 }] });
function service({ fetchOrders, now = '2026-12-01T01:00:00Z' }) {
  const days = ['2026-11-17','2026-11-18','2026-11-19','2026-11-20','2026-11-21','2026-11-22','2026-11-23','2026-11-24','2026-11-25','2026-11-26','2026-11-27','2026-11-28','2026-11-29','2026-11-30'];
  return createNaverAttributionService({
    mapping, now: () => Date.parse(now),
    fetchAds: async () => { const rows = days.map(day => ({ id:'grp', day, groupId:'grp', brandCode:'B', impressions:10, clicks:1, spend:1000, platformRevenue:0 })); return { rows, coverage:days, campaignRows:rows, campaignCount:1, status:'AVAILABLE' }; },
    loadSnapshots: async () => [{ observedAt: Date.parse(now), analyticsBatches: [{ since:'2026-11-17', until:'2026-11-30', ok:true, completeness:'COMPLETE',
      rows: [{ order_id:'20261130-0000098', order_date:'2026-11-30', ad:'네이버', medium:'cpc', campaign:'powerlink', content:'grp~nad' }] }] }],
    fetchAnalytics: async () => assert.fail('snapshots cover every day'),
    fetchOrders, enrichOrders: async () => ({ catalog:{}, customerTypes:{} })
  });
}
const week = { since:'2026-11-24', until:'2026-11-30', grain:'week' };

test('month-end cache missing the last day is not publication evidence; live complete read is', async () => {
  const cached = await service({ fetchOrders: async (s, u) => ({ source:'cafe24_canonical_cache_cached', startDate:s, endDate:u, orders:[order('20261129-0000001','2026-11-29')] }) }).report(week);
  assert.equal(cached.sources.publicationReady, false);
  assert.equal(cached.orders.length, 0);
  const live = await service({ fetchOrders: async (s, u) => ({ source:'cafe24_admin_api', coverage:{ completeness:'COMPLETE' }, startDate:s, endDate:u, orders:[order('20261130-0000098','2026-11-30','250000')] }) }).report(week);
  assert.equal(live.sources.publicationReady, true);
  assert.deepEqual(live.orders.map(o => [o.orderId, o.net]), [['20261130-0000098', 250000]]);
});

test('a page-limited or proxy read without paging proof is not accepted', async () => {
  for (const result of [{ source:'cafe24_admin_api', coverage:{ completeness:'PARTIAL', reasons:['ORDERS_LIMIT_REACHED'] } }, { source:'cafe24_proxy' }]) {
    const r = await service({ fetchOrders: async (s, u) => ({ ...result, startDate:s, endDate:u, orders:[order('20261130-0000098','2026-11-30')] }) }).report(week);
    assert.equal(r.sources.publicationReady, false, result.source);
  }
});

test('the same order returned twice is counted once', async () => {
  const r = await service({ fetchOrders: async (s, u) => ({ source:'cafe24_admin_api', coverage:{ completeness:'COMPLETE' }, startDate:s, endDate:u,
    orders:[order('20261130-0000098','2026-11-30','250000'), order('20261130-0000098','2026-11-30','250000')] }) }).report(week);
  assert.equal(r.orders.length, 1);
  assert.equal(r.totals.net, 250000);
});

test('a week crossing into the previous month is read live per exact span, never stopping at the month boundary', async () => {
  const spans = [];
  const r = await service({ now:'2026-12-01T01:00:00Z', fetchOrders: async (s, u) => { spans.push([s, u]); return { source:'cafe24_admin_api', coverage:{ completeness:'COMPLETE' }, startDate:s, endDate:u, orders:[] }; } })
    .report({ since:'2026-11-24', until:'2026-11-30', grain:'week' });
  assert.deepEqual(spans, [['2026-11-24','2026-11-30']]);
  assert.equal(r.sources.publicationReady, true);
});

test('Meta insight cache is reused only after the period settled (7-day click window after close)', () => {
  assert.equal(metaReportCacheSettled('2026-11-30T03:01:41Z', '2026-11-30'), false); // captured before month end
  assert.equal(metaReportCacheSettled('2026-11-30T15:58:00Z', '2026-11-30'), false); // right after close: late conversions pending
  assert.equal(metaReportCacheSettled('2026-12-07T14:59:59Z', '2026-11-30'), false);
  assert.equal(metaReportCacheSettled('2026-12-07T15:00:00Z', '2026-11-30'), true);  // 12-08 00:00 KST
  assert.equal(metaReportCacheSettled(undefined, '2026-11-30'), false);
});

test('server report fetcher backs up and refreshes an unsettled cache for every level and never trusts a failed refresh', async () => {
  const src = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('export async function buildMetaAdsSummaryForWeeklyReport'), src.indexOf('// Fresh (never cached) account-level insights'));
  assert.match(body, /data\?\.cacheMode && !metaReportCacheSettled\(data\.syncedAt, until\)/);
  assert.match(body, /backupMetaAdsCacheFile\(level, since, until\)[\s\S]*refresh: true/);
  assert.match(body, /metaWeeklyCoverage\(data/); // fallback_after_error stays non-COMPLETE
  assert.match(src, /fetchOrders: \(since, until\) => fetchCafe24ReportOrders\(since, until\)/);
  const reader = src.slice(src.indexOf('async function fetchCafe24ReportOrders'), src.indexOf('async function fallbackCafe24OrdersAfterError'));
  assert.match(reader, /strictOrders: true/);
  assert.doesNotMatch(reader, /readCachedCafe24Orders|writeFile/);
});

test('monthly sales trace totals are labelled 월간 합계 and weekly stay 주간 합계', async () => {
  const trace = { details:[], products:[], daily:[{ date:'2026-11-30', orders:1, quantity:1, revenue:1, cash:1, unallocated:0 }], orders:[{ orderId:'1', date:'2026-11-30', quantity:1, revenue:1, cash:1, initialCash:1, refundAmount:0, shipping:0, unallocated:0 }],
    tracking:{ orders:[], ads:[], queries:[], deliveringAds:[] }, metaProducts:[], metaAdDifferences:[], warnings:[], summary:{}, basis:'PAY_DATE' };
  for (const [monthly, label] of [[true, '월간 합계'], [false, '주간 합계']]) {
    const wb = new ExcelJS.Workbook();
    addWeeklySalesTraceSheets(wb, structuredClone(trace), { monthly });
    for (const name of ['DAILY SALES', 'ORDER_TOTALS']) {
      const sheet = wb.getWorksheet(name), values = [];
      sheet.eachRow(row => values.push(String(row.getCell(1).value ?? '')));
      assert.ok(values.includes(label), `${name} ${label}`);
      assert.ok(!values.includes(monthly ? '주간 합계' : '월간 합계'), name);
    }
  }
});

test('Instagram-post CTA ads expose their UTM through call_to_action, which the report now requests', async () => {
  const { effectiveUtm } = await import('../scripts/meta-weekly-sales-trace.mjs');
  const link = 'https://samplas.co.kr/product/list.html?cate_no=425&utm_source=meta&utm_medium=paid&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}';
  const ad = { id:'120251160670860277', creative:{ id:'1003176645642095', call_to_action:{ type:'SHOP_NOW', value:{ link } } } };
  const withCta = effectiveUtm(ad), without = effectiveUtm({ ...ad, creative:{ id:'1003176645642095' } });
  assert.equal(withCta.params.get('utm_content'), '{{ad.id}}');
  assert.equal(withCta.utmLocation, 'landing_url');
  assert.equal(without.utmLocation, 'none');
  const src = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.match(src, /fields:`id,name,creative\{\$\{LANDING_CREATIVE_FIELDS\},call_to_action\}`/);
});
