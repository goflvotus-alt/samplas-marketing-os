import { appendFile, mkdir, link, open, readFile, readdir, unlink, writeFile, rename } from 'node:fs/promises';
import { ALERT_STATES } from './publication-alerts.mjs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const valid = /^NEW-ARRIVALS-\d{8}$/;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function read(path) {
  try { return JSON.parse(await readFile(path,'utf8')); }
  catch (error) { if (error.code==='ENOENT') return null; throw error; }
}

// States that mean the post did not go out (or its outcome is unknown); the first one is kept until a new approval.
const FAILED = new Set(['SOURCE_OR_APPROVAL_CHANGED','SLOT_OR_APPROVAL_CHANGED','CHECK_FAILED','SLOT_MISSED','PUBLISH_OUTCOME_UNKNOWN',
  'EXISTING_POST_RECORD','PLAN_CHANGED','LOCK_UNAVAILABLE','CONTAINERS_EXPIRED']);
const DONE = new Set(['MEDIA_PINNED','REGISTERED']);

export function publicationQueue({ root, loadPlan, validate, now=Date.now, alert=null, log=console }) {
  const file = (folder, suffix) => {
    if (!valid.test(folder)) throw Error('INVALID_EPISODE');
    return join(root,folder+suffix+'.json');
  };
  async function claim(folder, owner, identity) {
    const path=file(folder,'.owner'), tmp=path+'.'+randomUUID();
    await mkdir(root,{recursive:true,mode:0o700});
    const value={owner,identity};
    await writeFile(tmp,JSON.stringify(value),{flag:'wx',mode:0o600,flush:true});
    let created=false;
    try { await link(tmp,path); created=true; }
    catch(error) { if(error.code!=='EEXIST')throw error; }
    finally { await unlink(tmp); }
    const directory=await open(root,'r');
    try { await directory.sync(); } finally { await directory.close(); }
    const existing=await read(path);
    if(existing?.owner!==owner||existing.identity!==identity||(owner==='chrome'&&!created))throw Error('EPISODE_ALREADY_CLAIMED');
    return value;
  }
  const record = folder => read(file(folder,'.request'));
  const status = folder => read(file(folder,'.status'));
  const request = async ({folderName,slotIso,approvalHash,approve,exclusiveApiOwner}) => {
    const path=file(folderName,'.request');
    const previous=await record(folderName);
    if (previous) {
      if(previous.slotIso!==slotIso||previous.approvalHash!==approvalHash)throw Error('EPISODE_ALREADY_CLAIMED');
      return status(folderName).then(s=>s??{state:'QUEUED'});
    }
    if (approve!==true||exclusiveApiOwner!==true||!/^[a-f0-9]{64}$/.test(approvalHash)||
      !Number.isFinite(Date.parse(slotIso))||Date.parse(slotIso)<now()+5*60_000) throw Error('EXPLICIT_APPROVAL_REQUIRED');
    const plan=await loadPlan(folderName);
    if(plan.folderName!==folderName||plan.slotIso!==slotIso||
      !(await validate(plan,approvalHash)))throw Error('PLAN_NOT_APPROVED');
    await claim(folderName,'api',approvalHash);
    const entry={ folderName,slotIso,approvalHash,planHash:hash(plan) };
    await mkdir(root,{recursive:true,mode:0o700});
    const tmp=path+'.'+randomUUID();
    await writeFile(tmp,JSON.stringify(entry),{flag:'wx',mode:0o600,flush:true});
    try { await link(tmp,path); }
    catch(error) { if(error.code!=='EEXIST') throw error; }
    finally { await unlink(tmp); }
    if((await record(folderName))?.planHash!==entry.planHash)throw Error('EPISODE_ALREADY_CLAIMED');
    return {state:'QUEUED'};
  };
  async function listApprovedPlans() {
    const names=await readdir(root).catch(error=>error.code==='ENOENT'?[]:Promise.reject(error));
    const plans=[];
    for(const name of names.filter(x=>/^NEW-ARRIVALS-\d{8}\.request\.json$/.test(x))) {
      const folder=name.slice(0,-'.request.json'.length);
      const r=await record(folder), s=await status(folder);
      if (!r||s?.state==='REGISTERED'||s?.state==='PLAN_CHANGED'||s?.state==='SLOT_MISSED')continue;
      if(now()<Date.parse(r.slotIso)-15*60_000)continue;
      let plan;
      try { plan=await loadPlan(folder); } catch { continue; }
      if(hash(plan)!==r.planHash){await report(folder,{state:'PLAN_CHANGED'});continue;}
      plans.push(plan);
    }
    return plans;
  }
  // Alerts never block or fail the publisher: not awaited, every error swallowed and logged.
  const send=message=>{try{Promise.resolve(alert(message)).catch(()=>log.error(`[NEW_ARRIVALS_API] alert failed ${message.folder} ${message.value.state}`));}
    catch{log.error(`[NEW_ARRIVALS_API] alert failed ${message.folder} ${message.value.state}`);}};
  // Latest state plus the first failure (kept until a new approval) and an append-only history line whenever the
  // state, step or reason changes. Alerts go out from here, so they do not depend on the Mac.
  async function report(folder,result){
    const path=file(folder,'.status'), tmp=path+'.'+randomUUID();
    const request=await record(folder), previous=await status(folder);
    const missed=result.state==='NOT_DUE_OR_DISABLED' && request && now()>Date.parse(request.slotIso)+10*60_000;
    const at=new Date(now()).toISOString(), state=missed?'SLOT_MISSED':result.state;
    const detail={...(result.step?{step:result.step}:{}),...(result.reason?{reason:String(result.reason).slice(0,160)}:{}),
      ...(Array.isArray(result.products)&&result.products.length?{products:result.products.slice(0,20)}:{}),...(result.ms?{ms:result.ms}:{})};
    const sameApproval=previous?.approvalHash===request?.approvalHash;
    const firstFailure=(sameApproval&&previous?.firstFailure)||(FAILED.has(state)?{at,state,...detail}:undefined);
    const value={state,...(result.mediaId?{mediaId:result.mediaId}:{}),updatedAt:at,...detail,
      ...(request?{approvalHash:request.approvalHash}:{}),...(firstFailure?{firstFailure}:{})};
    await writeFile(tmp,JSON.stringify(value),{flag:'wx',mode:0o600,flush:true});
    await rename(tmp,path);
    const changed=!previous||previous.state!==state||previous.step!==detail.step||previous.reason!==detail.reason;
    if(changed){
      const cause=!detail.reason&&FAILED.has(state)&&firstFailure?{cause:{state:firstFailure.state,step:firstFailure.step,reason:firstFailure.reason,products:firstFailure.products}}:{};
      await appendFile(join(root,folder+'.history.jsonl'),JSON.stringify({at,state,...detail,...cause})+'\n',{mode:0o600});
      log.info(`[NEW_ARRIVALS_API] ${folder} ${state}${detail.step?' step='+detail.step:''}${detail.reason?' reason='+detail.reason:''}${detail.products?' products='+detail.products.map(p=>p.productNo).join(','):''}`);
    }
    if(alert&&request&&ALERT_STATES.has(state)){
      const key=[request.approvalHash,DONE.has(state)?'published':state].join(':');
      send({folder,slotIso:request.slotIso,key,value});
    }
  }
  // Runs on every scheduler check, even while a previous check is still busy: a post that is not published two
  // minutes after its slot is reported once, whatever is holding the publisher.
  async function watch(){
    if(!alert)return;
    const names=await readdir(root).catch(error=>error.code==='ENOENT'?[]:Promise.reject(error));
    for(const name of names.filter(x=>/^NEW-ARRIVALS-\d{8}\.request\.json$/.test(x))){
      const folder=name.slice(0,-'.request.json'.length), r=await record(folder), s=await status(folder);
      if(!r||DONE.has(s?.state)||s?.mediaId)continue;
      const slot=Date.parse(r.slotIso);
      if(now()<slot+2*60_000||now()>slot+24*3600e3)continue;
      send({folder,slotIso:r.slotIso,key:r.approvalHash+':not-published',value:{...(s??{}),state:'NOT_PUBLISHED_AFTER_SLOT',updatedAt:new Date(now()).toISOString()}});
    }
  }
  return {request,listApprovedPlans,report,watch,status,record,
    owner:folder=>read(file(folder,'.owner')),
    claimChrome:async({folderName,slotIso,captionSha256})=>{
      if(!/^[a-f0-9]{64}$/.test(captionSha256??'')||!(Date.parse(slotIso)>now()))throw Error('INVALID_CHROME_CLAIM');
      if(await record(folderName))throw Error('EPISODE_ALREADY_CLAIMED');
      return claim(folderName,'chrome',hash([new Date(slotIso).toISOString(),captionSha256]));
    }};
}
