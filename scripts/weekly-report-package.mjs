// WEEKLY REPORT PACKAGE: one Dropbox folder per Monday-Sunday KST week, holding the five weekly reports 01-05 made by
// the existing generators. This module only names things (pure, no I/O): the folder path, the 01-05 file names, and,
// from a listing of the year folder, which slots already exist. A slot that exists in any form is never written again
// (no overwrite), and a week found in two folders stops the run. The owner name lives only in the private Render
// config (workPrefix, performancePrefix), never in this public repository.
//
// Layout (year and month from the week's last day, the Sunday):
//   {rootDir}/{YYYY}/{M}월/{workPrefix}_{MMDD}-{MMDD}/
//     01. {workPrefix}_{MMDD}-{MMDD}.xlsx         weekly work report
//     02. {performancePrefix}_{MMDD}-{MMDD}.pdf   weekly performance report
//     03. INSTAGRAM_{MMDD}-{MMDD}.xlsx
//     04. META ADS_{MMDD}-{MMDD}.xlsx
//     05. NAVER ADS_{MMDD}-{MMDD}.xlsx
import { weekRange } from "./weekly-work-collectors.mjs";
import { isReportDate } from "./report-period.mjs";

export const PACKAGE_SLOTS = [
  { slot: "01", ext: "xlsx", label: (c) => c.workPrefix },
  { slot: "02", ext: "pdf", label: (c) => c.performancePrefix },
  { slot: "03", ext: "xlsx", label: () => "INSTAGRAM" },
  { slot: "04", ext: "xlsx", label: () => "META ADS" },
  { slot: "05", ext: "xlsx", label: () => "NAVER ADS" }
];

const nfc = (s) => String(s ?? "").normalize("NFC");
const mmdd = (key) => key.slice(5, 7) + key.slice(8, 10);
const addDays = (key, n) => new Date(Date.parse(key + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);
const base = (p) => nfc(p).split("/").pop();
const parent = (p) => nfc(p).split("/").slice(0, -1).join("/");
const lower = (s) => nfc(s).toLowerCase();

// The Monday-Sunday week that holds a KST date (YYYY-MM-DD).
export function packageWeek(dateKey) {
  if (!isReportDate(dateKey)) throw new Error(`invalid date ${dateKey}`);
  const { since, until } = weekRange(dateKey);
  return { since, until };
}

function checkConfig({ rootDir, workPrefix, performancePrefix } = {}) {
  for (const [k, v] of Object.entries({ rootDir, workPrefix, performancePrefix })) {
    if (typeof v !== "string" || !v.trim()) throw new Error(`config_incomplete ${k}`);
  }
  if (!rootDir.startsWith("/") || rootDir.endsWith("/")) throw new Error("invalid rootDir");
  for (const p of [workPrefix, performancePrefix]) if (/[/\\]/.test(p)) throw new Error("invalid prefix");
}

// Folder and file paths of one week. range must be a whole Monday-Sunday week.
export function packagePlan(range, config) {
  checkConfig(config);
  const { since, until } = range ?? {};
  if (!isReportDate(since) || new Date(since + "T00:00:00Z").getUTCDay() !== 1 || until !== addDays(since, 6)) {
    throw new Error(`not a Monday-Sunday week ${since}..${until}`);
  }
  const tag = `${mmdd(since)}-${mmdd(until)}`;
  const folder = nfc(`${config.rootDir}/${until.slice(0, 4)}/${Number(until.slice(5, 7))}월/${config.workPrefix}_${tag}`);
  const files = PACKAGE_SLOTS.map(s => {
    const name = nfc(`${s.slot}. ${s.label(config)}_${tag}.${s.ext}`);
    return { slot: s.slot, name, path: `${folder}/${name}` };
  });
  return { since, until, tag, folder, files };
}

// Which slots to write, from a recursive listing of the year folder (entries: { path, type: "file" | "folder" }, paths
// as path_display). The week folder is the one folder whose name ends with "_{tag}" (a renamed or moved folder is
// reused); two such folders: blocked, nothing is written. In that folder, any file starting with the slot number
// ("01.", "01_", "01 ", "01-") fills the slot whatever its period or wording. A file named "{workPrefix}_{tag}.xlsx"
// anywhere (the pre-package layout) fills slot 01. Filled slots are EXISTS and never written.
export function resolvePackage(plan, entries, config) {
  const list = (entries ?? []).map(e => ({ path: nfc(e.path), type: e.type }));
  const folders = list.filter(e => e.type === "folder" && lower(base(e.path)).endsWith(lower(`_${plan.tag}`)));
  if (folders.length > 1) return { ...plan, blocked: "DUPLICATE_WEEK_FOLDER", folders: folders.map(f => f.path), slots: [] };
  const folder = folders[0]?.path ?? plan.folder;
  const files = list.filter(e => e.type === "file");
  const inFolder = files.filter(e => lower(parent(e.path)) === lower(folder));
  const legacy01 = lower(`${config.workPrefix}_${plan.tag}.xlsx`);
  const slots = plan.files.map(f => {
    const name = f.name, path = `${folder}/${name}`;
    const hit = inFolder.filter(e => new RegExp(`^${f.slot}[._ -]`).test(base(e.path)))
      .concat(f.slot === "01" ? files.filter(e => lower(base(e.path)) === legacy01) : []);
    return { slot: f.slot, name, path, state: hit.length ? "EXISTS" : "NEW", existing: [...new Set(hit.map(e => e.path))] };
  });
  return { ...plan, folder, folderExists: Boolean(folders.length), blocked: null, slots };
}
