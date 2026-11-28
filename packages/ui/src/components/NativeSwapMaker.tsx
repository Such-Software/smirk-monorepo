import {useLayoutEffect,useRef,useState} from 'preact/hooks';
import {MakerOfferStatus,useMakerOfferExpired} from './MakerOfferStatus';
import {Button} from './Button';
import {formatDeadline} from './swap-time';

export type NativeSwapAvailability = Readonly<{state:'ready'|'unavailable'|'needs-full-unlock'|'needs-persistent-window';reason?:string}>;
export type NativeSwapNotice = 'canceled'|'changed'|'expired'|'locked'|'unavailable'|'outcome-unknown';
export type NativeSwapMakerPhase = 'local'|'offer-prepared'|'awaiting-connect'|'ack-prepared'|'awaiting-bid'|'leader-prepared'|'accept-prepared'|'awaiting-msg3'|'recovery-prepared'|'settlement-ready'|'closed';
export interface NativeSwapMakerCandidate {readonly schema:1;readonly kind:'connect'|'bid'|'msg3';readonly digest32:string;readonly validUntil:number}
export interface NativeSwapMakerBid {readonly parentId28:string;readonly state:'incomplete'|'complete-unverified'|'conflict'|'verified';readonly hasBid:boolean;readonly splitSequences:readonly number[];readonly validUntil:number}
/** Public projection only. These fields do not confer owner or funding authority. */
export interface NativeSwapMakerView {
 readonly phase:NativeSwapMakerPhase;readonly busy:boolean;readonly listening:boolean;readonly foregroundSuspended:boolean;readonly offerEvent:string|null;
 readonly offerExpiresAt?:number; readonly listenUntil?:number; readonly subscribedRelays?:number;
 readonly connects:readonly NativeSwapMakerCandidate[];readonly bids:readonly NativeSwapMakerBid[];readonly recoveryReplies:readonly NativeSwapMakerCandidate[];
 readonly deliveries:readonly Readonly<{stage:'offer'|'ack'|'accept';eventId:string;outcome:'submitted'|'unknown'}>[];
 readonly recoveryCatalogEnrolled:boolean;readonly settlementStoreEnrolled:boolean;
}
type Action=()=>void|Promise<void>;
export interface NativeSwapMakerActions {
 readonly onInitialize?:Action;readonly onRequestFullUnlock?:Action;readonly onOpenPersistentSurface?:Action;
 readonly onResumeForeground?:Action;readonly onPrepareOffer?:Action;readonly onPublishOffer?:Action;readonly onListen?:Action;readonly onStopListening?:Action;
 readonly onAnswerConnect?:(digest32:string)=>void|Promise<void>;readonly onPublishAck?:Action;
 readonly onVerifyBid?:(parentId28:string)=>void|Promise<void>;readonly onSelectVerifiedBid?:(parentId28:string)=>void|Promise<void>;
 readonly onOpenExistingCatalog?:Action;readonly onCreateCatalog?:Action;readonly onMaterializeAccept?:Action;readonly onPublishAccept?:Action;
 readonly onPrepareRecovery?:(digest32:string)=>void|Promise<void>;readonly onOpenExistingStore?:Action;readonly onCreateStore?:Action;
 readonly onPrepareSettlement?:Action;readonly onCloseView?:Action;readonly onStopLocalOffer?:Action;
}
export interface NativeSwapMakerProps {
 readonly scopeKey:string;readonly revision:number;readonly availability?:NativeSwapAvailability;readonly view:NativeSwapMakerView|null;
 readonly terms:readonly Readonly<{label:string;value:string}>[];readonly relays:readonly string[];readonly backendLabel:string;
 readonly notice?:NativeSwapNotice;readonly actions?:NativeSwapMakerActions;
}
const phases:readonly string[]=['local','offer-prepared','awaiting-connect','ack-prepared','awaiting-bid','leader-prepared','accept-prepared','awaiting-msg3','recovery-prepared','settlement-ready','closed'];
const hex=(value:string,length:number)=>typeof value==='string'&&new RegExp(`^[0-9a-f]{${length}}$`).test(value);
const time=(value:number)=>Number.isSafeInteger(value)&&value>0;
const bidValid=(bid:NativeSwapMakerBid)=>hex(bid.parentId28,56)&&time(bid.validUntil)&&typeof bid.hasBid==='boolean'
 &&['incomplete','complete-unverified','conflict','verified'].includes(bid.state)&&Array.isArray(bid.splitSequences)
 &&bid.splitSequences.length<=4&&new Set(bid.splitSequences).size===bid.splitSequences.length&&bid.splitSequences.every(n=>[1,2,3,4].includes(n))
 &&(!['verified','complete-unverified'].includes(bid.state)||(bid.hasBid&&bid.splitSequences.length===4));
function valid(view:NativeSwapMakerView):boolean {
 const candidates=(rows:readonly NativeSwapMakerCandidate[],kind:'connect'|'msg3')=>Array.isArray(rows)&&rows.length<=4
  &&new Set(rows.map(row=>row.digest32)).size===rows.length&&rows.every(row=>row.schema===1&&row.kind===kind&&hex(row.digest32,64)&&time(row.validUntil));
 return phases.includes(view.phase)&&typeof view.busy==='boolean'&&typeof view.listening==='boolean'&&typeof view.foregroundSuspended==='boolean'&&(view.offerEvent===null||hex(view.offerEvent,64))
  &&candidates(view.connects,'connect')&&candidates(view.recoveryReplies,'msg3')&&Array.isArray(view.bids)&&view.bids.length<=4
  &&view.bids.every(bidValid)&&new Set(view.bids.map(row=>row.parentId28)).size===view.bids.length
  &&Array.isArray(view.deliveries)&&view.deliveries.length<=7&&new Set(view.deliveries.map(row=>row.eventId)).size===view.deliveries.length
  &&view.deliveries.every(row=>['offer','ack','accept'].includes(row.stage)&&hex(row.eventId,64)&&['submitted','unknown'].includes(row.outcome))
  &&typeof view.recoveryCatalogEnrolled==='boolean'&&typeof view.settlementStoreEnrolled==='boolean';
}
const notices:Record<NativeSwapNotice,string>={canceled:'The action was canceled. Review the current state before continuing.',changed:'The wallet, backend or swap context changed. The previous action cannot continue.',expired:'The original swap deadline expired. Retain its recovery records.',locked:'Unlock the wallet in this surface before continuing.',unavailable:'Swap actions are unavailable. Reopen the wallet window to check the current offer.', 'outcome-unknown':'The action outcome is unknown. Keep the exact messages and recovery records.'};
const titles:Record<NativeSwapMakerPhase,string>={local:'Prepare an offer','offer-prepared':'Offer prepared locally','awaiting-connect':'Waiting for a connection request','ack-prepared':'Reply ready to send','awaiting-bid':'Choose a bid','leader-prepared':'Exact lock plan prepared','accept-prepared':'Accept messages prepared locally','awaiting-msg3':'Waiting for the peer recovery message','recovery-prepared':'Recovery checkpoint prepared','settlement-ready':'Settlement recovery record available',closed:'Local authoring session closed'};
/** Controlled presentation. Unmounting only retires UI callbacks, never the original owner. */
export function NativeSwapMaker(props:NativeSwapMakerProps) {
 const latest=useRef(props);latest.current=props;
 const renderIdentity=useRef<object>();const identity={};renderIdentity.current=identity;
 const alive=useRef(true),pending=useRef<{scope:string;token:object}|null>(null),interrupts=useRef(new Map<string,{scope:string;token:object}>());
 const [tick,refresh]=useState(0),[failure,setFailure]=useState<{scope:string;revision:number}|null>(null);void tick;
 useLayoutEffect(()=>{alive.current=true;return()=>{alive.current=false;renderIdentity.current=undefined;};},[]);
 const context=props.scopeKey.length>0&&props.scopeKey.length<=512&&Number.isSafeInteger(props.revision)&&props.revision>=0;
 const malformed=props.view!==null&&!valid(props.view),view=malformed?null:props.view;
 const available=context&&props.availability?.state==='ready'&&!malformed;
 const admitted=available&&!view?.foregroundSuspended;
 const busy=Boolean(view?.busy)||(pending.current?.scope===props.scopeKey)||[...interrupts.current.values()].some(value=>value.scope===props.scopeKey);
 const stillRendered=()=>alive.current&&renderIdentity.current===identity&&latest.current.scopeKey===props.scopeKey&&latest.current.revision===props.revision;
 const run=(callback:Action|undefined,enabled:boolean,close=false,resume=false,id=''):void=>{
  if(!callback||!enabled||!stillRendered()||(!close&&(pending.current?.scope===props.scopeKey||latest.current.view?.busy))||(close&&interrupts.current.get(id)?.scope===props.scopeKey))return;
  const token={};if(close)interrupts.current.set(id,{scope:props.scopeKey,token});else pending.current={scope:props.scopeKey,token};refresh(n=>n+1);
  void Promise.resolve().then(()=>{
   if(!alive.current||latest.current.scopeKey!==props.scopeKey||latest.current.revision!==props.revision)return;
   if(id!=='close-view'&&(latest.current.availability?.state!==props.availability?.state||latest.current.view?.phase!==props.view?.phase))return;
   if(!close&&latest.current.view?.busy)return;
   if(!close&&!resume&&latest.current.view?.foregroundSuspended)return;
   if(resume&&!latest.current.view?.foregroundSuspended)return;
   return callback();
  }).catch(()=>{if(alive.current&&latest.current.scopeKey===props.scopeKey&&latest.current.revision===props.revision)setFailure({scope:props.scopeKey,revision:props.revision});})
   .finally(()=>{if(close){if(interrupts.current.get(id)?.token===token)interrupts.current.delete(id);}else if(pending.current?.token===token)pending.current=null;
    if(alive.current&&latest.current.scopeKey===props.scopeKey)refresh(n=>n+1);});
 };
 const button=(id:string,label:string,callback:Action|undefined,enabled=true,close=false,resume=false)=><Button testid={`native-maker-${id}`} variant={id==='initialize'?'primary':'secondary'} disabled={!callback||!enabled||(!close&&busy)} onClick={()=>run(callback,enabled,close,resume,id)}>{label}</Button>;
 const technical=(value:string,label:string)=><details><summary>{label}: {value.slice(0,8)}…{value.slice(-6)}</summary><code>{value}</code></details>;
 const a=props.actions??{},phase=view?.phase;
 const offerExpired=useMakerOfferExpired(phase==='offer-prepared'||phase==='awaiting-connect'?view?.offerExpiresAt:undefined);
 const publication=(stage:'offer'|'ack'|'accept',callback:Action|undefined)=>{
  const delivered=view?.deliveries.filter(row=>row.stage===stage)??[];
  const label=stage==='accept'?'Accept messages':stage==='ack'?'reply':'offer';
  return button(`publish-${stage}`,stage==='offer'&&phase==='offer-prepared'?'Publish offer and listen':`${delivered.some(row=>row.outcome==='unknown')?'Retry exact':delivered.length?'Send exact cached':'Publish'} ${label}`,callback,admitted&&(stage!=='offer'||!offerExpired));
 };
 const catalog=Boolean(view)&&!view!.recoveryCatalogEnrolled&&['leader-prepared','accept-prepared','awaiting-msg3'].includes(phase!);
 const localFailure=failure?.scope===props.scopeKey&&failure.revision===props.revision;
 return <section class="native-swap-card native-swap-panel" data-testid="native-swap-maker" style={{display:'flex',flexDirection:'column',gap:12,minWidth:0,maxWidth:'100%',overflowWrap:'anywhere'}}>
  {view&&<h2>Your offer</h2>}

  {view&&<details><summary>Offer and connection details</summary><dl><dt>Selected backend</dt><dd>{props.backendLabel||'Not selected'}</dd><dt>Selected relays</dt><dd>{props.relays.length?props.relays.join(', '):'None selected'}</dd>
   {props.terms.map((term,index)=><div key={index}><dt>{term.label}</dt><dd>{term.value}</dd></div>)}</dl></details>}
  {!available&&<p role="status">{props.availability?.state==='needs-full-unlock'?'Unlock the wallet fully to continue.':props.availability?.state==='needs-persistent-window'?'Open a persistent wallet window to continue.':'Creating offers is not available right now. You can still browse offers or open Saved swaps.'}</p>}
  {props.availability?.state==='needs-full-unlock'&&button('unlock','Unlock wallet fully',a.onRequestFullUnlock,context)}
  {props.availability?.state==='needs-persistent-window'&&button('persistent','Open persistent wallet surface',a.onOpenPersistentSurface,context)}
  {malformed&&<p role="alert">Swap status is invalid. Its state is unknown; no action can be selected.</p>}
  {props.notice&&<p role="alert">{notices[props.notice]}</p>}
  {localFailure&&!props.notice&&<p role="alert">That step did not finish. Check the current status before trying again.</p>}
  {view&&phase!=='offer-prepared'&&phase!=='awaiting-connect'&&<h3>{titles[view.phase]}</h3>}
  {view&&<MakerOfferStatus phase={view.phase} offerExpiresAt={view.offerExpiresAt} listenUntil={view.listenUntil} offerDelivery={view.deliveries.find(row=>row.stage==='offer')?.outcome}
    listening={view.listening} subscribedRelays={view.subscribedRelays} suspended={view.foregroundSuspended} expired={offerExpired}/>}
  {view?.foregroundSuspended&&<div><p role="status">Swap messaging paused. Resume when this window is focused.</p>{button('resume','Resume swap messaging',a.onResumeForeground,available,false,true)}</div>}
  {busy&&<p role="status">Working…</p>}
  {!props.view&&button('initialize','Review offer',a.onInitialize,admitted)}
  {phase==='local'&&button('prepare-offer','Prepare offer locally',a.onPrepareOffer,admitted)}
  {(phase==='offer-prepared'||phase==='awaiting-connect')&&publication('offer',a.onPublishOffer)}
  {(phase==='ack-prepared'||phase==='awaiting-bid')&&publication('ack',a.onPublishAck)}
  {(phase==='accept-prepared'||phase==='awaiting-msg3')&&publication('accept',a.onPublishAccept)}
  {view&&['awaiting-connect','awaiting-bid','awaiting-msg3'].includes(view.phase)&&(view.listening?button('stop-listening','Stop listening',a.onStopListening,available,true):button('listen','Listen for replies',a.onListen,admitted&&!offerExpired))}
  {phase==='awaiting-connect'&&<ul>{view!.connects.map(candidate=><li key={candidate.digest32}>
   <p>Authenticated connection request. Valid {formatDeadline(candidate.validUntil)}.</p>{technical(candidate.digest32,'Message ID')}
   {button(`answer-${candidate.digest32}`,'Answer this request',a.onAnswerConnect?()=>a.onAnswerConnect!(candidate.digest32):undefined,admitted&&!offerExpired)}
  </li>)}</ul>}
  {phase==='awaiting-bid'&&<ul>{view!.bids.map(bid=><li key={bid.parentId28}>
   <p>{bid.state==='verified'?'Bid proof bundle verified. Selection still requires the original owner and a fresh review.':bid.state==='complete-unverified'?'Complete bid bundle, not verified.':bid.state==='conflict'?'Conflicting bid messages. This bundle cannot be selected.':'Incomplete bid bundle. Waiting for its parent and proof parts.'}</p>
   <p>Valid {formatDeadline(bid.validUntil)}.</p>{technical(bid.parentId28,'Bid ID')}
   {button(`verify-${bid.parentId28}`,'Verify complete bid',a.onVerifyBid?()=>a.onVerifyBid!(bid.parentId28):undefined,admitted&&bid.state==='complete-unverified')}
   {button(`select-${bid.parentId28}`,'Review and select verified bid',a.onSelectVerifiedBid?()=>a.onSelectVerifiedBid!(bid.parentId28):undefined,admitted&&bid.state==='verified')}
  </li>)}</ul>}
  {catalog&&<div class="native-swap-stack"><p>Open existing recovery storage or explicitly create it. An unopened catalog is not proof that no records exist.</p>
   {button('open-catalog','Open existing recovery catalog',a.onOpenExistingCatalog,admitted)}{button('create-catalog','Create recovery catalog',a.onCreateCatalog,admitted)}</div>}
  {phase==='leader-prepared'&&button('materialize-accept','Prepare matching Accept messages',a.onMaterializeAccept,admitted&&Boolean(view?.recoveryCatalogEnrolled))}
  {phase==='awaiting-msg3'&&<ul>{view!.recoveryReplies.map(candidate=><li key={candidate.digest32}>
   <p>Authenticated recovery reply. Valid {formatDeadline(candidate.validUntil)}.</p>{technical(candidate.digest32,'Message ID')}
   {button(`recovery-${candidate.digest32}`,'Review and prepare recovery checkpoint',a.onPrepareRecovery?()=>a.onPrepareRecovery!(candidate.digest32):undefined,admitted&&Boolean(view?.recoveryCatalogEnrolled))}
  </li>)}</ul>}
  {phase==='recovery-prepared'&&!view!.settlementStoreEnrolled&&<div class="native-swap-stack"><p>Open existing encrypted settlement storage or explicitly create it.</p>
   {button('open-store','Open existing settlement store',a.onOpenExistingStore,admitted)}{button('create-store','Create settlement store',a.onCreateStore,admitted)}</div>}
  {phase==='recovery-prepared'&&button('prepare-settlement','Review and prepare settlement recovery record',a.onPrepareSettlement,admitted&&Boolean(view?.recoveryCatalogEnrolled&&view?.settlementStoreEnrolled))}
  {phase==='settlement-ready'&&<p>Ready means recovery data is available. It does not prove funding or completion.</p>}
  {view&&view.deliveries.length>0&&<details><summary>Relay delivery details</summary><p>A relay acknowledgement is relay delivery only, not peer acceptance, funding or completion. Unknown delivery may already have reached the peer; retry only the exact cached messages.</p>
   <ul>{view.deliveries.map(row=><li key={row.eventId}>{row.stage}: {row.outcome==='submitted'?'Relay acknowledged':'Delivery unknown'} {technical(row.eventId,'Event ID')}</li>)}</ul></details>}
  {view&&['offer-prepared','awaiting-connect'].includes(view.phase)&&a.onStopLocalOffer&&<div>{button('stop-local','Stop accepting requests',a.onStopLocalOffer,available,true)}<p>Relay copies may remain until expiry.</p></div>}
  {phase==='closed'&&<p>Local authoring is closed. Retain recovery records and any held inputs.</p>}

  {button('close-view','Back to swaps',a.onCloseView,context,true)}
 </section>;
}
