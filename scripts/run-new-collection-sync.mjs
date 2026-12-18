import { readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { additionFilter, appendVerifiedNumbers, approvalSha256, catalogId, compareMembers, kstDate, pinnedTarget, planNewCollection, productSetId, runNewCollection, sha256 } from "./new-collection-sync.mjs";
import { assertNewCollectionSourcesUnchanged, BrandSourceError, EcountSourceError } from "./new-collection-ecount-source.mjs";
import { loadEnv, renderAuthHeaders, renderBaseUrl } from "./upload-work-snapshots-to-render.mjs";

const fields = "id,retailer_product_group_id,availability,url";
function productNo(url) {
  if (typeof url !== "string") return null;
  const parsed = URL.parse(url);
  if (!parsed) return null;
  if (!["samplas.co.kr", "www.samplas.co.kr"].includes(parsed.hostname)) return null;
  return parsed.searchParams.get("product_no") ??
    /^\/product\/(?:[^/]+\/)?(\d+)(?:\/|$)/.exec(parsed.pathname)?.[1] ?? null;
}

const [mode, snapshotDir, backupDir, action, approval] = process.argv.slice(2);
if (!(mode === "permissions" || (mode === "rollback" && snapshotDir) || (["initial", "daily"].includes(mode) && snapshotDir && backupDir &&
    [undefined, "--apply", "--preview"].includes(action)))) {
  throw new Error("Usage: node scripts/run-new-collection-sync.mjs initial|daily SNAPSHOT_DIR BACKUP_DIR [--preview | --apply [APPROVAL_SHA256]] | rollback BACKUP_JSON [APPROVAL_SHA256] | permissions");
}
// Meta goes through Production only (its stored token): reads via /api/meta/graph-read, the one write via
// /api/meta/new-collection/filter. No Meta token on this machine is read or needed.
const env = await loadEnv();
const target = pinnedTarget(mode, approval, env);
const base = renderBaseUrl(env);
const sourceProof = ["daily", "initial"].includes(mode)
  ? await readFile(join(snapshotDir, "source-proof.json"), "utf8").then(JSON.parse).catch(error => {
    if (error.code === "ENOENT" && action !== "--apply") return null;
    throw error;
  }) : null;
const localProofRoot = env.NEW_COLLECTION_LOCAL_PROOF_ROOT;
async function verifyServerProof() {
  if (!sourceProof) {
    if (action === "--apply" && ["daily", "initial"].includes(mode)) throw new EcountSourceError();
    return;
  }
  const { hashes, brandHashes, snapshotSha256 } = sourceProof;
  if (sha256(await readFile(join(snapshotDir, "ecount.json"))) !== snapshotSha256) throw new EcountSourceError();
  if (localProofRoot) return assertNewCollectionSourcesUnchanged(localProofRoot, hashes, brandHashes);
  const path = "/api/meta/new-collection/source-proof?" + new URLSearchParams({ proof: JSON.stringify({ hashes, brandHashes }) });
  const { status, result } = await render("GET", path);
  if (status !== 200 || result?.ok !== true) throw new EcountSourceError();
}

class TemporaryMetaReadError extends Error {}
let writeAttempted = false;
async function render(method, path, body) {
  if (method === "POST") {
    if (env.NEW_COLLECTION_WRITE_RECEIPT && ["daily", "initial"].includes(mode)) {
      await writeFile(env.NEW_COLLECTION_WRITE_RECEIPT, JSON.stringify({ at: new Date().toISOString(), mode }),
        { mode: 0o600, flag: "wx", flush: true });
    }
    writeAttempted = true;
  }
  const response = await fetch(base + path, { method, headers: { ...renderAuthHeaders(env), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined, redirect: "error", signal: AbortSignal.timeout(method === "GET" ? 60000 : 900000) }).catch(error => {
    if (method === "GET" && (["TimeoutError", "AbortError"].includes(error.name) ||
        ["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"].includes(error.cause?.code))) {
      throw new TemporaryMetaReadError("Temporary Meta read connection failure");
    }
    throw error;
  });
  if (method === "GET" && [429, 500, 502, 503, 504].includes(response.status)) {
    throw new TemporaryMetaReadError(`Meta read HTTP ${response.status}`);
  }
  const result = await response.json().catch(() => null);
  return { status: response.status, result };
}

async function graph(path, params) {
  const { status, result } = await render("GET", "/api/meta/graph-read?" + new URLSearchParams({ path, ...params }));
  if (status !== 200 || !result || result.error) {
    throw new Error("Meta read failed: HTTP " + status + ", " + (result?.error?.code ?? result?.error ?? "-"));
  }
  return result;
}

async function writeSet(body) {
  const { status, result } = await render("POST", "/api/meta/new-collection/filter", body);
  if (status !== 200 || result?.status !== "VERIFIED") {
    throw new Error("Meta write not verified: HTTP " + status + ", " + (result?.status ?? result?.error ?? "-") + (result?.detail ? " " + JSON.stringify(result.detail) : ""));
  }
  return result;
}

async function readRows(id, filter) {
  const rows = [];
  const cursors = new Set();
  const params = { fields, limit: "500" };
  if (filter !== undefined) params.filter = filter;
  for (;;) {
    const page = await graph(id + "/products", params);
    if (!Array.isArray(page.data)) throw new Error("Incomplete Meta pagination");
    rows.push(...page.data.map(row => ({ ...row, productNo: productNo(row.url) })));
    if (!page.paging?.next) return rows;
    const after = page.paging.cursors?.after;
    if (!after || cursors.has(after)) throw new Error("Invalid Meta cursor");
    cursors.add(after);
    params.after = after;
  }
}

const meta = {
  async readSet() {
    const { id, filter } = await graph(productSetId, { fields: "filter" });
    if (id !== productSetId || typeof filter !== "string") throw new Error("Missing raw set filter");
    return { filter, rows: await readRows(productSetId) };
  },
  async preview(filter, plan) {
    const live = await meta.readSet();
    const { currentFilter, candidates, excludedProducts } = plan;
    if (live.filter !== currentFilter || appendVerifiedNumbers(live.filter, candidates, excludedProducts) !== filter) {
      throw new Error("Preview base is not the live filter");
    }
    const dropped = new Set(excludedProducts);
    const rows = new Map(live.rows.filter(row => !dropped.has(row.retailer_product_group_id)).map(row => [row.id, row]));
    for (let i = 0; i < candidates.length; i += 60) {
      for (const row of await readRows(catalogId, JSON.stringify(additionFilter(candidates.slice(i, i + 60))))) {
        rows.set(row.id, row);
      }
    }
    return [...rows.values()];
  },
  // The plan travels with the filter so Production recomputes the approval and checks every expected option itself.
  async writeFilter(filter, plan) {
    await verifyServerProof();
    return writeSet({ ...(sourceProof ? { ecountSourceHashes: sourceProof.hashes, brandSourceHashes: sourceProof.brandHashes } : {}), productSetId, mode: plan.mode, runDate: plan.runDate, currentFilterSha256: sha256(plan.currentFilter), filter,
      filterSha256: sha256(filter), approval: plan.approval, approvedSha256: plan.approvedSha256, sourcesSha256: plan.sourcesSha256, expected: [...plan.expected], excludedProducts: plan.excludedProducts, excludedOptions: plan.excludedOptions });
  }
};

async function collect() {
  await verifyServerProof();
  const keys = ["ecount", "cafe24", "garage", "discount", "policy"];
  if (mode === "initial") keys.push("approved-initial");
  const snapshots = await Promise.all(keys.map(async key =>
    [key, JSON.parse(await readFile(join(snapshotDir, key + ".json"), "utf8"))]));
  const [first, rows, eligibleRows] = await Promise.all([
    meta.readSet(), readRows(catalogId),
    readRows(catalogId, JSON.stringify({ eligibility_status: { eq: "eligible" } }))
  ]);
  await verifyServerProof();
  const eligible = new Set(eligibleRows.map(row => row.id));
  const { filter } = await graph(productSetId, { fields: "filter" });
  if (filter !== first.filter) throw new Error("Meta filter changed during collection");
  return { ...Object.fromEntries(snapshots), meta: {
    completeness: "COMPLETE", at: new Date().toISOString(), filter, rows: rows.map(row => ({ ...row, eligible: eligible.has(row.id) })), current: first.rows
  } };
}

// Read-only permission check: token scopes and catalog/set reachability. Never a POST to the set.
async function permissions() {
  const scopes = await graph("me/permissions", {}).catch(error => ({ error: error.message }));
  const granted = Array.isArray(scopes.data) ? scopes.data.filter(p => p.status === "granted").map(p => p.permission) : null;
  const catalog = await graph(catalogId, { fields: "id,product_count" }).then(r => r.id === catalogId).catch(error => error.message);
  const set = await graph(productSetId, { fields: "filter" }).then(r => r.id === productSetId).catch(error => error.message);
  return { granted, catalog_management: granted?.includes("catalog_management") ?? null, business_management: granted?.includes("business_management") ?? null,
    catalogReadable: catalog, setReadable: set, note: "Write permission is not proven without a POST; none was sent." };
}

// --preview: the full dry-run plus Meta's own evaluation of the proposed filter, compared option by option. No write.
async function preview() {
  const sources = await collect();
  const { ["approved-initial"]: approvedProducts } = sources;
  const plan = planNewCollection(sources, { mode, approvedProducts });
  const baseline = new Set(sources.meta.current.map(row => row.id));
  const previewed = new Set((await meta.preview(plan.filter, { ...plan, currentFilter: sources.meta.filter })).map(row => row.id));
  const comparison = compareMembers(baseline, plan.expected, previewed, plan.excludedOptions);
  const { expected, filter, ...report } = plan;
  // The write route refuses unless Production's ECOUNT product master is from today; shown here before approval.
  const { result } = await render("GET", "/api/pending-brands");
  const ecountAt = result?.provenance?.ecountProductsAt ?? null;
  await verifyServerProof();
  return { ...report, ecountProduction: { at: ecountAt, products: result?.provenance?.ecountProductCount ?? null, fresh: Boolean(ecountAt) && kstDate(new Date(ecountAt)) === plan.runDate },
    baselineProducts: new Set(sources.meta.current.map(row => row.retailer_product_group_id)).size,
    expectedOptions: expected.size, baselineOptions: baseline.size, previewOptions: previewed.size, approvedRemoved: plan.excludedOptions.length,
    removed: comparison.removed.length, missing: comparison.missing, unexpected: comparison.unexpected, previewOk: comparison.ok };
}

// Restore a backup written before an apply: the original branch only, back to exactly its members.
// Without APPROVAL_SHA256 it prints the SHA to review; with it, Production checks and writes.
async function rollback() {
  const saved = JSON.parse(await readFile(snapshotDir, "utf8"));
  const live = await meta.readSet();
  if (sha256(saved.filter) !== saved.sha256 || saved.proposedSha256 !== sha256(live.filter)) throw new Error("Rollback backup does not match the live filter");
  const body = { productSetId, mode: "rollback", runDate: kstDate(new Date()), currentFilterSha256: sha256(live.filter), filter: saved.filter,
    filterSha256: sha256(saved.filter), expected: saved.baseline ?? saved.members };
  body.approval = approvalSha256({ mode: "rollback", runDate: body.runDate, currentFilter: live.filter, filter: body.filter, expected: body.expected });
  if (!backupDir) return { status: "APPROVAL_REQUIRED", approval: body.approval, liveMembers: live.rows.length, restoreMembers: body.expected.length };
  if (backupDir !== body.approval) return { status: "APPROVAL_REQUIRED", approval: body.approval };
  return writeSet(body);
}

try {
  if (mode === "rollback") { console.log(JSON.stringify(await rollback(), null, 2)); process.exit(); }
  if (mode === "permissions") { console.log(JSON.stringify(await permissions(), null, 2)); process.exit(); }
  if (action === "--preview") {
    const r = await preview();
    console.log(JSON.stringify(r, null, 2));
    if (!r.previewOk || r.listMismatch) process.exitCode = 1;
  } else {
    const approvedProducts = mode === "initial" ? JSON.parse(await readFile(join(snapshotDir, "approved-initial.json"), "utf8")) : undefined;
    const result = await runNewCollection({ mode, collect, meta, backupDir, apply: action === "--apply", approval, approvedProducts, target });
    const { expected, filter, ...report } = result;
    console.log(JSON.stringify({ ...report, expectedOptions: expected?.size }, null, 2));
    if (result.status === "VERIFY_FAILED") process.exitCode = 1;
  }
} catch (error) {
  if (sourceProof && !writeAttempted && error instanceof BrandSourceError) {
    console.log(JSON.stringify({ status: "FAILED", errorCode: "BRAND_SOURCE_INVALID" }));
  } else if (sourceProof && !writeAttempted && (error instanceof EcountSourceError || error instanceof TemporaryMetaReadError)) {
    console.log(JSON.stringify({ status: error instanceof EcountSourceError ? "WAITING_ECOUNT" : "RETRY_READ" }));
  } else {
    console.error(error.message);
    process.exitCode = 1;
  }
}
