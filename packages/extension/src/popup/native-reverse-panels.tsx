import {nativeChainPair} from '@smirk/core';
/** Public reverse negotiation presentation. Every transition returns to the captured coordinator. */
import {MakerOfferStatus,useMakerOfferExpired,Button} from '@smirk/ui';
import {useEffect,useRef} from 'preact/hooks';
import {atomicToText} from './format';
import type {NativeReverseMakerView,NativeReverseRequesterView} from './native-reverse-coordinators';

export type ReverseMakerAction='prepare-offer'|'publish-offer'|'listen'|'stop-listening'|'answer-connect'|'publish-ack'|'accept-intent'|'take-handoff'|'resume';
export type ReverseRequesterAction='prepare-connect'|'publish-connect'|'listen'|'stop-listening'|'accept-ack'|'prepare-intent'|'publish-intent'|'accept-reverse'|'take-handoff'|'resume';
export interface NativeReverseMakerPanelProps {readonly sourceAvailable:boolean;readonly view:NativeReverseMakerView;readonly canHandoff?:boolean;readonly canAcceptIntent?:boolean;readonly onAction:(action:ReverseMakerAction,id?:string)=>void}
export interface NativeReverseRequesterPanelProps {readonly sourceAvailable:boolean;readonly view:NativeReverseRequesterView;readonly onAction:(action:ReverseRequesterAction,id?:string)=>void}
function useCurrentView<T extends {readonly phase:string;readonly busy:boolean;readonly foregroundSuspended:boolean}>(sourceAvailable:boolean,view:T,action:unknown,allowSuspended=false){
 const alive=useRef(true),latest=useRef({sourceAvailable,view,action});latest.current={sourceAvailable,view,action};
 useEffect(()=>()=>{alive.current=false;},[]);
 return ()=>alive.current&&latest.current.sourceAvailable&&latest.current.view===view&&latest.current.action===action&&!view.busy&&(allowSuspended||!view.foregroundSuspended)&&view.phase!=='closed';
}
export function NativeReverseMakerPanel({sourceAvailable,view,onAction,canHandoff=false,canAcceptIntent=false}:NativeReverseMakerPanelProps){
 const pair=nativeChainPair(view.offerAmounts.coinFrom,view.offerAmounts.coinTo).pair;
 const offerExpired=useMakerOfferExpired(view.phase==='offer-prepared'||view.phase==='awaiting-connect'?view.offerExpiresAt:undefined);
 const current=useCurrentView(sourceAvailable,view,onAction),currentResume=useCurrentView(sourceAvailable,view,onAction,true),active=sourceAvailable&&!view.busy&&!view.foregroundSuspended&&view.phase!=='closed';
 const button=(action:ReverseMakerAction,label:string,enabled=true,id?:string)=><Button testid={`reverse-maker-${action}`} disabled={!active||!enabled} onClick={()=>{if(current()&&enabled)onAction(action,id);}}>{label}</Button>;
 return <section data-testid="native-reverse-maker-panel"><h2>Offer {pair.privacy.toUpperCase()} for {pair.utxo.toUpperCase()}</h2>
  <p>Give {atomicToText(view.economicAmounts.wowAtoms,pair.privacy)} {pair.privacy.toUpperCase()} and receive {atomicToText(view.economicAmounts.ltcAtoms,pair.utxo)} {pair.utxo.toUpperCase()}.</p>
  <details><summary>Protocol details</summary><p>Your protocol role is follower.</p></details>
  <MakerOfferStatus phase={view.phase} offerExpiresAt={view.offerExpiresAt} listenUntil={view.listenUntil} offerDelivery={view.deliveries.find(row=>row.stage==='offer')?.outcome}
   listening={view.listening} subscribedRelays={view.subscribedRelays} suspended={view.foregroundSuspended} expired={offerExpired}/>
  {!sourceAvailable&&<p role="status">This swap direction is not available right now. Use Trocador or THORChain to swap in the meantime.</p>}
  {view.inboxLimited&&<p role="status">Message limit reached. {view.listening?'Stop listening, then listen again.':'Listen again to check for new requests.'}</p>}
  {view.listenOutcome==='unknown'&&<p role="status">The relay listening outcome is unknown.</p>}
  {view.foregroundSuspended&&<Button testid="reverse-maker-resume" disabled={!sourceAvailable||view.busy||view.phase==='closed'} onClick={()=>{if(currentResume())onAction('resume');}}>Resume swap</Button>}
  {view.phase==='local'&&button('prepare-offer','Prepare offer')}
  {view.phase==='offer-prepared'&&button('publish-offer','Publish offer and listen',!offerExpired)}
  {view.phase==='awaiting-connect'&&<>{button('publish-offer','Resend cached offer',!offerExpired)}{view.connects.map(row=><div key={row.digest32}>{button('answer-connect','Review and answer connection',!offerExpired&&!view.inboxLimited,row.digest32)}</div>)}</>}
  {view.phase==='ack-prepared'&&button('publish-ack','Send connection reply')}
  {view.phase==='awaiting-intent'&&<>{button('publish-ack','Resend cached reply')}{view.intents.map(row=><div key={row.digest32}><p>Swap request ready for review.</p>{button('accept-intent','Review request and continue',!view.inboxLimited&&canAcceptIntent,row.digest32)}</div>)}</>}
  {['awaiting-connect','awaiting-intent'].includes(view.phase)&&<div>{view.listening?button('stop-listening','Stop listening'):button('listen','Listen for peer',!offerExpired)}</div>}
  {view.phase==='handoff-ready'&&button('take-handoff',`Continue as ${pair.privacy.toUpperCase()}-paying follower`,canHandoff)}
 </section>;
}
export function NativeReverseRequesterPanel({sourceAvailable,view,onAction}:NativeReverseRequesterPanelProps){
 const pair=nativeChainPair(view.offerAmounts.coinFrom,view.offerAmounts.coinTo).pair;
 const current=useCurrentView(sourceAvailable,view,onAction),currentResume=useCurrentView(sourceAvailable,view,onAction,true),active=sourceAvailable&&!view.busy&&!view.foregroundSuspended&&view.phase!=='closed';
 const button=(action:ReverseRequesterAction,label:string,enabled=true,id?:string)=><Button testid={`reverse-requester-${action}`} disabled={!active||!enabled} onClick={()=>{if(current()&&enabled)onAction(action,id);}}>{label}</Button>;
 return <section data-testid="native-reverse-requester-panel"><h2>Take a {pair.privacy.toUpperCase()} offer</h2>
  <p>Receive {atomicToText(view.economicAmounts.wowAtoms,pair.privacy)} {pair.privacy.toUpperCase()} and pay {atomicToText(view.economicAmounts.ltcAtoms,pair.utxo)} {pair.utxo.toUpperCase()}.</p>
  <p>Offer order: {pair.privacy.toUpperCase()} to {pair.utxo.toUpperCase()}. Your protocol role is leader.</p>
  {!sourceAvailable&&<p role="status">This swap direction is not available right now. Use Trocador or THORChain to swap in the meantime.</p>}
  {view.inboxLimited&&<p role="status">Message limit reached. Close this session and start again.</p>}
  {view.listenOutcome==='unknown'&&<p role="status">The relay listening outcome is unknown.</p>}
  {view.foregroundSuspended&&<Button testid="reverse-requester-resume" disabled={!sourceAvailable||view.busy||view.phase==='closed'} onClick={()=>{if(currentResume())onAction('resume');}}>Resume swap</Button>}
  {view.phase==='local'&&button('prepare-connect','Prepare connection')}
  {view.phase==='connect-prepared'&&button('publish-connect','Send connection')}
  {view.phase==='awaiting-ack'&&<><p role="status">{view.acks.length?'The maker replied. Accept the reply to continue.':view.listening?'Listening for the maker’s reply.':'Select Listen for maker, then accept the reply when it appears.'}</p>{button('publish-connect','Resend cached connection')}{view.acks.map(row=><div key={row.digest32}>{button('accept-ack','Accept maker reply',!view.inboxLimited,row.digest32)}</div>)}</>}
  {view.phase==='ack-accepted'&&button('prepare-intent','Prepare swap request')}
  {view.phase==='intent-prepared'&&button('publish-intent','Send swap request')}
  {view.phase==='awaiting-accept'&&<><p role="status">{view.accepts.length?'Review the maker response below.':view.listening?'Listening for the maker’s response.':'Select Listen for maker and wait for the maker to accept your request.'}</p>{button('publish-intent','Resend cached request')}{view.accepts.map(row=><article key={row.parentId28}><p>{row.state==='conflict'?'Conflicting maker responses':row.state==='incomplete'?'Waiting for the complete maker response':'Maker response ready for verification'}.</p>
   {button('accept-reverse','Verify response and continue',row.state==='complete-unverified'&&!view.inboxLimited,row.parentId28)}</article>)}</>}
  {['awaiting-ack','awaiting-accept'].includes(view.phase)&&<div>{button('listen','Listen for maker',!view.listening&&!view.inboxLimited)}{button('stop-listening','Stop listening',view.listening)}</div>}
  {view.phase==='handoff-ready'&&button('take-handoff','Continue as LTC-paying leader')}
 </section>;
}
