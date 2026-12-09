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
