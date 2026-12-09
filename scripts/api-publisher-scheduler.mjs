// Invoke on the existing Render scheduler. Plans must come from a private, approved queue in WORK_DIR.
export function apiPublisherScheduler({ listApprovedPlans, tick, report = () => {}, enabled = () => false }) {
  let running = false;
  return async function check() {
    if (!enabled() || running) return { skipped: true };
    running = true;
    try {
      for (const plan of await listApprovedPlans()) {
        try { await report(plan.folderName, await tick(plan, { allowPrepare: true, allowPublish: true })); }
        catch { await report(plan.folderName, { state: 'CHECK_FAILED' }); }
      }
      return { skipped: false };
    } finally { running = false; }
  };
}
