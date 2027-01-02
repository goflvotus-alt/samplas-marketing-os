// STEP 02-B-R: GET /api/promotion/:categoryNo/summary?promotionId= over HTTP, on a spawned server with a temp WORK_DIR
// and no Cafe24 credentials (no Cafe24 call can succeed). Test store only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { initRegistryStore, registerPromotion, registryStorePath } from "../scripts/promotion-registry.mjs";

const internal = "proxy:correct-internal-secret";
const basic = (value) => `Basic ${Buffer.from(value).toString("base64")}`;
const who = { actor: "director@test", now: () => Date.parse("2026-12-16T00:00:00Z") };

test("summary by promotionId: 503 without a store, 404 unknown promotion, 400 category mismatch; EVERGREEN answers like the current-category route", { timeout: 60000 }, async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const dir = await mkdtemp(join(tmpdir(), "promo-summary-http-"));
  await writeFile(join(dir, "brand-master.json"), JSON.stringify({ brands: [] }));
  for (const name of ["product-registry.json", "product-registry-review-queue.json", "brand-commercial-policy.json", "brand-sourcing-master.json"]) {
    await writeFile(join(dir, name), JSON.stringify({ entries: [], brands: [], policies: [] }));
  }
  const probe = createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening");
  const port = probe.address().port; await new Promise((resolve) => probe.close(resolve));
  const child = spawn(process.execPath, [join(root, "server.mjs")], { cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WORK_DIR: dir, HOST: "127.0.0.1", PORT: String(port), CAFE24_PROXY_BASIC_AUTH: internal, CAFE24_MALL_ID: "", ECOUNT_AUTO_SYNC: "off",
      CAFE24_TOKEN_STORE_DIR: dir, API_READ_AUTH: "", CAFE24_PROXY_BASE_URL: "", META_ACCESS_TOKEN: "", INSTAGRAM_ACCESS_TOKEN: "", DROPBOX_REFRESH_TOKEN: "", NAVER_ADS_API_KEY: "" } });
  const get = (path) => new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { host: "127.0.0.1", authorization: basic(internal) } }, (res) => {
      let body = ""; res.on("data", (chunk) => { body += chunk; }); res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
    });
    req.on("error", reject); req.end();
  });
  const q = "since=2026-12-01&until=2026-12-28";
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("server start timeout")), 20000);
      child.stdout.on("data", (chunk) => { if (String(chunk).includes("running at")) { clearTimeout(timer); resolve(); } });
      let stderr = ""; child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`server exit ${code}: ${stderr.slice(-500)}`)); });
    });
    const none = await get(`/api/promotion/471/summary?${q}&promotionId=merry-samplas-471`);
    assert.deepEqual([none.status, none.body.ok, none.body.error], [503, false, "STORE_UNAVAILABLE"], "no store: refused, never the current category");

    const db = initRegistryStore(registryStorePath(dir));
    registerPromotion(db, { promotionId: "merry-samplas-471", name: "MERRY SAMPLAS", rootCategoryNo: 471 }, who); // period not confirmed
    registerPromotion(db, { promotionId: "online-garage-sale-425", name: "ONLINE GARAGE SALE", rootCategoryNo: 425, operationType: "EVERGREEN" }, who);
    db.close();

    const missing = await get(`/api/promotion/471/summary?${q}&promotionId=nope-sale-471`);
    assert.deepEqual([missing.status, missing.body.error], [404, "PROMOTION_NOT_FOUND"]);
    const mismatch = await get(`/api/promotion/425/summary?${q}&promotionId=merry-samplas-471`);
    assert.deepEqual([mismatch.status, mismatch.body.error], [400, "CATEGORY_MISMATCH"]);
    assert.equal((await get(`/api/promotion/471/summary?${q}&promotionId=Bad_Id`)).status, 400);

    const fixed = await get(`/api/promotion/471/summary?${q}&promotionId=merry-samplas-471`);
    assert.equal(fixed.status, 200);
    assert.deepEqual([fixed.body.operationType, fixed.body.productSales.status, fixed.body.productSales.unverified, fixed.body.productSales.amount],
      ["FIXED_PERIOD", "UNAVAILABLE", ["PROMOTION_PERIOD_UNCONFIRMED"], null], "FIXED_PERIOD without a period: no figures, no current-category fallback");

    const plain = await get(`/api/promotion/425/summary?${q}`);
    const evergreen = await get(`/api/promotion/425/summary?${q}&promotionId=online-garage-sale-425`);
    assert.equal(evergreen.status, plain.status);
    const { promotionId, promotionName, operationType, attribution, membership, ...rest } = evergreen.body;
    assert.deepEqual([promotionId, operationType, membership.historyPreserved], ["online-garage-sale-425", "EVERGREEN", false]);
    const { membership: plainMembership, promotionName: _plainName, ...plainRest } = plain.body;
    assert.deepEqual({ ...membership, historyPreserved: undefined }, { ...plainMembership, historyPreserved: undefined }, "same membership as the current-category route");
    assert.deepEqual(rest, plainRest, "EVERGREEN: every figure as the unregistered current-category route");
  } finally {
    child.kill("SIGTERM");
  }
});
