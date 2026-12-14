import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { marketingOsPublication } from '../scripts/marketing-os-publication.mjs';
import { validatePublication } from '../scripts/new-arrivals-api-publisher.mjs';
import { archiveApiHandoff } from '../integrations/new-arrivals/archive-api-handoff.mjs';
const archive=process.env.SAMPLAS_TEST_ARCHIVE_MOVER ? await import(pathToFileURL(process.env.SAMPLAS_TEST_ARCHIVE_MOVER)) : null;
const name='NEW-ARRIVALS-20261210', slot='2026-12-10T11:00:00.000Z', moment=Date.parse(slot);
const sha=text=>createHash('sha256').update(text).digest('hex');

async function fixture(t,count=19) {
  const root=await mkdtemp(join(tmpdir(),'step4-integration-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const approvals=join(root,'new-arrivals-api','approvals');await mkdir(approvals,{recursive:true});
  const items=Array.from({length:count},(_,i)=>({id:i?'item'+i:'na-grid-cover',order:i+1,savedAsset:'assets/'+String(i+1).padStart(2,'0')+'.jpg'}));
  const mappings=items.slice(1).map(x=>({slideIndex:x.order,savedAsset:x.savedAsset,productNo:16000+x.order,x:.3,y:.4,reviewRequired:false,evidence:'fixture'}));
  const proposal={schemaVersion:1,folderName:name,brand:'NEW ARRIVALS',preparedBy:'fixture',mappings};
  const approval={folderName:name,slotIso:slot,attested:true,required:count-1,ready:count-1,captionSha256:sha('fixture'),proposalSha256:sha(JSON.stringify(proposal))};
  const plan={folderName:name,slotIso:slot,caption:'fixture',manifest:{folderName:name,items},mappingProposal:proposal,revisions:items.map(()=>sha('fixture-image')),approval};
  await writeFile(join(approvals,name+'.json'),JSON.stringify(plan));
  let locked=false;
  let time=moment-10*60000, sequence=200, published=false, pins=0, creates=0, publishes=0, record;
  let stock=true,duplicate=false,responseLost=false,expiredToken=false,wrongOrder=false;
  const response=(x,status=200)=>new Response(JSON.stringify(x),{status});
  const options={withJobLock:async operation=>{
    if(locked)return {ok:false,error:'tag_lock_busy'};
    locked=true;try{return await operation();}finally{locked=false;}
  },workDir:root,version:'v25.0',enabled:()=>true,authorize:req=>req.authorized===true,
    now:()=>time,getPageToken:async()=>'fixture',getDropboxToken:async()=>'fixture',readyRoot:'/READY',
    expected:{igUserId:'100',username:'samplaskr'},checkReadyRevisions:async()=>true,checkFreshApproval:async()=>true,validateChromeClaim:async()=>true,
    checkLiveStock:async()=>stock,checkDuplicate:async()=>duplicate?'UNKNOWN':'CLEAR',
    tagService:{get:async()=>record,createOrMatch:async r=>{record=r;pins++;}},
    fetchImpl:async(raw,init)=>{
      const u=new URL(raw), p=u.pathname;
      if(p.endsWith('/get_temporary_link'))return response({link:'https://test.dropboxusercontent.com/'+JSON.parse(init.body).path});
      if(u.hostname==='test.dropboxusercontent.com')return new Response('fixture-image');
      if(expiredToken)return response({error:{code:190}},400);
      if(p.endsWith('/100'))return response({id:'100',username:'samplaskr'});
      if(p.endsWith('/'+String(sequence))&&published)return response({status_code:'PUBLISHED'});
      if(p.endsWith('/777'))return response({id:'777',username:'samplaskr',owner:{id:'100'},media_type:'CAROUSEL_ALBUM'});
      if(p.endsWith('/777/children'))return response({data:(wrongOrder?[...items].reverse():items).map(x=>({id:String(x.order),media_type:'IMAGE'}))});
      if(p.endsWith('/media_publish')){publishes++;published=true;if(responseLost)throw Error('disconnected');return response({id:'777'});}
      if(p.endsWith('/media')&&init.method==='POST'){creates++;return response({id:String(++sequence)});}
      if(p.endsWith('/media'))return response({data:published?[{id:'777',caption:'fixture',timestamp:slot,permalink:'https://www.instagram.com/p/fixture/',media_type:'CAROUSEL_ALBUM',children:{data:items.map(x=>({id:String(x.order)}))}}]:[]});
      return response({status_code:'FINISHED'});
    }};
  const make=()=>marketingOsPublication(options);
  const req={folderName:name,slotIso:slot,approvalHash:validatePublication(plan,20).identity,approve:true,exclusiveApiOwner:true};
  const call=async(service,method,body=req,authorized=true)=>{
    let result;await service.handle({req:{method,authorized},url:new URL('https://fixture.invalid/api/new-arrivals/publications?folder='+name),
      readBody:async()=>body,reply:(code,value)=>{result={code,value};}});
    return result;
  };
  return {root,options,make,call,req,time:()=>{time=moment;},stock:()=>{stock=false;},dup:()=>{duplicate=true;},lost:()=>{responseLost=true;},token:()=>{expiredToken=true;},
    counts:()=>({creates,publishes,pins}),getRecord:()=>record,plan,parent:()=>String(sequence),wrongOrder:()=>{wrongOrder=true;}};
}

test('authorized Picker relay queues once; prepares before slot; persistent restart publishes and pins once',async t=>{
  const f=await fixture(t), first=f.make();
  assert.equal((await f.call(first,'POST',f.req,false)).code,403);
  assert.equal((await f.call(first,'POST',{...f.req,approve:false})).code,409);
  await Promise.all([f.call(first,'POST'),f.call(first,'POST')]);
  await first.check();
  assert.deepEqual(f.counts(),{creates:20,publishes:0,pins:0});
  f.time();
  const restarted=f.make();await restarted.check();await restarted.check();
  assert.deepEqual(f.counts(),{creates:20,publishes:1,pins:1});
  assert.equal((await f.call(restarted,'GET')).value.mediaId,'777');
  assert.equal(f.getRecord().apiPublication.mediaId,'777');
});

test('sellout, unconfirmed duplicate, expired token, and lost response fail closed',async t=>{
  for(const scenario of ['stock','dup','token','lost']){
    const f=await fixture(t), s=f.make();
    await f.call(s,'POST');await s.check();f.time();f[scenario]();
    await s.check();await f.make().check();
    assert.equal(f.counts().publishes,scenario==='lost'?1:0);
    assert.equal(f.counts().pins,0);
    if(scenario==='lost')assert.equal((await f.call(s,'GET')).value.state,'PUBLISH_OUTCOME_UNKNOWN');
  }
});

test('Archive Service holds until all matching tags have been verified',{skip:!archive},async t=>{
  const root=await mkdtemp(join(tmpdir(),'step4-archive-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const ready=join(root,'READY'), uploaded=join(root,'UPLOADED'), journal=join(root,'journal');
  await mkdir(join(ready,name),{recursive:true});await mkdir(uploaded);
  await writeFile(join(ready,name,'manifest.json'),'fixture');
  const plan={folderName:name,account:'samplaskr',slotIso:slot,captionSha256:sha('fixture'),slideCount:19,mediaId:'777'};
  const required=Array.from({length:18},(_,i)=>({order:i+2,productNo:16000+i}));
  const base={...plan,state:'PUBLISHED',checkedAt:slot,timestamp:slot,permalink:'https://www.instagram.com/p/fixture/'};
  const options={ready,uploaded,journal,now:moment,write:false};
  const handoff=tags=>archiveApiHandoff({plan,readStatus:async()=>({...base,tags}),...archive,options,
    confirmFromRender:(...a)=>archive.confirmFromRender(...a,moment)});
  assert.equal((await handoff({state:'PENDING',required,items:[]})).state,'WAITING');
  assert.equal((await handoff({state:'TAG_VERIFIED',outcome:'COMPLETE',required,items:required.map(x=>({...x,state:'TAG_VERIFIED'}))})).state,'PLANNED');
});

test('prepare binds the real READY image bytes and stored targets; changed stock or feed coverage blocks',async()=>{
  const { publicationInputs }=await import('../scripts/new-arrivals-publication-input.mjs');
  const { apiArchiveCandidates }=await import('../integrations/new-arrivals/archive-api-handoff.mjs');
  const items=Array.from({length:19},(_,i)=>({order:i+1,savedAsset:'assets/'+String(i+1).padStart(2,'0')+'.jpg'}));
  const manifest={folderName:name,items}, proposal={folderName:name,mappings:items.slice(1).map(x=>({slideIndex:x.order,productNo:x.order,savedAsset:x.savedAsset}))};
  const targets=proposal.mappings.map(x=>({order:x.slideIndex,productNo:x.productNo,productId:String(x.productNo+100)}));
  let bytes='fixture', stock=true, feed={data:[]};
  const stored={ok:true,slotIso:slot,checkedAt:'2026-12-10T10:00:00Z',proposalSha256:sha(JSON.stringify(proposal)),
    manifestSha256:sha(JSON.stringify(manifest)),captionSha256:sha('final'),targets};
  const ports=publicationInputs({
    readyRoot:'/READY',expected:{igUserId:'100'},
    dropbox:{readFeedFolder:async()=>({location:'READY',path:'/READY/'+name,manifest}),
      readFeedImage:async()=> 'data:image/jpeg;base64,'+Buffer.from(bytes).toString('base64')},
    preflightStore:{get:async()=>stored},graph:{get:async()=>feed},
    productTags:{preflight:async()=>({ok:stock,ready:stock?18:17,items:targets.map(x=>({...x,status:'READY',metaProductId:x.productId}))})}
  });
  const plan=await ports.prepare({folderName:name,slotIso:slot,caption:'final',proposal});
  assert.equal(plan.revisions[0],sha('fixture'));
  assert.equal(await ports.checkReadyRevisions(plan),true);
  bytes='replacement';
  assert.equal(await ports.checkReadyRevisions(plan),false);
  assert.deepEqual(await ports.checkLiveStock(plan),{ok:true});
  stock=false;
  const blocked=await ports.checkLiveStock(plan);
  assert.equal(blocked.ok,false);
  assert.ok(blocked.reason);
  feed={data:[{caption:'final',timestamp:'2026-12-06T11:00:00Z'}]};
  assert.equal(await ports.checkDuplicate(plan),'CLEAR');
  feed.data.push({caption:'final',timestamp:slot});
  assert.equal(await ports.checkDuplicate(plan),'DUPLICATE');
  const candidate={folderName:name,account:'samplaskr',publicationSource:'new-arrivals-api',state:'PUBLISHED',
    mediaId:'777',captionSha256:sha('final'),slotIso:slot,slideCount:19};
  assert.equal((await apiArchiveCandidates({readyNames:[name],existingNames:new Set(),readLocal:async()=>({folderName:name,slotIso:slot,slides:items}),
    readStatus:async()=>candidate}))[0].apiMediaId,'777');
});

test('2-image carousel has one tag and 21 images cannot be accepted',async t=>{
  const f=await fixture(t,2), service=f.make();
  assert.equal((await f.call(service,'POST')).code,202);
  await service.check(); f.time(); await service.check();
  assert.deepEqual(f.counts(),{creates:3,publishes:1,pins:1});
  assert.equal(f.getRecord().mappingProposal.mappings.length,1);
  const tooMany={...f.plan,manifest:{...f.plan.manifest,items:Array.from({length:21},(_,i)=>({order:i+1}))}};
  assert.throws(()=>validatePublication(tooMany,20),/INVALID_MANIFEST_OR_MAPPING/);
});

test('GRID cover plus 19 products (20 slides) prepares 20 children and publishes once',async t=>{
  const f=await fixture(t,20), service=f.make();
  assert.equal((await f.call(service,'POST')).code,202);
  await service.check(); f.time(); await service.check();
  assert.deepEqual(f.counts(),{creates:21,publishes:1,pins:1});
  assert.equal(f.getRecord().mappingProposal.mappings.length,19);
});

test('Chrome and API claims are mutually exclusive in both directions and Chrome cannot reclick',async t=>{
  for(const first of ['chrome','api']){
    const f=await fixture(t), service=f.make();
    const chrome={mode:'claim-chrome',folderName:name,slotIso:slot,captionSha256:sha('fixture')};
    if(first==='chrome'){
      assert.equal((await f.call(service,'POST',chrome)).code,200);
      assert.equal((await f.call(f.make(),'POST',chrome)).code,409);
      assert.equal((await f.call(service,'POST')).code,409);
    }else{
      assert.equal((await f.call(service,'POST')).code,202);
      assert.equal((await f.call(f.make(),'POST',chrome)).code,409);
    }
  }
});

test('Render recovery requires archived provider response tied to exact parent and plan',async t=>{
  const f=await fixture(t), service=f.make();
  await f.call(service,'POST');await service.check();f.time();f.lost();await service.check();
  const directory=join(f.root,'new-arrivals-api','recovery');await mkdir(directory);
  const path=join(directory,name+'.json'),parentId=f.parent();
  const evidence={kind:'verified-meta-publish-response',identity:validatePublication(f.plan,19).identity,
    parentId,traceId:'meta_trace_123',request:{creation_id:'wrong'},response:{id:'777'}};
  await writeFile(path,JSON.stringify(evidence));
  await f.make().check();
  assert.equal(f.counts().pins,0);
  evidence.request.creation_id=parentId;
  await writeFile(path,JSON.stringify(evidence));
  await f.make().check();
  assert.equal(f.counts().pins,1);
  assert.equal(f.counts().publishes,1);
  assert.equal(f.getRecord().apiPublication.childIds.length,19);
});

test('mismatched actual child order holds the published media ID without registering tags',async t=>{
  const f=await fixture(t), service=f.make();
  await f.call(service,'POST');await service.check();f.time();f.wrongOrder();
  await service.check();await f.make().check();
  assert.equal(f.counts().publishes,1);
  assert.equal(f.counts().pins,0);
  assert.equal((await f.call(service,'GET')).value.state,'MEDIA_PINNED');
});

test('changed READY after approval: prepare supersedes the unpublished queue, re-approval publishes only the new plan, and a published episode stays locked',async t=>{
  const f=await fixture(t,20), service=f.make();
  assert.equal((await f.call(service,'POST')).code,202);
  await service.check();
  assert.equal(f.counts().creates,21);
  // Product swap on the last slide: a new product number at the same position.
  const swap=(label,productNo)=>{
    const mappings=f.plan.mappingProposal.mappings.map((m,i,all)=>i===all.length-1?{...m,productNo}:m);
    const mappingProposal={...f.plan.mappingProposal,mappings};
    // The fixture serves one image for every slide, so the swap is modelled by the tag mapping alone.
    return {...f.plan,mappingProposal,approval:{...f.plan.approval,proposalSha256:sha(JSON.stringify(mappingProposal))}};
  };
  const changed=swap('swapped image',99001);
  f.options.prepare=async()=>changed;
  const operator=f.make();
  const prepared=await f.call(operator,'POST',{mode:'prepare',folderName:name,slotIso:slot});
  assert.equal(prepared.code,200);
  assert.notEqual(prepared.value.approvalHash,f.req.approvalHash);
  assert.equal(prepared.value.approvalHash,validatePublication(changed,20).identity);
  const aside=await readdir(join(f.root,'new-arrivals-api','superseded'));
  assert.equal(aside.length,1);
  assert.deepEqual((await readdir(join(f.root,'new-arrivals-api','superseded',aside[0]))).sort(),['approval.json','job.json','queue.owner.json','queue.request.json','queue.status.json']);
  assert.equal((await f.call(operator,'POST',{...f.req,approvalHash:prepared.value.approvalHash})).code,202);
  f.time(); await operator.check(); await operator.check();
  assert.deepEqual(f.counts(),{creates:42,publishes:1,pins:1});
  const approvedNow=()=>readFile(join(f.root,'new-arrivals-api','approvals',name+'.json'),'utf8').then(JSON.parse);
  assert.equal((await approvedNow()).mappingProposal.mappings.at(-1).productNo,99001);
  assert.equal(f.getRecord().mappingProposal.mappings.at(-1).productNo,99001);
  f.options.prepare=async()=>swap('too late',99002);
  assert.equal((await f.call(f.make(),'POST',{mode:'prepare',folderName:name,slotIso:slot})).code,409);
  assert.equal((await approvedNow()).mappingProposal.mappings.at(-1).productNo,99001);
});

test('Chrome-owned episode cannot be superseded by an API prepare',async t=>{
  const f=await fixture(t), service=f.make();
  assert.equal((await f.call(service,'POST',{mode:'claim-chrome',folderName:name,slotIso:slot,captionSha256:sha('fixture')})).code,200);
  f.options.prepare=async()=>({...f.plan,caption:'api takeover',approval:{...f.plan.approval,captionSha256:sha('api takeover')}});
  assert.equal((await f.call(f.make(),'POST',{mode:'prepare',folderName:name,slotIso:slot})).code,409);
});

test('a scheduler that loaded the plan before it was superseded cannot prepare or publish it',async t=>{
  const f=await fixture(t,20);
  let hold=null;
  const lock=f.options.withJobLock;
  let held;
  f.options.withJobLock=async operation=>{ if(hold){const wait=hold;hold=null;held();await wait;} return lock(operation); };
  assert.equal((await f.call(f.make(),'POST')).code,202);
  let release;hold=new Promise(r=>{release=r;});
  const waiting=new Promise(r=>{held=r;});
  const scheduler=f.make(), stale=scheduler.check();   // lists the old plan, then waits for the job lock
  await waiting;
  const mappingProposal={...f.plan.mappingProposal,mappings:f.plan.mappingProposal.mappings.map((m,i,all)=>i===all.length-1?{...m,productNo:99001}:m)};
  f.options.prepare=async()=>({...f.plan,mappingProposal,approval:{...f.plan.approval,proposalSha256:sha(JSON.stringify(mappingProposal))}});
  const operator=f.make();
  const prepared=await f.call(operator,'POST',{mode:'prepare',folderName:name,slotIso:slot});
  assert.equal(prepared.code,200);
  assert.equal((await f.call(operator,'POST',{...f.req,approvalHash:prepared.value.approvalHash})).code,202);
  release(); await stale;
  assert.deepEqual(f.counts(),{creates:0,publishes:0,pins:0});
  await operator.check(); f.time(); await operator.check();
  assert.deepEqual(f.counts(),{creates:21,publishes:1,pins:1});
  assert.equal(f.getRecord().mappingProposal.mappings.at(-1).productNo,99001);
});
