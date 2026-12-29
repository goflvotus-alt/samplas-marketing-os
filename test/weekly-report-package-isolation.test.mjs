// WEEKLY REPORT PACKAGE (STEP 02-E-B-2): with --work-dir the real server.mjs writes caches, logs and start-up files only
// in the isolated WORK_DIR. A fake production WORK_DIR is bootstrapped once by the real server module, then every file
// in it is hashed before and after an isolated run in which the real fetchers write (fake fetch: 401 / empty answers).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const REPO = new URL("..", import.meta.url).pathname;
const exec = (code, args, env) => promisify(execFile)(process.execPath, ["--input-type=module", "-e", code, ...args], { env, cwd: REPO, timeout: 90000 });
const FAKE_FETCH = `
globalThis.__calls = [];
globalThis.fetch = async (url) => { const u = String(url); globalThis.__calls.push(u.replace(/\\?.*/, ""));
  if (u.includes("/oauth/token")) return new Response("{}", { status: 500 });
  if (u.includes("cafe24")) return new Response(JSON.stringify({ error: { code: 401, message: "invalid_token" } }), { status: 401 });
  if (u.includes("dropboxapi.com/oauth2/token")) return new Response(JSON.stringify({ access_token: "t" }), { status: 200 });
  if (u.includes("dropboxapi.com")) return new Response(JSON.stringify({ entries: [], has_more: false }), { status: 200 });
  return new Response(JSON.stringify({ data: [], error: { message: "fake" } }), { status: 400 }); };`;

async function tree(dir) {
  const out = {};
  for (const n of await readdir(dir, { recursive: true })) {
    const p = join(dir, n), s = await stat(p);
    if (s.isFile()) out[n] = createHash("sha256").update(await readFile(p)).digest("hex") + ":" + s.mtimeMs;
  }
  return out;
}

test("isolation: real server.mjs + real fetchers write only into the isolated WORK_DIR; production WORK_DIR unchanged file by file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pkg-iso-")), prod = join(dir, "prod");
  await mkdir(join(prod, "secrets"), { recursive: true });
  await writeFile(join(prod, "secrets", "cafe24-token-store.json"), JSON.stringify({ schema: 1, status: "active", accessToken: "FAKE_ACCESS", refreshToken: "FAKE_REFRESH",
    expiresAt: new Date(Date.now() + 24 * 3600e3 + 9 * 3600e3).toISOString().slice(0, 23), scopes: ["mall.read_order"] }), { mode: 0o600 });
  const env = { PATH: process.env.PATH, HOME: dir, WORK_DIR: prod, PORT: "0", CAFE24_MALL_ID: "fakemall", CAFE24_CLIENT_ID: "FAKE_CLIENT", CAFE24_CLIENT_SECRET: "FAKE_SECRET",
    META_ACCESS_TOKEN: "FAKE_META", META_AD_ACCOUNT_ID: "act_1", DROPBOX_APP_KEY: "k", DROPBOX_APP_SECRET: "s", DROPBOX_REFRESH_TOKEN: "r" };
  // 1. production bootstrap by the real server module (seeds), plus caches and a log as production would have them
  await exec(`${FAKE_FETCH} await import(process.argv[1]); process.exit(0);`, [new URL("../server.mjs", import.meta.url).href], env);
  await writeFile(join(prod, "brand-master.json"), JSON.stringify({ brands: [] })); // built by the brand sync in production
  await writeFile(join(prod, "cafe24-orders-2026-12-07_2026-12-13.json"), JSON.stringify({ orders: [] }));
  await writeFile(join(prod, "samplas-api-errors.ndjson"), "old\n");
  await writeFile(join(dir, "package.json"), JSON.stringify({ rootDir: "/R", workPrefix: "WORK", performancePrefix: "PERF", campaignPurposes: [] }));
  const before = await tree(prod);
  assert.ok(Object.keys(before).includes("product-registry.json"), "bootstrap seeded production ledgers");
  // 2. isolated run: --list-campaigns (real Meta fetcher) and then the real Cafe24 / Instagram fetchers of the same module
  const iso = join(dir, "iso");
  const { stdout } = await exec(`${FAKE_FETCH}
const { runPackageCli } = await import(process.argv[1]);
const r = await runPackageCli(["--week", "2026-12-07", "--config", process.argv[3], "--list-campaigns", "--work-dir", process.argv[4]], { now: () => Date.parse("2026-12-14T03:00:00Z") });
const s = await import(process.argv[2]);
for (const call of [() => s.fetchCafe24ActualOrdersForWeeklyReport("2026-12-07", "2026-12-13", { includeAnalyticsOrders: true }), () => s.fetchCafe24OrdersForRefundTracking("2026-12-07", "2026-12-13"),
  () => s.fetchCafe24AnalyticsForWeeklyReport("2026-12-07", "2026-12-13"), () => s.buildInstagramRangeDataForWeeklyReport("2026-12-07", "2026-12-13", { followersFile: process.argv[4] + "/f.json" })])
  await call().catch(() => null);
console.log(JSON.stringify({ productionWrites: r.productionWrites, paths: s.serverPaths(), blocked: s.cafe24TokenRefreshBlockedCount(), calls: globalThis.__calls.length }));
process.exit(0);`, [new URL("../scripts/weekly-report-package-cli.mjs", import.meta.url).href, new URL("../server.mjs", import.meta.url).href, join(dir, "package.json"), iso], env);
  const r = JSON.parse(stdout.trim().split("\n").pop());
  assert.ok(r.calls > 0, "the real fetchers ran");
  assert.ok(r.paths.workDir.endsWith("/iso")); assert.ok(r.paths.cafe24TokenStoreDir.endsWith("/prod/secrets"));
  assert.deepEqual(r.productionWrites, []);
  assert.deepEqual(await tree(prod), before); // every production file: same content, same mtime
  const isoFiles = Object.keys(await tree(iso));
  assert.ok(isoFiles.includes("isolation.json"));
  assert.ok(isoFiles.some((f) => f.endsWith(".ndjson")), `logs written in the isolated folder: ${isoFiles.join(",")}`);
  const m = JSON.parse(await readFile(join(iso, "isolation.json"), "utf8"));
  assert.ok(m.copies.some((c) => c.file === "brand-master.json") && m.copies.some((c) => c.file === "cafe24-orders-2026-12-07_2026-12-13.json"));
  assert.ok(!m.copies.some((c) => c.file.endsWith(".ndjson") || c.file.startsWith("secrets")));
});
