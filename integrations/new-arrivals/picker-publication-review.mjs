import { bindPublicationApproval, publicationProgress } from './picker-publication.mjs';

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
  // Progress: eight stages from Render's ledgers and the Mac's READY/UPLOADED folders, refreshed automatically.
  const board=document.createElement('section'), head=document.createElement('p'), bar=document.createElement('progress');
  const list=document.createElement('ol'), stamp=document.createElement('small'), facts=document.createElement('p');
  const cause=document.createElement('p'), log=document.createElement('details'), logTitle=document.createElement('summary'), logList=document.createElement('ol');
  facts.className='pub-facts';cause.className='pub-cause';cause.hidden=log.hidden=true;logTitle.textContent='실행 이력';log.append(logTitle,logList);
  board.className='pub-progress';head.className='pub-head';list.className='pub-stages';bar.hidden=true;
  board.append(head,facts,bar,list,cause,log,stamp);
  if(!document.getElementById('pubProgressStyle')){
    const css=document.createElement('style');css.id='pubProgressStyle';
    css.textContent='.pub-progress{display:grid;gap:4px;margin:6px 0}.pub-head{margin:0;font-weight:600}.pub-progress progress{width:100%}'+
      '.pub-stages{margin:0;padding-left:18px;font-size:12px;display:grid;gap:2px}.pub-stages li[data-s=done]::marker{content:"✓ "}'+
      '.pub-stages li[data-s=active]::marker{content:"… "}.pub-stages li[data-s=wait]{opacity:.6}.pub-stages li[data-s=fail]{color:var(--danger,#e5484d);font-weight:600}'+
      '.pub-stages li[data-s=fail]::marker{content:"✕ "}.pub-stages small{display:block;opacity:.8}'+
      '.pub-facts{margin:0;font-size:12px}.pub-cause{margin:0;font-size:12px;color:var(--danger,#e5484d)}.pub-progress details{font-size:12px}.pub-progress details ol{margin:0;padding-left:18px}';
    document.head.append(css);
  }
  group.append(summary,identity,caption,button,status,output,board);
  // Below the READY save row and the schedule panel, so the schedule is set before approval.
  (document.getElementById('movePanel')||save.closest('.tray-actions')||save).after(group);
  let plan=null, revision=0, timer=null, polled=0;
  const STAGE_KO={done:'완료',active:'진행 중',wait:'대기',fail:'실패'};
  function draw(view,at){
    head.textContent=view.label+(view.slot?' · 예약 '+kst(view.slot)+' KST':'');
    list.replaceChildren(...view.stages.map((x,i)=>{
      const li=document.createElement('li'), note=document.createElement('small');
      li.dataset.s=x.status;li.textContent=(i+1)+'. '+x.label+' — '+STAGE_KO[x.status];note.textContent=x.text;li.append(note);return li;
    }));
    facts.textContent=[view.summary?.scheduled,view.summary?.published,view.summary?.tags].filter(Boolean).join(' | ');
    cause.hidden=!view.firstFailure;
    cause.textContent=view.firstFailure?`최초 실패 ${view.firstFailure.at} · ${view.firstFailure.state}${view.firstFailure.text?' · '+view.firstFailure.text:''}`:'';
    log.hidden=!view.history?.length;
    logList.replaceChildren(...(view.history??[]).map(line=>{const li=document.createElement('li');li.textContent=line;return li;}));
    stamp.textContent='마지막 갱신 '+new Date(at).toLocaleTimeString('ko-KR',{hour12:false})+(view.terminal?' · '+view.endLabel+' · 자동 갱신 종료':' · 20초마다 자동 갱신');
  }
  async function refresh(){
    const folder=identity.dataset.folder, current=revision;
    if(!folder)return;
    try{
      const response=await fetch('/api/new-arrivals/api-publication?folder='+encodeURIComponent(folder));
      const body=await response.json();
      if(current!==revision)return;
      if(!response.ok&&response.status!==404)throw Error(body?.error||('HTTP '+response.status));
      const view=publicationProgress(body);
      draw(view,Date.now());
      clearTimeout(timer);
      if(!view.terminal&&group.open)timer=setTimeout(refresh,20000);
    }catch(error){
      if(current!==revision)return;
      stamp.textContent='상태 조회 실패: '+error.message+' · 마지막 시도 '+new Date().toLocaleTimeString('ko-KR',{hour12:false});
      clearTimeout(timer);if(group.open)timer=setTimeout(refresh,20000);
    }
  }
  async function load() {
    const current=++revision, id=review.dataset.episode;
    plan=null; button.disabled=status.disabled=true; caption.textContent='';
    if(!/^\d{8}$/.test(id??''))return;
    const folder='NEW-ARRIVALS-'+id;
    identity.textContent=folder;identity.dataset.folder=folder;list.replaceChildren();head.textContent='';stamp.textContent='';refresh();
    try{
      const response=await fetch('/api/new-arrivals/api-publication?context=1&folder='+encodeURIComponent(folder));
      const data=await response.json();
      if(current!==revision)return;
      if(!response.ok||data.folderName!==folder||!data.caption)throw Error('APPROVED_CAPTION_UNAVAILABLE');
      plan=data;
      identity.textContent=folder+' · 게시 '+kst(data.slotIso)+' KST · READY/'+folder;
      caption.textContent=(data.captionSource==='template'?'[기본 캡션] ':'')+data.caption;
      status.disabled=false;
      gate();
    }catch{
      if(current===revision)output.textContent='이 회차의 READY 확정 캡션을 확인할 수 없습니다.';
    }
  }
  const kst=iso=>new Date(Date.parse(iso)+9*3600e3).toISOString().slice(0,16).replace('T',' ');
  // Approval only for the episode and slot on screen: an unapplied schedule input, a READY slot that differs from
  // the episode's schedule, or a slot that has passed (or is under 5 minutes away) keeps the button disabled.
  function gate() {
    const why=!plan?'':review.dataset.pending==='1'?'입력한 게시 일정이 아직 적용되지 않아 승인할 수 없습니다.'
      :review.dataset.episode!==plan.folderName.slice(-8)?'승인 대상이 선택 회차와 다릅니다.'
      :review.dataset.slot&&Date.parse(review.dataset.slot)!==Date.parse(plan.slotIso)?'READY 게시 시각이 회차 일정과 다릅니다. READY를 다시 저장하세요.'
      :!(Date.parse(plan.slotIso)>Date.now()+5*60e3)?'게시 시각이 지났거나 5분 이내라 승인할 수 없습니다.':'';
    button.disabled=!plan||Boolean(why);
    if(why&&output.textContent!==why)output.textContent=why;
    if(!why&&output.dataset.gate==='1')output.textContent='';
    output.dataset.gate=why?'1':'0';
    return Boolean(plan)&&!why;
  }
  new MutationObserver(records=>{
    if(records.some(r=>r.attributeName==='data-episode'))load(); else gate();
  }).observe(review,{attributes:true,attributeFilter:['data-episode','data-slot','data-pending']});
  setInterval(gate,30000);
  // The approval helper re-enables the button when a request ends: re-apply the gate whenever it reports.
  new MutationObserver(()=>{
    if(output.textContent!=='승인 요청 중…'&&!bar.hidden){bar.hidden=true;refresh();}
    gate();
  }).observe(output,{childList:true,characterData:true,subtree:true});
  group.addEventListener('toggle',()=>{if(group.open)load();else clearTimeout(timer);});
  status.addEventListener('click',()=>refresh());
  // Approval click: an indeterminate bar (no invented percentage) until Render answers; the helper keeps the button
  // disabled during the request, and the stage list is reloaded from Render afterwards.
  bindPublicationApproval(button,status,output,()=>gate()?plan:null,plan=>{
    const ok=gate()&&confirm(`${plan.folderName}, ${plan.slotIso} API 게시를 승인합니다. 이미 게시되거나 예약되지 않았음을 확인했습니다.`);
    if(ok){bar.hidden=false;bar.removeAttribute('value');output.textContent='승인 요청 중…';}
    return ok;
  });
}
