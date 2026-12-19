# Coupon Intelligence · STEP 4-B

## Collection and storage

`collectCouponLedger(get, options)` reads one shop (optionally one exact coupon). The transport is the existing
`couponReadHttpGet` adapter or an injected equivalent. `openCouponLedgerStore(path).collect(get, options)` also
appends the snapshot to a dedicated SQLite file. Supply a separate local database per mall and never point it at
the coupon writer database. A foreign schema is rejected. Scope is shop, full inventory or exact coupon, and
source (`CAFE24_GET` or `FIXTURE`). An append is atomic. `latest({ completeOnly: true, ...scope })` retrieves the
last observed complete ledger independently of newer partial attempts. Read freshness from `snapshot_at` and
`as_of`, and compare against the latest attempt before presenting fallback data.

- Inventory uses GET /coupons, 100 rows per request and offset up to 8000. For the whole inventory both passes
  reconcile the unique coupon count with GET /coupons/count. The exact-coupon filter must return only that coupon.
- GET /coupons/{coupon_no}/issues starts with offsets 0–8000. Beyond the last full offset page the documented
  `since_issue_no` continues after the last observed issue number, without an offset. The cursor requires strictly
  increasing numeric issue numbers, compared without converting them to JavaScript Number. Unordered,
  non-advancing, unsupported, or budget-limited continuation is partial. Condition-based type T coupons have no
  complete issued roster in this endpoint and remain partial.
- A duplicate identity, conflicting row, missing count, total mismatch or inconsistent inventory leaves the
  snapshot PARTIAL. Each clean ledger is read twice and compared by issue identity and row content, including
  usage and order linkage. Inventory is read before and after. This detects observed changes, not changes that
  occurred and reverted between reads or consistent upstream cache staleness. No upstream transactional read
  timestamp exists here. `started_at` to `as_of` is the observation window, not historical reconstruction.
- Collection is sequential, with a process-local pace of ten GET starts per second and a maximum of 2,000 attempts
  including retries. Retryable transport failures, 429 and 5xx receive at most two backoff retries. Authorization
  failures are not retried. Other applications sharing the Cafe24 rate budget are outside this local throttle.
- Snapshot metadata stores the observation times, source, warnings and completeness. Coupon rows hold explicit
  campaign/TEST metadata, and issue rows are joinable by shop plus coupon number. The issue identity adds issue
  number to that key. The module stores no member ID or digest and emits no raw error text. Order numbers remain
  in the local snapshot for STEP 4-C and are not returned by the MCP performance tool.

Callers supply a coupon-number-to-campaign map and an explicit set of TEST coupon numbers. The direct MCP lookup
reuses the existing TEST registry when available. Whole-shop performance is withheld when the TEST registry was
not supplied. Coupon names do not classify TEST or assign campaigns. Unmapped coupons are UNCLASSIFIED.

## STEP 4-B summary definitions

- Confirmed aggregates require a COMPLETE ledger. TEST coupon issues are excluded. Issued count is the number
  of reconciled, unique issue rows. Used count includes explicit used flags only, and is null with any unknown
  use flags. Usage rate is used divided by issued, null for zero issues or unknown use.
- Unused valid/expired counts use explicit unused flags and a parsed expiry timestamp against `as_of`. Missing
  or invalid expiry and unknown use flags are counted as validity unverified. Linked orders count distinct known
  order numbers on used issues. A shared order appears once in the whole sample and can appear in more than
  one campaign. Campaign linked-order counts are not additive. Mean time to use in hours includes only sampled
  used issues with a valid chronological issuance and use timestamp. The sample count is reported.
- Discount cost, refund-adjusted net sales, contribution margin and rate, and incremental sales stay null. No
  order-data or profitability computation runs in this collector or in the MCP performance summary.

## STEP 4-C dependency · orders and refunds

Join the reconciled issue to the order using exact shop and `related_order_id`. Validate the order identifier
against the response and map each discount to its supported coupon issuance or definition identifier. Keep
`order_item_code` as the line key and a verified provider refund/claim event ID as the adjustment key. Record
whether a match is exact, ambiguous or missing. Without exact evidence, retain the order link for review and
leave coupon-level money null. Preserve sale and adjustment timestamps/amounts separately for period reporting.

An order can have several coupons and several item discounts. Build an application ledger keyed by shop, order,
verified coupon identity, discount scope and item code when line-scoped. Deduplicate applications before totaling.
Validate against the order coupon endpoint, order header/payment amount and item amounts using real examples of
order-only, item-only, mixed, multi-coupon and partial return cases. Determine whether each header amount is an
inclusive control total or a standalone order-level amount before summing or allocating. If inclusive, require
reconciled item components and calculate only the proven residual. If standalone, add disjoint, verified
components. Keep member-grade discounts separate. An order's net sales may be allocated with an explicit
validated share or kept unattributed. Summing duplicated orders across campaigns is invalid. Discount cost is
reported separately from net sales and must not be deducted again from already discounted net sales.

For partial return `20261122-0000061`, the supplied order-level values are `actual.payment_amount = 696000`
and `actual.order_price_amount = 498000`. Actual refund remains UNVERIFIED. The difference 198000 is not an
observed cash refund. `cafe24OrderAmount` prioritizes positive actual payment and uses order-price/payment fallback
and stored-value logic. It returns one shared sales-oriented figure and does not establish a settled refund or
allocate discounts to specific returned items. Leave the function and existing reports intact. Obtain a
reconciled original payment, refund settlement and residual; verify taxes, shipping, quantities, credits/points,
discount reversals and refund timing before enabling net sales. Contribution then needs verified VAT,
COGS, commissions and payment fees. Incrementality requires a counterfactual cohort, even after these sources
are verified.

Official endpoints:
[Coupon inventory](https://apidocs.cafe24.com/docs/admin/get-coupons),
[Coupon count](https://apidocs.cafe24.com/docs/admin/get-coupons-count),
[Issue ledger](https://apidocs.cafe24.com/docs/admin/get-coupons-by-coupon-no-issues).
