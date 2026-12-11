import { createHash } from 'node:crypto';
import { captionSha256 } from './instagram-product-tag-runner.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const hashJson = value => captionSha256(JSON.stringify(value));

export function publicationInputs({dropbox, preflightStore, productTags, graph, expected, readyRoot, now=Date.now, stockBudgetMs=120_000}) {
  async function ready(folder) {
    const source=await dropbox.readFeedFolder(folder);
    if(source.location!=='READY'||source.path!==readyRoot+'/'+folder||source.manifest?.folderName!==folder)throw Error('READY_SOURCE_REQUIRED');
    return source;
  }
  async function revisions(source) {
    if((!Array.isArray(source.manifest.items)||source.manifest.items.length<2||source.manifest.items.length>20)||source.manifest.items.some((item,i)=>item.savedAsset!==`assets/${String(i+1).padStart(2,'0')}.jpg`))throw Error('READY_MANIFEST_INVALID');
    return Promise.all(source.manifest.items.map(async item=>{
      const data = await dropbox.readFeedImage(source.path,item.savedAsset);
      if(typeof data!=='string'||!data.startsWith('data:image/jpeg;base64,'))throw Error('READY_IMAGE_INVALID');
      return hash(Buffer.from(data.slice('data:image/jpeg;base64,'.length),'base64'));
    }));
  }
  const attestationMatches = (stored, plan) => stored?.ok===true &&
    stored.slotIso===plan.slotIso && stored.captionSha256===captionSha256(plan.caption) &&
    stored.proposalSha256===hashJson(plan.mappingProposal) && stored.manifestSha256===hashJson(plan.manifest) &&
    stored.targets?.length===plan.mappingProposal.mappings.length && Date.parse(stored.checkedAt)<Date.parse(plan.slotIso);
  const checkFreshApproval = async plan => attestationMatches(await preflightStore.get(plan.folderName),plan);
  return {
    async prepare({folderName,slotIso,caption,proposal}) {
      const source=await ready(folderName);
      if(typeof caption!=='string'||!caption.trim()||caption.length>2200||!Array.isArray(proposal?.mappings))throw Error('INVALID_PUBLICATION');
      const mappingProposal={...proposal,mappings:proposal.mappings.filter(x=>!x.noTag)};
      const normalizedSlot=new Date(slotIso).toISOString();
      const plan={folderName,slotIso:normalizedSlot,caption,manifest:source.manifest,mappingProposal};
      if(!await checkFreshApproval(plan))throw Error('ATTESTATION_MISMATCH');
      return {...plan,revisions:await revisions(source),approval:{folderName,slotIso:normalizedSlot,attested:true,
        required:mappingProposal.mappings.length,ready:mappingProposal.mappings.length,
        captionSha256:captionSha256(caption),proposalSha256:hashJson(mappingProposal)}};
    },
    async checkReadyRevisions(plan) {
      const source=await ready(plan.folderName);
      return hashJson(source.manifest)===hashJson(plan.manifest) &&
        JSON.stringify(await revisions(source))===JSON.stringify(plan.revisions);
    },
    checkFreshApproval,
    // Result object: the blocked products and their reasons are kept for the publish history and alerts.
    async checkLiveStock(plan) {
      // Every approved tag product is checked (ready must equal the mapping count) within one time budget.
      const response=await productTags.preflight({proposal:plan.mappingProposal,manifest:plan.manifest,deadline:Date.now()+stockBudgetMs});
      const stored=await preflightStore.get(plan.folderName);
      const items=Array.isArray(response?.items)?response.items:[];
      const key=(order,productNo)=>order+':'+productNo;
      const want=plan.mappingProposal.mappings.map(m=>key(m.slideIndex,m.productNo)).sort(), got=items.map(i=>key(i.order,i.productNo)).sort();
      if(JSON.stringify(want)!==JSON.stringify(got)){
        const missing=want.filter(k=>!got.includes(k)), extra=got.filter((k,i)=>!want.includes(k)||got.indexOf(k)!==i);
        return {ok:false,reason:'product_set_mismatch',checked:items.length,approved:want.length,
          products:missing.map(k=>({order:Number(k.split(':')[0]),productNo:Number(k.split(':')[1]),reasons:['not_checked']})),extra};
      }
      const ok=response.ok===true && response.ready===plan.mappingProposal.mappings.length && attestationMatches(stored,plan) &&
        items.every(item=>item.status==='READY'&&stored.targets.some(target=>
          target.order===item.order&&target.productNo===item.productNo&&String(target.productId)===String(item.metaProductId)));
      if(ok)return {ok:true};
      const products=items.filter(item=>item.status!=='READY').map(item=>({order:item.order,productNo:item.productNo,status:item.status,reasons:item.reasons??[]}));
      const accountProblems=response?.account?.ok===false?response.account.problems??[]:[];
      const reason=products.length?'product_not_ready':accountProblems.length?'account_check_failed':!attestationMatches(stored,plan)?'attestation_changed':'product_not_matched';
      return {ok:false,reason,products,problems:[...(response?.problems??[]),...accountProblems]};
    },
    async checkDuplicate(plan) {
      const slot=Date.parse(plan.slotIso);
      const body=await graph.get(`${expected.igUserId}/media`,{fields:'id,caption,timestamp',limit:25});
      if(!Array.isArray(body.data)||body.data.some(row=>!Number.isFinite(Date.parse(row.timestamp))))return 'UNKNOWN';
      const window=slot-5*60_000;
      if(body.paging?.next && !body.data.some(row=>Date.parse(row.timestamp)<window))return 'UNKNOWN';
      if(body.data.some(row=>Date.parse(row.timestamp)>=window&&captionSha256(row.caption)===captionSha256(plan.caption)))return 'DUPLICATE';
      // Instagram's publishing API does not expose the native scheduled calendar.
      return 'CLEAR';
    }
  };
}
