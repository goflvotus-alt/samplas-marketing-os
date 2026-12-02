// COUPON DIRECTOR STEP 07-B/C/G: operator approval page for coupon write actions.
// GET  /api/coupon-approvals/<actionId>  shows the fixed terms (kind, coupon name/number, discount, max discount, minimum
//                                        purchase, products/categories, grade, period, per-member and per-order limits,
//                                        SMS/e-mail/login alert, members and count, request hash) and a passkey approve button.
// POST /api/coupon-approvals/<actionId>  records the approval: a WebAuthn assertion with user verification (Touch ID /
//                                        device PIN) over a challenge bound to the action, its request hash and the one-use
//                                        form token (10-minute expiry, one use; a release also records admin evidence).
// GET/POST /api/coupon-approvals/passkeys/enroll  personal passkey enrollment with a one-time administrator invite
//                                        (scripts/coupon-passkey-admin.mjs on the server). No password is involved.
// STEP 07-G replaces the STEP 07-C COUPON_APPROVERS password hashes; that variable is no longer read. Loopback callers
// (the MCP server reaches this host over loopback) are refused, and no Basic, Bearer or MCP credential approves.
// Every attempt is logged with a reason code only (no response data, key material or form secrets).
import { randomBytes } from "node:crypto";
import { ADMIN_RESULT_NO_ISSUE, approvalView, FlowError, recordApproval } from "./coupon-write-flow.mjs";
import { approvalChallenge, b64u, finishEnrollment, PasskeyError, siteOf, startEnrollment, verifyApproval } from "./coupon-passkey.mjs";

export const COUPON_APPROVAL_PREFIX = "/api/coupon-approvals/";
export const COUPON_PASSKEY_ENROLL_PATH = "/api/coupon-approvals/passkeys/enroll";
const MAX_FORM = 8192;
const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function page(res, status, title, body, script = "") {
  const nonce = script ? randomBytes(16).toString("base64") : "";
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex",
    "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; ${nonce ? `script-src 'nonce-${nonce}'; ` : ""}form-action 'self'; frame-ancestors 'none'; base-uri 'none'` });
  res.end(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem}th{text-align:left;padding-right:1rem;vertical-align:top}
pre{white-space:pre-wrap;word-break:break-all;background:#f4f4f4;padding:.75rem}button{font-size:1rem;padding:.6rem 1.2rem}.warn{color:#a40000}</style></head>
<body><h1>${escape(title)}</h1>${body}${script ? `<script nonce="${nonce}">${script}</script>` : ""}</body></html>`);
}

// Browser side: base64url helpers, then the WebAuthn call. Results go into hidden fields of the same form (no fetch).
const B64_JS = `const b64u=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");
const unb64u=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
const f=document.getElementById("passkey-form"),msg=document.getElementById("passkey-msg");`;
const APPROVE_JS = `${B64_JS}
document.getElementById("passkey-button").addEventListener("click",async()=>{if(!f.reportValidity())return;msg.textContent="Touch ID 또는 기기 인증을 진행하십시오.";
try{const c=await navigator.credentials.get({publicKey:{challenge:unb64u(f.dataset.challenge),rpId:f.dataset.rp,userVerification:"required",timeout:120000}});
f.elements.credentialId.value=b64u(c.rawId);f.elements.clientDataJSON.value=b64u(c.response.clientDataJSON);
f.elements.authenticatorData.value=b64u(c.response.authenticatorData);f.elements.signature.value=b64u(c.response.signature);f.submit();}
catch(e){msg.textContent="승인하지 않았습니다 ("+e.name+"). 다시 시도하거나 새로고침하십시오.";}});`;
const ENROLL_JS = `${B64_JS}
document.getElementById("passkey-button").addEventListener("click",async()=>{msg.textContent="Touch ID 또는 기기 인증으로 패스키를 만드십시오.";
try{const d=f.dataset;const c=await navigator.credentials.create({publicKey:{challenge:unb64u(d.challenge),rp:{id:d.rp,name:"SAMPLAS 쿠폰 승인"},
user:{id:unb64u(d.user),name:d.name,displayName:d.name},pubKeyCredParams:[{type:"public-key",alg:-7}],
excludeCredentials:JSON.parse(d.exclude).map(id=>({type:"public-key",id:unb64u(id)})),
authenticatorSelection:{residentKey:"required",userVerification:"required"},attestation:"none",timeout:120000}});
const k=c.response.getPublicKey();if(!k||c.response.getPublicKeyAlgorithm()!==-7)throw new Error("ES256 키가 필요합니다");
f.elements.id.value=b64u(c.rawId);f.elements.clientDataJSON.value=b64u(c.response.clientDataJSON);
f.elements.authenticatorData.value=b64u(c.response.getAuthenticatorData());f.elements.publicKey.value=b64u(k);f.elements.alg.value="-7";f.submit();}
catch(e){msg.textContent="등록하지 않았습니다 ("+(e.name||"Error")+"). 새로고침 후 코드를 다시 입력하십시오.";}});`;
const hidden = names => names.map(n => `<input type="hidden" name="${n}">`).join("");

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

// Reason codes for the server log. The HTTP answer is a page; the code never includes response data or secrets.
const fromError = error => error instanceof PasskeyError ? error.reason : error instanceof FlowError ? `FLOW_${error.code}` : null;

async function handleEnrollment(req, res, { store, now, log }) {
  const site = siteOf(req);
  if (req.method === "GET") {
    log({ event: "coupon_passkey_enroll", result: "FORM" });
    return page(res, 200, "쿠폰 승인 패스키 등록", `<p>관리자에게 받은 일회용 등록 코드를 입력하십시오. 자동화 브라우저가 아닌 본인 브라우저에서만 등록하십시오.</p>
<form method="post"><input type="hidden" name="step" value="start"><label>등록 코드 <input type="password" name="code" autocomplete="off" required minlength="16" maxlength="64"></label>
<button type="submit">다음</button></form>`);
  }
  if (req.method !== "POST") return page(res, 405, "허용되지 않는 요청", "<p>GET 또는 POST만 지원합니다.</p>");
  if (!sameOrigin(req)) return page(res, 403, "등록 거부", "<p>이 페이지에서 직접 제출한 요청만 받습니다.</p>");
  const form = await readForm(req);
  if (!form) return page(res, 400, "잘못된 요청", "<p>양식이 너무 큽니다.</p>");
  const db = store();
  try {
    if (form.get("step") === "start") {
      const s = startEnrollment(db, { code: form.get("code"), site, now: now() });
      log({ event: "coupon_passkey_enroll", result: "CHALLENGE", approver: s.approver });
      return page(res, 200, "쿠폰 승인 패스키 등록", `<p>승인자: <strong>${escape(s.approver)}</strong>. 아래 버튼을 누르고 Touch ID 또는 기기 인증으로 패스키를 만드십시오. 5분 안에 완료하십시오.</p>
<form method="post" id="passkey-form" data-challenge="${escape(s.challenge)}" data-rp="${escape(s.rpId)}" data-user="${escape(s.userId)}" data-name="${escape(s.approver)}" data-exclude="${escape(JSON.stringify(s.exclude))}">
<input type="hidden" name="step" value="finish"><input type="hidden" name="code" value="${escape(form.get("code"))}">${hidden(["id", "clientDataJSON", "authenticatorData", "publicKey", "alg"])}
<button type="button" id="passkey-button">패스키 만들기</button></form><p id="passkey-msg"></p>`, ENROLL_JS);
    }
    const credential = Object.fromEntries(["id", "clientDataJSON", "authenticatorData", "publicKey", "alg"].map(k => [k, form.get(k) ?? ""]));
    const done = finishEnrollment(db, { code: form.get("code"), site, credential, now: now() });
    log({ event: "coupon_passkey_enroll", result: "OK", approver: done.approver, credential: done.credential });
    return page(res, 200, "패스키 등록 완료", `<p>${escape(done.approver)} 승인자의 패스키를 등록했습니다 (${escape(done.credential)}…). 이 등록 코드는 다시 쓸 수 없습니다.</p>`);
  } catch (error) {
    const reason = fromError(error);
    if (!reason) throw error;
    log({ event: "coupon_passkey_enroll", result: reason });
    return page(res, 403, "등록 실패", `<p>${escape(error.message)}</p>`);
  }
}

export async function handleCouponApprovalRequest(req, res, url, { store, now = Date.now, log = () => {} }) {
  const remote = LOOPBACK.has(req?.socket?.remoteAddress) ? "loopback" : "other";
  if (remote === "loopback") {
    log({ event: "coupon_approval_auth", result: "LOOPBACK_DENIED", method: req.method });
    return page(res, 403, "승인 거부", "<p>내부(loopback) 요청은 승인 페이지를 쓸 수 없습니다.</p>");
  }
  if (url.search) return page(res, 400, "잘못된 요청", "<p>쿼리 문자열은 허용되지 않습니다.</p>");
  if (url.pathname === COUPON_PASSKEY_ENROLL_PATH) return handleEnrollment(req, res, { store, now, log });
  const actionId = url.pathname.slice(COUPON_APPROVAL_PREFIX.length);
  const db = store();
  const site = siteOf(req);
  if (req.method === "GET") {
    const view = approvalView(db, actionId, { now: now() });
    if (!view) return page(res, 404, "작업 없음", "<p>해당 작업을 찾을 수 없습니다.</p>");
    if (view.state === "approved") return page(res, 200, `쿠폰 작업 승인: ${KIND_LABEL[view.kind] ?? view.kind}`, termsTable(view) +
      `<p>승인됨: ${escape(view.approver)} (실행 만료 ${escape(view.approvalExpiresAt)})</p>`);
    if (!view.formToken) return page(res, 200, `쿠폰 작업 승인: ${KIND_LABEL[view.kind] ?? view.kind}`, termsTable(view) +
      `<p class="warn">승인할 수 없는 상태입니다 (${escape(view.state)}${view.state === "previewed" ? ", 미리보기 만료" : ""}). 새 미리보기가 필요합니다.</p>`);
    const challenge = b64u(approvalChallenge({ actionId: view.actionId, requestHash: view.requestHash, formToken: view.formToken }));
    const form = `<form method="post" id="passkey-form" data-challenge="${challenge}" data-rp="${escape(site?.rpId ?? "")}">
<input type="hidden" name="requestHash" value="${escape(view.requestHash)}"><input type="hidden" name="formToken" value="${escape(view.formToken)}">
${hidden(["credentialId", "clientDataJSON", "authenticatorData", "signature"])}
${view.kind === "release" ? EVIDENCE_FIELDS : ""}
<p class="warn">승인하면 요청자가 10분 안에 한 번 실행할 수 있습니다. 이 화면의 내용과 다른 요청은 실행되지 않습니다. 패스키 서명은 이 요청 해시에만 유효합니다.</p>
<button type="button" id="passkey-button">Touch ID로 승인</button></form><p id="passkey-msg"></p>`;
    return page(res, 200, `쿠폰 작업 승인: ${KIND_LABEL[view.kind] ?? view.kind}`, termsTable(view) + form, APPROVE_JS);
  }
  if (req.method !== "POST") return page(res, 405, "허용되지 않는 요청", "<p>GET 또는 POST만 지원합니다.</p>");
  if (!sameOrigin(req)) {
    log({ event: "coupon_approval_auth", result: "CROSS_ORIGIN", method: "POST" });
    return page(res, 403, "승인 거부", "<p>이 페이지에서 직접 제출한 승인만 받습니다.</p>");
  }
  const form = await readForm(req);
  if (!form) return page(res, 400, "잘못된 요청", "<p>양식이 너무 큽니다.</p>");
  let who = null;
  try {
    const formToken = String(form.get("formToken") ?? "");
    const requestHash = String(form.get("requestHash") ?? "");
    who = verifyApproval(db, { site, now: now(), challenge: approvalChallenge({ actionId, requestHash, formToken }),
      assertion: Object.fromEntries(["credentialId", "clientDataJSON", "authenticatorData", "signature"].map(k => [k, form.get(k) ?? ""])) });
    const evidence = { adminCheckedAt: form.get("adminCheckedAt"), adminResult: form.get("adminResult"), adminReference: form.get("adminReference"), confirm: form.get("confirm") };
    const result = recordApproval(db, { actionId, requestHash, formToken, approver: who.approver, evidence, now: now(), via: { method: "passkey", credential: who.credential } });
    log({ event: "coupon_approval_auth", result: "OK", method: "POST", approver: who.approver, credential: who.credential });
    return page(res, 200, "승인 완료", `<p>${escape(result.approver)} 승인. ${escape(result.expiresAt)}까지 한 번 실행할 수 있습니다.</p>`);
  } catch (error) {
    const reason = fromError(error);
    if (!reason) throw error;
    log({ event: "coupon_approval_auth", result: reason, method: "POST", ...(who ? { approver: who.approver, credential: who.credential } : {}) });
    const status = error instanceof PasskeyError ? 403 : error.code === "NOT_FOUND" ? 404 : 409;
    return page(res, status, "승인 실패", `<p>${escape(error.message)}</p>`);
  }
}
