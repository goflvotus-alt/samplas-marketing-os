# Promotion snapshot scheduler (STEP 6-B)

`scripts/promotion-snapshot-scheduler.mjs` collects each D+n performance snapshot automatically when its reporting point comes. Every collection and save goes through the STEP 6-A collector (`collectPerformanceSnapshot`, `docs/promotion-snapshot-collect.md`), so all its save conditions still apply. The scheduler adds no analysis, no storage engine, no external cron and no new environment variable.

## Off by default
- The server calls `tick()` every 60 seconds, like the weekly report schedulers.
- A tick reads only `WORK_DIR/promotion-analytics/scheduler/config.json`. It does nothing else unless that file exists, is valid and says `"enabled": true`.
- While off:
  - no promotion module is loaded;
  - no folder, lock or state file is created;
  - Cafe24 is never called;
  - nothing is logged.
- An invalid config is logged once (`CONFIG_*` code), not every minute.

## Config
```json
{
  "enabled": false,
  "campaigns": [
    { "campaignId": "garage-receipt-final", "startPoint": "D+7" }
  ]
}
```
The file must have exactly this shape. The whole config is refused for any of these:
- an unknown key at any level (for example a path, an address, a command or a limit);
- `enabled` that is not a boolean;
- an empty or missing `campaigns` list, or more than 20 entries;
- an invalid `campaignId`;
- a `startPoint` not in canonical `D+n` form (`D+07` is refused);
- the same campaign listed twice.

Each campaign is also checked against the store:
- A campaign that is not in the store is skipped (`CAMPAIGN_NOT_FOUND`).
- A `startPoint` that is not one of the campaign's `reportingWindows` is skipped (`START_POINT_NOT_A_REPORTING_POINT`).

Limits are always `DASHBOARD_LIMITS` (20 customers, 300 calls, 90 s); the config cannot change them.

The config above is an example only. Creating the production file and enabling it need a separate approval.

## Schedule
- Points come from the campaign's `reportingWindows` through `reportingPoints(campaignStartAt, …)`. Only windows from `startPoint` on are used. Nothing is hard-coded.
- Points before `startPoint` (D+0 for the first campaign) are never collected, and no past point is made from current data.
- A point is collected only inside `[asOf, asOf + COLLECT_GRACE_MS]` (1 hour).
- One real collection per tick at most; points are taken in order.

First campaign (`garage-receipt-final`, start 2026-12-11 15:25:23 KST):

| Point | asOf (KST) | Last moment to collect |
|---|---|---|
| D+7 | 2026-12-18 15:25:23 | 2026-12-18 16:25:23 |
| D+14 | 2026-12-25 15:25:23 | +1 h |
| D+30 | 2027-01-10 15:25:23 | +1 h |
| D+60 | 2027-02-09 15:25:23 | +1 h |
| D+90 | 2027-03-11 15:25:23 | +1 h |

## Run state
State is kept in `scheduler/runs/<campaignId>/<point>/state.json`.

**Fields:**
- `campaignId`, `point`, `asOf`, `state`, `attempts`;
- `lastAttemptAt`, `nextAttemptAt`, `completedAt`;
- `lastResultCode`, `lastReasons` (fixed codes only);
- `revisions` (`{"coupon-usage-v1": 1, "crm-conversion-v1": 1}` once confirmed).

No member, order or issue ID, no raw response and no credential is ever stored.

**Writing:** every write goes to a unique temporary file (`wx`) and is then renamed over the state file, so a write is atomic.

**A bad file is never reset:** if a state file cannot be read, is not valid JSON, has an unknown field or value, belongs to another campaign or point, or has another `asOf`, that point is skipped and logged once (`STATE_INVALID`, `STATE_UNREADABLE`, `STATE_ASOF_MISMATCH`). The file is left for a person.

| State | Meaning |
|---|---|
| (no file) | The point has not come yet, or is not scheduled |
| `PENDING` | Due; waiting (for example the last try was `BUSY`) |
| `RUNNING` | A real collection is in progress, or was interrupted |
| `RETRY_PENDING` | Failed temporarily; the next try is at `nextAttemptAt` |
| `SUCCEEDED` | The store holds the point's completed pair (both snapshots, revision 1) |
| `MISSED` | The grace passed with nothing saved |
| `FAILED_FINAL` | 3 real attempts failed |
| `NEEDS_REVIEW` | A person must look. Never resumed automatically |

`SUCCEEDED`, `MISSED`, `FAILED_FINAL` and `NEEDS_REVIEW` are final. The scheduler never reopens them.

## Store first
Before any collection the scheduler reads the point's stored state with `snapshotPointStatus`. This is the STEP 6-A completed-state rule, read-only, in one read transaction.
- **Completed pair stored** (`ALREADY_COLLECTED`): `SUCCEEDED` without a Cafe24 read. This also covers a pair saved just before a crash, even after the grace.
- **Anything else stored** (one side only, another revision, another `asOf`): `NEEDS_REVIEW`. Nothing is repaired.
- **Nothing stored and the grace has passed:** `MISSED`.
- **A `SUCCEEDED` record:** compared with the store once per process. If the pair is not there, the point goes to `NEEDS_REVIEW` (`SUCCEEDED_WITHOUT_STORED_PAIR`) and is not collected again.
- **After `SAVED` or `ALREADY_COLLECTED`:** the store is read again, and only a confirmed pair gives `SUCCEEDED`.

## Retries
- At most 3 real attempts per point, the first one included.
- A failed attempt sets `nextAttemptAt` to 10 minutes after the failure.
- No try before the point; past the grace, the point is `MISSED`.
- `BUSY` and `NOT_DUE` are not attempts: no Cafe24 read happened, and the state goes back to what it was.

| Collector result | Scheduler |
|---|---|
| `SAVED`, `ALREADY_COLLECTED` | Store re-read; `SUCCEEDED` if the pair is there, else `NEEDS_REVIEW` |
| `NOT_DUE`, `BUSY` | No attempt counted; the next tick looks again |
| `NOT_SAVED` `NOT_VERIFIED` (partial read, ledger disagreement, budget or time limit, missing figures) | Retry |
| `NOT_SAVED` `COLLECTION_FAILED`, `SAVE_FAILED_ROLLED_BACK` | Retry |
| `REFUSED` `STORE_UNAVAILABLE` | Retry |
| `COLLECTION_LATE` or `POINT_PASSED_GRACE` (code or reason) | `MISSED` |
| `CLOCK_WENT_BACKWARDS` reason | `NEEDS_REVIEW` |
| Any other `REFUSED`: BASELINE not verified, campaign status or settings, existing snapshot, store changed during collection, a snapshot appeared, input error, invalid time | `NEEDS_REVIEW` |
| Program error thrown by the collector | `NEEDS_REVIEW` (`UNEXPECTED_ERROR`) |

A retry that would fall after 3 attempts gives `FAILED_FINAL`. A failed or missing collection is never stored as a snapshot.

## Locks
**In one process:** a tick does not start while the previous one runs. One real collection per tick, so there are never two automatic collections at once.

**Across processes on the same disk:**
- A run holds an exclusive SQLite write lock (`BEGIN IMMEDIATE`, `busy_timeout 0`) on `scheduler/run.lock` from before the first state read until the run ends. Then it rolls back and closes.
- A second scheduler gets `{ skipped: "locked" }` and makes no Cafe24 read.

**Stale locks:** the operating system drops this lock when the owning process ends, even with SIGKILL.
- A crashed run never leaves a stale lock.
- A live owner's lock is never taken, aged out or removed.
- The scheduler never deletes the lock file.

The existing weekly schedulers use a `mkdir` lock that is removed after 30 minutes. That pattern was not reused, because it would remove a live owner's lock on time alone.

**After a crash:** a `RUNNING` state found while holding the lock was left by a process that is gone.
- If the store holds the completed pair: `SUCCEEDED`.
- If the store holds nothing: the interrupted attempt counts, and the point goes to `RETRY_PENDING` 10 minutes after that attempt (`INTERRUPTED`), or to `FAILED_FINAL` after 3 attempts.
- If `RUNNING` has no attempt time: `NEEDS_REVIEW`.

**Last line of defence:** the STEP 6-A in-transaction fingerprint and point re-check still refuse any second pair.

**What this does not cover:**
- The run lock covers automatic runs of every process that uses the same `WORK_DIR` disk.
- The observation gate is per process. A dashboard observation in another process is not excluded; it reads only and never saves.

## Shared gate
`server.mjs` makes one gate (`promotionGateOf`) the first time the dashboard module is loaded, by an authorized dashboard request or by an enabled scheduler run. It passes that gate to `promotionDashboardFromEnv({ gate })` and to the scheduler's `load()`.
- Dashboard observations of the same campaign still join each other.
- An automatic collection never joins anything.
- While a dashboard observation runs, the collection is `BUSY` (not an attempt).
- While a collection runs, the observation answers 429 `OBSERVATION_BUSY`.
- The gate is released only when the collection's Cafe24 reads have ended.

Server start still loads no promotion module and creates no store folder.

## Logs
- Each log line is `[PROMOTION_SNAPSHOT_SCHEDULER] {"campaignId","point","state","attempts","code"}`, or a config or skip code.
- A line is written only when the state or code changes. A disabled or not-yet-due tick writes nothing.
- No error text, response body, credential, member or order ID, and no full state file is ever logged.

## Enabling in production (separate approval)
1. Deploy this branch. With no config file the scheduler stays off.
2. Check on the Render disk that the store holds `garage-receipt-final` and its verified BASELINE.
3. Write `WORK_DIR/promotion-analytics/scheduler/config.json` with `"enabled": true` and the campaign list, before 2026-12-18 15:25:23 KST.
4. After the point, check:
   - the `[PROMOTION_SNAPSHOT_SCHEDULER]` log line;
   - `runs/garage-receipt-final/D+7/state.json`;
   - `GET /api/promotion-analytics/campaigns/garage-receipt-final/history`.
5. To stop: set `"enabled": false` or remove the file. Stored snapshots stay.
