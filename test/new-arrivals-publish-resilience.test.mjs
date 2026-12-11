// Regression for the 2026-12-10 20:00 KST NEW ARRIVALS API post: containers were FINISHED at 19:48, the publish
// gate kept failing after 19:55 and the post ended SLOT_MISSED with no reason, no history and no alert.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile, readdir } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { marketingOsPublication } from '../scripts/marketing-os-publication.mjs';
import { validatePublication } from '../scripts/new-arrivals-api-publisher.mjs';
import { graphPublishingClient } from '../scripts/graph-publishing-client.mjs';
import { createGraphClient } from '../scripts/instagram-product-tags.mjs';
import { telegramAlerts, alertText, tagAlertFor } from '../scripts/publication-alerts.mjs';
import { publicationInputs } from '../scripts/new-arrivals-publication-input.mjs';
import { preflightProposal } from '../scripts/instagram-scheduled-mapping.mjs';
import { captionSha256 } from '../scripts/instagram-product-tag-runner.mjs';

const name = 'NEW-ARRIVALS-20261210', slot = '2026-12-10T11:00:00.000Z', moment = Date.parse(slot);
const sha = text => createHash('sha256').update(text).digest('hex');
const quiet = { info() {}, error() {} };

async function rig(t, { stock = () => ({ ok: true }), hang = () => false, alertImpl = null } = {}) {
  const held = [];
  const root = await mkdtemp(join(tmpdir(), 'na-resilience-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const approvals = join(root, 'new-arrivals-api', 'approvals'); await mkdir(approvals, { recursive: true });
  const items = Array.from({ length: 20 }, (_, i) => ({ id: i ? 'item' + i : 'na-grid-cover', order: i + 1, savedAsset: 'assets/' + String(i + 1).padStart(2, '0') + '.jpg' }));
  const mappings = items.slice(1).map(x => ({ slideIndex: x.order, savedAsset: x.savedAsset, productNo: 15953 + x.order, x: .3, y: .4, reviewRequired: false, evidence: 'fixture' }));
  const proposal = { schemaVersion: 1, folderName: name, brand: 'NEW ARRIVALS', preparedBy: 'fixture', mappings };
  const plan = { folderName: name, slotIso: slot, caption: 'fixture', manifest: { folderName: name, items }, mappingProposal: proposal, revisions: items.map(() => sha('img')),
    approval: { folderName: name, slotIso: slot, attested: true, required: 19, ready: 19, captionSha256: sha('fixture'), proposalSha256: sha(JSON.stringify(proposal)) } };
  await writeFile(join(approvals, name + '.json'), JSON.stringify(plan));
  let time = moment - 16 * 60_000, seq = 500, published = false, locked = false;
  const n = { stock: 0, ready: 0, creates: 0, publishes: 0, graphGets: 0 };
  const alerts = [], logs = [];
  const response = (x, status = 200) => new Response(JSON.stringify(x), { status });
  const options = {
    withJobLock: async op => { if (locked) return { ok: false, error: 'tag_lock_busy' }; locked = true; try { return await op(); } finally { locked = false; } },
    workDir: root, version: 'v25.0', enabled: () => true, authorize: req => req.authorized === true, now: () => time,
    getPageToken: async () => 'fixture', getDropboxToken: async () => 'fixture', readyRoot: '/READY',
    expected: { igUserId: '100', username: 'samplaskr' }, validateChromeClaim: async () => true,
    checkReadyRevisions: async () => { n.ready++; return true; }, checkFreshApproval: async () => true,
    checkLiveStock: async () => { n.stock++; if (hang(time)) return new Promise(resolve => held.push(resolve)); return stock(time); },
    checkDuplicate: async () => 'CLEAR', tagService: { get: async () => null, createOrMatch: async () => {} },
    alert: alertImpl ?? (async a => { if (!alerts.some(x => x.key === a.key)) alerts.push(a); }),
    fetchImpl: async (raw, init) => {
      const u = new URL(raw), p = u.pathname;
      if (p.endsWith('/get_temporary_link')) return response({ link: 'https://test.dropboxusercontent.com/' + JSON.parse(init.body).path });
      if (u.hostname === 'test.dropboxusercontent.com') return new Response('img');
      if (p.endsWith('/media_publish')) { n.publishes++; published = true; return response({ id: '777' }); }
      if (p.endsWith('/media') && init.method === 'POST') { n.creates++; return response({ id: String(++seq) }); }
      n.graphGets++;
      if (p.endsWith('/100')) return response({ id: '100', username: 'samplaskr' });
      return response({ status_code: 'FINISHED' });
    }
  };
  const service = marketingOsPublication(options);
  const req = { folderName: name, slotIso: slot, approvalHash: validatePublication(plan, 20).identity, approve: true, exclusiveApiOwner: true };
  await service.handle({ req: { method: 'POST', authorized: true }, url: new URL('https://x.invalid/api/new-arrivals/publications?folder=' + name), readBody: async () => req, reply: () => {} });
  const queue = join(root, 'new-arrivals-api', 'queue');
  return {
    service, n, alerts, logs, release: () => held.splice(0).forEach(done => done({ ok: false, reason: 'test_released' })), at: iso => { time = Date.parse(iso); }, advance: ms => { time += ms; }, now: () => time,
    status: async () => JSON.parse(await readFile(join(queue, name + '.status.json'), 'utf8')),
    history: async () => (await readFile(join(queue, name + '.history.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse),
    job: async () => JSON.parse(await readFile(join(root, 'new-arrivals-api', 'jobs', name, 'job.json'), 'utf8'))
  };
}
// One scheduler check every 15 s from `from` to `to` (both KST clock strings on 2026-12-10).
const kst = hm => `2026-12-10T${hm}:00+09:00`;
async function run(r, from, to) { r.at(kst(from)); while (r.now() <= Date.parse(kst(to))) { await r.service.check(); r.advance(15_000); } }
const blockedAfter = cutoff => time => time >= Date.parse(kst(cutoff))
  ? { ok: false, reason: 'product_not_ready', products: [{ order: 20, productNo: 15973, status: 'CHECK_FAILED', reasons: ['candidate_check_failed', 'graph_rate_limited'] }] }
  : { ok: true };

test('12/10 replay: gate fails from 19:56 -> SLOT_MISSED keeps first failure, product, history and alerts; no publish', async t => {
  const r = await rig(t, { stock: blockedAfter('19:56') });
  await run(r, '19:45', '20:11');
  assert.equal(r.n.publishes, 0);
  assert.equal(r.n.creates, 21);
  const s = await r.status();
  assert.equal(s.state, 'SLOT_MISSED');
  assert.equal(s.firstFailure.state, 'SLOT_OR_APPROVAL_CHANGED');
  assert.equal(s.firstFailure.step, 'publish');
  assert.equal(s.firstFailure.reason, 'product_not_ready');
  assert.deepEqual(s.firstFailure.products.map(p => [p.productNo, p.reasons.at(-1)]), [[15973, 'graph_rate_limited']]);
  assert.equal(Date.parse(s.firstFailure.at), Date.parse(kst('20:00')));
  const h = await r.history();
  assert.deepEqual([...new Set(h.map(x => x.state))], ['READY_TO_PUBLISH', 'SLOT_OR_APPROVAL_CHANGED', 'SLOT_MISSED']);
  assert.ok(h.length <= 4, 'history records changes only, not every tick');
  const failLine = h.find(x => x.state === 'SLOT_OR_APPROVAL_CHANGED');
  assert.equal(failLine.reason, 'product_not_ready');
  assert.deepEqual(failLine.products.map(p => p.productNo), [15973]);
  const missedLine = h.find(x => x.state === 'SLOT_MISSED');
  assert.equal(missedLine.cause.reason, 'product_not_ready');
  assert.deepEqual(missedLine.cause.products.map(p => p.productNo), [15973]);
  const keys = r.alerts.map(a => a.value.state);
  assert.deepEqual(keys.sort(), ['NOT_PUBLISHED_AFTER_SLOT', 'SLOT_MISSED', 'SLOT_OR_APPROVAL_CHANGED'].sort());
  assert.match(alertText(name, slot, r.alerts.find(a => a.value.state === 'SLOT_MISSED').value), /15973/);
});

test('stock and READY are checked at preparation and at publish only, not on every tick in between', async t => {
  const r = await rig(t);
  await run(r, '19:45', '19:59');
  assert.equal((await r.job()).state, 'CONTAINERS_READY');
  assert.deepEqual([r.n.stock, r.n.ready], [1, 1]);
  const gets = r.n.graphGets;
  await run(r, '20:00', '20:00');
  assert.equal(r.n.publishes, 1);
  assert.deepEqual([r.n.stock, r.n.ready], [2, 2]);
  assert.ok(r.n.graphGets - gets < 10);
  assert.ok(r.alerts.some(a => a.value.state === 'MEDIA_PINNED' || a.value.state === 'REGISTERED'));
});

test('transient rate limit 20:00-20:03 recovers: publishes once at the first passing check', async t => {
  const r = await rig(t, { stock: time => time >= Date.parse(kst('20:00')) && time < Date.parse(kst('20:03')) ? blockedAfter('20:00')(time) : { ok: true } });
  await run(r, '19:45', '20:05');
  assert.equal(r.n.publishes, 1);
  assert.equal((await r.status()).firstFailure.reason, 'product_not_ready');
});

test('sold out right before publish stops the whole post (policy kept) and names the product', async t => {
  const r = await rig(t, { stock: time => time >= Date.parse(kst('20:00')) ? { ok: false, reason: 'product_not_ready', products: [{ order: 7, productNo: 15960, status: 'SOLD_OUT', reasons: ['cafe24_option_out_of_stock'] }] } : { ok: true } });
  await run(r, '19:45', '20:11');
  assert.equal(r.n.publishes, 0);
  const s = await r.status();
  assert.equal(s.state, 'SLOT_MISSED');
  assert.equal(s.firstFailure.products[0].productNo, 15960);
});

test('a hung check never runs twice at once; the watchdog alerts while it is hung', async t => {
  const r = await rig(t, { hang: time => time >= Date.parse(kst('20:00')) });
  await run(r, '19:45', '19:59');
  r.at(kst('20:00'));
  const first = r.service.check();
  const second = await r.service.check();
  assert.deepEqual(second, { skipped: true }, 'a check started in the same instant is skipped');
  for (let i = 0; i < 12; i++) { r.advance(15_000); await r.service.check(); }
  assert.equal(r.n.stock, 2, 'only the hung check is in flight');
  r.release();
  await first;
  assert.equal(r.n.publishes, 0);
  assert.ok(r.alerts.some(a => a.value.state === 'NOT_PUBLISHED_AFTER_SLOT'));
});

test('publishing client: GET retried once after network failure; POST (media_publish) never retried', async () => {
  let calls = 0;
  const flaky = async (url, init) => { calls++; if (calls === 1) throw Error('socket'); return new Response(JSON.stringify(init.method === 'GET' ? { status_code: 'FINISHED' } : { id: '1' })); };
  const g = graphPublishingClient({ version: 'v25.0', getToken: async () => 't', fetchImpl: flaky, retryDelayMs: 1 });
  assert.equal((await g.get('123', { fields: 'status_code' })).status_code, 'FINISHED');
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(g.post('100/media_publish', { creation_id: '9' }));
  assert.equal(calls, 1);
});

test('tag Graph client and publishing client stop waiting after their timeout', async () => {
  const stall = async (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const tag = createGraphClient({ getToken: async () => 't', fetchImpl: stall, timeoutMs: 20 });
  await assert.rejects(tag.get('100/media', {}));
  const pub = graphPublishingClient({ version: 'v25.0', getToken: async () => 't', fetchImpl: stall, timeoutMs: 20, retryDelayMs: 1 });
  await assert.rejects(pub.get('123', {}));
});

test('telegram alert: sent once per key, no token in the text, disabled without settings', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'na-alert-')); t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(telegramAlerts({ token: '', chatId: '', dir }), null);
  const sent = [];
  const notify = telegramAlerts({ token: 'SECRET', chatId: '42', dir, log: quiet, fetchImpl: async (url, init) => { sent.push(JSON.parse(init.body)); return new Response('{}'); } });
  const value = { state: 'SLOT_MISSED', updatedAt: slot, reason: 'product_not_ready', products: [{ order: 20, productNo: 15973, reasons: ['graph_rate_limited'] }] };
  assert.equal(await notify({ folder: name, slotIso: slot, key: 'a:SLOT_MISSED', value }), 'SENT');
  assert.equal(await notify({ folder: name, slotIso: slot, key: 'a:SLOT_MISSED', value }), 'SENT');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chat_id, '42');
  assert.doesNotMatch(sent[0].text, /SECRET/);
  assert.match(sent[0].text, /12\/10 20:00 KST[\s\S]*15973/);
  assert.equal((await readdir(dir)).length, 1);
});

test('a failing, throwing or hanging Telegram send never blocks or fails the publish', async t => {
  for (const alertImpl of [() => { throw Error('telegram down'); }, async () => { throw Error('telegram 500'); }, () => new Promise(() => {})]) {
    const r = await rig(t, { alertImpl, stock: blockedAfter('23:59') });
    await run(r, '19:45', '20:01');
    assert.equal(r.n.publishes, 1);
    assert.equal((await r.status()).state, 'MEDIA_PINNED');
  }
});

test('every approved tag product is stock-checked: 19 mappings with 18 answers is not sellable', async () => {
  const items = Array.from({ length: 20 }, (_, i) => ({ order: i + 1, savedAsset: 'assets/' + String(i + 1).padStart(2, '0') + '.jpg' }));
  const mappings = items.slice(1).map(x => ({ slideIndex: x.order, productNo: 15953 + x.order }));
  const plan = { folderName: name, slotIso: slot, caption: 'c', manifest: { folderName: name, items }, mappingProposal: { mappings } };
  const hj = v => captionSha256(JSON.stringify(v));
  const stored = { ok: true, slotIso: slot, captionSha256: captionSha256('c'), proposalSha256: hj(plan.mappingProposal), manifestSha256: hj(plan.manifest),
    checkedAt: '2026-12-10T04:00:00Z', targets: mappings.map(m => ({ order: m.slideIndex, productNo: m.productNo, productId: 'p' + m.productNo })) };
  let answered = 19, seen;
  const ports = publicationInputs({ preflightStore: { get: async () => stored }, productTags: { preflight: async input => {
    seen = input;
    const list = mappings.slice(0, answered).map(m => ({ order: m.slideIndex, productNo: m.productNo, status: 'READY', metaProductId: 'p' + m.productNo }));
    return { ok: true, ready: list.length, items: list };
  } } });
  assert.deepEqual(await ports.checkLiveStock(plan), { ok: true });
  assert.equal(seen.proposal.mappings.length, 19);
  assert.ok(seen.deadline > Date.now(), 'stock check carries a time budget');
  answered = 18;
  const short = await ports.checkLiveStock(plan);
  assert.equal(short.ok, false);
  assert.equal(short.reason, 'product_set_mismatch');
  assert.deepEqual([short.checked, short.approved, short.products.map(p => p.productNo)], [18, 19, [15973]]);
  // 19 answers but one product twice and one missing: still not the approved set.
  answered = 19;
  const swap = ports => ports;
  const dupPorts = publicationInputs({ preflightStore: { get: async () => stored }, productTags: { preflight: async () => {
    const list = mappings.map(m => ({ order: m.slideIndex, productNo: m.productNo, status: 'READY', metaProductId: 'p' + m.productNo }));
    list[18] = { ...list[17] };
    return { ok: true, ready: 19, items: list };
  } } });
  const dup = await swap(dupPorts).checkLiveStock(plan);
  assert.equal(dup.reason, 'product_set_mismatch');
  assert.deepEqual(dup.products.map(p => p.productNo), [15973]);
  assert.equal(dup.extra.length, 1);
});

test('stock check time budget: no new lookup starts after the deadline; unchecked products block', async () => {
  let clock = 0, calls = 0;
  const graph = { get: async () => { calls++; clock += 10; throw Object.assign(Error('x'), { status: 500 }); } };
  const items = Array.from({ length: 20 }, (_, i) => ({ order: i + 1, id: i ? 'i' + i : 'na-grid-cover', savedAsset: 'assets/' + String(i + 1).padStart(2, '0') + '.jpg' }));
  const mappings = items.slice(1).map(x => ({ slideIndex: x.order, savedAsset: x.savedAsset, productNo: 15953 + x.order, x: .3, y: .4, reviewRequired: false, evidence: 'f' }));
  const out = await preflightProposal({ proposal: { schemaVersion: 1, folderName: name, brand: 'NEW ARRIVALS', preparedBy: 'f', mappings }, manifest: { folderName: name, items },
    graph, getCafe24Product: async () => { calls++; return null; }, deadline: 35, clock: () => clock });
  assert.equal(out.ok, false);
  const late = out.items.filter(i => i.reasons.includes('check_deadline_exceeded'));
  assert.ok(late.length >= 15 && late.length < 19, `late ${late.length}`);
  const before = calls;
  assert.equal(out.items.length, 19);
  assert.equal(calls, before);
});

test('product tag result alerts are separate from the publish alert', () => {
  const record = { slotIso: slot, publish: { mediaId: '777' }, tags: { state: 'TAG_VERIFIED', counts: { planned: 19, verified: 19, excluded: 0 } } };
  const done = tagAlertFor({ folderName: name, step: 'tags', record });
  assert.equal(done.value.state, 'TAGS_DONE');
  assert.match(done.key, /777:tags:TAGS_DONE/);
  assert.match(alertText(name, slot, done.value), /상품 태그 등록 완료[\s\S]*19\/19/);
  const review = tagAlertFor({ folderName: name, step: 'tags', record: { ...record, tags: { state: 'TAG_REVIEW_REQUIRED', reason: 'catalog', counts: { planned: 19, verified: 17 } } } });
  assert.equal(review.value.state, 'TAGS_REVIEW');
  assert.equal(tagAlertFor({ folderName: name, step: 'new_arrivals_not_due', record }), null);
  assert.match(alertText(name, slot, { state: 'MEDIA_PINNED', updatedAt: slot, mediaId: '777' }), /게시 완료 \(상품 태그는 별도 진행\)/);
});

test('telegram delivery: FAILED retried at most 3 times 60 s apart, UNKNOWN and SENT never resent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'na-alert-')); t.after(() => rm(dir, { recursive: true, force: true }));
  let clock = 0, mode = 'fail', sends = 0;
  const notify = telegramAlerts({ token: 'T', chatId: '1', dir, log: quiet, now: () => clock, fetchImpl: async () => {
    sends++;
    if (mode === 'network') throw Error('reset');
    return new Response('{}', { status: mode === 'fail' ? 500 : 200 });
  } });
  const msg = key => ({ folder: name, slotIso: slot, key, value: { state: 'SLOT_MISSED', updatedAt: slot } });
  assert.equal(await notify(msg('k1')), 'FAILED');
  assert.equal(await notify(msg('k1')), 'FAILED');
  assert.equal(sends, 1, 'no retry inside 60 s');
  clock += 61_000; assert.equal(await notify(msg('k1')), 'FAILED');
  clock += 61_000; assert.equal(await notify(msg('k1')), 'FAILED');
  clock += 61_000; assert.equal(await notify(msg('k1')), 'FAILED');
  assert.equal(sends, 3, 'three attempts in total');
  mode = 'ok';
  assert.equal(await notify(msg('k2')), 'SENT');
  clock += 120_000; assert.equal(await notify(msg('k2')), 'SENT');
  assert.equal(sends, 4);
  mode = 'network';
  assert.equal(await notify(msg('k3')), 'UNKNOWN');
  clock += 120_000; mode = 'ok';
  assert.equal(await notify(msg('k3')), 'UNKNOWN');
  assert.equal(sends, 5, 'an unknown delivery is not resent');
  const marker = (await readdir(dir)).find(f => JSON.parse(readFileSync(join(dir, f), 'utf8')).key === 'k1');
  assert.deepEqual((({ state, attempts, status }) => ({ state, attempts, status }))(JSON.parse(readFileSync(join(dir, marker), 'utf8'))), { state: 'FAILED', attempts: 3, status: 500 });
  // A SENDING left by a restarted process is treated as UNKNOWN, not resent.
  writeFileSync(join(dir, (await readdir(dir)).find(f => JSON.parse(readFileSync(join(dir, f), 'utf8')).key === 'k2')), JSON.stringify({ key: 'k2', state: 'SENDING', attempts: 1, at: new Date(0).toISOString() }));
  assert.equal(await notify(msg('k2')), 'UNKNOWN');
  assert.equal(sends, 5);
});

test('stock budget aborts the in-flight requests themselves and ends on time', async () => {
  const aborted = [];
  const hang = async (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => { aborted.push('graph'); reject(init.signal.reason); }));
  const graph = createGraphClient({ getToken: async () => 't', fetchImpl: hang, timeoutMs: 30_000 });
  const items = Array.from({ length: 20 }, (_, i) => ({ order: i + 1, id: i ? 'i' + i : 'na-grid-cover', savedAsset: 'assets/' + String(i + 1).padStart(2, '0') + '.jpg' }));
  const mappings = items.slice(1).map(x => ({ slideIndex: x.order, savedAsset: x.savedAsset, productNo: 15953 + x.order, x: .3, y: .4, reviewRequired: false, evidence: 'f' }));
  const started = Date.now();
  const out = await preflightProposal({ proposal: { schemaVersion: 1, folderName: name, brand: 'NEW ARRIVALS', preparedBy: 'f', mappings }, manifest: { folderName: name, items },
    graph, getCafe24Product: async (no, options) => new Promise((_, reject) => options.signal.addEventListener('abort', () => { aborted.push('cafe24'); reject(options.signal.reason); })),
    deadline: Date.now() + 150 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2_000, `ended after ${elapsed} ms, not after the 30 s per-request timeout`);
  assert.ok(aborted.includes('graph'), 'the hanging Graph request was cancelled');
  assert.equal(out.ok, false);
  assert.equal(out.items.length, 19);
  assert.ok(out.items.every(i => i.status !== 'READY'));
});

test('publishing GET: first try plus at most one retry, also for network error then 5xx', async () => {
  for (const [script, expected] of [[['net', 500], 2], [[500, 500], 2], [['net', 'net'], 2], [[500, 200], 2], [[200], 1]]) {
    let calls = 0;
    const fetchImpl = async () => { const step = script[calls++]; if (step === 'net') throw Error('reset'); return new Response(JSON.stringify(step === 200 ? { status_code: 'FINISHED' } : { error: { code: 1 } }), { status: step }); };
    const g = graphPublishingClient({ version: 'v25.0', getToken: async () => 't', fetchImpl, retryDelayMs: 1 });
    const result = await g.get('123', { fields: 'status_code' }).then(x => x.status_code, e => e.message);
    assert.equal(calls, expected, JSON.stringify(script));
    assert.equal(result, script[expected - 1] === 200 ? 'FINISHED' : script[expected - 1] === 'net' ? 'reset' : 'GRAPH_REQUEST_FAILED');
  }
  let posts = 0;
  const g = graphPublishingClient({ version: 'v25.0', getToken: async () => 't', fetchImpl: async () => { posts++; return new Response('{}', { status: 500 }); }, retryDelayMs: 1 });
  await assert.rejects(g.post('100/media_publish', { creation_id: '9' }));
  assert.equal(posts, 1, 'media_publish is never retried');
});
