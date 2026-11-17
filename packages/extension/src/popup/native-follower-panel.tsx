import {LEGACY_NATIVE_CHAIN_PAIR,nativePairCompletionBudgetSeconds,type NativeChainPair} from '@smirk/core';
/** Taker presentation contains public progress only. All actions return to the wallet manager. */
import { Button } from '@smirk/ui';
import type { NativeSwapSessionView, NativeTakerAction } from './native-swap-session';
import { atomicToText } from './format';
export interface NativeFollowerPanelProps {
  readonly pair?:Readonly<NativeChainPair>;
  readonly reverseMaker?:boolean;
  readonly initialFundingAvailable?:boolean;
  readonly sourceAvailable:boolean;readonly availability:{readonly state:string}; readonly view:NativeSwapSessionView|null; readonly relays:readonly string[]; readonly maxFee:string;
  readonly onRelays:(value:readonly string[])=>void;readonly onMaxFee:(value:string)=>void;
  readonly canTake:boolean;
  readonly onScan:()=>void; readonly onStopScan:()=>void; readonly onTake:(digest32:string)=>void;
  readonly onAction:(action:NativeTakerAction,id?:string)=>void;
  readonly onFile:(action:'save'|'reopen')=>void;
  readonly onSettings:()=>void;readonly onUnlock:()=>void;readonly onPersistent:()=>void;
}
const labels:Record<string,string>={selected:'Offer selected','connect-prepared':'Connection prepared','awaiting-ack':'Waiting for the maker',
 'ack-accepted':'Maker reply accepted','bid-prepared':'Swap request ready','awaiting-accept':'Waiting for the acceptance',
 'msg3-prepared':'Refund path prepared','awaiting-msg4':'Waiting for the funded Litecoin lock','lock-retained':'Litecoin lock verified',
 'recovery-ready':'Recovery checkpoint ready','deposit-signed':'WOW deposit signed','deposit-submitted':'WOW deposit submitted','deposit-unknown':'WOW deposit outcome unknown',
 'deposit-observed':'WOW deposit verified','claim-ready':'Litecoin claim prepared','swipe-ready':'Litecoin recovery prepared',
 'sweep-prepared':'WOW recovery prepared','sweep-signed':'WOW recovery signed','claim-submitted':'Litecoin claim broadcast attempted',
 'recovery-submitted':'Recovery broadcast attempted',completed:'Litecoin received',closed:'Swap session closed'};
export function NativeFollowerPanel(props:NativeFollowerPanelProps){
 const pair=props.pair??LEGACY_NATIVE_CHAIN_PAIR,u=pair.utxo.toUpperCase(),q=pair.privacy.toUpperCase();
 const label=(text:string)=>text.replaceAll('Litecoin',u).replaceAll('LTC',u).replaceAll('WOW',q);
 const view=props.view,taker=view?.taker,available=props.sourceAvailable&&view?.takerAvailability==='available',reason=!props.sourceAvailable?'unavailable':view?.takerAvailability??(props.sourceAvailable?props.availability.state==='needs-full-unlock'?'needs-full-unlock':props.availability.state==='needs-persistent-window'?'needs-persistent-window':'available':'unavailable'),busy=Boolean(view?.busy||taker?.busy),closed=Boolean(view?.closed||taker?.phase==='closed');
 const active=Boolean(available&&!busy&&!closed&&!taker?.foregroundSuspended);
 const action=(name:NativeTakerAction,labelText:string,allowed=true,id?:string)=><Button testid={`native-taker-${name}`} disabled={!active||!allowed}
  onClick={()=>{if(active&&allowed)props.onAction(name,id);}}>{label(labelText)}</Button>;
 const phase=taker?.phase;
 const mayListen=phase&&['awaiting-ack','awaiting-accept','awaiting-msg4','deposit-submitted','deposit-unknown','deposit-observed'].includes(phase);
 const postDeposit=phase&&['deposit-submitted','deposit-unknown','deposit-observed'].includes(phase);
 return <section data-testid="native-follower-panel" style={{display:'flex',flexDirection:'column',gap:12,minWidth:0}}>
  <h2>{props.reverseMaker?`Your ${q} offer`:'Browse peer offers'}</h2>{view?.maker&&<p>A maker session is active. Return to My offers to continue it.</p>}<p>{props.reverseMaker?`Pay ${q} and receive ${u}. You are the offer maker and protocol follower.`:`Receive ${u} and pay ${q}. Scanning connects only to the relays selected below and runs for at most 30 seconds.`}</p>
  {!taker&&<>
   <div><Button testid="native-taker-scan" disabled={busy||closed||reason==='unavailable'||Boolean(view?.maker)||!props.relays.length}
    onClick={()=>{if(!busy&&!closed&&reason!=='unavailable'&&!view?.maker&&props.relays.length)props.onScan();}}>Scan selected relays</Button>
    <Button variant="secondary" disabled={busy||view?.offerScan!=='scanning'} onClick={()=>{if(!busy&&view?.offerScan==='scanning')props.onStopScan();}}>Stop scan</Button></div>
   <p role="status">{reason==='unavailable'?'Taker browsing is unavailable in this build. No relay discovery was attempted.':`Relay scan: ${view?.offerScan??'idle'}.`}</p>
   {reason==='needs-duration'&&<div><p>This swap needs more than {Math.ceil(nativePairCompletionBudgetSeconds(pair)/60)} minutes remaining in a finite wallet unlock. Choose a longer duration in Auto-lock, then lock and unlock again. Existing sessions keep their original deadline.</p><Button variant="secondary" onClick={props.onSettings}>Auto-lock settings</Button></div>}
   {reason==='needs-full-unlock'&&<Button variant="secondary" onClick={props.onUnlock}>Unlock fully</Button>}
   {reason==='needs-persistent-window'&&<Button variant="secondary" onClick={props.onPersistent}>Open persistent wallet</Button>}
   <details class="native-swap-card"><summary>Advanced settings · fee limit {props.maxFee || 'not set'} {q}</summary><div class="native-swap-stack">
   <label>Selected relays, one URL per line (WSS, or WS for loopback)
    <textarea data-testid="native-taker-relays" maxLength={6144} value={props.relays.join('\n')} disabled={busy}
     onInput={event=>{const lines=event.currentTarget.value.split('\n');if(!busy&&lines.length<=3&&lines.every(line=>line.length<=2048))props.onRelays(Object.freeze(lines));}}
     rows={2} style={{boxSizing:'border-box',width:'100%',display:'block',minWidth:0,padding:10,marginTop:4,border:'1px solid var(--smirk-border-strong, var(--smirk-border))',borderRadius:8,background:'var(--smirk-bg-elevated, var(--smirk-bg))',color:'var(--smirk-fg)',font:'inherit'}}/>
   </label>
   <label>Maximum fee per {q} transaction<input data-testid="native-taker-fee" style={{boxSizing:'border-box',display:'block',width:'100%',minWidth:0,minHeight:44,padding:10,marginTop:4,border:'1px solid var(--smirk-border-strong, var(--smirk-border))',borderRadius:8,background:'var(--smirk-bg-elevated, var(--smirk-bg))',color:'var(--smirk-fg)',font:'inherit'}} inputMode="decimal" maxLength={32} value={props.maxFee} disabled={busy}
    onInput={event=>{if(!busy)props.onMaxFee(event.currentTarget.value);}}/></label>
    <p>Fee limits are editable. The exact transaction fee is reviewed before signing.</p>
    {!props.relays.length&&<p role="status">No compatible swap relay is selected. Enter one here before scanning.</p>}
   </div></details>
   {view?.offers.map(offer=><article key={offer.digest32} data-testid="native-taker-offer" style={{border:'1px solid currentColor',borderRadius:8,padding:12}}>
    <p>Receive {atomicToText(offer.proposal.amount_from,pair.utxo)} {u} for {atomicToText(offer.proposal.amount_to,pair.privacy)} {q}.</p>
    <p>Expires {new Date(Number(offer.validUntil)*1000).toLocaleString()}. Maker key {offer.sender33.slice(0,12)}…</p>
    <p>{u} fee: {offer.proposal.fee_from} satoshis per 1000 virtual bytes. {q} fee: {atomicToText(offer.proposal.fee_to,pair.privacy)} {q} per 1000 bytes.</p>
    <Button testid="native-taker-select" disabled={!active||!props.canTake} onClick={()=>{if(active&&props.canTake)props.onTake(offer.digest32);}}>Review and take offer</Button>
   </article>)}
   {!view?.offers.length&&view?.offerScan==='elapsed'&&<p>No compatible offers were returned by the selected relays.</p>}
  </>}
  {taker&&<>
   <h3>{props.reverseMaker&&taker.phase==='ack-accepted'?'Requester accepted':props.reverseMaker&&taker.phase==='bid-prepared'?'Maker response ready':label(labels[taker.phase]??'Swap progress')}</h3>
   <p>The wallet must remain open to monitor deadlines. Closing this session stops its live monitor; retain the verified recovery file.</p>
   {taker.foregroundSuspended&&<Button testid="native-taker-resume" disabled={busy||closed} onClick={()=>{if(!busy&&!closed)props.onAction('resume');}}>Resume swap</Button>}
   {phase==='selected'&&action('prepare-connect','Start swap')}
   {phase==='connect-prepared'&&action('publish-connect','Send swap request')}
   {phase==='awaiting-ack'&&<>{action('publish-connect','Resend cached connection')}{taker.acks.map(ack=><div key={ack.digest32}>{action('accept-ack','Accept maker reply',true,ack.digest32)}</div>)}</>}
   {phase==='ack-accepted'&&action('prepare-bid',props.reverseMaker?'Prepare maker response':'Review swap terms')}
   {phase==='bid-prepared'&&action('publish-bid',props.reverseMaker?'Send maker response':'Send signed offer')}
   {phase==='awaiting-accept'&&<>{action('publish-bid',props.reverseMaker?'Resend cached response':'Resend cached bid')}{taker.accepts.map(group=><article key={group.parentId28}><p>{group.state==='verified'?'Peer terms verified':group.state==='incomplete'?'Waiting for the complete peer response':group.state==='conflict'?'Conflicting peer responses':'Peer response ready for verification'}.</p><details><summary>Technical details</summary><p>{group.splitSequences.length}/4 proof parts. State: {group.state}.</p></details>
    {action('verify-accept','Verify peer terms',group.state==='complete-unverified',group.parentId28)}
    {action('prepare-msg3','Secure refund path',group.state==='verified',group.parentId28)}</article>)}</>}
   {phase==='msg3-prepared'&&action('publish-msg3','Send refund confirmation')}
   {phase==='awaiting-msg4'&&<>{action('publish-msg3','Resend cached refund response')}{taker.messages.filter(row=>row.stage==='lock').map(row=><div key={row.digest32}>{action('retain-lock','Verify peer payment',true,row.digest32)}</div>)}</>}
   {mayListen&&<div>{action('listen','Listen for peer, 30 seconds',!taker.listening)}{action('stop-listening','Stop listening',taker.listening)}</div>}
   {phase==='lock-retained'&&action('prepare-recovery','Prepare recovery checkpoint')}
   {phase==='recovery-ready'&&<p>Save, reopen and verify the recovery file before signing the {q} deposit.</p>}
   {phase==='recovery-ready'&&props.initialFundingAvailable===false&&<p role="status">New deposit signing is unavailable. Keep the recovery file for the existing swap.</p>}
   {['recovery-ready','deposit-signed','deposit-submitted','deposit-unknown','deposit-observed','claim-ready','swipe-ready','sweep-prepared','sweep-signed'].includes(phase!)&&<div>
    <p>Recovery file: {taker.backupFile.phase}. Verified snapshot: {taker.backupVersion}.</p>
    {action('prepare-file',taker.signedDeposit?'Prepare updated signed recovery file':'Prepare recovery file',['not-prepared','verified'].includes(taker.backupFile.phase))}
    <Button testid="native-taker-save" disabled={!active||taker.backupFile.phase!=='save'} onClick={()=>{if(active&&taker.backupFile.phase==='save')props.onFile('save');}}>Save encrypted recovery file</Button>
    <Button testid="native-taker-reopen" disabled={!active||taker.backupFile.phase!=='reopen'} onClick={()=>{if(active&&taker.backupFile.phase==='reopen')props.onFile('reopen');}}>Reopen saved recovery file</Button>
    {action('verify-file','Verify recovery file',taker.backupFile.phase==='verify')}
   </div>}
   {phase==='recovery-ready'&&action('prepare-deposit','Review and sign WOW deposit',taker.backupVersion==='base'&&props.initialFundingAvailable!==false)}
   {taker.signedDeposit&&<p>{q} transaction: {taker.signedDeposit.txid32??'signed locally'}. Fee: {taker.signedDeposit.feeAtoms?atomicToText(taker.signedDeposit.feeAtoms,pair.privacy):'unavailable'} {q}.</p>}
   {phase==='deposit-signed'&&<><p>Save and verify the updated signed recovery file before broadcasting.</p>{action('broadcast-deposit','Broadcast the signed WOW deposit',taker.backupVersion==='signed'&&props.initialFundingAvailable!==false)}</>}
   {postDeposit&&<><p>{q} submission: {taker.depositOutcome}. An unknown response does not authorize a retry.</p>{action('reconcile-deposit','Check retained submission status')}{action('observe-deposit','Verify WOW deposit confirmations')}</>}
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
    {taker.claimCredit?.state==='unknown'&&<p role="status">{u} receipt is unknown. Check the selected backend and try again.</p>}
    {taker.claimCredit?.state==='waiting'&&<p role="status">Waiting for {u} confirmation: {taker.claimCredit.confirmations} of {taker.claimCredit.minimumConfirmations}.</p>}
    {taker.claimCredit?.state==='verified'&&<p role="status">Received {atomicToText(taker.claimCredit.receivedAtoms,pair.utxo)} {u}. Fee {atomicToText(taker.claimCredit.feeAtoms,pair.utxo)} {u}. {taker.claimCredit.confirmations} confirmations reported by the selected backend.</p>}
    <p>Confirmation data comes from the selected backend.</p>
   </div>}
   {taker.economic?.effect&&<p role="status">{taker.economic.effect.kind}: {taker.economic.effect.outcome}. Transaction {taker.economic.effect.localId}. {phase==='completed'?'':'Verify confirmation before treating the trade as complete.'}</p>}
   {taker.deliveries.length>0&&<details><summary>Message delivery</summary>{taker.deliveries.map(row=><p key={row.eventId}>{row.stage}: {row.outcome}.</p>)}</details>}
  </>}
 </section>;
}
