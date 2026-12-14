// COUPON DIRECTOR STEP 07-B/C/G: operator approval page for coupon write actions.
// GET  /api/coupon-approvals/<actionId>  only a "check with passkey" step; no terms, no member IDs.
// POST step=view                         passkey check (one-use view challenge) -> the fixed terms (kind, coupon, discount,
//                                        limits, period, grade, notifications, members and count, request hash) and the
//                                        approve form.
// POST step=approve                      a second passkey assertion over a challenge bound to the action, its exact
//                                        request hash, the one-use form token and (release) the admin evidence fields.
// GET/POST /api/coupon-approvals/passkeys/enroll  passkey enrollment with a one-time administrator invite
//                                        (scripts/coupon-passkey-admin.mjs on the server). No password is involved.
// STEP 07-G replaces the STEP 07-C COUPON_APPROVERS password hashes; that variable is no longer read. The site (origin
// and RP ID) is fixed by configuration. Loopback callers (the MCP server reaches this host over loopback) are refused,
// and no Basic, Bearer or MCP credential approves. The server verifies the authenticator's user-verification flag; it
// cannot prove which method (Touch ID, device PIN) was used. Logs hold reason codes only.
import { randomBytes } from "node:crypto";
import { ADMIN_RESULT_NO_ISSUE, approvalView, FlowError, recordApproval } from "./coupon-write-flow.mjs";
import { approvalChallenge, approvalChallengePrefix, b64u, evidenceText, finishEnrollment, issueViewChallenge, PasskeyError,
  requestMatchesSite, startEnrollment, verifyAssertion } from "./coupon-passkey.mjs";

export const COUPON_APPROVAL_PREFIX = "/api/coupon-approvals/";
export const COUPON_PASSKEY_ENROLL_PATH = "/api/coupon-approvals/passkeys/enroll";
const MAX_FORM = 8192;
const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
// Link trackers that chat apps append (ChatGPT adds utm_source=chatgpt.com). Only these are dropped; anything else is refused.
const TRACKING = /^(utm_[a-z_]{1,20}|fbclid|gclid|msclkid)$/;
const onlyTracking = url => [...url.searchParams.keys()].every(k => TRACKING.test(k));

function page(res, status, title, body, script = "") {
  const nonce = script ? randomBytes(16).toString("base64") : "";
  // same-origin (STEP 07-G fix): "no-referrer" made Chrome send "Origin: null" on the page's own form POST, so every
  // submit failed the origin check. same-origin still sends nothing (no URL, no action ID) to any other site.
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "same-origin",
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
const f=document.getElementById("passkey-form"),msg=document.getElementById("passkey-msg");
const put=c=>{f.elements.credentialId.value=b64u(c.rawId);f.elements.clientDataJSON.value=b64u(c.response.clientDataJSON);
f.elements.authenticatorData.value=b64u(c.response.authenticatorData);f.elements.signature.value=b64u(c.response.signature);};
const assert=async ch=>navigator.credentials.get({publicKey:{challenge:ch,rpId:f.dataset.rp,userVerification:"required",timeout:120000}});`;
const VIEW_JS = `${B64_JS}
document.getElementById("passkey-button").addEventListener("click",async()=>{msg.textContent="패스키 확인을 진행하십시오 (Touch ID, 기기 암호 등).";
try{put(await assert(unb64u(f.dataset.challenge)));f.submit();}catch(e){msg.textContent="확인하지 않았습니다 ("+e.name+"). 새로고침 후 다시 시도하십시오.";}});`;
// The approve challenge is sha256(server prefix || evidence text); the server recomputes it from the posted fields.
const APPROVE_JS = `${B64_JS}
const v=n=>f.elements[n]?(f.elements[n].type==="checkbox"?(f.elements[n].checked?f.elements[n].value:null):f.elements[n].value):null;
document.getElementById("passkey-button").addEventListener("click",async()=>{if(!f.reportValidity())return;msg.textContent="패스키로 승인하십시오 (Touch ID, 기기 암호 등).";
try{const ev=f.dataset.kind==="release"?JSON.stringify(["adminCheckedAt","adminResult","adminReference","confirm"].map(v)):"";
const p=unb64u(f.dataset.prefix),t=new TextEncoder().encode(ev),b=new Uint8Array(p.length+t.length);b.set(p);b.set(t,p.length);
put(await assert(new Uint8Array(await crypto.subtle.digest("SHA-256",b))));f.submit();}
catch(e){msg.textContent="승인하지 않았습니다 ("+e.name+"). 다시 시도하거나 새로고침하십시오.";}});`;
const ENROLL_JS = `${B64_JS}
document.getElementById("passkey-button").addEventListener("click",async()=>{msg.textContent="패스키를 만드십시오 (Touch ID, 기기 암호 등).";
try{const d=f.dataset;const c=await navigator.credentials.create({publicKey:{challenge:unb64u(d.challenge),rp:{id:d.rp,name:"SAMPLAS 쿠폰 승인"},
user:{id:unb64u(d.user),name:d.name,displayName:d.name},pubKeyCredParams:[{type:"public-key",alg:-7}],
excludeCredentials:JSON.parse(d.exclude).map(id=>({type:"public-key",id:unb64u(id)})),
authenticatorSelection:{residentKey:"required",userVerification:"required"},attestation:"none",timeout:120000}});
f.elements.id.value=b64u(c.rawId);f.elements.clientDataJSON.value=b64u(c.response.clientDataJSON);
f.elements.attestationObject.value=b64u(c.response.attestationObject);f.submit();}
catch(e){msg.textContent="등록하지 않았습니다 ("+(e.name||"Error")+"). 새로고침 후 코드를 다시 입력하십시오.";}});`;
const hidden = names => names.map(n => `<input type="hidden" name="${n}">`).join("");

const KIND_LABEL = { issue: "쿠폰 발급", status: "쿠폰 발급 상태 변경", create: "쿠폰 생성", release: "보류 해제 (복구)" };
const YN = { T: "예", F: "아니오" };
const MODE = { U: "전체", I: "지정 포함", E: "지정 제외" };
const SITE = { W: "PC 웹", M: "모바일 웹", P: "브랜드앱" };
// Cafe24 POST /coupons available_amount_type (docs 2026-06-01): default E when not sent.
const BASIS = { E: "할인(쿠폰 제외) 적용 전 결제 금액 기준 (E)", I: "할인(쿠폰 제외) 적용 후 결제 금액 기준 (I)" };
const show = value => value === null || value === undefined || value === "" ? "확인 불가 (Cafe24 응답에 없음)" : String(value);
function couponRows(c, legacyManual = false) {
  if (!c) return [["쿠폰", "확인 불가"]];
  const b = c.benefit;
  const benefit = b.type === "A" ? `정액 ${show(b.amount)}원` : b.type === "B" ? `정률 ${show(b.percent)}%` : `유형 ${show(b.type)}`;
  const p = c.period;
  const period = p.type === "F" ? `${show(p.begin)} ~ ${show(p.end)}` : p.type === "R" ? `발급일부터 ${show(p.daysFromIssue)}일` : `유형 ${show(p.type)}`;
  const list = (rule, label) => `${MODE[rule.mode] ?? show(rule.mode)}${Array.isArray(rule.ids) && rule.ids.length ? ` (${label}: ${rule.ids.map(i => i?.product_no ?? i?.category_no ?? i).join(", ")})` : ""}`;
  return [
    ["쿠폰 이름", show(c.name)], ["쿠폰 번호", c.couponNo ? String(c.couponNo) : "생성 후 부여"], ["할인", benefit],
    ["최대 할인금액", b.type !== "B" ? "해당 없음" : b.maxDiscount == null && !c.couponNo ? "지정 안 함 (요청에 포함하지 않음)" : show(b.maxDiscount)],
    ["절사 단위", b.type === "B" ? show(b.roundUnit) : "해당 없음"],
    ["할인 계산 기준", c.amountBasis != null ? BASIS[c.amountBasis] ?? show(c.amountBasis)
      : c.couponNo ? show(c.amountBasis) : "요청에 포함하지 않음 (Cafe24 기본값 E: 할인 적용 전 결제 금액)"],
    ["최소 구매금액", c.minPurchase.priceType === "U" ? "제한 없음" : `${show(c.minPurchase.minPrice)}원 (기준 ${show(c.minPurchase.priceType)})`],
    ["사용 가능 채널", c.sites ? String(c.sites).split(",").map(x => SITE[x] ?? x).join(", ") : show(c.sites)],
    ["적용 범위", c.scope === "O" ? "주문서 쿠폰" : c.scope === "P" ? "상품 쿠폰" : show(c.scope)],
    ["적용 상품", list(c.products, "상품번호")], ["적용 카테고리", list(c.categories, "카테고리번호")],
    ["회원등급 제한", c.memberGrade.no ? `${c.memberGrade.no}${c.memberGrade.name ? ` (${c.memberGrade.name})` : ""}` : "없음"],
    ["사용 가능 기간", period],
    ...(legacyManual || c.perMember.totalLimitSupported === false ?
      [["전체 발급 수 제한", "M/M 쿠폰 생성에서 지원하지 않음"]] :
      [["발급 제한", `발급수 제한 ${YN[c.perMember.issueLimit] ?? show(c.perMember.issueLimit)}, 동일회원 재발급 ${YN[c.perMember.sameUserReissue] ?? show(c.perMember.sameUserReissue)}, 최대 ${show(c.perMember.maxIssueCount)}건`]]),
    ...(c.download ? [
      ["발급 방식", "D/M 고객 직접 다운로드"],
      ["상품 상세페이지 노출", { T: "노출", F: "미노출" }[c.download.showProductDetail] ?? "확인 불가"],
      ["동일 회원 재발급 최대 수량", c.perMember.sameUserReissue === "F" ? "재발급 불가" : show(c.perMember.maxIssueCountByUser)],
      ["고객 노출", "생성 직후 다운로드 가능 상태가 될 수 있습니다. 상세페이지 미노출 설정만으로 다른 노출이나 직접 접근을 차단할 수 없습니다."]
    ] : []),
    ["주문당 사용 제한", show(c.perOrder)],
    ["SMS 발송", YN[c.notifications.sms] ?? show(c.notifications.sms)], ["이메일 발송", YN[c.notifications.email] ?? show(c.notifications.email)],
    ["로그인 알림", YN[c.notifications.loginAlert] ?? show(c.notifications.loginAlert)]
  ];
}
function termsTable(view) {
  const t = view.terms;
  const rows = [["작업 종류", KIND_LABEL[view.kind] ?? view.kind], ["캠페인", view.campaignId], ["요청자 (MCP)", view.requester]];
  if (t.coupon !== undefined) rows.push(...couponRows(t.coupon, view.kind === "issue" ||
    (t.request?.issue_type === "M" && t.request?.issue_sub_type === "M")));
  if (view.kind === "issue") rows.push(["동일 회원 발급", "기존 발급 이력 확인 및 중복 발급 차단"]);
  if (t.memberIds) rows.push(["발급 대상 회원", t.memberIds.join(", ")], ["발급 수량", `${t.issueCount}건 (SMS 발송 안 함${t.batchIssue ? ", 이메일 발송 안 함" : ""})`]);
  if (t.nativeBulk) rows.push([t.nativeBulkMode === "customer" ? "Native Bulk 고객 발급 (24시간 해제 대기 유지)" : "Native Bulk 실측 (TEST)",
    `Cafe24 POST 1회, member_id 배열 [${t.memberIds.join(", ")}], 재시도 없음`]);
  if (t.unverifiedConditions?.length) rows.push(["미확인 조건 (UNVERIFIED)", t.unverifiedConditions.join(", ")]);
  if (t.change) rows.push(["변경", `${t.change.before} → ${t.change.after}`]);
  if (t.replaces) rows.push(["기존 쿠폰 대비 변경", `<pre>${escape(JSON.stringify(t.replaces, null, 2))}</pre>`]);
  if (t.keys) rows.push(["해제할 보류", t.keys.join(", ")], ["대상", `<pre>${escape(JSON.stringify(t.targets, null, 2))}</pre>`],
    ["관리자 확인 가능 시각", `${t.adminCheckNotBefore} 이후`]);
  if (t.testWaitExempt?.length) rows.push(["TEST 모드 대기 면제 (24시간 대기 없음)", t.testWaitExempt.join(", ")]);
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
// CSRF check for every POST: the Origin header must equal the configured https origin exactly, and Sec-Fetch-Site
// (when sent) must be same-origin. A missing or "null" Origin is refused. Returns null or a reason code for the log.
function originProblem(req, site) {
  const fetchSite = req.headers["sec-fetch-site"];
  if (fetchSite && fetchSite !== "same-origin") return ["cross-site", "same-site", "none"].includes(fetchSite) ? `FETCH_SITE_${fetchSite.toUpperCase().replace("-", "_")}` : "FETCH_SITE_OTHER";
  const origin = req.headers.origin;
  if (origin === undefined || origin === "") return "ORIGIN_MISSING";
  if (origin === "null") return "ORIGIN_NULL";
  return origin === site.origin ? null : "ORIGIN_MISMATCH";
}

// Reason codes for the server log. The HTTP answer is a page; the code never includes response data or secrets.
const fromError = error => error instanceof PasskeyError ? error.reason : error instanceof FlowError ? `FLOW_${error.code}` : null;
const ASSERTION_FIELDS = ["credentialId", "clientDataJSON", "authenticatorData", "signature"];
const assertionOf = form => Object.fromEntries(ASSERTION_FIELDS.map(k => [k, form.get(k) ?? ""]));

async function handleEnrollment(req, res, { store, site, now, log }) {
  if (req.method === "GET") {
    log({ event: "coupon_passkey_enroll", result: "FORM" });
    return page(res, 200, "쿠폰 승인 패스키 등록", `<p>관리자에게 받은 일회용 등록 코드를 입력하십시오. 자동화 브라우저가 아닌 본인 브라우저에서만 등록하십시오.</p>
<form method="post"><input type="hidden" name="step" value="start"><label>등록 코드 <input type="password" name="code" autocomplete="off" required minlength="16" maxlength="64"></label>
<button type="submit">다음</button></form>`);
  }
  if (req.method !== "POST") return page(res, 405, "허용되지 않는 요청", "<p>GET 또는 POST만 지원합니다.</p>");
  const originIssue = originProblem(req, site);
  if (originIssue) {
    log({ event: "coupon_passkey_enroll", result: "CROSS_ORIGIN", reason: originIssue });
    return page(res, 403, "등록 거부", "<p>이 페이지에서 직접 제출한 요청만 받습니다.</p>");
  }
  const form = await readForm(req);
  if (!form) return page(res, 400, "잘못된 요청", "<p>양식이 너무 큽니다.</p>");
  const db = store();
  try {
    if (form.get("step") === "start") {
      const s = startEnrollment(db, { code: form.get("code"), site, now: now() });
      log({ event: "coupon_passkey_enroll", result: "CHALLENGE", approver: s.approver });
      return page(res, 200, "쿠폰 승인 패스키 등록", `<p>승인자: <strong>${escape(s.approver)}</strong>. 아래 버튼을 누르고 기기 인증(Touch ID, 기기 암호 등)으로 패스키를 만드십시오. 5분 안에 완료하십시오.</p>
<form method="post" id="passkey-form" data-challenge="${escape(s.challenge)}" data-rp="${escape(s.rpId)}" data-user="${escape(s.userId)}" data-name="${escape(s.approver)}" data-exclude="${escape(JSON.stringify(s.exclude))}">
<input type="hidden" name="step" value="finish"><input type="hidden" name="code" value="${escape(form.get("code"))}">${hidden(["id", "clientDataJSON", "attestationObject"])}
<button type="button" id="passkey-button">패스키 만들기</button></form><p id="passkey-msg"></p>`, ENROLL_JS);
    }
    const credential = Object.fromEntries(["id", "clientDataJSON", "attestationObject"].map(k => [k, form.get(k) ?? ""]));
    const done = await finishEnrollment(db, { code: form.get("code"), site, credential, now: now() });
    log({ event: "coupon_passkey_enroll", result: "OK", approver: done.approver, credential: done.credential });
    return page(res, 200, "패스키 등록 완료", `<p>${escape(done.approver)} 승인자의 패스키를 등록했습니다 (${escape(done.credential)}…). 이 등록 코드는 다시 쓸 수 없습니다.</p>`);
  } catch (error) {
    const reason = fromError(error);
    if (!reason) throw error;
    log({ event: "coupon_passkey_enroll", result: reason });
    return page(res, 403, "등록 실패", `<p>${escape(error.message)}</p>`);
  }
}

// The terms and the approve form, shown only after a passkey check.
function termsPage(res, view, site) {
  const title = `쿠폰 작업 승인: ${KIND_LABEL[view.kind] ?? view.kind}`;
  if (view.state === "approved") return page(res, 200, title, termsTable(view) + `<p>승인됨: ${escape(view.approver)} (실행 만료 ${escape(view.approvalExpiresAt)})</p>`);
  if (!view.formToken) return page(res, 200, title, termsTable(view) +
    `<p class="warn">승인할 수 없는 상태입니다 (${escape(view.state)}${view.state === "previewed" ? ", 미리보기 만료" : ""}). 새 미리보기가 필요합니다.</p>`);
  const prefix = b64u(approvalChallengePrefix({ actionId: view.actionId, requestHash: view.requestHash, formToken: view.formToken }));
  const form = `<form method="post" id="passkey-form" data-prefix="${prefix}" data-rp="${escape(site.rpId)}" data-kind="${escape(view.kind)}">
<input type="hidden" name="step" value="approve"><input type="hidden" name="requestHash" value="${escape(view.requestHash)}"><input type="hidden" name="formToken" value="${escape(view.formToken)}">
${hidden(ASSERTION_FIELDS)}
${view.kind === "release" ? EVIDENCE_FIELDS : ""}
<p class="warn">승인하면 요청자가 10분 안에 한 번 실행할 수 있습니다. 이 화면의 내용과 다른 요청은 실행되지 않습니다. 패스키 서명은 이 요청 해시${view.kind === "release" ? "와 입력한 확인 내용" : ""}에만 유효합니다.</p>
<button type="button" id="passkey-button">패스키로 승인</button></form><p id="passkey-msg"></p>`;
  return page(res, 200, title, termsTable(view) + form, APPROVE_JS);
}

export async function handleCouponApprovalRequest(req, res, url, { store, site, now = Date.now, log = () => {} }) {
  if (LOOPBACK.has(req?.socket?.remoteAddress)) {
    log({ event: "coupon_approval_auth", result: "LOOPBACK_DENIED", method: req.method });
    return page(res, 403, "승인 거부", "<p>내부(loopback) 요청은 승인 페이지를 쓸 수 없습니다.</p>");
  }
  if (url.search) {
    if (!onlyTracking(url)) return page(res, 400, "잘못된 요청", "<p>쿼리 문자열은 허용되지 않습니다.</p>");
    if (req.method === "GET") {
      res.writeHead(303, { Location: url.pathname, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
      return res.end();
    }
  }
  if (!site || !requestMatchesSite(req, site)) {
    log({ event: "coupon_approval_auth", result: site ? "SITE_MISMATCH" : "SITE_NOT_CONFIGURED", method: req.method });
    return page(res, 403, "승인 불가", `<p>${site ? `승인은 ${escape(site.origin)} 에서만 할 수 있습니다.` : "패스키 사이트가 설정되지 않았습니다."}</p>`);
  }
  if (url.pathname === COUPON_PASSKEY_ENROLL_PATH) return handleEnrollment(req, res, { store, site, now, log });
  const actionId = url.pathname.slice(COUPON_APPROVAL_PREFIX.length);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(actionId)) return page(res, 404, "작업 없음", "<p>해당 작업을 찾을 수 없습니다.</p>");
  const db = store();
  if (req.method === "GET") {
    // No terms before the passkey check: an action URL alone shows nothing about the coupon or members.
    const challenge = issueViewChallenge(db, { actionId, now: now() });
    return page(res, 200, "쿠폰 작업 승인", `<p>작업 내용(쿠폰 조건, 대상 회원)은 등록된 승인자 패스키로 본인 확인을 한 뒤에 표시됩니다.</p>
<form method="post" id="passkey-form" data-challenge="${challenge}" data-rp="${escape(site.rpId)}"><input type="hidden" name="step" value="view">${hidden(ASSERTION_FIELDS)}
<button type="button" id="passkey-button">패스키로 본인 확인</button></form><p id="passkey-msg"></p>`, VIEW_JS);
  }
  if (req.method !== "POST") return page(res, 405, "허용되지 않는 요청", "<p>GET 또는 POST만 지원합니다.</p>");
  const originIssue = originProblem(req, site);
  if (originIssue) {
    log({ event: "coupon_approval_auth", result: "CROSS_ORIGIN", reason: originIssue, method: "POST" });
    return page(res, 403, "승인 거부", "<p>이 페이지에서 직접 제출한 승인만 받습니다.</p>");
  }
  const form = await readForm(req);
  if (!form) return page(res, 400, "잘못된 요청", "<p>양식이 너무 큽니다.</p>");
  const step = form.get("step");
  let who = null;
  try {
    if (step === "view") {
      who = await verifyAssertion(db, { site, now: now(), expected: { viewOf: actionId }, assertion: assertionOf(form) });
      const view = approvalView(db, actionId, { now: now() });
      log({ event: "coupon_approval_auth", result: "VIEW_OK", approver: who.approver, credential: who.short, found: Boolean(view) });
      if (!view) return page(res, 404, "작업 없음", "<p>해당 작업을 찾을 수 없습니다.</p>");
      return termsPage(res, view, site);
    }
    if (step !== "approve") return page(res, 400, "잘못된 요청", "<p>알 수 없는 단계입니다.</p>");
    const formToken = String(form.get("formToken") ?? "");
    const requestHash = String(form.get("requestHash") ?? "");
    const kind = db.prepare("SELECT kind FROM actions WHERE id = ?").get(actionId)?.kind;
    const challenge = approvalChallenge({ actionId, requestHash, formToken }, evidenceText(kind, name => form.get(name)));
    who = await verifyAssertion(db, { site, now: now(), expected: { challenge }, assertion: assertionOf(form) });
    const evidence = { adminCheckedAt: form.get("adminCheckedAt"), adminResult: form.get("adminResult"), adminReference: form.get("adminReference"), confirm: form.get("confirm") };
    const result = recordApproval(db, { actionId, requestHash, formToken, approver: who.approver, evidence, now: now(), via: { method: "passkey", credential: who.credential } });
    log({ event: "coupon_approval_auth", result: "OK", approver: who.approver, credential: who.short });
    return page(res, 200, "승인 완료", `<p>${escape(result.approver)} 승인. ${escape(result.expiresAt)}까지 한 번 실행할 수 있습니다.</p>`);
  } catch (error) {
    const reason = fromError(error);
    if (!reason) throw error;
    log({ event: "coupon_approval_auth", result: reason, step: step === "view" ? "view" : "approve", ...(who ? { approver: who.approver, credential: who.short } : {}) });
    const status = error instanceof PasskeyError ? 403 : error.code === "NOT_FOUND" ? 404 : 409;
    return page(res, status, "승인 실패", `<p>${escape(error.message)}</p>`);
  }
}
