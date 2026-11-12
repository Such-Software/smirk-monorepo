/** Existing-account observation extension. No registration, scan, decoys, signing or submission. */
import { createHash } from 'node:crypto';
import { BASE, Refusal, boundedRequest, deriveMaterial, reconcileWow, publicFailure, type Material, type KeyImage } from '../observe-demo-balances';
import { existingWalletSession } from './existing-wallet-auth';
export class AssessmentRefusal extends Error { constructor(readonly code: string) { super(code); } }
export function assessmentFailureCause(error: unknown): string {
 if(error instanceof AssessmentRefusal)return error.code;
 const cause=publicFailure(error).cause;return typeof cause==='string'&&cause!=='observation_refused'&&/^[a-z][a-z0-9_]{0,60}$/.test(cause)?'assessment_'+cause:'assessment_input_or_owner_unknown';
}
const need=(value: unknown,code: string): void=>{if(!value)throw new AssessmentRefusal(code);};
const hex=/^[0-9a-f]{64}$/;
export function assessmentCanonical(value: any): string { return Array.isArray(value)?'['+value.map(assessmentCanonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+assessmentCanonical(value[key])).join(',')+'}':JSON.stringify(value); }
const hash=(value: any)=>createHash('sha256').update(assessmentCanonical(value)).digest('hex');
const record=(value: any): Record<string,any>=>{need(value&&typeof value==='object'&&!Array.isArray(value),'assessment_record_unknown');return value;};
const rows=(value: any): any[]=>{need(Array.isArray(value)&&value.length<=4096,'assessment_inventory_bound');return value;};
function integer(value: any,min=0,max=Number.MAX_SAFE_INTEGER): number { need(Number.isSafeInteger(value)&&value>=min&&value<=max,'assessment_integer_unknown');return value; }
function atoms(value: any): string { need(typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value)&&BigInt(value)<=(1n<<64n)-1n,'assessment_amount_unknown');return value; }
function point(value: any): string { need(typeof value==='string'&&hex.test(value),'assessment_identifier_unknown');return value; }
export type ReadonlyAssessmentRoute='/auth/check-restore'|'/auth/nostr'|'/wallet/utxo/balance'|'/wallet/utxo/utxos'|'/wallet/lws/balance'|'/wallet/lws/unspent_outs'|'/wallet/lws/history'|'/wallet/heights';
export type ReadonlyAssessmentRequest=(route: ReadonlyAssessmentRoute,body?: Record<string,unknown>,authorization?: string)=>Promise<Record<string,any>>;
/** Fixed readonly routes; only WOW unspent HTTP503 may retry, within the original deadline. */
export function boundedFundingAssessmentRequest(fetcher: typeof fetch,deadline: number,signal: AbortSignal): ReadonlyAssessmentRequest {
 const stages:Record<ReadonlyAssessmentRoute,string>={'/auth/check-restore':'auth_restore','/auth/nostr':'auth_login','/wallet/utxo/balance':'ltc_balance','/wallet/utxo/utxos':'ltc_utxos','/wallet/lws/balance':'wow_balance','/wallet/lws/unspent_outs':'wow_unspent','/wallet/lws/history':'wow_history','/wallet/heights':'heights'};
 // Two auth calls plus two seven-read snapshots and two extra unspent attempts per snapshot.
 let calls=0;const countedFetch:typeof fetch=async(...args)=>{need(!signal.aborted&&performance.now()<deadline&&++calls<=20,'assessment_request_deadline_or_bound');return fetcher(...args);};
 const original=boundedRequest(async(...args)=>{try{return await countedFetch(...args);}catch(error){if(error instanceof AssessmentRefusal)throw new Refusal(error.code.slice('assessment_'.length));throw error;}},deadline),legacy=new Set(['/auth/check-restore','/auth/nostr','/wallet/utxo/balance','/wallet/utxo/utxos','/wallet/lws/balance']);
 return async(route,body,authorization)=>{
  need(!signal.aborted&&performance.now()<deadline,'assessment_request_deadline_or_bound');
  need(Object.hasOwn(stages,route),'assessment_endpoint_refused');const stage=stages[route];
  if(legacy.has(route)){try{return await original(route as Parameters<typeof original>[0],body,authorization);}catch(error){const cause=assessmentFailureCause(error);if(cause==='assessment_request_deadline_or_bound')throw new AssessmentRefusal(cause);if(/^assessment_http_[1-5][0-9]{2}$/.test(cause))throw new AssessmentRefusal('assessment_'+stage+'_'+cause.slice('assessment_'.length));throw error;}}
  const heights=route==='/wallet/heights';need(heights?body===undefined&&authorization?.startsWith('Bearer '):body?.asset==='wow'&&typeof body.address==='string'&&typeof body.view_key==='string'&&authorization?.startsWith('Bearer '),'assessment_request_scope');
  const controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  const timer=setTimeout(abort,Math.min(10000,Math.max(1,deadline-performance.now())));
  try{
   for(let attempt=0;attempt<3;attempt++){
    need(!controller.signal.aborted&&performance.now()<deadline,'assessment_request_timeout');
    const response=await countedFetch(BASE+route,{method:heights?'GET':'POST',redirect:'error',cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal,
     headers:{'Content-Type':'application/json',...(authorization?{Authorization:authorization}:{})},...(body?{body:JSON.stringify(body)}:{})});
    need(Number.isInteger(response.status)&&response.status>=100&&response.status<=599,'assessment_http_status_unknown');
    need(!response.redirected&&response.url===BASE+route,'assessment_response_origin_or_body');
    if(!response.ok){
     // Discard the error body without reading or logging it. Cancellation has the same bounded owner.
     if(response.body)await new Promise<void>((resolve,reject)=>{const canceled=()=>{controller.signal.removeEventListener('abort',failed);},failed=()=>{canceled();reject(new AssessmentRefusal('assessment_request_timeout'));};controller.signal.addEventListener('abort',failed,{once:true});if(controller.signal.aborted){failed();return;}response.body!.cancel().then(()=>{canceled();resolve();},()=>{canceled();reject(new AssessmentRefusal('assessment_response_cancel_unknown'));});});
     if(route==='/wallet/lws/unspent_outs'&&response.status===503&&attempt<2){
      await new Promise<void>((resolve,reject)=>{const finish=()=>{clearTimeout(backoff);controller.signal.removeEventListener('abort',failed);resolve();},failed=()=>{clearTimeout(backoff);controller.signal.removeEventListener('abort',failed);reject(new AssessmentRefusal('assessment_request_timeout'));},backoff=setTimeout(finish,250*(attempt+1));controller.signal.addEventListener('abort',failed,{once:true});if(controller.signal.aborted)failed();});
      continue;
     }
     throw new AssessmentRefusal('assessment_'+stage+'_http_'+response.status);
    }
    need(response.body,'assessment_response_origin_or_body');
    const reader=response.body!.getReader(),parts:Uint8Array[]=[];let total=0;
    try{while(true){const next=await reader.read();if(next.done)break;total+=next.value.length;need(total<=2*1024*1024,'assessment_reply_bound');parts.push(next.value);}
     const bytes=Buffer.concat(parts);try{return record(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));}catch(error){if(error instanceof AssessmentRefusal)throw error;throw new AssessmentRefusal('assessment_response_json');}finally{bytes.fill(0);}
    }finally{for(const part of parts)part.fill(0);await reader.cancel().catch(()=>{});}
   }
   throw new AssessmentRefusal('assessment_wow_unspent_retry_bound');
  }catch(error){if(error instanceof AssessmentRefusal)throw error;throw new AssessmentRefusal(controller.signal.aborted?'assessment_request_timeout':'assessment_request_unavailable');}
  finally{clearTimeout(timer);signal.removeEventListener('abort',abort);controller.abort();}
 };
}
export interface ReadonlyAssessmentScope {
 walletFingerprint: string; publicKeysSha256: string|null; reviewSha256: string; sourceSha256: string; backendReceiptSha256: string;
 targets: {ltc: string;wow: string};
}
/** Values in the returned projection are public. Private view/spend material never leaves effects. */
export async function assessExistingFundingInputs(mnemonic: string,scope: ReadonlyAssessmentScope,effects: {request: ReadonlyAssessmentRequest;keyImage: KeyImage;derive?: (phrase:string)=>Material;assertCurrent:()=>void},deadline=performance.now()+60000){
 let material: Material|undefined;
 const current=()=>{need(performance.now()<deadline,'assessment_deadline');effects.assertCurrent();};
 try{
  current();material=(effects.derive??deriveMaterial)(mnemonic);mnemonic='';
  need((scope.publicKeysSha256===null||hex.test(scope.publicKeysSha256))&&material.fingerprint===scope.walletFingerprint&&(scope.publicKeysSha256===null||hash(material.publicKeys)===scope.publicKeysSha256),'assessment_original_wallet_binding');
  for(const value of[scope.reviewSha256,scope.sourceSha256,scope.backendReceiptSha256])need(hex.test(value),'assessment_provenance');atoms(scope.targets.ltc);atoms(scope.targets.wow);
  const request: ReadonlyAssessmentRequest=async(...args)=>{current();const result=await effects.request(...args);current();return result;};
  const authenticated=await existingWalletSession(material,request),bearer='Bearer '+authenticated.accessToken;current();
  const authenticatedPublicKeysSha256=hash(material.publicKeys);
  // At most two complete read-only snapshots after one authentication. A retry is
  // possible only after the final height read proves componentwise forward movement.
  let previousFinal:{ltc:number;wow:number}|undefined;
  for(let attempt=0;attempt<2;attempt++){
  const before=record(await request('/wallet/heights',undefined,bearer)),ltcTip=integer(before.ltc,1),wowTip=integer(before.wow,1);
  need(!previousFinal||(ltcTip>=previousFinal.ltc&&wowTip>=previousFinal.wow),'assessment_chain_tip_rollback');
  const ltcBody={asset:'ltc',address:material.ltcAddress},wowBody={asset:'wow',address:material.wowAddress,view_key:material.viewKey};
  const ltcBalance=record(await request('/wallet/utxo/balance',ltcBody,bearer)),ltcListing=record(await request('/wallet/utxo/utxos',ltcBody,bearer));
  need(ltcBalance.asset==='ltc'&&ltcListing.asset==='ltc'&&ltcBalance.address===material.ltcAddress&&ltcListing.address===material.ltcAddress,'assessment_ltc_account');
  const ids=new Set<string>();let ltcTotal=0n,confirmedObserved=0n;
  const ltcCandidates:any[]=[],ltcInventory:any[]=[];
  for(const raw of rows(ltcListing.utxos)){
   const row=record(raw);need(Object.keys(row).sort().join('|')==='height|txid|value|vout','assessment_ltc_row_fields_unknown');const txid=point(row.txid),vout=integer(row.vout,0,0xffffffff),height=integer(row.height,0,ltcTip),value=integer(row.value,1),id=txid+':'+vout;
   need(!ids.has(id),'assessment_duplicate_input');ids.add(id);const confirmations=height===0?0:ltcTip-height+1,observedInputSha256=hash(row),candidate=confirmations>=101;
   if(height>0)confirmedObserved+=BigInt(value);
   ltcInventory.push({txid,vout,valueAtomic:String(value),height,confirmations,observedInputSha256,candidacy:candidate?'candidate':'noncandidate',reason:height===0?'unconfirmed':candidate?'conservative-depth-101':'below-conservative-depth-101',coinbaseClassification:'unknown'});
   if(candidate){ltcTotal+=BigInt(value);ltcCandidates.push({txid,vout,valueAtomic:String(value),height,confirmations,observedInputSha256,maturity:'conservative-depth-101',coinbaseClassification:'unknown'});}
  }
  need(ltcTotal<=confirmedObserved&&confirmedObserved<=BigInt(integer(ltcBalance.confirmed)),'assessment_ltc_inventory_unknown');
  const wowBalance=record(await request('/wallet/lws/balance',wowBody,bearer)),wowListing=record(await request('/wallet/lws/unspent_outs',wowBody,bearer)),history=record(await request('/wallet/lws/history',wowBody,bearer));
  need(wowBalance.asset==='wow','assessment_wow_balance_asset');
  need(wowListing.asset==='wow','assessment_wow_unspent_asset');
  need(history.asset==='wow','assessment_wow_history_asset');
  // Daemon height is a count; the LWS values are last indexed block IDs.
  const wowTipId=wowTip-1;need(wowTipId>0,'assessment_wow_tip_unavailable');
  need(Number.isSafeInteger(wowBalance.blockchain_height)&&wowBalance.blockchain_height>=wowTipId
    &&wowBalance.blockchain_height<Number.MAX_SAFE_INTEGER,'assessment_wow_balance_tip');
  const lwsTip=wowBalance.blockchain_height,observedWowCount=lwsTip+1;
  need(Number.isSafeInteger(history.blockchain_height)&&history.blockchain_height===lwsTip,'assessment_wow_history_tip');
  need(Number.isSafeInteger(history.scanned_height)&&history.scanned_height===lwsTip,'assessment_wow_history_scan');
  const reconciled=reconcileWow(wowBalance,material,typeof authenticated.wowStartHeight==='number'?authenticated.wowStartHeight:0,effects.keyImage,deadline);
  need(reconciled.status==='observed','assessment_wow_spent_or_coverage_unknown');
  const transactions=new Map<string,Record<string,any>>();for(const raw of rows(history.transactions)){const row=record(raw),id=point(row.hash);need(!transactions.has(id),'assessment_duplicate_history');transactions.set(id,row);}
  const wowCandidates:any[]=[],inventory:any[]=[];ids.clear();let wowTotal=0n;
  for(const raw of rows(wowListing.outputs)){
   current();const row=record(raw),txid=point(row.tx_hash),index=integer(row.index,0,0xffffffff),id=txid+':'+index;need(!ids.has(id),'assessment_duplicate_input');ids.add(id);
   const sub=record(row.subaddr_index),major=integer(sub.major,0,0xffffffff),minor=integer(sub.minor,0,0xffffffff);
   const image=point(effects.keyImage(material.viewKey,material.spendKey,point(row.tx_pub_key),index,major,minor)),spent=rows(row.spend_key_images).map(point).includes(image),observedInputSha256=hash(row);
   inventory.push({txid,index,observedInputSha256,candidacy:spent?'computed-spent':'candidate'});if(spent)continue;
   const transaction=transactions.get(txid);need(transaction&&transaction.mempool===false&&transaction.height===row.height,'assessment_wow_history_unknown');
   const unlockTime=integer(transaction!.unlock_time,0,Math.min(observedWowCount,499999999)),height=integer(row.height,1,observedWowCount);need(observedWowCount>=4&&height<=observedWowCount-4,'assessment_wow_maturity_unknown');
   const amountAtomic=atoms(row.amount);need(BigInt(amountAtomic)>0n,'assessment_zero_input');wowTotal+=BigInt(amountAtomic);
   wowCandidates.push({txid,index,globalIndex:integer(row.global_index),amountAtomic,height,subaddress:{major,minor},unlockTime,observedInputSha256,maturity:'explicit-block-unlock-and-age4'});
  }
  need(wowTotal<=BigInt(reconciled.available.atoms),'assessment_wow_inventory_unknown');
  // Validate fee metadata before considering a resnapshot; malformed input never retries.
  const feeParameters={perByteAtomic:String(integer(wowListing.per_byte_fee,1)),maskAtomic:String(integer(wowListing.fee_mask,1)),forkVersion:integer(wowListing.fork_version,0,255),forkVersionSource:'selected-backend-reported'};
  const after=record(await request('/wallet/heights',undefined,bearer)),afterLtc=integer(after.ltc,1),afterWow=integer(after.wow,1);current();
  need(afterLtc>=ltcTip&&afterWow>=wowTip,'assessment_chain_tip_rollback');
  if(afterLtc!==ltcTip||afterWow!==wowTip){
    need(attempt===0,'assessment_chain_tip_unstable');
    need(afterWow>=observedWowCount,'assessment_wow_balance_tip');
    previousFinal={ltc:afterLtc,wow:afterWow};
    continue;
  }
  need(observedWowCount===wowTip,'assessment_wow_balance_tip');
  const report={schema:1,kind:'smirk-existing-account-funding-assessment',wallet:'alice',checkedAt:Date.now(),reviewSha256:scope.reviewSha256,sourceSha256:scope.sourceSha256,backendReceiptSha256:scope.backendReceiptSha256,walletFingerprint:material.fingerprint,network:'mainnet',fundingAuthority:false,financialAuthority:false,derivationVersion:3,authenticatedPublicKeysSha256,
   ltc:{asset:'LTC',sourceAddress:material.ltcAddress,planning:{targetAtomic:scope.targets.ltc,feeEstimateOnly:true},fundingAuthority:false,tipHeight:ltcTip,candidateInputs:ltcCandidates,observedInventory:ltcInventory},
   wow:{asset:'WOW',sourceAddress:material.wowAddress,planning:{targetAtomic:scope.targets.wow,feeEstimateOnly:true},fundingAuthority:false,blockchainHeight:wowTip,candidateInputs:wowCandidates,observedInventory:inventory,
    sourceTrust:'selected-backend-reported',upstreamCompletenessVerified:false,chainworkVerified:false,
    feeParameters}};
  need(Buffer.byteLength(assessmentCanonical(report))<=2*1024*1024,'assessment_projection_bound');return report;
  }
  throw new AssessmentRefusal('assessment_chain_tip_unstable');
 }finally{mnemonic='';if(material){material.erase();material.viewKey='';material.spendKey='';}}
}
