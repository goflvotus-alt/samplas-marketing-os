import { isReportDate } from "./scripts/report-period.mjs";
import { collectMetaInsightPages, isExactMetaInsightScope, reconcileMetaLevels } from "./scripts/meta-attribution-integrity.mjs";
import {metaInsightsCoverage,metaWeeklyCoverage,metaAccountTotalsCoverage,cafe24OrdersCoverage,cafe24AnalyticsCoverage,combineWeeklyCoverage,fetchReportAnalyticsRange,metaReportCacheSettled} from './scripts/weekly-data-completeness.mjs';
import {createVeilControl,serveVeilRpc} from './scripts/veil-found-control.mjs';
import { SEEDING_MCP_PATH, serveSeedingMcp, createSeedingRestClient } from './scripts/seeding-mcp.mjs';
import { SESSION_API_PREFIX, handleSessionDirectorRequest } from "./scripts/session-director-api.mjs";
import { serveSessionMcp } from "./scripts/session-mcp.mjs";
import { POPUP_MCP_PATH, servePopupMcp } from "./scripts/popup-mcp.mjs";
import { runCandidateResearch, discoverAccount, candidateScheduleDue, registerCandidates } from './scripts/seeding-candidates.mjs';
import { handleSeeding, handlePool, mutateSeedingCandidates } from './scripts/seeding-store.mjs';
import { buildTaggedUploadPlans } from './scripts/seeding-tagged-upload-matcher.mjs';
import { createServer } from "node:http";
import { collectWeeklyAccount, captureWeeklyFollowers } from "./scripts/weekly-account-demand.mjs";
import { readFile, writeFile, mkdir, readdir as fsReaddir, rename, link, unlink, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { URL, fileURLToPath } from "node:url";
import { randomUUID, createHash } from "node:crypto";
import { KNOWN_STORE_CODES, readEcountOfflineSalesSnapshot } from "./scripts/read-ecount-offline-sales-snapshot.mjs";
import { RENDER_SNAPSHOT_MONTHLY_PATTERN, isAllowedRenderSnapshotPath } from "./scripts/render-snapshot-manifest.mjs";
import { PRODUCT_MASTER_FILE, productMasterProblem } from "./scripts/ecount-product-master.mjs";
import { refreshMonthlySales } from "./scripts/refresh-monthly-sales.mjs";
import { enrichMetaProductBreakdown, applyRuntimeAutoEnrichment } from "./scripts/meta-product-registry-link.mjs";
import {
  buildClientsOverview,
  handleIntelligenceRequest,
  classifyClientType,
  classifyClientEntity,
  isGiftSalesLine,
  buildIntelligenceBrandRegistry,
  handleNaverAdsReadOnlyRoute,
  capturingResponse,
  fetchNaverAdgroupIndex,
  fetchNaverWeeklyEnrichment,
  fetchNaverAttributionDailyStats
} from "./intelligence-service.mjs";
import {
  generateWeeklyNaverAdsReport,
  isWeeklyNaverReportDue,
  previousTuesdayToMondayRange,
  seoulDateKey
} from "./scripts/naver-ads-weekly-report.mjs";
import {
  resolveWeeklyReportDestination,
  isDropboxConfigured,
  resolvePlatformDropboxDestination,
  dropboxWeeklyReportDir,
  saveWeeklyFailureNoticeToDropbox,
  weeklyFailureNoticeText
} from "./scripts/dropbox-report-uploader.mjs";
import { fetchAllMetaLevels, generateWeeklyMetaAdsReport } from "./scripts/meta-ads-weekly-report.mjs";
import { fetchLandingDiagnostics, CREATIVE_FIELDS as LANDING_CREATIVE_FIELDS } from "./scripts/meta-landing-diagnostics.mjs";
import * as catalogIntegrity from "./scripts/meta-catalog-integrity.mjs";
import { inspectIssuedStorage } from "./scripts/meta-issued-report.mjs";
import { runWeeklyReportPreview, handleWeeklyReportPreview } from "./scripts/weekly-report-manual.mjs";
import { dueMonthlyReport, dueWeeklyPeriod, officialReportPeriod, publishOfficialReport, reportPlatforms } from "./scripts/official-report-publication.mjs";
import { buildRevenueEvidence, paymentDay } from "./scripts/meta-weekly-revenue.mjs";
import { createMetaWeeklyCafe24SourceHandler } from "./scripts/meta-weekly-cafe24-source.mjs";
import {attachWeeklyOrderMatch,buildWeeklySalesTrace,fetchWeeklyItemPayments} from './scripts/meta-weekly-sales-trace.mjs';
import { generateWeeklyInstagramReport } from "./scripts/instagram-weekly-report.mjs";
import { createGraphClient, toTagCafe24View, SAMPLAS_META } from "./scripts/instagram-product-tags.mjs";
import { createFeedDropbox, createPostStore, createProductTagService } from "./scripts/instagram-product-tag-runner.mjs";
import { publishStatus } from "./scripts/instagram-publish-status.mjs";
import { telegramAlerts, tagAlertFor } from "./scripts/publication-alerts.mjs";
import { marketingOsPublication } from "./scripts/marketing-os-publication.mjs";
import { publicationInputs } from "./scripts/new-arrivals-publication-input.mjs";
import { NEW_FEED } from "./scripts/feed-path-policy.mjs";
import { getDropboxAccessToken } from "./scripts/dropbox-report-uploader.mjs";
import { getVeilFoundStatus, runVeilFoundPublisher, fetchInstagramFeed, veilFoundConfig } from "./scripts/veil-found-publisher.mjs";
import { runVeilSoldOutAudit } from "./scripts/veil-found-soldout-audit.mjs";
import { loadCanonicalCafe24OrderCache } from "./scripts/cafe24-order-cache.mjs";
import { attachCafe24OrderItemsWithRetry } from "./scripts/cafe24-order-item-fetch.mjs";
import {
  buildAiAuditCommerceOverview,
  buildAiAuditClientsOverview,
  buildAiAuditHealth,
  buildAiAuditInventoryOverview,
  buildAiAuditOrder,
  buildAiAuditRevenueReconciliation,
  isAiAuditAuthorized,
  validateAiAuditRange
} from "./scripts/ai-audit.mjs";
import {
  getPopupProjectSummaries,
  getPopupProjectByName,
  validatePopupProjectPayload,
  saveProjectWithExpectedVersion
} from "./scripts/popup-dropbox-store.mjs";
import {
  parseCafe24Money,
  firstCafe24Money,
  firstCafe24MoneyOrNull,
  firstPositiveCafe24Money,
  normalizeCafe24PaymentMethod,
  isCafe24StoredValuePayment,
  isCafe24CanceledItem,
  isCafe24CanceledOrRefunded,
  hasCafe24ActiveOrderItems,
  cafe24OrderItems,
  cafe24ItemQuantity,
  cafe24ItemAmount,
  cafe24ShippingFee,
  cafe24GrossOrderAmount,
  cafe24InitialOrderAmount,
  cafe24OrderAmount,
  cafe24PointsUsedAmount,
  trustedCafe24OrderDate
} from "./scripts/cafe24-order-amount.mjs";
import { normalizeBrandCode, normalizeBrandName, parseBrandAliases } from "./scripts/brand-engine.mjs";
import { readPendingBrands, refreshPendingBrands, refreshPendingBrandsUnattended, loadPendingBrandSources, reviewPendingBrand, withPendingBrandWrite, approvedCafe24BrandCode, splitCodeIdentity, rekeyInternalIdentity, SPLIT_ACTION, readIdentitySplitBackup, restoreIdentitySplitBackup } from "./scripts/pending-brand-queue.mjs";
import { rebuildArchiveBrandSales } from "./scripts/archive-brand-attribution.mjs";
import { createIdentitySplitRunner, checkSplitReadBack, createSplitTokenRegistry } from "./scripts/code-identity-split-runner.mjs";
import { planInternalRekey, previewInternalRekey, createIdentityRekeyRunner } from "./scripts/identity-rekey.mjs";
import { refreshBrandSourcingMaster } from "./scripts/build-brand-sourcing-master.mjs";
import { syncEcountInventory, REQUIRED_ENV_KEYS as ECOUNT_REQUIRED_ENV_KEYS } from "./scripts/sync-ecount-inventory.mjs";
import { createEcountAutoSync, isEcountAutoSyncDue, nextEcountAutoSyncAt, readEcountAutoSyncStatus, kstDateKey as ecountKstDateKey } from "./scripts/ecount-auto-sync.mjs";
import { buildNewBrands, onboardingDates } from "./scripts/new-brands.mjs";
import { attachCoverage, summarizeCafe24Products } from "./scripts/new-brand-coverage.mjs";
import { attachVariants, parseVariantRequest, projectBrandProduct } from "./scripts/cafe24-brand-products.mjs";
import { createLocalEcountProductSyncRoute } from "./scripts/local-ecount-helper.mjs";
import { toClientsSummaryView } from "./scripts/clients-summary-view.mjs";
import { parseIdentityMetadata } from "./scripts/cafe24-code-reuse.mjs";
import { mergeOfflineBrandSales } from "./scripts/monthly-brand-sales.mjs";
// STEP63-4: Brand Dashboard가 이미 갖고 있는 Cafe24 brand_code 직접 매칭(productBrandCode/
// productBrandMapCode)은 절대 재해석하지 않는다 — 그 두 경로가 모두 실패해 "UNASSIGNED"로
// 떨어진 상품에 한해서만 STEP63-2B Integrated Pipeline을 보조 조회로 사용한다(새 Resolver
// 작성 금지, 기존 자산 재사용).
import { resolveIdentity, loadResolverContext } from "./scripts/unified-identity-resolver.mjs";
import { buildStoreProductIdentityIndex, resolveStoreProductIdentity, storeProductIdentityKey } from "./scripts/store-product-identity.mjs";
import { classifyProductCategory } from "./scripts/category-classification-rules.mjs";
// STEP67 cross-brand-partial-period P1: 진행 중인 base 기간과 완결된 comparison 기간을
// "같은 경과일"로 정규화하는 순수 날짜 계산만 담당(판매 계산 로직 없음, docs/reports/
// NEXT-CROSS-BRAND-PARTIAL-PERIOD-plan.md §6 그대로 구현).
import { resolveCrossBrandPeriodCutoff } from "./scripts/cross-brand-period-cutoff.mjs";
import { COUPON_READ_PREFIX, handleCouponReadRequest } from "./scripts/coupon-read-api.mjs";
import { MEMBER_READ_PREFIX, handleMemberReadRequest } from "./scripts/member-read-api.mjs";
import { COUPON_WRITE_PREFIX, couponWriteApiVersion, handleCouponWriteRequest } from "./scripts/coupon-write-api.mjs";
import { claimDispatch, openStore as openCouponWriteStore, parseTestReleaseMembers } from "./scripts/coupon-write-flow.mjs";
import { COUPON_APPROVAL_PREFIX, handleCouponApprovalRequest } from "./scripts/coupon-approval-page.mjs";
import { passkeySiteFromEnv } from "./scripts/coupon-passkey.mjs";
import { assertNewCollectionSourcesUnchanged, bindEcountInventoryUpload, readNewCollectionBrands, readNewCollectionEcountSource } from "./scripts/new-collection-ecount-source.mjs";
import { createNewCollectionServerScheduler, newCollectionResultName, newCollectionServerMode } from "./scripts/new-collection-server-scheduler.mjs";
import { createTrackingTestScheduler } from "./scripts/tracking-test-run.mjs";
import { createWeeklyWorkReportScheduler } from "./scripts/weekly-work-scheduler.mjs";
import { createWeeklyPerformanceScheduler } from "./scripts/weekly-performance-scheduler.mjs";
import { createCrmAnalyticsCollector } from "./scripts/crm-analytics-collect.mjs";
import { createNaverAttributionService, naverReportQuery, previousNaverReportDefault } from "./scripts/naver-attribution-service.mjs";

const root = resolve(".");
const outputDir = join(root, "outputs");
const env = await loadEnv();
const workDir = resolve(env.WORK_DIR || join(root, "work"));
// STEP 07 coupon write flow store (SQLite) on the persistent work disk; shared by the MCP flow and the write gateway.
const couponWriteDb = resolve(env.COUPON_WRITE_DB || join(workDir, "coupon-director", "coupon-write.sqlite"));
let couponWriteStore = null;
const cafe24TokenStoreDir = resolve(env.CAFE24_TOKEN_STORE_DIR || join(workDir, "secrets"));
const cafe24TokenStoreFile = join(cafe24TokenStoreDir, "cafe24-token-store.json");
// Meta catalog resync uses a completely separate Cafe24 OAuth app/token.
// It must never hydrate or overwrite the reporting CAFE24_* credentials above.
const cafe24MetaSyncTokenStoreDir = resolve(env.CAFE24_META_SYNC_TOKEN_STORE_DIR || cafe24TokenStoreDir);
const cafe24MetaSyncTokenStoreFile = join(cafe24MetaSyncTokenStoreDir, "cafe24-meta-sync-token.json");
const cafe24MetaSyncOAuthStates = new Map();
// Meta OAuth reconnect: persistent store defaults to the same secrets directory Cafe24
// already uses on the Render persistent disk (META_TOKEN_STORE_DIR is only needed to
// point elsewhere). env.META_ACCESS_TOKEN stays a supported fallback — metaAccessTokenEnvFallback
// captures its original value once, before graphGet()/hydration ever overwrite anything derived
// from it, so the fallback keeps working even after a store-based token is read.
const metaTokenStoreDir = resolve(env.META_TOKEN_STORE_DIR || cafe24TokenStoreDir);
const metaTokenStoreFile = join(metaTokenStoreDir, "meta-token-store.json");
const metaAccessTokenEnvFallback = env.META_ACCESS_TOKEN || "";
let metaStoredAccessTokenCache = "";
await readMetaTokenRecord().catch(() => {});
const port = Number(env.PORT || 8787);
const newCollectionServerModeValue = newCollectionServerMode(env, workDir);
const newCollectionServer = createNewCollectionServerScheduler({ workDir, mode: newCollectionServerModeValue, port,
  readLiveFilter: async () => (await graphGet("648461198260362", { fields: "filter" })).filter });
const host = env.HOST || "127.0.0.1";
const graphVersion = env.GRAPH_VERSION || "v25.0";
const isMainModule = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
// ChatGPT read-only MCP endpoint (Phase 1). Off unless MCP_ENABLED=on; the module and its
// dependencies are imported only on the first MCP request while enabled.
const mcpEnabled = env.MCP_ENABLED === "on";
let mcpRoutePromise = null;
function loadMcpRoute() {
  mcpRoutePromise ||= import("./scripts/mcp/mcp-route.mjs").then((m) => m.createMcpRoute({ ...m.mcpConfigFromEnv(env, port), couponWriteDb, workDir }));
  return mcpRoutePromise;
}
const operatorSessions = new Set();
// PROMOTION ANALYTICS STEP 5-B dashboard reads, loaded on first use (server start loads neither the analytics store
// nor the MCP upstream). Own route-level gate: real loopback, operator session or the configured internal Basic
// credential, so API_READ_AUTH=off never opens it. The coupon and member read credentials stay inside the server.
// The gate runs here before the module is loaded, so an unauthorized request loads nothing and opens no store.
let promotionDashboardPromise = null;
// One observation gate for the dashboard observation and the STEP 6-B snapshot scheduler, made with the dashboard module
// the first time either needs it (the module is still loaded only on an authorized request or an enabled scheduler).
let promotionObservationGate = null;
const promotionGateOf = (m) => (promotionObservationGate ||= m.createObservationGate());
const isPromotionDashboardAuthorized = (req) => isLocalRequest(req) || hasOperatorSession(req) || (Boolean(env.CAFE24_PROXY_BASIC_AUTH) && isAuthorizedInternalRequest(req));
function loadPromotionDashboard() {
  promotionDashboardPromise ||= import("./scripts/promotion-dashboard-api.mjs").then((m) => m.promotionDashboardFromEnv({ env, port, workDir,
    authorized: isPromotionDashboardAuthorized, gate: promotionGateOf(m),
    log: (entry) => console.warn(`[promotion-dashboard] ${JSON.stringify(entry)}`) })).catch((error) => { promotionDashboardPromise = null; throw error; });
  return promotionDashboardPromise;
}
// STEP 03-D-B: read-only promotion registry API, same gate; loaded on the first authorized request, never creates the store.
let promotionRegistryPromise = null;
function loadPromotionRegistry() {
  promotionRegistryPromise ||= import("./scripts/promotion-registry-api.mjs").then((m) => m.promotionRegistryFromEnv({ workDir,
    authorized: isPromotionDashboardAuthorized, log: (entry) => console.warn(`[promotion-registry] ${JSON.stringify(entry)}`),
    // STEP 03-D-E writes: a loopback request, the internal Basic credential when one is configured, or a same-origin browser
    // with an operator session (SameSite=Strict cookie + Origin check against Host = CSRF defence). Unlike
    // isAuthorizedOperatorAction, a missing CAFE24_PROXY_BASIC_AUTH never turns every request into an internal one.
    authorizedWrite: (req) => isLocalRequest(req) || (Boolean(env.CAFE24_PROXY_BASIC_AUTH) && isAuthorizedInternalRequest(req))
      || (sameOriginRequest(req) && hasOperatorSession(req)),
    actorOf: (req) => (isLocalRequest(req) ? "local" : env.CAFE24_PROXY_BASIC_AUTH && isAuthorizedInternalRequest(req) ? "internal" : "operator-session"),
    readCategoryTree: async (rootNo) => promotionCategoryTree(await fetchCafe24CategoryList(), rootNo) }))
    .catch((error) => { promotionRegistryPromise = null; throw error; });
  return promotionRegistryPromise;
}

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8"
};

// Sold-out caption audit: read-only Instagram feed + Brand Master + Cafe24 product/variant GETs.
const veilControl=createVeilControl({env,workDir,soldOutAudit:({number})=>{
  const config=veilFoundConfig(env);
  if(!config.token)throw Object.assign(new Error("not_configured"),{status:503});
  return runVeilSoldOutAudit({number,fetchFeed:()=>fetchInstagramFeed({config}),loadBrandMaster:readBrandMasterFile,listBrandProducts:fetchCafe24BrandProducts,listVariants:fetchCafe24ProductVariantsWithInventory});
}});
// Instagram shopping tags for web-scheduled @samplaskr feed posts (scripts/instagram-product-tag-runner.mjs).
// Records live in WORK_DIR. Feed folders are only read, in READY or UPLOADED: the upload automation alone
// moves them. Tag POSTs need INSTAGRAM_PRODUCT_TAG_WRITES=on plus the record's approval.
// The 10-minute autorun is off unless INSTAGRAM_PRODUCT_TAG_AUTORUN=on.
const productTagGraph = createGraphClient({ getToken: () => resolveMetaAccessToken(), onResult: (error, token) => noteMetaTokenResult(error, token) });
const productTagDropbox = createFeedDropbox({ getToken: () => getDropboxAccessToken({ env }) });
const productTagPreflightStore = createPostStore(join(workDir, "instagram-product-tags", "preflight"));
const productTags = createProductTagService({
  graph: productTagGraph,
  dropbox: productTagDropbox,
  getCafe24Product: (productNo, options) => fetchTagCafe24View(productNo, options),
  store: createPostStore(join(workDir, "instagram-product-tags", "posts")),
  preflightStore: productTagPreflightStore,
  env
});
const apiReadyRoot = NEW_FEED + "/READY";
// Telegram alerts sent by this server (independent of the Mac); off unless both settings exist.
const newArrivalsAlert = telegramAlerts({ token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID, dir: join(workDir, "new-arrivals-api", "alerts") });
const apiPublication = marketingOsPublication({
  workDir, version: graphVersion, readyRoot: apiReadyRoot, expected: SAMPLAS_META, tagService: productTags,
  enabled: () => env.NEW_ARRIVALS_API_PUBLISH === "on" && !metaGraphProxyMode() &&
    env.INSTAGRAM_PRODUCT_TAG_NEW_ARRIVALS_AUTO === "on",
  authorize: req => Boolean(env.CAFE24_PROXY_BASIC_AUTH) && isAuthorizedInternalRequest(req),
  getPageToken: async () => {
    const response = await graphGet("me/accounts", {fields:"id,access_token,tasks,instagram_business_account",limit:100});
    const page = response.data?.find(row => String(row.id) === String(env.FACEBOOK_PAGE_ID));
    if (!page?.access_token || String(page.instagram_business_account?.id) !== SAMPLAS_META.igUserId ||
        !page.tasks?.some(task => task === "MANAGE" || task === "CREATE_CONTENT")) throw Error("PUBLISH_PAGE_UNAVAILABLE");
    return page.access_token;
  },
  getDropboxToken: () => getDropboxAccessToken({env}),
  readAttestation: folderName => productTagPreflightStore.get(folderName),
  alert: newArrivalsAlert,
  validateChromeClaim: async ({folderName,slotIso,captionSha256}) => {
    if(!/^NEW-ARRIVALS-\d{8}$/.test(folderName??'')||!Number.isFinite(Date.parse(slotIso)))return false;
    const att=await productTagPreflightStore.get(folderName);
    const age=Date.now()-Date.parse(att?.checkedAt);
    return att?.ok===true && att.slotIso===new Date(slotIso).toISOString() &&
      att.captionSha256===captionSha256 && age>=0 && age<60*60_000 &&
      !await productTags.get(folderName);
  },

  ...publicationInputs({dropbox:productTagDropbox,preflightStore:productTagPreflightStore,
    productTags,graph:productTagGraph,expected:SAMPLAS_META,readyRoot:apiReadyRoot})
});
const veilFoundPublisherScheduler = {
  intervalMs: 5 * 60 * 1000,
  running: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastResult: null,
  lastError: null
};

async function runVeilFoundScheduledCheck() {
  if (veilFoundPublisherScheduler.running) return;
  veilFoundPublisherScheduler.running = true;
  veilFoundPublisherScheduler.lastAttemptAt = new Date().toISOString();
  try {
    const result = await runVeilFoundPublisher({ env, workDir, onEvent:event=>veilControl.record({...event,source:"weekly-friday"}) });
    veilFoundPublisherScheduler.lastResult = result;
    if (result?.ok && !result?.skipped) {
      veilFoundPublisherScheduler.lastSuccessAt = new Date().toISOString();
      veilFoundPublisherScheduler.lastError = null;
      console.log(`[VEIL_FOUND_PUBLISHER] published #${result.firstNumber}-#${result.lastNumber} media=${result.mediaId}`);
    }
  } catch (error) {
    veilFoundPublisherScheduler.lastError = safeErrorMessage(error);
    await veilControl.record({source:"weekly-friday",status:"failed_or_unknown",errorCode:typeof error.code==="number"?error.code:null});
    await logApiError("veil_found_publisher", error, {});
  } finally {
    veilFoundPublisherScheduler.running = false;
  }
}

// Read-only Cafe24 source for an off-Production Meta weekly rehearsal: the scheduler's own fetchers
// with the scheduler's arguments (no canonical cache; tokens refresh only in this process).
// Requires the configured internal credential: no loopback-host fallback when it is unset.
const metaWeeklyCafe24Source = createMetaWeeklyCafe24SourceHandler({
  authorized: req => Boolean(env.CAFE24_PROXY_BASIC_AUTH) && isAuthorizedInternalRequest(req),
  json,
  isReportRunning: () => metaWeeklyReportScheduler.running,
  fetchers: {
    actual: (since, until) => fetchCafe24ActualOrdersForWeeklyReport(since, until, { includeAnalyticsOrders: true }),
    analytics: fetchCafe24AnalyticsForWeeklyReport,
    refund: fetchCafe24OrdersForRefundTracking
  }
});

const server = isMainModule ? createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    // Render health check: no I/O and no external calls. /api/status (Instagram/Cafe24/Meta/Dropbox
    // checks) timed out after 5 s during a pending refresh and Render restarted the instance (2026-10-06).
    if (url.pathname === "/healthz") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end('{"ok":true}');
      return;
    }
    if (mcpEnabled && (url.pathname === "/mcp" || url.pathname.startsWith("/.well-known/oauth-protected-resource"))) {
      if (await (await loadMcpRoute())(req, res, url)) return;
    }
    // SAMPLAS SESSION DIRECTOR has its own credentials and never accepts the generic /api ones below.
    if (url.pathname.startsWith(SESSION_API_PREFIX)) return handleSessionDirectorRequest(req, res, url, { env, mcp: serveSessionMcp });
    // COUPON DIRECTOR read-only routes: own credential, never the generic /api ones (member IDs and orders).
    if (url.pathname.startsWith(COUPON_READ_PREFIX)) return handleCouponReadRequest(req, res, url, { credential: env.COUPON_READ_BASIC_AUTH, otherCredentials: [env.CAFE24_PROXY_BASIC_AUTH, env.SAMPLAS_OPERATOR_BASIC_AUTH], cafe24Get: cafe24CouponGet });
    // STEP 06 member reads: separate credential; the coupon, internal and operator credentials never open it.
    // STEP 07 coupon writes: own credential, COUPON_WRITES=on kill switch, reservation claim before the one Cafe24 call.
    if (url.pathname.startsWith(COUPON_WRITE_PREFIX)) return handleCouponWriteRequest(req, res, url, {
      credential: env.COUPON_WRITE_BASIC_AUTH,
      otherCredentials: [env.COUPON_READ_BASIC_AUTH, env.MEMBER_READ_BASIC_AUTH, env.CAFE24_PROXY_BASIC_AUTH, env.SAMPLAS_OPERATOR_BASIC_AUTH],
      enabled: env.COUPON_WRITES === "on" && !env.CAFE24_PROXY_BASE_URL,
      downloadWritesEnabled: env.COUPON_DOWNLOAD_WRITES === "on",
      claim: (key, hash, downloadWritesEnabled) =>
        claimDispatch(couponWriteStore ||= openCouponWriteStore(couponWriteDb), key, hash, Date.now(), downloadWritesEnabled,
          parseTestReleaseMembers(env.COUPON_TEST_RELEASE_MEMBERS), env.COUPON_NATIVE_BULK_CUSTOMERS === "on"),
      cafe24Write: cafe24CouponWrite });
    // STEP 07-G approval page: personal passkeys (WebAuthn, Touch ID) enrolled with a one-time shell invite
    // (scripts/coupon-passkey-admin.mjs). Loopback, Basic/Bearer credentials and the MCP bearer never approve.
    if (url.pathname.startsWith(COUPON_APPROVAL_PREFIX)) return handleCouponApprovalRequest(req, res, url, {
      store: () => (couponWriteStore ||= openCouponWriteStore(couponWriteDb)),
      // Fixed site for WebAuthn: COUPON_PASSKEY_ORIGIN, else the MCP resource URL origin, else RENDER_EXTERNAL_URL.
      site: passkeySiteFromEnv(env),
      // Reason codes in the Render log; the entry holds no key material, form token or response data.
      log: entry => console.warn(`[coupon-approval-auth] ${JSON.stringify(entry)}`) });
    if (url.pathname.startsWith(MEMBER_READ_PREFIX)) return handleMemberReadRequest(req, res, url, { credential: env.MEMBER_READ_BASIC_AUTH, otherCredentials: [env.COUPON_READ_BASIC_AUTH, env.CAFE24_PROXY_BASIC_AUTH, env.SAMPLAS_OPERATOR_BASIC_AUTH], cafe24Get: cafe24CouponGet });
    // Default deny for every /api/ route (2026-10-07): business data is private. Every /api request needs a
    // loopback request, internal Basic auth or an operator session; route-level checks still apply.
    if (url.pathname.startsWith("/api/") && !isApiRequestAllowed(req, url.pathname)) {
      return json(res, { ok: false, error: "Unauthorized" }, 401);
    }
    if (url.pathname.startsWith("/api/promotion-analytics/")) {
      if (!isPromotionDashboardAuthorized(req)) return json(res, { ok: false, error: "UNAUTHORIZED", data: null }, 401);
      return (await loadPromotionDashboard())(req, res, url);
    }
    if (url.pathname.startsWith("/api/promotion-registry/")) {
      if (!isPromotionDashboardAuthorized(req)) return json(res, { ok: false, error: "UNAUTHORIZED", data: null }, 401);
      return (await loadPromotionRegistry())(req, res, url);
    }
    if (url.pathname === "/") {
      return serveFile(res, join(outputDir, "samplas-marketing-os.html"));
    }
    if (url.pathname === "/favicon.ico") {
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
      return;
    }
    if (url.pathname.startsWith("/api/meta-creative-upload/")) {
      const expectedToken = String(env.MEANTIME_CREATIVE_UPLOAD_TOKEN || "");
      const suppliedToken = String(req.headers["x-upload-token"] || "");
      if (!expectedToken || suppliedToken !== expectedToken) {
        return json(res, { ok: false, error: "Unauthorized" }, 401);
      }
      if (req.method !== "PUT") return json(res, { ok: false, error: "Method not allowed" }, 405);

      const key = decodeURIComponent(url.pathname.slice("/api/meta-creative-upload/".length));
      const spec = {
        "staff-slideshow.mp4": { field: "staffVideoId", title: "MEANTIME STAFF OUTFITS SLIDESHOW" },
        "community-slideshow.mp4": { field: "communityVideoId", title: "MEANTIME COMMUNITY OUTFITS SLIDESHOW" }
      }[key];
      if (!spec) return json(res, { ok: false, error: "Not found" }, 404);

      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > 20 * 1024 * 1024) return json(res, { ok: false, error: "File too large" }, 413);
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      if (!bytes.length) return json(res, { ok: false, error: "Empty file" }, 400);

      const stateFile = join(workDir, "meantime-creative-video-upload.json");
      let state = {};
      try { state = JSON.parse(await readFile(stateFile, "utf8")); } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }

      if (state[spec.field]) {
        return json(res, { ok: true, reused: true, videoId: state[spec.field] });
      }

      const uploaded = await graphUploadAdVideoBuffer({ bytes, title: spec.title });
      state = {
        ...state,
        [spec.field]: uploaded.id,
        [`${spec.field}Bytes`]: uploaded.size,
        updatedAt: new Date().toISOString()
      };
      await writeFile(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 });
      console.log("[MEANTIME_VIDEO_UPLOAD]", JSON.stringify({ ok: true, key, videoId: uploaded.id, bytes: uploaded.size }));
      return json(res, { ok: true, videoId: uploaded.id });
    }

    if (url.pathname.startsWith("/api/meta-creative-media/")) {
      const key = decodeURIComponent(url.pathname.slice("/api/meta-creative-media/".length));
      const media = {
        "community-01.jpg": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/02a53fd7-74be-403c-8a1c-b017ac634958.jpg",
        "community-02.jpg": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/2b5df70b-09d9-4cde-a447-460501ed8f33.jpg",
        "community-03.jpg": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/0a8f58d2-5f19-412e-b878-90cfcd366c9b.jpg",
        "community-04.jpg": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/b0e3db52-ef72-4dc5-973a-1de8253044b9.jpg",
        "community-05.jpg": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/efb31939-53fb-47cc-acd0-b5b83e62847f.jpg",
        "community-06.jpg": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/acea8443-b4ac-4dce-8063-177410199b31.jpg",
        "community-07.jpg": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/cdbc35f6-4cab-4d53-b51b-f325b1859974.jpg",
        "community-08.jpg": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/35e8df0c-76ec-46c3-8e16-cd315c1d28b0.jpg",
        "community-09.jpg": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/60c8230c-2243-4a76-80f1-71268d255dd2.jpg",
        "community-10.jpg": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/cf1999c7-90c5-4fa2-b2a2-9c3b30822da3.jpg",
        "staff-slideshow.mp4": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/12e313cc-aa36-42ba-b15c-58e2ae16984b.mp4",
        "community-slideshow.mp4": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/6af4a81b-6efb-45d3-96c5-8550cd918aa6.mp4",
        "staff-animated.gif": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/bf582054-ec03-445d-ab43-fa57103f214d.gif",
        "community-animated.gif": "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/7982b3ea-3655-421a-954f-e8f263bd706d.gif"
      }[key];
      if (!media) return json(res, { ok: false, error: "Not found" }, 404);
      const upstream = await fetch(media);
      if (!upstream.ok) return json(res, { ok: false, error: "Media unavailable" }, 502);
      const contentType = upstream.headers.get("content-type") || (key.endsWith(".mp4") ? "video/mp4" : "image/jpeg");
      const bytes = Buffer.from(await upstream.arrayBuffer());
      const range = String(req.headers.range || "");
      if (range && key.endsWith(".mp4")) {
        const match = range.match(/^bytes=(\d*)-(\d*)$/);
        if (match) {
          const start = match[1] ? Number(match[1]) : 0;
          const end = match[2] ? Math.min(Number(match[2]), bytes.length - 1) : bytes.length - 1;
          if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < bytes.length) {
            res.writeHead(206, {
              "Content-Type": contentType,
              "Content-Length": String(end - start + 1),
              "Content-Range": `bytes ${start}-${end}/${bytes.length}`,
              "Accept-Ranges": "bytes",
              "Cache-Control": "public, max-age=3600"
            });
            if (req.method === "HEAD") return res.end();
            res.end(bytes.subarray(start, end + 1));
            return;
          }
        }
        res.writeHead(416, { "Content-Range": `bytes */${bytes.length}` });
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": String(bytes.length),
        "Accept-Ranges": key.endsWith(".mp4") ? "bytes" : "none",
        "Cache-Control": "public, max-age=3600"
      });
      if (req.method === "HEAD") return res.end();
      res.end(bytes);
      return;
    }

    if (url.pathname === "/api/status") {
      const integrations = integrationStatus();
      const cafe24Token = await cafe24TokenDiagnostics();
      const metaConnection = await metaConnectionStatus();
      return json(res, {
        instagram: integrations.instagram.ok,
        metaAds: integrations.metaAds.ok,
        cafe24: integrations.cafe24.ok,
        metaConnection,
        instagramSync: {
          lastAttemptAt: instagramSyncScheduler.lastAttemptAt,
          lastSuccessAt: instagramSyncScheduler.lastSuccessAt,
          lastError: instagramSyncScheduler.lastError,
          intervalMs: instagramSyncScheduler.intervalMs
        },
        seedingTaggedUploadSync: {
          enabled: false,
          mode: "manual_post_url_only",
          reason: "meta_permission_not_reviewed"
        },
        ecountInventorySync: await ecountAutoSyncStatus(),
        // Additive only — never exposes the Dropbox path's credential (app secret /
        // refresh token) or the resolved access token, only whether Dropbox is
        // configured and the last run's outcome.
        naverWeeklyReport: {
          destination: resolveWeeklyReportDestination(env).mode,
          dropboxConfigured: isDropboxConfigured(env),
          lastAttemptAt: naverWeeklyReportScheduler.lastAttemptAt,
          lastUploadAt: naverWeeklyReportScheduler.lastSuccessAt,
          lastUploadedReport: naverWeeklyReportScheduler.lastUploadedReport,
          lastError: naverWeeklyReportScheduler.lastError
        },
        metaWeeklyReport: {
          destination: resolvePlatformDropboxDestination(env, { dirEnvKey: "DROPBOX_META_WEEKLY_REPORT_DIR", defaultDir: "/SAMPLAS WORK/병구 작업/메타 광고/리포트" }).mode,
          lastAttemptAt: metaWeeklyReportScheduler.lastAttemptAt,
          lastUploadAt: metaWeeklyReportScheduler.lastSuccessAt,
          lastUploadedReport: metaWeeklyReportScheduler.lastUploadedReport,
          lastError: metaWeeklyReportScheduler.lastError,
          nextRetryAt: metaWeeklyReportScheduler.nextRetryAt
        },
        instagramWeeklyReport: {
          destination: resolvePlatformDropboxDestination(env, { dirEnvKey: "DROPBOX_INSTAGRAM_WEEKLY_REPORT_DIR", defaultDir: "/SAMPLAS WORK/병구 작업/인스타그램 리포트" }).mode,
          lastAttemptAt: instagramWeeklyReportScheduler.lastAttemptAt,
          lastUploadAt: instagramWeeklyReportScheduler.lastSuccessAt,
          lastUploadedReport: instagramWeeklyReportScheduler.lastUploadedReport,
          lastError: instagramWeeklyReportScheduler.lastError
        },
        veilFoundPublisher: await getVeilFoundStatus({ env, workDir }).catch((error) => ({
          configured: false,
          error: safeErrorMessage(error),
          schedule: "Friday 20:00 KST"
        })),
        environment: integrations,
        pageId: env.FACEBOOK_PAGE_ID || null,
        instagramBusinessAccountId: env.INSTAGRAM_BUSINESS_ACCOUNT_ID || null,
        metaAdAccountId: cleanAdAccountId() || null,
        cafe24MallId: env.CAFE24_MALL_ID || null,
        cafe24Mode: env.CAFE24_PROXY_BASE_URL ? "proxy" : "local_oauth",
        cafe24ProxyBaseUrl: env.CAFE24_PROXY_BASE_URL || null,
        cafe24Token,
        username: env.SAMPLAS_INSTAGRAM_USERNAME || "samplaskr",
        graphVersion
      });
    }
    if (url.pathname === "/api/veil-found/publisher/status") {
      try {
        return json(res, await getVeilFoundStatus({ env, workDir }));
      } catch (error) {
        return json(res, { ok: false, error: safeErrorMessage(error) }, 500);
      }
    }
    if (url.pathname === "/api/veil-found/publisher/run") {
      if (req.method !== "POST") return json(res, { error: "Method Not Allowed" }, 405);
      if (!isAuthorizedInternalRequest(req) && !isLocalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      try {
        return json(res, await runVeilFoundPublisher({ env, workDir, force: true }));
      } catch (error) {
        await logApiError("veil_found_publisher_manual", error, {});
        return json(res, { ok: false, error: safeErrorMessage(error) }, 500);
      }
    }
    if (url.pathname === "/api/instagram/monthly") {
      const month = url.searchParams.get("month") || currentMonth();
      const refresh = url.searchParams.get("refresh") === "1";
      const data = await buildInstagramMonthlyDataWithCache(month, { refresh });
      return json(res, data);
    }
    if (url.pathname === "/api/instagram/range") {
      const since = url.searchParams.get("since");
      const until = url.searchParams.get("until");
      try {
        const data = await buildInstagramRangeData(since, until);
        return json(res, data);
      } catch (error) {
        return json(res, { error: safeErrorMessage(error) }, error.status === 400 ? 400 : 500);
      }
    }
    if (url.pathname === "/api/instagram/stories") {
      const refresh = url.searchParams.get("refresh") === "1";
      const data = await buildInstagramStoriesDataWithCache({ refresh });
      return json(res, data);
    }
    if (url.pathname === "/api/meta-ads/summary") {
      const data = await buildMetaAdsSummaryWithCache(
        url.searchParams.get("since") || `${currentMonth()}-01`,
        url.searchParams.get("until") || todayKey(),
        { refresh: url.searchParams.get("refresh") === "1", level: url.searchParams.get("level") || "campaign" }
      );
      return json(res, data);
    }
    if (url.pathname === "/api/meta-ads/cafe24-attribution") {
      if (req.method !== "GET") return json(res, { ok: false, error: "method_not_allowed" }, 405);
      const since = url.searchParams.get("since"), until = url.searchParams.get("until");
      if (!isReportDate(since) || !isReportDate(until) || until < since || until > todayKey() || Date.parse(until) - Date.parse(since) > 30 * 86400000) {
        return json(res, { ok: false, error: "invalid_report_period" }, 400);
      }
      try {
        return json(res, await loadMetaCafe24Attribution(since, until));
      } catch (error) {
        await logApiError("meta_cafe24_attribution", error, { since, until });
        return json(res, { ok: false, error: "meta_cafe24_attribution_unavailable" }, 502);
      }
    }
    if (url.pathname === "/api/meta-ads/products") {
      const data = await buildMetaAdsProductsWithCache(
        url.searchParams.get("since") || `${currentMonth()}-01`,
        url.searchParams.get("until") || todayKey(),
        { level: url.searchParams.get("level") || "ad" }
      );
      return json(res, data);
    }
    if (url.pathname === "/api/meta-ads/landing-diagnostics") {
      if (req.method !== "GET") return json(res, { ok: false, error: "Method not allowed; GET only." }, 405);
      try {
        return json(res, await fetchLandingDiagnostics(cleanAdAccountId(), graphGet));
      } catch (error) {
        return json(res, { ok: false, source: "meta_marketing_api", error: safeErrorMessage(error) }, 502);
      }
    }
    if (url.pathname === "/api/diagnostics/meta-catalog-integrity" || url.pathname === "/api/diagnostics/meta-catalog-integrity/run" || url.pathname === "/api/diagnostics/meta-ad-utm-preflight") {
      // META CATALOG INTEGRITY. Reads only (Meta GET, Cafe24 GET, storefront GET); never deletes catalog items or edits ads.
      // Same gate as permissions-check: loopback, operator session, or configured internal Basic.
      if (!(isLocalRequest(req) || hasOperatorSession(req) || (Boolean(env.CAFE24_PROXY_BASIC_AUTH) && isAuthorizedInternalRequest(req)))) return json(res, { ok: false, error: "forbidden" }, 403);
      try {
        if (url.pathname === "/api/diagnostics/meta-catalog-integrity/run") {
          // Starts a background run (202) or reports the one in progress (409). A browser session must be same-origin.
          if (req.method !== "POST") return json(res, { ok: false, error: "Method not allowed; POST only." }, 405);
          if (!isAuthorizedOperatorAction(req)) return json(res, { ok: false, error: "forbidden" }, 403);
          const run = await startMetaCatalogIntegrityRun({ landingChecks: url.searchParams.get("landing_checks"), standardSample: url.searchParams.get("standard_sample") });
          return json(res, { ok: run.started, runId: run.runId, ...(run.started ? {} : { error: "An integrity run is already in progress." }) }, run.started ? 202 : 409);
        }
        if (req.method !== "GET") return json(res, { ok: false, error: "Method not allowed; GET only." }, 405);
        if (url.pathname === "/api/diagnostics/meta-ad-utm-preflight") return json(res, await runMetaAdUtmPreflight({ adIds: url.searchParams.get("ad_ids"), days: url.searchParams.get("days") }));
        return json(res, await catalogIntegrityStatus());
      } catch (error) {
        return json(res, { ok: false, error: safeErrorMessage(error) }, 502);
      }
    }
    if (url.pathname === "/api/meta-ads/full-report") {
      const data = await buildMetaAdsFullReportWithCache(
        url.searchParams.get("since") || `${currentMonth()}-01`,
        url.searchParams.get("until") || todayKey(),
        { refresh: url.searchParams.get("refresh") === "1" }
      );
      return json(res, data);
    }
    if (url.pathname === "/api/reports/meta-weekly/cafe24-source") return metaWeeklyCafe24Source(req, res, url);
    if (url.pathname === "/api/reports/official/recover") {
      if (req.method !== "POST") return json(res, { ok: false, error: "Method not allowed; POST only." }, 405);
      if (!isAuthorizedInternalRequest(req)) return json(res, { ok: false, error: "Unauthorized" }, 401);
      let body;
      try {
        body = await readJsonBody(req);
        if (!reportPlatforms.includes(body?.platform)) throw new Error("invalid_platform");
        officialReportPeriod(body);
      } catch {
        return json(res, { ok: false, error: "invalid_platform_or_closed_period" }, 400);
      }
      try {
        const result = await runOfficialReport(body);
        return json(res, result, result.ok ? 200 : 502);
      } catch (error) {
        await logApiError("official_report_recovery", error, { platform: body.platform, since: body.since, until: body.until });
        return json(res, { ok: false, error: "official_report_recovery_failed" }, 502);
      }
    }
    if (url.pathname === "/api/reports/weekly/run") {
      return handleWeeklyReportPreview(req, res, {
        authorized: isAuthorizedInternalRequest, readBody: readJsonBody, json,
        run: body => runWeeklyReportPreview(body, {
          env,
          hasPersistentMetaConnection: async () => Boolean((await readMetaTokenRecord())?.accessToken),
          fetchers: {
            naver: fetchNaverAdsPerformanceForWeeklyReport,
            naverAttribution: query => readNaverAttributionReport({ ...query, refresh: true }),
            instagram: buildInstagramRangeDataForWeeklyReport,
            meta: buildMetaAdsSummaryForWeeklyReport,
            metaAccount: fetchMetaAccountTotalsForWeeklyReport,
            metaAttribution: fetchMetaAttributionForWeeklyReport,
            refundOrders: fetchCafe24OrdersForRefundTracking,
            customerTypes: fetchMetaOrderCustomerTypes,
            metaTracking: fetchMetaAdTrackingForWeeklyReport,
            itemPayments: fetchCafe24ItemPaymentsForWeeklyReport,
            metaProducts: fetchMetaProductsForWeeklyReport,
            actualOrders: fetchCafe24ActualOrdersForWeeklyReport,
            actualAnalytics: fetchCafe24AnalyticsForWeeklyReport
          }
        })
      });
    }
    if (url.pathname === "/api/meta-ads/score-weights") {
      if (req.method === "POST") {
        if (!isAuthorizedInternalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
        const payload = await readJsonBody(req);
        const saved = await writeScoreWeights(payload.weights || payload || {});
        return json(res, { weights: saved, saved: true });
      }
      const weights = await readScoreWeights();
      return json(res, { weights });
    }
    if (url.pathname === "/api/contents/cardnews-status") {
      const data = await fetchContentsCardnewsStatus();
      return json(res, data);
    }
    if (url.pathname === "/api/cafe24/health") {
      const data = await checkCafe24Health();
      return json(res, data);
    }
    if (url.pathname === "/api/cafe24/orders") {
      const inflowPath = url.searchParams.get("inflow_path") || undefined;
      const data = await fetchCafe24Orders(
        url.searchParams.get("start_date") || `${currentMonth()}-01`,
        url.searchParams.get("end_date") || todayKey(),
        { limit: url.searchParams.get("limit") || undefined, inflowPath }
      );
      return json(res, {
        ...data,
        skuOrderRows: buildCafe24SkuOrderRows(data.orders),
        skuOrderRowsComplete: !(data.orders || []).some((order) => order?.itemFetchError)
      });
    }
    if (url.pathname === "/api/cafe24/products/full-catalog") {
      if (!isAuthorizedInternalRequest(req)) {
        return json(res, { error: "Unauthorized" }, 401);
      }

      try {
        const limit = Math.max(
          1,
          Math.min(100, Number(url.searchParams.get("limit")) || 100)
        );

        const sinceProductNoRaw = url.searchParams.get("since_product_no");
        const sinceProductNo = sinceProductNoRaw === null
          ? null
          : Math.max(0, Number(sinceProductNoRaw) || 0);

        const offset = sinceProductNo === null
          ? Math.max(0, Number(url.searchParams.get("offset")) || 0)
          : 0;

        const products = await fetchCafe24FullProductCatalog({
          limit,
          offset,
          sinceProductNo
        });

        const lastProductNo = products.length
          ? Number(products[products.length - 1]?.product_no)
          : null;

        return json(res, {
          ok: true,
          count: products.length,
          limit,
          offset: sinceProductNo === null ? offset : null,
          sinceProductNo,
          nextSinceProductNo:
            Number.isFinite(lastProductNo) ? lastProductNo : null,
          hasMore: products.length === limit,
          products
        });
      } catch (error) {
        return json(
          res,
          { error: safeErrorMessage(error) },
          error.status && Number(error.status) >= 400
            ? Number(error.status)
            : 500
        );
      }
    }

    const cafe24DiscountPriceMatch = url.pathname.match(/^\/api\/cafe24\/products\/(\d+)\/discountprice$/);
    if (cafe24DiscountPriceMatch) {
      if (!isAuthorizedInternalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      const productNo = cafe24DiscountPriceMatch[1];
      try {
        const discountprice = await fetchCafe24ProductDiscountPrice(productNo);
        return json(res, { discountprice });
      } catch (error) {
        return json(res, { error: safeErrorMessage(error) }, error.status && Number(error.status) >= 400 ? Number(error.status) : 500);
      }
    }
    if (url.pathname.startsWith("/api/cafe24/products/")) {
      if (!isAuthorizedInternalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      const productNo = decodeURIComponent(url.pathname.slice("/api/cafe24/products/".length)).trim();
      if (!/^\d+$/.test(productNo)) return json(res, { error: "Invalid product_no" }, 400);
      try {
        const product = await fetchCafe24ProductDetail(productNo);
        return json(res, { product });
      } catch (error) {
        return json(res, { error: safeErrorMessage(error) }, error.status && Number(error.status) >= 400 ? Number(error.status) : 500);
      }
    }
    // Instagram product tags: per-option sellability of one product for tag decisions. Read-only,
    // internal auth like /api/cafe24/products/*; option quantities are reduced to state + available.
    // A failed read is a 500 (502 from the proxy), never an empty option list. See fetchTagCafe24View.
    if (url.pathname.startsWith("/api/instagram-product-tags/cafe24/")) {
      if (!isAuthorizedInternalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      if (req.method !== "GET") return json(res, { error: "Method not allowed" }, 405);
      const productNo = decodeURIComponent(url.pathname.slice("/api/instagram-product-tags/cafe24/".length)).trim();
      if (!/^\d+$/.test(productNo)) return json(res, { error: "Invalid product_no" }, 400);
      try {
        return json(res, await fetchTagCafe24View(productNo));
      } catch (error) {
        return json(res, { error: safeErrorMessage(error) }, error.status === 502 ? 502 : 500);
      }
    }
    if (url.pathname === "/api/new-arrivals/publications") return apiPublication.handle({
      req, url, readBody: () => readJsonBody(req), reply: (status, body) => json(res, body, status)
    });
    // Read-only publish check of one registered folder for the Mac archive runner (READY -> UPLOADED).
    // Internal auth or the publish-status credential (GET of this path only). Never writes the record.
    if (url.pathname === "/api/instagram-product-tags/publish-status") {
      if (!isAuthorizedInternalRequest(req) && !isPublishStatusRequest(req, url.pathname)) return json(res, { error: "Unauthorized" }, 401);
      if (req.method !== "GET") return json(res, { error: "Method not allowed" }, 405);
      const record = await productTags.get(String(url.searchParams.get("folder") || "")).catch(() => null);
      if (!record) return json(res, { error: "not_registered" }, 404);
      try {
        return json(res, await publishStatus({ record, graph: productTagGraph }));
      } catch {
        return json(res, { error: "graph_unavailable" }, 502);
      }
    }
    // Shopping tag records: list/get, register a scheduled post, run one folder now. Internal auth only.
    if (["/api/instagram-product-tags/posts", "/api/instagram-product-tags/run", "/api/instagram-product-tags/automap", "/api/instagram-product-tags/automap/approve"].includes(url.pathname)) {
      if (!isAuthorizedInternalRequest(req) && !isTagRegistrationRequest(req, url.pathname)) return json(res, { error: "Unauthorized" }, 401);
      try {
        if (url.pathname.startsWith("/api/instagram-product-tags/automap")) {
          if (req.method !== "POST") return json(res, { error: "Method not allowed" }, 405);
          const body = await readJsonBody(req);
          const folderName = String(body?.folderName || "");
          const out = url.pathname.endsWith("/approve")
            ? await productTags.approveAutoMap(folderName, body?.tags, String(body?.approvedBy || ""), String(body?.builtAt || ""), { acceptUnverifiedVariantApproval: body?.acceptUnverifiedVariantApproval === true })
            : await productTags.autoMap(folderName, body?.findings);
          return json(res, out, out.ok ? 200 : out.error === "not_registered" ? 404 : 400);
        }
        if (url.pathname === "/api/instagram-product-tags/run") {
          if (req.method !== "POST") return json(res, { error: "Method not allowed" }, 405);
          const body = await readJsonBody(req);
          const { mode, planIdentity, writeRuns, targets, approvalId } = body ?? {};
          if (mode === "preflight") {
            // A claimed API episode cannot acquire a second Chrome-path attestation; a Picker re-approval supersedes it.
            const blocked = await apiPublication.preflightGate(body);
            if (blocked) return json(res, {error:blocked}, 409);
            const out = await productTags.preflight({ proposal: body?.proposal, manifest: body?.manifest, attest: body?.attest === true, schedule: body?.schedule });
            return json(res, out, !out.ok && !out.items?.length ? 400 : 200);
          }
          if (mode === "retry_excluded") {
            const out = await productTags.retryExcluded(String(body?.folderName || ""));
            return json(res, out, out.ok ? 200 : out.error === "not_registered" ? 404 : out.error === "tag_lock_unavailable" ? 503 : out.error === "tag_lock_busy" ? 409 : out.record ? 500 : 409);
          }
          if (mode !== undefined && mode !== "inspect" && mode !== "approve_recovery" && mode !== "recover_missing") {
            return json(res, { ok: false, error: "invalid_tag_run_mode" }, 400);
          }
          const needsReview = mode === "approve_recovery" || mode === "recover_missing";
          if (needsReview && (
            typeof planIdentity !== "string" || !/^[a-f0-9]{64}$/.test(planIdentity) ||
            !Number.isInteger(writeRuns) || writeRuns < 1 ||
            !Array.isArray(targets) || targets.length < 1 || targets.length > 20 ||
            targets.some((tag) => !Number.isInteger(tag?.order) || tag.order < 1 || tag.order > 20 ||
              typeof tag.productId !== "string" || !tag.productId || tag.productId.length > 128 ||
              ![tag.x, tag.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) ||
            ["issuedAt", "approvedAt", "expiresAt"].some((key) => Object.hasOwn(body, key)) ||
            (mode === "recover_missing" && (typeof approvalId !== "string" || !/^[a-f0-9-]{36}$/.test(approvalId)))
          )) return json(res, { ok: false, error: "recovery_review_required" }, 400);
          const out = await productTags.run(String(body?.folderName || ""), {
            write: mode !== "inspect",
            approve: mode === "approve_recovery",
            recover: mode === "recover_missing",
            review: needsReview ? { planIdentity, writeRuns, targets } : undefined,
            approvalId
          });
          const status = out.ok ? 200 : out.error === "not_registered" ? 404
            : out.error === "tag_lock_unavailable" ? 503
            : ["tag_lock_busy", "recovery_review_changed", "recovery_approval_invalid", "recovery_approval_expired"].includes(out.error) ? 409 : 500;
          return json(res, out, status);
        }
        if (req.method === "GET") {
          const name = url.searchParams.get("folder");
          return json(res, name ? (await productTags.get(name)) ?? { error: "not_registered" } : { posts: await productTags.list() });
        }
        if (req.method !== "POST") return json(res, { error: "Method not allowed" }, 405);
        const made = await productTags.register(await readJsonBody(req));
        return json(res, made, made.ok ? (made.existing ? 200 : 201) : made.problems?.includes("registration_conflict") ? 409 : 400);
      } catch (error) {
        return json(res, { error: safeErrorMessage(error) }, 500);
      }
    }
    if (url.pathname === "/api/cafe24/brands") {
      if (!isAuthorizedInternalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      try {
        const brands = await fetchCafe24BrandList();
        return json(res, { brands });
      } catch (error) {
        return json(res, { error: safeErrorMessage(error) }, error.status && Number(error.status) >= 400 ? Number(error.status) : 500);
      }
    }
    // STEP64-6: /api/cafe24/brands와 완전히 동일한 패턴(인증/에러 처리)으로 추가.
    // 이 인스턴스가 Proxy(local_oauth 모드)로 배포되면 fetchCafe24CategoryList()/
    // fetchCafe24BenefitList()가 자신의 direct-mode 분기를 타면서 이 경로를 실제로 서빙한다.
    if (url.pathname === "/api/cafe24/categories") {
      if (!isAuthorizedInternalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      try {
        const categories = await fetchCafe24CategoryList();
        return json(res, { categories });
      } catch (error) {
        return json(res, { error: safeErrorMessage(error) }, error.status && Number(error.status) >= 400 ? Number(error.status) : 500);
      }
    }
    if (url.pathname === "/api/cafe24/benefits") {
      if (!isAuthorizedInternalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      try {
        const benefits = await fetchCafe24BenefitList();
        return json(res, { benefits });
      } catch (error) {
        return json(res, { error: safeErrorMessage(error) }, error.status && Number(error.status) >= 400 ? Number(error.status) : 500);
      }
    }
    if (url.pathname === "/api/diagnostics/cafe24-product-catalog") {
      if (!isAuthorizedInternalRequest(req) && !isLocalRequest(req)) {
        return json(res, { error: "Unauthorized" }, 401);
      }

      const catalog = await readCafe24ProductCatalogCache();

      if (!catalog) {
        return json(res, {
          ok: false,
          error: "Cafe24 product catalog cache not found"
        }, 404);
      }

      const products = (catalog.products || []).map((product) => ({
        productNo: product.productNo,
        productCode: product.productCode || "",
        productName: product.productName || "",
        brand: product.brand || "",
        createdDate: product.createdDate || null,
        display: product.display || "",
        selling: product.selling || ""
      }));

      return json(res, {
        ok: true,
        source: catalog.source || "cafe24-product-catalog",
        syncedAt: catalog.syncedAt || null,
        productCount: products.length,
        products
      });
    }

    if (url.pathname === "/api/products/dashboard") {
      const since = url.searchParams.get("since") || `${currentMonth()}-01`;
      const until = url.searchParams.get("until") || todayKey();
      const data = await buildProductDashboardWithCache(since, until, {
        refresh: url.searchParams.get("refresh") === "1",
        productLimit: url.searchParams.get("productLimit") ? Number(url.searchParams.get("productLimit")) : undefined,
        orderLimit: url.searchParams.get("orderLimit") ? Number(url.searchParams.get("orderLimit")) : undefined
      });
      return json(res, data);
    }
    if (url.pathname === "/api/pending-brands/review") {
      if (req.method !== "POST") return json(res, { error: "Method not allowed" }, 405);
      if (!isAuthorizedInternalRequest(req) && !isLocalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      const input = await readJsonBody(req);
      if (input?.action === SPLIT_ACTION) {
        // Read-only here. Execution goes only through /api/pending-brands/split/execute with a dry-run token.
        if (input.dryRun === false) {
          return json(res, { ok: false, error: "SPLIT_TOKEN_REQUIRED", message: "Execute through /api/pending-brands/split/execute with a dry-run token" }, 403);
        }
        try {
          const sources = await loadCurrentPendingBrandSources();
          return json(res, await splitCodeIdentity(workDir, input, buildIntelligenceBrandRegistry, { sources, dryRun: true, preview: buildSplitAttributionPreview }));
        } catch (error) {
          return json(res, { ok: false, error: error.code || "SPLIT_FAILED", message: safeErrorMessage(error) }, Number(error.status) >= 400 ? Number(error.status) : 500);
        }
      }
      const sources = input?.action === "REASSIGN_INACTIVE_CODE" ? await loadCurrentPendingBrandSources() : null;
      return json(res, await reviewPendingBrand(workDir, input, buildIntelligenceBrandRegistry, { sources }));
    }
    // One-click identity split: dry-run issues a single-use token when every safety check passes;
    // execute runs backup -> split -> verify -> archive rebuild -> verify and rolls back on any failure.
    // Operator session (same-origin) or internal auth; never reachable from the read-only MCP.
    if (url.pathname === "/api/pending-brands/split/dry-run" || url.pathname === "/api/pending-brands/split/execute") {
      if (req.method !== "POST") return json(res, { error: "Method not allowed" }, 405);
      if (!isAuthorizedOperatorAction(req)) return json(res, { ok: false, error: "Unauthorized" }, 401);
      const input = await readJsonBody(req);
      const id = String(input?.id || "");
      try {
        if (url.pathname.endsWith("/dry-run")) return json(res, await identitySplitRunner.dryRun(id));
        const result = await identitySplitRunner.execute(id, input?.token);
        return json(res, result, result.ok ? 200 : result.httpStatus);
      } catch (error) {
        return json(res, { ok: false, error: error.code || "SPLIT_FAILED", message: safeErrorMessage(error) }, Number(error.status) >= 400 ? Number(error.status) : 500);
      }
    }
    // Identity-split maintenance: byte-exact restore of a split backup, and brand-attribution-only
    // rebuild of a saved archive. Internal auth plus the global CODE_IDENTITY_SPLIT_WRITE kill switch.
    // REKEY_INTERNAL_IDENTITY: dry-run (read-only) plans, previews attribution and reproduces archives for a
    // minted Cafe24-format code Cafe24 has not issued yet, and issues a single-use token when every gate
    // passes; execute consumes it (kill switch, backup, read-back, archive rebuild, byte-exact rollback).
    if (url.pathname === "/api/brands/rekey/dry-run") {
      if (req.method !== "POST") return json(res, { error: "Method not allowed" }, 405);
      if (!isAuthorizedOperatorAction(req)) return json(res, { ok: false, error: "Unauthorized" }, 401);
      const input = await readJsonBody(req);
      try {
        return json(res, await identityRekeyRunner.dryRun(String(input?.code || "")));
      } catch (error) {
        return json(res, { ok: false, error: error.code || "REKEY_FAILED", message: safeErrorMessage(error) }, Number(error.status) >= 400 ? Number(error.status) : 500);
      }
    }
    if (url.pathname === "/api/brands/rekey/execute") {
      if (req.method !== "POST") return json(res, { error: "Method not allowed" }, 405);
      if (!isAuthorizedOperatorAction(req)) return json(res, { ok: false, error: "Unauthorized" }, 401);
      const input = await readJsonBody(req);
      try {
        const result = await identityRekeyRunner.execute(String(input?.code || ""), input?.token);
        return json(res, result, result.ok ? 200 : result.httpStatus);
      } catch (error) {
        return json(res, { ok: false, error: error.code || "REKEY_FAILED", message: safeErrorMessage(error) }, Number(error.status) >= 400 ? Number(error.status) : 500);
      }
    }
    if (url.pathname === "/api/pending-brands/split-restore" || url.pathname === "/api/reports/monthly/brand-attribution-rebuild") {
      if (req.method !== "POST") return json(res, { error: "Method not allowed" }, 405);
      if (!isAuthorizedInternalRequest(req) && !isLocalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      const input = await readJsonBody(req);
      const restoring = url.pathname.endsWith("/split-restore");
      const dryRun = !restoring && input.dryRun !== false;
      if (!dryRun && env.CODE_IDENTITY_SPLIT_WRITE !== "on") return json(res, { ok: false, error: "SPLIT_WRITE_DISABLED", message: "identity-split writes are disabled" }, 403);
      try {
        if (restoring) return json(res, await restoreIdentitySplitBackup(workDir, input.backupId));
        return json(res, await rebuildArchiveBrandAttribution(input.month, input.backupId, { dryRun }));
      } catch (error) {
        return json(res, { ok: false, error: error.code || "FAILED", message: safeErrorMessage(error) }, Number(error.status) >= 400 ? Number(error.status) : 500);
      }
    }
    if (url.pathname === "/api/pending-brands") {
      if (req.method !== "GET") return json(res, { error: "Method Not Allowed" }, 405);
      return json(res, { ok: true, ...(await readPendingBrands(workDir, { reviewEligibility: true })) });
    }
    if (url.pathname === "/api/pending-brands/refresh") {
      if (req.method !== "POST") return json(res, { error: "Method Not Allowed" }, 405);
      if (!isAuthorizedInternalRequest(req) && !isLocalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      const payload = await readJsonBody(req);
      const refreshMonth = payload.month || currentMonth();
      if (!isValidMonthKey(refreshMonth)) return json(res, { error: "Invalid month" }, 400);
      // autoApprove is NEW-only (enforced in refreshPendingBrands); reassignment goes through /review.
      const data = await refreshPendingBrands(workDir, () => loadCurrentPendingBrandSources(payload.recentReview ?? null, refreshMonth),
        { dryRun: url.searchParams.get("dryRun") === "1", autoApprove: payload.autoApprove === true || (payload.autoApprove === "reviewed-aliases" && "reviewed-aliases"), buildCompatibility: buildIntelligenceBrandRegistry });
      return json(res, { ok: true, ...data });
    }
    if (url.pathname === "/api/ecount/product-sync") {
      return localEcountProductSync(req, res, { isLocal: isLocalRequest(req) });
    }
    if (url.pathname === "/api/ecount/inventory/sync") {
      if (req.method === "GET") return json(res, { ok: true, ...(await ecountAutoSyncStatus()) });
      if (req.method !== "POST") return json(res, { error: "Method Not Allowed" }, 405);
      if (!isAuthorizedInternalRequest(req) && !isLocalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      return json(res, await ecountAutoSync.run({ force: true }));
    }
    if (url.pathname === "/api/brands/new") {
      if (req.method !== "GET") return json(res, { error: "Method Not Allowed" }, 405);
      return json(res, { ok: true, ...(await buildNewBrandsResponse(new Date(), { coverage: url.searchParams.get("coverage") !== "0" })) });
    }
    if (url.pathname === "/api/cafe24/brand-products") {
      // Read-only: one brand's Cafe24 products (display/selling/sold_out, created_date/updated_date) for NEW BRANDS
      // coverage and NEW ARRIVALS. include=variants&product_nos= adds raw option stock for the listed products.
      if (req.method !== "GET") return json(res, { error: "Method Not Allowed" }, 405);
      if (!isAuthorizedInternalRequest(req) && !isLocalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      const brandCode = String(url.searchParams.get("brand_code") || "");
      if (!/^[A-Z0-9_]{4,40}$/.test(brandCode)) return json(res, { ok: false, error: "brand_code required" }, 400);
      const variantRequest = parseVariantRequest(url.searchParams);
      if (!variantRequest.ok) return json(res, { ok: false, error: variantRequest.error }, 400);
      try {
        return json(res, { ok: true, brandCode, products: await fetchCafe24BrandProducts(brandCode, { variantsFor: variantRequest.productNos }) });
      } catch (error) {
        return json(res, { ok: false, error: safeErrorMessage(error) }, 502);
      }
    }
    if (url.pathname === "/api/brand-master") {
      if (req.method === "POST") {
        if (!isAuthorizedInternalRequest(req) && !isLocalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
        const payload = await readJsonBody(req);
        const data = await saveBrandMasterUpdates(payload.brands || []);
        return json(res, data);
      }
      const data = await readBrandMasterWithSeed();
      const sourcing = await readBrandSourcingMaster();
      data.brands = data.brands.map((brand) => ({
        ...brand,
        sourcing_type: sourcing.get(brand.brand_code) || null
      }));
      return json(res, data);
    }
    if (url.pathname === "/api/diagnostics/brand-sales") {
      const since = url.searchParams.get("since") || "2026-07-01";
      const until = url.searchParams.get("until") || "2026-07-31";
      const data = await buildBrandSalesDiagnostics(since, until);
      return json(res, data);
    }
    if (url.pathname.startsWith("/api/ai-audit/") && !isAiAuditAuthorized(req, env)) {
      return json(res, { error: "Unauthorized" }, 401);
    }
    if (url.pathname === '/api/ai-audit/veil-found/mcp') return serveVeilRpc(req,res,veilControl);
    if (url.pathname === POPUP_MCP_PATH) return servePopupMcp(req, res, { env });
    if (url.pathname === SEEDING_MCP_PATH) {
      return serveSeedingMcp(req, res, createSeedingRestClient({
        baseUrl: `http://127.0.0.1:${port}`, token: env.AI_AUDIT_SECRET
      }));
    }
    if (url.pathname === "/api/ai-audit/health") {
      if (req.method !== "GET") return json(res, { error: "Method Not Allowed" }, 405);
      const data = await buildAiAuditHealth({
        probe: async () => {
          const today = todayKey();
          const probeUrl = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/orders`);
          probeUrl.searchParams.set("start_date", today);
          probeUrl.searchParams.set("end_date", today);
          probeUrl.searchParams.set("limit", "1");
          const controller = new AbortController();
          let timer;
          try {
            const timeout = new Promise((_, reject) => {
              timer = setTimeout(() => {
                controller.abort();
                reject(Object.assign(new Error("Cafe24 health probe timeout"), { name: "TimeoutError" }));
              }, 5000);
            });
            const body = await Promise.race([cafe24FetchJson(probeUrl, { signal: controller.signal }), timeout]);
            if (body.error) throw body.error;
          } finally {
            clearTimeout(timer);
          }
        }
      });
      return json(res, data);
    }
    if (url.pathname === "/api/ai-audit/clients") {
      if (req.method !== "GET") return json(res, { error: "Method Not Allowed" }, 405);
      const since = url.searchParams.get("since") || `${currentMonth()}-01`;
      const until = url.searchParams.get("until") || todayKey();
      const cafe24 = await fetchCafe24Orders(since, until, { limit: 500 });
      const overview = await buildClientsOverview({
        since,
        until,
        cafe24Orders: cafe24.orders
      });
      return json(res, buildAiAuditClientsOverview(overview));
    }
    if (url.pathname === "/api/ai-audit/inventory") {
      if (req.method !== "GET") return json(res, { error: "Method Not Allowed" }, 405);
      const inventoryUrl = new URL(`http://127.0.0.1:${port}/api/inventory/overview`);
      for (const key of ["brand", "status", "limit"]) {
        const value = url.searchParams.get(key);
        if (value !== null) inventoryUrl.searchParams.set(key, value);
      }
      const response = await fetch(inventoryUrl);
      const overview = await response.json();
      if (!response.ok) return json(res, { error: "Inventory overview unavailable" }, 502);
      return json(res, buildAiAuditInventoryOverview(overview));
    }
    if (url.pathname === "/api/ai-audit/commerce") {
      if (req.method !== "GET") return json(res, { error: "Method Not Allowed" }, 405);
      let range;
      try {
        range = validateAiAuditRange(url.searchParams.get("since"), url.searchParams.get("until"));
      } catch (error) {
        return json(res, { error: error.message }, 400);
      }
      const diagnostics = await buildBrandSalesDiagnostics(range.since, range.until);
      return json(res, buildAiAuditCommerceOverview(diagnostics, url.searchParams.get("brand")));
    }
    if (url.pathname === "/api/ai-audit/revenue-reconciliation") {
      if (req.method !== "GET") return json(res, { error: "Method Not Allowed" }, 405);
      let range;
      try {
        range = validateAiAuditRange(url.searchParams.get("since"), url.searchParams.get("until"));
      } catch (error) {
        return json(res, { error: error.message }, 400);
      }
      const [ordersResult, diagnostics] = await Promise.all([
        fetchCafe24Orders(range.since, range.until, { limit: 500 }),
        buildBrandSalesDiagnostics(range.since, range.until)
      ]);
      return json(res, buildAiAuditRevenueReconciliation({
        ...range,
        orders: ordersResult.orders || [],
        diagnostics,
        allocateOrder: allocateCanonicalPaidSalesForOrder,
        orderAmount: cafe24OrderAmount,
        grossOrderAmount: cafe24GrossOrderAmount,
        pointsUsedAmount: cafe24PointsUsedAmount,
        isCanceledOrRefunded: isCafe24CanceledOrRefunded
      }));
    }
    const aiAuditOrderMatch = url.pathname.match(/^\/api\/ai-audit\/orders\/([^/]+)$/);
    if (aiAuditOrderMatch) {
      if (req.method !== "GET") return json(res, { error: "Method Not Allowed" }, 405);
      const orderId = decodeURIComponent(aiAuditOrderMatch[1]).trim();
      if (!orderId || orderId.length > 100) return json(res, { error: "Invalid order ID" }, 400);
      const orderUrl = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/orders/${encodeURIComponent(orderId)}`);
      const body = await cafe24FetchJson(orderUrl);
      if (body.error) {
        const status = Number(body.error.status) === 404 ? 404 : 502;
        return json(res, { error: status === 404 ? "Order Not Found" : "Cafe24 request failed" }, status);
      }
      const order = body.order || body.orders?.[0];
      if (!order) return json(res, { error: "Order Not Found" }, 404);
      const items = cafe24OrderItems(order).length ? cafe24OrderItems(order) : await cafe24GetOrderItems(orderId);
      return json(res, buildAiAuditOrder({
        order,
        items,
        allocateOrder: allocateCanonicalPaidSalesForOrder,
        orderAmount: cafe24OrderAmount,
        grossOrderAmount: cafe24GrossOrderAmount,
        pointsUsedAmount: cafe24PointsUsedAmount,
        shippingFee: cafe24ShippingFee,
        isCanceledItem: isCafe24CanceledItem
      }));
    }
    if (["/api/ai-audit/seeding/pool", "/api/ai-audit/seeding/pool/candidates", "/api/ai-audit/seeding/pool/migrate", "/api/ai-audit/seeding/pool/media"].includes(url.pathname)) {
      // SAMPLAS-wide Creator pool. Same internal-token guard and Dropbox rev CAS as project writes.
      res.setHeader("Cache-Control", "no-store");
      let payload;
      if (["PUT", "POST"].includes(req.method)) { try { payload = await readJsonBody(req); } catch { return json(res, { ok: false, error: "malformed_json" }, 400); } }
      if (url.pathname.endsWith("/media")) payload = { id: url.searchParams.get("id") };
      try {
        const result = await handlePool(req.method, url.pathname, payload, { env, discover: async handle => { const record = await readMetaTokenRecord().catch(() => null); return discoverAccount(handle, { token: record?.accessToken || env.META_ACCESS_TOKEN, igId: record?.instagramBusinessAccountId || env.INSTAGRAM_BUSINESS_ACCOUNT_ID, graphVersion: env.GRAPH_VERSION || "v25.0" }); } });
        if (result.etag) res.setHeader("ETag", result.etag);
        return json(res, result.body, result.status);
      } catch (error) {
        return json(res, { ok: false, error: [400, 404, 405, 409, 503].includes(error.status) ? error.message : "creator_pool_request_failed_read_before_retry" }, error.status || 502);
      }
    }
    if (url.pathname === "/api/ai-audit/seeding/candidates") {
      res.setHeader("Cache-Control", "no-store");
      if(req.method!=="POST")return json(res,{ok:false,error:"Method Not Allowed"},405);
      let payload;try{payload=await readJsonBody(req);}catch{return json(res,{ok:false,error:"malformed_json"},400);}
      try{
        const record=await readMetaTokenRecord().catch(()=>null);
        const result=await registerCandidates(payload,{token:record?.accessToken||env.META_ACCESS_TOKEN,igId:record?.instagramBusinessAccountId||env.INSTAGRAM_BUSINESS_ACCOUNT_ID,graphVersion:env.GRAPH_VERSION||"v25.0",load:async name=>(await handleSeeding("GET","/api/ai-audit/seeding/project",name,undefined,{env})).body,mutate:(name,version,fn)=>mutateSeedingCandidates(name,version,fn,{env})});
        res.setHeader("ETag",`"seeding-${result.project.version}"`);return json(res,result,201);
      }catch(error){return json(res,{ok:false,error:[400,404,409].includes(error.status)?error.message:"CANDIDATE_REGISTRATION_FAILED_READ_BEFORE_RETRY"},error.status||502);}
    }
    if (["/api/ai-audit/seeding/candidates/research", "/api/ai-audit/seeding/candidates/media"].includes(url.pathname)) {
      res.setHeader("Cache-Control", "no-store");
      const media = url.pathname.endsWith("/media");
      if (req.method !== (media ? "GET" : "POST")) return json(res, {ok:false,error:"Method Not Allowed"},405);
      try {
        const name=url.searchParams.get("name"), detail=await handleSeeding("GET","/api/ai-audit/seeding/project",name,undefined,{env});
        const record=await readMetaTokenRecord(), options={env,token:record?.accessToken||env.META_ACCESS_TOKEN,igId:record?.instagramBusinessAccountId||env.INSTAGRAM_BUSINESS_ACCOUNT_ID,graphVersion:env.GRAPH_VERSION||"v25.0"};
        if(media){const candidate=detail.body.project.aiCandidates?.items?.find(c=>c.id===url.searchParams.get("id"));if(!candidate)return json(res,{ok:false,error:"candidate_not_found"},404);return json(res,{ok:true,media:await discoverAccount(candidate.instagramId,options)});}
        const result=await runCandidateResearch(name,{...options,load:async name=>(await handleSeeding("GET","/api/ai-audit/seeding/project",name,undefined,{env})).body,mutate:(name,version,fn)=>mutateSeedingCandidates(name,version,fn,{env})});
        return json(res,result);
      }catch(error){return json(res,{ok:false,error:[400,404,409,503].includes(error.status)?error.message:"CANDIDATE_RESEARCH_FAILED"},error.status||502);}
    }
    if (["/api/ai-audit/seeding/projects", "/api/ai-audit/seeding/project"].includes(url.pathname)) {
      res.setHeader("Cache-Control", "no-store");
      let payload;
      if (["PUT", "POST"].includes(req.method)) {
        try { payload = await readJsonBody(req); }
        catch { return json(res, { ok: false, error: "malformed_json" }, 400); }
      }
      try {
        const result = await handleSeeding(req.method, url.pathname, url.searchParams.get("name"), payload, { env, observeCreator:async handle=>{const record=await readMetaTokenRecord().catch(()=>null);const v=env.GRAPH_VERSION||'v25.0';const account=await discoverAccount(handle,{token:record?.accessToken||env.META_ACCESS_TOKEN,igId:record?.instagramBusinessAccountId||env.INSTAGRAM_BUSINESS_ACCOUNT_ID,graphVersion:v});return {...account,graphVersion:v};} });
        if (result.etag) res.setHeader("ETag", result.etag);
        return json(res, result.body, result.status);
      } catch (error) {
        return json(res, { ok: false, error: [400, 409, 503].includes(error.status) ? error.message : error.status === 404 ? "project_not_found" : "seeding_request_failed" }, error.status || 502);
      }
    }
    if (url.pathname === "/api/ai-audit/popup/projects") {
      // READ ONLY (Phase 2-1). Reads PROJECTS/<project>/popup.json via Dropbox —
      // never mutates, never creates a popup.json, never touches
      // samplas_dashboard.py's local file path. See scripts/popup-dropbox-store.mjs.
      if (req.method !== "GET") return json(res, { error: "Method Not Allowed" }, 405);
      try {
        const projects = await getPopupProjectSummaries({ env });
        return json(res, { ok: true, projects });
      } catch (error) {
        return json(res, { ok: false, error: safeErrorMessage(error) }, 502);
      }
    }
    if (url.pathname === "/api/ai-audit/popup/project" && req.method === "GET") {
      const name = url.searchParams.get("name");
      if (!name || !name.trim()) return json(res, { ok: false, error: "name is required" }, 400);
      try {
        const result = await getPopupProjectByName(name, { env });
        if (!result.ok && result.reason === "project_not_found") {
          return json(res, { ok: false, error: "project_not_found" }, 404);
        }
        if (!result.ok && result.reason === "no_data") {
          return json(res, { ok: false, error: "no_data" }, 404);
        }
        return json(res, { ok: true, project: result.project });
      } catch (error) {
        return json(res, { ok: false, error: safeErrorMessage(error) }, 502);
      }
    }
    if (url.pathname === "/api/ai-audit/popup/project" && req.method === "PUT") {
      // WRITE (Phase 2-2). Sole authoritative writer for popup.json — storage-
      // level compare-and-swap against Dropbox's own file rev, see
      // scripts/popup-dropbox-store.mjs. Never creates a PROJECTS folder.
      let payload;
      try {
        payload = await readJsonBody(req);
      } catch {
        return json(res, { ok: false, error: "malformed_json" }, 400);
      }
      let project, expectedVersion;
      try {
        ({ project, expectedVersion } = validatePopupProjectPayload(payload));
      } catch (error) {
        return json(res, { ok: false, error: error.message }, 400);
      }
      const queryName = url.searchParams.get("name");
      if (queryName && queryName.normalize("NFC") !== project.name.normalize("NFC")) {
        return json(res, { ok: false, error: "name query does not match project.name" }, 400);
      }
      try {
        const result = await saveProjectWithExpectedVersion(project.name, project, expectedVersion, { env });
        if (!result.ok && result.reason === "project_not_found") {
          return json(res, { ok: false, error: "project_not_found" }, 404);
        }
        if (!result.ok && result.reason === "version_conflict") {
          return json(res, { ok: false, error: "version_conflict", currentVersion: result.currentVersion }, 409);
        }
        return json(res, { ok: true, project: result.project });
      } catch (error) {
        return json(res, { ok: false, error: safeErrorMessage(error) }, 502);
      }
    }
    if (url.pathname === "/api/ai-audit/popup/project") {
      return json(res, { error: "Method Not Allowed" }, 405);
    }
    if (url.pathname === "/api/marketing-intelligence/naver-attribution") {
      if (req.method !== "GET") return json(res, { ok: false, error: "Method Not Allowed" }, 405);
      if (!(isLocalRequest(req) || isAuthorizedInternalRequest(req) || hasOperatorSession(req) || isAuthorizedOperatorRequest(req))) {
        return json(res, { ok: false, error: "Operator session required" }, 401);
      }
      const query = naverReportQuery(url.searchParams, todayKey());
      if (!query) return json(res, { ok: false, error: "Invalid KST date, brand, or report format" }, 400);
      try {
        const report = await readNaverAttributionReport(query);
        if (url.searchParams.get("format") === "xlsx") {
          const { buildNaverAttributionWorkbook } = await import("./scripts/naver-attribution-workbook.mjs");
          const workbook = await buildNaverAttributionWorkbook(report);
          res.writeHead(200, {
            "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="naver-attribution-${query.since}-${query.until}.xlsx"`,
            "Cache-Control": "no-store"
          });
          return res.end(workbook);
        }
        if (url.searchParams.get("detail") !== "1") {
          const { orders, ...summary } = report;
          return json(res, summary);
        }
        return json(res, report);
      } catch {
        return json(res, { ok: false, error: "Naver attribution report unavailable" }, 502);
      }
    }
    if (url.pathname === "/api/marketing-intelligence/traffic") {
      if (req.method !== "GET") return json(res, { ok: false, error: "Method Not Allowed" }, 405);
      if (!(isLocalRequest(req) || isAuthorizedInternalRequest(req) || hasOperatorSession(req) || isAuthorizedOperatorRequest(req))) return json(res, { ok: false, error: "Operator session required" }, 401);
      const since = url.searchParams.get("since"), until = url.searchParams.get("until");
      const datePattern = /^\d{4}-\d{2}-\d{2}$/;
      const startTime = Date.parse(since + "T00:00:00Z"), endTime = Date.parse(until + "T00:00:00Z");
      if (!datePattern.test(since || "") || !datePattern.test(until || "") ||
          !Number.isFinite(startTime) || !Number.isFinite(endTime) ||
          endTime < startTime || endTime - startTime > 31 * 86400000)
        return json(res, { ok: false, error: "Valid 1 to 32-day date interval required" }, 400);
      try {
        return json(res, await readMarketingVisitAnalytics(since, until));
      } catch (error) {
        return json(res, { ok: false, error: "Cafe24 Analytics visitor query failed", detail: Number(error.status) || 502 }, 502);
      }
    }
    if (url.pathname.startsWith("/api/crm/")) {
      // CRM analytics: read-only aggregates over existing caches; never calls Cafe24 or writes files.
      if (req.method !== "GET") return json(res, { error: "GET만 지원합니다." }, 405);
      try {
        const crm = await import("./scripts/crm-analytics.mjs");
        const isMonth = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ""));
        const month = url.searchParams.get("month");
        const ds = () => crm.cachedCrmDataset({ workDir, snapshotDirs: [join(workDir, "tracking-test")] });
        if (url.pathname === "/api/crm/order-trace") {
          // Order/product evidence is more granular than the public CRM totals.
          // Never disclose order IDs, real member IDs, customer names or addresses.
          if (!(isLocalRequest(req) || isAuthorizedInternalRequest(req) || hasOperatorSession(req) || isAuthorizedOperatorRequest(req))) return json(res, { ok: false, error: "Operator session required" }, 401);
          const segment = url.searchParams.get("segment") || "ALL";
          const from = url.searchParams.get("from") || month;
          const to = url.searchParams.get("to") || month;
          const monthNum = m => Number(m.slice(0,4))*12 + Number(m.slice(5));
          const validRange = isMonth(from) && isMonth(to) && monthNum(from) <= monthNum(to) && monthNum(to) - monthNum(from) < 12;
          const page = Number(url.searchParams.get("page") || "1");
          const limit = Number(url.searchParams.get("limit") || "25");
          const firstOnly = url.searchParams.get("firstOnly") === "true";
          const channel = url.searchParams.get("channel") || null, medium = url.searchParams.get("medium") || null;
          if (!validRange || !["ALL", "MEMBER", "NEW", "REPEAT", "GUEST", "UNVERIFIED", "PERSONAL", "UNKNOWN"].includes(segment) ||
              !Number.isInteger(page) || page < 1 || page > 10000 ||
              !Number.isInteger(limit) || limit < 1 || limit > 50 ||
              (channel && channel.length > 120) || (medium && medium.length > 120))
            return json(res, { ok: false, error: "Invalid order trace filters" }, 400);
          const result = crm.crmOrderTrace(await ds(), month, segment, { page, limit, firstOnly, channel, medium, from, to });
          return json(res, { ok: true, data: result, meta: { completeness: "PARTIAL", source: "cafe24_cached_order_evidence", note: "Products are item names/quantities, not reconciled product-level paid amounts; no customer PII" } });
        }
        if (url.pathname === "/api/crm/cohort") {
          const from = url.searchParams.get("from"), to = url.searchParams.get("to");
          const windows = (url.searchParams.get("windows") || crm.CRM_WINDOWS.join(",")).split(",").map(Number);
          if (!isMonth(from) || !isMonth(to) || from > to) return json(res, { error: "from/to must be YYYY-MM and from <= to" }, 400);
          if (!windows.length || windows.some((w) => !Number.isInteger(w) || w < 1 || w > 730)) return json(res, { error: "windows must be integers 1..730" }, 400);
          return json(res, crm.crmCohort(await ds(), from, to, windows));
        }
        const handlers = { "/api/crm/monthly": crm.crmMonthly, "/api/crm/acquisition": crm.crmAcquisition, "/api/crm/data-quality": crm.crmDataQuality };
        const handler = handlers[url.pathname];
        if (!handler) return json(res, { error: "Not found" }, 404);
        if (!isMonth(month)) return json(res, { error: "month must be YYYY-MM" }, 400);
        return json(res, handler(await ds(), month));
      } catch (error) {
        return json(res, { error: safeErrorMessage(error) }, 500);
      }
    }
    if (url.pathname === "/api/sales/total") {
      if (req.method !== "GET") return json(res, { error: "GET만 지원합니다." }, 405);
      const since = url.searchParams.get("since");
      const until = url.searchParams.get("until");
      if (!since || !until) return json(res, { error: "since and until are required" }, 400);
      // STORE-BATCH-B Part 8/9: store 쿼리가 없으면(기존 기본값) 이전과 완전히 동일한
      // ALL 결과를 낸다 — 하위 호환.
      const storeCode = url.searchParams.get("store") || undefined;
      try {
        const data = await buildCanonicalTotalSales({ since, until, storeCode });
        return json(res, data);
      } catch (error) {
        const message = safeErrorMessage(error);
        const status = error.status === 400 || message.includes("YYYY-MM-DD") || message.includes("since must be before") ? 400 : 500;
        return json(res, { error: message }, status);
      }
    }
    if (url.pathname === "/api/reports/monthly") {
      const month = url.searchParams.get("month") || currentMonth();
      if (!isValidMonthKey(month)) return json(res, { error: "Invalid month" }, 400);
      if (month > currentMonth()) return json(res, { error: "Future month is not available" }, 400);
      await ensurePreviousMonthlyArchiveSaved();
      if (month === currentMonth()) {
        const archive = await buildMonthlyArchive(month);
        const archiveReference = await readMonthlyArchiveReference(month);
        return json(res, { ...archive, archiveStatus: "live", archiveReference });
      }
      const cached = await readMonthlyArchive(month);
      const staleEmptyCache = cached
        && Number(cached?.sales?.totalSales?.amount || 0) === 0
        && Number(cached?.sales?.onlineSales?.paidAmount || 0) === 0
        && Number(cached?.sales?.offlineSales?.offlineSalesAmount || 0) === 0
        && cached?.sales?.coverage?.missingMonths?.includes(month);
      if (cached && !staleEmptyCache) {
        const enriched = await enrichMonthlyArchiveBrandSales(cached, month);
        if (enriched !== cached) {
          // 재병합이 실제로 일어났을 때만(참조가 바뀜) 다시 저장한다 — 이미 최신이면
          // 매 요청마다 불필요하게 쓰지 않는다.
          try {
            await writeMonthlyArchive(month, { ...enriched, archiveStatus: "saved" });
          } catch (error) {
            await logApiError("monthly_archive_freshness_repair_save", error, { month });
          }
        }
        // Display only: the stored archive above is never rewritten with these values.
        return json(res, { ...enriched, sales: await historicalMonthlySalesView(month, enriched.sales), archiveStatus: "saved" });
      }
      const archive = await buildMonthlyArchive(month);
      return json(res, { ...archive, archiveStatus: "draft" });
    }
    if (url.pathname === "/api/reports/monthly-comparison-cutoff") {
      // STEP67 cross-brand-partial-period P1: base가 진행 중인 현재 월이면 comparison도
      // 같은 경과일로 clamp해서 반환한다(docs/reports/NEXT-CROSS-BRAND-PARTIAL-PERIOD-plan.md).
      // 이 endpoint는 아직 어떤 화면에도 배선되지 않는다(P2에서 진행) — 이번 STEP은 서버
      // 계약만 구현하고 자체 테스트/직접 호출로만 검증한다.
      if (req.method !== "GET") return json(res, { error: "GET만 지원합니다." }, 405);
      const baseMonth = url.searchParams.get("base");
      const comparisonMonth = url.searchParams.get("compare");
      if (!isValidMonthKey(baseMonth) || !isValidMonthKey(comparisonMonth)) {
        return json(res, { error: "base and compare must be YYYY-MM" }, 400);
      }
      try {
        const payload = await buildCrossBrandComparisonPeriodPayload({
          baseMonth,
          comparisonMonth,
          referenceDate: todayKey()
        });
        return json(res, payload);
      } catch (error) {
        return json(res, { error: safeErrorMessage(error) }, 500);
      }
    }
    if (url.pathname === "/api/reports/monthly/archive") {
      if (req.method !== "POST") return json(res, { error: "POST만 지원합니다." }, 405);
      if (!isAuthorizedInternalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      const payload = await readJsonBody(req);
      const month = payload.month;
      if (!month || !isValidMonthKey(month)) return json(res, { error: "Invalid month" }, 400);
      if (month >= currentMonth()) return json(res, { error: "Only past months can be archived" }, 400);
      const archive = await buildMonthlyArchive(month);
      const saved = await writeMonthlyArchive(month, { ...archive, archiveStatus: "saved" });
      return json(res, saved);
    }
    if (url.pathname === "/api/ecount-sales/monthly") {
      if (req.method !== "GET") return json(res, { error: "GET만 지원합니다." }, 405);
      const month = url.searchParams.get("month");
      if (!month) return json(res, { error: "Month is required" }, 400);
      // STORE-BATCH-B: store 쿼리가 없으면(기존 동작 그대로) 매장별 스냅샷을 합친 ALL
      // 뷰를 반환한다 — 새 계산 없이 readEcountOfflineSalesSnapshot()이 이미 병합해 준다.
      const storeCode = url.searchParams.get("store") || undefined;
      try {
        const snapshot = await readEcountOfflineSalesSnapshot(month, { workDir, storeCode });
        if (!snapshot) return json(res, { error: "ECOUNT offline sales snapshot not found", month, storeCode: storeCode || null }, 404);
        if (url.searchParams.get("includeStoreBrands") === "1" && !storeCode) {
          const identityContext = await loadResolverContext({ workDir });
          snapshot.storeBrandSales = buildStoreOfflineBrandSales(snapshot, {
            since: `${month}-01`,
            until: monthEndKey(month),
            identityContext
          });
        }
        return json(res, snapshot);
      } catch (error) {
        const message = safeErrorMessage(error);
        const status = message.includes("Expected YYYY-MM") ? 400 : 500;
        return json(res, { error: message }, status);
      }
    }
    const brandCustomerCompositionMatch = url.pathname.match(/^\/api\/brand-intelligence\/([^/]+)\/customer-composition$/);
    if (brandCustomerCompositionMatch) {
      if (req.method !== "GET") return json(res, { error: "GET만 지원합니다." }, 405);
      const brandCode = decodeURIComponent(brandCustomerCompositionMatch[1]);
      const month = url.searchParams.get("month") || currentMonth();
      if (!isValidMonthKey(month)) return json(res, { error: "Invalid month" }, 400);
      // STORE-BATCH-D: store 쿼리가 없거나 ALL이면 기존 동작과 완전히 동일하다.
      const compositionStoreParam = url.searchParams.get("store");
      const compositionStoreCode = compositionStoreParam && compositionStoreParam !== "ALL" ? compositionStoreParam : null;
      try {
        const monthStart = `${month}-01`;
        const monthEnd = monthEndKey(month);
        const commerceSource = await buildBrandSalesDiagnostics(monthStart, monthEnd);
        const composition = await buildBrandCustomerComposition(brandCode, month, commerceSource, compositionStoreCode);
        return json(res, { ok: true, brandCode, month, ...composition });
      } catch (error) {
        return json(res, { ok: false, error: safeErrorMessage(error) }, 500);
      }
    }
    if (url.pathname === "/api/ecount-sales/import") {
      if (req.method !== "POST") return json(res, { error: "POST만 지원합니다." }, 405);
      if (!isAuthorizedEcountImport(req)) return json(res, { error: "Production 업로드 권한을 확인할 수 없습니다." }, 401);
      try {
        const data = await importEcountOfflineSalesUpload(req);
        return json(res, data);
      } catch (error) {
        const message = safeErrorMessage(error);
        return json(res, { error: message, ...(error.code ? { code: error.code } : {}) }, error.status || 400);
      }
    }
    if (url.pathname === "/api/operator/session") {
      if (req.method !== "POST") return json(res, { error: "POST만 지원합니다." }, 405);
      if (!isAuthorizedOperatorRequest(req)) return json(res, { error: "Production 업로드 권한을 확인할 수 없습니다." }, 401);
      const token = randomUUID();
      operatorSessions.add(token);
      res.setHeader("Set-Cookie", `samplas_operator=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${isLocalRequest(req) ? "" : "; Secure"}`);
      return json(res, { ok: true });
    }
    if (url.pathname === "/api/diagnostics/product-join-report") {
      // 상품 Join 진단용 읽기 전용 API. 토큰/시크릿은 포함하지 않는다.
      // (2026-07-10 상품 Join 구조 개선)
      const data = await buildProductJoinReport(
        url.searchParams.get("since") || `${currentMonth()}-01`,
        url.searchParams.get("until") || todayKey()
      );
      return json(res, data);
    }
    if (url.pathname === "/api/cafe24/csv/import") {
      if (req.method !== "POST") return json(res, { error: "POST만 지원합니다." }, 405);
      if (!isAuthorizedInternalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      const payload = await readJsonBody(req);
      const data = await importCafe24Csv(payload.csvText || "", payload.csvFile || "cafe24-upload.csv");
      return json(res, data);
    }
    if (url.pathname === "/api/work-data/upload") {
      if (req.method !== "POST") return json(res, { error: "POST만 지원합니다." }, 405);
      if (!isAuthorizedInternalRequest(req)) return json(res, { error: "Unauthorized" }, 401);
      const payload = await readJsonBody(req);
      return json(res, await uploadWorkDataFiles(payload));
    }
    if (url.pathname === "/api/cafe24/refresh-token") {
      const data = await refreshCafe24TokenSingleFlight();
      return json(res, data);
    }
    if (url.pathname === "/api/cafe24/oauth/start") {
      return redirect(res, buildCafe24AuthorizeUrl());
    }
    if (url.pathname === "/api/cafe24-meta-sync/oauth/start") {
      try {
        return redirect(res, buildCafe24MetaSyncAuthorizeUrl());
      } catch (error) {
        return json(res, { ok: false, error: safeErrorMessage(error) }, 400);
      }
    }
    if (url.pathname === "/api/cafe24-meta-sync/diagnostics") {
      const token = await readCafe24MetaSyncTokenRecord();
      return json(res, {
        ok: true,
        mallId: env.CAFE24_MALL_ID || null,
        clientId: env.CAFE24_META_SYNC_CLIENT_ID || null,
        redirectUri: cafe24MetaSyncRedirectUri(),
        configuredScopes: cafe24MetaSyncScopes(),
        token: safeCafe24MetaSyncTokenRecord(token)
      });
    }
    if (url.pathname === "/api/diagnostics/cafe24-oauth-config") {
      // redirect_uri 불일치("invalid_request: redirect_uri is invalid") 진단용 읽기 전용 API.
      // client_secret/access_token/refresh_token은 절대 포함하지 않는다.
      // 진단은 인증 state를 발급하지 않는 읽기 전용 미리보기다.
      try {
        const required = ["CAFE24_MALL_ID", "CAFE24_CLIENT_ID"];
        const missing = required.filter((key) => !env[key]);
        if (missing.length) {
          throw new Error(`Cafe24 OAuth 시작에 필요한 값이 없습니다: ${missing.join(", ")}`);
        }
        const redirectUri = cafe24RedirectUri();
        const previewUrl = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/oauth/authorize`);
        previewUrl.searchParams.set("response_type", "code");
        previewUrl.searchParams.set("client_id", env.CAFE24_CLIENT_ID);
        previewUrl.searchParams.set("state", "(실제 요청마다 새로 생성됨 - 미리보기용 자리표시자)");
        previewUrl.searchParams.set("redirect_uri", redirectUri);
        if (env.CAFE24_SCOPES) previewUrl.searchParams.set("scope", env.CAFE24_SCOPES);
        return json(res, {
          ok: true,
          mallId: env.CAFE24_MALL_ID || null,
          clientId: env.CAFE24_CLIENT_ID || null,
          redirectUriSource: env.CAFE24_REDIRECT_URI ? "env.CAFE24_REDIRECT_URI" : "fallback (host:port from server)",
          redirectUriDecoded: redirectUri,
          redirectUriEncoded: encodeURIComponent(redirectUri),
          scopesConfigured: env.CAFE24_SCOPES || null,
          authorizeUrlPreview: previewUrl.toString(),
          note: "authorizeUrlPreview의 redirect_uri가 Cafe24 Developers Center에 등록된 값과 글자 하나까지 동일해야 합니다. state 값은 실제 재인증 클릭 시 매번 새로 생성되므로 여기서는 자리표시자입니다."
        });
      } catch (error) {
        return json(res, { ok: false, error: safeErrorMessage(error) }, 400);
      }
    }

    if (url.pathname === "/api/diagnostics/cafe24-analytics-orderdetails") {
      if (!isAuthorizedInternalRequest(req) && !isLocalRequest(req)) {
        return json(res, { error: "Unauthorized" }, 401);
      }
      try {
        const startDate = url.searchParams.get("start_date") || todayKey();
        const endDate = url.searchParams.get("end_date") || startDate;
        const orderId = url.searchParams.get("order_id") || undefined;

        const data = await fetchCafe24AnalyticsOrderDetailsForDiagnostics({
          startDate,
          endDate,
          orderId
        });

        return json(res, data);
      } catch (error) {
        return json(res, {
          ok: false,
          status: error.status || 500,
          error: safeErrorMessage(error),
          body: error.body || null
        }, error.status || 500);
      }
    }

    if (url.pathname === "/api/diagnostics/cafe24-token-store") {
      const token = await cafe24TokenDiagnostics();
      return json(res, {
        ok: true,
        mallId: env.CAFE24_MALL_ID || null,
        clientId: env.CAFE24_CLIENT_ID || null,
        redirectUri: cafe24RedirectUri(),
        token
      });
    }
    if (url.pathname === "/api/cafe24-meta-sync/oauth/callback") {
      try {
        await handleCafe24MetaSyncOAuthCallback(url);
        return redirect(res, "/?cafe24_meta_sync_oauth=success");
      } catch (error) {
        await logApiError("cafe24_meta_sync_oauth_callback", error, {});
        return redirect(res, `/?cafe24_meta_sync_oauth=error&reason=${encodeURIComponent(safeErrorMessage(error))}`);
      }
    }
    if (url.pathname === "/api/cafe24/oauth/callback") {
      // Both Cafe24 OAuth clients share the one registered callback URI.
      // Meta Sync states are kept in their own one-time map and write only to
      // cafe24-meta-sync-token.json; reporting OAuth keeps the legacy token store.
      const callbackState = url.searchParams.get("state");
      if (callbackState && cafe24MetaSyncOAuthStates.has(callbackState)) {
        try {
          await handleCafe24MetaSyncOAuthCallback(url);
          return redirect(res, "/?cafe24_meta_sync_oauth=success");
        } catch (error) {
          await logApiError("cafe24_meta_sync_oauth_callback", error, {});
          return redirect(res, `/?cafe24_meta_sync_oauth=error&reason=${encodeURIComponent(safeErrorMessage(error))}`);
        }
      }
      // 재인증 성공/실패 어느 쪽이든 토큰/시크릿 값을 화면에 절대 노출하지 않는다.
      // 성공/실패 모두 "/"로 리다이렉트해서 대시보드 SPA가 쿼리스트링만 보고
      // 토스트 + Settings 오류 배너로 안내하도록 한다. (2026-07-08 Cafe24 재인증 흐름 개선)
      try {
        await handleCafe24OAuthCallback(url);
        return redirect(res, "/?cafe24_oauth=success");
      } catch (error) {
        await logApiError("cafe24_oauth_callback", error, {});
        return redirect(res, `/?cafe24_oauth=error&reason=${encodeURIComponent(safeErrorMessage(error))}`);
      }
    }
    if (url.pathname === "/api/meta/oauth/start") {
      try {
        return redirect(res, buildMetaAuthorizeUrl());
      } catch (error) {
        return json(res, { ok: false, error: safeErrorMessage(error) }, 400);
      }
    }
    if (url.pathname === "/api/meta/oauth/callback") {
      // Cafe24 재인증 흐름과 동일한 원칙: 성공/실패 모두 토큰/시크릿 원문을 화면에 노출하지
      // 않는다. Master Data(#master-data) 화면으로 돌아가 쿼리스트링만 보고 토스트로
      // 안내한다 — Cafe24와 달리 실패 사유(reason)는 아예 쿼리에 담지 않는다(요구사항:
      // "raw Meta error/token/secret은 UI에 표시하지 말 것" — 일반 실패 메시지만).
      try {
        await handleMetaOAuthCallback(url);
        return redirect(res, "/?meta_oauth=success#master-data");
      } catch (error) {
        await logApiError("meta_oauth_callback", error, {});
        return redirect(res, "/?meta_oauth=error#master-data");
      }
    }
    if (url.pathname === "/api/meta/graph-read") {
      // Graph GET with this server's token for a local server in META_GRAPH_PROXY mode. Internal Basic only,
      // GET only, rule-listed reads of SAMPLAS assets; credentials are never accepted nor returned.
      if (req.method !== "GET" || !env.CAFE24_PROXY_BASIC_AUTH || !isAuthorizedInternalRequest(req)) return json(res, { ok: false, error: "forbidden" }, 403);
      if (metaGraphProxyMode()) return json(res, { ok: false, error: "this server is itself in META_GRAPH_PROXY mode" }, 409);
      const path = url.searchParams.get("path") || "";
      const params = Object.fromEntries([...url.searchParams].filter(([key]) => key !== "path"));
      try {
        const { rule, refusal } = await metaGraphReadMatch(path, params);
        if (refusal) return json(res, { ok: false, error: refusal }, 403);
        if (rule.catalogAvailability && !configuredMetaCatalogId()) return json(res, { availableToInstagram: null });
        return json(res, projectGraphResponse(rule, params, await graphGet(path, params)));
      } catch (error) {
        return json(res, { error: { message: safeErrorMessage(error), code: error.code ?? null, error_subcode: error.body?.error?.error_subcode ?? null, type: error.type ?? null } }, error.status >= 400 && error.status < 600 ? error.status : 502);
      }
    }
    if (url.pathname === "/api/meta/new-collection/source-proof") {
      if (req.method !== "GET" || !env.CAFE24_PROXY_BASIC_AUTH || !isAuthorizedInternalRequest(req)) return json(res, { ok: false, error: "forbidden" }, 403);
      res.setHeader("Cache-Control", "no-store");
      try {
        const proof = url.searchParams.get("proof");
        if (proof !== null) {
          const { hashes, brandHashes } = JSON.parse(proof);
          await assertNewCollectionSourcesUnchanged(workDir, hashes, brandHashes);
          return json(res, { ok: true });
        }
        const [ecount, brand] = await Promise.all([readNewCollectionEcountSource(workDir), readNewCollectionBrands(workDir)]);
        return json(res, { ...ecount, ...brand });
      } catch { return json(res, { ok: false, error: "SOURCE_PROOF_UNAVAILABLE" }, 409); }
    }
    if (url.pathname === "/api/meta/new-collection/status") {
      if (req.method !== "GET" || !env.CAFE24_PROXY_BASIC_AUTH || !isAuthorizedInternalRequest(req)) return json(res, { ok: false, error: "forbidden" }, 403);
      res.setHeader("Cache-Control", "no-store");
      try { return json(res, await newCollectionServer.status()); }
      catch { return json(res, { ok: false, error: "status unavailable" }, 503); }
    }
    if (url.pathname === "/api/meta/new-collection/filter") {
      // The only Meta write this route can make: the filter of NEW COLLECTION set 648461198260362, bound to a reviewed
      // approval SHA (scripts/new-collection-meta-write.mjs). Internal Basic only, off unless NEW_COLLECTION_META_WRITES=on.
      if (req.method !== "POST" || !env.CAFE24_PROXY_BASIC_AUTH || !isAuthorizedInternalRequest(req)) return json(res, { ok: false, error: "forbidden" }, 403);
      if (env.NEW_COLLECTION_META_WRITES !== "on") return json(res, { ok: false, error: "NEW_COLLECTION_META_WRITES is off" }, 409);
      if (metaGraphProxyMode()) return json(res, { ok: false, error: "this server is itself in META_GRAPH_PROXY mode" }, 409);
      let body;
      try { body = await readJsonBody(req); } catch { return json(res, { ok: false, error: "invalid JSON" }, 400); }
      const { applyNewCollectionFilter } = await import("./scripts/new-collection-meta-write.mjs");
      const result = await applyNewCollectionFilter(body, newCollectionWriteDeps());
      return json(res, result, result.httpStatus);
    }
    if (url.pathname === "/api/meta/permissions-check") {
      // Read-only: granted scopes, Page link, IG account, tag eligibility, catalog, publishing quota. Never posts.
      // Its own gate, even when API_READ_AUTH=off: a real loopback request, an operator session, or the configured
      // internal Basic credential (isAuthorizedInternalRequest alone trusts a loopback HOST when Basic is unset).
      if (!(isLocalRequest(req) || hasOperatorSession(req) || (Boolean(env.CAFE24_PROXY_BASIC_AUTH) && isAuthorizedInternalRequest(req)))) return json(res, { ok: false, error: "forbidden" }, 403);
      if (req.method !== "GET") return json(res, { ok: false, error: "Method not allowed; GET only." }, 405);
      return json(res, await metaPermissionsCheck());
    }
    if (url.pathname === "/api/diagnostics/meta-token-store") {
      // client_secret/access_token 원문은 절대 포함하지 않는다(safeMetaTokenRecord 참고).
      return json(res, {
        ok: true,
        appId: env.META_APP_ID || null,
        redirectUri: metaRedirectUri(),
        connection: await metaConnectionStatus(),
        token: await metaTokenDiagnostics()
      });
    }
    if (url.pathname === "/api/diagnostics/cafe24-orders-debug") {
      if (req.method !== "GET") return json(res, { ok: false, error: "Method not allowed; GET only." }, 405);
      try {
        return json(res, await readCafe24OrdersDebug(url.searchParams.get("limit")));
      } catch {
        // Keep this diagnostic read-only even when the log cannot be read.
        return json(res, { ok: false, error: "Cafe24 Orders debug log could not be read." }, 500);
      }
    }
    if (url.pathname === "/api/diagnostics/logs") {
      const data = await readApiErrorLog(Number(url.searchParams.get("limit") || 50));
      return json(res, data);
    }
    if (url.pathname === "/api/diagnostics/cafe24-product-access") {
      const data = await diagnoseCafe24ProductAccess();
      return json(res, data);
    }
    if (url.pathname === "/api/diagnostics/cafe24-product-check") {
      const data = await diagnoseCafe24ProductAccess();
      return json(res, data);
    }
    if (url.pathname === "/api/diagnostics/cafe24-promotion-source") {
      const data = await diagnoseCafe24PromotionSourceAccess();
      return json(res, data);
    }
    if (url.pathname.startsWith("/api/promotion/") && url.pathname.endsWith("/summary")) {
      const prefix = "/api/promotion/";
      const suffix = "/summary";
      const categoryNo = decodeURIComponent(url.pathname.slice(prefix.length, url.pathname.length - suffix.length)).trim();
      if (!/^\d+$/.test(categoryNo)) return json(res, { ok: false, error: "Invalid categoryNo" }, 400);
      const since = url.searchParams.get("since") || `${currentMonth()}-01`;
      const until = url.searchParams.get("until") || todayKey();
      const periodError = promotionPeriodError(since, until, todayKey());
      if (periodError) return json(res, { ok: false, error: periodError }, 400);
      // STEP 02-B: ?promotionId= reads a registered promotion by its membership history, never the current category.
      const promotionId = url.searchParams.get("promotionId");
      if (promotionId !== null && !/^[a-z0-9][a-z0-9-]{2,63}$/.test(promotionId)) return json(res, { ok: false, error: "Invalid promotionId" }, 400);
      try {
        const data = promotionId ? await buildRegisteredPromotionSummary(promotionId, categoryNo, since, until) : await buildPromotionSummary(categoryNo, since, until);
        return json(res, { ok: true, ...data });
      } catch (error) {
        return json(res, { ok: false, error: safeErrorMessage(error) }, error.status && Number(error.status) >= 400 ? Number(error.status) : 500);
      }
    }
    if (url.pathname === "/api/intelligence/clients") {
      const since = url.searchParams.get("since") || `${currentMonth()}-01`;
      let until = url.searchParams.get("until") || todayKey();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !/^\d{4}-\d{2}-\d{2}$/.test(until)) {
        return json(res, { ok: false, error: "Bad Request", message: "since and until must be YYYY-MM-DD" }, 400);
      }
      if (since > until) {
        return json(res, { ok: false, error: "Bad Request", message: "since must be before or equal to until" }, 400);
      }
      // STORE-BATCH-D: 이 로컬 핸들러가 intelligence-service.mjs의 handleClientsOverviewRoute
      // 보다 먼저 매칭돼(아래 634행 범용 프록시보다도 먼저) 실제로 이 코드가 실행된다 —
      // store 쿼리를 여기서도 반드시 읽어 넘겨야 한다.
      const storeParam = url.searchParams.get("store");
      const storeCode = storeParam && storeParam !== "ALL" ? storeParam : null;
      // view=summary: same canonical aggregates without per-client records (MCP read tools).
      const summaryView = url.searchParams.get("view") === "summary";
      try {
        // coverage=current-month (the UI's "this month" preset): end at the date online and offline are
        // both known, exactly like Monthly. Explicit ranges keep the partial-coverage policy (nulls).
        const requestedUntil = until;
        const asOf = url.searchParams.get("coverage") === "current-month" && since === `${currentMonth()}-01` ? await currentMonthAsOf(currentMonth()) : null;
        if (asOf && asOf.asOfDate < until) until = asOf.asOfDate;
        const cafe24 = await fetchCafe24Orders(since, until, { limit: 500 });
        const overview = await buildClientsOverview({ since, until, cafe24Orders: cafe24.orders, storeCode, details: !summaryView });
        const coverage = await buildClientsSourceCoverage(since, until, storeCode, !cafe24.error);
        let summary = coverage.offline.available ? overview.summary : {
          ...overview.summary,
          totalPurchaseCount: null,
          totalSalesAmount: null,
          avgOrderValue: null,
          offlineSalesAmount: null,
          orderCount: null,
          offlineOrderCount: null,
          quantity: null,
          offlineQuantity: null
        };
        let accounting = null;
        let historicalAsOf = null;
        const month = since.slice(0, 7);
        if (!storeCode && since === `${month}-01` && until === monthEndKey(month) && month < currentMonth()) {
          const archive = await readMonthlyArchive(month);
          if (archive?.archiveStatus === "saved") {
            // Online always comes from the live canonical /api/sales/total amounts; a null archive offline
            // (ECOUNT incomplete) also takes the canonical known offline (partial coverage).
            const canonical = await buildCanonicalTotalSales({ since, until }).catch(() => null);
            const snapshot = finiteOrNull(archive?.sales?.offlineSales?.offlineSalesAmount) === null ? await readEcountOfflineSalesSnapshot(month, { workDir }) : null;
            const resolved = resolveHistoricalClientsSales({ summary, detailSummary: overview.summary, archive, canonical, offlineThrough: snapshot?.periodEnd || null, since, until });
            ({ summary, accounting } = resolved);
            if (resolved.asOf) { historicalAsOf = resolved.asOf; }
          }
        }
        const payload = { ok: true, ...overview, summary, coverage, storeCoverage: coverage.offline, ...(accounting ? { accounting } : {}),
          ...(asOf ? { requestedPeriod: { since, until: requestedUntil }, asOf } : {}),
          ...(historicalAsOf ? { requestedPeriod: { since, until }, asOf: historicalAsOf } : {}) };
        return json(res, summaryView ? toClientsSummaryView(payload) : payload);
      } catch (error) {
        return json(res, { ok: false, error: "Internal Server Error", message: safeErrorMessage(error) }, 500);
      }
    }
    if (url.pathname === "/api/intelligence/store") {
      if (req.method !== "GET") return json(res, { ok: false, error: "Method Not Allowed" }, 405);
      const storeCode = String(url.searchParams.get("store") || "").trim();
      const since = url.searchParams.get("since");
      const until = url.searchParams.get("until");
      try {
        return json(res, { ok: true, ...await buildStoreIntelligencePayload({ storeCode, since, until }) });
      } catch (error) {
        const message = safeErrorMessage(error);
        return json(res, { ok: false, error: message }, error.status === 400 ? 400 : 500);
      }
    }
    if (
      url.pathname.startsWith("/api/intelligence/") ||
      url.pathname.startsWith("/api/inventory/intelligence/") ||
      url.pathname === "/api/inventory/overview" ||
      url.pathname === "/api/advertising/overview"
    ) {
      // Human review PATCH는 로컬 요청(isLocalRequest)에 한해 내부 인증을 우회한다.
      // Category Review와 Revenue Priority Review만 허용하며,
      // 다른 모든 intelligence POST/PATCH(Cafe24/Naver 등)는 isAuthorizedInternalRequest를 그대로 요구한다.
      const isLocalHumanReviewPatch =
        req.method === "PATCH" &&
        (
          url.pathname === "/api/intelligence/category-review" ||
          url.pathname === "/api/intelligence/product-registry/revenue-review"
        ) &&
        isLocalRequest(req);
      if (
        (req.method === "POST" || req.method === "PATCH") &&
        !isAuthorizedInternalRequest(req) &&
        !isLocalHumanReviewPatch
      ) {
        return json(res, { error: "Unauthorized" }, 401);
      }
      return handleIntelligenceRequest(req, res);
    }
    if (url.pathname.startsWith("/outputs/")) {
      return serveFile(res, join(root, url.pathname));
    }
    return serveFile(res, join(outputDir, url.pathname.replace(/^\//, "")));
  } catch (error) {
    await logApiError("http_request", error, { path: req.url });
    return json(res, apiErrorPayload(error), error.status && Number(error.status) >= 400 ? Number(error.status) : 500);
  }
}).listen(port, host, () => {
  console.log(`SAMPLAS Marketing OS running at http://${host}:${port}`);
  console.log("[META_CREATIVE_IDENTITY]", JSON.stringify({ pageId: env.FACEBOOK_PAGE_ID || null, instagramBusinessAccountId: env.INSTAGRAM_BUSINESS_ACCOUNT_ID || null }));
  runMeantimeCreativeVideoUploadProbe().catch((error) => {
    console.error("[MEANTIME_VIDEO_UPLOAD]", JSON.stringify({ ok: false, error: safeErrorMessage(error) }));
  });
  // Cafe24 write probes and NEW COLLECTION reads are manual-only; neither runs at boot.
  runMetaCatalogReadProbe().catch((error) => {
    console.error("[META_CATALOG_READ_PROBE]", JSON.stringify({ ok: false, error: safeErrorMessage(error) }));
  });
  // Automatic catalog resends and their interval are disabled independently of env flags.
  // Instagram 자동 동기화 스케줄러 시작: 서버 부팅 시 1회 실행 후 6시간마다 반복.
  // (2026-07-08 Instagram 자동 동기화 기능 추가)
  runInstagramBackgroundSync();
  setInterval(runInstagramBackgroundSync, instagramSyncScheduler.intervalMs);
  runInstagramDailyFollowerSnapshot();
  setInterval(runInstagramDailyFollowerSnapshot, instagramFollowerSnapshotScheduler.intervalMs);
  if (env.SEEDING_CANDIDATES_ENABLED === "true") setInterval(runSeedingCandidateCheck, 60000);
  // Seeding upload verification is manual-only.
  // Tagged-media auto sync remains implemented but intentionally disabled because
  // the current Meta app does not have the required reviewed permission.
  // Naver Search Ads Weekly Report: polls every 15 minutes (see naverWeeklyReportScheduler
  // above); runNaverWeeklyReportCheck() itself is a no-op outside Tuesday 10:00-10:59 KST
  // or once this week's report already ran, so this is safe to call immediately at boot
  // too (covers the case where the server happens to restart during that window).
  runNaverWeeklyReportCheck();
  setInterval(runNaverWeeklyReportCheck, naverWeeklyReportScheduler.intervalMs);
  // ECOUNT product master scheduler (daily 04:00 KST + one catch-up). Off unless
  // ECOUNT_AUTO_SYNC=on: ECOUNT only accepts registered IPs, so the canonical path is the
  // local one-click run (scripts/run-ecount-product-sync-and-publish.mjs).
  if (ecountAutoSyncEnabled) {
    runEcountAutoSyncCheck();
    setInterval(runEcountAutoSyncCheck, 15 * 60 * 1000);
  }
  // Meta Ads / Instagram Weekly Report: same poll pattern, fully independent intervals
  // so neither platform's schedule depends on or can be delayed by the others.
  runMetaWeeklyReportCheck();
  setInterval(runMetaWeeklyReportCheck, metaWeeklyReportScheduler.intervalMs);
  runInstagramWeeklyReportCheck();
  setInterval(runInstagramWeeklyReportCheck, instagramWeeklyReportScheduler.intervalMs);
  runMonthlyReportCheck();
  setInterval(runMonthlyReportCheck, 15 * 60 * 1000);
  // VEIL FOUND: one carousel every Friday at 20:00 KST.
  // Poll every five minutes; durable slot state prevents duplicate publication.
  runVeilFoundScheduledCheck();
  setInterval(runVeilFoundScheduledCheck, veilFoundPublisherScheduler.intervalMs);
  if (env.NEW_ARRIVALS_API_PUBLISH === "on") setInterval(() => {
    apiPublication.check().catch(() => console.error("[NEW_ARRIVALS_API] scheduler failed"));
  }, 15_000);
  // One-time uploads are separately opt-in; existing Friday automation is unchanged.
  if(env.VEIL_FOUND_ONCE_ENABLED === "true") setInterval(()=>veilControl.tick().catch(()=>console.error("[VEIL_FOUND_ONCE] check failed; inspect history")),60000);
  // Shopping tags autorun: off unless INSTAGRAM_PRODUCT_TAG_AUTORUN=on (writes have their own gate).
  if (env.INSTAGRAM_PRODUCT_TAG_AUTORUN === "on") setInterval(() => productTags.tick().catch(() => console.error("[PRODUCT_TAGS] tick failed")), 10 * 60 * 1000);
  // NEW ARRIVALS automatic tags: off unless INSTAGRAM_PRODUCT_TAG_NEW_ARRIVALS_AUTO=on. Pre-schedule-checked records only.
  if (env.INSTAGRAM_PRODUCT_TAG_NEW_ARRIVALS_AUTO === "on") setInterval(() => productTags.newArrivalsTick().then((runs) => {
    for (const r of runs) {
      const tagAlert = newArrivalsAlert && tagAlertFor(r);
      if (tagAlert) Promise.resolve(newArrivalsAlert(tagAlert)).catch(() => console.error(`[PRODUCT_TAGS] alert failed ${r.folderName}`));
      const t = r.record?.tags;
      if (r.record?.publish?.state === "MISMATCH") console.error(`[PRODUCT_TAGS] new-arrivals ${r.folderName} publish MISMATCH ${r.record.publish.reason}`);
      else if (r.step?.startsWith("new_arrivals_")) console.error(`[PRODUCT_TAGS] new-arrivals ${r.folderName} ${r.step}`);
      else if (!r.ok || (r.step === "tags" && t?.state !== "TAG_VERIFIED")) console.error(`[PRODUCT_TAGS] new-arrivals ${r.folderName} ${r.ok ? `${t?.state}/${t?.outcome ?? "-"} ${t?.reason ?? t?.applyReason ?? ""}` : `error ${r.error}`}`);
      else if (r.step === "tags") console.log(`[PRODUCT_TAGS] new-arrivals ${r.folderName} TAG_VERIFIED`);
    }
  }).catch(() => console.error("[PRODUCT_TAGS] new-arrivals tick failed")), 60 * 1000);
  if (newCollectionServerModeValue !== "off") {
    setInterval(() => newCollectionServer.tick().catch(() => console.error("[NEW_COLLECTION] scheduler check failed")), 60000);
  }
  // One-off tracking test: armed only by WORK_DIR/tracking-test/schedule.json, runs as a child process.
  const trackingTestTick = createTrackingTestScheduler({ env });
  setInterval(() => trackingTestTick().catch(() => console.error("[TRACKING_TEST] check failed")), 60000);
  // Weekly work report draft (Sunday 18:00 KST, retries until Monday 12:00): armed only by WORK_DIR/weekly-work-report/config.json.
  const weeklyWorkReportTick = createWeeklyWorkReportScheduler({ workDir, env });
  setInterval(() => weeklyWorkReportTick().catch(() => console.error("[WEEKLY_WORK_REPORT] check failed")), 60000);
  // Weekly performance PDF (Meta, NAVER, Instagram; Sunday 18:00 KST): separate state, armed only by WORK_DIR/weekly-performance-report/config.json.
  const weeklyPerformanceTick = createWeeklyPerformanceScheduler({ workDir, env, fetchers: {
    meta: { fetchByLevel: buildMetaAdsSummaryForWeeklyReport, fetchActualOrders: fetchCafe24ActualOrdersForWeeklyReport, fetchActualAnalytics: fetchCafe24AnalyticsForWeeklyReport },
    naver: fetchNaverAdsPerformanceForWeeklyReport, instagram: buildInstagramRangeDataForWeeklyReport } });
  setInterval(() => weeklyPerformanceTick().catch(() => console.error("[WEEKLY_PERFORMANCE_PDF] check failed")), 60000);
  // Promotion D+n performance snapshots: armed only by the scheduler config.json in the store folder (enabled + campaign
  // allowlist; docs/promotion-snapshot-scheduler.md). The scheduler module is imported on the first tick, after start; while
  // off it loads no other promotion module.
  let promotionSnapshotTick = null;
  setInterval(() => (promotionSnapshotTick ||= import("./scripts/promotion-snapshot-scheduler.mjs").then((m) => m.createPromotionSnapshotScheduler({ workDir,
    load: () => import("./scripts/promotion-dashboard-api.mjs").then((d) => ({ gate: promotionGateOf(d), upstream: d.promotionUpstreamFromEnv({ env, port }) })) })))
    .then((tick) => tick()).catch(() => { promotionSnapshotTick = null; console.error("[PROMOTION_SNAPSHOT_SCHEDULER] check failed"); }), 60000);
  // WELCOME daily collection (11:00 KST, once a day): armed only by welcome-scheduler.json in the analytics store folder
  // {"enabled": true}; same run lock and observation gate as the snapshot scheduler (scripts/welcome-daily-scheduler.mjs).
  // Its 60 s timer starts 30 s after the snapshot scheduler's: an enabled snapshot tick holds the shared run lock across
  // its file reads, so same-second ticks left every WELCOME tick RUN_LOCK_BUSY (STEP 07-I).
  let welcomeDailyTick = null;
  setTimeout(() => setInterval(() => (welcomeDailyTick ||= import("./scripts/welcome-daily-scheduler.mjs").then((m) => m.createWelcomeDailyScheduler({ workDir, env,
    load: () => import("./scripts/promotion-dashboard-api.mjs").then((d) => ({ gate: promotionGateOf(d) })) })))
    .then((tick) => tick()).catch(() => { welcomeDailyTick = null; console.error("[WELCOME_DAILY_SCHEDULER] check failed"); }), 60000), 30000);
  // STEP 03-D-D promotion registry collection: off unless WORK_DIR/promotion-registry/scheduler/config.json is {"enabled": true};
  // never creates the registry store. 45 s offset from the snapshot (0 s) and WELCOME (30 s) ticks.
  let promotionRegistryTick = null;
  setTimeout(() => setInterval(() => (promotionRegistryTick ||= import("./scripts/promotion-registry-scheduler.mjs").then((m) => m.createPromotionRegistryScheduler({ workDir,
    fetchMembership: fetchCafe24PromotionMembership })))
    .then((tick) => tick()).catch(() => { promotionRegistryTick = null; console.error("[PROMOTION_REGISTRY_SCHEDULER] check failed"); }), 60000), 45000);
  // CRM acquisition: Cafe24 Analytics daily 04:00 KST (last 7 days) + monthly on the 3rd 04:30 KST. Off unless CRM_ANALYTICS_COLLECT=on.
  if (env.CRM_ANALYTICS_COLLECT === "on") {
    const crmAnalyticsTick = createCrmAnalyticsCollector({
      workDir, env, fetchAnalytics: fetchCafe24AnalyticsOrderDetails,
      onCollected: () => readNaverAttributionReport({ ...previousNaverReportDefault(), refresh: true }).catch(() => console.error("[NAVER_ATTRIBUTION] refresh unavailable"))
    });
    setInterval(() => crmAnalyticsTick().catch(() => console.error("[CRM_ANALYTICS_COLLECT] check failed")), 60000);
  }
}) : null;

server?.on("error", (error) => {
  if (error?.code === "EADDRINUSE") {
    console.error(`SAMPLAS Marketing OS cannot start: http://${host}:${port} is already in use. 기존 서버가 실행 중인지 확인한 뒤 다시 실행하세요.`);
    process.exitCode = 1;
    return;
  }
  throw error;
});

async function loadEnv() {
  const envPath = join(root, ".env");
  if (!existsSync(envPath)) return { ...process.env };
  const text = await readFile(envPath, "utf8");
  const parsed = { ...process.env };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index === -1) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim().replace(/^["']|["']$/g, "");
    if (process.env[key]) continue;
    parsed[key] = value;
  }
  return parsed;
}

function safeErrorMessage(error) {
  return String(error?.message || "Unknown error")
    .replaceAll(env.VEIL_FOUND_IG_TOKEN || "__NO_VEIL_FOUND_TOKEN__", "[VEIL_FOUND_IG_TOKEN]")
    .replaceAll(env.META_ACCESS_TOKEN || "__NO_META_TOKEN__", "[META_ACCESS_TOKEN]")
    .replaceAll(metaStoredAccessTokenCache || "__NO_META_STORED_TOKEN__", "[META_ACCESS_TOKEN]")
    .replaceAll(env.META_APP_SECRET || "__NO_META_APP_SECRET__", "[META_APP_SECRET]")
    .replaceAll(env.CAFE24_ACCESS_TOKEN || "__NO_CAFE24_ACCESS__", "[CAFE24_ACCESS_TOKEN]")
    .replaceAll(env.CAFE24_REFRESH_TOKEN || "__NO_CAFE24_REFRESH__", "[CAFE24_REFRESH_TOKEN]")
    .replaceAll(env.CAFE24_CLIENT_SECRET || "__NO_CAFE24_SECRET__", "[CAFE24_CLIENT_SECRET]")
    .replaceAll(env.CAFE24_PROXY_BASIC_AUTH || "__NO_PROXY_AUTH__", "[CAFE24_PROXY_BASIC_AUTH]");
}

function apiErrorPayload(error) {
  const category = classifyApiError(error);
  return {
    error: safeErrorMessage(error),
    category,
    status: error?.status || null,
    code: error?.code || error?.body?.error?.code || error?.body?.error_code || null,
    type: error?.type || error?.body?.error?.type || null,
    loggedAt: new Date().toISOString()
  };
}

async function logApiError(source, error, context = {}) {
  const entry = {
    time: new Date().toISOString(),
    source,
    message: safeErrorMessage(error),
    category: classifyApiError(error),
    status: error?.status || null,
    code: error?.code || error?.body?.error?.code || error?.body?.error_code || null,
    type: error?.type || error?.body?.error?.type || null,
    context
  };
  console.error(`[SAMPLAS_API_ERROR] ${JSON.stringify(entry)}`);
  try {
    await mkdir(workDir, { recursive: true });
    const file = join(workDir, "samplas-api-errors.ndjson");
    const existing = existsSync(file) ? await readFile(file, "utf8") : "";
    const lines = existing.split(/\r?\n/).filter(Boolean).slice(-199);
    lines.push(JSON.stringify(entry));
    await writeFile(file, `${lines.join("\n")}\n`);
  } catch (logError) {
    console.error(`[SAMPLAS_API_LOG_WRITE_FAILED] ${safeErrorMessage(logError)}`);
  }
}

function classifyApiError(error) {
  const message = safeErrorMessage(error).toLowerCase();
  const code = String(error?.code || error?.body?.error?.code || error?.body?.error_code || "").toLowerCase();
  if (message.includes("api access blocked") || code === "200") return "permission_blocked";
  if (message.includes("invalid refresh_token") || message.includes("refresh token")) return "expired_refresh_token";
  if (message.includes("invalid_token") || message.includes("access_token")) return "invalid_access_token";
  return "api_error";
}

function redactCafe24OrdersDebug(value) {
  const sensitiveKey = /token|secret|authorization|password|credential|cookie|api[_-]?key|basic[_-]?auth/i;
  const secrets = Object.entries(env).filter(([key, val]) => sensitiveKey.test(key) && typeof val === "string" && val)
    .map(([, val]) => val);
  if (metaStoredAccessTokenCache) secrets.push(metaStoredAccessTokenCache);
  const variants = [...new Set(secrets.flatMap(secret => [secret, encodeURIComponent(secret)]))].sort((a, b) => b.length - a.length);
  function redact(item) {
    if (Array.isArray(item)) return item.map(redact);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, val]) => [key, sensitiveKey.test(key) && typeof val !== "boolean" ? "[REDACTED]" : redact(val)]));
    if (typeof item !== "string") return item;
    let safe = item;
    for (const secret of variants) safe = safe.replaceAll(secret, "[REDACTED]");
    // Strip stale credentials even when they no longer match current env values.
    safe = safe.replace(/https?:\/\/[^\s"<>]+/gi, raw => {
      try {
        const url = new URL(raw);
        if (url.username) url.username = "REDACTED";
        if (url.password) url.password = "REDACTED";
        for (const key of [...url.searchParams.keys()]) if (sensitiveKey.test(key)) url.searchParams.set(key, "[REDACTED]");
        return url.href;
      } catch { return "[REDACTED_URL]"; }
    });
    return safe
      .replace(/\b(?:Bearer|Basic)\s+[^\s,;"<>]+/gi, "[REDACTED_AUTH]")
      .replace(/(["']?[\w-]*(?:token|secret|password|credential|authorization|cookie|api[_-]?key)[\w-]*["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;}]+)/gi, "$1[REDACTED]");
  }
  return redact(value);
}

async function readCafe24OrdersDebug(limit = 50) {
  const parsed = Number(limit);
  const count = limit === null || limit === "" || !Number.isFinite(parsed) ? 50 : Math.min(Math.max(Math.floor(parsed), 1), 200);
  let text;
  try { text = await readFile(join(workDir, "cafe24-orders-debug.ndjson"), "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return { ok: true, source: "cafe24_orders_debug", logs: [] };
    throw error;
  }
  const logs = [];
  for (const line of text.split(/\r?\n/).filter(Boolean).reverse()) {
    try {
      const entry = JSON.parse(line);
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      logs.push(redactCafe24OrdersDebug(entry));
      if (logs.length === count) break;
    } catch { /* Malformed records are never returned as raw text. */ }
  }
  return { ok: true, source: "cafe24_orders_debug", logs: logs.reverse() };
}

async function readApiErrorLog(limit = 50) {
  const file = join(workDir, "samplas-api-errors.ndjson");
  if (!existsSync(file)) return { source: "samplas_api_errors", logs: [] };
  const text = await readFile(file, "utf8");
  const logs = text.split(/\r?\n/)
    .filter(Boolean)
    .slice(-Math.min(Math.max(limit, 1), 200))
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { raw: line };
      }
    });
  return { source: "samplas_api_errors", logs };
}

async function fetchContentsCardnewsStatus() {
  const baseUrl = (env.SAMPLAS_CONTENTS_DASHBOARD_URL || "http://127.0.0.1:8790").replace(/\/+$/, "");
  const endpoint = `${baseUrl}/api/cardnews-status`;
  try {
    const response = await fetch(endpoint, { headers: { Accept: "application/json" } });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { error: `작업보드 응답을 읽지 못했습니다: ${text.slice(0, 120)}` };
    }
    if (!response.ok) {
      return {
        ok: false,
        source: "samplas_dashboard_proxy",
        dashboardUrl: baseUrl,
        error: body.error || `작업보드 API 오류 ${response.status}`,
        status: response.status,
        items: []
      };
    }
    return {
      ...body,
      ok: body.ok !== false,
      source: "samplas_dashboard_proxy",
      dashboardUrl: baseUrl,
      items: Array.isArray(body.items) ? body.items : []
    };
  } catch (error) {
    return {
      ok: false,
      source: "samplas_dashboard_proxy",
      dashboardUrl: baseUrl,
      error: safeErrorMessage(error),
      items: []
    };
  }
}

async function buildMetaAdsSummary(since, until, options = {}) {
  const adAccountId = cleanAdAccountId();
  if (!adAccountId) throw new Error(".env에 META_AD_ACCOUNT_ID가 없습니다.");
  const level = metaAdsLevel(options.level);
  const body = await collectMetaInsightPages(level, after => graphGet(`${adAccountId}/insights`, {
    fields: metaAdsFieldsForLevel(level).join(","),
    level,
    time_range: JSON.stringify({ since, until }),
    limit: 100,
    ...(after ? { after } : {})
  }));
  await logMetaAdsDiagnostic(body.data || [], { since, until, level });
  const campaignIds = [...new Set((body.data || []).map((row) => row.campaign_id).filter(Boolean))];
  const campaignMeta = await fetchCampaignObjectives(campaignIds);
  const rows = (body.data || []).map((row) => {
    const spend = Number(row.spend || 0);
    const purchaseValue = actionValue(row.action_values, "purchase");
    const impressions = Number(row.impressions || 0);
    const clicks = Number(row.clicks || 0);
    const purchases = actionValue(row.actions, "purchase");
    const roas = spend ? purchaseValue / spend : null;
    const meta = campaignMeta[row.campaign_id] || {};
    const objectiveRaw = meta.objective || null;
    const frequency = Number(row.frequency || 0);
    const landingPageViews = actionValue(row.actions, ["landing_page_view"]);
    const postEngagement = actionValue(row.actions, ["post_engagement"]);
    const likes = actionValue(row.actions, ["like", "post_reaction"]);
    const saves = actionValue(row.actions, ["onsite_conversion.post_save", "save"]);
    const shares = actionValue(row.actions, ["post", "onsite_conversion.post_share"]);
    const profileVisits = actionValue(row.actions, ["onsite_conversion.profile_visit", "ig_profile_visit"]);
    const videoViews = actionValue(row.actions, ["video_view"]);
    const videoWatchTime = actionValue(row.video_avg_time_watched_actions, ["video_view"]);
    const videoCompletion = actionValue(row.video_p100_watched_actions, ["video_view"]);
    const thruplayViews = actionValue(row.video_thruplay_watched_actions, ["video_view"]);
    return {
      campaignId: row.campaign_id,
      campaignName: row.campaign_name,
      adsetId: row.adset_id || "",
      adsetName: row.adset_name || "",
      adId: row.ad_id || "",
      adName: row.ad_name || "",
      label: metaAdsLabelForLevel(row, level),
      spend,
      reach: Number(row.reach || 0),
      impressions,
      clicks,
      frequency,
      cpc: clicks ? spend / clicks : 0,
      cpm: impressions ? (spend / impressions) * 1000 : 0,
      ctr: impressions ? clicks / impressions : 0,
      purchases,
      metaPurchases: purchases,
      purchaseValue,
      metaPurchaseValue: purchaseValue,
      roas,
      metaRoas: roas,
      cpa: purchases ? spend / purchases : null,
      objectiveRaw,
      objective: normalizeMetaObjective(objectiveRaw),
      status: metaCampaignStatusLabel(meta.effective_status),
      landingPageViews,
      postEngagement,
      likes,
      saves,
      shares,
      profileVisits,
      videoViews,
      videoWatchTime,
      videoCompletion,
      thruplayViews
    };
  });
  const result = {
    source: "meta_marketing_api",
    syncedAt: new Date().toISOString(),
    since,
    until,
    level,
    coverage: metaInsightsCoverage(body, {since,until,level}),
    rows,
    campaigns: level === "campaign" ? rows : [],
    adsets: level === "adset" ? rows : [],
    ads: level === "ad" ? rows : [],
    topAds: buildMetaAdsTopRows(rows),
    lowAds: buildMetaAdsLowRows(rows),
    totals: summarizeMetaAdsRows(rows)
  };
  await mkdir(workDir, { recursive: true });
  await writeFile(join(workDir, metaAdsCacheFileName(level, since, until)), JSON.stringify(result, null, 2));
  return result;
}

// Performance Score Rule Engine의 기본 가중치입니다. Settings 화면에서 사용자가 수정할 수 있고,
// 수정한 값은 work/meta-ads-score-weights.json에 저장됩니다. 실제 점수 계산(0~100 정규화 로직)은
// 프론트엔드(samplas-marketing-os.js)에 있고, 서버는 가중치 값만 읽고 씁니다.
const DEFAULT_SCORE_WEIGHTS = {
  sales: { roas: 50, purchase: 30, cpa: 20 },
  traffic: { ctr: 35, landingPageView: 35, cpc: 30 },
  video: { thruplay: 50, completionRate: 50 },
  engagement: { engagementRate: 70, ctr: 30 },
  awareness: { reach: 35, frequency: 35, cpm: 30 }
};

function scoreWeightsFilePath() {
  return join(workDir, "meta-ads-score-weights.json");
}

function mergeScoreWeights(defaults, saved = {}) {
  const merged = {};
  for (const [objective, factors] of Object.entries(defaults)) {
    const savedFactors = saved[objective] || {};
    // factor 구조가 바뀌어도(예: traffic의 profileVisit → cpc) 예전 저장값에 남아있는
    // 더 이상 쓰이지 않는 key는 무시하고, 지금 정의된 key만 덮어씁니다.
    const next = { ...factors };
    for (const factorKey of Object.keys(factors)) {
      if (savedFactors[factorKey] !== undefined) next[factorKey] = savedFactors[factorKey];
    }
    merged[objective] = next;
  }
  return merged;
}

async function readScoreWeights() {
  try {
    const file = scoreWeightsFilePath();
    if (existsSync(file)) {
      const saved = JSON.parse(await readFile(file, "utf8"));
      return mergeScoreWeights(DEFAULT_SCORE_WEIGHTS, saved);
    }
  } catch {
    // 저장된 파일이 손상됐으면 기본값으로 폴백합니다.
  }
  return DEFAULT_SCORE_WEIGHTS;
}

async function writeScoreWeights(next) {
  const merged = mergeScoreWeights(DEFAULT_SCORE_WEIGHTS, next);
  await mkdir(workDir, { recursive: true });
  await writeFile(scoreWeightsFilePath(), JSON.stringify(merged, null, 2));
  return merged;
}

// Meta Ads Manager처럼 "전체 캠페인"(집행 이력이 없는 캠페인 포함)을 보여주기 위한 리포트.
// buildMetaAdsSummary()는 Insights에 잡히는(=집행 이력이 있는) 캠페인만 반환하므로,
// 별도로 계정의 전체 캠페인 목록(/campaigns)을 가져와 Insights와 LEFT JOIN 합니다.
// 캠페인명이나 생성일이 아니라 이번 기간 Insights 값만으로 "실제 집행됐는지"를 판단합니다.
// (클라이언트의 metaAdsIsExecuted와 동일한 기준을 서버에서도 그대로 씁니다.)
function isMetaAdsExecutedRow(row) {
  return Number(row.spend || 0) > 0 || Number(row.impressions || 0) > 0 || Number(row.reach || 0) > 0;
}

function subtractMonthsFromDateKey(dateKey, months) {
  const [year, month] = String(dateKey).split("-").map(Number);
  const d = new Date(Date.UTC(year, month - 1 - months, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

// 캠페인명("...2026. 5. 31. 캠페인")이나 생성일은 실제 집행 기간과 다를 수 있습니다(예: 이름은
// 5/31 하루짜리처럼 보이지만 실제로는 6월에도 계속 집행비가 발생). 그래서 Meta Insights의
// 일별(time_increment=1) 데이터를 직접 훑어서 spend/impressions/reach가 하나라도 발생한
// 첫날과 마지막날을 "실제 집행 기간"으로 계산합니다. 비용을 아끼기 위해 이번 기간에 실제로
// 집행된 캠페인에 한해서만(보통 47개 중 몇 개뿐) 조회하고, 조회 범위도 선택한 기간 기준
// 3개월 전까지로만 넉넉하게 잡습니다(무제한 과거 조회는 하지 않음 — 정확한 "최초 집행일"이
// 아니라 "선택한 기간에 이 캠페인이 왜 보이는지 이해하기 위한 근처 실제 구간" 목적입니다).
async function fetchCampaignExecutionWindows(adAccountId, campaignIds, until) {
  if (!campaignIds.length) return {};
  const lookbackSince = subtractMonthsFromDateKey(until, 3);
  try {
    const dailyRows = await graphGetAllPages(`${adAccountId}/insights`, {
      level: "campaign",
      time_increment: 1,
      time_range: JSON.stringify({ since: lookbackSince, until }),
      fields: "campaign_id,spend,impressions,reach",
      filtering: JSON.stringify([{ field: "campaign.id", operator: "IN", value: campaignIds }]),
      limit: 500
    }, { maxPages: 20 });
    const windows = {};
    dailyRows.forEach((row) => {
      if (!isMetaAdsExecutedRow(row)) return;
      const date = row.date_start;
      if (!date) return;
      const existing = windows[row.campaign_id];
      if (!existing) {
        windows[row.campaign_id] = { first: date, last: date };
      } else {
        if (date < existing.first) existing.first = date;
        if (date > existing.last) existing.last = date;
      }
    });
    return windows;
  } catch (error) {
    await logApiError("meta_ads_execution_window", error, { since: lookbackSince, until, campaignCount: campaignIds.length });
    return {};
  }
}

async function buildMetaAdsFullReport(since, until) {
  const adAccountId = cleanAdAccountId();
  if (!adAccountId) throw new Error(".env에 META_AD_ACCOUNT_ID가 없습니다.");

  const [campaigns, insightsRows, accountTotals] = await Promise.all([
    fetchAllCampaignsList(adAccountId),
    fetchAllCampaignInsights(adAccountId, since, until),
    fetchMetaAccountTotals(adAccountId, since, until)
  ]);

  await logMetaAdsDiagnostic(insightsRows, { since, until, level: "campaign_full_report" });

  const insightsByCampaign = new Map();
  insightsRows.forEach((row) => insightsByCampaign.set(row.campaign_id, row));

  const rows = campaigns.map((campaign) => {
    const insight = insightsByCampaign.get(campaign.id) || {};
    const spend = Number(insight.spend || 0);
    const impressions = Number(insight.impressions || 0);
    const clicks = Number(insight.clicks || 0);
    const reach = Number(insight.reach || 0);
    const frequency = Number(insight.frequency || (reach ? impressions / reach : 0));
    const purchaseValue = actionValue(insight.action_values, "purchase");
    const purchases = actionValue(insight.actions, "purchase");
    const landingPageViews = actionValue(insight.actions, ["landing_page_view"]);
    const profileVisits = actionValue(insight.actions, ["onsite_conversion.profile_visit", "ig_profile_visit"]);
    const postEngagement = actionValue(insight.actions, ["post_engagement"]);
    const videoViews = actionValue(insight.actions, ["video_view"]);
    const videoWatchTime = actionValue(insight.video_avg_time_watched_actions, ["video_view"]);
    const videoCompletion = actionValue(insight.video_p100_watched_actions, ["video_view"]);
    const thruplayViews = actionValue(insight.video_thruplay_watched_actions, ["video_view"]);
    const roas = spend ? purchaseValue / spend : null;
    return {
      campaignId: campaign.id,
      campaignName: campaign.name,
      objectiveRaw: campaign.objective || null,
      objective: normalizeMetaObjective(campaign.objective),
      bidStrategyRaw: campaign.bid_strategy || null,
      campaignStrategy: metaBidStrategyLabel(campaign.bid_strategy),
      effectiveStatus: campaign.effective_status || null,
      status: metaCampaignDisplayStatus(campaign.effective_status, spend),
      spend,
      reach,
      impressions,
      clicks,
      frequency,
      cpc: clicks ? spend / clicks : 0,
      cpm: impressions ? (spend / impressions) * 1000 : 0,
      ctr: impressions ? clicks / impressions : 0,
      landingPageViews,
      profileVisits,
      postEngagement,
      videoViews,
      videoWatchTime,
      videoCompletion,
      thruplayViews,
      purchases,
      purchaseValue,
      roas,
      cpa: purchases ? spend / purchases : null,
      conversionRate: clicks ? purchases / clicks : 0
    };
  });

  const executedCampaignIds = rows.filter(isMetaAdsExecutedRow).map((row) => row.campaignId);
  const executionWindows = await fetchCampaignExecutionWindows(adAccountId, executedCampaignIds, until);
  rows.forEach((row) => {
    const w = executionWindows[row.campaignId];
    if (w) {
      row.executionStart = w.first;
      row.executionEnd = w.last;
    } else if (isMetaAdsExecutedRow(row)) {
      // 일별 조회가 실패했거나 조회 범위 밖일 때의 대체값: 최소한 "이 기간 안에서 집행됨"은
      // 확실하므로 선택한 기간 자체를 보여줍니다(정확한 첫날/마지막날은 아닐 수 있음).
      row.executionStart = since;
      row.executionEnd = until;
    } else {
      row.executionStart = null;
      row.executionEnd = null;
    }
  });

  const campaignIdSet = new Set(campaigns.map((campaign) => campaign.id));
  const unmatched = insightsRows.filter((row) => !campaignIdSet.has(row.campaign_id));
  const unlistedSpend = sum(unmatched.map((row) => ({ spend: Number(row.spend || 0) })), "spend");
  const unlistedPurchaseValue = sum(unmatched.map((row) => ({ purchaseValue: actionValue(row.action_values, "purchase") })), "purchaseValue");

  const tableSpend = sum(rows, "spend");
  const tablePurchaseValue = sum(rows, "purchaseValue");

  const reconciliation = {
    metaAccountSpend: accountTotals.spend,
    metaAccountPurchaseValue: accountTotals.purchaseValue,
    metaAccountRoas: accountTotals.roas,
    tableSpend,
    tablePurchaseValue,
    tableRoas: tableSpend ? tablePurchaseValue / tableSpend : null,
    unlistedCampaignCount: unmatched.length,
    unlistedSpend,
    unlistedPurchaseValue,
    spendDiff: accountTotals.spend - (tableSpend + unlistedSpend),
    purchaseValueDiff: accountTotals.purchaseValue - (tablePurchaseValue + unlistedPurchaseValue)
  };

  const result = {
    source: "meta_marketing_api",
    syncedAt: new Date().toISOString(),
    since,
    until,
    rows,
    reconciliation
  };
  await mkdir(workDir, { recursive: true });
  await writeFile(join(workDir, metaAdsFullReportCacheFileName(since, until)), JSON.stringify(result, null, 2));
  return result;
}

// 과거 Meta Ads Insights도 Meta API에 그대로 남아있는 실데이터이므로(계정이 존재하는 한
// 캐시가 없다고 0원을 지어내지 않고), 이번 달이든 지난 달이든 캐시가 없으면 항상 먼저
// 라이브 API를 한 번 시도합니다. 캐시는 "속도를 위한 우선 사용"일 뿐, "지난 달이라 API를
// 아예 부르지 않는다"는 정책은 Cafe24 CSV 워크플로우에만 해당하며 Meta Ads에는 적용하지 않습니다.
async function buildMetaAdsFullReportWithCache(since, until, options = {}) {
  if (!options.refresh) {
    const cached = await readCachedMetaAdsFullReport(since, until);
    if (cached) {
      const cacheAgeMs = metaAdsSummaryCacheAgeMs(cached);
      if (cacheAgeMs <= META_ADS_SUMMARY_TTL_MS) {
        const decorated = decorateCachedSource(cached, "meta_marketing_api", isCurrentMonth(monthFromDate(since)) ? "cached_first" : "past_month_cached");
        decorated.cacheAgeMs = cacheAgeMs;
        decorated.ttlMs = META_ADS_SUMMARY_TTL_MS;
        return decorated;
      }
    }
  }

  try {
    return await buildMetaAdsFullReport(since, until);
  } catch (error) {
    await logApiError("meta_ads_full_report", error, { since, until });
    const cached = await readCachedMetaAdsFullReport(since, until);
    if (cached) {
      return {
        ...cached,
        source: cached.source?.endsWith("_cached") ? cached.source : `${cached.source || "meta_marketing_api"}_cached`,
        cacheMode: "fallback_after_error",
        cacheWarning: error.message
      };
    }
    throw error;
  }
}

function metaAdsFullReportCacheFileName(since, until) {
  return `meta-ads-full-report-${since}_${until}.json`;
}

async function readCachedMetaAdsFullReport(since, until) {
  const file = join(workDir, metaAdsFullReportCacheFileName(since, until));
  if (existsSync(file)) return JSON.parse(await readFile(file, "utf8"));
  return null;
}

// buildMetaAdsFullReportWithCache와 동일한 원칙: 캐시가 없으면(지난 달이라도) 항상 라이브 API를
// 먼저 시도합니다. 이전에는 지난 달 캐시가 없으면 API를 아예 호출하지 않고 광고비 0원짜리
// 응답을 반환했는데, 이는 "데이터가 없다"가 아니라 "한 번도 조회한 적이 없다"였던 버그였습니다.
const META_ADS_SUMMARY_TTL_MS = Math.max(60000, Number(env.META_ADS_SUMMARY_TTL_MS || 6 * 60 * 60 * 1000));
const metaAdsSummaryRefreshInFlight = new Set();

function metaAdsSummaryCacheKey(level, since, until) {
  return `${level}:${since}:${until}`;
}

function metaAdsSummaryCacheAgeMs(cached = {}) {
  const time = Date.parse(cached.syncedAt || cached.updatedAt || 0);
  return Number.isFinite(time) ? Date.now() - time : Number.POSITIVE_INFINITY;
}

function isCurrentMonthMetaAdsSummaryRequest(since) {
  return isCurrentMonth(monthFromDate(since));
}

function isUsableMetaAdsSummaryCache(cached, since, until, level) {
  return isExactMetaInsightScope(cached, { since, until, level });
}

function decorateMetaAdsSummaryCache(cached, since, until) {
  const currentMonth = isCurrentMonthMetaAdsSummaryRequest(since);
  const decorated = decorateCachedSource(cached, "meta_marketing_api", currentMonth ? "cached_first" : "past_month_cached");
  decorated.cacheAgeMs = metaAdsSummaryCacheAgeMs(cached);
  decorated.ttlMs = META_ADS_SUMMARY_TTL_MS;
  if (cached.cacheFile) decorated.cacheFile = cached.cacheFile;
  if (cached.requestedSince) decorated.requestedSince = cached.requestedSince;
  if (cached.requestedUntil) decorated.requestedUntil = cached.requestedUntil;
  return decorated;
}

function scheduleMetaAdsSummaryBackgroundRefresh(since, until, options = {}) {
  const level = metaAdsLevel(options.level);
  const key = metaAdsSummaryCacheKey(level, since, until);
  if (metaAdsSummaryRefreshInFlight.has(key)) return false;
  metaAdsSummaryRefreshInFlight.add(key);
  (async () => {
    try {
      await buildMetaAdsSummary(since, until, { level });
    } catch (error) {
      await logApiError("meta_ads", error, { since, until, level, stage: "summary_background_ttl_refresh" });
    } finally {
      metaAdsSummaryRefreshInFlight.delete(key);
    }
  })();
  return true;
}

async function buildMetaAdsSummaryWithCache(since, until, options = {}) {
  const level = metaAdsLevel(options.level);

  if (!options.refresh) {
    const cached = await readCachedMetaAdsSummary(since, until, { level });
    if (cached) {
      const decorated = decorateMetaAdsSummaryCache(cached, since, until);
      if (isCurrentMonthMetaAdsSummaryRequest(since) && decorated.cacheAgeMs > META_ADS_SUMMARY_TTL_MS) {
        decorated.staleRefreshTriggered = scheduleMetaAdsSummaryBackgroundRefresh(since, until, { level });
      }
      return decorated;
    }
  }

  try {
    return await buildMetaAdsSummary(since, until, { level });
  } catch (error) {
    await logApiError("meta_ads", error, { since, until, level });
    const cached = await readCachedMetaAdsSummary(since, until, { level });
    if (cached) {
      return {
        ...cached,
        source: cached.source?.endsWith("_cached") ? cached.source : `${cached.source || "meta_marketing_api"}_cached`,
        cacheMode: "fallback_after_error",
        cacheWarning: error.message
      };
    }
    throw error;
  }
}

async function readCachedMetaAdsSummary(since, until, options = {}) {
  const level = metaAdsLevel(options.level);
  const exactFile = join(workDir, metaAdsCacheFileName(level, since, until));
  if (existsSync(exactFile)) {
    const cached = normalizeMetaAdsCachedResult(JSON.parse(await readFile(exactFile, "utf8")), level);
    return isUsableMetaAdsSummaryCache(cached, since, until, level) ? cached : null;
  }
  if (level === "campaign") {
    const legacyFile = join(workDir, `meta-ads-${since}_${until}.json`);
    if (existsSync(legacyFile)) {
      const cached = normalizeMetaAdsCachedResult(JSON.parse(await readFile(legacyFile, "utf8")), level);
      return isUsableMetaAdsSummaryCache(cached, since, until, level) ? cached : null;
    }
  }

  const monthPrefix = `meta-ads-${level}-${since}_`;
  const candidates = await readdirSafe(workDir);
  const latest = candidates
    .filter((name) => name.startsWith(monthPrefix) && name.endsWith(".json"))
    .sort()
    .at(-1);
  if (!latest && level === "campaign") {
    const legacyLatest = candidates
      .filter((name) => name.startsWith(`meta-ads-${since}_`) && name.endsWith(".json"))
      .sort()
      .at(-1);
    if (!legacyLatest) return null;
    const legacyCached = JSON.parse(await readFile(join(workDir, legacyLatest), "utf8"));
    const normalized = normalizeMetaAdsCachedResult(legacyCached, level);
    if (!isUsableMetaAdsSummaryCache(normalized, since, until, level)) return null;
    return {
      ...normalized,
      requestedSince: since,
      requestedUntil: until,
      cacheFile: legacyLatest
    };
  }
  if (!latest) return null;
  const cached = JSON.parse(await readFile(join(workDir, latest), "utf8"));
  const normalized = normalizeMetaAdsCachedResult(cached, level);
  if (!isUsableMetaAdsSummaryCache(normalized, since, until, level)) return null;
  return {
    ...normalized,
    requestedSince: since,
    requestedUntil: until,
    cacheFile: latest
  };
}

function metaAdsLevel(value) {
  return ["campaign", "adset", "ad"].includes(value) ? value : "campaign";
}

function metaAdsFieldsForLevel(level) {
  const fields = {
    campaign: ["campaign_id", "campaign_name"],
    adset: ["campaign_id", "campaign_name", "adset_id", "adset_name"],
    ad: ["campaign_id", "campaign_name", "adset_id", "adset_name", "ad_id", "ad_name"]
  };
  return [
    ...fields[level],
    "spend", "reach", "impressions", "clicks", "frequency",
    "actions", "action_values",
    "video_avg_time_watched_actions", "video_p100_watched_actions", "video_thruplay_watched_actions"
  ];
}

// campaign_id별 objective/effective_status는 Insights가 아니라 Campaign 노드 필드라서
// 별도의 가벼운 배치 조회 한 번으로 가져옵니다. 실패해도 전체 응답은 깨지지 않게 처리합니다.
async function fetchCampaignObjectives(campaignIds = []) {
  if (!campaignIds.length) return {};
  try {
    const body = await graphGet("", { ids: campaignIds.join(","), fields: "objective,effective_status,promoted_object" });
    return body || {};
  } catch {
    return {};
  }
}

function normalizeMetaObjective(raw) {
  const value = String(raw || "").toUpperCase();
  if (!value) return "unknown";
  if (value.includes("SALES") || value.includes("CONVERSION") || value.includes("LEAD")) return "sales";
  if (value.includes("TRAFFIC") || value.includes("LINK_CLICK") || value.includes("APP")) return "traffic";
  if (value.includes("ENGAGEMENT") || value.includes("MESSAGE")) return "engagement";
  if (value.includes("VIDEO")) return "video";
  if (value.includes("AWARENESS") || value.includes("REACH") || value.includes("BRAND")) return "awareness";
  return "unknown";
}

function metaCampaignStatusLabel(effectiveStatus) {
  const map = {
    ACTIVE: "진행중",
    PAUSED: "일시중지",
    ARCHIVED: "보관됨",
    DELETED: "삭제됨",
    IN_PROCESS: "검토중",
    WITH_ISSUES: "문제 있음",
    CAMPAIGN_PAUSED: "일시중지",
    ADSET_PAUSED: "일시중지"
  };
  return map[effectiveStatus] || (effectiveStatus ? effectiveStatus : "확인 필요");
}

function metaAdsLabelForLevel(row, level) {
  if (level === "ad") return row.ad_name || row.ad_id || "광고";
  if (level === "adset") return row.adset_name || row.adset_id || "광고세트";
  return row.campaign_name || row.campaign_id || "캠페인";
}

function summarizeMetaAdsRows(rows = []) {
  const totals = {
    spend: sum(rows, "spend"),
    reach: sum(rows, "reach"),
    impressions: sum(rows, "impressions"),
    clicks: sum(rows, "clicks"),
    purchases: sum(rows, "purchases"),
    metaPurchases: sum(rows, "metaPurchases"),
    purchaseValue: sum(rows, "purchaseValue"),
    metaPurchaseValue: sum(rows, "metaPurchaseValue"),
    landingPageViews: sum(rows, "landingPageViews"),
    postEngagement: sum(rows, "postEngagement"),
    likes: sum(rows, "likes"),
    saves: sum(rows, "saves"),
    shares: sum(rows, "shares"),
    profileVisits: sum(rows, "profileVisits"),
    videoViews: sum(rows, "videoViews")
  };
  totals.cpc = totals.clicks ? totals.spend / totals.clicks : 0;
  totals.cpm = totals.impressions ? (totals.spend / totals.impressions) * 1000 : 0;
  totals.ctr = totals.impressions ? totals.clicks / totals.impressions : 0;
  totals.roas = totals.spend ? totals.purchaseValue / totals.spend : null;
  totals.metaRoas = totals.roas;
  totals.cpa = totals.purchases ? totals.spend / totals.purchases : null;
  totals.frequency = totals.reach ? totals.impressions / totals.reach : 0;
  return totals;
}

function normalizeMetaAdsCachedResult(data = {}, level = "campaign") {
  const rows = (data.rows || data.campaigns || data.adsets || data.ads || []).map((row) => {
    const spend = Number(row.spend || 0);
    const impressions = Number(row.impressions || 0);
    const clicks = Number(row.clicks || 0);
    const purchaseValue = Number(row.purchaseValue || row.metaPurchaseValue || 0);
    const purchases = Number(row.purchases || row.metaPurchases || 0);
    const roas = row.roas === null ? null : Number(row.roas || (spend ? purchaseValue / spend : 0));
    return {
      ...row,
      label: row.label || row.adName || row.adsetName || row.campaignName || row.adId || row.adsetId || row.campaignId || "-",
      cpc: Number(row.cpc || (clicks ? spend / clicks : 0)),
      cpm: Number(row.cpm || (impressions ? (spend / impressions) * 1000 : 0)),
      ctr: Number(row.ctr || (impressions ? clicks / impressions : 0)),
      purchases,
      metaPurchases: Number(row.metaPurchases || purchases),
      purchaseValue,
      metaPurchaseValue: Number(row.metaPurchaseValue || purchaseValue),
      roas,
      metaRoas: row.metaRoas === null ? null : Number(row.metaRoas || roas || 0)
    };
  });
  return {
    ...data,
    level: data.level || level,
    rows,
    campaigns: level === "campaign" ? rows : data.campaigns || [],
    adsets: level === "adset" ? rows : data.adsets || [],
    ads: level === "ad" ? rows : data.ads || [],
    topAds: data.topAds || buildMetaAdsTopRows(rows),
    lowAds: data.lowAds || buildMetaAdsLowRows(rows),
    totals: {
      ...summarizeMetaAdsRows(rows),
      ...(data.totals || {})
    }
  };
}

function buildMetaAdsTopRows(rows = []) {
  return [...rows]
    .filter((row) => Number(row.spend || 0) > 0)
    .sort((left, right) => Number(right.roas || 0) - Number(left.roas || 0) || Number(right.purchaseValue || 0) - Number(left.purchaseValue || 0))
    .slice(0, 5);
}

function buildMetaAdsLowRows(rows = []) {
  return [...rows]
    .filter((row) => Number(row.spend || 0) > 0)
    .sort((left, right) => Number(left.roas || 0) - Number(right.roas || 0) || Number(right.spend || 0) - Number(left.spend || 0))
    .slice(0, 5);
}

function metaAdsCacheFileName(level, since, until) {
  return `meta-ads-${level}-${since}_${until}.json`;
}

async function readdirSafe(dir) {
  try {
    return await fsReaddir(dir);
  } catch {
    return [];
  }
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return {};
  return JSON.parse(text);
}

// STEP67-2B: ECOUNT Offline Refresh Wizard의 Data Apply를 실제로 구현한다. 새 XLSX
// parser/장부 파이프라인을 만들지 않고, scripts/refresh-monthly-sales.mjs의 기존 정책
// (당월=Snapshot만/과거월=Archive까지 재생성, FRESH/STALE 판정, lock)을 그대로 재사용한다.
// 전송 방식은 multipart 대신 원본 바이트를 그대로 body로 받고 파일명은 헤더로 받는
// 방식(기존 서버 구조와 가장 단순하게 맞음, 새 파서/의존성 불필요).
const ECOUNT_UPLOAD_MAX_BYTES = 30 * 1024 * 1024;
const storeMasterFile = () => join(workDir, "store-master.json");

// STORE-BATCH-B: SAMPLAS Store Master v1을 읽기만 한다(쓰지 않음) — brand-master.json과
// 동일한 로컬 파일 로딩 패턴. 매장 목록이 바뀌면 work/store-master.json만 갱신하면 된다.
async function loadStoreMaster() {
  try {
    const parsed = JSON.parse(await readFile(storeMasterFile(), "utf8"));
    return Array.isArray(parsed?.stores) ? parsed.stores : [];
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

// STORE-BATCH-B: 업로드 슬롯(storeCode)이 store identity를 부여한다 — Excel 내용에서
// 매장명을 추측하지 않는다. X-Ecount-Store-Code 헤더가 Store Master의 실제 storeCode와
// 일치할 때만 그 매장의 source.warehouseCode/warehouseName(사용자 확인값)을 스냅샷에
// 그대로 보존한다.
async function importEcountOfflineSalesUpload(req) {
  const rawName = req.headers["x-ecount-file-name"];
  let fileName = "";
  try {
    fileName = rawName ? decodeURIComponent(String(rawName)) : "";
  } catch {
    throw Object.assign(new Error("파일명을 읽을 수 없습니다."), { status: 400 });
  }
  if (!fileName) throw Object.assign(new Error("파일명이 필요합니다 (X-Ecount-File-Name 헤더)."), { status: 400 });
  if (!/\.xlsx$/i.test(fileName)) throw Object.assign(new Error("XLSX 파일만 업로드할 수 있습니다."), { status: 400 });

  const uploadMonth = fileName.match(/^(\d{4})[.-](\d{2})\.xlsx$/i)?.slice(1, 3).join("-") || "";
  if (!uploadMonth) throw Object.assign(new Error("파일명은 YYYY-MM.xlsx 또는 YYYY.MM.xlsx 형식이어야 합니다."), { status: 400 });
  const warehouseRouted = uploadMonth >= "2026-08";
  const rawStoreCode = req.headers["x-ecount-store-code"];
  let storeCode = "";
  try {
    storeCode = rawStoreCode ? decodeURIComponent(String(rawStoreCode)) : "";
  } catch {
    throw Object.assign(new Error("매장 코드를 읽을 수 없습니다."), { status: 400 });
  }
  if (!warehouseRouted && !storeCode) throw Object.assign(new Error("매장 코드가 필요합니다 (X-Ecount-Store-Code 헤더)."), { status: 400 });
  const stores = await loadStoreMaster();
  const store = storeCode ? stores.find((item) => item.storeCode === storeCode) : null;
  if (storeCode && !store) throw Object.assign(new Error(`알 수 없는 매장 코드입니다: ${storeCode}`), { status: 400 });

  const chunks = [];
  let receivedBytes = 0;
  for await (const chunk of req) {
    receivedBytes += chunk.length;
    if (receivedBytes > ECOUNT_UPLOAD_MAX_BYTES) {
      throw Object.assign(new Error("파일이 너무 큽니다 (최대 30MB)."), { status: 400 });
    }
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  if (!buffer.length) throw Object.assign(new Error("빈 파일입니다."), { status: 400 });

  const tempDir = join(workDir, ".ecount-upload-tmp", randomUUID());
  await mkdir(tempDir, { recursive: true });
  try {
    const tempFile = join(tempDir, basename(fileName));
    await writeFile(tempFile, buffer);
    const results = await refreshMonthlySales(tempDir, {
      workDir,
      buildArchive: buildMonthlyArchive,
      writeArchive: writeMonthlyArchive,
      storeCode: warehouseRouted ? null : store.storeCode,
      sourceWarehouseCode: warehouseRouted ? null : store.source?.warehouseCode || null,
      sourceWarehouseName: warehouseRouted ? null : store.source?.warehouseName || null,
      force: true
    });
    const result = results[0];
    if (!result) {
      throw Object.assign(
        new Error(`파일명에서 대상 월을 인식할 수 없습니다: ${fileName} (예: YYYY-MM.xlsx)`),
        { status: 400 }
      );
    }
    if (result.snapshot === "FAIL" || result.archive === "FAIL") {
      throw Object.assign(new Error(result.reason || "XLSX 처리에 실패했습니다."), { status: 400, code: result.code });
    }
    const snapshot = await readEcountOfflineSalesSnapshot(result.month, { workDir, storeCode: warehouseRouted ? undefined : store.storeCode });
    const storeResults = warehouseRouted ? await Promise.all(stores.map(async (item) => {
      const itemSnapshot = await readEcountOfflineSalesSnapshot(result.month, { workDir, storeCode: item.storeCode });
      return {
        storeCode: item.storeCode,
        storeDisplayName: item.storeCode === "VAIL" ? "SAMPLAS VEIL" : item.displayName || item.storeCode,
        totalLineCount: itemSnapshot?.totalLineCount ?? 0,
        totalOfflineSales: itemSnapshot?.totalOfflineSales ?? 0
      };
    })) : null;

    // 신규 브랜드 자동 onboarding은 현재 월 ECOUNT import가 완전히 성공한 뒤에만 실행한다.
    // 기존 AUTO_SAFE 검증(Cafe24 + ECOUNT 양쪽 증거, 코드/이름 충돌 검사 등)을 그대로
    // 통과한 NEW 후보만 승인하며(비활성 코드 재할당은 수동 review 전용), onboarding 실패가 매출 import 성공 자체를 되돌리지는 않는다.
    let brandOnboarding = null;
    if (result.month === currentMonth()) {
      try {
        const pending = await refreshPendingBrandsUnattended(
          workDir,
          () => loadCurrentPendingBrandSources(null, result.month),
          { buildCompatibility: buildIntelligenceBrandRegistry }
        );
        brandOnboarding = {
          ok: true,
          approvedCount: pending.onboarding?.length ?? 0,
          approved: (pending.onboarding || []).map((entry) => ({
            brandCode: entry.candidate?.canonicalBrandCode || null,
            brandName: entry.candidate?.canonicalName || entry.candidate?.rawBrandName || null,
            sourcingRefresh: entry.sourcingRefresh || null
          }))
        };
      } catch (error) {
        brandOnboarding = { ok: false, error: safeErrorMessage(error) };
        await logApiError("ecount_brand_onboarding", error, { month: result.month });
      }
    }

    return {
      month: result.month,
      storeCode: warehouseRouted ? null : store.storeCode,
      storeDisplayName: warehouseRouted ? null : store.displayName || store.storeCode,
      stores: storeResults,
      snapshotStatus: result.snapshot,
      archiveStatus: result.archive,
      reason: result.reason || null,
      periodStart: snapshot?.periodStart || null,
      periodEnd: snapshot?.periodEnd || null,
      totalOfflineSales: snapshot?.totalOfflineSales ?? null,
      totalLineCount: snapshot?.totalLineCount ?? null,
      importedAt: snapshot?.importedAt || null,
      brandOnboarding
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function readCafe24TokenRecord() {
  try {
    const text = await readFile(cafe24TokenStoreFile, "utf8");
    const record = JSON.parse(text);
    record.scopes = Array.isArray(record.scopes) ? record.scopes.filter(scope => typeof scope === "string") : [];
    hydrateCafe24EnvFromTokenRecord(record);
    return record;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function normalizeCafe24ExpiresAt(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?$/.exec(value);
  if (!match || Number(value.slice(11,13)) > 23 || Number(value.slice(14,16)) > 59 || Number(value.slice(17,19)) > 59) return null;
  const calendar = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (calendar.toISOString().slice(0,10) !== value.slice(0,10)) return null;
  const time = Date.parse(match[4] ? value : `${value}+09:00`);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

async function writeCafe24TokenRecord(record) {
  await mkdir(cafe24TokenStoreDir, { recursive: true });
  const payload = {
    schema: 1,
    status: record.status || "active",
    accessToken: record.accessToken || "",
    refreshToken: record.refreshToken || "",
    expiresAt: normalizeCafe24ExpiresAt(record.expiresAt),
    scopes: Array.isArray(record.scopes) ? record.scopes.filter(scope => typeof scope === "string") : [],
    updatedAt: record.updatedAt || new Date().toISOString(),
    lastRefreshAt: record.lastRefreshAt || null,
    reauthRequiredAt: record.reauthRequiredAt || null,
    lastError: record.lastError || null
  };
  const tempFile = join(cafe24TokenStoreDir, `.cafe24-token-store.${process.pid}.${randomUUID()}.tmp`);
  await writeFile(tempFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
  await rename(tempFile, cafe24TokenStoreFile);
  hydrateCafe24EnvFromTokenRecord(payload);
  return payload;
}

function hydrateCafe24EnvFromTokenRecord(record = {}) {
  if (record.accessToken) env.CAFE24_ACCESS_TOKEN = record.accessToken;
  if (record.refreshToken) env.CAFE24_REFRESH_TOKEN = record.refreshToken;
  if (record.expiresAt) env.CAFE24_ACCESS_TOKEN_EXPIRES_AT = record.expiresAt;
}

function cafe24TokenStoreKind() {
  const configuredDir = env.CAFE24_TOKEN_STORE_DIR || "";
  if (configuredDir.startsWith("/var/data")) return "render_persistent_disk";
  if (configuredDir) return "configured_file_store";
  return "work_dir_file_store";
}

function cafe24TokenNeedsRefresh(record, skewMs = 10 * 60 * 1000) {
  if (!record?.accessToken) return true;
  const normalized = normalizeCafe24ExpiresAt(record.expiresAt);
  if (!normalized) return true;
  const expiresAt = Date.parse(normalized);
  if (!Number.isFinite(expiresAt)) return true;
  return expiresAt - Date.now() <= skewMs;
}

function safeCafe24TokenRecord(record) {
  const status = record?.status || (record ? "active" : "missing");
  return {
    source: cafe24TokenStoreKind(),
    configured: Boolean(env.CAFE24_TOKEN_STORE_DIR),
    status,
    hasAccessToken: Boolean(record?.accessToken),
    hasRefreshToken: Boolean(record?.refreshToken),
    accessTokenLength: record?.accessToken ? String(record.accessToken).length : 0,
    refreshTokenLength: record?.refreshToken ? String(record.refreshToken).length : 0,
    expiresAt: record?.expiresAt || null,
    updatedAt: record?.updatedAt || null,
    lastRefreshAt: record?.lastRefreshAt || null,
    reauthRequiredAt: record?.reauthRequiredAt || null,
    needsRefresh: cafe24TokenNeedsRefresh(record),
    reauthRequired: status === "reauth_required",
    lastError: record?.lastError || null,
    scopes: Array.isArray(record?.scopes) ? record.scopes : []
  };
}

async function cafe24TokenDiagnostics() {
  return safeCafe24TokenRecord(await readCafe24TokenRecord());
}

async function markCafe24ReauthRequired(error, failedRefreshToken) {
  const existing = await readCafe24TokenRecord();
  if (existing?.refreshToken !== failedRefreshToken) {
    // Do not mark a token that another process replaced after the caller's reread.
    return safeCafe24TokenRecord(existing);
  }
  const record = await writeCafe24TokenRecord({
    ...(existing || {}),
    status: "reauth_required",
    reauthRequiredAt: new Date().toISOString(),
    updatedAt: existing?.updatedAt || new Date().toISOString(),
    lastError: safeErrorMessage(error)
  });
  return safeCafe24TokenRecord(record);
}

// (2026-07-10 상품 Join 구조 개선) 상품 조회에 동시성 3을 도입하면서, 여러 요청이 동시에
// 만료된 토큰을 만나면 refresh가 중복 실행될 수 있다. Cafe24는 refresh 시 refresh token을
// 회전시키므로 동시 refresh는 토큰 무효화 위험이 있다. in-flight promise 하나로 직렬화만
// 하고, refreshCafe24Token 내부 로직(토큰 저장/갱신)은 일절 건드리지 않는다.
let cafe24RefreshInFlightPromise = null;
async function refreshCafe24TokenSingleFlight() {
  // Every refresh path (near expiry and the 401 retries) comes through here. The weekly package CLI sets
  // CAFE24_TOKEN_REFRESH=off in its own process only: no refresh-token exchange, no token store write, no reauth mark;
  // the caller sees a failure and the package run is failed. The running server never has this value.
  if (env.CAFE24_TOKEN_REFRESH === "off") {
    env.CAFE24_TOKEN_REFRESH_BLOCKED = String(Number(env.CAFE24_TOKEN_REFRESH_BLOCKED || 0) + 1);
    throw Object.assign(new Error("CAFE24_TOKEN_REFRESH_DISABLED"), { code: "CAFE24_TOKEN_REFRESH_DISABLED" });
  }
  if (!cafe24RefreshInFlightPromise) {
    cafe24RefreshInFlightPromise = (async () => {
      try {
        return await refreshCafe24Token();
      } finally {
        cafe24RefreshInFlightPromise = null;
      }
    })();
  }
  return cafe24RefreshInFlightPromise;
}

async function ensureCafe24AccessToken() {
  const record = await readCafe24TokenRecord();
  if (!record?.accessToken || !record?.refreshToken) {
    throw new Error("Cafe24 토큰 저장소에 access token 또는 refresh token이 없습니다. 재인증 필요");
  }
  if (record.status === "reauth_required") {
    throw new Error("Cafe24 token 상태가 reauth_required입니다. 재인증 필요");
  }
  if (cafe24TokenNeedsRefresh(record)) {
    await refreshCafe24TokenSingleFlight();
  } else {
    hydrateCafe24EnvFromTokenRecord(record);
  }
  return env.CAFE24_ACCESS_TOKEN;
}

// Internal Production API auth is CAFE24_PROXY_BASIC_AUTH only (2026-10-07 auth audit). The legacy
// CAFE24_PROXY_SECRET token is ignored even if still set; AI audit (AI_AUDIT_SECRET) and MCP (OAuth) are separate.
function isAuthorizedInternalRequest(req) {
  if (!env.CAFE24_PROXY_BASIC_AUTH) return host === "127.0.0.1" || host === "localhost";
  const auth = req.headers.authorization || "";
  if (env.CAFE24_PROXY_BASIC_AUTH && auth.startsWith("Basic ")) {
    return auth.slice("Basic ".length) === Buffer.from(env.CAFE24_PROXY_BASIC_AUTH).toString("base64");
  }
  return false;
}

export function isAuthorizedOperatorRequest(req, credentials = env.SAMPLAS_OPERATOR_BASIC_AUTH) {
  const expected = String(credentials || "");
  const separator = expected.indexOf(":");
  if (separator <= 0 || separator === expected.length - 1) return false;
  const auth = String(req?.headers?.authorization || "");
  return auth === `Basic ${Buffer.from(expected).toString("base64")}`;
}

// Instagram scheduling registration credential (INSTAGRAM_TAG_REGISTRATION_BASIC_AUTH, "user:pass"): it can only
// POST /api/instagram-product-tags/posts. GET, /run, /automap, Cafe24 and every other route still need internal auth.
export function isTagRegistrationRequest(req, pathname, credentials = env.INSTAGRAM_TAG_REGISTRATION_BASIC_AUTH) {
  return req?.method === "POST" && pathname === "/api/instagram-product-tags/posts" && isAuthorizedOperatorRequest(req, credentials);
}

// Mac archive runner credential (INSTAGRAM_PUBLISH_STATUS_BASIC_AUTH, "user:pass"): GET /api/instagram-product-tags/publish-status only.
export function isPublishStatusRequest(req, pathname, credentials = env.INSTAGRAM_PUBLISH_STATUS_BASIC_AUTH) {
  return req?.method === "GET" && pathname === "/api/instagram-product-tags/publish-status" && isAuthorizedOperatorRequest(req, credentials);
}

// Local means both: a local Host header and a loopback socket. The Host header alone can be sent by
// anyone, so it never grants local access on its own (2026-10-07).
const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
function isLocalRequest(req) {
  const requestHost = String(req.headers.host || "").split(":")[0];
  return (requestHost === "127.0.0.1" || requestHost === "localhost" || requestHost === "::1") && LOOPBACK_ADDRESSES.has(req.socket?.remoteAddress);
}

// Anonymous /api/ entry points, by exact path:
// - operator login (checks SAMPLAS_OPERATOR_BASIC_AUTH itself)
// - OAuth provider redirects (cross-site navigation, so no SameSite=Strict cookie; they verify state)
// The /api/ai-audit/ prefix has its own AI_AUDIT_SECRET check and never accepts the session or Basic.
const PUBLIC_API_PATHS = new Set(["/api/operator/session", "/api/cafe24/oauth/callback", "/api/cafe24-meta-sync/oauth/callback", "/api/meta/oauth/callback"]);

function hasOperatorSession(req) {
  const cookies = Object.fromEntries(String(req.headers.cookie || "").split(";").map((part) => part.trim().split("=")).filter(([key, value]) => key && value));
  return operatorSessions.has(cookies.samplas_operator);
}

// API_READ_AUTH=off is the emergency rollback switch for this gate (route-level write checks stay).
export function isApiRequestAllowed(req, pathname, { readAuth = env.API_READ_AUTH, registrationAuth = env.INSTAGRAM_TAG_REGISTRATION_BASIC_AUTH, publishStatusAuth = env.INSTAGRAM_PUBLISH_STATUS_BASIC_AUTH } = {}) {
  if (readAuth === "off") return true;
  if (isPublishStatusRequest(req, pathname, publishStatusAuth)) return true;
  if (PUBLIC_API_PATHS.has(pathname) || pathname.startsWith("/api/ai-audit/") || pathname.startsWith("/api/meta-creative-media/") || pathname.startsWith("/api/meta-creative-upload/")) return true;
  return isLocalRequest(req) || isAuthorizedInternalRequest(req) || hasOperatorSession(req) || isTagRegistrationRequest(req, pathname, registrationAuth);
}

function isAuthorizedEcountImport(req) {
  return isAuthorizedOperatorAction(req);
}

function sameOriginRequest(req) {
  try { return Boolean(req.headers.origin) && new URL(String(req.headers.origin)).host === String(req.headers.host || ""); } catch { return false; }
}

// Local, internal token, or a same-origin browser holding an operator session (/api/operator/session).
function isAuthorizedOperatorAction(req) {
  if (isLocalRequest(req) || isAuthorizedInternalRequest(req)) return true;
  const origin = String(req.headers.origin || "");
  try {
    if (!origin || new URL(origin).host !== String(req.headers.host || "")) return false;
  } catch {
    return false;
  }
  return hasOperatorSession(req);
}

async function fetchCafe24Orders(startDate, endDate, options = {}) {
  if (options.weeklyMetaTracking === true) return fetchCafe24WeeklyTrackingOrders(startDate, endDate, options);
  const pastMonth = !isCurrentMonth(monthFromDate(endDate));
  if (options.inflowPath && pastMonth) {
    throw Object.assign(
      new Error("inflow_path 필터는 현재월 조회에서만 지원합니다."),
      { status: 400 }
    );
  }
  await logCafe24OrdersDebug("flow_start", {
    startDate,
    endDate,
    requestedLimit: options.limit || null,
    isCurrentMonth: !pastMonth,
    mode: env.CAFE24_PROXY_BASE_URL ? "proxy" : "direct",
    mallId: env.CAFE24_MALL_ID || null,
    configuredScopes: env.CAFE24_SCOPES || null,
    hasAccessToken: Boolean(env.CAFE24_ACCESS_TOKEN),
    hasRefreshToken: Boolean(env.CAFE24_REFRESH_TOKEN),
    accessTokenExpiresAt: env.CAFE24_ACCESS_TOKEN_EXPIRES_AT || null,
    hasProxyBaseUrl: Boolean(env.CAFE24_PROXY_BASE_URL),
    hasProxyBasicAuth: Boolean(env.CAFE24_PROXY_BASIC_AUTH)
  });
  if (pastMonth) {
    const cached = await readCachedCafe24Orders(startDate, endDate);
    if (cached) return decorateCachedSource(cached, "cafe24_orders", "past_month_cache_only");
  }

  if (env.CAFE24_PROXY_BASE_URL) {
    try {
      const result = await fetchCafe24OrdersFromProxy(startDate, endDate, options);
      if (!pastMonth || result.orders.length) return result;
    } catch (error) {
      if (!pastMonth) throw error;
    }
    return pastMonthCafe24OrdersRequired(startDate, endDate);
  }
  if (!env.CAFE24_MALL_ID) {
    if (pastMonth) return pastMonthCafe24OrdersRequired(startDate, endDate);
    throw new Error("Cafe24 API 호출에 CAFE24_MALL_ID가 필요합니다.");
  }
  try {
    await ensureCafe24AccessToken();
  } catch (error) {
    if (!pastMonth) throw error;
    return pastMonthCafe24OrdersRequired(startDate, endDate);
  }
  let body;
  try {
    body = await cafe24GetOrders(startDate, endDate, options);
  } catch (error) {
    await logCafe24OrdersDebug("orders_error", {
      startDate,
      endDate,
      message: safeErrorMessage(error),
      statusCode: error.status || null,
      request: error.cafe24OrdersDebug || null
    });
    await logApiError("cafe24_orders", error, { startDate, endDate, stage: "orders" });
    if (!isCafe24InvalidToken(error)) return await fallbackCafe24OrdersAfterError(startDate, endDate, error);
    try {
      await refreshCafe24TokenSingleFlight();
    } catch (refreshError) {
      await logCafe24OrdersDebug("refresh_error", {
        startDate,
        endDate,
        message: safeErrorMessage(refreshError),
        statusCode: refreshError.status || null
      });
      await logApiError("cafe24_refresh", refreshError, { startDate, endDate, stage: "refresh" });
      return await fallbackCafe24OrdersAfterError(startDate, endDate, refreshError);
    }
    try {
      body = await cafe24GetOrders(startDate, endDate, options);
    } catch (retryError) {
      await logCafe24OrdersDebug("orders_after_refresh_error", {
        startDate,
        endDate,
        message: safeErrorMessage(retryError),
        statusCode: retryError.status || null,
        request: retryError.cafe24OrdersDebug || null
      });
      await logApiError("cafe24_orders", retryError, { startDate, endDate, stage: "orders_after_refresh" });
      return await fallbackCafe24OrdersAfterError(startDate, endDate, retryError);
    }
  }
  const orders = body.orders || [];
  if (pastMonth && !orders.length) return pastMonthCafe24OrdersRequired(startDate, endDate);
  const summary = summarizeCafe24Orders(orders);
  const result = {
    source: "cafe24_admin_api",
    syncedAt: new Date().toISOString(),
    startDate,
    endDate,
    apiVersion: cafe24ApiVersion(),
    orders,
    ...summary
  };
  await mkdir(workDir, { recursive: true });
  await writeFile(join(workDir, `cafe24-orders-${startDate}_${endDate}.json`), JSON.stringify(result, null, 2));
  return result;
}

// Only the Meta weekly adapter opts in: no canonical cache reads/writes or proxy fallback.
// Cafe24 allows date-filtered inflow queries across calendar months. Keep this
// reporting exception narrower: one week within the last 35 days, no future dates.
async function fetchCafe24WeeklyTrackingOrders(startDate, endDate, options) {
  const parse = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date.getTime() : NaN;
  };
  const start = parse(startDate), end = parse(endDate);
  const today = Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()) + 'T00:00:00Z');
  if (!META_WEEKLY_TRACKING_CODES.includes(options.inflowPath) || !Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > (options.officialReport ? 30 : 6) * 86400000 || (!options.officialReport && start < today - 35 * 86400000) || end > today) {
    throw Object.assign(new Error('Meta inflow query requires a bounded report period and known tracking code.'), { status: 400 });
  }
  if (!env.CAFE24_MALL_ID) throw new Error('Cafe24 direct API mall configuration required for Meta weekly tracking.');
  await ensureCafe24AccessToken();
  let body;
  try { body = await cafe24GetOrders(startDate, endDate, { limit: options.officialReport ? 1000 : 500, inflowPath: options.inflowPath, strictOrders: true }); }
  catch (error) {
    if (!isCafe24InvalidToken(error)) throw error;
    await refreshCafe24TokenSingleFlight();
    body = await cafe24GetOrders(startDate, endDate, { limit: options.officialReport ? 1000 : 500, inflowPath: options.inflowPath, strictOrders: true });
  }
  if (!body || body.error || !Array.isArray(body.orders)) throw new Error('Incomplete Cafe24 inflow query response.');
  return { source: 'cafe24_admin_api_inflow', orders: body.orders, coverage:body.coverage };
}

// Attribution reports read the order ledger live for the exact span: strict paging up to 1,000 orders, no cache read
// or write. After a month closes, fetchCafe24Orders serves that month from the canonical cache, which can miss the
// last day's orders (2026-11-30 case), so a cache is never publication evidence. Proxy mode keeps the old reader;
// its result carries no paging proof and is therefore not accepted for publication.
async function fetchCafe24ReportOrders(startDate, endDate, { limit = 1000 } = {}) {
  if (env.CAFE24_PROXY_BASE_URL) return fetchCafe24Orders(startDate, endDate, { limit: 500 });
  if (!env.CAFE24_MALL_ID) throw new Error('Cafe24 direct API mall configuration required for report orders.');
  await ensureCafe24AccessToken();
  const read = () => cafe24GetOrders(startDate, endDate, { limit, strictOrders: true });
  let body;
  try { body = await read(); }
  catch (error) {
    if (!isCafe24InvalidToken(error)) throw error;
    await refreshCafe24TokenSingleFlight();
    body = await read();
  }
  if (!body || body.error || !Array.isArray(body.orders)) throw new Error('Incomplete Cafe24 report order response.');
  return { source: 'cafe24_admin_api', startDate, endDate, syncedAt: new Date().toISOString(), orders: body.orders, coverage: body.coverage };
}

async function fallbackCafe24OrdersAfterError(startDate, endDate, error) {
  const cached = await readCachedCafe24Orders(startDate, endDate);
  if (cached) {
    return {
      ...decorateCachedSource(cached, "cafe24_orders", "fallback_after_error"),
      cacheWarning: error.message
    };
  }
  if (!isCurrentMonth(monthFromDate(endDate))) {
    return pastMonthCafe24OrdersRequired(startDate, endDate);
  }
  throw error;
}

function pastMonthCafe24OrdersRequired(startDate, endDate) {
  return pastMonthCsvRequired("cafe24_orders", monthFromDate(startDate), {
    startDate,
    endDate,
    orders: [],
    totals: { orderCount: 0, orderAmount: 0 }
  });
}

async function fetchCafe24OrdersFromProxy(startDate, endDate, options = {}) {
  const base = env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "");
  const path = env.CAFE24_PROXY_ORDERS_PATH || "/api/cafe24/orders";
  const url = new URL(`${base}${path.startsWith("/") ? path : `/${path}`}`);
  url.searchParams.set("start_date", startDate);
  url.searchParams.set("end_date", endDate);
  if (!url.searchParams.has("limit")) url.searchParams.set("limit", options.limit || env.CAFE24_PROXY_ORDER_LIMIT || "10");
  if (options.inflowPath) url.searchParams.set("inflow_path", options.inflowPath);
  const response = await fetch(url, { headers: cafe24ProxyHeaders() });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Cafe24 proxy가 JSON이 아닌 응답을 보냈습니다: ${response.status} ${text.slice(0, 80)}`);
  }
  if (!response.ok || body.error) {
    await logCafe24OrdersDebug("proxy_response_error", {
      proxyBaseUrl: base,
      proxyPath: path,
      requestUrl: url.toString(),
      statusCode: response.status,
      ok: response.ok,
      responseBody: compactCafe24Body(body),
      hasProxyBasicAuth: Boolean(env.CAFE24_PROXY_BASIC_AUTH)
    });
    throw new Error(body.error || body.message || `Cafe24 proxy error ${response.status}`);
  }
  await logCafe24OrdersDebug("proxy_response_ok", {
    proxyBaseUrl: base,
    proxyPath: path,
    requestUrl: url.toString(),
    statusCode: response.status,
    ok: response.ok,
    responseBody: compactCafe24Body(body),
    hasProxyBasicAuth: Boolean(env.CAFE24_PROXY_BASIC_AUTH)
  });
  const orders = body.orders || body.data || [];
  const result = {
    source: "cafe24_proxy",
    proxyBaseUrl: base,
    startDate,
    endDate,
    orders,
    totals: body.totals || {
      orderCount: orders.length,
      orderAmount: orders.reduce((total, order) => total + Number(order.order_price_amount || order.actual_payment_amount || 0), 0)
    }
  };
  await mkdir(workDir, { recursive: true });
  await writeFile(join(workDir, `cafe24-proxy-orders-${startDate}_${endDate}.json`), JSON.stringify(result, null, 2));
  return result;
}

async function readCachedCafe24Orders(startDate, endDate) {
  const cached = await loadCanonicalCafe24OrderCache({ workDir, since: startDate, until: endDate });
  if (!cached.orders.length) return null;
  return {
    source: "cafe24_canonical_cache",
    requestedStartDate: startDate,
    requestedEndDate: endDate,
    cacheFile: cached.cacheFiles.join(","),
    orders: cached.orders,
    ...summarizeCafe24Orders(cached.orders)
  };
}

function summarizeCafe24Orders(orders = []) {
  const productMap = new Map();
  const paymentMap = new Map();
  let itemCount = 0;
  let quantity = 0;
  let itemAmount = 0;
  let grossOrderAmount = 0;
  let initialOrderAmount = 0;
  let excludedOrderCount = 0;
  const activeOrders = [];

  for (const order of orders) {
    if (isCafe24CanceledOrRefunded(order)) {
      excludedOrderCount += 1;
      continue;
    }

    activeOrders.push(order);
    const paymentMethod = normalizeCafe24PaymentMethod(order);
    const orderAmount = cafe24OrderAmount(order);
    grossOrderAmount += cafe24GrossOrderAmount(order);
    initialOrderAmount += cafe24InitialOrderAmount(order);
    const payment = paymentMap.get(paymentMethod) || { paymentMethod, orderCount: 0, orderAmount: 0 };
    payment.orderCount += 1;
    payment.orderAmount += orderAmount;
    paymentMap.set(paymentMethod, payment);

    const items = cafe24OrderItems(order);
    for (const item of items) {
      const productName = item.product_name || item.productName || item.product_name_default || item.name || "상품명 없음";
      const productNo = item.product_no || item.productNo || item.product_code || "";
      const qty = cafe24ItemQuantity(item);
      const amount = cafe24ItemAmount(item, qty);
      itemCount += 1;
      quantity += qty;
      itemAmount += amount;
      const key = productName || productNo || "상품명 없음";
      const product = productMap.get(key) || { productName: key, productNo, quantity: 0, itemAmount: 0, itemCount: 0 };
      product.quantity += qty;
      product.itemAmount += amount;
      product.itemCount += 1;
      productMap.set(key, product);
    }
  }

  const orderAmount = activeOrders.reduce((total, order) => total + cafe24OrderAmount(order), 0);
  return {
    totals: {
      orderCount: activeOrders.length,
      rawOrderCount: orders.length,
      excludedOrderCount,
      itemCount,
      quantity,
      orderAmount,
      grossOrderAmount,
      initialOrderAmount,
      itemAmount,
      averageOrderAmount: activeOrders.length ? Math.round(orderAmount / activeOrders.length) : 0
    },
    topProducts: [...productMap.values()].sort((left, right) => right.itemAmount - left.itemAmount).slice(0, 50),
    paymentMethods: [...paymentMap.values()].sort((left, right) => right.orderAmount - left.orderAmount)
  };
}

// Brand Intelligence SKU → Orders가 기존 /api/cafe24/orders 응답을 그대로 재사용할 수
// 있도록, 서버의 canonical 취소/환불·item 금액 규칙으로만 SKU별 주문 행을 덧붙인다.
// productNo exact 외의 이름/fuzzy 매칭은 하지 않는다.
function buildCafe24SkuOrderRows(orders = []) {
  const rows = new Map();
  for (const order of orders) {
    if (isCafe24CanceledOrRefunded(order)) continue;
    const orderId = String(order?.order_id || order?.orderId || "").trim();
    if (!orderId) continue;
    const date = trustedCafe24OrderDate(order);
    for (const item of cafe24OrderItems(order)) {
      if (isCafe24CanceledItem(item)) continue;
      const productNo = String(item?.product_no || item?.productNo || "").trim();
      if (!productNo) continue;
      const quantity = cafe24ItemQuantity(item);
      const key = `${orderId}:${productNo}`;
      const current = rows.get(key) || {
        id: orderId,
        date,
        clientName: order?.billing_name || order?.member_name || order?.member_id || order?.member_email || "",
        clientType: null,
        quantity: 0,
        amount: 0,
        status: "",
        productNo,
        productCode: item?.product_code || item?.productCode || "",
        productName: item?.product_name || item?.productName || ""
      };
      current.quantity += quantity;
      current.amount += cafe24ItemAmount(item, quantity);
      const status = String(item?.status_text || item?.statusText || item?.status_code || order?.status_text || order?.order_status || order?.status || "").trim();
      if (status && !current.status.split(" · ").includes(status)) current.status = current.status ? `${current.status} · ${status}` : status;
      rows.set(key, current);
    }
  }
  return [...rows.values()];
}

function computeCafe24OrderTotals(orders = []) {
  const paymentMap = new Map();
  let paidAmount = 0;
  for (const order of orders) {
    const paymentMethod = normalizeCafe24PaymentMethod(order);
    const orderAmount = cafe24OrderAmount(order);
    paidAmount += orderAmount;
    const payment = paymentMap.get(paymentMethod) || { paymentMethod, orderCount: 0, orderAmount: 0 };
    payment.orderCount += 1;
    payment.orderAmount += orderAmount;
    paymentMap.set(paymentMethod, payment);
  }
  return {
    paidAmount,
    paymentMethods: [...paymentMap.values()].sort((left, right) => right.orderAmount - left.orderAmount)
  };
}

// canonicalOrders(= computeCafe24OrderTotals에 넘기는 것과 동일한, 이미 취소/환불·미매칭
// 주문이 제외된 배열)를 trustedCafe24OrderDate() 기준으로 날짜별로 묶는다. 금액은
// cafe24OrderAmount()를 그대로 재사용하므로 sum(dailySales[].paidAmount)는 항상
// computeCafe24OrderTotals(orders).paidAmount와 동일하고, sum(dailySales[].orderCount)는
// 항상 orders.length(= canonical orderCount)와 동일하다 — 새로운 계산 정책이 아니라
// 기존 결과를 날짜 단위로 재배열한 것뿐이다.
function cafe24CanonicalDailySales(orders = []) {
  const byDate = new Map();
  let unresolvedDateOrderCount = 0;
  for (const order of orders) {
    const date = trustedCafe24OrderDate(order);
    if (!date) {
      unresolvedDateOrderCount += 1;
      continue;
    }
    const orderAmount = cafe24OrderAmount(order);
    const entry = byDate.get(date) || { date, paidAmount: 0, orderCount: 0 };
    entry.paidAmount += orderAmount;
    entry.orderCount += 1;
    byDate.set(date, entry);
  }
  return {
    dailySales: [...byDate.values()].sort((left, right) => left.date.localeCompare(right.date)),
    unresolvedDateOrderCount
  };
}

// STEP19-C(2026-07-27): cafe24OrderAmount/firstCafe24Money*/isCafe24StoredValuePayment/
// isCafe24CanceledItem/hasCafe24ActiveOrderItems/cafe24ShippingFee/cafe24GrossOrderAmount/
// cafe24InitialOrderAmount/parseCafe24Money/isCafe24CanceledOrRefunded/
// normalizeCafe24PaymentMethod/cafe24OrderItems/cafe24ItemQuantity/cafe24ItemAmount는
// scripts/cafe24-order-amount.mjs로 이동(로직 변경 없음, intelligence-service.mjs와
// 공유하기 위함). 파일 상단 import 참고.

// ============================================================================
// Product Dashboard v1 (Sales 탭 확장) — Cafe24 Orders + Products 기반.
// mall.read_product 스코프 하나만 필요. Product Sales Report(mall.read_salesreport)는
// v1에서 사용하지 않음. 상품별 ROAS는 만들지 않고, Meta 광고비/ROAS는 기간 참고치로만
// 별도 표시한다. 기존 fetchCafe24Orders/buildMetaAdsSummaryWithCache 등 기존 로직은
// 전혀 건드리지 않고, 아래는 전부 새로 추가되는 함수/라우트다.
// ============================================================================

function isCafe24InsufficientScope(error) {
  const status = Number(error?.status || 0);
  const message = String(error?.message || "").toLowerCase();
  const code = String(error?.body?.error?.code ?? error?.body?.error_code ?? "").toLowerCase();
  return status === 403 || message.includes("insufficient_scope") || message.includes("permission necessary") || code === "403";
}

const CAFE24_PRODUCT_SCOPE_MESSAGE = "Cafe24 상품 데이터 접근 권한이 부족합니다. Cafe24 개발자센터에서 mall.read_product 스코프를 추가한 뒤 OAuth 재인증을 진행해주세요.";

async function fetchCafe24ProductList(options = {}) {
  const limit = Math.min(Number(options.limit || 60) || 60, 200);
  const pageSize = Math.min(100, limit);
  const products = [];
  for (let offset = 0; offset < limit; offset += pageSize) {
    const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/products`);
    url.searchParams.set("limit", String(Math.min(pageSize, limit - offset)));
    url.searchParams.set("offset", String(offset));
    const body = await cafe24FetchJson(url);
    if (body.error) throw body.error;
    const page = body.products || [];
    products.push(...page);
    if (page.length < pageSize) break;
  }
  return products;
}

// Cafe24 전체 상품 카탈로그를 페이지 단위로 읽는다.
// display/selling 상태로 필터링하지 않는다.
// 전체 페이지 순회는 호출하는 로컬 스크립트가 담당해 Render 장시간 요청을 피한다.
async function fetchCafe24FullProductCatalog(options = {}) {
  const limit = Math.max(1, Math.min(100, Number(options.limit) || 100));
  const offset = Math.max(0, Number(options.offset) || 0);
  const sinceProductNo = options.sinceProductNo === null ||
    options.sinceProductNo === undefined
    ? null
    : Math.max(0, Number(options.sinceProductNo) || 0);

  if (env.CAFE24_PROXY_BASE_URL) {
    const base = env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "");
    const url = new URL(`${base}/api/cafe24/products/full-catalog`);
    url.searchParams.set("limit", String(limit));

    if (sinceProductNo !== null) {
      url.searchParams.set("since_product_no", String(sinceProductNo));
    } else {
      url.searchParams.set("offset", String(offset));
    }

    const response = await fetch(url, { headers: cafe24ProxyHeaders() });
    const text = await response.text();

    let body;
    try {
      body = JSON.parse(text);
    } catch {
      const error = new Error(
        `Cafe24 full catalog proxy가 JSON이 아닌 응답을 보냈습니다: ${response.status}`
      );
      error.status = response.status;
      throw error;
    }

    if (!response.ok || body.error) {
      const error = new Error(
        body.error || body.message || `Cafe24 full catalog proxy error ${response.status}`
      );
      error.status = response.status;
      error.body = body;
      throw error;
    }

    return body.products || [];
  }

  const url = new URL(
    `https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/products`
  );
  url.searchParams.set("limit", String(limit));

  if (sinceProductNo !== null) {
    url.searchParams.set("since_product_no", String(sinceProductNo));
  } else {
    url.searchParams.set("offset", String(offset));
  }

  const body = await cafe24FetchJson(url);
  if (body.error) throw body.error;

  return body.products || [];
}

async function fetchCafe24BrandList() {
  if (env.CAFE24_PROXY_BASE_URL) {
    const base = env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "");
    const url = new URL(`${base}/api/cafe24/brands`);
    const response = await fetch(url, { headers: cafe24ProxyHeaders() });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      const error = new Error(`Cafe24 brands proxy가 JSON이 아닌 응답을 보냈습니다: ${response.status}`);
      error.status = response.status;
      throw error;
    }
    if (!response.ok || body.error) {
      const error = new Error(body.error || body.message || `Cafe24 brands proxy error ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body.brands || [];
  }

  const brands = [];
  const pageSize = 100;
  for (let offset = 0; ; offset += pageSize) {
    const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/brands`);
    url.searchParams.set("limit", String(pageSize));
    url.searchParams.set("offset", String(offset));
    const body = await cafe24FetchJson(url);
    if (body.error) throw body.error;
    const page = body.brands || [];
    brands.push(...page);
    if (page.length < pageSize) break;
  }
  return brands;
}

// STEP64-5: Promotion Intelligence Source Integration. fetchCafe24BrandList()와 완전히
// 동일한 이중 경로 패턴(Proxy 우선, 없으면 direct mode)을 그대로 따른다 — 별도 credential
// 체계를 만들지 않고 기존 cafe24ProxyHeaders()/cafe24FetchJson()/ensureCafe24AccessToken()을
// 재사용한다. Proxy 쪽에 /api/cafe24/categories, /api/cafe24/benefits 라우트가 아직 없으면
// (이번 STEP 실측 결과 404) 이 함수는 그대로 에러를 던진다 — Proxy 배포 전까지는 정상이다.
async function fetchCafe24CategoryList() {
  if (env.CAFE24_PROXY_BASE_URL) {
    const base = env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "");
    const url = new URL(`${base}/api/cafe24/categories`);
    const response = await fetch(url, { headers: cafe24ProxyHeaders() });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      const error = new Error(`Cafe24 categories proxy가 JSON이 아닌 응답을 보냈습니다: ${response.status}`);
      error.status = response.status;
      throw error;
    }
    if (!response.ok || body.error) {
      const error = new Error(body.error || body.message || `Cafe24 categories proxy error ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body.categories || [];
  }

  const categories = [];
  const pageSize = 100;
  for (let offset = 0; ; offset += pageSize) {
    const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/categories`);
    url.searchParams.set("limit", String(pageSize));
    url.searchParams.set("offset", String(offset));
    const body = await cafe24FetchJson(url);
    if (body.error) throw body.error;
    const page = body.categories || [];
    categories.push(...page);
    if (page.length < pageSize) break;
  }
  return categories;
}

// COUPON DIRECTOR: direct Cafe24 GET through the existing token/refresh path (cafe24FetchJson). Proxy-mode
// instances hold no token, so they refuse instead of reporting an empty result.
// STEP 07: one Cafe24 write, no retry (cafe24FetchJson retries 429 and is GET-only by design). A network error or
// timeout throws so the gateway reports "uncertain"; any HTTP answer is returned as { status, body }.
async function cafe24CouponWrite(method, path, body) {
  await ensureCafe24AccessToken();
  const url = `https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin${path}`;
  // STEP 07-C: only this write path pins the docs version it was built from (COUPON_WRITE_API_VERSION, default 2026-06-01);
  // the global CAFE24_API_VERSION used by orders, products and analytics is unchanged.
  const headers = { ...cafe24OrdersHeaders(url), "X-Cafe24-Api-Version": couponWriteApiVersion(env) };
  const response = await fetch(url, { method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const text = await response.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = { message: text.slice(0, 200) }; }
  return { status: response.status, body: parsed };
}

async function cafe24CouponGet(path, params = {}) {
  if (env.CAFE24_PROXY_BASE_URL || !env.CAFE24_MALL_ID) throw Object.assign(new Error("Coupon reads run on the token-holding instance only"), { status: 503 });
  const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const body = await cafe24FetchJson(url);
  if (body.error) throw body.error;
  return body;
}

// PART B 지시대로 필드명을 추측해 normalization하지 않는다 — Cafe24가 실제로 반환하는
// body.benefits 원본 배열을 그대로 반환한다(가공은 diagnoseCafe24PromotionSourceAccess에서
// 원본 필드를 그대로 노출하는 방식으로만 수행).
async function fetchCafe24BenefitList() {
  if (env.CAFE24_PROXY_BASE_URL) {
    const base = env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "");
    const url = new URL(`${base}/api/cafe24/benefits`);
    const response = await fetch(url, { headers: cafe24ProxyHeaders() });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      const error = new Error(`Cafe24 benefits proxy가 JSON이 아닌 응답을 보냈습니다: ${response.status}`);
      error.status = response.status;
      throw error;
    }
    if (!response.ok || body.error) {
      const error = new Error(body.error || body.message || `Cafe24 benefits proxy error ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body.benefits || [];
  }

  const benefits = [];
  const pageSize = 100;
  for (let offset = 0; ; offset += pageSize) {
    const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/benefits`);
    url.searchParams.set("limit", String(pageSize));
    url.searchParams.set("offset", String(offset));
    const body = await cafe24FetchJson(url);
    if (body.error) throw body.error;
    const page = body.benefits || [];
    benefits.push(...page);
    if (page.length < pageSize) break;
  }
  return benefits;
}

// Category/Benefits Source가 실제로 연결됐는지 진단하는 읽기 전용 함수. Promotion UI/Master는
// 만들지 않고, 원본 Cafe24 응답을 그대로 노출하는 runtime derived 진단 결과만 반환한다.
async function diagnoseCafe24PromotionSourceAccess() {
  const result = {
    mode: env.CAFE24_PROXY_BASE_URL ? "proxy" : "direct",
    category: { ok: false, count: 0, error: null, onlineGarage: null },
    benefit: { ok: false, count: 0, error: null, namedMatches: [] }
  };

  try {
    const categories = await fetchCafe24CategoryList();
    result.category.ok = true;
    result.category.count = categories.length;
    const onlineGarage = categories.find((c) => {
      const name = String(c.category_name || c.name || "").toUpperCase();
      return name.includes("ONLINE GARAGE") || name.includes("ONLINE") && name.includes("GARAGE");
    });
    result.category.onlineGarage = onlineGarage
      ? { category_no: onlineGarage.category_no ?? null, category_name: onlineGarage.category_name || onlineGarage.name || null }
      : null;
  } catch (error) {
    result.category.error = { status: error.status || null, message: safeErrorMessage(error) };
  }

  try {
    const benefits = await fetchCafe24BenefitList();
    result.benefit.ok = true;
    result.benefit.count = benefits.length;
    const wanted = ["REMAGINE", "SANKUANZ", "TOGA", "YORI", "SRVC", "IYM"];
    result.benefit.namedMatches = benefits
      .filter((b) => {
        const name = String(b.benefit_name || b.name || "").toUpperCase();
        return wanted.some((w) => name.includes(w));
      })
      .map((b) => b);
  } catch (error) {
    result.benefit.error = { status: error.status || null, message: safeErrorMessage(error) };
  }

  return result;
}

async function fetchCafe24ManufacturerList() {
  const manufacturers = [];
  const pageSize = 100;
  for (let offset = 0; ; offset += pageSize) {
    const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/manufacturers`);
    url.searchParams.set("limit", String(pageSize));
    url.searchParams.set("offset", String(offset));
    const body = await cafe24FetchJson(url);
    if (body.error) throw body.error;
    const page = body.manufacturers || [];
    manufacturers.push(...page.map((item) => ({
      manufacturer_code: String(item.manufacturer_code || "").trim(),
      manufacturer_name: String(item.manufacturer_name || "").trim()
    })).filter((item) => item.manufacturer_code));
    if (page.length < pageSize) break;
  }
  return manufacturers;
}

async function fetchCafe24ProductDetail(productNo, options = {}) {
  if (env.CAFE24_PROXY_BASE_URL) {
    const base = env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "");
    const url = new URL(`${base}/api/cafe24/products/${encodeURIComponent(productNo)}`);
    const response = await fetch(url, { headers: cafe24ProxyHeaders(), signal: options.signal });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      const error = new Error(`Cafe24 product proxy가 JSON이 아닌 응답을 보냈습니다: ${response.status}`);
      error.status = response.status;
      throw error;
    }
    if (!response.ok || body.error) {
      const error = new Error(body.error || body.message || `Cafe24 product proxy error ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body.product || {};
  }
  const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/products/${productNo}`);
  const body = await cafe24FetchJson(url, options);
  if (body.error) throw body.error;
  return body.product || {};
}

// Shopping tags: per-option sellability of one product (see toTagCafe24View). Raw detail + variants, not
// fetchCafe24ProductCatalogRow: its row reads display_soldout as sold out and swallows read errors.
// Proxy mode (local runner): the Render service owns the Cafe24 token, so ask its same route.
// Bounded wait (stock checks run right before a scheduled publish): 20 s per product, 429 back-off included.
async function fetchTagCafe24View(productNo, options = {}) {
  const signal = options.signal ? AbortSignal.any([AbortSignal.timeout(20_000), options.signal]) : AbortSignal.timeout(20_000);
  if (env.CAFE24_PROXY_BASE_URL) {
    const response = await fetch(`${env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "")}/api/instagram-product-tags/cafe24/${encodeURIComponent(productNo)}`, { headers: cafe24ProxyHeaders(), signal });
    const body = await response.json().catch(() => null);
    // Only a tag view for this product passes; anything else (non-OK, non-JSON, null, error body) is a 502.
    if (response.ok && body && Number(body.productNo) === Number(productNo) && Array.isArray(body.options)) return body;
    throw Object.assign(new Error(typeof body?.error === "string" ? body.error : `Cafe24 proxy error ${response.status}`), { status: 502 });
  }
  const [detail, variants] = await Promise.all([fetchCafe24ProductDetail(Number(productNo), { signal }), fetchCafe24ProductVariantsWithInventory(Number(productNo), { signal })]);
  return toTagCafe24View(detail, variants);
}

async function fetchCafe24ProductDiscountPrice(productNo) {
  if (env.CAFE24_PROXY_BASE_URL) {
    const base = env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "");
    const url = new URL(`${base}/api/cafe24/products/${encodeURIComponent(productNo)}/discountprice`);
    const response = await fetch(url, { headers: cafe24ProxyHeaders() });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      const error = new Error(`Cafe24 discountprice proxy가 JSON이 아닌 응답을 보냈습니다: ${response.status}`);
      error.status = response.status;
      throw error;
    }
    if (!response.ok || body.error) {
      const error = new Error(body.error || body.message || `Cafe24 discountprice proxy error ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body.discountprice ?? body.discountprices ?? body;
  }

  const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/products/${encodeURIComponent(productNo)}/discountprice`);
  const body = await cafe24FetchJson(url);
  if (body.error) throw body.error;
  return body.discountprice ?? body.discountprices ?? body;
}


async function fetchCafe24ProductVariantsWithInventory(productNo, options = {}) {
  const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/products/${productNo}/variants`);
  url.searchParams.set("limit", "100");
  url.searchParams.set("embed", "inventories");
  const body = await cafe24FetchJson(url, options);
  if (body.error) throw body.error;
  return body.variants || [];
}

function firstCafe24Inventory(variant = {}) {
  const raw = variant.inventories ?? variant.inventory ?? null;
  if (!raw) return {};
  return Array.isArray(raw) ? raw[0] || {} : raw;
}

function normalizeCafe24ProductRow(item = {}, detail = {}, variants = []) {
  const merged = { ...item, ...detail };
  const options = variants.map((variant) => {
    const inv = firstCafe24Inventory(variant);
    return {
      variantCode: variant.variant_code || "",
      optionSummary: (variant.options || []).map((option) => `${option.name}:${option.value}`).join(", "),
      quantity: Number(inv.quantity ?? variant.quantity ?? 0),
      soldOut: String(inv.display_soldout ?? variant.sold_out ?? "F").toUpperCase() === "T"
    };
  });
  const inventoryQuantity = options.reduce((total, option) => total + (Number.isFinite(option.quantity) ? option.quantity : 0), 0);
  const soldOut = options.length > 0
    ? options.every((option) => option.soldOut || option.quantity <= 0)
    : String(merged.sold_out || "F").toUpperCase() === "T";
  return {
    productNo: merged.product_no,
    productCode: merged.product_code || merged.custom_product_code || "",
    productName: merged.product_name || merged.eng_product_name || "상품명 없음",
    brand: merged.brand_code || merged.brand || "",
    manufacturer_code: merged.manufacturer_code || "",
    categoryNos: (merged.category || []).map((category) => category.category_no).filter((no) => no !== undefined),
    mainImage: merged.list_image || merged.small_image || merged.tiny_image || merged.detail_image || "",
    display: merged.display || "F",
    selling: merged.selling || "F",
    createdDate: merged.created_date || merged.regist_date || null,
    options,
    inventoryQuantity,
    soldOut
  };
}

// ============================================================================
// (2026-07-10 상품 Join 구조 개선) 카탈로그 캐시 공통 헬퍼.
// - TTL: 기본 6시간. 지나면 Dashboard는 기존 캐시를 즉시 쓰고 백그라운드에서만 갱신한다.
// - 저장은 항상 tmp 파일에 쓴 뒤 rename하는 atomic 방식만 사용한다.
// - 주문에 등장한 product_no 중 캐시에 없는 것만 추가 조회해 병합한다(온디맨드).
// ============================================================================
const CAFE24_CATALOG_TTL_MS = Math.max(60000, Number(env.CAFE24_CATALOG_TTL_MS || 6 * 60 * 60 * 1000));
const CAFE24_PRODUCT_FETCH_CONCURRENCY = 3;
const cafe24ProductCatalogFile = () => join(workDir, "cafe24-product-catalog.json");
const productSalesHistoryFile = () => join(workDir, "product-sales-history.json");
const brandMasterFile = () => join(workDir, "brand-master.json");
const brandSourcingMasterFile = () => join(workDir, "brand-sourcing-master.json");
const productBrandMapFile = () => join(workDir, "product-brand-map.json");
const monthlyWorkDataPathPattern = RENDER_SNAPSHOT_MONTHLY_PATTERN;
export const isAllowedWorkDataUploadPath = isAllowedRenderSnapshotPath;

async function uploadWorkDataFiles(payload) {
  const files = Array.isArray(payload?.files) ? payload.files : [];
  if (!files.length) throw Object.assign(new Error("files가 필요합니다."), { status: 400 });
  const overwrite = payload?.overwrite === true;
  const seen = new Set();
  const prepared = files.map((file) => {
    const relativePath = String(file?.relativePath || "").trim();
    if (!isAllowedWorkDataUploadPath(relativePath)) {
      throw Object.assign(new Error(`허용되지 않은 work 데이터 경로입니다: ${relativePath}`), { status: 400 });
    }
    if (seen.has(relativePath)) {
      throw Object.assign(new Error(`중복된 work 데이터 경로입니다: ${relativePath}`), { status: 400 });
    }
    seen.add(relativePath);
    const jsonText = String(file?.jsonText || "");
    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      throw Object.assign(new Error(`JSON 파싱 실패: ${relativePath}`), { status: 400 });
    }
    if (relativePath.startsWith("ecount-sales/") || relativePath.startsWith("monthly/")) {
      const expectedMonth = relativePath.match(monthlyWorkDataPathPattern)?.[1];
      if (parsed?.month !== expectedMonth) throw Object.assign(new Error(`월 데이터 month 불일치: ${relativePath}`), { status: 400 });
    } else if (relativePath.endsWith("/latest.json") && !Array.isArray(parsed)) {
      throw Object.assign(new Error(`ECOUNT inventory latest 형식 오류: ${relativePath}`), { status: 400 });
    } else if (relativePath.endsWith("/diagnostic.json") && (!parsed || typeof parsed !== "object" || Array.isArray(parsed))) {
      throw Object.assign(new Error(`ECOUNT inventory diagnostic 형식 오류: ${relativePath}`), { status: 400 });
    } else if (relativePath === PRODUCT_MASTER_FILE && productMasterProblem(parsed)) {
      throw Object.assign(new Error(`ECOUNT product master 형식 오류: ${productMasterProblem(parsed)}`), { status: 400 });
    }
    const target = resolve(workDir, ...relativePath.split("/"));
    if (!target.startsWith(`${workDir}${sep}`)) throw Object.assign(new Error(`work 경로 밖에는 저장할 수 없습니다: ${relativePath}`), { status: 400 });
    return {
      relativePath,
      jsonText,
      target
    };
  });

  bindEcountInventoryUpload(prepared);
  const conflicts = prepared.filter((file) => existsSync(file.target)).map((file) => file.relativePath);
  if (conflicts.length && !overwrite) {
    throw Object.assign(new Error(`기존 work 데이터가 있어 업로드를 중단합니다: ${conflicts.join(", ")}`), { status: 409 });
  }

  const staged = [];
  const created = [];
  try {
    for (const file of prepared) {
      await mkdir(dirname(file.target), { recursive: true });
      file.temp = `${file.target}.tmp-${process.pid}-${randomUUID()}`;
      await writeFile(file.temp, file.jsonText);
      staged.push(file);
    }
    for (const file of staged) {
      if (overwrite) {
        await rename(file.temp, file.target);
      } else {
        await link(file.temp, file.target);
        await unlink(file.temp);
        created.push(file.target);
      }
    }
  } catch (error) {
    await Promise.all(staged.map((file) => unlink(file.temp).catch(() => {})));
    if (!overwrite) await Promise.all(created.map((file) => unlink(file).catch(() => {})));
    throw error;
  }

  return {
    ok: true,
    overwrite,
    uploaded: prepared.map((file) => file.relativePath)
  };
}

async function writeJsonAtomic(file, data) {
  await mkdir(workDir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(tmp, JSON.stringify(data, null, 2));
  await rename(tmp, file);
}

function suggestBrandNameFromProductName(productName) {
  const match = String(productName || "").match(/^\s*\[([^\]:\]]+)(?:\s*:\s*([^\]]+))?\]/);
  return normalizeBrandName(match?.[2] || match?.[1] || "");
}

async function loadCurrentPendingBrandSources(recentReview = null, month = currentMonth()) {
  const sources = await loadPendingBrandSources(workDir, month);
  const seed = await readBrandSeedProducts();
  return { ...sources, recentReview, products: seed.products.map(product => ({ ...product, brand_code: productBrandCode(product) })), cafe24Brands: await fetchCafe24BrandList(),
    provenance: { ...sources.provenance, productSource: seed.source, productCount: seed.products.length, cafe24BrandsFetchedAt: new Date().toISOString() } };
}

// Code-reuse identity metadata (scripts/cafe24-code-reuse.mjs) is additive: kept only when present
// and valid, so saves never drop it and legacy entries are unchanged.
function identityMetadataFields(entry) {
  if (entry.identityCode === undefined && entry.externalCodes === undefined && entry.formerCodes === undefined) return {};
  try {
    const meta = parseIdentityMetadata(entry);
    return {
      ...(entry.identityCode !== undefined ? { identityCode: meta.identityCode } : {}),
      ...(entry.externalCodes !== undefined ? { externalCodes: meta.externalCodes } : {}),
      ...(entry.formerCodes !== undefined ? { formerCodes: meta.formerCodes } : {})
    };
  } catch {
    return {};
  }
}

function normalizeBrandMasterEntry(entry = {}, fallbackCode = "") {
  const brand_code = normalizeBrandCode(entry.brand_code || fallbackCode);
  if (!brand_code) return null;
  return {
    brand_code,
    brand_name: normalizeBrandName(entry.brand_name),
    name_aliases: parseBrandAliases(entry.name_aliases),
    instagram_tag: normalizeBrandName(entry.instagram_tag),
    active: entry.active === undefined ? true : Boolean(entry.active),
    nameSource: entry.nameSource === "confirmed" ? "confirmed" : "suggested",
    ...(entry.supersededBy?.brandCode && entry.supersededBy?.effectiveMonth ? { supersededBy: { brandCode: entry.supersededBy.brandCode, effectiveMonth: entry.supersededBy.effectiveMonth } } : {}),
    ...(Array.isArray(entry.sourceCafe24Codes) ? { sourceCafe24Codes: entry.sourceCafe24Codes.map(normalizeBrandCode).filter(Boolean) } : {}),
    ...identityMetadataFields(entry)
  };
}

function brandMasterEntriesToMap(entries = []) {
  const map = new Map();
  for (const entry of entries) {
    const normalized = normalizeBrandMasterEntry(entry);
    if (normalized) map.set(normalized.brand_code, normalized);
  }
  return map;
}

async function readBrandMasterFile() {
  const file = brandMasterFile();
  if (!existsSync(file)) return { updatedAt: null, brands: [] };
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    const brands = Array.isArray(parsed) ? parsed : Array.isArray(parsed.brands) ? parsed.brands : [];
    return {
      updatedAt: parsed.updatedAt || null,
      brands: brands.map((entry) => normalizeBrandMasterEntry(entry)).filter(Boolean)
    };
  } catch (error) {
    await logApiError("brand_master_read", error, { file });
    throw Object.assign(new Error(`Brand Master source failure: ${safeErrorMessage(error)}`), { status: 500, cause: error });
  }
}

async function readBrandSourcingMaster() {
  try {
    const parsed = JSON.parse(await readFile(brandSourcingMasterFile(), "utf8"));
    return new Map((parsed.brands || []).map((brand) => [brand.brand_code, brand.sourcing_type]));
  } catch {
    return new Map();
  }
}

async function writeBrandMasterFile(brands) {
  const normalized = brands
    .map((entry) => normalizeBrandMasterEntry(entry))
    .filter(Boolean)
    .sort((left, right) => left.brand_code.localeCompare(right.brand_code));
  await writeJsonAtomic(brandMasterFile(), {
    updatedAt: new Date().toISOString(),
    brands: normalized
  });
  return normalized;
}

function extractProductsFromCatalogPayload(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.products)) return payload.products;
  if (Array.isArray(payload?.items)) return payload.items;
  if (payload?.products && typeof payload.products === "object") return Object.values(payload.products);
  return [];
}

async function readBrandSeedProducts() {
  const catalogFile = cafe24ProductCatalogFile();
  if (existsSync(catalogFile)) {
    try {
      const parsed = JSON.parse(await readFile(catalogFile, "utf8"));
      const products = extractProductsFromCatalogPayload(parsed);
      if (products.length) return { products, source: "cafe24-product-catalog" };
    } catch {
      // Fall through to the dashboard cache. A corrupt cache should not block seed generation.
    }
  }

  try {
    const files = (await fsReaddir(workDir))
      .filter((name) => /^product-dashboard-proxy-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .sort()
      .reverse();
    for (const file of files) {
      try {
        const parsed = JSON.parse(await readFile(join(workDir, file), "utf8"));
        if (Array.isArray(parsed.products) && parsed.products.length) {
          return { products: parsed.products, source: file };
        }
      } catch {
        // Ignore invalid dashboard caches and continue looking for a usable cache.
      }
    }
  } catch {
    // No readable work directory yet.
  }

  return { products: [], source: null };
}

function productBrandCode(product = {}) {
  return normalizeBrandCode(product.brand_code || product.brandCode || product.brand || product.mall_brand_code);
}

function productDisplayName(product = {}) {
  return product.product_name || product.productName || product.name || "";
}

function buildSuggestedBrandMaster(products = []) {
  const byCode = new Map();
  for (const product of products) {
    const brand_code = productBrandCode(product);
    if (brand_code === "B0000000") continue;
    if (!brand_code) continue;
    const bucket = byCode.get(brand_code) || { brand_code, productCount: 0, candidates: new Map() };
    bucket.productCount += 1;
    const candidate = suggestBrandNameFromProductName(productDisplayName(product));
    if (candidate) bucket.candidates.set(candidate, (bucket.candidates.get(candidate) || 0) + 1);
    byCode.set(brand_code, bucket);
  }

  return Array.from(byCode.values())
    .map((bucket) => {
      const candidates = Array.from(bucket.candidates.entries()).sort((left, right) => {
        if (right[1] !== left[1]) return right[1] - left[1];
        return left[0].localeCompare(right[0]);
      });
      return {
        brand_code: bucket.brand_code,
        brand_name: candidates[0]?.[0] || "",
        name_aliases: [],
        instagram_tag: "",
        active: true,
        nameSource: "suggested"
      };
    })
    .sort((left, right) => left.brand_code.localeCompare(right.brand_code));
}

async function readBrandMasterWithSeed() {
  // Compatibility response only: source detection belongs to explicit pending refresh.
  // Existing suggested entries and active flags are grandfathered, never rewritten here.
  const existing = await readBrandMasterFile();
  const seed = await readBrandSeedProducts();
  const brands = existing.brands;
  const withBrandCode = seed.products.filter((product) => productBrandCode(product)).length;
  const confirmedCount = brands.filter((brand) => brand.nameSource === "confirmed").length;
  return {
    ok: true,
    updatedAt: existing.updatedAt,
    source: "brand-master",
    seedSource: seed.source,
    brandCount: brands.length,
    suggestedCount: brands.length - confirmedCount,
    confirmedCount,
    brandCodeCoverage: {
      productCount: seed.products.length,
      withBrandCode,
      missingBrandCode: seed.products.length - withBrandCode
    },
    brands
  };
}

async function saveBrandMasterUpdates(updates = []) {
  return withPendingBrandWrite(async () => {
  const current = await readBrandMasterWithSeed();
  const map = brandMasterEntriesToMap(current.brands);

  for (const update of updates) {
    const brand_code = normalizeBrandCode(update.brand_code);
    if (!brand_code || !map.has(brand_code)) continue;
    const existing = map.get(brand_code);
    map.set(brand_code, {
      ...existing,
      brand_name: normalizeBrandName(update.brand_name),
      name_aliases: parseBrandAliases(update.name_aliases),
      instagram_tag: normalizeBrandName(update.instagram_tag),
      active: update.active === undefined ? existing.active : Boolean(update.active),
      nameSource: "confirmed"
    });
  }

  const brands = await writeBrandMasterFile(Array.from(map.values()));
  const confirmedCount = brands.filter((brand) => brand.nameSource === "confirmed").length;
  return {
    ok: true,
    saved: true,
    updatedAt: new Date().toISOString(),
    source: "brand-master",
    brandCount: brands.length,
    suggestedCount: brands.length - confirmedCount,
    confirmedCount,
    brands
  };
  });
}

async function readProductBrandMap() {
  const file = productBrandMapFile();
  if (!existsSync(file)) return { updatedAt: null, products: {}, negative: {} };
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return {
      updatedAt: parsed.updatedAt || null,
      products: parsed.products && typeof parsed.products === "object" ? parsed.products : {},
      negative: parsed.negative && typeof parsed.negative === "object" ? parsed.negative : {}
    };
  } catch {
    return { updatedAt: null, products: {}, negative: {} };
  }
}

async function writeProductBrandMap(productBrandMap) {
  await writeJsonAtomic(productBrandMapFile(), {
    updatedAt: new Date().toISOString(),
    products: productBrandMap.products || {},
    negative: productBrandMap.negative || {}
  });
}

function productBrandMapCode(productBrandMap, productNo) {
  const entry = productBrandMap?.products?.[String(productNo || "").trim()];
  if (!entry) return "";
  return normalizeBrandCode(typeof entry === "string" ? entry : entry.brand_code);
}

function isCafe24ProductNotFound(error) {
  const status = Number(error?.status || error?.statusCode || 0);
  const message = String(error?.message || "").toLowerCase();
  const code = String(error?.body?.error?.code ?? error?.body?.error_code ?? "").toLowerCase();
  return status === 404 || message.includes("not found") || message.includes("not_exist") || code === "404";
}

function collectMissingBrandMapProductNos(orders = [], catalog = [], productBrandMap = {}) {
  const catalogProductNos = new Set(catalog.map((product) => String(product.productNo || "")).filter(Boolean));
  const wanted = new Set();
  for (const order of orders) {
    if (isCafe24CanceledOrRefunded(order)) continue;
    for (const item of cafe24OrderItems(order)) {
      const productNo = String(item.product_no || item.productNo || "").trim();
      if (!productNo || catalogProductNos.has(productNo)) continue;
      if (productBrandMap.products?.[productNo] || productBrandMap.negative?.[productNo]) continue;
      wanted.add(productNo);
    }
  }
  return [...wanted];
}

async function backfillProductBrandMap(orders = [], catalog = []) {
  const productBrandMap = await readProductBrandMap();
  const targets = collectMissingBrandMapProductNos(orders, catalog, productBrandMap);
  const diagnostics = {
    targetCount: targets.length,
    successCount: 0,
    negativeCount: 0,
    failedCount: 0
  };
  if (!targets.length) return { productBrandMap, diagnostics };

  await mapWithConcurrency(targets, CAFE24_PRODUCT_FETCH_CONCURRENCY, async (productNo) => {
    try {
      const detail = await fetchCafe24ProductDetail(productNo);
      const brand_code = normalizeBrandCode(detail.brand_code || detail.brand || "");
      if (brand_code) {
        productBrandMap.products[productNo] = {
          brand_code,
          updatedAt: new Date().toISOString()
        };
        diagnostics.successCount += 1;
      } else {
        productBrandMap.negative[productNo] = {
          status: "missing_brand_code",
          updatedAt: new Date().toISOString()
        };
        diagnostics.negativeCount += 1;
      }
    } catch (error) {
      if (isCafe24ProductNotFound(error)) {
        productBrandMap.negative[productNo] = {
          status: "not_found",
          updatedAt: new Date().toISOString()
        };
        diagnostics.negativeCount += 1;
      } else {
        diagnostics.failedCount += 1;
        if (!diagnostics.firstFailure) {
          diagnostics.firstFailure = {
            productNo,
            status: error.status || null,
            message: safeErrorMessage(error)
          };
        }
      }
    }
  });

  if (diagnostics.successCount || diagnostics.negativeCount || !existsSync(productBrandMapFile())) await writeProductBrandMap(productBrandMap);
  return { productBrandMap, diagnostics };
}

function validIsoDateOrNull(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  const time = new Date(text).getTime();
  if (!Number.isFinite(time)) return null;
  return new Date(time).toISOString();
}

function maxIsoDate(left, right) {
  const leftIso = validIsoDateOrNull(left);
  const rightIso = validIsoDateOrNull(right);
  if (!leftIso) return rightIso;
  if (!rightIso) return leftIso;
  return rightIso > leftIso ? rightIso : leftIso;
}

function productSalesHistoryKey(product = {}) {
  if (product.productNo !== undefined && product.productNo !== null && String(product.productNo).trim()) return String(product.productNo);
  if (product.productCode) return String(product.productCode);
  return null;
}

async function readProductSalesHistoryCache() {
  const file = productSalesHistoryFile();
  if (!existsSync(file)) {
    return { updatedAt: null, seededFromOrderCaches: false, products: {} };
  }
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return {
      updatedAt: parsed.updatedAt || null,
      seededFromOrderCaches: Boolean(parsed.seededFromOrderCaches),
      seededAt: parsed.seededAt || null,
      products: parsed.products && typeof parsed.products === "object" ? parsed.products : {}
    };
  } catch {
    return { updatedAt: null, seededFromOrderCaches: false, products: {} };
  }
}

async function writeProductSalesHistoryCache(history) {
  await writeJsonAtomic(productSalesHistoryFile(), {
    updatedAt: new Date().toISOString(),
    seededFromOrderCaches: Boolean(history.seededFromOrderCaches),
    seededAt: history.seededAt || null,
    products: history.products || {}
  });
}

function mergeProductSalesHistoryDate(history, key, dateValue) {
  if (!key) return false;
  const nextDate = validIsoDateOrNull(dateValue);
  if (!nextDate) return false;
  const products = history.products || (history.products = {});
  const existing = products[key] || {};
  const merged = maxIsoDate(existing.lastSaleDate, nextDate);
  if (!merged || merged === existing.lastSaleDate) return false;
  products[key] = { ...existing, lastSaleDate: merged };
  return true;
}

function productHistoryLookupMaps(catalog = []) {
  const byNo = new Map();
  const byCode = new Map();
  for (const product of catalog) {
    const key = productSalesHistoryKey(product);
    if (!key) continue;
    if (product.productNo !== undefined && product.productNo !== null) byNo.set(String(product.productNo), key);
    if (product.productCode) byCode.set(String(product.productCode), key);
  }
  return { byNo, byCode };
}

function productHistoryKeyFromOrderItem(item = {}, maps = {}) {
  const productNo = item.product_no || item.productNo || "";
  const productCode = item.product_code || item.productCode || "";
  return (productNo && maps.byNo?.get(String(productNo))) || (productCode && maps.byCode?.get(String(productCode))) || null;
}

function cafe24OrderCacheFileName(name = "") {
  return /^(cafe24-orders|cafe24-proxy-orders|cafe24-csv-orders)-\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}\.json$/.test(name);
}

async function seedProductSalesHistoryFromOrderCaches(history, catalog = []) {
  if (history.seededFromOrderCaches) {
    return { scanned: false, scannedFiles: 0, updatedProducts: 0, skippedInvalidJson: 0 };
  }
  const maps = productHistoryLookupMaps(catalog);
  const files = (await readdirSafe(workDir)).filter(cafe24OrderCacheFileName).sort();
  let updatedProducts = 0;
  let skippedInvalidJson = 0;
  for (const fileName of files) {
    let cached;
    try {
      cached = JSON.parse(await readFile(join(workDir, fileName), "utf8"));
    } catch {
      skippedInvalidJson += 1;
      continue;
    }
    const orders = cached.orders || cached.data || [];
    for (const order of orders) {
      if (isCafe24CanceledOrRefunded(order)) continue;
      const orderDate = trustedCafe24OrderDate(order);
      if (!orderDate) continue;
      for (const item of cafe24OrderItems(order)) {
        const key = productHistoryKeyFromOrderItem(item, maps);
        if (mergeProductSalesHistoryDate(history, key, orderDate)) updatedProducts += 1;
      }
    }
  }
  history.seededFromOrderCaches = true;
  history.seededAt = new Date().toISOString();
  return { scanned: true, scannedFiles: files.length, updatedProducts, skippedInvalidJson };
}

function mergeCurrentSalesIntoProductHistory(history, salesByProduct = new Map()) {
  let updatedProducts = 0;
  for (const [key, sales] of salesByProduct.entries()) {
    if (mergeProductSalesHistoryDate(history, key, sales.lastSaleDate)) updatedProducts += 1;
  }
  return { updatedProducts };
}

// 동시성 실행은 기존 mapWithConcurrency() 헬퍼(Instagram 경로에서 사용 중)를 그대로 재사용한다.

async function readCafe24ProductCatalogCache() {
  const cacheFile = cafe24ProductCatalogFile();
  if (!existsSync(cacheFile)) return null;
  try {
    return JSON.parse(await readFile(cacheFile, "utf8"));
  } catch {
    return null;
  }
}

async function fetchCafe24ProductCatalogRow(item) {
  const productNo = item.product_no;
  let detail = {};
  let variants = [];
  try {
    detail = await fetchCafe24ProductDetail(productNo);
  } catch (error) {
    await logApiError("cafe24_product_detail", error, { productNo });
  }
  try {
    variants = await fetchCafe24ProductVariantsWithInventory(productNo);
  } catch (error) {
    await logApiError("cafe24_product_variants", error, { productNo });
  }
  return normalizeCafe24ProductRow(item, detail, variants);
}

async function buildCafe24ProductCatalog(options = {}) {
  const list = await fetchCafe24ProductList(options);
  // 상품별 detail+variants 조회를 동시성 3으로 병렬화한다. Cafe24 rate limit(초당 리필 2,
  // 버킷 40)을 넘지 않는 보수적 수준이고, 429가 나면 cafe24FetchJson이 지수 백오프로 최대
  // 3회까지 재시도한다(PHASE 5B: 넓은 기간 on-demand 보강 시 1회 재시도로는 부족함을 실측).
  const products = await mapWithConcurrency(list, CAFE24_PRODUCT_FETCH_CONCURRENCY, (item) => fetchCafe24ProductCatalogRow(item));
  // 전체 리빌드가 온디맨드로 병합된 옛 상품/negative cache를 지우지 않도록 이전 캐시와 병합한다.
  // 온디맨드 상품은 TTL 안쪽 것만 유지 — TTL이 지나면 다음 Dashboard 빌드에서 재조회돼 재고가 갱신된다.
  const previous = await readCafe24ProductCatalogCache();
  const listedNos = new Set(products.map((product) => String(product.productNo)));
  const now = Date.now();
  if (previous) {
    for (const old of previous.products || []) {
      if (!old.fetchedOnDemand || listedNos.has(String(old.productNo))) continue;
      const age = now - (Date.parse(old.onDemandSyncedAt || 0) || 0);
      const isStaleSchema = !old.manufacturer_code;
      if (!isStaleSchema && age < CAFE24_CATALOG_TTL_MS) products.push(old);
    }
  }
  const result = {
    ok: true,
    source: "cafe24_product_api",
    syncedAt: new Date().toISOString(),
    productCount: products.length,
    missingProducts: previous?.missingProducts || {},
    products
  };
  await writeJsonAtomic(cafe24ProductCatalogFile(), result);
  return result;
}

let cafe24CatalogRefreshInFlight = false;
function scheduleCafe24CatalogBackgroundRefresh(options = {}) {
  if (cafe24CatalogRefreshInFlight) return false;
  cafe24CatalogRefreshInFlight = true;
  (async () => {
    try {
      await buildCafe24ProductCatalog({ limit: options.limit });
    } catch (error) {
      await logApiError("cafe24_product_catalog", error, { stage: "background_ttl_refresh" });
    } finally {
      cafe24CatalogRefreshInFlight = false;
    }
  })();
  return true;
}

async function buildCafe24ProductCatalogWithCache(options = {}) {
  const readCache = readCafe24ProductCatalogCache;

  if (!options.refresh) {
    const cached = await readCache();
    if (cached) {
      // TTL 안이면 캐시 그대로. TTL이 지나도 사용자는 기다리지 않는다 — 기존 캐시를 즉시
      // 돌려주고 백그라운드에서 한 번만 전체 갱신을 돌린다. (2026-07-10 Cache TTL)
      const ageMs = Date.now() - (Date.parse(cached.syncedAt || 0) || 0);
      const decorated = decorateCachedSource(cached, "cafe24_product_api", "cached_first");
      decorated.cacheAgeMs = ageMs;
      decorated.ttlMs = CAFE24_CATALOG_TTL_MS;
      if (ageMs > CAFE24_CATALOG_TTL_MS) {
        decorated.staleRefreshTriggered = scheduleCafe24CatalogBackgroundRefresh(options);
      }
      return decorated;
    }
  }

  try {
    return await buildCafe24ProductCatalog(options);
  } catch (error) {
    await logApiError("cafe24_product_catalog", error, {});
    if (isCafe24InsufficientScope(error)) {
      return {
        ok: false,
        reason: "insufficient_scope",
        message: CAFE24_PRODUCT_SCOPE_MESSAGE,
        source: "cafe24_product_api",
        products: []
      };
    }
    const cached = await readCache();
    if (cached) {
      return {
        ...cached,
        source: cached.source?.endsWith("_cached") ? cached.source : `${cached.source || "cafe24_product_api"}_cached`,
        cacheMode: "fallback_after_error",
        cacheWarning: error.message
      };
    }
    throw error;
  }
}

// 주문에 등장했지만 카탈로그 캐시에 없는 product_no만 Cafe24에서 추가 조회해 캐시에 병합한다.
// 이미 캐시에 있는 상품은 절대 다시 조회하지 않고, 404(삭제/비공개)는 negative cache
// (missingProducts)에 기록해 TTL 동안 재조회하지 않는다. 읽기 전용 GET만 사용한다.
// (2026-07-10 상품 Join 구조 개선: Orders → product_no Set → Cache Lookup → 추가 조회 → Merge)
async function ensureCatalogCoversOrderProducts(catalogResult, orders = []) {
  const summary = {
    attempted: 0,
    added: 0,
    deletedOrPrivate: 0,
    failed: 0,
    addedProductNos: [],
    deletedProductNos: [],
    failedProductNos: []
  };
  if (!catalogResult || catalogResult.ok === false) return summary;
  if (!Array.isArray(catalogResult.products)) catalogResult.products = [];
  const products = catalogResult.products;
  const known = new Set(products.map((product) => String(product.productNo)));
  if (!catalogResult.missingProducts || typeof catalogResult.missingProducts !== "object") catalogResult.missingProducts = {};
  const negative = catalogResult.missingProducts;
  const now = Date.now();
  const wanted = new Set();
  for (const order of orders) {
    if (isCafe24CanceledOrRefunded(order)) continue;
    for (const item of cafe24OrderItems(order)) {
      const productNo = String(item.product_no || item.productNo || "").trim();
      if (!productNo || known.has(productNo) || wanted.has(productNo)) continue;
      const neg = negative[productNo];
      if (neg && now - (Date.parse(neg.checkedAt || 0) || 0) < CAFE24_CATALOG_TTL_MS) continue;
      wanted.add(productNo);
    }
  }
  if (!wanted.size) return summary;
  const productNos = [...wanted];
  summary.attempted = productNos.length;
  await mapWithConcurrency(productNos, CAFE24_PRODUCT_FETCH_CONCURRENCY, async (productNo) => {
    try {
      const detail = await fetchCafe24ProductDetail(productNo);
      let variants = [];
      try {
        variants = await fetchCafe24ProductVariantsWithInventory(productNo);
      } catch (variantError) {
        await logApiError("cafe24_product_variants", variantError, { productNo, stage: "on_demand" });
      }
      const row = normalizeCafe24ProductRow({ product_no: detail.product_no ?? Number(productNo) }, detail, variants);
      row.fetchedOnDemand = true;
      row.onDemandSyncedAt = new Date().toISOString();
      products.push(row);
      delete negative[productNo];
      summary.added += 1;
      summary.addedProductNos.push(productNo);
    } catch (error) {
      const status = Number(error?.status || error?.body?.error?.code || 0);
      if (status === 404) {
        negative[productNo] = { reason: "deleted_or_private", checkedAt: new Date().toISOString() };
        summary.deletedOrPrivate += 1;
        summary.deletedProductNos.push(productNo);
      } else {
        summary.failed += 1;
        summary.failedProductNos.push(productNo);
        await logApiError("cafe24_product_on_demand", error, { productNo });
      }
    }
  });
  if (summary.added || summary.deletedOrPrivate) {
    try {
      // 캐시 파일에는 decorate 필드(source 접미사, cacheMode 등)를 제외한 원형만 저장한다.
      const toSave = {
        ok: true,
        source: "cafe24_product_api",
        syncedAt: catalogResult.syncedAt || new Date().toISOString(),
        onDemandSyncedAt: new Date().toISOString(),
        productCount: products.length,
        missingProducts: negative,
        products
      };
      await writeJsonAtomic(cafe24ProductCatalogFile(), toSave);
      catalogResult.productCount = products.length;
    } catch (error) {
      await logApiError("cafe24_product_catalog_save", error, { stage: "on_demand_merge" });
    }
  }
  return summary;
}

const CAFE24_JOIN_REASON_LABELS = {
  missing_identifier: "상품번호 없음 (수기/개인결제 등)",
  deleted_or_private: "삭제되었거나 조회 불가한 상품",
  fetch_failed: "추가 조회 실패 (일시 오류)",
  not_in_catalog: "카탈로그 미동기화"
};

function matchCafe24OrdersToProducts(orders = [], catalog = [], context = {}) {
  const byNo = new Map();
  const byCode = new Map();
  for (const product of catalog) {
    if (product.productNo) byNo.set(String(product.productNo), product);
    if (product.productCode) byCode.set(String(product.productCode), product);
  }
  const negative = context.negativeProducts || {};
  const failed = new Set((context.failedProductNos || []).map(String));
  const salesByProduct = new Map();
  let orderCount = 0;
  let itemCount = 0;
  let matchedCount = 0;
  let unmatchedCount = 0;
  let unmatchedAmount = 0;
  const unmatchedItems = [];
  const reasonTotals = new Map();
  for (const order of orders) {
    if (isCafe24CanceledOrRefunded(order)) continue;
    orderCount += 1;
    for (const item of cafe24OrderItems(order)) {
      itemCount += 1;
      const quantity = cafe24ItemQuantity(item);
      const amount = cafe24ItemAmount(item, quantity);
      const productNo = item.product_no || item.productNo || "";
      const productCode = item.product_code || item.productCode || "";
      const product = (productNo && byNo.get(String(productNo))) || (productCode && byCode.get(String(productCode)));
      if (!product) {
        let reason = "not_in_catalog";
        if (!productNo && !productCode) reason = "missing_identifier";
        else if (negative[String(productNo)]) reason = "deleted_or_private";
        else if (failed.has(String(productNo))) reason = "fetch_failed";
        unmatchedCount += 1;
        unmatchedAmount += amount;
        const entry = reasonTotals.get(reason) || { reason, label: CAFE24_JOIN_REASON_LABELS[reason] || reason, count: 0, amount: 0 };
        entry.count += 1;
        entry.amount += amount;
        reasonTotals.set(reason, entry);
        if (unmatchedItems.length < 100) {
          unmatchedItems.push({
            productNo: productNo ? String(productNo) : null,
            productCode: productCode ? String(productCode) : null,
            variantCode: item.variant_code || item.variantCode || null,
            productName: item.product_name || item.productName || item.item_name || null,
            quantity,
            amount,
            reason
          });
        }
        continue;
      }
      matchedCount += 1;
      const key = product.productNo;
      const entry = salesByProduct.get(key) || { quantity: 0, amount: 0, orderIds: new Set(), lastSaleDate: null };
      entry.quantity += quantity;
      entry.amount += amount;
      const orderId = order.order_id || order.orderId || order.order_no || order.id || "";
      if (orderId) entry.orderIds.add(String(orderId));
      const orderDate = trustedCafe24OrderDate(order);
      if (orderDate && (!entry.lastSaleDate || orderDate > entry.lastSaleDate)) entry.lastSaleDate = orderDate;
      salesByProduct.set(key, entry);
    }
  }
  return {
    salesByProduct,
    unmatchedCount,
    unmatchedAmount,
    orderCount,
    itemCount,
    matchedCount,
    unmatchedItems,
    unmatchedReasons: [...reasonTotals.values()].sort((a, b) => b.amount - a.amount)
  };
}

// STEP63-4: Cafe24 brand_code(및 productBrandMap 백필)가 모두 실패했을 때만 호출되는
// 보조 조회다 — 이미 확정된 두 경로는 절대 재해석하지 않는다("기존 정확한 경로보다 새
// Pipeline이 우선하여 데이터를 악화시키면 안 된다"). Priority 1(work/product-registry.json
// verified:true+confirmed, cafe24ProductNo 매칭)만 채택한다: Priority 2(productName 기반)는
// STEP63-1 Confidence Contract상 항상 CANDIDATE이고, 여기서의 brand_code는 매출을 특정
// 브랜드 버킷에 귀속시키는 결정적 값이므로 사람 검토 없는 CANDIDATE로 새로 귀속시키지
// 않는다(STEP63-3의 Clients 적용과 동일 원칙 — Identity Resolution ≠ Revenue Calculation,
// 여기서도 매출 합산 로직 자체는 건드리지 않고 brand_code만 채운다).
function resolveOnlineProductBrandCode(product, productNo, productBrandMap, identityResolverContext) {
  const directCode = productBrandCode(product) || productBrandMapCode(productBrandMap, productNo);
  if (directCode) return approvedCafe24BrandCode(directCode, identityResolverContext?.brandMaster, identityResolverContext?.brandCodePeriod);
  if (!identityResolverContext) return "UNASSIGNED";
  const identity = resolveIdentity(
    { productName: productDisplayName(product), cafe24ProductNo: productNo },
    identityResolverContext
  );
  if (identity.resolved && identity.brand?.confidence === "VERIFIED") {
    return identity.brand.brandCode;
  }
  return "UNASSIGNED";
}

function aggregateCafe24BrandSalesByBrandCode(catalog = [], salesByProduct = new Map(), brandMasterResult = {}, productBrandMap = {}, manufacturerNameByCode = new Map(), identityResolverContext = null) {
  const masterMap = brandMasterEntriesToMap(brandMasterResult.brands || []);
  const brandBuckets = new Map();

  for (const product of catalog) {
    const productNo = product.productNo === undefined || product.productNo === null ? "" : String(product.productNo);
    if (!productNo) continue;
    const sales = salesByProduct.get(product.productNo) || salesByProduct.get(productNo);
    if (!sales) continue;

    const quantitySold = Number(sales.quantity || 0);
    const salesAmount = Number(sales.amount || 0);
    const orderIds = sales.orderIds instanceof Set ? sales.orderIds : new Set();
    const hasSales = quantitySold > 0 || salesAmount > 0 || orderIds.size > 0;
    if (!hasSales) continue;

    const brand_code = resolveOnlineProductBrandCode(product, productNo, productBrandMap, identityResolverContext);
    const master = masterMap.get(brand_code);
    const bucket = brandBuckets.get(brand_code) || {
      brand_code,
      brand_name: master?.brand_name || brand_code,
      manufacturer_code: "",
      salesAmount: 0,
      canonicalGrossAmount: 0,
      canonicalPaidAmount: 0,
      canonicalDiscountAmount: 0,
      quantitySold: 0,
      orderIds: new Set(),
      soldProductNos: new Set()
    };

    if (!bucket.manufacturer_code && product.manufacturer_code) {
      bucket.manufacturer_code = product.manufacturer_code;
    }
    bucket.salesAmount += salesAmount;
    bucket.canonicalGrossAmount += Number(sales.canonicalGrossAmount || 0);
    bucket.canonicalPaidAmount += Number(sales.canonicalPaidAmount || 0);
    bucket.canonicalDiscountAmount += Number(sales.canonicalDiscountAmount || 0);
    bucket.quantitySold += quantitySold;
    for (const orderId of orderIds) bucket.orderIds.add(orderId);
    bucket.soldProductNos.add(productNo);
    brandBuckets.set(brand_code, bucket);
  }

  return Array.from(brandBuckets.values())
    .map((bucket) => ({
      brand_code: bucket.brand_code,
      brand_name: bucket.brand_name || bucket.brand_code,
      manufacturer_code: bucket.manufacturer_code,
      manufacturer_name: manufacturerNameByCode.get(bucket.manufacturer_code) || "",
      salesAmount: bucket.salesAmount,
      sales: canonicalSalesObject(bucket.canonicalGrossAmount, bucket.canonicalPaidAmount, 0),
      quantitySold: bucket.quantitySold,
      orderCount: bucket.orderIds.size,
      soldProductCount: bucket.soldProductNos.size
    }))
    .sort((left, right) => {
      if (right.salesAmount !== left.salesAmount) return right.salesAmount - left.salesAmount;
      return left.brand_code.localeCompare(right.brand_code);
    });
}

function cafe24BrandSalesItemAmount(item = {}, quantity = 1) {
  const fixedAmount = firstCafe24Money([
    item.itemAmount,
    item.item_amount,
    item.total_item_amount
  ]);
  if (fixedAmount) return fixedAmount;
  const unitAmount = firstCafe24Money([
    item.actual_payment_amount,
    item.order_price_amount,
    item.product_price,
    item.price,
    item.salePrice,
    item.sale_price,
    item.supply_price
  ]);
  return unitAmount * quantity;
}

function cafe24ItemGrossAmount(item = {}, quantity = 1) {
  return firstCafe24Money([
    item.product_price,
    item.price,
    item.salePrice,
    item.sale_price,
    item.supply_price
  ]) * quantity;
}

function cafe24ItemDirectDiscountAmount(item = {}, quantity = 1) {
  const unitDiscount = [
    item.additional_discount_price,
    item.coupon_discount_price,
    item.market_discount_amount,
    item.app_item_discount_amount,
    item.item_discount_amount,
    item.product_discount_amount
  ].reduce((total, value) => total + firstCafe24Money([value]), 0);
  return Math.max(0, unitDiscount * quantity);
}

function canonicalSalesObject(grossAmount = 0, paidAmount = 0, shippingAmount = 0) {
  const gross = Math.round(Number(grossAmount || 0));
  const paid = Math.round(Number(paidAmount || 0));
  const discount = Math.round(gross - paid);
  return {
    grossAmount: gross,
    paidAmount: paid,
    discountAmount: discount,
    discountRate: gross > 0 ? Math.round((discount / gross) * 10000) / 100 : null,
    shippingAmount: Math.round(Number(shippingAmount || 0)),
    basis: "cafe24_product_price"
  };
}

function isPersonalPaymentBrandCode(code) {
  return String(code || "").trim() === "B0000000";
}

function isUnassignedBrandCode(code) {
  return String(code || "").trim().toUpperCase() === "UNASSIGNED";
}

function isExcludedFromBrandPerformance(code) {
  return isPersonalPaymentBrandCode(code);
}

export function allocateCanonicalPaidSalesForOrder(order = {}) {
  const activeItems = cafe24OrderItems(order)
    .filter((item) => !isCafe24CanceledItem(item))
    .map((item) => {
      const quantity = cafe24ItemQuantity(item);
      const grossAmount = cafe24ItemGrossAmount(item, quantity);
      const directDiscountAmount = Math.min(grossAmount, cafe24ItemDirectDiscountAmount(item, quantity));
      const directNetAmount = Math.max(0, grossAmount - directDiscountAmount);
      return { item, quantity, grossAmount, directDiscountAmount, directNetAmount };
    });
  const orderPaidAmount = cafe24OrderAmount(order);
  const shippingAmount = Math.min(orderPaidAmount, cafe24ShippingFee(order));
  const allocatablePaidAmount = Math.max(0, orderPaidAmount - shippingAmount);
  const totalDirectNetAmount = activeItems.reduce((total, row) => total + row.directNetAmount, 0);
  if (!activeItems.length) {
    return { activeItems: [], orderPaidAmount, shippingAmount, allocatedProductPaidAmount: 0, difference: orderPaidAmount - shippingAmount, matched: orderPaidAmount === shippingAmount };
  }
  // Weights: direct net; when every surviving item nets to 0 but money remains, surviving gross;
  // when gross is 0 too, the last surviving item takes it all. Claimed items are already filtered out.
  const totalGrossAmount = activeItems.reduce((total, row) => total + row.grossAmount, 0);
  const weightOf = totalDirectNetAmount > 0 ? (row) => row.directNetAmount
    : totalGrossAmount > 0 ? (row) => row.grossAmount
      : (row, index) => (index === activeItems.length - 1 ? 1 : 0);
  const totalWeight = activeItems.reduce((total, row, index) => total + weightOf(row, index), 0);
  let allocated = 0;
  activeItems.forEach((row, index) => {
    row.paidAmount = Math.round(allocatablePaidAmount * (weightOf(row, index) / totalWeight));
    allocated += row.paidAmount;
  });
  // Rounding residue goes to the largest-weight item (first on ties); a negative residue that would
  // push it below 0 carries to the next largest, so items stay >= 0 and the sum is exact.
  let residue = allocatablePaidAmount - allocated;
  const byWeight = activeItems.map((row, index) => index).sort((a, b) => weightOf(activeItems[b], b) - weightOf(activeItems[a], a));
  for (const index of byWeight) {
    if (residue === 0) break;
    const applied = Math.max(residue, -activeItems[index].paidAmount);
    activeItems[index].paidAmount += applied;
    residue -= applied;
  }
  const allocatedProductPaidAmount = activeItems.reduce((total, row) => total + Number(row.paidAmount || 0), 0);
  activeItems.forEach((row) => {
    row.discountAmount = Math.round(row.grossAmount - Number(row.paidAmount || 0));
    row.discountRate = row.grossAmount > 0 ? Math.round((row.discountAmount / row.grossAmount) * 10000) / 100 : null;
  });
  const difference = orderPaidAmount - shippingAmount - allocatedProductPaidAmount;
  return { activeItems, orderPaidAmount, shippingAmount, allocatedProductPaidAmount, difference, matched: difference === 0 };
}

function buildBrandSalesInputsFromOrders(orders = [], catalog = [], identityResolverContext = null) {
  const catalogForBrandSales = [...catalog];
  const byProductNo = new Map();
  for (const product of catalogForBrandSales) {
    const productNo = product.productNo === undefined || product.productNo === null ? "" : String(product.productNo);
    if (productNo) byProductNo.set(productNo, product);
  }

  const salesByProduct = new Map();
  const brandOrderHistory = new Map();
  const unassignedProducts = new Map();
  const reconciliation = { orderPaidAmount: 0, allocatedProductPaidAmount: 0, shippingAmount: 0, difference: 0, matched: true };
  for (const order of orders) {
    if (isCafe24CanceledOrRefunded(order)) continue;
    const orderId = order.order_id || order.orderId || order.order_no || order.id || "";
    const orderAllocation = allocateCanonicalPaidSalesForOrder(order);
    let includedOrderInBrandSales = false;
    for (const allocation of orderAllocation.activeItems) {
      const item = allocation.item;
      const productNo = String(item.product_no || item.productNo || "").trim();
      if (!productNo) continue;
      includedOrderInBrandSales = true;
      const product = byProductNo.get(productNo);
      const productKey = product ? product.productNo : productNo;
      if (!product) {
        if (!unassignedProducts.has(productKey)) {
          unassignedProducts.set(productKey, {
            productNo,
            productCode: item.product_code || item.productCode || "",
            productName: item.product_name || item.productName || item.item_name || ""
          });
        }
      }
      const quantity = cafe24ItemQuantity(item);
      const amount = cafe24BrandSalesItemAmount(item, quantity);
      const entry = salesByProduct.get(productKey) || { quantity: 0, amount: 0, canonicalGrossAmount: 0, canonicalPaidAmount: 0, canonicalDiscountAmount: 0, orderIds: new Set() };
      entry.quantity += quantity;
      entry.amount += amount;
      entry.canonicalGrossAmount += allocation.grossAmount;
      entry.canonicalPaidAmount += allocation.paidAmount;
      entry.canonicalDiscountAmount += allocation.discountAmount;
      if (orderId) entry.orderIds.add(String(orderId));
      salesByProduct.set(productKey, entry);

      const brand_code = product ? approvedCafe24BrandCode(productBrandCode(product), identityResolverContext?.brandMaster, identityResolverContext?.brandCodePeriod) || "UNASSIGNED" : "UNASSIGNED";
      const orderKey = String(orderId || "");
      if (orderKey) {
        const brandOrders = brandOrderHistory.get(brand_code) || new Map();
        const orderEntry = brandOrders.get(orderKey) || {
          orderId: orderKey,
          orderDate: String(order.order_date || "").slice(0, 10),
          products: []
        };
        const historyQuantity = allocation.quantity;
        const productPrice = firstCafe24Money([item.product_price]);
        const discountUnit = firstCafe24Money([item.additional_discount_price]);
        const rrpAmount = productPrice * historyQuantity;
        const discountAmount = discountUnit * historyQuantity;
        const canonicalDiscountRate = allocation.grossAmount > 0 ? Math.round(((allocation.grossAmount - allocation.paidAmount) / allocation.grossAmount) * 10000) / 100 : null;
        orderEntry.products.push({
          productNo,
          productCode: item.product_code || item.productCode || "",
          productName: item.product_name || item.productName || item.item_name || "상품명 없음",
          brandCode: brand_code,
          orderDate: orderEntry.orderDate,
          quantity: historyQuantity,
          rrpAmount,
          discountAmount,
          discountRate: productPrice > 0 ? Math.round(discountUnit / productPrice * 100) : 0,
          paidAmount: rrpAmount - discountAmount,
          grossAmount: allocation.grossAmount,
          canonicalPaidAmount: allocation.paidAmount,
          canonicalDiscountAmount: allocation.grossAmount - allocation.paidAmount,
          canonicalDiscountRate,
          sales: canonicalSalesObject(allocation.grossAmount, allocation.paidAmount, 0),
          salesBasis: "cafe24_product_price",
          paymentMethod: normalizeCafe24PaymentMethod(order),
          canceled: false,
          source: "online"
        });
        brandOrders.set(orderKey, orderEntry);
        brandOrderHistory.set(brand_code, brandOrders);
      }
    }
    if (includedOrderInBrandSales) {
      reconciliation.orderPaidAmount += orderAllocation.orderPaidAmount;
      reconciliation.allocatedProductPaidAmount += orderAllocation.allocatedProductPaidAmount;
      reconciliation.shippingAmount += orderAllocation.shippingAmount;
      reconciliation.difference += orderAllocation.difference;
    }
  }

  return {
    catalog: [...catalogForBrandSales, ...unassignedProducts.values()],
    salesByProduct,
    brandOrderHistory: Object.fromEntries([...brandOrderHistory.entries()].map(([brand_code, ordersById]) => [brand_code, [...ordersById.values()]])),
    reconciliation: {
      ...reconciliation,
      matched: reconciliation.difference === 0
    }
  };
}

async function buildBrandSalesDiagnostics(since, until) {
  let manufacturerNameByCode = new Map();
  try {
    const manufacturers = await fetchCafe24ManufacturerList();
    manufacturerNameByCode = new Map(manufacturers.map((manufacturer) => [manufacturer.manufacturer_code, manufacturer.manufacturer_name]));
  } catch (error) {
    await logApiError("cafe24_manufacturer_seed", error, { stage: "manufacturer_list" });
    manufacturerNameByCode = new Map();
  }
  // STEP63-4: work/brand-master.json, work/product-registry.json은 로컬 파일이라 새 API
  // 호출 없이 읽을 수 있다. 이 요청 안에서 한 번만 로딩해 재사용한다(브랜드마다/상품마다
  // 다시 읽지 않음). 온라인 카탈로그 2차 조회(Priority 2b)는 여기서는 필요 없다 — Brand
  // Dashboard 자신이 이미 그 기간의 온라인 카탈로그이므로, UNASSIGNED로 남은 상품은
  // Priority 1(Product Registry verified, cafe24ProductNo 매칭)만으로 충분하다.
  const identityResolverContext = await loadResolverContext({ workDir });
  identityResolverContext.brandCodePeriod = { since, until };

  if (env.CAFE24_PROXY_BASE_URL) {
    const [dashboard, ordersResult, brandMaster] = await Promise.all([
      buildProductDashboardWithCache(since, until, {}).catch((error) => ({ error: error.message, products: [] })),
      fetchCafe24Orders(since, until, { limit: 500 }).catch((error) => ({ error: error.message, orders: [], totals: {} })),
      readBrandMasterWithSeed()
    ]);
    const catalog = dashboard.products || [];
    let orders = ordersResult.orders || ordersResult.data || [];
    let ordersSource = ordersResult.source || null;
    if (!orders.length) {
      const cachedOrders = await readCachedCafe24Orders(since, until);
      orders = cachedOrders?.orders || cachedOrders?.data || [];
      ordersSource = cachedOrders?.source || ordersSource;
    }
    const { productBrandMap, diagnostics: productBrandBackfill } = await backfillProductBrandMap(orders, catalog);
    const brandSalesInput = buildBrandSalesInputsFromOrders(orders, catalog, identityResolverContext);
    const brands = aggregateCafe24BrandSalesByBrandCode(brandSalesInput.catalog, brandSalesInput.salesByProduct, brandMaster, productBrandMap, manufacturerNameByCode, identityResolverContext)
      .map((brand) => ({ ...brand, orderHistory: brandSalesInput.brandOrderHistory?.[brand.brand_code] || [] }));
    const brandNameByCode = new Map(brands.map((brand) => [brand.brand_code, brand.brand_name]));
    const soldProducts = brandSalesInput.catalog.map((product) => {
      const productNo = product.productNo === undefined || product.productNo === null ? "" : String(product.productNo);
      const sales = brandSalesInput.salesByProduct.get(product.productNo) || brandSalesInput.salesByProduct.get(productNo);
      if (!sales || Number(sales.quantity || 0) <= 0) return null;
      const brand_code = resolveOnlineProductBrandCode(product, productNo, productBrandMap, identityResolverContext);
      return {
        productNo,
        productCode: product.productCode || product.product_code || "",
        productName: product.productName || product.product_name || "상품명 없음",
        brand_code,
        brand_name: brandNameByCode.get(brand_code) || brand_code,
        quantitySold: Number(sales.quantity || 0),
        salesVelocityPerDay: Number(sales.quantity || 0) / activeDaysForProduct(since, until, product.createdDate),
        orderCount: sales.orderIds instanceof Set ? sales.orderIds.size : 0,
        salesAmount: Number(sales.amount || 0),
        canonicalPaidAmount: Number(sales.canonicalPaidAmount || 0),
        canonicalDiscountAmount: Number(sales.canonicalDiscountAmount || 0),
        sales: canonicalSalesObject(sales.canonicalGrossAmount, sales.canonicalPaidAmount, 0)
      };
    }).filter(Boolean).sort((left, right) => Number(right.salesAmount || 0) - Number(left.salesAmount || 0));
    const productsWithBrandCode = catalog.filter((product) => productBrandCode(product)).length;
    const matchedOrderIds = new Set();
    for (const sales of brandSalesInput.salesByProduct.values()) {
      if (sales.orderIds instanceof Set) {
        for (const orderId of sales.orderIds) matchedOrderIds.add(orderId);
      }
    }
    const rawOrderIds = new Set(orders.map((order) => String(order.order_id || order.orderId || order.order_no || order.id || "")).filter(Boolean));
    const canonicalOrders = orders.filter((order) => matchedOrderIds.has(String(order.order_id || order.orderId || order.order_no || order.id || "")));
    const commerceTotals = computeCafe24OrderTotals(canonicalOrders);
    const dailySalesResult = cafe24CanonicalDailySales(canonicalOrders);
    const totals = brands.reduce((acc, brand) => {
      acc.salesAmount += Number(brand.salesAmount || 0);
      acc.quantitySold += Number(brand.quantitySold || 0);
      acc.soldProductCount += Number(brand.soldProductCount || 0);
      acc.canonicalGrossAmount += Number(brand.sales?.grossAmount || 0);
      acc.canonicalPaidAmount += Number(brand.sales?.paidAmount || 0);
      acc.canonicalDiscountAmount += Number(brand.sales?.discountAmount || 0);
      return acc;
    }, { salesAmount: 0, quantitySold: 0, orderCount: matchedOrderIds.size, soldProductCount: 0, paidAmount: commerceTotals.paidAmount, averageOrderValue: matchedOrderIds.size ? commerceTotals.paidAmount / matchedOrderIds.size : 0, canonicalGrossAmount: 0, canonicalPaidAmount: 0, canonicalDiscountAmount: 0 });
    totals.sales = canonicalSalesObject(totals.canonicalGrossAmount, totals.canonicalPaidAmount, brandSalesInput.reconciliation.shippingAmount);
    totals.reconciliation = {
      orderPaidAmount: brandSalesInput.reconciliation.orderPaidAmount,
      allocatedProductPaidAmount: brandSalesInput.reconciliation.allocatedProductPaidAmount,
      shippingAmount: brandSalesInput.reconciliation.shippingAmount,
      difference: brandSalesInput.reconciliation.difference,
      matched: brandSalesInput.reconciliation.matched
    };
    return {
      period: { since, until },
      source: ordersSource,
      brandCodeCoverage: {
        totalProducts: catalog.length,
        productsWithBrandCode,
        productsWithoutBrandCode: catalog.length - productsWithBrandCode
      },
      brandMaster: {
        totalBrands: brandMaster.brandCount || 0,
        suggestedCount: brandMaster.suggestedCount || 0,
        confirmedCount: brandMaster.confirmedCount || 0
      },
      totals,
      reconciliation: totals.reconciliation,
      excludedOrderCount: Math.max(0, rawOrderIds.size - matchedOrderIds.size),
      paymentMethods: commerceTotals.paymentMethods,
      dailySales: dailySalesResult.dailySales,
      dailySalesUnresolvedOrderCount: dailySalesResult.unresolvedDateOrderCount,
      productBrandBackfill,
      brands,
      products: soldProducts
    };
  }

  const [ordersResult, catalogResult, brandMaster] = await Promise.all([
    fetchCafe24Orders(since, until, { limit: 500 }).catch((error) => ({ error: error.message, orders: [], totals: {} })),
    buildCafe24ProductCatalogWithCache({ refresh: false }),
    readBrandMasterWithSeed()
  ]);
  let orders = ordersResult.orders || ordersResult.data || [];
  let ordersSource = ordersResult.source || null;
  if (!orders.length) {
    const cachedOrders = await readCachedCafe24Orders(since, until);
    orders = cachedOrders?.orders || cachedOrders?.data || [];
    ordersSource = cachedOrders?.source || ordersSource;
  }
  const catalog = catalogResult.products || [];
  const { productBrandMap, diagnostics: productBrandBackfill } = await backfillProductBrandMap(orders, catalog);
  const brandSalesInput = buildBrandSalesInputsFromOrders(orders, catalog, identityResolverContext);
  const brands = aggregateCafe24BrandSalesByBrandCode(brandSalesInput.catalog, brandSalesInput.salesByProduct, brandMaster, productBrandMap, manufacturerNameByCode, identityResolverContext)
    .map((brand) => ({ ...brand, orderHistory: brandSalesInput.brandOrderHistory?.[brand.brand_code] || [] }));
  const brandNameByCode = new Map(brands.map((brand) => [brand.brand_code, brand.brand_name]));
  const soldProducts = brandSalesInput.catalog.map((product) => {
    const productNo = product.productNo === undefined || product.productNo === null ? "" : String(product.productNo);
    const sales = brandSalesInput.salesByProduct.get(product.productNo) || brandSalesInput.salesByProduct.get(productNo);
    if (!sales || Number(sales.quantity || 0) <= 0) return null;
    const brand_code = resolveOnlineProductBrandCode(product, productNo, productBrandMap, identityResolverContext);
    return {
      productNo,
      productCode: product.productCode || product.product_code || "",
      productName: product.productName || product.product_name || "상품명 없음",
      brand_code,
      brand_name: brandNameByCode.get(brand_code) || brand_code,
      quantitySold: Number(sales.quantity || 0),
      salesVelocityPerDay: Number(sales.quantity || 0) / activeDaysForProduct(since, until, product.createdDate),
      orderCount: sales.orderIds instanceof Set ? sales.orderIds.size : 0,
      salesAmount: Number(sales.amount || 0),
      canonicalPaidAmount: Number(sales.canonicalPaidAmount || 0),
      canonicalDiscountAmount: Number(sales.canonicalDiscountAmount || 0),
      sales: canonicalSalesObject(sales.canonicalGrossAmount, sales.canonicalPaidAmount, 0)
    };
  }).filter(Boolean).sort((left, right) => Number(right.salesAmount || 0) - Number(left.salesAmount || 0));
  const productsWithBrandCode = catalog.filter((product) => productBrandCode(product)).length;
  const matchedOrderIds = new Set();
  for (const sales of brandSalesInput.salesByProduct.values()) {
    if (sales.orderIds instanceof Set) {
      for (const orderId of sales.orderIds) matchedOrderIds.add(orderId);
    }
  }
  const rawOrderIds = new Set(orders.map((order) => String(order.order_id || order.orderId || order.order_no || order.id || "")).filter(Boolean));
  const canonicalOrders = orders.filter((order) => matchedOrderIds.has(String(order.order_id || order.orderId || order.order_no || order.id || "")));
  const commerceTotals = computeCafe24OrderTotals(canonicalOrders);
  const dailySalesResult = cafe24CanonicalDailySales(canonicalOrders);
  const totals = brands.reduce((acc, brand) => {
    acc.salesAmount += Number(brand.salesAmount || 0);
    acc.quantitySold += Number(brand.quantitySold || 0);
    acc.soldProductCount += Number(brand.soldProductCount || 0);
    acc.canonicalGrossAmount += Number(brand.sales?.grossAmount || 0);
    acc.canonicalPaidAmount += Number(brand.sales?.paidAmount || 0);
    acc.canonicalDiscountAmount += Number(brand.sales?.discountAmount || 0);
    return acc;
  }, { salesAmount: 0, quantitySold: 0, orderCount: matchedOrderIds.size, soldProductCount: 0, paidAmount: commerceTotals.paidAmount, averageOrderValue: matchedOrderIds.size ? commerceTotals.paidAmount / matchedOrderIds.size : 0, canonicalGrossAmount: 0, canonicalPaidAmount: 0, canonicalDiscountAmount: 0 });
  totals.sales = canonicalSalesObject(totals.canonicalGrossAmount, totals.canonicalPaidAmount, brandSalesInput.reconciliation.shippingAmount);
  totals.reconciliation = {
    orderPaidAmount: brandSalesInput.reconciliation.orderPaidAmount,
    allocatedProductPaidAmount: brandSalesInput.reconciliation.allocatedProductPaidAmount,
    shippingAmount: brandSalesInput.reconciliation.shippingAmount,
    difference: brandSalesInput.reconciliation.difference,
    matched: brandSalesInput.reconciliation.matched
  };

  return {
    period: { since, until },
    source: ordersSource,
    brandCodeCoverage: {
      totalProducts: catalog.length,
      productsWithBrandCode,
      productsWithoutBrandCode: catalog.length - productsWithBrandCode
    },
    brandMaster: {
      totalBrands: brandMaster.brandCount || 0,
      suggestedCount: brandMaster.suggestedCount || 0,
      confirmedCount: brandMaster.confirmedCount || 0
    },
    totals,
    reconciliation: totals.reconciliation,
    excludedOrderCount: Math.max(0, rawOrderIds.size - matchedOrderIds.size),
    paymentMethods: commerceTotals.paymentMethods,
    dailySales: dailySalesResult.dailySales,
    dailySalesUnresolvedOrderCount: dailySalesResult.unresolvedDateOrderCount,
    productBrandBackfill,
    brands,
    products: soldProducts
  };
}

// STEP65-2: Promotion Summary API. buildBrandSalesDiagnostics와 동일한 재사용 체인
// (buildProductDashboardWithCache -> buildBrandSalesInputsFromOrders ->
// aggregateCafe24BrandSalesByBrandCode -> computeCafe24OrderTotals)을 쓴다. Promotion은
// 저장하지 않는다 — 매 호출마다 다시 계산하는 순수 Derived Object(STEP65-1 설계 그대로).
//
// STEP 03-C: 기획전 소속은 상품 캐시(categoryNos, 일부 상품만 담김)가 아니라 Cafe24 Admin API의
// 현재 카테고리 소속(하위 카테고리 포함, 페이지 순회, 상품번호 중복 제거)으로 정한다. 금액 규칙은
// 기존 allocateCanonicalPaidSalesForOrder 그대로다:
// - 기획전 상품 판매액 = 기획전 상품 품목에 배분된 결제액. 상품 할인은 품목에서 빼고, 주문 단위
//   할인(쿠폰·적립금 등 결제액에 반영된 할인)은 품목 순액 비율로 나눠 반영하며, 배송비는 넣지 않는다.
// - 취소·반품 완료 품목(C40/R40 등)은 빼고, 전체 취소·환불 주문은 통째로 뺀다. 부분 취소 주문은
//   남은 결제액(actual_order_amount)을 남은 품목에 배분한다. 상태는 조회 시점 기준이다.
// - 기획전 포함 주문 총결제액(revenue)은 참고 지표로 그대로 둔다.
// 소속·주문을 확인할 수 없으면 판매액은 null(미집계)이고 0으로 바꾸지 않는다.
const PROMOTION_MEMBERSHIP_TTL_MS = 10 * 60 * 1000;
const PROMOTION_MEMBERSHIP_MAX_PAGES = 50; // ponytail: 카테고리당 5,000개 상한, 넘으면 미완료 처리
const PROMOTION_ORDER_LIMIT = 500; // fetchCafe24Orders가 기존에 쓰는 상한과 같다
const promotionMembershipCache = new Map();

export function promotionCategoryTree(categories = [], rootNo) {
  const root = Number(rootNo);
  const found = categories.find((category) => Number(category.category_no) === root);
  if (!found) return null;
  const tree = [found];
  for (let index = 0; index < tree.length; index += 1) {
    const parent = Number(tree[index].category_no);
    for (const category of categories) {
      if (Number(category.parent_category_no) === parent && !tree.includes(category)) tree.push(category);
    }
  }
  return tree.map((category) => ({ categoryNo: Number(category.category_no), name: category.category_name || null, parentNo: Number(category.parent_category_no) || null }));
}

// STEP 03-C-F: own validated reads (the shared fetchCafe24CategoryList is left as is). Every page must carry
// its array, and the rows read must equal Cafe24's /count, so a short or broken read never becomes the cache.
// listOnly goes on the list pages only: Cafe24 answers /count with {} (no count) when it gets `fields`.
async function readCafe24CountedList(fetchJson, path, key, params = {}, listOnly = {}) {
  const base = `https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin`;
  const call = async (url) => {
    const body = await fetchJson(url);
    if (!body || body.error) throw body?.error || Object.assign(new Error(`Cafe24 ${path} read failed.`), { code: "READ_FAILED" });
    return body;
  };
  const rows = [];
  let calls = 0;
  for (let page = 0; ; page += 1) {
    if (page >= PROMOTION_MEMBERSHIP_MAX_PAGES) throw Object.assign(new Error(`Cafe24 ${path} exceeds the page cap.`), { code: "PAGE_CAP" });
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries({ ...params, ...listOnly, limit: 100, offset: page * 100 })) url.searchParams.set(name, String(value));
    const body = await call(url);
    calls += 1;
    if (!Array.isArray(body[key])) throw Object.assign(new Error(`Malformed Cafe24 ${path} page.`), { code: "BAD_PAGE" });
    rows.push(...body[key]);
    if (body[key].length < 100) break;
  }
  const countUrl = new URL(`${base}${path}/count`);
  for (const [name, value] of Object.entries(params)) countUrl.searchParams.set(name, String(value));
  const counted = await call(countUrl);
  calls += 1;
  if (!Number.isInteger(counted.count) || counted.count !== rows.length) {
    throw Object.assign(new Error(`Cafe24 ${path} read ${rows.length} rows but /count says ${counted.count}.`), { code: "COUNT_MISMATCH" });
  }
  return { rows, calls };
}

export async function fetchCafe24PromotionMembership(categoryNo, { fetchJson = cafe24FetchJson, now = Date.now } = {}) {
  const cached = promotionMembershipCache.get(categoryNo);
  if (cached && now() - cached.at < PROMOTION_MEMBERSHIP_TTL_MS) return { ...cached.value, cached: true };
  if (env.CAFE24_PROXY_BASE_URL) throw Object.assign(new Error("Proxy mode has no category product route."), { code: "PROXY_MODE" });
  const categoryList = await readCafe24CountedList(fetchJson, "/categories", "categories");
  const tree = promotionCategoryTree(categoryList.rows, categoryNo);
  if (!tree) throw Object.assign(new Error(`Category ${categoryNo} not found.`), { code: "CATEGORY_NOT_FOUND" });
  const productNos = new Set();
  const productCategory = new Map(); // STEP 03-D-D: first tree category each product was read under (registry history)
  let calls = categoryList.calls;
  for (const category of tree) {
    const products = await readCafe24CountedList(fetchJson, "/products", "products", { category: category.categoryNo }, { fields: "product_no" });
    calls += products.calls;
    for (const product of products.rows) if (product.product_no !== undefined) {
      productNos.add(String(product.product_no));
      if (!productCategory.has(String(product.product_no))) productCategory.set(String(product.product_no), category.categoryNo);
    }
    category.productCount = products.rows.length;
  }
  const value = { categories: tree, productNos, productCategory, cafe24Calls: calls, fetchedAt: new Date(now()).toISOString() };
  promotionMembershipCache.set(categoryNo, { at: now(), value });
  return { ...value, cached: false };
}

export function clearPromotionMembershipCache() {
  promotionMembershipCache.clear();
}

export function promotionPeriodError(since, until, today) {
  const valid = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!valid(since) || !valid(until)) return "since and until must be YYYY-MM-DD";
  if (since > until) return "since must be on or before until";
  if (until > today) return "until must not be after today (KST)";
  return null;
}

const promotionOrderId = (order) => String(order.order_id || order.orderId || order.order_no || order.id || "");

// Pure: everything the summary reports about sales, from orders already fetched. Brands and
// products both come from canonicalPaidAmount, so their sums equal productSalesAmount exactly.
export function promotionLiveOrderRead(ordersResult = {}) {
  return !ordersResult.error && ordersResult.source === "cafe24_admin_api";
}

// A live read is final even with 0 orders; saved files are read only when there was no live read.
export async function resolvePromotionOrders(ordersResult = {}, readCache = async () => null) {
  const liveRead = promotionLiveOrderRead(ordersResult);
  let orders = ordersResult.orders || ordersResult.data || [];
  let ordersSource = ordersResult.source || null;
  if (!orders.length && !liveRead) {
    const cachedOrders = await readCache();
    orders = cachedOrders?.orders || cachedOrders?.data || [];
    ordersSource = cachedOrders?.source || ordersSource;
  }
  return { orders, ordersSource, ordersBasis: liveRead ? "LIVE" : orders.length ? "CACHE" : "NONE" };
}

// ordersBasis: LIVE = read from Cafe24 in this request; CACHE = saved order files (coverage and freshness
// unproven); NONE = no orders could be read. Only LIVE with nothing else unverified is COMPLETE.
export function buildPromotionSales({ orders: allOrders = [], catalog = [], productNos, brandMaster = {}, productBrandMap = {}, identityResolverContext = null,
  ordersBasis = "LIVE", membershipAvailable = true, orderLimitReached = false }) {
  const inPromotion = (productNo) => productNos.has(String(productNo));
  // STEP 03-C-F: in a Cafe24 exchange the original item stays (E-status) next to its replacement, and the shared
  // allocation counts both, so item amounts in that order are not reliable. Orders that hold a promotion product
  // and an exchange are kept out of the item figures (their order total is still exact) and make the result PARTIAL.
  const exchangeOrderIds = new Set(allOrders.filter((order) => !isCafe24CanceledOrRefunded(order)
    && cafe24OrderItems(order).some((item) => /^E/i.test(String(item.order_status || "")))
    && cafe24OrderItems(order).some((item) => inPromotion(item.product_no ?? item.productNo))).map(promotionOrderId));
  const orders = allOrders.filter((order) => !exchangeOrderIds.has(promotionOrderId(order)));
  const brandSalesInput = buildBrandSalesInputsFromOrders(orders, catalog, identityResolverContext);
  const promotionCatalog = brandSalesInput.catalog.filter((product) => product.productNo !== undefined && product.productNo !== null && inPromotion(product.productNo));
  const brands = aggregateCafe24BrandSalesByBrandCode(promotionCatalog, brandSalesInput.salesByProduct, brandMaster, productBrandMap, new Map(), identityResolverContext);
  const brandNameByCode = new Map(brands.map((brand) => [brand.brand_code, brand.brand_name]));
  const salesOf = (productNo) => brandSalesInput.salesByProduct.get(productNo) || brandSalesInput.salesByProduct.get(String(productNo));
  const matchedOrderIds = new Set();
  const soldProducts = promotionCatalog.map((product) => {
    const productNo = String(product.productNo);
    const sales = salesOf(product.productNo);
    if (!sales || Number(sales.quantity || 0) <= 0) return null;
    for (const orderId of sales.orderIds || []) matchedOrderIds.add(orderId);
    const brand_code = resolveOnlineProductBrandCode(product, productNo, productBrandMap, identityResolverContext);
    return {
      productNo,
      productCode: product.productCode || product.product_code || "",
      productName: product.productName || product.product_name || "상품명 없음",
      brand_code,
      brand_name: brandNameByCode.get(brand_code) || brand_code,
      quantitySold: Number(sales.quantity || 0),
      salesAmount: Number(sales.amount || 0),
      productSalesAmount: Number(sales.canonicalPaidAmount || 0),
      orderCount: sales.orderIds instanceof Set ? sales.orderIds.size : 0,
      sales: canonicalSalesObject(sales.canonicalGrossAmount, sales.canonicalPaidAmount, 0)
    };
  }).filter(Boolean).sort((left, right) => right.productSalesAmount - left.productSalesAmount);

  for (const orderId of exchangeOrderIds) matchedOrderIds.add(orderId);
  const commerceTotals = computeCafe24OrderTotals(allOrders.filter((order) => matchedOrderIds.has(promotionOrderId(order))));
  // An active order without items cannot be checked for promotion products: its share is unknown.
  const ordersWithoutItems = allOrders.filter((order) => !isCafe24CanceledOrRefunded(order) && !cafe24OrderItems(order).length).length;
  const confirmed = soldProducts.reduce((sum, product) => sum + product.productSalesAmount, 0);
  const unavailable = [...(!membershipAvailable ? ["CATEGORY_MEMBERSHIP_UNAVAILABLE"] : []), ...(ordersBasis === "NONE" ? ["ORDERS_UNAVAILABLE"] : [])];
  const unverified = [
    ...(ordersBasis === "CACHE" ? ["ORDERS_FROM_CACHE"] : []),
    ...(ordersBasis === "LIVE" && orderLimitReached ? ["ORDER_LIMIT_REACHED"] : []),
    ...(ordersWithoutItems ? ["ORDER_ITEMS_MISSING"] : []),
    ...(exchangeOrderIds.size ? ["EXCHANGE_UNVERIFIED"] : [])
  ];
  // Without membership or orders nothing here is known: every figure stays null, never a cache-based guess or 0.
  if (unavailable.length) {
    return {
      productSales: { status: "UNAVAILABLE", amount: null, confirmedSubtotal: null, unverified: unavailable, ordersWithoutItems, exchangeOrders: exchangeOrderIds.size },
      revenue: null, orderCount: null, quantity: null, averageOrderValue: null, brands: null, products: null
    };
  }
  const orderCount = matchedOrderIds.size;
  return {
    productSales: { status: unverified.length ? "PARTIAL" : "COMPLETE", amount: unverified.length ? null : confirmed, confirmedSubtotal: confirmed, unverified, ordersWithoutItems, exchangeOrders: exchangeOrderIds.size },
    revenue: commerceTotals.paidAmount || 0,
    orderCount,
    quantity: soldProducts.reduce((sum, product) => sum + product.quantitySold, 0),
    averageOrderValue: orderCount ? (commerceTotals.paidAmount || 0) / orderCount : 0,
    brands: brands.map((brand) => ({
      brand_code: brand.brand_code,
      brand_name: brand.brand_name,
      salesAmount: brand.salesAmount,
      productSalesAmount: Number(brand.sales?.paidAmount || 0),
      quantitySold: brand.quantitySold,
      orderCount: brand.orderCount,
      soldProductCount: brand.soldProductCount
    })).sort((left, right) => right.productSalesAmount - left.productSalesAmount),
    products: soldProducts
  };
}

// STEP 02-B-R: order time for membership. Cafe24 admin orders (live and cached) carry a full time with offset
// ("YYYY-MM-DDTHH:MM:SS+09:00"). Only such a time places an order in one membership segment. A bare date, or no
// parseable time, is never read as 00:00 KST: it gives the span it could be in (the whole KST day, or unknown).
const ORDER_TIME_EXACT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
export function promotionOrderTime(order = {}) {
  const raw = String(order.order_date || order.orderDate || "");
  if (ORDER_TIME_EXACT.test(raw)) return { exact: true, from: Date.parse(raw), to: Date.parse(raw) + 1 };
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw) && Number.isFinite(Date.parse(`${raw}T00:00:00+09:00`))) {
    const from = Date.parse(`${raw}T00:00:00+09:00`);
    return { exact: false, from, to: from + 86_400_000 };
  }
  return { exact: false, from: -Infinity, to: Infinity };
}

const mergeSoldProducts = (groups) => {
  const byNo = new Map();
  for (const rows of groups) for (const row of rows || []) {
    const cur = byNo.get(row.productNo);
    if (!cur) { byNo.set(row.productNo, { ...row, sales: { ...row.sales } }); continue; }
    for (const k of ["quantitySold", "salesAmount", "productSalesAmount", "orderCount"]) cur[k] += row[k];
    cur.sales = canonicalSalesObject(cur.sales.grossAmount + row.sales.grossAmount, cur.sales.paidAmount + row.sales.paidAmount, 0);
  }
  return [...byNo.values()].sort((left, right) => right.productSalesAmount - left.productSalesAmount);
};
const mergeBrands = (groups, products) => {
  const byCode = new Map();
  for (const rows of groups) for (const row of rows || []) {
    const cur = byCode.get(row.brand_code);
    if (!cur) { byCode.set(row.brand_code, { ...row }); continue; }
    for (const k of ["salesAmount", "productSalesAmount", "quantitySold", "orderCount"]) cur[k] += row[k];
  }
  // Sold products per brand counted once over all segments (a product sold in two segments is one product).
  for (const brand of byCode.values()) brand.soldProductCount = products.filter((p) => p.brand_code === brand.brand_code).length;
  return [...byCode.values()].sort((left, right) => right.productSalesAmount - left.productSalesAmount);
};

// STEP 02-B: promotion-product sales of a registered promotion, by the membership each order had when it was placed.
// Orders are split over the membership segments (see promotion-registry membershipSegments); in each segment the
// shared allocation (buildPromotionSales, unchanged) runs once per basis, and allocation is per order, so the segment
// results add up exactly. OBSERVED_HISTORY + RESTORED_EVIDENCE make the confirmed figures; UNVERIFIED items (membership
// changed in an unobserved gap, before the first or after the last read, uncertain evidence) are reported apart and
// never counted. Orders outside every segment (before the start, after the end) are left out. Cancels and returns come
// in through the order status at query time, like every other sales figure.
export function buildHistoricalPromotionSales({ orders = [], segments = null, catalog = [], brandMaster = {}, productBrandMap = {}, identityResolverContext = null,
  ordersBasis = "LIVE", orderLimitReached = false }) {
  const none = (unverified) => ({
    productSales: { status: "UNAVAILABLE", amount: null, confirmedSubtotal: null, unverified, ordersWithoutItems: 0, exchangeOrders: 0, byBasis: null },
    revenue: null, orderCount: null, quantity: null, averageOrderValue: null, brands: null, products: null, memberCounts: null
  });
  if (!segments) return none(["MEMBERSHIP_HISTORY_UNAVAILABLE"]);
  if (ordersBasis === "NONE") return none(["ORDERS_UNAVAILABLE"]);
  const common = { catalog, brandMaster, productBrandMap, identityResolverContext, ordersBasis, orderLimitReached };
  const confirmedRuns = [], unverifiedRuns = [], basisRuns = { OBSERVED_HISTORY: [], RESTORED_EVIDENCE: [] };
  // STEP 02-F-R-4: unverified runs by reason. A segment's reason sets are disjoint and an order falls in one segment,
  // so every unverified item is in exactly one reason. Membership doubt is split by where it arises.
  const reasonRuns = {};
  const confirmedMembers = new Set(), unverifiedMembers = new Set();
  // Segments are half-open [from, to) and contiguous, so an exact order time falls in exactly one segment. An order
  // without an exact time goes to the unverified group when its possible span meets the period: every product that
  // belonged in any segment it may fall in is UNVERIFIED for it (membership at its time cannot be told).
  const bySegment = segments.map(() => []);
  const timeUnknown = [];
  const timeUnknownMembers = new Set();
  for (const order of orders) {
    const t = promotionOrderTime(order);
    if (t.exact) { const i = segments.findIndex((s) => t.from >= s.from && t.from < s.to); if (i >= 0) bySegment[i].push(order); continue; }
    const met = segments.filter((s) => t.from < s.to && t.to > s.from);
    if (!met.length) continue;
    timeUnknown.push(order);
    for (const s of met) for (const set of [s.observed, s.restored, s.unverified]) for (const p of set) timeUnknownMembers.add(p);
  }
  let inPeriodOrders = [...timeUnknown];
  for (const [index, segment] of segments.entries()) {
    const segOrders = bySegment[index];
    inPeriodOrders = inPeriodOrders.concat(segOrders);
    for (const [basis, set] of [["OBSERVED_HISTORY", segment.observed], ["RESTORED_EVIDENCE", segment.restored]]) {
      for (const p of set) confirmedMembers.add(p);
      if (!set.size || !segOrders.length) continue;
      const run = buildPromotionSales({ ...common, orders: segOrders, productNos: set });
      basisRuns[basis].push(run); confirmedRuns.push(run);
    }
    for (const p of segment.unverified) unverifiedMembers.add(p);
    if (!segOrders.length) continue;
    for (const [reason, set] of Object.entries(segment.unverifiedBy ?? { MEMBERSHIP_UNVERIFIED: segment.unverified })) {
      if (!set.size) continue;
      const run = buildPromotionSales({ ...common, orders: segOrders, productNos: set });
      const key = reason === "MEMBERSHIP_UNVERIFIED" ? `MEMBERSHIP_${segment.kind}` : reason;
      (reasonRuns[key] ||= []).push(run);
      unverifiedRuns.push(run);
      run.reason = reason;
    }
  }
  const timeUnknownRun = timeUnknown.length && timeUnknownMembers.size ? buildPromotionSales({ ...common, orders: timeUnknown, productNos: timeUnknownMembers }) : null;
  if (timeUnknownRun) unverifiedRuns.push(timeUnknownRun);
  const products = mergeSoldProducts(confirmedRuns.map((r) => r.products));
  const brands = mergeBrands(confirmedRuns.map((r) => r.brands), products);
  const sum = (runs, key) => runs.reduce((total, r) => total + Number(r[key] || 0), 0);
  const subtotal = (runs) => runs.reduce((total, r) => total + Number(r.productSales.confirmedSubtotal || 0), 0);
  const unverifiedProducts = mergeSoldProducts(unverifiedRuns.map((r) => r.products));
  const flags = new Set(confirmedRuns.concat(unverifiedRuns).flatMap((r) => r.productSales.unverified));
  // Orders whose items cannot be checked, counted once over the promotion period (not once per basis run).
  const ordersWithoutItems = inPeriodOrders.filter((order) => !isCafe24CanceledOrRefunded(order) && !cafe24OrderItems(order).length).length;
  if (ordersWithoutItems) flags.add("ORDER_ITEMS_MISSING");
  if (ordersBasis === "CACHE") flags.add("ORDERS_FROM_CACHE");
  if (ordersBasis === "LIVE" && orderLimitReached) flags.add("ORDER_LIMIT_REACHED");
  if (timeUnknownRun && timeUnknownRun.products.length) flags.add("ORDER_TIME_UNVERIFIED");
  for (const r of unverifiedRuns) {
    if (r === timeUnknownRun || !r.products.length) continue;
    flags.add(r.reason === "MEMBERSHIP_UNVERIFIED" || !r.reason ? "MEMBERSHIP_UNVERIFIED_ITEMS" : r.reason);
  }
  const unverified = [...flags];
  const confirmed = subtotal(confirmedRuns);
  // A segment has one confirmed basis (observed between reads, restored outside them) and segments never share an
  // order, so order counts and whole-order totals add up without counting an order twice.
  const orderCount = sum(confirmedRuns, "orderCount");
  const revenue = sum(confirmedRuns, "revenue");
  const basisView = (runs) => ({ amount: subtotal(runs), quantity: sum(runs, "quantity"), orderCount: sum(runs, "orderCount") });
  // STEP 02-F-R-4-R: no segment where membership is known (observed or restored) means no confirmed figure can exist.
  // A 0 there would read as "no sales": confirmed figures are null, the unverified breakdown stays.
  if (!segments.some((s) => s.to > s.from && (s.observed.size || s.restored.size))) {
    const blank = { amount: null, quantity: null, orderCount: null };
    return {
      productSales: { status: "UNAVAILABLE", amount: null, confirmedSubtotal: null, unverified: [...unverified, "NO_CONFIRMED_MEMBERSHIP_SPAN"], ordersWithoutItems,
        exchangeOrders: unverifiedRuns.reduce((total, r) => total + Number(r.productSales.exchangeOrders || 0), 0),
        byBasis: { OBSERVED_HISTORY: { ...blank, rule: "IN_BOTH_CONSECUTIVE_COMPLETE_OBSERVATIONS" }, RESTORED_EVIDENCE: { ...blank, rule: "CONFIRMED_IN_RESTORED_EVIDENCE_OUTSIDE_OBSERVED_TIME" },
          UNVERIFIED: { amount: subtotal(unverifiedRuns), quantity: sum(unverifiedRuns, "quantity"), productNos: unverifiedProducts.map((p) => p.productNo),
            orderTimeUnverified: timeUnknownRun ? { orders: timeUnknown.length, amount: timeUnknownRun.productSales.confirmedSubtotal, quantity: timeUnknownRun.quantity } : null,
            byReason: Object.fromEntries(Object.entries(reasonRuns).map(([key, runs]) => [key, basisView(runs)])) } } },
      revenue: null, orderCount: null, quantity: null, averageOrderValue: null, brands: null, products: null,
      memberCounts: { confirmed: null, unverifiedOnly: unverifiedMembers.size }
    };
  }
  return {
    productSales: {
      status: unverified.length ? "PARTIAL" : "COMPLETE", amount: unverified.length ? null : confirmed, confirmedSubtotal: confirmed, unverified, ordersWithoutItems,
      exchangeOrders: confirmedRuns.concat(unverifiedRuns).reduce((total, r) => total + Number(r.productSales.exchangeOrders || 0), 0),
      byBasis: {
        // Inferred, not observed: a product in two consecutive complete reads is taken to have stayed in between;
        // the store only saw it at the read times.
        OBSERVED_HISTORY: { ...basisView(basisRuns.OBSERVED_HISTORY), rule: "IN_BOTH_CONSECUTIVE_COMPLETE_OBSERVATIONS" },
        RESTORED_EVIDENCE: { ...basisView(basisRuns.RESTORED_EVIDENCE), rule: "CONFIRMED_IN_RESTORED_EVIDENCE_OUTSIDE_OBSERVED_TIME" },
        // Not in any figure above: products sold while their membership was not known.
        UNVERIFIED: { amount: subtotal(unverifiedRuns), quantity: sum(unverifiedRuns, "quantity"), productNos: unverifiedProducts.map((p) => p.productNo),
          orderTimeUnverified: timeUnknownRun ? { orders: timeUnknown.length, amount: timeUnknownRun.productSales.confirmedSubtotal, quantity: timeUnknownRun.quantity } : null,
          // Each unverified item once, under one reason (ORDER_TIME_UNVERIFIED above is the orders without an exact time).
          byReason: Object.fromEntries(Object.entries(reasonRuns).map(([key, runs]) => [key, basisView(runs)])) }
      }
    },
    revenue, orderCount, quantity: sum(confirmedRuns, "quantity"), averageOrderValue: orderCount ? revenue / orderCount : 0,
    brands, products, memberCounts: { confirmed: confirmedMembers.size, unverifiedOnly: [...unverifiedMembers].filter((p) => !confirmedMembers.has(p)).length }
  };
}

// STEP 02-B: summary of a registered promotion. Membership comes only from the registry (observed history and restored
// evidence); a registered promotion never falls back to the current category, which may already belong to another
// promotion. The query period is clipped to the promotion's own period; no confirmed start date, no figures.
async function buildRegisteredPromotionSummary(promotionId, categoryNo, since, until) {
  const registry = await import("./scripts/promotion-registry.mjs");
  let db;
  try { db = registry.openRegistryStoreReadOnly(registry.registryStorePath(workDir)); }
  catch (error) { throw Object.assign(new Error(error?.code === "NOT_FOUND" ? "STORE_UNAVAILABLE" : "STORE_SCHEMA_MISMATCH"), { status: 503 }); }
  let timeline;
  try { timeline = registry.promotionMembershipTimeline(db, promotionId); } finally { db.close(); }
  if (!timeline) throw Object.assign(new Error("PROMOTION_NOT_FOUND"), { status: 404 });
  const { promotion } = timeline;
  if (String(promotion.rootCategoryNo) !== String(categoryNo)) throw Object.assign(new Error("CATEGORY_MISMATCH"), { status: 400 });
  // STEP 02-B-R: EVERGREEN (chosen explicitly at registration) keeps the existing current-category count unchanged.
  // Its past membership is not preserved, and the response says so; it is never shown as history.
  if (promotion.operationType === "EVERGREEN") {
    const data = await buildPromotionSummary(categoryNo, since, until);
    return { ...data, promotionId, promotionName: promotion.name, operationType: "EVERGREEN",
      membership: { ...data.membership, historyPreserved: false },
      attribution: { PROMOTION_INFLOW: { status: "NOT_CONNECTED", amount: null }, INSTAGRAM: { status: "NOT_CONNECTED", amount: null } } };
  }
  const today = todayKey();
  const nowMs = Date.now();
  const { status } = registry.promotionStatus(promotion, today, nowMs);
  // STEP 02-F-R-4: the query days are clipped to the days the attribution window can touch (start day .. the day the
  // window ends: end day, or the successor's start day for a confirmed reuse). Inside them the segments decide.
  const lastWindowDay = Number.isFinite(timeline.toMs) ? registry.kstDay(timeline.toMs - 1) : null;
  const effective = promotion.startDate ? {
    since: since > promotion.startDate ? since : promotion.startDate,
    until: lastWindowDay && lastWindowDay < until ? lastWindowDay : until
  } : null;
  const inPeriod = Boolean(effective && effective.since <= effective.until && effective.since <= today);
  const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
  const base = {
    categoryNo: Number(categoryNo), promotionId, promotionName: promotion.name, operationType: "FIXED_PERIOD", status,
    operationState: registry.promotionEndState(promotion, status), since, until,
    period: { requested: { since, until },
      promotion: { startDate: promotion.startDate, endDate: promotion.endDate, startAt: promotion.startAt, endAt: promotion.endAt, endState: promotion.endState,
        startPrecision: promotion.startPrecision, endPrecision: promotion.endPrecision, periodSource: promotion.periodSource },
      // The attribution cap is not the end: a confirmed reuse stops attribution at the successor's start, the end stays as entered.
      attributionCap: timeline.attributionCap, confirmedFrom: iso(timeline.confirmedFromMs), confirmedUntil: iso(timeline.confirmedToMs),
      effective: inPeriod ? effective : null },
    relations: timeline.relations,
    claimBasis: "ORDER_STATUS_AT_QUERY_TIME",
    attribution: { PROMOTION_INFLOW: { status: "NOT_CONNECTED", amount: null }, INSTAGRAM: { status: "NOT_CONNECTED", amount: null } }
  };
  const membershipView = (segments) => ({
    basis: "REGISTERED_HISTORY", source: "promotion_registry", historyPreserved: true, successor: timeline.successor, ignoredObservations: timeline.ignoredObservations,
    observationCount: timeline.observationCount, lastCompleteAt: timeline.lastCompleteAt, evidence: timeline.evidence,
    segments: (segments || []).map((s) => ({ kind: s.kind, from: iso(s.from), to: iso(s.to),
      observed: s.observed.size, restored: s.restored.size, unverified: s.unverified.size,
      unverifiedBy: Object.fromEntries(Object.entries(s.unverifiedBy || {}).map(([r, set]) => [r, set.size])) }))
  });
  const empty = (code, segments = null) => ({ ...base, ordersSource: null, ordersBasis: "NONE", ordersReadAt: null, membership: membershipView(segments), productCount: null, soldProductCount: null, brandCount: null,
    productSales: { status: "UNAVAILABLE", amount: null, confirmedSubtotal: null, unverified: [code], ordersWithoutItems: 0, exchangeOrders: 0, byBasis: null },
    revenue: null, orderCount: null, quantity: null, averageOrderValue: null, topBrands: null, topProducts: null });
  if (!promotion.startDate) return empty("PROMOTION_PERIOD_UNCONFIRMED");
  if (!inPeriod) return empty("OUTSIDE_PROMOTION_PERIOD");
  const fromMs = Math.max(timeline.fromMs, Date.parse(`${effective.since}T00:00:00+09:00`));
  const toMs = Math.min(timeline.toMs, Date.parse(`${effective.until}T00:00:00+09:00`) + 86_400_000);
  const segments = timeline.segments && timeline.segments.map((s) => ({ ...s, from: Math.max(s.from, fromMs), to: Math.min(s.to, toMs) })).filter((s) => s.from < s.to);
  if (!segments) return empty("MEMBERSHIP_HISTORY_UNAVAILABLE");

  const [dashboard, ordersResult, brandMaster] = await Promise.all([
    buildProductDashboardWithCache(effective.since, effective.until, {}).catch((error) => ({ error: error.message, products: [] })),
    fetchCafe24Orders(effective.since, effective.until, { limit: PROMOTION_ORDER_LIMIT }).catch((error) => ({ error: error.message, orders: [], totals: {} })),
    readBrandMasterWithSeed()
  ]);
  const identityResolverContext = await loadResolverContext({ workDir });
  identityResolverContext.brandCodePeriod = { since: effective.since, until: effective.until };
  const catalog = dashboard.products || [];
  const { orders, ordersSource, ordersBasis } = await resolvePromotionOrders(ordersResult, () => readCachedCafe24Orders(effective.since, effective.until));
  const { productBrandMap } = await backfillProductBrandMap(orders, catalog);
  const sales = buildHistoricalPromotionSales({ orders, segments, catalog, brandMaster, productBrandMap, identityResolverContext,
    ordersBasis, orderLimitReached: orders.length >= PROMOTION_ORDER_LIMIT });
  return {
    ...base, ordersSource, ordersBasis, membership: membershipView(segments),
    // LIVE: read in this request. CACHE: the saved files carry no read time, so it is not known (never shown as now).
    ordersReadAt: ordersBasis === "LIVE" ? new Date(nowMs).toISOString() : null,
    ordersReadAtUnavailable: ordersBasis === "CACHE" ? "CACHE_READ_TIME_UNKNOWN" : null,
    productCount: sales.memberCounts ? sales.memberCounts.confirmed : null,
    unverifiedMemberCount: sales.memberCounts ? sales.memberCounts.unverifiedOnly : null,
    soldProductCount: sales.products ? sales.products.length : null,
    brandCount: sales.brands ? sales.brands.length : null,
    productSales: sales.productSales, revenue: sales.revenue, orderCount: sales.orderCount, quantity: sales.quantity, averageOrderValue: sales.averageOrderValue,
    topBrands: sales.brands ? sales.brands.slice(0, 10) : null, topProducts: sales.products ? sales.products.slice(0, 10) : null
  };
}

async function buildPromotionSummary(categoryNo, since, until) {
  const categoryNoStr = String(categoryNo);
  const [dashboard, ordersResult, brandMaster, membershipResult] = await Promise.all([
    buildProductDashboardWithCache(since, until, {}).catch((error) => ({ error: error.message, products: [] })),
    fetchCafe24Orders(since, until, { limit: PROMOTION_ORDER_LIMIT }).catch((error) => ({ error: error.message, orders: [], totals: {} })),
    readBrandMasterWithSeed(),
    fetchCafe24PromotionMembership(categoryNoStr).then((value) => ({ value }), (error) => ({ error }))
  ]);
  const identityResolverContext = await loadResolverContext({ workDir });
  identityResolverContext.brandCodePeriod = { since, until };
  const catalog = dashboard.products || [];

  // LIVE only when this request read Cafe24 itself; past-month reads and the fallback after a Cafe24 error come
  // from saved files whose coverage and freshness are not proven.
  const { orders, ordersSource, ordersBasis } = await resolvePromotionOrders(ordersResult, () => readCachedCafe24Orders(since, until));
  const membership = membershipResult.value || null;
  // No API membership, no figures: the old product cache misses most members, so it is not used as a fallback.
  const productNos = membership ? membership.productNos : new Set();
  const { productBrandMap } = await backfillProductBrandMap(orders, catalog);
  const sales = buildPromotionSales({
    orders, catalog, productNos, brandMaster, productBrandMap, identityResolverContext,
    ordersBasis, membershipAvailable: Boolean(membership), orderLimitReached: orders.length >= PROMOTION_ORDER_LIMIT
  });

  // promotionName은 Category Metadata(fetchCafe24CategoryList)가 Proxy에 없으면 404일 수 있다 —
  // 그 경우 null로 degrade한다.
  let promotionName = membership?.categories?.[0]?.name || null;
  if (!promotionName) {
    try {
      const categories = await fetchCafe24CategoryList();
      const matched = categories.find((category) => String(category.category_no) === categoryNoStr);
      if (matched) promotionName = matched.category_name || matched.name || null;
    } catch (_error) {
      promotionName = null;
    }
  }

  return {
    categoryNo: Number(categoryNo),
    promotionName,
    status: "UNKNOWN",
    since,
    until,
    ordersSource,
    ordersBasis,
    membership: membership
      ? { basis: "CURRENT_CATEGORY", source: "cafe24_admin_api", fetchedAt: membership.fetchedAt, cached: membership.cached, cafe24Calls: membership.cached ? 0 : membership.cafe24Calls, categories: membership.categories }
      : { basis: "CURRENT_CATEGORY", source: "product_cache", error: safeErrorMessage(membershipResult.error) },
    productCount: membership ? membership.productNos.size : null,
    soldProductCount: sales.products ? sales.products.length : null,
    brandCount: sales.brands ? sales.brands.length : null,
    productSales: sales.productSales,
    revenue: sales.revenue,
    orderCount: sales.orderCount,
    quantity: sales.quantity,
    averageOrderValue: sales.averageOrderValue,
    topBrands: sales.brands ? sales.brands.slice(0, 10) : null,
    topProducts: sales.products ? sales.products.slice(0, 10) : null
  };
}

function finiteNumberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function monthRequestBounds(month, since, until) {
  return {
    start: month === since.slice(0, 7) ? since : `${month}-01`,
    end: month === until.slice(0, 7) ? until : monthEndKey(month)
  };
}

// STORE-BATCH-B Part 8/9: storeCode는 offline 라인만 필터링한다 — online은 store 개념이
// 없으므로(절대 원칙: 온라인 매출을 특정 오프라인 매장에 강제 귀속시키지 않음) storeCode가
// 있어도 항상 회사 전체 온라인 합계 그대로다. storeCode가 없으면(기존 기본 동작) 전과
// 완전히 동일한 ALL 결과를 낸다 — 새 계산식이 아니라 기존 필터 조건에 store 조건 하나만
// 추가로 걸 뿐이다.
export async function buildCanonicalTotalSales({ since: sinceValue, until: untilValue, storeCode: storeCodeValue, workDir: workDirValue } = {}) {
  const since = assertInstagramRangeDate(sinceValue, "since");
  const until = assertInstagramRangeDate(untilValue, "until");
  if (since > until) {
    throw new Error("since must be before or equal to until");
  }
  const storeCode = storeCodeValue && storeCodeValue !== "ALL" ? String(storeCodeValue) : null;
  // STORE-BATCH-C: readEcountOfflineSalesSnapshot/refreshMonthlySales와 동일한 workDir
  // 주입 패턴 — 테스트가 실제 work/ 디렉터리를 건드리지 않고 격리된 임시 디렉터리로
  // 검증할 수 있게 한다. 생략 시(기존 모든 호출부) 기존 동작과 완전히 동일하다.
  const effectiveWorkDir = workDirValue || workDir;

  const onlineSource = await buildBrandSalesDiagnostics(since, until);
  const onlinePaidAmount = finiteNumberOrZero(onlineSource?.totals?.paidAmount);
  const months = instagramRangeMonthKeys(since, until);
  const missingMonths = [];
  const partialMonths = [];
  let offlineSalesAmount = 0;
  // STORE-BATCH-C: 요청 범위에 걸친 달들 중 하나라도 storeCode별 스냅샷이 없으면(=매장
  // 미분류 UNKNOWN 라인이 섞여 있으면) storeCode 필터 선택 시 정직하게 알려주기 위한
  // 신호. readEcountOfflineSalesSnapshot()이 이미 계산한 storesIncluded/storesMissing을
  // 월별로 그대로 모아 합집합만 낸다 — 새 계산 없음.
  const storesIncludedSet = new Set();
  const storesMissingSet = new Set();
  // STORE-BATCH-D: ALL 화면에서 "온라인/압구정/VAIL" 3축을 한 번에 보여주기 위한 매장별
  // 오프라인 합계. storeCode 필터와 무관하게(각 라인의 실제 storeCode 기준으로) 항상 함께
  // 계산한다 — offlineSalesAmount(필터 적용값)와 별개의 추가 필드일 뿐, 기존 계산식은
  // 그대로다(APGUJEONG+VAIL=OFFLINE, ONLINE+OFFLINE=TOTAL 불변).
  const offlineByStore = { APGUJEONG: 0, VAIL: 0 };

  for (const month of months) {
    const snapshot = await readEcountOfflineSalesSnapshot(month, { workDir: effectiveWorkDir });
    if (!snapshot) {
      missingMonths.push(month);
      continue;
    }

    const requested = monthRequestBounds(month, since, until);
    if (String(snapshot.periodStart || "") > requested.start || String(snapshot.periodEnd || "") < requested.end) {
      partialMonths.push(month);
    }
    for (const code of Array.isArray(snapshot.storesIncluded) ? snapshot.storesIncluded : []) storesIncludedSet.add(code);
    for (const code of Array.isArray(snapshot.storesMissing) ? snapshot.storesMissing : []) storesMissingSet.add(code);

    const lines = Array.isArray(snapshot.salesLines) ? snapshot.salesLines : Array.isArray(snapshot.rows) ? snapshot.rows : [];
    for (const line of lines) {
      const date = String(line?.date || "");
      const salesAmount = Number(line?.salesAmount);
      if (line?.isOfflineRevenue !== true || !Number.isFinite(salesAmount) || date < since || date > until) continue;
      if (Object.prototype.hasOwnProperty.call(offlineByStore, line?.storeCode)) offlineByStore[line.storeCode] += salesAmount;
      if (!storeCode || line?.storeCode === storeCode) offlineSalesAmount += salesAmount;
    }
  }

  const offlineComplete = missingMonths.length === 0 && partialMonths.length === 0;
  return {
    periodStart: since,
    periodEnd: until,
    storeCode,
    onlineSales: {
      paidAmount: onlinePaidAmount
    },
    offlineSales: {
      offlineSalesAmount,
      byStore: offlineByStore
    },
    totalSales: {
      amount: onlinePaidAmount + offlineSalesAmount
    },
    coverage: {
      online: true,
      offline: offlineComplete,
      complete: offlineComplete,
      partialMonths,
      missingMonths,
      storesIncluded: [...storesIncludedSet],
      storesMissing: [...storesMissingSet]
    }
  };
}

async function buildMonthlyArchiveSales(monthStart, monthEnd, commerceSource) {
  const month = monthStart.slice(0, 7);
  const onlinePaidAmount = finiteNumberOrZero(commerceSource?.totals?.paidAmount);
  const missingMonths = [];
  const partialMonths = [];
  let offlineSalesAmount = 0;
  const snapshot = await readEcountOfflineSalesSnapshot(month, { workDir });

  if (!snapshot) {
    missingMonths.push(month);
  } else {
    if (String(snapshot.periodStart || "") > monthStart || String(snapshot.periodEnd || "") < monthEnd) {
      partialMonths.push(month);
    }
    const lines = Array.isArray(snapshot.salesLines) ? snapshot.salesLines : Array.isArray(snapshot.rows) ? snapshot.rows : [];
    for (const line of lines) {
      const date = String(line?.date || "");
      const salesAmount = Number(line?.salesAmount);
      if (line?.isOfflineRevenue === true && Number.isFinite(salesAmount) && date >= monthStart && date <= monthEnd) {
        offlineSalesAmount += salesAmount;
      }
    }
  }

  const offlineComplete = missingMonths.length === 0 && partialMonths.length === 0;
  const offlineAmount = offlineComplete ? offlineSalesAmount : null;
  return {
    periodStart: monthStart,
    periodEnd: monthEnd,
    onlineSales: {
      paidAmount: onlinePaidAmount
    },
    offlineSales: {
      offlineSalesAmount: offlineAmount
    },
    totalSales: {
      amount: offlineComplete ? onlinePaidAmount + offlineSalesAmount : null
    },
    coverage: {
      online: true,
      offline: offlineComplete,
      complete: offlineComplete,
      partialMonths,
      missingMonths
    },
    provenance: {
      periodStart: monthStart,
      periodEnd: monthEnd,
      cafe24: {
        source: commerceSource?.source || null,
        through: monthEnd
      },
      ecount: {
        available: Boolean(snapshot),
        importedAt: snapshot?.importedAt || null,
        periodStart: snapshot?.periodStart || null,
        periodEnd: snapshot?.periodEnd || null
      }
    }
  };
}

async function buildClientsSourceCoverage(since, until, storeCode, onlineAvailable = true) {
  const includedMonths = [];
  const missingMonths = [];
  const partialMonths = [];
  for (const month of instagramRangeMonthKeys(since, until)) {
    const snapshot = await readEcountOfflineSalesSnapshot(month, { workDir, storeCode: storeCode || undefined });
    if (!snapshot) {
      missingMonths.push(month);
      continue;
    }
    includedMonths.push(month);
    const requested = monthRequestBounds(month, since, until);
    if (String(snapshot.periodStart || "") > requested.start || String(snapshot.periodEnd || "") < requested.end) partialMonths.push(month);
  }
  const offlineAvailable = missingMonths.length === 0 && partialMonths.length === 0;
  return {
    online: { available: onlineAvailable, status: onlineAvailable ? "available" : "unavailable" },
    offline: {
      available: offlineAvailable,
      status: offlineAvailable ? "available" : "unavailable",
      storesIncluded: storeCode && includedMonths.length ? [storeCode] : [],
      includedMonths,
      missingMonths,
      partialMonths
    },
    complete: onlineAvailable && offlineAvailable
  };
}

async function monthlyOptionalSource(load) {
  try {
    const data = await load();
    if (data?.error) return { available: false, error: safeErrorMessage(data.error), data: {} };
    return { available: true, error: null, data };
  } catch (error) {
    return { available: false, error: safeErrorMessage(error), data: {} };
  }
}

// Align current-month sales to the earliest available reporting boundary.
export function currentMonthSalesCutoff(monthEnd, today, snapshotThrough) {
  return [monthEnd, today, snapshotThrough].sort()[0];
}

// Current month only: the last date both online and offline are known (ECOUNT covers the month from
// its first day). Monthly and the Clients "this month" view share this one rule.
async function currentMonthAsOf(month) {
  if (month !== currentMonth()) return null;
  const monthStart = `${month}-01`;
  const monthEnd = monthEndKey(month);
  const snapshot = await readEcountOfflineSalesSnapshot(month, { workDir });
  const snapshotThrough = String(snapshot?.periodEnd || "");
  if (!(String(snapshot?.periodStart || "") <= monthStart && snapshotThrough >= monthStart)) return null;
  const today = todayKey();
  const asOfDate = currentMonthSalesCutoff(monthEnd, today, snapshotThrough);
  return { asOfDate, offlineThrough: snapshotThrough, currentMonthInProgress: asOfDate < monthEnd, uncollectedThroughToday: asOfDate < today };
}

export async function buildMonthlyArchive(month) {
  if (!isValidMonthKey(month)) {
    throw new Error("month는 YYYY-MM 형식이어야 합니다.");
  }

  const monthStart = `${month}-01`;
  const monthEnd = monthEndKey(month);
  const [commerceSource, metaSummaryResult, metaFullReportResult, instagramResult] = await Promise.all([
    buildBrandSalesDiagnostics(monthStart, monthEnd),
    monthlyOptionalSource(() => buildMetaAdsSummaryWithCache(monthStart, monthEnd)),
    monthlyOptionalSource(() => buildMetaAdsFullReportWithCache(monthStart, monthEnd)),
    monthlyOptionalSource(() => buildInstagramMonthlyDataWithCache(month))
  ]);
  const metaSummary = metaSummaryResult.data;
  const metaFullReport = metaFullReportResult.data;
  const instagram = instagramResult.data;

  const commerceTotals = commerceSource.totals || {};
  const { brandSales, sourceImportedAt: brandSalesSourceImportedAt } = await buildMonthlyArchiveBrandSales(monthStart, monthEnd, commerceSource);
  const commerce = {
    paidAmount: commerceTotals.paidAmount,
    orderCount: commerceTotals.orderCount,
    averageOrderValue: commerceTotals.averageOrderValue,
    excludedOrderCount: commerceSource.excludedOrderCount,
    paymentMethods: commerceSource.paymentMethods || [],
    brandSales,
    brandSalesBasis: "online_offline",
    brandSalesSourceImportedAt,
    productSales: commerceSource.products || []
  };
  let sales = await buildMonthlyArchiveSales(monthStart, monthEnd, commerceSource);

  // Current month: align online/offline sales to the last available ECOUNT date.
  // Historical monthly archives retain their existing coverage policy.
  {
    const asOf = await currentMonthAsOf(month);
    if (asOf) {
      const { asOfDate } = asOf;
      const bounded = await buildCanonicalTotalSales({
        since: monthStart,
        until: asOfDate
      });
      const complete = bounded.coverage.complete;

      sales = {
        ...sales,
        periodEnd: asOfDate,
        onlineSales: bounded.onlineSales,
        offlineSales: {
          offlineSalesAmount: complete
            ? bounded.offlineSales.offlineSalesAmount
            : null
        },
        totalSales: {
          amount: complete ? bounded.totalSales.amount : null
        },
        coverage: {
          ...bounded.coverage,
          asOfDate,
          currentMonthInProgress: asOf.currentMonthInProgress,
          uncollectedThroughToday: asOf.uncollectedThroughToday
        },
        provenance: {
          ...sales.provenance,
          periodEnd: asOfDate,
          cafe24: {
            ...sales.provenance.cafe24,
            through: asOfDate
          }
        }
      };
    }
  }

  const metaTotals = metaSummary.totals || {};
  const metaAvailable = metaSummaryResult.available && metaFullReportResult.available;
  const spend = metaAvailable ? Number(metaTotals.spend || 0) : null;
  const purchaseValue = metaAvailable ? Number(metaTotals.purchaseValue || 0) : null;
  const paidAmount = Number(commerce.paidAmount || 0);
  const cafeReady = !commerceSource.error && !commerceSource.cacheWarning && Number.isFinite(paidAmount);
  const metaReady = !metaSummary.error && metaTotals.purchaseValue !== null && metaTotals.purchaseValue !== undefined && metaTotals.purchaseValue !== "";
  const comparable = cafeReady && metaReady && paidAmount > 0 && purchaseValue > 0;
  const reconciliation = metaFullReport.reconciliation || {};
  const spendTolerance = Math.max(100, Math.abs(Number(reconciliation.metaAccountSpend || 0)) * 0.005);
  const purchaseValueTolerance = Math.max(100, Math.abs(Number(reconciliation.metaAccountPurchaseValue || 0)) * 0.005);
  const reconciliationStatus = reconciliation.metaAccountSpend === undefined || reconciliation.metaAccountPurchaseValue === undefined
    ? null
    : (Math.abs(Number(reconciliation.spendDiff || 0)) <= spendTolerance && Math.abs(Number(reconciliation.purchaseValueDiff || 0)) <= purchaseValueTolerance ? "matched" : "mismatch");
  const fullReportRows = metaFullReport.rows || [];
  const marketing = {
    status: { available: metaAvailable, error: metaAvailable ? null : metaSummaryResult.error || metaFullReportResult.error },
    spend,
    purchaseValue,
    adSpendShare: metaAvailable && paidAmount > 0 ? spend / paidAmount * 100 : null,
    mismatchRate: comparable ? Math.abs(purchaseValue - paidAmount) / paidAmount * 100 : null,
    comparable,
    activeCampaignCount: metaAvailable ? fullReportRows.filter(isMetaAdsExecutedRow).length : null,
    inactiveCampaignCount: metaAvailable ? fullReportRows.filter((row) => !isMetaAdsExecutedRow(row)).length : null,
    unlistedCampaignCount: metaAvailable ? Number(reconciliation.unlistedCampaignCount || 0) : null,
    reconciliationStatus: metaAvailable ? reconciliationStatus : null,
    attentionCampaigns: []
  };

  const posts = instagram.posts || [];
  const account = instagram.account || {};
  const rate = (value, base) => {
    const denominator = Number(base || 0);
    return denominator ? Number(value || 0) / denominator * 100 : 0;
  };
  const postMetrics = (post) => {
    const reach = Number(post.reach || 0);
    const views = Number(post.views || 0);
    return {
      saveRate: rate(post.saves, reach || views),
      shareRate: rate(post.shares, reach || views)
    };
  };
  const average = (values) => {
    const usable = (values || []).filter((value) => Number.isFinite(Number(value)));
    return usable.length ? usable.reduce((total, value) => total + Number(value), 0) / usable.length : 0;
  };
  const postSum = (items, key) => (items || []).reduce((total, item) => total + Number(item?.[key] || 0), 0);
  const topPostsBy = (selector, count = 3) => [...posts].sort((left, right) => Number(selector(right) || 0) - Number(selector(left) || 0)).slice(0, count);
  const averageSaveRate = average(posts.map((post) => postMetrics(post).saveRate));
  const contentTypes = ["릴스", "카드뉴스", "피드"];
  const formatMix = contentTypes.map((type) => {
    const group = posts.filter((post) => (post.type || "피드") === type);
    return {
      type,
      count: group.length,
      percentage: posts.length ? group.length / posts.length * 100 : 0,
      reach: postSum(group, "reach"),
      saves: postSum(group, "saves"),
      shares: postSum(group, "shares"),
      avgSaveRate: average(group.map((post) => postMetrics(post).saveRate))
    };
  });
  const content = {
      status: { available: instagramResult.available, error: instagramResult.error },
      totalViews: instagramResult.available ? postSum(posts, "views") : null,
      totalShares: instagramResult.available ? postSum(posts, "shares") : null,
      totalLikes: instagramResult.available ? postSum(posts, "likes") : null,
      totalSaves: instagramResult.available ? postSum(posts, "saves") : null,
      averageSaveRate: instagramResult.available ? averageSaveRate : null,
      postCount: instagramResult.available ? posts.length : null,
      followerDelta: instagramResult.available ? account.followerDelta ?? null : null,
      formatMix: instagramResult.available ? formatMix : [],
      topContent: instagramResult.available ? topPostsBy((post) => post.views, 3) : [],
      aboveAverageSaveRatePosts: instagramResult.available ? posts.filter((post) => postMetrics(post).saveRate > averageSaveRate).slice(0, 3) : []
  };

  return {
    month,
    generatedAt: new Date().toISOString(),
    dataVersion: 1,
    status: "draft",
    sales,
    provenance: sales.provenance,
    commerce,
    marketing,
    content
  };
}

// STEP67-3: 오프라인 브랜드 귀속을 Resolver F 대신 공식 Unified Identity Pipeline으로
// 일원화한다. identityContext는 요청마다 loadResolverContext()로 로딩하고, 2차(온라인
// 카탈로그) 조회원은 Resolver F가 쓰던 것과 동일한 brandSales/productSales를 그대로
// 재사용한다(새 데이터 소스 없음 — buildOnlineCatalogRegistry가 Brand Master에 실재하는
// brand_code만 등록하므로 임의 canonical을 새로 만들지 않는다).
// NEXT-MONTHLY-FIRST-MERGE-FRESHNESS-MARKER-FIX: 이 함수가 이미 읽은 ECOUNT 스냅샷의
// importedAt을 brandSales와 함께 반환한다 — buildMonthlyArchive()가 이 값을
// commerce.brandSalesSourceImportedAt으로 즉시 기록해야, 방금 만든(이미 성공적으로
// 병합된) 아카이브가 다음 서빙 시 enrichMonthlyArchiveBrandSales()에 의해 "stale"로
// 오판돼 다시 병합되는(SECOND MERGE, docs/reports/NEXT-JULY-HISTORICAL-ONLINE-
// SNAPSHOT-FORENSICS.md §3) 사고를 막는다. 새 스냅샷 읽기를 추가하지 않고, 이미
// 호출 중인 readEcountOfflineSalesSnapshot()의 결과를 그대로 재사용한다.
// SPLIT_CODE_IDENTITY dry-run: monthly attribution before/after through the official pipeline
// (mergeOfflineBrandSales + Unified Identity) with the canonical state swapped in memory. Offline lines
// are re-resolved; online paid amounts follow Cafe24 code ownership by period (approvedCafe24BrandCode).
// Reads only; nothing is written.
async function buildSplitAttributionPreview(plan, beforeCanonical) {
  const code = plan.newIdentity.brand_code;
  const oldCode = plan.oldIdentity.brand_code;
  const months = [];
  for (let month = plan.effectiveMonth; month <= currentMonth();) {
    months.push(month);
    const [year, m] = month.split("-").map(Number);
    month = m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, "0")}`;
  }
  const rows = [];
  for (const month of months) {
    const since = `${month}-01`;
    const until = monthEndKey(month);
    const archive = await readMonthlyArchive(month).catch(() => null);
    const snapshot = await readEcountOfflineSalesSnapshot(month, { workDir });
    const lines = Array.isArray(snapshot?.salesLines) ? snapshot.salesLines : [];
    const onlineCatalog = archive?.commerce ? { brands: archive.commerce.brandSales || [], products: archive.commerce.productSales || [] } : undefined;
    const [before, after] = await Promise.all([
      loadResolverContext({ workDir, onlineCatalog, brandMaster: beforeCanonical }),
      loadResolverContext({ workDir, onlineCatalog, brandMaster: plan.canonical, productRegistry: plan.productRegistry })
    ]).then(([a, b]) => [mergeOfflineBrandSales({ offlineLines: lines, since, until, identityContext: a }), mergeOfflineBrandSales({ offlineLines: lines, since, until, identityContext: b })]);
    const offline = (list, brandCode) => list.find((row) => row.brand_code === brandCode)?.offlineSalesAmount || 0;
    const sum = (list) => list.reduce((total, row) => total + Number(row.offlineSalesAmount || 0), 0);
    const savedRow = (archive?.commerce?.brandSales || []).find((row) => row.brand_code === code) || null;
    const online = Number(savedRow?.onlinePaidAmount || 0);
    const onlineOwnerAfter = approvedCafe24BrandCode(code, plan.canonical, { since, until });
    const side = (brandCode, onlineAmount) => ({ brandCode, online: onlineAmount, offline: offline(after, brandCode), total: onlineAmount + offline(after, brandCode) });
    const oldAfter = side(oldCode, onlineOwnerAfter === oldCode ? online : 0);
    const newAfter = side(code, onlineOwnerAfter === code ? online : 0);
    const beforeTotal = online + offline(before, code);
    rows.push({
      month,
      treatment: archive?.archiveStatus === "saved" ? "ARCHIVE_REBUILD" : lines.length ? "REALTIME" : "UNAVAILABLE",
      savedArchive: savedRow ? { brandCode: code, brandName: savedRow.brand_name, online: savedRow.onlinePaidAmount, offline: savedRow.offlineSalesAmount, total: savedRow.salesAmount } : null,
      before: { brandCode: code, brandName: plan.oldIdentity.brand_name, online, offline: offline(before, code), total: beforeTotal, unassignedOffline: offline(before, "UNASSIGNED") },
      after: { old: { name: plan.oldIdentity.brand_name, ...oldAfter }, new: { name: plan.newIdentity.brand_name, ...newAfter }, unassignedOnline: onlineOwnerAfter === "UNASSIGNED" ? online : 0, unassignedOffline: offline(after, "UNASSIGNED") },
      monthOfflineTotal: { before: sum(before), after: sum(after), preserved: sum(before) === sum(after) },
      // Old row + offline that leaves UNASSIGNED must equal the two identities (+ unassigned online) after.
      reconciliation: (() => {
        const left = beforeTotal + offline(before, "UNASSIGNED") - offline(after, "UNASSIGNED");
        const right = oldAfter.total + newAfter.total + (onlineOwnerAfter === "UNASSIGNED" ? online : 0);
        return { beforeCodeTotalPlusResolvedUnassigned: left, afterOldPlusNew: right, balanced: left === right };
      })()
    });
  }
  return { months: rows };
}

// Read-back after a split, against the files actually on disk and the live resolver.
async function verifyIdentitySplit(dry) {
  const canonical = JSON.parse(await readFile(join(workDir, "brand-master.json"), "utf8"));
  const policies = JSON.parse(await readFile(join(workDir, "brand-commercial-policy.json"), "utf8")).policies || [];
  const candidate = (await readPendingBrands(workDir)).candidates.find((c) => c.id === dry.preconditions.pendingId) || null;
  const context = await loadResolverContext({ workDir });
  checkSplitReadBack(dry, { brands: Array.isArray(canonical) ? canonical : canonical.brands || [], policies, candidate,
    resolveName: (name) => resolveIdentity({ productName: `${name} / identity split probe` }, context).brand?.brandCode ?? null });
}

const identitySplitRunner = createIdentitySplitRunner({
  enabled: () => env.CODE_IDENTITY_SPLIT_WRITE === "on",
  busy: () => identityRekeyRunner.isRunning(),
  planDryRun: async (id) => splitCodeIdentity(workDir, { id, action: SPLIT_ACTION }, buildIntelligenceBrandRegistry, { sources: await loadCurrentPendingBrandSources(), dryRun: true, preview: buildSplitAttributionPreview }),
  readCandidate: async (id) => (await readPendingBrands(workDir)).candidates.find((c) => c.id === id) || null,
  archiveCheck: (month) => rebuildArchiveBrandAttribution(month, null, { dryRun: true }),
  split: async (id, version) => splitCodeIdentity(workDir, { id, action: SPLIT_ACTION, expectedVersion: version }, buildIntelligenceBrandRegistry, { sources: await loadCurrentPendingBrandSources(), dryRun: false }),
  verifySplit: verifyIdentitySplit,
  rebuild: (month, backupId, dryRun) => rebuildArchiveBrandAttribution(month, backupId, { dryRun }),
  archiveRows: async (month) => (await readMonthlyArchive(month))?.commerce?.brandSales || [],
  restore: (backupId) => restoreIdentitySplitBackup(workDir, backupId)
});

// Read-only plan for REKEY_INTERNAL_IDENTITY: nothing here writes. Months start at the first saved
// archive that carries the code. `resolver` records every Brand Master name -> code so the read-back can
// prove only the re-keyed identity moved.
async function planRekeyDryRun(code) {
  const canonical = JSON.parse(await readFile(join(workDir, "brand-master.json"), "utf8"));
  const policies = JSON.parse(await readFile(join(workDir, "brand-commercial-policy.json"), "utf8").catch(() => '{"policies":[]}'));
  const productRegistry = JSON.parse(await readFile(join(workDir, "product-registry.json"), "utf8").catch(() => '{"entries":[]}'));
  const pending = await readPendingBrands(workDir);
  const plan = planInternalRekey({ canonical, policies, productRegistry, cafe24Brands: await fetchCafe24BrandList(), pendingCandidates: pending.candidates || [], input: { code } });
  if (plan.status !== "PLANNED") return plan;
  const archiveMonths = (await fsReaddir(join(workDir, "monthly")).catch(() => [])).map((f) => f.match(/^(\d{4}-\d{2})\.json$/)?.[1]).filter(Boolean).sort();
  let fromMonth = currentMonth();
  for (const month of archiveMonths) {
    if (((await readMonthlyArchive(month))?.commerce?.brandSales || []).some((row) => row.brand_code === code)) { fromMonth = month; break; }
  }
  const preview = await previewInternalRekey(plan, canonical, { workDir, fromMonth, toMonth: currentMonth(), closedBefore: currentMonth() });
  const derived = buildIntelligenceBrandRegistry(plan.canonical.brands || plan.canonical);
  const ids = new Set([code, plan.identity.brand_code]);
  const compatBefore = JSON.parse(await readFile(join(workDir, "intelligence/brand-master-list.json"), "utf8").catch(() => "[]"));
  const aliasesBefore = JSON.parse(await readFile(join(workDir, "intelligence/brand-aliases.json"), "utf8").catch(() => "[]"));
  const compatibility = { before: { brands: compatBefore.filter((b) => ids.has(b.id)), aliases: aliasesBefore.filter((a) => ids.has(a.brandId)) },
    after: { brands: derived.brands.filter((b) => ids.has(b.id)), aliases: derived.aliases.filter((a) => ids.has(a.brandId)) } };
  const sources = { brandMasterUpdatedAt: canonical.updatedAt ?? null, pendingUpdatedAt: pending.updatedAt ?? null,
    pendingCounts: (pending.candidates || []).reduce((counts, c) => ({ ...counts, [c.status]: (counts[c.status] || 0) + 1 }), {}),
    ecountImportedAt: Object.fromEntries(await Promise.all(preview.months.map(async (m) => [m.month, (await readEcountOfflineSalesSnapshot(m.month, { workDir }))?.importedAt ?? null]))) };
  return { status: plan.status, version: plan.version, preconditions: plan.preconditions, identity: plan.identity,
    diff: { ...plan.diff, compatibility, sourcing: preview.sourcing }, months: preview.months, sources, resolver: await resolverSnapshot() };
}

async function resolverSnapshot() {
  const context = await loadResolverContext({ workDir });
  const names = [...new Set(context.brandMaster.brands.flatMap((b) => [b.brand_name, ...parseBrandAliases(b.name_aliases)]).filter(Boolean))].sort();
  return Object.fromEntries(names.map((name) => [name, resolveIdentity({ productName: `${name} / rekey probe` }, context).brand?.brandCode ?? null]));
}

// Read-back after a re-key, against the files on disk, the live resolver and the commercial-policy service.
async function verifyInternalRekey(dry) {
  const fail = (message) => { throw Object.assign(new Error(message), { code: "READ_BACK_MISMATCH", status: 409 }); };
  const from = dry.preconditions.code;
  const to = dry.identity.brand_code;
  const brands = JSON.parse(await readFile(join(workDir, "brand-master.json"), "utf8")).brands || [];
  const entries = brands.filter((b) => b.brand_code === to);
  if (entries.length !== 1 || JSON.stringify(entries[0]) !== JSON.stringify(dry.identity)) fail(`Brand Master entry ${to} is not the planned identity`);
  if (brands.some((b) => b.brand_code === from)) fail(`${from} still owns a Brand Master entry`);
  const policies = JSON.parse(await readFile(join(workDir, "brand-commercial-policy.json"), "utf8")).policies || [];
  if (policies.some((p) => p.brand_code === from)) fail(`policy rows left on ${from}`);
  const compat = JSON.parse(await readFile(join(workDir, "intelligence/brand-master-list.json"), "utf8"));
  if (compat.some((b) => b.id === from) || !compat.some((b) => b.id === to)) fail("compatibility list not re-keyed");
  const sourcing = (JSON.parse(await readFile(join(workDir, "brand-sourcing-master.json"), "utf8")).brands || []);
  const row = sourcing.find((b) => b.brand_code === to);
  if (sourcing.some((b) => b.brand_code === from) || !row || row.sourcing_type !== dry.diff.sourcing.before.sourcing_type ||
      JSON.stringify(row.coverage) !== JSON.stringify(dry.diff.sourcing.before.coverage)) fail("sourcing master not carried over");
  const capture = capturingResponse();
  await handleIntelligenceRequest({ method: "GET", url: `/api/intelligence/commercial-policy?brand_code=${encodeURIComponent(to)}`, headers: { host: "internal" } }, capture);
  if (capture.body?.policy_status !== "SOURCING_DEFAULT" || capture.body?.fallback?.sourcing_type !== dry.diff.sourcing.before.sourcing_type) fail(`effective policy for ${to} is ${capture.body?.policy_status}`);
  const after = await resolverSnapshot();
  for (const [name, code] of Object.entries(dry.resolver)) {
    const expected = code === from ? to : code;
    if (after[name] !== expected) fail(`resolver maps ${name} to ${after[name] ?? "nothing"}, expected ${expected}`);
  }
  const pending = await readPendingBrands(workDir);
  const counts = (pending.candidates || []).reduce((acc, c) => ({ ...acc, [c.status]: (acc[c.status] || 0) + 1 }), {});
  if (JSON.stringify(counts) !== JSON.stringify(dry.sources.pendingCounts)) fail("pending counts changed");
}

const identityRekeyRunner = createIdentityRekeyRunner({
  enabled: () => env.CODE_IDENTITY_SPLIT_WRITE === "on",
  busy: () => identitySplitRunner.isRunning(),
  plan: planRekeyDryRun,
  write: async (code, version, archiveMonths) => rekeyInternalIdentity(workDir, { code, expectedVersion: version }, buildIntelligenceBrandRegistry, { cafe24Brands: await fetchCafe24BrandList(), archiveMonths }),
  verify: verifyInternalRekey,
  rebuild: (month, backupId, dryRun) => rebuildArchiveBrandAttribution(month, backupId, { dryRun }),
  archiveRows: async (month) => (await readMonthlyArchive(month))?.commerce?.brandSales || [],
  restore: (backupId) => restoreIdentitySplitBackup(workDir, backupId)
}, { registry: createSplitTokenRegistry() });

// Recompute only commerce.brandSales of a saved archive after an identity split. `before` uses the
// Brand Master / Product Registry captured in the split backup, `after` the current files; both go
// through the official offline merge. Sales totals and all other sections are left as saved.
async function rebuildArchiveBrandAttribution(month, backupId, { dryRun = true } = {}) {
  if (!isValidMonthKey(month) || month >= currentMonth()) throw Object.assign(new Error("Only a closed month can be rebuilt"), { code: "VALIDATION_FAILED", status: 400 });
  const archive = await readMonthlyArchive(month);
  if (!archive || archive.archiveStatus !== "saved") throw Object.assign(new Error("No saved archive for this month"), { code: "NOT_FOUND", status: 404 });
  // Without a backupId (dry-run only) `before` is the current state: a consistency check that the
  // canonical merge reproduces the saved archive before any split is attempted.
  if (!backupId && !dryRun) throw Object.assign(new Error("backupId from the split is required to write"), { code: "VALIDATION_FAILED", status: 400 });
  const backup = backupId ? await readIdentitySplitBackup(workDir, backupId) : null;
  const backupJson = async (relativePath) => (backup?.manifest.files.find((f) => f.relativePath === relativePath)?.existed ? JSON.parse(await readFile(join(backup.dir, relativePath), "utf8")) : null);
  const snapshot = await readEcountOfflineSalesSnapshot(month, { workDir });
  const offlineLines = Array.isArray(snapshot?.salesLines) ? snapshot.salesLines : [];
  const onlineCatalog = { brands: archive.commerce?.brandSales || [], products: archive.commerce?.productSales || [] };
  const since = `${month}-01`;
  const until = monthEndKey(month);
  const [beforeContext, afterContext] = await Promise.all([
    loadResolverContext({ workDir, onlineCatalog, brandMaster: (await backupJson("brand-master.json")) || undefined, productRegistry: (await backupJson("product-registry.json")) || undefined }),
    loadResolverContext({ workDir, onlineCatalog })
  ]);
  const before = mergeOfflineBrandSales({ offlineLines, since, until, identityContext: beforeContext });
  const after = mergeOfflineBrandSales({ offlineLines, since, until, identityContext: afterContext });
  // Relabel only codes whose canonical name actually changed between the backup and now.
  const beforeNames = new Map(beforeContext.brandMaster.brands.map((brand) => [brand.brand_code, brand.brand_name]));
  const names = new Map(afterContext.brandMaster.brands.filter((brand) => brand.brand_name && beforeNames.get(brand.brand_code) !== brand.brand_name).map((brand) => [brand.brand_code, brand.brand_name]));
  const result = rebuildArchiveBrandSales({ brandSales: archive.commerce?.brandSales || [], before, after, names });
  const summary = { ok: true, dryRun, month, backupId: backupId || null, changes: result.changes, totals: result.totals, salesUnchanged: true };
  if (dryRun) return summary;
  const next = { ...archive, commerce: { ...archive.commerce, brandSales: result.brandSales, brandSalesAttributionRebuild: { backupId, at: new Date().toISOString() } }, archiveStatus: "saved" };
  await writeMonthlyArchive(month, next);
  const readBack = await readMonthlyArchive(month);
  return { ...summary, readBack: { salesTotal: readBack?.sales?.totalSales?.amount ?? null, brandSalesRows: readBack?.commerce?.brandSales?.length ?? 0 } };
}

async function buildMonthlyArchiveBrandSales(monthStart, monthEnd, commerceSource) {
  const snapshot = await readEcountOfflineSalesSnapshot(monthStart.slice(0, 7), { workDir });
  const offlineLines = Array.isArray(snapshot?.salesLines)
    ? snapshot.salesLines
    : Array.isArray(snapshot?.rows)
      ? snapshot.rows
      : [];
  const identityContext = await loadResolverContext({
    workDir,
    onlineCatalog: { brands: commerceSource?.brands || [], products: commerceSource?.products || [] }
  });
  const brandSales = mergeOfflineBrandSales({
    brandSales: commerceSource?.brands || [],
    onlinePaidAmount: Number(commerceSource?.totals?.paidAmount || 0),
    offlineLines,
    since: monthStart,
    until: monthEnd,
    identityContext
  });
  return { brandSales, sourceImportedAt: snapshot?.importedAt || null };
}

// Monthly Store Performance breakdown 전용 어댑터. 새 브랜드 계산을 만들지 않고
// STEP67-3의 공식 mergeOfflineBrandSales + Unified Identity 결과를 매장별 salesLines에
// 그대로 적용한다. 온라인 seed는 비워 Store TOP BRAND를 offline-only로 유지한다.
export function buildStoreOfflineBrandSales(snapshot, { since = "", until = "", identityContext } = {}) {
  const lines = Array.isArray(snapshot?.salesLines)
    ? snapshot.salesLines
    : Array.isArray(snapshot?.rows)
      ? snapshot.rows
      : [];
  return Object.fromEntries(KNOWN_STORE_CODES.map((storeCode) => [storeCode, mergeOfflineBrandSales({
    brandSales: [],
    onlinePaidAmount: 0,
    offlineLines: lines.filter((line) => line?.storeCode === storeCode),
    since,
    until,
    identityContext
  })]));
}

export function buildStoreProductIntelligence(lines = [], productRegistry = {}, brandRegistry = null) {
  const identityIndex = buildStoreProductIdentityIndex(productRegistry);
  const items = new Map();
  let resolvedLines = 0;
  let unresolvedLines = 0;
  const resolvedBy = {};
  const unresolvedBy = {};
  for (const line of lines.filter((item) => item?.isOfflineRevenue === true)) {
    const resolution = resolveStoreProductIdentity(line, identityIndex, brandRegistry);
    if (resolution.status !== "resolved") {
      unresolvedLines += 1;
      unresolvedBy[resolution.reason] = (unresolvedBy[resolution.reason] || 0) + 1;
      continue;
    }
    const entry = resolution.entry;
    resolvedLines += 1;
    resolvedBy[resolution.method] = (resolvedBy[resolution.method] || 0) + 1;
    const current = items.get(entry.canonicalProductId) || {
      product_code: entry.canonicalProductId,
      product_name: entry.canonicalProductName,
      brand_code: entry.brandId,
      brand_name: entry.brandName,
      quantitySold: 0,
      salesAmount: 0,
      orderKeys: new Set(),
      matchingEvidence: new Set()
    };
    current.quantitySold += Number(line?.quantity || 0);
    current.salesAmount += Number(line?.salesAmount || 0);
    current.orderKeys.add(`${line?.date || ""}|${line?.documentNo || line?.slipNo || ""}`);
    for (const evidence of resolution.evidence) current.matchingEvidence.add(evidence);
    items.set(entry.canonicalProductId, current);
  }

  return {
    available: true,
    items: [...items.values()].map(({ orderKeys, matchingEvidence, ...item }) => ({ ...item, orderCount: orderKeys.size, matchingEvidence: [...matchingEvidence] }))
      .filter((item) => item.quantitySold !== 0 || item.salesAmount !== 0)
      .sort((left, right) => right.quantitySold - left.quantitySold || right.salesAmount - left.salesAmount || left.product_name.localeCompare(right.product_name)),
    coverage: { resolvedLines, unresolvedLines, resolvedBy, unresolvedBy }
  };
}

const STORE_CATEGORY_NAMES = new Map([
  ["TOP", "상의"], ["BOTTOM", "하의"], ["OUTER", "아우터"], ["DRESS", "드레스"],
  ["BAG", "가방"], ["FOOTWEAR", "신발"], ["HEADWEAR", "모자"], ["JEWELRY", "주얼리"],
  ["ACCESSORY", "액세서리"], ["OTHER", "기타"], ["UNCLASSIFIED", "미분류"]
]);

export function buildStoreCategoryIntelligence(lines = [], identityContext = {}) {
  const index = buildStoreProductIdentityIndex(identityContext.productRegistry);
  const master = identityContext.categoryMaster || {};
  const byProductNo = new Map((master.manualOverrides || []).filter((row) => row?.productNo).map((row) => [String(row.productNo), row.categoryCode]));
  const byProductCode = new Map();
  for (const row of master.manualOverrides || []) if (row?.productCode) byProductCode.set(String(row.productCode), row.categoryCode);
  for (const row of master.modelAssignments || []) for (const code of row?.productCodes || []) byProductCode.set(String(code), row.categoryCode);
  const categories = new Map();
  let totalRevenue = 0;
  for (const line of lines.filter((row) => row?.isOfflineRevenue === true)) {
    const revenue = Number(line?.salesAmount || 0);
    totalRevenue += revenue;
    const resolution = resolveStoreProductIdentity(line, index, identityContext.brandRegistry);
    let code = "UNCLASSIFIED";
    if (resolution.status === "resolved") {
      const product = (resolution.entry?.ecount?.matchedProducts || []).find((row) => (
        storeProductIdentityKey(row?.productName, row?.size) === storeProductIdentityKey(line.productName, line.specification)
      ));
      code = classifyProductCategory({
        productNo: resolution.entry?.cafe24?.productNo,
        productName: resolution.entry?.canonicalProductName || product?.productName,
        prodCd: product?.prodCd,
        overrides: { byProductNo, byProductCode }
      }).code;
    }
    const current = categories.get(code) || { code, name: STORE_CATEGORY_NAMES.get(code) || code, revenue: 0, itemCount: 0, orderKeys: new Set() };
    current.revenue += revenue;
    current.itemCount += Number(line?.quantity || 0);
    current.orderKeys.add(`${line?.date || ""}|${line?.documentNo || line?.slipNo || ""}`);
    categories.set(code, current);
  }
  const items = [...categories.values()].map(({ orderKeys, ...row }) => ({
    ...row,
    transactionCount: orderKeys.size,
    share: totalRevenue ? row.revenue / totalRevenue * 100 : 0
  })).sort((left, right) => right.revenue - left.revenue || left.code.localeCompare(right.code));
  const unclassifiedRevenue = items.find((row) => row.code === "UNCLASSIFIED")?.revenue || 0;
  return { available: true, items, coverage: { totalRevenue, assignedRevenue: totalRevenue - unclassifiedRevenue, unclassifiedRevenue } };
}

// A missing amount is unknown, never 0: Number(null) is 0, so test for null/undefined/"" first.
export function finiteOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function reconcileHistoricalClientsSummary(summary, detailSummary, archive, { basis = "saved_monthly_archive" } = {}) {
  const totalSalesAmount = finiteOrNull(archive?.sales?.totalSales?.amount);
  const attributedRevenue = finiteOrNull(detailSummary?.totalSalesAmount) ?? 0;
  const purchases = finiteOrNull(summary?.totalPurchaseCount);
  return {
    summary: {
      ...summary,
      onlineSalesAmount: finiteOrNull(archive?.sales?.onlineSales?.paidAmount),
      offlineSalesAmount: finiteOrNull(archive?.sales?.offlineSales?.offlineSalesAmount),
      totalSalesAmount,
      avgOrderValue: totalSalesAmount !== null && purchases > 0 ? totalSalesAmount / purchases : null
    },
    accounting: {
      basis,
      attributedRevenue,
      unassignedRevenue: totalSalesAmount === null ? null : totalSalesAmount - attributedRevenue
    }
  };
}

// Closed-month Monthly view: the same rule as Clients (resolveHistoricalClientsSales). A complete archive
// shows the live canonical online + the saved archive offline; a null archive offline shows the canonical
// known amounts with partial coverage. The saved archive is immutable; its online stays as audit metadata
// in sales.reconciliation. Without a canonical result the archive amounts are shown unchanged.
export function resolveHistoricalMonthlySales({ sales, canonical, offlineThrough, since, until }) {
  const archiveOnlineAmount = finiteOrNull(sales?.onlineSales?.paidAmount);
  const archiveOfflineAmount = finiteOrNull(sales?.offlineSales?.offlineSalesAmount);
  if (!canonical) {
    return { ...sales, reconciliation: { basis: "saved_monthly_archive", onlineBasis: "saved_monthly_archive", canonicalOnlineAmount: null,
      archiveOnlineAmount, onlineDeltaFromArchive: null, offlineBasis: "saved_monthly_archive", archiveOfflineAmount } };
  }
  const resolved = resolveHistoricalClientsSales({ summary: {}, detailSummary: {}, archive: { sales }, canonical, offlineThrough, since, until });
  const { attributedRevenue, unassignedRevenue, ...accounting } = resolved.accounting;
  return {
    ...sales,
    onlineSales: { ...sales?.onlineSales, paidAmount: resolved.summary.onlineSalesAmount },
    offlineSales: { ...sales?.offlineSales, offlineSalesAmount: resolved.summary.offlineSalesAmount },
    totalSales: { ...sales?.totalSales, amount: resolved.summary.totalSalesAmount },
    reconciliation: resolved.asOf
      ? { ...accounting, canonicalOnlineAmount: finiteOrNull(canonical?.onlineSales?.paidAmount), archiveOnlineAmount, archiveOfflineAmount, asOf: resolved.asOf }
      : accounting
  };
}

async function historicalMonthlySalesView(month, sales) {
  const since = `${month}-01`;
  const until = monthEndKey(month);
  const canonical = await buildCanonicalTotalSales({ since, until }).catch(() => null);
  const snapshot = finiteOrNull(sales?.offlineSales?.offlineSalesAmount) === null ? await readEcountOfflineSalesSnapshot(month, { workDir }) : null;
  return resolveHistoricalMonthlySales({ sales, canonical, offlineThrough: snapshot?.periodEnd || null, since, until });
}

// Closed month, saved archive. A complete archive keeps the saved reconciliation. An archive whose total
// is null (offline coverage ended before month end) shows the canonical known amounts for the same range,
// the /api/sales/total figures, with coverage kept partial and the offline-through date. Nothing is
// estimated for the missing days; amounts the canonical source does not know stay null.
export function resolveHistoricalClientsSales({ summary, detailSummary, archive, canonical, offlineThrough, since, until }) {
  const archiveOffline = finiteOrNull(archive?.sales?.offlineSales?.offlineSalesAmount);
  if (archiveOffline !== null) {
    // Complete month: online is the live canonical amount (it reflects post-close Cafe24 claims the
    // archive froze before); offline stays the saved archive (ECOUNT). The archive online is kept for audit.
    const archiveOnline = finiteOrNull(archive?.sales?.onlineSales?.paidAmount);
    const canonicalOnline = finiteOrNull(canonical?.onlineSales?.paidAmount);
    const online = canonicalOnline ?? archiveOnline;
    const merged = { sales: { onlineSales: { paidAmount: online }, offlineSales: { offlineSalesAmount: archiveOffline }, totalSales: { amount: online === null ? null : online + archiveOffline } } };
    const resolved = reconcileHistoricalClientsSummary(summary, detailSummary, merged, { basis: "historical_canonical_online" });
    return { ...resolved, accounting: { ...resolved.accounting,
      onlineBasis: canonicalOnline !== null ? "canonical_live" : "saved_monthly_archive",
      canonicalOnlineAmount: canonicalOnline,
      archiveOnlineAmount: archiveOnline,
      onlineDeltaFromArchive: canonicalOnline !== null && archiveOnline !== null ? canonicalOnline - archiveOnline : null,
      offlineBasis: "saved_monthly_archive",
      archiveOfflineAmount: archiveOffline } };
  }
  const known = { sales: {
    onlineSales: { paidAmount: canonical?.onlineSales?.paidAmount ?? null },
    offlineSales: { offlineSalesAmount: canonical?.offlineSales?.offlineSalesAmount ?? null },
    totalSales: { amount: canonical?.totalSales?.amount ?? null }
  } };
  const resolved = reconcileHistoricalClientsSummary(summary, detailSummary, known, { basis: "canonical_partial_coverage" });
  const through = /^\d{4}-\d{2}-\d{2}$/.test(String(offlineThrough || "")) && offlineThrough >= since && offlineThrough < until ? offlineThrough : null;
  const missingOfflineDays = through ? Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${through}T00:00:00Z`)) / 86400000) : null;
  return { ...resolved, asOf: { basis: "canonical_partial_coverage", onlineThrough: until, offlineThrough: through, missingOfflineDays, coverage: "partial" } };
}

export function buildBrandClientCross(clients = [], canonicalTotalRevenue = null) {
  const items = [];
  let totalRevenue = 0;
  let assignedRevenue = 0;
  for (const client of clients.filter((row) => row?.clientType === "stylist")) {
    const brandRevenue = new Map();
    const details = Array.isArray(client.purchaseDetails) ? client.purchaseDetails : [];
    const detailRevenue = details.reduce((sum, row) => sum + Number(row?.salesAmount || 0), 0);
    const stylistRevenue = client?.totalSales !== null && client?.totalSales !== undefined && Number.isFinite(Number(client.totalSales)) ? Number(client.totalSales) : detailRevenue;
    totalRevenue += stylistRevenue;
    if (detailRevenue > stylistRevenue) continue;
    for (const row of details) {
      if (!row?.canonicalBrandCode) continue;
      const current = brandRevenue.get(row.canonicalBrandCode) || { brandCode: row.canonicalBrandCode, brandName: row.canonicalBrandName || row.canonicalBrandCode, revenue: 0 };
      current.revenue += Number(row.salesAmount || 0);
      brandRevenue.set(row.canonicalBrandCode, current);
      assignedRevenue += Number(row.salesAmount || 0);
    }
    const top = [...brandRevenue.values()].sort((left, right) => right.revenue - left.revenue || left.brandName.localeCompare(right.brandName, "ko"))[0];
    if (top) items.push({ clientId: client.clientId, stylist: client.name, ...top, totalStylistRevenue: stylistRevenue, share: stylistRevenue ? top.revenue / stylistRevenue * 100 : 0 });
  }
  items.sort((left, right) => right.revenue - left.revenue || left.stylist.localeCompare(right.stylist, "ko"));
  const accountingTotal = canonicalTotalRevenue !== null && canonicalTotalRevenue !== undefined && Number.isFinite(Number(canonicalTotalRevenue)) ? Number(canonicalTotalRevenue) : totalRevenue;
  if (assignedRevenue > accountingTotal) {
    return { available: true, items: [], coverage: { totalRevenue: accountingTotal, assignedRevenue: 0, unassignedRevenue: accountingTotal } };
  }
  return { available: true, items, coverage: { totalRevenue: accountingTotal, assignedRevenue, unassignedRevenue: accountingTotal - assignedRevenue } };
}

export function composeStoreIntelligencePayload({ store, since, until, snapshots = [], canonicalSales, clients, identityContext }) {
  const lines = snapshots.flatMap((snapshot) => (
    Array.isArray(snapshot?.salesLines) ? snapshot.salesLines : Array.isArray(snapshot?.rows) ? snapshot.rows : []
  )).filter((line) => line?.storeCode === store.storeCode && String(line?.date || "") >= since && String(line?.date || "") <= until);
  const dailyRows = snapshots.flatMap((snapshot) => Array.isArray(snapshot?.dailySales) ? snapshot.dailySales : [])
    .filter((row) => String(row?.date || "") >= since && String(row?.date || "") <= until)
    .sort((left, right) => String(left.date).localeCompare(String(right.date)));
  const latestDay = dailyRows.at(-1) || null;
  const brandItems = mergeOfflineBrandSales({
    brandSales: [], onlinePaidAmount: 0, offlineLines: lines, since, until, identityContext
  }).filter((item) => Number(item?.salesAmount || item?.canonicalPaidAmount || 0) !== 0);
  const clientRows = Array.isArray(clients?.clients) ? clients.clients : [];
  const recentClients = clientRows.slice().sort((left, right) => (
    String(right.latestPurchaseDate || "").localeCompare(String(left.latestPurchaseDate || "")) ||
    Number(right.totalSales || 0) - Number(left.totalSales || 0)
  )).slice(0, 5).map((client) => ({
    clientId: client.clientId,
    name: client.name,
    clientType: client.clientType,
    latestPurchaseDate: client.latestPurchaseDate,
    purchaseCount: client.purchaseCount,
    totalSales: client.totalSales
  }));
  const missingMonths = instagramRangeMonthKeys(since, until).filter((month) => !snapshots.some((snapshot) => snapshot?.month === month));
  const products = buildStoreProductIntelligence(lines, identityContext?.productRegistry, identityContext?.brandRegistry);
  const categories = buildStoreCategoryIntelligence(lines, identityContext);
  const periodSales = Number(canonicalSales?.offlineSales?.offlineSalesAmount || 0);
  const brandClientCross = buildBrandClientCross(clientRows, periodSales);
  const orderCount = Number(clients?.summary?.offlineOrderCount || 0);
  const topBrand = brandItems[0] || null;
  const topProduct = products.items[0] || null;
  const stylistType = (clients?.typeBreakdown || []).find((row) => row.type === "stylist");
  const insights = [
    `${since} ~ ${until} 매장 매출 ${periodSales.toLocaleString("ko-KR")}원 · ${orderCount.toLocaleString("ko-KR")}건`,
    topBrand && `TOP 브랜드 ${topBrand.brand_name || topBrand.brand_code} · ${Number(topBrand.salesAmount || topBrand.canonicalPaidAmount || 0).toLocaleString("ko-KR")}원`,
    store.storeCode === "APGUJEONG" && stylistType && `스타일리스트 유형 고객 매출 ${Number(stylistType.salesAmount || 0).toLocaleString("ko-KR")}원 · ${Number(stylistType.clientCount || 0).toLocaleString("ko-KR")}명`,
    store.storeCode === "VAIL" && topProduct && `TOP 상품 ${topProduct.product_name || topProduct.product_code} · ${Number(topProduct.quantitySold || 0).toLocaleString("ko-KR")}개`
  ].filter(Boolean);
  return {
    store: { code: store.storeCode, displayName: store.storeCode === "VAIL" ? "VEIL" : store.displayName },
    coverage: {
      available: snapshots.length > 0,
      periodStart: snapshots.map((snapshot) => snapshot?.periodStart).filter(Boolean).sort()[0] || null,
      periodEnd: snapshots.map((snapshot) => snapshot?.periodEnd).filter(Boolean).sort().at(-1) || null,
      importedAt: snapshots.map((snapshot) => snapshot?.importedAt).filter(Boolean).sort().at(-1) || null,
      sourceFileNames: snapshots.map((snapshot) => snapshot?.sourceFileName).filter(Boolean),
      missingMonths
    },
    sales: snapshots.length ? {
      available: true,
      periodSales,
      latestDay: latestDay?.date || null,
      latestDaySales: latestDay ? Number(latestDay.offlineSalesAmount || 0) : null,
      quantity: Number(clients?.summary?.offlineQuantity || 0),
      orderCount,
      avgOrderValue: orderCount > 0 ? periodSales / orderCount : null
    } : { available: false, reason: "매장 매출 데이터 미업로드" },
    brands: snapshots.length ? { available: true, items: brandItems } : { available: false, reason: "매장 매출 데이터 미업로드", items: [] },
    clients: snapshots.length ? {
      available: true,
      summary: clients?.summary || {},
      typeBreakdown: clients?.typeBreakdown || [],
      stylistRanking: clients?.stylistTop10 || [],
      recentClients
    } : { available: false, reason: "매장 고객 데이터 미업로드" },
    products: snapshots.length ? products : { available: false, reason: "매장 매출 데이터 미업로드", items: [] },
    categories: snapshots.length ? categories : { available: false, reason: "매장 매출 데이터 미업로드", items: [] },
    inventory: { available: false, reason: "ECOUNT 재고에 매장별 창고 구분이 없어 계산 불가" },
    sellThrough: { available: false, reason: "기간 시작 재고와 입고일 source가 없어 계산 불가" },
    newBrands: { available: false, reason: "canonical 입점일 source가 없어 계산 불가" },
    insights: snapshots.length ? { available: true, method: "deterministic", items: insights } : { available: false, reason: "매장 매출 데이터 미업로드", items: [] },
    relationships: { available: false, reason: "담당 관계 데이터 미연결" },
    brandClientCross: snapshots.length ? brandClientCross : { available: false, reason: "매장 고객 데이터 미업로드", items: [] },
    definitions: { repeatCustomer: { available: false, reason: "정의 미확정" }, newCustomer: { available: false, reason: "정의 미확정" } }
  };
}

export async function readOptionalStoreCategoryMaster(baseWorkDir = workDir) {
  try {
    return JSON.parse(await readFile(join(baseWorkDir, "category-master.json"), "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

export async function buildStoreIntelligencePayload({ storeCode: storeCodeValue, since: sinceValue, until: untilValue } = {}) {
  const since = assertInstagramRangeDate(sinceValue, "since");
  const until = assertInstagramRangeDate(untilValue, "until");
  if (since > until) throw Object.assign(new Error("since must be before or equal to until"), { status: 400 });
  const stores = await loadStoreMaster();
  const store = stores.find((item) => item?.storeCode === storeCodeValue);
  if (!store) throw Object.assign(new Error(`Unknown store: ${storeCodeValue || "(empty)"}`), { status: 400 });
  const snapshots = (await Promise.all(instagramRangeMonthKeys(since, until).map((month) => (
    readEcountOfflineSalesSnapshot(month, { workDir, storeCode: store.storeCode })
  )))).filter(Boolean);
  const [canonicalSales, clients, identityContext, categoryMaster] = await Promise.all([
    buildCanonicalTotalSales({ since, until, storeCode: store.storeCode }),
    buildClientsOverview({ since, until, cafe24Orders: [], storeCode: store.storeCode }),
    loadResolverContext({ workDir }),
    readOptionalStoreCategoryMaster(workDir)
  ]);
  return composeStoreIntelligencePayload({ store, since, until, snapshots, canonicalSales, clients, identityContext: { ...identityContext, categoryMaster } });
}

// STEP67 cross-brand-partial-period P1: 정규화된(day-cutoff 포함 가능) 기간 하나에
// 대해 브랜드별 매출/수량/주문 집계 하나를 만든다. buildMonthlyArchive()가 쓰는 무거운
// Meta Ads/Instagram 계산은 전혀 포함하지 않는다 — Brand Comparison에 필요한 commerce
// 집계만 buildBrandSalesDiagnostics()/buildMonthlyArchiveBrandSales()(둘 다 기존 함수,
// 이미 임의 since/until을 지원함, 새 계산 로직 없음)로 재사용한다. 응답에는 raw
// orderHistory 등 불필요한 원본 거래 데이터를 포함하지 않고, 이 endpoint가 실제로
// 필요로 하는 6개 필드만 투영(project)한다(docs/reports/NEXT-CROSS-BRAND-PARTIAL-
// PERIOD-plan.md §16 "Do NOT expose raw unnecessary transaction data").
function crossBrandPeriodBrandRow(row) {
  const revenue = Number(row.canonicalPaidAmount ?? row.salesAmount ?? 0);
  const orderCount = Number(row.orderCount || 0);
  return {
    brand_code: row.brand_code,
    brand_name: row.brand_name || row.brand_code,
    revenue,
    quantitySold: Number(row.quantitySold || 0),
    orderCount,
    aov: orderCount ? Math.round(revenue / orderCount) : 0,
    onlineRevenue: Number(row.onlinePaidAmount || 0),
    offlineRevenue: Number(row.offlineSalesAmount || 0)
  };
}

function crossBrandPeriodIdentityCoverage(brandSales = []) {
  const totalRevenue = brandSales.reduce((total, row) => total + Number(row.revenue || 0), 0);
  const unassignedRevenue = brandSales
    .filter((row) => row.brand_code === "UNASSIGNED")
    .reduce((total, row) => total + Number(row.revenue || 0), 0);
  const complete = unassignedRevenue === 0;
  return {
    totalRevenue,
    assignedRevenue: totalRevenue - unassignedRevenue,
    unassignedRevenue,
    status: complete ? "COMPLETE" : "INCOMPLETE",
    complete
  };
}

async function buildCrossBrandPeriodWindow(range) {
  const commerceSource = await buildBrandSalesDiagnostics(range.startDate, range.endDate);
  const { brandSales } = await buildMonthlyArchiveBrandSales(range.startDate, range.endDate, commerceSource);
  const rows = brandSales.map(crossBrandPeriodBrandRow);
  return { brandSales: rows, coverage: crossBrandPeriodIdentityCoverage(rows) };
}

// STEP67 cross-brand-partial-period P1: base/comparison 두 기간을 한 번의 요청으로
// 정규화해 반환한다. Brand A/B 필터링은 서버에서 하지 않는다(기존 /api/reports/monthly와
// 동일하게 전체 브랜드 행을 반환 — 새 브랜드별 shortcut을 만들지 않는다, plan §9).
// work/monthly/*.json 캐시를 전혀 읽거나 쓰지 않는다 — 직전 진단이 발견한 stale-cache
// 문제(§13)를 구조적으로 회피한다. 이 STEP은 endpoint만 구현하며, 실제 Brand Intelligence
// UI 배선은 P2에서 진행한다.
async function buildCrossBrandComparisonPeriodPayload({ baseMonth, comparisonMonth, referenceDate }) {
  const cutoff = resolveCrossBrandPeriodCutoff({ baseMonth, comparisonMonth, referenceDate });
  const [base, comparison] = await Promise.all([
    buildCrossBrandPeriodWindow(cutoff.base),
    buildCrossBrandPeriodWindow(cutoff.comparison)
  ]);
  return {
    cutoff,
    base,
    comparison
  };
}

// NEXT-MONTHLY-ARCHIVE-STALE-CACHE: brandSalesBasis="online_offline"만으로는 "병합을
// 이미 했다"만 알 뿐 "그 병합이 지금도 최신인가"를 모른다(docs/reports/
// NEXT-MONTHLY-ARCHIVE-STALE-CACHE-plan.md §7/§9). ECOUNT 스냅샷 자체의 importedAt을
// 병합 시점에 archive.commerce.brandSalesSourceImportedAt으로 함께 저장해두고, 다음
// 요청마다 현재 스냅샷의 importedAt과 비교한다 — 최신이면(archiveTime >= sourceTime)
// 그대로 재사용, 아니면(스냅샷이 갱신됐거나 이 필드 자체가 없는 구버전 아카이브) 재병합.
function monthlyArchiveBrandSalesIsFresh(archiveImportedAt, sourceImportedAt) {
  if (!sourceImportedAt) return true;
  if (!archiveImportedAt) return false;
  const archiveTime = Date.parse(archiveImportedAt);
  const sourceTime = Date.parse(sourceImportedAt);
  if (!Number.isFinite(archiveTime) || !Number.isFinite(sourceTime)) return false;
  return archiveTime >= sourceTime;
}

async function enrichMonthlyArchiveBrandSales(archive, month) {
  const monthStart = `${month}-01`;
  const monthEnd = monthEndKey(month);
  const snapshot = await readEcountOfflineSalesSnapshot(month, { workDir });
  const sourceImportedAt = snapshot?.importedAt || null;
  const archiveImportedAt = archive?.commerce?.brandSalesSourceImportedAt || null;
  if (
    archive?.commerce?.brandSalesBasis === "online_offline"
    && monthlyArchiveBrandSalesIsFresh(archiveImportedAt, sourceImportedAt)
  ) {
    return archive;
  }
  const offlineLines = Array.isArray(snapshot?.salesLines)
    ? snapshot.salesLines
    : Array.isArray(snapshot?.rows)
      ? snapshot.rows
      : [];
  const identityContext = await loadResolverContext({
    workDir,
    onlineCatalog: {
      brands: archive?.commerce?.brandSales || [],
      products: archive?.commerce?.productSales || []
    }
  });
  return {
    ...archive,
    commerce: {
      ...(archive.commerce || {}),
      brandSales: mergeOfflineBrandSales({
        brandSales: archive?.commerce?.brandSales || [],
        onlinePaidAmount: Number(archive?.commerce?.paidAmount || archive?.sales?.onlineSales?.paidAmount || 0),
        offlineLines,
        since: monthStart,
        until: monthEnd,
        identityContext
      }),
      brandSalesBasis: "online_offline",
      brandSalesSourceImportedAt: sourceImportedAt
    }
  };
}

// STEP67-6: Brand Intelligence Customer Composition. 새 Customer Pipeline을 만들지 않고
// 기존 자산만 조합한다 — 오프라인 판매 라인은 STEP67-3와 동일한 readEcountOfflineSalesSnapshot
// + resolveIdentity(onlineCatalog 포함)로 canonical brand_code를 얻고, 고객 유형은 Clients
// 화면이 이미 쓰는 classifyClientEntity/classifyClientType/isGiftSalesLine을 그대로
// import해서 쓴다(로직 재구현 없음, export만 추가됨). intelligence-service.mjs의
// buildClientsOverview()는 loadResolverContext()를 onlineCatalog 없이 호출해(1차 Brand
// Master 직접 일치만 시도) 영문 alias가 없는 브랜드(Brand Master 이름이 한글뿐인 경우,
// 예: CARNET ARCHIVE)를 놓친다는 것을 실측으로 확인했다 — Clients 화면 자체는 건드리지
// 않고, 여기서는 STEP67-3가 이미 검증한 2차 온라인 카탈로그 조회까지 포함한 동일 패턴을
// 별도로 적용한다.
// STORE-BATCH-D: storeCode(4번째 인자, 옵션)가 있으면 그 매장의 오프라인 라인만 집계한다.
// 이 함수는 애초에 온라인 데이터를 전혀 섞지 않으므로(오프라인 전용) "온라인을 매장에
// 귀속시키지 않는다"는 절대 원칙이 이미 구조적으로 보장된다 — storeCode 필터만 추가하면 된다.
export async function buildBrandCustomerComposition(brandCode, month, commerceSource, storeCode = null, workDirOverride = null) {
  const monthStart = `${month}-01`;
  const monthEnd = monthEndKey(month);
  const snapshot = await readEcountOfflineSalesSnapshot(month, { workDir: workDirOverride || workDir });
  const lines = Array.isArray(snapshot?.salesLines)
    ? snapshot.salesLines
    : Array.isArray(snapshot?.rows)
      ? snapshot.rows
      : [];
  const storesIncluded = Array.isArray(snapshot?.storesIncluded) ? snapshot.storesIncluded : [];
  const storeHasData = !storeCode || storesIncluded.includes(storeCode);
  const identityContext = await loadResolverContext({
    workDir: workDirOverride || workDir,
    onlineCatalog: { brands: commerceSource?.brands || [], products: commerceSource?.products || [] }
  });
  const typeBuckets = new Map();
  const customerBuckets = new Map();
  // STEP67-6: SKU(판매 상품 수)는 온라인(Cafe24 productSales, entityTrendMonths가 이미 센다)만으로는
  // 불완전하다 — 오프라인 전용 브랜드는 온라인 판매 상품이 0개라 "0개"로 잘못 보일 수 있다.
  // 여기서 이미 브랜드/기간을 필터링해 순회하는 김에 오프라인 distinct productName도 함께 센다
  // (고객 식별 여부와 무관하게, 매장방문고객 등 포함 — 새 API 호출 없음).
  const offlineProductNames = new Set();
  // Brand Intelligence Product Intelligence용 오프라인 상품 집계.
  // ECOUNT salesLines는 거래 라인 단위이므로 그대로 UI에 전달하면 동일 상품이
  // 여러 번 노출된다. 여기서는 선택 브랜드/기간/매장 안에서 동일 상품명을
  // 하나의 상품 bucket으로 합쳐 매출과 판매수량을 누적한다.
  //
  // 주의: 현재 ECOUNT loader에는 신뢰 가능한 canonical productCode가 없으므로
  // 이름만으로 Cafe24 SKU와 임의 병합하지 않는다. 온라인/오프라인 canonical
  // product identity 통합은 별도 단계에서 처리한다.
  const offlineAttributionBuckets = new Map();
  // PART F(Brand Revenue): storeCode 필터와 무관하게 브랜드의 매장별 오프라인 매출을
  // 항상 함께 집계한다 — ALL에서 "온라인/압구정/VAIL" 3축을 보여주고, Store Focus에서
  // Brand Store Share(분모=canonical ALL) 계산에 재사용하기 위함(추가 API 호출 없음).
  const revenueByStore = { APGUJEONG: 0, VAIL: 0 };
  for (const line of lines) {
    const date = String(line?.date || "");
    if (line?.isOfflineRevenue !== true || date < monthStart || date > monthEnd) continue;
    if (isGiftSalesLine(line)) continue;
    const identity = resolveIdentity({ productName: line.productName, brandGroup: line.brandGroup }, identityContext);
    if (!identity.resolved || identity.brand.brandCode !== brandCode) continue;
    const amount = Number(line.salesAmount);
    if (!Number.isFinite(amount)) continue;
    const productName = String(line.productName || "").trim();
    if (!storeCode || line?.storeCode === storeCode) {
      const productKey = productName || "(상품명 없음)";
      const quantitySold = Number.isFinite(Number(line.quantity)) ? Number(line.quantity) : 0;
      const existing = offlineAttributionBuckets.get(productKey) || {
        productName: productKey,
        productCode: line.prodCd || line.productCode || null,
        revenue: 0,
        quantitySold: 0,
        lineCount: 0
      };
      existing.revenue += amount;
      existing.quantitySold += quantitySold;
      existing.lineCount += 1;
      offlineAttributionBuckets.set(productKey, existing);
    }
    if (amount <= 0) continue; // Clients와 동일 정책: 환불/0원 라인은 "구매 건수"로 세지 않음
    if (Object.prototype.hasOwnProperty.call(revenueByStore, line?.storeCode)) revenueByStore[line.storeCode] += amount;
    if (storeCode && line?.storeCode !== storeCode) continue;
    if (productName) offlineProductNames.add(productName);
    const rawName = String(line.customerName || "").trim();
    if (!rawName) continue;
    if (classifyClientEntity(rawName).entityType !== "client") continue;
    const classification = classifyClientType(rawName);

    const typeBucket = typeBuckets.get(classification.type) || { type: classification.type, count: 0, sales: 0 };
    typeBucket.count += 1;
    typeBucket.sales += amount;
    typeBuckets.set(classification.type, typeBucket);

    const customerBucket = customerBuckets.get(rawName) || {
      name: rawName,
      type: classification.type,
      count: 0,
      sales: 0,
      lastPurchase: null
    };
    customerBucket.count += 1;
    customerBucket.sales += amount;
    if (!customerBucket.lastPurchase || date > customerBucket.lastPurchase) customerBucket.lastPurchase = date;
    customerBuckets.set(rawName, customerBucket);
  }
  return {
    typeStats: [...typeBuckets.values()].sort((a, b) => b.sales - a.sales),
    topCustomers: [...customerBuckets.values()].sort((a, b) => b.sales - a.sales).slice(0, 10),
    offlineProductCount: offlineProductNames.size,
    offlineAttributionRows: [...offlineAttributionBuckets.values()]
      .sort((a, b) => b.revenue - a.revenue),
    storeCode,
    storeHasData,
    revenueByStore,
    storesIncluded
  };
}

function isValidMonthKey(month) {
  const text = String(month || "");
  if (!/^\d{4}-\d{2}$/.test(text)) return false;
  const monthNumber = Number(text.slice(5, 7));
  return monthNumber >= 1 && monthNumber <= 12;
}

function monthlyArchivePath(month) {
  if (!isValidMonthKey(month)) throw new Error("Invalid month");
  return join(workDir, "monthly", `${month}.json`);
}

async function readMonthlyArchive(month) {
  const file = monthlyArchivePath(month);
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function readMonthlyArchiveReference(month) {
  const file = monthlyArchivePath(month);
  if (!existsSync(file)) return { savedExists: false };
  try {
    const archive = JSON.parse(await readFile(file, "utf8"));
    const savedTotalSales = Number(archive?.sales?.totalSales?.amount);
    return {
      savedExists: true,
      savedGeneratedAt: archive.generatedAt || null,
      savedArchiveStatus: archive.archiveStatus || archive.status || null,
      savedTotalSales: Number.isFinite(savedTotalSales) ? savedTotalSales : null,
      savedPeriodStart: archive?.sales?.periodStart || null,
      savedPeriodEnd: archive?.sales?.periodEnd || null
    };
  } catch (error) {
    await logApiError("monthly_archive_reference", error, { month });
    return {
      savedExists: true,
      unavailable: true,
      error: safeErrorMessage(error)
    };
  }
}

export async function writeMonthlyArchive(month, archive) {
  if (!isValidMonthKey(month)) throw new Error("Invalid month");
  if (!archive || archive.month !== month) throw new Error("Archive month mismatch");
  const file = monthlyArchivePath(month);
  await mkdir(join(workDir, "monthly"), { recursive: true });
  await writeJsonAtomic(file, archive);
  return archive;
}

async function ensurePreviousMonthlyArchiveSaved() {
  const previousMonth = previousMonthKey(currentMonth());
  if (!previousMonth) return;
  try {
    const existing = await readMonthlyArchive(previousMonth);
    if (existing) return;
    const archive = await buildMonthlyArchive(previousMonth);
    await writeMonthlyArchive(previousMonth, { ...archive, archiveStatus: "saved" });
  } catch (error) {
    await logApiError("monthly_archive_auto_save_previous", error, { month: previousMonth });
  }
}

function daysBetweenDateKeys(since, until) {
  const start = new Date(`${since}T00:00:00Z`);
  const end = new Date(`${until}T00:00:00Z`);
  const days = Math.round((end - start) / 86400000) + 1;
  return Math.max(1, days);
}

function activeDaysForProduct(since, until, createdDate, today = new Date()) {
  const periodDays = daysBetweenDateKeys(since, until);
  const createdKey = String(createdDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(createdKey)) return periodDays;
  const todayKey = today.toISOString().slice(0, 10);
  const effectiveStart = createdKey > since ? createdKey : since;
  const effectiveEnd = todayKey < until ? todayKey : until;
  return daysBetweenDateKeys(effectiveStart, effectiveEnd);
}

const PRODUCT_ACTION_THRESHOLDS = {
  salesWindowDays: 30,
  recentWindowDays: 7,
  criticalStockUnits: 0,
  lowStockUnits: 3,
  healthyStockUnits: 6,
  noSalesDays: 30,
  minimumSalesForPush: 2,
  minimumRevenueForPush: 150000,
  minimumSalesForObserve: 1,
  minimumRoasForPush: 2,
  minimumCtrForInterest: 1,
  minimumSpendForStop: 30000
};

const PRODUCT_ACTION_LABELS = {
  push_now: "Push Now",
  observe: "Observe",
  hold: "Hold",
  stop_promotion: "재고 소진"
};

// trustedCafe24OrderDate는 scripts/cafe24-order-amount.mjs로 이동(STEP19-C, 로직 변경 없음).

function daysSinceDate(dateText, now = new Date()) {
  if (!dateText) return null;
  const time = new Date(`${String(dateText).slice(0, 10)}T00:00:00Z`).getTime();
  if (!Number.isFinite(time)) return null;
  return Math.max(0, Math.floor((now.getTime() - time) / 86400000));
}

function productAgeDays(row) {
  if (!row.createdDate) return null;
  const time = new Date(row.createdDate).getTime();
  if (!Number.isFinite(time)) return null;
  return Math.max(0, Math.floor((Date.now() - time) / 86400000));
}

function productActionBase(action, confidence, reasons = [], warnings = [], subReason = null) {
  return {
    action,
    label: PRODUCT_ACTION_LABELS[action] || action,
    confidence,
    subReason,
    reasons,
    warnings,
    dataQuality: {
      cafe24: "confirmed",
      meta: "unavailable"
    }
  };
}

function productStockRisk(inventoryQuantity, thresholds = PRODUCT_ACTION_THRESHOLDS) {
  if (inventoryQuantity <= thresholds.criticalStockUnits) return "out_of_stock";
  if (inventoryQuantity <= thresholds.lowStockUnits) return "low";
  if (inventoryQuantity >= thresholds.healthyStockUnits) return "healthy";
  return "limited";
}

function formatKrwShort(value) {
  return `${Math.round(Number(value || 0)).toLocaleString("ko-KR")}원`;
}

function computeProductAction(row, thresholds = PRODUCT_ACTION_THRESHOLDS) {
  const inventoryQuantity = Number(row.inventoryQuantity || 0);
  const quantitySold = Number(row.quantitySold || 0);
  const salesAmount = Number(row.salesAmount || 0);
  const orderCount = Number(row.orderCount || 0);
  const daysOfStockLeft = row.daysOfStockLeft === null || row.daysOfStockLeft === undefined ? null : Number(row.daysOfStockLeft);
  const options = Array.isArray(row.options) ? row.options : [];
  const hasOptions = options.length > 0;
  const allOptionQuantitiesZero = hasOptions && options.every((option) => Number(option.quantity || 0) <= 0);
  const soldOutFlagConflict = (row.soldOut === true && inventoryQuantity > 0)
    || options.some((option) => option.soldOut === true && Number(option.quantity || 0) > 0);
  const warnings = [];
  if (soldOutFlagConflict) warnings.push("옵션 품절 플래그와 실제 재고 수량이 일치하지 않습니다.");

  const baseReasons = [
    `선택 기간 ${quantitySold.toLocaleString("ko-KR")}개 판매`,
    `매출 ${formatKrwShort(salesAmount)}`,
    `현재 재고 ${inventoryQuantity.toLocaleString("ko-KR")}개`
  ];

  if (row.display === "F") {
    return productActionBase("stop_promotion", "high", ["진열 중지 상태", ...baseReasons.slice(0, 2)], warnings);
  }
  if (row.selling === "F") {
    return productActionBase("stop_promotion", "high", ["판매 중지 상태", ...baseReasons.slice(0, 2)], warnings);
  }
  if (inventoryQuantity <= thresholds.criticalStockUnits) {
    return productActionBase("stop_promotion", "high", ["실제 총재고 0개", ...baseReasons.slice(0, 2)], warnings);
  }
  if (allOptionQuantitiesZero) {
    return productActionBase("stop_promotion", "high", ["모든 옵션 수량 0개", ...baseReasons.slice(0, 2)], warnings);
  }

  if (quantitySold >= 1 && inventoryQuantity <= thresholds.lowStockUnits) {
    return productActionBase("hold", "high", [
      `선택 기간 ${quantitySold.toLocaleString("ko-KR")}개 판매`,
      `현재 재고 ${inventoryQuantity.toLocaleString("ko-KR")}개`,
      "판매는 있으나 재고 부족"
    ], warnings);
  }
  if (Number.isFinite(daysOfStockLeft) && daysOfStockLeft <= thresholds.recentWindowDays) {
    return productActionBase("hold", "high", [
      `소진 예상 ${daysOfStockLeft.toLocaleString("ko-KR")}일`,
      `현재 재고 ${inventoryQuantity.toLocaleString("ko-KR")}개`,
      "품절 위험 높음"
    ], warnings);
  }

  if (
    quantitySold >= thresholds.minimumSalesForPush
    && salesAmount >= thresholds.minimumRevenueForPush
    && inventoryQuantity >= thresholds.healthyStockUnits
  ) {
    return productActionBase("push_now", "medium", [
      `선택 기간 ${quantitySold.toLocaleString("ko-KR")}개 판매`,
      `매출 ${formatKrwShort(salesAmount)}`,
      `현재 재고 ${inventoryQuantity.toLocaleString("ko-KR")}개`
    ], warnings);
  }

  const ageDays = productAgeDays(row);
  const isNewProduct = ageDays !== null && ageDays <= thresholds.salesWindowDays;
  if (quantitySold >= thresholds.minimumSalesForObserve) {
    return productActionBase("observe", "medium", [
      `선택 기간 ${quantitySold.toLocaleString("ko-KR")}개 판매`,
      `주문 ${orderCount.toLocaleString("ko-KR")}건`,
      "Push 기준에는 아직 미달"
    ], warnings, "single_sale");
  }
  if (isNewProduct) {
    return productActionBase("observe", "low", [
      `신규 상품 (${ageDays.toLocaleString("ko-KR")}일 경과)`,
      `현재 재고 ${inventoryQuantity.toLocaleString("ko-KR")}개`,
      "판매 데이터 축적 필요"
    ], warnings, "new_product");
  }

  const daysSinceLastSale = daysSinceDate(row.lastSaleDate);
  if (
    quantitySold === 0
    && inventoryQuantity >= thresholds.healthyStockUnits
    && daysSinceLastSale !== null
    && daysSinceLastSale >= thresholds.noSalesDays
    && !isNewProduct
  ) {
    return productActionBase("stop_promotion", "medium", [
      `${daysSinceLastSale.toLocaleString("ko-KR")}일 이상 판매 없음`,
      `현재 재고 ${inventoryQuantity.toLocaleString("ko-KR")}개`,
      "재고 충분하나 장기간 무판매"
    ], warnings);
  }

  return productActionBase("observe", "low", [
    "판매 이력 부족",
    `현재 재고 ${inventoryQuantity.toLocaleString("ko-KR")}개`,
    row.lastSaleDate ? `마지막 판매일 ${row.lastSaleDate}` : "마지막 판매일 확인 불가"
  ], warnings, row.lastSaleDate ? null : "no_history");
}

function computeCafe24ProductAiAction(row) {
  const productAction = row.productAction || computeProductAction(row);
  const legacy = {
    push_now: "Push",
    observe: "Observe",
    hold: "Hold",
    stop_promotion: "Stop"
  };
  return {
    action: legacy[productAction.action] || productAction.label,
    reason: productAction.reasons?.[0] || productAction.label
  };
}

function emptyProductActionSummary() {
  return { push_now: 0, observe: 0, hold: 0, stop_promotion: 0 };
}

function summarizeProductActions(products = []) {
  const summary = emptyProductActionSummary();
  for (const product of products) {
    const action = product.productAction?.action;
    if (Object.prototype.hasOwnProperty.call(summary, action)) summary[action] += 1;
  }
  return summary;
}

function metaReferenceFromSummary(meta = {}) {
  const totals = meta.totals || {};
  return {
    error: meta.error || null,
    spend: Number(totals.spend || 0),
    roas: totals.roas === null || totals.roas === undefined ? null : Number(totals.roas),
    purchases: Number(totals.purchases || totals.metaPurchases || 0),
    purchaseValue: Number(totals.purchaseValue || 0),
    ctr: Number(totals.ctr || 0),
    cpc: Number(totals.cpc || 0),
    note: "기간 참고치입니다 — 상품별로 배분된 값이 아닙니다."
  };
}

// 로컬(proxy 모드)에서는 상품 카탈로그를 Cafe24에 직접 요청하지 않는다 — 로컬 .env의
// Cafe24 토큰은 재인증(콜백이 Render로 감) 이후 더 이상 갱신되지 않아 invalid_token이 난다.
// Orders와 동일하게 CAFE24_PROXY_BASE_URL(Render)로 위임하고, 실패 시에만 로컬 캐시로
// 폴백한다. (2026-07-10 Product Dashboard invalid_token 수정)
async function fetchProductDashboardFromProxy(since, until, options = {}) {
  const base = env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "");
  const url = new URL(`${base}/api/products/dashboard`);
  url.searchParams.set("since", since);
  url.searchParams.set("until", until);
  if (options.refresh) url.searchParams.set("refresh", "1");
  if (options.productLimit) url.searchParams.set("productLimit", String(options.productLimit));
  if (options.orderLimit) url.searchParams.set("orderLimit", String(options.orderLimit));
  const cacheFile = join(workDir, `product-dashboard-proxy-${since}_${until}.json`);
  try {
    const response = await fetch(url, { headers: cafe24ProxyHeaders() });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      const hint = response.status === 404
        ? "Render 배포본에 /api/products/dashboard가 아직 없습니다. 최신 코드를 push/배포하세요."
        : text.slice(0, 80);
      throw Object.assign(new Error(`Product Dashboard proxy가 JSON이 아닌 응답을 보냈습니다: ${response.status} ${hint}`), { status: response.status });
    }
    if (!response.ok || body.error) {
      const error = new Error(body.error || body.message || `Product Dashboard proxy error ${response.status}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    const result = { ...body, source: "product_dashboard_proxy", proxyBaseUrl: base };
    await mkdir(workDir, { recursive: true });
    await writeFile(cacheFile, JSON.stringify(result, null, 2));
    return result;
  } catch (error) {
    await logApiError("product_dashboard_proxy", error, { since, until });
    if (existsSync(cacheFile)) {
      try {
        const cached = JSON.parse(await readFile(cacheFile, "utf8"));
        return {
          ...cached,
          source: "product_dashboard_proxy_cached",
          cacheMode: "fallback_after_error",
          cacheWarning: safeErrorMessage(error)
        };
      } catch {
        // 캐시 파일이 깨졌으면 원 오류를 그대로 던진다.
      }
    }
    throw error;
  }
}

async function buildProductDashboardWithCache(since, until, options = {}) {
  if (env.CAFE24_PROXY_BASE_URL) {
    return await fetchProductDashboardFromProxy(since, until, options);
  }
  const days = daysBetweenDateKeys(since, until);
  const [ordersResult, catalogResult, metaResult] = await Promise.all([
    fetchCafe24Orders(since, until, { limit: options.orderLimit || 500 }).catch((error) => ({ error: error.message, orders: [], totals: {} })),
    buildCafe24ProductCatalogWithCache({ refresh: options.refresh, limit: options.productLimit }),
    buildMetaAdsSummaryWithCache(since, until, { refresh: false }).catch((error) => ({ error: error.message, totals: {} }))
  ]);

  if (catalogResult.ok === false && catalogResult.reason === "insufficient_scope") {
    return {
      ok: false,
      reason: "insufficient_scope",
      message: catalogResult.message,
      since,
      until,
      metaReference: metaReferenceFromSummary(metaResult),
      actionSummary: emptyProductActionSummary(),
      products: [],
      unmatched: { count: 0, amount: 0 }
    };
  }

  const orders = ordersResult.orders || ordersResult.data || [];
  // (2026-07-10 상품 Join 구조 개선) Orders → product_no Set → Cache Lookup →
  // 캐시에 없는 product만 추가 조회 → Merge → Join 순서로 수행한다.
  const onDemand = await ensureCatalogCoversOrderProducts(catalogResult, orders);
  const catalog = catalogResult.products || [];
  const {
    salesByProduct,
    unmatchedCount,
    unmatchedAmount,
    orderCount,
    itemCount,
    matchedCount,
    unmatchedItems,
    unmatchedReasons
  } = matchCafe24OrdersToProducts(orders, catalog, {
    negativeProducts: catalogResult.missingProducts || {},
    failedProductNos: onDemand.failedProductNos
  });
  let salesHistoryDiagnostics = { source: "product_sales_history", cacheFile: "product-sales-history.json", seeded: null, currentPeriodMerge: null };
  let productSalesHistory = await readProductSalesHistoryCache();
  try {
    const seeded = await seedProductSalesHistoryFromOrderCaches(productSalesHistory, catalog);
    const currentPeriodMerge = mergeCurrentSalesIntoProductHistory(productSalesHistory, salesByProduct);
    if (seeded.scanned || currentPeriodMerge.updatedProducts > 0) {
      await writeProductSalesHistoryCache(productSalesHistory);
    }
    salesHistoryDiagnostics = { ...salesHistoryDiagnostics, seeded, currentPeriodMerge };
  } catch (error) {
    salesHistoryDiagnostics = { ...salesHistoryDiagnostics, error: safeErrorMessage(error) };
    await logApiError("product_sales_history", error, { stage: "merge" });
  }

  const products = catalog.map((product) => {
    const sales = salesByProduct.get(product.productNo) || { quantity: 0, amount: 0, orderIds: new Set(), lastSaleDate: null };
    const historyKey = productSalesHistoryKey(product);
    const historyLastSaleDate = historyKey ? productSalesHistory.products?.[historyKey]?.lastSaleDate || null : null;
    const lastSaleDate = maxIsoDate(historyLastSaleDate, sales.lastSaleDate);
    const salesVelocityPerDay = sales.quantity / activeDaysForProduct(since, until, product.createdDate);
    const daysOfStockLeft = salesVelocityPerDay > 0 ? Math.round(product.inventoryQuantity / salesVelocityPerDay) : null;
    const row = {
      ...product,
      quantitySold: sales.quantity,
      salesAmount: sales.amount,
      orderCount: sales.orderIds?.size || 0,
      lastSaleDate,
      salesVelocityPerDay,
      daysOfStockLeft,
      stockRisk: productStockRisk(Number(product.inventoryQuantity || 0))
    };
    row.productAction = computeProductAction(row);
    const ai = computeCafe24ProductAiAction(row);
    row.aiAction = ai.action;
    row.aiActionReason = ai.reason;
    return row;
  });
  const actionSummary = summarizeProductActions(products);

  return {
    ok: true,
    since,
    until,
    catalogSource: catalogResult.source,
    catalogSyncedAt: catalogResult.syncedAt || null,
    cacheMode: catalogResult.cacheMode || null,
    catalogTtl: {
      ttlMs: CAFE24_CATALOG_TTL_MS,
      ageMs: catalogResult.cacheAgeMs ?? null,
      staleRefreshTriggered: catalogResult.staleRefreshTriggered || false
    },
    onDemandFetch: onDemand,
    join: {
      orderCount,
      itemCount,
      matched: matchedCount,
      unmatched: unmatchedCount,
      successRate: itemCount ? Math.round((matchedCount / itemCount) * 1000) / 10 : null
    },
    metaReference: metaReferenceFromSummary(metaResult),
    salesHistory: salesHistoryDiagnostics,
    actionSummary,
    products,
    unmatched: { count: unmatchedCount, amount: unmatchedAmount },
    unmatchedDetail: {
      count: unmatchedCount,
      amount: unmatchedAmount,
      reasons: unmatchedReasons,
      items: unmatchedItems
    },
    ordersError: ordersResult.error || null
  };
}

// Join 진단용 읽기 전용 리포트. 조회 주문/품목/상품 수, Join 성공·실패, 누락 product_no/
// variant_code, 누락 이유를 한 번에 보여준다. proxy 모드(로컬)에서는 Render의 동일
// endpoint로 위임한다. (2026-07-10 상품 Join 구조 개선)
async function buildProductJoinReport(since, until) {
  if (env.CAFE24_PROXY_BASE_URL) {
    const base = env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "");
    const url = new URL(`${base}/api/diagnostics/product-join-report`);
    url.searchParams.set("since", since);
    url.searchParams.set("until", until);
    const response = await fetch(url, { headers: cafe24ProxyHeaders() });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      const hint = response.status === 404
        ? "Render 배포본에 /api/diagnostics/product-join-report가 아직 없습니다. 최신 코드를 push/배포하세요."
        : text.slice(0, 80);
      throw Object.assign(new Error(`Join report proxy가 JSON이 아닌 응답을 보냈습니다: ${response.status} ${hint}`), { status: response.status });
    }
    if (!response.ok || body.error) {
      throw Object.assign(new Error(body.error || body.message || `Join report proxy error ${response.status}`), { status: response.status });
    }
    return { ...body, source: "product_join_report_proxy", proxyBaseUrl: base };
  }
  const dashboard = await buildProductDashboardWithCache(since, until, {});
  if (dashboard.ok === false) return dashboard;
  const items = dashboard.unmatchedDetail?.items || [];
  return {
    ok: true,
    source: "product_join_report",
    since,
    until,
    orderCount: dashboard.join?.orderCount ?? null,
    itemCount: dashboard.join?.itemCount ?? null,
    productCount: (dashboard.products || []).length,
    joinMatched: dashboard.join?.matched ?? null,
    joinUnmatched: dashboard.join?.unmatched ?? null,
    joinSuccessRatePercent: dashboard.join?.successRate ?? null,
    unmatchedAmount: dashboard.unmatched?.amount ?? null,
    reasons: dashboard.unmatchedDetail?.reasons || [],
    missingProductNos: [...new Set(items.map((item) => item.productNo).filter(Boolean))],
    missingVariantCodes: [...new Set(items.map((item) => item.variantCode).filter(Boolean))],
    unmatchedItems: items,
    onDemandFetch: dashboard.onDemandFetch || null,
    catalogTtl: dashboard.catalogTtl || null,
    catalogSyncedAt: dashboard.catalogSyncedAt || null
  };
}

async function importCafe24Csv(csvText, csvFile = "cafe24-upload.csv") {
  if (!csvText.trim()) throw new Error("CSV 내용이 비어 있습니다.");
  const rows = parseCsv(csvText);
  if (rows.length < 2) throw new Error("CSV 행을 읽지 못했습니다.");
  const headers = rows[0].map(cleanCsvHeader);
  const data = rows.slice(1).map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ""])));
  const grouped = new Map();

  for (const row of data) {
    const date = cafe24CsvOrderDate(row);
    if (!date) continue;
    const month = date.slice(0, 7);
    if (!grouped.has(month)) grouped.set(month, []);
    grouped.get(month).push({ ...row, _orderDate: date });
  }

  await mkdir(workDir, { recursive: true });
  const imported = [];
  for (const [month, rows] of [...grouped.entries()].sort()) {
    const result = buildCafe24CsvMonth(month, rows, csvFile);
    const file = join(workDir, `cafe24-csv-orders-${result.startDate}_${result.endDate}.json`);
    await writeFile(file, JSON.stringify(result, null, 2));
    imported.push({
      month,
      file: file.split("/").at(-1),
      totals: result.totals
    });
  }

  return {
    ok: true,
    source: "cafe24_csv_import",
    csvFile,
    imported,
    message: `${imported.length}개월 Cafe24 CSV 데이터를 저장했습니다.`
  };
}

function buildCafe24CsvMonth(month, rows, csvFile) {
  const ordersById = new Map();
  const productMap = new Map();
  const paymentMap = new Map();

  for (const row of rows) {
    const orderId = row["주문번호"];
    const quantity = Number(row["수량"] || 0);
    const salePrice = parseMoney(row["판매가"]);
    const itemAmount = salePrice * quantity;
    const item = {
      itemOrderId: row["품목별 주문번호"],
      productNo: row["상품번호"],
      productName: row["주문상품명"],
      productNameWithOption: row["주문상품명(옵션포함)"],
      quantity,
      salePrice,
      itemAmount
    };

    if (!ordersById.has(orderId)) {
      ordersById.set(orderId, {
        order_id: orderId,
        order_date: row._orderDate,
        order_price_amount: parseMoney(row["총 주문금액"]),
        actual_payment_amount: parseMoney(row["총 결제금액"]),
        payment_method: row["결제수단"],
        payment_type: row["결제구분"],
        mall: row["쇼핑몰"],
        items: []
      });
    }
    ordersById.get(orderId).items.push(item);

    const productKey = row["주문상품명"] || row["상품번호"] || "상품명 없음";
    const product = productMap.get(productKey) || { productName: productKey, productNo: row["상품번호"], quantity: 0, itemAmount: 0, itemCount: 0 };
    product.quantity += quantity;
    product.itemAmount += itemAmount;
    product.itemCount += 1;
    productMap.set(productKey, product);
  }

  const orders = [...ordersById.values()].sort((a, b) => String(a.order_date).localeCompare(String(b.order_date)) || String(a.order_id).localeCompare(String(b.order_id)));
  for (const order of orders) {
    const paymentMethod = order.payment_method || "미확인";
    const payment = paymentMap.get(paymentMethod) || { paymentMethod, orderCount: 0, orderAmount: 0 };
    payment.orderCount += 1;
    payment.orderAmount += Number(order.actual_payment_amount || 0);
    paymentMap.set(paymentMethod, payment);
  }

  const startDate = `${month}-01`;
  const endDate = csvMonthEnd(month, rows);
  const orderAmount = orders.reduce((total, order) => total + Number(order.actual_payment_amount || 0), 0);
  const itemAmount = rows.reduce((total, row) => total + parseMoney(row["판매가"]) * Number(row["수량"] || 0), 0);

  return {
    source: "cafe24_csv_import",
    csvFile,
    syncedAt: new Date().toISOString(),
    startDate,
    endDate,
    orders,
    totals: {
      orderCount: orders.length,
      itemCount: rows.length,
      quantity: rows.reduce((total, row) => total + Number(row["수량"] || 0), 0),
      orderAmount,
      grossOrderAmount: orders.reduce((total, order) => total + Number(order.order_price_amount || 0), 0),
      itemAmount,
      averageOrderAmount: orders.length ? Math.round(orderAmount / orders.length) : 0
    },
    topProducts: [...productMap.values()].sort((left, right) => right.itemAmount - left.itemAmount).slice(0, 50),
    paymentMethods: [...paymentMap.values()].sort((left, right) => right.orderAmount - left.orderAmount)
  };
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inQuotes) {
      if (char === '"' && next === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((csvRow) => csvRow.some((value) => String(value).trim() !== ""));
}

function cleanCsvHeader(header) {
  return String(header || "").replace(/^\uFEFF/, "").trim();
}

function parseMoney(value) {
  return Math.round(Number(String(value || "0").replace(/,/g, "")) || 0);
}

function cafe24CsvOrderDate(row) {
  const placedAt = String(row["발주일"] || "").trim();
  if (placedAt) return placedAt.slice(0, 10);
  const orderId = String(row["주문번호"] || "");
  if (/^\d{8}/.test(orderId)) return `${orderId.slice(0, 4)}-${orderId.slice(4, 6)}-${orderId.slice(6, 8)}`;
  return "";
}

function csvMonthEnd(month, rows) {
  const dates = rows.map((row) => row._orderDate).filter(Boolean).sort();
  const [year, monthNumber] = month.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return dates.at(-1) || `${month}-${String(lastDay).padStart(2, "0")}`;
}

async function checkCafe24Health() {
  if (env.CAFE24_PROXY_BASE_URL) {
    const base = env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "");
    const url = new URL(`${base}/api/status`);
    const headers = cafe24ProxyHeaders();
    const response = await fetch(url, { headers });
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return {
        ok: false,
        source: "cafe24_proxy_status",
        message: `Render 상태 응답을 읽지 못했습니다: ${response.status}`
      };
    }
    if (!response.ok || body.error) {
      return {
        ok: false,
        source: "cafe24_proxy_status",
        message: body.error || body.message || `Render 상태 확인 실패: ${response.status}`
      };
    }
    const token = body.cafe24Token || {};
    const ready = Boolean(token.hasAccessToken && token.hasRefreshToken && !token.reauthRequired);
    return {
      ok: ready,
      source: "cafe24_proxy_status",
      message: ready ? "Render Cafe24 토큰 확인" : token.reauthRequired ? "Render Cafe24 재인증 필요" : "Render Cafe24 토큰 정보 부족",
      detail: {
        tokenSource: token.source || null,
        status: token.status || null,
        updatedAt: token.updatedAt || null,
        expiresAt: token.expiresAt || null,
        needsRefresh: Boolean(token.needsRefresh),
        reauthRequired: Boolean(token.reauthRequired)
      }
    };
  }

  const token = await cafe24TokenDiagnostics();
  const ready = Boolean(env.CAFE24_MALL_ID && token.hasAccessToken && token.hasRefreshToken && !token.reauthRequired);
  return {
    ok: ready,
    source: "token_store",
    message: ready ? "Cafe24 토큰 저장소 확인" : token.reauthRequired ? "Cafe24 재인증 필요" : "Cafe24 토큰 정보 부족",
    detail: token
  };
}

function cafe24ProxyHeaders() {
  const headers = {};
  if (env.CAFE24_PROXY_BASIC_AUTH) {
    headers.Authorization = `Basic ${Buffer.from(env.CAFE24_PROXY_BASIC_AUTH).toString("base64")}`;
  }
  return headers;
}

async function cafe24GetOrders(startDate, endDate, options = {}) {
  const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/orders`);
  url.searchParams.set("start_date", startDate);
  url.searchParams.set("end_date", endDate);
  url.searchParams.set("embed", "items");
  if (options.dateType === "pay_date") {
    url.searchParams.set("date_type", "pay_date");
    url.searchParams.set("start_date", `${startDate}T00:00:00+09:00`);
    url.searchParams.set("end_date", `${endDate}T23:59:59+09:00`);
  }
  if (options.inflowPath) url.searchParams.set("inflow_path", options.inflowPath);
  const requestedLimit = Math.min(Number(options.limit || 500) || 500, 1000);
  const pageSize = Math.min(100, requestedLimit);
  const orders = [];
  let terminalPage = false, pages = 0, malformedPage = false;
  for (let offset = 0; offset < requestedLimit; offset += pageSize) {
    url.searchParams.set("limit", String(pageSize));
    url.searchParams.set("offset", String(offset));
    const body = await cafe24FetchOrdersPage(url);
    if (options.strictOrders && !Array.isArray(body?.orders)) throw new Error("Incomplete Cafe24 inflow orders page.");
    pages += 1;
    if (!Array.isArray(body?.orders)) malformedPage = true;
    const pageOrders = body.orders || [];
    orders.push(...pageOrders);
    if (pageOrders.length < pageSize) { terminalPage = true; break; }
  }
  await attachCafe24OrderItems(orders);
  return { orders, ...(options.strictOrders ? {coverage:cafe24OrdersCoverage(options.dateType === "pay_date" ? orders.map(o => ({...o, order_date: paymentDay(o.payment_date || o.paid_date)})) : orders,{since:startDate,until:endDate},{terminalPage,pages,limit:requestedLimit,malformedPage})} : {}) };
}

async function cafe24FetchOrdersPage(url) {
  const body = await cafe24FetchJson(url);
  if (!body.error) return body;
  if (url.searchParams.has("embed")) {
    url.searchParams.delete("embed");
    const fallbackBody = await cafe24FetchJson(url);
    if (!fallbackBody.error) return fallbackBody;
    throw fallbackBody.error;
  }
  throw body.error;
}

function cafe24ApiVersion() {
  return env.CAFE24_API_VERSION || env.CAFE24_ADMIN_API_VERSION || "2025-06-01";
}

function cafe24OrdersApiVersion() {
  if (env.CAFE24_ORDERS_API_VERSION) return env.CAFE24_ORDERS_API_VERSION;
  const configured = cafe24ApiVersion();
  return configured < "2025-07-01" ? "2025-07-01" : configured;
}

function cafe24OrdersHeaders(url) {
  return {
    Authorization: `Bearer ${env.CAFE24_ACCESS_TOKEN}`,
    "Content-Type": "application/json",
    // This header builder is also used by non-order readers; preserve their version.
    "X-Cafe24-Api-Version": !url || /^\/api\/v2\/admin\/orders(?:\/|$)/.test(new URL(url).pathname)
      ? cafe24OrdersApiVersion()
      : cafe24ApiVersion()
  };
}

function safeCafe24OrdersUrl(url) {
  const safeUrl = new URL(url.toString());
  return safeUrl.toString();
}

function cafe24OrdersDebugContext(url, extra = {}) {
  const headers = cafe24OrdersHeaders(url);
  return {
    mallId: env.CAFE24_MALL_ID || null,
    configuredScopes: env.CAFE24_SCOPES || null,
    requestUrl: safeCafe24OrdersUrl(url),
    apiVersion: headers["X-Cafe24-Api-Version"],
    authorizationHeader: headers.Authorization ? `Bearer token present (${String(env.CAFE24_ACCESS_TOKEN || "").length} chars)` : "missing",
    contentType: headers["Content-Type"],
    hasClientId: Boolean(env.CAFE24_CLIENT_ID),
    hasClientSecret: Boolean(env.CAFE24_CLIENT_SECRET),
    hasAccessToken: Boolean(env.CAFE24_ACCESS_TOKEN),
    hasRefreshToken: Boolean(env.CAFE24_REFRESH_TOKEN),
    accessTokenExpiresAt: env.CAFE24_ACCESS_TOKEN_EXPIRES_AT || null,
    ...extra
  };
}

function compactCafe24Body(body) {
  if (!body || typeof body !== "object") return body;
  const compact = {};
  for (const key of ["error", "error_description", "message", "errors", "trace_id", "orders", "items", "order_items"]) {
    if (body[key] === undefined) continue;
    if (Array.isArray(body[key])) {
      compact[key] = key === "orders" || key === "items" || key === "order_items" ? `[array:${body[key].length}]` : body[key].slice(0, 3);
    } else {
      compact[key] = body[key];
    }
  }
  return Object.keys(compact).length ? compact : Object.keys(body).slice(0, 12);
}

async function logCafe24OrdersDebug(stage, data = {}) {
  const entry = {
    time: new Date().toISOString(),
    source: "cafe24_orders_debug",
    stage,
    ...data
  };
  console.info(`[CAFE24_ORDERS_DEBUG] ${JSON.stringify(entry)}`);
  try {
    await mkdir(workDir, { recursive: true });
    const file = join(workDir, "cafe24-orders-debug.ndjson");
    const existing = existsSync(file) ? await readFile(file, "utf8") : "";
    const lines = existing.split(/\r?\n/).filter(Boolean).slice(-199);
    lines.push(JSON.stringify(entry));
    await writeFile(file, `${lines.join("\n")}\n`);
  } catch (logError) {
    console.error(`[CAFE24_ORDERS_DEBUG_WRITE_FAILED] ${safeErrorMessage(logError)}`);
  }
}

// PHASE 5B: pure retry-decision helper, extracted so it can be tested without mocking
// the Cafe24 token store/HTTP call. Returns the backoff delay(ms) for the given retry
// count, or null once CAFE24_RATE_LIMIT_MAX_RETRIES is reached (give up, as before).
const CAFE24_RATE_LIMIT_MAX_RETRIES = 3;
export function cafe24RateLimitBackoffMs(retryCount) {
  return retryCount < CAFE24_RATE_LIMIT_MAX_RETRIES ? 1200 * (retryCount + 1) : null;
}

async function cafe24FetchJson(url, options = {}) {
  await ensureCafe24AccessToken();
  await logCafe24OrdersDebug("request", cafe24OrdersDebugContext(url));
  const response = await fetch(url, {
    headers: cafe24OrdersHeaders(url),
    signal: options.signal
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { message: text.slice(0, 500) };
  }
  await logCafe24OrdersDebug("response", cafe24OrdersDebugContext(url, {
    statusCode: response.status,
    ok: response.ok,
    responseBody: compactCafe24Body(body)
  }));
  if (!response.ok || body.error) {
    const message = body.error?.message || body.error_description || body.message || `Cafe24 API error ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.body = body;
    error.cafe24OrdersDebug = cafe24OrdersDebugContext(url, {
      statusCode: response.status,
      responseBody: compactCafe24Body(body)
    });
    // Cafe24 rate limit(429)이면 대기 후 재시도한다. 읽기 전용 GET이라 재시도해도 부작용이
    // 없다. (2026-07-10 동시성 3 도입에 따른 안전장치)
    // PHASE 5B: 정확히 1회(1.2초)만 재시도하던 이전 로직은, /api/intelligence/store처럼
    // 넓은 기간 조회로 on-demand 상품 보강(ensureCatalogCoversOrderProducts)이 한 번에
    // 수십~백여 개 발생하는 상황에서 40건/window 제한을 계속 다시 걸어 1회 재시도조차
    // 같은 429를 맞고 영구 실패로 떨어지는 것을 Production 로그로 실측 확인했다(2026-09-06,
    // /api/diagnostics/logs 상 cafe24_product_on_demand 실패 199건 전부 status 429).
    // 최대 3회까지 지수 백오프(1.2s/2.4s/3.6s)로 재시도해 같은 rate limit window를 벗어날
    // 여유를 준다 — 요청/응답 스키마나 인증 흐름은 그대로다.
    if (response.status === 429) {
      const delayMs = cafe24RateLimitBackoffMs(options.rateLimitRetryCount || 0);
      if (delayMs !== null) {
        await new Promise((resolveWait) => setTimeout(resolveWait, delayMs));
        return await cafe24FetchJson(url, { ...options, rateLimitRetryCount: (options.rateLimitRetryCount || 0) + 1 });
      }
    }
    // invalid_token(401)이면 refresh 후 원 요청을 정확히 1회만 재시도한다.
    // retriedAfterRefresh 플래그로 재귀를 1단계로 제한 — 무한 재시도 금지.
    // (2026-07-10 Cafe24 401 refresh-retry — Products 경로에도 동일 적용)
    if (!options.retriedAfterRefresh && isCafe24InvalidToken(error)) {
      try {
        await refreshCafe24TokenSingleFlight();
        return await cafe24FetchJson(url, { ...options, retriedAfterRefresh: true });
      } catch (refreshError) {
        await logApiError("cafe24_refresh", refreshError, { stage: "cafe24_fetch_json_refresh" });
      }
    }
    return { error };
  }
  return body;
}



// Read-only Cafe24 Analytics visit summary. Order attribution and visitor metrics are separate populations.
// Cache strictly per date range, never store access credentials in the cache.
const marketingVisitCache = new Map();
async function readMarketingVisitAnalytics(since, until) {
  const key = since + "|" + until;
  const hit = marketingVisitCache.get(key);
  if (hit && Date.now() - hit.at < 900000) return hit.result;
  await ensureCafe24AccessToken();
  const sources = [
    ["visits", "/visitors/view"],
    ["domains", "/visitpaths/domains"],
    ["searches", "/visitpaths/keyworddetails"]
  ];
  const fetchSource = async ([label, path]) => {
    const url = new URL("https://ca-api.cafe24data.com" + path);
    for (const [k, v] of Object.entries({
      mall_id: env.CAFE24_MALL_ID,
      shop_no: "1",
      start_date: since, end_date: until, device_type: "total",
      limit: "100", offset: "0"
    })) url.searchParams.set(k, v);
    if (label === "domains") { url.searchParams.set("sort", "visit_count");url.searchParams.set("order","desc"); }
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 12000);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const token = env.CAFE24_ACCESS_TOKEN;
        const res = await fetch(url, { headers: { Authorization: "Bearer " + token, Accept: "application/json" }, signal: controller.signal });
        const raw = await res.text();
        let data;
        try { data = JSON.parse(raw); } catch { data = null; }
        const msg = String(data?.error?.message || data?.message || data?.error_description || "");
        if (!res.ok) {
          if (res.status === 401 && /expired/i.test(msg) && attempt === 0) {
            if (env.CAFE24_ACCESS_TOKEN === token) await refreshCafe24TokenSingleFlight();
            continue;
          }
          return { status: "UNAVAILABLE", rows: null, reason: "HTTP_" + res.status };
        }
        // Never coerce an unrecognized payload into an empty result.
        const root = data?.data ?? data;
        const variants = {
          visits: ["visitors", "visitor", "view", "views", "visitors_view"],
          domains: ["domains", "visitpaths_domains", "visitpaths", "domain"],
          searches: ["keyworddetails", "keywords", "visitpaths_keyworddetails"]
        };
        let rows = Array.isArray(root) ? root : null;
        if (!rows && root && typeof root === "object") {
          for (const k of variants[label]) {
            if (Array.isArray(root[k])) { rows = root[k];break; }
            if (root[k] && typeof root[k] === "object" && Array.isArray(root[k].items)) { rows = root[k].items;break; }
          }
        }
        if (!rows) return { status: "UNAVAILABLE", rows: null, reason: "UNKNOWN_RESPONSE_SCHEMA" };
        return { status: "AVAILABLE", rows, limitedToFirst100: rows.length === 100 };
      }
      return { status: "UNAVAILABLE", rows: null, reason: "AUTH_RETRY_FAILED" };
    } catch {
      return { status: "UNAVAILABLE", rows: null, reason: "REQUEST_FAILED" };
    } finally { clearTimeout(deadline); }
  };
  const values = await Promise.all(sources.map(fetchSource));
  const result = { ok: true, period: { since, until }, source: "Cafe24 Analytics mall.read_analytics", completeness: "PARTIAL",
    visits: { status: values[0].status, visitCount: null, firstVisitCount: null, repeatVisitCount: null, reason: values[0].reason ?? null },
    domains: { status: values[1].status, rows: [], limited: values[1].limitedToFirst100 || false, reason: values[1].reason ?? null },
    keywords: { status: values[2].status, rows: [], limited: values[2].limitedToFirst100 || false, reason: values[2].reason ?? null },
    note: "Visits are Cafe24 Analytics sessions (60-min activity timeout), not unique people. Search terms may be unprovided; Analytics payment counts differ from CRM cancellations."
  };
  if (values[0].rows) {
    const rows = values[0].rows;
    const numbers = (key) => rows.length && rows.every(r => Number.isFinite(Number(r[key]))) ? rows.reduce((a,r)=>a+Number(r[key]),0) : null;
    result.visits.visitCount = numbers("visit_count");
    result.visits.firstVisitCount = numbers("first_visit_count");
    result.visits.repeatVisitCount = numbers("re_visit_count");
    if (result.visits.visitCount === null) { result.visits.status = "UNAVAILABLE";result.visits.reason = "INVALID_VISITOR_SCHEMA"; }
  }
  if (values[1].rows) {
    result.domains.rows = values[1].rows.map(r=>({ domain: String(r.domain || "(미식별)").slice(0, 140), visits: Number.isFinite(Number(r.visit_count)) ? Number(r.visit_count) : null })).filter(r=>r.visits!==null);
    if (result.domains.rows.length !== values[1].rows.length) { result.domains.status = "PARTIAL";result.domains.reason = "UNREADABLE_ROWS"; }
  }
  if (values[2].rows) {
    result.keywords.rows = values[2].rows.map(r=>({
      keyword: String(r.keyword || "(검색어 없음)").slice(0, 160),
      engine: String(r.engine || "(미식별)").slice(0, 60),
      visits: Number.isFinite(Number(r.visit_count)) ? Number(r.visit_count) : null,
      purchaseCount: Number.isFinite(Number(r.purchase_count)) ? Number(r.purchase_count) : null
    })).filter(r=>r.visits!==null);
    if (result.keywords.rows.length !== values[2].rows.length) { result.keywords.status = "PARTIAL";result.keywords.reason = "UNREADABLE_ROWS"; }
    result.keywords.rows.sort((a,b)=>(b.visits??0)-(a.visits??0));
  }
  marketingVisitCache.set(key, { at: Date.now(), result });
  if (marketingVisitCache.size>24) marketingVisitCache.delete(marketingVisitCache.keys().next().value);
  return result;
}

let naverReportService;
export async function readNaverAttributionReport(query) {
  if (!naverReportService) {
    naverReportService = (async () => {
      const crm = await import("./scripts/crm-analytics.mjs");
      const snapshotDirs = [join(workDir, "tracking-test")];
      const mapping = JSON.parse(await readFile(join(root, "config", "naver-attribution-creatives.json"), "utf8"));
      return createNaverAttributionService({
        mapping,
        fetchAds: (since, until) => fetchNaverAttributionDailyStats(since, until, mapping),
        fetchOrders: (since, until) => fetchCafe24ReportOrders(since, until),
        fetchAnalytics: fetchNaverReportAnalytics,
        loadSnapshots: () => crm.loadTrackingSnapshots(snapshotDirs),
        enrichOrders: async (rows, [since, until]) => {
          const dataset = await crm.cachedCrmDataset({ workDir, snapshotDirs }).catch(() => null);
          const customerTypes = dataset ? crm.crmAttributionCustomerTypes(dataset, rows.map(row => String(row.order_id))) : {};
          const master = await readBrandMasterWithSeed().catch(() => ({ brands: [] }));
          const names = new Map(master.brands.map(row => [row.brand_code, row.brand_name]));
          const context = await loadResolverContext({ workDir, brandMaster: master.brands }).catch(() => null);
          if (context) context.brandCodePeriod = { since, until };
          const numbers = new Set(rows.flatMap(cafe24OrderItems).map(item => String(item.product_no || "")).filter(no => /^\d+$/.test(no)));
          const cached = await readCafe24ProductCatalogCache().catch(() => null);
          const indexed = new Map((cached?.products || []).map(row => [String(row.productNo), row]));
          const catalog = {};
          for (const no of numbers) {
            const product = indexed.get(no) || await fetchCafe24ProductDetail(no).catch(() => null);
            const code = product && resolveOnlineProductBrandCode(product, no, {}, context);
            if (code && code !== "UNASSIGNED") catalog[no] = { brandCode: code, brandName: names.get(code) || code };
          }
          return { catalog, customerTypes };
        }
      });
    })().catch(error => {
      naverReportService = null;
      throw error;
    });
  }
  return (await naverReportService).report(query);
}

async function fetchNaverReportAnalytics({ startDate, endDate }) {
  if (!env.CAFE24_PROXY_BASE_URL) return fetchCafe24AnalyticsOrderDetails({ startDate, endDate });
  const base = env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "");
  const query = new URLSearchParams({ start_date: startDate, end_date: endDate });
  const response = await fetch(`${base}/api/diagnostics/cafe24-analytics-orderdetails?${query}`, {
    headers: cafe24ProxyHeaders(), signal: AbortSignal.timeout(15_000), redirect: "error"
  });
  if (!response.ok) throw new Error(`Cafe24 Analytics proxy HTTP ${response.status}`);
  return response.json();
}

async function fetchCafe24AnalyticsOrderDetailsForDiagnostics({ startDate, endDate, orderId }) {
  if (!env.CAFE24_PROXY_BASE_URL) {
    return fetchCafe24AnalyticsOrderDetails({ startDate, endDate, orderId });
  }
  const url = new URL("/api/diagnostics/cafe24-analytics-orderdetails", env.CAFE24_PROXY_BASE_URL);
  url.search = new URLSearchParams({ start_date: startDate, end_date: endDate });
  if (orderId) url.searchParams.set("order_id", orderId);
  const response = await fetch(url, {
    headers: cafe24ProxyHeaders(),
    redirect: "error",
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) {
    const error = new Error(`Cafe24 Analytics proxy returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const body = await response.json().catch(() => null);
  if (body?.ok !== true) {
    const error = new Error("Cafe24 Analytics proxy returned an invalid response");
    error.status = 502;
    throw error;
  }
  return body;
}

async function fetchCafe24AnalyticsOrderDetails({
  startDate,
  endDate,
  orderId
} = {}) {
  try {
    await ensureCafe24AccessToken();
  } catch {
    const error = new Error("Cafe24 Analytics authentication unavailable (401)");
    error.status = 401;
    throw error;
  }

  const url = new URL("https://ca-api.cafe24data.com/sales/orderdetails");
  url.searchParams.set("mall_id", env.CAFE24_MALL_ID);
  url.searchParams.set("shop_no", "1");
  url.searchParams.set("start_date", startDate);
  url.searchParams.set("end_date", endDate);
  url.searchParams.set("device_type", "total");
  url.searchParams.set("limit", "100");

  if (orderId) {
    url.searchParams.set("orderId", orderId);
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const requestToken = env.CAFE24_ACCESS_TOKEN;
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${requestToken}`,
        "Content-Type": "application/json"
      }
    });

    const text = await response.text();

    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { message: text.slice(0, 1000) };
    }

    if (!response.ok) {
      const message = String(body?.error?.message || body?.message || body?.error_description || "");
      const expired = response.status === 401 && /(?:access[ _]token.*(?:time )?expired|expired.*access[ _]token)/i.test(message);
      if (expired && attempt === 0) {
        try {
          // A concurrent request may already have rotated the token after this request began.
          if (env.CAFE24_ACCESS_TOKEN === requestToken) await refreshCafe24TokenSingleFlight();
        } catch {
          const error = new Error("Cafe24 Analytics authentication refresh failed (401)");
          error.status = 401;
          throw error;
        }
        continue;
      }
      const error = new Error(`Cafe24 Analytics API error ${response.status}`);
      error.status = response.status;
      throw error;
    }

    return {
      ok: true,
      statusCode: response.status,
      request: {
        startDate,
        endDate,
        orderId: orderId || null
      },
      coverage: cafe24AnalyticsCoverage(body, {since:startDate,until:endDate}),
      data: body
    };
  }
}

async function attachCafe24OrderItems(orders = []) {
  const activeOrders = orders.filter((order) => !isCafe24CanceledOrRefunded(order));
  const ordersNeedingItems = activeOrders.filter((order) => cafe24OrderItems(order).length === 0 && order.order_id);
  for (const order of ordersNeedingItems) {
    const error = await attachCafe24OrderItemsWithRetry(order, () => cafe24GetOrderItems(order.order_id));
    if (error) {
      await logApiError("cafe24_order_items", error, { orderId: order.order_id });
      order.itemFetchError = safeErrorMessage(error);
    }
  }
}

async function cafe24GetOrderItems(orderId) {
  const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/orders/${encodeURIComponent(orderId)}/items`);
  await ensureCafe24AccessToken();
  await logCafe24OrdersDebug("items_request", cafe24OrdersDebugContext(url, { orderId }));
  const response = await fetch(url, {
    headers: cafe24OrdersHeaders(url)
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { message: text.slice(0, 500) };
  }
  await logCafe24OrdersDebug("items_response", cafe24OrdersDebugContext(url, {
    orderId,
    statusCode: response.status,
    ok: response.ok,
    responseBody: compactCafe24Body(body)
  }));
  if (!response.ok || body.error) {
    const message = body.error?.message || body.error_description || body.message || `Cafe24 order item API error ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.body = body;
    throw error;
  }
  return body.items || body.order_items || [];
}

// Product Dashboard를 만들기 전에 필요한 Cafe24 API 8종을 한 번에 점검합니다.
// 응답은 각 API마다 { apiName, ok, httpStatus, errorCode, message }만 담고(토큰/secret/
// Authorization 헤더는 어디에도 노출하지 않음), 마지막에 dashboardReady로 무엇이 준비됐고
// 무엇이 아직 안 됐는지 한눈에 보여줍니다.
async function diagnoseCafe24ProductAccess() {
  const mallId = env.CAFE24_MALL_ID || null;
  if (!mallId) {
    return {
      mallId,
      apiChecks: [],
      requestedFieldCheck: {},
      dashboardReady: {},
      message: "CAFE24_MALL_ID가 없습니다."
    };
  }
  try {
    await ensureCafe24AccessToken();
  } catch (error) {
    return {
      mallId,
      apiChecks: [],
      requestedFieldCheck: {},
      dashboardReady: {},
      message: safeErrorMessage(error)
    };
  }

  // Cafe24 에러 응답은 엔드포인트에 따라 { error: { code, message } } (리소스 API)와
  // { error, error_description } (OAuth 토큰 API) 두 형태가 섞여 있어 둘 다 처리합니다.
  const cafe24ErrorCode = (body) => body?.error?.code ?? body?.error_code ?? (typeof body?.error === "string" ? body.error : null);
  const cafe24ErrorMessage = (body) => body?.error?.message || body?.error_description || (typeof body?.error === "string" ? body.error : null) || body?.message || null;

  const call = async (path, params = {}) => {
    const url = new URL(`https://${mallId}.cafe24api.com/api/v2/admin${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    await ensureCafe24AccessToken();
    const response = await fetch(url, { headers: cafe24OrdersHeaders(url) });
    const body = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, body };
  };

  // apiName/ok/httpStatus/errorCode/message만 apiChecks에 쌓고, 응답 본문(body)은
  // requestedFieldCheck 계산에만 내부적으로 쓰고 최종 응답에는 포함하지 않습니다.
  const apiChecks = [];
  const runCheck = async (apiName, path, params = {}) => {
    let r = await call(path, params);
    if (!r.ok && isCafe24InvalidToken({ message: cafe24ErrorMessage(r.body) || "", body: r.body })) {
      try {
        await refreshCafe24TokenSingleFlight();
        r = await call(path, params);
      } catch (_refreshError) {
        // 재발급 실패 사유는 토큰 관련 문자열이 섞일 수 있어 응답/로그에 남기지 않습니다.
      }
    }
    apiChecks.push({ apiName, ok: r.ok, httpStatus: r.status, errorCode: cafe24ErrorCode(r.body), message: cafe24ErrorMessage(r.body) });
    return r;
  };

  const skip = (apiName, reason) => {
    apiChecks.push({ apiName, ok: false, httpStatus: null, errorCode: null, message: reason });
    return null;
  };

  const productsResult = await runCheck("products_list (GET /admin/products)", "/products", { limit: 3 });
  const firstProduct = productsResult.ok ? productsResult.body?.products?.[0] : null;

  let detailResult = null;
  let variantsResult = null;
  let imagesResult = null;
  let categoriesResult = null;
  let inventoriesResult = null;

  if (firstProduct?.product_no) {
    const no = firstProduct.product_no;
    detailResult = await runCheck("product_detail (GET /admin/products/{no})", `/products/${no}`, {});
    variantsResult = await runCheck("product_variants (GET /admin/products/{no}/variants)", `/products/${no}/variants`, { limit: 20 });
    imagesResult = await runCheck("product_images (GET /admin/products/{no}/images)", `/products/${no}/images`, {});
    categoriesResult = await runCheck("product_categories (GET /admin/products/{no}/categories)", `/products/${no}/categories`, {});
    inventoriesResult = await runCheck("product_inventories (GET /admin/products/{no}/inventories)", `/products/${no}/inventories`, {});
  } else {
    const reason = "products_list에서 product_no를 얻지 못해 시도하지 않음";
    detailResult = skip("product_detail (GET /admin/products/{no})", reason);
    variantsResult = skip("product_variants (GET /admin/products/{no}/variants)", reason);
    imagesResult = skip("product_images (GET /admin/products/{no}/images)", reason);
    categoriesResult = skip("product_categories (GET /admin/products/{no}/categories)", reason);
    inventoriesResult = skip("product_inventories (GET /admin/products/{no}/inventories)", reason);
  }

  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const salesReportResult = await runCheck("sales_products_report (GET /admin/reports/salesproducts)", "/reports/salesproducts", { start_date: monthAgo, end_date: today, shop_no: 1 });
  const ordersResult = await runCheck("orders (GET /admin/orders)", "/orders", { start_date: monthAgo, end_date: today, limit: 3 });

  // 요청하신 13개 필드가 products_list/product_detail/product_variants 세 응답 중
  // 어디에 실제로 존재하는지 재귀적으로 훑어 확인합니다. 정확한 이름뿐 아니라 Cafe24가
  // 흔히 쓰는 동의어(별칭)도 함께 찾되, 별칭으로 찾은 경우를 구분해 과장하지 않습니다.
  const FIELD_ALIASES = {
    product_no: ["product_no"],
    product_code: ["product_code"],
    product_name: ["product_name"],
    brand: ["brand", "brand_code", "brand_name"],
    category: ["category", "category_no", "categories"],
    option_name: ["option_name", "options"],
    option_value: ["option_value", "variants", "option_values"],
    inventory_quantity: ["inventory_quantity", "quantity", "stock_quantity", "safety_inventory_quantity"],
    sold_out: ["sold_out", "soldout"],
    display: ["display"],
    selling: ["selling"],
    created_date: ["created_date", "regist_date"],
    updated_date: ["updated_date", "modified_date"]
  };

  function deepFind(obj, keys, depth = 0, path = "") {
    if (depth > 4 || obj === null || typeof obj !== "object") return null;
    for (const key of Object.keys(obj)) {
      if (keys.includes(key)) return { path: path ? `${path}.${key}` : key };
    }
    for (const key of Object.keys(obj)) {
      const value = obj[key];
      if (value && typeof value === "object") {
        const nested = Array.isArray(value)
          ? deepFind(value[0] || {}, keys, depth + 1, `${path ? `${path}.` : ""}${key}[0]`)
          : deepFind(value, keys, depth + 1, `${path ? `${path}.` : ""}${key}`);
        if (nested) return nested;
      }
    }
    return null;
  }

  const sources = [
    { label: "products_list", body: firstProduct || null },
    { label: "product_detail", body: detailResult?.ok ? (detailResult.body?.product || detailResult.body) : null },
    { label: "product_variants", body: variantsResult?.ok ? (variantsResult.body?.variants?.[0] || variantsResult.body) : null }
  ];

  const requestedFieldCheck = {};
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    let hit = null;
    for (const source of sources) {
      if (!source.body) continue;
      const found = deepFind(source.body, aliases);
      if (found) { hit = { found: true, foundIn: source.label, path: found.path }; break; }
    }
    requestedFieldCheck[field] = hit || { found: false };
  }

  // Product Dashboard 구현에 필요한 6개 기능 단위로 묶어서 한눈에 보이게 합니다.
  // ✅ 정상 / ⚠ 일부만 됨(대체 경로 있음) / ❌ 전혀 안 됨.
  const dashboardReady = {
    Product: productsResult.ok && detailResult?.ok ? "✅" : (productsResult.ok || detailResult?.ok ? "⚠" : "❌"),
    Inventory: (variantsResult?.ok || inventoriesResult?.ok) ? (variantsResult?.ok && inventoriesResult?.ok ? "✅" : "⚠") : "❌",
    Sales: ordersResult.ok ? "✅" : "❌",
    Images: imagesResult?.ok ? "✅" : "❌",
    Categories: categoriesResult?.ok ? "✅" : "❌",
    "Product Sales Report": salesReportResult.ok ? "✅" : "❌"
  };

  return { mallId, apiChecks, requestedFieldCheck, dashboardReady };
}

// 2026-07-27 STEP19-C 인증 갱신 오류 수정: 이전에는 refresh 과정에서 발생하는 "모든" 오류
// (네트워크 오류, Cafe24 응답 파싱 실패, 일시적 5xx 등 포함)를 무조건 status=reauth_required로
// 고정시켜, refresh_token 자체는 아직 살아있는데도 이후의 모든 자동 재시도가 "재인증 필요"로
// 즉시 막혀버리는 문제가 있었다(ensureCafe24AccessToken이 status===reauth_required면 refresh
// 시도조차 하지 않고 바로 throw하기 때문). 이제는 Cafe24가 refresh_token 자체를 명시적으로
// 거부한 경우(isCafe24RefreshTokenInvalid, 실측: "Invalid refresh_token")에만 reauth_required로
// 고정하고, 그 외(네트워크 오류, 응답 파싱 실패 등 일시적 실패)는 이번 시도만 실패로 끝내
// 다음 요청에서 다시 정상적으로 refresh를 재시도할 수 있게 한다. 저장/갱신 로직(writeCafe24TokenRecord,
// hydrateCafe24EnvFromTokenRecord 등) 자체는 전혀 건드리지 않았다.
async function refreshCafe24Token() {
  const record = await readCafe24TokenRecord();
  const required = ["CAFE24_MALL_ID", "CAFE24_CLIENT_ID", "CAFE24_CLIENT_SECRET"];
  const missing = required.filter((key) => !env[key]);
  if (missing.length) {
    throw new Error(`Cafe24 token refresh에 필요한 값이 없습니다: ${missing.join(", ")}`);
  }
  if (!record?.refreshToken) {
    throw new Error("Cafe24 token refresh에 필요한 refresh token이 저장소에 없습니다. 재인증 필요");
  }

  const url = `https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/oauth/token`;
  const credentials = Buffer.from(`${env.CAFE24_CLIENT_ID}:${env.CAFE24_CLIENT_SECRET}`).toString("base64");
  const params = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: record.refreshToken
  });

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: params.toString()
    });
  } catch (networkError) {
    // 네트워크/타임아웃 등: refresh_token이 무효라는 근거가 없으므로 reauth_required로
    // 고정하지 않는다 — 다음 자동 요청이 다시 refresh를 시도할 수 있어야 한다(토큰/비밀값은
    // 로그에 남기지 않는다).
    throw new Error(`Cafe24 token refresh 요청이 실패했습니다(네트워크): ${safeErrorMessage(networkError)}`);
  }

  let body;
  try {
    body = await response.json();
  } catch {
    // 응답 파싱 실패도 refresh_token 자체의 무효를 의미하지 않으므로 동일하게 처리한다.
    throw new Error(`Cafe24 token refresh 응답을 읽을 수 없습니다: HTTP ${response.status}`);
  }

  if (!response.ok || body.error) {
    const message = body.error_description || body.error?.message || body.message || `Cafe24 token refresh failed ${response.status}`;
    const refreshError = new Error(`${message} refresh token도 만료됐으면 Cafe24 OAuth 재인증이 필요합니다.`);
    refreshError.status = response.status;
    if (isCafe24RefreshTokenInvalid(response.status, body)) {
      // Another process may have rotated the refresh token while this request was in flight.
      // Re-reading also hydrates the latest access token for the following API retry.
      const latest = await readCafe24TokenRecord();
      if (latest?.status === "active" && latest.refreshToken && latest.refreshToken !== record.refreshToken) {
        return { ok: true, updated: [], concurrentRefresh: true, token: safeCafe24TokenRecord(latest) };
      }
      const token = await markCafe24ReauthRequired(refreshError, record.refreshToken);
      if (token.status === "active") {
        return { ok: true, updated: [], concurrentRefresh: true, token };
      }
    }
    throw refreshError;
  }

  if (!body.access_token) {
    throw new Error("Cafe24 refresh 응답에 access_token이 없습니다.");
  }

  const updatedAt = new Date().toISOString();
  const saved = await writeCafe24TokenRecord({
    schema: 1,
    status: "active",
    accessToken: body.access_token,
    refreshToken: body.refresh_token || record.refreshToken,
    expiresAt: body.expires_at || record.expiresAt || null,
    scopes: Array.isArray(body.scopes) ? body.scopes : (record.scopes || []),
    updatedAt,
    lastRefreshAt: updatedAt,
    reauthRequiredAt: null,
    lastError: null
  });

  return {
    ok: true,
    updated: ["access_token", body.refresh_token ? "refresh_token" : null, body.expires_at ? "expires_at" : null].filter(Boolean),
    token: safeCafe24TokenRecord(saved)
  };
}

// Cafe24가 refresh_token 자체를 명시적으로 거부했는지 판단한다(실측: HTTP 400 +
// error_description "Invalid refresh_token"). error 코드가 invalid_grant이거나 오류 설명에
// "refresh_token"/"refresh token"이 언급된 경우에만 참으로 판단한다 — 그 외(5xx, rate limit,
// 알 수 없는 오류 형식 등)는 refresh_token 자체의 문제라고 단정하지 않는다.
function isCafe24RefreshTokenInvalid(status, body) {
  const code = String(body?.error || "").toLowerCase();
  const description = String(body?.error_description || body?.error?.message || "").toLowerCase();
  if (code === "invalid_grant") return true;
  if (description.includes("refresh_token") || description.includes("refresh token")) return true;
  return false;
}

const cafe24OAuthStates = new Map();

function createCafe24OAuthState() {
  const now = Date.now();
  for (const [state, expiresAt] of cafe24OAuthStates) {
    if (expiresAt <= now) cafe24OAuthStates.delete(state);
  }
  const state = randomUUID();
  cafe24OAuthStates.set(state, now + 10 * 60 * 1000);
  return state;
}

function consumeCafe24OAuthState(state) {
  const expiresAt = cafe24OAuthStates.get(state);
  cafe24OAuthStates.delete(state);
  return Boolean(expiresAt && expiresAt > Date.now());
}

function sanitizeCafe24OAuthError(value, sensitiveValues = []) {
  let text = String(value || "");
  for (const secret of sensitiveValues) {
    if (typeof secret === "string" && secret) text = text.replaceAll(secret, "[redacted]");
  }
  return text.replace(/https?:\/\/[^\s]+/gi, "[redacted URL]").replace(/[\x00-\x1f\x7f-\x9f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

function buildCafe24AuthorizeUrl() {
  const required = ["CAFE24_MALL_ID", "CAFE24_CLIENT_ID"];
  const missing = required.filter((key) => !env[key]);
  if (missing.length) {
    throw new Error(`Cafe24 OAuth 시작에 필요한 값이 없습니다: ${missing.join(", ")}`);
  }
  const state = createCafe24OAuthState();
  const redirectUri = cafe24RedirectUri();
  const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/oauth/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.CAFE24_CLIENT_ID);
  url.searchParams.set("state", state);
  url.searchParams.set("redirect_uri", redirectUri);
  if (env.CAFE24_SCOPES) url.searchParams.set("scope", env.CAFE24_SCOPES);
  console.log("[CAFE24_OAUTH_START]", {
    mallId: env.CAFE24_MALL_ID,
    redirectUriSource: env.CAFE24_REDIRECT_URI ? "configured" : "fallback",
    scopesConfigured: Boolean(env.CAFE24_SCOPES)
  });
  return url.toString();
}

async function handleCafe24OAuthCallback(callbackUrl) {
  const code = callbackUrl.searchParams.get("code");
  const state = callbackUrl.searchParams.get("state");
  if (!consumeCafe24OAuthState(state)) {
    throw new Error("Cafe24 OAuth state가 누락되었거나 만료·불일치·사용 완료되었습니다. 재인증을 다시 시작하세요.");
  }
  const sensitiveValues = [state, code, env.CAFE24_CLIENT_SECRET];
  const error = sanitizeCafe24OAuthError(callbackUrl.searchParams.get("error"), sensitiveValues);
  const errorDescription = sanitizeCafe24OAuthError(callbackUrl.searchParams.get("error_description"), sensitiveValues);
  if (error) throw new Error(`Cafe24 OAuth error: ${error}${errorDescription ? ` (${errorDescription})` : ""}`);
  if (!code) throw new Error("Cafe24 OAuth callback에 code가 없습니다.");

  const required = ["CAFE24_MALL_ID", "CAFE24_CLIENT_ID", "CAFE24_CLIENT_SECRET"];
  const missing = required.filter((key) => !env[key]);
  if (missing.length) {
    throw new Error(`Cafe24 OAuth token 교환에 필요한 값이 없습니다: ${missing.join(", ")}`);
  }

  const tokenUrl = `https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/oauth/token`;
  const credentials = Buffer.from(`${env.CAFE24_CLIENT_ID}:${env.CAFE24_CLIENT_SECRET}`).toString("base64");
  const params = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: cafe24RedirectUri()
  });
  let response, body;
  try {
    response = await fetch(tokenUrl, {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: params.toString()
    });
    body = await response.json();
  } catch {
    throw new Error("Cafe24 OAuth token 교환 응답을 확인할 수 없습니다. 재인증을 다시 시작하세요.");
  }
  if (!response.ok || body.error) {
    const message = body.error_description || body.error?.message || body.message || `Cafe24 OAuth token exchange failed ${response.status}`;
    throw new Error(sanitizeCafe24OAuthError(message, [...sensitiveValues, body.access_token, body.refresh_token]));
  }
  if (!body.access_token || !body.refresh_token) {
    throw new Error("Cafe24 OAuth 응답에 access_token 또는 refresh_token이 없습니다.");
  }

  const saved = await writeCafe24TokenRecord({
    schema: 1,
    status: "active",
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: body.expires_at || null,
    scopes: Array.isArray(body.scopes) ? body.scopes : [],
    updatedAt: new Date().toISOString(),
    lastRefreshAt: null,
    reauthRequiredAt: null,
    lastError: null
  });

  return {
    ok: true,
    token: safeCafe24TokenRecord(saved)
  };
}

// cafe24OAuthSuccessHtml()은 이 자리에 있었으나 화면에 access_token/refresh_token 원문을
// 그대로 노출했다("Render Environment Variables에 그대로 업데이트하세요" 텍스트와 함께).
// 토큰/시크릿 값을 화면이나 로그에 노출하지 않는다는 요구사항에 따라 제거했다. 재인증 성공/실패는
// 이제 위 /api/cafe24/oauth/callback에서 "/"로 리다이렉트해 대시보드 SPA가 안내한다.
// (2026-07-08 Cafe24 재인증 흐름 개선 — 토큰 노출 제거)

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function cafe24RedirectUri() {
  return env.CAFE24_REDIRECT_URI || `http://${host}:${port}/api/cafe24/oauth/callback`;
}

function createCafe24MetaSyncOAuthState() {
  const now = Date.now();
  for (const [key, expiresAt] of cafe24MetaSyncOAuthStates) {
    if (expiresAt <= now) cafe24MetaSyncOAuthStates.delete(key);
  }
  const state = randomUUID();
  cafe24MetaSyncOAuthStates.set(state, now + 10 * 60 * 1000);
  return state;
}

function consumeCafe24MetaSyncOAuthState(state) {
  const expiresAt = cafe24MetaSyncOAuthStates.get(state);
  cafe24MetaSyncOAuthStates.delete(state);
  return Boolean(expiresAt && expiresAt > Date.now());
}

function cafe24MetaSyncRedirectUri() {
  // Reuse the already-registered Cafe24 callback URI. The callback route distinguishes
  // reporting OAuth vs Meta Sync OAuth by the one-time state map, so the token stores stay isolated.
  return env.CAFE24_META_SYNC_REDIRECT_URI || cafe24RedirectUri();
}

function cafe24MetaSyncScopes() {
  return String(env.CAFE24_META_SYNC_SCOPES || "mall.read_product,mall.write_product")
    .split(",")
    .map((scope) => scope.trim())
    .filter(Boolean);
}

async function readCafe24MetaSyncTokenRecord() {
  try {
    return JSON.parse(await readFile(cafe24MetaSyncTokenStoreFile, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function writeCafe24MetaSyncTokenRecord(record) {
  await mkdir(cafe24MetaSyncTokenStoreDir, { recursive: true });
  const payload = {
    schema: 1,
    status: record.status || "active",
    accessToken: record.accessToken || "",
    refreshToken: record.refreshToken || "",
    expiresAt: normalizeCafe24ExpiresAt(record.expiresAt),
    scopes: Array.isArray(record.scopes) ? record.scopes : [],
    updatedAt: record.updatedAt || new Date().toISOString(),
    lastRefreshAt: record.lastRefreshAt || null,
    lastError: record.lastError || null
  };
  const tempFile = join(cafe24MetaSyncTokenStoreDir, `.cafe24-meta-sync-token.${process.pid}.${randomUUID()}.tmp`);
  await writeFile(tempFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
  await rename(tempFile, cafe24MetaSyncTokenStoreFile);
  return payload;
}

function safeCafe24MetaSyncTokenRecord(record) {
  return {
    source: cafe24MetaSyncTokenStoreDir.startsWith("/var/data") ? "render_persistent_disk" : "file_store",
    status: record?.status || (record ? "active" : "missing"),
    hasAccessToken: Boolean(record?.accessToken),
    hasRefreshToken: Boolean(record?.refreshToken),
    expiresAt: record?.expiresAt || null,
    updatedAt: record?.updatedAt || null,
    scopes: Array.isArray(record?.scopes) ? record.scopes : [],
    lastError: record?.lastError || null
  };
}

function buildCafe24MetaSyncAuthorizeUrl() {
  const required = ["CAFE24_MALL_ID", "CAFE24_META_SYNC_CLIENT_ID"];
  const missing = required.filter((key) => !env[key]);
  if (missing.length) throw new Error(`Cafe24 Meta Sync OAuth 시작에 필요한 값이 없습니다: ${missing.join(", ")}`);
  const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/oauth/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.CAFE24_META_SYNC_CLIENT_ID);
  url.searchParams.set("state", createCafe24MetaSyncOAuthState());
  url.searchParams.set("redirect_uri", cafe24MetaSyncRedirectUri());
  url.searchParams.set("scope", cafe24MetaSyncScopes().join(","));
  return url.toString();
}


async function cafe24MetaSyncAccessToken() {
  const record = await readCafe24MetaSyncTokenRecord();
  if (!record?.accessToken) throw new Error("Cafe24 Meta Sync access token이 없습니다. 전용 OAuth 인증이 필요합니다.");
  if (!record.expiresAt || Date.parse(record.expiresAt) > Date.now() + 60_000) return record.accessToken;
  if (!record.refreshToken) throw new Error("Cafe24 Meta Sync refresh token이 없습니다. 전용 OAuth 재인증이 필요합니다.");
  const required = ["CAFE24_MALL_ID", "CAFE24_META_SYNC_CLIENT_ID", "CAFE24_META_SYNC_CLIENT_SECRET"];
  const missing = required.filter((key) => !env[key]);
  if (missing.length) throw new Error(`Cafe24 Meta Sync token 갱신에 필요한 값이 없습니다: ${missing.join(", ")}`);
  const credentials = Buffer.from(`${env.CAFE24_META_SYNC_CLIENT_ID}:${env.CAFE24_META_SYNC_CLIENT_SECRET}`).toString("base64");
  const params = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: record.refreshToken
  });
  const response = await fetch(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/oauth/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: params.toString()
  });
  const body = await response.json();
  if (!response.ok || body.error || !body.access_token) {
    const message = body.error_description || body.error?.message || body.message || `Cafe24 Meta Sync refresh failed ${response.status}`;
    throw new Error(message);
  }
  const saved = await writeCafe24MetaSyncTokenRecord({
    ...record,
    status: "active",
    accessToken: body.access_token,
    refreshToken: body.refresh_token || record.refreshToken,
    expiresAt: body.expires_at || null,
    scopes: Array.isArray(body.scopes) ? body.scopes : record.scopes || cafe24MetaSyncScopes(),
    updatedAt: new Date().toISOString(),
    lastRefreshAt: new Date().toISOString(),
    lastError: null
  });
  return saved.accessToken;
}

async function cafe24MetaSyncProductRequest(path, { method = "GET", body } = {}) {
  const accessToken = await cafe24MetaSyncAccessToken();
  const response = await fetch(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "X-Cafe24-Api-Version": env.CAFE24_API_VERSION || "2026-03-01"
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let payload = null;
  try { payload = await response.json(); } catch {}
  if (!response.ok || payload?.error) {
    const error = new Error(payload?.error_description || payload?.error?.message || payload?.message || `Cafe24 Meta Sync API failed ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

async function resendCafe24ProductForMeta(productNo) {
  const normalized = Number(productNo);
  if (!Number.isInteger(normalized) || normalized <= 0) throw new Error("유효한 product_no가 필요합니다.");
  const current = await cafe24MetaSyncProductRequest(`/products/${normalized}?shop_no=1`);
  const product = current?.product;
  if (!product) throw new Error(`Cafe24 product ${normalized} 조회 결과가 없습니다.`);
  if (!["T", "F"].includes(product.display) || !["T", "F"].includes(product.selling)) {
    throw new Error(`Cafe24 product ${normalized}의 display/selling 상태를 확인할 수 없습니다.`);
  }
  const before = {
    productNo: normalized,
    productCode: product.product_code || null,
    productName: product.product_name || null,
    display: product.display,
    selling: product.selling
  };
  const updated = await cafe24MetaSyncProductRequest(`/products/${normalized}`, {
    method: "PUT",
    body: {
      shop_no: 1,
      request: {
        display: product.display,
        selling: product.selling
      }
    }
  });
  return {
    ok: true,
    action: "noop_product_update_for_meta_resync",
    changedBusinessFields: false,
    before,
    responseProductNo: updated?.product?.product_no || normalized
  };
}


async function runCafe24NewCollectionSinceProbe() {
  const since = String(env.CAFE24_META_SYNC_NEW_COLLECTION_SINCE || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) return;
  try {
    const productNos = [];
    const until = todayKey();
    for (let offset = 0; offset <= 5000; offset += 100) {
      const body = await cafe24MetaSyncProductRequest(
        `/products?shop_no=1&created_start_date=${encodeURIComponent(since)}&created_end_date=${encodeURIComponent(until)}&limit=100&offset=${offset}&sort=created_date&order=asc&fields=product_no,product_name,created_date`
      );
      const page = Array.isArray(body?.products) ? body.products : [];
      for (const product of page) {
        if (Number.isInteger(Number(product.product_no))) productNos.push(Number(product.product_no));
      }
      if (page.length < 100) break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 75));
    }
    console.log("[CAFE24_NEW_COLLECTION_SINCE]", JSON.stringify({
      ok: true,
      since,
      count: productNos.length,
      minProductNo: productNos.length ? Math.min(...productNos) : null,
      maxProductNo: productNos.length ? Math.max(...productNos) : null,
      productNos
    }));
  } catch (error) {
    console.error("[CAFE24_NEW_COLLECTION_SINCE]", JSON.stringify({
      ok: false,
      since,
      error: safeErrorMessage(error),
      status: error.status || null
    }));
  }
}

async function runCafe24MetaSyncStartupProbe() {
  return { ok: true, skipped: true, reason: "automatic_product_writes_disabled" };
}

// Retained for a future explicitly approved manual procedure; no route or scheduler calls this.
async function executeCafe24MetaSyncManualProbe() {
  const raw = String(env.CAFE24_META_SYNC_TEST_PRODUCT_NO || "").trim();
  if (!/^\d+$/.test(raw)) return;
  const productNo = Number(raw);
  const marker = join(cafe24MetaSyncTokenStoreDir, `cafe24-meta-sync-probe-${productNo}.json`);
  try {
    await readFile(marker, "utf8");
    console.log("[CAFE24_META_SYNC_PROBE]", JSON.stringify({ productNo, skipped: true, reason: "already_ran" }));
    return;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  try {
    const result = await resendCafe24ProductForMeta(productNo);
    await writeFile(marker, JSON.stringify({ ...result, ranAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
    console.log("[CAFE24_META_SYNC_PROBE]", JSON.stringify({ productNo, ok: true, action: result.action, changedBusinessFields: false }));
  } catch (error) {
    console.error("[CAFE24_META_SYNC_PROBE]", JSON.stringify({ productNo, ok: false, error: safeErrorMessage(error), status: error.status || null }));
  }
}

async function handleCafe24MetaSyncOAuthCallback(callbackUrl) {
  const state = callbackUrl.searchParams.get("state");
  if (!consumeCafe24MetaSyncOAuthState(state)) throw new Error("Cafe24 Meta Sync OAuth state가 유효하지 않거나 만료되었습니다.");
  const code = callbackUrl.searchParams.get("code");
  const sensitiveValues = [state, code, env.CAFE24_META_SYNC_CLIENT_SECRET];
  const error = sanitizeCafe24OAuthError(callbackUrl.searchParams.get("error"), sensitiveValues);
  const errorDescription = sanitizeCafe24OAuthError(callbackUrl.searchParams.get("error_description"), sensitiveValues);
  if (error) throw new Error(`Cafe24 Meta Sync OAuth error: ${error}${errorDescription ? ` (${errorDescription})` : ""}`);
  if (!code) throw new Error("Cafe24 Meta Sync OAuth callback에 code가 없습니다.");
  const required = ["CAFE24_MALL_ID", "CAFE24_META_SYNC_CLIENT_ID", "CAFE24_META_SYNC_CLIENT_SECRET"];
  const missing = required.filter((key) => !env[key]);
  if (missing.length) throw new Error(`Cafe24 Meta Sync OAuth token 교환에 필요한 값이 없습니다: ${missing.join(", ")}`);

  const tokenUrl = `https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/oauth/token`;
  const credentials = Buffer.from(`${env.CAFE24_META_SYNC_CLIENT_ID}:${env.CAFE24_META_SYNC_CLIENT_SECRET}`).toString("base64");
  const params = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: cafe24MetaSyncRedirectUri()
  });
  let response, body;
  try {
    response = await fetch(tokenUrl, {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: params.toString()
    });
    body = await response.json();
  } catch {
    throw new Error("Cafe24 OAuth token 교환 응답을 확인할 수 없습니다. 재인증을 다시 시작하세요.");
  }
  if (!response.ok || body.error) {
    const message = body.error_description || body.error?.message || body.message || `Cafe24 Meta Sync token exchange failed ${response.status}`;
    throw new Error(sanitizeCafe24OAuthError(message, [...sensitiveValues, body.access_token, body.refresh_token]));
  }
  if (!body.access_token || !body.refresh_token) throw new Error("Cafe24 Meta Sync OAuth 응답에 token이 없습니다.");
  return writeCafe24MetaSyncTokenRecord({
    status: "active",
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: body.expires_at || null,
    scopes: Array.isArray(body.scopes) ? body.scopes : cafe24MetaSyncScopes(),
    updatedAt: new Date().toISOString(),
    lastRefreshAt: null,
    lastError: null
  });
}

// ---------------------------------------------------------------------------
// Meta OAuth reconnect (persistent token store). Mirrors the Cafe24 OAuth
// pattern above (state -> authorize redirect -> callback -> validate -> save),
// with two differences Meta actually needs: Cafe24 rotates via refresh_token,
// Meta doesn't expose one for this flow, so there is no refresh() here — only
// a fresh OAuth run replaces the stored token. Like Cafe24,
// state here is a short-lived, single-use Map entry
// so a stale or replayed callback can't be accepted.
// ---------------------------------------------------------------------------

const META_OAUTH_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "ads_read",
  "business_management",
  "instagram_basic",
  "instagram_manage_insights",
  // Publishing and product tags (Meta docs 2026-11-29): instagram_content_publish depends on
  // instagram_basic, pages_read_engagement, pages_show_list; catalog_management on business_management.
  "instagram_content_publish",
  "instagram_shopping_tag_products",
  "catalog_management"
];

const metaOAuthStates = new Map();

function createMetaOAuthState() {
  const now = Date.now();
  for (const [key, expiresAt] of metaOAuthStates) {
    if (expiresAt <= now) metaOAuthStates.delete(key);
  }
  const state = randomUUID();
  metaOAuthStates.set(state, now + 10 * 60 * 1000);
  return state;
}

// Single-use: always deletes the state, whether or not it was valid, so a
// callback can never be replayed with the same state twice.
function consumeMetaOAuthState(state) {
  const expiresAt = metaOAuthStates.get(state);
  metaOAuthStates.delete(state);
  if (!expiresAt) return false;
  return expiresAt > Date.now();
}

function metaRedirectUri() {
  return env.META_REDIRECT_URI || `http://${host}:${port}/api/meta/oauth/callback`;
}

function buildMetaAuthorizeUrl() {
  if (!env.META_APP_ID) {
    throw new Error("Meta OAuth 시작에 필요한 값이 없습니다: META_APP_ID");
  }
  const state = createMetaOAuthState();
  const url = new URL(`https://www.facebook.com/${graphVersion}/dialog/oauth`);
  url.searchParams.set("client_id", env.META_APP_ID);
  url.searchParams.set("redirect_uri", metaRedirectUri());
  url.searchParams.set("state", state);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", META_OAUTH_SCOPES.join(","));
  return url.toString();
}

// GET /me, 그리고 이미 설정된 INSTAGRAM_BUSINESS_ACCOUNT_ID/META_AD_ACCOUNT_ID를 새
// 토큰으로 조회해본다. 셋 다 성공해야만 호출자가 저장을 진행한다 — 하나라도 실패하면
// 기존 저장 토큰/env fallback을 그대로 둔다(요구사항: "새 token 저장 금지").
async function validateMetaAccessToken(accessToken) {
  try {
    const meUrl = new URL(`https://graph.facebook.com/${graphVersion}/me`);
    meUrl.searchParams.set("fields", "id,name");
    meUrl.searchParams.set("access_token", accessToken);
    const meResponse = await fetch(meUrl);
    const meBody = await meResponse.json();
    if (!meResponse.ok || meBody.error || !meBody.id) {
      return { ok: false, reason: `GET /me 실패: ${meBody.error?.message || meResponse.status}` };
    }

    if (!env.INSTAGRAM_BUSINESS_ACCOUNT_ID) {
      return { ok: false, reason: "INSTAGRAM_BUSINESS_ACCOUNT_ID가 설정되어 있지 않습니다." };
    }
    const igUrl = new URL(`https://graph.facebook.com/${graphVersion}/${env.INSTAGRAM_BUSINESS_ACCOUNT_ID}`);
    igUrl.searchParams.set("fields", "id,username");
    igUrl.searchParams.set("access_token", accessToken);
    const igResponse = await fetch(igUrl);
    const igBody = await igResponse.json();
    if (!igResponse.ok || igBody.error || !igBody.id) {
      return { ok: false, reason: `Instagram 계정 검증 실패: ${igBody.error?.message || igResponse.status}` };
    }

    const adAccountId = cleanAdAccountId();
    if (!adAccountId) {
      return { ok: false, reason: "META_AD_ACCOUNT_ID가 설정되어 있지 않습니다." };
    }
    const adUrl = new URL(`https://graph.facebook.com/${graphVersion}/${adAccountId}`);
    adUrl.searchParams.set("fields", "id,name,account_status");
    adUrl.searchParams.set("access_token", accessToken);
    const adResponse = await fetch(adUrl);
    const adBody = await adResponse.json();
    if (!adResponse.ok || adBody.error || !adBody.id) {
      return { ok: false, reason: `광고 계정 검증 실패: ${adBody.error?.message || adResponse.status}` };
    }

    return { ok: true, metaUserId: meBody.id, instagramBusinessAccountId: igBody.id, adAccountId: adBody.id };
  } catch (networkError) {
    return { ok: false, reason: `검증 요청 실패: ${safeErrorMessage(networkError)}` };
  }
}

async function handleMetaOAuthCallback(callbackUrl) {
  const code = callbackUrl.searchParams.get("code");
  const state = callbackUrl.searchParams.get("state");
  const error = callbackUrl.searchParams.get("error");
  if (error) throw new Error(`Meta OAuth error: ${error}`);
  if (!code) throw new Error("Meta OAuth callback에 code가 없습니다.");
  if (!consumeMetaOAuthState(state)) {
    throw new Error("Meta OAuth state가 유효하지 않거나 만료되었습니다. 재인증을 다시 시작하세요.");
  }
  const required = ["META_APP_ID", "META_APP_SECRET"];
  const missing = required.filter((key) => !env[key]);
  if (missing.length) {
    throw new Error(`Meta OAuth token 교환에 필요한 값이 없습니다: ${missing.join(", ")}`);
  }

  const tokenUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
  tokenUrl.searchParams.set("client_id", env.META_APP_ID);
  tokenUrl.searchParams.set("client_secret", env.META_APP_SECRET);
  tokenUrl.searchParams.set("redirect_uri", metaRedirectUri());
  tokenUrl.searchParams.set("code", code);
  const tokenResponse = await fetch(tokenUrl);
  const tokenBody = await tokenResponse.json();
  if (!tokenResponse.ok || tokenBody.error) {
    throw new Error(tokenBody.error?.message || `Meta OAuth token exchange failed ${tokenResponse.status}`);
  }
  if (!tokenBody.access_token) {
    throw new Error("Meta OAuth 응답에 access_token이 없습니다.");
  }

  // 공식 long-lived token 교환(가능하면 60일짜리로 승격). 실패해도 short-lived
  // 토큰으로 아래 검증을 계속 진행한다 — long-lived 교환은 "가능하면"이지 필수가 아니다.
  let finalAccessToken = tokenBody.access_token;
  let expiresAt = tokenBody.expires_in ? new Date(Date.now() + tokenBody.expires_in * 1000).toISOString() : null;
  try {
    const longLivedUrl = new URL(`https://graph.facebook.com/${graphVersion}/oauth/access_token`);
    longLivedUrl.searchParams.set("grant_type", "fb_exchange_token");
    longLivedUrl.searchParams.set("client_id", env.META_APP_ID);
    longLivedUrl.searchParams.set("client_secret", env.META_APP_SECRET);
    longLivedUrl.searchParams.set("fb_exchange_token", tokenBody.access_token);
    const longLivedResponse = await fetch(longLivedUrl);
    const longLivedBody = await longLivedResponse.json();
    if (longLivedResponse.ok && longLivedBody.access_token) {
      finalAccessToken = longLivedBody.access_token;
      expiresAt = longLivedBody.expires_in ? new Date(Date.now() + longLivedBody.expires_in * 1000).toISOString() : expiresAt;
    }
  } catch {
    // 네트워크 오류 등으로 long-lived 교환이 실패해도 short-lived 토큰 검증/저장은 계속한다.
  }

  const validation = await validateMetaAccessToken(finalAccessToken);
  if (!validation.ok) {
    // 검증 실패: 기존 저장 토큰과 env fallback을 그대로 둔다 — 아무것도 쓰지 않는다.
    throw new Error(`Meta 토큰 검증에 실패했습니다: ${validation.reason}`);
  }

  const now = new Date().toISOString();
  const saved = await writeMetaTokenRecord({
    schema: 1,
    status: "active",
    accessToken: finalAccessToken,
    obtainedAt: now,
    expiresAt,
    metaUserId: validation.metaUserId,
    instagramBusinessAccountId: validation.instagramBusinessAccountId,
    adAccountId: validation.adAccountId,
    validatedAt: now,
    lastError: null
  });

  return { ok: true, token: safeMetaTokenRecord(saved) };
}

// META_GRAPH_PROXY=on (local 8787): Graph reads go through Production /api/meta/graph-read with the
// internal Basic credential, so Production's stored OAuth token is the only Meta token in use and is
// never copied. Writes (tags, uploads) get no token locally and fail; they run on Production only.
function metaGraphProxyMode() {
  return env.META_GRAPH_PROXY === "on" && Boolean(env.CAFE24_PROXY_BASE_URL);
}

// graph-read accepts only the reads this app makes, on SAMPLAS assets: exact path, query keys and fields
// (2026-11-29 review P0/P1). Media ids must be owned by the IG account; ids lookups must belong to the ad account.
const META_MEDIA_FIELDS = "id,caption,media_type,media_product_type,media_url,thumbnail_url,timestamp,permalink,like_count,comments_count,children{id,media_type,media_url,thumbnail_url}";
const META_INSIGHT_RESPONSE = "name,period,values,title,description,total_value";
const META_AD_INSIGHT_FIELDS = "campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,reach,impressions,clicks,frequency,actions,action_values,video_avg_time_watched_actions,video_p100_watched_actions,video_thruplay_watched_actions";
function metaGraphReadRules() {
  const ig = String(env.INSTAGRAM_BUSINESS_ACCOUNT_ID || ""), ad = cleanAdAccountId(), catalog = String(env.META_CATALOG_ID || SAMPLAS_META.catalogId);
  const page = ["limit", "after"];
  return [
    { path: "me/permissions", response: "permission,status" },
    // Only the configured SAMPLAS Page is returned (projectGraphResponse); other Pages of the token never leave.
    { path: "me/accounts", fields: "id,name,tasks,instagram_business_account", params: page, onlyConfiguredPage: true },
    { path: "app", fields: "id" },
    ...(ig ? [
      { path: ig, fields: "id,username,name,followers_count,media_count,shopping_product_tag_eligibility" },
      { path: `${ig}/media`, fields: META_MEDIA_FIELDS, params: page },
      { path: `${ig}/stories`, fields: META_MEDIA_FIELDS, params: page },
      { path: `${ig}/tags`, fields: "id,username,permalink,timestamp,media_type", params: page },
      { path: `${ig}/insights`, params: ["metric", "metric_type", "period", "since", "until", "breakdown", "timeframe"], response: META_INSIGHT_RESPONSE },
      { path: `${ig}/available_catalogs`, fields: "catalog_id", catalogAvailability: true },
      { path: `${ig}/content_publishing_limit`, fields: "quota_usage,config", params: ["since"] },
      { media: true, params: ["metric", "metric_type", "period", "breakdown"], response: META_INSIGHT_RESPONSE }
    ] : []),
    ...(ad ? [
      // Graph adds date_start/date_stop to every insights row and the breakdown column (product_id).
      { path: `${ad}/insights`, fields: META_AD_INSIGHT_FIELDS, params: [...page, "level", "time_range", "time_increment", "filtering", "breakdowns", "action_attribution_windows"], extra: "date_start,date_stop,product_id" },
      { path: `${ad}/campaigns`, fields: "id,name,objective,effective_status,status,bid_strategy", params: page },
      { path: `${ad}/ads`, fields: `id,name,effective_status,created_time,campaign{id,name},adset{id,name,end_time},creative{${LANDING_CREATIVE_FIELDS},product_set_id,call_to_action}`, params: page },
      { path: "", adObjects: true, fields: `id,name,objective,effective_status,created_time,promoted_object,campaign{id,name},adset{id,name,end_time},creative{${LANDING_CREATIVE_FIELDS},product_set_id,call_to_action}`, params: ["ids"] }
    ] : []),
    // META CATALOG INTEGRITY reads product_count and url (read-only; same catalog).
    { path: catalog, fields: "id,business,product_count" },
    { path: `${catalog}/products`, fields: "id,retailer_id,retailer_product_group_id,name,availability,url", params: [...page, "filter"] },
    // NEW COLLECTION diagnosis (2026-12-07): that one product set's filter only, read-only.
    { path: "648461198260362", fields: "filter" },
    // NEW COLLECTION preview and verification: that set's members (option IDs and their product), read-only.
    { path: "648461198260362/products", fields: "id,retailer_product_group_id,availability,url", params: page }
  ];
}

// "a,b{c,d}" -> {"a","b","b.c","b.d"}; null when malformed. Modifiers like .limit(5) never match an allowed name.
function graphFieldPaths(fields) {
  const out = new Set(), stack = [];
  let token = "";
  const add = () => { if (token) out.add([...stack, token].join(".")); };
  for (const ch of String(fields)) {
    if (ch === ",") { add(); token = ""; }
    else if (ch === "{") { if (!token) return null; add(); stack.push(token); token = ""; }
    else if (ch === "}") { add(); token = ""; if (!stack.pop()) return null; }
    else token += ch;
  }
  add();
  return stack.length ? null : out;
}

// Ownership answers are valid for one token generation and OWNERSHIP_TTL_MS: a new token (re-auth) or an asset
// moved to another account is looked up again. Failed lookups are not cached.
// ponytail: in-memory cache per process, capped by clearing; a shared store if several instances ever serve it.
const META_OWNERSHIP_TTL_MS = 10 * 60 * 1000;
const metaOwnedCache = new Map();
async function metaGraphOwned(kind, ids, get = graphGet, now = Date.now()) {
  if (metaOwnedCache.size > 5000) metaOwnedCache.clear();
  const generation = metaTokenGenerationOf(await resolveMetaAccessToken());
  const key = (id) => `${generation}:${kind}:${id}`;
  const fresh = (id) => { const hit = metaOwnedCache.get(key(id)); return hit && now - hit.at < META_OWNERSHIP_TTL_MS ? hit : null; };
  const unknown = ids.filter((id) => !fresh(id));
  try {
    if (kind === "media") {
      for (const id of unknown) metaOwnedCache.set(key(id), { at: now, owned: String((await get(id, { fields: "owner" }))?.owner?.id || "") === String(env.INSTAGRAM_BUSINESS_ACCOUNT_ID) });
    } else if (unknown.length) {
      const rows = await get("", { ids: unknown.join(","), fields: "account_id" });
      for (const id of unknown) metaOwnedCache.set(key(id), { at: now, owned: String(rows?.[id]?.account_id || "") === cleanAdAccountId().replace(/^act_/, "") });
    }
  } catch {
    return false; // not cached: a failed lookup is not proof of anything
  }
  return ids.every((id) => fresh(id)?.owned === true);
}

// { rule } when allowed, otherwise { refusal }.
async function metaGraphReadMatch(path, params, get = graphGet) {
  for (const rule of metaGraphReadRules()) {
    const mediaId = rule.media ? (/^(\d+)\/insights$/.exec(path) || [])[1] : null;
    if (rule.media ? !mediaId : rule.path !== path) continue;
    const allowedKeys = new Set([...(rule.params || []), ...(rule.fields ? ["fields"] : [])]);
    if (Object.keys(params).some((key) => !allowedKeys.has(key))) return { refusal: "query not allowed" };
    if (rule.fields) {
      const want = graphFieldPaths(params.fields || ""), allowed = graphFieldPaths(rule.fields);
      if (!params.fields || !want || [...want].some((field) => !allowed.has(field))) return { refusal: "fields not allowed" };
    }
    if (rule.onlyConfiguredPage && !env.FACEBOOK_PAGE_ID) return { refusal: "FACEBOOK_PAGE_ID not configured" };
    if (mediaId && !(await metaGraphOwned("media", [mediaId], get))) return { refusal: "asset not owned" };
    if (rule.adObjects) {
      const ids = String(params.ids || "").split(",");
      if (!ids.length || ids.length > 100 || ids.some((id) => !/^\d+$/.test(id))) return { refusal: "ids not allowed" };
      if (!(await metaGraphOwned("ad", ids, get))) return { refusal: "asset not owned" };
    }
    return { rule };
  }
  return { refusal: "path not allowed" };
}
async function metaGraphReadRefusal(path, params, get = graphGet) {
  return (await metaGraphReadMatch(path, params, get)).refusal || null;
}

function configuredMetaCatalogId() {
  const id = String(env.META_CATALOG_ID || "").trim();
  return /^\d+$/.test(id) ? id : null;
}

function graphCatalogAvailability(body, catalogId) {
  if (!catalogId || !Array.isArray(body?.data)) return null;
  if (body.data.some((row) => String(row?.catalog_id ?? "") === catalogId)) return true;
  return body.paging?.next ? null : false;
}

// The response holds only what the rule allows: the requested (already allowed) field paths, or the rule's
// fixed shape for edges without fields, plus id, Graph's per-row extras and paging cursors/next/previous.
// Nested edges ({data:[...]}) are read through. me/accounts keeps only the configured Page. Credential-named
// keys are dropped afterwards as well (sanitizeGraphResponse).
function projectGraphResponse(rule, params, body) {
  if (rule.catalogAvailability) return { availableToInstagram: graphCatalogAvailability(body, configuredMetaCatalogId()) };
  const allowed = graphFieldPaths(rule.fields ? params.fields : rule.response || "") || new Set();
  for (const extra of ["id", ...String(rule.extra || "").split(",").filter(Boolean)]) allowed.add(extra);
  const isLeaf = (path) => ![...allowed].some((field) => field.startsWith(`${path}.`));
  const pick = (value, prefix) => {
    if (Array.isArray(value)) return value.map((item) => pick(item, prefix));
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (prefix && key === "data" && Array.isArray(child)) { out.data = pick(child, prefix); continue; }
      const path = prefix ? `${prefix}.${key}` : key;
      if (key === "id" || allowed.has(path)) out[key] = isLeaf(path) ? child : pick(child, path); // ids at every level
    }
    return out;
  };
  const paging = (p) => ({ ...(p.cursors ? { cursors: { before: p.cursors.before, after: p.cursors.after } } : {}), ...(p.next ? { next: p.next } : {}), ...(p.previous ? { previous: p.previous } : {}) });
  let out;
  if (rule.adObjects) out = Object.fromEntries(Object.entries(body || {}).map(([id, node]) => [id, pick(node, "")]));
  else if (Array.isArray(body?.data)) out = { data: body.data.map((row) => pick(row, "")), ...(body.paging ? { paging: paging(body.paging) } : {}) };
  else out = pick(body, "");
  if (rule.onlyConfiguredPage) out.data = (out.data || []).filter((pageRow) => String(pageRow.id) === String(env.FACEBOOK_PAGE_ID));
  return sanitizeGraphResponse(out);
}

// Paging URLs (direct and proxied) must be https://graph.facebook.com/v<version>/<path>; they are replayed as
// path + params through graphGet, so the proxy rules and the token handling apply to every page.
function parseGraphPagingUrl(fullUrl) {
  let next;
  try { next = new URL(fullUrl); } catch { throw new Error("Unexpected Graph paging URL"); }
  const match = /^\/v\d+(?:\.\d+)?\/(.*)$/.exec(next.pathname);
  if (next.protocol !== "https:" || next.hostname !== "graph.facebook.com" || next.port || next.username || !match) throw new Error("Unexpected Graph paging URL");
  const params = Object.fromEntries([...next.searchParams].filter(([key]) => key !== "access_token" && key !== "pretty" && !key.startsWith("__")));
  return { path: decodeURIComponent(match[1]), params };
}

// Drops credential-named keys at any depth (e.g. a Page access_token) and tokens inside paging URLs.
function sanitizeGraphResponse(value) {
  if (Array.isArray(value)) return value.map(sanitizeGraphResponse);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !/token|secret|password/i.test(key)).map(([key, v]) => [key, sanitizeGraphResponse(v)]));
  }
  return typeof value === "string" ? value.replace(/([?&])access_token=[^&#\s]*&?/g, "$1") : value;
}

// Token health (2026-11-29 reviews): unverified until a Graph call answers; ok once Graph answers (a permission
// or parameter error still proves the token works); reauth_required on 190 until a call succeeds; unavailable when
// the transport, JSON or proxy fails. Every result belongs to the token generation that made the request, so a
// new token starts unverified instead of inheriting the old token's state.
let metaTokenHealth = null;
function metaTokenSourceInUse() {
  return metaGraphProxyMode() ? "render_proxy" : metaStoredAccessTokenCache ? "persistent_store" : "env_fallback";
}
function metaTokenGenerationOf(token) {
  if (metaGraphProxyMode()) return "render_proxy";
  return token ? createHash("sha256").update(String(token)).digest("hex").slice(0, 16) : "none";
}
function noteMetaTokenResult(error, token) {
  const source = metaTokenSourceInUse(), generation = metaTokenGenerationOf(token), at = new Date().toISOString();
  const previous = metaTokenHealth?.generation === generation ? metaTokenHealth : null;
  if (!error || (error.code && Number(error.code) !== 190)) {
    metaTokenHealth = { source, generation, state: "ok", at, lastOkAt: at };
  } else if (Number(error.code) === 190) {
    metaTokenHealth = { source, generation, state: "reauth_required", at, lastOkAt: previous?.lastOkAt ?? null, code: 190, subcode: error.body?.error?.error_subcode ?? error.subcode ?? null };
  } else if (previous?.state !== "reauth_required") {
    metaTokenHealth = { source, generation, state: "unavailable", at, lastOkAt: previous?.lastOkAt ?? null, status: error.status ?? null };
  }
}
function metaTokenHealthFor(source, generation) {
  const { generation: _generation, ...health } = metaTokenHealth?.generation === generation ? metaTokenHealth : { source, state: "unverified", at: null, lastOkAt: null };
  return health;
}

async function graphGetViaProxy(path, params = {}) {
  const url = new URL(`${env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "")}/api/meta/graph-read`);
  url.searchParams.set("path", path.replace(/^\//, ""));
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, value);
  }
  let response, body;
  try {
    response = await fetch(url, { headers: cafe24ProxyHeaders() });
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (!response?.ok || !body || typeof body !== "object" || Array.isArray(body) || body.error) {
    const graphError = body?.error && typeof body.error === "object" ? body.error : null;
    const error = new Error(graphError?.message || (typeof body?.error === "string" ? body.error : `Graph proxy error ${response?.status ?? "network"}`));
    error.status = response?.status ?? 0;
    error.body = { error: graphError || { message: error.message } };
    error.code = graphError?.code ?? undefined;
    error.type = graphError?.type ?? undefined;
    noteMetaTokenResult(error);
    throw error;
  }
  noteMetaTokenResult(null);
  return body;
}

async function readMetaTokenRecord() {
  try {
    const text = await readFile(metaTokenStoreFile, "utf8");
    const record = JSON.parse(text);
    if (record?.accessToken) metaStoredAccessTokenCache = record.accessToken;
    return record;
  } catch (error) {
    // No file, or a file that exists but isn't valid JSON (corruption/manual edit),
    // both mean "no usable stored record" — either way resolveMetaAccessToken() must
    // still fall back to env.META_ACCESS_TOKEN instead of breaking Instagram/Meta Ads
    // and /api/status (Render's healthCheckPath). Any other I/O error (permissions,
    // disk failure, etc.) still throws — only these two specific, known-safe cases fall back.
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function writeMetaTokenRecord(record) {
  await mkdir(metaTokenStoreDir, { recursive: true });
  const payload = {
    schema: 1,
    status: record.status || "active",
    accessToken: record.accessToken || "",
    obtainedAt: record.obtainedAt || new Date().toISOString(),
    expiresAt: record.expiresAt || null,
    metaUserId: record.metaUserId || null,
    instagramBusinessAccountId: record.instagramBusinessAccountId || null,
    adAccountId: record.adAccountId || null,
    validatedAt: record.validatedAt || null,
    updatedAt: new Date().toISOString(),
    lastError: record.lastError || null
  };
  const tempFile = join(metaTokenStoreDir, `.meta-token-store.${process.pid}.${randomUUID()}.tmp`);
  await writeFile(tempFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
  await rename(tempFile, metaTokenStoreFile);
  metaStoredAccessTokenCache = payload.accessToken || "";
  return payload;
}

// Instagram/Meta Ads가 공유하는 단 하나의 resolver: persistent store에 토큰이 있으면
// 그것을 쓰고, 없으면 기존 env.META_ACCESS_TOKEN fallback을 쓴다(즉시 제거하지 않음).
// graphGet() 하나만 이 resolver를 거치면 Instagram/Meta Ads 전체가 자동으로 같은
// 유효 토큰을 쓰게 된다 — 둘 다 graphGet()/graphGetAllPages()를 통해서만 Graph API를 부른다.
async function resolveMetaAccessToken() {
  if (metaGraphProxyMode()) return "";
  const record = await readMetaTokenRecord();
  if (record?.accessToken) return record.accessToken;
  return metaAccessTokenEnvFallback;
}

function metaTokenStoreKind() {
  const configuredDir = env.META_TOKEN_STORE_DIR || "";
  if (configuredDir.startsWith("/var/data")) return "render_persistent_disk";
  if (configuredDir) return "configured_file_store";
  if (env.CAFE24_TOKEN_STORE_DIR) return "shared_cafe24_secrets_dir";
  return "work_dir_file_store";
}

function metaTokenNeedsReconnect(record, skewMs = 24 * 60 * 60 * 1000) {
  if (!record?.accessToken) return true;
  if (record.status === "reauth_required") return true;
  if (!record.expiresAt) return false;
  const expiresAt = new Date(record.expiresAt).getTime();
  if (!Number.isFinite(expiresAt)) return false;
  return expiresAt - Date.now() <= skewMs;
}

function safeMetaTokenRecord(record) {
  const status = record?.status || (record ? "active" : "missing");
  return {
    source: metaTokenStoreKind(),
    configured: Boolean(env.META_TOKEN_STORE_DIR),
    status,
    hasAccessToken: Boolean(record?.accessToken),
    accessTokenLength: record?.accessToken ? String(record.accessToken).length : 0,
    obtainedAt: record?.obtainedAt || null,
    expiresAt: record?.expiresAt || null,
    metaUserId: record?.metaUserId || null,
    instagramBusinessAccountId: record?.instagramBusinessAccountId || null,
    adAccountId: record?.adAccountId || null,
    validatedAt: record?.validatedAt || null,
    updatedAt: record?.updatedAt || null,
    needsReconnect: metaTokenNeedsReconnect(record),
    reauthRequired: status === "reauth_required",
    lastError: record?.lastError || null,
    envFallbackConfigured: Boolean(metaAccessTokenEnvFallback)
  };
}

async function metaTokenDiagnostics() {
  return safeMetaTokenRecord(await readMetaTokenRecord());
}

// Master Data 화면과 /api/status가 함께 쓰는 3단계 상태: 기존 API 계약(integrationStatus의
// instagram.ok/metaAds.ok)은 건드리지 않고, 이 필드는 새로 추가만 한다.
async function metaConnectionStatus() {
  const base = metaGraphProxyMode()
    ? { status: "connected", source: "render_proxy", hasStoredConnection: false, metaUserId: null, instagramBusinessAccountId: null, adAccountId: null, expiresAt: null, validatedAt: null }
    : await metaConnectionStatusFromToken();
  if (base.source === "none") return base;
  const health = metaTokenHealthFor(base.source, metaTokenGenerationOf(await resolveMetaAccessToken()));
  // A 190 for the token in use beats "connected" (the UI offers reconnect on reconnect_required). No Graph answer
  // for this token yet is "unverified"; a failing transport is "unavailable"; neither says anything about the token.
  const status = health.state === "reauth_required" ? "reconnect_required"
    : base.status === "connected" && health.state === "unverified" ? "unverified"
    : base.status === "connected" && health.state === "unavailable" ? "unavailable" : base.status;
  return { ...base, status, health };
}

async function metaConnectionStatusFromToken() {
  const record = await readMetaTokenRecord();
  if (record?.accessToken) {
    return {
      status: metaTokenNeedsReconnect(record) ? "reconnect_required" : "connected",
      source: "persistent_store",
      hasStoredConnection: true,
      metaUserId: record.metaUserId || null,
      instagramBusinessAccountId: record.instagramBusinessAccountId || null,
      adAccountId: record.adAccountId || null,
      expiresAt: record.expiresAt || null,
      validatedAt: record.validatedAt || null
    };
  }
  if (metaAccessTokenEnvFallback) {
    return { status: "connected", source: "env_fallback", hasStoredConnection: false, metaUserId: null, instagramBusinessAccountId: null, adAccountId: null, expiresAt: null, validatedAt: null };
  }
  return { status: "not_configured", source: "none", hasStoredConnection: false, metaUserId: null, instagramBusinessAccountId: null, adAccountId: null, expiresAt: null, validatedAt: null };
}

async function updateEnvFile(values) {
  const envPath = join(root, ".env");
  const current = existsSync(envPath) ? await readFile(envPath, "utf8") : "";
  const lines = current.split(/\r?\n/);
  const seen = new Set();
  const next = lines.map((line) => {
    const index = line.indexOf("=");
    if (index === -1 || line.trim().startsWith("#")) return line;
    const key = line.slice(0, index);
    if (!Object.prototype.hasOwnProperty.call(values, key)) return line;
    seen.add(key);
    return `${key}=${values[key]}`;
  });
  for (const [key, value] of Object.entries(values)) {
    if (!seen.has(key)) next.push(`${key}=${value}`);
  }
  await writeFile(envPath, next.join("\n"));
}

function isCafe24InvalidToken(error) {
  const message = String(error.message || "").toLowerCase();
  const code = String(error.body?.error || error.body?.error_code || "").toLowerCase();
  return message.includes("invalid_token") || message.includes("access_token") || code.includes("invalid_token");
}

function cleanAdAccountId() {
  const id = env.META_AD_ACCOUNT_ID || "";
  return id && id !== "act_" ? id : "";
}

function missingEnv(keys) {
  return keys.filter((key) => {
    if (key === "META_AD_ACCOUNT_ID") return !cleanAdAccountId();
    if (key === "META_ACCESS_TOKEN") return !env.META_ACCESS_TOKEN && !metaStoredAccessTokenCache;
    return !env[key];
  });
}

function integrationStatus() {
  const instagramRequired = ["META_ACCESS_TOKEN", "FACEBOOK_PAGE_ID", "INSTAGRAM_BUSINESS_ACCOUNT_ID"];
  const metaAdsRequired = ["META_ACCESS_TOKEN", "META_AD_ACCOUNT_ID"];
  const cafe24Required = ["CAFE24_MALL_ID", "CAFE24_CLIENT_ID", "CAFE24_CLIENT_SECRET", "CAFE24_TOKEN_STORE_DIR"];
  const cafe24ProxyRequired = ["CAFE24_PROXY_BASE_URL", "CAFE24_PROXY_ORDERS_PATH"];
  const cafe24DirectMissing = missingEnv(cafe24Required);
  const cafe24ProxyMissing = missingEnv(cafe24ProxyRequired);
  const cafe24Mode = cafe24ProxyMissing.length === 0 ? "proxy" : cafe24DirectMissing.length === 0 ? "local_oauth" : "not_configured";

  return {
    instagram: {
      ok: missingEnv(instagramRequired).length === 0,
      required: instagramRequired,
      missing: missingEnv(instagramRequired)
    },
    metaAds: {
      ok: missingEnv(metaAdsRequired).length === 0,
      required: metaAdsRequired,
      missing: missingEnv(metaAdsRequired)
    },
    cafe24: {
      ok: cafe24Mode !== "not_configured",
      mode: cafe24Mode,
      required: cafe24Mode === "proxy" ? cafe24ProxyRequired : cafe24Required,
      missing: cafe24Mode === "proxy" ? [] : cafe24DirectMissing
    }
  };
}

function actionValue(items = [], type) {
  const candidates = Array.isArray(type) ? type : [type];
  const expanded = candidates.flatMap((name) => [name, `offsite_conversion.fb_pixel_${name}`]);
  const found = (items || []).find((item) => expanded.includes(item.action_type));
  return Number(found?.value || 0);
}

function dashboardHtml() {
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SAMPLAS Dashboard</title>
  <style>
    :root { color-scheme: dark; --bg:#111; --panel:#1b1b1b; --line:#333; --text:#f4f2ee; --muted:#aaa39b; --green:#5bd39b; --yellow:#ffc84a; --red:#ff6363; }
    * { box-sizing: border-box; }
    body { margin:0; background:#111; color:var(--text); font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif; }
    .app { min-height:100vh; display:grid; grid-template-columns:320px 1fr; }
    aside { border-right:1px solid var(--line); padding:26px 22px; background:#151515; }
    main { padding:30px; }
    h1,h2,h3,p { margin:0; }
    .eyebrow { color:var(--muted); font-size:12px; font-weight:900; letter-spacing:.14em; text-transform:uppercase; }
    h1 { margin-top:8px; font-size:28px; line-height:1.05; }
    .sync { margin-top:28px; display:grid; gap:15px; }
    .sync-row { display:grid; grid-template-columns:14px 1fr auto; gap:12px; align-items:center; }
    .dot { width:14px; height:14px; border-radius:50%; background:var(--yellow); }
    .sync-row.good .dot { background:var(--green); }
    .sync-row.bad .dot { background:var(--red); }
    .sync-row strong { display:block; font-size:22px; }
    .sync-row small { display:block; color:var(--muted); margin-top:4px; font-size:14px; line-height:1.35; }
    .pill { border:1px solid var(--line); border-radius:999px; padding:8px 12px; color:var(--muted); font-weight:900; }
    .sync-row.good .pill { color:var(--green); border-color:rgba(91,211,155,.55); }
    .sync-row.bad .pill { color:var(--red); border-color:rgba(255,99,99,.55); }
    .top { display:flex; justify-content:space-between; align-items:flex-start; gap:18px; margin-bottom:24px; }
    .top h2 { margin-top:8px; font-size:34px; letter-spacing:-.02em; }
    select,button { border:1px solid var(--line); border-radius:12px; background:#181818; color:var(--text); font:inherit; font-weight:800; padding:12px 14px; }
    button { cursor:pointer; }
    .grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:14px; }
    .card { border:1px solid var(--line); border-radius:8px; background:var(--panel); padding:18px; min-height:116px; }
    .card span { color:var(--muted); font-size:13px; font-weight:800; }
    .card strong { display:block; margin-top:12px; font-size:30px; letter-spacing:-.02em; }
    .card p { margin-top:8px; color:var(--muted); font-size:13px; line-height:1.45; }
    .panel { margin-top:14px; border:1px solid var(--line); border-radius:8px; background:var(--panel); padding:18px; }
    table { width:100%; border-collapse:collapse; margin-top:12px; }
    th,td { border-bottom:1px solid var(--line); padding:12px 8px; text-align:left; vertical-align:top; }
    th { color:var(--muted); font-size:12px; text-transform:uppercase; letter-spacing:.08em; }
    .notice { margin-top:14px; color:var(--muted); line-height:1.55; }
    @media (max-width:900px) { .app { grid-template-columns:1fr; } aside { border-right:0; border-bottom:1px solid var(--line); } .grid { grid-template-columns:1fr 1fr; } }
    @media (max-width:560px) { .grid { grid-template-columns:1fr; } .top { display:grid; } }
  </style>
</head>
<body>
  <div class="app">
    <aside>
      <p class="eyebrow">SAMPLAS</p>
      <h1>Instagram Marketing OS</h1>
      <div class="sync">
        <div id="instagramStatus" class="sync-row"><span class="dot"></span><div><strong>Instagram</strong><small>확인 중</small></div><em class="pill">...</em></div>
        <div id="metaStatus" class="sync-row"><span class="dot"></span><div><strong>Meta Ads</strong><small>확인 중</small></div><em class="pill">...</em></div>
        <div id="cafeStatus" class="sync-row"><span class="dot"></span><div><strong>Cafe24</strong><small>확인 중</small></div><em class="pill">...</em></div>
      </div>
    </aside>
    <main>
      <section class="top">
        <div>
          <p class="eyebrow">Monthly intelligence for @samplaskr</p>
          <h2>Instagram Dashboard</h2>
          <p class="notice">과거 월은 CSV 고정 데이터, 현재 월은 API/캐시 기준으로 표시합니다.</p>
        </div>
        <div>
          <select id="month"></select>
          <button id="reload" type="button">새로고침</button>
        </div>
      </section>
      <section id="kpis" class="grid"></section>
      <section class="panel">
        <p class="eyebrow">Meta Ads</p>
        <h3>광고 요약</h3>
        <div id="metaPanel" class="notice">확인 중</div>
      </section>
      <section class="panel">
        <p class="eyebrow">Monthly Posts</p>
        <h3>게시물 데이터</h3>
        <div id="posts"></div>
      </section>
    </main>
  </div>
  <script>
    const months = ["2026-07","2026-06","2026-05","2026-04","2026-03","2026-02","2026-01"];
    const monthSelect = document.querySelector("#month");
    monthSelect.innerHTML = months.map((month) => '<option value="' + month + '">' + month + '</option>').join("");
    document.querySelector("#reload").addEventListener("click", () => load({ forceRefresh: true }));
    monthSelect.addEventListener("change", () => load());
    const num = (value) => Number(value || 0).toLocaleString("ko-KR");
    const krw = (value) => Math.round(Number(value || 0) / 10000).toLocaleString("ko-KR") + "만원";
    const pct = (value) => Number.isFinite(Number(value)) ? Number(value).toFixed(1) + "%" : "-";

    function setStatus(id, ok, label, detail, badge) {
      const row = document.querySelector(id);
      row.classList.toggle("good", ok);
      row.classList.toggle("bad", ok === false);
      row.querySelector("small").textContent = detail;
      row.querySelector(".pill").textContent = badge || label;
    }

    async function readJson(url) {
      const response = await fetch(url, { cache: "no-store" });
      const text = await response.text();
      try { return JSON.parse(text); }
      catch { return { error: text.slice(0, 120) }; }
    }

    function renderKpis(data) {
      const account = data.account || {};
      const cards = [
        ["팔로워", num(account.followers), "순증 +" + num(account.followerDelta)],
        ["도달", num(account.reach), "전월 대비 " + pct(account.reachDelta)],
        ["조회수", num(account.views), "전월 대비 " + pct(account.viewsDelta)],
        ["프로필 방문", num(account.profileVisits), "전월 대비 " + pct(account.profileVisitDelta)],
        ["링크 클릭", num(account.websiteClicks), "전월 대비 " + pct(account.websiteClickDelta)],
        ["상호작용", num(account.accountEngagement), data.source === "csv_import" ? "CSV 반영" : "API/캐시"],
        ["게시물", num((data.posts || []).length) + "개", "게시물별 캐시 유지"],
        ["데이터 출처", data.source || "-", data.cacheWarning ? data.cacheWarning.slice(0, 80) : "정상 표시"]
      ];
      document.querySelector("#kpis").innerHTML = cards.map(([label, value, note]) =>
        '<article class="card"><span>' + label + '</span><strong>' + value + '</strong><p>' + note + '</p></article>'
      ).join("");
    }

    function renderPosts(data) {
      const posts = (data.posts || []).slice(0, 12);
      if (!posts.length) {
        document.querySelector("#posts").innerHTML = '<p class="notice">이 월에는 게시물별 데이터가 없습니다.</p>';
        return;
      }
      document.querySelector("#posts").innerHTML = '<table><thead><tr><th>날짜</th><th>콘텐츠</th><th>도달</th><th>조회</th><th>상호작용</th></tr></thead><tbody>' +
        posts.map((post) => '<tr><td>' + (post.date || '-') + '</td><td>' + (post.title || '-') + '</td><td>' + num(post.reach) + '</td><td>' + num(post.views) + '</td><td>' + num(post.totalInteractions || post.likes + post.comments + post.saves + post.shares) + '</td></tr>').join("") +
        '</tbody></table>';
    }

    async function load(options) {
      const month = monthSelect.value;
      const refreshQuery = (options && options.forceRefresh) ? '&refresh=1' : '';
      const data = await readJson('/api/instagram/monthly?month=' + month + refreshQuery);
      setStatus("#instagramStatus", !data.error, "캐시", data.error ? data.error : (data.source === "csv_import" ? "CSV 고정 데이터 기준" : "API/캐시 기준"), data.source === "csv_import" ? "CSV" : "캐시");
      renderKpis(data.error ? { account: {}, posts: [], source: "오류" } : data);
      renderPosts(data.error ? { posts: [] } : data);

      const meta = await readJson('/api/meta-ads/summary?since=' + month + '-01&until=' + monthEnd(month));
      setStatus("#metaStatus", !meta.error, "캐시", meta.error ? meta.error : (meta.source && meta.source.includes("_cached") ? "저장된 광고 데이터 기준" : "연결 확인"), meta.source && meta.source.includes("_cached") ? "캐시" : "100%");
      document.querySelector("#metaPanel").textContent = meta.error ? meta.error : "광고비 " + krw(meta.totals && meta.totals.spend) + " / 캠페인 " + num((meta.campaigns || []).length) + "개 / 출처 " + (meta.source || "-");

      const cafe = await readJson('/api/cafe24/health');
      setStatus("#cafeStatus", cafe.ok === true || !cafe.error, "100%", cafe.message || cafe.error || "Cafe24 확인", cafe.ok === true || !cafe.error ? "100%" : "오류");
    }

    function monthEnd(month) {
      const [year, m] = month.split("-").map(Number);
      return new Date(year, m, 0).toISOString().slice(0, 10);
    }

    load();
  </script>
</body>
</html>`;
}

function html(res, text, status = 200) {
  const encoded = Buffer.from(text);
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": encoded.length
  });
  res.end(encoded);
}

async function serveFile(res, filePath) {
  const resolved = resolve(filePath);
  if (!resolved.startsWith(outputDir) && !resolved.startsWith(root)) {
    return json(res, { error: "Forbidden" }, 403);
  }
  if (!existsSync(resolved)) {
    return json(res, { error: "Not found" }, 404);
  }
  const content = await readFile(resolved);
  res.writeHead(200, {
    "Content-Type": mimeTypes[extname(resolved)] || "application/octet-stream",
    "Cache-Control": "no-store"
  });
  res.end(content);
}

function json(res, value, status = 200) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(value, null, 2));
}

function redirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}



const cafe24MetaSyncGuardStateFile = join(cafe24MetaSyncTokenStoreDir, "cafe24-meta-sync-guard-state.json");
let cafe24MetaSyncGuardRunning = false;

function koreaDateKey(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

async function readCafe24MetaSyncGuardState() {
  try {
    return JSON.parse(await readFile(cafe24MetaSyncGuardStateFile, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { schema: 1, runs: {}, products: {} };
    throw error;
  }
}

async function writeCafe24MetaSyncGuardState(state) {
  await mkdir(cafe24MetaSyncTokenStoreDir, { recursive: true });
  const tempFile = join(cafe24MetaSyncTokenStoreDir, `.cafe24-meta-sync-guard-state.${process.pid}.${randomUUID()}.tmp`);
  await writeFile(tempFile, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(tempFile, cafe24MetaSyncGuardStateFile);
}

async function listCafe24MetaSyncProducts() {
  const rows = [];
  let sinceProductNo = 0;
  for (let pageNo = 0; pageNo < 500; pageNo += 1) {
    const body = await cafe24MetaSyncProductRequest(
      `/products?shop_no=1&display=T&selling=T&limit=100&since_product_no=${sinceProductNo}&fields=product_no,product_code,product_name,display,selling`
    );
    const page = Array.isArray(body?.products) ? body.products : [];
    if (!page.length) break;
    rows.push(...page);
    const nextSince = Math.max(...page.map((product) => Number(product.product_no) || 0));
    if (!nextSince || nextSince <= sinceProductNo) break;
    sinceProductNo = nextSince;
    if (page.length < 100) break;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  return rows;
}

async function listMetaCatalogProductGroups() {
  const catalogId = String(env.META_CATALOG_ID || "").trim();
  if (!catalogId) throw new Error("META_CATALOG_ID가 없습니다.");
  const rows = await graphGetAllPages(`${catalogId}/products`, {
    fields: "retailer_id,retailer_product_group_id",
    limit: 500
  }, { maxPages: 20 });
  const groups = new Set();
  for (const row of rows) {
    const group = String(row?.retailer_product_group_id || "").trim();
    if (group) groups.add(group);
    else {
      const retailerId = String(row?.retailer_id || "");
      const inferred = retailerId.match(/^(\d+)\./)?.[1];
      if (inferred) groups.add(inferred);
    }
  }
  return groups;
}

function cafe24VariantQuantity(variant) {
  if (Number.isFinite(Number(variant?.quantity))) return Number(variant.quantity);
  const inventories = Array.isArray(variant?.inventories) ? variant.inventories : variant?.inventory ? [variant.inventory] : [];
  return inventories.reduce((sum, item) => sum + (Number.isFinite(Number(item?.quantity)) ? Number(item.quantity) : 0), 0);
}

async function cafe24ProductHasSellableInventory(productNo) {
  const body = await cafe24MetaSyncProductRequest(
    `/products/${productNo}/variants?shop_no=1&embed=inventories&limit=100`
  );
  const variants = Array.isArray(body?.variants) ? body.variants : [];
  if (!variants.length) return { sellable: false, totalQuantity: 0, variantCount: 0 };
  let totalQuantity = 0;
  for (const variant of variants) {
    const quantity = cafe24VariantQuantity(variant);
    totalQuantity += Math.max(0, quantity);
  }
  return { sellable: totalQuantity > 0, totalQuantity, variantCount: variants.length };
}

async function runCafe24MetaSyncGuard() {
  return { ok: true, skipped: true, reason: "automatic_product_writes_disabled" };
}

// Retained for a future explicitly approved manual procedure; no route or scheduler calls this.
async function executeCafe24MetaSyncManualGuard({ force = false } = {}) {
  if (env.CAFE24_META_SYNC_GUARD_ENABLED !== "on") {
    return { ok: true, skipped: true, reason: "disabled" };
  }
  if (cafe24MetaSyncGuardRunning) return { ok: true, skipped: true, reason: "already_running" };
  cafe24MetaSyncGuardRunning = true;
  const today = koreaDateKey();
  const state = await readCafe24MetaSyncGuardState();
  try {
    if (!force && state.runs?.[today]?.status === "completed") {
      return { ok: true, skipped: true, reason: "already_completed_today", run: state.runs[today] };
    }

    const [products, metaGroups] = await Promise.all([
      listCafe24MetaSyncProducts(),
      listMetaCatalogProductGroups()
    ]);

    for (const [productNo, record] of Object.entries(state.products || {})) {
      if (metaGroups.has(String(productNo)) && record?.status !== "confirmed") {
        state.products[productNo] = {
          ...record,
          status: "confirmed",
          confirmedAt: new Date().toISOString(),
          lastError: null
        };
      }
    }

    const missing = products.filter((product) => !metaGroups.has(String(product.product_no)));
    const maxActions = Math.min(20, Math.max(1, Number(env.CAFE24_META_SYNC_MAX_ACTIONS || 20)));
    const candidates = [];
    const maxInventoryChecks = Math.min(80, Math.max(maxActions, Number(env.CAFE24_META_SYNC_MAX_INVENTORY_CHECKS || 80)));
    let inventoryChecks = 0;
    for (const product of missing) {
      if (candidates.length >= maxActions || inventoryChecks >= maxInventoryChecks) break;
      const key = String(product.product_no);
      const previous = state.products?.[key];
      if (previous?.status === "confirmed") continue;
      if (Number(previous?.attemptCount || 0) >= 3) continue;
      if (previous?.lastAttemptDate === today) continue;
      inventoryChecks += 1;
      const inventory = await cafe24ProductHasSellableInventory(product.product_no);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 75));
      if (!inventory.sellable) continue;
      candidates.push({ product, inventory });
    }

    const results = [];
    for (const candidate of candidates) {
      const productNo = Number(candidate.product.product_no);
      const startedAt = new Date().toISOString();
      try {
        const resend = await resendCafe24ProductForMeta(productNo);
        state.products[String(productNo)] = {
          ...(state.products[String(productNo)] || {}),
          status: "resent",
          attemptCount: Number(state.products[String(productNo)]?.attemptCount || 0) + 1,
          lastAttemptDate: today,
          lastAttemptAt: startedAt,
          productName: candidate.product.product_name || null,
          totalQuantity: candidate.inventory.totalQuantity,
          changedBusinessFields: false
        };
        results.push({ productNo, ok: true, action: resend.action, totalQuantity: candidate.inventory.totalQuantity });
      } catch (error) {
        state.products[String(productNo)] = {
          ...(state.products[String(productNo)] || {}),
          status: "failed",
          attemptCount: Number(state.products[String(productNo)]?.attemptCount || 0) + 1,
          lastAttemptDate: today,
          lastAttemptAt: startedAt,
          productName: candidate.product.product_name || null,
          totalQuantity: candidate.inventory.totalQuantity,
          error: safeErrorMessage(error)
        };
        results.push({ productNo, ok: false, error: safeErrorMessage(error) });
      }
      await writeCafe24MetaSyncGuardState(state);
    }

    state.runs ||= {};
    state.runs[today] = {
      status: "completed",
      completedAt: new Date().toISOString(),
      cafe24ProductCount: products.length,
      metaGroupCount: metaGroups.size,
      missingCount: missing.length,
      inventoryChecks,
      attemptedCount: results.length,
      successCount: results.filter((row) => row.ok).length,
      failedCount: results.filter((row) => !row.ok).length
    };
    await writeCafe24MetaSyncGuardState(state);
    console.log("[CAFE24_META_SYNC_GUARD]", JSON.stringify({ date: today, ...state.runs[today], productNos: results.map((row) => row.productNo) }));
    return { ok: true, run: state.runs[today], results };
  } finally {
    cafe24MetaSyncGuardRunning = false;
  }
}

async function runCafe24MetaSyncGuardScheduledCheck() {
  return { ok: true, skipped: true, reason: "automatic_product_writes_disabled" };
}

async function runMetaCatalogReadProbe() {
  const catalogId = String(env.META_CATALOG_ID || "").trim();
  const productNo = String(env.CAFE24_META_SYNC_TEST_PRODUCT_NO || "").trim();
  if (!catalogId || !/^\d+$/.test(productNo)) return;
  try {
    const body = await graphGet(`${catalogId}/products`, {
      fields: "id,retailer_id,retailer_product_group_id,name,availability",
      filter: JSON.stringify({ retailer_product_group_id: { eq: productNo } }),
      limit: 20
    });
    const rows = Array.isArray(body?.data) ? body.data : [];
    console.log("[META_CATALOG_READ_PROBE]", JSON.stringify({
      ok: true,
      catalogId,
      productNo: Number(productNo),
      count: rows.length,
      retailerIds: rows.map((row) => row.retailer_id).filter(Boolean).slice(0, 10)
    }));
  } catch (error) {
    console.error("[META_CATALOG_READ_PROBE]", JSON.stringify({
      ok: false,
      catalogId,
      productNo: Number(productNo),
      error: safeErrorMessage(error),
      status: error.status || null,
      code: error.code || null
    }));
  }
}


// META CATALOG INTEGRITY: read-only runner. Starting a run and reading results are separate requests: POST .../run
// returns 202 at once and the run continues in the background; GET returns the last COMPLETE report plus the run
// status. State lives under WORK_DIR/meta-catalog-integrity/ (Render: persistent disk), so a restart keeps the last
// good report. A run that could not read Cafe24 or the Meta catalog in full is stored as status only and never
// replaces latest.json. One run at a time: an in-process flag plus an exclusive lock file shared by every process
// on the same WORK_DIR; a lock whose process is gone or that is older than the run budget is taken over.
const CATALOG_INTEGRITY_RUN_BUDGET_MS = 15 * 60 * 1000;
const catalogIntegrityDir = () => join(workDir, "meta-catalog-integrity");
let catalogIntegrityRun = null;
// A container restart can hand the new process the same PID, so a lock is this process's only with this boot id.
const catalogIntegrityBootId = randomUUID();
async function readCatalogIntegrityState(name) {
  try { return JSON.parse(await readFile(join(catalogIntegrityDir(), name), "utf8")); } catch { return null; }
}
async function writeCatalogIntegrityState(name, value) {
  await mkdir(catalogIntegrityDir(), { recursive: true });
  const target = join(catalogIntegrityDir(), name), temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, JSON.stringify(value));
  await rename(temp, target);
}
function catalogIntegrityLockAlive(lock, now = Date.now()) {
  if (!lock || !(now - Date.parse(lock.startedAt) < CATALOG_INTEGRITY_RUN_BUDGET_MS)) return false;
  if (Number(lock.pid) === process.pid) return lock.bootId === catalogIntegrityBootId;
  try { process.kill(Number(lock.pid), 0); return true; } catch (error) { return error?.code === "EPERM"; }
}
async function acquireCatalogIntegrityLock(runId) {
  await mkdir(catalogIntegrityDir(), { recursive: true });
  const file = join(catalogIntegrityDir(), "run.lock"), body = JSON.stringify({ runId, pid: process.pid, bootId: catalogIntegrityBootId, startedAt: new Date().toISOString() });
  try { await writeFile(file, body, { flag: "wx" }); return true; } catch (error) { if (error?.code !== "EEXIST") throw error; }
  if (catalogIntegrityLockAlive(await readCatalogIntegrityState("run.lock"))) return false;
  await rm(file, { force: true });
  try { await writeFile(file, body, { flag: "wx" }); return true; } catch { return false; }
}
async function releaseCatalogIntegrityLock(runId) {
  const lock = await readCatalogIntegrityState("run.lock");
  if (lock?.runId === runId) await rm(join(catalogIntegrityDir(), "run.lock"), { force: true });
}
// Status for GET: a "running" status left by a process that is gone (restart, crash) reads as INTERRUPTED.
async function catalogIntegrityStatus() {
  const [latest, status, lock] = await Promise.all([readCatalogIntegrityState("latest.json"), readCatalogIntegrityState("status.json"), readCatalogIntegrityState("run.lock")]);
  let run = status;
  if (status?.state === "RUNNING" && !(catalogIntegrityRun?.runId === status.runId) && !catalogIntegrityLockAlive(lock)) run = { ...status, state: "INTERRUPTED" };
  // On Render, storage.kind must be render_persistent_disk (WORK_DIR on /var/data), or results do not survive a restart.
  const { kind, mount } = await inspectIssuedStorage({ outputDir: catalogIntegrityDir(), env });
  return { ok: true, storage: { kind, mount: mount ?? null }, run: run || null, latest: latest ? { ...latest, weeklySection: catalogIntegrity.weeklyReportSection(latest) } : null };
}
async function startMetaCatalogIntegrityRun(options = {}) {
  if (catalogIntegrityRun) return { started: false, runId: catalogIntegrityRun.runId };
  const runId = `${Date.now().toString(36)}-${process.pid}`;
  catalogIntegrityRun = { runId };
  try {
    if (!(await acquireCatalogIntegrityLock(runId))) { catalogIntegrityRun = null; return { started: false, runId: (await readCatalogIntegrityState("run.lock"))?.runId || null }; }
    await writeCatalogIntegrityState("status.json", { runId, state: "RUNNING", startedAt: new Date().toISOString() });
  } catch (error) {
    catalogIntegrityRun = null;
    throw error;
  }
  catalogIntegrityRun.promise = runMetaCatalogIntegrity(runId, options)
    .then((report) => writeCatalogIntegrityState("status.json", { runId, state: report.status, startedAt: report.startedAt, finishedAt: new Date().toISOString(), incomplete: report.incomplete, counts: report.counts }))
    .catch((error) => writeCatalogIntegrityState("status.json", { runId, state: "FAILED", finishedAt: new Date().toISOString(), error: safeErrorMessage(error) }).catch(() => {}))
    .finally(async () => { await releaseCatalogIntegrityLock(runId).catch(() => {}); catalogIntegrityRun = null; });
  return { started: true, runId };
}
async function runMetaCatalogIntegrity(runId, { landingChecks, standardSample } = {}) {
  const startedAt = new Date().toISOString();
  const get = graphGet, cafe24Page = (options) => fetchCafe24FullProductCatalog(options);
  const brandProducts = (brandCode, productNos) => fetchCafe24BrandProducts(brandCode, { variantsFor: productNos });
  const catalogId = configuredMetaCatalogId() || String(SAMPLAS_META.catalogId);
  const until = todayKey(), since = new Date(Date.parse(`${until}T00:00:00+09:00`) - 29 * 864e5).toISOString().slice(0, 10);
  const guard = { timeoutMs: 60000, tries: 3, backoffMs: 5000 };
  // Cafe24 is paged sequentially with spacing; the Meta reads go alongside it (different rate budgets).
  const [meta, cafe24, ads, delivery] = await Promise.all([
    catalogIntegrity.fetchMetaCatalog(catalogId, get, { guard }),
    catalogIntegrity.fetchCafe24Catalog(cafe24Page, { delayMs: 300, guard }),
    catalogIntegrity.fetchLiveAds(cleanAdAccountId(), get, { guard }),
    catalogIntegrity.fetchProductDelivery(cleanAdAccountId(), get, { since, until, guard })
  ]);
  const both = meta.complete && cafe24.complete;
  const variants = both ? await catalogIntegrity.fetchMissingVariants({ metaItems: meta.items, cafe24Products: cafe24.products }, brandProducts, { guard }) : null;
  const cache = (await readCatalogIntegrityState("landing-cache.json")) || {};
  const plan = both ? catalogIntegrity.planLandingChecks(meta.items, { cache, cafe24Products: cafe24.products, standardSample: Math.min(100, Math.max(0, Number(standardSample ?? 20) || 0)) }) : { urls: [], fingerprints: {}, allUrls: null };
  const landing = await catalogIntegrity.checkLandingUrls(plan.urls, { fetchImpl: fetch, cache, fingerprints: plan.fingerprints, keepUrls: plan.allUrls, maxChecks: Math.min(60, Math.max(0, Number(landingChecks ?? 30) || 0)) });
  await writeCatalogIntegrityState("landing-cache.json", landing.cache);
  const previous = await readCatalogIntegrityState("latest.json");
  const report = { ...catalogIntegrity.buildCatalogIntegrityReport({ meta, cafe24, ads, delivery, landing, variants, previous: previous?.status === "COMPLETE" ? previous : null }), runId, startedAt };
  if (report.status === "COMPLETE") await writeCatalogIntegrityState("latest.json", report);
  else await writeCatalogIntegrityState("last-incomplete.json", report);
  return report;
}
// Pre-launch UTM check: the given ad IDs, or live ads created in the last `days` days (default 14).
async function runMetaAdUtmPreflight({ adIds, days } = {}) {
  const ids = String(adIds || "").split(",").map((id) => id.trim()).filter(Boolean);
  if (ids.some((id) => !/^\d+$/.test(id)) || ids.length > 50) return { ok: false, error: "ad_ids must be up to 50 numeric IDs." };
  let ads;
  if (ids.length) {
    const rows = await catalogIntegrity.guardedCall(() => graphGet("", { ids: ids.join(","), fields: catalogIntegrity.AD_TRACKING_FIELDS }));
    ads = ids.map((id) => rows?.[id]).filter(Boolean);
  } else {
    const live = await catalogIntegrity.fetchLiveAds(cleanAdAccountId(), graphGet);
    if (!live.complete) return { ok: false, status: "INCOMPLETE", error: live.error };
    const cutoff = Date.now() - Math.min(90, Math.max(1, Number(days) || 14)) * 864e5;
    ads = live.ads.filter((ad) => Date.parse(ad.created_time || "") >= cutoff || ["PENDING_REVIEW", "IN_PROCESS"].includes(ad.effective_status));
  }
  const results = ads.map((ad) => catalogIntegrity.preflightAdUtm(ad));
  return { ok: true, checked: results.length, failed: results.filter((row) => !row.pass).length, results };
}

async function graphUploadAdVideoBuffer({ bytes, title }) {
  const accessToken = await resolveMetaAccessToken();
  if (!accessToken) throw new Error("META_ACCESS_TOKEN이 없습니다.");
  const rawAccountId = String(cleanAdAccountId() || "").replace(/^act_/, "");
  if (!/^\d+$/.test(rawAccountId)) throw new Error("META_AD_ACCOUNT_ID가 올바르지 않습니다.");
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error("video buffer is empty");

  const form = new FormData();
  form.append("access_token", accessToken);
  form.append("title", title);
  form.append("source", new Blob([bytes], { type: "video/mp4" }), `${title.replace(/[^a-z0-9_-]+/gi, "_")}.mp4`);

  let response, body;
  try {
    response = await fetch(`https://graph.facebook.com/${graphVersion}/act_${rawAccountId}/advideos`, {
      method: "POST",
      body: form
    });
    body = await response.json();
  } catch {
    const error = new Error(`Meta video upload request failed${response ? ` ${response.status}` : ""}`);
    error.status = response?.status ?? 0;
    noteMetaTokenResult(error, accessToken);
    throw error;
  }
  if (!response.ok || !body || body.error || !body.id) {
    const error = new Error(body?.error?.message || `Meta video upload failed ${response.status}`);
    error.status = response.status;
    error.body = body;
    error.code = body?.error?.code;
    noteMetaTokenResult(error, accessToken);
    throw error;
  }
  noteMetaTokenResult(null, accessToken);
  return { id: String(body.id), size: bytes.length };
}

async function graphUploadAdVideoFromUrl({ sourceUrl, title }) {
  const accessToken = await resolveMetaAccessToken();
  if (!accessToken) throw new Error("META_ACCESS_TOKEN이 없습니다.");
  const rawAccountId = String(cleanAdAccountId() || "").replace(/^act_/, "");
  if (!/^\d+$/.test(rawAccountId)) throw new Error("META_AD_ACCOUNT_ID가 올바르지 않습니다.");

  const sourceResponse = await fetch(sourceUrl);
  if (!sourceResponse.ok) throw new Error(`video source fetch failed ${sourceResponse.status}`);
  const bytes = Buffer.from(await sourceResponse.arrayBuffer());
  if (!bytes.length) throw new Error("video source is empty");

  const form = new FormData();
  form.append("access_token", accessToken);
  form.append("title", title);
  form.append("source", new Blob([bytes], { type: "video/mp4" }), `${title.replace(/[^a-z0-9_-]+/gi, "_")}.mp4`);

  let response, body;
  try {
    response = await fetch(`https://graph.facebook.com/${graphVersion}/act_${rawAccountId}/advideos`, {
      method: "POST",
      body: form
    });
    body = await response.json();
  } catch {
    const error = new Error(`Meta video upload request failed${response ? ` ${response.status}` : ""}`);
    error.status = response?.status ?? 0;
    noteMetaTokenResult(error, accessToken);
    throw error;
  }
  if (!response.ok || !body || body.error || !body.id) {
    const error = new Error(body?.error?.message || `Meta video upload failed ${response.status}`);
    error.status = response.status;
    error.body = body;
    error.code = body?.error?.code;
    noteMetaTokenResult(error, accessToken);
    throw error;
  }
  noteMetaTokenResult(null, accessToken);
  return { id: String(body.id), size: bytes.length };
}

async function runMeantimeCreativeVideoUploadProbe() {
  if (env.MEANTIME_CREATIVE_VIDEO_UPLOAD !== "on") return;
  const markerFile = join(workDir, "meantime-creative-video-upload.json");
  try {
    const existing = JSON.parse(await readFile(markerFile, "utf8"));
    if (existing?.staffVideoId && existing?.communityVideoId) {
      console.log("[MEANTIME_VIDEO_UPLOAD]", JSON.stringify({ ok: true, skipped: true, ...existing }));
      return;
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("[MEANTIME_VIDEO_UPLOAD]", safeErrorMessage(error));
  }

  try {
    const staff = await graphUploadAdVideoFromUrl({
      sourceUrl: "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/12e313cc-aa36-42ba-b15c-58e2ae16984b.mp4",
      title: "MEANTIME STAFF OUTFITS SLIDESHOW"
    });
    const community = await graphUploadAdVideoFromUrl({
      sourceUrl: "https://d2ol7oe51mr4n9.cloudfront.net/user_2zG0bl06CWwL9LZYC2n40idIMsH/6af4a81b-6efb-45d3-96c5-8550cd918aa6.mp4",
      title: "MEANTIME COMMUNITY OUTFITS SLIDESHOW"
    });
    const result = {
      staffVideoId: staff.id,
      communityVideoId: community.id,
      staffBytes: staff.size,
      communityBytes: community.size,
      uploadedAt: new Date().toISOString()
    };
    await writeFile(markerFile, JSON.stringify(result, null, 2), { mode: 0o600 });
    console.log("[MEANTIME_VIDEO_UPLOAD]", JSON.stringify({ ok: true, ...result }));
  } catch (error) {
    console.error("[MEANTIME_VIDEO_UPLOAD]", JSON.stringify({
      ok: false,
      error: safeErrorMessage(error),
      status: error.status || null,
      code: error.body?.error?.code || null,
      subcode: error.body?.error?.error_subcode || null
    }));
  }
}

// What each automation needs (Meta permissions reference, 2026-11-29). instagram_content_publish and
// instagram_shopping_tag_products both depend on instagram_basic, pages_read_engagement, pages_show_list;
// catalog_management on business_management. Read-only check: no POST anywhere.
const META_PERMISSION_GROUPS = {
  read: ["pages_show_list", "pages_read_engagement", "ads_read", "business_management", "instagram_basic", "instagram_manage_insights"],
  publish: ["instagram_basic", "instagram_content_publish", "pages_read_engagement", "pages_show_list"],
  productTags: ["instagram_basic", "instagram_shopping_tag_products", "catalog_management", "business_management", "pages_read_engagement", "pages_show_list"]
};
// Page tasks that let the app user publish for the linked Page (Meta Page tasks).
const META_PUBLISH_PAGE_TASKS = ["MANAGE", "CREATE_CONTENT"];

// The Page token publishing would use: obtained and tried on the token owner (Production), never returned.
// Through the proxy it cannot be seen, so it stays unchecked there (publish readiness false).
async function checkMetaPageToken(expected = SAMPLAS_META) {
  if (metaGraphProxyMode()) return { checked: false, usable: false, reason: "Production only (direct token owner)" };
  try {
    const token = ((await graphGet("me/accounts", { fields: "id,access_token", limit: 100 })).data || []).find((p) => String(p.id) === String(env.FACEBOOK_PAGE_ID))?.access_token;
    if (!token) return { checked: true, usable: false, reason: "no Page token for FACEBOOK_PAGE_ID" };
    const ig = await graphGetWithToken(expected.igUserId, { fields: "id" }, token);
    return { checked: true, usable: String(ig?.id) === expected.igUserId };
  } catch (error) {
    // The provider may echo a Page credential that the general token redactor does not know.
    return {
      ok: false,
      status: Number.isInteger(error?.status) ? error.status : null,
      code: Number.isInteger(error?.code) ? error.code : null,
      error: "Page token verification failed"
    };
  }
}

async function metaPermissionsCheck(get = graphGet, expected = SAMPLAS_META, checkPageToken = checkMetaPageToken) {
  const step = async (fn) => { try { return { ok: true, ...(await fn()) }; } catch (error) { return { ok: false, error: safeErrorMessage(error), code: error.code ?? null, subcode: error.body?.error?.error_subcode ?? null }; } };
  const app = await step(async () => ({ matches: String((await get("app", { fields: "id" })).id) === expected.appId }));
  const permissions = await step(async () => {
    const rows = (await get("me/permissions")).data || [];
    return { granted: rows.filter((p) => p.status === "granted").map((p) => p.permission).sort(), declined: rows.filter((p) => p.status !== "granted").map((p) => `${p.permission}:${p.status}`).sort() };
  });
  const granted = new Set(permissions.granted || []);
  const groups = Object.fromEntries(Object.entries(META_PERMISSION_GROUPS).map(([name, list]) => [name, { missing: permissions.ok ? list.filter((p) => !granted.has(p)) : null }]));
  const account = await step(async () => {
    const ig = await get(expected.igUserId, { fields: "id,username,shopping_product_tag_eligibility" });
    return { matches: String(ig.id) === expected.igUserId && ig.username === expected.username, username: ig.username ?? null, productTagEligible: ig.shopping_product_tag_eligibility ?? null };
  });
  // The configured SAMPLAS Page (FACEBOOK_PAGE_ID, required), linked to the IG account, with the user's tasks.
  const page = await step(async () => {
    if (!env.FACEBOOK_PAGE_ID) throw new Error("FACEBOOK_PAGE_ID not configured");
    const pages = (await get("me/accounts", { fields: "id,name,tasks,instagram_business_account", limit: 100 })).data || [];
    const configured = pages.find((p) => String(p.id) === String(env.FACEBOOK_PAGE_ID));
    const tasks = Array.isArray(configured?.tasks) ? configured.tasks : [];
    return {
      pageId: configured?.id ?? null, matchesConfiguredPage: Boolean(configured),
      linked: String(configured?.instagram_business_account?.id || "") === expected.igUserId,
      tasks, canPublish: META_PUBLISH_PAGE_TASKS.some((t) => tasks.includes(t))
    };
  });
  const pageToken = env.FACEBOOK_PAGE_ID ? await step(() => checkPageToken(expected)) : { ok: false, checked: false, usable: false, reason: "FACEBOOK_PAGE_ID not configured" };
  const catalog = await step(async () => {
    const catalogId = configuredMetaCatalogId();
    if (!catalogId || catalogId !== expected.catalogId) return { matches: null, availableToInstagram: null };
    const node = await get(catalogId, { fields: "id,business" });
    const availability = await get(`${expected.igUserId}/available_catalogs`, { fields: "catalog_id" });
    const availableToInstagram = metaGraphProxyMode()
      ? (typeof availability?.availableToInstagram === "boolean" ? availability.availableToInstagram : null)
      : graphCatalogAvailability(availability, catalogId);
    return { matches: String(node.id) === catalogId && String(node.business?.id) === expected.businessId, availableToInstagram };
  });
  const publishingLimit = await step(async () => {
    const row = ((await get(`${expected.igUserId}/content_publishing_limit`, { fields: "quota_usage,config" })).data || [])[0] || null;
    const quotaUsage = Number.isFinite(row?.quota_usage) ? row.quota_usage : null, quotaTotal = Number.isFinite(row?.config?.quota_total) ? row.config.quota_total : null;
    return { quotaUsage, quotaTotal, available: quotaUsage !== null && quotaTotal !== null && quotaUsage < quotaTotal };
  });
  const base = (name) => app.ok && app.matches && permissions.ok && groups[name].missing.length === 0 && account.ok && account.matches;
  const samplasPage = page.ok && page.matchesConfiguredPage && page.linked;
  return {
    ok: app.ok && permissions.ok && account.ok,
    tokenSource: (await metaConnectionStatus()).source,
    app, permissions, groups, account, page, pageToken, catalog, publishingLimit,
    // Read-only preconditions. Whether a publish or tag write succeeds is not provable without writing.
    readiness: {
      read: base("read"),
      publish: base("publish") && samplasPage && page.canPublish && pageToken.ok === true && pageToken.usable === true && publishingLimit.ok && publishingLimit.available,
      productTags: base("productTags") && samplasPage && account.productTagEligible === true && catalog.ok && catalog.matches === true && catalog.availableToInstagram === true
    },
    // Never an approval: writes stay behind their own switches and the per-record approval ID (tag runner).
    writeApproval: {
      grantedByThisCheck: false,
      productTagWrites: env.INSTAGRAM_PRODUCT_TAG_WRITES === "on" ? "on" : "off",
      productTagAutorun: env.INSTAGRAM_PRODUCT_TAG_AUTORUN === "on" ? "on" : "off"
    }
  };
}

// NEW COLLECTION filter write: one form POST to the set with the stored token (never logged or returned).
async function graphPostNewCollectionFilter(filter) {
  const accessToken = await resolveMetaAccessToken();
  if (!accessToken) throw new Error("Meta token unavailable");
  const response = await fetch(`https://graph.facebook.com/${graphVersion}/648461198260362`, {
    method: "POST", headers: { Authorization: `Bearer ${accessToken}` }, body: new URLSearchParams({ filter }), redirect: "error", signal: AbortSignal.timeout(60000)
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.error) throw new Error(`Meta filter update failed: HTTP ${response.status}, Graph code ${body?.error?.code ?? "-"}`);
  return body;
}

function newCollectionWriteDeps() {
  const set = "648461198260362";
  return {
    meta: {
      async readSet() {
        const { filter } = await graphGet(set, { fields: "filter" });
        const rows = await graphGetAllPages(`${set}/products`, { fields: "id,retailer_product_group_id", limit: "500" }, { maxPages: 100, requireComplete: true });
        const ids = new Set(rows.map((row) => row.id));
        if (typeof filter !== "string" || ids.size !== rows.length || rows.some((row) => typeof row.id !== "string")) throw new Error("Invalid NEW COLLECTION set read");
        return { filter, ids, groups: new Map(rows.map(row => [row.id, row.retailer_product_group_id])) };
      },
      postFilter: graphPostNewCollectionFilter
    },
    productMaster: async () => JSON.parse(await readFile(join(workDir, PRODUCT_MASTER_FILE), "utf8")),
    verifyEcountSource: (hashes, brandHashes) => assertNewCollectionSourcesUnchanged(workDir, hashes, brandHashes),
    targetPin: Object.hasOwn(env, "NEW_COLLECTION_TARGET_SHA256") ? String(env.NEW_COLLECTION_TARGET_SHA256 ?? "") : undefined,
    async findBackup(target, proposed) {
      const dir = join(workDir, "new-collection-backups");
      for (const name of await fsReaddir(dir)) {
        if (!name.endsWith(`-${target.slice(0, 16)}.json`)) continue;
        const record = JSON.parse(await readFile(join(dir, name), "utf8"));
        if (record.sha256 === target && record.proposedSha256 === proposed) return record;
      }
      return null;
    },
    async saveBackup(record) {
      const dir = join(workDir, "new-collection-backups");
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const name = `${Date.now()}-${record.sha256.slice(0, 16)}.json`;
      await writeFile(join(dir, name), JSON.stringify(record), { mode: 0o600, flag: "wx" });
      return name;
    },
    // One result per backup, never overwritten: "<backup>.result.json" (findBackup only matches "-<sha16>.json").
    async saveResult(backup, result) {
      const dir = join(workDir, "new-collection-backups");
      await writeFile(join(dir, newCollectionResultName(backup)), JSON.stringify(result), { mode: 0o600, flag: "wx", flush: true });
    }
  };
}

// One GET with a token other than the stored one (the Page token check). No health record, no logging of the token.
async function graphGetWithToken(path, params, token) {
  const url = new URL(`https://graph.facebook.com/${graphVersion}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  url.searchParams.set("access_token", token);
  const response = await fetch(url);
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.error) {
    const error = new Error("Page token verification failed");
    error.status = response.status;
    error.code = body?.error?.code ?? null;
    throw error;
  }
  return body;
}

async function graphGet(path, params = {}) {
  if (metaGraphProxyMode()) return graphGetViaProxy(path, params);
  const accessToken = await resolveMetaAccessToken();
  if (!accessToken) {
    throw new Error(".env에 META_ACCESS_TOKEN이 없습니다.");
  }
  const url = new URL(`https://graph.facebook.com/${graphVersion}/${path.replace(/^\//, "")}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, value);
  }
  url.searchParams.set("access_token", accessToken);
  let response, body;
  try {
    response = await fetch(url);
    body = await response.json();
  } catch (cause) {
    // Network or JSON failure: recorded as unavailable for this token, like every other Graph path.
    const error = new Error(`Graph API request failed${response ? ` ${response.status}` : ""}`);
    error.status = response?.status ?? 0;
    noteMetaTokenResult(error, accessToken);
    throw error;
  }
  if (!response.ok || !body || body.error) {
    const error = new Error(body?.error?.message || `Graph API error ${response.status}`);
    error.status = response.status;
    error.body = body;
    error.code = body?.error?.code;
    error.type = body?.error?.type;
    noteMetaTokenResult(error, accessToken);
    throw error;
  }
  noteMetaTokenResult(null, accessToken);
  return body;
}

// Meta의 paging.next: 검증한 뒤 path + params로 graphGet에 다시 보낸다(직접·Proxy 동일). URL에 든 토큰은 쓰지 않는다.
async function graphGetRawUrl(fullUrl) {
  const { path, params } = parseGraphPagingUrl(fullUrl);
  return graphGet(path, params);
}

// 캠페인 목록/Insights처럼 계정 규모에 따라 여러 페이지로 나뉠 수 있는 응답을 모두 모읍니다.
// 안전장치로 최대 페이지 수를 제한합니다(계정이 비정상적으로 커도 무한 루프에 빠지지 않도록).
async function graphGetAllPages(path, params = {}, { maxPages = 10, requireComplete = false } = {}) {
  const results = [];
  let body = await graphGet(path, params);
  results.push(...(body.data || []));
  let pages = 1;
  while (body.paging?.next && pages < maxPages) {
    body = await graphGetRawUrl(body.paging.next);
    results.push(...(body.data || []));
    pages += 1;
  }
  if(requireComplete&&body.paging?.next)throw new Error('META_WEEKLY_PAGE_LIMIT');
  return results;
}

async function fetchAllCampaignsList(adAccountId) {
  return graphGetAllPages(`${adAccountId}/campaigns`, {
    fields: "id,name,objective,effective_status,status,bid_strategy",
    limit: 200
  });
}

async function fetchAllCampaignInsights(adAccountId, since, until) {
  return graphGetAllPages(`${adAccountId}/insights`, {
    fields: metaAdsFieldsForLevel("campaign").join(","),
    level: "campaign",
    time_range: JSON.stringify({ since, until }),
    limit: 200
  });
}

// Meta Ads Manager가 보여주는 계정 전체 합계와 대조하기 위한 level=account 집계.
async function fetchMetaAccountTotals(adAccountId, since, until) {
  const body = await graphGet(`${adAccountId}/insights`, {
    fields: "spend,actions,action_values",
    level: "account",
    time_range: JSON.stringify({ since, until }),
    limit: 1
  });
  const row = (body.data || [])[0] || {};
  const spend = Number(row.spend || 0);
  const purchaseValue = actionValue(row.action_values, "purchase");
  const purchases = actionValue(row.actions, "purchase");
  return { spend, purchaseValue, purchases, roas: spend ? purchaseValue / spend : null };
}

async function fetchMetaProductBreakdownRows(adAccountId, since, until, level, options = {}) {
  return graphGetAllPages(`${adAccountId}/insights`, {
    fields: metaAdsFieldsForLevel(level).join(","),
    level,
    breakdowns: "product_id",
    time_range: JSON.stringify({ since, until }),
    limit: 200
  },options);
}

async function buildMetaAdsProducts(since, until, options = {}) {
  const adAccountId = cleanAdAccountId();
  if (!adAccountId) throw new Error(".env에 META_AD_ACCOUNT_ID가 없습니다.");
  const level = metaAdsLevel(options.level || "ad");
  const [registry, metaRows] = await Promise.all([
    readProductRegistryForMetaProducts(),
    fetchMetaProductBreakdownRows(adAccountId, since, until, level)
  ]);
  const purchaseRows = metaRows.filter((row) => {
    const contentId = row.product_id || row.content_id || row.retailer_id;
    return contentId && actionValue(row.actions, "purchase") > 0;
  }).map((row) => ({
    ...row,
    contentId: row.product_id || row.content_id || row.retailer_id,
    purchaseCount: actionValue(row.actions, "purchase")
  }));
  const enriched = enrichMetaProductBreakdown(purchaseRows, registry || {});
  // Runtime Auto Enrichment: Registry는 Primary Cache일 뿐이고 실제 Source of Truth는
  // Cafe24다. Registry에 아직 없는 content_id(신규 상품, Registry 재생성 이전 등록분 등)를
  // 만나면 Cafe24 상품 상세 API로 그 자리에서 조회해 메모리 전용 Runtime Product를 채운다.
  // Registry 파일은 절대 쓰지 않는다 — options.fetchDetail만 호출한다.
  const runtimeEnriched = await applyRuntimeAutoEnrichment(enriched, { fetchDetail: fetchCafe24ProductDetail });
  return {
    ok: true,
    since,
    until,
    level,
    source: {
      metaAvailable: true,
      registryAvailable: Boolean(registry?.entries),
      metaRows: metaRows.length
    },
    summary: runtimeEnriched.summary,
    rows: runtimeEnriched.rows,
    unresolved: runtimeEnriched.unresolved
  };
}

const metaAdsProductsCache = new Map();
const metaAdsProductsInFlight = new Map();

async function buildMetaAdsProductsWithCache(since, until, options = {}) {
  const level = metaAdsLevel(options.level || "ad");
  const key = metaAdsSummaryCacheKey(level, since, until);
  const cached = metaAdsProductsCache.get(key);
  if (cached && Date.now() - cached.cachedAt <= META_ADS_SUMMARY_TTL_MS) return cached.data;
  if (cached) metaAdsProductsCache.delete(key);
  if (metaAdsProductsInFlight.has(key)) return metaAdsProductsInFlight.get(key);

  const request = buildMetaAdsProducts(since, until, { level })
    .then((data) => {
      if (data?.ok === true && !data.error) metaAdsProductsCache.set(key, { cachedAt: Date.now(), data });
      return data;
    })
    .finally(() => metaAdsProductsInFlight.delete(key));
  metaAdsProductsInFlight.set(key, request);
  return request;
}

async function readProductRegistryForMetaProducts() {
  try {
    return JSON.parse(await readFile(join(workDir, "product-registry.json"), "utf8"));
  } catch {
    return null;
  }
}

function metaBidStrategyLabel(raw) {
  const map = {
    LOWEST_COST_WITHOUT_CAP: "최고 성과 우선",
    LOWEST_COST_WITH_BID_CAP: "입찰가 상한",
    LOWEST_COST_WITH_MIN_ROAS: "최소 ROAS 목표",
    COST_CAP: "비용 한도",
    TARGET_COST: "목표 비용"
  };
  return map[raw] || (raw ? raw : "확인 필요");
}

// Meta API에는 "초안(Draft)" 상태가 없어(광고관리자 UI 임시 저장은 API 객체로 생성되지 않는
// 경우가 많음) 완전히 정확하지는 않은 근사치입니다. effective_status + 기간 내 집행 여부로
// 진행중/종료/초안/비활성 4가지로 근사해서 분류합니다.
function metaCampaignDisplayStatus(effectiveStatus, spend) {
  if (effectiveStatus === "ACTIVE") return "진행중";
  if (spend > 0) {
    if (effectiveStatus === "ARCHIVED" || effectiveStatus === "DELETED") return "종료";
    return "비활성";
  }
  if (effectiveStatus === "ARCHIVED" || effectiveStatus === "DELETED") return "종료";
  if (effectiveStatus === "PAUSED" || effectiveStatus === "CAMPAIGN_PAUSED") return "초안";
  return "비활성";
}

async function buildInstagramMonthlyData(month) {
  const igId = env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  if (!igId) throw new Error(".env에 INSTAGRAM_BUSINESS_ACCOUNT_ID가 없습니다.");

  const account = await graphGet(igId, {
    fields: "id,username,name,followers_count,media_count"
  });
  const media = await fetchMedia(igId, { maxPages: 2 });
  const monthMedia = media.filter((item) => monthKeyInReportTimezone(item.timestamp) === month);
  const postMedia = monthMedia.length ? monthMedia : isCurrentMonth(month) ? media.slice(0, 12) : monthMedia;
  const errors = [];
  const posts = await mapWithConcurrency(postMedia, 6, async (item) => {
    const insights = await fetchMediaInsights(item.id);
    if (insights.unavailableReason) {
      errors.push({ source: "instagram_media_insights", mediaId: item.id, message: insights.unavailableReason });
    }
    return normalizePost(item, insights);
  });
  const accountInsights = await fetchInstagramAccountInsights(igId, month);
  if (accountInsights.unavailableReason) {
    errors.push({ source: "instagram_account_insights", message: accountInsights.unavailableReason });
  }
  const followerDelta = await instagramFollowerDeltaFromPreviousSnapshot(month, account.followers_count);

  const result = {
    month,
    source: "instagram_graph_api",
    syncedAt: new Date().toISOString(),
    graphVersion,
    apiStatus: errors.length ? "partial" : "ok",
    apiErrors: errors,
    accountIdentity: {
      id: account.id,
      username: account.username || env.SAMPLAS_INSTAGRAM_USERNAME || "",
      name: account.name || "",
      followerCount: account.followers_count ?? null,
      mediaCount: account.media_count ?? null
    },
    mediaFetched: media.length,
    monthMediaCount: monthMedia.length,
    postsScope: monthMedia.length ? "selected_month" : isCurrentMonth(month) ? "recent_media_fallback" : "selected_month",
    account: {
      username: account.username || env.SAMPLAS_INSTAGRAM_USERNAME || "",
      mediaCount: account.media_count ?? null,
      followers: account.followers_count ?? null,
      followerDelta,
      reach: hasMetric(accountInsights.reach) ? Number(accountInsights.reach) : sumMetricOrNull(posts, "reach"),
      reachDelta: 0,
      views: hasMetric(accountInsights.views) ? Number(accountInsights.views) : sumMetricOrNull(posts, "views"),
      viewsDelta: 0,
      profileVisits: hasMetric(accountInsights.profile_views) ? Number(accountInsights.profile_views) : null,
      profileVisitDelta: 0,
      websiteClicks: hasMetric(accountInsights.website_clicks) ? Number(accountInsights.website_clicks) : null,
      websiteClickDelta: 0,
      accountEngagement: sumPostInteractionsOrNull(posts),
      growthRate: 0
    },
    previous: {},
    posts
  };

  await mkdir(workDir, { recursive: true });
  await writeFile(join(workDir, `instagram-${month}.json`), JSON.stringify(result, null, 2));
  return result;
}

function previousMonthKey(month) {
  const [year, monthNumber] = String(month || "").split("-").map((value) => Number(value));
  if (!Number.isInteger(year) || !Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > 12) return null;
  const previous = new Date(Date.UTC(year, monthNumber - 2, 1));
  return `${previous.getUTCFullYear()}-${String(previous.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function instagramFollowerDeltaFromPreviousSnapshot(month, currentFollowers) {
  const current = Number(currentFollowers);
  if (!Number.isFinite(current)) return null;
  const previousMonth = previousMonthKey(month);
  if (!previousMonth) return null;
  const previous = await readCachedInstagramMonth(previousMonth);
  if (isLowTrustInstagramFollowerBaseline(previous)) return null;
  const previousFollowers = Number(previous?.account?.followers);
  if (!Number.isFinite(previousFollowers)) return null;
  return current - previousFollowers;
}

function isLowTrustInstagramFollowerBaseline(snapshot) {
  const source = String(snapshot?.source || "");
  return source === "csv_import" || source === "csv_import_cached";
}

async function normalizeInstagramFollowerDeltaTrust(snapshot) {
  if (!snapshot?.month || !snapshot.account || !isCurrentMonth(snapshot.month)) return snapshot;
  const followerDelta = await instagramFollowerDeltaFromPreviousSnapshot(snapshot.month, snapshot.account.followers);
  if (followerDelta === snapshot.account.followerDelta) return snapshot;
  return {
    ...snapshot,
    account: {
      ...snapshot.account,
      followerDelta
    }
  };
}

function assertInstagramRangeDate(value, fieldName) {
  const text = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const error = new Error(`${fieldName} must be YYYY-MM-DD`);
    error.status = 400;
    throw error;
  }
  const time = Date.parse(`${text}T00:00:00.000Z`);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== text) {
    const error = new Error(`${fieldName} must be a valid calendar date`);
    error.status = 400;
    throw error;
  }
  return text;
}

function instagramRangeMonthKeys(since, until) {
  const keys = [];
  const cursor = new Date(`${since.slice(0, 7)}-01T00:00:00.000Z`);
  const endMonth = until.slice(0, 7);
  while (true) {
    const key = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, "0")}`;
    keys.push(key);
    if (key === endMonth) break;
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return keys;
}

function instagramPostDateKey(post = {}) {
  const value = post.date || post.timestamp || post.permalinkTimestamp || post.createdAt || "";
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value);
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return String(value).slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", { timeZone: env.REPORT_TIMEZONE || "Asia/Seoul" }).format(new Date(time));
}

async function buildInstagramRangeData(sinceValue, untilValue) {
  const since = assertInstagramRangeDate(sinceValue, "since");
  const until = assertInstagramRangeDate(untilValue, "until");
  if (since > until) {
    const error = new Error("since must be before or equal to until");
    error.status = 400;
    throw error;
  }

  const monthKeys = instagramRangeMonthKeys(since, until);
  const payloads = await Promise.all(monthKeys.map((month) => buildInstagramMonthlyDataWithCache(month)));
  const posts = [];
  const seen = new Set();
  for (const payload of payloads) {
    for (const post of payload.posts || []) {
      const date = instagramPostDateKey(post);
      if (!date || date < since || date > until) continue;
      const key = post.id || post.mediaId || post.permalink || `${date}:${post.title || post.caption || posts.length}`;
      if (seen.has(key)) continue;
      seen.add(key);
      posts.push(post);
    }
  }
  const newestPayload = payloads[payloads.length - 1] || {};
  const syncedAt = payloads
    .map((payload) => payload?.syncedAt)
    .filter(Boolean)
    .sort()
    .at(-1) || null;
  return {
    since,
    until,
    source: "instagram_range_from_monthly_cache",
    partial: payloads.some(payload => payload.error || payload.cacheWarning || payload.source === "csv_required"),
    syncedAt,
    posts,
    account: newestPayload.account || emptyInstagramAccount()
  };
}

function hasMetric(value) {
  return value !== null && value !== undefined && value !== "";
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function buildInstagramMonthlyDataWithCache(month, options = {}) {
  if (!isCurrentMonth(month)) {
    const cached = await readCachedInstagramMonth(month);
    if (cached) return decorateCachedSource(cached, "instagram_csv", "past_month_cache_only");
    return pastMonthCsvRequired("instagram", month, {
      month,
      account: emptyInstagramAccount(),
      previous: {},
      posts: []
    });
  }

  if (!options.refresh) {
    const cached = await readCachedInstagramMonth(month);
    if (cached && !isEmptyInstagramMonth(cached) && !isStaleCurrentMonthCache(cached)) {
      await logInstagramDiagnostic("cache_hit_fresh", month, {
        postsScope: cached.postsScope,
        monthMediaCount: cached.monthMediaCount,
        syncedAt: cached.syncedAt
      });
      return decorateCachedSource(await normalizeInstagramFollowerDeltaTrust(cached), "instagram_graph_api", "cached_first");
    }
    if (cached && isStaleCurrentMonthCache(cached)) {
      await logInstagramDiagnostic("cache_stale_fallback_refetching", month, {
        postsScope: cached.postsScope,
        monthMediaCount: cached.monthMediaCount,
        syncedAt: cached.syncedAt
      });
    }
  }
  try {
    const fresh = await buildInstagramMonthlyData(month);
    await logInstagramDiagnostic("live_fetch_ok", month, {
      monthMediaCount: fresh.monthMediaCount,
      postsScope: fresh.postsScope
    });
    return fresh;
  } catch (error) {
    await logApiError("instagram_monthly", error, { month });
    const cached = await readCachedInstagramMonth(month);
    if (cached) {
      cached.source = `${cached.source || "instagram_graph_api"}_cached`;
      cached.cacheWarning = error.message;
      await logInstagramDiagnostic("live_fetch_failed_used_cache", month, { message: error.message });
      return cached;
    }
    await logInstagramDiagnostic("live_fetch_failed_no_cache", month, { message: error.message });
    throw error;
  }
}

// A current-month cache is only trustworthy if the last live sync actually
// found media for that month. If it fell back to showing older posts
// ("recent_media_fallback" / monthMediaCount 0), "cached_first" would
// otherwise keep serving that stale, empty-for-this-month snapshot forever,
// even after new posts are uploaded — this was the cause of July 1-6 posts
// never appearing. Treat that state as stale so a live re-fetch is retried.
function isStaleCurrentMonthCache(cached) {
  return cached?.postsScope === "recent_media_fallback" || Number(cached?.monthMediaCount || 0) === 0;
}

// Instagram 자동 동기화 스케줄러 (2026-07-08): 서버 시작 시 1회, 이후 6시간마다
// buildInstagramMonthlyDataWithCache(currentMonth(), {refresh:true})를 호출해 실제
// Graph API에서 최신 게시물을 가져와 work/instagram-<month>.json 캐시를 갱신한다.
// 실패해도 기존 on-disk 캐시는 그대로 유지된다 — buildInstagramMonthlyDataWithCache의
// catch 분기가 라이브 호출 실패 시 기존 캐시로 폴백하고 절대 파일을 지우지 않기
// 때문이다. 이 객체는 마지막 시도/성공/에러만 기록하며 /api/status에서 노출된다
// (에러 메시지는 safeErrorMessage()로 토큰/시크릿을 마스킹한 뒤에만 저장한다).
const seedingTaggedUploadScheduler = {
  intervalMs: 15 * 60 * 1000,
  running: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastError: null,
  lastMatched: 0
};

async function fetchSeedingTaggedMedia() {
  const record = await readMetaTokenRecord();
  const igId = record?.instagramBusinessAccountId || env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  if (!igId) throw new Error("INSTAGRAM_BUSINESS_ACCOUNT_ID가 없습니다.");
  return graphGetAllPages(`${igId}/tags`, {
    fields: "id,username,permalink,timestamp,media_type",
    limit: 100
  }, { maxPages: 5 });
}

async function runSeedingCandidateCheck() {
  if (env.SEEDING_CANDIDATES_ENABLED !== "true") return;
  try {
    const list=await handleSeeding("GET","/api/ai-audit/seeding/projects",null,undefined,{env});
    for(const summary of list.body.projects){
      const current=await handleSeeding("GET","/api/ai-audit/seeding/project",summary.name,undefined,{env});
      if(!candidateScheduleDue(current.body.project))continue;
      const record=await readMetaTokenRecord();
      try { await runCandidateResearch(summary.name,{env,token:record?.accessToken||env.META_ACCESS_TOKEN,igId:record?.instagramBusinessAccountId||env.INSTAGRAM_BUSINESS_ACCOUNT_ID,graphVersion:env.GRAPH_VERSION||"v25.0",load:async name=>(await handleSeeding("GET","/api/ai-audit/seeding/project",name,undefined,{env})).body,mutate:(name,version,fn)=>mutateSeedingCandidates(name,version,fn,{env})}); }catch{ /* Stored run remains authoritative; no automatic retry. */ }
    }
  }catch{ /* No tokens, search responses or personal data in scheduler logs. */ }
}

async function runSeedingTaggedUploadSync() {
  if (seedingTaggedUploadScheduler.running) return;
  seedingTaggedUploadScheduler.running = true;
  seedingTaggedUploadScheduler.lastAttemptAt = new Date().toISOString();
  try {
    const list = await handleSeeding("GET", "/api/ai-audit/seeding/projects", null, undefined, { env });
    const details = [];
    for (const project of list.body?.projects || []) {
      const result = await handleSeeding("GET", "/api/ai-audit/seeding/project", project.name, undefined, { env });
      if (result.status === 200) details.push(result.body);
    }
    const taggedMedia = await fetchSeedingTaggedMedia();
    const checkedAt = new Date().toISOString();
    const plans = buildTaggedUploadPlans(details, taggedMedia, checkedAt);
    let matched = 0;
    for (const plan of plans) {
      const result = await handleSeeding("PUT", "/api/ai-audit/seeding/project", plan.name, { version: plan.version, operations: plan.operations }, { env });
      if (result.status === 409) continue;
      if (result.status !== 200) throw new Error(`seeding tagged sync failed: ${result.status}`);
      matched += plan.operations.length;
    }
    seedingTaggedUploadScheduler.lastMatched = matched;
    seedingTaggedUploadScheduler.lastSuccessAt = checkedAt;
    seedingTaggedUploadScheduler.lastError = null;
  } catch (error) {
    seedingTaggedUploadScheduler.lastError = safeErrorMessage(error);
    await logApiError("seeding_tagged_upload_sync", error, {});
  } finally {
    seedingTaggedUploadScheduler.running = false;
  }
}

const instagramSyncScheduler = {
  intervalMs: 6 * 60 * 60 * 1000, // 6시간
  running: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastError: null
};

async function runInstagramBackgroundSync() {
  if (instagramSyncScheduler.running) return;
  instagramSyncScheduler.running = true;
  instagramSyncScheduler.lastAttemptAt = new Date().toISOString();
  const month = currentMonth();
  try {
    const result = await buildInstagramMonthlyDataWithCache(month, { refresh: true });
    if (result?.cacheWarning) {
      // 라이브 Graph API 호출은 실패했지만 기존 캐시로 안전하게 폴백된 상태.
      instagramSyncScheduler.lastError = safeErrorMessage({ message: result.cacheWarning });
      await logInstagramDiagnostic("background_sync_fallback_cache", month, {
        message: instagramSyncScheduler.lastError
      });
    } else {
      instagramSyncScheduler.lastError = null;
      instagramSyncScheduler.lastSuccessAt = new Date().toISOString();
      await logInstagramDiagnostic("background_sync_ok", month, {
        monthMediaCount: result?.monthMediaCount,
        postsScope: result?.postsScope
      });
    }
  } catch (error) {
    // 캐시조차 없는 완전 실패인 경우에만 여기로 온다 — 이 경우도 기존 파일을 지우지
    // 않으므로 다음 페이지 로드는 여전히 이전 상태(빈 화면이 아니라 마지막 성공 캐시가
    // 있었다면 그 캐시)를 그대로 보여준다.
    instagramSyncScheduler.lastError = safeErrorMessage(error);
    await logApiError("instagram_background_sync", error, { month });
  } finally {
    instagramSyncScheduler.running = false;
  }
}

// Daily 10:xx KST follower snapshot into the same store the weekly report reads. The weekly
// delta needs a snapshot from 7 days earlier (±2h); before this it was captured only by the
// Tuesday report itself, so one failed week left the next week's delta N/A.
const instagramFollowerSnapshotScheduler = { intervalMs: 15 * 60 * 1000, lastDate: null, lastError: null };

async function runInstagramDailyFollowerSnapshot() {
  const now = new Date();
  if (now.getUTCHours() !== 1) return; // KST = UTC+9, so 10:00-10:59 KST
  const day = seoulDateKey(now);
  const igId = env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  if (!igId || instagramFollowerSnapshotScheduler.lastDate === day) return;
  try {
    const identity = await graphGet(igId, { fields: "id,followers_count" });
    const snapshot = await captureWeeklyFollowers(join(workDir, "instagram-weekly-followers.json"), { accountId: igId, followers: identity.followers_count, capturedAt: now.toISOString() });
    if (!snapshot.current) throw new Error(snapshot.reason);
    instagramFollowerSnapshotScheduler.lastDate = day;
    instagramFollowerSnapshotScheduler.lastError = null;
  } catch (error) {
    instagramFollowerSnapshotScheduler.lastError = safeErrorMessage(error);
    await logApiError("instagram_daily_follower_snapshot", error, {});
  }
}

// Naver Search Ads Weekly Report: same in-process poll-and-check pattern as
// instagramSyncScheduler above (no Render Cron / external scheduler exists in this
// project — see render.yaml, only a single web service is defined). Polling every 15
// minutes only ever costs a Date check; the actual Naver fetch only runs once
// isWeeklyNaverReportDue() confirms it's Tuesday 10:00-10:59 KST AND this week's report
// (keyed by its `since` date) hasn't already been generated.
// ECOUNT product master auto-sync (ECOUNT_AUTO_SYNC=on, daily 04:00 KST). The job is the same runner
// as the "ECOUNT 상품 최신화" button and the .command file: one file lock, local sync, Production
// upload, Production pending refresh (NEW-only, enforced server-side) and Production verification.
// Status (attempt/success dates) lives in WORK_DIR so restarts never repeat a day's attempt.
export function createProductionEcountAutoSync({ workDir, runPublish, refreshSourcing, now = () => new Date() }) {
  let published = null;
  const autoSync = createEcountAutoSync({
    workDir,
    now,
    sync: async () => {
      published = null;
      const { result } = await runPublish();
      if (!result?.ok) {
        const reason = result?.error || result?.onboarding?.error || (result?.verification?.failures || []).join("; ") || "unknown error";
        throw new Error(`${result?.stage || "start"}: ${reason}`);
      }
      published = result;
      return { productCount: result.productMaster?.totalProducts ?? null, productPagination: { pageCount: result.productMaster?.pageCount ?? null, duplicateCount: result.productMaster?.duplicateCount ?? null } };
    },
    // Onboarding already ran on Production inside the runner; this only reports it.
    onboard: async () => {
      const onboarding = published?.onboarding || {};
      return {
        approvedCount: onboarding.approved?.length ?? 0,
        approved: (onboarding.approved || []).map((entry) => ({ brandCode: entry.brandCode ?? null, brandName: entry.brandName ?? null })),
        error: onboarding.failed?.length ? onboarding.failed.map((entry) => `${entry.id}: ${entry.error}`).join("; ").slice(0, 500) : null
      };
    },
    refreshSourcing
  });
  // A full ECOUNT product sync already ran today (button, .command or an earlier run): the product
  // master's fetchedAt is the evidence every path shares, so the scheduler does not repeat the day.
  // The button stays available for an intentional refresh at any time.
  async function productMasterSyncedOn(day) {
    try {
      const { fetchedAt } = JSON.parse(await readFile(join(workDir, PRODUCT_MASTER_FILE), "utf8"));
      return Boolean(fetchedAt) && ecountKstDateKey(new Date(fetchedAt)) === day;
    } catch (error) {
      if (error?.code === "ENOENT") return false;
      throw error;
    }
  }
  async function check() {
    const at = now();
    if (!isEcountAutoSyncDue(at, await readEcountAutoSyncStatus(workDir))) return { ok: false, skipped: "not-due" };
    if (await productMasterSyncedOn(ecountKstDateKey(at))) return { ok: false, skipped: "synced-today" };
    return autoSync.run();
  }
  async function getStatus() {
    const status = await autoSync.getStatus();
    const today = ecountKstDateKey(now());
    if (status.lastAttemptDate === today || !(await productMasterSyncedOn(today))) return status;
    return { ...status, syncedTodayBy: "product-master", nextScheduledAt: nextEcountAutoSyncAt(now(), { lastAttemptDate: today }) };
  }
  return { run: autoSync.run, check, getStatus };
}

// The Production runner always works on <repo>/work with the repo .env (ECOUNT and Render
// credentials). A server started on any other WORK_DIR (tests, scratch copies) is not that
// runtime, so it must never start the runner: no scheduler, no button, no forced run.
export const ECOUNT_RUNNER_WORK_DIR = join(dirname(fileURLToPath(import.meta.url)), "work");
export const isCanonicalEcountRuntime = (dir) => resolve(dir) === resolve(ECOUNT_RUNNER_WORK_DIR);
const ecountRunnerAllowed = isCanonicalEcountRuntime(workDir);
const runEcountRunner = async (options) => {
  if (!ecountRunnerAllowed) throw new Error(`non-canonical runtime (WORK_DIR ${workDir}): ECOUNT/Production runner disabled`);
  return (await import("./scripts/run-ecount-product-sync-and-publish.mjs")).runEcountProductSyncFromEnv(options);
};

// Unattended 04:00 run: products, stock and upload as before; new brands are detected and stay PENDING
// until a person reviews them. Only brands named by a reviewed ECOUNT alias row (#110) still onboard unattended.
const ecountAutoSync = createProductionEcountAutoSync({
  workDir,
  runPublish: () => runEcountRunner({ autoApprove: "reviewed-aliases", log: (line) => console.log(`[ECOUNT_AUTO_SYNC] ${line}`) }),
  refreshSourcing: () => refreshBrandSourcingMaster(workDir)
});

const ecountAutoSyncConfigured = env.ECOUNT_AUTO_SYNC === "on";
const ecountAutoSyncEnabled = ecountAutoSyncConfigured && ecountRunnerAllowed;

// Marketing OS "ECOUNT 상품 최신화" button → this route on the office Mac's local server.
// Disabled on Render (no fallback that lets Render call ECOUNT); see scripts/local-ecount-helper.mjs.
const localEcountProductSync = createLocalEcountProductSyncRoute({
  enabled: !env.RENDER && ecountRunnerAllowed,
  allowedOrigins: [`http://127.0.0.1:${port}`, `http://localhost:${port}`, (env.RENDER_DASHBOARD_URL || "https://samplas-marketing-os.onrender.com").replace(/\/$/, "")],
  run: (options) => runEcountRunner(options)
});

// Read-only view: credential presence is reported as booleans only, never values.
async function ecountAutoSyncStatus() {
  return { ...(await ecountAutoSync.getStatus()), enabled: ecountAutoSyncEnabled, configured: ecountAutoSyncConfigured, canonicalRuntime: ecountRunnerAllowed, credentialsConfigured: ECOUNT_REQUIRED_ENV_KEYS.every((key) => Boolean(env[key])) };
}

async function runEcountAutoSyncCheck() {
  try {
    const result = await ecountAutoSync.check();
    if (result.ok) console.log(`[ECOUNT_AUTO_SYNC] products ${result.status.lastProductCount}, onboarded ${result.status.lastOnboardingApprovedCount}`);
    else if (result.error) await logApiError("ecount_auto_sync", new Error(result.error), {});
  } catch (error) {
    await logApiError("ecount_auto_sync", error, {});
  }
}

// NEW BRANDS (read-only): onboarding date = pending queue approvedAt; policy via the
// existing commercial-policy route so precedence (explicit > sourcing default) is unchanged.
// Cafe24 products of one brand. Production calls Cafe24 directly with the brand_code filter;
// a local server goes through the proxy (Production) route above. Every returned product
// must carry that brand_code, otherwise the filter was not applied and nothing is counted.
const cafe24BrandProductsCache = new Map();
// variantsFor: product_nos that also get per-option stock (one Cafe24 variants call each, not cached).
async function fetchCafe24BrandProducts(brandCode, { variantsFor = [] } = {}) {
  if (variantsFor.length && env.CAFE24_PROXY_BASE_URL) {
    const response = await fetch(`${env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "")}/api/cafe24/brand-products?brand_code=${encodeURIComponent(brandCode)}&include=variants&product_nos=${variantsFor.join(",")}`, { headers: cafe24ProxyHeaders() });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.ok) throw Object.assign(new Error(body.error || `Cafe24 brand products proxy error ${response.status}`), { status: response.status });
    if ((body.products || []).some((p) => p.brand_code !== brandCode)) throw new Error("Cafe24 brand_code filter was not applied");
    return body.products || [];
  }
  if (variantsFor.length) return attachVariants(await fetchCafe24BrandProducts(brandCode), variantsFor, fetchCafe24ProductVariantsWithInventory);
  const cached = cafe24BrandProductsCache.get(brandCode);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.products;
  let products = [];
  if (env.CAFE24_PROXY_BASE_URL) {
    const response = await fetch(`${env.CAFE24_PROXY_BASE_URL.replace(/\/$/, "")}/api/cafe24/brand-products?brand_code=${encodeURIComponent(brandCode)}`, { headers: cafe24ProxyHeaders() });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.ok) throw Object.assign(new Error(body.error || `Cafe24 brand products proxy error ${response.status}`), { status: response.status });
    products = body.products || [];
  } else {
    for (let offset = 0; offset < 1000; offset += 100) {
      const url = new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin/products`);
      url.searchParams.set("brand_code", brandCode);
      url.searchParams.set("limit", "100");
      url.searchParams.set("offset", String(offset));
      const body = await cafe24FetchJson(url);
      if (body.error) throw body.error;
      const page = (body.products || []).map(projectBrandProduct);
      products.push(...page);
      if (page.length < 100) break;
    }
  }
  if (products.some((p) => p.brand_code !== brandCode)) throw new Error("Cafe24 brand_code filter was not applied");
  cafe24BrandProductsCache.set(brandCode, { at: Date.now(), products });
  return products;
}

async function buildNewBrandsResponse(asOf = new Date(), { coverage = false } = {}) {
  const [master, sourcing, queue] = await Promise.all([readBrandMasterFile(), readBrandSourcingMaster(), readPendingBrands(workDir)]);
  const policies = new Map();
  for (const brandCode of onboardingDates(queue).keys()) {
    const capture = capturingResponse();
    await handleIntelligenceRequest({ method: "GET", url: `/api/intelligence/commercial-policy?brand_code=${encodeURIComponent(brandCode)}`, headers: { host: "internal" } }, capture);
    policies.set(brandCode, { status: capture.body?.policy_status ?? null, discountPercent: capture.body?.effective_policy?.effective_discount_percent ?? null });
  }
  const brands = master.brands.map((brand) => ({ ...brand, sourcing_type: sourcing.get(brand.brand_code) || null }));
  const result = buildNewBrands({ brands, queue, asOf, policies });
  if (!coverage) return result;
  const cafe24ByCode = new Map();
  for (const brand of result.brands) {
    try { cafe24ByCode.set(brand.brandCode, summarizeCafe24Products(await fetchCafe24BrandProducts(brand.brandCode), brand.brandCode)); }
    catch (error) { cafe24ByCode.set(brand.brandCode, { error: safeErrorMessage(error) }); }
  }
  const needsNaver = [...cafe24ByCode.values()].some((c) => c.hasSellableProducts);
  const naverIndex = needsNaver ? await fetchNaverAdgroupIndex() : { ok: false, adgroups: [], error: "not needed" };
  const aliasesByCode = new Map(master.brands.map((b) => [b.brand_code, b.name_aliases || []]));
  return attachCoverage(result, { cafe24ByCode, naverIndex, aliasesByCode });
}

async function runOfficialReport(request, now = new Date(), scheduled = false) {
  const result = await publishOfficialReport(request, {
    env, now, scheduled,
    fetchers: {
      naver: fetchNaverAdsPerformanceForWeeklyReport,
      naverWeeklyAttribution: query => readNaverAttributionReport({ ...query, refresh: true }),
      naverMonthlyAttribution: query => readNaverAttributionReport({ ...query, refresh: true }),
      instagram: buildInstagramRangeDataForWeeklyReport,
      meta: {
        fetchByLevel: buildMetaAdsSummaryForWeeklyReport,
        fetchActualOrders: fetchCafe24ActualOrdersForWeeklyReport,
        fetchActualAnalytics: fetchCafe24AnalyticsForWeeklyReport,
        fetchAccountTotals: fetchMetaAccountTotalsForWeeklyReport,
        fetchAttribution: fetchMetaAttributionForWeeklyReport,
        fetchRefundOrders: fetchCafe24OrdersForRefundTracking,
        fetchItemPayments: fetchCafe24ItemPaymentsForWeeklyReport,
        fetchMetaProducts: fetchMetaProductsForWeeklyReport,
        fetchAdTracking: fetchMetaAdTrackingForWeeklyReport,
        fetchCustomerTypes: fetchMetaOrderCustomerTypes
      }
    }
  });
  if (result.warning) console.warn("[OFFICIAL_REPORT]", result.platform, result.since, result.warning);
  return result;
}

const monthlyReportState = new Map();
async function runMonthlyReportCheck() {
  const now = new Date();
  const period = dueMonthlyReport(now);
  if (!period || (!isDropboxConfigured(env) && env.RENDER !== "true")) return;
  await Promise.all(reportPlatforms.map(async platform => {
    const state = monthlyReportState.get(platform);
    if (state?.running || state?.since === period.since) return;
    monthlyReportState.set(platform, { running: true });
    try {
      const result = await runOfficialReport({ platform, ...period }, now, true);
      if (!result.ok) throw new Error(result.error);
      if (!result.warning) monthlyReportState.set(platform, { since: period.since });
      console.log("[MONTHLY_REPORT] saved", result.filePath);
    } catch (error) {
      await logApiError(`${platform}_monthly_report`, error, period);
    } finally {
      if (monthlyReportState.get(platform)?.running) monthlyReportState.delete(platform);
    }
  }));
}

// Last failed attempt of a Tuesday window: the reason goes beside the reports as
// <PREFIX>_<since>_<until>_FAILED.txt so a missing week is never silent. Add-only; never throws.
async function uploadWeeklyFailureNotice({ platform, prefix, tag, destination, now, error }) {
  if (destination?.mode !== "dropbox" || !destination.dir) return;
  const { since, until } = previousTuesdayToMondayRange(seoulDateKey(now));
  try {
    const saved = await saveWeeklyFailureNoticeToDropbox({
      targetPath: `${destination.dir.replace(/\/+$/, "")}/${prefix}_${since}_${until}_FAILED.txt`,
      text: weeklyFailureNoticeText({ platform, since, until, error, at: now.toISOString() }),
      env
    });
    if (saved.published) return;
    console.log(`[${tag}] failure notice ${saved.uploaded ? "saved" : "already exists"} ${saved.filePath}`);
  } catch (noticeError) {
    await logApiError(`${platform}_weekly_failure_notice`, noticeError, { since, until });
  }
}

// Naver/Instagram poll every 15 minutes inside 10:00-10:59 KST, so exactly one poll lands in 10:45-10:59.
// ponytail: a restart after 10:45 skips the notice for that week; persist attempt state if that matters.
const isLastWeeklyPoll = (now) => now.getUTCMinutes() >= 45;

const naverWeeklyReportScheduler = {
  intervalMs: 15 * 60 * 1000, // 15분
  running: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastRunSinceKey: null,
  lastUploadedReport: null,
  lastError: null
};

// Thin GET-only wrapper around the already-imported, already read-only Phase 1 route —
// no new Naver client, no new auth, no write capability (fetchNaverAdsReadOnly() inside
// intelligence-service.mjs only allows /ncc/campaigns and /stats).
async function fetchNaverAdsPerformanceForWeeklyReport(since, until) {
  const url = new URL(`http://internal/api/intelligence/naver/ads/performance?since=${since}&until=${until}`);
  const capture = capturingResponse();
  await handleNaverAdsReadOnlyRoute("performance", url, capture);
  const base = capture.body;
  if (!base?.ok) return base;
  const enrichment = await fetchNaverWeeklyEnrichment(since, until).catch(() => ({ adgroups: { available: false, reason: '광고그룹·검색 수요 조회 실패' }, searchDemand: { available: false, reason: '검색 수요 조회 실패', top10: [], rising5: [] } }));
  return { ...base, ...enrichment };
}

async function runNaverWeeklyReportCheck() {
  if (naverWeeklyReportScheduler.running) return;
  const now = new Date();
  if (!isWeeklyNaverReportDue(now, naverWeeklyReportScheduler.lastRunSinceKey)) return;
  naverWeeklyReportScheduler.running = true;
  naverWeeklyReportScheduler.lastAttemptAt = now.toISOString();
  let destination = null, failed = false;
  try {
    // Production (Dropbox credentials configured) uploads to Dropbox; Local (no Dropbox
    // credentials at all) keeps writing to NAVER_ADS_WEEKLY_REPORT_DIR exactly as before —
    // same fetch/model/workbook pipeline either way, only the final "save" step differs.
    // A PARTIALLY configured Dropbox (1-2 of the 3 vars set) must never silently fall
    // back to local — that would mean writing the report to Render's own disk instead of
    // Dropbox while still reporting success. Throwing here reuses the existing catch
    // block below for all the "don't mark this week complete" bookkeeping, and happens
    // before generateWeeklyNaverAdsReport is ever called, so neither a Dropbox upload nor
    // a local write is attempted in this state.
    destination = { ...resolveWeeklyReportDestination(env), dir: dropboxWeeklyReportDir(env) };
    if (destination.mode === "misconfigured") {
      throw new Error(`Dropbox is partially configured — missing: ${destination.missing.join(", ")}. Refusing to fall back to local storage.`);
    }
    const result = destination.mode === "dropbox" || env.RENDER === "true"
      ? await runOfficialReport({ platform: "naver", ...dueWeeklyPeriod(now) }, now, true)
      : await generateWeeklyNaverAdsReport({
      referenceDateKey: seoulDateKey(),
      fetchPerformance: fetchNaverAdsPerformanceForWeeklyReport,
      fetchAttribution: query => readNaverAttributionReport({ ...query, refresh: true }),
      // Pass this file's own already-loaded env (merges .env + process.env) so a
      // .env-only NAVER_ADS_WEEKLY_REPORT_DIR is honored the same way manual CLI runs
      // honor it — both paths must resolve the exact same output directory.
      env
    });
    if (result.ok) {
      // Only reached if saveReport actually resolved (a Dropbox auth/upload/network
      // failure throws inside generateWeeklyNaverAdsReport and lands in the catch below
      // instead) — so this week is marked complete only once the report is durably
      // saved, whether that means "uploaded now" or "already existed in Dropbox from an
      // earlier attempt" (uploaded:false, alreadyExists:true is still a success).
      naverWeeklyReportScheduler.lastRunSinceKey = result.warning ? null : result.since;
      naverWeeklyReportScheduler.lastSuccessAt = new Date().toISOString();
      naverWeeklyReportScheduler.lastUploadedReport = result.filePath;
      naverWeeklyReportScheduler.lastError = null;
      console.log(`[NAVER_ADS_WEEKLY_REPORT] saved ${result.filePath}`);
    } else {
      // Does not mark lastRunSinceKey — an unavailable-credentials/data week should be
      // retried on the next poll within the same Tuesday 10:00-10:59 KST window rather
      // than being silently skipped for the whole week. Persisted like a thrown error so
      // the reason survives a restart.
      naverWeeklyReportScheduler.lastError = result.error;
      failed = true;
      await logApiError("naver_weekly_report", new Error(result.error), { since: result.since, until: result.until });
    }
  } catch (error) {
    naverWeeklyReportScheduler.lastError = safeErrorMessage(error);
    failed = true;
    await logApiError("naver_weekly_report", error, {});
  } finally {
    if (failed) {
      const last = isLastWeeklyPoll(now);
      console.log(`[NAVER_ADS_WEEKLY_REPORT] attempt at ${now.toISOString()} failed: ${naverWeeklyReportScheduler.lastError}; ${last ? "no retry left this week" : "next poll in 15 minutes"}`);
      if (last) await uploadWeeklyFailureNotice({ platform: "naver", prefix: "NAVER_ADS_WEEKLY", tag: "NAVER_ADS_WEEKLY_REPORT", destination, now, error: naverWeeklyReportScheduler.lastError });
    }
    naverWeeklyReportScheduler.running = false;
  }
}

// ---------------------------------------------------------------------------
// Meta Ads Weekly Report scheduler — same Tuesday 10:00-10:59 KST poll pattern as
// naverWeeklyReportScheduler above (isWeeklyNaverReportDue's predicate is 100% generic
// despite its name — date math only, no Naver-specific data — so it's reused directly
// rather than duplicated). Fully isolated: its own state object, its own try/catch, its
// own setInterval registration, so a Meta failure can never block Naver or Instagram and
// vice versa. The Naver scheduler itself is untouched above this comment.
// ---------------------------------------------------------------------------

const metaWeeklyReportScheduler = {
  intervalMs: 60 * 1000,
  running: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastRunSinceKey: null,
  lastUploadedReport: null,
  lastError: null,
  attemptedSlotKey: null,
  nextRetryAt: null
};
// One attempt per 15-minute slot starting 10:00 / 10:15 / 10:30 KST; none from 10:45.
// ponytail: slot memory is per process; a restart inside a slot allows one more attempt there
// (the issued manifest still blocks a second upload). Persist it if restarts become common.
const META_WEEKLY_RETRY_SLOTS = 3;

// Thin adapter: reuses the existing buildMetaAdsSummaryWithCache (backing the existing
// /api/meta-ads/summary route) as-is, only reshaping exceptions into {ok:false, error}
// so the weekly report model can treat a failed level fetch the same as Naver treats an
// unavailable Naver fetch. No new ad-metric math.
// Copy a cache file aside before a report refresh overwrites it, so the replaced snapshot stays auditable.
async function backupMetaAdsCacheFile(level, since, until) {
  const file = join(workDir, metaAdsCacheFileName(metaAdsLevel(level), since, until));
  if (!existsSync(file)) return null;
  const dir = join(workDir, "cache-backups", "meta-ads", new Date().toISOString().replace(/[:.]/g, "-"));
  await mkdir(dir, { recursive: true });
  const target = join(dir, metaAdsCacheFileName(metaAdsLevel(level), since, until));
  await writeFile(target, await readFile(file));
  return target;
}

export async function buildMetaAdsSummaryForWeeklyReport(since, until, level) {
  try {
    let data = await buildMetaAdsSummaryWithCache(since, until, { level });
    // Every level is re-read live unless its cache was captured after the period settled, so campaign, ad set and
    // ad totals share one query time. A refresh that falls back to the old cache stays non-COMPLETE below.
    let refreshedFrom = null;
    if (data?.cacheMode && !metaReportCacheSettled(data.syncedAt, until)) {
      refreshedFrom = { syncedAt: data.syncedAt || null, backup: await backupMetaAdsCacheFile(level, since, until) };
      data = await buildMetaAdsSummaryWithCache(since, until, { level, refresh: true });
    }
    const coverage = metaWeeklyCoverage(data, {since,until,level});
    return { source:data.source, syncedAt:data.syncedAt, refreshedFrom, since:data.since, until:data.until, level:data.level, cacheMode:data.cacheMode, cacheAgeMs:data.cacheAgeMs, ttlMs:data.ttlMs, coverage, completeness: coverage.completeness, rows: data.rows || data.campaigns || data.adsets || data.ads || [], totals: data.totals || summarizeMetaAdsRows(data.rows || []) };
  } catch (error) {
    return { ok: false, error: safeErrorMessage(error), completeness:'UNAVAILABLE', coverage:{kind:'meta_insights',scope:{since,until,level},completeness:'UNAVAILABLE',reasons:['INSIGHTS_REQUEST_FAILED']} };
  }
}

// Fresh (never cached) account-level insights used only to verify omitted per-row action values.
export async function fetchMetaAccountTotalsForWeeklyReport(since, until) {
  const scope = { since, until };
  try {
    const adAccountId = cleanAdAccountId();
    if (!adAccountId) throw new Error("META_AD_ACCOUNT_ID missing");
    const body = await graphGet(`${adAccountId}/insights`, {
      fields: "spend,impressions,clicks,actions,action_values",
      level: "account",
      time_range: JSON.stringify({ since, until }),
      limit: 2
    });
    const row = Array.isArray(body?.data) ? body.data[0] : null;
    return metaAccountTotalsCoverage(body, scope, row ? { spend: row.spend, impressions: row.impressions, clicks: row.clicks, purchases: actionValue(row.actions, "purchase"), purchaseValue: actionValue(row.action_values, "purchase") } : null);
  } catch {
    return { kind: "meta_account_totals", scope, completeness: "UNAVAILABLE", reasons: ["ACCOUNT_REQUEST_FAILED"], observed: {}, totals: null };
  }
}

// Ad-level purchases split into 7-day click and 1-day view attribution (fresh, uncached, GET only).
// The default weekly query is untouched; the report checks that click + view add back up to it.
export async function fetchMetaAttributionForWeeklyReport(since, until) {
  const scope = { since, until };
  try {
    const adAccountId = cleanAdAccountId();
    if (!adAccountId) throw new Error("META_AD_ACCOUNT_ID missing");
    let body = await graphGet(`${adAccountId}/insights`, {
      fields: "ad_id,actions,action_values",
      level: "ad",
      time_range: JSON.stringify(scope),
      action_attribution_windows: JSON.stringify(["7d_click", "1d_view"]),
      limit: 200
    });
    const rows = [...(body.data || [])];
    for (let pages = 1; body.paging?.next; pages += 1) {
      if (pages >= 20) throw new Error("PAGE_LIMIT");
      body = await graphGetRawUrl(body.paging.next);
      rows.push(...(body.data || []));
    }
    // Same entry actionValue() reads: the first purchase or pixel-purchase action.
    const entry = items => (items || []).find(item => ["purchase", "offsite_conversion.fb_pixel_purchase"].includes(item.action_type));
    const ads = {}, totals = { click: { purchases: 0, value: 0 }, view: { purchases: 0, value: 0 } };
    for (const row of rows) {
      const a = entry(row.actions), v = entry(row.action_values);
      const split = { click: { purchases: Number(a?.["7d_click"] || 0), value: Number(v?.["7d_click"] || 0) }, view: { purchases: Number(a?.["1d_view"] || 0), value: Number(v?.["1d_view"] || 0) } };
      ads[row.ad_id] = split;
      for (const k of ["click", "view"]) { totals[k].purchases += split[k].purchases; totals[k].value += split[k].value; }
    }
    return { kind: "meta_attribution_split", scope, windows: ["7d_click", "1d_view"], completeness: "COMPLETE", reasons: [], ads, totals };
  } catch {
    return { kind: "meta_attribution_split", scope, completeness: "UNAVAILABLE", reasons: ["ATTRIBUTION_REQUEST_FAILED"], ads: {}, totals: null };
  }
}

// Direct (never cached) Admin Orders for one issued week, used only to re-read issued orders for refunds.
export async function fetchCafe24OrdersForRefundTracking(since, until) {
  return cafe24GetOrders(since, until, { limit: 1000, strictOrders: true });
}

// Supplemental reporting reads never refresh tokens or enrich/write the product registry.
export async function fetchCafe24ItemPaymentsForWeeklyReport(since, until, {actualOrders} = {}) {
  // Same order basis as the trace: pay-date orders when present, else the legacy order-date list.
  const paid=actualOrders?.paymentOrders,payDate=paid?.dateType==='pay_date'&&Array.isArray(paid.orders);
  const orders=payDate?paid.orders:actualOrders?.analyticsOrders;
  if(!Array.isArray(orders)||(payDate?paid.coverage?.completeness!=='COMPLETE':!actualOrders.analyticsOrdersComplete))return {completeness:'UNAVAILABLE',rows:[],errors:[{reason:'ALL_ORDERS_UNVERIFIED'}]};
  const codes=orders.flatMap(o=>cafe24OrderItems(o).map(i=>i.order_item_code)).filter(Boolean);
  if(codes.length>1000)return {completeness:'UNAVAILABLE',rows:[],errors:[{reason:'ITEM_PAYMENT_LIMIT'}]};
  const token=await readCafe24TokenRecord();
  if(!token||token.status!=='active'||!token.accessToken||!Number.isFinite(Date.parse(token.expiresAt))||Date.parse(token.expiresAt)-Date.now()<5*60000)return {completeness:'UNAVAILABLE',rows:[],errors:[{reason:'TOKEN_REFRESH_PROHIBITED'}]};
  return fetchWeeklyItemPayments({codes,get:async(path,params)=>{
    const url=new URL(`https://${env.CAFE24_MALL_ID}.cafe24api.com/api/v2/admin${path}`);
    for(const [key,value]of Object.entries(params))url.searchParams.set(key,value);
    // Use the OAuth app's default version: synthetic Orders floor and obsolete defaults are rejected.
    const response=await fetch(url,{method:'GET',headers:{Authorization:`Bearer ${token.accessToken}`},signal:AbortSignal.timeout(20000)});
    const body=await response.json();
    return response.ok?body:{error:{code:response.status,message:body?.error?.message||''}};
  }});
}

export async function fetchMetaProductsForWeeklyReport(since, until) {
  const rows=await fetchMetaProductBreakdownRows(cleanAdAccountId(),since,until,'ad',{requireComplete:true});
  return {rows:rows.filter(row=>actionValue(row.actions,'purchase')>0),observedRows:rows.length,completeness:'COMPLETE'};
}

// call_to_action carries the link (and its UTM) for ads built on an existing Instagram post with a CTA button;
// without it such ads read as UTM-less (2026-11-27 REELS POST | PAPARAZZI case). Same fields as the integrity reader.
export async function fetchMetaAdTrackingForWeeklyReport(since, until, {ads=[]} = {}) {
  const ids=[...new Set(ads.map(ad=>ad.adId).filter(Boolean))],rows=[];
  for(let i=0;i<ids.length;i+=100){
    const body=await graphGet('',{ids:ids.slice(i,i+100).join(','),fields:`id,name,creative{${LANDING_CREATIVE_FIELDS},call_to_action}`});
    for(const id of ids.slice(i,i+100)){if(!body[id]?.id)throw new Error('META_WEEKLY_AD_TRACKING_INCOMPLETE');rows.push(body[id]);}
  }
  return {rows,completeness:'COMPLETE'};
}

// Query provenance is internal metadata; never fabricate Cafe24 response fields.
const META_WEEKLY_TRACKING_CODES = ['meta_meantime_look', 'meta_ssage', 'meta_adv_catalog', 'meta_adv_image', 'meta_adv_video'];
export async function fetchCafe24ActualOrdersForWeeklyReport(since, until, { includeAnalyticsOrders = false, officialReport = false } = {}) {
  const limit = officialReport ? 1000 : 500;
  const orders = [], trackingQueries = [];
  for (const code of META_WEEKLY_TRACKING_CODES) {
    try {
      const result = await fetchCafe24Orders(since, until, { limit, inflowPath: code, weeklyMetaTracking: true, officialReport });
      if (!result || result.error || result.ok === false || result.source !== 'cafe24_admin_api_inflow' || !Array.isArray(result.orders) || result.orders.some(order => !order || typeof order !== 'object')) throw new Error('Incomplete query result');
      const complete = result.orders.length < limit;
      trackingQueries.push({ code, ok: true, complete, count: result.orders.length, coverage:result.coverage });
      orders.push(...result.orders.map(order => ({ ...order, _metaTrackingCode: code })));
    } catch {
      // No raw API error, headers, or order payload in report/log metadata.
      trackingQueries.push({ code, ok: false, complete: false });
    }
  }
  const result = { source: 'cafe24_inflow_queries', orders, trackingQueries };
  if (includeAnalyticsOrders) {
    // Independent online total: no inflow filter and no dependency on tracking-query success.
    result.paymentOrders = { ok: false, dateType: "pay_date", queriedAt: new Date().toISOString(), coverage: {completeness:"UNAVAILABLE"} };
    try {
      const paid = await cafe24GetOrders(since, until, { limit: 1000, strictOrders: true, dateType: "pay_date" });
      result.paymentOrders = { ...paid, dateType: "pay_date", queriedAt: new Date().toISOString() };
    } catch { /* Keep unknown amounts unknown; do not use the general cache. */ }
    result.analyticsOrders = [];
    result.analyticsOrdersComplete = false;
    result.analyticsOrdersCoverage = {completeness:'UNAVAILABLE',reasons:['GENERAL_ORDERS_NOT_AVAILABLE']};
    try {
      if (!trackingQueries.every(query => query.ok && query.complete)) throw new Error('Incomplete weekly tracking coverage.');
      // Reuse the direct Orders reader for the same bounded period, without a ghost filter.
      // The weekly guard above has already validated the period. Never use a cached fallback.
      const body = await cafe24GetOrders(since, until, { limit, strictOrders: true });
      result.analyticsOrdersCoverage = body?.coverage || {completeness:'UNKNOWN',reasons:['ORDERS_COVERAGE_NOT_RECORDED']};
      if (Array.isArray(body?.orders) && !body.error && body.orders.length < limit) {
        result.analyticsOrders = body.orders;
        result.analyticsOrdersComplete = true;
      }
    } catch { /* Coverage remains explicitly unavailable. */ }
  }
  result.coverage = combineWeeklyCoverage([...trackingQueries.map(q=>q.ok?q.coverage:{completeness:'UNAVAILABLE',reasons:['INFLOW_QUERY_FAILED']}), ...(includeAnalyticsOrders?[result.analyticsOrdersCoverage]:[])],{since,until});
  return result;
}

// Preserve Analytics acquisition context through the existing reader; it never
// supplies actual products or paid amounts, nor repairs failed inflow queries.
export async function fetchCafe24AnalyticsForWeeklyReport(since, until) {
  return fetchCafe24AnalyticsOrderDetails({ startDate: since, endDate: until });
}

async function fetchMetaOrderCustomerTypes(since, until, { actualOrders } = {}) {
  const orders = actualOrders?.paymentOrders?.orders || actualOrders?.analyticsOrders || [];
  if (!orders.length) return {};
  const crm = await import("./scripts/crm-analytics.mjs");
  const dataset = await crm.cachedCrmDataset({ workDir, snapshotDirs: [join(workDir, "tracking-test")] });
  return crm.crmAttributionCustomerTypes(dataset, orders.map(order => String(order.order_id)));
}

const metaCafe24AttributionInFlight = new Map();
async function loadMetaCafe24Attribution(since, until) {
  const key = `${since}_${until}`;
  if (metaCafe24AttributionInFlight.has(key)) return metaCafe24AttributionInFlight.get(key);
  const pending = (async () => {
    const [levels, actualOrders, analytics] = await Promise.all([
      fetchAllMetaLevels(since, until, buildMetaAdsSummaryForWeeklyReport),
      fetchCafe24ActualOrdersForWeeklyReport(since, until, { includeAnalyticsOrders: true, officialReport: true }),
      fetchReportAnalyticsRange(since, until, fetchCafe24AnalyticsForWeeklyReport)
    ]);
    if (!levels.ad?.rows || !levels.campaign?.totals) throw new Error("Meta reporting levels unavailable");
    const ads = levels.ad.rows;
    const [tracking, customerTypes] = await Promise.all([
      fetchMetaAdTrackingForWeeklyReport(since, until, { ads }).catch(() => null),
      fetchMetaOrderCustomerTypes(since, until, { actualOrders }).catch(() => ({}))
    ]);
    const evidence = buildRevenueEvidence({ since, until, paymentOrders: actualOrders.paymentOrders, analytics, metaAds: ads });
    const trace = buildWeeklySalesTrace({ since, until, actualOrders, analytics, ads, tracking, customerTypes, metaSummary: levels.campaign.totals });
    attachWeeklyOrderMatch(trace, evidence);
    return { ok: true, since, until, metaPurchaseValue: levels.campaign.totals.purchaseValue ?? null,
      cafe24OnlineRevenue: evidence.onlineRevenue, cafe24ConfirmedRevenue: evidence.verifiedRevenue,
      classification: evidence.unknownLinkOrders === 0 ? trace.attribution : null,
      attributionLevels: evidence.unknownLinkOrders === 0 ? trace.attributionLevels : null,
      coverage: evidence.status, reasons: evidence.reasons, levelReconciliation: reconcileMetaLevels(levels) };
  })().finally(() => metaCafe24AttributionInFlight.delete(key));
  metaCafe24AttributionInFlight.set(key, pending);
  return pending;
}

async function runMetaWeeklyReportCheck() {
  if (metaWeeklyReportScheduler.running) return;
  const now = new Date();
  if (!isWeeklyNaverReportDue(now, metaWeeklyReportScheduler.lastRunSinceKey)) return;
  const { since: weekKey, until: weekUntil } = previousTuesdayToMondayRange(seoulDateKey(now));
  // KST is UTC+9 with no minute offset, so UTC minutes are the KST minutes of the 10:xx window.
  const slot = Math.floor(now.getUTCMinutes() / 15);
  const slotKey = `${weekKey}#${slot}`;
  if (slot >= META_WEEKLY_RETRY_SLOTS || metaWeeklyReportScheduler.attemptedSlotKey === slotKey) return;
  metaWeeklyReportScheduler.attemptedSlotKey = slotKey;
  const countFailure = () => {
    const next = slot + 1 < META_WEEKLY_RETRY_SLOTS ? `10:${(slot + 1) * 15} KST` : null;
    metaWeeklyReportScheduler.nextRetryAt = next && new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), (slot + 1) * 15)).toISOString();
    console.log(`[META_ADS_WEEKLY_REPORT] attempt ${slot + 1}/${META_WEEKLY_RETRY_SLOTS} failed for ${weekKey}_${weekUntil}: ${metaWeeklyReportScheduler.lastError}; ${next ? `next retry ${next}` : "no retry left this week"}`);
  };
  metaWeeklyReportScheduler.running = true;
  metaWeeklyReportScheduler.lastAttemptAt = now.toISOString();
  let destination = null, failed = false;
  try {
    destination = resolvePlatformDropboxDestination(env, {
      dirEnvKey: "DROPBOX_META_WEEKLY_REPORT_DIR",
      defaultDir: "/SAMPLAS WORK/병구 작업/메타 광고/리포트"
    });
    if (destination.mode === "misconfigured") {
      throw new Error(`Dropbox is partially configured — missing: ${destination.missing.join(", ")}. Refusing to fall back to local storage.`);
    }
    const result = destination.mode === "dropbox" || env.RENDER === "true"
      ? await runOfficialReport({ platform: "meta", ...dueWeeklyPeriod(now) }, now, true)
      : await generateWeeklyMetaAdsReport({
      referenceDateKey: seoulDateKey(),
      period: previousTuesdayToMondayRange(seoulDateKey()),
      onePage: true,
      requireCompleteData: true,
      fetchByLevel: buildMetaAdsSummaryForWeeklyReport,
      fetchActualOrders: fetchCafe24ActualOrdersForWeeklyReport,
      fetchActualAnalytics: fetchCafe24AnalyticsForWeeklyReport,
      fetchAccountTotals: fetchMetaAccountTotalsForWeeklyReport,
      fetchAttribution: fetchMetaAttributionForWeeklyReport,
      fetchRefundOrders: fetchCafe24OrdersForRefundTracking,
      fetchItemPayments: fetchCafe24ItemPaymentsForWeeklyReport,
      fetchMetaProducts: fetchMetaProductsForWeeklyReport,
      fetchAdTracking: fetchMetaAdTrackingForWeeklyReport,
      env
    });
    if (result.ok) {
      metaWeeklyReportScheduler.lastRunSinceKey = result.warning ? null : result.since;
      metaWeeklyReportScheduler.lastSuccessAt = new Date().toISOString();
      metaWeeklyReportScheduler.lastUploadedReport = result.filePath;
      metaWeeklyReportScheduler.lastError = null;
      metaWeeklyReportScheduler.nextRetryAt = null;
      console.log(`[META_ADS_WEEKLY_REPORT] saved ${result.filePath}`);
    } else {
      metaWeeklyReportScheduler.lastError = result.error;
      failed = true;
      countFailure();
    }
  } catch (error) {
    metaWeeklyReportScheduler.lastError = safeErrorMessage(error);
    failed = true;
    countFailure();
    await logApiError("meta_weekly_report", error, {});
  } finally {
    if (failed && slot + 1 >= META_WEEKLY_RETRY_SLOTS) await uploadWeeklyFailureNotice({ platform: "meta", prefix: "META_ADS_WEEKLY", tag: "META_ADS_WEEKLY_REPORT", destination, now, error: metaWeeklyReportScheduler.lastError });
    metaWeeklyReportScheduler.running = false;
  }
}

// ---------------------------------------------------------------------------
// Instagram Weekly Report scheduler — same pattern, fully isolated from Naver and Meta.
// Dropbox destination default confirmed and approved: /SAMPLAS WORK/병구 작업/인스타그램 리포트
// (a dedicated, empty folder — deliberately NOT the pre-existing 인스타 컨텐츠 folder, which
// holds unrelated content/Asset Picker files and must never be touched by this automation).
// Overridable via DROPBOX_INSTAGRAM_WEEKLY_REPORT_DIR, same as Meta/Naver.
// ---------------------------------------------------------------------------

const instagramWeeklyReportScheduler = {
  intervalMs: 15 * 60 * 1000,
  running: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastRunSinceKey: null,
  lastUploadedReport: null,
  lastError: null
};

// Thin adapter over the existing buildInstagramRangeData (backing /api/instagram/range).
// followersFile: the weekly package test run passes its own copy so the production snapshot store is never written.
export async function buildInstagramRangeDataForWeeklyReport(since, until, { followersFile = join(workDir, 'instagram-weekly-followers.json') } = {}) {
  try {
    const data = await buildInstagramRangeData(since, until);
    const stories = await readCachedStories().catch(() => null);
    const igId = env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
    const accountWeekly = await collectWeeklyAccount({ since, until, fetchMetric: async (metric, start, end) => {
      if (!igId) throw new Error('Instagram account not configured');
      // Graph until is exclusive. KST midnight includes the entire final reporting day.
      const from = Math.floor(Date.parse(`${start}T00:00:00+09:00`) / 1000);
      const to = Math.floor(Date.parse(`${end}T00:00:00+09:00`) / 1000) + 86400;
      try { return (await graphGet(`${igId}/insights`, { metric, metric_type: 'total_value', period: 'day', since: from, until: to })).data || []; }
      catch (error) { await logApiError('instagram_weekly_account', error, { metric, since: start, until: end }); throw error; }
    }});
    let followerSnapshot = { followers: null, delta: null, reason: '현재 followers_count 조회 실패' };
    try {
      const identity = await graphGet(igId, { fields: 'id,followers_count' });
      followerSnapshot = { followers: identity.followers_count ?? null, delta: null, reason: '주간 Snapshot 저장 실패' };
      followerSnapshot = await captureWeeklyFollowers(followersFile, { accountId: igId, followers: identity.followers_count });
    } catch {
      // Missing identity/storage stays unavailable, never monthly fallback.
    }
    return {
      ok: true,
      partial: data.partial,
      since: data.since,
      until: data.until,
      source: "instagram_graph_api",
      posts: data.posts || [],
      account: data.account || null,
      accountWeekly,
      followerSnapshot,
      stories: stories?.stories || null
    };
  } catch (error) {
    return { ok: false, error: safeErrorMessage(error) };
  }
}

async function runInstagramWeeklyReportCheck() {
  if (instagramWeeklyReportScheduler.running) return;
  const now = new Date();
  if (!isWeeklyNaverReportDue(now, instagramWeeklyReportScheduler.lastRunSinceKey)) return;
  instagramWeeklyReportScheduler.running = true;
  instagramWeeklyReportScheduler.lastAttemptAt = now.toISOString();
  let destination = null, failed = false;
  try {
    destination = resolvePlatformDropboxDestination(env, {
      dirEnvKey: "DROPBOX_INSTAGRAM_WEEKLY_REPORT_DIR",
      defaultDir: "/SAMPLAS WORK/병구 작업/인스타그램 리포트"
    });
    if (destination.mode === "misconfigured") {
      throw new Error(`Dropbox is partially configured — missing: ${destination.missing.join(", ")}. Refusing to fall back to local storage.`);
    }
    const result = destination.mode === "dropbox" || env.RENDER === "true"
      ? await runOfficialReport({ platform: "instagram", ...dueWeeklyPeriod(now) }, now, true)
      : await generateWeeklyInstagramReport({
      referenceDateKey: seoulDateKey(),
      fetchRange: buildInstagramRangeDataForWeeklyReport,
      env
    });
    if (result.ok) {
      instagramWeeklyReportScheduler.lastRunSinceKey = result.warning ? null : result.since;
      instagramWeeklyReportScheduler.lastSuccessAt = new Date().toISOString();
      instagramWeeklyReportScheduler.lastUploadedReport = result.filePath;
      instagramWeeklyReportScheduler.lastError = null;
      console.log(`[INSTAGRAM_WEEKLY_REPORT] saved ${result.filePath}`);
    } else {
      instagramWeeklyReportScheduler.lastError = result.error;
      failed = true;
      await logApiError("instagram_weekly_report", new Error(result.error), { since: result.since, until: result.until });
    }
  } catch (error) {
    instagramWeeklyReportScheduler.lastError = safeErrorMessage(error);
    failed = true;
    await logApiError("instagram_weekly_report", error, {});
  } finally {
    if (failed) {
      const last = isLastWeeklyPoll(now);
      console.log(`[INSTAGRAM_WEEKLY_REPORT] attempt at ${now.toISOString()} failed: ${instagramWeeklyReportScheduler.lastError}; ${last ? "no retry left this week" : "next poll in 15 minutes"}`);
      if (last) await uploadWeeklyFailureNotice({ platform: "instagram", prefix: "INSTAGRAM_WEEKLY", tag: "INSTAGRAM_WEEKLY_REPORT", destination, now, error: instagramWeeklyReportScheduler.lastError });
    }
    instagramWeeklyReportScheduler.running = false;
  }
}

// TEMPORARY diagnostic (requested to debug Meta purchase_value/ROAS showing
// 0 while spend is fine). Logs ONLY the fields needed to see which
// action_type Meta is actually returning for this ad account — never the
// access token, request URL, or any auth header. Safe to remove once the
// actionValue() mapping is fixed for the real action_type name.
async function logMetaAdsDiagnostic(rows = [], extra = {}) {
  try {
    await mkdir(workDir, { recursive: true });
    const safeRows = rows.map((row) => ({
      campaign_id: row.campaign_id ?? null,
      campaign_name: row.campaign_name ?? null,
      spend: row.spend ?? null,
      frequency: row.frequency ?? null,
      actions: row.actions ?? null,
      action_values: row.action_values ?? null,
      video_avg_time_watched_actions: row.video_avg_time_watched_actions ?? null,
      video_p100_watched_actions: row.video_p100_watched_actions ?? null
    }));
    const line = `${JSON.stringify({
      time: new Date().toISOString(),
      source: "meta_ads_raw_diagnostic",
      rowCount: safeRows.length,
      rows: safeRows,
      ...extra
    })}\n`;
    await writeFile(join(workDir, "meta-ads-debug.ndjson"), line, { flag: "a" });
  } catch {
    // diagnostics must never break the main request
  }
}

async function logInstagramDiagnostic(status, month, extra = {}) {
  try {
    await mkdir(workDir, { recursive: true });
    const line = `${JSON.stringify({
      time: new Date().toISOString(),
      source: "instagram_monthly_diagnostic",
      status,
      month,
      ...extra
    })}\n`;
    await writeFile(join(workDir, "instagram-insights-debug.ndjson"), line, { flag: "a" });
  } catch {
    // diagnostics must never break the main request
  }
}

async function readCachedInstagramMonth(month) {
  const file = join(workDir, `instagram-${month}.json`);
  if (!existsSync(file)) return null;
  return JSON.parse(await readFile(file, "utf8"));
}

function emptyInstagramAccount() {
  return {
    username: env.SAMPLAS_INSTAGRAM_USERNAME || "",
    mediaCount: null,
    followers: null,
    followerDelta: null,
    reach: null,
    reachDelta: 0,
    views: null,
    viewsDelta: 0,
    profileVisits: null,
    profileVisitDelta: 0,
    websiteClicks: null,
    websiteClickDelta: 0,
    accountEngagement: 0,
    growthRate: 0
  };
}

function isEmptyInstagramMonth(data) {
  return !(data?.posts || []).length
    && !Number(data?.account?.reach || 0)
    && !Number(data?.account?.views || 0)
    && !Number(data?.account?.profileVisits || 0)
    && !Number(data?.account?.websiteClicks || 0);
}

async function buildInstagramStoriesDataWithCache(options = {}) {
  if (!options.refresh) {
    const cached = await readCachedStories();
    if (cached) {
      return { ...cached, source: `${cached.source || "instagram_graph_api"}_cached`, cacheMode: "cached_first" };
    }
  }
  try {
    return await buildInstagramStoriesData();
  } catch (error) {
    const cached = await readCachedStories();
    if (cached) {
      return { ...cached, source: `${cached.source || "instagram_graph_api"}_cached`, cacheWarning: error.message };
    }
    return {
      source: "disconnected",
      syncedAt: new Date().toISOString(),
      cacheWarning: error.message,
      stories: [],
      totals: emptyStoryTotals()
    };
  }
}

async function readCachedStories() {
  const file = join(workDir, "instagram-stories.json");
  if (!existsSync(file)) return null;
  return JSON.parse(await readFile(file, "utf8"));
}

async function buildInstagramStoriesData() {
  const igId = env.INSTAGRAM_BUSINESS_ACCOUNT_ID;
  if (!igId) throw new Error(".env에 INSTAGRAM_BUSINESS_ACCOUNT_ID가 없습니다.");
  const fields = ["id", "media_type", "media_url", "thumbnail_url", "permalink", "timestamp"].join(",");
  const body = await graphGet(`${igId}/stories`, { fields, limit: 100 });
  const activeStories = [];
  for (const item of body.data || []) {
    const insights = await fetchStoryInsights(item.id);
    activeStories.push(normalizeStory(item, insights));
  }

  const previous = await readCachedStories();
  const byId = new Map((previous?.stories || []).map((story) => [story.id, story]));
  for (const story of activeStories) byId.set(story.id, story);
  const stories = [...byId.values()].sort((a, b) => String(b.timestamp || "").localeCompare(String(a.timestamp || "")));
  const result = {
    source: "instagram_graph_api",
    syncedAt: new Date().toISOString(),
    activeCount: activeStories.length,
    stories,
    totals: summarizeStories(stories)
  };
  await mkdir(workDir, { recursive: true });
  await writeFile(join(workDir, "instagram-stories.json"), JSON.stringify(result, null, 2));
  return result;
}

async function fetchStoryInsights(storyId) {
  const normal = await fetchInsightGroup(`${storyId}/insights`, "instagram_story_insights", { storyId }, [
    { metric: "reach,replies,taps_forward,taps_back,exits" },
    { metric: "reach,replies,exits" },
    { metric: "reach,replies" }
  ], { emptyOnNotEnoughViewers: true });
  return normal;
}

function normalizeStory(item, insights) {
  return {
    id: item.id,
    timestamp: item.timestamp || "",
    date: String(item.timestamp || "").slice(0, 10),
    time: String(item.timestamp || "").slice(11, 16),
    mediaType: item.media_type || "",
    mediaUrl: item.media_url || "",
    thumbnailUrl: item.thumbnail_url || item.media_url || "",
    permalink: item.permalink || "",
    reach: insights.reach || 0,
    replies: insights.replies || 0,
    tapsForward: insights.taps_forward || 0,
    tapsBack: insights.taps_back || 0,
    exits: insights.exits || 0,
    unavailableReason: insights.unavailableReason || ""
  };
}

function emptyStoryTotals() {
  return { count: 0, reach: 0, replies: 0, tapsForward: 0, tapsBack: 0, exits: 0, exitRate: 0, replyRate: 0 };
}

function summarizeStories(stories) {
  const totals = {
    count: stories.length,
    reach: sum(stories, "reach"),
    replies: sum(stories, "replies"),
    tapsForward: sum(stories, "tapsForward"),
    tapsBack: sum(stories, "tapsBack"),
    exits: sum(stories, "exits")
  };
  return {
    ...totals,
    exitRate: totals.reach ? (totals.exits / totals.reach) * 100 : 0,
    replyRate: totals.reach ? (totals.replies / totals.reach) * 100 : 0
  };
}

async function fetchMedia(igId, options = {}) {
  const fields = [
    "id",
    "caption",
    "media_type",
    "media_product_type",
    "media_url",
    "thumbnail_url",
    "timestamp",
    "permalink",
    "like_count",
    "comments_count",
    // children은 CAROUSEL_ALBUM의 첫 번째 이미지를 정확히 찾기 위해 필요하다 —
    // 앨범 자체의 media_url은 API/게시물에 따라 비어 있을 수 있어 신뢰할 수 없고,
    // 실제 첫 장 이미지는 children의 첫 항목에서 가져와야 한다.
    // (2026-07-08 Reports 썸네일 실제 이미지 교체)
    "children{media_type,media_url,thumbnail_url}"
  ].join(",");
  const items = [];
  let after = "";
  const maxPages = Number(options.maxPages || 10);
  for (let page = 0; page < maxPages; page += 1) {
    const body = await graphGet(`${igId}/media`, { fields, limit: 100, after });
    items.push(...(body.data || []));
    after = body.paging?.cursors?.after || "";
    if (!body.paging?.next || !after) break;
  }
  return items;
}

async function fetchMediaInsights(mediaId) {
  const normal = await fetchInsightGroup(`${mediaId}/insights`, "instagram_media_insights", { mediaId }, [
    { metric: "reach,saved,shares,total_interactions,likes,comments" },
    { metric: "reach,saved,shares,total_interactions" },
    { metric: "reach,saved,total_interactions" },
    { metric: "reach,total_interactions" },
    { metric: "reach" }
  ]);
  const totalValue = await fetchInsightGroup(`${mediaId}/insights`, "instagram_media_insights_total_value", { mediaId }, [
    { metric: "views", metric_type: "total_value" }
  ]);
  return { ...normal, ...totalValue };
}

async function fetchInstagramAccountInsights(igId, month) {
  const since = `${month}-01`;
  const until = monthEndKey(month);
  const reach = await fetchInsightGroup(`${igId}/insights`, "instagram_account_insights", { month }, [
    { metric: "reach", period: "day", since, until }
  ], { sumSeries: true });
  const totals = await fetchInsightGroup(`${igId}/insights`, "instagram_account_insights_total_value", { month }, [
    { metric: "profile_views,website_clicks,views", metric_type: "total_value", period: "day", since, until },
    { metric: "profile_views,website_clicks", metric_type: "total_value", period: "day", since, until },
    { metric: "views", metric_type: "total_value", period: "day", since, until }
  ], { sumSeries: true });
  const unavailableReason = [reach.unavailableReason, totals.unavailableReason].filter(Boolean).join(" / ");
  return { ...reach, ...totals, unavailableReason: unavailableReason || "" };
}

async function fetchInsightGroup(path, source, context, attempts, options = {}) {
  for (const params of attempts) {
    try {
      const body = await graphGet(path, params);
      return options.sumSeries ? sumInsightSeries(body.data || []) : parseInsights(body.data || []);
    } catch (error) {
      if (options.emptyOnNotEnoughViewers && isNotEnoughViewersError(error)) {
        return { unavailableReason: safeErrorMessage(error) };
      }
      await logApiError(source, error, { ...context, params });
      if (params === attempts.at(-1)) return { unavailableReason: safeErrorMessage(error) };
    }
  }
  return {};
}

function isNotEnoughViewersError(error) {
  return safeErrorMessage(error).toLowerCase().includes("not enough viewers");
}

function parseInsights(items) {
  const result = {};
  for (const item of items) {
    const value = item.total_value?.value ?? item.values?.[0]?.value;
    result[item.name] = typeof value === "number" ? value : Number(value || 0);
  }
  return result;
}

function sumInsightSeries(items) {
  const result = {};
  for (const item of items) {
    if (item.total_value && Object.prototype.hasOwnProperty.call(item.total_value, "value")) {
      result[item.name] = Number(item.total_value.value || 0);
    } else {
      result[item.name] = (item.values || []).reduce((total, value) => total + Number(value.value || 0), 0);
    }
  }
  return result;
}

// Reports 카드 상단 썸네일 규칙 (2026-07-08 Reports 썸네일 실제 이미지 교체):
//   IMAGE            → media_url
//   CAROUSEL_ALBUM    → 첫 번째 children 항목의 이미지 (children이 없으면 앨범 자체의
//                        media_url/thumbnail_url로 폴백)
//   VIDEO/REELS       → thumbnail_url 우선, 없으면 media_url
// 이미지가 전혀 없으면 빈 문자열을 반환하고, 프론트가 그 경우에만 기존 Gradient
// Placeholder를 그대로 사용한다.
function resolveCoverImage(item) {
  const mediaType = item.media_type || "";
  if (mediaType === "CAROUSEL_ALBUM") {
    const firstChild = item.children?.data?.[0];
    if (firstChild) {
      return firstChild.media_type === "VIDEO"
        ? (firstChild.thumbnail_url || firstChild.media_url || "")
        : (firstChild.media_url || firstChild.thumbnail_url || "");
    }
    return item.media_url || item.thumbnail_url || "";
  }
  if (mediaType === "VIDEO" || item.media_product_type === "REELS") {
    return item.thumbnail_url || item.media_url || "";
  }
  // IMAGE 및 그 외 알 수 없는 타입은 media_url을 우선한다.
  return item.media_url || item.thumbnail_url || "";
}

function normalizePost(item, insights) {
  const caption = item.caption || "";
  const title = caption.split(/\r?\n/).find(Boolean)?.slice(0, 64) || "Untitled content";
  const type = contentType(item);
  const tag = classifyTag(item, caption);
  return {
    id: item.id,
    date: String(item.timestamp || "").slice(0, 10),
    title,
    type,
    tag,
    objective: objectiveFor(tag, type),
    caption,
    permalink: item.permalink,
    mediaUrl: item.media_url || "",
    thumbnailUrl: item.thumbnail_url || item.media_url || "",
    coverImageUrl: resolveCoverImage(item),
    reach: metricOrNull(insights.reach),
    views: metricOrNull(insights.views),
    likes: metricOrNull(item.like_count),
    comments: metricOrNull(item.comments_count),
    saves: metricOrNull(insights.saved),
    shares: metricOrNull(insights.shares),
    totalInteractions: metricOrNull(insights.total_interactions),
    plays: item.media_product_type === "REELS" ? metricOrNull(insights.views) : null,
    profileVisits: 0,
    follows: 0,
    websiteClicks: 0,
    adSpend: 0,
    cafe24Sales1d: 0,
    cafe24Sales3d: 0,
    cafe24Sales7d: 0,
    salesLift7d: 0,
    unavailableReason: insights.unavailableReason
  };
}

function metricOrNull(value) {
  return hasMetric(value) ? Number(value) : null;
}

function sumMetricOrNull(items, key) {
  const values = items.map((item) => item[key]).filter(hasMetric);
  return values.length ? values.reduce((total, value) => total + Number(value), 0) : null;
}

function sumPostInteractionsOrNull(posts) {
  const values = posts.map((post) => {
    if (hasMetric(post.totalInteractions)) return post.totalInteractions;
    const metrics = [post.likes, post.comments, post.saves, post.shares].filter(hasMetric);
    return metrics.length ? metrics.reduce((total, value) => total + Number(value), 0) : null;
  }).filter(hasMetric);
  return values.length ? values.reduce((total, value) => total + Number(value), 0) : null;
}

function contentType(item) {
  if (item.media_product_type === "REELS") return "릴스";
  if (item.media_type === "CAROUSEL_ALBUM") return "카드뉴스";
  if (item.media_type === "VIDEO") return "릴스";
  return "피드";
}

function classifyTag(item, caption) {
  const text = caption.toLowerCase();
  if (item.media_product_type === "REELS") return "Reels";
  if (text.includes("sale") || text.includes("세일")) return "Event / Sale";
  if (text.includes("lookbook") || text.includes("룩북")) return "Lookbook";
  if (text.includes("new brand") || text.includes("새로운 브랜드")) return "Brand Discovery";
  if (text.includes("release") || text.includes("released") || text.includes("입고")) return "Product Focus";
  if (item.media_type === "CAROUSEL_ALBUM") return "Editorial Cardnews";
  return "Archive / Culture";
}

function objectiveFor(tag, type) {
  if (tag === "Product Focus") return "제품 발견/사이트 유입";
  if (tag === "Event / Sale") return "단기 도달/구매 전환";
  if (tag === "Reels" || type === "릴스") return "도달/신규 유입";
  if (tag === "Lookbook") return "브랜드 무드/저장";
  return "저장/공유/팔로우 증가";
}

function sum(items, key) {
  return items.reduce((total, item) => total + Number(item[key] || 0), 0);
}

function monthEndKey(month) {
  const [year, m] = String(month).split("-").map(Number);
  const day = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${month}-${String(day).padStart(2, "0")}`;
}

function currentMonth() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: env.REPORT_TIMEZONE || "Asia/Seoul",
    year: "numeric",
    month: "2-digit"
  }).format(new Date());
}

function monthFromDate(dateText) {
  return String(dateText || "").slice(0, 7);
}

// Meta's media "timestamp" is not guaranteed to line up with the report
// timezone (Asia/Seoul). A naive string prefix match against a KST-computed
// month key can mis-bucket posts made near the midnight boundary (e.g. a
// post at 08:00 KST is still the previous day in UTC). Always resolve the
// month through the same timezone used by currentMonth() to classify posts.
function monthKeyInReportTimezone(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: env.REPORT_TIMEZONE || "Asia/Seoul",
    year: "numeric",
    month: "2-digit"
  }).format(date);
}

function isCurrentMonth(month) {
  return month === currentMonth();
}

function decorateCachedSource(cached, fallbackSource, cacheMode) {
  return {
    ...cached,
    source: cached.source?.endsWith("_cached") ? cached.source : `${cached.source || fallbackSource}_cached`,
    cacheMode
  };
}

function pastMonthCsvRequired(kind, month, extra = {}) {
  return {
    ...extra,
    source: "csv_required",
    cacheMode: "past_month_cache_only",
    month,
    message: `${month}은 지난 달 데이터라 API를 호출하지 않습니다. CSV를 업로드하면 이 위치에 고정됩니다.`,
    apiPolicy: {
      kind,
      currentMonth: currentMonth(),
      pastMonths: "csv_or_saved_cache_only",
      currentMonthApi: true
    }
  };
}

function todayKey() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: env.REPORT_TIMEZONE || "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

// Weekly package CLI (scripts/weekly-report-package-cli.mjs, separate process). Kept at the end of the file: tests slice
// server.mjs by text and an export keyword inside a slice is a syntax error there.
// Refuses to start when a Cafe24 token refresh could fall inside the run: the refresh single-flight guard is per
// process, and a second process must never rotate the shared refresh token.
async function cafe24TokenRemainingMs() {
  const expiresAt = Date.parse(normalizeCafe24ExpiresAt((await readCafe24TokenRecord())?.expiresAt) || "");
  return Number.isFinite(expiresAt) ? expiresAt - Date.now() : null;
}
const cafe24TokenRefreshBlockedCount = () => Number(env.CAFE24_TOKEN_REFRESH_BLOCKED || 0);
const cafe24TokenRefreshMode = () => (env.CAFE24_TOKEN_REFRESH === "off" ? "off" : "on");
const serverPaths = () => ({ workDir, cafe24TokenStoreDir }); // the weekly package CLI checks its isolated WORK_DIR took effect
export { fetchNaverAdsPerformanceForWeeklyReport, fetchMetaOrderCustomerTypes, cafe24TokenRemainingMs, cafe24TokenRefreshBlockedCount, cafe24TokenRefreshMode, serverPaths };
