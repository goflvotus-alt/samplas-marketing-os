// The production caller supplies the approved Page credential at runtime.
export function graphPublishingClient({ version, getToken, fetchImpl = fetch, timeoutMs = 30_000, retryDelayMs = 1_000 }) {
  if (!/^v\d+\.\d+$/.test(version)) throw new Error('GRAPH_VERSION_REQUIRED');
  let tokenPromise, tokenUntil=0;
  const request = async (method, path, params) => {
    if (!(method==='GET' ? /^\d+(?:\/(?:media|children))?$/.test(path) : /^\d+\/(?:media|media_publish)$/.test(path))) throw new Error('GRAPH_PATH_NOT_ALLOWED');
    const url = new URL(`https://graph.facebook.com/${version}/${path}`);
    if(!tokenPromise||Date.now()>=tokenUntil){
      tokenUntil=Date.now()+60_000;
      tokenPromise=Promise.resolve().then(getToken).catch(error=>{tokenPromise=null;throw error;});
    }
    const headers = { authorization: `Bearer ${await tokenPromise}` };
    if (method === 'GET') for (const [key,value] of Object.entries(params)) url.searchParams.set(key,value);
    const send = () => fetchImpl(url, { method, headers: { ...headers, ...(method === 'POST' ? {'content-type':'application/json'}:{}) },
      ...(method === 'POST' ? {body:JSON.stringify(params)}:{}), redirect:'error', signal:AbortSignal.timeout(timeoutMs) });
    // Reads get one more try after a network error, timeout or 5xx. A POST is sent once: a lost
    // media_publish response must surface as an unknown outcome, never as a second publish.
    const attempt = () => send().then(r => ({ r }), error => ({ error }));
    let outcome = await attempt();
    if (method === 'GET' && (outcome.error || outcome.r.status >= 500)) {
      await new Promise(r => setTimeout(r, retryDelayMs));
      outcome = await attempt();
    }
    if (outcome.error) throw outcome.error;
    const response = outcome.r;
    const result = await response.json().catch(()=>null);
    if (!response.ok || !result || result.error) {
      const error = new Error('GRAPH_REQUEST_FAILED');
      if(result?.error?.code===190)tokenPromise=null;
      error.status=response.status;
      error.code=Number.isInteger(result?.error?.code)?result.error.code:null;
      throw error;
    }
    return result;
  };
  return {get:(path,params)=>request('GET',path,params),post:(path,params)=>request('POST',path,params)};
}
