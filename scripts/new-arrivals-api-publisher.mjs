import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveMedia } from './instagram-product-tags.mjs';
import { getDropboxTemporaryLink } from './veil-found-publisher.mjs';
import { captionSha256, createPostStore, findPublishedMedia, newPostRecord } from './instagram-product-tag-runner.mjs';

const episodePattern = /^NEW-ARRIVALS-\d{8}$/;
const idPattern = /^\d+$/;
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const normalizeSlot = value => new Date(value).toISOString();
const read = async file => {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};

export function dropboxImageLinks(readyRoot, getAccessToken, fetchImpl) {
  return async (folder, file, expectedHash) => {
    if (!episodePattern.test(folder) || !/^assets\/\d{2}\.jpg$/.test(file)) throw new Error('INVALID_ASSET_PATH');
    const link = await getDropboxTemporaryLink(`${readyRoot}/${folder}/${file}`, { accessToken: await getAccessToken(), fetchImpl });
    const url = new URL(link);
    if (url.protocol !== 'https:' || url.username || url.password ||
        !/(^|\.)dropbox(?:usercontent)?\.com$/i.test(url.hostname)) throw Error('INVALID_IMAGE_URL');
    if (expectedHash) {
      const result = await fetchImpl(url, { redirect:'error', signal:AbortSignal.timeout(25_000) });
      if (!result.ok || !result.body) throw Error('IMAGE_LINK_UNAVAILABLE');
      const reader=result.body.getReader(), digest=createHash('sha256');
      let size=0;
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>8*1024*1024){await reader.cancel();throw Error('IMAGE_LINK_TOO_LARGE');}
        digest.update(value);
      }
      if(digest.digest('hex')!==expectedHash)throw Error('IMAGE_LINK_SOURCE_CHANGED');
    }
    return link;
  };
}

export function validatePublication(plan, maxSlides) {
  if (!episodePattern.test(plan.folderName) || plan.manifest?.folderName !== plan.folderName ||
      !Number.isInteger(maxSlides) || maxSlides > 20) throw new Error('INVALID_PUBLICATION');
  const items = plan.manifest.items ?? [], mappings = plan.mappingProposal?.mappings ?? [];
  if (items.length < 2 || items.length > maxSlides || mappings.length !== items.length - 1 ||
      items[0].id !== 'na-grid-cover' || items.some((item,i) => item.order !== i+1 ||
        item.savedAsset !== `assets/${String(i+1).padStart(2,'0')}.jpg`) ||
      plan.revisions?.length !== items.length || plan.revisions.some(value => typeof value !== 'string' || !value) ||
      mappings.some((row,i) => row.slideIndex !== i+2 || row.savedAsset !== items[i+1].savedAsset || row.reviewRequired !== false)) {
    throw new Error('INVALID_MANIFEST_OR_MAPPING');
  }
  const { ok, record } = newPostRecord({ ...plan, slideCount: items.length });
  if (!ok) throw new Error('INVALID_TAG_RECORD');
  const approval = plan.approval ?? {};
  if (approval.attested !== true || approval.folderName !== plan.folderName ||
      normalizeSlot(approval.slotIso) !== record.slotIso ||
      approval.captionSha256 !== captionSha256(plan.caption) ||
      approval.proposalSha256 !== sha(plan.mappingProposal) || approval.required !== mappings.length ||
      approval.ready !== mappings.length) throw new Error('APPROVAL_MISMATCH');
  return { record, items, identity: sha([record, items, plan.revisions]) };
}

export function apiPublisher({ stateRoot, graph, expected, linkFor, sourceCurrent, approveCurrent, postStore,
  maxSlides, now = Date.now, recoverPublishedId = async () => null, withJobLock }) {
  if (typeof sourceCurrent !== 'function' || typeof approveCurrent !== 'function') throw new Error('LIVE_GATES_REQUIRED');
  const asResult = value => value && typeof value === 'object' ? value : { ok: Boolean(value) };
  // Source (READY + live stock) then approval (+ duplicate); the first failure carries its reason and timings.
  const gates = async plan => {
    const source = asResult(await sourceCurrent(plan));
    if (!source.ok) return { ...source, reason: source.reason ?? 'source_changed' };
    const approval = asResult(await approveCurrent(plan));
    return approval.ok ? { ok: true, ms: source.ms } : { ...approval, reason: approval.reason ?? 'approval_changed', ms: source.ms };
  };
  return async function tick(plan, { allowPublish = false, allowPrepare = false } = {}) {
    const { record, items, identity } = validatePublication(plan, maxSlides);
    const dir = join(stateRoot, record.folderName);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, 'job.json');
    const lock = withJobLock ?? createPostStore(dir).withTagLock;
    const result = await lock(async () => {
      let job = await read(path) ?? { identity, children: [], state: 'PREPARING' };
      if (job.identity !== identity) throw new Error('EPISODE_CONTENT_CHANGED');
      const save = async change => {
        job = { ...job, ...change };
        const tmp = path + '.' + randomUUID();
        await writeFile(tmp, JSON.stringify(job), { flag: 'wx', mode: 0o600, flush: true });
        await rename(tmp,path);
        const directory=await open(dir,'r');
        try { await directory.sync(); } finally { await directory.close(); }
      };
      const account = await graph.get(expected.igUserId, { fields: 'id,username' });
      if (String(account.id) !== expected.igUserId || account.username !== expected.username) throw new Error('WRONG_ACCOUNT');
      const existing = await postStore.get(record.folderName);
      if (existing && (!job.mediaId || existing.apiPublication?.mediaId !== job.mediaId)) return { state: 'EXISTING_POST_RECORD' };

      if (job.state === 'PUBLISHING' || job.state === 'PUBLISH_OUTCOME_UNKNOWN') {
        // Recover only with definitive evidence tying the published media to this parent container.
        const recovered = await recoverPublishedId(job.parent, record, identity);
        if (!idPattern.test(recovered ?? '')) return { state: 'PUBLISH_OUTCOME_UNKNOWN' };
        const found=await findPublishedMedia(graph,{...record,publish:{state:'PUBLISHED',mediaId:recovered}},{now:now(),expected});
        if(found.state!=='PUBLISHED')return {state:'PUBLISH_OUTCOME_UNKNOWN'};
        await save({ state: 'MEDIA_PINNED', mediaId: recovered });
      }
      if (!job.mediaId) {
        const time = now(), slot = Date.parse(record.slotIso);
        if ((!allowPublish && !allowPrepare) || time < slot - 15 * 60_000 || time > slot + 10 * 60_000) return { state: 'NOT_DUE_OR_DISABLED' };
        const status = async id => (await graph.get(id, { fields: 'status_code' })).status_code;
        if (job.state !== 'CONTAINERS_READY') {
          // Preparation: READY, live stock and approval are checked once per tick only until the containers exist.
          const gate = await gates(plan);
          if (!gate.ok) return { state: 'SOURCE_OR_APPROVAL_CHANGED', step: 'prepare', ...gate };
          const tracked = [...job.children, ...(job.parent ? [job.parent] : [])];
          for (const id of tracked) {
            const code = await status(id);
            if (code === 'EXPIRED' || code === 'ERROR') {
              // No publish request has been attempted for this generation.
              await save({ state: 'PREPARING', children: [], parent: null });
              break;
            }
          }
          for (const item of items.slice(job.children.length)) {
            const url = await linkFor(record.folderName, item.savedAsset, plan.revisions[item.order-1]);
            if (new URL(url).protocol !== 'https:') throw new Error('INVALID_IMAGE_URL');
            const child = await graph.post(`${expected.igUserId}/media`, { image_url: url, is_carousel_item: true });
            if (!idPattern.test(child?.id ?? '')) throw new Error('CHILD_ID_MISSING');
            await save({ children: [...job.children, String(child.id)] });
          }
          for (const id of job.children) if (await status(id) !== 'FINISHED') return { state: 'WAITING_FOR_CHILDREN', step: 'containers' };
          if (!job.parent) {
            const parent = await graph.post(`${expected.igUserId}/media`, {
              media_type: 'CAROUSEL', caption: plan.caption, children: job.children.join(',')
            });
            if (!idPattern.test(parent?.id ?? '')) throw new Error('PARENT_ID_MISSING');
            await save({ parent: String(parent.id), state: 'PARENT_CREATED' });
          }
          if (await status(job.parent) !== 'FINISHED') return { state: 'WAITING_FOR_PARENT', step: 'containers' };
          await save({ state: 'CONTAINERS_READY', preparedAt: new Date(now()).toISOString() });
        } else {
          // Containers are ready: until the slot only the parent is polled (one Graph read per tick), no stock re-check.
          const code = await status(job.parent);
          if (code === 'EXPIRED' || code === 'ERROR') {
            await save({ state: 'PREPARING', children: [], parent: null });
            return { state: 'CONTAINERS_EXPIRED', step: 'containers', reason: code.toLowerCase() };
          }
          if (code !== 'FINISHED') return { state: 'WAITING_FOR_PARENT', step: 'containers' };
        }
        if (!allowPublish || now() < slot) return { state: 'READY_TO_PUBLISH' };
        // Publish gate: READY, live stock (any product not sellable stops the whole post), approval, duplicate, time.
        const gate = await gates(plan);
        if (!gate.ok) return { state: 'SLOT_OR_APPROVAL_CHANGED', step: 'publish', ...gate };
        if (await postStore.get(record.folderName)) return { state: 'SLOT_OR_APPROVAL_CHANGED', step: 'publish', reason: 'tag_record_exists' };
        if (now() > slot + 10 * 60_000) return { state: 'SLOT_OR_APPROVAL_CHANGED', step: 'publish', reason: 'window_closed_during_checks', ms: gate.ms };
        await save({ state: 'PUBLISHING' });
        try {
          const response = await graph.post(`${expected.igUserId}/media_publish`, { creation_id: job.parent });
          if (!idPattern.test(response?.id ?? '')) throw new Error('PUBLISHED_ID_MISSING');
          await save({ state: 'MEDIA_PINNED', mediaId: String(response.id) });
        } catch {
          await save({ state: 'PUBLISH_OUTCOME_UNKNOWN' });
          return { state: 'PUBLISH_OUTCOME_UNKNOWN', step: 'publish' };
        }
      }
      const published = await findPublishedMedia(graph, { ...record, apiPublication:{mediaId:job.mediaId}, publish: { state: "PUBLISHED", mediaId: job.mediaId } }, { now: now(), expected });
      // Every result after media_publish carries the Meta media ID: the Picker shows "published" only from it.
      if (published.state !== 'PUBLISHED') return { state: 'MEDIA_PINNED', mediaId: job.mediaId, reason: published.reason ?? published.state };
      const media = await resolveMedia(graph,job.mediaId,plan.manifest,expected);
      const childIds = media.slides?.map(slide=>String(slide.mediaId));
      if(!media.ok || JSON.stringify(childIds)!==JSON.stringify(published.childIds)) {
        return {state:'MEDIA_PINNED',mediaId:job.mediaId,reason:'PUBLISHED_CHILD_ORDER_UNVERIFIED'};
      }
      const apiPublication = {mediaId:job.mediaId, childIds};
      // The store must implement a create-or-match operation using the same lock as ordinary registration.
      await postStore.createOrMatch({ ...record, apiPublication, publish: published });
      const pinned = await postStore.get(record.folderName);
      if(pinned?.apiPublication?.mediaId!==job.mediaId) return {state:'MEDIA_PINNED',mediaId:job.mediaId,reason:'TAG_RECORD_NOT_CONFIRMED'};
      await save({ state: 'REGISTERED' });
      return { state: job.state, mediaId: job.mediaId };
    });
    if (result?.error === 'tag_lock_busy') return {state:'LOCKED'};
    if (result?.error === 'tag_lock_unavailable') return {state:'LOCK_UNAVAILABLE'};
    return result;
  };
}
