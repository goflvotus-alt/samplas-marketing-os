// The production caller supplies the approved Page credential at runtime.
export function graphPublishingClient({ version, getToken, fetchImpl = fetch }) {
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
    const response = await fetchImpl(url, { method, headers: { ...headers, ...(method === 'POST' ? {'content-type':'application/json'}:{}) },
      ...(method === 'POST' ? {body:JSON.stringify(params)}:{}), redirect:'error', signal:AbortSignal.timeout(30_000) });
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
