// Weekly performance PDF scheduler: Sunday 18:00 KST, the Monday-Sunday week of Meta, NAVER and Instagram as one
// provisional PDF in the official Dropbox folder. Off unless WORK_DIR/weekly-performance-report/config.json says
// {"enabled": true}. Its state, lock and files are separate from the weekly work report XLSX, so one never blocks
// or changes the other.
//
// Safety (same rules as the XLSX scheduler): never overwrites (upload mode add + strict_conflict; an existing
// same-period file stops the run), state per week on disk (no second run after a restart), failed uploads retry
// every 10 minutes with the same bytes until Monday 12:00 KST, every upload is re-downloaded and compared by SHA256.
// Incomplete source data is collected again every 30 minutes; from Monday 11:30 KST the report is made with the
// missing parts marked. Nothing is sent to anyone.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename, rmdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { dueWeek } from "./weekly-work-scheduler.mjs";
import { collectPerformance } from "./weekly-performance-report.mjs";
import { renderPerformancePdf, validatePdf } from "./weekly-performance-pdf.mjs";
import { getDropboxAccessToken, dropboxFileExists, dropboxUploadFile, asciiSafeJson } from "./dropbox-report-uploader.mjs";

const RETRY_MS = 10 * 60 * 1000, DATA_RETRY_MS = 30 * 60 * 1000, ACCEPT_PARTIAL_BEFORE_DEADLINE_MS = 30 * 60 * 1000;
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const mmdd = (key) => key.slice(5, 7) + key.slice(8, 10);
export const performanceFileName = (range, prefix) => `${prefix}_${mmdd(range.since)}-${mmdd(range.until)}.pdf`;
const addDays = (key, n) => new Date(Date.parse(key + "T00:00:00Z") + n * 86400e3).toISOString().slice(0, 10);

async function downloadDropbox(path, token, fetchImpl) {
  const r = await fetchImpl("https://content.dropboxapi.com/2/files/download", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Dropbox-API-Arg": asciiSafeJson({ path }) } });
  if (!r.ok) throw new Error(`dropbox_download_${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

export function createWeeklyPerformanceScheduler({ workDir, env = process.env, fetchers, fetchImpl = fetch, now = () => new Date(),
  getToken = () => getDropboxAccessToken({ env, fetchImpl }), collect = collectPerformance, log = console } = {}) {
  const dir = join(workDir, "weekly-performance-report");
  const readJson = (p) => readFile(p, "utf8").then(JSON.parse).catch(e => (e.code === "ENOENT" ? null : Promise.reject(e)));
  const writeJson = async (p, v) => { await writeFile(`${p}.tmp`, JSON.stringify(v, null, 1), { mode: 0o600 }); await rename(`${p}.tmp`, p); };

  async function withLock(fn) {
    const lock = join(dir, ".lock");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try { await mkdir(lock); } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const age = await stat(lock).then(s => Date.now() - s.mtimeMs, () => 0);
      if (age < 30 * 60 * 1000) return { skipped: "locked" };
      await rmdir(lock).catch(() => {}); await mkdir(lock);
    }
    try { return await fn(); } finally { await rmdir(lock).catch(() => {}); }
  }

  async function runWeek(range, config) {
    const runDir = join(dir, "runs", range.since);
    await mkdir(runDir, { recursive: true, mode: 0o700 });
    const statePath = join(runDir, "state.json");
    const fileName = performanceFileName(range, config.filePrefix), target = `${config.dropboxDir}/${fileName}`;
    const state = (await readJson(statePath)) ?? { since: range.since, until: range.until, fileName, state: "PENDING", attempts: [] };
    if (["UPLOADED", "SKIPPED_EXISTS", "FAILED_FINAL"].includes(state.state)) return state;
    const at = now();
    if (state.nextAttemptAt && at < new Date(state.nextAttemptAt)) return state;
    const save = async (patch) => { await writeJson(statePath, Object.assign(state, patch)); return state; };
    const deadline = Date.parse(addDays(range.until, 1) + "T12:00:00+09:00");
    let retryMs = RETRY_MS;
    try {
      const token = await getToken();
      // 1. Same-period file already in the official folder: stop, unless it is exactly our own earlier upload.
      if ((await dropboxFileExists(target, { accessToken: token, fetchImpl })).exists) {
        const same = state.sha256 && sha256(await downloadDropbox(target, token, fetchImpl)) === state.sha256;
        return save(same ? { state: "UPLOADED", verifiedAt: at.toISOString() } : { state: "SKIPPED_EXISTS", checkedAt: at.toISOString() });
      }
      // 2. Generate once per week; retries reuse the same bytes.
      let buffer = state.sha256 ? await readFile(join(runDir, fileName)).catch(() => null) : null;
      if (!buffer || sha256(buffer) !== state.sha256) {
        const data = await collect({ range, fetchers, now: at });
        const sources = Object.fromEntries(["meta", "naver", "instagram"].map(k => [k, { status: data[k].status, reasons: data[k].reasons }]));
        if (!data.complete && at.getTime() < deadline - ACCEPT_PARTIAL_BEFORE_DEADLINE_MS) {
          retryMs = DATA_RETRY_MS;
          throw new Error(`data_incomplete ${Object.entries(sources).filter(([, s]) => s.status !== "OK").map(([k, s]) => `${k}:${s.reasons.join("/")}`).join("; ")}`);
        }
        const { buffer: pdf, cuts } = await renderPerformancePdf(data);
        const check = validatePdf(pdf);
        if (!check.ok) throw new Error(`pdf_validation_failed ${check.problems.join(",")}`);
        buffer = pdf;
        await writeFile(join(runDir, fileName), buffer, { mode: 0o600 });
        await save({ state: "GENERATED", sha256: check.sha256, pages: check.pages, cuts, queriedAt: data.queriedAt, sources, complete: data.complete, generatedAt: at.toISOString() });
      }
      // 3. Upload without overwrite, then read it back and compare bytes.
      try { await dropboxUploadFile(target, buffer, { accessToken: token, fetchImpl }); } catch (e) {
        if (!/conflict|409/i.test(String(e?.message))) throw e;
        const back = sha256(await downloadDropbox(target, token, fetchImpl));
        return save(back === state.sha256 ? { state: "UPLOADED", verifiedAt: now().toISOString() } : { state: "SKIPPED_EXISTS", checkedAt: now().toISOString() });
      }
      const back = await downloadDropbox(target, token, fetchImpl);
      if (sha256(back) !== state.sha256 || !validatePdf(back).ok) throw new Error("uploaded_file_check_failed");
      log.log(`[WEEKLY_PERFORMANCE_PDF] ${fileName} uploaded and verified${state.complete ? "" : " (missing data marked)"}`);
      return save({ state: "UPLOADED", uploadedAt: now().toISOString(), verifiedAt: now().toISOString() });
    } catch (e) {
      const message = String(e?.message ?? e).slice(0, 300);
      state.attempts.push({ at: at.toISOString(), error: message });
      const final = at.getTime() + RETRY_MS >= deadline;
      log.error(`[WEEKLY_PERFORMANCE_PDF] ${range.since} ${final ? "failed, no more retries" : "attempt failed, will retry"}: ${message}`);
      return save({ state: final ? "FAILED_FINAL" : state.state, nextAttemptAt: new Date(at.getTime() + retryMs).toISOString() });
    }
  }

  return async function tick() {
    const config = await readJson(join(dir, "config.json")).catch(() => null);
    if (!config?.enabled) return { skipped: "disabled" };
    if (!config.dropboxDir || !config.filePrefix) return { skipped: "config_incomplete" };
    const range = dueWeek(now());
    if (!range) return { skipped: "not_due" };
    if (config.startWeek && range.since < config.startWeek) return { skipped: "before_start_week" };
    return withLock(() => runWeek(range, config));
  };
}
