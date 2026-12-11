// Failure and result alerts for scheduled NEW ARRIVALS API posts, sent by the Render server itself (the Mac may
// be off). Telegram Bot API, free; disabled unless TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set.
// Each alert key is sent at most once: a marker file is created exclusively before sending.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const STATE_KO = {
  SOURCE_OR_APPROVAL_CHANGED: '게시 준비 점검 실패', SLOT_OR_APPROVAL_CHANGED: '게시 직전 점검 실패', CHECK_FAILED: '게시 점검 오류',
  SLOT_MISSED: '게시 시각을 놓침 (게시 안 됨)', PUBLISH_OUTCOME_UNKNOWN: '게시 결과 미확인 (자동 재게시 안 함)',
  EXISTING_POST_RECORD: '같은 회차 태그 원장이 이미 있어 중단', PLAN_CHANGED: '승인 후 내용 변경으로 중단', LOCK_UNAVAILABLE: '작업 잠금 확인 불가',
  CONTAINERS_EXPIRED: 'Meta 컨테이너 만료 (다시 생성)', NOT_PUBLISHED_AFTER_SLOT: '게시 시각이 지났는데 게시가 확인되지 않음',
  MEDIA_PINNED: '게시 완료 (상품 태그는 별도 진행)', REGISTERED: '게시 완료 (상품 태그는 별도 진행)',
  TAGS_DONE: '상품 태그 등록 완료', TAGS_REVIEW: '상품 태그 확인 필요'
};
export const ALERT_STATES = new Set(Object.keys(STATE_KO));
const kst = iso => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(5, 16).replace('-', '/').replace('T', ' ');

export function alertText(folder, slotIso, value) {
  const lines = [`[SAMPLAS NEW ARRIVALS] ${folder}`, `게시 예정 ${kst(slotIso)} KST`, `상태: ${STATE_KO[value.state] ?? value.state}`];
  if (value.step) lines.push(`단계: ${value.step}`);
  if (value.reason) lines.push(`사유: ${value.reason}`);
  for (const p of (value.products ?? value.firstFailure?.products ?? []).slice(0, 10)) lines.push(`상품 ${p.productNo ?? '-'} (${p.order ?? '-'}번째): ${(p.reasons ?? []).join(', ') || p.status || ''}`);
  if (value.firstFailure && value.firstFailure.at !== value.updatedAt) lines.push(`최초 실패 ${kst(value.firstFailure.at)} ${value.firstFailure.state} ${value.firstFailure.reason ?? ''}`.trim());
  if (value.tags) lines.push(`태그 ${value.tags.verified ?? '?'}/${value.tags.planned ?? '?'} 확인${value.tags.excluded ? ` · 제외 ${value.tags.excluded}` : ''}`);
  if (value.mediaId) lines.push(`게시 ID ${value.mediaId}`);
  return lines.join('\n');
}

// Product tag result of one new-arrivals tag run (Render newArrivalsTick), separate from the publish alert.
export function tagAlertFor(run) {
  const rec = run?.record, tags = rec?.tags;
  if (!/^NEW-ARRIVALS-\d{8}$/.test(run?.folderName ?? '') || !rec?.slotIso || run.step !== 'tags' || !tags?.state) return null;
  const done = tags.state === 'TAG_VERIFIED';
  if (!done && !['TAG_REVIEW_REQUIRED', 'POST_OUTCOME_UNKNOWN'].includes(tags.state)) return null;
  const state = done ? 'TAGS_DONE' : 'TAGS_REVIEW';
  return { folder: run.folderName, slotIso: rec.slotIso, key: `${rec.publish?.mediaId ?? rec.slotIso}:tags:${state}`,
    value: { state, reason: done ? null : tags.reason ?? tags.state, updatedAt: new Date().toISOString(), mediaId: rec.publish?.mediaId,
      tags: { verified: tags.counts?.verified, planned: tags.counts?.planned, excluded: tags.counts?.excluded } } };
}

export function telegramAlerts({ token, chatId, dir, fetchImpl = fetch, log = console }) {
  if (!token || !chatId) return null;
  return async function notify({ folder, slotIso, key, value }) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const marker = join(dir, folder + '.' + createHash('sha256').update(key).digest('hex').slice(0, 16) + '.sent');
    try { await writeFile(marker, JSON.stringify({ key, at: new Date().toISOString() }), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code === 'EEXIST') return false; throw error; }
    try {
      const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ chat_id: chatId, text: alertText(folder, slotIso, value), disable_web_page_preview: true })
      });
      if (!response.ok) log.error(`[NEW_ARRIVALS_API] alert not delivered ${folder} ${value.state} HTTP ${response.status}`);
      return response.ok;
    } catch {
      log.error(`[NEW_ARRIVALS_API] alert not delivered ${folder} ${value.state} network`);
      return false;
    }
  };
}
