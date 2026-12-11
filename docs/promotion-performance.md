# PROMOTION ANALYTICS — coupon use and order performance (STEP 3)

`scripts/promotion-performance.mjs` links the stored CUSTOMER audience of a campaign coupon to the Cafe24 issue
ledger, the related orders and the orders' coupon rows. It computes counts, the coupon's own discount and order
amounts with explicit verification states. It writes nothing. A caller can store `performancePayload(result)` as a
`D+n` or `DAILY:YYYY-MM-DD` snapshot (calc version `coupon-usage-v1`) with `saveSnapshot`. Storing it in production
needs separate approval.

No schema change. The existing `snapshots` table keeps the revisions: a later cancel or refund is a new revision, and
earlier revisions stay readable. The BASELINE, the audience and `baseline_members` are read only.

## Sources (all through the existing COUPON DIRECTOR GET gateways)

| Item | Gateway path | Fields used | Status |
|---|---|---|---|
| Issue ledger | `/api/coupon-director/coupons/{no}/issues` (all pages, between two `/coupons` reads) | `issue_no`, `member_id`, `used_coupon`, `used_date`, `related_order_id` | Fields live-checked 2026-12-02 (names); `used_coupon` T/F live; `related_order_id` value not yet seen on a used issue |
| Order | `/api/coupon-director/orders/{order_id}?embed=items` | `member_id`, `paid`, `canceled`, `initial_order_amount.coupon_discount_price`, `actual_order_amount.payment_amount`, item `order_status` | Names live-checked; values seen in the local order cache |
| Order coupons | `/api/coupon-director/orders/coupons?order_id=` | `coupon_no`, `coupon_value_final` | UNVERIFIED: every checked order had no coupon, and the field meanings were not readable in the official docs |

Order amounts use `cafe24OrderAmount` (`scripts/cafe24-order-amount.mjs`), the same function as the sales, CRM and
advertising reports.

## Per issue

Four separate attributes:

- **usage:** `UNUSED`, `USED`, `USAGE_UNVERIFIED`.
  - `USAGE_UNVERIFIED` applies when `used_coupon` is not T/F, or when the ledger is incomplete or duplicated.
- **link:** `LINKED`, `USED_ORDER_UNLINKED`, `ORDER_NOT_FOUND`, `ORDER_UNREAD`, `ORDER_MEMBER_MISMATCH`.
- **order:** `VALID`, `CANCELED`, `UNPAID`, `PARTIAL_CLAIM_UNVERIFIED`, `CLAIM_OR_EXCHANGE_UNVERIFIED`, `STATE_UNVERIFIED`.
  - `VALID` means all of these hold: `paid` is T, `canceled` is F, and every item is in an `N` status.
  - `canceled` M (partial claim) and any item in a claim or exchange status stay unverified. No refund or exchange amount is guessed.
- **detail:** `CONFIRMED`, `COUPON_DETAIL_MISMATCH`, `DETAIL_UNREAD`, `AMOUNT_UNVERIFIED`.
  - The discount is the sum of `coupon_value_final` over this coupon number's rows only.
  - It must not exceed the order's total coupon discount.
  - It is never computed as the coupon rate times the amount.

## Metrics (CUSTOMER issues of the coupon only; TEST and EXCLUDED never count)

- **Usage counts:**
  - `usedCouponCount`, `unusedCouponCount`, `uniqueCouponUsers`, `couponUsageRate` (used / issued).
  - All are `null` unless the ledger is complete, has no duplicate issue numbers, and every issue's usage is decided.
- **Order counts:**
  - `linkedCouponOrderCount` counts unique order IDs linked to this campaign.
  - `validCouponOrderCount` and `uniqueCouponOrderCustomers` count VALID orders only. They are `null` until every used issue is resolved.
- **Unresolved counts:** `unlinkedUsedCouponCount` (no order, not found, other member), `canceledCouponOrderCount`, `partialClaimOrderCount`, `unverifiedOrderCount`.
- **Money: totals only when every used issue is resolved, otherwise `null`.**
  - `couponOrderPaidAmount`: sum of `cafe24OrderAmount` over VALID orders. Canceled orders are excluded, never subtracted.
  - `couponOrderPaidAmountConfirmedSubtotal`: the confirmed part. Never report it as the total.
  - `couponOrderNetSales` and `verifiedRefundAmount`: only when no linked order has a claim. In that case net equals paid, and the verified refund is 0.
  - `actualCouponDiscountAmount`: sum of the CONFIRMED discounts.
- **`financialMethod`:** `UNVERIFIED_NO_LIVE_COUPON_ORDER`. A complete read can give money 0 (no use), but the method itself is unverified until the first real coupon order is checked.
- **0 versus null:** 0 means a complete read found none. `null` means the value is not known.
- **Several campaigns:** `combineCampaignOrders` counts each order once. An order linked by more than one campaign is counted in `attributionUnresolvedOrderCount` and is never assigned to one campaign.
- **Cancel, coupon restore and reuse:** the ledger shows only the current state. Earlier use stays visible in earlier snapshot revisions.

## Time attribution

- **Inputs:** `computeCouponPerformance` takes the campaign `window` (`startAt` and `endAt`, required). For a D+n or DAILY figure it also takes `asOf` and `collectedAt`.
- **Uses:**
  - A used issue without a readable `used_date` stays unverified.
  - A use before the campaign start is inconsistent.
  - A use after the point (or after the campaign end) is not counted for that point.
- **Orders:** an order with a missing order time, or an order time outside the campaign start..point, is `ORDER_TIME_UNVERIFIED`.
- **Reading a point later:** Cafe24 shows only the current use state. A read made more than one hour after `asOf` stays UNVERIFIED, because a use before the point that was later restored cannot be seen. Past points cannot be re-collected exactly. They exist only as the snapshots taken at the time.

## Amount checks

- **Paid amount:** a VALID order's paid amount must be its own `actual_order_amount.payment_amount`, and `cafe24OrderAmount` must return the same value. A fallback amount (another field, or a stored-value restore) and an unreadable value give `AMOUNT_UNVERIFIED`. Neither becomes 0.
- **Coupon rows:**
  - A coupon row repeated as is counts once.
  - Two different rows for one order item are a conflict.
  - A row without `order_item_code` is refused.
- **Order-level cross-check:** the initial and actual order-level `coupon_discount_price` must be equal and readable. This holds for a claim-free order. The sum of this coupon's rows must not be larger.
- **Ledger:** the rows must equal `issued_count`. Duplicate issue numbers make the ledger inconsistent.
- **Several campaigns:** if one order is read with a different state or amount in two results, `combineCampaignOrders` reports `conflictingOrderCount` and leaves the totals `null`.
- **completeness and financialMethod are separate.** `completeness: COMPLETE` means the read and the computed figures are complete under these rules. It does not mean the money method was verified on a real order: `financialMethod` stays `UNVERIFIED_NO_LIVE_COUPON_ORDER` until the first real coupon order is checked.
- **Canceled orders:** `actualCouponDiscountAmount` and the paid amounts cover VALID orders only. A fully canceled order is left out. Its discount and refund are not asserted as 0, and `verifiedRefundAmount` is `null` whenever a linked order has a claim.
- **BASELINE:** a performance payload cannot be saved as BASELINE (`BASELINE_FIELDS` refuses it).
- **Existing COUPON DIRECTOR tools:** this module does not use `get_coupon_orders` (10-order cap), `get_coupon_performance` (money fixed to null) or the missing `buildCouponPerformance`. Those stay unchanged.

## Limits

- One `/orders/{id}` call and one `/orders/coupons` call per linked order.
- The ledger read follows the existing 81 pages of 100 issues (offset at most 8,000).
- More than 100 coupon rows on one order counts as a failed read.

## First real coupon order: read-only checks

1. Check that `related_order_id` matches the order and the member.
2. Check the `coupon_no` and `coupon_value_final` meaning against the admin screen.
3. Check that this coupon's value is not larger than `initial_order_amount.coupon_discount_price` and the item `coupon_discount_price`.
4. Check the payment amount against the admin screen.
5. For a partial claim: confirm whether `actual_order_amount.payment_amount` is the net after the claim.
   - In the local cache, 48 of 62 orders with `canceled` M had an actual payment below the initial payment, and 14 had the same amount. So it stays unverified.
