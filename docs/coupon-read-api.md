# COUPON DIRECTOR read-only routes

`scripts/coupon-read-api.mjs` is wired in `server.mjs` ahead of the generic `/api` gate, in the same position as SESSION DIRECTOR. These routes only read. They expose no coupon create, issue, update or revoke route.

| Route (GET only) | Cafe24 path (docs 2026-09-01) | Scope | Allowed query |
| --- | --- | --- | --- |
| `/api/coupon-director/coupons` | `/coupons` | READ_PROMOTION | `shop_no, limit, offset, coupon_no` |
| `/api/coupon-director/coupons/{coupon_no}/issues` | `/coupons/{coupon_no}/issues` | READ_PROMOTION | `shop_no, limit, offset` |
| `/api/coupon-director/orders/{order_id}` | `/orders/{order_id}` | READ_ORDER | `shop_no, embed=items` |
| `/api/coupon-director/orders/coupons` | `/orders/coupons` | READ_ORDER | `order_id` (required, one), `shop_no, limit, offset` |

## Authentication

- Only `COUPON_READ_BASIC_AUTH` opens these routes. The value is `user:password`, with a password of at least 16 characters. It is declared in `render.yaml` with `sync: false` and set in the Render dashboard.
- Internal Basic auth (`CAFE24_PROXY_BASIC_AUTH`), an operator session and loopback all get 401.
- The routes fail closed if the value is unset, malformed, or equal to `CAFE24_PROXY_BASIC_AUTH` or `SAMPLAS_OPERATOR_BASIC_AUTH`. The credential comparison is constant-time.
- The coupon credential does not open any other `/api` route.

## Requests and responses

- **Limits.** `limit` is 1–100, the documented request limit. `offset` is at most 8000. Beyond 8000 issues, Cafe24 needs `sin_issue_no`, which is not supported here.
- **Rejected requests.** Unknown or repeated parameters get 400. Other methods get 405 and other paths get 404.
- **Projection.** Responses carry coupon, issue, amount and status fields only. E-mail, billing and receiver names, product names and refund bank data are dropped.
- **Field names.** `cafe24Fields` lists the raw Cafe24 field names, without values, so the projection can be checked against the live schema.
- **Caching.** Responses are sent with `Cache-Control: no-store`.
- **Errors.** A Cafe24 401, 403, 404 or 429 keeps its status (`auth_failed`, `denied`, `not_found`, `rate_limited`). Anything else, including a missing response array, becomes a 502 `failed`. Only a present array returns 200, so `count: 0` means zero rows and never a failed read.
- **Token path.** Reads go through the existing `cafe24FetchJson`. It applies the same API version headers, 429 backoff and single-flight token refresh as every other Cafe24 reader. The existing debug log records the request URL and token length, never the token, and logs only array counts for response bodies.
- **Proxy-mode instances.** An instance with `CAFE24_PROXY_BASE_URL` set holds no token. It refuses with 502 instead of answering with an empty result.

## Live schema check (2026-12-02, Render 967f90d)

- `/coupons`, `/coupons/{coupon_no}/issues` and the order items match their projections, with no missing names. The issue rows carry every field needed to link a member and an order. `/coupons` now also passes `issued_count`.
- Cafe24 names the order-time member group differently per endpoint:
  - list `/orders` uses `group_no_when_ordering`;
  - single `/orders/{order_id}` uses `customer_group_no_when_ordering`.

  The route passes both names. `orderGroupLabel` in `scripts/coupon-cafe24-read.mjs` reads whichever is present. If the value is missing, non-positive, or the two names disagree, it returns `UNVERIFIED` and never a guessed grade.
- Issuance state (2026-12-02): coupon `6079376797000000874` shows 발급중지 in the Cafe24 admin, but `/coupons` returned `is_stopped_issued_coupon = F`. That flag is therefore not the admin issuance state. The route also passes `issue_status`, `pause_begin_datetime`, `pause_end_datetime`, `issue_reserved` and `issue_reserved_date` unchanged. Their values have not yet been matched to the admin screen.
- Admin match (2026-12-02, STEP 05): coupon `6086921361800001302` (admin 발급중) returns `issue_status = active`, `is_stopped_issued_coupon = F`. Coupon `6079376797000000874` (admin 발급중지) returns `issue_status = stopped`, `is_stopped_issued_coupon = F`, `pause_begin_datetime = 2024-07-11T12:06:00+09:00`, `pause_end_datetime = null`. The MCP layer maps only `active`/`stopped`; this route still passes the raw values unchanged.
- `/orders/coupons` answered with the `coupons` key, but every checked order had zero coupons. Its record fields stay unverified until the first coupon-applied order. The `coupon_no` filter on `/coupons` is also unconfirmed.

## Rollback

- Deleting `COUPON_READ_BASIC_AUTH` in Render closes every route with 401, with no code change.
- A code rollback is a Render rollback or a revert of the merge. The Cafe24 token lives on the persistent disk and is unaffected either way.
