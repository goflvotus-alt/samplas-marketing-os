// 02 주간성과보고서 (WEEKLY REPORT PACKAGE slot 02): the five-page portrait decision report fixed as MASTER TEMPLATE
// in STEP 02-C (PREVIEW_V5_R4.1). Numbers and judgments are separate inputs:
//   metrics  numbers from the sources, each with a status (ok, partial, provisional, missing, small_sample)
//   pages    judgment sentences written by a person or ChatGPT; numbers only as {metricKey} references
// This module never writes a judgment sentence. It checks the brief against MASTER_REPORT_RULES v3, then draws it.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const BRIEF_PAGES = ["EXECUTIVE SUMMARY", "CONTENT INTELLIGENCE", "ADVERTISING INTELLIGENCE", "CRM & PROMOTION", "NEXT ACTION"];
// rules v3 10.1: the four executive KPIs, in this order
export const EXECUTIVE_KPIS = ["signups", "netFollowers", "onlinePayment", "welcomeFirstPurchaseRate"];
const STATUS_RANK = { ok: 0, partial: 1, provisional: 1, small_sample: 2, missing: 3 };
const CHECK_STATUS = ["확인", "미확인", "미완료"];
const TONES = { navy: "#1F3050", red: "#A8302D", blue: "#24507A", green: "#2E6B45" };
const C = { ...TONES, text: "#1D2433", gray: "#5B6372", light: "#EFF1F5", chip: "#FFFFFF", line: "#D5D9E0" };
const REF = /\{([A-Za-z0-9_.]+)\}/g;
// After removing {refs}, only M/D dates and names such as Cafe24 may keep digits (rules v3 11: no hand-typed numbers).
const strayDigits = (s) => /\d/.test(String(s).replace(REF, "").replace(/\b\d{1,2}\/\d{1,2}\b/g, "").replace(/[A-Za-z]+\d+/g, ""));

// Worst status of a metric and every metric it derives from (rules v3 10.3).
export function metricStatus(metrics, key, seen = new Set()) {
  const m = metrics[key];
  if (!m) return "missing";
  if (seen.has(key)) throw new Error(`metric cycle ${key}`);
  seen.add(key);
  const own = m.value === null || m.value === undefined ? "missing" : (m.status || "ok");
  return (m.from || []).map(k => metricStatus(metrics, k, seen)).reduce((a, b) => STATUS_RANK[b] > STATUS_RANK[a] ? b : a, own);
}

export function formatMetric(metrics, key, { mark = true } = {}) {
  const m = metrics[key];
  const status = metricStatus(metrics, key);
  if (status === "missing") return "미확인";
  if (status === "small_sample") return "표본 부족";
  const digits = m.digits ?? (m.unit === "%" ? 1 : 0);
  const n = Math.abs(m.value).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const sign = m.value < 0 ? "−" : m.signed && m.value > 0 ? "+" : "";
  return `${sign}${n}${m.unit || ""}${status === "ok" || !mark ? "" : " (잠정)"}`;
}

const fill = (metrics, s) => String(s ?? "").replace(REF, (_, k) => formatMetric(metrics, k));

// Every rule the generator can check without judging the wording. Returns a list of problems; empty means valid.
export function validateBrief(brief) {
  const errors = [];
  const metrics = brief?.metrics || {};
  const need = (cond, msg) => { if (!cond) errors.push(msg); };
  const refsOk = (where, s, { digits = true } = {}) => {
    if (typeof s !== "string" || !s.trim()) return errors.push(`${where}: empty`);
    for (const [, k] of s.matchAll(REF)) need(k in metrics, `${where}: unknown metric {${k}}`);
    if (digits) need(!strayDigits(s), `${where}: number typed by hand; use {metric}`);
  };
  for (const [k, m] of Object.entries(metrics)) {
    need(m.value === null || Number.isFinite(m.value), `metric ${k}: value must be a number or null`);
    need(!m.status || m.status in STATUS_RANK, `metric ${k}: unknown status ${m.status}`);
    try { metricStatus(metrics, k); } catch (e) { errors.push(e.message); }
  }
  const { since, until } = brief?.week || {};
  need(/^\d{4}-\d{2}-\d{2}$/.test(since || "") && new Date(since + "T00:00:00Z").getUTCDay() === 1 &&
    new Date(Date.parse(since + "T00:00:00Z") + 6 * 86400e3).toISOString().slice(0, 10) === until, "week must be one Monday-Sunday");
  need(typeof brief?.sourceLine === "string" && brief.sourceLine.trim(), "sourceLine (query times) required");
  const pages = brief?.pages || [];
  need(pages.length === 5, "exactly 5 pages");
  pages.forEach((p, i) => {
    const at = `page ${i + 1}`;
    refsOk(`${at} headline`, p.headline);
    need(Array.isArray(p.notes), `${at}: notes list required`);
    for (const [j, b] of (p.blocks || []).entries()) {
      const bt = `${at} block ${j + 1}`;
      refsOk(`${bt} sentence`, b.sentence);
      refsOk(`${bt} action`, b.action, { digits: false });
      refsOk(`${bt} doneWhen`, b.doneWhen, { digits: false });
      need(b.tone in TONES, `${bt}: tone`);
      const ev = b.evidence || [];
      need(ev.length >= 2 && ev.length <= 4, `${bt}: 2-4 evidence`);
      ev.forEach((e, k) => { need(e.metric in metrics, `${bt} evidence ${k + 1}: unknown metric ${e.metric}`); refsOk(`${bt} evidence ${k + 1} label`, e.label); });
      need(ev.some(e => e.metric in metrics && metricStatus(metrics, e.metric) !== "missing"), `${bt}: no evidence with data; drop the judgment`);
    }
    need((p.blocks || []).length <= 3, `${at}: at most 3 blocks`);
  });
  const kpis = pages[0]?.kpis || [];
  need(kpis.map(k => k.metric).join() === EXECUTIVE_KPIS.join(), `page 1 KPIs must be ${EXECUTIVE_KPIS.join(", ")}`);
  kpis.forEach((k, i) => { refsOk(`KPI ${i + 1} label`, k.label); if (k.sub) refsOk(`KPI ${i + 1} sub`, k.sub); });
  const last = pages[4] || {};
  for (const [i, c] of (last.checks || []).entries()) {
    need(CHECK_STATUS.includes(c.status), `check ${i + 1}: status must be ${CHECK_STATUS.join("/")}`);
    // rules v3 10.9 + 9.8: only a DIRECTOR-approved plan with an execution record can be marked done
    if (c.status === "확인") need(brief.lastWeekPlan?.approved === true && typeof c.record === "string" && c.record.trim(), `check ${i + 1}: 확인 needs an approved plan and its record`);
  }
  for (const [i, area] of (last.plans || []).entries()) {
    need(area.tone in TONES, `plan ${i + 1}: tone`);
    for (const [j, it] of (area.items || []).entries()) { refsOk(`plan ${i + 1}.${j + 1}`, it.action, { digits: false }); refsOk(`plan ${i + 1}.${j + 1} doneWhen`, it.doneWhen, { digits: false }); }
  }
  return errors;
}

const FONT_DIR = fileURLToPath(new URL("../assets/fonts/", import.meta.url));

export async function renderWeeklyPerformanceBrief(brief, { fontDir = FONT_DIR } = {}) {
  const errors = validateBrief(brief);
  if (errors.length) throw Object.assign(new Error("BRIEF_INVALID: " + errors.join("; ")), { code: "BRIEF_INVALID", errors });
  const { default: PDFDocument } = await import("pdfkit"); // lazy: memory gate keeps pdfkit out of start-up
  const M = brief.metrics, f = (s) => fill(M, s);
  const W = 595.28, H = 841.89, L = 48, R = W - 48, CW = R - L;
  const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false, info: { Title: `SAMPLAS MARKETING INTELLIGENCE ${brief.week.since}~${brief.week.until}` } });
  doc.registerFont("r", await readFile(fontDir + "NotoSansKR-Regular.otf"));
  doc.registerFont("b", await readFile(fontDir + "NotoSansKR-Bold.otf"));
  const chunks = []; doc.on("data", c => chunks.push(c));
  const txt = (s, x, y, o = {}) => { doc.font(o.bold ? "b" : "r").fontSize(o.size || 9).fillColor(o.color || C.text).text(s, x, y, { width: o.w, align: o.align || "left", lineGap: o.gap ?? 2 }); return doc.y; };
  const hOf = (s, w, size, bold = false, gap = 2) => doc.font(bold ? "b" : "r").fontSize(size).heightOfString(s, { width: w, lineGap: gap });
  const dot = (d) => d.replaceAll("-", ".");
  let bottom = 0, pageNo = 0;
  const room = (y) => { if (y > bottom) throw Object.assign(new Error(`PAGE_OVERFLOW page ${pageNo}`), { code: "PAGE_OVERFLOW" }); };

  function page(n, p) {
    pageNo = n; doc.addPage();
    doc.rect(0, 0, W, 6).fill(C.navy);
    txt("SAMPLAS / MARKETING INTELLIGENCE", L, 30, { bold: true, size: 10, color: C.navy });
    txt(`${brief.weekLabel ? brief.weekLabel + "  |  " : ""}${dot(brief.week.since)} - ${dot(brief.week.until).slice(5)}${brief.stage ? "  |  " + brief.stage : ""}`, L, 46, { size: 8.5, color: C.gray });
    txt(`${String(n).padStart(2, "0")}  ${BRIEF_PAGES[n - 1]}`, L, 78, { bold: true, size: 10.5, color: C.gray });
    const y = txt(f(p.headline), L, 96, { bold: true, size: 19, color: C.navy, w: CW, gap: 3 });
    doc.moveTo(L, y + 12).lineTo(R, y + 12).lineWidth(0.6).strokeColor(C.line).stroke();
    const notes = p.notes.map(s => "* " + f(s)).join("\n");
    const nh = notes ? hOf(notes, CW, 7.6, false, 1.5) : 0;
    if (notes) txt(notes, L, H - 54 - nh, { size: 7.6, color: C.gray, w: CW, gap: 1.5 });
    bottom = H - 60 - nh;
    doc.moveTo(L, H - 46).lineTo(R, H - 46).lineWidth(0.6).strokeColor(C.line).stroke();
    txt(brief.sourceLine, L, H - 38, { size: 7.5, color: C.gray, w: CW - 60 });
    txt(`${String(n).padStart(2, "0")} / 05`, R - 60, H - 38, { bold: true, size: 8.5, color: C.navy, w: 60, align: "right" });
    return y + 28;
  }
  // chip value stays short; a provisional or partial status moves to the label line
  const chipLabel = (e) => f(e.label) + (["partial", "provisional"].includes(metricStatus(M, e.metric)) ? " · 잠정" : "");
  const chipValue = (e) => formatMetric(M, e.metric, { mark: false });
  const chipH = (ev, w) => { const cw = (w - 8 * (ev.length - 1)) / ev.length; return Math.max(...ev.map(e => hOf(chipValue(e), cw - 16, 12, true) + hOf(chipLabel(e), cw - 16, 7.5) + 12)); };
  function block(b, y) {
    const x = L + 16, w = CW - 32, color = TONES[b.tone], ev = b.evidence;
    // direction and its completion criterion share one paragraph, so the block keeps the template height
    const next = `다음 주  ${f(b.action)}  완료 기준  ${f(b.doneWhen)}`;
    const h = 10 + hOf(b.tag, w, 8.5, true) + 3 + hOf(f(b.sentence), w, 14, true, 3) + 7 + chipH(ev, w) + 7 + hOf(next, w, 9.5) + 11;
    room(y + h);
    doc.rect(L, y, CW, h).fill(C.light); doc.rect(L, y, 4, h).fill(color);
    let yy = txt(b.tag, x, y + 10, { bold: true, size: 8.5, color });
    yy = txt(f(b.sentence), x, yy + 3, { bold: true, size: 14, w, gap: 3 }) + 7;
    const cw = (w - 8 * (ev.length - 1)) / ev.length, ch = chipH(ev, w);
    ev.forEach((e, i) => {
      const cx = x + i * (cw + 8);
      doc.rect(cx, yy, cw, ch).fill(C.chip);
      const vy = txt(chipValue(e), cx + 8, yy + 5, { bold: true, size: 12, color: C.navy, w: cw - 16 });
      txt(chipLabel(e), cx + 8, vy + 1, { size: 7.5, color: C.gray, w: cw - 16, gap: 1 });
    });
    yy += ch + 7;
    doc.font("b").fontSize(9.5).fillColor(C.navy).text("다음 주  ", x, yy, { continued: true, lineGap: 2, width: w })
      .font("r").fillColor(C.text).text(f(b.action) + "  ", { continued: true })
      .font("b").fillColor(C.gray).text("완료 기준  ", { continued: true }).font("r").text(f(b.doneWhen));
    return y + h + 9;
  }
  function kpis(list, y) {
    const gap = 10, w = (CW - gap * 3) / 4, h = 74;
    room(y + h);
    list.forEach((k, i) => {
      const x = L + i * (w + gap), v = formatMetric(M, k.metric);
      doc.rect(x, y, w, h).fill(C.light);
      txt(f(k.label), x + 10, y + 9, { bold: true, size: 8, color: C.gray, w: w - 20 });
      txt(v, x + 10, y + 24, { bold: true, size: v.length > 8 ? 15 : 19, color: C.navy, w: w - 20 });
      if (k.sub) txt(f(k.sub), x + 10, y + 52, { size: 7.2, color: C.gray, w: w - 20, gap: 1 });
    });
    return y + h + 18;
  }
  function checks(rows, y) {
    txt("지난주 계획 확인", L, y, { bold: true, size: 12, color: C.navy }); y += 22;
    for (const c of rows) {
      const line = `${c.status} — ${f(c.detail)}`, h = Math.max(hOf(line, CW - 110, 10), 14);
      room(y + h);
      txt(f(c.item), L, y, { bold: true, size: 10, color: C.navy, w: 100 });
      txt(line, L + 110, y, { size: 10, w: CW - 110 });
      y += h + 9;
      doc.moveTo(L, y - 4).lineTo(R, y - 4).lineWidth(0.4).strokeColor(C.line).stroke();
    }
    return y + 12;
  }
  function plans(areas, y) {
    for (const a of areas) {
      const color = TONES[a.tone], w = CW - 130;
      const parts = a.items.map(it => ["·  " + f(it.action), "    완료 기준: " + f(it.doneWhen)]);
      const h = Math.max(parts.reduce((s, [t, d]) => s + hOf(t, w, 10, false, 3) + hOf(d, w, 8.5, false, 2) + 5, 0), 28) + 20;
      room(y + h);
      doc.rect(L, y, CW, h).fill(C.light); doc.rect(L, y, 4, h).fill(color);
      txt(a.area, L + 18, y + 12, { bold: true, size: 12, color, w: 100 });
      let yy = y + 11;
      for (const [t, d] of parts) { yy = txt(t, L + 120, yy, { size: 10, w, gap: 3 }); yy = txt(d, L + 120, yy, { size: 8.5, color: C.gray, w }) + 5; }
      y += h + 10;
    }
    return y;
  }

  brief.pages.forEach((p, i) => {
    let y = page(i + 1, p);
    if (i === 0) y = kpis(p.kpis, y);
    if (i === 4 && p.checks?.length) y = checks(p.checks, y);
    for (const b of p.blocks || []) y = block(b, y);
    if (i === 4 && p.plans?.length) plans(p.plans, y);
  });
  doc.end();
  await new Promise(r => doc.on("end", r));
  return Buffer.concat(chunks);
}
