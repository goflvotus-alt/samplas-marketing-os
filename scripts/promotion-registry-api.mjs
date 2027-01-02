// Promotion registry API.
//   GET  /api/promotion-registry/promotions             registered promotions with status, default period and data states
//   GET  /api/promotion-registry/promotions/:id         one promotion: categories, membership history, banners, runs, results
//   POST /api/promotion-registry/promotions             register (STEP 03-D-E, DIRECTOR)
//   POST /api/promotion-registry/promotions/:id/period  change the period (revision-checked)
//   POST /api/promotion-registry/promotions/:id/relation set the category relation with another promotion (STEP 02-F-R-4)
// Reads open the store read-only. Writes need an operator action (same-origin browser with an operator session, local
// or internal; checked by the server), a JSON body, and run through registerPromotion / updatePromotionPeriod inside one
// transaction: without "confirm": true the transaction is rolled back and the result comes back as a preview.
// No route creates the store: a missing store answers 503 STORE_UNAVAILABLE. There is no delete.
// A preview returns previewToken: an HMAC (per-process key) over what the preview showed. A confirm must send it back;
// the server recomputes it inside the write transaction and answers 409 PREVIEW_REQUIRED / PREVIEW_MISMATCH with a
// fresh preview when it is missing or differs (new warning, changed input, other revision, other kind, server restart).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { RegistryError, getPromotion, listPromotions, listRelations, openRegistryStore, openRegistryStoreReadOnly, promotionDetail, promotionList, registerPromotion,
  registryStorePath, setPromotionRelation, updatePromotionPeriod } from "./promotion-registry.mjs";

export const PROMOTION_REGISTRY_PREFIX = "/api/promotion-registry/";
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;
const MAX_BODY = 16 * 1024;
const PERIOD_SOURCE = "DIRECTOR (Marketing OS)";
const STATUS = { NOT_FOUND: 404, CONFLICT: 409, REVISION_CONFLICT: 409 };

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}
const failure = (res, status, error, message) => send(res, status, { ok: false, error, ...(message ? { message } : {}), data: null });
const httpError = (status, code) => Object.assign(new Error(code), { httpStatus: status, code });

async function readBody(req) {
  if (!/^application\/json\b/i.test(String(req.headers?.["content-type"] || ""))) throw httpError(415, "JSON_REQUIRED");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw httpError(413, "BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body;
  } catch { throw httpError(400, "INVALID_JSON"); }
}

const day = (v) => (v === undefined || v === null || v === "" ? null : String(v));
// STEP 02-F-R-4: the page sends a KST date and, only when it is known, a time (HH:MM). No time = precision DAY; a date
// is never given a time here. The instant is stored with its offset turned to UTC by the registry.
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const instantOf = (date, time, field) => {
  if (time === undefined || time === null || time === "") return null;
  if (typeof time !== "string" || !TIME.test(time)) throw new RegistryError("INVALID_PERIOD", `${field} must be HH:MM (KST) or empty`);
  if (!date) throw new RegistryError("INVALID_PERIOD", `${field} needs its date`);
  return `${date}T${time}:00+09:00`;
};
const periodInput = (body) => {
  const startDate = day(body.startDate), endDate = day(body.endDate);
  return { startDate, endDate, startAt: instantOf(startDate, body.startTime, "startTime"), endAt: instantOf(endDate, body.endTime, "endTime"),
    endState: body.endState === undefined || body.endState === null || body.endState === "" ? "OPEN" : body.endState };
};
const text = (v, max) => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || v.length > max) throw new RegistryError("INVALID_TEXT", `text longer than ${max}`);
  return v.trim() || null;
};
export function promotionIdFor(name, rootCategoryNo) {
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "");
  return `${slug.length >= 3 ? slug : "promotion"}-${rootCategoryNo}`;
}

// Another promotion on the same root category whose period may overlap (an unconfirmed period may overlap anything).
// relation: the confirmed category relation with it (UNVERIFIED when none), so the page can say what the overlap does.
export function periodWarnings(promotions, { promotionId = null, rootCategoryNo, startDate, endDate }, relations = []) {
  const end = (v) => v || "9999-12-31";
  return promotions.filter((p) => p.promotionId !== promotionId && p.rootCategoryNo === rootCategoryNo).map((p) => ({
    code: !startDate || !p.startDate ? "SAME_CATEGORY_PERIOD_UNCONFIRMED" : startDate <= end(p.endDate) && p.startDate <= end(endDate) ? "SAME_CATEGORY_PERIOD_OVERLAP" : "SAME_CATEGORY",
    promotionId: p.promotionId, name: p.name, startDate: p.startDate, endDate: p.endDate, startAt: p.startAt ?? null, endAt: p.endAt ?? null, endState: p.endState ?? "OPEN",
    relation: relations.find((r) => r.promotionIds.includes(p.promotionId) && r.promotionIds.includes(promotionId))?.relation ?? "UNVERIFIED"
  }));
}

// What a write can change on another promotion (its period, its relation) is covered by the warned fields.
const warningView = (warnings) => warnings.map((w) => [w.code, w.promotionId, w.startDate, w.endDate, w.startAt, w.endAt, w.endState, w.relation]);

export function createPromotionRegistryApi({ authorized, authorizedWrite = () => false, actorOf = () => "operator", readCategoryTree = null,
  storePath, now = Date.now, log = () => {} }) {
  const meta = (at) => ({ asOf: new Date(at).toISOString(), source: "promotion registry" });
  const tokenKey = randomBytes(32);
  // Signs the kind, target id, normalized input, the target's revision and the warnings (code, promotion, period).
  const previewToken = (kind, id, view) => createHmac("sha256", tokenKey).update(JSON.stringify([kind, id, view])).digest("hex");
  const sameToken = (given, expected) => typeof given === "string" && given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));

  // One write, run through the registry function in a transaction; a preview rolls it back.
  async function write(req, res, run) {
    if (typeof authorizedWrite !== "function" || authorizedWrite(req) !== true) return failure(res, 401, "UNAUTHORIZED");
    const body = await readBody(req);
    let db;
    try { db = openRegistryStore(storePath); }
    catch (e) { return failure(res, 503, e instanceof RegistryError && e.code === "CONFLICT" ? "STORE_SCHEMA_MISMATCH" : "STORE_UNAVAILABLE"); }
    try {
      const at = now();
      const prepared = await run.prepare(body, db); // outside the transaction: may read Cafe24; runs again on confirm
      db.exec("BEGIN IMMEDIATE"); // from here no other writer: what the token is checked against is what gets committed
      try {
        const state = run.state(db, body, prepared); // read inside the transaction (warnings, revisions)
        const id = run.apply(db, body, { actor: actorOf(req), now: () => at }, prepared);
        const detail = promotionDetail(db, id, at);
        const token = previewToken(run.kind, id, state.view);
        const data = { ...detail, ...prepared.extra, ...state.extra, previewToken: token };
        if (body.confirm === true) {
          const problem = !("previewToken" in body) ? "PREVIEW_REQUIRED" : !sameToken(body.previewToken, token) ? "PREVIEW_MISMATCH"
            // Valid input with warnings: a confirm must say it saw them (the preview lists them).
            : state.extra.warnings.length && body.acknowledgeWarnings !== true ? "WARNINGS_NOT_ACKNOWLEDGED" : null;
          if (problem) {
            db.exec("ROLLBACK");
            return send(res, 409, { ok: false, error: problem, preview: true, data, meta: meta(at) });
          }
        }
        db.exec(body.confirm === true ? "COMMIT" : "ROLLBACK");
        return send(res, 200, { ok: true, preview: body.confirm !== true, data, meta: meta(at) });
      } catch (e) { db.exec("ROLLBACK"); throw e; }
    } catch (e) {
      if (e instanceof RegistryError) return failure(res, STATUS[e.code] ?? 400, e.code, e.message);
      throw e;
    } finally { db.close(); }
  }

  const register = {
    kind: "REGISTER",
    async prepare(body) {
      const rootCategoryNo = Number(body.rootCategoryNo);
      if (!Number.isInteger(rootCategoryNo) || rootCategoryNo <= 0) throw new RegistryError("INVALID_CATEGORY", "rootCategoryNo must be a positive integer");
      if (typeof readCategoryTree !== "function") throw httpError(503, "CATEGORY_CHECK_UNAVAILABLE");
      let tree;
      try { tree = await readCategoryTree(rootCategoryNo); } catch { throw httpError(502, "CATEGORY_CHECK_FAILED"); }
      if (!tree?.length) throw new RegistryError("CATEGORY_NOT_FOUND", `Cafe24 category ${rootCategoryNo} not found`);
      return { rootCategoryNo, extra: { cafe24Category: { root: tree[0], children: tree.slice(1) } } };
    },
    state(db, body, { rootCategoryNo }) {
      const period = periodInput(body);
      const warnings = periodWarnings(listPromotions(db), { rootCategoryNo, startDate: period.startDate, endDate: period.endDate }, listRelations(db));
      const input = { name: typeof body.name === "string" ? body.name.trim() : body.name, rootCategoryNo, ...period,
        note: typeof body.note === "string" ? body.note.trim() || null : body.note ?? null, operationType: body.operationType ?? "FIXED_PERIOD" };
      return { extra: { warnings }, view: { input, revision: null, warnings: warningView(warnings) } };
    },
    apply(db, body, who, { rootCategoryNo }) {
      const name = text(body.name, 100);
      if (!name) throw new RegistryError("INVALID_NAME", "name is required");
      const period = periodInput(body);
      return registerPromotion(db, { promotionId: promotionIdFor(name, rootCategoryNo), name, rootCategoryNo, ...period,
        periodSource: period.startDate || period.endDate ? PERIOD_SOURCE : null, note: text(body.note, 500), operationType: body.operationType ?? "FIXED_PERIOD" }, who).promotionId;
    }
  };
  const period = (id) => ({
    kind: "UPDATE_PERIOD",
    prepare() { return { extra: {} }; },
    state(db, body) {
      const promotion = getPromotion(db, id);
      if (!promotion) throw new RegistryError("NOT_FOUND", "promotion not registered");
      const input = periodInput(body);
      const warnings = periodWarnings(listPromotions(db), { promotionId: id, rootCategoryNo: promotion.rootCategoryNo, startDate: input.startDate, endDate: input.endDate }, listRelations(db));
      return { extra: { before: promotion, warnings },
        view: { input, revision: promotion.revision, warnings: warningView(warnings) } };
    },
    apply(db, body, who) {
      if (!getPromotion(db, id)) throw new RegistryError("NOT_FOUND", "promotion not registered");
      if (!Number.isInteger(body.expectedRevision)) throw new RegistryError("REVISION_REQUIRED", "expectedRevision is required");
      const input = periodInput(body);
      return updatePromotionPeriod(db, id, { ...input, periodSource: input.startDate || input.endDate ? PERIOD_SOURCE : null }, { ...who, expectedRevision: body.expectedRevision }).promotionId;
    }
  });
  // STEP 02-F-R-4: REUSED / INDEPENDENT / UNVERIFIED between two promotions on the same category. Both revisions are
  // checked and signed, so a preview of one state never confirms another.
  const relation = (id) => ({
    kind: "SET_RELATION",
    prepare() { return { extra: {} }; },
    state(db, body) {
      const promotion = getPromotion(db, id), related = getPromotion(db, String(body.relatedId ?? ""));
      if (!promotion || !related) throw new RegistryError("NOT_FOUND", "promotion not registered");
      const before = listRelations(db).find((r) => r.promotionIds.includes(id) && r.promotionIds.includes(related.promotionId)) ?? null;
      const input = { relatedId: related.promotionId, relation: body.relation, successorId: body.successorId ?? null, source: typeof body.source === "string" ? body.source.trim() : body.source };
      return { extra: { relationBefore: before ? before.relation : "UNVERIFIED", related: { promotionId: related.promotionId, name: related.name }, warnings: [] },
        view: { input, revision: promotion.revision, relatedRevision: related.revision, warnings: [] } };
    },
    apply(db, body, who) {
      if (!Number.isInteger(body.expectedRevision) || !Number.isInteger(body.relatedExpectedRevision)) throw new RegistryError("REVISION_REQUIRED", "both revisions are required");
      setPromotionRelation(db, id, { relatedId: String(body.relatedId), relation: body.relation, successorId: body.successorId ?? null, source: text(body.source, 200) ?? "" },
        { ...who, expectedRevision: body.expectedRevision, relatedExpectedRevision: body.relatedExpectedRevision });
      return id;
    }
  });

  return async function handle(req, res, url) {
    try {
      if (typeof authorized !== "function" || authorized(req) !== true) return failure(res, 401, "UNAUTHORIZED");
      if ([...url.searchParams.keys()].length) return failure(res, 400, "QUERY_NOT_ACCEPTED");
      const parts = url.pathname.slice(PROMOTION_REGISTRY_PREFIX.length).split("/");
      if (parts[0] !== "promotions" || parts.length > 3 || (parts.length === 3 && !["period", "relation"].includes(parts[2]))) return failure(res, 404, "NOT_FOUND");
      if (parts.length >= 2 && !ID.test(parts[1])) return failure(res, 400, "INVALID_PROMOTION_ID");
      if (req.method === "POST" && parts.length === 1) return await write(req, res, register);
      if (req.method === "POST" && parts.length === 3) return await write(req, res, parts[2] === "period" ? period(parts[1]) : relation(parts[1]));
      if (req.method !== "GET" || parts.length === 3) { res.setHeader("Allow", parts.length === 2 ? "GET" : parts.length === 1 ? "GET, POST" : "POST"); return failure(res, 405, "METHOD_NOT_ALLOWED"); }
      let db;
      try { db = openRegistryStoreReadOnly(storePath); }
      catch (e) { return failure(res, 503, e instanceof RegistryError && e.code === "CONFLICT" ? "STORE_SCHEMA_MISMATCH" : "STORE_UNAVAILABLE"); }
      try {
        const at = now();
        if (parts.length === 1) return send(res, 200, { ok: true, data: { promotions: promotionList(db, at) }, meta: meta(at) });
        const detail = promotionDetail(db, parts[1], at);
        if (!detail) return failure(res, 404, "PROMOTION_NOT_FOUND");
        return send(res, 200, { ok: true, data: detail, meta: meta(at) });
      } finally { db.close(); }
    } catch (e) {
      if (e?.httpStatus) return failure(res, e.httpStatus, e.code);
      log({ route: "promotion-registry", error: e?.name ?? "Error" }); // no message: it may carry paths
      return failure(res, 500, "INTERNAL_ERROR");
    }
  };
}

export const promotionRegistryFromEnv = ({ workDir, authorized, authorizedWrite, actorOf, readCategoryTree, log }) =>
  createPromotionRegistryApi({ authorized, authorizedWrite, actorOf, readCategoryTree, storePath: registryStorePath(workDir), log });
