// Call only from the existing final approval handler after its explicit confirmation.
// upstream is the Picker server's existing authenticated relay, not a browser credential.
export function mountPickerPublication(app,{authorize,upstream}) {
  if(typeof authorize!=='function'||typeof upstream!=='function')throw Error('PICKER_AUTH_REQUIRED');
  const path='/api/new-arrivals/api-publication';
  const forward=method=>async(req,res,next)=>{
    const folder=method==='GET'?req.query.folder:req.body?.folderName;
    if(!/^NEW-ARRIVALS-\d{8}$/.test(folder??''))return res.status(400).json({error:'invalid_episode'});
    try {
      const result=await upstream(method,folder,method==='POST'?{
        folderName:folder,slotIso:req.body.slotIso,approvalHash:req.body.approvalHash,
        ...(req.body.mode==="prepare"?{mode:"prepare",caption:req.body.caption,proposal:req.body.proposal}:{}),
        approve:req.body.approve===true,exclusiveApiOwner:req.body.exclusiveApiOwner===true
      }:{context:req.query.context==='1'});
      res.status(result.status).json(result.body);
    } catch(error) { next(error); }
  };
  app.get(path,authorize,forward('GET'));
  app.post(path,authorize,forward('POST'));
}
export function bindPublicationApproval(button,statusButton,output,approvedPlan,confirmPublish,fetchImpl=fetch) {
  const endpoint='/api/new-arrivals/api-publication';
  async function post(body) {
    const response=await fetchImpl(endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw Error('PUBLICATION_REQUEST_REJECTED');
    return response.json();
  }
  button.addEventListener('click',async()=>{
    const plan=approvedPlan();
    if(!plan||!await confirmPublish(plan))return;
    button.disabled=true;
    try {
      const sealed=await post({mode:'prepare',folderName:plan.folderName,slotIso:plan.slotIso,caption:plan.caption,proposal:plan.proposal});
      const receipt=await post({...sealed,approve:true,exclusiveApiOwner:true});
      output.textContent=receipt.state;
    } catch { output.textContent='게시 요청 미확인 · 상태 조회 필요'; }
    finally { button.disabled=false; }
  });
  statusButton.addEventListener('click',async()=>{
    const plan=approvedPlan();
    if(!plan)return;
    try {
      const response=await fetchImpl(endpoint+'?folder='+encodeURIComponent(plan.folderName));
      output.textContent=response.ok||response.status===404?(await response.json()).state:'상태 조회 실패';
    } catch { output.textContent='상태 조회 실패'; }
  });
}

// Korean labels for the publish states Render reports (queue status and publish job).
export const PUBLICATION_STATE_KO={
  NOT_REQUESTED:'승인 전',QUEUED:'예약 완료 · 게시 대기',NOT_DUE_OR_DISABLED:'게시 시각 대기',PREPARING:'Meta 컨테이너 생성 중',
  WAITING_FOR_CHILDREN:'이미지 컨테이너 처리 중',PARENT_CREATED:'캐러셀 컨테이너 생성됨',WAITING_FOR_PARENT:'캐러셀 컨테이너 처리 중',
  READY_TO_PUBLISH:'컨테이너 준비 완료 · 게시 시각 대기',CONTAINERS_READY:'컨테이너 준비 완료 · 게시 시각 대기',
  CONTAINERS_EXPIRED:'Meta 컨테이너 만료 · 다음 점검에서 다시 생성',NOT_PUBLISHED_AFTER_SLOT:'게시 시각이 지났는데 게시가 확인되지 않음',PUBLISHING:'게시 중',MEDIA_PINNED:'게시 완료 · 태그 원장 연결 중',
  REGISTERED:'게시 완료 · 태그 등록 단계',PUBLISH_OUTCOME_UNKNOWN:'게시 결과 미확인 (자동 재게시 안 함)',
  SOURCE_OR_APPROVAL_CHANGED:'게시 전 재확인 실패',SLOT_OR_APPROVAL_CHANGED:'게시 직전 재확인 실패',PLAN_CHANGED:'승인 후 내용 변경으로 중단',
  SLOT_MISSED:'게시 시각을 놓침 (게시 안 됨)',CHECK_FAILED:'게시 점검 오류',EXISTING_POST_RECORD:'같은 회차 태그 원장이 이미 있어 중단',
  LOCKED:'다른 작업 진행 중 (다음 점검에 재시도)',LOCK_UNAVAILABLE:'작업 잠금 확인 불가',
  TAG_VERIFIED:'태그 등록 완료',TAG_REVIEW_REQUIRED:'태그 일부 확인 필요',PENDING:'태그 등록 대기',NO_TAGS:'태그 없음',
  POST_OUTCOME_UNKNOWN:'태그 결과 미확인'
};
const FAIL_STAGE={SOURCE_OR_APPROVAL_CHANGED:4,SLOT_OR_APPROVAL_CHANGED:5,PLAN_CHANGED:4,SLOT_MISSED:4,CHECK_FAILED:4,
  EXISTING_POST_RECORD:4,PUBLISH_OUTCOME_UNKNOWN:5,LOCK_UNAVAILABLE:4};
const FAIL_WHY={SOURCE_OR_APPROVAL_CHANGED:'READY 변경, 재고 부족 또는 승인 변경 중 하나가 게시 전 재확인에서 발견됐습니다. READY와 재고를 확인하고 다시 승인하세요.',
  SLOT_OR_APPROVAL_CHANGED:'게시 직전 재확인(READY·재고·승인·중복 게시·시각)에서 멈췄습니다. 게시되지 않았습니다.',
  PLAN_CHANGED:'승인 후 승인 내용이 바뀌어 게시하지 않았습니다. 다시 승인하세요.',SLOT_MISSED:'게시 가능 시간(예약 후 10분)을 지나 게시하지 않았습니다.',
  CHECK_FAILED:'Render 게시 점검 중 오류가 났습니다. 다음 점검에서 다시 시도합니다.',EXISTING_POST_RECORD:'이 회차의 태그 원장이 이미 있어 중복 게시를 막았습니다.',
  PUBLISH_OUTCOME_UNKNOWN:'게시 요청의 응답을 받지 못했습니다. 중복 게시를 막기 위해 다시 시도하지 않습니다. Instagram에서 게시 여부를 확인하세요.',
  LOCK_UNAVAILABLE:'Render 작업 잠금을 확인하지 못했습니다.'};
// Reasons and steps recorded by Render (#121) in Korean; unknown codes are shown as they are.
export const PUBLICATION_REASON_KO={product_not_ready:'판매 불가 상품 있음',product_set_mismatch:'재고 검사 상품이 승인 상품과 다름',
  product_not_matched:'카탈로그 상품 연결 실패',account_check_failed:'Meta 계정 확인 실패',attestation_changed:'태그 사전 검사 내용 변경',
  ready_changed:'READY 이미지 변경',approval_changed:'승인 내용 변경',tag_record_exists:'같은 회차 태그 원장 존재',
  window_closed_during_checks:'점검 중 게시 가능 시간 종료',duplicate_found:'같은 캡션 게시물 존재',duplicate_unknown:'중복 게시 확인 불가',
  graph_rate_limited:'Meta 요청 한도 대기',check_deadline_exceeded:'재고 검사 시간(120초) 초과',not_checked:'재고 미확인',
  candidate_check_failed:'상품 조회 실패',cafe24_lookup_failed:'Cafe24 조회 실패'};
export const PUBLICATION_STEP_KO={prepare:'게시 준비 점검',containers:'Meta 컨테이너 생성',publish:'게시 직전 점검'};
const reasonKo=code=>code?PUBLICATION_REASON_KO[code]??code:'';
function causeLine(f){
  if(!f)return '';
  const products=(f.products??[]).slice(0,10).map(p=>typeof p==='object'?`${p.productNo??'?'}${p.reasons?.length?'('+p.reasons.map(r=>PUBLICATION_REASON_KO[r]??r).join(', ')+')':''}`:p);
  return [PUBLICATION_STEP_KO[f.step]??f.step,reasonKo(f.reason),products.length?'상품 '+products.join(', '):''].filter(Boolean).join(' · ');
}
const RETRYABLE=new Set(['SOURCE_OR_APPROVAL_CHANGED','SLOT_OR_APPROVAL_CHANGED','CHECK_FAILED','LOCKED','LOCK_UNAVAILABLE','CONTAINERS_EXPIRED']);
const FINAL={ARCHIVED:'종료: 게시와 보관 완료',SLOT_MISSED:'종료: 게시 시각을 놓쳐 게시 안 됨 · 일정 변경 후 다시 승인',
  PUBLISH_OUTCOME_UNKNOWN:'종료: 게시 결과 미확인 · 자동 재게시 안 함 · Instagram에서 확인',
  PLAN_CHANGED:'종료: 승인 내용 변경으로 중단 · 다시 승인',EXISTING_POST_RECORD:'종료: 같은 회차 태그 원장 존재로 중단'};
const kst=iso=>iso?new Date(Date.parse(iso)+9*3600e3).toISOString().slice(5,16).replace('-','/').replace('T',' '):'';

// Eight stages from Render's ledgers and the Mac's READY/UPLOADED folders. Nothing is estimated: a count without a
// source is shown as unknown, never as progress.
export function publicationProgress(body,now=Date.now()){
  const d=body?.detail??null, local=body?.local??null, state=body?.state??'NOT_REQUESTED';
  const job=d?.job, att=d?.attestation, tags=d?.tags, slot=d?.request?.slotIso??d?.approval?.slotIso??local?.ready?.slotIso??null;
  // Published only when a Meta media ID is known (status or publish job); a state name alone is not proof.
  const requested=state!=='NOT_REQUESTED', published=Boolean(body?.mediaId||job?.published);
  // Retryable states are re-checked by Render every 15 s until the slot window closes: shown as retrying, never final.
  const retrying=RETRYABLE.has(state);
  const failAt=FAIL_STAGE[state]??(job&&FAIL_STAGE[job.state]===5?5:null);
  const s=(label,status,text)=>({label,status,text});
  const noDetail='세부 수량은 Render 업데이트 후 표시';
  const stages=[
    local?.ready?s('READY 저장','done',`${local.ready.slides}장 · 저장 ${kst(local.ready.savedAt)}`):s('READY 저장','wait','READY 저장 전'),
    att?s('재고 검증',att.ok?'done':'fail',att.ok?`${att.targets}개 상품 판매 가능 · 사전 검사 ${kst(att.checkedAt)}`:'사전 검사 미통과')
      :s('재고 검증',requested?'done':'wait',requested?`승인 시 통과 · ${noDetail}`:'승인할 때 검사'),
    att&&d?.approval?s('태그 사전 검증',att.ok&&att.targets===d.approval.tags?'done':'fail',`${att.targets}/${d.approval.tags} 태그 대상 확인`)
      :s('태그 사전 검증',requested?'done':'wait',requested?`승인 시 통과 · ${noDetail}`:'승인할 때 검사'),
    s('예약 완료',requested?'done':'wait',requested?`${kst(slot)} 게시 예약 (아직 게시 전)`:'자동 게시 승인 전'),
    job?s('Meta 컨테이너 생성',published||['READY_TO_PUBLISH','CONTAINERS_READY','PUBLISHING'].includes(job.state)?'done':'active',
        `이미지 ${job.children}/${job.slides??'?'} · 캐러셀 ${job.parent?1:0}/1 · ${PUBLICATION_STATE_KO[job.state]??job.state}`)
      :s('Meta 컨테이너 생성',published?'done':'wait',published?'완료':requested?`게시 15분 전(${kst(slot&&new Date(Date.parse(slot)-15*60e3).toISOString())})부터 생성${d?'':` · ${noDetail}`}`:'예약 후 진행'),
    s('게시 완료',published?'done':job?.state==='PUBLISHING'?'active':'wait',published?'Instagram 게시 완료':job?.state==='PUBLISHING'?'게시 요청 중':requested?`${kst(slot)} 게시 예정`:'예약 후 진행'),
    tags&&published?s('태그 등록',tags.state==='TAG_VERIFIED'?'done':tags.state==='TAG_REVIEW_REQUIRED'||tags.state==='POST_OUTCOME_UNKNOWN'?'fail':'active',
        `${tags.verified??'?'}/${tags.planned??'?'} 태그 확인${tags.excluded?` · 제외 ${tags.excluded}`:''} · ${PUBLICATION_STATE_KO[tags.state]??tags.state}`)
      :s('태그 등록','wait',published?(d?'태그 원장 연결 대기':noDetail):'게시 후 자동 진행'),
    local?.uploaded?s('UPLOADED 이동','done',`UPLOADED/${local.uploaded}`):s('UPLOADED 이동','wait',published?'게시 확인 후 Archive가 이동':'게시 후 자동 진행')
  ];
  // Failure: the stage the step points at, the current cause and the first failure of this approval (#121).
  const f=d?.failure, first=f?.firstFailure;
  // A terminal state (SLOT_MISSED) carries no step of its own: the first failure's step and cause are shown.
  const why=f?.reason||f?.step?f:first, step=why?.step;
  const at=step==='publish'?5:step==='containers'?4:step==='prepare'?1:failAt;
  if(failAt!=null){
    const stage=at??failAt, cause=causeLine(why);
    stages[stage]={...stages[stage],status:retrying?'active':'fail',text:(retrying?'재시도 중: ':'')+[FAIL_WHY[state]??FAIL_WHY[job?.state]??stages[stage].text,cause&&'원인: '+cause].filter(Boolean).join(' ')};
  }
  const firstFailure=first?{at:kst(first.at),state:PUBLICATION_STATE_KO[first.state]??first.state,text:causeLine(first)}:null;
  const history=(d?.history??[]).map(h=>`${kst(h.at)} ${PUBLICATION_STATE_KO[h.state]??h.state}${h.step||h.reason?' · '+[PUBLICATION_STEP_KO[h.step]??h.step,reasonKo(h.reason)].filter(Boolean).join(' · '):''}${h.products?.length?' · 상품 '+h.products.join(', '):''}`);
  // Three separate facts: scheduled (approval queued), published (Meta media ID) and product tags (tag ledger).
  const tagsDone=tags?.state==='TAG_VERIFIED';
  const summary={scheduled:requested?`예약 완료 ${kst(slot)}`:'예약 전',published:published?'게시 완료':'게시 전',
    tags:tagsDone?`상품 태그 완료 ${tags.verified??'?'}/${tags.planned??'?'}`:published?(tags?.state?PUBLICATION_STATE_KO[tags.state]??tags.state:'상품 태그 대기'):'상품 태그 게시 후 진행'};
  // Final outcomes, each distinct; anything else keeps the 20 s refresh.
  const end=local?.uploaded&&published?'ARCHIVED':published?null:FINAL[state]?state:null;
  const label=end==='ARCHIVED'?'게시 완료 · 보관 완료':published?'게시 완료':(retrying?'재시도 대기 · ':'')+(PUBLICATION_STATE_KO[state]??state);
  return {label,slot,stages,published,summary,firstFailure,history,retrying,end,endLabel:end?FINAL[end]:null,
    failed:failAt!=null&&!retrying,terminal:Boolean(end)};
}
