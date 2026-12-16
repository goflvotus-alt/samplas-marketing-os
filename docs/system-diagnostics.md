# SAMPLAS SYSTEM DIRECTOR STEP 2: read-only system diagnostics

- Module: `scripts/system-diagnostics.mjs`
- Tests: `test/system-diagnostics.test.mjs`

The tests use temporary folders, synthetic SQLite stores and a fake loopback API only.

STEP 2 adds the engine only. Nothing calls it yet:
- `server.mjs`, the MCP route and MCP authentication are unchanged.
- The `system:read` scope and the MCP tool are added in STEP 3.

## Usage

```js
import { createSystemDiagnostics } from "./scripts/system-diagnostics.mjs";
const run = createSystemDiagnostics({ workDir, port });       // set by the server, never by a caller
await run("database");                                        // health | database | backups | schedulers | promotionApi
await run("promotionApi", { campaignId: "garage-receipt-final" });
await run("promotionApi", { campaignId: "garage-receipt-final", observe: true });
```

Only the server sets `workDir`, `port` and `env`. A caller gives only:
- the name of a fixed diagnostic;
- for `promotionApi` only, `campaignId` (`^[A-Za-z0-9_-]{3,64}$`) and `observe` (JSON boolean).

Anything else is refused with `UNKNOWN_DIAGNOSTIC`, `INPUT_NOT_ACCEPTED` or `INVALID_CAMPAIGN_ID`. That includes:
- an unknown name or an extra argument;
- a command, SQL text, a path, a URL or an environment-variable name;
- `observe: "true"` (a string, not a boolean).

## Response

```json
{ "ok": true,
  "data": { "diagnostic": "database", "result": "PASS", "checks": [ { "name": "integrity", "result": "PASS" } ] },
  "meta": { "source": "promotion-analytics store (read-only)", "asOf": "…", "completeness": "COMPLETE", "notes": [] } }
```

Each check result is one of `PASS`, `FAIL`, `UNAVAILABLE` or `SKIPPED`. The overall `data.result` is decided in this order:
1. `FAIL` if any check failed;
2. otherwise `UNAVAILABLE` if any check could not be read;
3. `SKIPPED` if every check was skipped;
4. otherwise `PASS`.

`meta.completeness` is:
- `COMPLETE` when every check that ran was read;
- `PARTIAL` when some were not;
- `UNAVAILABLE` when none were.

A value that was not read is `null` with `UNAVAILABLE`, never 0 or `PASS`.

Errors have the shape `{ ok: false, error: CODE, data: null, meta }` and carry the code only, never an internal message. The codes are:
- the three input codes above;
- `DIAGNOSTIC_TIMEOUT`;
- `RESULT_TOO_LARGE`;
- `INTERNAL_ERROR`.

## Diagnostics

### health
`health` reports:
- `RENDER_GIT_COMMIT`: the only environment variable that is read. It is returned only when it is a hex SHA.
- the Node version and the process uptime;
- whether `WORK_DIR` exists, is readable and lies on the persistent disk (`/var/data`, compared by real path);
- free and total disk space (`FAIL` below 100 MB).

No other environment value, name or list is returned.

### database
`database` opens `WORK_DIR/promotion-analytics/promotion-analytics.sqlite` with `openAnalyticsStoreReadOnly`.

It returns:
- `integrity_check`;
- `user_version`;
- `schemaHash`: SHA-256 of the normalised `sqlite_master` SQL;
- the table count and the row count of each table;
- the logical hash;
- for each campaign: the first BASELINE revision, the revision count, the initial BUYER / NON_BUYER / UNVERIFIED counts (`baselineMemberCounts(..., "initial")`) and the performance-snapshot count.

No row, member ID, order ID or issue number is returned.

The store's state maps to a result as follows:

| Store | Result |
|---|---|
| missing | `UNAVAILABLE` / `MISSING`. Nothing is created. |
| not SQLite or unreadable | `FAIL` |
| schema version or tables differ | `FAIL` / `SCHEMA_MISMATCH` |
| more than 500,000 rows | `UNAVAILABLE` / `TOO_LARGE` |

The **logical hash** (`logical-v1`) is:

```
sha256(JSON.stringify(STORE_TABLES.map(t => rows(t).map(JSON.stringify).sort())))
```

This is the formula `test/promotion-dashboard-api.test.mjs` uses for its before/after checks. It does not depend on row order, page layout or WAL state, so a `VACUUM INTO` backup with the same rows has the same hash.

The formula ChatGPT used for the STEP 4-G production check is not recorded in the repository, so it could not be confirmed. Compare a value from it with `logicalHash` only after checking that both use the same formula.

### backups
`backups` reads only `WORK_DIR/promotion-analytics/backups`.

Which files are read:
- Only names like `promotion-analytics-<ISO time with - for : and .>.sqlite` are read. These are the names written by `promotion-analytics-ops backup`.
- The newest 20 are read; other entries are counted as `ignoredEntries`.
- A folder that is a symbolic link, or that resolves outside the analytics folder, is `FAIL` / `NOT_A_REAL_FOLDER`.
- A backup that is a symbolic link or not a regular file is `FAIL` / `NOT_A_REGULAR_FILE`.
- Files over 512 MB are `UNAVAILABLE`.

Each backup gets:
- its name, the creation time from the name, the file time and the size;
- `integrity_check`, the schema hash and the logical hash;
- `comparedWithStore`:
  - `SAME`: same logical hash.
  - `SOURCE_AHEAD`: the store has every backup row plus more. This is the normal state after later imports, snapshots or BASELINE revisions.
  - `CHANGED`: some backup rows are no longer in the store, for example after a campaign edit (`updated_at`) or a deletion. It needs a look.
  - Each of these lists the differing row count per table.

A backup is `FAIL` only when it is damaged or its schema differs from the store.

Backups are never created, removed or restored.

### schedulers
`schedulers` reads the files of the Weekly Work Report (`weekly-work-report/`) and the Weekly Performance PDF (`weekly-performance-report/`):
- `config.json`;
- the template pin (work report only);
- `.lock`;
- the newest `runs/YYYY-MM-DD/state.json`.

It never imports or calls the scheduler modules, so no tick runs.

| status | result | meaning |
|---|---|---|
| `CONFIG_MISSING` | SKIPPED | no config file |
| `DISABLED` | SKIPPED | `enabled` is not `true` |
| `CONFIG_INCOMPLETE` | FAIL | enabled, but `dropboxDir` or `filePrefix` is missing |
| `CONFIG_UNREADABLE` | FAIL | the config is not valid JSON, or it is a symbolic link |
| `NO_STATE` | PASS | armed, no run yet |
| `IN_PROGRESS` / `RETRY_WAITING` | PASS | state `PENDING` / `GENERATED`; `RETRY_WAITING` once an attempt has failed |
| `SUCCEEDED` | PASS | `UPLOADED` |
| `SKIPPED_EXISTS` | PASS | a same-period file already exists |
| `FAILED_FINAL` | FAIL | no more retries |

The work report's `template` is reported as:
- `MATCHES_PIN` or `PRESENT_UNPINNED`;
- `PIN_MISMATCH`, `MISSING` or `NOT_A_REGULAR_FILE`. Each of these is `FAIL` when the scheduler is armed.

`lastRun` reports:
- the week, the state and whether it succeeded;
- the failed-attempt count, the last attempt time and the last error *code*;
- the generated, uploaded and verified times, and the next retry time;
- for the PDF: the page count, `dataComplete` and the per-source status.

The error code is the leading token of the stored message, or `OTHER`.

`nextScheduledRun` is the next Sunday 18:00 KST while the scheduler is enabled.

These are never returned:
- the config contents;
- `dropboxDir`, `filePrefix` and file names (they carry a person's name);
- the stored error messages and source reasons.

### promotionApi
`promotionApi` calls only `http://127.0.0.1:<server port>`, with these fixed paths:
- `GET /api/promotion-analytics/campaigns`
- `GET /api/promotion-analytics/campaigns/:id`
- `GET /api/promotion-analytics/campaigns/:id/history`
- `GET /api/promotion-analytics/campaigns/:id/observation`, only with `observe: true`, at most once per run, with a 125 s timeout.

Rules for the calls:
- Redirects are not followed (`redirect: "manual"`). A 3xx is `FAIL`.
- The campaign must appear in the list; otherwise it is `NOT_REGISTERED` and no further call is made.
- The other routes time out after 15 s. Nothing is retried.
- The observation keeps the API's own limits (20 customers, 300 calls, 90 s, one at a time).

Each call reports:
- the HTTP status, the time and the error code;
- `meta.completeness`;
- for the detail: the BASELINE status, revision and initial counts;
- for the history: the snapshot counts;
- for the observation:
  - `ledgerAgreement` and `baselineStatus`;
  - the CRM eligible and purchasing counts and the conversion rate;
  - the usage rate of each coupon;
  - the load counters.

The raw response is never returned.

`dataUnchanged` compares the store's logical hash and the backup file list (name, size, mtime) before and after the calls.

## Limits and guards

- Read only:
  - The engine never initialises, migrates, VACUUMs, checkpoints or writes the store or a backup.
  - It writes no result file. Source checks in the test refuse `child_process`, `exec`, `spawn`, `eval`, `writeFile`, `mkdir`, `VACUUM`, `openAnalyticsStore(` and similar.
- Side files:
  - Opening a WAL-mode store read-only can leave SQLite's `-wal` and `-shm` side files next to it, as `openAnalyticsStoreReadOnly` documents.
  - Row data and the logical hash do not change. On the server these files normally exist already while the store is in use.
- Duplicate runs (STEP 4):
  - Each diagnostic has at most one run at a time. The same arguments join it; other arguments get `DIAGNOSTIC_BUSY`.
  - On a timeout the caller gets `DIAGNOSTIC_TIMEOUT` and the run is aborted. Its fetch in flight is cancelled through an `AbortSignal`, and no further route is called.
  - The slot stays held until the run has really ended. Until then every new call of that diagnostic gets `DIAGNOSTIC_STILL_STOPPING` and starts nothing, so runs never pile up.
  - The slot cannot be held forever: every fetch has its own timeout (15 s; observation 125 s).
  - Synchronous SQLite reads (`database`, `backups`, the before/after hash) cannot be interrupted by a timeout. They are bounded by the row, backup-count and backup-size limits.
  - The MCP concurrency limit (2 running, 10 queued) is unchanged. The Promotion API's own one-observation-at-a-time guard still applies.
  - The result is limited to 64 KB (`RESULT_TOO_LARGE`).
  - A run times out after 30 s, or after the observation time plus 45 s.
- Symbolic links are refused for: the analytics folder, the store file (`SYMLINK_REFUSED`), the backups folder and backup files, the scheduler folder, config, template, `runs` folder and run-week folders.
- MCP PII masking (`redact` in `read-tools.mjs`) leaves a value alone when the whole string is a 40- or 64-character hex digest, so a git SHA or a SHA-256 is never corrupted by the phone-number pattern. Phone numbers and e-mail addresses are still masked everywhere else.
- Every check and response field is built from an allowlist. Unknown fields in an API response are dropped.
- Maintenance (write) actions are not part of this module. They would be a separate module with its own approval.

## STEP 3: MCP tools and the `system:read` permission

### Tools
The tools are defined in `scripts/mcp/system-tools.mjs` and added to `READ_TOOLS` after the coupon write tools.

| Tool | Diagnostic | Input |
|---|---|---|
| `get_system_health` | health | none |
| `check_database_integrity` | database | none |
| `check_backup_integrity` | backups | none |
| `get_scheduler_status` | schedulers | none |
| `check_promotion_api` | promotionApi | `campaignId` (`^[A-Za-z0-9_-]{3,64}$`), `observe` (boolean, default `false`) |

Every system tool has:
- `requiresOAuth: true` and `requiredScopes: ["system:read"]`;
- the read-only annotations (`readOnlyHint: true`, `destructiveHint: false`);
- a strict input schema (`additionalProperties: false`).

The result is the existing MCP envelope:
- `{ ok, tool, data, meta: { dataAsOf, source, coverage, completeness, notes } }`;
- `notes[0]` is `diagnostic result PASS|FAIL|UNAVAILABLE|SKIPPED`;
- PARTIAL and UNAVAILABLE results get the usual `COVERAGE_INCOMPLETE` note.

Errors:

| Cause | `ToolError` |
|---|---|
| refused input | `VALIDATION_FAILED` |
| timeout, too-large result or internal error | `UPSTREAM_UNAVAILABLE`, with the diagnostic code in `details.diagnosticError` |
| missing grant on direct dispatch | `FORBIDDEN` |

### Access
`system:read` is its own grant:
- `createMcpAuth` accepts it as an entry scope and lists it in `scopes_supported` of the protected-resource metadata.
- `MCP_ALLOWED_SUBJECTS`, issuer, audience, expiry and RS256 signature checks are unchanged.

The checks happen in three places:
1. `tools/list` shows a system tool only when `system:read` is granted (`visibleToolsForScopes`).
2. `tools/call` refuses any tool not in that list.
3. Each tool checks `ctx.scopes` again before the engine is created (`FORBIDDEN`), so a direct `runReadTool` dispatch cannot bypass the grant.

`system:read` opens no business, coupon, member or coupon-write tool. None of those grants opens a system tool. The coupon write approval flow is unchanged.

In the `none` and `dev-noauth` modes the system tools are neither listed nor callable (`requiresOAuth`).

### Server wiring
`server.mjs` changes one line: `loadMcpRoute` passes `workDir` to `createMcpRoute`. `mcpConfigFromEnv` adds `serverPort` (the server's own `PORT`).

The diagnostics:
- call `127.0.0.1:<serverPort>` only. They never use `MCP_UPSTREAM_BASE_URL`, and no tool argument can change the folder or the address.
- are imported lazily: `system-diagnostics.mjs` is imported on the first system tool call. Server start and `tools/list` open no store.

`MCP_ENABLED`, the lazy MCP route and the MCP concurrency limit (2 running, 10 queued) are unchanged.

### Hash and file notes
- **logical-v1:** the same formula is applied to the store and to every backup, and to the before/after check of `check_promotion_api` (`dataUnchanged`). No earlier hash from another formula (for example the STEP 4-G production check, whose formula is not recorded) is compared with it.
- **SOURCE_AHEAD:** carries `addedRowsVerified: false`. It only states that rows were added after the backup. It does not state that the added rows are correct.
- **Logical versus byte level:** an unchanged hash means unchanged row data. The files are not byte-for-byte unchanged: SQLite can create or touch `-wal` / `-shm` side files on a read-only open (existing `openAnalyticsStoreReadOnly` behaviour, not changed here). Every database, backup and promotion API result says so in `meta.notes`.
- **Limits:** these never give `COMPLETE` or `PASS`:
  - more than 500,000 rows: `UNAVAILABLE` / `TOO_LARGE`;
  - more than 20 backups: a `backupLimit` check, `UNAVAILABLE`, `meta.completeness` `PARTIAL`;
  - a result over 64 KB: `RESULT_TOO_LARGE`;
  - a run past its time: `DIAGNOSTIC_TIMEOUT`.

  After a timeout or a failure the run lock is released, so the next call starts a new run.

### Granting `system:read` (operator steps; not done in STEP 3)
These steps follow the member permissions procedure in `docs/member-read-api.md`.

1. **Auth0 API permission.** Go to Auth0 → Applications → APIs → the Marketing OS API (the audience in `OAUTH_AUDIENCE`) → Permissions. Add `system:read` with the description "Read-only system diagnostics (health, database, backups, schedulers, Promotion API check)". RBAC and "Add Permissions in the Access Token" must stay on.
2. **Role.** Go to Auth0 → User Management → Roles. Create a `System Operator` role, or add the permission to the existing operator role. Give it `system:read` and assign it only to the operator account(s). The account must also be in `MCP_ALLOWED_SUBJECTS`.
3. **Deploy.** Deploy the branch with this change. No environment variable is new: `WORK_DIR` and `PORT` are already set on Render.
4. **ChatGPT.** Permissions enter only a new access token. Disconnect and reconnect the SAMPLAS connector (or sign out and in), then refresh the tool list.
   - An account holding `system:read` sees the five system tools.
   - An account without it sees none of them.
5. **First check.** Run the tools in this order:
   1. `get_system_health`;
   2. `check_database_integrity` and `check_backup_integrity`;
   3. `get_scheduler_status`;
   4. `check_promotion_api` without `observe`.

   Run `observe: true` only when a live Cafe24 read is intended.

## STEP 4-B: API verdicts and backup comparison

### API checks: HTTP success versus verified data
Each Promotion API check (`campaigns`, `detail`, `history`, `observation`) carries `dataStatus`:

| Response | `result` | `dataStatus` |
|---|---|---|
| no response (timeout, network) | `UNAVAILABLE` | `NO_RESPONSE` |
| HTTP other than 200, or `ok` not `true` | `FAIL` | `API_ERROR` |
| required structure missing (`data.campaigns[].campaignId`; `data.campaign` + `data.baseline.status`; `data.snapshots[].point`; `data.crm` + `data.load` + `meta.ledgerAgreement` + `meta.baselineStatus`) | `FAIL` | `SHAPE_INVALID` |
| `meta.completeness` `INCONSISTENT`, ledger `DIFFERENT`, BASELINE `INCONSISTENT` | `FAIL` | `NOT_VERIFIED` |
| `meta.completeness` `PARTIAL` / `UNVERIFIED` / `UNAVAILABLE` / missing / unknown, ledger `UNKNOWN`, BASELINE not `STORED`, `budgetReached`, `timeExceeded` | `UNAVAILABLE` | `NOT_VERIFIED` |
| HTTP 200, `ok: true`, structure present, `COMPLETE`, no issue | `PASS` | `VERIFIED` |

- `issues` lists the fixed codes, for example `API_PARTIAL`, `BASELINE_UNVERIFIED`, `LEDGER_UNKNOWN`, `BUDGET_REACHED` or `TIME_EXCEEDED`.
- Any check that is not `VERIFIED` keeps `meta.completeness` from `COMPLETE`, including a `FAIL`.
- The names and values are taken from `promotion-dashboard-api.mjs`: `CALC_ORDER`, `ledgerAgreement`, `baselineOf().status` and `load`.
- Only known state values are echoed. An API error string is kept only when it is a code (`^[A-Z][A-Z0-9_]{2,39}$`). Anything else becomes `OTHER`.
- A top-level `COMPLETE` on the observation is not enough:
  - The CRM part and every coupon must themselves be `COMPLETE`. Otherwise the issue is `CRM_<state>` or `COUPON_<state>`, and `INCONSISTENT` is `FAIL`.
  - The required figures must be present: the CRM eligible and purchasing counts and the conversion rate, and the usage rate of each `COMPLETE` coupon. Otherwise the issue is `FIGURES_MISSING`.
  - A missing `coupons` list is `SHAPE_INVALID`.
- Observation figures carry `figuresVerified`. It is `true` only when the observation check is `PASS` and that part (CRM, or each coupon) is itself `COMPLETE`.
- Without `observe: true` the observation check stays `SKIPPED` (`NOT_REQUESTED`).

### Store and backups before and after the API calls
- `check_promotion_api` reports the store's own `store.integrity`, `store.schema` and `store.rows` checks. A damaged or mismatched store therefore fails the diagnostic, even when nothing changed.
- `dataUnchanged` compares the store and every backup before and after the calls:
  - the store by `schemaHash` and `logical-v1` hash;
  - every backup by its own `schemaHash` and `logical-v1` hash, read through the same folder, symbolic-link, count and size rules as `check_backup_integrity`.
  - File size and modified time play no part.
- Results:
  - **PASS:** both sides were fully read and nothing differs.
  - **FAIL:** any difference.
  - **UNAVAILABLE (unknown):** a side could not be fully read: store missing, unreadable or too large; backup folder not real; an unreadable or too-large backup; more than 20 backups. Two unread sides are never treated as equal.
  - A missing backups folder on both sides is compared as that state (no files).
  - Only `ENOENT` counts as missing. Any other lookup or listing error (for example `EACCES`) is `UNREADABLE`: the before/after comparison then reports unknown, and `check_backup_integrity` reports `UNAVAILABLE`. An access failure is never treated as a normal absence.
- Backup integrity (`check_backup_integrity`) and backup-versus-store relation (`SAME` / `SOURCE_AHEAD` / `CHANGED`) remain separate facts. Neither means the other.
- Cost: every backup is read twice, before and after the calls, within the existing count (20) and size (512 MB each) limits. Row sets are dropped as soon as the hash is taken. These SQLite reads are synchronous; the run timeout cannot interrupt them.
