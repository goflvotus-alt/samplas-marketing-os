import { bindPublicationApproval } from './picker-publication.mjs';

const save=document.getElementById('saveBtn');
if(save){
  const group=document.createElement('details'), summary=document.createElement('summary');
  const episode=document.createElement('input'), caption=document.createElement('textarea');
  const button=document.createElement('button'), status=document.createElement('button'), output=document.createElement('output');
  summary.textContent='API 자동 게시';
  episode.type='date';episode.setAttribute('aria-label','READY 게시 날짜');
  caption.setAttribute('aria-label','확정 캡션');caption.placeholder='확정 캡션';
  button.type=status.type='button';button.textContent='자동 게시 승인';status.textContent='상태 확인';
  output.setAttribute('aria-live','polite');
  group.append(summary,episode,caption,button,status,output);
  save.after(group);
  bindPublicationApproval(button,status,output,()=>{
    if(!/^\d{4}-\d{2}-\d{2}$/.test(episode.value))return null;
    return {folderName:'NEW-ARRIVALS-'+episode.value.replaceAll('-',''),slotIso:episode.value+'T20:00:00+09:00',caption:caption.value};
  }, plan=>confirm(`${plan.folderName}을 20:00 KST에 API로 게시하도록 승인합니다. 이 회차가 Instagram에 이미 게시되거나 네이티브 예약돼 있지 않은지 확인했습니다.`));
}
