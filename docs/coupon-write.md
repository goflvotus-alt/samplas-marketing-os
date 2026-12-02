# COUPON DIRECTOR STEP 07 / 07-B: coupon create, status change and issue

Status: local code and mock tests only. No Cafe24 write has been sent. A mock pass is not a live success.

## 1. Cafe24 API support (docs version 2026-06-01, read 2026-12-03)

Source: `apidocs.cafe24.com/docs/2026-06-01/admin/<page>`. The field names come from each page's documented parameter list. **Every write below is documented but not live-verified. Required fields and request/response shapes stay UNVERIFIED until the first approved live call.**

API version (STEP 07-B TASK F, recorded only; no version is changed):

| Path in code | Header sent | Value |
| --- | --- | --- |
| Coupon reads (`cafe24CouponGet`) and writes (`cafe24CouponWrite`, via `cafe24OrdersHeaders`) | `X-Cafe24-Api-Version` | `CAFE24_API_VERSION` or `CAFE24_ADMIN_API_VERSION`, default `2025-06-01` |
| Orders (`/orders`) | same header | `CAFE24_ORDERS_API_VERSION`, else the version above raised to at least `2025-07-01` |
| Meta-sync product requests | same header | `CAFE24_API_VERSION`, default `2026-03-01` |
| STEP 07 documentation | — | `2026-06-01` |

`render.yaml` does not set `CAFE24_API_VERSION`; whether the Render dashboard sets it was not read (values are not printed). The coupon writes therefore run on `2025-06-01` unless that variable is set, which is up to 12 months older than the docs used here.

| Function | Method and path | Scope | Request limit | Key request fields | Response (documented) | Status |
| --- | --- | --- | --- | --- | --- | --- |
| Create coupon | `POST /coupons` | WRITE_PROMOTION | 1 | `coupon_name`, `benefit_type` (A amount, B rate, ...), `benefit_price`, `benefit_percentage`, `benefit_percentage_max_price`, `benefit_percentage_round_unit`, `issue_type`, `issue_sub_type`, `available_period_type` (F/R/M), `available_begin_datetime`, `available_end_datetime`, `available_day_from_issued`, `available_scope` (P/O), `available_product(_list)`, `available_category(_list)`, `available_price_type`, `available_order_price_type`, `available_min_price`, `issue_member_group_no`, `issue_limit`, `same_user_reissue`, `issue_max_count`, `issue_max_count_by_user`, `available_coupon_count_by_order`, `send_sms_for_issue`, `send_email_for_issue`, ... | the created coupon fields incl. `coupon_no` | Documented, UNVERIFIED live |
| Edit conditions | none | — | — | — | — | **Not supported.** `PUT /coupons/{no}` has no condition fields. |
| Pause / restart issuance | `PUT /coupons/{coupon_no}` | WRITE_PROMOTION | 1 | `status` (`pause`, `restart`), `immediate_issue_pause` / `immediate_issue_restart` (`I`) | `status` etc. | Documented, UNVERIFIED live |
| Delete coupon | `PUT /coupons/{coupon_no}` with `deleted: D` | WRITE_PROMOTION | 1 | `deleted` | — | Documented; **not implemented** (irreversible) |
| Issue to one member | `POST /coupons/{coupon_no}/issues` | WRITE_PROMOTION | 1 | `issued_member_scope` (A all, G group, M member), `member_id`, `group_no`, `send_sms_for_issue`, `allow_duplication` (T/F/S), `single_issue_per_once`, `issue_count_per_once`, `request_admin_id` | `shop_no`, a count | Documented, UNVERIFIED live. The response carries no `issue_no`, so success is read from the issue ledger. |
| Issue to several members | same, one call per member | WRITE_PROMOTION | 1 | whether `member_id` accepts a list is **UNVERIFIED** | — | Implemented as one call per member (first test: 1 member) |
| Issue to a grade / all | same, scope G / A | WRITE_PROMOTION | 1 | `group_no` | — | Documented; **not implemented** (no per-member duplicate check possible) |
| Recall a member's coupon | `DELETE /customers/{member_id}/coupons/{coupon_no}` | WRITE_PROMOTION | 1 | `issue_no` | — | Documented; **not implemented** (separate approval needed) |
| Issue ledger | `GET /coupons/{coupon_no}/issues` | READ_PROMOTION | 100 | `member_id`, `issued_start_date`, `issued_end_date`, `used_coupon`, `since_issue_no` (beyond offset 8000) | `issue_no`, `member_id`, `group_no`, `issued_date`, `expiration_date`, `used_coupon`, `used_date`, `related_order_id` | Live-verified (without `member_id` filter); `member_id` filter UNVERIFIED live |
| Member's held coupons | `GET /customers/{member_id}/coupons` | READ_PROMOTION | 100 | `limit`, `offset` | `coupon_no`, `issue_no`, `coupon_name`, benefit fields, `issued_date`, `available_begin/end_datetime` — **no used field** | Live-verified 2026-12-02 (`used` was null, explained by the docs) |
| Orders | `GET /orders` | READ_ORDER | 100 | `start_date`, `end_date`: "검색기간은 한 호출에 3개월 이상 검색 불가" | — | 90 days live PASS; 92 days HTTP 502 |

## 2. What is implemented

- `scripts/coupon-write-spec.mjs`: coupon spec validation, the exact `POST /coupons` request, before/after diffs.
- `scripts/coupon-write-flow.mjs`: PREVIEW, OPERATOR APPROVAL, RESERVE, ISSUE, VERIFY and RELEASE on SQLite (`node:sqlite`). It is ported from the backend mock `scripts/coupon-issuance.mjs`. The mock holdings are replaced by an adapter that reads Cafe24 and writes through the write gateway.
- `scripts/coupon-approval-page.mjs` (07-B): the operator approval page `/api/coupon-approvals/<actionId>`.
- `scripts/coupon-write-api.mjs`: the write gateway `/api/coupon-writer/*`.
- `scripts/mcp/coupon-write-tools.mjs`: six MCP tools. None of them can approve.
- `server.mjs`: wiring, plus one no-retry Cafe24 write (`cafe24CouponWrite`).

Spec fields (supported only where Cafe24 documents a field):

| Requested | Spec | Cafe24 field |
| --- | --- | --- |
| Name | `name` | `coupon_name` |
| Rate or fixed discount | `benefit {type AMOUNT, amount}` / `{type RATE, percent 1-90}` | `benefit_type` A/B, `benefit_price` / `benefit_percentage` |
| Max discount | `benefit.maxDiscount` | `benefit_percentage_max_price` |
| Minimum purchase | `minPurchase` | `available_price_type` O, `available_min_price` |
| Usable period | `availablePeriod {FIXED begin/end KST}` / `{DAYS_FROM_ISSUE days}` | `available_period_type` F/R and dates/days |
| Issue period | not supported | manual coupons are issued at the approved call |
| Grade | `memberGradeNo` | `issue_member_group_no` (effect on manual issue UNVERIFIED) |
| Products / categories | `products` / `categories {ALL, INCLUDE, EXCLUDE, ids}` | `available_product(_list)`, `available_category(_list)` |
| Stacking with other discounts | not supported | no documented field; reported as `unsupported` and the preview is blocked |
| Per-member limit | `allowSameMemberReissue` (default false), `maxIssueCount` | `issue_limit` T, `same_user_reissue`, `issue_max_count` |
| Auto or manual issue | manual only | `issue_type` M, `issue_sub_type` M (forced) |
| Use restrictions | `scope ORDER/PRODUCT`, `maxUsesPerOrder` | `available_scope`, `available_coupon_count_by_order` |
| SMS / e-mail / login alert | always off | `send_sms_for_issue` F, `send_email_for_issue` F, `use_notification_when_login` F |

Editing an existing coupon: Cafe24 cannot change conditions. `preview_coupon_create` with `replacesCouponNo` shows the difference against the old coupon. The create action never touches the old coupon. Pausing the old coupon is a separate `preview_coupon_status` action with its own operator approval.

## 3. MCP tools and permissions

| Tool | Permission | Writes to Cafe24 |
| --- | --- | --- |
| `preview_coupon_create` | `coupon:create` | no |
| `preview_coupon_status` | `coupon:update` | no |
| `preview_coupon_issue` | `coupon:issue` | no |
| `preview_coupon_release` | the permission of the released action's kind | no |
| `execute_coupon_action` | the action's kind permission, checked again on the server | yes, one call per target |
| `verify_coupon_action` | the action's kind permission | no (re-read only) |

- **No approve tool.** Approval exists only on the operator page.
- **Read permissions never reach write tools.** `samplas.read`, `coupon:read*` and `member:*` never list or call a write tool. Write tools are hidden in no-auth modes. `execute_coupon_action` is marked `readOnlyHint: false` and `destructiveHint: true`.
- **Preview and execute are separate.** A preview never writes. `execute_coupon_action` works only with an operator approval, only for the same MCP subject that previewed, and only once.
- **Gateway.** `/api/coupon-writer/*` needs `COUPON_WRITE_BASIC_AUTH`, refused when equal to the coupon-read, member-read, internal or operator credential. It also needs `COUPON_WRITES=on`. The gateway builds the Cafe24 body itself: SMS off, `allow_duplication` F, one member, only `pause`/`restart`. There is no delete or recall route.

## 4. Operator approval (07-B TASK C)

Problem in STEP 07: the preview returned a confirmation code to the AI, so the AI could call preview, approve and execute in a row.

Now:

1. **Preview (MCP).** Stores the action, its fixed terms and a `requestHash`. It returns `approvalPath`, `https://<host>/api/coupon-approvals/<actionId>` (origin from `MCP_RESOURCE_URL`). It returns no code or secret.
2. **Approval page (operator).** The operator opens the link in a browser and signs in with `SAMPLAS_OPERATOR_BASIC_AUTH`, the existing SAMPLAS operator credential, through the browser Basic prompt.
   - **Accepted:** only that credential.
   - **Refused:** loopback requests, the internal credential, the operator session cookie, and every gateway or MCP credential.
   - **Why loopback is refused:** the MCP server reaches this host over loopback with its own credentials, so loopback must not count as an operator.
   - **What the page shows:** the action kind, the coupon number or create conditions, the members, the issue count, the discount, the period, the request hash, the requester and the expiry.
   - **The approve form:**
     - It carries a one-use form token, stored hashed, plus the request hash.
     - The POST must be same-origin (`Origin` host equals `Host`, and `Sec-Fetch-Site` is same-origin when present).
     - The page sends `frame-ancestors 'none'`.
3. **Recorded approval.** The record holds:
   - the approver (the user part of the operator credential)
   - the approval time and expiry (10 minutes)
   - the bound request hash
4. **Execute (MCP).** The approval is consumed atomically and works once. Execute refuses when:
   - there is no approval
   - the approval has expired or was already used
   - the caller is a different MCP subject
   - the recomputed request hash differs
5. **The hash covers:**
   - the kind
   - every exact Cafe24-bound method, path and body
   - the coupon's issue-relevant conditions: benefit, period, state, pause and limits

So any change after approval blocks execution.

If `SAMPLAS_OPERATOR_BASIC_AUTH` is missing, malformed or equal to another credential, nobody can approve, so writes stay blocked.

## 5. Duplicate prevention and recovery (07-B TASK A, B)

- **Holds are per target, not per campaign.**
  - Issue hold: `issue:<coupon_no>:<member_id>` (primary key).
  - Status hold: `status:<coupon_no>`.
  - Create hold: `create:<sha256 of the exact request>`.
  - A new `campaignId` never bypasses a hold, whatever its state: reserved, dispatching, submitted, uncertain, failed (any 4xx including 429), mismatch or not sent.
  - Concurrent executes for the same target admit exactly one, through the primary key inside `BEGIN IMMEDIATE`.
  - Holds survive restarts and redeploys (SQLite on the persistent disk).
- **No automatic resend.**
  - The gateway claims a reservation once, only for the identical body, and calls Cafe24 once.
  - A timeout, network error or 5xx is `uncertain`. A 4xx is `failed`. Both keep the hold.
  - The remaining targets are `not_sent`.
- **Verify** re-reads Cafe24 and never sends anything.
  - Issue: verified when exactly one ledger row exists for the member.
  - Mismatch: a 2xx with no ledger row, or two or more rows.
  - Verify can be repeated. A later re-read can turn an uncertain or mismatch item into verified.
- **Release (explicit recovery)** is the only way to clear a hold without a verified result.
  1. Run `preview_coupon_release`. It is allowed only for items unchanged for at least 30 minutes, so a late ledger write is not mistaken for "not issued". The re-read must also show the write did not happen:
     - issue: the ledger is complete and has 0 rows for the member
     - status: the coupon state is readable
     - create: no coupon with that name exists
  2. The operator approves the release on the approval page.
  3. `execute_coupon_action` re-checks and renames the hold to `released:*`. It sends nothing to Cafe24.
  4. A new issue then needs a fresh preview and a fresh approval.
- **Create result (TASK B).**
  - Before sending, the flow reads the complete coupon list (up to 30 pages of 100). If the list is incomplete, nothing is sent.
  - After sending, it reads the list again. Only coupons absent from the before-list count.
  - Verified when either:
    - the returned `coupon_no` is new and every requested field matches, or
    - there is no number returned, and exactly one new coupon has that name and matching fields.
  - Uncertain when several new coupons have that name.
  - Mismatch when the returned number existed before, or a field differs.
  - The same create request is never sent again (create hold).
- **Records.** Every step is in the `audit` table, with the actor (MCP subject, or `operator:<name>` for approvals).

## 6. Operating safeguards (07-B TASK D)

| Check | Where | Result |
| --- | --- | --- |
| `COUPON_WRITES` unset or not `on` blocks every Cafe24 change | gateway (503 before any claim); execute refuses first with `WRITES_DISABLED`, consuming nothing | tested |
| Reads keep working while writes are off | read gateways and tools do not depend on `COUPON_WRITES` | full suite unchanged |
| Read-only preview and ledger verification while off | previews and `verify_coupon_action` never use the write gateway | tested |
| Preview and execute separated | separate tools plus operator approval | tested |
| Auth0 permission per kind re-checked | preview, execute and verify all call `needScope` for the action's kind | tested |
| Separate write credential | `COUPON_WRITE_BASIC_AUTH`, refused when shared | tested |
| SQLite on the Render persistent disk | `COUPON_WRITE_DB`, default `WORK_DIR/coupon-director/coupon-write.sqlite`. `render.yaml` sets `WORK_DIR=/var/data/samplas-dashboard/work` and mounts disk `samplas-cafe24-token-store` at `/var/data` | code and `render.yaml` read; live path UNVERIFIED |
| Approvals, holds and audit survive restart | SQLite WAL, `synchronous=FULL`; fresh-process test | tested locally |
| First test limited to 1 member, 1 issue | `maxMembers = 1` default; the `memberIds` schema has `maxItems` 1 | enforced in code |

## 7. Live verification order (each step needs its own approval)

1. Deploy with `COUPON_WRITES` unset. Check:
   - `POST /api/coupon-writer/...` returns 503 (or 401 without a credential)
   - `/api/coupon-approvals/<random uuid>` returns 401 without the operator credential
   - reads are unchanged
2. Set a new `COUPON_WRITE_BASIC_AUTH`. Add Auth0 permissions `coupon:create`, `coupon:update` and `coupon:issue` to a dedicated role. Reconnect ChatGPT.
3. Read-only checks (writes still off):
   1. The issue ledger `member_id` filter returns only that member.
   2. `get_member_coupons goflvotus` gives `ledger.state` MATCHED with `used` false.
   3. `preview_coupon_issue` on the currently held coupon is blocked "already issued".
   4. Open its approval page once as the operator; expect "cannot approve".
4. Create a test coupon:
   1. `preview_coupon_create`.
   2. The operator approves on the page.
   3. Set `COUPON_WRITES=on`.
   4. `execute_coupon_action`.
   5. Expect VERIFIED with the new `coupon_no` and an empty diff.
   6. Check the coupon in the Cafe24 admin.
5. Issue it to goflvotus only: preview, operator approval, execute. Expect VERIFIED with an `issue_no`. Compare with the admin.
6. Pause the test coupon (`preview_coupon_status`, approval, execute). Expect VERIFIED (STOPPED).
7. Set `COUPON_WRITES` back to off.

## 8. STEP 06 remaining live checks (07-B TASK E; read only)

1. **Order history over 90 days.**
   1. Run `get_member_orders` for goflvotus with `since` = 2025-12-03 and `until` = 2026-12-02 (365 days). Expect 5 Cafe24 calls of at most 90 days each, and no 502.
   2. Check `orders` against the Cafe24 admin order list for the same member and period.
2. **Order ID deduplication.** Every `orderId` appears once in the 365-day result. The four canceled orders from the 90-day STEP 06 check appear once each.
3. **Held coupon versus ledger.** `get_member_coupons goflvotus` shows the held coupon with `ledger.state` MATCHED, the same `issueNo` as the ledger, and `used` false. If the state is UNVERIFIED, record the reason (filter ignored or read failed).
4. **Member route auth.** `GET /api/member-director/customergroups` must return:
   - 401 with no credential
   - 401 with the coupon-read credential
   - 401 with the internal credential
   - 401 with the operator credential
   - 200 with the member credential

   Then, with a token holding only `coupon:read`, `tools/list` must show no `get_member_*` tool.
5. **Segment preview.**
   1. Run `preview_member_segment` with 30-day and 90-day windows.
   2. Compare `buyersInWindow` with the distinct member IDs among paid, not-canceled orders in the admin export for the same window.
   3. Check `excludedOrders.canceled` against the canceled orders.
   4. A 91-day window must return VALIDATION_FAILED.

## 9. Unverified points and risks

- **API version.** Writes run on `CAFE24_API_VERSION` (default `2025-06-01`), but the fields come from the `2026-06-01` docs. Required fields and response shapes are UNVERIFIED.
- **Create response.** The shape is unverified. Without a `coupon_no`, the result depends on the before/after list; more than 3,000 coupons blocks every create.
- **Several members per call.** `member_id` as a list is unverified. One call per member is used.
- **Pause mapping.** Whether `status: pause` reads back as `issue_status` stopped is unverified. If it does not, the action shows `mismatch`.
- **Grade restriction.** The effect of `issue_member_group_no` on manual issue is unverified.
- **Ledger filter.** If the issue-ledger `member_id` filter is ignored live, every issue preview is blocked (fails closed).
- **Approver identity.** The approver is the user part of one shared operator credential. The page proves a human with that credential approved; it cannot tell two people apart. Any automation that holds `SAMPLAS_OPERATOR_BASIC_AUTH` (for example a Mac upload script) could approve. Keep that credential out of AI agent environments.
- **Release depends on Cafe24 reads.** If the ledger lags more than 30 minutes, a release could free a hold for an issue that later appears. The next issue preview still re-reads the ledger, and the next issue needs a new operator approval.
- **`node:sqlite`.** Used on Node 24 (Render `NODE_VERSION` 24). It may print an experimental warning.
