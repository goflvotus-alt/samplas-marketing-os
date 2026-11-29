// API integration for META CATALOG INTEGRITY: a real server.mjs child process on a temp WORK_DIR, with Cafe24 and
// Meta served by a local fake of the Render proxy (META_GRAPH_PROXY=on). No real Meta, Cafe24 or storefront call
// is made (landing_checks=0), no token is set, and the temp WORK_DIR keeps production automation off.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request, createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, writeFile, readFile, rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const basic = (value) => `Basic ${Buffer.from(value).toString("base64")}`;
const PROXY_AUTH = "proxy:correct";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Fake Render proxy. fake.mode: "ok" | "partial" (catalog page 2 fails); fake.delayMs slows the catalog read.
function startFakeProxy() {
  const fake = { mode: "ok", delayMs: 0, graphCalls: 0, cafe24Calls: 0, methods: new Set() };
  const item = (no, v) => ({ id: `${no}${v}`, retailer_id: `${no}.P0000AA${v}`, retailer_product_group_id: String(no), name: `item ${no}`, availability: "in stock", url: `https://samplas.co.kr/product/detail.html?product_no=${no}&cafe_mkt=gmpfbe_ct` });
  const server = createServer(async (req, res) => {
    fake.methods.add(req.method);
    const url = new URL(req.url, "http://fake");
    const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== basic(PROXY_AUTH)) return send(401, { error: "Unauthorized" });
    if (url.pathname === "/api/cafe24/products/full-catalog") {
      fake.cafe24Calls++;
      const since = Number(url.searchParams.get("since_product_no"));
      const all = [1, 2, 3, 4].map((no) => ({ product_no: no, brand_code: "B0000BFA", product_name: `[A] item ${no}`, display: "T", selling: "T", sold_out: "F", price: "1000.00" }));
      return send(200, { products: all.filter((p) => p.product_no > since) });
    }
    if (url.pathname === "/api/cafe24/brand-products") {
      fake.cafe24Calls++;
      const nos = String(url.searchParams.get("product_nos")).split(",").map(Number);
      return send(200, { ok: true, products: nos.map((no) => ({ product_no: no, brand_code: url.searchParams.get("brand_code"), variants: [{ variant_code: "P0000AAA000A", display: "T", selling: "T", quantity: 2, use_inventory: "T" }] })) });
    }
    if (url.pathname === "/api/meta/graph-read") {
      fake.graphCalls++;
      const path = url.searchParams.get("path");
      if (path === "9") return send(200, { id: "9", product_count: 3 });
      if (path === "9/products") {
        if (fake.delayMs) await sleep(fake.delayMs);
        if (!url.searchParams.get("after")) return send(200, { data: [item(1, "A"), item(2, "A")], paging: { cursors: { after: "c1" }, next: "https://graph.facebook.com/v25.0/9/products?after=c1" } });
        if (fake.mode === "partial") return send(400, { error: { message: "(#200) Permissions error", code: 200 } });
        return send(200, { data: [{ ...item(9, "A"), url: "https://samplas.co.kr/product/old/9/" }] });
      }
      if (path === "act_1/ads") return send(200, { data: [{ id: "11", name: "A", effective_status: "ACTIVE", creative: { object_story_spec: { link_data: { link: "https://samplas.co.kr/p" } }, url_tags: "utm_source=meta&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}" } }] });
      if (path === "act_1/insights") return send(200, { data: [{ ad_id: "11", product_id: "9.P0000AAA, x", impressions: "5", clicks: "1", spend: "70" }] });
      if (path === "") return send(200, { 12: { id: "12", name: "new", effective_status: "PENDING_REVIEW", creative: { object_story_spec: { link_data: { link: "https://samplas.co.kr/p" } }, url_tags: "utm_campaign={{campaign.name}}" } } });
      return send(404, { error: { message: "unknown path" } });
    }
    return send(404, { error: "not found" });
  });
  return { fake, server };
}

function call(port, path, { method = "GET", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { host: "production.example", ...headers } }, (res) => {
      let body = "";
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => { let parsed = null; try { parsed = JSON.parse(body); } catch { /* not JSON */ } resolve({ status: res.statusCode, body: parsed }); });
    });
    req.on("error", reject);
    req.end();
  });
}

async function freePort() {
  const probe = createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening");
  const port = probe.address().port; await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function startServer(dir, proxyPort) {
  // Seed files the intelligence service needs at boot (same as api-read-auth.test.mjs).
  await writeFile(join(dir, "brand-master.json"), JSON.stringify({ brands: [] }));
  for (const name of ["product-registry.json", "product-registry-review-queue.json", "brand-commercial-policy.json", "brand-sourcing-master.json"]) await writeFile(join(dir, name), JSON.stringify({ entries: [], brands: [], policies: [] }));
  const port = await freePort();
  const child = spawn(process.execPath, [join(root, "server.mjs")], { cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ECOUNT_AUTO_SYNC: "off", WORK_DIR: dir, HOST: "127.0.0.1", PORT: String(port), API_READ_AUTH: "",
      CAFE24_PROXY_BASIC_AUTH: PROXY_AUTH, CAFE24_PROXY_BASE_URL: `http://127.0.0.1:${proxyPort}`, META_GRAPH_PROXY: "on",
      SAMPLAS_OPERATOR_BASIC_AUTH: "op:correct", META_AD_ACCOUNT_ID: "act_1", META_CATALOG_ID: "9",
      META_ACCESS_TOKEN: "", INSTAGRAM_ACCESS_TOKEN: "", DROPBOX_REFRESH_TOKEN: "", NAVER_ADS_API_KEY: "" } });
  child.stderr.resume();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("server start timeout")), 15000);
    child.stdout.on("data", (c) => { if (String(c).includes("running at")) { clearTimeout(timer); resolve(); } });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`server exit ${code}`)); });
  });
  return { port, pid: child.pid, stop: async () => { if (child.exitCode === null) { child.kill("SIGKILL"); await once(child, "exit"); } } };
}

const AUTH = { authorization: basic(PROXY_AUTH) };
const RUN = "/api/diagnostics/meta-catalog-integrity/run?landing_checks=0&standard_sample=0";
async function waitFor(port, predicate, timeoutMs = 20000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const status = await call(port, "/api/diagnostics/meta-catalog-integrity", { headers: AUTH });
    if (predicate(status.body)) return status.body;
    if (Date.now() > until) throw new Error(`timeout: ${JSON.stringify(status.body?.run)}`);
    await sleep(200);
  }
}

test("META CATALOG INTEGRITY API: auth, run/result split, single run, partial failure, restart recovery", { timeout: 120000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "catalog-integrity-api-"));
  const { fake, server: proxy } = startFakeProxy();
  proxy.listen(0, "127.0.0.1"); await once(proxy, "listening");
  let srv;
  try {
    srv = await startServer(dir, proxy.address().port);
    const { port } = srv;

    // Authentication: anonymous, wrong Basic and a forged session cookie are refused before any work.
    for (const [path, method] of [["/api/diagnostics/meta-catalog-integrity", "GET"], [RUN, "POST"], ["/api/diagnostics/meta-ad-utm-preflight?ad_ids=12", "GET"]]) {
      assert.equal((await call(port, path, { method })).status, 401, `anonymous ${method} ${path}`);
      assert.equal((await call(port, path, { method, headers: { authorization: basic("proxy:wrong") } })).status, 401);
      assert.equal((await call(port, path, { method, headers: { cookie: "samplas_operator=forged" } })).status, 401);
    }
    assert.equal(fake.graphCalls + fake.cafe24Calls, 0, "refused requests read nothing");
    // Methods: the result route is GET only, the run route POST only.
    assert.equal((await call(port, "/api/diagnostics/meta-catalog-integrity", { method: "POST", headers: AUTH })).status, 405);
    assert.equal((await call(port, RUN, { headers: AUTH })).status, 405);

    // No run yet.
    const empty = await call(port, "/api/diagnostics/meta-catalog-integrity", { headers: AUTH });
    assert.equal(empty.status, 200); assert.equal(empty.body.latest, null); assert.equal(empty.body.run, null);
    assert.equal(empty.body.storage.kind, "local", "not on Render: no persistent-disk claim");

    // Start returns at once; a second start while running is refused; the result route reports RUNNING.
    fake.delayMs = 1500;
    const started = await call(port, RUN, { method: "POST", headers: AUTH });
    assert.equal(started.status, 202); assert.ok(started.body.runId);
    const second = await call(port, RUN, { method: "POST", headers: AUTH });
    assert.equal(second.status, 409); assert.equal(second.body.runId, started.body.runId);
    const running = await call(port, "/api/diagnostics/meta-catalog-integrity", { headers: AUTH });
    assert.equal(running.body.run.state, "RUNNING");
    const done = await waitFor(port, (b) => b.run?.state && b.run.state !== "RUNNING");
    fake.delayMs = 0;
    assert.equal(done.run.state, "COMPLETE");
    assert.equal(done.latest.runId, started.body.runId);
    assert.equal(done.latest.counts.DELETED_REMAINING, 1); assert.equal(done.latest.counts.LEGACY_ID, 1);
    assert.equal(done.latest.counts.MISSING_IN_META, 2); assert.equal(done.latest.counts.MISSING_SYNC_GAP, 2);
    assert.deepEqual(done.latest.exclusionFilter, { retailer_id: { is_not_any: ["9.P0000AAA"] } });
    assert.deepEqual(done.latest.costByType.DELETED_REMAINING, { impressions: 5, clicks: 1, spend: 70 });
    assert.equal(done.latest.ads.summary.OK, 1);
    assert.equal(done.latest.weeklySection.title, "META CATALOG INTEGRITY");

    // Partial Meta read: INCOMPLETE, nothing confirmed, no filter, last COMPLETE report untouched.
    fake.mode = "partial";
    assert.equal((await call(port, RUN, { method: "POST", headers: AUTH })).status, 202);
    const partial = await waitFor(port, (b) => b.run?.state && b.run.state !== "RUNNING" && b.run.runId !== started.body.runId);
    assert.equal(partial.run.state, "INCOMPLETE"); assert.match(partial.run.incomplete[0], /META_CATALOG/);
    assert.equal(partial.latest.runId, started.body.runId, "latest stays the last complete run");
    const incomplete = JSON.parse(await readFile(join(dir, "meta-catalog-integrity", "last-incomplete.json"), "utf8"));
    assert.equal(incomplete.confirmed, false); assert.equal(incomplete.exclusionFilter, null); assert.deepEqual(incomplete.products, []);
    fake.mode = "ok";

    // Pre-launch UTM check of a new ad in review: name-based UTM fails.
    const preflight = await call(port, "/api/diagnostics/meta-ad-utm-preflight?ad_ids=12", { headers: AUTH });
    assert.equal(preflight.status, 200); assert.equal(preflight.body.failed, 1); assert.equal(preflight.body.results[0].status, "NAME_BASED");
    assert.equal((await call(port, "/api/diagnostics/meta-ad-utm-preflight?ad_ids=12x", { headers: AUTH })).body.ok, false);

    // Restart: the last complete report survives; a RUNNING status left by a dead process reads INTERRUPTED and
    // its stale lock does not block a new run.
    await srv.stop();
    await writeFile(join(dir, "meta-catalog-integrity", "status.json"), JSON.stringify({ runId: "dead", state: "RUNNING", startedAt: new Date().toISOString() }));
    srv = await startServer(dir, proxy.address().port);
    // Worst case on Render: the restarted process got the same PID as the one that wrote the lock.
    await writeFile(join(dir, "meta-catalog-integrity", "run.lock"), JSON.stringify({ runId: "dead", pid: srv.pid, bootId: "previous-boot", startedAt: new Date().toISOString() }));
    const after = await call(srv.port, "/api/diagnostics/meta-catalog-integrity", { headers: AUTH });
    assert.equal(after.body.latest.runId, started.body.runId);
    assert.equal(after.body.run.state, "INTERRUPTED");
    const retaken = await call(srv.port, RUN, { method: "POST", headers: AUTH });
    assert.equal(retaken.status, 202);
    const final = await waitFor(srv.port, (b) => b.run?.runId === retaken.body.runId && b.run.state !== "RUNNING");
    assert.equal(final.run.state, "COMPLETE");
    assert.equal(final.latest.diff.baseline, false, "diff against the report kept across the restart");

    // Read-only: the fake proxy only ever saw GET.
    assert.deepEqual([...fake.methods], ["GET"]);
  } finally {
    await srv?.stop();
    await new Promise((resolve) => proxy.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test("single run across processes: a live lock held by another process blocks a start", { timeout: 60000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "catalog-integrity-lock-"));
  const { server: proxy } = startFakeProxy();
  proxy.listen(0, "127.0.0.1"); await once(proxy, "listening");
  let srv;
  try {
    await mkdir(join(dir, "meta-catalog-integrity"), { recursive: true });
    // process.pid of this test runner is alive: the lock counts as held by another process.
    await writeFile(join(dir, "meta-catalog-integrity", "run.lock"), JSON.stringify({ runId: "other", pid: process.pid, startedAt: new Date().toISOString() }));
    srv = await startServer(dir, proxy.address().port);
    const blocked = await call(srv.port, RUN, { method: "POST", headers: AUTH });
    assert.equal(blocked.status, 409); assert.equal(blocked.body.runId, "other");
  } finally {
    await srv?.stop();
    await new Promise((resolve) => proxy.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
