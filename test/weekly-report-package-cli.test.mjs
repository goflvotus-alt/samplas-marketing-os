// WEEKLY REPORT PACKAGE CLI (STEP 02-E-A): isolated mode only, read-only Dropbox listing, follower store copy,
// production write audit. Fake server module and fake Dropbox; synthetic numbers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, realpath, symlink, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { runPackageCli, listDropboxTree, watchFiles, diffWatch, MIN_TOKEN_MS, WATCH_DIRS, welcomeStoreReadable, prepareIsolation } from "../scripts/weekly-report-package-cli.mjs";
import { fetchers as fixtureFetchers } from "./fixtures/weekly-performance-fixture.mjs";
import { EXECUTIVE_KPIS } from "../scripts/weekly-performance-brief.mjs";

const NOW = () => Date.parse("2026-12-14T03:00:00Z");
const sha = (b) => createHash("sha256").update(b).digest("hex");
const json = (v, status = 200) => ({ ok: status < 400, status, json: async () => v, text: async () => JSON.stringify(v), clone() { return this; } });

function dropbox(pages, calls) {
  return async (url, opts) => {
    calls.push(url.split("/2/")[1]);
    if (url.includes("oauth2/token")) return json({ access_token: "t" });
    if (opts?.method !== "POST" || /upload|create|delete|move|copy/.test(url)) throw new Error(`write call ${url}`);
    return pages.shift() ?? json({ entries: [], has_more: false });
  };
}
async function setup({ tokenMs = 3 * 3600e3, followers = '{"snapshots":[]}' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pkg-cli-")), work = join(dir, "work");
  await mkdir(join(work, "weekly-work-report"), { recursive: true });
  const wb = new ExcelJS.Workbook(); wb.addWorksheet("MM.DD~MM.DD");
  const template = Buffer.from(await wb.xlsx.writeBuffer());
  await writeFile(join(work, "weekly-work-report", "template.xlsx"), template);
  await writeFile(join(work, "weekly-work-report", "config.json"), JSON.stringify({ templateSha256: sha(template) }));
  await writeFile(join(work, "instagram-weekly-followers.json"), followers);
  // production reference files (copied into the isolated WORK_DIR) and the production token store (read only)
  await writeFile(join(work, "brand-master.json"), '{"brands":[]}'); await writeFile(join(work, "product-registry.json"), '{"entries":[]}');
  await writeFile(join(work, "cafe24-orders-2026-12-07_2026-12-13.json"), '{"orders":[]}'); await writeFile(join(work, "meta-ads-campaign-2026-11-30_2026-12-06.json"), '{"rows":[]}');
  await writeFile(join(work, "samplas-api-errors.ndjson"), "old\n"); // a production log: not copied, must not change
  await mkdir(join(work, "tracking-test")); await writeFile(join(work, "tracking-test", "s.json"), "{}");
  await mkdir(join(work, "secrets")); await writeFile(join(work, "secrets", "cafe24-token-store.json"), '{"status":"active"}');
  await writeFile(join(dir, "package.json"), JSON.stringify({ rootDir: "/R", workPrefix: "WORK", performancePrefix: "PERF",
    campaignPurposes: [{ match: "신상품", purpose: "sales", kind: "always_on" }] }));
  await writeFile(join(dir, "analysis.json"), JSON.stringify({ sourceLine: "테스트", pages: [] }));
  const fx = fixtureFetchers({ weekSince: "2026-12-07" });
  const seen = {};
  const server = { cafe24TokenRemainingMs: async () => tokenMs, serverPaths: () => ({ workDir: env.WORK_DIR, cafe24TokenStoreDir: env.CAFE24_TOKEN_STORE_DIR }), cafe24TokenRefreshMode: () => env.CAFE24_TOKEN_REFRESH === "off" ? "off" : "on", cafe24TokenRefreshBlockedCount: () => 0,
    // like the real fetchers: cache and log writes go to the WORK_DIR of the loaded server
    buildMetaAdsSummaryForWeeklyReport: async (...a) => { await writeFile(join(env.WORK_DIR, "meta-ads-campaign-x.json"), "{}"); return fx.meta.fetchByLevel(...a); },
    fetchCafe24ActualOrdersForWeeklyReport: fx.meta.fetchActualOrders, fetchCafe24AnalyticsForWeeklyReport: fx.meta.fetchActualAnalytics,
    fetchNaverAdsPerformanceForWeeklyReport: fx.naver, readNaverAttributionReport: async () => null,
    buildInstagramRangeDataForWeeklyReport: async (s, u, opts) => { seen.followersFile = opts?.followersFile; await writeFile(opts.followersFile, '{"snapshots":[1]}'); return fx.instagram(s, u); } };
  const env = { WORK_DIR: work, DROPBOX_APP_KEY: "k", DROPBOX_APP_SECRET: "s", DROPBOX_REFRESH_TOKEN: "r" };
  const argv = ["--week", "2026-12-07", "--config", join(dir, "package.json"), "--analysis", join(dir, "analysis.json"), "--stage", join(dir, "stage"), "--work-dir", join(dir, "iso")];
  return { dir, work, env, argv, server, seen, gather: async () => { throw new Error("gather not needed"); } };
}

test("cli: isolated mode only, finished week only, inputs required", async () => {
  const s = await setup();
  const deps = { env: s.env, now: NOW, loadServer: async () => s.server, fetchImpl: dropbox([], []), openWelcome: async () => null, gather: s.gather };
  await assert.rejects(runPackageCli([...s.argv, "--mode", "upload"], deps), /only --mode isolated/);
  await assert.rejects(runPackageCli(["--week", "2026-12-07"], deps), /required/);
  await assert.rejects(runPackageCli(["--week", "2026-12-14", ...s.argv.slice(2)], deps), /not over yet/);
});

test("cli: a Cafe24 token close to refresh stops the run before any fetch (no second-process rotation)", async () => {
  const s = await setup({ tokenMs: MIN_TOKEN_MS - 1 }), calls = [];
  await assert.rejects(runPackageCli(s.argv, { env: s.env, now: NOW, loadServer: async () => s.server, fetchImpl: dropbox([], calls), gather: s.gather }), /cafe24_token_refresh_window/);
  assert.deepEqual(calls, []);
});

test("cli: run writes only the stage; follower store copied; production writes listed; Dropbox read-only", async () => {
  const s = await setup(), calls = [];
  const before = await readFile(join(s.work, "instagram-weekly-followers.json"), "utf8");
  const r = await runPackageCli(s.argv, { env: s.env, now: NOW, loadServer: async () => s.server, fetchImpl: dropbox([json({ entries: [], has_more: false })], calls),
    openWelcome: async () => ({ aggregate: { cohort: { welcomeIssuedMembers: 3, couponUsers: 1, couponUsageUndecided: 0, firstPurchaseAmountConfirmedSubtotal: 0,
      firstPurchaseRateToDate: { firstPurchaseMembers: 1, members: 3, status: "COMPLETE" } } } }), gather: s.gather });
  assert.equal(s.env.CAFE24_TOKEN_REFRESH, "off"); // set in this process before the server module loaded
  assert.equal(r.state, "INCOMPLETE"); assert.equal(r.uploaded, false); assert.equal(r.uploadable, false);
  assert.deepEqual(calls.filter((c) => c?.startsWith("files/")), ["files/list_folder"]);
  assert.equal(await readFile(join(s.work, "instagram-weekly-followers.json"), "utf8"), before); // production store untouched
  assert.match(s.seen.followersFile, /stage\/instagram-weekly-followers\.2026-12-07\.copy\.json$/);
  assert.deepEqual(r.productionWrites, []); // caches and logs went to the isolated WORK_DIR
  const iso = join(s.dir, "iso");
  assert.equal(r.isolatedWorkDir, await realpath(iso));
  assert.ok(existsSync(join(iso, "meta-ads-campaign-x.json"))); assert.ok(!existsSync(join(s.work, "meta-ads-campaign-x.json")));
  assert.equal(await readFile(join(s.work, "samplas-api-errors.ndjson"), "utf8"), "old\n");
  // reference copies: source, time, sha256 recorded and equal to the production file; logs and secrets not copied
  const m = JSON.parse(await readFile(join(iso, "isolation.json"), "utf8"));
  assert.deepEqual(m.copies.map((c) => c.file).sort(), ["brand-master.json", "cafe24-orders-2026-12-07_2026-12-13.json", "meta-ads-campaign-2026-11-30_2026-12-06.json", "product-registry.json", join("tracking-test", "s.json")]);
  for (const c of m.copies) { assert.equal(c.sha256, sha(await readFile(join(s.work, c.file)))); assert.equal(c.sha256, sha(await readFile(join(iso, c.file)))); assert.ok(c.copiedAt && c.sourceMtime); }
  assert.equal(m.cafe24TokenStoreDir, join(await realpath(s.work), "secrets")); assert.equal(s.env.WORK_DIR, m.isolatedWorkDir);
  const files = await readdir(r.runDir);
  for (const f of ["manifest.json", "writes-before.json", "writes-after.json"]) assert.ok(files.includes(f), f);
  // a second run needs a new isolated WORK_DIR, and a used stage stays used
  const again = await setup(); again.argv[7] = s.argv[7];
  await assert.rejects(runPackageCli(s.argv, { env: s.env, now: NOW, loadServer: async () => s.server, fetchImpl: dropbox([], []), gather: s.gather }), /isolated WORK_DIR already exists/);
  await assert.rejects(runPackageCli(again.argv, { env: again.env, now: NOW, loadServer: async () => again.server, fetchImpl: dropbox([], []), gather: again.gather }), /stage already used/);
});

test("cli: an existing official slot blocks the run before any data fetch", async () => {
  const s = await setup();
  let fetched = 0; s.server.buildMetaAdsSummaryForWeeklyReport = async () => { fetched++; return {}; };
  const listing = json({ entries: [{ ".tag": "folder", path_display: "/R/2026/12월/WORK_1207-1213" }, { ".tag": "file", path_display: "/R/2026/12월/WORK_1207-1213/02. PERF_1207-1213.pdf" }], has_more: false });
  const r = await runPackageCli(s.argv, { env: s.env, now: NOW, loadServer: async () => s.server, fetchImpl: dropbox([listing], []), openWelcome: async () => null, gather: s.gather });
  assert.deepEqual([r.state, r.reason, r.existing], ["BLOCKED", "SLOT_EXISTS", ["02"]]);
  assert.equal(fetched, 0);
});

test("dropbox listing: pagination, deleted entries skipped, missing folder is empty", async () => {
  const calls = [];
  const f = dropbox([json({ entries: [{ ".tag": "folder", path_display: "/a" }], has_more: true, cursor: "c" }),
    json({ entries: [{ ".tag": "file", path_display: "/a/x" }, { ".tag": "deleted", path_display: "/a/y" }], has_more: false })], calls);
  assert.deepEqual(await listDropboxTree("/a", { token: "t", fetchImpl: f }), [{ path: "/a", type: "folder" }, { path: "/a/x", type: "file" }]);
  assert.deepEqual(calls, ["files/list_folder", "files/list_folder/continue"]);
  assert.deepEqual(await listDropboxTree("/b", { token: "t", fetchImpl: async () => json({ error_summary: "path/not_found/" }, 409) }), []);
});

test("write audit: hashes watched files only, reports created/modified/removed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pkg-watch-"));
  await mkdir(join(dir, "secrets"));
  await writeFile(join(dir, "cafe24-orders-2026-12-07_2026-12-13.json"), "a"); await writeFile(join(dir, "secrets", "t.json"), "s"); await writeFile(join(dir, "other.json"), "x");
  const a = await watchFiles(dir);
  assert.deepEqual(Object.keys(a).sort(), ["cafe24-orders-2026-12-07_2026-12-13.json", join("secrets", "t.json")]);
  assert.ok(!JSON.stringify(a).includes('"s"'));
  await writeFile(join(dir, "secrets", "t.json"), "s2"); await writeFile(join(dir, "samplas-api-errors.ndjson"), "e");
  assert.deepEqual(diffWatch(a, await watchFiles(dir)), [{ file: "samplas-api-errors.ndjson", change: "created" }, { file: join("secrets", "t.json"), change: "modified" }]);
});

test("cli: --list-campaigns reads Meta campaign names of both weeks, nothing staged", async () => {
  const s = await setup();
  const r = await runPackageCli(["--week", "2026-12-07", "--config", s.argv[3], "--list-campaigns", "--stage", s.argv[7], "--work-dir", s.argv[9]], { env: s.env, now: NOW, loadServer: async () => s.server });
  assert.equal(r.weeks.current.since, "2026-12-07"); assert.equal(r.weeks.previous.since, "2026-11-30");
  assert.ok(r.weeks.current.campaigns.length > r.weeks.previous.campaigns.length);
  assert.deepEqual(r.productionWrites, []); assert.ok(existsSync(join(s.argv[9], "meta-ads-campaign-x.json")));
  await assert.rejects(readdir(s.argv[7]), /ENOENT/);
});

test("cli: start-up writes of the server module land in the isolated WORK_DIR; a server that ignores the isolation is refused", async () => {
  const s = await setup();
  const loadServer = async () => { await writeFile(join(s.env.WORK_DIR, "brand-commercial-policy.json"), "{}"); return s.server; };
  const r = await runPackageCli(["--week", "2026-12-07", "--config", s.argv[3], "--list-campaigns", "--work-dir", s.argv[9]], { env: s.env, now: NOW, loadServer });
  assert.deepEqual(r.productionWrites, []); assert.ok(existsSync(join(s.argv[9], "brand-commercial-policy.json")));
  const t = await setup(), prod = t.work;
  const ignoring = { ...t.server, serverPaths: () => ({ workDir: prod, cafe24TokenStoreDir: join(prod, "secrets") }) };
  let fetched = 0; ignoring.buildMetaAdsSummaryForWeeklyReport = async () => { fetched++; return {}; };
  await assert.rejects(runPackageCli(t.argv, { env: t.env, now: NOW, loadServer: async () => ignoring, fetchImpl: dropbox([], []), gather: t.gather }), /isolation_not_applied/);
  assert.equal(fetched, 0);
});

test("cli: a production file changed during the run fails the package", async () => {
  const s = await setup();
  const fx = s.server.buildMetaAdsSummaryForWeeklyReport;
  s.server.buildMetaAdsSummaryForWeeklyReport = async (...a) => { await writeFile(join(s.work, "samplas-api-errors.ndjson"), "old\nnew\n"); return fx(...a); };
  const r = await runPackageCli(s.argv, { env: s.env, now: NOW, loadServer: async () => s.server, fetchImpl: dropbox([json({ entries: [], has_more: false })], []), openWelcome: async () => null, gather: s.gather });
  assert.equal(r.state, "FAILED"); assert.equal(r.uploadable, false); assert.match(r.failure, /PRODUCTION_WRITES samplas-api-errors\.ndjson/);
});

test("isolation: unsafe --work-dir, symbolic-link references and missing ledgers stop before the server loads", async () => {
  const s = await setup();
  const go = (workDir, env = s.env) => prepareIsolation({ workDirArg: workDir, env: { ...env }, now: NOW });
  await assert.rejects(go(undefined), /--work-dir/);
  await assert.rejects(go(s.work), /already exists/);
  await assert.rejects(go(join(s.work, "iso")), /overlaps production WORK_DIR/);
  const outer = await mkdtemp(join(tmpdir(), "pkg-outer-")); const prodInside = join(outer, "iso"); // production inside the isolated folder
  await assert.rejects(go(prodInside, { ...s.env, WORK_DIR: join(prodInside, "work") }), /production WORK_DIR not found|overlaps/);
  await symlink(s.work, join(s.dir, "link")); // a link to production as the parent: resolved, still inside production
  await assert.rejects(go(join(s.dir, "link", "iso")), /overlaps production WORK_DIR/);
  await assert.rejects(go(join(s.dir, "iso2"), { ...s.env, CAFE24_TOKEN_STORE_DIR: join(s.dir, "iso2", "secrets") }), /overlaps Cafe24 token store/);
  const t = await setup();
  await symlink(join(t.dir, "package.json"), join(t.work, "brand-x.json"));
  await assert.rejects(prepareIsolation({ workDirArg: join(t.dir, "iso"), env: { ...t.env }, now: NOW }), /symbolic link/);
  const u = await setup(); await rename(join(u.work, "product-registry.json"), join(u.dir, "moved.json"));
  await assert.rejects(prepareIsolation({ workDirArg: join(u.dir, "iso"), env: { ...u.env }, now: NOW }), /required production reference missing: product-registry\.json/);
});

test("cli: refresh guard must be active in the loaded server; a blocked refresh fails the whole package", async () => {
  const s = await setup();
  const on = { ...s.server, cafe24TokenRefreshMode: () => "on" };
  await assert.rejects(runPackageCli(s.argv, { env: s.env, now: NOW, loadServer: async () => on, fetchImpl: dropbox([], []), gather: s.gather }), /cafe24_token_refresh_not_disabled/);
  const t = await setup();
  const blocked = { ...t.server, cafe24TokenRefreshBlockedCount: () => 2 };
  const r = await runPackageCli(t.argv, { env: t.env, now: NOW, loadServer: async () => blocked, fetchImpl: dropbox([json({ entries: [], has_more: false })], []),
    openWelcome: async () => null, gather: t.gather });
  assert.equal(r.state, "FAILED"); assert.equal(r.uploadable, false); assert.match(r.failure, /CAFE24_TOKEN_REFRESH_BLOCKED x2/);
});

test("WELCOME store: WAL store opened read-only only when -wal and -shm exist; nothing is created otherwise; store dir is watched", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const dir = await mkdtemp(join(tmpdir(), "pkg-wal-")), path = join(dir, "a.sqlite");
  const w = new DatabaseSync(path); w.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(x); INSERT INTO t VALUES(1);"); w.close(); // close removes -wal/-shm
  const before = (await readdir(dir)).sort();
  const r = await welcomeStoreReadable(path);
  assert.equal(r.ok, false); assert.match(r.reason, /WAL 파일 없음/);
  assert.deepEqual((await readdir(dir)).sort(), before); // the check creates nothing
  const live = new DatabaseSync(path); live.exec("INSERT INTO t VALUES(2);"); // writer open: -wal/-shm exist, row 2 only in the WAL
  assert.equal((await welcomeStoreReadable(path)).ok, true);
  const ro = new DatabaseSync(path, { readOnly: true });
  assert.equal(ro.prepare("SELECT count(*) c FROM t").get().c, 2); // latest WAL data is read, not skipped
  assert.throws(() => ro.exec("INSERT INTO t VALUES(3)"), /readonly/);
  ro.close(); live.close();
  assert.deepEqual(await welcomeStoreReadable(join(dir, "none.sqlite")), { ok: false, reason: "WELCOME 저장소 없음" });
  assert.ok(WATCH_DIRS.includes("promotion-analytics"));
});

test("cli two-phase: --phase snapshot records without judgments (no report, no production write); --phase build loads no server and calls nothing", async () => {
  const s = await setup(), calls = [];
  const argv = ["--phase", "snapshot", "--week", "2026-12-07", "--config", s.argv[3], "--work-dir", s.argv[9]];
  const r = await runPackageCli(argv, { env: s.env, now: NOW, loadServer: async () => s.server, fetchImpl: dropbox([json({ entries: [], has_more: false })], calls),
    openWelcome: async () => null, gather: async () => ({ range: { since: "2026-12-07", until: "2026-12-13" } }) });
  assert.match(r.state, /^SNAPSHOT_/); assert.deepEqual(r.productionWrites, []);
  assert.deepEqual(calls.filter((c) => c?.startsWith("files/")), ["files/list_folder"]);
  const snap = join(s.argv[9], "snapshot", "2026-12-07_2026-12-13");
  const files = await readdir(snap);
  for (const f of ["snapshot.json", "fetches.json", "02-metrics.json", "inputs.json", "template.xlsx", "work.json", "welcome.json"]) assert.ok(files.includes(f), f);
  assert.ok(!files.some((f) => /\.pdf$/.test(f)));
  assert.equal(JSON.parse(await readFile(join(snap, "snapshot.json"), "utf8")).snapshotId, r.snapshotId);
  const stored = await readFile(join(snap, "fetches.json"), "utf8");
  assert.ok(!/FAKE|access_token=(?!REDACTED)/.test(stored));
  // BUILD: no server module, no network, no WORK_DIR needed; a snapshot that is not buildable is refused
  await writeFile(join(s.dir, "a.json"), JSON.stringify({ snapshotId: r.snapshotId, reviewedMetrics: { x: { value: 1, status: "ok" } }, pages: [] }));
  const deps = { env: { WORK_DIR: s.work }, loadServer: async () => { throw new Error("server loaded"); }, fetchImpl: async () => { throw new Error("network used"); } };
  const build = (out) => runPackageCli(["--phase", "build", "--snapshot", snap, "--analysis", join(s.dir, "a.json"), "--out", out], deps);
  if (r.state === "SNAPSHOT_FAILED") await assert.rejects(build(join(s.dir, "out")), /snapshot_not_buildable/);
  await assert.rejects(build(join(s.work, "out")), /overlaps production WORK_DIR/);
  await assert.rejects(build(s.dir), /already exists/);
  await assert.rejects(runPackageCli(["--phase", "build", "--snapshot", snap], deps), /required/);
});

test("production watch: a read-only SQLite read changes the WELCOME -shm content and passes; database, -wal, -shm create/remove and other files still fail", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { rm } = await import("node:fs/promises");
  const work = await mkdtemp(join(tmpdir(), "pkg-shm-")), dir = join(work, "promotion-analytics"), db = join(dir, "promotion-analytics.sqlite");
  await mkdir(dir);
  const writer = new DatabaseSync(db); // like the server: one connection keeps the store open in WAL mode
  writer.exec("pragma journal_mode=wal; create table t(a); insert into t values(1); pragma wal_checkpoint(TRUNCATE);");
  const { execFileSync } = await import("node:child_process");
  const read = () => execFileSync(process.execPath, ["--no-warnings", "-e", `const { DatabaseSync } = require("node:sqlite"); const r = new DatabaseSync(${JSON.stringify(db)}, { readOnly: true }); r.prepare("select count(*) c from t").get(); r.close();`]); // a separate reader process, like the CLI
  let before = await watchFiles(work);
  read();
  let after = await watchFiles(work);
  assert.notEqual(before[join("promotion-analytics", "promotion-analytics.sqlite-shm")].sha256, after[join("promotion-analytics", "promotion-analytics.sqlite-shm")].sha256); // the read really rewrote -shm
  assert.deepEqual(diffWatch(before, after), []);
  before = after; writer.exec("insert into t values(2)"); // a write lands in -wal (and -shm)
  assert.deepEqual(diffWatch(before, await watchFiles(work)).map((w) => w.file), [join("promotion-analytics", "promotion-analytics.sqlite-wal")]);
  before = await watchFiles(work); writer.exec("pragma wal_checkpoint(TRUNCATE)"); // database file changes
  assert.ok(diffWatch(before, await watchFiles(work)).some((w) => w.file === join("promotion-analytics", "promotion-analytics.sqlite")));
  // -shm removed or created: still a change (closing the last connection removes -wal and -shm)
  const shm = join(dir, "promotion-analytics.sqlite-shm");
  before = await watchFiles(work); writer.close(); await rm(shm, { force: true });
  const removed = diffWatch(before, after = await watchFiles(work));
  assert.ok(removed.some((w) => w.file.endsWith("-shm") && w.change === "removed"));
  await writeFile(shm, "x");
  assert.deepEqual(diffWatch(after, await watchFiles(work)), [{ file: join("promotion-analytics", "promotion-analytics.sqlite-shm"), change: "created" }]);
  // another -shm (not the WELCOME store) and other production files are not excused
  before = await watchFiles(work); await writeFile(join(dir, "other.sqlite-shm"), "a");
  await writeFile(join(work, "meta-ads-campaign-2026-12-21_2026-12-27.json"), "{}");
  assert.deepEqual(diffWatch(before, await watchFiles(work)).map((w) => w.file).sort(), ["meta-ads-campaign-2026-12-21_2026-12-27.json", join("promotion-analytics", "other.sqlite-shm")]);
  before = await watchFiles(work); await writeFile(join(dir, "other.sqlite-shm"), "b");
  assert.deepEqual(diffWatch(before, await watchFiles(work)).map((w) => w.file), [join("promotion-analytics", "other.sqlite-shm")]);
});
