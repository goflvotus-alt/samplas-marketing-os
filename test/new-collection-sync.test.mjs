import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { appendVerifiedNumbers, compareMembers, planNewCollection, runNewCollection, sha256 } from "../scripts/new-collection-sync.mjs";

const filter = JSON.stringify({ and: [
  { retailer_product_group_id: { is_any: ["1", "2"] } },
  { not: { or: [{ brand: { eq: "carnet archive" } }] } }
] });
const option = (id, n, availability = "in stock") => ({
  id, retailer_product_group_id: n, productNo: n, availability
});

function fixture() {
  const at = new Date().toISOString();
  const source = rows => ({ at, completeness: "COMPLETE", rows });
  const items = [option("old", "1", "out of stock"), option("new", "2"), option("sold", "2", "out of stock")];
  return {
    ecount: source([{ productNo: "2", code: "CAR263OT001", exact: true, consignment: false, stock: 1 }]),
    cafe24: source([{ productNo: "2", brandCode: "B00000KU", identityKey: "a", display: true, selling: true, soldOut: false }]),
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
    d => d.discount.rows.push({ code: "CAR263OT001", applied: true }),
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

test("day limit permits 50 and requires approval for 51", () => {
  const data = fixture();
  data.policy.rows[0].approvedProductNumbers = [];
  for (let i = 100; i < 151; i++) {
    const id = String(i);
    data.ecount.rows.push({ ...data.ecount.rows[0], productNo: id, code: "CAR263OT" + id });
    data.cafe24.rows.push({ ...data.cafe24.rows[0], productNo: id, identityKey: id });
    data.meta.rows.push(option("option-" + id, id));
    data.policy.rows[0].approvedProductNumbers.push(id);
  }
  assert.equal(planNewCollection(data).status, "APPROVAL_REQUIRED");
  data.ecount.rows.pop();
  assert.equal(planNewCollection(data).status, "READY");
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
  data.ecount.rows[0].stock = 0;
  const failed = planNewCollection(data, { mode: "initial", approvedProducts: ["2"] });
  assert.deepEqual(failed.listMismatch.notPlanned, [{ productNo: "2", reason: "ECOUNT_STOCK" }]);
  data.ecount.rows[0].stock = 1;
  data.policy.rows[0].approvedProductNumbers.push("4");
  data.ecount.rows.push({ ...data.ecount.rows[0], productNo: "4", code: "CAR263OT004" });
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

test("daily and initial hold unreviewed policy-less brands and products without ECOUNT stock", () => {
  const wholesale = d => Object.assign(d.policy.rows[0], { brandCode: "B0000BFV", commercial: null, master: "WHOLESALE", approvedProductNumbers: [] });
  const cases = [
    [d => { wholesale(d); d.cafe24.rows[0].brandCode = "B0000BFV"; }, "BRAND_UNREVIEWED"],
    [d => { d.ecount.rows[0].stock = 0; }, "ECOUNT_STOCK"],
    [d => { d.ecount.rows[0].stock = null; }, "ECOUNT_STOCK"]
  ];
  for (const [change, reason] of cases) {
    const data = fixture();
    change(data);
    const plan = planNewCollection(data);
    assert.deepEqual(plan.candidates, []);
    assert.deepEqual(plan.holds, [{ productNo: "2", reason }]);
  }
  const reviewed = fixture();
  wholesale(reviewed);
  reviewed.cafe24.rows[0].brandCode = "B0000BFV";
  reviewed.policy.rows[0].reviewed = true;
  assert.deepEqual(planNewCollection(reviewed).candidates, ["2"]);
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
