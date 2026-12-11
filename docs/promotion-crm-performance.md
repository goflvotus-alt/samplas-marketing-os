# PROMOTION ANALYTICS — CRM purchase conversion and repeat purchase (STEP 4)

`scripts/promotion-crm-performance.mjs` measures what a campaign's stored CUSTOMER audience bought after exposure, with or without the campaign coupon.

- `computeCrmConversion` is pure.
- `collectCrmConversion` reads through the existing GET gateways only.
- `initialBaselineStatus` reads each member's **first** `baseline_members` revision.
- `crmPayload` gives the aggregate payload (calc version `crm-conversion-v1`) a later snapshot would carry. **Nothing is saved here.** Saving, revision policy and automation come before STEP 6, with separate approval.

No schema change. No existing file is changed.

## Live status (2026-12-11)

| What | State |
|---|---|
| Coupon use of the garage campaign (STEP 3 live read, 2026-12-11 18:35:38 KST) | 0 used, 10 unused, 0 coupon orders: the last live measurement |
| Purchases of the whole audience after the issue (this module) | **not read live**: no conversion figure exists yet, and "no purchase" is not assumed |
| Every STEP 4 figure in the tests and reports | synthetic fixture |

## Reused

| Need | Existing code |
|---|---|
| Audience | `campaignAudience` rows (CUSTOMER only; TEST, EXCLUDED and unregistered issues never count) |
| Baseline group | first revision of `baseline_members` (same table as `baselineMemberCounts(…, "initial")`) |
| Member order history | `collectOrders` (STEP 2): `/api/member-director/orders`, 89-day windows (`splitWindows`), 10 pages of 100 per window, member filter enforced (`ordersIn`) |
| Order detail | `/api/coupon-director/orders/{id}?embed=items` (STEP 3 path) |
| Coupon use and links | `collectCouponPerformance` / `computeCouponPerformance` (STEP 3) per campaign coupon |
| Amounts | `strictMoney` (STEP 3) cross-checked with `cafe24OrderAmount` |
| Read timing | `COLLECT_GRACE_MS` (STEP 3): `AT_POINT`, `WITHIN_GRACE`, `LATE` |

The CRM report module (`crm-analytics.mjs`) works on the local order caches with pseudonymised members. It is not reused for the numbers, for two reasons:
- its lifetime first purchase needs cache coverage the campaign audience does not have;
- it counts partial claims at the remaining amount, while this module keeps their amount unverified.

It is reused for the repeat definition: each distinct valid order after the first one is a repeat.

## Audience and exposure

- **Customer:** a distinct member with a CUSTOMER issue. Several coupons count as one customer.
- **Exposure:** the member's earliest CUSTOMER issue time at or before `asOf`.
  - A member whose issues are all after `asOf` is not in that point's denominator.
  - An unreadable issue time leaves the member in the denominator as unverified (never dropped to raise the rate).
  - The audience given is today's stored rows (`campaignAudience`). An attribution change after a past point cannot be undone here (no as-of view of the rows).
- **Baseline group:**
  - `BUYER` and `NON_BUYER` come from the first stored revision.
  - A member without a stored status is in the `UNVERIFIED` group.
  - A later purchase never changes the group.
- **NON_BUYER** means no paid online order in the 90 days before the issue. It is not a new, first-time, dormant or offline-only customer. No lifetime classification is made here.

## Orders

- **Which orders:** the member list from the KST day of exposure to the KST day of `asOf`, then the exact time window exposure..`asOf` on `order_date`.
  - An order placed before exposure and paid later is not a campaign purchase.
- **Partial reads:** orders of an incomplete member read still prove a purchase. The member's history, first purchase and "no purchase" stay undecided. A STEP 3 order missing from an incomplete list proves nothing.
- **Detail:** every listed order with `paid` T and `canceled` F or M is read with its items. `canceled` T is taken from the list without a detail read, so a conflict between a full cancel and a normal item is not seen.
  - List and detail must agree on order ID, member, time, paid, canceled and payment amount. Otherwise the result is INCONSISTENT.
  - A listed order whose detail is not found is INCONSISTENT. A failed detail read makes the read PARTIAL.

| State | Rule | Purchase | Amount |
|---|---|---|---|
| `VALID` | paid T, canceled F, every item in an N status | yes | strict `payment_amount` equal to `cafe24OrderAmount`, else null |
| `PARTIAL_CLAIM` | paid T, canceled F or M, at least one N item, every other item in a C/R/E status | yes | null (net unverified) |
| `UNPAID`, `CANCELED` | paid F, canceled T | no | — |
| `PAID_AFTER_POINT` | `payment_date` after the point | no (at that point) | — |
| `CLAIM_UNVERIFIED` | no N item left (every item canceled, returned or exchanged) | undecided | — |
| `STATE_UNVERIFIED` | unknown item status code, items missing or without a code, canceled M with every item normal, unknown paid/canceled | undecided | — |
| `DETAIL_UNREAD`, `INCONSISTENT`, unreadable time | — | undecided | — |

- **Paid at the point:** proven only by a `payment_date` at or before it. Without one, the current paid state is used. `paymentTimeBasis` says which: `PAYMENT_DATE` or `CURRENT_PAID_STATE`.

- **Duplicates:** one order ID counts once, however often it is listed. Split delivery items are one order.
  - The same ID listed with different values, under two members, or as another member's row is INCONSISTENT.
- **Cancel and reorder:** a canceled order is not a purchase, and the reorder is a separate purchase. A replacement reorder cannot be told apart from a new purchase.

## Coupon attribution (per purchase order)

Two sources must agree:
- the STEP 3 ledger link `campaign → couponNo → issueNo → memberId → related_order_id → order` (current ledger state);
- the order's own coupon rows (`/orders/coupons`, read for every purchase order).

A current `used_coupon` F alone is not proof of non-use: a coupon used and later restored shows F.

| Class | Rule |
|---|---|
| `CAMPAIGN_COUPON_ORDER` | an issue of this member is LINKED to this order **and** the order's rows show a campaign coupon |
| `NO_CAMPAIGN_COUPON_ORDER` | no link, no campaign-coupon row, and every use of the member decided. It means this campaign's coupon was not used. Other coupons or member discounts may have been |
| `COUPON_ATTRIBUTION_UNVERIFIED` | a coupon's result is missing; the rows are unread or a full page of 100; link and rows disagree; a use is undecided or not LINKED |

- Rows naming another order are INCONSISTENT.
- Several campaign coupons: every coupon needs its own STEP 3 result at the same point. One missing result leaves every purchase's attribution unverified.
- Coupon use, order attribution and discount amount are three separate checks. The discount amount stays with STEP 3 (`actualCouponDiscountAmount`); it is not recomputed or added here.

**STEP 3 cross-check:** every LINKED order inside the member's window must be in the member list with the same values, in both the STEP 3 order and the detail. Otherwise the result is INCONSISTENT. The two modules never add the same order's money together.

**Customer types** are exclusive. Their sum is always `eligibleCustomerCount`.

| Type | Rule |
|---|---|
| `COUPON_ONLY` | only campaign coupon orders |
| `NON_COUPON_ONLY` | only orders without the campaign coupon |
| `MIXED` | both kinds of order |
| `NO_PURCHASE` | complete read, no purchase |
| `UNVERIFIED` | read or attribution not decided |

`couponPurchasingCustomerCount` (COUPON_ONLY + MIXED) and `nonCouponPurchasingCustomerCount` (NON_COUPON_ONLY + MIXED) overlap. They are never added together as purchasers.

## Metrics

| Metric | Numerator | Denominator | Null when |
|---|---|---|---|
| `purchaseConversionRate` | customers with ≥ 1 purchase after exposure | eligible customers | any customer undecided or the result is inconsistent |
| `byBaseline.<group>.conversionRate` | purchasers of the group | customers of the group | the group has an undecided customer, or the group is empty |
| `repeatPurchaseRate` | first buyers with a later distinct purchase order | first buyers | a first purchase or a later order is undecided |
| `repeatPurchasingCustomerCountDistinctDay` | the same, with the later purchase on another KST day | — | as above |
| `repeatWithinDays[d]` | first buyers who bought again within [first, first + d days], both ends included | first buyers whose d-day window ended by `asOf` | an order inside the window is undecided, or a first purchase is unknown |
| `averageOrderValue` | paid amount | purchase orders | the amount is not final |
| `averageSpendPerPurchasingCustomer` | paid amount | purchasing customers | the amount is not final |

**Always reported:**
- `observedCustomerCount`, `unverifiedCustomerCount` and `confirmedPurchasingCustomerCount`. A rate is never computed over the read customers only.
- `repeatWithinDays[d].observingCustomers`: first buyers whose window has not ended. They are never counted as "no repeat".
- `alreadyRepeatedObservingCustomers`: observing customers who already bought again. They stay out of the rate until their window ends (counting them early would raise it).
- `truncatedCustomers`: windows ending after the follow-up limit. They can never be observed and are never "no repeat".

**First purchase:** the earliest purchase after exposure (campaign-first, not lifetime-first). It is null when an undecided order comes before it or the history is incomplete. Orders at the same time are ordered by order ID. A canceled first order is skipped, and the next purchase becomes the first.
- Days to the first purchase count from exposure.
- Days to the repeat count from the first purchase to the second.

**Money:** paid orders after exposure, at `payment_amount` as Cafe24 sends it.
- **Totals** (`campaignAudiencePaidAmount`, coupon and non-coupon class amounts, first and repeat amounts): only when every customer and amount is decided.
- **`paidAmountConfirmedSubtotal`** is the confirmed part only. It is never the total.
- **Net sales:** amounts are known only for claim-free orders, so net equals paid. A partial claim makes the total null.
- **Breakdown:** coupon + non-coupon amounts, and first + repeat amounts, each add up to the total. `amountBreakdownStatus` is COMPLETE only when every amount and attribution is decided. The total can be final while the coupon split is not (`unverifiedAttributionPaidAmount`).
- **Safe sums:** a sum outside the safe integer range is null.
- **`financialMethod`:** `PAYMENT_AMOUNT_AS_SENT_REFUND_NET_UNVERIFIED`.
- **Three amounts, kept apart:**
  - campaign audience sales after exposure;
  - campaign coupon order sales;
  - incremental sales: `causalLift` is always null. There is no control group, so a purchase after exposure is not proof of incremental sales.

**0 versus null:** 0 means a complete read found none. Null means unknown.

**States:**
- `readCompleteness`:
  - `UNAVAILABLE`: no member read.
  - `PARTIAL`: a member read incomplete or short of the window, a detail read failed, or a coupon result missing.
- `completeness`: `COMPLETE`, `PARTIAL`, `UNVERIFIED`, `INCONSISTENT` or `UNAVAILABLE`, as in STEP 2 and STEP 3.
- **Separate statuses:** `purchaseStatus`, `attributionStatus`, `financialStatus`, `repeatStatus`.

## Time

- **Inputs:**
  - The window must have `startAt <= endAt`.
  - `asOf` must not be after `collectedAt`.
  - `collectionStartedAt` is recorded and must not be after `collectedAt`.
- **Phase:**
  - `CAMPAIGN` while `asOf <= endAt`.
  - `FOLLOW_UP` after `endAt`, for at most `followUpDays` (default 90). Later points are refused, so the observation never runs without limit.
  - A purchase after the coupon's expiry is never a coupon order: STEP 3 refuses a use after expiry.
- **Read timing:**
  - `LATE` (more than one hour after `asOf`) is an observation, and `completeness` is UNVERIFIED.
  - Within the hour is allowed collection delay. It is not proof of the exact past state: an order canceled or claimed between the point and the read shows its current state.
- **No exact re-collection of past points.** The audience given must be the one stored at that point (`campaignAudience` today; there is no as-of view of rows).

- **One point everywhere:** the collector passes one explicit `asOf` (default: the collection start) to STEP 3 and STEP 4. A coupon result at another point is refused.
- **A failed coupon read** does not stop the purchase figures. That coupon's attribution stays unverified.

## Calls (collector)

Per campaign:
- **STEP 3 coupon read:** 2 coupon reads, ⌈issues/100⌉ ledger pages, and 2 reads per linked order.
- **Per customer:** ⌈days/89⌉ order-list calls (more pages for over 100 orders in a window).
- **Per listed paid, not-fully-canceled order:** 1 detail read and 1 coupon-row read.
- **Memoised:** an order read by STEP 3 is not read again.

Estimates:
- **Garage (10 customers, under 89 days):** 10 list calls, 2 calls per candidate order, and 3 coupon calls without uses.
- **Signup campaign of 5,000 customers at D+30:** about 5,000 list calls, plus 2 calls per candidate order, plus the ledger (50 pages for 5,000 issues).
- No retry: a failed read stays failed and the result PARTIAL. Reads run one after another.
- This sequential collector is **not** fit for large automated runs as is. Batching, rate limits, retries and scheduling are STEP 6.
- Signup and coupon-free campaigns need a separate audience registration contract first.

## Personal data

- The payload is aggregates only (`CRM_FIELDS`): no member ID, order ID, name, contact or address.
- `internal` keeps member and order IDs for the computation only. It never leaves the process.
- Fixtures use synthetic members.

## Not verified live

- No real campaign purchase existed at 2026-12-11.
- **Field values not yet seen on a real campaign order:**
  - the item `order_status` codes after an exchange or return;
  - `payment_amount` after a partial claim;
  - the `related_order_id` link.
- **Order times:** the member list `order_date` format is the one the baseline used (live 2026-12-11). Exact-second exposure comparison relies on it.
