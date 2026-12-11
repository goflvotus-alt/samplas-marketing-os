# PROMOTION ANALYTICS — coupon use and order performance (STEP 3)

`scripts/promotion-performance.mjs` links the stored CUSTOMER audience of a campaign coupon to:
- the Cafe24 issue ledger,
- the related orders,
- the orders' coupon rows.

It computes counts, the coupon's own discount and the order amounts, each with an explicit verification state.

- `computeCouponPerformance` is pure.
- `collectCouponPerformance` reads through the existing COUPON DIRECTOR GET gateways only.
- `savePerformanceSnapshot` stores a result as the `D+n` or `DAILY:YYYY-MM-DD` snapshot of its own point (calc version `coupon-usage-v1`). In production this needs separate approval.

No schema change. The existing `snapshots` table keeps the revisions: a later cancel or refund is a new revision, and earlier revisions stay readable. The BASELINE, the audience and `baseline_members` are read only.

## Sources (all through the existing COUPON DIRECTOR GET gateways)

| Item | Gateway path | Fields used | Status |
|---|---|---|---|
| Issue ledger | `/api/coupon-director/coupons/{no}/issues` (all pages, between two `/coupons` reads) | `coupon_no`, `issue_no`, `member_id`, `used_coupon`, `used_date`, `related_order_id`; `issued_count` from `/coupons` | Field names live-checked 2026-12-02. `used_coupon` T/F seen live. `related_order_id` value not yet seen on a used issue |
| Order | `/api/coupon-director/orders/{order_id}?embed=items` | `order_id`, `member_id`, `order_date`, `paid`, `canceled`, `initial_order_amount.coupon_discount_price`, `actual_order_amount.payment_amount`, `actual_order_amount.coupon_discount_price`, item `order_item_code`, `order_status` | Names live-checked. Values seen in the local order cache |
| Order coupons | `/api/coupon-director/orders/coupons?order_id=&limit=100` | `order_id`, `order_item_code`, `coupon_no`, `coupon_value_final` | UNVERIFIED: every checked order had no coupon, and the official docs did not render the field tables |

Paid amounts are cross-checked with `cafe24OrderAmount` (`scripts/cafe24-order-amount.mjs`), the same function as the sales, CRM and advertising reports. That function is not changed.

## Identifiers

- **Stored audience:** the stored CUSTOMER issue numbers must be unique.
- **Ledger:**
  - `rows` must be an array.
  - `issued_count` must be a non-negative integer equal to the number of rows.
  - Every row must carry a valid issue number of this coupon, with no duplicates.
  - Each customer issue must be in the ledger with the stored member.
- **Order:**
  - The returned `order_id` must be the requested `related_order_id`. A same-member order returned under another ID is `ORDER_ID_MISMATCH`.
  - The order must belong to the issue's member.
  - It must have an items array in which every item carries an `order_item_code`. Otherwise the read counts as failed.
- **Coupon rows:**
  - A row's `order_id`, when given, must be this order.
  - Every row must name one of this order's items.
  - A row without an item (an order-level coupon) is not attributed until the live contract is checked.

## Per issue

Four separate attributes:

- **usage:** `UNUSED`, `USED`, `USAGE_UNVERIFIED`.
- **link:** `LINKED`, `USED_ORDER_UNLINKED`, `ORDER_NOT_FOUND`, `ORDER_UNREAD`, `ORDER_ID_MISMATCH`, `ORDER_MEMBER_MISMATCH`.
- **order:** `VALID`, `CANCELED`, `UNPAID`, `PARTIAL_CLAIM_UNVERIFIED`, `CLAIM_OR_EXCHANGE_UNVERIFIED`, `ORDER_TIME_UNVERIFIED`, `AMOUNT_UNVERIFIED`, `STATE_UNVERIFIED`.
  - **VALID** needs all of these:
    - `paid` is T and `canceled` is F;
    - every item is in an N status;
    - a strict `actual_order_amount.payment_amount` equal to `cafe24OrderAmount`. A fallback amount (another field, or a stored-value restore) is `AMOUNT_UNVERIFIED`.
  - **Not guessed:** partial claims (`canceled` M) and claim or exchange items stay unverified. No refund or exchange amount is guessed.
- **detail:** `CONFIRMED`, `COUPON_DETAIL_MISMATCH`, `DETAIL_UNREAD`, `AMOUNT_UNVERIFIED`.

## Metrics (CUSTOMER issues of the coupon only; TEST, EXCLUDED and other issues never count)

- **Usage:** `usedCouponCount`, `unusedCouponCount`, `uniqueCouponUsers`, `couponUsageRate` (used / issued). These are `null` unless the ledger contract holds and every issue's usage is decided. Usage counts stay available when an order read fails.
- **Orders:**
  - `linkedCouponOrderCount` counts unique order IDs.
  - `validCouponOrderCount` and `uniqueCouponOrderCustomers` are set only when every used issue is resolved.
  - `unlinkedUsedCouponCount` counts uses with no order, not found, another ID or another member.
  - `canceledCouponOrderCount`, `partialClaimOrderCount`, `unverifiedOrderCount`.
- **Money:** `amountScope: VALID_ORDERS_ONLY`. Totals only when every used issue is resolved, otherwise `null`.
  - `couponOrderPaidAmount`: the paid total.
  - `couponOrderPaidAmountConfirmedSubtotal`: the confirmed part only. It is never the total.
  - `couponOrderNetSales` and `verifiedRefundAmount`: only when no linked order has a claim. Then net equals paid and the refund is 0.
  - `actualCouponDiscountAmount`: this coupon's confirmed discount on VALID orders.
  - **Canceled orders:** a fully canceled order is left out of every amount. That leaves a 0 in the totals; it is not a claim that the canceled order's discount or refund was 0. Its refund is unknown, so `verifiedRefundAmount` is `null`.
- **0 versus null:** 0 means a complete read found none. `null` means unknown.
- **`completeness` and `financialMethod` are separate.**
  - `completeness: COMPLETE` means the read and the figures are complete under these rules.
  - `financialMethod` stays `UNVERIFIED_NO_LIVE_COUPON_ORDER` until the first real coupon order is checked.
- **Read states:**
  - **`readCompleteness`:**
    - `UNAVAILABLE`: no ledger rows.
    - `PARTIAL`: ledger incomplete or `issued_count` unreadable, an order detail not read, or a needed coupon detail not read (a failure, or a full page of 100).
  - **`completeness: INCONSISTENT`:** a contract conflict over a complete read, for example rows ≠ `issued_count`, a foreign or duplicate issue, another order ID or member, or a coupon row naming another order or item.

## Coupon discount

- Only this coupon's rows count. Other coupons in the same order are never added.
- A row repeated as is counts once. Two different rows of this coupon for one item are a conflict, never summed or picked.
- **Completeness check:** all coupon rows of the order (any coupon) must add up exactly to the order-level coupon discount. That discount must also be the same strict value in `initial_order_amount` and `actual_order_amount`. A smaller sum means the detail may be incomplete, so it stays unverified.
- Never the coupon rate times the order amount.

## Strict amounts

`strictMoney` accepts:
- a non-negative number, or
- a digit string, with optional thousands commas and decimals.

The value is rounded like `parseCafe24Money` and must agree with it.

**Refused as `null`:** null/undefined, blank or whitespace, comma-only, boolean, malformed (`1e3`, `12,34`), negative, NaN/Infinity, unsafe integers.

**Applied to:** `payment_amount`, both `coupon_discount_price` fields and `coupon_value_final`.

## Time

- **Window:** `window.startAt` must not be after `window.endAt`.
- **Valid times:** `asOf` and `collectedAt` must be valid times. `asOf` after `collectedAt` (a future point) is refused.
- **Uses:**
  - A use is checked against its own issue's stored issue and expiry time, not only the campaign window.
  - A use before the issue time or after the expiry time is inconsistent.
  - A missing use, issue or expiry time stays unverified.
- **Point cut:** uses after the point (`asOf`) are left out of that point. An order whose time is missing or outside the campaign start..point is `ORDER_TIME_UNVERIFIED`.
- **`readTiming`:**
  - `AT_POINT` or `WITHIN_GRACE`: the read was made at most one hour after `asOf`. This is an allowed collection delay, not proof of the exact past state.
  - `LATE`: the figures are observations and `completeness` is UNVERIFIED, because Cafe24 shows only the current use state, so a use before the point that was later restored cannot be seen.
  - Past points cannot be re-collected exactly.

## Snapshots

`savePerformanceSnapshot` reuses `saveSnapshot`.

- **Refused:**
  - BASELINE;
  - a result whose `asOf` is not the point's time (`D+n` = `campaignStartAt` + n days; `DAILY:YYYY-MM-DD` = that KST day);
  - a LATE read over a point that already has a revision, so a past snapshot is never replaced by today's state.
- **Saved:**
  - an identical result again adds nothing;
  - a changed result is a new revision.
- **Timestamps:**
  - the snapshot row's collected time is the save time;
  - `payload.collectedAt` is the read time.
- **Contents:** aggregates only (`PERFORMANCE_FIELDS`). Member IDs are refused by `saveSnapshot`.

## Several campaigns

`combineCampaignOrders` counts each order once. An order linked by more than one campaign is reported in `attributionUnresolvedOrderCount` and never assigned to one campaign.

**Totals are `null`, with `completeness: UNVERIFIED` and the reasons, when:**
- a campaign result is not COMPLETE;
- the results describe different points;
- one order is read with another member, state or amount.

`validPaidAmountConfirmedSubtotal` and `confirmedValidOrderCount` are reported apart, from VALID orders with a confirmed detail and no conflict. `financialMethod` is carried over.

## Existing COUPON DIRECTOR tools

This module does not use:
- `get_coupon_orders` (10-order cap);
- `get_coupon_performance` (money fixed to null);
- the missing `buildCouponPerformance`.

Those stay unchanged.

## Limits

- One `/orders/{id}` call and one `/orders/coupons` call per linked order.
- The ledger read follows the existing 81 pages of 100 issues (offset at most 8,000).
- A full page of 100 coupon rows on one order counts as a failed read.
- No refund-detail read path exists. None is added here.

## First real coupon order: read-only checks

1. Check that `related_order_id` and the returned `order_id` match the order and the member.
2. Check the meaning of `order_id`, `order_item_code`, `coupon_no` and `coupon_value_final` against the admin screen.
3. Check that the coupon rows add up to `initial_order_amount.coupon_discount_price` and to the item `coupon_discount_price`.
4. Check `actual_order_amount.payment_amount` against the admin payment.
5. For a partial claim, confirm whether `payment_amount` is the net after the claim.
   - In the local cache, 48 of 62 orders with `canceled` M had an actual payment below the initial payment, and 14 had the same amount.
