// WEEKLY REPORT PACKAGE (STEP 02-E-B-1): the package CLI process never refreshes the Cafe24 token.
// Runs the real server.mjs in a child process with a temp WORK_DIR, a fake token store and a fake fetch:
// every Cafe24 API call answers 401 invalid_token, the OAuth token endpoint is only counted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const SERVER = new URL("../server.mjs", import.meta.url).href;
const CHILD = `
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
const store = process.env.CAFE24_TOKEN_STORE_DIR + "/cafe24-token-store.json";
const hash = async () => createHash("sha256").update(await readFile(store)).digest("hex");
const before = await hash();
let oauth = 0, api = 0;
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes("/oauth/token")) { oauth++; return new Response(JSON.stringify({ access_token: "FAKE_NEW", refresh_token: "FAKE_NEW_R", expires_at: "2027-01-01T00:00:00.000" }), { status: 200 }); }
  if (u.includes("cafe24")) { api++; return new Response(JSON.stringify({ error: { code: 401, message: "invalid_token" } }), { status: 401 }); }
  return new Response("{}", { status: 404 });
};
const s = await import(process.argv[1]);
const out = {};
for (const [name, call] of [["actual", () => s.fetchCafe24ActualOrdersForWeeklyReport("2026-12-07", "2026-12-13", { includeAnalyticsOrders: true })],
  ["refund", () => s.fetchCafe24OrdersForRefundTracking("2026-12-07", "2026-12-13")],
  ["analytics", () => s.fetchCafe24AnalyticsForWeeklyReport("2026-12-07", "2026-12-13")]]) {
  try { const r = await call(); out[name] = r?.ok === false || r?.error ? "failed" : "returned"; } catch { out[name] = "threw"; }
}
const record = JSON.parse(await readFile(store, "utf8"));
console.log(JSON.stringify({ oauth, api, storeChanged: before !== await hash(), status: record.status, mode: s.cafe24TokenRefreshMode(), blocked: s.cafe24TokenRefreshBlockedCount(), out }));
process.exit(0);
`;

async function run(refresh) {
  const dir = await mkdtemp(join(tmpdir(), "pkg-cafe24-guard-")), secrets = join(dir, "secrets");
  await mkdir(join(dir, "work")); await mkdir(secrets);
  await writeFile(join(secrets, "cafe24-token-store.json"), JSON.stringify({ schema: 1, status: "active", accessToken: "FAKE_ACCESS", refreshToken: "FAKE_REFRESH",
    expiresAt: new Date(Date.now() + 24 * 3600e3 + 9 * 3600e3).toISOString().slice(0, 23), scopes: ["mall.read_order", "mall.read_analytics"] }), { mode: 0o600 });
  const env = { PATH: process.env.PATH, HOME: dir, WORK_DIR: join(dir, "work"), CAFE24_TOKEN_STORE_DIR: secrets, PORT: "0",
    CAFE24_MALL_ID: "fakemall", CAFE24_CLIENT_ID: "FAKE_CLIENT", CAFE24_CLIENT_SECRET: "FAKE_SECRET", ...(refresh ? { CAFE24_TOKEN_REFRESH: refresh } : {}) };
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", CHILD, SERVER], { env, cwd: new URL("..", import.meta.url).pathname, timeout: 60000 });
  return JSON.parse(stdout.trim().split("\n").pop());
}

test("cafe24 guard: with CAFE24_TOKEN_REFRESH=off a 401 never reaches the OAuth endpoint, the token store and its status stay as they were", async () => {
  const r = await run("off");
  assert.equal(r.mode, "off");
  assert.ok(r.api > 0, "Cafe24 API was called and answered 401");
  assert.equal(r.oauth, 0); // no refresh-token exchange
  assert.equal(r.storeChanged, false); assert.equal(r.status, "active"); // no write, no reauth_required mark
  assert.ok(r.blocked > 0); // the CLI guard sees it and fails the package
  for (const v of Object.values(r.out)) assert.notEqual(v, undefined);
});

test("cafe24 guard: the running server (no CAFE24_TOKEN_REFRESH) still refreshes on 401 as before", async () => {
  const r = await run(null);
  assert.equal(r.mode, "on");
  assert.ok(r.oauth > 0); assert.equal(r.blocked, 0);
});
