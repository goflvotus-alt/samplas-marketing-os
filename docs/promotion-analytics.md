# PROMOTION ANALYTICS — campaign and audience ledger (STEP 2)

Module: `scripts/promotion-analytics.mjs`. Local store only in this step: nothing registers a campaign, imports an
audience or saves a snapshot in production yet, and no scheduler calls it.

## Store

A SQLite file of its own at `analyticsStorePath(WORK_DIR)` = `WORK_DIR/promotion-analytics/promotion-analytics.sqlite`,
next to `WORK_DIR/coupon-director`. On Render `WORK_DIR=/var/data/samplas-dashboard/work` (persistent disk), so the
production path is `/var/data/samplas-dashboard/work/promotion-analytics/promotion-analytics.sqlite`. Folder 0700,
database and its `-wal`/`-shm` files 0600. `*.sqlite*` files are git-ignored. The COUPON DIRECTOR write store
(`coupon-write.sqlite`) is opened read-only (`{ readOnly: true }`) and never written.

- `openAnalyticsStore(path)` opens an existing store only; a missing file is an error. `initAnalyticsStore(path)` is the
  one explicit creation step. `server.mjs` does not import this module, so a deploy or restart creates nothing.
- Schema version is SQLite `user_version` (1). A store with a newer version is refused. Migrations are explicit, one
  version at a time, in a transaction, after a backup; they only add tables or columns and never rewrite audience
  classifications or snapshot revisions.
- Backup: `backupAnalyticsStore(db, dest)` writes a consistent copy (`VACUUM INTO`, 0600) with every campaign, audience
  row and snapshot revision. Restore is opening that copy in place of the store.

## Issue ledger contract

The caller passes `{ complete, issuedCount, rows }`: `complete: true` only when every page was read, `issuedCount` the
coupon's Cafe24 `issued_count`, and `rows.length === issuedCount` with distinct issue numbers. A missing page, a
duplicate issue number or a count mismatch refuses the import; nothing is aggregated.

| Table | Key | Holds |
|---|---|---|
| `campaigns` | `campaign_id` | The campaign document (JSON, `schemaVersion` 1), its hash, status, created/updated time |
| `campaign_coupons` | `campaign_id, coupon_no` | Zero or more coupons per campaign, with a terms snapshot |
| `audience` | `coupon_no, issue_no` | One row per issue of the coupon: campaign, action, member ID, issue and expiry time, classification, test flag, exclusion reason, source, verified time, import basis |
| `snapshots` | `campaign_id, point, calc_version, revision` | Snapshot payload with as-of time, collection time, source, completeness, UNVERIFIED reasons |

## Campaign document

`campaignId`, `campaignName`, `campaignType` (CRM_CONVERSION, SIGNUP, WINBACK, VIP, SEASONAL, CLEARANCE, OTHER),
`objective`, `primaryKpi`, `secondaryKpis`, `targetDefinition`, `coupons` (may be empty), `campaignStartAt`,
`campaignEndAt`, `baselinePeriod`, `reportingWindows` (default 0, 7, 14, 30, 60, 90), `campaignStatus` (DRAFT, ACTIVE,
ENDED, CANCELED). Registering the same document again changes nothing; other settings under the same ID need
`updateCampaign` with the `updatedAt` that was read.

## Audience rules

- Attribution only through an approved COUPON DIRECTOR issue action whose `campaign` is this campaign. Never a coupon name.
- The complete Cafe24 issue ledger of the coupon must be supplied; an incomplete or inconsistent ledger is refused.
- Only items with status `verified` whose issue number and member match the ledger become `CUSTOMER` (or `TEST`) rows of
  the action. Submitted, uncertain, failed, mismatch and unsent items are reported as skipped, never counted.
- Ledger issues no imported action claims are stored as `EXCLUDED` (or `TEST`) with the reason.
- A `CUSTOMER` row (claimed by an action) never changes campaign. A later verified action may claim an `EXCLUDED`
  ledger-only row, of its own campaign or another one. A `TEST` row stays `TEST` with its reason, and only an action of
  its own campaign may claim it; another campaign's claim is reported as a conflict.
- Every claim writes the previous row to `audience_changes`. `audienceSummary(db, id, { asOf })` replays that history,
  so a campaign's earlier counts (for example an exclusion later claimed by another campaign) stay reproducible and an
  issue is never counted in two campaigns at the same time.
- `audienceSummary` counts `issuedCouponCount` per CUSTOMER issue row and `uniqueCustomerCount` per distinct member
  (one member may hold coupons of several coupon numbers); `testIssueCount` and `excludedIssueCount` are issue rows.
- The test member list and the explicit test issue numbers in force at import are copied into each row
  (`import_basis`). Re-importing never reclassifies a row: differences are returned as conflicts.
- An issue number belongs to one campaign only (`coupon_no, issue_no` key): another campaign's action is reported as a
  conflict. `audienceSummary` and snapshots carry counts only; `saveSnapshot` refuses payloads with member IDs, and
  `computeBaseline` returns per-member rows only with `includeMembers`.
- Member IDs are stored because they key the Cafe24 order reads; no name, contact or address is stored. A pseudonymous
  key needs a stable secret (`CRM_PSEUDONYM_KEY` is not set in production).

## Baseline

`baselinePeriod(issuedAt, 90)` gives the 90 whole KST days before the issue day (issue 2026-12-11 → 2026-09-12 to
2026-12-10). Orders placed on the issue day before the issue time are outside the baseline.

`computeBaseline(audience, ordersByMember, period)` counts distinct `CUSTOMER` members, and orders with `paid = T` and
`canceled = F` at `actual_order_amount.payment_amount` (the member tools' definition), each order ID once. It returns
`issuedCouponCount`, `uniqueCustomerCount`, `buyers`, `nonBuyers`, `paidOrders`, `paidAmount`, `partialClaimOrders`,
`readCompleteness` and `completeness`:

- `PARTIAL`: some member's order read is incomplete; that member and every dependent total are null (never 0).
- `UNVERIFIED`: an order with paid state other than T/F, a missing or unknown canceled state, a partial cancel
  (`canceled = M`, net sales unverified) or an invalid payment amount; the member's counts or amount are null.
- `INCONSISTENT`: the same order ID under two members; nothing is summed.
- `COMPLETE` only when every member, order and amount is decided.

Partial cancel/refund netting is UNVERIFIED. 90 days without an online order is not classified as first purchase or
dormancy.

## Snapshots

Points `BASELINE`, `D+n` and `DAILY:YYYY-MM-DD`; `reportingPoints(issuedAt)` gives D+0 … D+90 from the issue time.
A snapshot is the result as computed at its as-of time and is never recalculated; the audience ledger is the current
state. To compare, read the ledger at the snapshot time with `audienceSummary(..., { asOf })`. Saving the same point and
calc version with the same content adds nothing. A different content (for example a cancel
seen later) is stored as the next revision; earlier revisions stay readable through `snapshotHistory`.

## First campaign (design draft, not registered)

`garage-receipt-final`, coupon `6086973523300001311`, action `31a160a2-d716-4795-a6a9-60e2ff223939`, type
CRM_CONVERSION, primary KPI online purchase conversion of the audience. The test issue `6086973556601830181` is excluded
by issue number. Registration in production needs a separate approval.
