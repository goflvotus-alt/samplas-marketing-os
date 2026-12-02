# COUPON DIRECTOR · STEP 6 MCP read connector (PR-only)

## Scope
Adds five **read-only** MCP tools to the existing `/mcp` endpoint:
`list_coupon_campaigns`, `get_coupon_performance`, `select_coupon_audience`, `get_coupon_usage`, `get_coupon_orders`.

Only the existing Cafe24 coupon GET gateway is called via `COUPON_READ_BASIC_AUTH` on the server side. Clients never supply or receive this secret. No coupon creation, issuance, SMS, customer write, OAuth reauthorization or Render changes.

## Required Auth0 API permissions
This PR cannot grant permissions inside Auth0. Before deploying, explicitly add:
- `coupon:read`: coupon inventory and high-level issuance/use counts; no member/order rows
- `coupon:read_members`: in addition to `coupon:read`, view existing issued-member IDs and preview *only* already-issued recipients
- `coupon:read_orders`: in addition to `coupon:read`, view linked order IDs and order/item financial fields but not member IDs

The MCP resource server verifies the JWT signature, issuer, audience, allowlisted subject, expiration and the **full required scope set** for each tool. `samplas.read` alone never unlocks coupon tools. Coupon-only tokens never unlock existing sales/CRM tools. The noauth/dev-noauth modes never expose coupon tools.

The credential must be present in Render under `COUPON_READ_BASIC_AUTH`; existing `MCP_ENABLED=on` and OAuth settings must be verified independently before deployment. This PR does not change any environment settings.

## Deliberate limitations, do not misrepresent
- `list_coupon_campaigns` lists **Cafe24 coupons**, not manually confirmed campaign records. Only automatic signup is classified. There is no authoritative mapping of the 2024 signup coupon or test coupon to marketing campaign attribution. No campaign file or Render disk migration is performed in this PR.
- `list_coupon_campaigns` returns the raw `issueStatus`, `pausePeriod` and `issueReservation` fields. `issuanceState` follows the values matched to the Cafe24 admin screen on 2026-12-02: `issue_status = active` → `ACTIVE` (발급중), `issue_status = stopped` → `STOPPED` (발급중지). A missing or unknown value, or a conflict (active on a deleted coupon, or active during a pause period), gives `UNVERIFIED`. `stopped` is kept for compatibility. It is the raw `is_stopped_issued_coupon` flag and is never used for the state; `F` was seen on a 발급중지 coupon.
- `select_coupon_audience` shows **already-issued coupon members only**, paginated. This is not a roster of all subscribers or a purchase-amount/date/current-grade audience. A complete customer roster needs a separately authorized `mall.read_customer` source; nothing is inferred from purchase history.
- `get_coupon_performance` reports issuance/use counts (only when pagination is complete, maximum 500). Actual discounts, refund allocation, net sales, incremental lift and contribution margin remain **null/UNVERIFIED**. The first redeemed real coupon order must validate `/orders/coupons` fields, and COGS, VAT, consignment and PG inputs are required for margin.
- `get_coupon_orders` joins only verified `related_order_id` for redeemed issued coupons. At most ten orders are shown, no member ID. Any capped or incomplete source is PARTIAL, never silently described as complete.
- API pagination is capped and always reports completeness. A full first page marks the response PARTIAL unless the following page is read.
- All tools remain non-mutating. Future coupon issuance requires a separate explicit user approval and independent, narrowly scoped connector implementation.

## Pre-merge test plan
1. `node --test test/coupon-mcp-read.test.mjs` and existing `test/mcp-*.test.mjs` suites in a clean checkout, plus relevant startup/auth/API regression tests.
2. Verify `tools/list` and `tools/call` with Auth0 JWTs carrying (a) samplas.read only, (b) coupon:read only, (c) coupon:read + coupon:read_members, (d) coupon:read + coupon:read_orders, (e) all scopes, and (f) no or invalid bearer token.
3. Test none/dev-noauth: coupon tools must not be listable or callable.
4. Confirm coupon gateway only sends GET to fixed paths and fails closed if credential is missing, invalid, expired, or Cafe24 returns non-200; no leakage to logs.
5. Confirm original MCP tools retain their behavior with samplas.read, and the existing coupon HTTP four GETs remain unchanged.
6. With server and Auth0 configured, validate real coupon list/issue/order reads; mark `orders/coupons` financial claims UNVERIFIED until real redemption.
7. Do not Merge or deploy before test and security review. This is an implementation-review PR, not a production activation approval.

## Required later work
If the goal is to pick *new* members based on signup, purchase recency/amount and current tier, implement a separate completeness-checked member/customer data adapter with appropriate permissions. Real coupon financial reporting needs a validated original order and explicit COGS and fee joins, and a campaign repository on the persistent Render disk requires an independently reviewed schema. Real coupon issuance and outbound notices remain entirely out of scope.
