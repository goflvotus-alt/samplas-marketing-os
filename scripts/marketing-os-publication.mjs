import { randomUUID } from 'node:crypto';
import { readFile, mkdir, link, unlink, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { publicationService } from './publication-service.mjs';
import { apiPublisher, dropboxImageLinks, validatePublication } from './new-arrivals-api-publisher.mjs';
import { graphPublishingClient } from './graph-publishing-client.mjs';
import { createPostStore } from './instagram-product-tag-runner.mjs';

const episode = /^NEW-ARRIVALS-\d{8}$/;
// GRID cover + up to 19 products. Graph v25.0 accepted a real 20-child carousel container (2026-12-10).
export const MAX_SLIDES = 20;
// Job states after which an approval can no longer be replaced: the post may exist.
const COMMITTED = new Set(['PUBLISHING','MEDIA_PINNED','REGISTERED','PUBLISH_OUTCOME_UNKNOWN']);

// Composition point for the existing Marketing OS server. All approval and credential
// providers are private server adapters. The request endpoint accepts no plan or token.
export function marketingOsPublication({ workDir, version, enabled, authorize, getPageToken, getDropboxToken,
  readyRoot, checkReadyRevisions, checkFreshApproval, checkLiveStock, checkDuplicate,
  tagService, expected, prepare, withJobLock, validateChromeClaim, fetchImpl = fetch, now = Date.now }) {
  const root = join(workDir,'new-arrivals-api');
  const loadPlan = async folder => {
    if(!episode.test(folder)) throw Error('INVALID_EPISODE');
    const plan=JSON.parse(await readFile(join(root,'approvals',folder+'.json'),'utf8'));
    if(plan.folderName!==folder)throw Error('WRONG_EPISODE');
    return plan;
  };
  const graph=graphPublishingClient({version,getToken:getPageToken,fetchImpl});
  const validate=async (plan,proof)=>{
    const { identity } = validatePublication(plan,MAX_SLIDES);
    return identity===proof && await checkFreshApproval(plan);
  };
  const sourceCurrent=async plan=>await checkReadyRevisions(plan) && await checkLiveStock(plan);
  const approveCurrent=async plan=>await validate(plan,validatePublication(plan,MAX_SLIDES).identity) &&
    (await checkDuplicate(plan))==='CLEAR';
  const tick=apiPublisher({
    stateRoot:join(root,'jobs'), graph,expected, now,maxSlides:MAX_SLIDES,withJobLock,
    recoverPublishedId: async (parentId, record, identity) => {
      if (!/^\d+$/.test(parentId ?? '')) return null;
      const evidence = await readFile(join(root,'recovery',record.folderName+'.json'),'utf8')
        .then(JSON.parse).catch(error=>error.code==='ENOENT'?null:Promise.reject(error));
      if (evidence?.kind!=='verified-meta-publish-response' || evidence.parentId!==parentId ||
          evidence.identity!==identity || evidence.request?.creation_id!==parentId ||
          !/^[A-Za-z0-9_-]{6,200}$/.test(evidence.traceId ?? '') ||
          !/^\d+$/.test(evidence.response?.id ?? '')) return null;
      const parent = await graph.get(parentId,{fields:'status_code'});
      if(parent.status_code!=='PUBLISHED')return null;
      return evidence.response.id;
    },
    linkFor:dropboxImageLinks(readyRoot,getDropboxToken,fetchImpl),
    sourceCurrent,approveCurrent,
    postStore:{get:tagService.get,createOrMatch:tagService.createOrMatch}
  });
  async function preparePlan(input) {
    if (!episode.test(input?.folderName ?? '') || !Number.isFinite(Date.parse(input.slotIso))) throw Error('INVALID_PUBLICATION');
    const plan = await prepare(input);
    const {identity} = validatePublication(plan, MAX_SLIDES);
    if (!await validate(plan, identity)) throw Error('APPROVAL_NOT_CURRENT');
    const directory = join(root, 'approvals');
    await mkdir(directory, { recursive:true, mode:0o700 });
    const destination = join(directory, plan.folderName+'.json');
    const previous = await loadPlan(plan.folderName).catch(error=>error.code==='ENOENT'?null:Promise.reject(error));
    if (previous && validatePublication(previous,MAX_SLIDES).identity!==identity) await supersede(plan.folderName);
    const temp = destination+'.'+randomUUID();
    await writeFile(temp, JSON.stringify(plan), {flag:'wx', mode:0o600, flush:true});
    try { await link(temp,destination); }
    catch(error) { if(error.code!=='EEXIST')throw error; }
    finally { await unlink(temp); }
    if(validatePublication(await loadPlan(plan.folderName),MAX_SLIDES).identity!==identity)throw Error('PLAN_ALREADY_PREPARED');
    return {folderName:plan.folderName,slotIso:plan.slotIso,approvalHash:identity};
  }
  // The READY episode or caption changed after an earlier approval: move that approval, its queue entry and its
  // unpublished containers aside (kept, never deleted) so the operator can approve the current version. Refused
  // once publishing may have started, while the job lock is held, or when Chrome owns the episode.
  async function supersede(folder) {
    const jobDir = join(root,'jobs',folder);
    await mkdir(jobDir,{recursive:true,mode:0o700});
    // Same lock the publisher tick holds for this episode (apiPublisher default).
    const lock = withJobLock ?? createPostStore(jobDir).withTagLock;
    const result = await lock(async () => {
      const read = path => readFile(path,'utf8').then(JSON.parse).catch(error=>error.code==='ENOENT'?null:Promise.reject(error));
      const job = await read(join(jobDir,'job.json'));
      const owner = await read(join(root,'queue',folder+'.owner.json'));
      const status = await read(join(root,'queue',folder+'.status.json'));
      if (COMMITTED.has(job?.state) || job?.mediaId || status?.state==='REGISTERED' || owner?.owner==='chrome' ||
          await tagService.get(folder)) throw Error('APPROVAL_LOCKED');
      const aside = join(root,'superseded',folder+'-'+new Date(now()).toISOString().replace(/[:.]/g,''));
      await mkdir(aside,{recursive:true,mode:0o700});
      const move = async (from,name) => rename(from,join(aside,name)).catch(error=>{if(error.code!=='ENOENT')throw error;});
      for (const suffix of ['.request','.status','.owner']) await move(join(root,'queue',folder+suffix+'.json'),'queue'+suffix+'.json');
      await move(join(jobDir,'job.json'),'job.json');
      await move(join(root,'approvals',folder+'.json'),'approval.json');
      return {ok:true};
    });
    if (result?.ok !== true) throw Error('APPROVAL_LOCKED');
  }
  return publicationService({root:join(root,'queue'),loadPlan,validate,tick,authorize,enabled,now,preparePlan,validateChromeClaim});
}
