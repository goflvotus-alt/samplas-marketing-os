// WEEKLY REPORT DIRECTOR draft: collected candidates -> report rows -> the fixed XLSX template.
// The template is kept outside the public repository (it carries the author's name) and is pinned by SHA256.
// Nothing here invents a finished state, a time or a result: statuses come from evidence, hours only from
// measured or user-stated durations, and everything unconfirmed is shown as 확인 필요.
import ExcelJS from "exceljs";
import JSZip from "jszip"; // exceljs dependency, used to restore the template's default font after saving
import { createHash } from "node:crypto";

export const STATUS_KO = { DONE: "완료", IN_PROGRESS: "진행 중", BLOCKED: "막힘", NEEDS_CHECK: "확인 필요", PLANNED: "예정" };
const EVIDENCE_KO = { pr: "PR", commit: "커밋", deploy: "배포", dropbox_file: "Dropbox 기록", publication: "게시 원장", calendar_event: "캘린더", report: "보고서 파일", manual: "업무 기록" };
const md = (key) => `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`;
const dot = (key) => key.replaceAll("-", ".");
const DOW = ["일", "월", "화", "수", "목", "금", "토"];
const dow = (key) => DOW[new Date(key + "T00:00:00Z").getUTCDay()];
const hours = (min) => (min == null ? "" : min % 60 === 0 ? `${min / 60}시간` : min >= 60 ? `${Math.floor(min / 60)}시간 ${min % 60}분` : `${min}분`);

// The prefix (author name) comes from private config (WEEKLY_REPORT_FILE_PREFIX), never from this public repository.
export function reportFileName(range, prefix) {
  if (!prefix) throw new Error("report_file_prefix_missing");
  return `${prefix}_${range.since.slice(5).replace("-", "")}-${range.until.slice(5).replace("-", "")}.xlsx`;
}
export const sheetName = (range) => `${range.since.slice(5).replace("-", ".")}~${range.until.slice(5).replace("-", ".")}`;

function evidenceNote(item) {
  const prs = item.evidence.filter(e => e.kind === "pr").length;
  const kinds = [...new Set(item.evidence.filter(e => e.kind !== "pr").map(e => EVIDENCE_KO[e.kind] ?? e.kind))];
  return `근거: ${[prs ? `PR ${prs}건` : null, ...kinds].filter(Boolean).join(" · ")}`;
}

export function buildDraft(collected, { writtenOn, filePrefix }) {
  const { range } = collected;
  const work = collected.work.map((w, i) => ({
    no: i + 1, category: w.category, content: w.title + (w.dateTo ? ` (${md(w.date)}~${md(w.dateTo)})` : ""),
    status: STATUS_KO[w.status] ?? "확인 필요", duration: hours(w.durationMinutes),
    note: [w.detail, evidenceNote(w)].filter(Boolean).join(" / ")
  }));
  const seenPlan = new Set();
  const plans = collected.plans.filter(p => { const k = p.title; if (seenPlan.has(k)) return false; seenPlan.add(k); return true; }).map((p, i) => ({
    no: i + 1, category: p.category, content: p.title,
    schedule: p.carry ? "이어서 진행" : md(p.date), need: p.carry ? `이번 주 상태: ${STATUS_KO[p.status]}` : p.actor === "automation" ? "자동 실행 결과 확인" : ""
  }));
  const issueLines = [...new Set(collected.issues.map(i => i.text))].map(t => `· ${t}`);
  const automationRuns = collected.automation.length;
  const SOURCE_KO = { calendar: "캘린더", popup: "POPUP", session: "SESSION", seeding: "SEEDING", newArrivals: "NEW ARRIVALS", tags: "상품 태그", reports: "광고·IG 보고서", github: "GitHub", workLog: "업무 기록(WORK LOG)" };
  const STATE_KO = { failed: "수집 실패", partial: "일부만 수집", skipped: "미연결" };
  const failedSources = Object.entries(collected.sources).filter(([n, s]) => s.status !== "ok" && n !== "workLog").map(([n, s]) => `${SOURCE_KO[n] ?? n} ${STATE_KO[s.status] ?? s.status}`);
  const notes = issueLines.length ? issueLines : [`· 확인된 특이사항 없음 (수집 원천: ${Object.keys(collected.sources).map(n => SOURCE_KO[n] ?? n).join(", ")})`];
  if (automationRuns) notes.push(`· 자동화 실행 기록 ${automationRuns}건은 업무 목록과 분리해 확인함 (게시·보고서 자동 발행)`);
  if (failedSources.length) notes.push(`· 수집 상태 확인 필요: ${failedSources.join(", ")}`);
  const top = Object.entries(work.reduce((a, w) => ((a[w.category] = (a[w.category] || 0) + 1), a), {})).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c]) => c);
  const done = collected.work.filter(w => w.status === "DONE").length;
  const summary = work.length ? `${top.join("·")} 중심으로 업무 ${work.length}건 기록 (근거 확인 완료 ${done}건, 나머지는 확인 필요)` : "수집된 업무 기록 없음 — 직접 작성 필요";
  return { range, writtenOn, fileName: reportFileName(range, filePrefix), sheetName: sheetName(range),
    period: `${dot(range.since)}(${dow(range.since)}) ~ ${range.until.slice(5).replace("-", ".")}(${dow(range.until)})`,
    written: dot(writtenOn), summary, work, plans, notes };
}

// ---------------------------------------------------------------- XLSX
// Template v2 layout (rows): 1 title, 3-4 header, 6 summary, 8 section 1 title, 9 header, 10-17 tasks,
// 19 section 2 title, 20 header, 21-26 plans, 28 section 3 title, 29-34 notes (A:F) + CEO reply (G:L), 36 footer.
const T = { taskFirst: 10, taskCount: 8, s2: 19, planFirst: 21, planCount: 6, s3: 28, noteFirst: 29, noteCount: 6, footer: 36 };
const COLS = "ABCDEFGHIJKL";
const copyStyle = (s) => JSON.parse(JSON.stringify(s ?? {}));

function captureRow(ws, r) {
  const row = ws.getRow(r);
  return { height: row.height, cells: [...COLS].map(c => ({ style: copyStyle(ws.getCell(`${c}${r}`).style), value: ws.getCell(`${c}${r}`).value })) };
}
function putRow(ws, r, proto, values = {}) {
  const row = ws.getRow(r);
  row.height = proto.height;
  [...COLS].forEach((c, i) => { const cell = ws.getCell(`${c}${r}`); cell.style = copyStyle(proto.cells[i].style); cell.value = c in values ? values[c] : proto.cells[i].value ?? null; });
}

export async function fillTemplate(templateBuffer, draft) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(templateBuffer);
  const ws = wb.worksheets[0];
  const P = { task: captureRow(ws, T.taskFirst), s2: captureRow(ws, T.s2), s2head: captureRow(ws, T.s2 + 1), plan: captureRow(ws, T.planFirst),
    s3: captureRow(ws, T.s3), note: captureRow(ws, T.noteFirst), blank: captureRow(ws, T.footer - 1), footer: captureRow(ws, T.footer) };
  // Everything from the first task row down is rebuilt from the prototypes, so no stale merge or value survives.
  for (const m of [...(ws.model.merges || [])]) if (Number(m.match(/\d+/)[0]) >= T.taskFirst) ws.unMergeCells(m);
  const lastRow = Math.max(ws.rowCount, T.footer); // fixed bound: getCell() below grows ws.rowCount
  for (let r = T.taskFirst; r <= lastRow; r++) {
    const row = ws.getRow(r); row.height = undefined;
    for (const c of COLS) { const cell = ws.getCell(`${c}${r}`); cell.value = null; cell.style = {}; }
  }
  ws.name = draft.sheetName;
  ws.getCell("E3").value = draft.period; ws.getCell("E4").value = draft.written; ws.getCell("C6").value = draft.summary;

  let r = T.taskFirst;
  const tasks = draft.work.length ? draft.work : [{ no: "", category: "", content: "", status: "", duration: "", note: "" }];
  const sectionRows = { tasks: [], plans: [], heads: [] };
  for (const w of tasks) { putRow(ws, r, P.task, { A: w.no, B: w.category, C: w.content, D: w.status, E: w.duration, F: w.note, G: null }); sectionRows.tasks.push(r++); }
  putRow(ws, r++, P.blank);
  putRow(ws, r, P.s2); ws.mergeCells(`A${r}:F${r}`); sectionRows.heads.push(r++);
  putRow(ws, r, P.s2head); ws.mergeCells(`D${r}:E${r}`); r++;
  const plans = draft.plans.length ? draft.plans : [{ no: "", category: "", content: "", schedule: "", need: "" }];
  for (const p of plans) { putRow(ws, r, P.plan, { A: p.no, B: p.category, C: p.content, D: p.schedule, E: null, F: p.need }); ws.mergeCells(`D${r}:E${r}`); sectionRows.plans.push(r++); }
  putRow(ws, r++, P.blank);
  putRow(ws, r, P.s3); ws.mergeCells(`A${r}:F${r}`); ws.mergeCells(`G${r}:L${r}`); sectionRows.heads.push(r++);
  const noteRows = Math.max(T.noteCount, draft.notes.length + 1);
  const noteFirst = r;
  for (let i = 0; i < noteRows; i++) putRow(ws, r++, P.note, { A: i === 0 ? draft.notes.join("\n") : null, G: null });
  ws.mergeCells(`A${noteFirst}:F${r - 1}`); ws.mergeCells(`G${noteFirst}:L${r - 1}`);
  putRow(ws, r++, P.blank);
  const footer = r;
  putRow(ws, footer, P.footer); ws.mergeCells(`A${footer}:F${footer}`);

  // Task row height follows the text so nothing is cut (template minimum kept).
  for (const row of sectionRows.tasks) {
    const lines = Math.max(...["C", "F"].map((c, i) => Math.ceil(String(ws.getCell(`${c}${row}`).value ?? "").length / (i ? 20 : 38))), 1);
    ws.getRow(row).height = Math.max(P.task.height, 14 * lines + 8);
  }
  ws.pageSetup = { ...ws.pageSetup, paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printArea: `A1:L${footer}` };
  const breaks = pageBreaks(ws, footer, sectionRows);
  for (const b of breaks) ws.getRow(b).addPageBreak();
  wb.creator = "SAMPLAS WEEKLY REPORT DIRECTOR"; wb.lastModifiedBy = "SAMPLAS WEEKLY REPORT DIRECTOR";
  wb.created = wb.modified = new Date();
  return { buffer: await restoreDefaultFont(Buffer.from(await wb.xlsx.writeBuffer()), templateBuffer), footer, breaks, sectionRows };
}

// A4 landscape at one page wide: printable height in sheet points = 487pt / scale, scale = 741pt / sheet width.
export function pageBreaks(ws, footer, sectionRows) {
  const widthPt = [...COLS].reduce((sum, c) => sum + (ws.getColumn(c).width ?? 8.43) * 7 * 0.75, 0);
  const pageHeight = 487 / Math.min(1, 741 / widthPt);
  const heads = new Set(sectionRows.heads);
  const breaks = [];
  let used = 0;
  for (let r = 1; r <= footer; r++) {
    const h = ws.getRow(r).height ?? 15;
    // Never leave a section title alone at the bottom of a page: break before it instead.
    const need = heads.has(r) ? h + (ws.getRow(r + 1).height ?? 15) + (ws.getRow(r + 2).height ?? 15) : h;
    if (used + need > pageHeight && used > 0) { breaks.push(r - 1); used = 0; }
    used += h;
  }
  return breaks;
}

async function restoreDefaultFont(buffer, templateBuffer) {
  const [zip, orig] = await Promise.all([JSZip.loadAsync(buffer), JSZip.loadAsync(templateBuffer)]);
  const font0 = (await orig.file("xl/styles.xml").async("string")).match(/<fonts[^>]*>(<font>.*?<\/font>)/s)?.[1];
  if (!font0) return buffer;
  const styles = (await zip.file("xl/styles.xml").async("string")).replace(/(<fonts[^>]*>)<font>.*?<\/font>/s, (_, open) => open + font0);
  zip.file("xl/styles.xml", styles);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

// Re-open the generated file and check it against the template rules. Any problem blocks the upload.
export async function validateReport(buffer, draft, templateBuffer) {
  const problems = [];
  const [wb, tpl] = [new ExcelJS.Workbook(), new ExcelJS.Workbook()];
  await wb.xlsx.load(buffer); await tpl.xlsx.load(templateBuffer);
  const ws = wb.worksheets[0], t = tpl.worksheets[0];
  if (wb.worksheets.length !== 1) problems.push("sheet_count");
  if (ws.name !== draft.sheetName) problems.push("sheet_name");
  for (const c of "ABCDEFG") if (ws.getColumn(c).width !== t.getColumn(c).width) problems.push(`column_width_${c}`);
  for (const a of ["A1", "A3", "D3", "A4", "D4", "A6", "A9", "G9"]) if (String(ws.getCell(a).value) !== String(t.getCell(a).value)) problems.push(`fixed_text_${a}`);
  if (ws.getCell("E3").value !== draft.period || ws.getCell("E4").value !== draft.written) problems.push("header_period");
  const footerText = String(t.getCell(`A${T.footer}`).value);
  let footer = null;
  ws.eachRow((row, r) => { if (String(row.getCell(1).value) === footerText) footer = r; });
  if (!footer) { problems.push("footer"); footer = ws.rowCount; }
  // Numbering 1..n without gaps in both tables, nothing outside A:L, nothing below the footer.
  const nums = (from, count) => Array.from({ length: count }, (_, i) => ws.getCell(`A${from + i}`).value);
  const tasksOk = draft.work.length === 0 || nums(10, draft.work.length).every((v, i) => v === i + 1);
  if (!tasksOk) problems.push("task_numbering");
  ws.eachRow({ includeEmpty: false }, (row, r) => row.eachCell({ includeEmpty: false }, (cell, c) => {
    if (c > 12 && cell.value != null) problems.push(`value_outside_A_L:${cell.address}`);
    if (r > footer && cell.value != null) problems.push(`value_below_footer:${cell.address}`);
  }));
  for (const m of ws.model.merges || []) {
    const [, c1, , c2] = m.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/) || [];
    if (!c1 || c2 > "L") problems.push(`merge_outside:${m}`);
  }
  const ps = ws.pageSetup;
  if (ps.orientation !== "landscape" || ps.fitToWidth !== 1 || !String(ps.printArea || "").endsWith(`L${footer}`)) problems.push("print_setup");
  const zip = await JSZip.loadAsync(buffer);
  if (!/<fonts[^>]*><font><sz val="11"\/><color theme="1"\/><name val="맑은 고딕"\/>/.test(await zip.file("xl/styles.xml").async("string"))) problems.push("default_font");
  return { ok: problems.length === 0, problems, sha256: createHash("sha256").update(buffer).digest("hex") };
}

export function checkTemplate(buffer, expectedSha256) {
  const actual = createHash("sha256").update(buffer).digest("hex");
  return { ok: !expectedSha256 || actual === expectedSha256, actual };
}
