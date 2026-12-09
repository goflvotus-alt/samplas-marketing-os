import { bindPublicationApproval } from './picker-publication.mjs';

const save=document.getElementById('saveBtn');
const review=document.getElementById('review');
if(save&&review){
  const group=document.createElement('details'), summary=document.createElement('summary');
  const identity=document.createElement('p'), caption=document.createElement('p');
  const button=document.createElement('button'), status=document.createElement('button'), output=document.createElement('output');
  caption.style.whiteSpace='pre-wrap';
  summary.textContent='API 자동 게시';
  button.type=status.type='button';button.textContent='자동 게시 승인';status.textContent='상태 확인';
  button.disabled=status.disabled=true;
  output.setAttribute('aria-live','polite');
  group.append(summary,identity,caption,button,status,output);
  (save.closest('.tray-actions')||save).after(group);
  let plan=null, revision=0;
  async function load() {
    const current=++revision, id=review.dataset.episode;
    plan=null; button.disabled=status.disabled=true; caption.textContent='';
    if(!/^\d{8}$/.test(id??''))return;
    const folder='NEW-ARRIVALS-'+id;
    identity.textContent=folder;
    try{
      const response=await fetch('/api/new-arrivals/api-publication?context=1&folder='+encodeURIComponent(folder));
      const data=await response.json();
      if(current!==revision)return;
      if(!response.ok||data.folderName!==folder||!data.caption)throw Error('APPROVED_CAPTION_UNAVAILABLE');
      plan=data;
      caption.textContent=(data.captionSource==='template'?'[기본 캡션] ':'')+data.caption;
      button.disabled=status.disabled=false;
    }catch{
      if(current===revision)output.textContent='이 회차의 READY 확정 캡션을 확인할 수 없습니다.';
    }
  }
  new MutationObserver(load).observe(review,{attributes:true,attributeFilter:['data-episode']});
  group.addEventListener('toggle',()=>{if(group.open)load();});
  bindPublicationApproval(button,status,output,()=>plan,plan=>confirm(`${plan.folderName}, ${plan.slotIso} API 게시를 승인합니다. 이미 게시되거나 예약되지 않았음을 확인했습니다.`));
}
