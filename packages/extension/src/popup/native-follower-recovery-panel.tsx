/** Recovery presentation carries public metadata and explicit choices only. */
import {useState} from 'preact/hooks';
import {Button,NativeSwapDeadlines,type NativeSwapSettlementMetadata} from '@smirk/ui';
import {NativeSwapReminderPanel} from './native-swap-reminder-panel';
import {atomicToText} from './format';
import {PRIVACY_DEPOSIT_MIN_CONFIRMATIONS} from './native-evidence-probe';
import type {NativeFollowerRecoveryView} from './native-follower-recovery-controller';
import type {FollowerEconomicAction} from '../../../core/dist/swaps/basicswap/protocol-bridge-host.js';
export interface NativeFollowerRecoveryPanelProps {
 readonly entryMode?:'same-profile'|'portable';
 readonly ready?:boolean;
 readonly available:boolean;readonly busy:boolean;readonly activeSession:boolean;readonly view:NativeFollowerRecoveryView|null;
 readonly relays:readonly string[];readonly onOpen:(file:File)=>void;readonly onAction:(action:FollowerEconomicAction,digest32?:string)=>void;
 readonly onClaimCredit?:()=>void;readonly onMessage:(text:string)=>void;readonly onScan:()=>void;readonly onResume:()=>void;readonly onClose:()=>void;
}
/** The happy path in four steps. The refund controls stay under Refund and recovery. */
export const RECOVERY_STEPS=[
 {id:'open',label:'Open your recovery file',hint:'Choose the encrypted recovery file this wallet saved during the swap.'},
 {id:'verify',label:'Verify your deposit',hint:'Verify your original deposit to check its confirmations.'},
 {id:'release',label:'Find the release',hint:'Open "Maker release" below and scan the relays, then verify the message it finds.'},
 {id:'claim',label:'Claim your coins',hint:'Review and broadcast the claim, then check that the coins arrived.'},
] as const;
const RECOVERY_PHASE_TEXT:Readonly<Record<string,string>>={restored:'Recovery file opened. Nothing has been checked against the chain yet.','deposit-verified':'Your deposit is confirmed on-chain.',
 'claim-ready':'The release verified. Your claim is ready to broadcast.','swipe-ready':'A recovery transaction is ready to broadcast.','refund-ready':'The refund is ready to broadcast.',
 'sweep-prepared':'The refund of your deposit is prepared and needs your signature.','sweep-signed':'The refund of your deposit is signed and ready to broadcast.',
 broadcast:'A transaction was sent. Waiting for it to confirm.',completed:'Recovery complete. The coins arrived.',closed:'This recovery session is closed.'};
/** Index into RECOVERY_STEPS of the step to do now; 4 when the happy path is finished. Refund phases stay on the step they left. */
export function recoveryStep(view:Pick<NativeFollowerRecoveryView,'phase'>|null):number{
 if(!view)return 0;
 switch(view.phase){case 'restored':return 1;case 'deposit-verified':return 2;case 'claim-ready':case 'broadcast':return 3;case 'completed':return 4;default:return 2;}
}
export function NativeFollowerRecoveryPanel(props:NativeFollowerRecoveryPanelProps){
 const [text,setText]=useState('');const view=props.view;
 const utxo=view?.pair.utxoAsset.toUpperCase(), privacy=view?.pair.privacyAsset.toUpperCase();
 const timing=(view?.metadata as (NativeFollowerRecoveryView['metadata']&Pick<NativeSwapSettlementMetadata,'deadlines'>)|undefined)?.deadlines??null;
 const live=props.available&&props.ready!==false&&!props.busy&&!view?.busy&&!view?.closed&&!view?.foregroundSuspended;
 // A reopened swap re-checks chain evidence first: payment actions stay off until a check ran in this opening.
 const checked=Boolean(view&&view.phase!=='restored');
 const money=(name:FollowerEconomicAction)=>name.startsWith('dispatch-')||name.startsWith('retry-')||name==='sign-sweep';
 const action=(name:FollowerEconomicAction,label:string,enabled=true,digest32?:string)=><Button testid={`native-saved-${name}`} disabled={!live||!enabled||money(name)&&!checked}
  onClick={()=>{if(live&&enabled&&(!money(name)||checked)&&view)props.onAction(name,digest32);}}>{label}</Button>;
 const step=recoveryStep(view);
 return <section data-testid="native-follower-recovery-panel" style={{display:'flex',flexDirection:'column',gap:10,minWidth:0}}>
  <h2>{view?.receiptOnly ? `${utxo} claim receipt` : view ? `${privacy} for ${utxo} recovery` : 'Swap recovery'}</h2>
  {!view?.receiptOnly&&<ol data-testid="native-saved-steps" data-step={step} style={{margin:0,paddingLeft:20,display:'flex',flexDirection:'column',gap:4}}>
   {RECOVERY_STEPS.map((row,index)=><li key={row.id} data-state={index<step?'done':index===step?'current':'pending'} aria-current={index===step?'step':undefined}
    style={{fontWeight:index===step?600:400,opacity:index>step?0.6:1}}>{row.label}{index<step?' (done)':''}{index===step&&<span style={{display:'block',fontWeight:400,fontSize:13}}>{row.hint}</span>}</li>)}
  </ol>}
  {props.entryMode==='portable'?<p>A version 2 recovery file can import complete historical records into a pristine profile when this build explicitly enables portable recovery. Choose the archive's backend first. An occupied or quarantined profile refuses import. Reopening an imported profile reads its current records without replacing them.</p>
   :<p>Open the encrypted recovery file using the original wallet and its existing local swap data. Keep the original browser profile or desktop data directory. Version 1 files require this profile.</p>}
  {!props.available&&<p role="status">Keep your recovery file. This build cannot resume this swap generation; use a verified compatible recovery build.</p>}
  {!view&&<label class="native-swap-file-field">Encrypted recovery file<input data-testid="native-saved-open" type="file" disabled={!props.available||props.ready===false||props.busy||props.activeSession}
   onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(props.available&&props.ready!==false&&!props.busy&&!props.activeSession&&file)props.onOpen(file);}}/></label>}
  {props.entryMode==='portable'&&props.busy&&<Button testid="native-saved-cancel-opening" variant="secondary" onClick={props.onClose}>Cancel recovery opening</Button>}
  {props.activeSession&&!view&&<p>Close the active swap session before opening a saved recovery file. Keep its verified file first.</p>}
  {view&&<>
   {!view.receiptOnly&&<><p role="status" data-phase={view.phase}>{RECOVERY_PHASE_TEXT[view.phase]??'Recovery is open.'} {view.busy?'Working on it...':''}</p>
   <NativeSwapDeadlines observation={timing}/>
   <NativeSwapReminderPanel metadata={view.metadata} busy={props.busy||view.busy}/>
   <p>{privacy} deposit: {view.metadata.signedDeposit?.transaction32??'No signed deposit in this checkpoint'}.</p></>}
   {view.foregroundSuspended&&<Button testid="native-saved-resume" disabled={props.busy||view.closed||view.busy} onClick={()=>{if(!props.busy&&!view.closed&&!view.busy)props.onResume();}}>Resume recovery</Button>}
   {view.receiptOnly?<p>This file is open for receipt checks only. Use the original compatible wallet build for other recovery actions.</p>:<>
   {!checked&&<p role="status" data-testid="native-saved-check-first">Check the swap against the chain first. Payment actions open after a check: verify the deposit, or prepare a claim or refund.</p>}
   {action('observe-deposit',`Verify original ${privacy} deposit`,Boolean(view.metadata.signedDeposit))}
   {view.depositWait&&<p role="status" data-testid="native-saved-deposit-wait">{view.depositWait.state==='unreachable' ? 'The backend did not answer. Check again shortly.'
    : view.depositWait.confirmations == null ? `Waiting for confirmation evidence for the ${privacy} deposit.`
    : `${privacy} deposit: ${view.depositWait.confirmations} of ${PRIVACY_DEPOSIT_MIN_CONFIRMATIONS} confirmations.`}{view.depositWait.checkedAt?` Last checked at ${new Date(view.depositWait.checkedAt).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})}.`:''}</p>}
   <details><summary>Maker release</summary><p>Release messages remain unverified until the native recovery verifier authenticates them for this swap. Invalid messages cannot authorize a broadcast.</p>
    <p role="status">Release scan: {view.messageScan}.</p>
    {Boolean(view.skippedForeign)&&<p role="status" data-testid="native-saved-skipped-foreign">Skipped {view.skippedForeign} release {view.skippedForeign===1?'message':'messages'} from other swaps on this relay.</p>}
    {view.messages.length>1&&<p data-testid="native-saved-release-hint">Recovery skips releases for other swaps. A verified release for this swap lets you prepare the claim.</p>}<p>Selected relays: {props.relays.join(', ')||'none'}. Scanning lasts at most 5 minutes.</p>
    <Button testid="native-saved-scan" disabled={!live||view.listening||!props.relays.length} onClick={()=>{if(live&&!view.listening&&props.relays.length)props.onScan();}}>Scan selected relays for release messages</Button>
    <label>Paste an encrypted maker release event<textarea data-testid="native-saved-message" maxLength={73728} value={text} disabled={!live}
     onInput={event=>{if(live)setText(event.currentTarget.value);}} style={{display:'block',width:'100%',boxSizing:'border-box'}}/></label>
    <Button testid="native-saved-add" disabled={!live||!text.trim()} onClick={()=>{if(live&&text.trim()){props.onMessage(text);setText('');}}}>Add unverified message</Button>
    {view.messages.map((message,index)=><div key={message.digest32}><p>Unverified candidate {index+1}.</p>{action('prepare-claim',`Verify release and prepare ${utxo} claim`,true,message.digest32)}</div>)}
   </details>
   {action('dispatch-claim',`Review and broadcast retained ${utxo} claim`)}
   <details><summary>Refund and recovery</summary><p>Preparation verifies current chain conditions. Each broadcast requires separate approval. These controls cannot fund a new swap.</p>
    {action('prepare-refund',`Check first timelock and retain the original ${utxo} refund`)}
    {action('dispatch-refund',`Review and broadcast original ${utxo} refund`)}
    {action('retry-refund',`Rebroadcast exact saved ${utxo} refund`)}
    {action('retry-claim',`Rebroadcast exact saved ${utxo} claim`)}
    {action('retry-swipe',`Rebroadcast exact saved ${utxo} recovery`)}
    {action('retry-wow-sweep',`Rebroadcast exact saved ${privacy} recovery`)}
    {action('prepare-swipe',`Check ${utxo} refund conditions`)}
    {action('dispatch-swipe',`Review and broadcast retained ${utxo} recovery`)}
    {action('prepare-sweep',`Check ${privacy} refund conditions`)}
    {action('sign-sweep',`Review and sign retained ${privacy} recovery`)}
    {action('dispatch-wow-sweep',`Review and broadcast retained ${privacy} recovery`)}
   </details>
   </>}
   {props.onClaimCredit&&<div><Button testid="native-saved-claim-credit" disabled={!live||!view.claimCreditAvailable} onClick={()=>{if(live&&view.claimCreditAvailable)props.onClaimCredit?.();}}>Check received {utxo}</Button>
     {!view.claimCreditAvailable&&<p>This checkpoint has no verifiable {utxo} claim receipt yet.</p>}
   {view.claimCredit?.state==='unknown'&&<p role="status">{utxo} receipt is unknown.</p>}
    {view.claimCredit?.state==='waiting'&&<p role="status">Waiting for {utxo} confirmation: {view.claimCredit.confirmations} of {view.claimCredit.minimumConfirmations}.</p>}
    {view.claimCredit?.state==='verified'&&<p role="status">Received {atomicToText(view.claimCredit.receivedAtoms,view.pair.utxoAsset)} {utxo}; fee {atomicToText(view.claimCredit.feeAtoms,view.pair.utxoAsset)} {utxo}. {view.claimCredit.confirmations} confirmations reported by the selected backend.</p>}
    <p>Confirmation data comes from the selected backend.</p></div>}
   {view.effect&&<p role="status">{view.effect.kind}: {view.effect.outcome}. Transaction {view.effect.localId}. Submission is not confirmation. An unknown response does not authorize a replacement transaction.</p>}
   <Button testid="native-saved-close" variant="secondary" disabled={props.entryMode!=='portable'&&(props.busy||view.busy)} onClick={()=>{if(props.entryMode==='portable'||!props.busy&&!view.busy)props.onClose();}}>{props.entryMode==='portable'?'Cancel and close recovery':'Close recovery session'}</Button>
  </>}
 </section>;
}
