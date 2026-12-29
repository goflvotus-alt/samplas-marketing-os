// Weekly performance PDF (A4 landscape, 4 pages): WEEKLY SUMMARY, META ADS, NAVER ADS, INSTAGRAM.
// Presentation only: every number comes from the existing weekly models (see weekly-performance-report.mjs).
// English/digits in Helvetica, Korean in Noto Sans KR (OFL, assets/fonts). A value the models could not confirm is
// shown as "미확인", never as 0; a confirmed 0 stays 0. Text is shrunk, then cut with "…", to stay inside its cell,
// and every cut is counted so validation can report it.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { metricPresent, change } from "./weekly-report-analysis.mjs";

const FONT_DIR = fileURLToPath(new URL("../assets/fonts/", import.meta.url));
const W = 841.89, H = 595.28, M = 36;
const INK = "#111111", GRAY = "#6B6B6B", LIGHT = "#9A9A9A", LINE = "#D9D9D9", PALE = "#F4F4F4";
const KO = /[^\x00-\x7E]/;

export const fmt = (v, unit = "") => {
  if (!metricPresent(v)) return "미확인";
  if (unit === "%") return `${(+v).toFixed(2)}%`;
  if (unit === "x") return `${(+v).toFixed(2)}x`;
  return `${Math.round(+v).toLocaleString("en-US")}${unit}`;
};
const pct = (d) => (metricPresent(d) ? `${d > 0 ? "+" : d < 0 ? "−" : "±"}${Math.abs(d).toFixed(1)}%` : "—");
export const wow = (cur, prev) => pct(change(cur, prev));
// Meta's weekly model gives CTR as a fraction (0.0501 = 5.01%); NAVER's gives percent points (0.26 = 0.26%).
// The PDF shows percent points, so only Meta CTR is scaled here. Week-over-week change is a ratio: unaffected.
const metaCtr = (v) => (metricPresent(v) ? v * 100 : v);
const STATUS = { OK: "정상", PARTIAL: "일부 누락", FAILED: "조회 실패" };

function pen(doc) {
  const stats = { cut: 0, cuts: [] };
  const face = (s, bold) => (KO.test(s) ? (bold ? "krb" : "kr") : bold ? "Helvetica-Bold" : "Helvetica");
  // Writes one line inside width w: shrink down to 70% of size, then cut with "…".
  function text(s, x, y, w, { size = 9, bold = false, color = INK, align = "left" } = {}) {
    s = String(s ?? "");
    let sz = size;
    doc.font(face(s, bold));
    while (sz > size * 0.7 && doc.fontSize(sz).widthOfString(s) > w) sz -= 0.5;
    let out = s;
    if (doc.fontSize(sz).widthOfString(out) > w) {
      while (out.length > 1 && doc.widthOfString(out + "…") > w) out = out.slice(0, -1);
      out += "…"; stats.cut++; stats.cuts.push(s.slice(0, 40));
      doc.font(face(out, bold));
    }
    // Both fonts sit on one alphabetic baseline so Latin and Korean text line up in a row.
    doc.fillColor(color).fontSize(sz).text(out, x, y + size * 0.82, { width: w, align, lineBreak: false, baseline: "alphabetic" });
  }
  return { text, stats };
}

function header(doc, t, title, data, page) {
  t.text(title, M, M - 4, 420, { size: 22, bold: true });
  t.text(`SAMPLAS  |  ${data.since} – ${data.until}  |  PROVISIONAL 잠정`, M, M + 24, 500, { size: 9, color: GRAY });
  t.text(`조회 ${kstTime(data.queriedAt)} KST · 전주 ${data.previousSince} – ${data.previousUntil}`, W - M - 330, M + 24, 330, { size: 8, color: GRAY, align: "right" });
  t.text(`${page} / 4`, W - M - 60, M - 2, 60, { size: 9, color: LIGHT, align: "right" });
  doc.moveTo(M, M + 40).lineTo(W - M, M + 40).lineWidth(1).strokeColor(INK).stroke();
}
const kstTime = (iso) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " ");

function banner(doc, t, p, y) {
  const msg = p.status === "OK" ? null : `${STATUS[p.status]} · ${p.reasons.join(" / ")} · 해당 수치는 미확인으로 표시`;
  if (!msg) return y;
  doc.rect(M, y, W - 2 * M, 18).fill(PALE);
  t.text(msg, M + 8, y + 5, W - 2 * M - 16, { size: 8, bold: true });
  return y + 26;
}

function cards(doc, t, items, y) {
  const gap = 10, w = (W - 2 * M - gap * (items.length - 1)) / items.length;
  items.forEach((k, i) => {
    const x = M + i * (w + gap);
    doc.rect(x, y, w, 64).lineWidth(0.6).strokeColor(LINE).stroke();
    t.text(k.label, x + 10, y + 9, w - 20, { size: 8, color: GRAY });
    t.text(k.value, x + 10, y + 23, w - 20, { size: 17, bold: true });
    t.text(k.sub ?? "", x + 10, y + 47, w - 20, { size: 7.5, color: GRAY });
  });
  return y + 76;
}

// cols: [{ h, w (fraction), align }]; rows: arrays of strings.
function table(doc, t, title, cols, rows, y, { rowH = 17, max = 99, empty = "데이터 없음" } = {}) {
  const total = W - 2 * M;
  t.text(title, M, y, total, { size: 10, bold: true });
  y += 16;
  doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.8).strokeColor(INK).stroke();
  let x = M;
  for (const c of cols) { t.text(c.h, x + 4, y + 5, c.w * total - 8, { size: 7.5, bold: true, color: GRAY, align: c.align ?? "left" }); x += c.w * total; }
  y += rowH;
  doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.4).strokeColor(LINE).stroke();
  if (!rows.length) { t.text(empty, M + 4, y + 5, total - 8, { size: 8, color: GRAY }); return y + rowH + 10; }
  for (const r of rows.slice(0, max)) {
    x = M;
    r.forEach((v, j) => { t.text(v, x + 4, y + 5, cols[j].w * total - 8, { size: 8, align: cols[j].align ?? "left" }); x += cols[j].w * total; });
    y += rowH;
    doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.4).strokeColor(LINE).stroke();
  }
  return y + 10;
}

const CMP = [{ h: "지표", w: 0.22 }, { h: "이번 주", w: 0.18, align: "right" }, { h: "전주", w: 0.18, align: "right" }, { h: "증감", w: 0.12, align: "right" }, { h: "비고", w: 0.30 }];
const cmpRows = (list) => list.map(([label, c, p, unit, note = ""]) => [label, fmt(c, unit), fmt(p, unit), wow(c, p), note]);

function notes(doc, t, lines) {
  let y = H - M - 12 * lines.length;
  for (const l of lines) { t.text(l, M, y, W - 2 * M, { size: 7, color: GRAY }); y += 12; }
}

const COMMON_NOTE = (data) => `잠정치: ${data.since} – ${data.until} 집계, 조회 시각 ${kstTime(data.queriedAt)} KST. 플랫폼 조회는 일 단위라 시간 단위 동일 시각 비교가 불가능합니다. 이번 주 일요일은 조회 시각까지, 전주는 일요일 24시간이 포함됩니다.`;

function summaryPage(doc, t, d) {
  header(doc, t, "WEEKLY SUMMARY", d, 1);
  const ms = d.meta.model?.summary, mp = d.meta.model?.previousSummary, ns = d.naver.model?.summary, np = d.naver.model?.previousSummary;
  const rev = d.meta.model?.revenueEvidence, follower = d.instagram.model?.followerSnapshot;
  let y = M + 52;
  y = cards(doc, t, [
    { label: "온라인 결제금액 · Cafe24 결제일", value: fmt(rev?.current?.onlineRevenue, "원"), sub: `전주 ${fmt(rev?.previous?.onlineRevenue, "원")} · ${wow(rev?.current?.onlineRevenue, rev?.previous?.onlineRevenue)}` },
    { label: "온라인 신규 회원가입", value: "미제공", sub: "검증된 주간 조회 기능 없음" },
    { label: "Instagram 팔로워 순증", value: fmt(follower?.delta, "명"), sub: follower?.reason || `현재 ${fmt(follower?.followers, "명")}` },
    { label: "Meta 광고비", value: fmt(ms?.spend, "원"), sub: `전주 대비 ${wow(ms?.spend, mp?.spend)}` },
    { label: "NAVER 광고비", value: fmt(ns?.spend, "원"), sub: `전주 대비 ${wow(ns?.spend, np?.spend)}` }
  ], y);
  y = table(doc, t, "채널별 광고 성과 · 플랫폼 귀속 기준 (채널 간 중복 가능 · 합산하지 않음)",
    [{ h: "채널", w: 0.14 }, { h: "광고비", w: 0.13, align: "right" }, { h: "귀속 매출", w: 0.14, align: "right" }, { h: "ROAS", w: 0.09, align: "right" }, { h: "클릭", w: 0.1, align: "right" }, { h: "광고비 증감", w: 0.11, align: "right" }, { h: "매출 증감", w: 0.11, align: "right" }, { h: "데이터 상태", w: 0.18 }],
    [["Meta", fmt(ms?.spend, "원"), fmt(ms?.purchaseValue, "원"), fmt(ms?.roas, "x"), fmt(ms?.clicks, "건"), wow(ms?.spend, mp?.spend), wow(ms?.purchaseValue, mp?.purchaseValue), STATUS[d.meta.status]],
     ["NAVER", fmt(ns?.spend, "원"), fmt(ns?.conversionValue, "원"), fmt(ns?.roas, "x"), fmt(ns?.clicks, "건"), wow(ns?.spend, np?.spend), wow(ns?.conversionValue, np?.conversionValue), STATUS[d.naver.status]]], y);
  const ig = d.instagram.model, aw = ig?.accountWeekly, pw = ig?.previousAccountWeekly;
  y = table(doc, t, "Instagram", CMP, cmpRows([
    ["계정 고유 도달", ig?.weeklyUniqueReach, pw?.reach, "명"], ["계정 조회", aw?.views, pw?.views, "회"], ["게시물 수", ig?.summary?.postCount, ig?.previousSummary?.postCount, "건"]]), y);
  const lines = [];
  for (const [label, p] of [["Meta", d.meta], ["NAVER", d.naver], ["Instagram", d.instagram]]) lines.push(`${label}: ${STATUS[p.status]}${p.reasons.length ? ` — ${p.reasons.join(" / ")}` : ""}`);
  t.text("데이터 상태", M, y, 200, { size: 10, bold: true });
  y += 16;
  for (const l of lines) { t.text(l, M, y, W - 2 * M, { size: 8 }); y += 13; }
  notes(doc, t, [COMMON_NOTE(d), "Meta 구매·매출은 클릭 후 7일간 추가 반영되어 바뀔 수 있습니다. 화요일 주간 보고서도 귀속 기간이 끝나기 전에는 확정본이 아닙니다.", "Meta·NAVER 귀속 매출은 같은 주문이 양쪽에 잡힐 수 있어 실제 매출로 합산하지 않습니다. 온라인 결제금액은 Cafe24 결제일 기준 별도 수치입니다."]);
}

function metaPage(doc, t, d) {
  header(doc, t, "META ADS", d, 2);
  const m = d.meta.model, s = m?.summary, p = m?.previousSummary;
  let y = banner(doc, t, d.meta, M + 50);
  y = cards(doc, t, [
    { label: "광고비", value: fmt(s?.spend, "원"), sub: `전주 대비 ${wow(s?.spend, p?.spend)}` },
    { label: "구매 · Meta 귀속", value: fmt(s?.purchases, "건"), sub: `전주 대비 ${wow(s?.purchases, p?.purchases)}` },
    { label: "매출 · Meta 귀속", value: fmt(s?.purchaseValue, "원"), sub: `전주 대비 ${wow(s?.purchaseValue, p?.purchaseValue)}` },
    { label: "ROAS · Meta 귀속", value: fmt(s?.roas, "x"), sub: `전주 ${fmt(p?.roas, "x")}` }
  ], y);
  y = table(doc, t, "주요 지표 · 전주 대비", CMP, cmpRows([
    ["노출", s?.impressions, p?.impressions, "회"], ["클릭", s?.clicks, p?.clicks, "건"], ["CTR", metaCtr(s?.ctr), metaCtr(p?.ctr), "%"], ["CPC", s?.cpc, p?.cpc, "원"], ["CPA · Meta 귀속", s?.cpa, p?.cpa, "원"],
    ["온라인 결제금액 · Cafe24", m?.revenueEvidence?.current?.onlineRevenue, m?.revenueEvidence?.previous?.onlineRevenue, "원", "결제일 기준 · Meta 귀속 매출과 별도"]]), y, { rowH: 16 });
  const camps = [...(m?.campaigns || [])].sort((a, b) => (b.spend || 0) - (a.spend || 0));
  table(doc, t, `주요 캠페인 · 광고비 순 (상위 ${Math.min(6, camps.length)} / ${camps.length})`,
    [{ h: "캠페인", w: 0.36 }, { h: "광고비", w: 0.13, align: "right" }, { h: "구매", w: 0.08, align: "right" }, { h: "귀속 매출", w: 0.14, align: "right" }, { h: "ROAS", w: 0.09, align: "right" }, { h: "CTR", w: 0.08, align: "right" }, { h: "광고비 증감", w: 0.12, align: "right" }],
    camps.map(c => [c.campaignName || c.campaignId || "", fmt(c.spend, "원"), fmt(c.purchases, "건"), fmt(c.purchaseValue, "원"), fmt(c.roas, "x"), fmt(metaCtr(c.ctr), "%"), pct(c.wowSpend)]), y, { rowH: 16, max: 6 });
  notes(doc, t, [COMMON_NOTE(d), "SOURCE: Meta Marketing API Insights (기존 주간 보고서와 같은 조회·계산). 구매·매출은 Meta 귀속값이며 클릭 후 7일간 추가 반영될 수 있습니다."]);
}

function naverPage(doc, t, d) {
  header(doc, t, "NAVER ADS", d, 3);
  const m = d.naver.model, s = m?.summary, p = m?.previousSummary;
  let y = banner(doc, t, d.naver, M + 50);
  y = cards(doc, t, [
    { label: "광고비", value: fmt(s?.spend, "원"), sub: `전주 대비 ${wow(s?.spend, p?.spend)}` },
    { label: "전환매출 · NAVER 귀속", value: fmt(s?.conversionValue, "원"), sub: `전주 대비 ${wow(s?.conversionValue, p?.conversionValue)}` },
    { label: "ROAS · NAVER 귀속", value: fmt(s?.roas, "x"), sub: `전주 ${fmt(p?.roas, "x")}` },
    { label: "클릭", value: fmt(s?.clicks, "건"), sub: `전주 대비 ${wow(s?.clicks, p?.clicks)}` }
  ], y);
  y = table(doc, t, "주요 지표 · 전주 대비", CMP, cmpRows([
    ["노출", s?.impressions, p?.impressions, "회"], ["CTR", s?.ctr, p?.ctr, "%"], ["CPC", s?.cpc, p?.cpc, "원"], ["전환", s?.conversions, p?.conversions, "건"], ["전환율", s?.conversionRate, p?.conversionRate, "%"], ["CPA", s?.cpa, p?.cpa, "원"]]), y, { rowH: 16 });
  const byGroup = m?.adgroups?.available, rows = [...(byGroup ? m.adgroups.rows : m?.campaigns || [])].sort((a, b) => (b.spend || 0) - (a.spend || 0));
  table(doc, t, `${byGroup ? "브랜드 / 광고그룹" : "캠페인"} 성과 · 광고비 순 (상위 ${Math.min(6, rows.length)} / ${rows.length}) · 키워드 상세는 현재 소스에서 미제공`,
    [{ h: byGroup ? "브랜드 / 광고그룹" : "캠페인", w: 0.32 }, { h: "광고비", w: 0.13, align: "right" }, { h: "클릭", w: 0.1, align: "right" }, { h: "CTR", w: 0.09, align: "right" }, { h: "전환", w: 0.09, align: "right" }, { h: "전환매출", w: 0.14, align: "right" }, { h: "ROAS", w: 0.13, align: "right" }],
    rows.map(r => [r.canonicalBrandName || r.name || r.campaignName || r.campaignId || "", fmt(r.spend, "원"), fmt(r.clicks, "건"), fmt(r.ctr, "%"), fmt(r.conversions, "건"), fmt(r.conversionValue, "원"), fmt(r.roas, "x")]), y, { rowH: 16, max: 6 });
  notes(doc, t, [COMMON_NOTE(d), "SOURCE: NAVER 검색광고 통계 (기존 주간 보고서와 같은 조회·계산). 전환매출은 NAVER 귀속값이며 실제 결제액과 다를 수 있습니다."]);
}

function instagramPage(doc, t, d) {
  header(doc, t, "INSTAGRAM", d, 4);
  const m = d.instagram.model, s = m?.summary, p = m?.previousSummary, aw = m?.accountWeekly, pw = m?.previousAccountWeekly, f = m?.followerSnapshot;
  let y = banner(doc, t, d.instagram, M + 50);
  y = cards(doc, t, [
    { label: "팔로워 순증", value: fmt(f?.delta, "명"), sub: f?.reason || `현재 ${fmt(f?.followers, "명")}` },
    { label: "계정 고유 도달", value: fmt(m?.weeklyUniqueReach, "명"), sub: `전주 대비 ${wow(m?.weeklyUniqueReach, pw?.reach)}` },
    { label: "계정 조회", value: fmt(aw?.views, "회"), sub: `전주 대비 ${wow(aw?.views, pw?.views)}` },
    { label: "게시물 참여 합계 · Instagram 집계", value: fmt(s?.engagement, "건"), sub: `전주 대비 ${wow(s?.engagement, p?.engagement)}` }
  ], y);
  y = table(doc, t, "주요 지표 · 전주 대비 (게시물 지표는 이번 주 게시물 합계)", CMP, cmpRows([
    ["프로필 방문", aw?.profile_views, pw?.profile_views, "회"], ["게시물 수", s?.postCount, p?.postCount, "건"], ["좋아요", s?.likes, p?.likes, "건"], ["댓글", s?.comments, p?.comments, "건"], ["저장", s?.saves, p?.saves, "건"], ["공유", s?.shares, p?.shares, "건"]]), y, { rowH: 16 });
  const posts = [...(m?.content || [])].sort((a, b) => (b.reach || 0) - (a.reach || 0));
  table(doc, t, `주요 콘텐츠 · 도달 순 (상위 ${Math.min(6, posts.length)} / ${posts.length})`,
    [{ h: "게시일", w: 0.1 }, { h: "콘텐츠", w: 0.38 }, { h: "도달", w: 0.1, align: "right" }, { h: "조회", w: 0.1, align: "right" }, { h: "좋아요", w: 0.08, align: "right" }, { h: "저장", w: 0.08, align: "right" }, { h: "공유", w: 0.08, align: "right" }, { h: "댓글", w: 0.08, align: "right" }],
    posts.map(x => [String(x.date || "").slice(0, 10), x.title || x.caption || x.id || "", fmt(x.reach, "명"), fmt(x.views, "회"), fmt(x.likes, "건"), fmt(x.saves, "건"), fmt(x.shares, "건"), fmt(x.comments, "건")]), y, { rowH: 16, max: 6, empty: "이번 주 게시물 없음" });
  notes(doc, t, [COMMON_NOTE(d), "SOURCE: Instagram Graph API (기존 주간 보고서와 같은 조회·계산). 게시물 도달 합계는 중복이 포함되므로 계정 고유 도달과 구분합니다."]);
}

export async function renderPerformancePdf(data, { compress = true } = {}) {
  const { default: PDFDocument } = await import("pdfkit");
  const [kr, krb] = await Promise.all([readFile(FONT_DIR + "NotoSansKR-Regular.otf"), readFile(FONT_DIR + "NotoSansKR-Bold.otf")]);
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0, autoFirstPage: false, compress,
    info: { Title: `SAMPLAS WEEKLY PERFORMANCE ${data.since} – ${data.until}`, Author: "SAMPLAS" } });
  doc.registerFont("kr", kr); doc.registerFont("krb", krb);
  const chunks = []; doc.on("data", c => chunks.push(c));
  const done = new Promise(r => doc.on("end", r));
  const t = pen(doc);
  for (const page of [summaryPage, metaPage, naverPage, instagramPage]) { doc.addPage(); page(doc, t, data); }
  doc.end(); await done;
  return { buffer: Buffer.concat(chunks), cuts: t.stats.cuts };
}

// Structure check on the bytes (what Render can do without a viewer): PDF header and trailer, page count, embedded
// Korean font.
export function validatePdf(buffer, { pages = 4 } = {}) {
  const s = buffer.toString("latin1"), problems = [];
  if (!s.startsWith("%PDF-")) problems.push("not_pdf");
  if (!/%%EOF\s*$/.test(s)) problems.push("no_eof");
  const count = (s.match(/\/Type \/Page\b(?!s)/g) || []).length;
  if (count !== pages) problems.push(`pages_${count}`);
  if (!/NotoSansKR/.test(s)) problems.push("korean_font_missing");
  return { ok: !problems.length, problems, pages: count, sha256: createHash("sha256").update(buffer).digest("hex") };
}
