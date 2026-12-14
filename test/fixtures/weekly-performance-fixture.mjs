// Synthetic preview data (fictional numbers, real model functions).
const lvl = (rows, totals) => ({ ok: true, rows, totals });
const camp = (id, name, spend, purchases, value, clicks) => ({ campaignId: id, campaignName: name, status: "ACTIVE", spend, impressions: spend * 40, reach: spend * 25, clicks, ctr: clicks / (spend * 40) * 100, cpc: spend / clicks, cpm: 25000, purchases, purchaseValue: value, cpa: purchases ? spend / purchases : null, roas: value / spend });
export function fetchers({ weekSince }) {
  const cur = (s) => s === weekSince;
  const metaRows = (c) => c ? [camp("c1", "26AW 신상품 카탈로그 · ADVANTAGE+ 쇼핑", 182000, 6, 1520000, 2100), camp("c2", "MEANTIME 데님 리타겟팅", 96000, 2, 410000, 1180), camp("c3", "GARAGE SALE 리마인드 · 컬렉션 광고 (아주 긴 캠페인 이름 테스트 잘림 확인용)", 54000, 0, 0, 640), camp("c4", "브랜드 인지도 릴스", 31000, 1, 89000, 900)]
    : [camp("c1", "26AW 신상품 카탈로그 · ADVANTAGE+ 쇼핑", 160000, 5, 1210000, 1900), camp("c2", "MEANTIME 데님 리타겟팅", 120000, 3, 520000, 1300), camp("c4", "브랜드 인지도 릴스", 40000, 0, 0, 1000)];
  const totals = (rows) => { const t = { spend: 0, impressions: 0, reach: 0, clicks: 0, purchases: 0, purchaseValue: 0 }; for (const r of rows) for (const k in t) t[k] += r[k]; return { ...t, ctr: t.clicks / t.impressions * 100, cpc: t.spend / t.clicks, cpm: t.spend / t.impressions * 1000, cpa: t.spend / t.purchases, roas: t.purchaseValue / t.spend }; };
  return {
    meta: {
      fetchByLevel: async (s, u, level) => { const r = metaRows(cur(s)); return { ...lvl(level === "campaign" ? r : [], totals(r)), since: s, until: u }; },
      fetchActualOrders: async () => ({ ok: false }), fetchActualAnalytics: async () => ({ ok: false })
    },
    naver: async (s, u) => {
      const c = cur(s), k = c ? 1 : 0.9;
      const campaigns = [["DET BLEV SENT 브랜드검색", 42000, 610, 4, 820000], ["APORRO 브랜드검색", 31000, 420, 2, 310000], ["SAMPLAS 대표 키워드", 28000, 380, 3, 450000], ["MEANTIME 브랜드검색", 19000, 260, 1, 129000]]
        .map(([n, sp, cl, cv, val], i) => ({ campaignId: "n" + i, campaignName: n, spend: Math.round(sp * k), impressions: cl * 30, clicks: Math.round(cl * k), ctr: 100 / 30, cpc: sp / cl, conversions: cv, conversionValue: Math.round(val * k), conversionRate: cv / cl * 100, cpa: sp / cv, roas: val / sp }));
      const t = campaigns.reduce((a, r) => ({ spend: a.spend + r.spend, impressions: a.impressions + r.impressions, clicks: a.clicks + r.clicks, conversions: a.conversions + r.conversions, conversionValue: a.conversionValue + r.conversionValue }), { spend: 0, impressions: 0, clicks: 0, conversions: 0, conversionValue: 0 });
      return { ok: true, since: s, until: u, campaigns, summary: { ...t, ctr: t.clicks / t.impressions * 100, cpc: t.spend / t.clicks, conversionRate: t.conversions / t.clicks * 100, cpa: t.spend / t.conversions, roas: t.conversionValue / t.spend }, metadata: {} };
    },
    instagram: async (s, u) => {
      const c = cur(s);
      const posts = c ? [["2026-12-07", "NEW ARRIVALS 12/07 · 26AW 신상품 20장", "캐러셀", 9800, 7200, 410, 88, 31, 12], ["2026-12-10", "같은 가격, 다른 두 가지 데님", "릴스", 31000, 21400, 980, 240, 110, 35], ["2026-12-11", "WINTER SHOPPING CHECKLIST", "캐러셀", 12100, 8800, 520, 150, 42, 9]]
        : [["2026-11-30", "NEW ARRIVALS 11/30", "캐러셀", 8700, 6500, 380, 70, 25, 10], ["2026-12-03", "STAFF UNIFORM VOL.02", "릴스", 22000, 16000, 760, 120, 60, 20]];
      return { ok: true, since: s, until: u, posts: posts.map(([date, title, type, views, reach, likes, saves, shares, comments], i) => ({ id: "p" + i + date, date, title, type, views, reach, likes, saves, shares, comments, totalInteractions: likes + saves + shares + comments })),
        accountWeekly: c ? { reach: 41000, views: 128000, profile_views: 2300 } : { reach: 36500, views: 104000, profile_views: 1980 },
        followerSnapshot: c ? { followers: 25480, delta: 132 } : null };
    }
  };
}
