# PROMOTION ANALYTICS STEP 5-B: dashboard read-only API

Module: `scripts/promotion-dashboard-api.mjs`. Wiring: one line in `server.mjs`, after the `/api/` default-deny gate.
Tests: `test/promotion-dashboard-api.test.mjs` (synthetic store and fake upstream only).

The API is read-only:

- The store is opened with `openAnalyticsStoreReadOnly(analyticsStorePath(WORK_DIR))`. It is never created, initialised, migrated or backed up.
- No snapshot and no baseline is saved.
- The calculation engines (STEP 2–4) are called unchanged.

## Routes

All four routes are `GET` only. Any other method returns 405 (`Allow: GET`). Any query parameter returns 400 `QUERY_NOT_ACCEPTED`, so a caller cannot ask for a past `asOf`.

| Route | Source | Cafe24 |
|---|---|---|
| `/api/promotion-analytics/campaigns` | store | no |
| `/api/promotion-analytics/campaigns/:id` | store | no |
| `/api/promotion-analytics/campaigns/:id/observation` | live engines + store | GET through the coupon and member gateways |
| `/api/promotion-analytics/campaigns/:id/history` | store | no |

`:id` must match `^[A-Za-z0-9_-]{3,64}$`. Otherwise the route returns 400. An unknown campaign returns 404 `CAMPAIGN_NOT_FOUND`.

## Access

The route has its own gate. `server.mjs` checks it before the module is loaded, and the module checks it again on every request. An unauthorized request therefore loads no analytics module and opens no store, and server start alone creates no store file or folder (tested with a resolve hook in the server process). That gate matches `/api/meta/permissions-check`. A request is allowed only by one of these:

- a real loopback request (local Host header and a loopback socket);
- an operator session;
- the configured internal Basic credential (`CAFE24_PROXY_BASIC_AUTH`).

The following never open the route:

- `API_READ_AUTH=off`;
- the coupon, member or operator Basic credentials;
- a forged cookie.

The coupon and member read credentials are used only inside the server. Observation reads go through the loopback upstream, exactly as the `promotion-analytics-ops` CLI does. No new environment variable is used.

## Response contract

```json
{ "ok": true, "data": { }, "meta": { "source": "…", "asOf": "…", "collectedAt": "…", "readCompleteness": "COMPLETE", "completeness": "COMPLETE", "unverified": [] } }
```

Errors use the same shape:

```json
{ "ok": false, "error": "CODE", "data": null, "meta": { "readCompleteness": "UNAVAILABLE", "completeness": "UNAVAILABLE", "unverified": ["CODE"] } }
```

Error responses carry a fixed code only. Internal messages, paths and credentials are never returned.

Every response sends `Cache-Control: no-store`.

| Status | Code | When |
|---|---|---|
| 401 | `UNAUTHORIZED` | gate refused |
| 405 | `METHOD_NOT_ALLOWED` | method other than GET |
| 400 | `QUERY_NOT_ACCEPTED`, `INVALID_CAMPAIGN_ID` | query parameter given, or invalid campaign ID |
| 404 | `NOT_FOUND`, `CAMPAIGN_NOT_FOUND` | unknown route or campaign |
| 422 | `AUDIENCE_NOT_IMPORTED`, `BASELINE_NOT_STORED`, `CAMPAIGN_END_NOT_SET`, `CAMPAIGN_NOT_STARTED`, `FOLLOW_UP_WINDOW_ENDED`, `CAMPAIGN_TOO_LARGE` | observation refused before any Cafe24 call |
| 429 | `OBSERVATION_BUSY` | another campaign's observation, or a snapshot collection on the same gate, is running |
| 503 | `STORE_UNAVAILABLE`, `STORE_SCHEMA_MISMATCH` | store missing, or its schema version or tables differ |
| 500 | `INTERNAL_ERROR` | anything else (the log line names the error class only) |

The response never contains any of the following:

- member IDs, order IDs, coupon issue numbers;
- audience rows, raw orders;
- `targetDefinition`;
- coupon notification settings.

Fields are allowlisted. The coupon number (`couponNo`) is returned.

## Campaign list

`data.campaigns[]` holds `campaignId`, `campaignName`, `campaignType`, `campaignStatus`, `campaignStartAt`, `campaignEndAt` and `audienceSummary`.

`audienceSummary` has `audienceStatus`, `issuedCouponCount`, `uniqueCustomerCount`, `testIssueCount` and `excludedIssueCount`. Before an audience is imported, `audienceStatus` is `NOT_IMPORTED` and the counts are null, not 0.

## Campaign detail

The detail returns these sections:

- **`campaign`:** the list fields, plus `objective`, `primaryKpi`, `secondaryKpis`, `baselinePeriod`, `reportingWindows`, `createdAt` and `updatedAt`.
- **`coupons[]`:** `{ couponNo, terms }`. `terms` is the stored `termsSnapshot` with allowlisted keys, or null when it was not stored. A null `terms` is listed in `meta.unverified`.
- **`audienceSummary`:** as in the list.
- **`baseline`:** the first BASELINE revision (`baseline-v1`). Nothing is changed or re-stored. It has:
  - `revision`, `revisionCount`, `asOf`, `collectedAt`;
  - the snapshot's own `readCompleteness` and `snapshotCompleteness`;
  - `payload` (`BASELINE_FIELDS`);
  - `initialMemberStatus`: `{ BUYER, NON_BUYER, UNVERIFIED }` from each member's first revision, so a later revision never changes it;
  - `missingClassificationCount` and `extraClassificationCount`: campaign customers without an initial classification, and classified members that are not campaign customers;
  - `completeness` and `unverified`: the BASELINE's own state and reasons.
- **BASELINE checks.** Each failed check adds a reason and a state:
  - snapshot read not COMPLETE: `PARTIAL`;
  - snapshot completeness not COMPLETE: that state (`PARTIAL`, `UNVERIFIED`, `INCONSISTENT`, `UNAVAILABLE`);
  - no member statuses, or any member UNVERIFIED: `UNVERIFIED`;
  - snapshot `buyers` / `nonBuyers` differ from the member counts: `INCONSISTENT`;
  - snapshot `uniqueCustomerCount` differs from the classified members: `INCONSISTENT`;
  - campaign customers and initial classifications do not match: `INCONSISTENT`.
- **`baseline.status`:** `STORED` when every check passes. Otherwise it is the worst state found, or `UNAVAILABLE` when there is no BASELINE snapshot. Partial counts are still returned. The reasons appear in `meta.unverified`, and `meta.completeness` is at least the BASELINE state (`UNVERIFIED` when there is no snapshot).
- **`reportingPoints[]`:** `{ point, asOf, reached }` from `reportingPoints(campaignStartAt, reportingWindows)`.

## Observation

The observation reads these figures:

- **Point:** one `asOf`, the request time, for both engines. A caller cannot choose it.
- **Coupons:** `data.coupons[]` holds one STEP 3 result per campaign coupon, from `collectCouponPerformance`, shown as `performancePayload`.
  - Results are never added across coupons.
  - A failed ledger read is `UNAVAILABLE` with `performance: null`, never zero.
- **CRM:** `data.crm` is the STEP 4 result from `collectCrmConversion`, shown as `crmPayload`. It uses the stored initial baseline status.
- **Engine statuses:** each part keeps its own `readCompleteness`, `completeness` and `unverified`.
- **Overall statuses:** `meta.readCompleteness` and `meta.completeness` take the worst value across the parts. The order is `COMPLETE < UNVERIFIED < PARTIAL < INCONSISTENT < UNAVAILABLE`. `meta.unverified` is the union of the parts' reasons.
- **Sales kept apart:** campaign-audience sales (`campaignAudiencePaidAmount`) and coupon-attributed sales (`campaignCouponOrderPaidAmount`, coupon `couponOrderPaidAmount`) are separate fields. `causalLift` stays null.

**Read sharing:**

- Order detail and order coupon rows are memoised for one observation, so STEP 3 and STEP 4 share them. A failed read is not kept in the memo.
- Coupon and issue-ledger reads are never memoised. `collectLedger` reads the coupon before and after the pages to detect a change, so each engine makes its own ledger reads (4 coupon reads for one coupon).
- **Independent ledger reads:** both engines use the same `asOf`, but each engine reads the coupon ledger itself. The coupon panel and the CRM attribution can therefore come from ledger reads made seconds apart. `meta.collectionMode` is always `INDEPENDENT_LEDGER_READS_SAME_ASOF`.
- **`meta.ledgerAgreement`:** the two ledger reads of each coupon are compared in memory. The comparison covers the issued counts and the issue rows (issue, member, use, use time, related order). Results:
  - `SAME`: both reads are verified ledgers and identical. A verified ledger means:
    - the coupon was read before and after the pages, exactly once each and unchanged;
    - `issued_count` is readable;
    - every page is an array and the last page is short (all pages read);
    - the rows equal `issued_count`;
    - the issue numbers are valid, distinct and of this coupon.

    These are the `collectLedger` and STEP 3 ledger contract checks.
  - `DIFFERENT`: the ledger changed between the reads. `meta.completeness` is at least `INCONSISTENT`, with the reason `coupon ledger differed between the coupon and CRM reads`. The result is never shown as a confirmed result.
    `DIFFERENT` is also kept when a ledger is not verified but there is clear evidence of a difference: the first `issued_count` readable on both sides and different, or the same issue row read on both sides with different values.
  - `UNKNOWN`: a read failed, did not happen, or did not pass the checks, and there is no evidence of a difference. Two identical invalid answers are `UNKNOWN`, never `SAME`. `meta.completeness` is at least `UNVERIFIED`. Amount checks play no part in the comparison.
- Each engine part keeps its own unchanged status. Only `meta` combines them.

**Load limits (`DASHBOARD_LIMITS`):**

- At most 20 CUSTOMER members; otherwise the observation is refused with 422 before any call.
- At most 300 real upstream GETs and at most 90 s per observation. Reads served from the memo do not count. Past either limit, every further read fails as `ToolError`.
  - The budget belongs to one running observation. A joined duplicate request shares it. A later request starts with a new budget and is limited the same way. Nothing carries over.
  - The time limit is checked before each call. A call already in flight can still finish, up to the upstream timeout (20 s), so the worst case is about 110 s.
  - The elapsed time is also checked when the observation ends. A last call that started before the deadline and ended after it sets `timeExceeded`. `meta` then adds `observation time limit exceeded: figures are not final` and is at least `PARTIAL`.
  - A refused call adds `observation read budget reached: figures are not final`. The engines report `PARTIAL` or null for what was not read.
- One observation at a time. A second request for the same campaign joins the running read (same `asOf`). A request for another campaign gets 429.
- STEP 6-A: the live part is `collectLiveObservation` and the store part is `readObservationInput`. Both are shared with the snapshot collector (`docs/promotion-snapshot-collect.md`).
- A gate passed to `createPromotionDashboardApi({ gate })` is shared with that collector. While the collector runs, a dashboard observation gets 429 `OBSERVATION_BUSY`. Responses and routes are unchanged, and the observation still saves nothing.
- `data.load` reports `customerCount`, `upstreamCalls`, `elapsedMs`, the limits, `timeExceeded` and `budgetReached` (a refused call or `timeExceeded`).
- **BASELINE groups apart:** `data.baseline` (`status`, `completeness`, `unverified`, classification counts) and `meta.baselineStatus` give the state of the BASELINE groups (`crm.performance.byBaseline`). They do not change the purchase figures' own statuses or `meta.completeness`.

Large-campaign collection and automation belong to STEP 6.

## History

History returns only snapshots that were actually stored:

- **Snapshots:** every stored snapshot of the campaign (any point and calc version, every revision). Each has `point`, `calcVersion`, `revision`, `asOf`, `collectedAt`, `source`, `readCompleteness`, `completeness`, `unverified` and `payload`. `payload` keeps only the keys in `BASELINE_FIELDS`, `PERFORMANCE_FIELDS` and `CRM_FIELDS`.
- **Reporting points:** `{ point, asOf, reached, stored }`. A point with no stored snapshot has `stored: false` and no values. It is never generated as zero and never filled from a live read.
