# COUPON DIRECTOR STEP 07 / 07-B / 07-C / 07-G: coupon create, status change and issue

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
- `scripts/coupon-approval-page.mjs` (07-B, 07-C, 07-G): the approval page `/api/coupon-approvals/<actionId>` and passkey enrollment `/api/coupon-approvals/passkeys/enroll`.
- `scripts/coupon-passkey.mjs`, `scripts/coupon-passkey-admin.mjs` (07-G): WebAuthn checks with `node:crypto` only, invites, revocation, and the shell CLI.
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
2. **Approvers are personal passkeys (STEP 07-G).** `COUPON_APPROVERS` (07-C password hashes) is no longer read.
   - **Enrollment needs a one-time invite from an administrator with server shell access.** For the live service this is Render Shell, behind the owner's Render login.
     ```
     node scripts/coupon-passkey-admin.mjs invite <approver> --by <admin>
     ```
     - Prints a 160-bit code, valid 15 minutes, usable once, stored only as a hash.
     - The approver opens `/api/coupon-approvals/passkeys/enroll` in their own browser, enters the code and creates a passkey with device user verification (Touch ID, device PIN, etc.).
     - Only ES256 (P-256) keys are accepted, with a discoverable credential and user verification.
     - The public key must match the COSE key inside the authenticator data.
     - The invite is consumed in the same transaction that stores the key.
   - Nobody needs to know an earlier password. No password is created or stored anywhere.
   - **WebAuthn checks use `@simplewebauthn/server` 14.1.0** (MIT, pinned exact), not hand-written parsing. It handles:
     - CBOR attestation (`none`)
     - the COSE public key (ES256 only, `supportedAlgorithmIDs: [-7]`)
     - the signature, flags and counter
     - origin and RP ID
     - `requireUserVerification: true` on enrollment and every assertion; the browser also asks with `userVerification: "required"`.
   - **The site is fixed by configuration, never by the request `Host`:**
     - `COUPON_PASSKEY_ORIGIN`, else the origin of `MCP_RESOURCE_URL` (the origin of the approval links), else `RENDER_EXTERNAL_URL`
     - https only
     - With no site configured, passkeys are off. A request for another host is refused (`SITE_MISMATCH`).
   - **Revocation:**
     - An approval stores the passkey that made it (`actions.approval_credential`).
     - Execute refuses an approval whose passkey was revoked. `revoke` reports how many such approvals it invalidated.
     - Execute refuses an approval with no passkey record, which covers any STEP 07-C Basic approval.
     - **Re-checked right before every Cafe24 call**, both in execute (before each dispatch) and in the write gateway claim (`claimDispatch`):
       - the approval must still be within its 10-minute expiry
       - its passkey must still be enrolled
     - If either check fails, nothing is sent. The item becomes `not_sent` and keeps its hold; the gateway answers 409.
   - **Device change or loss:**
     - Passkeys in iCloud Keychain follow the Apple account to a new Mac or iPhone, so nothing needs to be done.
     - For a lost or replaced device:
       - `revoke <approver>` or `revoke-key <prefix>` (prefix from `list`)
       - then a new `invite`
     - Every invite, enrollment and revocation is written to `approver_events`.
   - **Refused:**
     - loopback callers (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`), because the MCP server reaches this host over loopback
     - every Basic and Bearer credential, including the MCP OAuth token
     - the operator session cookie
     - a signature from another site, origin or RP ID
   - With no enrolled passkey, nobody can approve, so writes stay blocked.
3. **Approval page.** No password prompt.
   - **GET** shows only a "패스키로 본인 확인" button. No terms, no member IDs, no request hash. The action URL alone reveals nothing.
   - **The view check** is a passkey assertion over a one-use, 5-minute challenge bound to the action. After it, the page shows:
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

   A value Cafe24 did not return shows "확인 불가". An issue, status or create preview whose coupon name, benefit value or period cannot be read is blocked (STEP 07-G).
4. **Approval form (passkey, STEP 07-G).**
   - The approver presses "패스키로 승인". This is a second assertion; the browser asks for device user verification (Touch ID, device PIN, etc.).
   - **The signed challenge** is `sha256(sha256("samplas-coupon-approval:v2" | actionId | requestHash | formToken) || evidence)`.
     - For a release, `evidence` is the JSON of the admin check time, result, reference and confirmation exactly as submitted. For other kinds it is empty.
     - The signature approves only this action, this exact request hash and this evidence.
     - Changing the evidence after signing is refused.
   - The form token is one use, stored hashed, and replaced on every terms view. A replayed or stale signed form is refused.
   - **CSRF check on every POST (enrollment, view, approve):**
     - `Origin` must equal the configured https origin exactly. A missing or `null` Origin, another scheme, port or site is refused.
     - `Sec-Fetch-Site`, when sent, must be `same-origin`.
     - Each refusal logs `CROSS_ORIGIN` with a reason: `ORIGIN_NULL`, `ORIGIN_MISSING`, `ORIGIN_MISMATCH` or `FETCH_SITE_*`.
   - **`Referrer-Policy: same-origin` (fixed after the 97332fa deploy).**
     - With `no-referrer`, Chrome sent `Origin: null` on the page's own form POST, so every enrollment returned 403. Reproduced in headless Chrome 158.
     - `same-origin` still sends no URL or action ID to any other site.
   - `frame-ancestors 'none'`, and a nonce-based `script-src` (no other scripts, no fetch).
   - **What the server proves (and does not):**
     - It proves: an enrolled, non-revoked key signed this exact challenge, and the authenticator reported user verification (UV flag).
     - It cannot prove that Touch ID specifically was used, or that the key lives in Apple hardware. Attestation is `none`.
   - The approval records the approver name, the passkey ID prefix (`via`), the time, a 10-minute expiry and the bound request hash.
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

**Limit (stated, not solved).** Attestation is `none`, so the server cannot prove the authenticator model.
- A software or virtual authenticator could enroll if it had a valid invite. For example, a DevTools virtual authenticator in an automation browser.
- The invite is therefore the trust anchor. It is created only in the server shell, shown once, and expires in 15 minutes.
- Give it only to the approver, in person or by phone. Use it only in their own browser profile, never in an automation or agent profile.
- After enrollment, each approval needs the enrolled key and an authenticator that reports user verification.
- `COUPON_WRITES` is off by default.

### Approval auth diagnostics (STEP 07-F, passkey codes from 07-G)

- Every POST to `/api/coupon-approvals/*`, every enrollment step and every loopback attempt writes one Render log line:
  `[coupon-approval-auth] {"event":...,"result":...}`.
- **Codes:**
  - `OK`
  - `LOOPBACK_DENIED`, `CROSS_ORIGIN`
  - `PASSKEY_NOT_ENROLLED`, `CREDENTIAL_UNKNOWN`, `CREDENTIAL_REVOKED`
  - `ASSERTION_MISSING`, `CLIENT_DATA_INVALID`, `ORIGIN_MISMATCH`, `CHALLENGE_MISMATCH`, `RP_ID_MISMATCH`
  - `USER_NOT_PRESENT`, `USER_NOT_VERIFIED`
  - `SIGNATURE_INVALID`, `COUNTER_REGRESSION`
  - `FLOW_<code>`: a stale form, expiry, conflict or missing evidence
  - enrollment only: `INVITE_INVALID`, `INVITE_USED`, `INVITE_EXPIRED`, `CHALLENGE_EXPIRED`, `PUBLIC_KEY_INVALID`, `ALGORITHM_UNSUPPORTED`, `CREDENTIAL_EXISTS`
- More codes: `VIEW_OK` (terms shown after the view check), `SITE_MISMATCH`, `SITE_NOT_CONFIGURED`.
- **Logged:** the approver name and the 12-character passkey ID prefix, once known.
- **Never logged:** invite codes, challenges, signatures, `clientDataJSON`, form tokens, request bodies.
- A test checks the log.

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
   - `/api/coupon-approvals/<random uuid>` returns 404, and a POST without a passkey is refused (`PASSKEY_NOT_ENROLLED` in the log)
   - reads are unchanged
2. Already done live: `COUPON_WRITE_BASIC_AUTH`, the Auth0 write permissions and the ChatGPT connection. New for 07-G: run `node scripts/coupon-passkey-admin.mjs invite <name> --by <admin>` in Render Shell. The approver enrolls on `/api/coupon-approvals/passkeys/enroll` in their own browser with Touch ID. `list` then shows one passkey.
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

### Pre-write checks (STEP 07-G: implemented and tested locally; live confirmation still needed)

- **Grade restriction.**
  - Implemented: a coupon with `issue_member_group_no` issues only to members whose `group_no` equals it.
  - Blocked: another grade, an unreadable member grade, or a coupon row without the field.
  - Live: confirm the field is present in the coupon read.
- **Missing required approval terms.**
  - Implemented: issue, status and create previews are blocked when the name, benefit value or period is missing.
  - Live: check the page rows.
- **Exact ledger match.**
  - VERIFIED only when the ledger shows exactly one row for exactly this member and coupon (a missing `coupon_no` stays uncertain), with a numeric `issue_no` (otherwise mismatch), an `issued_date` no earlier than the reservation (10-minute skew allowed), and a Cafe24 `count` of 1 when reported.
  - Rows for other members leave the item unresolved (filter ignored). A missing `issued_date` leaves it uncertain.
  - Live: compare the `issue_no` with the admin.
- **Recovery of uncertain issues.**
  - Release needs 24 hours, an empty ledger and admin evidence. Nothing is resent.
  - The release changes a record only if it is still in the exact status and time it was checked in. A verify or a second release that got there first blocks it, and nothing is released.
  - Tested with a verify racing a release, and with two parallel releases.
  - Every item update (execute, verify, release) names the action ID and the expected status (and, for verify and release, the `updated` time). A stale verify cannot change a record that was released and reused by a newer action.
- **Period values.**
  - FIXED needs readable begin and end, with end after begin. An ended period blocks an issue.
  - DAYS_FROM_ISSUE needs a day count of 1 to 3650.
  - Create specs were already validated: FIXED begin and end in KST, not past, at most 366 days; days 1-365.

### STEP 08-A: last checks before `COUPON_WRITES=on` (2026-12-03)

**Reproducible install**
- `package-lock.json` (lockfile v3) now pins all 292 packages.
  - Every package resolves from `registry.npmjs.org` and has an integrity hash.
  - Versions in force: `exceljs` 4.4.0, `jose` 6.2.12, `@simplewebauthn/server` 14.1.0 (dev: `@modelcontextprotocol/sdk` 1.32.1, `zod` 4.6.5).
- `render.yaml` `buildCommand` is now `npm ci`.
  - `npm ci` installs the lock exactly. If the lock and `package.json` disagree, it fails the build, and the running instance stays live.
  - If the service is not Blueprint-synced, change the dashboard Build Command to `npm ci` too. Even with `npm install`, a committed lock is honoured.
- **Impact checked in a clean copy:**
  - `npm ci`: 292 packages, 0 differences from the lock, and the lock was unchanged.
  - Full suite: the same 81 known failures as main.
  - `node server.mjs`: `/healthz` returned 200, about 107 MB RSS at start.
  - The persistent disk (`/var/data`: coupon write DB, passkeys, Cafe24 tokens) is mounted at runtime only. `npm ci` touches only `./node_modules`, and no schema changed.

**`COUPON_APPROVERS` cleanup**
- No code reads it since STEP 07-G. `render.yaml` marks the entry deprecated.
- Safe to delete in the Render dashboard (an environment change, so it needs separate approval). Then remove the entry from `render.yaml`.
- It holds only obsolete password hashes; deleting it affects no passkey or approval.

**`COUPON_WRITE_BASIC_AUTH` rotation** (an environment change, so it needs separate approval)
- **Readers.** Two places read it, both in the same process, once at start: the write gateway (`server.mjs`) and the MCP write upstream (`mcp-route.mjs`). One change plus one deploy switches both together. No other client, script or DB holds it.
- **Steps:**
  1. Run the rotation while `COUPON_WRITES` is off, so no write is in flight.
  2. Generate a new value on the owner's machine:
     ```
     printf 'coupon-writer:%s\n' "$(openssl rand -base64 33 | tr '+/' '-_')"
     ```
     - It must differ from every other credential; the gateway refuses a value equal to `COUPON_READ`, `MEMBER_READ`, `CAFE24_PROXY` or `SAMPLAS_OPERATOR`.
     - Do not paste it into a chat or a file.
  3. Render: replace `COUPON_WRITE_BASIC_AUTH`, then use "Save, rebuild and deploy".
  4. Check without printing the value. Enter the old, then the new value:
     ```
     read -s C; curl -s -o /dev/null -w '%{http_code}\n' -u "$C" -X POST https://<host>/api/coupon-writer/coupons -H 'content-type: application/json' -d '{}'; unset C
     ```
     - Old value: expect 401.
     - New value: expect 503 (authorized; writes off).
  5. MCP: `preview_*` still works, and `execute_coupon_action` returns `WRITES_DISABLED`.
- Passkeys, approvals and holds do not depend on this credential.
- **Rollback:** restore the old value the same way.

**Cafe24 compatibility (docs 2026-06-01, read 2026-12-03 from each page's published field list)**
- **POST /coupons:**
  - All 28 fields the gateway can send are documented.
  - Every enumerated value sent is a documented value:
    - `issue_type`/`issue_sub_type` M/M
    - `benefit_type` A/B
    - `available_period_type` F/R
    - `available_price_type` U/O
    - `available_order_price_type` U
    - `available_scope` O/P
    - `available_product`/`available_category` U/I/E
    - `issue_limit` T
    - `same_user_reissue` T/F
    - SMS, e-mail and login alert F
  - The documented conditional requirements are met: `F` needs begin and end, `R` needs days, and `issue_limit=T` needs `same_user_reissue`.
  - Begin and end are now sent as full ISO 8601 with seconds, for example `2026-12-04T00:00:00+09:00`.
- **POST /coupons/{no}/issues:** `issued_member_scope` M, `member_id`, `send_sms_for_issue` F, `allow_duplication` F and `single_issue_per_once` T are all documented values.
- **PUT /coupons/{no}:** `status` pause/restart is documented.
- `test/coupon-step08a.test.mjs` runs a full test coupon through the real gateway (MCP create → approval → execute → issue). It checks every Cafe24 request against these documented lists. Both actions end VERIFIED by re-read.
- **Still UNVERIFIED** (the docs render these client-side, or they need a live call):
  - which fields are required
  - number vs string types
  - the values of `benefit_percentage_round_unit` (1/10/100/1000 assumed)
  - the create response shape (`coupon` or `coupons[0]`)
  - whether the mall accepts version `2026-06-01` writes

  The first approved live create checks these; verification fails safe (uncertain or mismatch).

### STEP 08-E: live HTTP 422 on create (2026-12-03)

**What happened.**
- The first approved live create (action `aa46bcc9-cb09-4c6b-b469-5fb89cf323b3`, production `f446350`) got HTTP 422:
  `[Available Site] is a required field. (parameter.available_site)`
- A Cafe24 re-read showed no new coupon, and both existing coupons were unchanged.

**Cause.**
- STEP 08-A compared only the field names on the docs page.
- Each docs page also carries its full OpenAPI schema (in the page's JS chunk). That schema has:
  - required fields
  - field types
  - minimum and maximum values
  - nested objects
- Read in full on 2026-12-03, the `POST /coupons` schema shows:
  - **Required:** `coupon_name`, `benefit_type`, `issue_type`, `available_period_type`, `available_site`, `available_coupon_count_by_order`.
  - **Conditionally required:**
    - `available_begin_datetime`/`available_end_datetime` when the period type is `F`
    - `available_day_from_issued` when it is `R`
    - `same_user_reissue` when `issue_limit` is `T`
    - `issue_reserved_date` when `issue_reserved` is `T` (not sent)
  - **`available_site`:** an array of `W` (PC web), `M` (mobile web) and `P` (brand app). Request example: `["W","M","P"]`.
    - `GET /coupons` returns it as a string, `"W,M,P"`.
    - We cannot read it from the existing live coupons yet: the read gateway's projection did not include `available_site` before this change. After deploy, `list_coupon_campaigns` and the coupon re-read include it.
  - **Benefit values are nested.** This is a second error that the next call would have hit:
    - `discount_amount: { benefit_price }`
    - `discount_rate: { benefit_percentage, benefit_percentage_max_price, benefit_percentage_round_unit }`
    - The flat `benefit_price` we sent is not in the request schema. `GET /coupons` returns these values flat.
  - **Ranges:**
    - `issue_max_count` 1-999 (we allowed up to 1,000,000)
    - `available_coupon_count_by_order` 1-999
    - `available_day_from_issued` 1-999
    - `benefit_percentage` 1-99
    - `available_min_price` and `benefit_price` 0.01-999,999,999
  - **`benefit_percentage_round_unit`:** no value list (request: number; GET example `"0.1"`). It is no longer offered.
  - **`POST /coupons/{no}/issues`:**
    - `issued_member_scope` is required.
    - The schema types `member_id` as an array, but the page's example sends a string. We keep the string form; it is UNVERIFIED until the first live issue.
    - The response `count` is an object keyed by coupon number.
  - **`PUT /coupons/{no}`:** `status` pause/restart, unchanged.
  - **`member_id` (review follow-up):** only the issue page's schema types it as an array. Its own request example sends a string, and `GET /coupons/{no}/issues` (schema and examples) uses a string.
    - The gateway sends exactly one member as a string.
    - If Cafe24 refuses the form, the 422 is a definite refusal: the item stays `failed` and held, and is never resent.
    - Success counts only when the member's issue ledger re-read shows exactly one issue.
    - Which form Cafe24 accepts stays UNVERIFIED until the first live issue. If it needs an array, change the gateway to `[member_id]` and release the failed hold by the 24-hour procedure.

**Fix.**
- **MCP `preview_coupon_create` spec:**
  - `sites` (required): 1-3 of `WEB`, `MOBILE`, `APP`.
  - `maxIssueCount` (required, 1-999): `issue_limit=T` is always sent, so its count is always sent too.
  - `roundUnit` removed.
- **Create request:** `available_site`, nested `discount_amount`/`discount_rate`, and datetimes with seconds.
- **Gateway:** refuses with 400, before the reservation is claimed or Cafe24 is called, a create body that:
  - lacks a required or conditionally required field
  - has an invalid `available_site`
  - uses flat benefit fields
- **Approval page:** new row "사용 가능 채널" (PC 웹 / 모바일 웹 / 브랜드앱).
- **Issue condition hash:** `available_site` is now part of it. A channel change after approval (added, removed, or no longer sent) blocks the issue with "changed after approval", and nothing is sent.
- **`list_coupon_campaigns`:** returns `availableSite` (raw, e.g. `"W,M"`) and `availableChannels` (`["WEB","MOBILE"]`). Both are `null` when Cafe24 does not send the field. `availableChannels` is also `null` when the field holds an unknown code.
- **Re-read verification:**
  - compares `available_site` (`["W","M"]` equals `"M,W"`)
  - compares the benefit values from the nested request against the flat GET fields
  - a missing `available_site` in the re-read stays uncertain
- **Tests** (`test/coupon-step08a.test.mjs`):
  - The fake Cafe24 now validates every create and issue against the documented schema. That covers required and conditional fields, types, enums, ranges and nested objects, and an undocumented field gets a 422.
  - The production request shape fails it with Cafe24's own message.
  - Every spec variant the MCP schema allows passes it.

**Still UNVERIFIED** (needs the next approved live call):
- whether Cafe24 rejects or ignores undocumented fields
- `member_id` string vs array
- the create response shape

**The failed action's hold.**
- The failed item stays `failed`: a hold on that exact request (`create:<hash of the request>`).
- That request is never resent, under any campaign.
- The corrected request has a different hash, so this hold does not block it. The hold does not need to be cleared before the corrected create.
- To close the record anyway, use the existing procedure:
  1. Wait 24 hours from the failure.
  2. Run `preview_coupon_release` for the action. It is approvable only when the coupon list has no coupon with that name.
  3. The approver checks the Cafe24 admin, records the evidence, and approves with a passkey.
  4. Run `execute_coupon_action`. It renames the hold to `released:*` and sends nothing.
- No ledger delete, forced release or duplicate-check bypass is involved.

**Test coupons in marketing reports.**
- Preview test coupons under a campaign ID that starts with `test-` (or `test_`).
- The campaign ID is explicit metadata: it is stored with the action and shown on the approval page.
- `list_coupon_campaigns` marks every coupon created by an approved write under such a campaign as `classification: "TEST"`.
- `get_coupon_performance` returns `testCoupon: true` and the note "exclude from marketing performance".
- Names are never used to guess. A server without the write store marks nothing as TEST.
- Sales reports are not affected unless an order uses the test coupon. Order amounts already carry `coupon_discount_price`.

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
- **Grade restriction.** The server now blocks other grades itself. Whether Cafe24 also enforces `issue_member_group_no` on manual issue is still unverified.
- **Ledger filter.** If the issue-ledger `member_id` filter is ignored live, every issue preview is blocked (fails closed).
- **Approver identity.** Approvers are personal passkeys with user verification. Enrollment trust rests on the shell-only invite (see §4, Limit). Writes stay blocked until a passkey is enrolled and `COUPON_WRITES` is on.
- **Two passkey prompts per approval.** One to view the terms, one to sign the approval.
- **Link trackers.** ChatGPT appends `utm_source=chatgpt.com`. A query of only `utm_*`, `fbclid`, `gclid` or `msclkid` is redirected (303) to the clean path. Any other query is refused (400).
- **Dependency pinning.** The repository has no `package-lock.json`, and Render runs `npm install`. `@simplewebauthn/server` is pinned exactly, but its sub-dependencies resolve at build time. Committing a lockfile is a separate decision.
- **Render Shell access.** Enrollment needs Render Shell (or another shell on the service). Availability on the current plan is UNVERIFIED.
- **Loopback on Render.** The 07-F log showed `PASSWORD_MISMATCH`, so the request passed the loopback check; Render's proxy is not loopback.
- **Ledger lag has no documented bound.** Releases need 24 hours, an empty ledger re-read and recorded admin-history evidence. A lag longer than 24 hours that the admin screen also hides could still lead to a wrong release. The next issue still re-reads the ledger and needs a new personal approval.
- **Create comparison depends on GET fields.** If GET /coupons does not return a requested field, a successful create stays `uncertain`, which fails safe. The owner then confirms in the admin and runs verify again; there is no auto-retry.
- **`node:sqlite`.** Used on Node 24 (Render `NODE_VERSION` 24). It may print an experimental warning.

### STEP 3-A · D/M member download

- D/M create and restart require both the existing `COUPON_WRITES=on` execution gate and the independent `COUPON_DOWNLOAD_WRITES=on` opt-in. An unset or other value leaves the D/M opt-in off. It does not restrict read-only lookups or separately approved pauses. A D/M pause with an exact Cafe24 coupon number, confirmed type and current issuance state can be approved when condition fields are missing. The approval page labels those fields UNVERIFIED.

- Use `spec.issuanceType: "DOWNLOAD"` with explicit `showProductDetail`, `maxIssueCount` (1–999), and `allowSameMemberReissue`. When reissue is enabled, supply `maxIssueCountByUser` (1 through the total limit). Automatic scheduling stays off. Select a single grade with `memberGradeNo` when needed. Product and category rules constrain coupon use and require separate storefront exposure checks.
- The create action can make a coupon downloadable before the GET verification completes. A mismatch or missing field leaves creation unresolved. For an exact coupon number, an operator can preview a separate `status: "pause"` action, approve it with a passkey, execute once and re-read until `issue_status` shows `stopped`. D/M-specific live behavior and propagation are still unverified. A pause is not a recall of already downloaded coupons. If the coupon number is ambiguous, reconcile the create response, the pre-create list and the admin record before approving a pause.
- Before any approved live test, use an isolated test store or independently verify access controls for a test-only product and account cohort. Check direct product and download URLs as a guest and as an ordinary signed-in customer on PC and mobile. Check the product list, discount display, login redirect, mobile download result, and account coupon list. Hidden listing status alone does not establish isolation. Verify grade enforcement and both caps before using normal products or customer accounts. Confirm issue history with the existing GET issues path.

### STEP 09 · Rate coupon rounding

RATE create requests always include numeric `discount_rate.benefit_percentage_round_unit: 0.1` (no cuts), including requests without a maximum discount. The gateway requires that exact number. Missing values, other numbers and numeric strings are rejected before dispatch. The operator cannot supply `benefit.roundUnit`. The existing GET verification compares Cafe24's round unit (including the response string `"0.1"`) with the approved request. Missing or different values prevent verification. AMOUNT requests keep the existing fixed-amount payload.

### STEP 10 · Discount basis (`available_amount_type`)

Source: the Cafe24 docs `POST /coupons` OpenAPI schema (page chunk), versions 2026-06-01 (the version coupon writes send) and 2026-09-01 (latest), read 2026-12-07. Both versions define the field in the same way:

- `available_amount_type`: string, `E` = payment amount before discounts (coupons excluded), `I` = payment amount after discounts (coupons excluded). Default `E`. The `GET /coupons` response also returns it.
- `benefit_percentage_max_price`: number, minimum 0, maximum 999,999,999, optional. The docs do not say how "no maximum" is represented. A RATE create without `maxDiscount` therefore omits the field, as before. The stored value after creation is UNVERIFIED.
- No `POST /coupons` field controls stacking with the member-grade discount. The mall-wide setting "쿠폰 할인 동시사용: 쿠폰만 사용" controls it and is not changed here.

Changes:

- The spec accepts `amountBasis`: `BEFORE_DISCOUNT` (sends `E`) or `AFTER_DISCOUNT` (sends `I`). It is M/M only and refused for D/M. If omitted, the field is not sent, so existing requests stay byte-identical.
- The gateway accepts `available_amount_type` only as `E`/`I` on M/M.
- The read projection returns `available_amount_type`. Create verification compares it when it was requested. A missing value leaves the create uncertain.
- The approval terms and page show the basis ("할인 계산 기준") and show an omitted cap as "지정 안 함". Because the terms are part of the approval hash, a change of the coupon's basis between issue approval and execute blocks the issue.
- Duplicate detection: when an older stored create request lacks the STEP 09 round unit, the new request's value is used for it. `available_amount_type` is ignored whenever either the stored or the new request lacks it, so neither adding it nor omitting it bypasses an unresolved record. Two explicit, different values (`E` vs `I`) remain different requests. Stored payloads, hashes, approvals and audit rows are not changed.
- A coupon created without `maxDiscount` has no verified "unlimited" state. After a live create, check the maximum discount in the Cafe24 admin.
- Actions previewed before this change carry terms without the basis. Executing them after deploy re-computes the terms and is refused as "changed after approval". Preview them again.

GARAGE SALE receipt coupon request (M/M, RATE 10 %, no cap, no-cut 0.1, 90 days from issue, PC+mobile, 1 per order, notifications off):

```json
{"issue_type":"M","issue_sub_type":"M","send_sms_for_issue":"F","send_email_for_issue":"F","use_notification_when_login":"F",
 "available_amount_type":"I","coupon_name":"<name>","benefit_type":"B",
 "discount_rate":{"benefit_percentage":10,"benefit_percentage_round_unit":0.1},
 "available_period_type":"R","available_day_from_issued":90,"available_site":["W","M"],"available_price_type":"U",
 "available_scope":"O","available_product":"U","available_category":"U","available_coupon_count_by_order":1}
```

Local arithmetic only, not a checkout result: an item priced 210,000 with a 50 % sale is 105,000; 10 % of that is 10,500, which leaves 94,500.

### Batch issue · one approval, up to 100 submitted IDs

The MCP and server accept 1–100 exact member IDs. For a list, preview deduplicates and returns exclusions with reasons, then binds only the eligible recipient list, coupon terms, campaign and per-recipient payloads to one approval. Viewing the protected approval screen still uses the existing passkey verification, followed by one signed approval for the batch. Batch requires an exact M/M coupon with confirmed issuance email off. The issue gateway retains the existing one-member request, one coupon, no duplication and SMS off. The Cafe24 schema lists one request object and 40 requests/sec, and supplies no maximum length for its documented member array. The batch does not use that array or change the existing tested one-member wire format.

The flow rechecks the approved list before reserving it, then rechecks coupon conditions and the member ledger before each sequential POST. It stops on a refused or uncertain write or a failed pre-dispatch check. Existing per-coupon/member locks, expiry and passkey rechecks apply. Batch reads are paced in the MCP process. Verification uses GET only. On interruption, eligible reservations cannot be replayed: verify can report them as pending, or classify still-reserved items as not sent once the approval expires or is revoked. Dispatching and uncertain writes must be reconciled against the ledger. A separately approved release with the existing admin evidence is required where eligible; successful issues retain their holds.

### Batch issue · verify before advancing

After a successful batch POST, persist its response and immediately compare the exact member's issue ledger. A complete, empty read may be repeated twice after 250 ms and 750 ms. An incomplete read or a conflicting row stops the batch immediately. An empty ledger after the retry budget remains a mismatch. A verified row must be recorded before the next POST. An ambiguous POST stops immediately and remains held for explicit GET verification. No path retries a POST. Before each batch POST, recheck the coupon, member identity, blacklist status, any required grade and the member's issue ledger.

For 100 eligible members with one page per ledger lookup, preview makes 201 GETs. Execute makes 601 GETs and 100 POSTs on first-read success. This adds 100 GETs for just-in-time member checks over the prior batch; inline verification replaces the final verification sweep. Delayed visibility can add up to two GETs per accepted member, or 200 more GETs if every member eventually verifies. Retries performed by lower-level services are outside these estimates. With the process-local 100 ms pacing of batch member/ledger/coupon reads, the first-read-success execution has roughly a 60 s pacing floor before extra network latency or retries. The existing gateway defaults are 20 s per read and at least 30 s per internal write request, and the approval expires after ten minutes. The MCP RPC waits for execution and has no application-level batch deadline or disconnected-client cancellation here. A client timeout must be handled with GET verification, never a second execute. The real ChatGPT connector/hosting deadline and the behavior of Cafe24 ledger caching are unverified, so 100 is an input cap and not an operational throughput guarantee.

### Batch issue · filtered ledger lag

An accepted batch POST with a confirmed count of one can be reconciled against the whole coupon ledger when the member-filtered GET completes but is empty. The unfiltered scan permits three 100-row pages and requires a short terminal page, stable coupon issued counts matching the rows, unique valid issue numbers and exact coupon/member identity. Exactly one row must match the member. Its issue timestamp must fall between this member's own `dispatch_started` audit time, rounded up to the next whole second, and the original accepted-dispatch audit timestamp. Cafe24 rounds issue times down to seconds, so a row in the send's own second could be an external issue just before the send; it is not verified. Actions stored before `dispatch_started` existed use the previous audit event of that action instead, which is never later than the send. This fallback can confirm an issue, but an empty or incomplete scan cannot prove no issue. It does not replace release checks. Mismatch, ambiguity and missing evidence keep the hold. Delays and POST behavior are unchanged.

After a stopped batch, re-verify the original action by GET. If the prior issue is verified and the tail is still not sent, reconcile the tail with both the full ledger and the admin history. Use the existing wait, separate release approval with admin evidence, and a fresh approval for only the eligible unsent members. Never include an already verified member. Neither fallback nor verification releases reservations.

### Batch issue · whole-ledger preflight (STEP 3-B)

The member-filtered ledger can lag, so an empty filtered read does not prove that a member has no issue. Cafe24's `allow_duplication` F does not guarantee a refusal either. The 2026-06-01 `POST /coupons/{no}/issues` schema describes F as "do not issue" and S as "do not issue without the extra check of use and usable period", so F depends on use and period. The schema documents no duplicate error, only a `count` response. A batch therefore also reads the whole coupon ledger before it can call a member "not issued":

- Preview and the execute recheck read the whole ledger once. A member with any row there is excluded as already issued.
- Right before each POST, after the filtered ledger is empty, the whole ledger is read again. A row for the member stops the batch with that member `not_sent`.
- The whole-ledger read uses the same rules as the reconciliation: complete pages, an `issued_count` that is stable before and after and equals the row count, at most 299 rows, and valid, unique identities. Any failure blocks the preview or stops the batch before the POST.
- Each POST is preceded by a `dispatch_started` audit row for its member.

This adds two coupon reads and up to three ledger pages per member before each POST, and the same once per preview and execute recheck. Single-member issue keeps its existing checks.
