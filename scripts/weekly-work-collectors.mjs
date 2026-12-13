// WEEKLY REPORT DIRECTOR collectors: read-only. gatherSnapshot() reads every source once (each source reports
// ok / partial / failed / skipped on its own); collectWeek() turns the snapshot into report candidates.
// No relative imports: every credential and reader is injected, so the same file runs on Render, in tests
// and in a Render Shell check without being deployed.
import { createHash, createSign } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

const DAY = 86400e3;
export const kstDate = (t) => new Date(new Date(t).getTime() + 9 * 3600e3).toISOString().slice(0, 10);
const addDays = (key, n) => new Date(Date.parse(key + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
// Monday..Sunday (Asia/Seoul) containing `dateKey`, plus the following week for plans.
export function weekRange(dateKey) {
  const dow = new Date(dateKey + "T00:00:00Z").getUTCDay(); // 0 Sun .. 6 Sat
  const since = addDays(dateKey, -((dow + 6) % 7));
  return { since, until: addDays(since, 6), next: { since: addDays(since, 7), until: addDays(since, 13) } };
}
const inRange = (key, r) => Boolean(key) && key >= r.since && key <= r.until;
const norm = (s) => String(s ?? "").normalize("NFC").toLowerCase().replace(/\[[^\]]*\]/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const tokens = (s) => new Set(norm(s).split(" ").filter(t => t.length > 1));

const CATEGORY_RULES = [
  [/new\s*arrival|신상품 캐러셀|피커|picker/i, "NEW ARRIVALS"], [/garage|개러지/i, "GARAGE SALE"], [/popup|팝업/i, "POPUP"],
  [/session|세션/i, "SESSION"], [/seeding|시딩/i, "SEEDING"], [/메타|meta|facebook|페이스북/i, "Meta 광고"], [/네이버|naver/i, "네이버 광고"],
  [/instagram|인스타|릴스|피드|상품 태그/i, "Instagram"], [/쿠폰|coupon|crm|회원|promotion|프로모션/i, "CRM"], [/회의|미팅|meeting/i, "회의"],
  [/주간\s*(업무)?\s*보고|weekly report/i, "주간 보고"], [/콘텐츠|촬영|영상|content/i, "콘텐츠"],
  [/marketing os|intelligence|대시보드|자동화|mcp|render|배포|github/i, "Marketing OS"]
];
export const categoryOf = (text, fallback = "기타") => CATEGORY_RULES.find(([re]) => re.test(text))?.[1] ?? fallback;

// ---------------------------------------------------------------- gather (read-only)
const settle = async (name, fn) => {
  try { const r = await fn(); return { status: r?.partial ? "partial" : "ok", ...r }; }
  catch (e) { return { status: "failed", error: String(e?.message ?? e).slice(0, 200) }; }
};

async function googleToken(sa, fetchImpl) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/calendar.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 600 })}`;
  const jwt = `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(sa.private_key, "base64url")}`;
  const r = await fetchImpl("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }) });
  const j = await r.json();
  if (!j.access_token) throw new Error(`google_token_${r.status}`);
  return j.access_token;
}

// Only allow-listed calendar IDs are read (no calendarList scan, no personal calendars).
export async function gatherCalendar({ serviceAccount, calendarIds, from, to, fetchImpl = fetch }) {
  if (!serviceAccount) return { status: "skipped", reason: "service_account_missing", calendars: [] };
  if (!calendarIds?.length) return { status: "skipped", reason: "no_calendar_allowlisted", calendars: [] };
  const token = await googleToken(serviceAccount, fetchImpl);
  const calendars = [];
  for (const id of calendarIds) {
    const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/events?singleEvents=true&orderBy=startTime&maxResults=500` +
      `&timeMin=${encodeURIComponent(from + "T00:00:00+09:00")}&timeMax=${encodeURIComponent(addDays(to, 1) + "T00:00:00+09:00")}`;
    const r = await fetchImpl(url, { headers: { authorization: `Bearer ${token}` } });
    const j = await r.json().catch(() => ({}));
    calendars.push(r.ok ? { id, summary: j.summary ?? null, events: (j.items || []).filter(e => e.status !== "cancelled").map(e => ({
      id: e.id, start: e.start?.dateTime || e.start?.date, end: e.end?.dateTime || e.end?.date, allDay: Boolean(e.start?.date), summary: (e.summary || "").slice(0, 200) })),
      truncated: Boolean(j.nextPageToken) } : { id, error: `http_${r.status}:${j.error?.errors?.[0]?.reason ?? ""}`, events: [] });
  }
  const failed = calendars.filter(c => c.error).length;
  if (failed === calendars.length) throw new Error(calendars[0].error);
  return { calendars, partial: failed > 0 || calendars.some(c => c.truncated) };
}

// Dropbox JSON documents of the existing directors (read-only list_folder + download).
export function dropboxReader({ token, fetchImpl = fetch }) {
  const api = async (path, body) => {
    const r = await fetchImpl(`https://api.dropboxapi.com/2/${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`dropbox_${path}_${r.status}`);
    return r.json();
  };
  const ascii = (v) => JSON.stringify(v).replace(/[\u007f-￿]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  return {
    async folders(path) { const j = await api("files/list_folder", { path, limit: 200 }); return j.entries.filter(e => e[".tag"] === "folder").map(e => e.name); },
    async files(path) { const j = await api("files/list_folder", { path, limit: 500 }); return j.entries.filter(e => e[".tag"] === "file").map(e => ({ name: e.name, modified: e.server_modified, size: e.size })); },
    async json(path) {
      const r = await fetchImpl("https://content.dropboxapi.com/2/files/download", { method: "POST", headers: { authorization: `Bearer ${token}`, "Dropbox-API-Arg": ascii({ path }) } });
      if (r.status === 409) return null;
      if (!r.ok) throw new Error(`dropbox_download_${r.status}`);
      const text = await r.text();
      return text.trim() ? JSON.parse(text) : null;
    }
  };
}

export const REPORT_DIRS = {
  naver: "/SAMPLAS WORK/병구 작업/네이버 광고 리포트",
  meta: "/SAMPLAS WORK/병구 작업/메타 광고/리포트",
  instagram: "/SAMPLAS WORK/병구 작업/인스타그램 리포트"
};
export const PATHS = {
  popup: "/SAMPLAS WORK/병구 작업/팝업 관련 자동화/PROJECTS",
  session: "/SAMPLAS WORK/SAMPLAS SESSION/_DIRECTOR",
  seeding: "/SAMPLAS WORK/병구 작업/시딩 관련 자동화/SEEDING_DIRECTOR_LITE/seeding.json"
};

async function gatherDirectors(dbx) {
  const popup = await settle("popup", async () => {
    const out = [];
    for (const name of await dbx.folders(PATHS.popup)) out.push({ name, doc: await dbx.json(`${PATHS.popup}/${name}/popup.json`) });
    return { projects: out.filter(p => p.doc) };
  });
  const session = await settle("session", async () => {
    const out = [];
    for (const id of (await dbx.folders(PATHS.session)).filter(n => /^session-\d{3,4}$/.test(n))) out.push({ id, doc: await dbx.json(`${PATHS.session}/${id}/session.json`) });
    return { sessions: out.filter(s => s.doc) };
  });
  const seeding = await settle("seeding", async () => ({ doc: await dbx.json(PATHS.seeding) }));
  return { popup, session, seeding };
}

// Marketing OS ledgers on the Render disk (NEW ARRIVALS queue/approvals/superseded, product tag records).
export async function gatherLedgers(workDir) {
  const A = join(workDir, "new-arrivals-api");
  const list = (d) => readdir(d).catch(e => (e.code === "ENOENT" ? [] : Promise.reject(e)));
  const mtime = (p) => stat(p).then(s => s.mtime.toISOString(), () => null);
  const json = (p) => readFile(p, "utf8").then(JSON.parse).catch(() => null);
  const newArrivals = await settle("newArrivals", async () => {
    const queue = await list(join(A, "queue"));
    const history = [];
    for (const f of queue.filter(n => n.endsWith(".history.jsonl"))) {
      const folder = f.slice(0, -".history.jsonl".length);
      for (const line of (await readFile(join(A, "queue", f), "utf8")).split("\n").filter(Boolean)) {
        try { const h = JSON.parse(line); history.push({ folder, at: h.at, state: h.state, step: h.step ?? null, reason: h.reason ?? h.cause?.reason ?? null }); } catch {}
      }
    }
    const requests = [];
    for (const f of queue.filter(n => n.endsWith(".request.json"))) {
      const r = await json(join(A, "queue", f)), s = await json(join(A, "queue", f.replace(".request.json", ".status.json")));
      requests.push({ folder: f.slice(0, -".request.json".length), slotIso: r?.slotIso ?? null, requestedAt: await mtime(join(A, "queue", f)), state: s?.state ?? "QUEUED", mediaId: Boolean(s?.mediaId) });
    }
    const superseded = [];
    for (const d of await list(join(A, "superseded"))) superseded.push({ name: d, folder: d.replace(/-\d{4}-\d{2}-\d{2}T.*$/, ""), at: await mtime(join(A, "superseded", d)) });
    return { history, requests, superseded };
  });
  const tags = await settle("productTags", async () => {
    const dir = join(workDir, "instagram-product-tags", "posts"), records = [];
    for (const f of (await list(dir)).filter(n => n.endsWith(".json"))) {
      const r = await json(join(dir, f));
      if (r) records.push({ folder: f.slice(0, -5), modified: await mtime(join(dir, f)), publish: r.publish?.state ?? null, tags: r.tags?.state ?? null,
        planned: r.tags?.counts?.planned ?? null, verified: r.tags?.counts?.verified ?? null });
    }
    return { records };
  });
  return { newArrivals, tags };
}

// Weekly ad/IG report files the existing schedulers saved to Dropbox (automation runs, not user work).
async function gatherReports(dbx, dirs) {
  return settle("reports", async () => {
    const files = [];
    for (const [platform, dir] of Object.entries(dirs).filter(([, d]) => d)) {
      for (const f of await dbx.files(dir)) files.push({ platform, name: f.name, modified: f.modified, failure: /FAILED|실패/i.test(f.name) });
    }
    return { files };
  });
}

export async function gatherGithub({ repo, since, until, fetchImpl = fetch }) {
  return settle("github", async () => {
    const r = await fetchImpl(`https://api.github.com/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=100`, { headers: { "user-agent": "samplas-weekly-report", accept: "application/vnd.github+json" } });
    if (!r.ok) throw new Error(`github_pulls_${r.status}`);
    const pulls = (await r.json()).map(p => ({ number: p.number, title: p.title, state: p.state, draft: p.draft, createdAt: p.created_at, mergedAt: p.merged_at, closedAt: p.closed_at, updatedAt: p.updated_at, url: p.html_url }));
    const oldest = pulls.at(-1)?.updatedAt;
    return { pulls, partial: pulls.length === 100 && oldest && kstDate(oldest) >= since };
  });
}

export async function gatherSnapshot({ range, workDir, dropboxToken, serviceAccount, calendarIds, reportDirs = REPORT_DIRS, repo, workLog, fetchImpl = fetch }) {
  const from = range.since, to = range.next.until;
  const dbx = dropboxToken ? dropboxReader({ token: dropboxToken, fetchImpl }) : null;
  const skipped = (reason) => ({ status: "skipped", reason });
  const [calendar, directors, ledgers, reports, github, log] = await Promise.all([
    settle("calendar", () => gatherCalendar({ serviceAccount, calendarIds, from, to, fetchImpl })),
    dbx ? gatherDirectors(dbx) : { popup: skipped("dropbox_missing"), session: skipped("dropbox_missing"), seeding: skipped("dropbox_missing") },
    workDir ? gatherLedgers(workDir) : { newArrivals: skipped("work_dir_missing"), tags: skipped("work_dir_missing") },
    dbx ? gatherReports(dbx, reportDirs) : skipped("dropbox_missing"),
    repo ? gatherGithub({ repo, since: range.since, until: range.until, fetchImpl }) : skipped("repo_missing"),
    workLog ? settle("workLog", async () => ({ entries: await workLog.list({ since: range.since, until: range.next.until }) })) : skipped("work_log_missing")
  ]);
  return { range, gatheredAt: new Date().toISOString(), calendar, ...directors, ...ledgers, reports, github, workLog: log };
}

// ---------------------------------------------------------------- collect (pure)
// Candidate: {key, source, actor: user|automation, date, category, title, detail, status, evidence[], plan?, issue?}
const statusFromTitle = (t, past) => /\[완료\]|\(완료\)/.test(t) ? "DONE" : /\[진행\s*중\]|\(진행\s*중\)/.test(t) ? "IN_PROGRESS"
  : /\[보류\]|\[막힘\]/.test(t) ? "BLOCKED" : past ? "NEEDS_CHECK" : "PLANNED";
const cleanTitle = (t) => String(t).replace(/^\s*(\[[^\]]*\]\s*)+/, "").trim();

function fromCalendar(src, range, today) {
  const out = [];
  for (const cal of src.calendars || []) for (const e of cal.events) {
    const start = e.allDay ? e.start : kstDate(e.start), end = e.allDay ? addDays(e.end, -1) : kstDate(e.end ?? e.start);
    const base = { source: "calendar", actor: "user", category: categoryOf(e.summary, "기타"), title: cleanTitle(e.summary),
      evidence: [{ kind: "calendar_event", ref: `${cal.id.slice(0, 12)}…/${e.id}` }], date: start, dateTo: end > start ? end : null };
    if (start <= range.until && end >= range.since) out.push({ ...base, key: `cal:${e.id}`, status: statusFromTitle(e.summary, start <= today) });
    else if (start >= range.next.since && start <= range.next.until) out.push({ ...base, key: `cal:${e.id}`, plan: true, status: "PLANNED" });
  }
  return out;
}

function fromPopup(src, range) {
  const out = [];
  for (const { name, doc } of src.projects || []) {
    for (const t of doc.tasks || []) {
      const done = t.doneAt ? kstDate(t.doneAt) : null;
      if (done && inRange(done, range)) out.push({ key: `popup:${doc.id}:${t.id}`, source: "popup", actor: "user", date: done, category: "POPUP",
        title: `${name}: ${t.title}`, status: "DONE", evidence: [{ kind: "dropbox_file", ref: `popup/${name}#task:${t.id}` }] });
      else if (!t.done && inRange(t.date, range)) out.push({ key: `popup:${doc.id}:${t.id}`, source: "popup", actor: "user", date: t.date, category: "POPUP",
        title: `${name}: ${t.title}`, status: "NEEDS_CHECK", evidence: [{ kind: "dropbox_file", ref: `popup/${name}#task:${t.id}` }] });
      else if (!t.done && inRange(t.date, range.next)) out.push({ key: `popup:${doc.id}:${t.id}`, source: "popup", actor: "user", date: t.date, category: "POPUP",
        title: `${name}: ${t.title}`, plan: true, status: "PLANNED", evidence: [{ kind: "dropbox_file", ref: `popup/${name}#task:${t.id}` }] });
    }
    const edits = (doc.changeLog || []).filter(c => inRange(kstDate(c.at), range));
    if (edits.length) out.push({ key: `popup:${doc.id}:edits:${range.since}`, source: "popup", actor: "user", date: kstDate(edits.at(-1).at), category: "POPUP",
      title: `${name} 운영 기록 수정 ${edits.length}건`, status: "IN_PROGRESS", evidence: [{ kind: "dropbox_file", ref: `popup/${name}#v${doc.version}` }] });
  }
  return out;
}

function fromSession(src, range) {
  const out = [];
  for (const { id, doc } of src.sessions || []) {
    const edits = (doc.changes || []).filter(c => inRange(kstDate(c.at), range));
    if (!edits.length) continue;
    const titles = [...new Set(edits.map(c => c.after?.title).filter(Boolean))].slice(0, 2);
    out.push({ key: `session:${id}:${range.since}`, source: "session", actor: "user", date: kstDate(edits.at(-1).at), category: "SESSION",
      title: `${doc.title || id} 운영 문서 수정 ${edits.length}건`, detail: titles.join(" · ") || null, status: doc.status === "DONE" ? "DONE" : "IN_PROGRESS",
      evidence: [{ kind: "dropbox_file", ref: `session/${id}#v${doc.version}` }] });
  }
  return out;
}

function fromSeeding(src, range) {
  const doc = src.doc; if (!doc) return [];
  const out = [];
  for (const p of doc.projects || []) {
    const rs = (doc.seedings || []).filter(r => r.projectId === p.id);
    const shipped = rs.filter(r => inRange(r.shippedAt && kstDate(r.shippedAt), range)).length;
    const responses = rs.filter(r => inRange(r.responseAt && kstDate(r.responseAt), range)).length;
    if (shipped) out.push({ key: `seeding:${p.id}:shipped:${range.since}`, source: "seeding", actor: "user", date: range.until, category: "SEEDING",
      title: `${p.name} 시딩 제품 발송 ${shipped}건`, status: "DONE", evidence: [{ kind: "dropbox_file", ref: `seeding/${p.id}` }] });
    if (responses) out.push({ key: `seeding:${p.id}:responses:${range.since}`, source: "seeding", actor: "automation", date: range.until, category: "SEEDING",
      title: `${p.name} 크리에이터 응답 ${responses}건 수집`, status: "DONE", evidence: [{ kind: "dropbox_file", ref: `seeding/${p.id}` }] });
    if (inRange(p.updatedAt && kstDate(p.updatedAt), range) && !shipped) out.push({ key: `seeding:${p.id}:edit:${range.since}`, source: "seeding", actor: "user",
      date: kstDate(p.updatedAt), category: "SEEDING", title: `${p.name} 시딩 프로젝트 정보 수정`, status: "IN_PROGRESS", evidence: [{ kind: "dropbox_file", ref: `seeding/${p.id}` }] });
  }
  return out;
}

const episodeDay = (folder) => { const m = folder.match(/(\d{4})(\d{2})(\d{2})$/); return m ? `${m[2]}/${m[3]}` : folder; };
const FAILED = new Set(["SLOT_MISSED", "PUBLISH_OUTCOME_UNKNOWN", "CHECK_FAILED", "PLAN_CHANGED", "EXISTING_POST_RECORD", "SOURCE_OR_APPROVAL_CHANGED"]);
function fromNewArrivals(src, tagsSrc, range) {
  const out = [];
  for (const r of src.requests || []) {
    const day = r.requestedAt && kstDate(r.requestedAt);
    // The approval is the user's act; the publish that follows is automation.
    if (inRange(day, range)) out.push({ key: `na:approve:${r.folder}`, source: "newArrivals", actor: "user", date: day, category: "NEW ARRIVALS",
      title: `NEW ARRIVALS ${episodeDay(r.folder)} 게시 구성·승인`, status: "DONE", evidence: [{ kind: "publication", ref: `${r.folder}#request` }] });
    const slot = r.slotIso && kstDate(r.slotIso);
    // A failed final state on the request itself (history file may be absent) is reported as an automation failure.
    if (FAILED.has(r.state) && inRange(slot, range) && !(src.history || []).some(h => h.folder === r.folder)) out.push({ key: `na:run:${r.folder}`,
      source: "newArrivals", actor: "automation", date: slot, category: "NEW ARRIVALS", title: `NEW ARRIVALS ${episodeDay(r.folder)} 자동 게시 실패 (${r.state})`,
      status: "BLOCKED", evidence: [{ kind: "publication", ref: `${r.folder}#status` }], issue: `NEW ARRIVALS ${episodeDay(r.folder)} 20:00 자동 게시 실패 (${r.state}) — 원인 확인 및 재게시 일정 조정` });
    if (!r.mediaId && !FAILED.has(r.state) && inRange(slot, range.next)) out.push({ key: `na:slot:${r.folder}`, source: "newArrivals", actor: "automation", date: slot,
      category: "NEW ARRIVALS", title: `NEW ARRIVALS ${episodeDay(r.folder)} 20:00 자동 게시 예정`, plan: true, status: "PLANNED", evidence: [{ kind: "publication", ref: `${r.folder}#queue` }] });
  }
  for (const s of src.superseded || []) if (inRange(s.at && kstDate(s.at), range)) out.push({ key: `na:superseded:${s.name}`, source: "newArrivals", actor: "user",
    date: kstDate(s.at), category: "NEW ARRIVALS", title: `NEW ARRIVALS ${episodeDay(s.folder)} 예약 취소·재승인 처리`, status: "DONE", evidence: [{ kind: "publication", ref: `superseded/${s.name}` }] });
  const last = new Map();
  for (const h of (src.history || []).filter(h => inRange(h.at && kstDate(h.at), range))) last.set(h.folder, h);
  for (const [folder, h] of last) {
    const failed = FAILED.has(h.state);
    out.push({ key: `na:run:${folder}`, source: "newArrivals", actor: "automation", date: kstDate(h.at), category: "NEW ARRIVALS",
      title: `NEW ARRIVALS ${episodeDay(folder)} 자동 게시 ${failed ? "실패" : h.state === "ARCHIVED" || h.state === "REGISTERED" ? "완료" : "진행"} (${h.state})`,
      status: failed ? "BLOCKED" : "DONE", evidence: [{ kind: "publication", ref: `${folder}#history` }],
      issue: failed ? `NEW ARRIVALS ${episodeDay(folder)} 자동 게시 ${h.state}${h.reason ? ` · ${h.reason}` : ""}` : null });
  }
  for (const t of tagsSrc.records || []) if (inRange(t.modified && kstDate(t.modified), range)) out.push({ key: `tags:${t.folder}`, source: "productTags", actor: "automation",
    date: kstDate(t.modified), category: "Instagram", title: `${t.folder} 상품 태그 ${t.verified ?? "?"}/${t.planned ?? "?"} (${t.tags ?? "상태 미확인"})`,
    status: t.tags === "TAG_VERIFIED" ? "DONE" : "IN_PROGRESS", evidence: [{ kind: "publication", ref: `tags/${t.folder}` }],
    issue: t.tags && /FAIL|PARTIAL|BLOCK/i.test(t.tags) ? `${t.folder} 상품 태그 ${t.tags}` : null });
  return out;
}

function fromReports(src, range) {
  return (src.files || []).filter(f => inRange(kstDate(f.modified), range)).map(f => ({ key: `report:${f.platform}:${f.name}`, source: "reports", actor: "automation",
    date: kstDate(f.modified), category: f.platform === "naver" ? "네이버 광고" : f.platform === "meta" ? "Meta 광고" : "Instagram",
    title: `${f.platform.toUpperCase()} 보고서 자동 발행: ${f.name}`, status: f.failure ? "BLOCKED" : "DONE", evidence: [{ kind: "report", ref: f.name }],
    issue: f.failure ? `${f.platform.toUpperCase()} 보고서 발행 실패 안내 파일: ${f.name}` : null }));
}

// PRs are grouped per category: one report line per area of work, every PR kept as evidence.
function fromGithub(src, range) {
  const groups = new Map();
  for (const p of src.pulls || []) {
    const merged = p.mergedAt && kstDate(p.mergedAt), created = kstDate(p.createdAt);
    const kind = inRange(merged, range) ? "merged" : inRange(created, range) && p.state === "open" ? "open" : null;
    if (!kind) continue;
    const category = categoryOf(p.title, "Marketing OS"), key = `${category}|${kind}`;
    const g = groups.get(key) ?? { category, kind, pulls: [] };
    g.pulls.push({ ...p, day: kind === "merged" ? merged : created });
    groups.set(key, g);
  }
  return [...groups.values()].map(({ category, kind, pulls }) => {
    pulls.sort((a, b) => a.number - b.number);
    const nums = pulls.map(p => `#${p.number}`);
    const days = pulls.map(p => p.day).sort();
    return { key: `gh:${category}:${kind}:${range.since}`, source: "github", actor: "user", date: days[0], dateTo: days.at(-1) > days[0] ? days.at(-1) : null,
      category, title: `${category} 시스템 개발 ${kind === "merged" ? "반영" : "진행"} (PR ${pulls.length}건)`,
      detail: `${kind === "merged" ? "병합" : "초안·검토 중"} ${nums.join(", ")}`, status: kind === "merged" ? "DONE" : "IN_PROGRESS",
      evidence: pulls.map(p => ({ kind: "pr", ref: `#${p.number}` })), prTitles: pulls.map(p => p.title) };
  });
}

function fromWorkLog(src, range) {
  const out = [];
  for (const e of src.entries || []) {
    const ev = e.evidence?.length ? e.evidence : [{ kind: "manual", ref: e.entryId }];
    if ((e.occurredTo || e.occurredOn) >= range.since && e.occurredOn <= range.until) out.push({ key: `wl:${e.entryId}`, source: "workLog", actor: "user",
      date: e.occurredOn, category: e.category, title: e.title, detail: e.result || e.actions, status: e.status, durationMinutes: e.durationMinutes ?? null,
      evidence: [...ev, { kind: "manual", ref: e.entryId }].filter((x, i, a) => a.findIndex(y => y.kind === x.kind && y.ref === x.ref) === i), issue: e.issue });
    if (e.nextAction && inRange(e.nextDue, range.next)) out.push({ key: `wl:${e.entryId}:next`, source: "workLog", actor: "user", date: e.nextDue, category: e.category,
      title: e.nextAction, plan: true, status: "PLANNED", evidence: [{ kind: "manual", ref: e.entryId }] });
  }
  return out;
}

const RANK = { DONE: 5, BLOCKED: 4, IN_PROGRESS: 3, NEEDS_CHECK: 2, PLANNED: 1 };
// Similar = same category, another source, dates within 3 days, and 60% shared words between any of the titles.
const similar = (a, b) => {
  if (a.category !== b.category || a.sources.includes(b.source) || Math.abs(Date.parse(a.date) - Date.parse(b.date)) > 3 * DAY) return false;
  const texts = (x) => [x.title, ...(x.prTitles || [])].map(tokens).filter(t => t.size);
  return texts(a).some(x => texts(b).some(y => [...x].filter(t => y.has(t)).length / Math.min(x.size, y.size) >= 0.6));
};
// Same work from several sources: one candidate, every evidence kept, strongest evidenced status.
export function mergeCandidates(items) {
  const merged = [];
  for (const it of items) {
    const hit = merged.find(m => m.actor === it.actor && Boolean(m.plan) === Boolean(it.plan) &&
      (m.evidence.some(e => it.evidence.some(f => f.kind === e.kind && f.ref === e.ref)) || similar(m, it)));
    if (!hit) { merged.push({ ...it, sources: [it.source], mergedKeys: [it.key], prTitles: it.prTitles }); continue; }
    hit.prTitles = [...(hit.prTitles || []), ...(it.prTitles || [])];
    hit.sources = [...new Set([...hit.sources, it.source])]; hit.mergedKeys.push(it.key);
    for (const e of it.evidence) if (!hit.evidence.some(f => f.kind === e.kind && f.ref === e.ref)) hit.evidence.push(e);
    if (RANK[it.status] > RANK[hit.status]) hit.status = it.status;
    hit.detail = [hit.detail, it.detail].filter(Boolean).join(" · ") || null;
    hit.issue = hit.issue || it.issue || null;
    hit.durationMinutes = hit.durationMinutes ?? it.durationMinutes ?? null;
    if (it.source === "workLog" || (hit.source !== "workLog" && it.title.length > hit.title.length)) hit.title = it.title;
  }
  return merged;
}

export function collectWeek(snapshot, { today = snapshot.range.until } = {}) {
  const range = snapshot.range;
  const take = (name, fn) => (["ok", "partial"].includes(snapshot[name]?.status) ? fn() : []);
  const raw = [
    ...take("calendar", () => fromCalendar(snapshot.calendar, range, today)), ...take("popup", () => fromPopup(snapshot.popup, range)),
    ...take("session", () => fromSession(snapshot.session, range)), ...take("seeding", () => fromSeeding(snapshot.seeding, range)),
    ...take("newArrivals", () => fromNewArrivals(snapshot.newArrivals, snapshot.tags?.status === "ok" ? snapshot.tags : {}, range)),
    ...take("reports", () => fromReports(snapshot.reports, range)), ...take("github", () => fromGithub(snapshot.github, range)),
    ...take("workLog", () => fromWorkLog(snapshot.workLog, range))
  ];
  const sources = Object.fromEntries(["calendar", "popup", "session", "seeding", "newArrivals", "tags", "reports", "github", "workLog"].map(n => [n, {
    status: snapshot[n]?.status ?? "skipped", reason: snapshot[n]?.reason ?? snapshot[n]?.error ?? null, items: raw.filter(i => i.source === (n === "tags" ? "productTags" : n)).length }]));
  const merged = mergeCandidates(raw);
  const byDate = (a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, "ko");
  const work = merged.filter(m => m.actor === "user" && !m.plan).sort(byDate);
  const automation = merged.filter(m => m.actor === "automation" && !m.plan).sort(byDate);
  const plans = merged.filter(m => m.plan).sort(byDate);
  // Unfinished work carries over as a plan candidate.
  const carry = work.filter(w => ["IN_PROGRESS", "BLOCKED", "NEEDS_CHECK"].includes(w.status)).map(w => ({ ...w, plan: true, carry: true }));
  const issues = [
    ...merged.filter(m => m.issue).map(m => ({ text: m.issue, from: m.sources.join("+") })),
    ...work.filter(w => w.status === "BLOCKED" && !w.issue).map(w => ({ text: `${w.title}: 진행 막힘`, from: w.sources.join("+") })),
    ...Object.entries(sources).filter(([, s]) => ["failed", "partial"].includes(s.status)).map(([n, s]) => ({ text: `${n} 수집 ${s.status === "failed" ? "실패" : "일부만 수집"}: ${s.reason ?? ""}`.trim(), from: "collector" }))
  ];
  return { range, sources, counts: { raw: raw.length, merged: merged.length, duplicatesRemoved: raw.length - merged.length },
    work, automation, plans: [...plans, ...carry], issues };
}

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
