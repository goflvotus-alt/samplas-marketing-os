// NEW COLLECTION product set filter write (Render route /api/meta/new-collection/filter).
// One set, one filter, bound to the approval the operator reviewed; the live set is backed up first,
// re-read after the write, and restored when the result is not exactly what was approved.
import { isDeepStrictEqual } from "node:util";
import { appendVerifiedNumbers, approvalSha256, compareMembers, filterParts, includedProductNumbers, kstDate, productSetId, sha256, targetSha256 } from "./new-collection-sync.mjs";

const hex = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const refuse = (httpStatus, status, detail) => ({ ok: false, httpStatus, status, ...(detail ? { detail } : {}) });
const sameFilter = (a, b) => isDeepStrictEqual(JSON.parse(a), JSON.parse(b));
let busy = false;

function validate(body) {
  if (!body || typeof body !== "object") return "body";
  if (body.productSetId !== productSetId) return "productSetId";
  if (!["initial", "daily", "rollback"].includes(body.mode)) return "mode";
  if (typeof body.runDate !== "string" || typeof body.filter !== "string") return "runDate/filter";
  for (const key of ["currentFilterSha256", "filterSha256", "approval"]) if (!hex(body[key])) return key;
  if (body.mode !== "rollback" && !hex(body.sourcesSha256)) return "sourcesSha256";
  if (body.mode === "initial" && !hex(body.approvedSha256)) return "approvedSha256";
  if (!Array.isArray(body.expected) || (body.mode === "initial" && !body.expected.length) || body.expected.some(id => typeof id !== "string" || !/^\d+$/.test(id)) ||
      new Set(body.expected).size !== body.expected.length) return "expected";
  for (const key of ["excludedProducts", "excludedOptions"]) {
    const values = body[key];
    if (values !== undefined && (!Array.isArray(values) || values.some(id => typeof id !== "string" || !/^[1-9]\d*$/.test(id)) ||
        new Set(values).size !== values.length || (body.mode === "rollback" && values.length))) return key;
  }
  return null;
}

// meta.readSet() → { filter, ids: Set }, meta.postFilter(filter) → Graph body; productMaster() → Render's ECOUNT product master.
export async function applyNewCollectionFilter(body, { meta, productMaster, saveBackup, saveResult, findBackup, verifyEcountSource, targetPin, now = () => new Date(), wait = ms => new Promise(r => setTimeout(r, ms)), verifyAttempts = 6, verifyDelayMs = 10000 }) {
  const invalid = validate(body);
  if (invalid) return refuse(400, "INVALID_REQUEST", invalid);
  if (busy) return refuse(409, "BUSY");
  busy = true;
  try {
    const rollback = body.mode === "rollback";
    if (sha256(body.filter) !== body.filterSha256) return refuse(400, "FILTER_SHA_MISMATCH");
    if (body.runDate !== kstDate(now())) return refuse(409, "STALE_APPROVAL");
    if (!rollback) {
      // ECOUNT identity and sourcing still require today's complete product master.
      const master = await productMaster().catch(() => null);
      if (master?.complete !== true || !master.fetchedAt || kstDate(new Date(master.fetchedAt)) !== body.runDate) return refuse(409, "ECOUNT_STALE");
    }
    const live = await meta.readSet();
    // A finished or concurrent run has already changed the live filter, so a repeat is refused here.
    if (sha256(live.filter) !== body.currentFilterSha256) return refuse(409, "FILTER_CHANGED");
    const { excludedProducts = [], excludedOptions = [] } = body;
    let shapeOk;
    try {
      if (rollback) {
        filterParts(body.filter);
        const saved = await findBackup?.(body.filterSha256, body.currentFilterSha256);
        shapeOk = saved ? saved.productSetId === productSetId && saved.filter === body.filter &&
          isDeepStrictEqual(new Set(saved.members), new Set(body.expected))
          : !findBackup && !filterParts(live.filter).excluded.length &&
            sameFilter(body.filter, JSON.stringify(filterParts(live.filter).original));
      } else {
        const { added } = filterParts(body.filter);
        shapeOk = appendVerifiedNumbers(live.filter, added, excludedProducts) === body.filter;
      }
    } catch { shapeOk = false; }
    if (!shapeOk) return refuse(409, "FILTER_SHAPE");
    const approval = approvalSha256({ mode: body.mode, runDate: body.runDate, currentFilter: live.filter, filter: body.filter, expected: body.expected,
      approvedSha256: rollback ? null : body.approvedSha256 ?? null, sourcesSha256: rollback ? null : body.sourcesSha256,
      excludedProducts, excludedOptions });
    if (approval !== body.approval) return refuse(409, "APPROVAL_MISMATCH");
    const expected = new Set(body.expected);
    if (!rollback) {
      const dropped = new Set(excludedProducts);
      const approvedOptions = new Set(excludedOptions);
      if (dropped.size) {
        if (!(live.groups instanceof Map) || [...live.ids].some(id =>
          typeof live.groups.get(id) !== "string" || !live.groups.get(id))) return refuse(409, "EXCLUSIONS_CHANGED");
        const liveParts = filterParts(live.filter);
        const listed = includedProductNumbers(liveParts);
        const groups = new Set();
        const optionIds = new Set();
        for (const [id, group] of live.groups ?? []) if (dropped.has(group) && live.ids.has(id)) {
          groups.add(group);
          optionIds.add(id);
        }
        if ([...dropped].some(id => liveParts.excluded.includes(id) || (!groups.has(id) && !listed.has(id))) ||
            !isDeepStrictEqual(optionIds, approvedOptions)) {
          return refuse(409, "EXCLUSIONS_CHANGED");
        }
      }
      const removed = new Set([...live.ids].filter(id => !expected.has(id)));
      if (!isDeepStrictEqual(removed, approvedOptions)) return refuse(409, "WOULD_REMOVE_MEMBERS");
    }
    // STEP 10-B: with NEW_COLLECTION_TARGET_SHA256 set on the server (even empty), only that exact daily target is
    // written. The target is recomputed here from the validated request and the live read; no client value is used.
    if (!rollback && targetPin !== undefined) {
      const liveAdded = new Set(filterParts(live.filter).added);
      const serverTarget = targetSha256({ runDate: body.runDate, currentFilter: live.filter, current: live.ids,
        candidates: filterParts(body.filter).added.filter(id => !liveAdded.has(id)),
        additionOptions: body.expected.filter(id => !live.ids.has(id)), excludedProducts, excludedOptions, expected: body.expected });
      if (body.mode !== "daily" || !hex(targetPin) || targetPin !== serverTarget) return refuse(409, "TARGET_MISMATCH");
    }
    if (!rollback && verifyEcountSource &&
        (!Array.isArray(body.ecountSourceHashes) || body.ecountSourceHashes.length !== 3 || !body.ecountSourceHashes.every(hex) ||
         !Array.isArray(body.brandSourceHashes) || body.brandSourceHashes.length !== 3 || !body.brandSourceHashes.every(hex))) {
      return refuse(409, "ECOUNT_STALE");
    }
    const baseline = rollback ? expected : live.ids;
    const record = { at: now().toISOString(), productSetId, mode: body.mode, approval, filter: live.filter, sha256: sha256(live.filter),
      members: [...live.ids].sort(), excludedProducts, excludedOptions, proposedSha256: body.filterSha256 };
    const backup = await saveBackup(record);
    // The outcome is kept next to the backup by this server process, so it survives the runner being stopped mid-request
    // (MEMORY_LIMIT, TIMEOUT). Members are never stored here; the backup already has them. A failed save leaves no
    // result and the scheduler keeps WRITE_UNKNOWN.
    let posted = false;
    const finish = async result => {
      await saveResult?.(backup, { at: now().toISOString(), productSetId, mode: body.mode, runDate: body.runDate, approval,
        sha256: record.sha256, proposedSha256: body.filterSha256, posted, status: result.status,
        members: result.members ?? null, removed: result.removed ?? result.detail?.comparison?.removed ?? null,
        missing: result.missing ?? result.detail?.comparison?.missing ?? null, unexpected: result.unexpected ?? result.detail?.comparison?.unexpected ?? null
      }).catch(() => {});
      return result;
    };

    const settle = async () => {
      let last;
      for (let i = 0; i < verifyAttempts; i++) {
        if (i) await wait(verifyDelayMs); // set membership follows a filter change with some delay
        last = await meta.readSet();
        if (!sameFilter(last.filter, body.filter)) return { ok: false, filterApplied: false, last };
        const comparison = compareMembers(baseline, expected, last.ids, excludedOptions);
        if (comparison.ok) return { ok: true, comparison, last };
        last.comparison = comparison;
      }
      return { ok: false, filterApplied: true, last };
    };
    if (!rollback && (verifyEcountSource || body.ecountSourceHashes !== undefined)) {
      if (body.runDate !== kstDate(now()) || !verifyEcountSource ||
          !await verifyEcountSource(body.ecountSourceHashes, body.brandSourceHashes).then(() => true, () => false)) {
        return finish(refuse(409, "ECOUNT_STALE"));
      }
    }
    let writeError = null, verified = null;
    try {
      posted = true;
      const reply = await meta.postFilter(body.filter);
      if (reply?.success !== true && reply?.id !== productSetId) throw new Error("Meta did not acknowledge the filter update");
    } catch (error) { writeError = error.message; }
    if (!writeError) {
      try { verified = await settle(); } catch (error) { writeError = error.message; }
    }
    if (verified?.ok) {
      const { removed, missing, unexpected } = verified.comparison;
      return finish({ ok: true, httpStatus: 200, status: "VERIFIED", backup, record, members: verified.last.ids.size, approvedRemoved: excludedOptions.length, removed: removed.length, missing: missing.length, unexpected: unexpected.length });
    }
    // Failure: put the backed-up filter back when Meta's filter is no longer the original, and prove the members returned.
    const current = await meta.readSet().catch(() => null);
    const comparison = verified?.last?.comparison ? { removed: verified.last.comparison.removed.length, missing: verified.last.comparison.missing.length, unexpected: verified.last.comparison.unexpected.length } : null;
    if (current && sameFilter(current.filter, live.filter) && isDeepStrictEqual(current.ids, live.ids)) {
      return finish(refuse(502, writeError ? "WRITE_FAILED" : "VERIFY_FAILED", { writeError, comparison, backup, restored: "unchanged" }));
    }
    let restoreError = null;
    try { await meta.postFilter(live.filter); } catch (error) { restoreError = error.message; }
    let restored = null;
    for (let i = 0; i < verifyAttempts && !restoreError; i++) {
      if (i) await wait(verifyDelayMs);
      restored = await meta.readSet().catch(() => null);
      if (restored && sameFilter(restored.filter, live.filter) && isDeepStrictEqual(restored.ids, live.ids)) {
        return finish(refuse(502, "ROLLED_BACK", { writeError, comparison, backup }));
      }
    }
    return finish(refuse(500, "ROLLBACK_FAILED", { writeError, restoreError, comparison, backup }));
  } finally {
    busy = false;
  }
}
