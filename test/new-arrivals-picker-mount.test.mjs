import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { attachPickerPublication } from '../integrations/new-arrivals/picker-publication-mount.mjs';

const folder = 'NEW-ARRIVALS-20991210', slotIso = '2099-12-10T20:00:00+09:00';

async function picker(t, slides) {
  const saveRoot = await mkdtemp(join(tmpdir(), 'picker-mount-'));
  t.after(() => rm(saveRoot, { recursive: true, force: true }));
  await mkdir(join(saveRoot, folder));
  const items = Array.from({ length: slides }, (_, i) => ({ order: i + 1, savedAsset: `assets/${String(i + 1).padStart(2, '0')}.jpg` }));
  await writeFile(join(saveRoot, folder, 'manifest.json'), JSON.stringify({ folderName: folder, items }));
  await writeFile(join(saveRoot, folder, 'new-arrivals.json'), JSON.stringify({ folderName: folder, slotIso, cover: { season: '26AW' },
    slides: items.map((x, i) => (i ? { order: x.order, productNo: 16000 + i } : { order: 1, kind: 'grid' })) }));
  const routes = {}, calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ path: new URL(url).pathname, method: init.method, body: init.body });
    const run = new URL(url).pathname.endsWith('/run');
    return new Response(JSON.stringify(run ? { attested: true, ready: slides - 1 } : { state: 'NOT_REQUESTED' }), { status: 200 });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  attachPickerPublication({ get: (p, ...h) => { routes.GET = h; }, post: (p, ...h) => { routes.POST = h; } }, {
    saveRoot, mosCredential: async () => ({ base: 'https://mos.invalid', auth: 'u:p' }),
    tagProposal: meta => ({ folderName: meta.folderName, mappings: meta.slides.map(s => s.kind === 'grid' ? { slideIndex: 1, noTag: true } : { slideIndex: s.order, productNo: s.productNo }) })
  });
  const call = async (method, req) => {
    const [auth, handler] = routes[method];
    const headers = { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' };
    const res = { status(s) { this.code = s; return this; }, json(b) { this.body = b; } };
    await new Promise(next => auth({ method, headers, ...req }, res, next));
    await handler({ method, headers, ...req }, res, error => { res.error = error; });
    return res;
  };
  return { call, calls };
}

test('without a saved caption the Picker offers the fixed NEW ARRIVALS caption for the selected episode', async t => {
  const p = await picker(t, 20);
  const r = await p.call('GET', { query: { folder, context: '1' } });
  assert.equal(r.code, 200);
  assert.equal(r.body.folderName, folder);
  assert.equal(r.body.captionSource, 'template');
  assert.match(r.body.caption, /^NEW ARRIVALS \| 26AW\n/);
});

test('status lookup sends GET without a body; a 20-slide episode prepares with 19 tags; 21 slides are refused', async t => {
  const p = await picker(t, 20);
  assert.equal((await p.call('GET', { query: { folder } })).body.state, 'NOT_REQUESTED');
  assert.equal(p.calls.at(-1).method, 'GET');
  assert.equal(p.calls.at(-1).body, undefined);
  const ok = await p.call('POST', { body: { mode: 'prepare', folderName: folder, slotIso, caption: 'NEW ARRIVALS | 26AW' } });
  assert.equal(ok.code, 200);
  assert.equal(JSON.parse(p.calls.find(c => c.path.endsWith('/run')).body).proposal.mappings.length, 19);
  const big = await picker(t, 21);
  const refused = await big.call('POST', { body: { mode: 'prepare', folderName: folder, slotIso, caption: 'x' } });
  assert.equal(refused.error?.message, 'READY_IDENTITY_MISMATCH');
});
