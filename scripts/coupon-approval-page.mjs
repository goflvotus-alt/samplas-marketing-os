// COUPON DIRECTOR STEP 07-B: operator approval page for coupon write actions.
// GET  /api/coupon-approvals/<actionId>  shows the fixed terms (kind, coupon or create request, members, count, benefit,
//                                        period, request hash, requester) and a one-use approve form.
// POST /api/coupon-approvals/<actionId>  records the approval (approver, request hash, 10-minute expiry, one use).
// Only the SAMPLAS operator credential (SAMPLAS_OPERATOR_BASIC_AUTH, browser Basic prompt) opens it. Loopback, the internal
// credential, operator session cookies and every MCP/gateway credential are refused, so the MCP server, which calls
// this host over loopback with its own credentials, can never create an approval.
import { createHash, timingSafeEqual } from "node:crypto";
import { approvalView, FlowError, recordApproval } from "./coupon-write-flow.mjs";

export const COUPON_APPROVAL_PREFIX = "/api/coupon-approvals/";
const MAX_FORM = 4096;
const digest = value => createHash("sha256").update(String(value)).digest();
const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Returns the approver name (the user part of the operator credential) or null.
export function operatorApprover(req, credential, otherCredentials = []) {
  const expected = String(credential || "");
  const separator = expected.indexOf(":");
  if (separator <= 0 || separator === expected.length - 1) return null;
  if (otherCredentials.some(other => other && String(other) === expected)) return null;
  const supplied = String(req?.headers?.authorization || "");
  return timingSafeEqual(digest(supplied), digest(`Basic ${Buffer.from(expected).toString("base64")}`)) ? expected.slice(0, separator) : null;
}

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
function termsTable(view) {
  const t = view.terms;
  const rows = [["작업 종류", KIND_LABEL[view.kind] ?? view.kind], ["캠페인", view.campaignId], ["요청자 (MCP)", view.requester]];
  if (t.couponNo) rows.push(["쿠폰번호", `${t.couponNo}${t.couponName ? ` (${t.couponName})` : ""}`]);
  if (t.memberIds) rows.push(["대상 회원", t.memberIds.join(", ")], ["발급 수량", `${t.issueCount}건 (SMS 발송 안 함)`]);
  if (t.benefit) rows.push(["할인", JSON.stringify(t.benefit)]);
  if (t.period) rows.push(["유효기간", JSON.stringify(t.period)]);
  if (t.change) rows.push(["변경", `${t.change.before} → ${t.change.after}`]);
  if (t.request) rows.push(["생성 조건", `<pre>${escape(JSON.stringify(t.request, null, 2))}</pre>`]);
  if (t.replaces) rows.push(["기존 쿠폰 대비", `<pre>${escape(JSON.stringify(t.replaces, null, 2))}</pre>`]);
  if (t.keys) rows.push(["해제할 보류", t.keys.join(", ")]);
  rows.push(["요청 해시", `<code>${escape(view.requestHash)}</code>`], ["미리보기 만료", view.expiresAt]);
  return `<table>${rows.map(([k, v]) => `<tr><th>${escape(k)}</th><td>${/^<(pre|code)>/.test(v) ? v : escape(v)}</td></tr>`).join("")}</table>`;
}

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

export async function handleCouponApprovalRequest(req, res, url, { operatorCredential, otherCredentials = [], store, now = Date.now }) {
  const approver = operatorApprover(req, operatorCredential, otherCredentials);
  if (!approver) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="SAMPLAS coupon approval", charset="UTF-8"', "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    return res.end("운영자 인증이 필요합니다.");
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
<p class="warn">승인하면 요청자가 10분 안에 한 번 실행할 수 있습니다. 이 화면의 내용과 다른 요청은 실행되지 않습니다.</p>
<button type="submit">${escape(approver)} 으로 승인</button></form>`;
    return page(res, 200, `쿠폰 작업 승인: ${KIND_LABEL[view.kind] ?? view.kind}`, termsTable(view) + status);
  }
  if (req.method !== "POST") return page(res, 405, "허용되지 않는 요청", "<p>GET 또는 POST만 지원합니다.</p>");
  if (!sameOrigin(req)) return page(res, 403, "승인 거부", "<p>이 페이지에서 직접 제출한 승인만 받습니다.</p>");
  const form = await readForm(req);
  if (!form) return page(res, 400, "잘못된 요청", "<p>양식이 너무 큽니다.</p>");
  try {
    const result = recordApproval(db, { actionId, requestHash: form.get("requestHash"), formToken: form.get("formToken"), approver, now: now() });
    return page(res, 200, "승인 완료", `<p>${escape(result.approver)} 승인. ${escape(result.expiresAt)}까지 한 번 실행할 수 있습니다.</p>`);
  } catch (error) {
    if (!(error instanceof FlowError)) throw error;
    return page(res, error.code === "NOT_FOUND" ? 404 : 409, "승인 실패", `<p>${escape(error.message)}</p>`);
  }
}
