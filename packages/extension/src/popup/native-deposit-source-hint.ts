/** A selected-source confirmation hint only. Native admission remains the verifier. */
import type {WalletLwsMethods} from '../../../core/src/api/wallet-lws';
interface DepositSourceHintScope {
 readonly privacy:'wow'|'xmr';readonly transaction:string;readonly signal:AbortSignal;
 readonly assertCurrent:()=>void;readonly trackTerminal:(terminal:Promise<void>)=>void;
 readonly read:WalletLwsMethods['getPrivacyEvidence'];
}
const waiting=new WeakSet<object>();
export function isPrivateDepositSourceHintWaiting(error:unknown):boolean {
 return error!==null&&typeof error==='object'&&waiting.has(error);
}
function unknown():never{throw new Error('Selected deposit confirmation hint is unknown.');}
/** Called only inside the private owner's current transaction-bound Session.
 * A below-floor hint never calls native; a mature hint grants no verification. */
export async function admitAfterPrivateDepositSourceHint(scope:DepositSourceHintScope,admit:()=>Promise<string>):Promise<string> {
 const current=()=>{scope.signal.throwIfAborted();scope.assertCurrent();};current();
 if((scope.privacy!=='wow'&&scope.privacy!=='xmr')||!/^[0-9a-f]{64}$/.test(scope.transaction))return unknown();
 let tracked=false;
 const response=await scope.read(scope.privacy,{transaction:scope.transaction},{signal:scope.signal,timeoutMs:10000,maxResponseBytes:8*1024*1024,
  assertCurrent:current,trackTerminal:terminal=>{tracked=true;scope.trackTerminal(terminal);}});
 current();const data=response.data;
 if(!tracked||response.error||!data||data.schema_version!==1||data.transaction!==scope.transaction
  ||(scope.privacy==='xmr'?data.asset!=='xmr':data.asset!==undefined)
  ||!Number.isSafeInteger(data.inclusion_height)||data.inclusion_height<=0
  ||!Number.isSafeInteger(data.tip_height)||data.tip_height<data.inclusion_height)return unknown();
 const confirmations=data.tip_height-data.inclusion_height+1;
 if(!Number.isSafeInteger(confirmations))return unknown();
 current();
 if(confirmations<10){const error=new Error('Selected source reports fewer than ten deposit confirmations.');waiting.add(error);throw error;}
 // Every native rejection remains a native rejection. No retry, catch, or wait relabeling.
 return admit();
}
