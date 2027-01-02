// STEP 03-D-E: registry write API (register, period edit). Temporary stores and a fake Cafe24 category reader only.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { initRegistryStore, registryStorePath, registerPromotion, getPromotion } from "../scripts/promotion-registry.mjs";
import { createPromotionRegistryApi, promotionIdFor } from "../scripts/promotion-registry-api.mjs";

const NOW = () => Date.parse("2026-12-28T06:00:00Z");
const tree = { 471: [{ categoryNo: 471, name: "MERRY SAMPLAS", parentNo: 1 }, { categoryNo: 472, name: "THE DINNER PARTY", parentNo: 471 }], 425: [{ categoryNo: 425, name: "ONLINE GARAGE", parentNo: 1 }] };

function fresh({ seed = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "promo-registry-write-"));
  const path = registryStorePath(dir);
  const db = initRegistryStore(path);
  if (seed) registerPromotion(db, { promotionId: "merry-samplas-471", name: "MERRY SAMPLAS", rootCategoryNo: 471, startDate: "2026-12-17", periodSource: "seed" }, { actor: "seed", now: NOW });
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  return { dir, path };
}
const categories = { read: async (no) => tree[no] ?? null };
const api = (path, extra = {}) => createPromotionRegistryApi({ authorized: () => true, authorizedWrite: () => true, actorOf: () => "operator-session",
  readCategoryTree: (no) => categories.read(no), storePath: path, now: NOW, ...extra });
function call(handler, method, path, body, headers = { "content-type": "application/json" }) {
  return new Promise((resolve) => {
    const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === "string" ? body : JSON.stringify(body))]);
    Object.assign(req, { method, headers });
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, writeHead(status, h) { this.status = status; Object.assign(this.headers, h); }, end(text) { resolve({ status: this.status, body: JSON.parse(text) }); } };
    handler(req, res, new URL(`http://x${path}`));
  });
}
const P = "/api/promotion-registry/promotions";
// Preview, then the token that preview returned (a confirm must carry it).
const tokenOf = async (h, path, body) => (await call(h, "POST", path, body)).body.data.previewToken;
const fileHash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
function rows(path) {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 }); // the server may still be closing its connection
  const out = { promotions: db.prepare("SELECT COUNT(*) AS n FROM promotions").get().n, events: db.prepare("SELECT actor, action FROM promotion_events ORDER BY rowid").all().map((r) => `${r.actor}:${r.action}`) };
  db.close();
  return out;
}

test("register: preview changes nothing (store bytes, rows, audit); confirm writes once with an audit row; a second submit is refused", async () => {
  const { path } = fresh();
  const h = api(path);
  const body = { name: "NEW YEAR TEST", rootCategoryNo: 425, startDate: "2027-01-01", endDate: "2027-01-10", note: "test" };
  const before = fileHash(path);
  const preview = await call(h, "POST", P, body);
  assert.deepEqual([preview.status, preview.body.preview, preview.body.data.promotion.promotionId, preview.body.data.promotion.status], [200, true, "new-year-test-425", "UPCOMING"]);
  assert.deepEqual(preview.body.data.cafe24Category.root, tree[425][0]);
  assert.deepEqual(preview.body.data.defaultPeriod, { since: null, until: null, basis: "NOT_STARTED" });
  assert.equal(fileHash(path), before, "a preview leaves the store file unchanged");
  assert.deepEqual(rows(path), { promotions: 1, events: ["seed:REGISTER"] });
  const done = await call(h, "POST", P, { ...body, confirm: true, previewToken: preview.body.data.previewToken });
  assert.deepEqual([done.status, done.body.preview, done.body.data.promotion.periodSource, done.body.data.promotion.updatedBy], [200, false, "DIRECTOR (Marketing OS)", "operator-session"]);
  assert.deepEqual(rows(path), { promotions: 2, events: ["seed:REGISTER", "operator-session:REGISTER"] });
  const again = await call(h, "POST", P, { ...body, confirm: true, previewToken: preview.body.data.previewToken });
  assert.deepEqual([again.status, again.body.error], [409, "CONFLICT"], "a repeated submit cannot register twice");
  assert.equal(rows(path).promotions, 2);
  // No period entered: registered as period-unconfirmed, nothing guessed.
  const openBody = { name: "GARAGE OPEN", rootCategoryNo: 425 };
  const open = await call(h, "POST", P, { ...openBody, confirm: true, acknowledgeWarnings: true, previewToken: await tokenOf(h, P, openBody) });
  assert.deepEqual([open.status, open.body.data.promotion.startDate, open.body.data.promotion.periodSource, open.body.data.promotion.status], [200, null, null, "PERIOD_UNCONFIRMED"]);
  assert.equal(promotionIdFor("이런 ㅅㅂ", 437), "promotion-437");
});

test("register: inputs and the Cafe24 category are checked on preview and again on confirm", async () => {
  const { path } = fresh();
  const h = api(path);
  const cases = [
    [{ name: "X1", rootCategoryNo: 471, startDate: "2027-01-10", endDate: "2027-01-01" }, 400, "INVALID_PERIOD"],
    [{ name: "X2", rootCategoryNo: 471, endDate: "2027-01-01" }, 400, "INVALID_PERIOD"],
    [{ name: "X3", rootCategoryNo: 471, startDate: "2027-02-30" }, 400, "INVALID_PERIOD"],
    [{ name: "", rootCategoryNo: 471 }, 400, "INVALID_NAME"],
    [{ name: "X5", rootCategoryNo: "abc" }, 400, "INVALID_CATEGORY"],
    [{ name: "X6", rootCategoryNo: 999 }, 400, "CATEGORY_NOT_FOUND"],
    [{ name: "X7", rootCategoryNo: 425, note: "x".repeat(501) }, 400, "INVALID_TEXT"]
  ];
  for (const [body, status, error] of cases) {
    const r = await call(h, "POST", P, { ...body, confirm: true });
    assert.deepEqual([r.status, r.body.error], [status, error], JSON.stringify(body));
  }
  const ok = { name: "CHECK AGAIN", rootCategoryNo: 425 };
  assert.equal((await call(h, "POST", P, ok)).status, 200);
  categories.read = async () => { throw new Error("Cafe24 down"); };
  const down = await call(h, "POST", P, { ...ok, confirm: true });
  assert.deepEqual([down.status, down.body.error], [502, "CATEGORY_CHECK_FAILED"], "confirm reads the category again; a failed read never registers");
  categories.read = async () => null;
  assert.equal((await call(h, "POST", P, { ...ok, confirm: true })).body.error, "CATEGORY_NOT_FOUND", "category gone since the preview");
  categories.read = async (no) => tree[no] ?? null;
  assert.equal(rows(path).promotions, 1);
  assert.equal((await call(api(path, { readCategoryTree: null }), "POST", P, ok)).body.error, "CATEGORY_CHECK_UNAVAILABLE");
});

test("same root category: overlapping or unconfirmed periods are warned and need an explicit acknowledgement", async () => {
  const { path } = fresh();
  const h = api(path);
  const overlap = { name: "MERRY TWO", rootCategoryNo: 471, startDate: "2026-12-20", endDate: "2026-12-31" };
  const preview = await call(h, "POST", P, overlap);
  assert.deepEqual(preview.body.data.warnings.map((w) => [w.code, w.promotionId]), [["SAME_CATEGORY_PERIOD_OVERLAP", "merry-samplas-471"]]);
  const previewToken = preview.body.data.previewToken;
  const refused = await call(h, "POST", P, { ...overlap, confirm: true, previewToken });
  assert.deepEqual([refused.status, refused.body.error, refused.body.data.warnings.length], [409, "WARNINGS_NOT_ACKNOWLEDGED", 1]);
  assert.equal(rows(path).promotions, 1);
  assert.equal((await call(h, "POST", P, { ...overlap, confirm: true, acknowledgeWarnings: true, previewToken })).status, 200);
  const later = (await call(h, "POST", P, { name: "MERRY LATER", rootCategoryNo: 471, startDate: "2028-01-01" })).body.data.warnings;
  assert.deepEqual(later.map((w) => w.code), ["SAME_CATEGORY_PERIOD_OVERLAP", "SAME_CATEGORY"], "the seed has no end date, so it may still run in 2028");
  const unconfirmed = (await call(h, "POST", P, { name: "MERRY NO DATE", rootCategoryNo: 471 })).body.data.warnings;
  assert.deepEqual(unconfirmed.map((w) => w.code), ["SAME_CATEGORY_PERIOD_UNCONFIRMED", "SAME_CATEGORY_PERIOD_UNCONFIRMED"]);
  assert.deepEqual((await call(h, "POST", P, { name: "OTHER", rootCategoryNo: 425 })).body.data.warnings, []);
});

test("period edit: preview leaves the store unchanged; revision conflict and a missing revision are refused; every edit is audited", async () => {
  const { path } = fresh();
  const h = api(path);
  const url = `${P}/merry-samplas-471/period`;
  const before = fileHash(path);
  const preview = await call(h, "POST", url, { startDate: "2026-12-17", endDate: "2026-12-31", expectedRevision: 1 });
  assert.deepEqual([preview.status, preview.body.preview, preview.body.data.before.endDate, preview.body.data.promotion.endDate, preview.body.data.promotion.revision], [200, true, null, "2026-12-31", 2]);
  assert.equal(fileHash(path), before);
  assert.deepEqual((await call(h, "POST", url, { startDate: "2026-12-17", endDate: "2026-12-31" })).body.error, "REVISION_REQUIRED");
  const done = await call(h, "POST", url, { startDate: "2026-12-17", endDate: "2026-12-31", expectedRevision: 1, confirm: true, previewToken: preview.body.data.previewToken });
  assert.deepEqual([done.status, done.body.data.promotion.revision, done.body.data.resultSchedule[0]], [200, 2, { point: "CLOSE", dueDay: "2027-01-01" }]);
  const stale = await call(h, "POST", url, { startDate: "2026-12-17", endDate: "2027-01-05", expectedRevision: 1, confirm: true });
  assert.deepEqual([stale.status, stale.body.error], [409, "REVISION_CONFLICT"], "a second editor working from revision 1, or a double submit");
  assert.deepEqual((await call(h, "POST", url, { startDate: "2026-12-31", endDate: "2026-12-17", expectedRevision: 2, confirm: true })).body.error, "INVALID_PERIOD");
  assert.deepEqual((await call(h, "POST", `${P}/unknown-promo/period`, { expectedRevision: 1 })).status, 404);
  assert.deepEqual(rows(path).events, ["seed:REGISTER", "operator-session:UPDATE_PERIOD"]);
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(path);
  assert.equal(getPromotion(db, "merry-samplas-471").endDate, "2026-12-31");
  db.close();
});

test("write guards: operator action required, JSON only, size cap, no store (never created), no delete route", async () => {
  const { path } = fresh();
  const denied = await call(api(path, { authorizedWrite: () => false }), "POST", P, { name: "X", rootCategoryNo: 425, confirm: true });
  assert.deepEqual([denied.status, denied.body.error], [401, "UNAUTHORIZED"]);
  assert.equal((await call(api(path), "POST", P, "name=X", { "content-type": "application/x-www-form-urlencoded" })).status, 415, "a cross-site form post cannot send JSON");
  assert.equal((await call(api(path), "POST", P, "{bad")).body.error, "INVALID_JSON");
  assert.equal((await call(api(path), "POST", P, { name: "X", note: "y".repeat(20000) })).status, 413);
  for (const method of ["DELETE", "PUT", "PATCH"]) assert.equal((await call(api(path), method, `${P}/merry-samplas-471`, {})).status, 405, method);
  assert.equal((await call(api(path), "GET", `${P}/merry-samplas-471/period`)).status, 405);
  const dir = mkdtempSync(join(tmpdir(), "promo-registry-write-"));
  const missing = registryStorePath(dir);
  const none = await call(api(missing), "POST", P, { name: "X", rootCategoryNo: 425, confirm: true });
  assert.deepEqual([none.status, none.body.error, existsSync(missing)], [503, "STORE_UNAVAILABLE", false]);
  assert.equal((await call(api(missing), "GET", P)).body.error, "STORE_UNAVAILABLE");
});

// The real server: cross-origin and session-less writes are refused before the store is touched (CSRF).
function http(port, method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { Host: "os.example", ...headers } }, (res) => {
      let text = ""; res.setEncoding("utf8"); res.on("data", (c) => { text += c; }); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}
test("server: operator session plus same Origin required for writes; reads need the session too", { timeout: 60_000 }, async () => {
  const { dir, path } = fresh();
  const port = 19000 + Math.floor(Math.random() * 500);
  const env = { ...process.env, WORK_DIR: dir, CAFE24_TOKEN_STORE_DIR: dir, HOST: "127.0.0.1", PORT: String(port), ECOUNT_AUTO_SYNC: "off", SAMPLAS_OPERATOR_BASIC_AUTH: "operator:correct" };
  delete env.CAFE24_PROXY_BASIC_AUTH;
  const child = spawn(process.execPath, ["server.mjs"], { cwd: new URL("..", import.meta.url), env, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("start timeout")), 15_000);
      child.stdout.on("data", (c) => { if (String(c).includes("SAMPLAS Marketing OS running")) { clearTimeout(t); resolve(); } });
      child.once("exit", (code) => reject(new Error(`exited ${code}`)));
    });
    const url = `${P}/merry-samplas-471/period`;
    const body = JSON.stringify({ startDate: "2026-12-17", endDate: "2026-12-31", expectedRevision: 1, confirm: true });
    const json = { "content-type": "application/json" };
    assert.equal((await http(port, "GET", P)).status, 401, "no session: no read");
    assert.equal((await http(port, "POST", url, { headers: json, body })).status, 401, "no session: no write");
    const login = await http(port, "POST", "/api/operator/session", { headers: { Authorization: `Basic ${Buffer.from("operator:correct").toString("base64")}` } });
    const cookie = String(login.headers["set-cookie"]).split(";")[0];
    assert.match(cookie, /^samplas_operator=/);
    assert.equal((await http(port, "GET", P, { headers: { Cookie: cookie } })).status, 200);
    assert.equal((await http(port, "POST", url, { headers: { ...json, Cookie: cookie, Origin: "https://evil.example" }, body })).status, 401, "foreign Origin: refused");
    assert.equal((await http(port, "POST", url, { headers: { ...json, Cookie: cookie }, body })).status, 401, "no Origin: refused");
    assert.equal(rows(path).events.length, 1, "refused writes left no trace");
    const same = { ...json, Cookie: cookie, Origin: "https://os.example" };
    const shown = JSON.parse((await http(port, "POST", url, { headers: same, body: JSON.stringify({ ...JSON.parse(body), confirm: false }) })).body);
    const ok = await http(port, "POST", url, { headers: same, body: JSON.stringify({ ...JSON.parse(body), previewToken: shown.data.previewToken }) });
    assert.equal(ok.status, 200);
    assert.deepEqual(rows(path).events, ["seed:REGISTER", "operator-session:UPDATE_PERIOD"]);
  } finally { child.kill("SIGTERM"); }
});

// STEP 03-D-E-F: a confirm must carry the server's preview token. The token signs what the preview showed (kind, target
// id, normalized input, target revision, warnings with each warned promotion's revision); the server recomputes it
// inside the write transaction and refuses any difference with 409 and a fresh preview.
test("preview token: a confirm after a new overlap, with a missing, tampered, reused or foreign token, is refused with a fresh preview and leaves no trace", async () => {
  const { path } = fresh();
  const h = api(path);
  const A = { name: "MERRY TWO", rootCategoryNo: 471, startDate: "2026-12-20", endDate: "2026-12-31" };
  const previewA = await call(h, "POST", P, A);
  const tokenA = previewA.body.data.previewToken;
  assert.match(String(tokenA), /^[0-9a-f]{64}$/, "a preview returns a token");
  assert.equal(previewA.body.data.warnings.length, 1);
  // Another operator registers an overlap after A's preview (the STEP 03-D-E-R failure scenario).
  const pB = await call(h, "POST", P, { name: "MERRY THREE", rootCategoryNo: 471, startDate: "2026-12-22", endDate: "2026-12-30" });
  assert.equal((await call(h, "POST", P, { name: "MERRY THREE", rootCategoryNo: 471, startDate: "2026-12-22", endDate: "2026-12-30", confirm: true, acknowledgeWarnings: true, previewToken: pB.body.data.previewToken })).status, 200);
  const before = { hash: fileHash(path), rows: rows(path) };
  const stale = await call(h, "POST", P, { ...A, confirm: true, acknowledgeWarnings: true, previewToken: tokenA });
  assert.deepEqual([stale.status, stale.body.ok, stale.body.error], [409, false, "PREVIEW_MISMATCH"], "the old acknowledgement does not cover the new warning");
  assert.deepEqual(stale.body.data.warnings.map((w) => w.promotionId).sort(), ["merry-samplas-471", "merry-three-471"], "the fresh preview lists both warnings");
  assert.notEqual(stale.body.data.previewToken, tokenA);
  const refusals = {
    missing: { ...A, confirm: true, acknowledgeWarnings: true },
    tampered: { ...A, confirm: true, acknowledgeWarnings: true, previewToken: stale.body.data.previewToken.replace(/^./, (c) => (c === "0" ? "1" : "0")) },
    notAString: { ...A, confirm: true, acknowledgeWarnings: true, previewToken: 12345 },
    otherInput: { ...A, endDate: "2027-01-05", confirm: true, acknowledgeWarnings: true, previewToken: stale.body.data.previewToken },
    otherName: { ...A, name: "MERRY TWO B", confirm: true, acknowledgeWarnings: true, previewToken: stale.body.data.previewToken },
    otherApi: { ...A, confirm: true, acknowledgeWarnings: true, previewToken: (await call(api(path), "POST", P, A)).body.data.previewToken }
  };
  for (const [k, body] of Object.entries(refusals)) {
    const r = await call(h, "POST", P, body);
    assert.deepEqual([r.status, r.body.error], [409, k === "missing" ? "PREVIEW_REQUIRED" : "PREVIEW_MISMATCH"], k);
    assert.match(String(r.body.data?.previewToken), /^[0-9a-f]{64}$/, `${k}: a fresh preview comes back`);
  }
  assert.deepEqual({ hash: fileHash(path), rows: rows(path) }, before, "no refused confirm wrote anything");
  const ok = await call(h, "POST", P, { ...A, confirm: true, acknowledgeWarnings: true, previewToken: stale.body.data.previewToken });
  assert.equal(ok.status, 200, "confirmed after the DIRECTOR saw the fresh preview");
  const again = await call(h, "POST", P, { ...A, confirm: true, acknowledgeWarnings: true, previewToken: stale.body.data.previewToken });
  assert.deepEqual([again.status, again.body.error], [409, "CONFLICT"], "a reused token cannot register twice");
});

test("preview token: period edits bind the revision and the kind; a write that lands between the checks and the transaction is caught", async () => {
  const { path } = fresh();
  const h = api(path);
  const url = `${P}/merry-samplas-471/period`;
  const body = { startDate: "2026-12-17", endDate: "2026-12-31", expectedRevision: 1 };
  const t1 = (await call(h, "POST", url, body)).body.data.previewToken;
  assert.equal((await call(h, "POST", url, { ...body, confirm: true, previewToken: (await call(h, "POST", P, { name: "X", rootCategoryNo: 425 })).body.data.previewToken })).body.error, "PREVIEW_MISMATCH", "a register token is no period token");
  assert.equal((await call(h, "POST", url, { ...body, confirm: true, previewToken: t1 })).status, 200);
  const reuse = await call(h, "POST", url, { ...body, expectedRevision: 2, confirm: true, previewToken: t1 });
  assert.deepEqual([reuse.status, reuse.body.error], [409, "PREVIEW_MISMATCH"], "the token was for revision 1");
  assert.equal((await call(h, "POST", url, { ...body, confirm: true, previewToken: t1 })).body.error, "REVISION_CONFLICT");
  // A warned promotion changing its own period also invalidates the token.
  const g = { name: "GARAGE A", rootCategoryNo: 425, startDate: "2027-01-01", endDate: "2027-01-31" };
  assert.equal((await call(h, "POST", P, { ...g, confirm: true, previewToken: (await call(h, "POST", P, g)).body.data.previewToken })).status, 200);
  const g2 = { name: "GARAGE B", rootCategoryNo: 425, startDate: "2027-03-01", endDate: "2027-03-31" };
  const tg2 = (await call(h, "POST", P, g2)).body.data.previewToken;
  const gUrl = `${P}/garage-a-425/period`;
  const gEdit = { startDate: "2027-01-01", endDate: "2027-03-15", expectedRevision: 1 };
  assert.equal((await call(h, "POST", gUrl, { ...gEdit, confirm: true, previewToken: (await call(h, "POST", gUrl, gEdit)).body.data.previewToken })).status, 200);
  const moved = await call(h, "POST", P, { ...g2, confirm: true, acknowledgeWarnings: true, previewToken: tg2 });
  assert.deepEqual([moved.status, moved.body.error, moved.body.data.warnings[0].code], [409, "PREVIEW_MISMATCH", "SAME_CATEGORY_PERIOD_OVERLAP"]);
  // Race: another writer commits between the category re-check (outside the transaction) and the confirm's transaction.
  const c = { name: "MERRY RACE", rootCategoryNo: 471, startDate: "2027-05-01", endDate: "2027-05-31" };
  const tc = (await call(h, "POST", P, c)).body.data.previewToken;
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  categories.read = async (no) => {
    const db = new DatabaseSync(path, { timeout: 5000 });
    registerPromotion(db, { promotionId: "merry-intruder-471", name: "MERRY INTRUDER", rootCategoryNo: 471, startDate: "2027-05-10", endDate: "2027-05-20", periodSource: "x" }, { actor: "intruder", now: NOW });
    db.close();
    categories.read = async (n) => tree[n] ?? null;
    return tree[no] ?? null;
  };
  const raced = await call(h, "POST", P, { ...c, confirm: true, acknowledgeWarnings: true, previewToken: tc });
  assert.deepEqual([raced.status, raced.body.error], [409, "PREVIEW_MISMATCH"]);
  assert.ok(raced.body.data.warnings.some((w) => w.promotionId === "merry-intruder-471"));
  assert.equal(rows(path).events.filter((e) => e.endsWith(":REGISTER")).length, 3, "seed, GARAGE A, intruder: MERRY RACE was not written");
});

test("STEP 02-B-R-2 operation type: default FIXED_PERIOD, EVERGREEN only when sent, unknown refused, preview token binds it, period edit never changes it", async () => {
  const { path } = fresh();
  const h = api(path);
  const register = async (body) => {
    const preview = await call(h, "POST", P, body);
    if (preview.status !== 200) return preview;
    return call(h, "POST", P, { ...body, confirm: true, acknowledgeWarnings: true, previewToken: preview.body.data.previewToken });
  };
  const plain = await register({ name: "SPRING SALE", rootCategoryNo: 471 });
  assert.deepEqual([plain.status, plain.body.data.promotion.operationType], [200, "FIXED_PERIOD"]);
  const garage = await register({ name: "ONLINE GARAGE SALE", rootCategoryNo: 425, operationType: "EVERGREEN" });
  assert.deepEqual([garage.status, garage.body.data.promotion.operationType], [200, "EVERGREEN"]);
  const bad = await call(h, "POST", P, { name: "BAD TYPE", rootCategoryNo: 425, operationType: "ALWAYS" });
  assert.deepEqual([bad.status, bad.body.error], [400, "INVALID_OPERATION_TYPE"]);
  // A token from a FIXED_PERIOD preview does not confirm an EVERGREEN registration.
  const token = await tokenOf(h, P, { name: "SWAP TEST", rootCategoryNo: 425 });
  const swapped = await call(h, "POST", P, { name: "SWAP TEST", rootCategoryNo: 425, operationType: "EVERGREEN", confirm: true, previewToken: token });
  assert.equal(swapped.status, 409);
  // The seeded MERRY row (registered before operation types) stays FIXED_PERIOD; a period edit carrying operationType ignores it.
  const periodPath = `${P}/merry-samplas-471/period`;
  const edit = { startDate: "2026-12-17", endDate: "2026-12-28", expectedRevision: 1, operationType: "EVERGREEN" };
  const ptoken = await tokenOf(h, periodPath, edit);
  const edited = await call(h, "POST", periodPath, { ...edit, confirm: true, acknowledgeWarnings: true, previewToken: ptoken });
  assert.equal(edited.status, 200);
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  const types = Object.fromEntries(db.prepare("SELECT promotion_id, operation_type FROM promotions").all().map((r) => [r.promotion_id, r.operation_type]));
  db.close();
  assert.deepEqual(types, { "merry-samplas-471": "FIXED_PERIOD", "spring-sale-471": "FIXED_PERIOD", "online-garage-sale-425": "EVERGREEN" });
  const again = await call(h, "POST", P, { name: "ONLINE GARAGE SALE", rootCategoryNo: 425, operationType: "FIXED_PERIOD" });
  assert.equal(again.status, 409, "re-registering the same promotion (to change its type) is refused");
});
