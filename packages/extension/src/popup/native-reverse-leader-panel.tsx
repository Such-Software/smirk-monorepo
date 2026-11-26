import {nativeChainPair} from '@smirk/core';
import {Button} from '@smirk/ui';
import {useEffect,useRef} from 'preact/hooks';
import {atomicToText} from './format';
import type {NativeReverseLeaderView} from './native-reverse-leader-coordinator';

export type ReverseLeaderAction='open-catalog'|'enroll-catalog'|'materialize'|'publish-accept'|'listen'|'stop-listening'|'prepare-recovery'|'open-store'|'enroll-store'|'prepare-settlement'|'take-settlement'|'resume';
export function NativeReverseLeaderPanel({sourceAvailable,view,onAction,canPrepareSettlement=false}:{readonly sourceAvailable:boolean;readonly view:NativeReverseLeaderView;readonly canPrepareSettlement?:boolean;readonly onAction:(action:ReverseLeaderAction,id?:string)=>void}){
 const pair=nativeChainPair(view.offerAmounts.coinFrom,view.offerAmounts.coinTo).pair;
 const alive=useRef(true),latest=useRef({sourceAvailable,view,onAction});latest.current={sourceAvailable,view,onAction};useEffect(()=>()=>{alive.current=false;},[]);
 const current=(suspended=false)=>alive.current&&latest.current.sourceAvailable&&latest.current.view===view&&latest.current.onAction===onAction&&!view.busy&&(suspended||!view.foregroundSuspended)&&view.phase!=='closed';
 const button=(action:ReverseLeaderAction,label:string,enabled=true,id?:string)=><Button testid={`reverse-leader-${action}`} disabled={!sourceAvailable||view.busy||view.foregroundSuspended||!enabled||view.phase==='closed'} onClick={()=>{if(current()&&enabled)onAction(action,id);}}>{label}</Button>;
 return <section data-testid="native-reverse-leader-panel"><h2>Continue the {pair.privacy.toUpperCase()} for {pair.utxo.toUpperCase()} swap</h2>
  <p>Pay {atomicToText(view.economicAmounts.ltcAtoms,pair.utxo)} {pair.utxo.toUpperCase()} and receive {atomicToText(view.economicAmounts.wowAtoms,pair.privacy)} {pair.privacy.toUpperCase()}.</p>
  {!sourceAvailable&&<p role="status">This swap direction is not available right now. Use Trocador or THORChain to swap in the meantime.</p>}
  {view.inboxLimited&&<p role="status">Message limit reached. Close this session and review its recovery options.</p>}
  {view.foregroundSuspended&&<Button testid="reverse-leader-resume" disabled={!sourceAvailable||view.busy||view.phase==='closed'} onClick={()=>{if(current(true))onAction('resume');}}>Resume swap</Button>}
  {['leader-prepared','accept-prepared','awaiting-msg3'].includes(view.phase)&&!view.recoveryCatalogEnrolled&&<div>
   {button('open-catalog','Open existing recovery catalog')}{button('enroll-catalog','Create recovery catalog')}
  </div>}
  {view.phase==='leader-prepared'&&button('materialize','Prepare leader response')}
  {view.phase==='accept-prepared'&&button('publish-accept','Send leader response')}
  {view.phase==='awaiting-msg3'&&<>{button('publish-accept','Resend cached response')}
   {view.replies.map(row=><div key={row.digest32}><p>Peer recovery reply ready for review.</p>{button('prepare-recovery','Prepare recovery',view.recoveryCatalogEnrolled&&!view.inboxLimited,row.digest32)}</div>)}
   {button('listen','Listen for peer',!view.listening&&!view.inboxLimited)}{button('stop-listening','Stop listening',view.listening)}
  </>}
  {view.phase==='recovery-prepared'&&!view.settlementStoreEnrolled&&<div>{button('open-store','Open settlement store')}{button('enroll-store','Create settlement store')}</div>}
  {view.phase==='recovery-prepared'&&button('prepare-settlement','Prepare settlement',view.recoveryCatalogEnrolled&&view.settlementStoreEnrolled&&canPrepareSettlement)}
  {view.phase==='handoff-ready'&&button('take-settlement','Continue to settlement')}
 </section>;
}
