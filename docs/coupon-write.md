# COUPON DIRECTOR STEP 07 / 07-B / 07-C: coupon create, status change and issue

Status: local code and mock tests only. No Cafe24 write has been sent. A mock pass is not a live success.

## 1. Cafe24 API support (docs version 2026-06-01, read 2026-12-03)

Source: `apidocs.cafe24.com/docs/2026-06-01/admin/<page>`. The field names come from each page's documented parameter list. **Every write below is documented but not live-verified. Required fields and request/response shapes stay UNVERIFIED until the first approved live call.**

API version (STEP 07-B TASK F, recorded only; no version is changed):

| Path in code | Header sent | Value |
| --- | --- | --- |
| Coupon reads (`cafe24CouponGet`, also used for verification) | `X-Cafe24-Api-Version` | `CAFE24_API_VERSION` or `CAFE24_ADMIN_API_VERSION`, default `2025-06-01` (unchanged) |
| Coupon writes (`cafe24CouponWrite`, 07-C) | same header | `COUPON_WRITE_API_VERSION`, default `2026-06-01` |
| Orders (`/orders`) | same header | `CAFE24_ORDERS_API_VERSION`, else the general version raised to at least `2025-07-01` (unchanged) |
| Meta-sync product requests | same header | `CAFE24_API_VERSION`, default `2026-03-01` (unchanged) |
| STEP 07 documentation | — | `2026-06-01` |

**Resolution (07-C TASK 5).** The public docs serve only `2026-06-01`; checked 2026-12-03, and every older version URL returns 404. The `2025-06-01` coupon write fields therefore cannot be checked against docs.

- Only the coupon write path now sends the version the fields were taken from: `2026-06-01`, overridable with `COUPON_WRITE_API_VERSION`.
- The global resolvers (`cafe24ApiVersion`, `cafe24OrdersApiVersion`, `cafe24OrdersHeaders`) are not changed.
- Tests guard this:
  - `test/cafe24-orders-api-version.test.mjs`, unchanged and passing.
  - A new test checks that only `cafe24CouponWrite` uses the write version.
- `render.yaml` does not set `CAFE24_API_VERSION`. The dashboard value was not read.
- Whether this mall accepts `2026-06-01` writes is UNVERIFIED until the first approved create. Required fields and the response shape stay UNVERIFIED too.
- Verification re-reads coupons on the global version. Field names are the same in the `2026-06-01` GET /coupons docs.

## 2. What is implemented

- `scripts/coupon-write-spec.mjs`: coupon spec validation, the exact `POST /coupons` request, before/after diffs.
- `scripts/coupon-write-flow.mjs`: PREVIEW, OPERATOR APPROVAL, RESERVE, ISSUE, VERIFY and RELEASE on SQLite (`node:sqlite`). It is ported from the backend mock `scripts/coupon-issuance.mjs`. The mock holdings are replaced by an adapter that reads Cafe24 and writes through the write gateway.
- `scripts/coupon-approval-page.mjs` (07-B, 07-C): the approval page `/api/coupon-approvals/<actionId>` for personal coupon approvers.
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

## 4. Approval by a person (07-B TASK C, 07-C TASK 2-3)

Problem in STEP 07: the preview returned a confirmation code to the AI, so the AI could call preview, approve and execute in a row.

Problem in 07-B: approval used `SAMPLAS_OPERATOR_BASIC_AUTH`. That credential is shared with upload automation and cannot tell people apart.

Now:

1. **Preview (MCP).** Stores the action, its fixed terms and a `requestHash`, and returns `approvalPath` (`https://<host>/api/coupon-approvals/<actionId>`). It returns no code or secret.
2. **Approver credentials.** `COUPON_APPROVERS` holds personal entries, `name:sha256(password)`, separated by spaces or newlines.
   - The server stores only password hashes. Neither the environment nor any process that reads it can approve.
   - An entry whose hash equals the password of any automation or gateway credential is dropped. Those credentials are `SAMPLAS_OPERATOR_BASIC_AUTH`, `COUPON_WRITE/READ`, `MEMBER_READ`, `CAFE24_PROXY` and both `INSTAGRAM_*` credentials.
   - **Refused:**
     - `SAMPLAS_OPERATOR_BASIC_AUTH` itself, and every other automation credential
     - loopback callers (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`), because the MCP server reaches this host over loopback
     - any `Bearer` token, including the MCP OAuth token
     - the operator session cookie
   - Unset or malformed `COUPON_APPROVERS` means nobody can approve, so writes stay blocked.
3. **Approval page.** The approver signs in with their own name and password through the browser Basic prompt. The page shows:
   - kind
   - coupon name and number
   - fixed or rate discount
   - max discount and round unit
   - minimum purchase
   - order or product scope
   - products and categories (mode and IDs)
   - grade limit
   - usable period
   - per-member issue limits
   - per-order use limit
   - SMS, e-mail and login alert settings
   - target members and count
   - request hash, requester and expiry

   A value Cafe24 did not return shows "확인 불가". An issue preview whose coupon name, benefit value or period cannot be read is blocked.
4. **Approval form.**
   - A one-use form token, stored hashed.
   - Same-origin POST only (`Origin` host equals `Host`; `Sec-Fetch-Site` same-origin when present).
   - `frame-ancestors 'none'`.
   - The approval records the approver's personal name, the time, a 10-minute expiry and the bound request hash.
5. **Execute (MCP).** The approval is consumed atomically and works once. Execute refuses:
   - without an approval
   - after expiry or a second use
   - for another MCP subject
   - when the recomputed request hash differs
6. **What the hash covers.**
   - the kind
   - every exact Cafe24-bound method, path and body
   - the coupon's issue-relevant fields
   - the full set of terms shown on the page

   What the approver saw is what executes; anything changed after approval blocks execution.

**Limit (stated, not solved).** A personal password typed in a browser shows that someone holding it approved. It cannot prove that a human, not a script, typed it. If a person stores the password where automation or an AI agent can read it, that agent could approve. The controls are:

- personal passwords that are never put in an automation environment
- hashes only on the server
- loopback, Bearer and automation credentials refused
- `COUPON_WRITES` off by default

Writes stay blocked (`COUPON_WRITES` unset, `COUPON_APPROVERS` unset) until the owner accepts this limit and sets both.

### Approval auth diagnostics (STEP 07-F)

Every request to `/api/coupon-approvals/*` writes one Render log line: `[coupon-approval-auth] {"event":"coupon_approval_auth","result":...}`. The HTTP answer stays a plain 401 for every failure.

| `result` | Meaning | Safe detail logged |
| --- | --- | --- |
| `APPROVER_CONFIG_MISSING` | `COUPON_APPROVERS` empty or not loaded (for example saved without a redeploy) | — |
| `APPROVER_CONFIG_INVALID` | No valid entry | token count; per token one of `NAME_UPPERCASE`, `NAME_FORMAT`, `HASH_UPPERCASE`, `HASH_LENGTH_n`, `QUOTED`, `COMMA_OR_SEMICOLON`, `NO_SEPARATOR`, `EXTRA_SEPARATOR`; dropped-automation count |
| `LOOPBACK_DENIED` | Socket peer is loopback | `remote` class |
| `NO_CREDENTIALS` | No Basic header, which is normal on the first prompt, or a Bearer/malformed header | auth scheme name only |
| `AUTOMATION_CREDENTIAL_DENIED` | Credential or password equals an automation or gateway credential, or the name's entry was dropped for that reason | — |
| `USERNAME_MISMATCH` | Typed name is not a valid entry | `caseDiffers`, `nameInInvalidToken`, `nameHasNonAscii`, invalid token categories |
| `PASSWORD_MISMATCH` | Name found, password hash differs | approver name (registered); `hint`: `HASH_HAS_TRAILING_NEWLINE`, `PASSWORD_HAS_SURROUNDING_SPACES`, `PASSWORD_ENCODING_LATIN1` or `NONE`; `passwordHasNonAscii` |
| `OK` | Approver authenticated | approver name |

- Every entry also has `method` and `remote`, one of `loopback`, `private`, `public` or `unknown`. The address itself is not logged.
- **Never logged:** passwords, hashes, the `Authorization` header, cookies, tokens, unregistered typed names.
- A test checks that none of these appear in the log entries.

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
  1. Run `preview_coupon_release`. Cafe24 documents no upper bound for issue-ledger lag (none found in the 2026-06-01 docs). So a release is offered only for items unchanged for at least **24 hours**, and the re-read must show the write did not happen:
     - issue: the ledger is complete and has 0 rows for the member
     - status: the coupon state is readable
     - create: no coupon with that name exists
  2. A personal approver checks the Cafe24 admin issue history (쿠폰 발급내역) for each target, after the 24-hour point shown on the page. They record on the approval page:
     - the check time (KST)
     - the result, which must be "발급내역 없음"
     - an evidence reference (for example a screenshot file name)
     - the confirmation tick

     Missing or inconsistent evidence (for example a check time before the 24-hour point, or a result other than "발급내역 없음") is refused, and the hold stays. The evidence is stored with the approval (`actions.evidence`) and in the audit log, and it survives restarts.
  3. `execute_coupon_action` re-checks and renames the hold to `released:*`. It sends nothing to Cafe24.
  4. A new issue then needs a fresh preview and a fresh approval.
- **Create result (TASK B).**
  - Before sending, the flow reads the complete coupon list (up to 30 pages of 100). If the list is incomplete, nothing is sent.
  - After sending, it reads the list again. Only coupons absent from the before-list count.
  - Verified only when the candidate is new and every requested field is present and equal. The candidate is either the returned `coupon_no`, or, without a returned number, the only new coupon with that name.
    - Fields compared (07-C): every field the request sets. That covers name, benefit, max discount, round unit, period, minimum purchase type and amount, scope, product and category modes, product and category ID lists (order-insensitive), grade, issue limit, same-member reissue, max issue count, uses per order, SMS, e-mail and login alert.
    - A requested field missing from the re-read leaves the item `uncertain` (listed in `missingFields`), never verified.
    - The coupon read projection now carries these fields; they are documented GET /coupons response fields. Whether they come back without `embed` is UNVERIFIED.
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
| Preview and execute separated | separate tools plus personal approval | tested |
| Auth0 permission per kind re-checked | preview, execute and verify all call `needScope` for the action's kind | tested |
| Separate write credential | `COUPON_WRITE_BASIC_AUTH`, refused when shared | tested |
| SQLite on the Render persistent disk | `COUPON_WRITE_DB`, default `WORK_DIR/coupon-director/coupon-write.sqlite`. `render.yaml` sets `WORK_DIR=/var/data/samplas-dashboard/work` and mounts disk `samplas-cafe24-token-store` at `/var/data` | code and `render.yaml` read; live path UNVERIFIED |
| Approvals, holds and audit survive restart | SQLite WAL, `synchronous=FULL`; fresh-process test | tested locally |
| First test limited to 1 member, 1 issue | `maxMembers = 1` default; the `memberIds` schema has `maxItems` 1 | enforced in code |

## 7. Live verification order (each step needs its own approval)

1. Deploy with `COUPON_WRITES` unset. Check:
   - `POST /api/coupon-writer/...` returns 503 (or 401 without a credential)
   - `/api/coupon-approvals/<random uuid>` returns 401 without a personal approver credential, and also with `SAMPLAS_OPERATOR_BASIC_AUTH`
   - reads are unchanged
2. Set a new `COUPON_WRITE_BASIC_AUTH`. Set `COUPON_APPROVERS` with personal entries, `name:sha256(password)`. Generate each hash on the person's own machine, and keep the passwords out of every automation or agent environment. Add Auth0 permissions `coupon:create`, `coupon:update` and `coupon:issue` to a dedicated role. Reconnect ChatGPT.
3. Read-only checks (writes still off):
   1. The issue ledger `member_id` filter returns only that member.
   2. `get_member_coupons goflvotus` gives `ledger.state` MATCHED with `used` false.
   3. `preview_coupon_issue` on the currently held coupon is blocked "already issued".
   4. Open its approval page as the approver. Expect "승인할 수 없는 상태", and check that every condition row shows a real value, not "확인 불가".
4. Create a test coupon:
   1. `preview_coupon_create`.
   2. The approver checks every condition on the page and approves.
   3. Set `COUPON_WRITES=on`.
   4. `execute_coupon_action`.
   5. Expect VERIFIED with the new `coupon_no` and an empty diff.
   6. Check the coupon in the Cafe24 admin.
5. Issue it to goflvotus only: preview, personal approval, execute. Expect VERIFIED with an `issue_no`. Compare with the admin.
6. Pause the test coupon (`preview_coupon_status`, approval, execute). Expect VERIFIED (STOPPED).
7. Set `COUPON_WRITES` back to off.

### Open checks before `COUPON_WRITES=on` (kept from STEP 07-D/E)

- **Grade restriction.** Whether `issue_member_group_no` restricts a manual (M) issue, and what a member of another grade gets.
- **Missing required approval terms.** On the live approval page, every row must show a real value, not "확인 불가". A coupon with unreadable name, benefit or period must stay blocked.
- **Exact ledger match.** The issue ledger must return only the target `member_id`, and the verified `issue_no` must equal the admin issue history entry.
- **Recovery of uncertain issues.** The hold must survive a restart. Release needs 24 hours, an empty ledger and admin evidence; nothing is resent automatically.

## 8. STEP 06 remaining live checks (07-B TASK E; read only)

1. **Order history over 90 days.**
   1. Run `get_member_orders` for goflvotus with `since` = 2025-12-03 and `until` = 2026-12-02 (365 days). Expect 5 Cafe24 calls of at most 89 days each, start date included: 2025-12-03..2026-03-01, 03-02..05-29, 05-30..08-26, 08-27..11-23 and 11-24..12-02. Expect no 502. Fixed in STEP 07-E, after the 07-D windows hit 502 on 2025-12-03..2026-03-03.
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
- **Approver identity.** Approvers are personal, and the server stores only hashes. A password still cannot prove a human typed it (see §4, Limit). Writes stay blocked until the owner sets `COUPON_APPROVERS` and `COUPON_WRITES`.
- **Loopback on Render.** The approval page refuses loopback callers. If Render's proxy ever connected over loopback, every approval would fail closed. UNVERIFIED until the first page load after deploy.
- **Ledger lag has no documented bound.** Releases need 24 hours, an empty ledger re-read and recorded admin-history evidence. A lag longer than 24 hours that the admin screen also hides could still lead to a wrong release. The next issue still re-reads the ledger and needs a new personal approval.
- **Create comparison depends on GET fields.** If GET /coupons does not return a requested field, a successful create stays `uncertain`, which fails safe. The owner then confirms in the admin and runs verify again; there is no auto-retry.
- **`node:sqlite`.** Used on Node 24 (Render `NODE_VERSION` 24). It may print an experimental warning.
