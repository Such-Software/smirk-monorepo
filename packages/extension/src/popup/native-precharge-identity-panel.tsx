import {useEffect,useLayoutEffect,useRef,useState} from 'preact/hooks';
import {Button,copyText} from '@smirk/ui';
import {currentNativePrechargeIdentityAdmission,type NativePrechargeIdentityAdmission} from './native-precharge-identity';
import type {NativeSwapSession,NativeSwapSessionView} from './native-swap-session';

type Props=Readonly<{manager:NativeSwapSession|null;view:NativeSwapSessionView|null;route:string;unlocking:boolean;walletExpiryMs:number|undefined}>;
type Disclosure=Readonly<{manager:NativeSwapSession;scope:string;revision:number;route:string;admissionKey:string;expiresAt:number;text:string}>;
type Failure='changed'|'closed'|'busy'|'unavailable'|'surface'|'record'|'unknown';
const fixedFailure=(cause:Failure)=>Object.assign(new Error('Wallet association refused.'),{cause});
function project(value:unknown,admission:Readonly<NativePrechargeIdentityAdmission>){
 if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw fixedFailure('record');
 const fields=Object.getOwnPropertyDescriptors(value),keys=['schema','kind','reviewSha256','extensionId','clientSourceCommit40','walletFingerprint','backendIdentity32','ltcAddressSha256','wowAddressSha256','observedAtMs','expiresAtMs','profileCustodyVerified','financialAuthority','sendPermission'];
 if(Reflect.ownKeys(fields).length!==keys.length||keys.some(k=>!fields[k]||!Object.hasOwn(fields[k]!,'value')))throw fixedFailure('record');
 const row=Object.fromEntries(keys.map(k=>[k,fields[k]!.value]));
 if(row.schema!==1||row.kind!=='native-precharge-identity'||row.reviewSha256!==admission.reviewSha256||row.extensionId!==admission.extensionId
  ||row.backendIdentity32!==admission.backendIdentity32||row.ltcAddressSha256!==admission.ltcAddressSha256||row.wowAddressSha256!==admission.wowAddressSha256
  ||typeof row.clientSourceCommit40!=='string'||!/^(?!0{40}$)[0-9a-f]{40}$/.test(row.clientSourceCommit40)
  ||typeof row.walletFingerprint!=='string'||!/^(?!0{64}$)[0-9a-f]{64}$/.test(row.walletFingerprint)
  ||!Number.isSafeInteger(row.observedAtMs)||row.observedAtMs<admission.reviewedAtMs||row.observedAtMs>Date.now()
  ||row.expiresAtMs!==admission.expiresAtMs||row.profileCustodyVerified!==false||row.financialAuthority!==false||row.sendPermission!==false)throw fixedFailure('record');
 return Object.freeze(row);
}
function failureCause(error:unknown):Failure{
 try{const cause=error!==null&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'cause')?.value:null;
  return ['changed','closed','busy','unavailable','surface','record'].includes(cause)?cause as Failure:'unknown';}catch{return 'unknown';}
}
function allowed(props:Props):boolean{
 const view=props.view;
 try{return currentNativePrechargeIdentityAdmission()!==null&&props.route==='swap/native/my-offers'&&!props.unlocking
  &&!!props.manager&&!!view&&!view.closed&&!view.busy&&!view.notice&&!view.firstMaker?.active&&!view.followerRecovery&&!view.maker&&!view.taker&&!view.reverseMaker&&!view.reverseRequester&&!view.reverseLeader
  &&(props.walletExpiryMs===undefined||Number.isSafeInteger(props.walletExpiryMs)&&Date.now()<props.walletExpiryMs);}catch{return false;}
}
/** Disclosure occurs only on an explicit gesture and is invalidated with its owner. */
export function NativePrechargeIdentityPanel(props:Props){
 const latest=useRef(props),alive=useRef(false);latest.current=props;
 const [value,setValue]=useState<Disclosure|null>(null),[status,setStatus]=useState<Failure|'copied'|'copy-failed'|null>(null);
 useLayoutEffect(()=>{alive.current=true;setValue(null);setStatus(null);return()=>{alive.current=false;};},[props.manager,props.route,props.unlocking,props.walletExpiryMs,props.view?.scopeKey,props.view?.revision]);
 const bound=(item:Disclosure)=>{try{const current=latest.current,state=item.manager.view(),admission=currentNativePrechargeIdentityAdmission();return alive.current&&allowed(current)&&admission!==null&&JSON.stringify(admission)===item.admissionKey&&current.manager===item.manager&&current.route===item.route
  &&state.scopeKey===item.scope&&state.revision===item.revision&&Date.now()<item.expiresAt;}catch{return false;}};
 const displayed=value&&bound(value)?value:null;
 useEffect(()=>{if(!displayed)return;const timer=setTimeout(()=>{setValue(null);setStatus(null);},Math.max(0,displayed.expiresAt-Date.now()));return()=>clearTimeout(timer);},[displayed]);
 if(!allowed(props))return null;
 const show=()=>{try{
  const manager=props.manager!,before=manager.view();if(before.scopeKey!==props.view?.scopeKey||before.revision!==props.view?.revision){setValue(null);setStatus('changed');return;}
  const admission=currentNativePrechargeIdentityAdmission();if(!admission)throw fixedFailure('unavailable');
  const record=project(manager.publicPrechargeIdentity(),admission),after=manager.view(),expiresAt=Math.min(Number(record.observedAtMs)+30000,Number(record.expiresAtMs),props.walletExpiryMs??Infinity);
  if(after.scopeKey!==before.scopeKey||after.revision!==before.revision||Date.now()>=expiresAt||!alive.current||!allowed(latest.current)||JSON.stringify(currentNativePrechargeIdentityAdmission())!==JSON.stringify(admission)){setValue(null);setStatus('changed');return;}
  setValue({manager,scope:after.scopeKey,revision:after.revision,route:props.route,admissionKey:JSON.stringify(admission),expiresAt,text:JSON.stringify(record,null,2)});setStatus(null);
 }catch(error){setValue(null);setStatus(failureCause(error));}};
 const copy=()=>{if(!displayed||!bound(displayed))return;void copyText(displayed.text).then(()=>{if(bound(displayed))setStatus('copied');},()=>{if(bound(displayed))setStatus('copy-failed');});};
 return <details data-testid="native-precharge-identity"><summary>Wallet association</summary>
  <p>Show this wallet association only when preparing a reviewed swap.</p>
  <Button testid="native-precharge-identity-show" variant="secondary" onClick={show}>Show wallet association</Button>
  {displayed&&<><textarea data-testid="native-precharge-identity-value" readOnly value={displayed.text}/><Button testid="native-precharge-identity-copy" variant="secondary" onClick={copy}>Copy wallet association</Button></>}
  {status&&<p role="status">{status==='copied'?'Copied.':status==='copy-failed'?'Copy failed. Select the association to copy it.':status==='changed'?'The wallet or backend changed. Reopen this view.':status==='closed'?'The wallet session closed.':status==='busy'?'Finish the current swap action first.':status==='surface'?'Open this view in the foreground wallet window.':status==='record'?'The wallet association could not be verified.':status==='unavailable'?'The wallet association is not admitted.':'The wallet association check failed for an unknown reason.'}</p>}
 </details>;
}
