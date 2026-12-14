// Invoke on the existing Render scheduler. Plans must come from a private, approved queue in WORK_DIR.
export function apiPublisherScheduler({ listApprovedPlans, tick, report = () => {}, watch = async () => {}, enabled = () => false, overrunMs = 5 * 60_000, log = console }) {
  let running = false, startedAt = 0, overrunLogged = false;
  return async function check() {
    if (!enabled()) return { skipped: true };
    // A second check never starts while one is running (the flag is set before any await); the watchdog still
    // runs, so a post held by a hung check is reported after its slot.
    if (running) {
      if (!overrunLogged && Date.now() - startedAt > overrunMs) { overrunLogged = true; log.error(`[NEW_ARRIVALS_API] check still running after ${Math.round((Date.now() - startedAt) / 1000)}s`); }
      await watch().catch(() => {});
      return { skipped: true };
    }
    running = true; startedAt = Date.now(); overrunLogged = false;
    try {
      await watch().catch(() => {});
      for (const plan of await listApprovedPlans()) {
        try { await report(plan.folderName, await tick(plan, { allowPrepare: true, allowPublish: true })); }
        catch (error) { await report(plan.folderName, { state: 'CHECK_FAILED', reason: String(error?.message ?? 'error').replace(/[^\w:./ -]/g, '').slice(0, 120) }); }
      }
      return { skipped: false };
    } finally { running = false; }
  };
}
