# PROMOTION ANALYTICS STEP 6-A: D+n performance snapshot collection

`scripts/promotion-snapshot-collect.mjs` → `collectPerformanceSnapshot({ storePath, upstream, gate, campaignId, point, now, limits })`.

It collects one D+n reporting point of a campaign through the existing engines:
- STEP 3 coupon: `collectCouponPerformance`;
- STEP 4 CRM: `collectCrmConversion`.

Both results are stored together as `coupon-usage-v1` and `crm-conversion-v1` snapshots, only when everything is verified.

It is not a scheduler and not an HTTP route:
- It has no timer or MCP tool of its own. The STEP 6-B scheduler (`docs/promotion-snapshot-scheduler.md`) is its only caller in the server. The scheduler uses `snapshotPointStatus` to read a point's stored state without collecting. It also passes its planned time as `expectedAsOf`. This is a check only: the asOf used is always the one computed from the stored campaign. A difference is refused with `EXPECTED_ASOF_MISMATCH` before any Cafe24 read, `ALREADY_COLLECTED` or write, and a value that is not a canonical ISO string is refused with `INVALID_EXPECTED_ASOF`.
- No caller value other than `campaignId` and `point` (`D+n`) is accepted.
- The `asOf` is the point's own time from `reportingPoints(campaignStartAt, [n])`. It is never "now" and never a caller time.

## Flow
1. **Store read (read-only, closed before any network call).**
   - Everything is read on one read-only connection inside one read transaction (`BEGIN` … `COMMIT`), so it comes from one consistent state of the store. The transaction ends and the connection closes before any Cafe24 call.
   - Campaign, audience and initial BASELINE are read through `observationInputOf(db, id)`, the same reads the dashboard observation uses. The point's existing rows are read in the same transaction.
   - A fingerprint is taken of everything the result depends on: the campaign row, its coupons, its audience rows and their changes, all `baseline_members` rows, the BASELINE snapshots, and this point's `coupon-usage-v1` / `crm-conversion-v1` rows.
2. **Refusals before any Cafe24 read.**

| Code | Cause |
|---|---|
| `INVALID_CAMPAIGN_ID` / `INVALID_POINT` | string input only, no type coercion. Only the canonical form `reportingPoints` writes is accepted: `D+7`, never `D+07`, `D+007` or `D+00`. No BASELINE, no DAILY |
| `INVALID_LIMITS` / `LIMITS_ABOVE_APPROVED` | `maxCustomers`, `maxUpstreamCalls` and `maxDurationMs` must each be a positive safe integer (not missing, null, NaN, Infinity, a string or a fraction) and at most 20 / 300 / 90,000. When `limits` is omitted, `DASHBOARD_LIMITS` applies |
| `INVALID_TIME` | the clock gives something other than a finite number |
| `ALREADY_COLLECTED` (status) | exactly one `coupon-usage-v1` and one `crm-conversion-v1` row, each revision 1, written by this collector, read and calc `COMPLETE`, `as_of` equal to the point's time |
| `EXISTING_SNAPSHOT_NEEDS_REVIEW` | any other existing row: one side only, another source, not `COMPLETE`, a revision other than 1, extra revisions, another `as_of`. Never overwritten, deleted, revised or repaired |
| `CAMPAIGN_STATUS_NOT_COLLECTABLE` | status other than `ACTIVE` / `ENDED` |
| `POINT_NOT_A_REPORTING_POINT` / `POINT_AFTER_FOLLOW_UP_WINDOW` | point not in `reportingWindows`, or past campaign end + 90 days |
| `NO_COUPON_CAMPAIGN` / `MULTI_COUPON_CAMPAIGN` / `AUDIENCE_OUTSIDE_CAMPAIGN_COUPON` | only single-coupon campaigns: the snapshot key holds one coupon result |
| `AUDIENCE_NOT_IMPORTED` / `CAMPAIGN_TOO_LARGE` | no customers / more than 20 |
| `BASELINE_NOT_VERIFIED` | initial BASELINE status is not `STORED` (the dashboard's `baselineOf`) |
| `NOT_DUE` (status) | before the point's time |
| `POINT_PASSED_GRACE` | more than `COLLECT_GRACE_MS` (1 h) after the point. A passed D+0 is never back-filled |

3. **Live collection.**
   - `collectLiveObservation` runs on the shared gate with key `snapshot:<campaign>:<point>`. It cannot be joined.
   - It runs the STEP 3 and STEP 4 engines at the point's `asOf`, under the dashboard budget (300 calls, 90 s), with the two independent coupon ledger reads compared (`ledgerAgreement`).
   - When the gate is busy (a dashboard observation or another collection is running), the result is `BUSY` and nothing is read. Runs are never merged, so two different `asOf` are never one run.
4. **Save conditions.** All must hold, otherwise the result is `NOT_SAVED` with `reasons`:
   - The run started and ended inside `[asOf, asOf + 1 h]`, and each engine's `readTiming` is `AT_POINT` or `WITHIN_GRACE` (`COLLECTION_LATE`, `*_READ_LATE`).
   - The clock did not go back: the end is not before the start, and neither is before the point (`CLOCK_WENT_BACKWARDS`).
   - The run took at most `maxDurationMs` (`TIME_EXCEEDED`).
   - Coupon and CRM `readCompleteness` and `completeness` are `COMPLETE`, and so are the overall ones. `PARTIAL`, `UNVERIFIED`, `INCONSISTENT` and `UNAVAILABLE` all block.
   - `ledgerAgreement` is `SAME`. `DIFFERENT` and `UNKNOWN` block.
   - Budget and time are not reached (`BUDGET_REACHED`, `TIME_EXCEEDED`).
   - Required aggregates are present (`COUPON_FIGURES_MISSING`, `CRM_FIGURES_MISSING`):
     - coupon: counts, usage rate, linked/valid order counts and amounts, with `unknownUsageCount` 0;
     - CRM: eligible, observed and purchasing counts, conversion rate, order count, paid amount, first-purchase count, `unverifiedCustomerCount` 0, and every status `COMPLETE`.

   Figures that are null for a normal reason keep that meaning. Examples: repeat windows not matured, average days to repeat, a group without customers, `causalLift`. Nothing unknown is turned into 0.
5. **One write transaction.** The store is opened for writing, and inside one `BEGIN IMMEDIATE` (`tx`):
   - The fingerprint is compared again (`STORE_CHANGED_DURING_COLLECTION`).
   - The point's rows must still be empty.
   - The save time is read once, right before the two inserts. It must not be before the end of the read or before the point (`CLOCK_WENT_BACKWARDS`), nor past the grace (`COLLECTION_LATE`).
   - The two synchronous inserts that follow are not interrupted by any timer. The time check covers the moment right before them, not the moment of the `COMMIT`.
   - Then `savePerformanceSnapshot` (coupon) and `saveSnapshot` (CRM) join the same transaction, and both must be revision 1.
   - Any failure rolls back both (`SAVE_FAILED_ROLLED_BACK`).
   - No network call happens while the transaction is open.

## Stored data
- Only `performancePayload` / `crmPayload` aggregates are stored. `saveSnapshot` refuses member IDs, and an order ID pattern in either payload is refused before the write.
- `as_of` is the point time. The row's `collected_at` is the save time. `payload.collectedAt` (and `collectionStartedAt` for CRM) is the read time.
- The returned object carries fixed codes, times and revisions only: no ID, no raw response, no error text.
- Campaign, coupons, audience, BASELINE and `baseline_members` are never written.

## Duplicates and concurrency
- A point is collected once. After a successful save, later calls get `ALREADY_COLLECTED` without any Cafe24 read. No new revision is added, even though the read time (and so the payload hash) would differ.
- One gate per process, shared with `createPromotionDashboardApi({ gate })`. While either one runs, the other is refused (`BUSY` / 429).
- The write transaction re-checks the point's rows, so a second process cannot add a second pair either.
- Manual revision handling (`saveSnapshot`, `savePerformanceSnapshot`) is unchanged.

## Not in STEP 6-A
- No multi-coupon campaigns, campaigns without a coupon, or campaigns with more than 20 customers.
- No schema change.
- Scheduling, the shared gate in `server.mjs`, retries and the run state are STEP 6-B: see `docs/promotion-snapshot-scheduler.md`.
