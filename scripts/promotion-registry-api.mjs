// STEP 03-D-B: read-only promotion registry API. GET only; the store is opened read-only and never created.
//   GET /api/promotion-registry/promotions        registered promotions with status, default period and data states
//   GET /api/promotion-registry/promotions/:id    one promotion: categories, membership history, banners, stored results
// A missing store answers 503 STORE_UNAVAILABLE, so the page can keep its built-in list until the registry exists.
import { RegistryError, openRegistryStoreReadOnly, promotionDetail, promotionList, registryStorePath } from "./promotion-registry.mjs";

export const PROMOTION_REGISTRY_PREFIX = "/api/promotion-registry/";
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/;

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}
const failure = (res, status, error) => send(res, status, { ok: false, error, data: null });

export function createPromotionRegistryApi({ authorized, storePath, now = Date.now, log = () => {} }) {
  return async function handle(req, res, url) {
    try {
      if (typeof authorized !== "function" || authorized(req) !== true) return failure(res, 401, "UNAUTHORIZED");
      if (req.method !== "GET") { res.setHeader("Allow", "GET"); return failure(res, 405, "METHOD_NOT_ALLOWED"); }
      if ([...url.searchParams.keys()].length) return failure(res, 400, "QUERY_NOT_ACCEPTED");
      const parts = url.pathname.slice(PROMOTION_REGISTRY_PREFIX.length).split("/");
      if (parts[0] !== "promotions" || parts.length > 2) return failure(res, 404, "NOT_FOUND");
      if (parts.length === 2 && !ID.test(parts[1])) return failure(res, 400, "INVALID_PROMOTION_ID");
      let db;
      try { db = openRegistryStoreReadOnly(storePath); }
      catch (e) { return failure(res, 503, e instanceof RegistryError && e.code === "CONFLICT" ? "STORE_SCHEMA_MISMATCH" : "STORE_UNAVAILABLE"); }
      try {
        const at = now();
        if (parts.length === 1) return send(res, 200, { ok: true, data: { promotions: promotionList(db, at) }, meta: { asOf: new Date(at).toISOString(), source: "promotion registry (read-only)" } });
        const detail = promotionDetail(db, parts[1], at);
        if (!detail) return failure(res, 404, "PROMOTION_NOT_FOUND");
        return send(res, 200, { ok: true, data: detail, meta: { asOf: new Date(at).toISOString(), source: "promotion registry (read-only)" } });
      } finally { db.close(); }
    } catch (e) {
      log({ route: "promotion-registry", error: e?.name ?? "Error" }); // no message: it may carry paths
      return failure(res, 500, "INTERNAL_ERROR");
    }
  };
}

export const promotionRegistryFromEnv = ({ workDir, authorized, log }) => createPromotionRegistryApi({ authorized, storePath: registryStorePath(workDir), log });
