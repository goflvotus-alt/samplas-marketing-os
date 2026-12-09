import { mkdir, link, open, readFile, readdir, unlink, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const valid = /^NEW-ARRIVALS-\d{8}$/;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function read(path) {
  try { return JSON.parse(await readFile(path,'utf8')); }
  catch (error) { if (error.code==='ENOENT') return null; throw error; }
}

export function publicationQueue({ root, loadPlan, validate, now=Date.now }) {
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
  async function report(folder,result){
    const path=file(folder,'.status'), tmp=path+'.'+randomUUID();
    const request=await record(folder);
    const missed=result.state==='NOT_DUE_OR_DISABLED' && request && now()>Date.parse(request.slotIso)+10*60_000;
    const value={state:missed?'SLOT_MISSED':result.state, ...(result.mediaId?{mediaId:result.mediaId}:{}),updatedAt:new Date(now()).toISOString()};
    await writeFile(tmp,JSON.stringify(value),{flag:'wx',mode:0o600,flush:true});
    await rename(tmp,path);
  }
  return {request,listApprovedPlans,report,status,record,
    owner:folder=>read(file(folder,'.owner')),
    claimChrome:async({folderName,slotIso,captionSha256})=>{
      if(!/^[a-f0-9]{64}$/.test(captionSha256??'')||!(Date.parse(slotIso)>now()))throw Error('INVALID_CHROME_CLAIM');
      if(await record(folderName))throw Error('EPISODE_ALREADY_CLAIMED');
      return claim(folderName,'chrome',hash([new Date(slotIso).toISOString(),captionSha256]));
    }};
}
