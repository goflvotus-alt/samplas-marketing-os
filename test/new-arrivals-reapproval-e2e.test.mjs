// Picker approval button -> Picker mount -> Render routes (same gate and handlers server.mjs uses) -> tag
// attestation store -> queue supersede -> new approval -> scheduler publish. Meta, Dropbox and Cafe24 are stubs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { marketingOsPublication } from '../scripts/marketing-os-publication.mjs';
import { publicationInputs } from '../scripts/new-arrivals-publication-input.mjs';
import { captionSha256, createPostStore } from '../scripts/instagram-product-tag-runner.mjs';
import { attachPickerPublication } from '../integrations/new-arrivals/picker-publication-mount.mjs';
import { bindPublicationApproval, publicationProgress } from '../integrations/new-arrivals/picker-publication.mjs';

const folder = 'NEW-ARRIVALS-20991210', slotIso = '2099-12-10T20:00:00+09:00', slot = Date.parse(slotIso);
const caption = 'NEW ARRIVALS | 26AW';
const sha = value => createHash('sha256').update(value).digest('hex');

async function world(t) {
  const dir = await mkdtemp(join(tmpdir(), 'na-reapproval-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const saveRoot = join(dir, 'READY'), workDir = join(dir, 'work'), episode = join(saveRoot, folder);
  const soldOut = new Set();
  let time = slot - 60 * 60_000, creates = 0, publishes = 0, published = null, record = null, sequence = 1000;
  const children = new Map();
  // Picker READY save: GRID + products in the order given; image bytes follow the product.
  const save = async products => {
    await mkdir(join(episode, 'assets'), { recursive: true });
    const items = [{ id: 'na-grid-cover', order: 1, savedAsset: 'assets/01.jpg' },
      ...products.map((productNo, i) => ({ id: 'p' + productNo, order: i + 2, savedAsset: `assets/${String(i + 2).padStart(2, '0')}.jpg` }))];
    for (const [i, item] of items.entries()) await writeFile(join(episode, item.savedAsset), i ? 'image-' + products[i - 1] : 'grid');
    await writeFile(join(episode, 'manifest.json'), JSON.stringify({ folderName: folder, items }));
    await writeFile(join(episode, 'new-arrivals.json'), JSON.stringify({ folderName: folder, slotIso, caption, cover: { season: '26AW' },
      slides: items.map((item, i) => i ? { order: item.order, productNo: products[i - 1] } : { order: 1, kind: 'grid' }) }));
  };
  const readManifest = async () => JSON.parse(await readFile(join(episode, 'manifest.json'), 'utf8'));
  const preflightStore = createPostStore(join(workDir, 'preflight'));
  const productStatus = proposal => ({ ok: true, ready: proposal.mappings.length,
    items: proposal.mappings.map(m => ({ order: m.slideIndex, productNo: m.productNo, status: soldOut.has(m.productNo) ? 'NOT_SELLABLE' : 'READY', reasons: soldOut.has(m.productNo) ? ['cafe24_option_out_of_stock'] : [], metaProductId: 'M' + m.productNo })) });
  // Same binding and revoke-first order as createProductTagService.preflight (Cafe24/catalog lookups stubbed).
  const attestingPreflight = async ({ proposal, manifest, attest, schedule }) => {
    if (!attest) return productStatus(proposal);
    const binding = { folderName: proposal.folderName, checkedAt: new Date(time).toISOString(), slotIso: new Date(schedule.slotIso).toISOString(),
      captionSha256: schedule.captionSha256, proposalSha256: captionSha256(JSON.stringify(proposal)), manifestSha256: captionSha256(JSON.stringify(manifest)) };
    await preflightStore.put({ ...binding, ok: false });
    const out = productStatus(proposal);
    await preflightStore.put({ ...binding, ok: true, targets: out.items.map(({ order, productNo, metaProductId }) => ({ order, productNo, productId: metaProductId })) });
    return { ...out, attested: true };
  };
  const feed = async () => ({ data: published ? [{ id: published, caption, timestamp: new Date(slot).toISOString() }] : [] });
  const inputs = publicationInputs({ readyRoot: '/READY', expected: { igUserId: '100' }, preflightStore,
    dropbox: { readFeedFolder: async name => ({ location: 'READY', path: '/READY/' + name, manifest: await readManifest() }),
      readFeedImage: async (_, asset) => 'data:image/jpeg;base64,' + (await readFile(join(episode, asset))).toString('base64') },
    graph: { get: feed }, productTags: { preflight: attestingPreflight } });
  const response = (x, status = 200) => new Response(JSON.stringify(x), { status });
  const api = marketingOsPublication({ workDir, version: 'v25.0', enabled: () => true, authorize: req => req.authorized === true,
    now: () => time, getPageToken: async () => 'page', getDropboxToken: async () => 'dbx', readyRoot: '/READY',
    expected: { igUserId: '100', username: 'samplaskr' }, ...inputs, validateChromeClaim: async () => true, readAttestation: folder => preflightStore.get(folder),
    tagService: { get: async () => record, createOrMatch: async r => { record = r; } },
    fetchImpl: async (raw, init) => {
      const u = new URL(raw), p = u.pathname;
      if (p.endsWith('/get_temporary_link')) return response({ link: 'https://test.dropboxusercontent.com' + JSON.parse(init.body).path });
      if (u.hostname === 'test.dropboxusercontent.com') return new Response(await readFile(join(saveRoot, decodeURIComponent(p).slice('/READY/'.length))));
      if (p.endsWith('/100')) return response({ id: '100', username: 'samplaskr' });
      if (p.endsWith('/100/media') && init.method === 'POST') {
        creates++;
        const body = JSON.parse(init.body);
        const id = String(++sequence);
        children.set(id, [].concat(body.children ?? body.image_url).join(','));
        return response({ id });
      }
      if (p.endsWith('/media_publish')) { publishes++; published = '9' + JSON.parse(init.body).creation_id; return response({ id: published }); }
      if (p.endsWith('/100/media')) return response({ data: published ? [{ id: published, caption, timestamp: new Date(slot).toISOString(),
        permalink: 'https://www.instagram.com/p/x/', media_type: 'CAROUSEL_ALBUM', children: { data: children.get(published.slice(1)).split(',').map(id => ({ id })) } }] : [] });
      if (published && p.endsWith('/' + published)) return response({ id: published, username: 'samplaskr', owner: { id: '100' }, media_type: 'CAROUSEL_ALBUM' });
      if (published && p.endsWith('/' + published + '/children')) return response({ data: children.get(published.slice(1)).split(',').map(id => ({ id, media_type: 'IMAGE' })) });
      if (published && p.endsWith('/' + published.slice(1))) return response({ status_code: 'PUBLISHED' });
      return response({ status_code: 'FINISHED' });
    } });
  // Render routes, as in server.mjs: tag pre-check behind preflightGate, then the publication handler.
  const render = async (url, init) => {
    const u = new URL(url), body = init.body ? JSON.parse(init.body) : undefined;
    if (u.pathname === '/api/instagram-product-tags/run' && body?.mode === 'preflight') {
      const blocked = await api.preflightGate(body);
      if (blocked) return response({ error: blocked }, 409);
      const out = await attestingPreflight(body);
      return response(out, !out.ok && !out.items?.length ? 400 : 200);
    }
    let result;
    await api.handle({ req: { method: init.method, authorized: true }, url: u, readBody: async () => body, reply: (c, v) => { result = response(v, c); } });
    return result;
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => render(url, init);
  t.after(() => { globalThis.fetch = realFetch; });
  // Picker server with the mount, and the Picker approval button wired to it.
  const routes = {};
  attachPickerPublication({ get: (p, ...h) => { routes.GET = h; }, post: (p, ...h) => { routes.POST = h; } }, {
    saveRoot, mosCredential: async () => ({ base: 'https://mos.invalid', auth: 'u:p' }),
    tagProposal: meta => ({ schemaVersion: 1, folderName: meta.folderName, brand: 'NEW ARRIVALS', preparedBy: 'picker',
      mappings: meta.slides.map((s, i) => s.kind === 'grid' ? { slideIndex: 1, savedAsset: 'assets/01.jpg', noTag: true, reviewRequired: false, evidence: 'GRID cover: no product tag' } :
        { slideIndex: s.order, savedAsset: `assets/${String(i + 1).padStart(2, '0')}.jpg`, productNo: s.productNo, brand: 'TAEGLOBAL', x: .5, y: .5, confidence: .95, reviewRequired: false, evidence: 'site product shot' }) })
  });
  const picker = async (url, init) => {
    const [auth, handler] = routes[init.method];
    const headers = { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' };
    const req = { method: init.method, headers, body: JSON.parse(init.body), query: {} };
    let status = 500, body;
    const res = { status(s) { status = s; return this; }, json(b) { body = b; } };
    await new Promise(next => auth(req, res, next));
    await handler(req, res, error => { body = { error: error.message }; });
    return new Response(JSON.stringify(body), { status });
  };
  const button = () => {
    const handlers = {}, el = name => ({ addEventListener: (_, f) => { handlers[name] = f; }, disabled: false });
    const output = { textContent: '' };
    bindPublicationApproval(el('approve'), el('status'), output, () => ({ folderName: folder, slotIso, caption }), async () => true, picker);
    return async () => { await handlers.approve(); return output.textContent; };
  };
  return { save, button, render, api, workDir, soldOut, at: ms => { time = ms; }, counts: () => ({ creates, publishes }), record: () => record,
    approval: async () => JSON.parse(await readFile(join(workDir, 'new-arrivals-api', 'approvals', folder + '.json'), 'utf8')) };
}

const products = Array.from({ length: 19 }, (_, i) => 16001 + i);

test('Picker re-save after approval: re-approval supersedes the queued plan and only the latest layout publishes', async t => {
  const w = await world(t);
  await w.save(products);
  assert.equal(await (w.button())(), 'QUEUED');
  w.at(slot - 10 * 60_000);
  await w.api.check();
  assert.equal(w.counts().creates, 21);
  // Sold-out swap and reorder in the Picker, then READY re-save.
  const changed = [products[1], products[0], ...products.slice(2, 18), 99001];
  await w.save(changed);
  // The Chrome path (no re-approval flag) is still refused for an API-held episode.
  const chrome = await w.render('https://mos.invalid/api/instagram-product-tags/run', { method: 'POST',
    body: JSON.stringify({ mode: 'preflight', attest: true, proposal: { folderName: folder, mappings: [] }, manifest: {} }) });
  assert.equal(chrome.status, 409);
  assert.equal((await chrome.json()).error, 'api_publication_claimed');
  assert.equal(await (w.button())(), 'QUEUED');
  const aside = await readdir(join(w.workDir, 'new-arrivals-api', 'superseded'));
  assert.equal(aside.length, 1);
  assert.ok((await readdir(join(w.workDir, 'new-arrivals-api', 'superseded', aside[0]))).includes('approval.json'));
  assert.deepEqual((await w.approval()).mappingProposal.mappings.map(m => m.productNo), changed);
  w.at(slot);
  await w.api.check(); await w.api.check();
  assert.equal(w.counts().publishes, 1);
  assert.equal(w.counts().creates, 42);
  assert.deepEqual(w.record().mappingProposal.mappings.map(m => m.productNo), changed);
  const detail = await (await w.render('https://mos.invalid/api/new-arrivals/publications?folder=' + folder + '&detail=1', { method: 'GET' })).json();
  assert.equal(detail.detail.request.slotIso, new Date(slot).toISOString());
  assert.deepEqual([detail.detail.approval.slides, detail.detail.approval.tags, detail.detail.attestation.targets], [20, 19, 19]);
  assert.deepEqual([detail.detail.job.children, detail.detail.job.parent, detail.detail.job.published], [20, true, true]);
  assert.equal(JSON.stringify(detail).includes('dropbox'), false);
  // Published: a further re-save cannot replace the approval, and nothing publishes again.
  await w.save(products);
  assert.equal(await (w.button())(), '게시 요청 미확인 · 상태 조회 필요');
  const locked = await w.render('https://mos.invalid/api/instagram-product-tags/run', { method: 'POST',
    body: JSON.stringify({ mode: 'preflight', attest: true, reapprove: true, proposal: { folderName: folder, mappings: [] }, manifest: {} }) });
  assert.equal((await locked.json()).error, 'api_publication_locked');
  assert.deepEqual((await w.approval()).mappingProposal.mappings.map(m => m.productNo), changed);
  await w.api.check();
  assert.equal(w.counts().publishes, 1);
});

test('publish outcome unknown keeps the episode locked against re-approval', async t => {
  const w = await world(t);
  await w.save(products);
  assert.equal(await (w.button())(), 'QUEUED');
  const job = join(w.workDir, 'new-arrivals-api', 'jobs', folder, 'job.json');
  await mkdir(join(w.workDir, 'new-arrivals-api', 'jobs', folder), { recursive: true });
  await writeFile(job, JSON.stringify({ identity: 'x', children: [], state: 'PUBLISH_OUTCOME_UNKNOWN', parent: '1' }));
  await w.save([...products.slice(0, 18), 99001]);
  assert.equal(await (w.button())(), '게시 요청 미확인 · 상태 조회 필요');
  assert.equal((await w.approval()).mappingProposal.mappings.at(-1).productNo, products[18]);
});

test('a failed episode shows its cause in the Picker and can be re-approved; the missed slot never publishes later', async t => {
  const w = await world(t);
  await w.save(products);
  assert.equal(await (w.button())(), 'QUEUED');
  w.at(slot - 10 * 60_000);
  await w.api.check(); await w.api.check();
  const status = async () => (await w.render('https://mos.invalid/api/new-arrivals/publications?folder=' + folder + '&detail=1', { method: 'GET' })).json();
  let body = await status();
  assert.equal(body.detail.job.state, 'CONTAINERS_READY');
  let view = publicationProgress(body);
  assert.equal(view.stages[4].status, 'done');
  assert.match(view.stages[4].text, /컨테이너 준비 완료/);
  assert.match(view.summary.scheduled, /예약 완료/);
  assert.equal(view.summary.published, '게시 전');
  // Sold out right before publishing: whole post stops; the slot passes.
  w.soldOut.add(products[18]);
  for (let m = 0; m <= 11; m++) { w.at(slot + m * 60_000); await w.api.check(); }
  assert.equal(w.counts().publishes, 0);
  body = await status();
  assert.equal(body.state, 'SLOT_MISSED');
  assert.deepEqual([body.detail.failure.firstFailure.step, body.detail.failure.firstFailure.reason], ['publish', 'product_not_ready']);
  view = publicationProgress(body);
  assert.equal(view.stages[5].status, 'fail');
  assert.match(view.stages[5].text, /원인: 게시 직전 점검 · 판매 불가 상품 있음 · 상품 16019/);
  assert.match(view.firstFailure.text, /16019\(cafe24_option_out_of_stock\)/);
  assert.ok(view.history.some(line => /게시 직전 재확인 실패 · 게시 직전 점검 · 판매 불가 상품 있음 · 상품 16019/.test(line)));
  assert.ok(view.history.some(line => /게시 시각을 놓침/.test(line)));
  assert.equal(view.summary.published, '게시 전');
  assert.equal(JSON.stringify(body).includes('caption'), false);
  // The failed episode is not locked: the Render re-approval gate accepts it and moves the old plan aside
  // (the Picker then approves the moved date or a new time; a past slot itself is refused by the Picker gate).
  const gate = await w.render('https://mos.invalid/api/instagram-product-tags/run', { method: 'POST',
    body: JSON.stringify({ mode: 'preflight', attest: true, reapprove: true, proposal: { folderName: folder, mappings: [] }, manifest: {},
      schedule: { slotIso: new Date(slot + 7 * 86400e3).toISOString(), captionSha256: 'x' } }) });
  assert.notEqual((await gate.json()).error, 'api_publication_locked');
  const aside = await readdir(join(w.workDir, 'new-arrivals-api', 'superseded'));
  assert.equal(aside.length, 1);
  assert.ok((await readdir(join(w.workDir, 'new-arrivals-api', 'superseded', aside[0]))).includes('job.json'));
  // Past its slot window the old plan still never publishes.
  await w.api.check();
  assert.equal(w.counts().publishes, 0);
});

test('UI: a transient failure right before the slot shows retrying, then the post publishes and the view recovers', async t => {
  const w = await world(t);
  await w.save(products);
  assert.equal(await (w.button())(), 'QUEUED');
  w.at(slot - 10 * 60_000);
  await w.api.check(); await w.api.check();
  const view = async () => publicationProgress(await (await w.render('https://mos.invalid/api/new-arrivals/publications?folder=' + folder + '&detail=1', { method: 'GET' })).json());
  w.soldOut.add(products[5]);
  w.at(slot); await w.api.check();
  let v = await view();
  assert.equal(v.retrying, true);
  assert.equal(v.terminal, false, 'auto refresh continues');
  assert.equal(v.published, false);
  assert.equal(v.stages[5].status, 'active');
  assert.match(v.stages[5].text, /재시도 중: .*상품 16006/);
  w.soldOut.clear();
  w.at(slot + 60_000); await w.api.check();
  assert.equal(w.counts().publishes, 1);
  v = await view();
  assert.equal(v.published, true);
  assert.equal(v.retrying, false);
  assert.equal(v.terminal, false, 'tags and UPLOADED still to come');
  assert.equal(v.stages[5].status, 'done');
  assert.equal(v.summary.published, '게시 완료');
  assert.match(v.firstFailure.text, /16006/, 'the earlier failure stays visible');
});
