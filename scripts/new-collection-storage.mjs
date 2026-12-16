import { lstat, readdir, readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { productSetId } from "./new-collection-sync.mjs";

export const minimumFreeBytes = 128 * 1024 * 1024;
export async function availableStorageBytes(path) {
  const { bavail, bsize } = await statfs(path);
  return bavail * bsize;
}

// Lists candidates only. A completed preview/no-op has no write or recovery backup.
export async function previewSnapshotRetention(root, now = new Date()) {
  const runs = join(root, "runs");
  for (const lock of [".scheduler.lock", ".daily.lock", join("backups", productSetId + ".lock")]) {
    const present = await lstat(join(root, lock)).then(() => true, error => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    if (present) return { blocked: true, candidates: [], eligibleBytes: 0 };
  }
  const latest = await readFile(join(root, "status.json"), "utf8").then(JSON.parse).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if ((latest?.status === "RUNNING" || latest?.recovery === "WRITE_UNKNOWN")) return { blocked: true, candidates: [], eligibleBytes: 0 };
  const candidates = [];
  let eligibleBytes = 0;
  const entries = await readdir(runs, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of entries) {
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(entry.name);
    if (!entry.isDirectory() || !match) continue;
    const [, hour, minute, second, millis] = match;
    const date = Date.parse(`${hour}:${minute}:${second}.${millis}Z`);
    if (!(date < now.getTime() - 30 * 86400000)) continue;
    const dir = join(runs, entry.name);
    const report = await readFile(join(dir, "result.txt"), "utf8").then(JSON.parse).catch(() => null);
    if (!report || report.backup || report.lock ||
        !(report.status === "NO_CHANGES" || (report.status === "READY" && report.previewOk === true))) continue;
    const snapshot = join(dir, "snapshot");
    if (!(await lstat(snapshot).catch(() => null))?.isDirectory()) continue;
    const contents = await readdir(snapshot, { withFileTypes: true });
    if (!contents.length || contents.some(file => !file.isFile() ||
        !/^(ecount|cafe24|garage|discount|policy|source-proof)\.json$/.test(file.name))) continue;
    const bytes = (await Promise.all(contents.map(file => lstat(join(snapshot, file.name)))))
      .reduce((total, file) => total + file.size, 0);
    candidates.push({ run: entry.name, bytes });
    eligibleBytes += bytes;
  }
  return { blocked: false, candidates, eligibleBytes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv[2]) throw new Error("Usage: node scripts/new-collection-storage.mjs ROOT_DIR");
  console.log(JSON.stringify(await previewSnapshotRetention(process.argv[2]), null, 2));
}
