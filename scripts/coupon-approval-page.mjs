// COUPON DIRECTOR STEP 07-B/C: operator approval page for coupon write actions.
// GET  /api/coupon-approvals/<actionId>  shows the fixed terms (kind, coupon name/number, discount, max discount, minimum
//                                        purchase, products/categories, grade, period, per-member and per-order limits,
//                                        SMS/e-mail/login alert, members and count, request hash) and a one-use approve form.
// POST /api/coupon-approvals/<actionId>  records the approval (personal approver, request hash, 10-minute expiry, one use;
//                                        a release also records the operator's admin-history evidence).
// STEP 07-F: every auth attempt is logged with a reason code (checkCouponApprover); the response stays 401.
// STEP 07-C: approvers are personal entries in COUPON_APPROVERS ("name:sha256(password)" separated by spaces or newlines).
// The server keeps only password hashes, so neither the environment nor any automation credential can approve.
// SAMPLAS_OPERATOR_BASIC_AUTH (shared with upload automation) is no longer accepted. Loopback requests are refused, and
// the MCP OAuth bearer is never read here. Unset or malformed COUPON_APPROVERS means nobody can approve: writes stay blocked.
import { createHash, timingSafeEqual } from "node:crypto";
import { ADMIN_RESULT_NO_ISSUE, approvalView, FlowError, recordApproval } from "./coupon-write-flow.mjs";

export const COUPON_APPROVAL_PREFIX = "/api/coupon-approvals/";
const MAX_FORM = 4096;
const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const sha256 = value => createHash("sha256").update(String(value)).digest("hex");
const ENTRY = /^([a-z0-9][a-z0-9._-]{1,31}):([0-9a-f]{64})$/;

// STEP 07-F: auth failure reasons for the server log only. The HTTP answer stays a plain 401 for every reason.
export const APPROVAL_AUTH_REASONS = ["APPROVER_CONFIG_MISSING", "APPROVER_CONFIG_INVALID", "LOOPBACK_DENIED", "NO_CREDENTIALS",
  "AUTOMATION_CREDENTIAL_DENIED", "USERNAME_MISMATCH", "PASSWORD_MISMATCH"];

// What is wrong with one COUPON_APPROVERS token, as categories only (never the hash or a password).
function tokenProblems(token) {
  const problems = [];
  if (/^["']|["']$/.test(token)) problems.push("QUOTED");
  if (/[,;]/.test(token)) problems.push("COMMA_OR_SEMICOLON");
  const sep = token.indexOf(":");
  if (sep < 0) return [...problems, "NO_SEPARATOR"];
  const name = token.slice(0, sep).replace(/^["']/, "");
  const hash = token.slice(sep + 1).replace(/["']$/, "");
  if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(name)) problems.push(/[A-Z]/.test(name) ? "NAME_UPPERCASE" : "NAME_FORMAT");
  if (/^[0-9a-fA-F]{64}$/.test(hash) && /[A-F]/.test(hash)) problems.push("HASH_UPPERCASE");
  else if (!/^[0-9a-f]{64}$/.test(hash)) problems.push(hash.includes(":") ? "EXTRA_SEPARATOR" : `HASH_LENGTH_${Math.min(hash.length, 999)}`);
  return problems;
}

// Parses COUPON_APPROVERS. An entry whose hash equals the password of any automation credential is dropped.
// The returned Map (name -> password hash) also carries .diagnostics (counts and categories only) for the auth log.
export function parseApprovers(config, automationCredentials = []) {
  const automation = automationCredentials.filter(Boolean).map(c => String(c)).filter(c => c.includes(":"));
  const automationPasswordHashes = new Set(automation.map(c => sha256(c.slice(c.indexOf(":") + 1))));
  const approvers = new Map();
  const diagnostics = { present: Boolean(String(config || "").trim()), tokens: 0, invalid: [], invalidNames: new Set(), droppedAutomation: new Set(),
    automationCredentialHashes: new Set(automation.map(sha256)), automationPasswordHashes };
  for (const entry of String(config || "").split(/\s+/).filter(Boolean)) {
    diagnostics.tokens += 1;
    const m = ENTRY.exec(entry);
    if (!m) {
      diagnostics.invalid.push({ token: diagnostics.tokens, problems: tokenProblems(entry) });
      diagnostics.invalidNames.add(entry.split(":")[0].replace(/^["']/, "").toLowerCase());
    }
    else if (automationPasswordHashes.has(m[2])) diagnostics.droppedAutomation.add(m[1]);
    else if (!approvers.has(m[1])) approvers.set(m[1], m[2]);
  }
  return Object.assign(approvers, { diagnostics });
}

const remoteClass = address => LOOPBACK.has(address) ? "loopback"
  : /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|::ffff:(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)|f[cd])/i.test(String(address || "")) ? "private"
  : address ? "public" : "unknown";

// Decides one request. Returns { name } on success or { name: null, reason, detail } (detail: categories, counts and
// booleans only). Never accepts loopback callers (the MCP server reaches this host over loopback), a Bearer token, an
// automation credential, or a name that is not a COUPON_APPROVERS entry.
export function checkCouponApprover(req, approvers) {
  const d = approvers?.diagnostics ?? { present: Boolean(approvers?.size), tokens: approvers?.size ?? 0, invalid: [], invalidNames: new Set(), droppedAutomation: new Set(),
    automationCredentialHashes: new Set(), automationPasswordHashes: new Set() };
  const remote = remoteClass(req?.socket?.remoteAddress);
  const fail = (reason, detail = {}) => ({ name: null, reason, detail: { remote, ...detail } });
  if (!d.present) return fail("APPROVER_CONFIG_MISSING");
  if (!approvers.size) return fail("APPROVER_CONFIG_INVALID", { tokens: d.tokens, invalid: d.invalid, droppedAutomation: d.droppedAutomation.size });
  if (remote === "loopback") return fail("LOOPBACK_DENIED");
  const auth = String(req?.headers?.authorization || "");
  // Only fixed values are logged for the scheme; the header text itself never is.
  if (!auth.startsWith("Basic ")) return fail("NO_CREDENTIALS", { scheme: !auth ? "none" : /^basic(\s|$)/i.test(auth) ? "Basic" : /^bearer(\s|$)/i.test(auth) ? "Bearer" : "other" });
  const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
  const sep = decoded.indexOf(":");
  if (sep <= 0) return fail("NO_CREDENTIALS", { scheme: "Basic", malformed: true });
  const name = decoded.slice(0, sep);
  const password = decoded.slice(sep + 1);
  if (d.automationCredentialHashes.has(sha256(decoded)) || d.automationPasswordHashes.has(sha256(password)) || d.droppedAutomation.has(name)) {
    return fail("AUTOMATION_CREDENTIAL_DENIED");
  }
  const expected = approvers.get(name) ?? "0".repeat(64);
  const ok = timingSafeEqual(Buffer.from(sha256(password)), Buffer.from(expected));
  if (!approvers.has(name)) {
    return fail("USERNAME_MISMATCH", { registeredNames: approvers.size, caseDiffers: [...approvers.keys()].some(n => n === name.toLowerCase()),
      nameHasNonAscii: /[^\x20-\x7e]/.test(name), nameInInvalidToken: d.invalidNames.has(name.toLowerCase()), invalidTokens: d.invalid });
  }
  if (!ok) {
    // Hints about how the registered hash was made; each is a yes/no comparison, never a value.
    const hint = sha256(`${password}\n`) === expected ? "HASH_HAS_TRAILING_NEWLINE"
      : sha256(password.trim()) === expected ? "PASSWORD_HAS_SURROUNDING_SPACES"
      : sha256(Buffer.from(auth.slice(6), "base64").toString("latin1").slice(sep + 1)) === expected ? "PASSWORD_ENCODING_LATIN1"
      : "NONE";
    return fail("PASSWORD_MISMATCH", { approver: name, hint, passwordHasNonAscii: /[^\x20-\x7e]/.test(password) });
  }
  return { name, reason: null, detail: { remote } };
}

export const couponApprover = (req, approvers) => checkCouponApprover(req, approvers).name;

function page(res, status, title, body) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" });
  res.end(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem}th{text-align:left;padding-right:1rem;vertical-align:top}
pre{white-space:pre-wrap;word-break:break-all;background:#f4f4f4;padding:.75rem}button{font-size:1rem;padding:.6rem 1.2rem}.warn{color:#a40000}</style></head>
<body><h1>${escape(title)}</h1>${body}</body></html>`);
}

const KIND_LABEL = { issue: "쿠폰 발급", status: "쿠폰 발급 상태 변경", create: "쿠폰 생성", release: "보류 해제 (복구)" };
const YN = { T: "예", F: "아니오" };
const MODE = { U: "전체", I: "지정 포함", E: "지정 제외" };
const show = value => value === null || value === undefined || value === "" ? "확인 불가 (Cafe24 응답에 없음)" : String(value);
function couponRows(c) {
  if (!c) return [["쿠폰", "확인 불가"]];
  const b = c.benefit;
  const benefit = b.type === "A" ? `정액 ${show(b.amount)}원` : b.type === "B" ? `정률 ${show(b.percent)}%` : `유형 ${show(b.type)}`;
  const p = c.period;
  const period = p.type === "F" ? `${show(p.begin)} ~ ${show(p.end)}` : p.type === "R" ? `발급일부터 ${show(p.daysFromIssue)}일` : `유형 ${show(p.type)}`;
  const list = (rule, label) => `${MODE[rule.mode] ?? show(rule.mode)}${Array.isArray(rule.ids) && rule.ids.length ? ` (${label}: ${rule.ids.map(i => i?.product_no ?? i?.category_no ?? i).join(", ")})` : ""}`;
  return [
    ["쿠폰 이름", show(c.name)], ["쿠폰 번호", c.couponNo ? String(c.couponNo) : "생성 후 부여"], ["할인", benefit],
    ["최대 할인금액", b.type === "B" ? show(b.maxDiscount) : "해당 없음"], ["절사 단위", b.type === "B" ? show(b.roundUnit) : "해당 없음"],
    ["최소 구매금액", c.minPurchase.priceType === "U" ? "제한 없음" : `${show(c.minPurchase.minPrice)}원 (기준 ${show(c.minPurchase.priceType)})`],
    ["적용 범위", c.scope === "O" ? "주문서 쿠폰" : c.scope === "P" ? "상품 쿠폰" : show(c.scope)],
    ["적용 상품", list(c.products, "상품번호")], ["적용 카테고리", list(c.categories, "카테고리번호")],
    ["회원등급 제한", c.memberGrade.no ? `${c.memberGrade.no}${c.memberGrade.name ? ` (${c.memberGrade.name})` : ""}` : "없음"],
    ["사용 가능 기간", period],
    ["회원별 발급 제한", `발급수 제한 ${YN[c.perMember.issueLimit] ?? show(c.perMember.issueLimit)}, 동일회원 재발급 ${YN[c.perMember.sameUserReissue] ?? show(c.perMember.sameUserReissue)}, 최대 ${show(c.perMember.maxIssueCount)}건`],
    ["주문당 사용 제한", show(c.perOrder)],
    ["SMS 발송", YN[c.notifications.sms] ?? show(c.notifications.sms)], ["이메일 발송", YN[c.notifications.email] ?? show(c.notifications.email)],
    ["로그인 알림", YN[c.notifications.loginAlert] ?? show(c.notifications.loginAlert)]
  ];
}
function termsTable(view) {
  const t = view.terms;
  const rows = [["작업 종류", KIND_LABEL[view.kind] ?? view.kind], ["캠페인", view.campaignId], ["요청자 (MCP)", view.requester]];
  if (t.coupon !== undefined) rows.push(...couponRows(t.coupon));
  if (t.memberIds) rows.push(["발급 대상 회원", t.memberIds.join(", ")], ["발급 수량", `${t.issueCount}건 (이번 발급 요청은 SMS 발송 안 함)`]);
  if (t.change) rows.push(["변경", `${t.change.before} → ${t.change.after}`]);
  if (t.replaces) rows.push(["기존 쿠폰 대비 변경", `<pre>${escape(JSON.stringify(t.replaces, null, 2))}</pre>`]);
  if (t.keys) rows.push(["해제할 보류", t.keys.join(", ")], ["대상", `<pre>${escape(JSON.stringify(t.targets, null, 2))}</pre>`],
    ["관리자 확인 가능 시각", `${t.adminCheckNotBefore} 이후`]);
  rows.push(["요청 해시", `<code>${escape(view.requestHash)}</code>`], ["미리보기 만료", view.expiresAt]);
  return `<table>${rows.map(([k, v]) => `<tr><th>${escape(k)}</th><td>${/^<(pre|code)>/.test(v) ? v : escape(v)}</td></tr>`).join("")}</table>`;
}
const EVIDENCE_FIELDS = `<fieldset><legend>관리자 화면 발급내역 확인 (필수)</legend>
<p>Cafe24 관리자 &gt; 쿠폰 발급내역에서 위 대상의 발급 여부를 직접 확인한 뒤 기록하십시오. 기록이 없으면 보류는 유지됩니다.</p>
<label>확인 시각 (KST) <input type="datetime-local" name="adminCheckedAt" required></label><br>
<label>결과 <select name="adminResult" required><option value="">선택</option><option value="${ADMIN_RESULT_NO_ISSUE}">발급내역 없음</option><option value="FOUND">발급내역 있음 (해제하지 않음)</option></select></label><br>
<label>증거 참조 (캡처 파일명 등) <input type="text" name="adminReference" minlength="5" maxlength="200" required></label><br>
<label><input type="checkbox" name="confirm" value="yes" required> 관리자 화면에서 직접 확인했습니다</label></fieldset>`;

async function readForm(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_FORM) return null;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}
function sameOrigin(req) {
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin") return false;
  try {
    return new URL(String(req.headers.origin || "")).host === String(req.headers.host || "");
  } catch {
    return false;
  }
}

export async function handleCouponApprovalRequest(req, res, url, { approvers, store, now = Date.now, log = () => {} }) {
  const auth = checkCouponApprover(req, approvers);
  const approver = auth.name;
  // Server log only: reason code and safe detail. No password, hash, Authorization header, cookie or token is logged.
  log({ event: "coupon_approval_auth", result: approver ? "OK" : auth.reason, method: req.method, ...(approver ? { approver } : {}), ...auth.detail });
  if (!approver) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="SAMPLAS coupon approval", charset="UTF-8"', "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    return res.end("쿠폰 승인자 개인 인증이 필요합니다.");
  }
  if (url.search) return page(res, 400, "잘못된 요청", "<p>쿼리 문자열은 허용되지 않습니다.</p>");
  const actionId = url.pathname.slice(COUPON_APPROVAL_PREFIX.length);
  const db = store();
  if (req.method === "GET") {
    const view = approvalView(db, actionId, { now: now() });
    if (!view) return page(res, 404, "작업 없음", "<p>해당 작업을 찾을 수 없습니다.</p>");
    const status = view.state === "approved" ? `<p>승인됨: ${escape(view.approver)} (실행 만료 ${escape(view.approvalExpiresAt)})</p>`
      : !view.formToken ? `<p class="warn">승인할 수 없는 상태입니다 (${escape(view.state)}${view.state === "previewed" ? ", 미리보기 만료" : ""}). 새 미리보기가 필요합니다.</p>`
      : `<form method="post"><input type="hidden" name="requestHash" value="${escape(view.requestHash)}"><input type="hidden" name="formToken" value="${escape(view.formToken)}">
${view.kind === "release" ? EVIDENCE_FIELDS : ""}
<p class="warn">승인하면 요청자가 10분 안에 한 번 실행할 수 있습니다. 이 화면의 내용과 다른 요청은 실행되지 않습니다.</p>
<button type="submit">${escape(approver)} 으로 승인</button></form>`;
    return page(res, 200, `쿠폰 작업 승인: ${KIND_LABEL[view.kind] ?? view.kind}`, termsTable(view) + status);
  }
  if (req.method !== "POST") return page(res, 405, "허용되지 않는 요청", "<p>GET 또는 POST만 지원합니다.</p>");
  if (!sameOrigin(req)) return page(res, 403, "승인 거부", "<p>이 페이지에서 직접 제출한 승인만 받습니다.</p>");
  const form = await readForm(req);
  if (!form) return page(res, 400, "잘못된 요청", "<p>양식이 너무 큽니다.</p>");
  try {
    const evidence = { adminCheckedAt: form.get("adminCheckedAt"), adminResult: form.get("adminResult"), adminReference: form.get("adminReference"), confirm: form.get("confirm") };
    const result = recordApproval(db, { actionId, requestHash: form.get("requestHash"), formToken: form.get("formToken"), approver, evidence, now: now() });
    return page(res, 200, "승인 완료", `<p>${escape(result.approver)} 승인. ${escape(result.expiresAt)}까지 한 번 실행할 수 있습니다.</p>`);
  } catch (error) {
    if (!(error instanceof FlowError)) throw error;
    return page(res, error.code === "NOT_FOUND" ? 404 : 409, "승인 실패", `<p>${escape(error.message)}</p>`);
  }
}
