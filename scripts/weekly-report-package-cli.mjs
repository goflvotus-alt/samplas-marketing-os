// WEEKLY REPORT PACKAGE: one isolated run for one named week, on the Render instance (STEP 02-E). Not a scheduler, no
// upload, no Dropbox write. Usage:
//   node scripts/weekly-report-package-cli.mjs --week 2026-12-21 --work-dir <new isolated dir> --config <package.json> --analysis <analysis.json> [--stage <dir>]
//   node scripts/weekly-report-package-cli.mjs --week 2026-12-21 --work-dir <new isolated dir> --config <package.json> --list-campaigns
// --work-dir: a new folder outside the production WORK_DIR. The server module runs with WORK_DIR = that folder, so every
// cache, cache backup, log and start-up file it writes lands there. The production reference files it reads (order,
// Meta and Instagram caches, brand/product ledgers, tracking snapshots) are copied in first, with source, time and
// sha256 in isolation.json. Token store and Meta issued ledger stay in production, read-only (refresh off, draft mode).
// Two-phase run (STEP 02-E-B-3):
//   --phase snapshot --week <monday> --work-dir <new dir> --config <package.json> [--snapshot-out <new dir>]
//     records every source response once (no judgments needed), writes 02-metrics.json for the review. No report.
//   --phase build --snapshot <snapshot dir> --analysis <reviewed analysis.json> --out <new dir>
//     makes 01-05 from the snapshot only: no server module, no API, no credentials.
// package.json (kept outside the repository, private values): { rootDir, workPrefix, performancePrefix,
//   campaignPurposes: [{ match, purpose, kind }], minCohort? }. analysis.json: the 02 judgments (see MASTER RULES 12).
// Only --mode isolated exists (the default). Output: <stage>/<since>_<until>/ (5 files or fewer, manifest.json,
// 02-metrics.json, writes-before.json, writes-after.json). The production files the existing fetchers may write
// (caches, logs, token store) are listed before and after with size, mtime and sha256: any change fails the run.
import { createHash } from "node:crypto";
import { readFile, readdir, stat, lstat, copyFile, mkdir, writeFile, realpath, statfs, constants as fsc } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { runWeeklyPackage, runSnapshot, runBuild, welcomeFromAggregate, checkPurposes } from "./weekly-report-package-runner.mjs";
import { packageWeek } from "./weekly-report-package.mjs";
import { getDropboxAccessToken, asciiSafeJson } from "./dropbox-report-uploader.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const kstToday = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
export const MIN_TOKEN_MS = 90 * 60 * 1000;
// Files under WORK_DIR the existing fetchers write (server.mjs): caches, debug/error logs, Cafe24 token store, plus
// the ones that must NOT change (follower store, Meta issued ledger, scheduler state of the regular reports).
// Importing server.mjs seeds brand/product-registry/intelligence files only when they are missing: watched as well.
export const WATCH = [/^meta-ads-.*\.json$/, /^cafe24-(proxy-)?orders-.*\.json$/, /^instagram-\d{4}-\d{2}\.json$/, /\.ndjson$/,
  /^instagram-weekly-followers\.json$/, /^brand-.*\.json$/, /^product-registry.*\.json$/];
export const WATCH_DIRS = ["promotion-analytics", "intelligence", "secrets", "cache-backups/meta-ads", "reports/meta-ads-weekly/issued", "weekly-work-report", "weekly-performance-report"];

// Production files the existing fetchers READ from WORK_DIR (traced from the exported weekly fetchers): copied into the
// isolated WORK_DIR. Caches are copied too, so closed periods are not fetched again (same API use as the regular reports).
export const REFERENCE_FILES = [/^cafe24-(csv-|proxy-)?orders-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.json$/, /^meta-ads-.*\.json$/,
  /^instagram-\d{4}-\d{2}\.json$/, /^instagram-stories\.json$/, /^brand-.*\.json$/, /^product-registry.*\.json$/, /^product-brand-map\.json$/,
  /^cafe24-product-catalog\.json$/, /^product-dashboard-proxy-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.json$/, /^product-sales-history\.json$/];
export const REFERENCE_DIRS = ["tracking-test", "intelligence"];
const sha = (b) => createHash("sha256").update(b).digest("hex");
const inside = (a, b) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);

// Isolated WORK_DIR for this process. Fails before the server module loads when the folder is unsafe or a copy cannot be
// verified; never falls back to the production folder or to seed defaults.
export async function prepareIsolation({ workDirArg, env, now }) {
  if (!workDirArg || workDirArg === true) throw new Error("--work-dir <new isolated folder> is required");
  const prodWork = await realpath(resolve(env.WORK_DIR || join(root, "work"))).catch(() => { throw new Error("production WORK_DIR not found"); });
  const tokenDir = resolve(env.CAFE24_TOKEN_STORE_DIR || join(prodWork, "secrets"));
  const metaReportDir = resolve(env.META_ADS_WEEKLY_REPORT_DIR || join(prodWork, "reports", "meta-ads-weekly"));
  const want = resolve(workDirArg);
  if (existsSync(want)) throw new Error(`isolated WORK_DIR already exists: ${want}`); // fresh each run: nothing (no link) inside
  const parent = await realpath(dirname(want)).catch(() => { throw new Error(`parent of --work-dir not found: ${dirname(want)}`); });
  const iso = join(parent, basename(want));
  // links resolved on the part of the path that exists (a missing folder can still sit under a linked parent)
  const real = async (p) => { let head = resolve(p), tail = ""; for (;;) { try { return join(await realpath(head), tail); } catch {
    if (dirname(head) === head) return resolve(p); tail = join(basename(head), tail); head = dirname(head); } } };
  for (const [name, p] of [["production WORK_DIR", prodWork], ["Cafe24 token store", await real(tokenDir)], ["Meta report ledger", await real(metaReportDir)]])
    if (inside(iso, p) || inside(p, iso)) throw new Error(`isolated WORK_DIR overlaps ${name}: ${iso}`);
  await mkdir(iso, { mode: 0o700 }); // not recursive: the parent exists, the folder is new
  const copies = [];
  const copyOne = async (rel) => {
    const src = join(prodWork, rel), l = await lstat(src);
    if (l.isSymbolicLink()) throw new Error(`reference is a symbolic link, not copied: ${rel}`);
    if (!l.isFile()) return;
    const before = await readFile(src);
    await mkdir(dirname(join(iso, rel)), { recursive: true, mode: 0o700 });
    await copyFile(src, join(iso, rel), fsc.COPYFILE_EXCL);
    const copied = await readFile(join(iso, rel)), after = await readFile(src);
    if (sha(copied) !== sha(before) || sha(after) !== sha(before)) throw new Error(`reference copy not verified (changed while copying): ${rel}`);
    copies.push({ file: rel, source: src, bytes: before.length, sourceMtime: l.mtime.toISOString(), copiedAt: new Date(now()).toISOString(), sha256: sha(before) });
  };
  const names = await readdir(prodWork);
  let bytes = 0;
  for (const n of names) if (REFERENCE_FILES.some((re) => re.test(n))) bytes += (await lstat(join(prodWork, n))).size;
  const free = await statfs(parent).then((f) => f.bavail * f.bsize).catch(() => null);
  if (free !== null && free < bytes * 2 + 256 * 1024 * 1024) throw new Error(`not enough disk for reference copies: need ${bytes * 2 + 268435456}, free ${free}`);
  for (const n of names) if (REFERENCE_FILES.some((re) => re.test(n))) await copyOne(n);
  for (const d of REFERENCE_DIRS) {
    const dl = await lstat(join(prodWork, d)).catch(() => null);
    if (!dl) continue;
    if (dl.isSymbolicLink()) throw new Error(`reference is a symbolic link, not copied: ${d}`);
    for (const n of (await readdir(join(prodWork, d), { recursive: true })).sort()) await copyOne(join(d, n));
  }
  for (const req of ["brand-master.json", "product-registry.json"]) if (!copies.some((c) => c.file === req)) throw new Error(`required production reference missing: ${req}`);
  const manifest = { productionWorkDir: prodWork, isolatedWorkDir: iso, cafe24TokenStoreDir: tokenDir, metaReportDir, copies, totalBytes: copies.reduce((t, c) => t + c.bytes, 0) };
  await writeFile(join(iso, "isolation.json"), JSON.stringify(manifest, null, 1), { flag: "wx", mode: 0o600 });
  return manifest;
}
// Switch this process to the isolated WORK_DIR, load the server module and check it took effect. Called once.
async function loadIsolatedServer(iso, env, loadServer) {
  env.WORK_DIR = iso.isolatedWorkDir;
  env.CAFE24_TOKEN_STORE_DIR = iso.cafe24TokenStoreDir; // production store, read only: refresh is off in this process
  env.META_ADS_WEEKLY_REPORT_DIR = iso.metaReportDir; // production ledger, read only: draft mode
  env.CAFE24_TOKEN_REFRESH = "off"; // server.mjs copies the environment when it loads
  const server = await loadServer();
  if (server.cafe24TokenRefreshMode?.() !== "off") throw new Error("cafe24_token_refresh_not_disabled: server module loaded before the guard");
  const paths = server.serverPaths?.();
  if (paths?.workDir !== iso.isolatedWorkDir || paths?.cafe24TokenStoreDir !== iso.cafe24TokenStoreDir)
    throw new Error(`isolation_not_applied: server WORK_DIR ${paths?.workDir ?? "unknown"}`);
  return server;
}

function args(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) a[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
  return a;
}

// Recursive listing of one Dropbox folder (read-only: list_folder + list_folder/continue). Missing folder = [].
export async function listDropboxTree(path, { token, fetchImpl = fetch }) {
  const call = (endpoint, body) => fetchImpl(`https://api.dropboxapi.com/2/files/${endpoint}`, { method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: asciiSafeJson(body) });
  let r = await call("list_folder", { path, recursive: true, limit: 2000 });
  if (r.status === 409 && /not_found/.test(await r.clone().text())) return [];
  const out = [];
  for (;;) {
    if (!r.ok) throw new Error(`dropbox_list_${r.status}`);
    const j = await r.json();
    for (const e of j.entries ?? []) if (e[".tag"] !== "deleted") out.push({ path: e.path_display, type: e[".tag"] === "folder" ? "folder" : "file" });
    if (!j.has_more) return out;
    r = await call("list_folder/continue", { cursor: j.cursor });
  }
}

// size, mtime, sha256 of every watched file (contents never copied, secrets included only as hashes).
export async function watchFiles(workDir, extraDirs = []) {
  const out = {};
  const add = async (rel) => {
    const p = resolve(workDir, rel);
    const s = await stat(p).catch(() => null);
    if (!s?.isFile()) return;
    out[rel] = { size: s.size, mtime: s.mtime.toISOString(), sha256: createHash("sha256").update(await readFile(p)).digest("hex") };
  };
  for (const n of await readdir(workDir).catch(() => [])) if (WATCH.some((re) => re.test(n))) await add(n);
  for (const d of [...WATCH_DIRS, ...extraDirs]) for (const n of await readdir(resolve(workDir, d), { recursive: true }).catch(() => [])) await add(join(d, n));
  return out;
}
// SQLite readers (this CLI's read-only WELCOME query and the server itself) rewrite read marks inside the WELCOME
// store's WAL index (-shm): its content changing is not a write. Only that one file, and only a content change:
// a created or removed -shm, the database and its -wal stay watched.
const SHM_CONTENT_OK = new Set([join("promotion-analytics", "promotion-analytics.sqlite-shm")]);
export function diffWatch(before, after) {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return keys.filter((k) => before[k]?.sha256 !== after[k]?.sha256 && !(SHM_CONTENT_OK.has(k) && before[k] && after[k])).map((k) => ({ file: k, change: !before[k] ? "created" : !after[k] ? "removed" : "modified" }));
}

export async function runPackageCli(argv, { env = process.env, now = Date.now, fetchImpl = fetch, loadServer = () => import("../server.mjs"),
  openWelcome = openWelcomeReadOnly, gather = null } = {}) {
  const a = args(argv);
  if ((a.mode ?? "isolated") !== "isolated") throw new Error("only --mode isolated is supported");
  const phase = a.phase ?? "package";
  if (!["package", "snapshot", "build"].includes(phase)) throw new Error(`unknown --phase ${phase}`);
  if (phase === "build") return buildPhase(a, { env });
  if (!a.week || !a.config || (!a.analysis && !a["list-campaigns"] && phase !== "snapshot")) throw new Error("--week, --config and --analysis are required");
  const range = packageWeek(a.week);
  if (range.until >= kstToday(now())) throw new Error(`week ${range.since}..${range.until} is not over yet`);
  if (a["list-campaigns"]) return listCampaigns(range, { a, env, now, loadServer });
  const config = JSON.parse(await readFile(a.config, "utf8"));
  checkPurposes(config.campaignPurposes ?? []);
  const analysis = phase === "package" ? JSON.parse(await readFile(a.analysis, "utf8")) : null;
  const workDir = resolve(env.WORK_DIR || join(root, "work")); // production: read-only sources below, watched before/after
  const stageArg = a.stage ? resolve(a.stage) : null;
  if (stageArg && (inside(stageArg, workDir) || inside(workDir, stageArg))) throw new Error(`stage overlaps production WORK_DIR: ${stageArg}`);
  // Token store and Meta issued ledger may live outside WORK_DIR (absolute env paths): watched too.
  const extraDirs = [env.CAFE24_TOKEN_STORE_DIR, env.META_ADS_WEEKLY_REPORT_DIR && join(env.META_ADS_WEEKLY_REPORT_DIR, "issued")].filter(Boolean);
  const before = await watchFiles(workDir, extraDirs); // before anything is copied or loaded
  const welcomePath = (await import("./promotion-analytics-ops.mjs")).storePaths(env, root).storePath; // production, before the switch
  const iso = await prepareIsolation({ workDirArg: a["work-dir"], env, now });
  const stageDir = stageArg ?? join(iso.isolatedWorkDir, "stage");
  const runDir = join(stageDir, `${range.since}_${range.until}`);
  if (existsSync(runDir)) throw new Error(`stage already used: ${runDir}`);
  const server = await loadIsolatedServer(iso, env, loadServer);
  const remaining = await server.cafe24TokenRemainingMs();
  if (!(remaining >= MIN_TOKEN_MS)) throw new Error("cafe24_token_refresh_window: run again after the server refreshes the token");
  const token = await getDropboxAccessToken({ env, fetchImpl });
  const entries = await listDropboxTree(`${config.rootDir}/${range.until.slice(0, 4)}`, { token, fetchImpl });

  // Isolated copies: the follower store is copied once and only the copy is written.
  await mkdir(stageDir, { recursive: true, mode: 0o700 });
  const followersFile = join(stageDir, `instagram-weekly-followers.${range.since}.copy.json`);
  if (existsSync(join(workDir, "instagram-weekly-followers.json"))) await copyFile(join(workDir, "instagram-weekly-followers.json"), followersFile);

  const workConfig = JSON.parse(await readFile(join(workDir, "weekly-work-report", "config.json"), "utf8"));
  const { gatherSnapshot: realGather, weekRange } = await import("./weekly-work-collectors.mjs");
  const gatherSnapshot = gather ?? realGather;
  const saRaw = env.GOOGLE_SERVICE_ACCOUNT_JSON || env.SESSION_GOOGLE_SERVICE_ACCOUNT_JSON;
  const work = { template: await readFile(join(workDir, "weekly-work-report", "template.xlsx")), templateSha256: workConfig.templateSha256, filePrefix: config.workPrefix,
    snapshot: (r) => gatherSnapshot({ range: weekRange(r.since), workDir, dropboxToken: token,
      serviceAccount: saRaw ? JSON.parse(saRaw) : null, calendarIds: workConfig.calendarIds ?? [], repo: workConfig.repo, fetchImpl }) };
  const welcomeRead = await openWelcome({ path: welcomePath, from: range.since, to: range.until, now });
  const welcome = welcomeFromAggregate(welcomeRead?.aggregate);

  const fetchers = {
    meta: { fetchByLevel: server.buildMetaAdsSummaryForWeeklyReport, fetchActualOrders: server.fetchCafe24ActualOrdersForWeeklyReport,
      fetchActualAnalytics: server.fetchCafe24AnalyticsForWeeklyReport, fetchAccountTotals: server.fetchMetaAccountTotalsForWeeklyReport,
      fetchAttribution: server.fetchMetaAttributionForWeeklyReport, fetchRefundOrders: server.fetchCafe24OrdersForRefundTracking,
      fetchItemPayments: server.fetchCafe24ItemPaymentsForWeeklyReport, fetchMetaProducts: server.fetchMetaProductsForWeeklyReport,
      fetchAdTracking: server.fetchMetaAdTrackingForWeeklyReport, fetchCustomerTypes: server.fetchMetaOrderCustomerTypes },
    naver: server.fetchNaverAdsPerformanceForWeeklyReport,
    naverWeeklyAttribution: (q) => server.readNaverAttributionReport({ ...q, refresh: true }),
    instagram: (since, until) => server.buildInstagramRangeDataForWeeklyReport(since, until, { followersFile }),
    metaIssuedDir: iso.metaReportDir // production ledger, read only (draft)
  };
  const refreshGuard = () => (server.cafe24TokenRefreshBlockedCount() > 0 ? `CAFE24_TOKEN_REFRESH_BLOCKED x${server.cafe24TokenRefreshBlockedCount()} (auth error; cached fallback possible)` : null);
  if (phase === "snapshot") {
    const snapshotDir = resolve(a["snapshot-out"] ?? join(iso.isolatedWorkDir, "snapshot", `${range.since}_${range.until}`));
    if (inside(snapshotDir, workDir) || inside(workDir, snapshotDir)) throw new Error(`snapshot overlaps production WORK_DIR: ${snapshotDir}`);
    await mkdir(dirname(snapshotDir), { recursive: true, mode: 0o700 });
    const references = await readTree(join(iso.metaReportDir, "issued"), "meta-ads-weekly/issued"); // the ledger 04 reads, fixed with the snapshot
    let productionWrites = [];
    const result = await runSnapshot({ range, config, entries, fetchers, work: { ...work, snapshot: (r) => work.snapshot(r) }, campaignPurposes: config.campaignPurposes ?? [],
      crm: { welcome, minCohort: config.minCohort, welcomeReason: welcomeRead?.reason }, snapshotDir, now: () => new Date(now()), references,
      guard: async () => { productionWrites = diffWatch(before, await watchFiles(workDir, extraDirs));
        return refreshGuard() ?? (productionWrites.length ? `PRODUCTION_WRITES ${productionWrites.map((w) => w.file).join(",")}` : null); } });
    return { ...result, isolatedWorkDir: iso.isolatedWorkDir, productionWrites };
  }
  const result = await runWeeklyPackage({ range, config, entries, fetchers, work, analysis, campaignPurposes: config.campaignPurposes ?? [],
    crm: { welcome, minCohort: config.minCohort, welcomeReason: welcomeRead?.reason }, stageDir, now: () => new Date(now()),
    guard: refreshGuard });
  const after = await watchFiles(workDir, extraDirs);
  const productionWrites = diffWatch(before, after);
  if (!result.runDir) return { ...result, isolatedWorkDir: iso.isolatedWorkDir, productionWrites }; // BLOCKED: nothing fetched
  await writeFile(join(result.runDir, "writes-before.json"), JSON.stringify(before, null, 1), { flag: "wx", mode: 0o600 });
  await writeFile(join(result.runDir, "writes-after.json"), JSON.stringify(after, null, 1), { flag: "wx", mode: 0o600 });
  // A production file changed during the run: never uploadable, whatever the slots say.
  const failure = result.failure ?? (productionWrites.length ? `PRODUCTION_WRITES ${productionWrites.map((w) => w.file).join(",")}` : null);
  return { state: failure ? "FAILED" : result.state, uploadable: !failure && result.uploadable, uploaded: false, ...(failure ? { failure } : {}), runDir: result.runDir,
    isolatedWorkDir: iso.isolatedWorkDir, references: { files: iso.copies.length, bytes: iso.totalBytes },
    slots: result.slots.map(({ slot, name, ok, sha256, error, review }) => ({ slot, name, ok, sha256, error, review })), productionWrites };
}

// Files of a production folder as snapshot references (regular files only; a link stops the run). Missing folder = [].
async function readTree(dir, prefix) {
  const top = await lstat(dir).catch(() => null);
  if (!top) return [];
  if (top.isSymbolicLink() || !top.isDirectory()) throw new Error(`reference folder is not a plain folder: ${prefix}`);
  const out = [];
  for (const n of (await readdir(dir, { recursive: true })).sort()) {
    const l = await lstat(join(dir, n));
    if (l.isSymbolicLink()) throw new Error(`reference is a symbolic link, not copied: ${prefix}/${n}`);
    if (l.isFile()) out.push({ name: join(prefix, n), bytes: await readFile(join(dir, n)) });
  }
  return out;
}

// BUILD: the package from a snapshot only. The server module is not loaded and no credential is read; the production
// WORK_DIR (when set) is still watched, and any change fails the build.
async function buildPhase(a, { env }) {
  if (!a.snapshot || !a.analysis || !a.out) throw new Error("--snapshot, --analysis and --out are required for --phase build");
  const out = resolve(a.out);
  if (existsSync(out)) throw new Error(`build output already exists: ${out}`); // new folder per build (new run id)
  const workDir = env.WORK_DIR ? resolve(env.WORK_DIR) : null;
  if (workDir && (inside(out, workDir) || inside(workDir, out))) throw new Error(`build output overlaps production WORK_DIR: ${out}`);
  const before = workDir ? await watchFiles(workDir) : {};
  const analysis = JSON.parse(await readFile(a.analysis, "utf8"));
  const result = await runBuild({ snapshotDir: resolve(a.snapshot), analysis, stageDir: out });
  const productionWrites = workDir ? diffWatch(before, await watchFiles(workDir)) : [];
  if (productionWrites.length && result.runDir) await writeFile(join(result.runDir, "production-writes.json"), JSON.stringify(productionWrites), { flag: "wx", mode: 0o600 });
  const failure = productionWrites.length ? `PRODUCTION_WRITES ${productionWrites.map((w) => w.file).join(",")}` : result.failure ?? null;
  return { state: failure ? "FAILED" : result.state, uploadable: !failure && !!result.uploadable, uploaded: false, ...(failure ? { failure } : {}), runDir: result.runDir,
    build: result.build, slots: result.slots?.map(({ slot, name, ok, sha256, error }) => ({ slot, name, ok, sha256, error })), productionWrites };
}

// --list-campaigns: campaign names and spend of the week and the week before, to fill campaignPurposes. Reads Meta only;
// the existing fetcher may refresh its cache files, listed in productionWrites. No stage, no package.
async function listCampaigns(range, { a, env, now, loadServer }) {
  const workDir = resolve(env.WORK_DIR || join(root, "work"));
  const before = await watchFiles(workDir);
  const server = await loadIsolatedServer(await prepareIsolation({ workDirArg: a["work-dir"], env, now }), env, loadServer); // same isolation as the package run
  const prev = { since: new Date(Date.parse(range.since + "T00:00:00Z") - 7 * 86400e3).toISOString().slice(0, 10), until: new Date(Date.parse(range.until + "T00:00:00Z") - 7 * 86400e3).toISOString().slice(0, 10) };
  const weeks = {};
  for (const [k, r] of [["current", range], ["previous", prev]]) {
    const d = await server.buildMetaAdsSummaryForWeeklyReport(r.since, r.until, "campaign");
    weeks[k] = { ...r, completeness: d?.completeness ?? d?.coverage?.completeness ?? null, campaigns: (d?.rows ?? []).map((x) => ({ name: x.campaignName, spend: x.spend })) };
  }
  return { weeks, productionWrites: diffWatch(before, await watchFiles(workDir)) };
}

// SQLite in WAL mode (header bytes 18-19 = 2) creates -wal/-shm on open when they are missing, even read-only. So the
// store is opened read-only only when it is not WAL, or when both files already exist (the latest WAL data is read,
// nothing is created). Otherwise WELCOME stays 미확인 with the reason. Never checkpoints, never deletes the WAL.
export async function welcomeStoreReadable(path) {
  const { open } = await import("node:fs/promises");
  const h = await open(path, "r").catch(() => null);
  if (!h) return { ok: false, reason: "WELCOME 저장소 없음" };
  try {
    const head = Buffer.alloc(20); await h.read(head, 0, 20, 0);
    if (head.toString("latin1", 0, 15) !== "SQLite format 3") return { ok: false, reason: "WELCOME 저장소 형식 확인 실패" };
    const wal = head[18] === 2 || head[19] === 2;
    if (wal && !(existsSync(`${path}-wal`) && existsSync(`${path}-shm`))) return { ok: false, reason: "WELCOME 저장소 WAL 파일 없음: 읽기 전용으로 열면 파일이 생겨 미확인 처리" };
    return { ok: true };
  } finally { await h.close(); }
}
async function openWelcomeReadOnly({ path, from, to, now }) {
  const check = await welcomeStoreReadable(path);
  if (!check.ok) return { reason: check.reason };
  const { loadRecords, aggregate } = await import("./welcome-performance.mjs");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(path, { readOnly: true });
  try { return { aggregate: aggregate(loadRecords(db).map((r) => ({ ...r, asOf: new Date(now()).toISOString() })), { from, to }) }; }
  finally { db.close(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runPackageCli(process.argv.slice(2)).then((r) => console.log(JSON.stringify(r, null, 2)),
    (e) => { console.error(JSON.stringify({ ok: false, error: String(e?.message ?? e) })); process.exitCode = 1; });
}
