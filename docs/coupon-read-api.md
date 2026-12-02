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

## Unverified until the first live call

The Cafe24 docs pages list paths, scopes and limits, but no field tables. The following are unconfirmed:

- the `coupon_no` filter on `/coupons`;
- the response key of `/orders/coupons`;
- the projected field names.

After deploy, compare `cafe24Fields` with the projection on each route:

- projection fields missing from `cafe24Fields` are wrong names and must be fixed before any report uses them;
- `cafe24Fields` entries outside the projection are fields dropped on purpose.

## Rollback

- Deleting `COUPON_READ_BASIC_AUTH` in Render closes every route with 401, with no code change.
- A code rollback is a Render rollback or a revert of the merge. The Cafe24 token lives on the persistent disk and is unaffected either way.
