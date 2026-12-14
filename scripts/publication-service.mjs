import { publicationQueue } from './publication-queue.mjs';
import { apiPublisherScheduler } from './api-publisher-scheduler.mjs';

export function publicationService({ root, loadPlan, validate, tick, authorize, enabled, now, preparePlan, validateChromeClaim, detail, alert }) {
  if(typeof authorize!=='function'||typeof enabled!=='function')throw Error('GATES_REQUIRED');
  const queue=publicationQueue({root,loadPlan,validate,now,alert});
  const check=apiPublisherScheduler({...queue,tick,enabled});
  const handle=async ({req,url,readBody,reply})=>{
    const route='/api/new-arrivals/publications';
    if(url.pathname!==route)return false;
    if(!authorize(req)) { reply(403,{error:'forbidden'});return true; }
    if(req.method==='GET'){
      try {
        const folder=url.searchParams.get('folder');
        const status=await queue.status(folder);
        const exists=status||await queue.record(folder);
        const body=status??{state:exists?'QUEUED':'NOT_REQUESTED'};
        // Read-only progress facts for the Picker (counts and states only; no tokens, links or captions).
        if(url.searchParams.get('detail')==='1'&&typeof detail==='function')body.detail=await detail(folder).catch(()=>null);
        reply(exists?200:404,body);
      } catch { reply(400,{error:'invalid_episode'}); }
      return true;
    }
    if(req.method!=='POST') { reply(405,{error:'method_not_allowed'});return true; }
    try {
      const body = await readBody();
      if (body?.mode === 'claim-chrome') {
        if(!await validateChromeClaim?.(body))throw Error('CHROME_ATTESTATION_REQUIRED');
        await queue.claimChrome(body);
        reply(200,{ok:true,owner:'chrome'});
        return true;
      }
      if(!enabled()) { reply(503,{error:'api_publisher_disabled'});return true; }
      if (body?.mode === 'prepare') {
        if (typeof preparePlan !== 'function') throw Error('PREPARATION_DISABLED');
        return reply(200, await preparePlan(body)), true;
      }
      reply(202,await queue.request(body));
    }
    catch { reply(409,{error:'publication_request_not_accepted'}); }
    return true;
  };
  return {handle,check,record:queue.record,owner:queue.owner};
}
