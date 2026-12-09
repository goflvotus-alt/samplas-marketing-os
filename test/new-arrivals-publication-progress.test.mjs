import test from 'node:test';
import assert from 'node:assert/strict';
import { publicationProgress, PUBLICATION_STATE_KO } from '../integrations/new-arrivals/picker-publication.mjs';

const slot = '2026-12-10T11:00:00.000Z';
const local = { ready: { savedAt: '2026-12-09T19:06:33.132Z', slotIso: '2026-12-10T20:00:00+09:00', slides: 20 }, uploaded: null };
const statuses = view => view.stages.map(s => s.status).join(',');

test('QUEUED without Render detail: reservation shown, later stages wait, no invented counts', () => {
  const v = publicationProgress({ state: 'QUEUED', local });
  assert.equal(v.label, '예약 완료 · 게시 대기');
  assert.equal(statuses(v), 'done,done,done,done,wait,wait,wait,wait');
  assert.match(v.stages[3].text, /12\/10 20:00 게시 예약 \(아직 게시 전\)/);
  assert.match(v.stages[4].text, /Render 업데이트 후 표시/);
  assert.equal(v.published, false);
});

test('Render detail drives counts: containers, publish, tags, UPLOADED', () => {
  const detail = { request: { slotIso: slot }, approval: { slotIso: slot, slides: 20, tags: 19 },
    attestation: { ok: true, checkedAt: '2026-12-09T19:10:00Z', targets: 19 }, job: { state: 'WAITING_FOR_CHILDREN', children: 20, slides: 20, parent: false, published: false } };
  let v = publicationProgress({ state: 'NOT_DUE_OR_DISABLED', detail, local });
  assert.equal(statuses(v), 'done,done,done,done,active,wait,wait,wait');
  assert.match(v.stages[4].text, /이미지 20\/20 · 캐러셀 0\/1/);
  assert.match(v.stages[2].text, /19\/19/);
  v = publicationProgress({ state: 'REGISTERED', local: { ...local, uploaded: '20261210-200500 NEW-ARRIVALS-20261210' },
    detail: { ...detail, job: { ...detail.job, state: 'REGISTERED', parent: true, published: true }, tags: { state: 'TAG_VERIFIED', planned: 19, verified: 19, excluded: 0 } } });
  assert.equal(statuses(v), 'done,done,done,done,done,done,done,done');
  assert.equal(v.label, '게시 완료 · 보관 완료');
  assert.equal(v.terminal, true);
});

test('failures name the stage and the reason; reservation is never shown as published', () => {
  const v = publicationProgress({ state: 'PUBLISH_OUTCOME_UNKNOWN', local, detail: { request: { slotIso: slot }, job: { state: 'PUBLISH_OUTCOME_UNKNOWN', children: 20, slides: 20, parent: true, published: false } } });
  assert.equal(v.stages[5].status, 'fail');
  assert.match(v.stages[5].text, /다시 시도하지 않습니다/);
  assert.equal(v.published, false);
  const missed = publicationProgress({ state: 'SLOT_MISSED', local });
  assert.equal(missed.stages[4].status, 'fail');
  assert.match(missed.stages[4].text, /게시하지 않았습니다/);
  assert.equal(publicationProgress({ state: 'SOURCE_OR_APPROVAL_CHANGED', local }).stages[4].status, 'fail');
  for (const code of ['QUEUED', 'PUBLISHING', 'SLOT_MISSED', 'TAG_VERIFIED']) assert.match(PUBLICATION_STATE_KO[code], /[가-힣]/);
});
