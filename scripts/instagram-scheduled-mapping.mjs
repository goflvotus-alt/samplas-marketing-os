// Reuse findings prepared during Claude scheduling. No image model or paid API is involved.
import {buildAutoMapping} from './instagram-product-tag-automap.mjs';
import {checkTagCandidate,MAX_TAGS_PER_POST,MAX_TAGS_PER_SLIDE,preflight,SAMPLAS_META} from './instagram-product-tags.mjs';

export function validateScheduledProposal(p,folderName,slideCount) {
  const problems=[];
  if(p?.schemaVersion!==1 || p?.folderName!==folderName || typeof p?.brand!=='string' || !p.brand.trim() || typeof p?.preparedBy!=='string' || !p.preparedBy.trim())problems.push('proposal_identity');
  if(!Array.isArray(p?.mappings) || p.mappings.length>100) return [...problems,'proposal_mappings'];
  for(const m of p.mappings) {
    if(!Number.isInteger(m?.slideIndex) || m.slideIndex<1 || m.slideIndex>slideCount || !/^assets\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/i.test(m.savedAsset || ''))problems.push('proposal_slide');
    if(typeof m?.reviewRequired!=='boolean' || typeof m?.evidence!=='string' || !m.evidence.trim())problems.push('proposal_evidence');
    if(m.productNo!=null && (!Number.isInteger(m.productNo)||m.productNo<=0))problems.push('proposal_product');
    if(!m.reviewRequired && (!Number.isInteger(m.productNo) || ![m.x,m.y].every(v=>typeof v==='number' && Number.isFinite(v) && v>=0 && v<=1)))problems.push('proposal_coordinates_or_product');
    if(m.metaProductId!=null && (typeof m.metaProductId!=='string' || !/^\d+$/.test(m.metaProductId)))problems.push('proposal_meta_id');
    if([m.color,m.option].some(v=>v!=null && typeof v!=='string'))problems.push('proposal_option');
    if(m.variantCode!=null && (typeof m.variantCode!=='string' || !m.variantCode.trim()))problems.push('proposal_variant');
    // Mixed-brand posts (NEW ARRIVALS): a mapping may name its own brand; proposal.brand stays required.
    if(m.brand!=null && (typeof m.brand!=='string' || !/^[A-Za-z0-9][A-Za-z0-9 .&_/-]{0,60}$/.test(m.brand.trim())))problems.push('proposal_brand');
    if(m.confidence!=null && !(typeof m.confidence==='number' && Number.isFinite(m.confidence) && m.confidence>=0 && m.confidence<=1))problems.push('proposal_confidence');
  }
  return [...new Set(problems)];
}

export async function buildScheduledMapping({proposal,manifest,graph,getCafe24Product,now=Date.now(),expected=SAMPLAS_META}) {
  if(validateScheduledProposal(proposal,manifest?.folderName,manifest?.items?.length).length)throw new Error('invalid_scheduled_proposal');
  if(!Array.isArray(manifest.items) || manifest.items.some((m,i)=>m.order!==i+1) || proposal.mappings.some(m=>manifest.items[m.slideIndex-1]?.savedAsset!==m.savedAsset))throw new Error('proposal_manifest_mismatch');
  const findings={schemaVersion:1,folderName:proposal.folderName,brand:proposal.brand,analyzer:proposal.preparedBy,
    slides:manifest.items.map(m=>({order:m.order,savedAsset:m.savedAsset,items:proposal.mappings.filter(x=>x.slideIndex===m.order).map(x=>({
      label:x.label || 'scheduled garment',brand:x.brand,x:x.x,y:x.y,color:x.color,metaProductId:x.metaProductId,variantCode:x.variantCode,
      candidates:Number.isInteger(x.productNo)?[{productNo:x.productNo,confidence:x.reviewRequired?0:(x.confidence??0),evidence:x.evidence}]:[]
    }))}))};
  const out=await buildAutoMapping({graph,findings,manifest,getCafe24Product,expected,now});
  if(!out.ok)throw new Error('invalid_scheduled_findings');
  for(const s of out.mapping.slides)for(const t of s.tags) {
    const input=proposal.mappings.find(x=>x.slideIndex===s.order && x.productNo===t.productNo);
    Object.assign(t,{color:input.color??null,option:input.option??null,requestedVariantCode:input.variantCode??null,reviewRequired:input.reviewRequired});
    if(input.option && !input.variantCode)Object.assign(t,{status:'TAG_REVIEW_REQUIRED',reason:'option_identifier_required'});
    if(t.status==='PROPOSED') {
      let result;
      try {result=await checkTagCandidate(graph,{...expected,productNo:t.productNo,metaProductId:t.metaProductId,cafe24:await getCafe24Product(t.productNo)});}
      catch {result={ok:false,reason:'candidate_validation_unavailable'};}
      if(!result.ok)Object.assign(t,{status:'TAG_REVIEW_REQUIRED',reason:result.reason});
      else t.approval=result.product.approval;
    }
  }
  out.mapping.source={...out.mapping.source,kind:'claude-scheduled-proposal',state:'AWAITING_HUMAN_APPROVAL',validatedAt:new Date().toISOString()};
  return out.mapping;
}

// NEW ARRIVALS pre-schedule check: the same buildScheduledMapping (and checkTagCandidate) the tag runner uses after
// publishing, GET requests only. Every mapping with a product is a required tag; GRID cover entries (noTag) are not.
// Each mapping is checked on its own so one failed read marks that product CHECK_FAILED, never sold out or ready.
const SOLD_OUT=['cafe24_not_selling_or_hidden','meta_out_of_stock','cafe24_option_out_of_stock'];
const CATALOG_MISSING=['meta_product_not_found','meta_product_id_not_in_group','not_in_ig_search','ambiguous_search_group','cafe24_option_not_found','meta_product_id_required','meta_in_stock_option_missing'];
const MAPPING_REQUIRED=['position_required','brand_mismatch','color_not_in_product','color_unconfirmed','visual_ambiguous_candidates','invalid_coordinates','option_identifier_required','duplicate_product_on_slide','no_catalog_match'];
export function preflightStatus(reasons) {
  const has=(set)=>reasons.some(r=>set.includes(r));
  if(!reasons.length)return 'READY';
  if(reasons.some(r=>![...SOLD_OUT,...CATALOG_MISSING,...MAPPING_REQUIRED].includes(r) && !r.startsWith('group_review_status:')))return 'CHECK_FAILED';
  if(has(SOLD_OUT))return 'SOLD_OUT';
  if(has(CATALOG_MISSING))return 'CATALOG_MISSING';
  if(reasons.some(r=>r.startsWith('group_review_status:')))return 'APPROVAL_REQUIRED';
  return 'MAPPING_REQUIRED';
}

export async function preflightProposal({proposal,manifest,graph:rawGraph,getCafe24Product:rawCafe24,now=Date.now(),expected=SAMPLAS_META,deadline=Infinity,clock=Date.now}) {
  // The time budget also bounds each request: one signal, aborted at the deadline, goes to every Graph and Cafe24 call.
  const budget=Number.isFinite(deadline)?AbortSignal.timeout(Math.max(0,deadline-clock())):null;
  const graph=budget?{get:(path,params)=>rawGraph.get(path,params,{signal:budget}),post:(path,params)=>rawGraph.post(path,params,{signal:budget})}:rawGraph;
  const getCafe24Product=budget?no=>rawCafe24(no,{signal:budget}):rawCafe24;
  const mappings=(Array.isArray(proposal?.mappings)?proposal.mappings:[]).filter(m=>!m?.noTag);
  const clean={...proposal,mappings};
  const problems=validateScheduledProposal(clean,manifest?.folderName,manifest?.items?.length);
  const covered=new Set(mappings.map(m=>m?.slideIndex));
  if (!Array.isArray(manifest?.items) || manifest.items.length < 1 || manifest.items.length > 20 ||
      manifest.items.some((item,i)=>item?.order!==i+1 || (!covered.has(i+1) && !(i===0 && item.id==='na-grid-cover') && !/^EDITORIAL-/.test(manifest.folderName)))) {
    problems.push('required_slide_missing');
  }
  const keys=mappings.map(m=>JSON.stringify([m?.slideIndex,m?.productNo]));
  if(new Set(keys).size!==keys.length)problems.push('duplicate_product_on_slide');
  if(mappings.length>MAX_TAGS_PER_POST || [...covered].some(order=>mappings.filter(m=>m?.slideIndex===order).length>MAX_TAGS_PER_SLIDE))problems.push('tag_limit');
  if(problems.length)return {ok:false,problems,items:[]};
  let account;
  const limited=error=>error?.message==='graph_rate_limited'||error?.status===429||[4,17,32,613,80002].includes(error?.code);
  try {account=await preflight(graph,expected);} catch(error) {account={ok:false,problems:['account_check_failed',...(limited(error)?['graph_rate_limited']:[])]};}
  const views=new Map();
  const cafe24=async(no)=>{if(!views.has(no))views.set(no,await getCafe24Product(no).catch(()=>null));return views.get(no);};
  const items=[];
  for(const m of mappings) {
    const base={order:m.slideIndex,productNo:m.productNo??null,brand:m.brand??null};
    // Past the time budget no new lookup starts; the product is reported unchecked (blocked), never assumed sellable.
    if(clock()>deadline){items.push({...base,status:'CHECK_FAILED',reasons:['check_deadline_exceeded']});continue;}
    if(!Number.isInteger(m.productNo)){items.push({...base,status:'MAPPING_REQUIRED',reasons:['product_required']});continue;}
    let reasons;let tag=null;
    try {
      const out=await buildScheduledMapping({proposal:{...clean,mappings:[m]},manifest,graph,getCafe24Product:cafe24,now,expected});
      const slide=out.slides.find(s=>s.order===m.slideIndex);
      tag=slide?.tags.find(t=>t.productNo===m.productNo)??null;
      reasons=tag?String(tag.reason||'').split(',').filter(Boolean):(slide?.review||[]).map(r=>r.reason);
      if(!tag && !reasons.length)reasons=['not_planned'];
      if(m.reviewRequired)reasons=['position_required',...reasons.filter(r=>r!=='visual_low_confidence')];
      const view=await cafe24(m.productNo);
      if(!view)reasons=['cafe24_lookup_failed'];
      // Cafe24 has stock but Meta has no in-stock row for it: a catalog gap, not a sold-out product.
      else if(reasons.includes('no_in_stock_option'))reasons=reasons.map(r=>r!=='no_in_stock_option'?r:view.options.some(o=>o.available===true)?'meta_in_stock_option_missing':'cafe24_option_out_of_stock');
      if(tag?.status==='PROPOSED' && !tag.approval)reasons.push('approval_unverified');
    } catch(error) {reasons=['candidate_check_failed',...(limited(error)?['graph_rate_limited']:[])];}
    items.push({...base,status:preflightStatus(reasons),reasons,metaProductId:tag?.metaProductId??null});
  }
  const blocked=items.filter(i=>i.status!=='READY');
  return {ok:account.ok && items.length>0 && !blocked.length,account,required:items.length,ready:items.length-blocked.length,items,
    ...(items.length?{}:{problems:['no_required_tags']})};
}
