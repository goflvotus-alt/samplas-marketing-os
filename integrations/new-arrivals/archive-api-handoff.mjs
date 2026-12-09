// The archive runner calls this only for an API-mode plan loaded from its trusted publication source.
export async function archiveApiHandoff({plan,readStatus,confirmFromRender,archivePublished,options}) {
  if(!/^NEW-ARRIVALS-\d{8}$/.test(plan.folderName)||!/^\d+$/.test(plan.mediaId)||
      !/^[a-f0-9]{64}$/.test(plan.captionSha256))return {state:'STOPPED',reason:'API_IDENTITY_INVALID'};
  return archivePublished({...options,folder:plan.folderName,expected:plan,confirm:async()=>{
    const status=await readStatus(plan.folderName);
    if(status?.mediaId!==plan.mediaId)return {ok:false,reason:'API_MEDIA_ID_MISMATCH'};
    return confirmFromRender(status,plan,plan.folderName);
  }});
}

// Existing Archive Service already enumerates the local READY folders and owns the move journal.
export async function apiArchiveCandidates({readyNames, existingNames, readLocal, readStatus}) {
  const candidates=[];
  for(const folder of readyNames){
    if(!/^NEW-ARRIVALS-\d{8}$/.test(folder)||existingNames.has(folder))continue;
    const status=await readStatus(folder).catch(()=>null);
    if(status?.publicationSource!=='new-arrivals-api'||status.state!=='PUBLISHED'||status.account!=='samplaskr'||
       status.folderName!==folder||!/^\d+$/.test(status.mediaId??'')||!/^[a-f0-9]{64}$/.test(status.captionSha256??''))continue;
    const local=await readLocal(folder).catch(()=>null);
    if(local?.folderName!==folder||Date.parse(local.slotIso)!==Date.parse(status.slotIso)||local.slides?.length!==status.slideCount)continue;
    candidates.push({folder,apiMediaId:status.mediaId,expected:{slotIso:status.slotIso,captionSha256:status.captionSha256,slideCount:status.slideCount}});
  }
  return candidates;
}
