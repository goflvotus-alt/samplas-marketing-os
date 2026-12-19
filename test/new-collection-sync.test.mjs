import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { applyNewCollectionFilter } from "../scripts/new-collection-meta-write.mjs";
import { stat } from "node:fs/promises";
import { activeSeasons, filterParts, kstDate, registrationWindow, appendVerifiedNumbers, compareMembers, pinnedTarget, planNewCollection, runNewCollection, sha256, targetSha256 } from "../scripts/new-collection-sync.mjs";

const filter = JSON.stringify({ and: [
  { retailer_product_group_id: { is_any: ["1", "2"] } },
  { not: { or: [{ brand: { eq: "carnet archive" } }] } }
] });
const option = (id, n, availability = "in stock") => ({
  id, retailer_product_group_id: n, productNo: n, availability, eligible: availability === "in stock"
});

function fixture() {
  const at = new Date().toISOString();
  const season = activeSeasons(kstDate(new Date(at)))[0];
  const source = rows => ({ at, completeness: "COMPLETE", rows });
  const items = [option("old", "1", "out of stock"), option("new", "2"), option("sold", "2", "out of stock")];
  return {
    ecount: source([{ productNo: "2", code: `CAR${season}OT001`, barcode: `CAR${season}OT001`, exact: true, consignment: false, stock: 1 }]),
    cafe24: source([{ productNo: "2", brandCode: "B00000KU", identityKey: "a", createdDate: at, display: true, selling: true, soldOut: false }]),
    policy: source([{ brandCode: "B00000KU", commercial: "CONSIGNMENT", master: "HYBRID",
      approvedProductNumbers: ["2"], conflict: false }]),
    garage: source([]), discount: source([]),
    meta: { ...source(items), current: items.slice(0, 1), filter }
  };
}

test("C preserves the original branch and appends unique product numbers", () => {
  const next = appendVerifiedNumbers(filter, ["2", "2"]);
  assert.deepEqual(JSON.parse(next).or[0], JSON.parse(filter));
  assert.equal(appendVerifiedNumbers(next, ["2"]), next);
  assert.deepEqual(JSON.parse(appendVerifiedNumbers(next, ["3"])).or[1].and, [
    { retailer_product_group_id: { is_any: ["2", "3"] } }, { availability: { eq: "in stock" } }
  ]);
  assert.throws(() => appendVerifiedNumbers('{"or":[]}', ["2"]), /Unrecognized/);
});

test("daily plan keeps existing options and includes only in-stock options of an approved product", () => {
  const data = fixture();
  const result = planNewCollection(data);
  assert.deepEqual(result.candidates, ["2"]);
  assert.deepEqual([...result.expected], ["old", "new"]);
  data.meta.filter = result.filter;
  assert.deepEqual(planNewCollection(data).candidates, []);
});

test("blocks stale and partial sources", () => {
  const data = fixture();
  data.discount.completeness = "PARTIAL";
  assert.throws(() => planNewCollection(data), /PARTIAL source: discount/);
  data.discount.completeness = "COMPLETE";
  data.discount.at = "2026-01-01T01:00:00Z";
  assert.throws(() => planNewCollection(data), /stale/);
});

test("holds duplicate matches, POP, mixed season, garage, applied discount, policy conflicts and ambiguous Meta matches", () => {
  const cases = [
    d => d.ecount.rows.push({ ...d.ecount.rows[0], productNo: "3" }),
    d => { d.ecount.rows[0].code = "POP263OT001"; },
    d => d.ecount.rows.push({ ...d.ecount.rows[0], code: "CAR262OT001" }),
    d => d.garage.rows.push({ productNo: "2" }),
    d => d.discount.rows.push({ code: d.ecount.rows[0].code, applied: true }),
    d => { d.policy.rows[0].conflict = true; },
    d => { d.policy.rows[0].approvedProductNumbers = []; },
    d => { d.meta.rows[1].productNo = "20"; }
  ];
  for (const change of cases) {
    const data = fixture();
    change(data);
    assert.deepEqual(planNewCollection(data).candidates, []);
  }
  const data = fixture();
  data.discount.rows.push({ code: "CAR263OT001", applied: false });
  assert.deepEqual(planNewCollection(data).candidates, ["2"]);
});

test("daily runner applies bulk additions, expirations or both without an operator hash", async t => {
  for (const [adds, expires, incomplete, unexpectedRemoval] of [
    [51, 0, false, false], [0, 51, false, false], [51, 51, false, false],
    [51, 51, true, false], [51, 51, false, true]
  ]) {
    const data = fixture();
    const backupDir = await mkdtemp(join(tmpdir(), "new-collection-bulk-"));
    t.after(() => rm(backupDir, { recursive: true, force: true }));
    await writeFile(join(backupDir, "648461198260362.initial-verified"), "verified");
    const old = data.meta.current[0];
    const example = data.ecount.rows[0];
    const product = data.cafe24.rows[0];
    data.ecount.rows = [];
    data.cafe24.rows = [];
    data.meta.rows = [old];
    data.policy.rows[0].approvedProductNumbers = [];
    for (let i = 0; i < adds + expires; i++) {
      const id = String(100 + i);
      const code = example.code.slice(0, 8) + id;
      const expired = i >= adds;
      const row = option("option-" + id, id);
      data.ecount.rows.push({ ...example, productNo: id, code, barcode: code });
      data.cafe24.rows.push({ ...product, productNo: id, identityKey: id,
        createdDate: expired ? "2020-01-01T12:00:00+09:00" : product.createdDate });
      data.meta.rows.push(row);
      data.policy.rows[0].approvedProductNumbers.push(id);
      if (expired) data.meta.current.push(row);
    }
    if (incomplete) data.ecount.completeness = "PARTIAL";
    let raw = data.meta.filter;
    let current = data.meta.current;
    let writes = 0;
    const meta = {
      readSet: async () => ({ filter: raw, rows: current }),
      preview: async (_filter, plan) => data.meta.rows.filter(row =>
        plan.expected.has(row.id) && (!unexpectedRemoval || row.id !== old.id)),
      writeFilter: async (filter, plan) => {
        writes++;
        assert.match(plan.approval, /^[0-9a-f]{64}$/);
        assert.equal(plan.candidates.length, adds);
        assert.equal(plan.excludedOptions.length, expires);
        raw = filter;
        current = data.meta.rows.filter(row => plan.expected.has(row.id));
      }
    };
    const run = () => runNewCollection({ collect: async () => data, meta, backupDir, apply: true,
      env: { NEW_COLLECTION_AUTOSYNC: "on" } });
    if (incomplete || unexpectedRemoval) {
      await assert.rejects(run(), incomplete ? /PARTIAL source/ : /preview diverged/);
      assert.equal(writes, 0);
    } else {
      assert.equal((await run()).status, "VERIFIED");
      assert.equal(writes, 1);
      assert.equal(current.length, adds + 1);
    }
  }
});

test("expired sold-out filters stay excluded after restock", () => {
  for (const liveFilter of [filter, appendVerifiedNumbers(filter, ["2"])]) {
    const d = fixture();
    d.meta.filter = liveFilter;
    d.cafe24.rows[0].createdDate = "2020-01-01T12:00:00+09:00";
    d.cafe24.rows[0].soldOut = true;
    d.meta.rows = [d.meta.current[0]];
    const expired = planNewCollection(d);
    assert.deepEqual(expired.excludedProducts, ["2"]);
    assert.deepEqual(expired.excludedOptions, []);
    assert.deepEqual(filterParts(expired.filter).excluded, ["2"]);
    d.meta.filter = expired.filter;
    d.cafe24.rows[0].soldOut = false;
    d.meta.rows.push(option("restocked", "2"));
    const restock = planNewCollection(d);
    assert.deepEqual(restock.candidates, []);
    assert.deepEqual([...restock.expected], ["old"]);
    assert.deepEqual(filterParts(restock.filter).excluded, ["2"]);
  }
});

test("both switches are off by default, first write needs approval, and membership failure locks writes", async t => {
  const data = fixture();
  const backupDir = await mkdtemp(join(tmpdir(), "new-collection-test-"));
  t.after(() => rm(backupDir, { recursive: true, force: true }));
  let writes = 0;
  const meta = {
    readSet: async () => writes ? { filter: data.meta.filter, rows: [] } :
      { filter, rows: data.meta.current },
    preview: async () => data.meta.rows.slice(0, 2),
    writeFilter: async () => { writes++; }
  };
  const run = options => runNewCollection({ collect: async () => data, meta, backupDir,
    mode: "initial", apply: true, env: {}, approvedProducts: ["2"], ...options });
  assert.equal((await run()).status, "OFF");
  assert.equal((await run({ mode: "daily", env: { NEW_COLLECTION_AUTOSYNC: "on" } })).status, "OFF");
  const { approval } = await run({ env: { NEW_COLLECTION_INITIAL: "on" } });
  assert.equal(writes, 0);
  const failed = await run({ approval, env: { NEW_COLLECTION_INITIAL: "on" } });
  assert.equal(failed.status, "VERIFY_FAILED");
  const backup = JSON.parse(await readFile(failed.backup, "utf8"));
  assert.equal(backup.filter, filter);
  assert.equal(backup.sha256, sha256(filter));
  assert.equal(writes, 1);
  assert.ok((await readdir(backupDir)).some(name => name.endsWith(".lock")));
  await assert.rejects(run({ approval, env: { NEW_COLLECTION_INITIAL: "on" } }), /EEXIST/);
  assert.deepEqual(compareMembers(new Set(["1"]), new Set(["1", "2"]), new Set(["1", "3"])),
    { removed: [], missing: ["2"], unexpected: ["3"], ok: false });
});

test("preflight blocks an unexpected option and successful update is verified once", async t => {
  const data = fixture();
  const backupDir = await mkdtemp(join(tmpdir(), "new-collection-test-"));
  t.after(() => rm(backupDir, { recursive: true, force: true }));
  let current = data.meta.current;
  let raw = filter;
  let writes = 0;
  let preview = [option("unexpected", "77")], sent;
  const meta = {
    readSet: async () => ({ filter: raw, rows: current }),
    preview: async () => preview,
    writeFilter: async (next, plan) => {
      writes++;
      sent = plan;
      raw = next;
      current = preview;
    }
  };
  const { approval } = planNewCollection(data, { mode: "initial", approvedProducts: ["2"] });
  const run = () => runNewCollection({ collect: async () => data, meta, backupDir,
    mode: "initial", apply: true, approval, approvedProducts: ["2"], env: { NEW_COLLECTION_INITIAL: "on" } });
  await assert.rejects(run(), /preview diverged/);
  assert.equal(writes, 0);
  preview = data.meta.rows.slice(0, 2);
  assert.equal((await run()).status, "VERIFIED");
  assert.equal(writes, 1);
  // The write carries what the Render route needs to recompute this exact approval.
  const { approvalSha256 } = await import("../scripts/new-collection-sync.mjs");
  assert.equal(approvalSha256({ mode: sent.mode, runDate: sent.runDate, currentFilter: sent.currentFilter, filter: raw, expected: sent.expected,
    approvedSha256: sent.approvedSha256, sourcesSha256: sent.sourcesSha256 }), approval);
  await assert.rejects(run(), /Initial application already verified/);
  assert.equal(writes, 1);
});

test("production snapshot preparer does not promote partial source coverage", async () => {
  const { prepareSources } = await import("../scripts/prepare-new-collection-sources.mjs");
  const data = fixture();
  const snapshots = await prepareSources({
    ecount: { generatedAt: data.ecount.at, complete: false, items: [] },
    cafe24: { at: data.cafe24.at, stoppedReason: "retries_exhausted", products: [] },
    garage: { at: data.garage.at, pages: [1], rows: [{ productNo: "5" }] },
    brand: { ok: true, at: data.policy.at, brands: [], brandCount: 1 },
    policy: { ok: false, policies: [], count: 0 },
    approvedCarnet: [],
    discount: data.discount,
    reviewedBrands: []
  });
  for (const name of ["ecount", "cafe24", "garage", "policy"]) {
    assert.equal(snapshots[name].completeness, "PARTIAL");
  }
  assert.throws(() => planNewCollection({ ...snapshots, meta: data.meta }), /PARTIAL source: ecount/);
});

test("initial run applies only an exact match of the approved list and binds the list and inputs", async t => {
  const data = fixture();
  assert.throws(() => planNewCollection(data, { mode: "initial" }), /approved product list/);
  const ok = planNewCollection(data, { mode: "initial", approvedProducts: ["2"] });
  assert.equal(ok.listMismatch, null);
  assert.equal(ok.approvedSha256, sha256(JSON.stringify(["2"])));
  // An approved product that fails a fresh check, and a fresh candidate nobody approved, both stop the run.
  const extra = planNewCollection(data, { mode: "initial", approvedProducts: ["2", "3"] });
  assert.equal(extra.status, "LIST_MISMATCH");
  assert.deepEqual(extra.listMismatch.notPlanned, [{ productNo: "3", reason: "NOT_A_CANDIDATE" }]);
  data.meta.rows[1].eligible = false;
  const failed = planNewCollection(data, { mode: "initial", approvedProducts: ["2"] });
  assert.equal(failed.listMismatch.notPlanned[0].reason, "META_AD_ELIGIBILITY");
  data.meta.rows[1].eligible = true;
  data.policy.rows[0].approvedProductNumbers.push("4");
  data.ecount.rows.push({ ...data.ecount.rows[0], productNo: "4", code: data.ecount.rows[0].code.slice(0, 8) + "004", barcode: data.ecount.rows[0].code.slice(0, 8) + "004" });
  data.cafe24.rows.push({ ...data.cafe24.rows[0], productNo: "4", identityKey: "d" });
  data.meta.rows.push(option("four", "4"));
  assert.deepEqual(planNewCollection(data, { mode: "initial", approvedProducts: ["2"] }).listMismatch.notApproved, ["4"]);
  // Any input change between the reviewed dry-run and the locked re-plan changes the approval.
  const before = planNewCollection(data, { mode: "initial", approvedProducts: ["2", "4"] });
  data.discount.rows.push({ code: "OTHER", applied: false });
  assert.notEqual(planNewCollection(data, { mode: "initial", approvedProducts: ["2", "4"] }).approval, before.approval);
  // A mismatch never writes, even with the switch on and the plan's own approval.
  const backupDir = await mkdtemp(join(tmpdir(), "new-collection-test-"));
  t.after(() => rm(backupDir, { recursive: true, force: true }));
  let writes = 0;
  const meta = { readSet: async () => ({ filter, rows: data.meta.current }), preview: async () => [], writeFilter: async () => { writes++; } };
  const result = await runNewCollection({ collect: async () => data, meta, backupDir, mode: "initial", apply: true,
    approval: extra.approval, approvedProducts: ["2"], env: { NEW_COLLECTION_INITIAL: "on" } });
  assert.equal(result.status, "LIST_MISMATCH");
  assert.equal(writes, 0);
});

test("unreviewed brands still hold while ECOUNT stock does not gate an eligible option", () => {
  const wholesale = d => Object.assign(d.policy.rows[0], { brandCode: "B0000BFV", commercial: null, master: "WHOLESALE", approvedProductNumbers: [] });
  const cases = [
    [d => { wholesale(d); d.cafe24.rows[0].brandCode = "B0000BFV"; }, "BRAND_UNREVIEWED"]
  ];
  for (const [change, reason] of cases) {
    const data = fixture();
    change(data);
    const plan = planNewCollection(data);
    assert.deepEqual(plan.candidates, []);
    assert.equal(plan.holds.find(row => row.productNo === "2").reason, reason);
  }
  const reviewed = fixture();
  wholesale(reviewed);
  reviewed.cafe24.rows[0].brandCode = "B0000BFV";
  reviewed.policy.rows[0].reviewed = true;
  for (const stock of [0, null]) {
    reviewed.ecount.rows[0].stock = stock;
    assert.deepEqual(planNewCollection(reviewed).candidates, ["2"]);
  }
});

test("garage collector needs a stable stated total and the preparer checks it", async () => {
  const { collectGarage } = await import("../scripts/collect-new-collection-garage.mjs");
  const page = (total, ids) => `<p class="prdCount">등록 제품 : <strong>${total}</strong></p>` + ids.map(id => `<li id="anchorBoxId_${id}">`).join("");
  const pages = [["10", "11"], ["12"], []];
  const garage = await collectGarage({ fetchPage: async n => page(3, pages[n - 1]), wait: async () => {} });
  assert.deepEqual([garage.total, garage.pages, garage.rows.map(r => r.productNo)], [3, [2, 1, 0], ["10", "11", "12"]]);
  await assert.rejects(collectGarage({ fetchPage: async n => page(n === 1 ? 3 : 4, pages[n - 1]), wait: async () => {} }), /total/);
  const { prepareSources } = await import("../scripts/prepare-new-collection-sources.mjs");
  const at = new Date().toISOString();
  const base = { ecount: { complete: false, items: [] }, cafe24: { products: [] }, brand: {}, policy: {}, approvedCarnet: [],
    discount: { at, completeness: "COMPLETE", rows: [] }, reviewedBrands: [] };
  assert.equal((await prepareSources({ ...base, garage })).garage.completeness, "COMPLETE");
  assert.equal((await prepareSources({ ...base, garage: { ...garage, total: 4 } })).garage.completeness, "PARTIAL");
  await assert.rejects(prepareSources({ ...base, garage, reviewedBrands: undefined }), /reviewed brand list/);
});

test("season rollover, KST calendar boundary and month-end clamping", () => {
  assert.deepEqual(activeSeasons("2026-12-31"), ["263", "261"]);
  assert.deepEqual(activeSeasons("2027-01-01"), ["271", "263"]);
  assert.deepEqual(activeSeasons("2027-07-01"), ["273", "271"]);
  assert.deepEqual(registrationWindow("2026-08-31T01:00:00+09:00", "2027-02-28"),
    { registered: "2026-08-31", expires: "2027-02-28" });
  assert.equal(registrationWindow("2026-02-30T01:00:00+09:00", "2027-02-28"), null);
});

test("date-bound exclusion preserves just-under-six-month members and holds uncertain dates", () => {
  const d = fixture();
  const now = new Date("2027-02-28T03:00:00Z");
  const code = "CAR263OT001";
  d.ecount.rows = [{ ...d.ecount.rows[0], productNo: "1", code, barcode: code }];
  d.cafe24.rows = [{ ...d.cafe24.rows[0], productNo: "1", createdDate: "2026-08-31T12:00:00+09:00" }];
  for (const source of Object.values(d)) source.at = now.toISOString();
  const expired = planNewCollection(d, { now });
  assert.deepEqual(expired.excludedOptions, ["old"]);
  assert.deepEqual(expired.excludedProducts, ["1"]);
  assert.equal(expired.status, "READY");
  assert.equal(expired.expected.size, 0);
  d.cafe24.rows[0].createdDate = "2026-09-01T12:00:00+09:00";
  assert.deepEqual([...planNewCollection(d, { now }).expected], ["old"]);
  d.cafe24.rows[0].createdDate = null;
  assert.equal(planNewCollection(d, { now }).holds[0].reason, "CAFE24_REGISTRATION_UNKNOWN");
  d.cafe24.rows[0].createdDate = "2026-08-31T12:00:00+09:00";
  d.ecount.rows.push({ ...d.ecount.rows[0], code: "CAR271OT001", barcode: "CAR271OT001" });
  assert.deepEqual(planNewCollection(d, { now }).excludedProducts, []);
});

test("same-day rerun preserves earlier records, writes only fresh changes, and rejects overlap", async t => {
  const data = fixture();
  const backupDir = await mkdtemp(join(tmpdir(), "new-collection-rerun-"));
  t.after(() => rm(backupDir, { recursive: true, force: true }));
  const day = kstDate(new Date(data.ecount.at));
  const initial = join(backupDir, "648461198260362.initial-verified");
  const legacyAttempt = join(backupDir, "648461198260362." + day + ".attempt");
  await writeFile(initial, "initial verified backup");
  let release, entered;
  const barrier = new Promise(resolve => { release = resolve; });
  const writing = new Promise(resolve => { entered = resolve; });
  let writes = 0, collections = 0;
  const collect = async () => { collections++; return data; };
  const meta = {
    readSet: async () => ({ filter: data.meta.filter, rows: data.meta.current }),
    preview: async (_filter, plan) => data.meta.rows.filter(row => plan.expected.has(row.id)),
    writeFilter: async (filter, plan) => {
      if (++writes === 1) { entered(); await barrier; }
      data.meta.filter = filter;
      data.meta.current = data.meta.rows.filter(row => plan.expected.has(row.id));
    }
  };
  const run = () => runNewCollection({ collect, meta, backupDir, apply: true,
    env: { NEW_COLLECTION_AUTOSYNC: "on" } });
  const first = run();
  await writing;
  try {
    await assert.rejects(run(), { code: "EEXIST" });
  } finally {
    release();
  }
  const result = await first;
  assert.equal(result.status, "VERIFIED");
  const firstBackup = await readFile(result.backup, "utf8");
  await writeFile(legacyAttempt, result.backup);
  const beforeNoop = collections;
  assert.equal((await run()).status, "NO_CHANGES");
  assert.equal(collections, beforeNoop + 1);
  assert.equal(writes, 1);

  const nextCode = data.ecount.rows[0].code + "9";
  data.ecount.rows.push({ ...data.ecount.rows[0], productNo: "3", code: nextCode, barcode: nextCode });
  data.cafe24.rows.push({ ...data.cafe24.rows[0], productNo: "3", identityKey: "different" });
  data.policy.rows[0].approvedProductNumbers.push("3");
  data.meta.rows.push(option("next", "3"));
  const preview = await runNewCollection({ collect, meta, backupDir });
  assert.equal(preview.runDate, day);
  assert.deepEqual(preview.candidates, ["3"]);
  const repeated = await run();
  assert.equal(repeated.status, "VERIFIED");
  assert.equal(writes, 2);
  assert.notEqual(repeated.backup, result.backup);
  assert.equal(await readFile(result.backup, "utf8"), firstBackup);
  assert.equal(await readFile(legacyAttempt, "utf8"), result.backup);
  assert.equal(await readFile(initial, "utf8"), "initial verified backup");
  assert.equal(await readFile(repeated.backup + ".attempt", "utf8"), repeated.backup);
});

// STEP 10-B target-bound apply: two additions and two expirations on top of one kept member.
async function targetCase(t, { adds = 2, expires = 2 } = {}) {
  const data = fixture();
  const backupDir = await mkdtemp(join(tmpdir(), "new-collection-target-"));
  t.after(() => rm(backupDir, { recursive: true, force: true }));
  await writeFile(join(backupDir, "648461198260362.initial-verified"), "verified");
  const old = data.meta.current[0], example = data.ecount.rows[0], product = data.cafe24.rows[0];
  data.ecount.rows = []; data.cafe24.rows = []; data.meta.rows = [old]; data.policy.rows[0].approvedProductNumbers = [];
  for (let i = 0; i < adds + expires; i++) {
    const id = String(100 + i), code = example.code.slice(0, 8) + id, expired = i >= adds, row = option("option-" + id, id);
    data.ecount.rows.push({ ...example, productNo: id, code, barcode: code });
    data.cafe24.rows.push({ ...product, productNo: id, identityKey: id, createdDate: expired ? "2020-01-01T12:00:00+09:00" : product.createdDate });
    data.meta.rows.push(row);
    data.policy.rows[0].approvedProductNumbers.push(id);
    if (expired) data.meta.current.push(row);
  }
  const state = { raw: data.meta.filter, current: data.meta.current, writes: 0, collects: 0 };
  const meta = {
    readSet: async () => ({ filter: state.raw, rows: state.current }),
    preview: async (_filter, plan) => data.meta.rows.filter(row => plan.expected.has(row.id)),
    writeFilter: async (filter, plan) => {
      state.writes++;
      state.raw = filter;
      state.current = data.meta.rows.filter(row => plan.expected.has(row.id));
    }
  };
  const reviewed = planNewCollection(structuredClone(data), { mode: "daily" });
  const run = (target, options = {}) => runNewCollection({ collect: async () => { state.collects++; return options.collect?.(state.collects) ?? data; },
    meta, backupDir, apply: true, target, mode: options.mode ?? "daily", approvedProducts: options.approvedProducts,
    env: { NEW_COLLECTION_AUTOSYNC: "on", NEW_COLLECTION_INITIAL: "on" } });
  const backups = async () => (await readdir(backupDir)).filter(name => name !== "648461198260362.initial-verified");
  return { data, state, reviewed, run, backups };
}

test("target hash binds run date, live filter and every current, added, excluded and expected ID, order-independently", () => {
  const base = { runDate: "2026-12-18", currentFilter: filter, current: ["c1", "c2", "x1"], candidates: ["101", "102"],
    additionOptions: ["a1", "a2"], excludedProducts: ["9"], excludedOptions: ["x1"], expected: ["a1", "a2", "c1", "c2"] };
  const hash = targetSha256(base);
  assert.match(hash, /^[0-9a-f]{64}$/);
  const shuffled = Object.fromEntries(Object.entries(base).map(([k, v]) => [k, Array.isArray(v) ? [...v].reverse() : v]));
  assert.equal(targetSha256(shuffled), hash);
  const changes = {
    runDate: "2026-12-19", currentFilter: filter + " ", current: ["c1", "c3", "x1"], candidates: ["101", "103"],
    additionOptions: ["a1", "a3"], excludedProducts: ["8"], excludedOptions: ["x2"], expected: ["a1", "a2", "c1", "c3"]
  };
  for (const [key, value] of Object.entries(changes)) assert.notEqual(targetSha256({ ...base, [key]: value }), hash, key);
});

test("pin resolution: argument or present env key pins; empty, conflicting or non-daily handling fails closed", () => {
  const h = "a".repeat(64);
  assert.equal(pinnedTarget("daily", undefined, {}), undefined);
  assert.equal(pinnedTarget("daily", h, {}), h);
  assert.equal(pinnedTarget("daily", undefined, { NEW_COLLECTION_TARGET_SHA256: h }), h);
  assert.equal(pinnedTarget("daily", h, { NEW_COLLECTION_TARGET_SHA256: h }), h);
  assert.equal(pinnedTarget("daily", undefined, { NEW_COLLECTION_TARGET_SHA256: "" }), "");
  assert.equal(pinnedTarget("daily", h, { NEW_COLLECTION_TARGET_SHA256: "b".repeat(64) }), "");
  assert.equal(pinnedTarget("daily", undefined, { NEW_COLLECTION_TARGET_SHA256: undefined }), "");
  // initial: the argument is the approval SHA, never a target; only the env key pins (and is then refused).
  assert.equal(pinnedTarget("initial", h, {}), undefined);
  assert.equal(pinnedTarget("initial", h, { NEW_COLLECTION_TARGET_SHA256: "b".repeat(64) }), "b".repeat(64));
  assert.equal(pinnedTarget("initial", undefined, { NEW_COLLECTION_TARGET_SHA256: "" }), "");
  assert.equal(pinnedTarget("rollback", h, {}), undefined);
});

test("pinned daily apply writes once only for the exact reviewed target", async t => {
  const { state, reviewed, run, backups } = await targetCase(t);
  assert.equal(reviewed.candidates.length, 2);
  assert.equal(reviewed.excludedOptions.length, 2);
  const result = await run(reviewed.targetSha256);
  assert.equal(result.status, "VERIFIED");
  assert.equal(state.writes, 1);
  assert.equal((await backups()).length, 2); // backup + attempt record kept
});

test("every pin failure stops before the lock with zero writes and no backup", async t => {
  for (const pin of ["", "XYZ", "A".repeat(64), "0".repeat(64), " ".repeat(64)]) {
    const { state, run, backups } = await targetCase(t);
    const result = await run(pin);
    assert.equal(result.status, "TARGET_MISMATCH", JSON.stringify(pin));
    assert.equal(state.writes, 0);
    assert.deepEqual(await backups(), []);
  }
  const { state, reviewed, run } = await targetCase(t);
  assert.equal((await run(reviewed.targetSha256, { mode: "initial", approvedProducts: reviewed.candidates })).status, "TARGET_MISMATCH");
  assert.equal(state.writes, 0);
});

test("same counts with one different ID, or a changed current or expected member, are refused", async t => {
  const mutations = {
    "addition option renamed": data => { const row = data.meta.rows.find(r => r.id === "option-100"); row.id = "option-100b"; },
    "excluded option renamed": data => {
      const row = data.meta.rows.find(r => r.id === "option-103"); row.id = "option-103b"; data.meta.current = data.meta.rows.filter(r => data.meta.current.includes(r));
    },
    "addition product swapped": data => {
      const i = data.cafe24.rows.findIndex(r => r.productNo === "101");
      data.cafe24.rows[i] = { ...data.cafe24.rows[i], productNo: "199", identityKey: "199" };
      data.ecount.rows.find(r => r.productNo === "101").productNo = "199";
      Object.assign(data.meta.rows.find(r => r.id === "option-101"), { id: "option-199", retailer_product_group_id: "199", productNo: "199" });
      data.policy.rows[0].approvedProductNumbers.push("199");
    },
    "extra current member": data => { const extra = option("kept-2", "1", "out of stock"); data.meta.rows.push(extra); data.meta.current.push(extra); }
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const { data, state, reviewed, run, backups } = await targetCase(t);
    mutate(data);
    state.current = data.meta.current;
    const fresh = planNewCollection(structuredClone(data), { mode: "daily" });
    if (name !== "extra current member") {
      assert.equal(fresh.candidates.length, reviewed.candidates.length, name);
      assert.equal(fresh.excludedOptions.length, reviewed.excludedOptions.length, name);
    }
    assert.notEqual(fresh.targetSha256, reviewed.targetSha256, name);
    assert.equal((await run(reviewed.targetSha256)).status, "TARGET_MISMATCH", name);
    assert.equal(state.writes, 0, name);
    assert.deepEqual(await backups(), [], name);
  }
});

test("a target that changes inside the lock is refused before any write", async t => {
  const { data, state, reviewed, run, backups } = await targetCase(t);
  const changed = structuredClone(data);
  changed.meta.rows.find(r => r.id === "option-100").availability = "out of stock";
  await assert.rejects(run(reviewed.targetSha256, { collect: n => n === 1 ? data : changed }), /Dry-run changed/);
  assert.equal(state.writes, 0);
  assert.deepEqual(await backups(), []);
  assert.equal(state.raw, data.meta.filter);
});

test("unpinned daily and preview are unchanged; the plan reports its target", async t => {
  const { state, reviewed, run } = await targetCase(t);
  assert.match(reviewed.targetSha256, /^[0-9a-f]{64}$/);
  assert.equal((await run(undefined)).status, "VERIFIED");
  assert.equal(state.writes, 1);
  const again = await targetCase(t);
  const dry = await runNewCollection({ collect: async () => again.data, meta: {}, backupDir: "/nonexistent", target: "bad" });
  assert.equal(dry.status, "READY");
  assert.equal(again.state.writes, 0);
});

// Runner plan + Render gate together: the server recomputes the same target from the request and its own live read.
function serverGate(data, plan, { targetPin }) {
  const state = { filter: data.meta.filter, ids: new Set(data.meta.current.map(r => r.id)), posts: 0, backups: 0 };
  const groups = () => new Map(data.meta.rows.map(r => [r.id, r.retailer_product_group_id]));
  const deps = {
    meta: {
      readSet: async () => ({ filter: state.filter, ids: new Set(state.ids), groups: groups() }),
      postFilter: async filter => { state.posts++; state.filter = filter; state.ids = new Set(plan.expected); return { success: true }; }
    },
    productMaster: async () => ({ complete: true, fetchedAt: new Date().toISOString() }),
    saveBackup: async () => { state.backups++; return "server-backup.json"; },
    targetPin, wait: async () => {}, verifyAttempts: 1, verifyDelayMs: 0
  };
  const body = (p = plan) => ({ productSetId: "648461198260362", mode: "daily", runDate: p.runDate, currentFilterSha256: sha256(data.meta.filter),
    filter: p.filter, filterSha256: sha256(p.filter), approval: p.approval, sourcesSha256: p.sourcesSha256, expected: [...p.expected],
    excludedProducts: p.excludedProducts, excludedOptions: p.excludedOptions });
  return { state, deps, body };
}

// The Render gate accepts numeric Meta option IDs only; renumber the shared row objects (rows and current alike).
function numeric(data) {
  data.meta.rows.forEach((row, i) => { row.id = String(800000 + i); });
  return planNewCollection(structuredClone(data), { mode: "daily" });
}

test("server recomputes exactly the runner plan's target and writes only that target", async t => {
  const { data } = await targetCase(t);
  const reviewed = numeric(data);
  const gate = serverGate(data, reviewed, { targetPin: reviewed.targetSha256 });
  const result = await applyNewCollectionFilter(gate.body(), gate.deps);
  assert.equal(result.status, "VERIFIED");
  assert.equal(gate.state.posts, 1);
  const other = serverGate(data, reviewed, { targetPin: "0".repeat(64) });
  assert.equal((await applyNewCollectionFilter(other.body(), other.deps)).status, "TARGET_MISMATCH");
  assert.deepEqual([other.state.posts, other.state.backups], [0, 0]);
});

test("runner omits the target entirely: the server pin still refuses a different plan; states are reported per side", async t => {
  const { data, state } = await targetCase(t);
  const reviewed = numeric(data);
  // The operator reviewed this plan, then one addition option was renamed (same counts) before an unpinned runner ran.
  const approvedTarget = reviewed.targetSha256;
  const addition = reviewed.additions[0].optionIds[0];
  data.meta.rows.find(r => r.id === addition).id = "899999";
  const drifted = planNewCollection(structuredClone(data), { mode: "daily" });
  assert.equal(drifted.candidates.length, reviewed.candidates.length);
  assert.notEqual(drifted.targetSha256, approvedTarget);
  const gate = serverGate(data, drifted, { targetPin: approvedTarget });
  const meta = {
    readSet: async () => ({ filter: data.meta.filter, rows: data.meta.current }),
    preview: async (_f, plan) => data.meta.rows.filter(row => plan.expected.has(row.id)),
    writeFilter: async (filter, plan) => {
      const reply = await applyNewCollectionFilter(gate.body(plan), gate.deps);
      if (reply.status !== "VERIFIED") throw new Error("Meta write not verified: " + reply.status);
    }
  };
  const dir = await mkdtemp(join(tmpdir(), "new-collection-omit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "648461198260362.initial-verified"), "verified");
  const result = await runNewCollection({ collect: async () => data, meta, backupDir: dir, apply: true, target: undefined,
    env: { NEW_COLLECTION_AUTOSYNC: "on" } });
  assert.equal(result.status, "VERIFY_FAILED");
  assert.match(result.error, /TARGET_MISMATCH/);
  assert.deepEqual([gate.state.posts, gate.state.backups], [0, 0], "server: no POST, no server backup");
  const files = await readdir(dir);
  assert.ok((await stat(join(dir, "648461198260362.lock"))).isDirectory(), "runner keeps its failed lock");
  assert.equal(files.filter(f => f.endsWith(".json")).length, 1, "runner backup written before the refused write");
  assert.equal(files.filter(f => f.endsWith(".attempt")).length, 1);
  assert.equal(state.writes, 0);
});

test("server pin refuses same-count different excluded options; runner plan and server agree on the drifted target", async t => {
  const { data } = await targetCase(t);
  const reviewed = numeric(data);
  const excluded = reviewed.excludedOptions[0];
  data.meta.rows.find(r => r.id === excluded).id = "899998"; // the same expired product now carries a different option
  const drifted = planNewCollection(structuredClone(data), { mode: "daily" });
  assert.equal(drifted.excludedOptions.length, reviewed.excludedOptions.length);
  assert.notDeepEqual(drifted.excludedOptions, reviewed.excludedOptions);
  const refused = serverGate(data, drifted, { targetPin: reviewed.targetSha256 });
  assert.equal((await applyNewCollectionFilter(refused.body(), refused.deps)).status, "TARGET_MISMATCH");
  assert.deepEqual([refused.state.posts, refused.state.backups], [0, 0]);
  const agreed = serverGate(data, drifted, { targetPin: drifted.targetSha256 });
  assert.equal((await applyNewCollectionFilter(agreed.body(), agreed.deps)).status, "VERIFIED");
});

test("STEP 11-B: Brand Master WHOLESALE approval reviews a brand (GINZI held); next season may enter, later is held visibly", async () => {
  const { autoReviewedBrand } = await import("../scripts/prepare-new-collection-sources.mjs");
  const brand = { brand_code: "B0000BGC", active: true, nameSource: "confirmed", sourcing_type: "WHOLESALE" };
  assert.equal(autoReviewedBrand(brand), true);
  for (const change of [{ brand_code: "B0000BFV" }, { active: false }, { nameSource: "suggested" }, { sourcing_type: "HYBRID" },
    { sourcing_type: "CONSIGNMENT" }, { sourcing_type: null }, { sourcing_type: "UNKNOWN" }]) {
    assert.equal(autoReviewedBrand({ ...brand, ...change }), false, JSON.stringify(change));
  }
  const now = new Date("2026-12-19T05:00:00Z");
  const withSeason = season => {
    const data = fixture();
    for (const key of ["ecount", "cafe24", "policy", "garage", "discount", "meta"]) data[key].at = new Date(now - 60000).toISOString();
    data.cafe24.rows[0].createdDate = "2026-12-15T10:00:00+09:00";
    Object.assign(data.ecount.rows[0], { code: `RAN${season}AC001`, barcode: `RAN${season}AC001` });
    return data;
  };
  assert.deepEqual(planNewCollection(withSeason("263"), { now }).candidates, ["2"]);
  assert.deepEqual(planNewCollection(withSeason("271"), { now }).candidates, ["2"]);
  const later = planNewCollection(withSeason("273"), { now });
  assert.deepEqual(later.candidates, []);
  const held = later.holds.find(row => row.productNo === "2");
  assert.deepEqual([held.reason, held.cause, held.season, held.current], ["ECOUNT_MATCH_OR_SEASON", "SEASON_NOT_ACTIVE", "273", false]);
  // Past seasons stay unrecorded.
  assert.deepEqual(planNewCollection(withSeason("253"), { now }).holds.filter(row => row.productNo === "2"), []);
});
