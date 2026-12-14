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

## Snapshot states (STEP 2-C)

Each snapshot stores `readCompleteness` (COMPLETE, PARTIAL, UNAVAILABLE: how much of the source was read) and
`completeness` (COMPLETE, PARTIAL, UNVERIFIED, INCONSISTENT, UNAVAILABLE: the state of the computed figures) with the
UNVERIFIED reasons. `completeness` is never COMPLETE over a read that is not COMPLETE, and UNVERIFIED or INCONSISTENT
results are stored as such. A `BASELINE` payload holds only `BASELINE_FIELDS` (aggregates, no member IDs).

`audienceSummary` before a campaign's first audience import (or with none) returns `audienceStatus: NOT_IMPORTED` and
null counts, never 0.

## Operator commands

`scripts/promotion-analytics-ops.mjs`, run by hand on the service host (Render shell). `server.mjs` imports neither
module, so a deploy or restart creates nothing. Cafe24 is read only through the server's own GET gateways
(`/api/coupon-director`, `/api/member-director`, at `MCP_UPSTREAM_BASE_URL` or `http://127.0.0.1:$PORT`) with the
existing `COUPON_READ_BASIC_AUTH` and `MEMBER_READ_BASIC_AUTH`; there is no second Cafe24 token user. The COUPON
DIRECTOR write store is opened read-only (SQLite may add its usual `-wal`/`-shm` side files; the database file is not
changed). Output carries counts and states only, never member IDs.

| Command | Writes | Does |
|---|---|---|
| `preflight` | no | WORK_DIR, persistent disk (`--persistent-root`, default `/var/data`), free space, permissions, store and coupon store presence, SQLite and schema version (read from the file header), path collision, backup room. Creates no file. |
| `preview --input <file>` | no | Reads the coupon, every issue page and the coupon again, the approved action, and every customer's orders; prints counts, baseline, blockers and the plan hash. |
| `initialize --execute` | yes | Creates the empty store after a clean preflight. Refuses an existing store. |
| `register --input <file> --plan-hash <hash> --execute` | yes | Rebuilds the plan live; refuses a different hash or any blocker; then registers the campaign, imports the audience and saves the BASELINE snapshot in one transaction. |
| `verify --input <file>` | no | Compares the stored campaign, audience counts and latest BASELINE revision with a live plan. |
| `backup --execute` | yes | `VACUUM INTO` copy under `promotion-analytics/backups/`, after preflight. |

Campaign input: `docs/promotion-campaigns/<campaignId>.json` (campaign document, coupon, approved action, test issue
numbers with reasons, expected counts). It holds no member IDs; customers come only from the action's VERIFIED items.
The coupon terms snapshot is taken from the live coupon, which must equal the terms the issue was approved with.

Plan blockers (registration refused): issue pages not read to the end; issued_count or terms changed during the read
(the read is then incomplete and refused); rows not equal to issued_count; duplicate issue numbers; an action of another
campaign; action items that are not verified or do not match the ledger member; live terms different from the approved
terms; an excluded issue number that is not a test issue; missing issue or expiry times; customer issues on different
days; a baseline period different from the campaign's; incomplete or inconsistent order reads; any figure different from
`expect`. Expected figures are checks only: a difference holds the registration and is never adjusted.

Read limits: issue ledger 100 rows per page up to offset 8000 (8,100 rows; a full last page = incomplete). Orders per
member in 89-day windows, 100 per page, 10 pages per window (1,000 orders; more = that member incomplete). This analysis
read is separate from the COUPON DIRECTOR issue safety check, whose 299-row ledger limit is unchanged.

Minimum free space: 100 MiB (10% of the 1 GB disk). One campaign is about 20 audience rows and ~100 snapshot revisions
(under 1 MB), so a year of monthly campaigns stays under 5 MB, plus a backup copy; the margin keeps the token store,
coupon write store and caches clear of a full disk.

Recovery: REGISTER is one transaction, so a failure leaves no campaign, audience rows or snapshot. Run PREVIEW again and
REGISTER with the new hash. Re-running a registered plan adds nothing (same campaign document, unchanged audience rows,
same snapshot content). A later change in orders appears as a VERIFY difference; the stored BASELINE is not overwritten.

Order for the first campaign (each write step needs its own approval):
1. `preflight` and record free space and paths.
2. `preview --input docs/promotion-campaigns/garage-receipt-final.json`: check counts 11 / 10 / 10 / 1, baseline
   1 / 9 / 2 / 327,000 and no blockers.
3. `initialize --execute`.
4. `register --input … --plan-hash <hash from step 2> --execute` (PREVIEW again if anything changed).
5. `verify --input …`, then `backup --execute`.

Path safety: `preflight` compares real paths (symbolic links resolved) of WORK_DIR and the persistent disk, refuses a
symbolic link at the analytics folder, its `backups` folder or the store file, and refuses a store path inside the
coupon write store's folder.

Backups: `backup --execute` copies only the analytics store; an existing backup file is never overwritten and a failed
copy leaves no partial file. The copy is on the same disk, so it is not a backup against loss of the disk itself.
Render's own disk snapshots (every 24 hours, kept 7 days) restore the whole disk only, including the coupon write store
and other data, so they are not used to restore this store alone.

## STEP 2-C-A additions

- `verify` opens the store strictly read-only (`openAnalyticsStoreReadOnly`): no file creation, chmod, PRAGMA or schema
  change; a missing store, another schema version or a missing table is refused. SQLite may still add its `-wal`/`-shm`
  side files when a read-only reader opens a WAL database; the database file and its mode are unchanged.
- `preflight` also refuses a missing or unreadable coupon write store.
- The plan hash includes a normalised order fingerprint per member (order ID, order time, paid, canceled, payment
  amount, read completeness), sorted so row or key order does not change it. It is never printed or stored.
- REGISTER checks that the stored audience equals the planned rows (coupon, issue number, member, action,
  classification, test reason, issue and expiry time), not only their counts. VERIFY reports the kinds of difference
  with counts, and never matches while the live plan has blockers or is not COMPLETE.
- Exact times: each customer issue time must equal the time the approved action verified and `campaignStartAt`; each
  expiry must equal `campaignEndAt`.
- The BASELINE holds only pre-issue purchases and the fixed audience counts. Current coupon use (`used_coupon`, T/F
  decided, anything else unverified) is shown by PREVIEW and VERIFY as `currentCouponUsage` and is not part of the plan
  hash or the BASELINE; D+N and DAILY snapshots will carry it. `asOf` is the issue time; `collectedAt` the save time.
- `baseline_members`: per distinct customer, BUYER / NON_BUYER / UNVERIFIED for the baseline window, calc version,
  period, basis (order counts) and collection time; saved in the REGISTER transaction. The first revision is the fixed
  classification; a later correction is a new revision. Member IDs there are internal; output carries counts only. No
  first-purchase or dormancy classification.
- The first registration of `garage-receipt-final` needs, in `expect`: 11 / 10 / 10 / 1 / 0 issues, 1 / 9 / 2 /
  327,000 baseline, readCompleteness and completeness COMPLETE, and no blockers.
