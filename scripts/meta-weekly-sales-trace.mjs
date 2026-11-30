import {cafe24OrderAmount,cafe24OrderItems,cafe24ShippingFee,isCafe24CanceledItem,isCafe24CanceledOrRefunded,isCafe24StoredValuePayment,parseCafe24Money,trustedCafe24OrderDate} from './cafe24-order-amount.mjs';
import {parseMetaContentId} from './meta-product-registry-link.mjs';
import {paymentDay} from './meta-weekly-revenue.mjs';
import {diagnoseAdLanding} from './meta-landing-diagnostics.mjs';

const U='UNAVAILABLE',sum=(rows,key)=>rows.reduce((s,r)=>s+(typeof r[key]==='number'?r[key]:0),0);
const validPaidOrder = order => order?.paid === 'T' && !isCafe24CanceledOrRefunded(order) && cafe24OrderAmount(order) > 0;
// url_tags replace/append to clicked URLs (Meta ad-creative reference), so they win over UTM in each landing/CTA link.
// Every visible link is judged; a catalog's product-feed links are not visible, so a catalog is never judged ALL.
const AD_ID_UTM_LABEL={ALL:'예(전체 링크)',PARTIAL:'일부만',NONE:'아니오',UNVERIFIED:'판정 불가'};
export function effectiveUtm(ad){
 const creative=ad?.creative||{},tags=new URLSearchParams(String(creative.url_tags||ad?.url_tags||'').replace(/^\?/,'')),adId=String(ad?.id||ad?.adId||'');
 const links=diagnoseAdLanding({...ad,creative:{...creative,url_tags:undefined}}).destinationUrls.map(u=>new URL(u).searchParams);
 const effective=(links.length?links:[new URLSearchParams()]).map(l=>{const p=new URLSearchParams(l);for(const [k,v] of tags)p.set(k,v);return p;});
 const ok=effective.map(p=>p.get('utm_content')==='{{ad.id}}'||(!!adId&&p.get('utm_content')===adId)),okCount=ok.filter(Boolean).length;
 const catalog=JSON.stringify(creative).match(/template_url|template_data|product_set_id/);
 const adIdUtm=!links.length&&!okCount?'UNVERIFIED':okCount===ok.length&&!catalog&&links.length?'ALL':okCount?'PARTIAL':catalog?'UNVERIFIED':'NONE';
 const inTags=[...tags.keys()].some(k=>k.startsWith('utm_')),inLink=links.some(l=>[...l.keys()].some(k=>k.startsWith('utm_')));
 return {params:effective.find((p,i)=>ok[i])||effective[0],adIdUtm,linkCount:links.length,catalog:!!catalog,
  utmLocation:inTags&&inLink?'url_tags+landing_url':inTags?'url_tags':inLink?'landing_url':'none'};
}
const publicText=v=>typeof v==='string'||typeof v==='number'?String(v).replace(/[\x00-\x1f\x7f]/g,' ').replace(/[\w.+-]+@[\w.-]+\.[a-z]+/gi,'[REDACTED]').replace(/\b01[016789][- ]?\d{3,4}[- ]?\d{4}\b/g,'[REDACTED]').slice(0,300):'';
const money=v=>parseCafe24Money(v);
const purchase=rows=>{const r=Array.isArray(rows)?rows.find(r=>['purchase','offsite_conversion.fb_pixel_purchase'].includes(r.action_type)):null;return r&&Number.isFinite(Number(r.value))?Number(r.value):null;};
export const safeWeeklyProductName=v=>/개인결제창/.test(String(v||''))?'개인결제창 [개인정보 제거 / 실상품 미확인]':publicText(v);
const safeMetaProductId=v=>{const raw=publicText(v);if(!/개인결제창/.test(raw))return raw;const p=parseMetaContentId(raw);return p.valid?`${p.cafe24ProductNo}.${p.variantCode}, 개인결제창 [개인정보 제거]`:'UNAVAILABLE [개인결제창]';};

// These GET callbacks must not refresh credentials. Errors leave partial evidence, never guessed money.
export async function fetchWeeklyItemPayments({codes,get,batchSize=30}){
 const unique=[...new Set(codes.filter(c=>typeof c==='string'&&c))],rows=[],errors=[];
 for(let i=0;i<unique.length;i+=batchSize){
  let body;try{body=await get('/orders/paymentamount',{order_item_code:unique.slice(i,i+batchSize).join(',')});}
  catch(e){body={error:{code:e?.status||0}};}
  if(body?.error){
   const message=String(body.error.message||'');
   errors.push({code:Number(body.error.code)||0,reason:/version|버전/i.test(message)?'API_VERSION_UNAVAILABLE':/자동.?계산|automatic.*calculat/i.test(message)?'AUTO_CALCULATION_UNAVAILABLE':'PAYMENT_LOOKUP_FAILED'});break;
  }
  const records=Array.isArray(body)?body:body?.paymentamount;
  if(!Array.isArray(records)){errors.push({code:0,reason:'PAYMENT_RESPONSE_SHAPE'});break;}
  const requested=new Set(unique.slice(i,i+batchSize));
  for(const r of records){if(!requested.has(r?.order_item_code)){errors.push({code:0,reason:'UNREQUESTED_PAYMENT_RECORD'});continue;}
   rows.push({order_item_code:r.order_item_code,payment_amount:money(r.payment_amount),actual_payment_amount:money(r.actual_payment_amount)});
  }
 }
 if(!errors.length&&new Set(rows.map(r=>r.order_item_code)).size!==unique.length)errors.push({code:200,reason:'PAYMENT_RECORDS_MISSING'});
 return {rows,errors,completeness:errors.length?'PARTIAL':'COMPLETE'};
}

export function buildWeeklySalesTrace({since,until,actualOrders,analytics,payments,metaProducts,tracking,customerTypes={},ads=[],metaSummary}={}){
 const warnings=new Set(),orders=[],details=[],seen=new Map(),amounts=new Map();
 for(const p of payments?.rows||[]){if(amounts.has(p.order_item_code)){warnings.add('DUPLICATE_PAYMENT_RECORD');amounts.set(p.order_item_code,null);}else amounts.set(p.order_item_code,money(p.actual_payment_amount)??money(p.payment_amount));}
 let candidates=[],orderDay=trustedCafe24OrderDate,basis='ORDER_DATE';
 // Same basis as REPORT and ISSUE_EVIDENCE: KST payment-date orders when the pay_date query is present.
 const paid=actualOrders?.paymentOrders;
 if(paid?.dateType==='pay_date'&&Array.isArray(paid.orders)){candidates=paid.orders;basis='PAY_DATE';orderDay=o=>paymentDay(o?.payment_date||o?.paid_date);if(paid.coverage?.completeness!=='COMPLETE')warnings.add('ALL_ORDERS_UNVERIFIED');}
 else if(Array.isArray(actualOrders?.analyticsOrders)){candidates=actualOrders.analyticsOrders;if(!actualOrders.analyticsOrdersComplete||actualOrders.analyticsOrdersCoverage?.completeness&&actualOrders.analyticsOrdersCoverage.completeness!=='COMPLETE')warnings.add('ALL_ORDERS_UNVERIFIED');}
 else if(Array.isArray(actualOrders)){candidates=actualOrders;warnings.add('ALL_ORDERS_UNVERIFIED');}
 else if(Array.isArray(actualOrders?.orders)&&!actualOrders.trackingQueries){candidates=actualOrders.orders;if(actualOrders.coverage?.completeness!=='COMPLETE')warnings.add('ALL_ORDERS_UNVERIFIED');}
 else warnings.add('ALL_ORDERS_UNAVAILABLE');
 for(const o of candidates){
  const id=typeof o?.order_id==='string'?o.order_id:null,date=orderDay(o);
  if(!id||!date){warnings.add('ORDER_ID_OR_DATE_MISSING');continue;}if(date<since||date>until){warnings.add('ORDER_OUTSIDE_PERIOD');continue;}
  if(seen.has(id)){warnings.add('DUPLICATE_ORDER');if(seen.get(id)!==JSON.stringify(o))warnings.add('CONFLICTING_ORDER');continue;}seen.set(id,JSON.stringify(o));
  const canceled=isCafe24CanceledOrRefunded(o),items=cafe24OrderItems(o),unique=new Map();
  for(const item of items){const key=item.order_item_code;if(!key){warnings.add('ITEM_ID_MISSING');continue;}if(unique.has(key)){warnings.add('DUPLICATE_ITEM');if(JSON.stringify(unique.get(key))!==JSON.stringify(item))warnings.add('CONFLICTING_ITEM');continue;}unique.set(key,item);}
  if(!unique.size)warnings.add('ORDER_ITEMS_MISSING');
  const active=[...unique.values()].filter(i=>!canceled&&!isCafe24CanceledItem(i));
  const rawCash=money(o.actual_order_amount?.payment_amount??o.actual_payment_amount??o.payment_amount),shipping=cafe24ShippingFee(o);
  let revenue=cafe24OrderAmount(o);if(!canceled&&(rawCash===null||revenue===0&&String(o.paid).toUpperCase()==='T')){warnings.add('ORDER_PAYMENT_UNVERIFIED');revenue=null;}
  const currentCash=canceled?0:rawCash;
  const linePayments=active.map(i=>amounts.get(i.order_item_code)??money(i.actual_payment_amount??i.payment_amount));
  const cashExact=linePayments.every(v=>v!==null)&&linePayments.reduce((s,n)=>s+n,0)===currentCash-shipping;
  const salesExact=linePayments.every(v=>v!==null)&&revenue!==null&&linePayments.reduce((s,n)=>s+n,0)===revenue-shipping;
  if(active.length>1&&linePayments.every(v=>v!==null)&&!salesExact)warnings.add('ITEM_PAYMENT_RECONCILIATION_FAILED');
  const mine=[];for(const i of unique.values()){
   const excluded=canceled||isCafe24CanceledItem(i),quantity=typeof i.quantity!=='object'&&String(i.quantity??'').trim()!==''&&Number.isInteger(Number(i.quantity))&&Number(i.quantity)>0?Number(i.quantity):null;
   if(quantity===null)warnings.add('ITEM_QUANTITY_MISSING');
   const name=safeWeeklyProductName(i.product_name||i.name),privatePayment=/개인결제창/.test(name),brand=privatePayment?null:publicText(name.match(/^\[([^\]]+)\]/)?.[1])||null;
   if(privatePayment)warnings.add('PRIVATE_PAYMENT_PRODUCT_UNKNOWN');
   const direct=amounts.get(i.order_item_code)??money(i.actual_payment_amount??i.payment_amount);
   const row={orderId:id,date,orderTime:publicText(o.order_date),itemId:publicText(i.order_item_code),brand,productName:name,productNo:publicText(i.product_no),variant:publicText(i.variant_code||i.sku),option:publicText(i.option_value||i.option_name||i.option)||'(옵션 없음)',quantity,retainedQuantity:excluded?0:quantity,
    paidAmount:excluded?0:active.length===1&&currentCash!==null?currentCash-shipping:cashExact?direct:null,
    salesAmount:excluded?0:active.length===1&&revenue!==null?revenue-shipping:salesExact?direct:null,
    status:publicText(i.order_status||i.status_code),claim:publicText(i.status_text||i.status),excluded,privatePayment,refundDate:publicText(i.refund_date)||null,claimDate:publicText(i.return_confirmed_date||i.cancel_date||i.return_request_date)||null,
    amountBasis:excluded?'EXCLUDED_COMPLETED_CLAIM':active.length===1?'SINGLE_RETAINED_ITEM_EX_SHIPPING':salesExact?'ITEM_PAYMENT_API_RECONCILED':'UNAVAILABLE_NO_ALLOCATION'};
   details.push(row);mine.push(row);
  }
  const allocated=sum(mine,'salesAmount'),unallocated=revenue===null?null:revenue-shipping-allocated;
  if(unallocated!==0)warnings.add('ITEM_AMOUNTS_UNAVAILABLE');
  const initialCash=money(o.initial_order_amount?.payment_amount);
  // Stored-value orders carry 0 cash; compare on the restored V2 basis, as ISSUE_EVIDENCE does.
  const stored=initialCash===0&&isCafe24StoredValuePayment(o),initialBasis=stored?cafe24OrderAmount({...o,actual_order_amount:o.initial_order_amount}):initialCash,currentBasis=canceled?0:stored?revenue:currentCash;
  orders.push({orderId:id,date,revenue,paid:o.paid==='T',customerType:validPaidOrder(o)&&['NEW','REPEAT','GUEST'].includes(customerTypes[id])?customerTypes[id]:'UNKNOWN',shipping,cash:currentCash,initialCash,storedValue:!canceled&&currentCash===0&&isCafe24StoredValuePayment(o),initialAmount:initialBasis,refundAmount:initialBasis!==null&&currentBasis!==null?initialBasis-currentBasis:null,unallocated,quantity:mine.some(r=>r.retainedQuantity===null)?null:sum(mine,'retainedQuantity'),excluded:canceled});
 }
 const productsMap=new Map();for(const row of details){const key=JSON.stringify([row.brand,row.productNo,row.variant,row.productName,row.option]);if(!productsMap.has(key))productsMap.set(key,{brand:row.brand,productNo:row.productNo,variant:row.variant,productName:row.productName,option:row.option,lines:[]});productsMap.get(key).lines.push(row);}
 const products=[...productsMap.values()].map(p=>({...p,quantity:p.lines.some(r=>r.retainedQuantity===null)?null:sum(p.lines,'retainedQuantity'),amount:p.lines.some(r=>r.salesAmount===null)?null:sum(p.lines,'salesAmount'),knownAmount:sum(p.lines,'salesAmount'),unknownAmountLines:p.lines.filter(r=>r.salesAmount===null).length}));
 const analyticsRows=Array.isArray(analytics?.data?.orderdetails)?analytics.data.orderdetails:Array.isArray(analytics?.orderdetails)?analytics.orderdetails:[];
 if(analytics?.coverage?.completeness&&analytics.coverage.completeness!=='COMPLETE'||!analytics)warnings.add('ANALYTICS_UNVERIFIED');
 const acquisition=new Map();for(const a of analyticsRows){if(acquisition.has(a.order_id)){warnings.add('DUPLICATE_ANALYTICS_ORDER');acquisition.set(a.order_id,null);}else acquisition.set(a.order_id,a);}
 const adIds=new Set(ads.map(a=>String(a.adId))),byName=new Map();for(const a of ads){const name=String(a.adName||'').trim().normalize('NFC');if(!byName.has(name))byName.set(name,new Set());byName.get(name).add(String(a.adId));}
 const utmRows=(tracking?.rows||[]).map(a=>{const {params,utmLocation,adIdUtm,linkCount,catalog}=effectiveUtm(a);const adId=publicText(a.id||a.adId),utmContent=publicText(params.get('utm_content'));return {adId,adName:publicText(a.name||a.adName),utmSource:publicText(params.get('utm_source')),utmMedium:publicText(params.get('utm_medium')),utmCampaign:publicText(params.get('utm_campaign')),utmContent,utmLocation,adIdUtm,linkCount,catalog,legacyGhost:/^meta_[a-z0-9_]+$/.test(params.get('ghost_mall_id')||'')?params.get('ghost_mall_id'):''};});
 const trackedOrders=orders.map(o=>{
  const a=acquisition.get(o.orderId),content=String(a?.content||'').trim();
  const paid=['ig','meta','facebook','instagram','fb'].includes(String(a?.ad||'').toLowerCase())&&String(a?.medium||'').toLowerCase()==='paid';
  const ids=byName.get(content.normalize('NFC'));
  const configured=utmRows.filter(t=>adIds.has(t.adId)&&content&&t.utmContent===content&&!content.includes('{{')&&
   t.utmCampaign&&t.utmCampaign===a?.campaign&&t.utmMedium==='paid'&&t.utmSource.toLowerCase()===String(a?.ad||'').toLowerCase());
  const names=content&&ids?.size===1?[...ids]:[];
  const candidates=new Set([...names,...configured.map(t=>t.adId)]);
  const candidateAdId=candidates.size===1?[...candidates][0]:null;
  return {orderId:o.orderId,source:publicText(a?.ad),medium:publicText(a?.medium),campaign:publicText(a?.campaign),content:publicText(a?.content),
   grade:paid?(adIds.has(content)?'G1_AD_ID':candidateAdId?configured.length?'UTM_TAG_MATCH':'G2_AD_NAME':'G3_UNMATCHED'):[a?.ad,a?.medium,a?.campaign,a?.content].some(Boolean)?'OTHER_INFLOW':'NO_INFLOW',
   candidateAdId:paid?candidateAdId:null,eventMatch:'NOT TRACEABLE'};
 });
 warnings.add('GHOST_MALL_ID_UNVERIFIED');
 if(tracking?.completeness!=='COMPLETE')warnings.add('AD_UTM_UNAVAILABLE');
 const adTotals=new Map(ads.map(a=>[String(a.adId??a.ad_id??''),a]));
 const metaGroups=new Map();for(const row of metaProducts?.rows||[]){
  const id=safeMetaProductId(row.product_id||row.contentId),adId=publicText(row.ad_id??row.adId),key=JSON.stringify([adId,id]),parsed=parseMetaContentId(id),count=purchase(row.actions)??(Number.isFinite(row.purchaseCount)?row.purchaseCount:null);
  if(!metaGroups.has(key))metaGroups.set(key,{adId,adName:publicText(row.ad_name??row.adName??adTotals.get(adId)?.adName),productId:id,productNo:parsed.valid?String(parsed.cafe24ProductNo):null,variant:parsed.valid?parsed.variantCode:null,metaPurchases:0,unknownPurchases:false});
  const g=metaGroups.get(key);if(count===null)g.unknownPurchases=true;else g.metaPurchases+=count;
 }
 const metaProductRows=[...metaGroups.values()].map(g=>{const matched=products.filter(p=>p.productNo===g.productNo&&p.variant===g.variant),productOnly=g.productNo&&products.some(p=>p.productNo===g.productNo);return {...g,metaPurchases:g.unknownPurchases?null:g.metaPurchases,actualQuantity:matched.length&&!matched.some(p=>p.quantity===null)?sum(matched,'quantity'):null,actualAmount:matched.length&&!matched.some(p=>p.amount===null)?sum(matched,'amount'):null,match:matched.length?'PRODUCT_VARIANT_ID':productOnly?'PRODUCT_NO_ONLY':'UNRESOLVED',note:'광고 노출 상품 기준 집계. 실제 판매 상품 및 Meta 개별 구매 이벤트와 주문의 일대일 연결 아님.'};});
 if(metaProducts?.completeness!=='COMPLETE')warnings.add('META_PRODUCT_INSIGHTS_UNAVAILABLE');
 const metaProductPurchases=metaProducts?.completeness==='COMPLETE'&&!metaProductRows.some(r=>r.metaPurchases===null)?sum(metaProductRows,'metaPurchases'):null;
 if(typeof metaSummary?.purchases==='number'&&metaProductPurchases!==null&&metaSummary.purchases!==metaProductPurchases)warnings.add('META_PRODUCT_PURCHASE_TOTAL_DIFF');
 const metaAdDifferences=[...adTotals].map(([adId,ad])=>{
  const rows=metaProductRows.filter(r=>r.adId===adId),total=Number.isFinite(ad.purchases)?ad.purchases:null,productTotal=metaProducts?.completeness==='COMPLETE'&&rows.every(r=>r.metaPurchases!==null)?sum(rows,'metaPurchases'):null,difference=total!==null&&productTotal!==null?total-productTotal:null;
  if(difference<0)warnings.add('META_AD_PRODUCT_PURCHASE_EXCEEDS_TOTAL');
  return {adId:publicText(adId),adName:publicText(ad.adName??ad.ad_name),productId:'product_id 없음 / 상품별 분해 불가',metaPurchases:difference!==null&&difference>=0?difference:null,adPurchases:total,productPurchases:productTotal,match:'NOT_TRACEABLE',note:difference===null?'광고별 비교 근거 미확인. 원인 확정 불가.':difference<0?'상품별 구매가 광고 전체 구매를 초과함. 원인 확정 불가.':'광고별 전체 구매와 product_id 구매 합계의 산술 차이. 누락 원인 및 실제 판매 상품은 확정하지 않음.'};
 });
 for(const e of payments?.errors||[])warnings.add(e.reason);
 const dates=[];for(let at=Date.parse(since+'T00:00:00Z');at<=Date.parse(until+'T00:00:00Z');at+=86400000)dates.push(new Date(at).toISOString().slice(0,10));
 const unverified=warnings.has('ALL_ORDERS_UNVERIFIED')||warnings.has('ALL_ORDERS_UNAVAILABLE');
 const daily=dates.map(date=>{const rows=orders.filter(o=>o.date===date);return {date,orders:unverified?null:rows.length,quantity:unverified||rows.some(o=>o.quantity===null)?null:sum(rows,'quantity'),revenue:unverified||rows.some(o=>o.revenue===null)?null:sum(rows,'revenue'),cash:unverified||rows.some(o=>o.cash===null)?null:sum(rows,'cash'),unallocated:unverified||rows.some(o=>o.unallocated===null)?null:sum(rows,'unallocated')};});
 return {basis,completeness:warnings.size?'PARTIAL':'COMPLETE',warnings:[...warnings],orders,details,products,metaProducts:metaProductRows,metaAdDifferences,tracking:{orders:trackedOrders,ads:utmRows,deliveringAds:ads.map(a=>({adId:a.adId,adsetId:a.adsetId,campaignId:a.campaignId})),queries:(actualOrders?.trackingQueries||[]).map(q=>({code:publicText(q.code),ok:q.ok===true,complete:q.complete===true,count:q.count??null}))},daily,
  summary:{orders:unverified?null:orders.length,quantity:unverified||orders.some(o=>o.quantity===null)?null:sum(orders,'quantity'),revenue:unverified||orders.some(o=>o.revenue===null)?null:sum(orders,'revenue'),cash:unverified||orders.some(o=>o.cash===null)?null:sum(orders,'cash'),shipping:sum(orders,'shipping'),unallocated:orders.some(o=>o.unallocated===null)?null:sum(orders,'unallocated'),knownItemRevenue:sum(details,'salesAmount'),ordersWithoutInflow:trackedOrders.filter(r=>r.grade==='NO_INFLOW').length,matchedPurchaseEvents:0,metaProductPurchases,metaAccountPurchases:metaSummary?.purchases??null,unknownItemAmounts:details.filter(r=>r.salesAmount===null).length,privatePaymentItems:details.filter(r=>r.privatePayment).length}};
}

function sheet(wb,name,fields){const s=wb.addWorksheet(name);s.columns=fields.map(([key,header,width])=>({key,header,width:width||24,style:{numFmt:['paidAmount','salesAmount','amount','knownAmount','revenue','cash','initialCash','shipping','unallocated','actualAmount','orderCash','orderRefund','refundAmount'].includes(key)?'#,##0"원"':'General'}}));s.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};s.getRow(1).alignment={wrapText:true,vertical:'middle'};s.getRow(1).height=36;s.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF334155'}};s.views=[{state:'frozen',ySplit:1}];s.autoFilter={from:{row:1,column:1},to:{row:1,column:fields.length}};return s;}
const add=(sh,rows)=>{for(const row of rows){const added=sh.addRow(Object.fromEntries(Object.entries(row).filter(([,v])=>!Array.isArray(v)&&typeof v!=='object'||v===null).map(([k,v])=>[k,v??U])));added.alignment={wrapText:true,vertical:'middle'};added.height=36;added.eachCell(c=>{if(c.value===U)c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFFFF1DB'}};});}};
function totals(sh,label,keys){const end=sh.rowCount,row=sh.addRow({[sh.columns[0].key]:label});row.font={bold:true};for(const key of keys){const column=sh.getColumn(key),values=Array.from({length:end-1},(_,i)=>sh.getRow(i+2).getCell(column.number).value);row.getCell(column.number).value=values.every(v=>typeof v==='number')&&values.length?{formula:`SUM(${column.letter}2:${column.letter}${end})`,result:values.reduce((s,n)=>s+n,0)}:U;}}
// Order match status comes only from the existing pay-date revenue evidence (G1 + Analytics paid + Admin order ID).
// G2 names stay candidates; nothing here creates a new match.
export function attachWeeklyOrderMatch(trace,evidence,{attribution}={}){
 if(!trace)return trace;
 const linked=new Map((evidence?.linkEvidence||[]).map(l=>[l.orderId,l])),known=Number.isInteger(evidence?.linkedOrders)&&evidence.unknownLinkOrders===0;
 const inflow=new Map(trace.tracking.orders.map(r=>[r.orderId,r]));
 for(const o of trace.orders){
  const r=inflow.get(o.orderId)||{},l=linked.get(o.orderId);
  const [status,reason]=o.excluded?['EXCLUDED_CANCELED','취소·반품 완료 · 집계 제외']
   :!known?['UNKNOWN',`매칭 검증 불가 · ${(evidence?.reasons||['REVENUE_EVIDENCE_UNAVAILABLE']).join(', ')}`]
   :l?['MATCHED',`G1 · ${l.basis}`]
   :r.grade==='G2_AD_NAME'?['UNMATCHED','G2_AD_NAME 광고명 후보 · 광고 ID 불일치로 매칭 미인정']
   :r.grade==='G3_UNMATCHED'?['UNMATCHED','Meta paid 유입이나 content가 집행 광고 ID/광고명과 불일치']
   :r.grade==='OTHER_INFLOW'?['UNMATCHED',`Meta 외 유입 · ${r.source||'-'}/${r.medium||'-'}`]
   :['UNMATCHED','Analytics 유입 기록 없음 (NO_INFLOW)'];
  o.matchStatus=status;o.matchReason=reason;o.matchAdId=l?.adId??null;o.matchGrade=r.grade??null;
  const candidate=known&&['G2_AD_NAME','UTM_TAG_MATCH'].includes(r.grade)&&r.candidateAdId;
  o.attributionStatus=!o.paid||o.excluded?'EXCLUDED':l&&known?'CONFIRMED':candidate?'MATCHED':'UNATTRIBUTED';
  o.attributionAdId=o.attributionStatus==='CONFIRMED'?l.adId:candidate||null;
  o.attributionReason=candidate?`${r.grade} · Cafe24 paid UTM + unique ad mapping; exact delivering ID unavailable`:reason;
  Object.assign(r,{matchStatus:status,attributionStatus:o.attributionStatus,adId:o.attributionAdId,note:o.attributionReason});
 }
 const firstRow=new Set();for(const d of trace.details){const o=trace.orders.find(x=>x.orderId===d.orderId),first=!firstRow.has(d.orderId);firstRow.add(d.orderId);Object.assign(d,{matchStatus:o?.matchStatus,attributionStatus:o?.attributionStatus,attributionAdId:o?.attributionAdId,customerType:o?.customerType,matchGrade:o?.matchGrade,orderCash:first?o?.cash:null,orderRefund:first?o?.refundAmount:null});}
 const matched=trace.orders.filter(o=>o.matchStatus==='MATCHED'),counted=trace.orders.filter(o=>!o.excluded);
 const m={paidOrders:evidence?.onlineOrders??null,matched:known?evidence.linkedOrders:null,unmatched:known?evidence.unlinkedOrders:null,unknown:evidence?.unknownLinkOrders??null,
  matchedPayment:known?(matched.some(o=>o.initialAmount===null)?null:sum(matched,'initialAmount')):null,matchedNet:known?evidence.verifiedRevenue:null,
  g2Candidates:counted.filter(o=>o.matchGrade==='G2_AD_NAME').length,g3Unmatched:counted.filter(o=>o.matchGrade==='G3_UNMATCHED').length,metaPurchases:trace.summary.metaAccountPurchases,metaClick:attribution?.completeness==='COMPLETE'?attribution.totals.click.purchases:null,metaView:attribution?.completeness==='COMPLETE'?attribution.totals.view.purchases:null};
 if(m.paidOrders!==null&&counted.length!==m.paidOrders){trace.warnings.push('MATCH_ORDER_COUNT_MISMATCH');trace.completeness='PARTIAL';}
 if(known&&m.matched+m.unmatched!==m.paidOrders){trace.warnings.push('MATCH_SUM_MISMATCH');trace.completeness='PARTIAL';}
 trace.match=m;
 trace.attributionCoverage=known?'COMPLETE':'PARTIAL';
 trace.attribution=summarizeTraceAttribution(trace.orders,{complete:known});
 // Separate evidence tiers so a zero G1 total is never read as zero Meta ad revenue.
 m.candidateNet=trace.attribution?.MATCHED?.net??null;m.otherInflow=counted.filter(o=>o.matchGrade==='OTHER_INFLOW').length;m.noInflow=counted.filter(o=>!o.matchGrade||o.matchGrade==='NO_INFLOW').length;
 const delivering=new Map(trace.tracking.deliveringAds.map(ad=>[ad.adId,ad]));
 const groups=new Map();
 for(const order of trace.orders) {
  if(!['CONFIRMED','MATCHED'].includes(order.attributionStatus))continue;
  const ad=delivering.get(order.attributionAdId);
  for(const [level,id] of [['campaign',ad?.campaignId],['adset',ad?.adsetId],['ad',order.attributionAdId]]) {
   if(!id)continue;
   const key=JSON.stringify([level,id,order.attributionStatus]);
   if(!groups.has(key))groups.set(key,[]);
   groups.get(key).push(order);
  }
 }
 trace.attributionLevels=[...groups].map(([key,orders])=>{
  const [level,id,status]=JSON.parse(key);
  return {level,id,status,orders:orders.length,net:orders.some(order=>order.revenue===null)?null:sum(orders,'revenue')};
 });
 return trace;
}

export function summarizeTraceAttribution(orders,{complete=true}={}) {
 return Object.fromEntries(['CONFIRMED','MATCHED','UNATTRIBUTED'].map(status=>{
  const rows=orders.filter(order=>order.attributionStatus===status);
  const known=complete||rows.length>0;
  const net=!known||rows.some(order=>order.revenue===null)?null:sum(rows,'revenue');
  return [status,{orders:known?rows.length:null,net,newCustomers:rows.filter(o=>o.customerType==='NEW').length,repeatCustomers:rows.filter(o=>o.customerType==='REPEAT').length,unknownCustomers:rows.filter(o=>o.customerType==='UNKNOWN').length}];
 }));
}

export function addWeeklySalesTraceSheets(wb,trace,{monthly=false}={}){
 const period=monthly?'월간 합계':'주간 합계';
 const detail=sheet(wb,'ORDER_DETAIL',[['orderTime','주문일시 (KST)',28],['orderId','주문번호'],['attributionStatus','귀속 상태',20],['attributionAdId','근거 광고 ID'],['customerType','고객 유형'],['matchStatus','Meta 광고 매칭',20],['matchGrade','유입 등급 (G1/G2 후보/G3)',20],['orderCash','주문 결제액 (주문 첫 행만)'],['orderRefund','주문 환불·취소액 (주문 첫 행만)'],['itemId','주문품목 코드',28],['brand','브랜드 (상품명 표기)',34],['productName','상품명',80],['option','옵션 / 사이즈 / 컬러',36],['quantity','주문 수량'],['retainedQuantity','유지 수량'],['paidAmount','품목 유지 결제액'],['salesAmount','품목 V2 운영 매출'],['status','주문 상태'],['claim','취소·반품 상태'],['privatePayment','개인결제창'],['refundDate','실제 환불일',28],['claimDate','클레임일',28],['amountBasis','금액 근거',42]]);add(detail,trace.details);
 if(trace.attribution) {
  const statuses=sheet(wb,'CAFE24 ATTRIBUTION',[['grade','귀속 상태'],['orders','결제 주문'],['revenue','Cafe24 유지 매출'],['newCustomers','신규 주문'],['repeatCustomers','재구매 주문'],['unknownCustomers','고객 미확인']]);
  add(statuses,Object.entries(trace.attribution).map(([grade,v])=>({grade,...v,revenue:v.net})));
  statuses.addRow({grade:`증빙 ${trace.attributionCoverage} · MATCHED 후보는 CONFIRMED 매출과 합산하지 않음`});
  const levels=sheet(wb,'CAFE24 AD LEVELS',[['level','집계 수준'],['id','Meta ID'],['status','귀속 증빙'],['orders','결제 주문'],['revenue','Cafe24 유지 매출']]);
  add(levels,trace.attributionLevels.map(row=>({...row,revenue:row.net})));
 }
 const products=sheet(wb,'PRODUCT SUMMARY',[['brand','브랜드',34],['productName','상품명',80],['productNo','Cafe24 상품번호'],['variant','옵션 코드'],['option','옵션',36],['quantity','유지 판매 수량'],['amount','상품별 V2 매출'],['knownAmount','확인된 품목 소계'],['unknownAmountLines','금액 미확인 품목 수']]);add(products,trace.products);
 const meta=sheet(wb,'META_PRODUCTS',[['adId','광고 ID'],['adName','광고명',42],['productId','Meta product_id',70],['productNo','Cafe24 상품번호'],['variant','옵션 코드'],['metaPurchases','Meta 귀속 구매 (광고 노출 상품 기준 · 실제 판매 상품 아님)',44],['adPurchases','광고 전체 구매'],['productPurchases','광고 product_id 구매 합계'],['actualQuantity','Cafe24 유지 수량'],['actualAmount','Cafe24 V2 상품 매출'],['match','상품 식별 근거'],['note','한계',90]]);add(meta,trace.metaProducts);add(meta,trace.metaAdDifferences||[]);meta.eachRow((r,n)=>{if(n>1)r.height=60;});if(!trace.metaProducts.length)meta.addRow({note:'UNAVAILABLE — product_id Insights 미확인. 0건으로 해석하지 말 것.'});
 const productNote=meta.addRow({note:`product_id 구매 집계 ${trace.summary.metaProductPurchases??U} / 계정 구매 ${trace.summary.metaAccountPurchases??U}. 차이를 주문·상품에 배분하지 않음. 일치 주문품목이 없는 ID는 실판매 0으로 단정하지 않음.`});productNote.alignment={wrapText:true,vertical:'middle'};productNote.height=54;
 const diagnostics=sheet(wb,'TRACKING_DIAGNOSTICS',[['kind','구분'],['orderId','주문번호'],['adId','광고 ID'],['adName','광고명',42],['source','source'],['medium','medium'],['campaign','campaign'],['content','content'],['grade','G1 ID / G2 광고명 후보'],['attributionStatus','귀속 상태',20],['matchStatus','Meta 광고 매칭 결과',20],['eventMatch','구매 이벤트 연결'],['note','매칭 근거 / 실패 사유',90]]);
 add(diagnostics,trace.tracking.orders.map(r=>({kind:'ORDER_INFLOW',...r})));add(diagnostics,trace.tracking.ads.map(r=>({kind:'AD_UTM',adId:r.adId,adName:r.adName,source:r.utmSource,medium:r.utmMedium,campaign:r.utmCampaign,content:r.utmContent,eventMatch:'NOT TRACEABLE',note:[`UTM 위치=${r.utmLocation}; 광고 ID UTM=${AD_ID_UTM_LABEL[r.adIdUtm]}; 확인 링크 ${r.linkCount}개${r.catalog?' (카탈로그: 상품 피드 링크 미확인)':''}`,r.legacyGhost?`설정된 ghost_mall_id=${r.legacyGhost}; 주문 유입 기록으로의 전달은 미검증`:''].filter(Boolean).join(' · ')})));
 add(diagnostics,trace.tracking.queries.map(q=>({kind:'LEGACY_QUERY',note:`${q.code}: ok=${q.ok}; complete=${q.complete}; count=${q.count??U}`})));
 diagnostics.addRow({kind:'NO_INFLOW',note:`유입 정보 없는 주문 ${trace.summary.ordersWithoutInflow}건. G1은 유입 ID 일치, G2는 광고명 후보이며 구매 이벤트 연결이 아님.`});for(const warning of trace.warnings)diagnostics.addRow({kind:'WARNING',note:warning});
 const day=trace.basis==='PAY_DATE'?'결제일 (KST)':'주문일 (KST)';
 const daily=sheet(wb,'DAILY SALES',[['date',day],['orders','주문 수'],['quantity','유지 수량'],['revenue','V2 운영 매출'],['cash','취소·반품완료 제외 결제액'],['unallocated','품목 미배분 매출']]);add(daily,trace.daily);
 const orders=sheet(wb,'ORDER_TOTALS',[['orderId','주문번호'],['date',day],['quantity','유지 수량'],['revenue','V2 운영 매출'],['cash','유지 결제액'],['initialCash','최초 결제액 원본'],['refundAmount','환불·취소액 (최초-유지)'],['attributionStatus','귀속 상태',20],['attributionAdId','근거 광고 ID'],['customerType','고객 유형'],['matchStatus','Meta 광고 매칭',20],['matchReason','매칭 근거 / 실패 사유',60],['shipping','배송비'],['unallocated','품목 미배분 매출'],['excluded','완료 취소·반품 제외']]);add(orders,trace.orders);
 totals(detail,'확인 소계',['quantity','retainedQuantity','paidAmount','salesAmount']);totals(products,`${period} (미확인 제외 불가)`,['quantity','amount','knownAmount','unknownAmountLines']);totals(daily,period,['orders','quantity','revenue','cash','unallocated']);totals(orders,period,['quantity','revenue','cash','initialCash','refundAmount','shipping','unallocated']);
 const summary=wb.getWorksheet('SUMMARY');if(summary){summary.addRow([]);for(const [label,value]of [['전체 Cafe24 주문 수',trace.summary.orders],['전체 유지 판매 수량',trace.summary.quantity],['전체 Cafe24 V2 운영 매출',trace.summary.revenue],['전체 Cafe24 유지 결제액',trace.summary.cash],['품목 금액 미배분',trace.summary.unallocated],['판매 추적 검증',trace.completeness],['환불일 기준 실지급 환불액',U],...(trace.match?[['Cafe24 전체 결제 주문 (결제일 기준)',trace.match.paidOrders],['Meta 광고 ID 확정 주문 (G1)',trace.match.matched],['광고 ID 미확정 주문',trace.match.unmatched],['매칭 검증 불가 주문',trace.match.unknown],['G2 광고명 후보 (확정 미포함)',trace.match.g2Candidates],['G2 광고명 후보 순매출 (확정 미포함)',trace.match.candidateNet],['G3 Meta 채널만 확인 (광고 ID·광고명 불일치)',trace.match.g3Unmatched],['Meta 외 채널 유입 주문',trace.match.otherInflow],['추적 불가 주문 (Analytics 유입 기록 없음)',trace.match.noInflow],['광고 ID 확정 주문 실제 결제금액 (G1만 · 전체 광고 매출 아님)',trace.match.matchedPayment],['광고 ID 확정 주문 순매출 (G1만 · 전체 광고 매출 아님)',trace.match.matchedNet],['Meta 보고 구매 (Meta 귀속 · 별도 기준)',trace.match.metaPurchases]]:[])]){const row=summary.addRow({label,current:value??U});if(/매출|결제액|결제금액|미배분|환불액/.test(label))row.getCell('current').numFmt='#,##0"원"';}
 const note=summary.addRow({label:'집계 기준',current:`${trace.basis==='PAY_DATE'?'Cafe24 결제일 기준 (REPORT·ISSUE_EVIDENCE와 동일)':'원거래 주문일 기준'} / 매칭은 G1 광고 ID + Analytics paid + Admin 주문번호 일치만 인정 / Meta 보고 구매는 Meta 귀속 기준으로 실제 주문 수와 별도 / Cafe24 조회 시점 상태 (source snapshot time). 유지 매출에 취소·반품 감소분을 이중 차감하지 않음. 선불금 V2 복원은 현금 결제와 구분.`});summary.mergeCells(`B${note.number}:D${note.number}`);note.getCell(2).alignment={wrapText:true,vertical:'middle'};note.height=48;
 summary.getColumn('A').width=46;summary.getColumn('B').width=27;summary.getColumn('C').width=27;summary.getCell('B2').alignment={wrapText:true};summary.getCell('C2').alignment={wrapText:true};summary.mergeCells('B3:D3');summary.getCell('B3').alignment={wrapText:true,vertical:'middle'};summary.getRow(3).height=48;}
 return wb;
}
