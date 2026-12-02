# COUPON DIRECTOR STEP 06: member reads and CRM data base

Status: PR only. Nothing here has run against live Cafe24. Every Cafe24 field name below is a **candidate** until the first live read (section 6).

Two kinds of evidence are kept apart in this document:

- **Documented**: the Cafe24 API docs describe the endpoint and its scope.
- **Live-verified**: a real call on the Render API version returned the expected data. Nothing in STEP 06 is live-verified yet.

## 1. Routes (GET only)

Code: `scripts/member-read-api.mjs`. It reuses the coupon gateway handler (`scripts/coupon-read-api.mjs`): allow-listed paths and parameters, a field projection, names-only `cafe24Fields`, `Cache-Control: no-store`, and Cafe24 401/403/404/429 kept as-is.

| Route | Cafe24 path | Scope (docs) | Query |
| --- | --- | --- | --- |
| `/api/member-director/customers` | `/customers` | READ_CUSTOMER | `member_id` (required, exactly one), `shop_no` |
| `/api/member-director/customergroups` | `/customergroups` | READ_CUSTOMER | `shop_no` |
| `/api/member-director/customers/{member_id}/coupons` | `/customers/{member_id}/coupons` | READ_PROMOTION (documented, docs version 2026-06-01, request limit 100) | `shop_no, limit, offset` |
| `/api/member-director/orders` | `/orders` | READ_ORDER | `start_date`, `end_date` (required, at most 89 days including the start date), `member_id`, `shop_no, limit, offset` |

Docs facts (apidocs.cafe24.com, version 2026-09-01, read 2026-12-02):

- `/customers` needs a member ID or a mobile number as the search condition. Only `member_id` is allowed here.
- `/customergroups` returns the grade number, the grade name and the discount/points benefits.
- `/customersprivacy*`, including `/customersprivacy/count`, needs **READ_PRIVACY**. The live token does not have it, and it will not be added in this step, so these routes never call it.
- `/customers/{member_id}/coupons` is documented in docs version 2026-06-01 (`get-customers-by-member-id-coupons`) with READ_PROMOTION and a 100-item request limit. The live token has READ_PROMOTION.
- **API version.** Render sends `X-Cafe24-Api-Version` from `CAFE24_API_VERSION` (default `2025-06-01`; orders use at least `2025-07-01`). The Render value was not read. Whether each endpoint behaves the same on that version as in the docs is live-verified only by section 6.
- Rate limit: 40-request bucket that drains 2 per second, plus 3,000 calls per 10 minutes, per access token. A 429 comes back as `RATE_LIMITED` (retryable). Back off; never retry at once.
- **Order window.** The docs say one `/orders` call cannot search 3 calendar months or more.
  - Live result on 2026-12-03: 2025-12-03..2026-03-02 passed; 2025-12-03..2026-03-03, exactly 3 calendar months, returned HTTP 502.
  - The shortest 3-month span is 90 days including the start date (Feb 1..May 1 in a common year). So the gateway caps one call at 89 days including the start date.
  - `get_member_orders` reads up to 365 days. It splits the period into back-to-back windows of at most 89 days, with no gap and no overlap, and counts each order ID once.
  - A test checks every start day from 2024 to 2027 against the calendar rule.
- Held coupons: `/customers/{id}/coupons` has no used field (docs). `get_member_coupons` reads the issue ledger (`/api/member-director/coupons/{no}/issues?member_id=`) and takes `used` only from the row with the same `issue_no` (`ledger.state` MATCHED); otherwise `used` is null with NOT_IN_LEDGER or UNVERIFIED.

## 2. Authentication

- The routes open only with `MEMBER_READ_BASIC_AUTH` (`user:password`, password at least 16 characters, `sync: false` in `render.yaml`).
- They refuse the coupon credential, the internal Basic credential and the operator credential. If `MEMBER_READ_BASIC_AUTH` equals any of these three, every route fails closed.
- Unset means every route answers 401. The variable is not set yet; setting it needs approval.

## 3. MCP tools

All five are read only. They also need the member credential on the MCP side (`memberCredential` from `MEMBER_READ_BASIC_AUTH`).

| Tool | Auth0 permissions | Input | Output |
| --- | --- | --- | --- |
| `get_member_profile` | `member:read` | `memberId` | `status` (FOUND / NOT_FOUND_OR_WITHDRAWN / UNVERIFIED), `grade` {state, groupNo, name, configuredBenefits}, `joinedAt`, `smsConsent` (OPTED_IN / OPTED_OUT / UNVERIFIED), `blacklisted`, `fieldsMissing` |
| `list_member_grades` | `member:read` | none | `grades[]` with raw benefit settings, `fieldsMissing` |
| `get_member_coupons` | `member:read` | `memberId`, optional `couponNo` | `coupons[]` {couponNo, issueNo, name, issuedDate, expirationDate, used, usedDate}, `count`, `couponListComplete`, `targetCoupon` {state: HELD_IN_LIST / NOT_IN_HELD_LIST / UNVERIFIED, reason} |
| `get_member_orders` | `member:read` + `member:read_orders` | `memberId`, `since`, `until` (at most 365 days, read in windows of at most 89 days including the start date) | `orders[]` {orderId, orderDate, paid, canceled, paymentAmount, gradeAtOrder, firstOrder}, `paidOrderCount`, `paidAmount` |
| `preview_member_segment` | `member:read` + `member:read_orders` | `since`, `until`, `minOrders`, `minPaidAmount`, `lastOrderBefore`, `gradeNo` | `scope: BUYERS_IN_WINDOW_ONLY`, `buyersInWindow`, `matchedCount`, at most 20 `sampleMemberIds`, `saved: false` |

Rules:

- Member IDs are matched exactly. A row whose `member_id` differs from the request is ignored.
- If Cafe24 returns another member's order for a `member_id` query, the read is refused. History is never mixed.
- A 404, a missing array or a capped page is never reported as zero. The result is UNAVAILABLE or PARTIAL.
- A withdrawn member and an unknown ID look the same in `/customers`. Both are reported as `NOT_FOUND_OR_WITHDRAWN`; the cause is UNVERIFIED.
- **Pagination.** A page that fills the 100-item limit triggers the next page. When the page cap is reached (orders and coupons: 5 pages; segment: 10 pages; grades: 1 page), the result is PARTIAL and every total (`count`, `paidOrderCount`, `paidAmount`) becomes null.
- **Segment counts are not member totals.** `buyersInWindow` counts members with a paid order in the window only. The preview is never COMPLETE. If the order read is capped, every count is null and no IDs are returned (UNAVAILABLE).
- **Held list is not a duplicate guard.** `couponListComplete` only says the held-coupon list was read to the end. `targetCoupon` (when `couponNo` is given) is:
  - `HELD_IN_LIST` when the coupon appears in the held list. Whether a used or expired coupon may be reissued is not inferred.
  - `NOT_IN_HELD_LIST` only for a complete list where every row has an identifiable `coupon_no`. Even then, prior issuance is NOT ruled out: that the held list holds the full issue history is unverified until a live check.
  - `UNVERIFIED` for a failed, 404 or partial list, or when any held row has no identifiable `coupon_no`.
- **Segment order rule.** An order counts only with `paid = T` and `canceled = F` exactly, a member ID and an order ID. A repeated order ID counts once. Unpaid, canceled, unknown cancel state, guest, missing-ID and duplicate orders are reported in `excludedOrders`. A missing amount keeps the order but makes that member's paid total null; such a member never passes an amount filter and is counted in `membersWithUnknownAmount`. This rule is local to `preview_member_segment`; `rosterFromOrders` is unchanged.
- **Grade settings and real discounts are separate.** `configuredBenefits` are the grade's raw Cafe24 settings. The discount actually applied to a payment is per order (`initial_order_amount.membership_discount_amount`) and is not reported by these tools.
- **Payment totals.** Only orders with `paid = T` and `canceled = F` count, at `actual_order_amount.payment_amount`. Unpaid and fully canceled orders are excluded. Partly canceled or refunded orders keep the amount Cafe24 sends; whether it is net of the partial refund is UNVERIFIED. A missing amount makes the total null, never 0.

## 4. Auth0 permission split (design; not applied)

- Add two permissions to the existing API: `member:read` (one member's profile, grades, held coupons) and `member:read_orders` (purchase history and segment preview).
- Grant them only to the operator role that runs CRM. The coupon roles keep `coupon:*` only.
- `coupon:read`, `coupon:read_members`, `coupon:read_orders` or `samplas.read` alone never lists or calls a member tool. The tests in `test/member-read.test.mjs` cover this.
- The token gate accepts `member:read` as an entry scope. `MCP_ALLOWED_SUBJECTS` still applies.

## 5. Personal data

- The gateway projection never passes a name, e-mail, phone, address, birthday, bank account or points balance. `/customersprivacy` is not routed.
- Order rows drop billing and receiver names, product names and items.
- MCP results still pass the existing `redact()` guard (phone, e-mail, "name + title").
- The segment preview returns counts plus at most 20 IDs, and saves nothing. No tool reads the whole member base.

## 6. Live verification after deploy (needs approval)

1. Set `MEMBER_READ_BASIC_AUTH` in Render (a new value, different from every other credential).
2. Run one GET of `/customers?member_id=<internal test account>`. Compare `cafe24Fields.customers` with `customerFields`. In particular, confirm `group_no`, `created_date`, `sms` and `news_mail`. A missing field is reported to the user, not guessed.
3. Run one GET of `/customergroups`. Confirm the benefit field names, and match one grade's discount with the admin screen.
4. Run one GET of `/customers/{test}/coupons`. A 404 means this path is wrong; check the Cafe24 promotion docs.
5. Run one GET of `/orders?member_id=<test>&start_date&end_date`. Confirm that only that member's orders return (the filter is checked in code) and that `first_order` is present.
6. Check a withdrawn member's ID (if one is known) to see what Cafe24 returns.
7. If `created_date` or `sms` are absent from `/customers`, the join date and SMS consent need READ_PRIVACY. That means a scope change and an OAuth re-auth, which need separate approval.

## 7. CRM data design (TASK C; not implemented)

Sources: the existing order cache (`scripts/crm-analytics.mjs`, Cafe24 `/orders`, Analytics backfill), member profile (`/customers`), grades (`/customergroups`) and coupon issues (`/coupons/{no}/issues`).

| Metric | Source data | Aggregation | Missing-data risk |
| --- | --- | --- | --- |
| New members per month | `created_date` per member | count by KST month | **UNAVAILABLE.** `/customers` needs a member ID, and the bulk list and count (`/customersprivacy`, `/customersprivacy/count`) need READ_PRIVACY, which is not granted. Signup-coupon issues are NOT used as join dates or as a new-member count. They are reported only as their own metric, "signup coupons issued". |
| First-purchase conversion at 7/14/30 days | join date + first paid order date (`first_order` or the earliest order) | members joined in month M with a first order within N days ÷ members joined in M | UNAVAILABLE until a complete join-date source exists (see above). Guests never join. |
| New-member first-order value | first paid order `payment_amount` | average and median | Cancels and returns after the first order: use net values from the existing ledger. |
| Purchase amount by grade | `group_no_when_ordering` per order | sum of net paid amount by group | The group at order time, not the current grade. Missing values stay UNVERIFIED. |
| Repurchase rate after first purchase | order sequence per member | members with a second paid order ÷ first-time buyers in the cohort | Order cache coverage before 2023-11 is missing. |
| Long-term non-buyers | last paid order date per member | buckets of 90 / 180 / 365 days | Members who never ordered are invisible from orders. |
| Signup coupon use rate | signup coupon issues (`issue_type A`, `issue_sub_type J`) | used ÷ issued per issue month | The issue history is capped at offset 8000. |
| Coupon target selection | segment rule + profile (grade, SMS consent, blacklist) | preview, then a frozen candidate list | Exclude blacklisted, opted-out and withdrawn members. SMS needs confirmed consent. |

Storage proposal: monthly aggregate tables only (no per-member rows in reports), and a pseudonymised member key as in the MARKETING INTELLIGENCE ledger. Per-member lists exist only inside a frozen audience snapshot for one approved campaign.

## 8. Reuse for STEP 07 (coupon issue)

- Audience: `preview_member_segment`, then a per-member `get_member_profile` check (exists, not blacklisted, grade, SMS consent).
- Duplicate guard: `get_member_coupons` is input only, never the guard. STEP 07 must implement both: (1) a check of the Cafe24 coupon issue history for the member (`/coupons/{coupon_no}/issues`), and (2) a server-side idempotency record (one issue per member and coupon per campaign, reserved before the POST, with lost-response recovery) so that a retry or a parallel run cannot issue twice.
- Gateway: the same handler pattern with a separate write credential and a separate permission (`coupon:issue`), not added to the read gateway.
- Flow: the existing backend preview, approve, reserve, issue and verify flow (`backend/scripts/coupon-issuance.mjs`), with the mock holdings replaced by the Cafe24 POST. Start with one internal test account.

## 9. Operations setup after merge (each step needs approval)

1. **Render `MEMBER_READ_BASIC_AUTH`.** Render dashboard → `samplas-marketing-os` → Environment → add `MEMBER_READ_BASIC_AUTH` = `<new user>:<new random password, 32+ characters>`. It must differ from `COUPON_READ_BASIC_AUTH`, `CAFE24_PROXY_BASIC_AUTH` and `SAMPLAS_OPERATOR_BASIC_AUTH`; if it equals one of them, every member route stays closed. Save it, which redeploys. Keep a copy in Keychain (for example service `SAMPLAS_MEMBER_READ_BASIC_AUTH`) for the read-only checks. Never paste it into chat.
2. **MCP upstream credential.** No extra setting. The MCP endpoint runs in the same Render process. `mcpConfigFromEnv` reads the same `MEMBER_READ_BASIC_AUTH` and sends it only to the four fixed `/api/member-director/*` paths. ChatGPT never sees it.
3. **Auth0 permissions.** Auth0 → Applications → APIs → the Marketing OS API (the audience in `OAUTH_AUDIENCE`) → Permissions → add `member:read` ("Read one member: profile, grade, held coupons") and `member:read_orders` ("Read member purchase history and segment previews"). RBAC and "Add Permissions in the Access Token" must stay on: the server reads the `permissions` claim, which is how the coupon permissions reach ChatGPT today.
4. **CRM operator role.** Auth0 → User Management → Roles → create `CRM Operator` (or reuse the coupon operator role) → Permissions → add both member permissions → Users → assign only the operator account(s). The account must also be in `MCP_ALLOWED_SUBJECTS`.
5. **Re-login and tool refresh.** Permissions enter only a new access token. In ChatGPT, disconnect and reconnect the SAMPLAS connector (or sign out and sign in), then refresh the tool list. Expect 25 tools for an account holding samplas.read, every coupon permission and both member permissions. An account without `member:read` must still see no member tool.
6. **Internal test member check (read only).** Use one internal test account, never a customer. Steps:
   1. `get_member_profile`: grade, join date and SMS consent. Read `fieldsMissing`.
   2. `list_member_grades`: compare one grade's settings with the admin screen.
   3. `get_member_coupons`: compare with the admin coupon screen.
   4. `get_member_orders` over a known window: compare the count with the admin order list.

   Record the live field names in this document. STEP 06 is done only after these live reads pass.

## 10. Remaining live checks (STEP 07 TASK A)

- **Member route auth (read only):**
  1. With the coupon-read credential, `GET /api/member-director/customergroups` must return 401.
  2. With the internal Basic credential, the same request must return 401.
  3. Without a credential, it must return 401.
  4. With the member credential, it must return 200.
  5. With an Auth0 token holding only `coupon:read`, `tools/list` must show no `get_member_*` tool.
- **Segment preview (read only):**
  1. Choose a 30-day window and a 90-day window.
  2. Compare `buyersInWindow` with the count of distinct member IDs from the admin order export for the same window (paid, not canceled).
  3. Check that `excludedOrders.canceled` matches the canceled orders in the export.
  4. Check one known member: their orders and grade-at-order must match `get_member_orders`.
  5. Confirm a 91-day request returns VALIDATION_FAILED.

## Rollback

- Leave `MEMBER_READ_BASIC_AUTH` unset or delete it: every member route returns 401 with no code change.
- Removing `member:*` from the Auth0 role hides every member tool.
