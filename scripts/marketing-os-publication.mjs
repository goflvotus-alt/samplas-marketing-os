import { randomUUID } from 'node:crypto';
import { readFile, mkdir, link, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { publicationService } from './publication-service.mjs';
import { apiPublisher, dropboxImageLinks, validatePublication } from './new-arrivals-api-publisher.mjs';
import { graphPublishingClient } from './graph-publishing-client.mjs';

const episode = /^NEW-ARRIVALS-\d{8}$/;

// Composition point for the existing Marketing OS server. All approval and credential
// providers are private server adapters. The request endpoint accepts no plan or token.
export function marketingOsPublication({ workDir, version, enabled, authorize, getPageToken, getDropboxToken,
  readyRoot, checkReadyRevisions, checkFreshApproval, checkLiveStock, checkDuplicate,
  tagService, expected, prepare, fetchImpl = fetch, now = Date.now }) {
  const root = join(workDir,'new-arrivals-api');
  const loadPlan = async folder => {
    if(!episode.test(folder)) throw Error('INVALID_EPISODE');
    const plan=JSON.parse(await readFile(join(root,'approvals',folder+'.json'),'utf8'));
    if(plan.folderName!==folder)throw Error('WRONG_EPISODE');
    return plan;
  };
  const graph=graphPublishingClient({version,getToken:getPageToken,fetchImpl});
  const validate=async (plan,proof)=>{
    const { identity } = validatePublication(plan,19);
    return identity===proof && await checkFreshApproval(plan);
  };
  const sourceCurrent=async plan=>await checkReadyRevisions(plan) && await checkLiveStock(plan);
  const approveCurrent=async plan=>await validate(plan,validatePublication(plan,19).identity) &&
    (await checkDuplicate(plan))==='CLEAR';
  const tick=apiPublisher({
    stateRoot:join(root,'jobs'), graph,expected, now,maxSlides:19,
    linkFor:dropboxImageLinks(readyRoot,getDropboxToken,fetchImpl),
    sourceCurrent,approveCurrent,
    postStore:{get:tagService.get,createOrMatch:tagService.createOrMatch}
  });
  async function preparePlan(input) {
    if (!episode.test(input?.folderName ?? '') || !Number.isFinite(Date.parse(input.slotIso))) throw Error('INVALID_PUBLICATION');
    const plan = await prepare(input);
    const {identity} = validatePublication(plan, 19);
    if (!await validate(plan, identity)) throw Error('APPROVAL_NOT_CURRENT');
    const directory = join(root, 'approvals');
    await mkdir(directory, { recursive:true, mode:0o700 });
    const destination = join(directory, plan.folderName+'.json');
    const temp = destination+'.'+randomUUID();
    await writeFile(temp, JSON.stringify(plan), {flag:'wx', mode:0o600, flush:true});
    try { await link(temp,destination); }
    catch(error) { if(error.code!=='EEXIST')throw error; }
    finally { await unlink(temp); }
    if(validatePublication(await loadPlan(plan.folderName),19).identity!==identity)throw Error('PLAN_ALREADY_PREPARED');
    return {folderName:plan.folderName,slotIso:plan.slotIso,approvalHash:identity};
  }
  return publicationService({root:join(root,'queue'),loadPlan,validate,tick,authorize,enabled,now,preparePlan});
}
