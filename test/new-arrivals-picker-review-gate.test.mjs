import test from 'node:test';
import assert from 'node:assert/strict';
const observers = [];
globalThis.MutationObserver = class { constructor(cb) { this.cb = cb; } observe(target, opts) { observers.push({ cb: this.cb, target, opts }); } };
const el = (id) => ({ id, dataset: {}, listeners: {}, textContent: '', disabled: false, children: [],
  after(x) { this.next = x; }, replaceChildren(...x) { this.children = x; }, removeAttribute() {}, closest() { return null; }, append(...x) { this.children.push(...x); },
  addEventListener(t, f) { this.listeners[t] = f; }, setAttribute() {}, style: {} });
const nodes = { saveBtn: el('saveBtn'), review: el('review'), movePanel: el('movePanel') };
const created = [];
globalThis.document = { head: { append() {} }, getElementById: (id) => nodes[id], createElement: (t) => { const e = el(t); created.push(e); return e; } };
globalThis.setInterval = () => 0;
globalThis.confirm = () => true;
const contexts = {};
let posts = 0;
globalThis.fetch = async (url, init) => {
  if (init?.method === 'POST') { posts++; return new Response('{}', { status: 409 }); }
  const folder = new URL(url, 'http://x').searchParams.get('folder');
  return new Response(JSON.stringify(contexts[folder]), { status: 200 });
};
const mutate = async (target, attributeName) => {
  for (const o of observers.filter((o) => o.target === target)) o.cb([{ attributeName }]);
  await new Promise((r) => setTimeout(r, 20));
};
await import('../integrations/new-arrivals/picker-publication-review.mjs');
const [group, , identity, caption, button, , output] = created;
const review = nodes.review;
const ctx = (id, slotIso) => { contexts['NEW-ARRIVALS-' + id] = { folderName: 'NEW-ARRIVALS-' + id, slotIso, caption: 'NEW ARRIVALS | 26AW', captionSource: 'template' }; };

test('API group sits after the schedule panel', () => { assert.equal(nodes.movePanel.next, group); });

test('approval enabled only for the selected episode at its scheduled future slot', async () => {
  ctx('20991210', '2099-12-10T20:00:00+09:00'); ctx('20991209', '2099-12-09T20:00:00+09:00'); ctx('20261209', '2026-12-09T20:00:00+09:00');
  Object.assign(review.dataset, { episode: '20991210', slot: '2099-12-10T20:00:00+09:00', pending: '0' });
  await mutate(review, 'data-episode');
  assert.equal(button.disabled, false);
  assert.match(identity.textContent, /NEW-ARRIVALS-20991210 · 게시 2099-12-10 20:00 KST · READY\/NEW-ARRIVALS-20991210/);
  // Typed a new date but did not apply it.
  review.dataset.pending = '1'; await mutate(review, 'data-pending');
  assert.equal(button.disabled, true); assert.match(output.textContent, /적용되지 않아/);
  review.dataset.pending = '0'; await mutate(review, 'data-pending');
  assert.equal(button.disabled, false); assert.equal(output.textContent, '');
  // READY slot differs from the episode schedule (time changed, READY not re-saved).
  review.dataset.slot = '2099-12-10T21:00:00+09:00'; await mutate(review, 'data-slot');
  assert.equal(button.disabled, true); assert.match(output.textContent, /READY 게시 시각/);
  // Past slot.
  Object.assign(review.dataset, { episode: '20261209', slot: '2026-12-09T20:00:00+09:00' });
  await mutate(review, 'data-episode');
  assert.equal(button.disabled, true); assert.match(output.textContent, /지났거나/);
  // Clicking a disabled-by-gate plan sends nothing.
  await button.listeners.click(); assert.equal(posts, 0);
  // Switch back to the moved episode: target follows the selection.
  Object.assign(review.dataset, { episode: '20991210', slot: '2099-12-10T20:00:00+09:00' });
  await mutate(review, 'data-episode');
  assert.equal(button.disabled, false); assert.match(identity.textContent, /20991210/);
});
