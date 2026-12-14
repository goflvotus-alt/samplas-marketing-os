import { readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { mountPickerPublication } from './picker-publication.mjs';

export function newArrivalsCaption(meta) {
  const season=String(meta?.cover?.season??'').trim();
  if(!season)return '';
  return [`NEW ARRIVALS | ${season}`,'','SAMPLAS의 새로운 셀렉션을 소개합니다.','온·오프라인 스토어에서 만나보세요.','',
    'AVAILABLE NOW AT SAMPLAS','WWW.SAMPLAS.CO.KR'].join('\n');
}

async function localProgress(folder,saveRoot) {
  const sidecar=await readFile(join(saveRoot,folder,'new-arrivals.json'),'utf8').then(JSON.parse).catch(()=>null);
  const roots=process.env.NEW_ARRIVALS_UPLOADED_ROOTS_JSON?JSON.parse(process.env.NEW_ARRIVALS_UPLOADED_ROOTS_JSON):[join(dirname(saveRoot),'UPLOADED')];
  let uploaded=null;
  for(const root of roots){
    const names=await readdir(root).catch(()=>[]);
    const hit=names.find(name=>name===folder||name.replace(/^\d{8}-\d{6} /,'')===folder);
    if(hit){uploaded=hit;break;}
  }
  return {ready:sidecar?{savedAt:sidecar.savedAt??null,slotIso:sidecar.slotIso??null,slides:sidecar.slides?.length??null}:null,uploaded,checkedAt:new Date().toISOString()};
}

export function attachPickerPublication(app,{saveRoot,mosCredential,tagProposal}) {
  mountPickerPublication(app,{
    authorize(req,res,next) {
      const host=req.headers.host??'';
      if(!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host)||
          (req.method==='POST'&&req.headers.origin!==`http://${host}`))return res.status(403).json({error:'forbidden'});
      next();
    },
    async upstream(method,folder,input) {
      if(method==='GET'&&input.context){
        const meta=JSON.parse(await readFile(join(saveRoot,folder,'new-arrivals.json'),'utf8'));
        if(meta.folderName!==folder||!Number.isFinite(Date.parse(meta.slotIso)))return {status:409,body:{error:'READY_IDENTITY_MISMATCH'}};
        const fromFile=async path=>readFile(path,'utf8').catch(error=>error.code==='ENOENT'?'':Promise.reject(error));
        const saved=(meta.caption || await fromFile(join(saveRoot,folder,'caption.txt')) ||
          await fromFile(join(homedir(),'Library/SAMPLAS/ig-automation/schedules',folder,'caption.txt'))).trim();
        // No saved caption: the fixed NEW ARRIVALS caption (operator-approved 2026-11-29, season from the cover).
        // The operator sees it and confirms it in the approval dialog before anything is sent.
        const caption=saved||newArrivalsCaption(meta);
        if(!caption||caption.length>2200)return {status:409,body:{error:'APPROVED_CAPTION_UNAVAILABLE'}};
        return {status:200,body:{folderName:folder,slotIso:meta.slotIso,caption,captionSource:saved?'saved':'template'}};
      }
      const credential=await mosCredential();
      if(!credential)return {status:503,body:{error:'marketing_os_unavailable'}};
      const base=new URL(credential.base);
      if(base.protocol!=='https:'||base.username||base.password)throw Error('INVALID_MARKETING_OS_ORIGIN');
      const authorization='Basic '+Buffer.from(credential.auth).toString('base64');
      const call=async (path,verb,body,timeout=45000)=>{
        const response=await fetch(new URL(path,base),{method:verb,redirect:'error',signal:AbortSignal.timeout(timeout),
          headers:{authorization,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
        return {status:response.status,body:await response.json().catch(()=>({error:'invalid_response'}))};
      };
      if(method==='POST'&&input.mode==='prepare'){
        const folderDir=join(saveRoot,folder);
        const json=async name=>JSON.parse(await readFile(join(folderDir,name),'utf8'));
        const [manifest,metadata]=await Promise.all([json('manifest.json'),json('new-arrivals.json')]);
        if(manifest.folderName!==folder||metadata.folderName!==folder||(!Array.isArray(metadata.slides)||metadata.slides.length<2||metadata.slides.length>20||manifest.items?.length!==metadata.slides.length)||
          !Number.isFinite(Date.parse(metadata.slotIso))||Date.parse(metadata.slotIso)!==Date.parse(input.slotIso)||
          typeof input.caption!=='string'||!input.caption.trim()||input.caption.length>2200)throw Error('READY_IDENTITY_MISMATCH');
        const proposal=tagProposal(metadata);
        proposal.mappings=proposal.mappings.filter(item=>!item.noTag);
        const caption=input.caption.normalize('NFC').replace(/\r\n/g,'\n').trim();
        const preflight=await call('/api/instagram-product-tags/run','POST',{
          mode:'preflight',attest:true,reapprove:true,proposal,manifest,schedule:{slotIso:metadata.slotIso,
            captionSha256:createHash('sha256').update(caption).digest('hex')}
        },180000);
        if(preflight.status!==200||preflight.body.attested!==true||preflight.body.ready!==proposal.mappings.length)return {status:409,body:{error:'preflight_failed'}};
        return call('/api/new-arrivals/publications','POST',{...input,caption,proposal,slotIso:metadata.slotIso},120000);
      }
      if(method==='POST')return call('/api/new-arrivals/publications?folder='+encodeURIComponent(folder),method,input);
      // Status: Render's ledgers (detail=1, ignored by older Render) plus what only this Mac can see:
      // the READY copy and whether the archive runner has moved it to UPLOADED.
      const result=await call('/api/new-arrivals/publications?folder='+encodeURIComponent(folder)+'&detail=1','GET');
      return {...result,body:{...result.body,local:await localProgress(folder,saveRoot)}};
    }
  });
}
