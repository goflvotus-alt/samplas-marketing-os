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
  tagService, expected, prepare, withJobLock, validateChromeClaim, alert, fetchImpl = fetch, now = Date.now }) {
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
  // Gates return {ok, reason, products, ms}: the first failing check is kept in the publish history.
  const timed=async fn=>{const t=performance.now();const value=await fn();return [value,Math.round(performance.now()-t)];};
  const sourceCurrent=async plan=>{
    const [ready,readyMs]=await timed(()=>checkReadyRevisions(plan));
    if(!ready)return {ok:false,reason:'ready_changed',ms:{ready:readyMs}};
    const [raw,stockMs]=await timed(()=>checkLiveStock(plan));
    const stock=raw&&typeof raw==='object'?raw:{ok:Boolean(raw),...(raw?{}:{reason:'product_not_ready'})};
    return {...stock,ms:{ready:readyMs,stock:stockMs}};
  };
  // Read under the job lock on every tick: a scheduler that loaded a plan before it was superseded stops here.
  const storedIdentity=folder=>loadPlan(folder).then(p=>validatePublication(p,MAX_SLIDES).identity).catch(()=>null);
  const approveCurrent=async plan=>{
    const {identity}=validatePublication(plan,MAX_SLIDES);
    if(await storedIdentity(plan.folderName)!==identity||!await validate(plan,identity))return {ok:false,reason:'approval_changed'};
    const duplicate=await checkDuplicate(plan);
    return duplicate==='CLEAR'?{ok:true}:{ok:false,reason:'duplicate_'+String(duplicate).toLowerCase()};
  };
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
      const files = [...['.request','.status','.owner'].map(s=>[join(root,'queue',folder+s+'.json'),'queue'+s+'.json']),
        [join(jobDir,'job.json'),'job.json'], [join(root,'approvals',folder+'.json'),'approval.json']];
      const present = [];
      for (const [from,name] of files) if (await readFile(from).then(()=>true,error=>error.code==='ENOENT'?false:Promise.reject(error))) present.push([from,name]);
      if (!present.length) return {ok:true,moved:0};
      const aside = join(root,'superseded',folder+'-'+new Date(now()).toISOString().replace(/[:.]/g,''));
      await mkdir(aside,{recursive:true,mode:0o700});
      for (const [from,name] of present) await rename(from,join(aside,name));
      return {ok:true,moved:present.length};
    });
    if (result?.ok !== true) throw Error('APPROVAL_LOCKED');
  }
  const service = publicationService({root:join(root,'queue'),loadPlan,validate,tick,authorize,enabled,now,preparePlan,validateChromeClaim,alert});
  // Tag pre-check gate for /api/instagram-product-tags/run (mode preflight). An attestation for an episode the API
  // already holds is accepted only as an explicit Picker re-approval: the earlier approval and queue entry are
  // moved aside first (refused once publishing may have started). Anything else keeps api_publication_claimed.
  async function preflightGate(body) {
    const folder = body?.proposal?.folderName ?? '';
    if (body?.attest !== true || !episode.test(folder)) return null;
    if (!await service.record(folder) && (await service.owner(folder))?.owner !== 'api') return null;
    if (body.reapprove !== true) return 'api_publication_claimed';
    try { await supersede(folder); return null; } catch { return 'api_publication_locked'; }
  }
  return {...service, preflightGate};
}
