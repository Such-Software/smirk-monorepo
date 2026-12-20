import {nativeSwapFees} from './native-swap-fees';
import { NativeOfferAmounts } from './native-offer-amounts';
import {BASICSWAP_MAX_RELAYS,LEGACY_NATIVE_CHAIN_PAIR,nativePairCompletionBudgetSeconds,type NativeChainPair} from '@smirk/core';
/** Taker presentation contains public progress only. All actions return to the wallet manager. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button, NativeSwapProgress, formatDeadline } from '@smirk/ui';
import { followerPollDelay, fileGesture, fundsLocked, depositStatus, nextAutoStep, takerFundsMayHaveLeft, takerNotice, takerOutcome, takerStages, takerWaiting } from './native-follower-progress';
import type { NativeSwapSessionView, NativeTakerAction } from './native-swap-session';
import { atomicToText } from './format';
import { explorerUrlForPendingOutgoing } from './explorer';
export function OfferSearchStatus({state, count}: {state?: NativeSwapSessionView['offerScan'] | undefined; count: number}) {
  switch (state) {
    case 'scanning': return <p role="status">Searching for offers…</p>;
    case 'elapsed': return count ? null : <p role="status">No matching offers found.</p>;
    case 'closed': return <p role="status">Search stopped.</p>;
    case 'unknown': return <p role="status">Search incomplete. Check your relay connection and try again.</p>;
    case 'limit': return <p role="status">Search incomplete. A relay reached its traffic limit.</p>;
    default: return null;
  }
}

export interface NativeFollowerPanelProps {
  readonly pair?:Readonly<NativeChainPair>;
  readonly reverseMaker?:boolean;
  readonly initialFundingAvailable?:boolean;
  readonly sourceAvailable:boolean;readonly availability:{readonly state:string}; readonly view:NativeSwapSessionView|null; readonly relays:readonly string[]; readonly maxFee:string;
  readonly onRelays:(value:readonly string[])=>void;readonly onMaxFee:(value:string)=>void;
  readonly canTake:boolean;
  readonly onScan:()=>void; readonly onStopScan:()=>void; readonly onTake:(digest32:string)=>void;
  readonly onBackupFolder?: (enable: boolean) => void;
  readonly onRetryContinuation?: () => void;
  readonly onContinueFunding?: () => void;
  readonly onAction:(action:NativeTakerAction,id?:string)=>void;
  readonly onFile:(action:'save'|'reopen')=>void;
  readonly message?:string|null;readonly autoAdvance?:boolean;readonly nowMs?:number;
  readonly onSettings:()=>void;readonly onUnlock:()=>void;readonly onPersistent:()=>void;
  /** Leave the swap screen. Offered instead of Try again when a retry cannot work. */
  readonly onBack?:()=>void;
  /** Open Saved swaps, where a closed swap with a lock on-chain continues from its recovery record or file. */
  readonly onOpenSaved?:()=>void;
}
/** Local clock time such as "11:15 PM". */
export const clockTime=(ms:number)=>new Date(ms).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
const FUNDING_PHASES=['lock-retained','recovery-ready','deposit-signed'];
const labels:Record<string,string>={selected:'Offer selected','connect-prepared':'Connection prepared','awaiting-ack':'Waiting for the maker',
 'ack-accepted':'Maker reply accepted','bid-prepared':'Swap request ready','awaiting-accept':'Waiting for the acceptance',
 'msg3-prepared':'Refund path prepared','awaiting-msg4':'Waiting for the funded Litecoin lock','lock-retained':'Litecoin lock verified',
 'recovery-ready':'Recovery checkpoint ready','deposit-signed':'WOW deposit signed','deposit-submitted':'WOW deposit submitted','deposit-unknown':'WOW deposit outcome unknown',
 'deposit-observed':'WOW deposit verified','claim-ready':'Litecoin claim prepared','swipe-ready':'Litecoin recovery prepared',
 'sweep-prepared':'WOW recovery prepared','sweep-signed':'WOW recovery signed','claim-submitted':'Litecoin claim broadcast attempted',
 'recovery-submitted':'Recovery broadcast attempted',completed:'Litecoin received',closed:'Swap session closed'};
/** Flip to true when swap-engine ships scheduled auto-refund; until then the copy says the user can refund. */
const AUTO_REFUND_SHIPPED=false;
const explorerFor=(asset:string,id:string)=>explorerUrlForPendingOutgoing(asset,id);
/** Offers carry satoshis per 1000 virtual bytes; people read sat/vB. */
export const satPerVb=(perKvb:string)=>{const n=BigInt(perKvb),frac=(n%1000n).toString().padStart(3,'0').replace(/0+$/,'');return frac?`${n/1000n}.${frac}`:`${n/1000n}`;};
export function NativeFollowerPanel(props:NativeFollowerPanelProps){
 const [consent,setConsent]=useState(false),[retry,setRetry]=useState(0),[tick,setTick]=useState(0),fired=useRef(''),timing=useRef<{start:number;last:number}|null>(null);
 const logStep=(name:string)=>{const now=Date.now(),t=timing.current??(timing.current={start:now,last:now});console.info(`[swap-timing] step=${name} sinceLastStepMs=${now-t.last} sinceStartMs=${now-t.start}`);t.last=now;};
 const pair=props.pair??LEGACY_NATIVE_CHAIN_PAIR,u=pair.utxo.toUpperCase(),q=pair.privacy.toUpperCase();
 const label=(text:string)=>text.replaceAll('Litecoin',u).replaceAll('LTC',u).replaceAll('WOW',q);
 const view=props.view,taker=view?.taker,available=props.sourceAvailable&&view?.takerAvailability==='available',reason=!props.sourceAvailable?'unavailable':view?.takerAvailability??(props.sourceAvailable?props.availability.state==='needs-full-unlock'?'needs-full-unlock':props.availability.state==='needs-persistent-window'?'needs-persistent-window':'available':'unavailable'),busy=Boolean(view?.busy||taker?.busy),closed=Boolean(view?.closed||taker?.phase==='closed');
 const active=Boolean(available&&!busy&&!closed&&!taker?.foregroundSuspended);
 const last=useRef<{phase:string;run:()=>void}|null>(null),lastTake=useRef<string|null>(null);
 // Every protocol call goes through here so Try again can re-run exactly the step that failed.
 const run=(name:NativeTakerAction,id?:string)=>{const at=taker?.phase??'';last.current={phase:at,run:()=>props.onAction(name,id)};props.onAction(name,id);};
 const file=(gesture:'save'|'reopen')=>{const at=taker?.phase??'';last.current={phase:at,run:()=>props.onFile(gesture)};props.onFile(gesture);};
 const action=(name:NativeTakerAction,labelText:string,allowed=true,id?:string)=><Button testid={`native-taker-${name}`} disabled={!active||!allowed}
  onClick={()=>{if(active&&allowed)run(name,id);}}>{label(labelText)}</Button>;
 const phase=taker?.phase;
 const needsFee=Boolean(!taker && view?.offers.length && !props.canTake);
 const [showFeeSettings,setShowFeeSettings]=useState(needsFee);
 useEffect(()=>{if(needsFee)setShowFeeSettings(true);},[needsFee]);
 const managed = view?.fundingContinuation === true;
 const step=taker&&active&&!managed&&!view?.sessionContinuation&&props.autoAdvance!==false?nextAutoStep(taker,consent):null;
 const gesture=taker&&active&&(managed||consent)&&props.autoAdvance!==false&&(phase==='recovery-ready'||phase==='deposit-signed')?fileGesture(taker.backupFile.phase):null;
 useEffect(()=>{
  if(!view||!taker)return;
  // Blur suspends the live session; coming back resumes it without a tap.
  if(taker.foregroundSuspended&&props.autoAdvance!==false&&!busy&&!closed&&typeof document!=='undefined'&&document.visibilityState==='visible'){const key=`${view.revision}:resume:${retry}`;if(fired.current!==key){fired.current=key;logStep('resume');run('resume');}return;}
  if(gesture){const key=`${view.revision}:file:${gesture}:${retry}`;if(fired.current!==key){fired.current=key;logStep(`file-${gesture}`);file(gesture);}return;}
  if(!step)return;
  if(step.poll){const t=setTimeout(()=>{logStep(step.action);run(step.action,step.id);setTick(n=>n+1);},followerPollDelay(taker!, tick === 0));return()=>clearTimeout(t);}
  const key=`${view.revision}:${step.action}:${step.id??''}:${retry}`;if(fired.current===key)return;fired.current=key;logStep(step.action);run(step.action,step.id);
 },[view?.revision,step?.action,step?.id,step?.poll,gesture,retry,tick,active,taker?.foregroundSuspended]);
 // The header, funding review and receipt show the selected trade's own terms, never the live discovery list.
 const terms=view?.takerTerms??null,send=terms?`${atomicToText(terms.payPrivacyAtoms,pair.privacy)} ${q}`:q,get=terms?`${atomicToText(terms.receiveUtxoAtoms,pair.utxo)} ${u}`:u;
 const nowMs=props.nowMs??Date.now();
 const beforeConnect=phase==='selected'||(phase==='closed'&&taker?.closedFrom==='selected');
 const deadline=terms?.fundingDeadline??taker?.tradeDeadline??(beforeConnect?terms?.offerValidUntil:null)??null;
 const outcome=taker?takerOutcome(taker,q,closed,Math.floor(nowMs/1000),deadline):null,terminal=Boolean(outcome&&outcome.kind!=='in-progress');
 const fundStage=taker&&(phase==='recovery-ready'||phase==='deposit-signed')&&!consent&&!managed;
 const retryNow=()=>{
  if(!active)return;
  if(step?.poll){run(step.action,step.id);return;}
  if(step||gesture){fired.current='';setRetry(n=>n+1);return;}
  const failed=last.current;if(failed&&failed.phase===phase){failed.run();return;}
 };
 // Try again is offered only when pressing it does something.
 const canRetry=Boolean(step||gesture||last.current&&last.current.phase===phase);
 const back=props.onBack?{label:'Back to Swap',onClick:props.onBack}:undefined;
 const saved=props.onOpenSaved?{label:'Continue in Saved swaps',onClick:props.onOpenSaved}:back;
 const primary=!taker?undefined:terminal?(outcome!.kind==='complete'?undefined:outcome!.kind==='monitoring-paused'?saved:back)
  :phase==='selected'?{label:'Confirm and start swap',disabled:!active,onClick:()=>{if(active){timing.current=null;logStep('start');run('prepare-connect');}}}
  :fundStage?{label:`Lock your ${q} (saves the recovery file first)`,disabled:!active||props.initialFundingAvailable===false,onClick:()=>{if(!active)return;if(props.onContinueFunding){props.onContinueFunding();return;}setConsent(true);setRetry(n=>n+1);}}
  :view?.continuationPaused&&props.onRetryContinuation?{label:'Resume swap',disabled:!active,onClick:props.onRetryContinuation}
  :props.message?(canRetry?{label:'Try again',disabled:!active,onClick:retryNow}:takerFundsMayHaveLeft(taker)?undefined:back):undefined;
 const notice=view?.continuationPaused?{tone:'warn' as const,what:'Automatic progress paused.',funds:'Review the last transaction and recovery status.',next:'Resume when you are ready.'}:terminal?(props.message?{tone:'error' as const,what:props.message,funds:takerFundsMayHaveLeft(taker!)?depositStatus(taker!,q):'Nothing has left your wallet yet.',next:outcome!.kind==='monitoring-paused'?'Open the swap from Saved swaps with your recovery file.':'Go back to Swap to find another offer.'}:undefined)
  :taker?takerNotice(taker,u,q,props.message??null,new Date(nowMs),sec=>formatDeadline(sec,props.nowMs,'matures'),canRetry||Boolean(fundStage)):undefined;
 const fundingCutoff=terms?.fundingDeadline??null;
 const actionDeadline=taker&&!terminal&&fundingCutoff!==null&&FUNDING_PHASES.includes(phase!)&&taker.depositOutcome==='none'?`Lock your ${q} before ${clockTime(fundingCutoff*1000)}`:undefined;
 const waiting=taker&&!terminal?takerWaiting(taker,u,q,clockTime):undefined;
 const mayListen=phase&&['awaiting-ack','awaiting-accept','awaiting-msg4','deposit-submitted','deposit-unknown','deposit-observed'].includes(phase);
 const postDeposit=phase&&['deposit-submitted','deposit-unknown','deposit-observed'].includes(phase);
 return <section data-testid="native-follower-panel" data-native-pair={pair.id} data-native-phase={taker?.phase} data-native-busy={taker?String(busy):undefined} style={{display:'flex',flexDirection:'column',gap:12,minWidth:0}}>
  {!taker&&<h2>{props.reverseMaker ? `Your ${q} offer` : 'Offers'}</h2>}
  {props.reverseMaker&&<p>Your offer · Pay {q} and receive {u}</p>}
  {view?.maker&&<p>Return to My offers to continue your active offer.</p>}
  {!taker&&<>
   <div class="native-offer-browser">
    {view?.offerScan==='scanning' ? <>
     <Button variant="secondary" disabled={busy} onClick={props.onStopScan}>Stop search</Button>
    </> : <Button testid="native-taker-scan" disabled={busy||closed||reason==='unavailable'||Boolean(view?.maker)||!props.relays.length}
     onClick={()=>{if(reason==='needs-persistent-window'){props.onPersistent();return;}if(!busy&&!closed&&reason!=='unavailable'&&!view?.maker&&props.relays.length)props.onScan();}}>Find offers</Button>}
    {reason==='unavailable'&&<p role="status">Offer search is unavailable. Reopen the wallet to try again.</p>}
    <OfferSearchStatus state={view?.offerScan} count={view?.offers.length ?? 0}/>
   </div>
   {reason==='needs-duration'&&<div><p>This swap can take up to {Math.ceil(nativePairCompletionBudgetSeconds(pair)/3600)} hours, and your wallet would lock sooner. Keep it unlocked for the swap and you will not need to leave this screen.</p><Button onClick={props.onSettings}>Keep wallet unlocked for this swap</Button></div>}
   {reason==='needs-full-unlock'&&<Button variant="secondary" onClick={props.onUnlock}>Unlock fully</Button>}
   {reason==='needs-persistent-window'&&<p>Find offers opens the swap window, or brings it forward if it is already open.</p>}
   <details class="native-swap-card" data-testid="native-taker-fee-settings" open={showFeeSettings} onToggle={event=>setShowFeeSettings(event.currentTarget.open)}><summary>Search settings</summary><div class="native-swap-stack">
   <label>Offer relays (one per line)
    <textarea data-testid="native-taker-relays" maxLength={BASICSWAP_MAX_RELAYS * 2048 + BASICSWAP_MAX_RELAYS - 1} value={props.relays.join('\n')} disabled={busy}
     onInput={event=>{const lines=event.currentTarget.value.split('\n');if(!busy&&lines.length<=BASICSWAP_MAX_RELAYS&&lines.every(line=>line.length<=2048))props.onRelays(Object.freeze(lines));}}
     rows={2} style={{boxSizing:'border-box',width:'100%',display:'block',minWidth:0,padding:10,marginTop:4,border:'1px solid var(--smirk-border-strong, var(--smirk-border))',borderRadius:8,background:'var(--smirk-bg-elevated, var(--smirk-bg))',color:'var(--smirk-fg)',font:'inherit'}}/>
   </label>
   {needsFee&&<p>Enter a maximum {q} fee to review an offer.</p>}
   <label>Maximum fee per {q} transaction<input data-testid="native-taker-fee" style={{boxSizing:'border-box',display:'block',width:'100%',minWidth:0,minHeight:44,padding:10,marginTop:4,border:'1px solid var(--smirk-border-strong, var(--smirk-border))',borderRadius:8,background:'var(--smirk-bg-elevated, var(--smirk-bg))',color:'var(--smirk-fg)',font:'inherit'}} inputMode="decimal" maxLength={32} value={props.maxFee} disabled={busy}
    onInput={event=>{if(!busy)props.onMaxFee(event.currentTarget.value);}}/></label>
    {!props.relays.length&&<p role="status">No compatible swap relay is selected. Enter one here before scanning.</p>}
   </div></details>
   {view?.offers.map(offer=>{
    const fees=nativeSwapFees(offer.proposal.amount_from,offer.proposal.fee_from);
    if (!fees) return <p key={offer.digest32}>Offer unavailable. The fee rate is outside the swap limits or leaves too little for a refund.</p>;
    return <article key={offer.digest32} data-testid="native-taker-offer" data-native-offer-digest={offer.digest32} data-native-offer-event={offer.eventId32} data-native-offer-id={offer.offerId28} data-native-offer-sender={offer.sender33} class="native-swap-card native-offer">
    <NativeOfferAmounts pay={`${atomicToText(offer.proposal.amount_to,pair.privacy)} ${q}`} receive={`${atomicToText(fees.netAtoms,pair.utxo)} ${u}`}/>
    <p>After a {atomicToText(fees.claimAtoms,pair.utxo)} {u} claim fee at {satPerVb(offer.proposal.fee_from)} sat/vB.</p>
    <p>Offer {formatDeadline(Number(offer.validUntil))}.</p>
    <details><summary>Offer details</summary><p>Maker <code title={offer.sender33}>{offer.sender33.slice(0,8)}…{offer.sender33.slice(-6)}</code></p>
    <p>Network fee rates: {satPerVb(offer.proposal.fee_from)} sat/vB for {u}, {atomicToText(offer.proposal.fee_to,pair.privacy)} {q} per kB for {q}.</p></details>
    <Button testid="native-taker-select" disabled={!active||!props.canTake} onClick={()=>{if(active&&props.canTake){lastTake.current=offer.digest32;props.onTake(offer.digest32);}}}>Review and take offer</Button>
   </article>;})}
   {props.message&&lastTake.current&&view?.offers.some(offer=>offer.digest32===lastTake.current)&&<div data-testid="native-taker-refusal">
    <Button testid="native-taker-retry-take" disabled={!active||!props.canTake} onClick={()=>{const digest=lastTake.current;if(active&&props.canTake&&digest)props.onTake(digest);}}>Try again</Button></div>}
  </>}
  {taker&&<>
   <NativeSwapProgress title={phase==='selected'?'Ready to start':'Swap in progress'} youSend={send} youGet={get} done={outcome?.kind==='complete'}
    outcome={outcome?{kind:outcome.kind,label:outcome.label,detail:outcome.detail}:undefined} actionDeadline={actionDeadline} waiting={waiting}
    stages={takerStages(taker,u,q)} nowMs={props.nowMs} expiresAtSec={phase==='selected'?(terms?.offerValidUntil??taker.tradeDeadline??undefined):undefined} expiresLabel="The other side's offer"
    confirmations={taker.claimCredit?.state==='waiting'?[{label:`${u} received`,current:taker.claimCredit.confirmations,required:taker.claimCredit.minimumConfirmations}]:undefined}
    notice={notice}
    recovery={fundsLocked(phase!)?{auto:AUTO_REFUND_SHIPPED,summary:AUTO_REFUND_SHIPPED?`Keep this window open. If the other side stops, your ${q} is refunded without any action from you.`:`If the other side stops, you can refund your ${q} after the lock expires. The exact refund time is not known yet. Keep your recovery file and this window open.`}:undefined}
    txids={[...(taker.signedDeposit?.txid32?[{label:`${q} lock transaction`,id:taker.signedDeposit.txid32,explorerUrl:explorerFor(pair.privacy,taker.signedDeposit.txid32)}]:[]),...(taker.economic?.effect?.localId?[{label:`${u} claim transaction`,id:String(taker.economic.effect.localId),explorerUrl:explorerFor(pair.utxo,String(taker.economic.effect.localId))}]:[])]}
    primary={primary}/>
   {taker.backupFolder && props.onBackupFolder && !closed && !terminal && <details class="native-swap-card">
     <summary>Recovery folder{taker.backupFolder === 'enabled' ? ' enabled' : ''}</summary>
     <p>Choose a private local folder to save separate encrypted files before signing and before broadcasting your deposit. Access lasts for this swap.</p>
     <p>Each file contains your wallet fingerprint and password-encrypted wallet. Someone with a copy can try your wallet password offline.</p>
     <Button variant="secondary" disabled={!active || taker.backupFolder === 'choosing'}
       onClick={() => props.onBackupFolder?.(taker.backupFolder !== 'enabled')}>{taker.backupFolder === 'enabled' ? 'Stop folder saves' : 'Choose local folder'}</Button>
   </details>}
   {taker.backupFolder === 'failed' && <p role="status">Could not verify the folder copy. Save and reopen the recovery file manually.</p>}
   <details class="native-swap-card"><summary>Advanced: manual steps</summary>
   <h3>{props.reverseMaker&&taker.phase==='ack-accepted'?'Requester accepted':props.reverseMaker&&taker.phase==='bid-prepared'?'Maker response ready':label(labels[taker.phase]??'Swap progress')}</h3>
   <p>The wallet must remain open to monitor deadlines. Closing this session stops its live monitor; retain the verified recovery file.</p>
   {taker.foregroundSuspended&&<Button testid="native-taker-resume" disabled={busy||closed} onClick={()=>{if(!busy&&!closed)run('resume');}}>Resume swap</Button>}
   {phase==='selected'&&action('prepare-connect','Start swap')}
   {phase==='connect-prepared'&&action('publish-connect','Send swap request')}
   {phase==='awaiting-ack'&&<>{action('publish-connect','Resend cached connection')}{taker.acks.map(ack=><div key={ack.digest32}>{action('accept-ack','Accept maker reply',true,ack.digest32)}</div>)}</>}
   {phase==='ack-accepted'&&action('prepare-bid',props.reverseMaker?'Prepare maker response':'Prepare your bid')}
   {phase==='bid-prepared'&&action('publish-bid',props.reverseMaker?'Send maker response':'Send your bid')}
   {phase==='awaiting-accept'&&<>{action('publish-bid',props.reverseMaker?'Resend cached response':'Resend cached bid')}{taker.accepts.map(group=><article key={group.parentId28}><p>{group.state==='verified'?'Peer terms verified':group.state==='incomplete'?'Waiting for the complete peer response':group.state==='conflict'?'Conflicting peer responses':'Peer response ready for verification'}.</p><details><summary>Technical details</summary><p>{group.splitSequences.length}/4 proof parts. State: {group.state}.</p></details>
    {action('verify-accept','Verify peer terms',group.state==='complete-unverified',group.parentId28)}
    {action('prepare-msg3','Secure refund path',group.state==='verified',group.parentId28)}</article>)}</>}
   {phase==='msg3-prepared'&&action('publish-msg3','Send refund confirmation')}
   {phase==='awaiting-msg4'&&<>{action('publish-msg3','Resend cached refund response')}{taker.messages.filter(row=>row.stage==='lock').map(row=><div key={row.digest32}>{action('retain-lock','Verify peer payment',true,row.digest32)}</div>)}</>}
   {mayListen&&<div>{action('listen','Listen for peer, 5 minutes',!taker.listening)}{action('stop-listening','Stop listening',taker.listening)}</div>}
   {phase==='lock-retained'&&action('prepare-recovery','Prepare recovery checkpoint')}
   {phase==='recovery-ready'&&<p>Save, reopen and verify the recovery file before signing the {q} deposit.</p>}
   {phase==='recovery-ready'&&props.initialFundingAvailable===false&&<p role="status">New deposit signing is unavailable. Keep the recovery file for the existing swap.</p>}
   {['recovery-ready','deposit-signed','deposit-submitted','deposit-unknown','deposit-observed','claim-ready','swipe-ready','sweep-prepared','sweep-signed'].includes(phase!)&&<div>
    <p>Recovery file: {taker.backupFile.phase}. Verified snapshot: {taker.backupVersion}.</p>
    {action('prepare-file',taker.signedDeposit?'Prepare updated signed recovery file':'Prepare recovery file',['not-prepared','verified'].includes(taker.backupFile.phase))}
    <Button testid="native-taker-save" disabled={!active||taker.backupFile.phase!=='save'} onClick={()=>{if(active&&taker.backupFile.phase==='save')file('save');}}>Save encrypted recovery file</Button>
    <Button testid="native-taker-reopen" disabled={!active||taker.backupFile.phase!=='reopen'} onClick={()=>{if(active&&taker.backupFile.phase==='reopen')file('reopen');}}>Reopen saved recovery file</Button>
    {action('verify-file','Verify recovery file',taker.backupFile.phase==='verify')}
   </div>}
   {phase==='recovery-ready'&&action('prepare-deposit','Review and sign WOW deposit',taker.backupVersion==='base'&&props.initialFundingAvailable!==false)}
   {taker.signedDeposit&&<p>{q} transaction: {taker.signedDeposit.txid32??'signed locally'}. Fee: {taker.signedDeposit.feeAtoms?atomicToText(taker.signedDeposit.feeAtoms,pair.privacy):'unavailable'} {q}.</p>}
   {phase==='deposit-signed'&&<><p>Save and verify the updated signed recovery file before broadcasting.</p>{action('broadcast-deposit','Broadcast the signed WOW deposit',taker.backupVersion==='signed'&&props.initialFundingAvailable!==false)}</>}
   {postDeposit&&<><p>{q} submission: {taker.depositOutcome}. An unknown response does not authorize a retry.</p>{phase!=='deposit-observed'&&action('reconcile-deposit','Check deposit status')}{action('observe-deposit','Verify WOW deposit confirmations')}</>}
   {phase==='deposit-observed'&&taker.messages.filter(row=>row.stage==='claim').map(row=><div key={row.digest32}>{action('prepare-claim','Verify peer release and prepare LTC claim',true,row.digest32)}</div>)}
   {phase==='claim-ready'&&action('dispatch-claim','Broadcast the retained LTC claim')}
   {(postDeposit||phase==='swipe-ready'||phase==='sweep-prepared'||phase==='sweep-signed')&&<details><summary>Refund and recovery</summary>
    <p>Recovery preparation verifies current chain conditions. Broadcast is a separate action. Keep the recovery file if the original session expires.</p>
    {postDeposit&&action('prepare-swipe','Check refund conditions and prepare LTC recovery')}
    {phase==='swipe-ready'&&action('dispatch-swipe','Broadcast the retained LTC recovery')}
    {phase==='deposit-observed'&&action('prepare-sweep','Verify refund spend and prepare WOW recovery')}
    {phase==='sweep-prepared'&&action('sign-sweep','Sign the exact WOW recovery')}
    {phase==='sweep-signed'&&action('dispatch-wow-sweep','Broadcast the retained WOW recovery')}
   </details>}
   {(phase==='claim-submitted'||phase==='completed')&&<div>
    {action('observe-claim-credit','Check received Litecoin')}
    {taker.lockWait&&<p role="status" data-testid="native-taker-lock-wait">Waiting for their {u} lock to confirm ({taker.lockWait.confirmations}/{taker.lockWait.required}). Nothing is sent from your side yet. Keep this window open.</p>}
    {taker.claimCredit?.state==='unknown'&&<p role="status">{u} receipt is unknown. Check the selected backend and try again.</p>}
    {taker.claimCredit?.state==='waiting'&&<p role="status">Waiting for {u} confirmation: {taker.claimCredit.confirmations} of {taker.claimCredit.minimumConfirmations}.</p>}
    {taker.claimCredit?.state==='verified'&&<p role="status">Received {atomicToText(taker.claimCredit.receivedAtoms,pair.utxo)} {u}. Fee {atomicToText(taker.claimCredit.feeAtoms,pair.utxo)} {u}. {taker.claimCredit.confirmations} confirmations reported by the selected backend.</p>}
    <p>Confirmation data comes from the selected backend.</p>
   </div>}
   {taker.economic?.effect&&<p role="status">{taker.economic.effect.kind}: {taker.economic.effect.outcome}. Transaction {taker.economic.effect.localId}. {phase==='completed'?'':'Verify confirmation before treating the trade as complete.'}</p>}
   {taker.deliveries.length>0&&<details><summary>Message delivery</summary>{taker.deliveries.map(row=><p key={row.eventId}>{row.stage}: {row.outcome}.</p>)}</details>}
   </details>
  </>}
 </section>;
}
