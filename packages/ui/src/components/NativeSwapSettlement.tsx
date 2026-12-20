import type {NativeSwapDeadlineObservation} from '@smirk/core';
import {formatDeadline} from './swap-time';
import {NativeSwapDeadlines} from './NativeSwapDeadlines';
import {useLayoutEffect,useRef,useState} from 'preact/hooks';
import {Button} from './Button';
import type {NativeSwapNotice} from './NativeSwapMaker';

export type NativeSwapEffectKind='msg4'|'msg5'|'refund'|'refund-spend'|'wow-sweep';
export type NativeSwapEffectState='prepared'|'intent'|'submitted'|'unknown'|'confirmed';
export interface NativeSwapSettlementMetadata {
 readonly schema:1;readonly tag:'leader-settlement';readonly session32:string;readonly graphDigest32:string;readonly preparationDigest32:string;
 readonly capsuleDigest32:string;readonly checkpointDigest32:string;readonly unsignedLockTxid:string;readonly checkpointRevision:string;
 readonly fundingReady:false;readonly fundingObserved:boolean;readonly watchAcknowledged:boolean;
 readonly messageExpiresAt:Readonly<{msg4:string;msg5:string}>;readonly fundingValidUntil:string;readonly wowWatchAddress:string;readonly wowRestoreOrigin:string;
 readonly deadlines?:NativeSwapDeadlineObservation|null;
 readonly effects:readonly Readonly<{kind:NativeSwapEffectKind;digest32:string;attempts:number;state:NativeSwapEffectState}>[];
}
export type NativeSwapSettlementReason=NativeSwapNotice|'not-admitted'|'historical-only'|'source-unknown'|'backup-required'|'monitor-required'|'not-prepared';
export type NativeSwapSettlementResult=Readonly<{state:'ready';value:NativeSwapSettlementMetadata}>|Readonly<{state:'pending'}>|Readonly<{state:'unavailable';reason:NativeSwapSettlementReason}>;
export type NativeSwapSettlementRequest=
 |Readonly<{action:'discover-wow'|'register-wow-watch'|'fund-lock'|'retry-funding-intent'|'prepare-wow-sweep'}>
 |Readonly<{action:'observe-wow';transaction32:string}>
 |Readonly<{action:'publish-msg4'|'release-msg5';retry:boolean}>
 |Readonly<{action:'publish-recovery';kind:'refund'|'refund-spend'|'wow-sweep';retry:boolean}>;
export type NativeSwapSettlementActionName=Exclude<NativeSwapSettlementRequest['action'],'publish-recovery'>|`publish-recovery:${'refund'|'refund-spend'|'wow-sweep'}`;
export interface NativeSwapBackupFileView {
 readonly phase:'unavailable'|'not-prepared'|'ready-to-save'|'needs-reopen'|'pending-verification'|'verifying'|'preserved'|'verified'|'failed'|'closed';
 readonly platform:'browser'|'desktop'|null;
}
type Callback=()=>void|Promise<void>;
export interface NativeSwapSettlementProps {
 readonly utxoSymbol?:'BTC'|'LTC';readonly privacySymbol?:'XMR'|'WOW';
 readonly scopeKey:string;readonly revision:number;readonly metadata:NativeSwapSettlementResult;readonly backendLabel:string;
 readonly busy:boolean;readonly foregroundSuspended:boolean;readonly enabledActions?:readonly NativeSwapSettlementActionName[];
 readonly refusalReasons?:Readonly<Partial<Record<NativeSwapSettlementActionName,NativeSwapSettlementReason>>>;
 readonly wowDepositCandidates?:readonly string[];
 readonly wowTransaction32?:string;readonly onWowTransactionChange?:(candidate:string)=>void;
 readonly onAction?:(request:NativeSwapSettlementRequest)=>void|Promise<void>;
 readonly backupFile?:NativeSwapBackupFileView;readonly backupPreparationAvailable?:boolean;
 readonly onPrepareBackupFile?:Callback;readonly onSaveBackupFile?:Callback;readonly onReopenBackupFile?:Callback;readonly onVerifyBackupFile?:Callback;
 readonly onDownloadColdRequest?:Callback;readonly onSelectColdResponse?:(file:File)=>void|Promise<void>;
 readonly onRefresh?:Callback;readonly onCloseView?:Callback;readonly onResumeForeground?:Callback;readonly notice?:NativeSwapSettlementReason;
}
const kinds:readonly string[]=['msg4','msg5','refund','refund-spend','wow-sweep'];
const hex=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const integer=(value:unknown):value is string=>typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value)&&BigInt(value)<=0xffff_ffff_ffff_ffffn;
function valid(value:NativeSwapSettlementMetadata):boolean {
 try{return Boolean(value)&&value.schema===1&&value.tag==='leader-settlement'&&value.fundingReady===false
  &&[value.session32,value.graphDigest32,value.preparationDigest32,value.capsuleDigest32,value.checkpointDigest32,value.unsignedLockTxid].every(hex)
  &&[value.checkpointRevision,value.fundingValidUntil,value.wowRestoreOrigin,value.messageExpiresAt.msg4,value.messageExpiresAt.msg5].every(integer)
  &&typeof value.fundingObserved==='boolean'&&typeof value.watchAcknowledged==='boolean'&&typeof value.wowWatchAddress==='string'
  &&value.wowWatchAddress.length>0&&value.wowWatchAddress.length<=256&&/^[A-Za-z0-9]+$/.test(value.wowWatchAddress)
  &&Array.isArray(value.effects)&&value.effects.length<=5&&new Set(value.effects.map(effect=>effect.kind)).size===value.effects.length
  &&value.effects.every(effect=>kinds.includes(effect.kind)&&hex(effect.digest32)&&Number.isSafeInteger(effect.attempts)&&effect.attempts>=0&&effect.attempts<=0xffff_ffff
   &&['prepared','intent','submitted','unknown','confirmed'].includes(effect.state));}catch{return false;}
}
const reasons:Record<NativeSwapSettlementReason,string>={
 canceled:'The action was canceled. Review the current state before continuing.',changed:'The wallet, backend or swap context changed.',expired:'The relevant deadline expired. Retain the recovery data.',locked:'A full wallet unlock is required before financial continuation.',unavailable:'This action is unavailable; its outcome is not known.', 'outcome-unknown':'The outcome is unknown. Retain exact messages, transactions and recovery data.',
 'not-admitted':'This action has not been enabled for the current swap and surface.', 'historical-only':'New initial funding is unavailable in a historical recovery session.', 'source-unknown':'Current chain observations are unavailable or stale.', 'backup-required':'Verified recovery backup is required before funding.', 'monitor-required':'A monitoring arrangement is required before funding.', 'not-prepared':'The exact recovery preparation is not available.',
};
const states:Record<NativeSwapEffectState,string>={prepared:'Prepared locally',intent:'Exact intent recorded',submitted:'Submitted, not confirmed',unknown:'Outcome unknown',confirmed:'Confirmation recorded; swap completion is not established'};
const control=(request:NativeSwapSettlementRequest):NativeSwapSettlementActionName=>request.action==='publish-recovery'?`publish-recovery:${request.kind}`:request.action;
/** Public snapshot and explicit requests only. This component never reads a native handle or polls. */
export function NativeSwapSettlement(props:NativeSwapSettlementProps) {
 const utxoSymbol=props.utxoSymbol??'LTC',privacySymbol=props.privacySymbol??'WOW';
 const effectLabel=(kind:NativeSwapEffectKind)=>kind==='wow-sweep'?`${privacySymbol} sweep`:kind;
 const latest=useRef(props);latest.current=props;const renderIdentity=useRef<object>();const identity={};renderIdentity.current=identity;
 const alive=useRef(true),pending=useRef<{scope:string;token:object}|null>(null),navigation=useRef<{scope:string;token:object}|null>(null);
 const [tick,refresh]=useState(0),[failure,setFailure]=useState<{scope:string;revision:number}|null>(null);void tick;
 useLayoutEffect(()=>{alive.current=true;return()=>{alive.current=false;renderIdentity.current=undefined;};},[]);
 const context=props.scopeKey.length>0&&props.scopeKey.length<=512&&Number.isSafeInteger(props.revision)&&props.revision>=0;
 const malformed=props.metadata.state==='ready'&&!valid(props.metadata.value);
 const metadata=props.metadata.state==='ready'&&!malformed?props.metadata.value:null;
 const busy=props.busy||pending.current?.scope===props.scopeKey||navigation.current?.scope===props.scopeKey;
 const permitted=(request:NativeSwapSettlementRequest,current=props)=>{
  const name=control(request);return current.metadata.state==='ready'&&valid(current.metadata.value)&&!current.busy&&!current.foregroundSuspended
   &&Boolean(current.onAction)&&Boolean(current.enabledActions?.includes(name))&&!current.refusalReasons?.[name]
   &&(request.action!=='observe-wow'||hex(request.transaction32));
 };
 const stillRendered=()=>alive.current&&renderIdentity.current===identity&&latest.current.scopeKey===props.scopeKey&&latest.current.revision===props.revision;
 const run=(callback:Callback|undefined,enabled:boolean,navigate=false,check:()=>boolean=()=>true)=>{
  if(!context||!callback||!enabled||!stillRendered()||(!navigate&&(props.busy||pending.current?.scope===props.scopeKey))||(navigate&&navigation.current?.scope===props.scopeKey))return;
  const token={};if(navigate)navigation.current={scope:props.scopeKey,token};else pending.current={scope:props.scopeKey,token};refresh(n=>n+1);
  void Promise.resolve().then(()=>{
   if(!alive.current||latest.current.scopeKey!==props.scopeKey||latest.current.revision!==props.revision||!check())return;
   return callback();
  }).catch(()=>{if(alive.current&&latest.current.scopeKey===props.scopeKey&&latest.current.revision===props.revision)setFailure({scope:props.scopeKey,revision:props.revision});})
   .finally(()=>{if(navigate){if(navigation.current?.token===token)navigation.current=null;}else if(pending.current?.token===token)pending.current=null;
    if(alive.current&&latest.current.scopeKey===props.scopeKey)refresh(n=>n+1);});
 };
 // Save/reopen must stay in the genuine click stack. Normal protocol actions keep their queued path.
 const filePermitted=(phase:'ready-to-save'|'needs-reopen',current=props)=>current.metadata.state==='ready'&&valid(current.metadata.value)
  &&!current.busy&&current.backupFile?.phase===phase&&Boolean(current.backupFile.platform)
  &&Boolean(phase==='ready-to-save'?current.onSaveBackupFile:current.onReopenBackupFile);
 const fileGesture=(phase:'ready-to-save'|'needs-reopen')=>{
  if(!context||!stillRendered()||props.busy||pending.current?.scope===props.scopeKey||navigation.current?.scope===props.scopeKey||!filePermitted(phase))return;
  const callback=phase==='ready-to-save'?props.onSaveBackupFile:props.onReopenBackupFile;if(!callback)return;
  const token={};pending.current={scope:props.scopeKey,token};
  let operation:void|Promise<void>;
  try{if(!stillRendered()||!filePermitted(phase,latest.current))throw Error('Backup file view changed.');operation=callback();}
  catch(error){operation=Promise.reject(error);}
  refresh(n=>n+1);
  void Promise.resolve(operation).catch(()=>{if(alive.current&&latest.current.scopeKey===props.scopeKey)setFailure({scope:props.scopeKey,revision:latest.current.revision});})
   .finally(()=>{if(pending.current?.token===token)pending.current=null;if(alive.current&&latest.current.scopeKey===props.scopeKey)refresh(n=>n+1);});
 };
 const action=(id:string,label:string,request:NativeSwapSettlementRequest)=>{
  const name=control(request),enabled=context&&permitted(request),reason=props.refusalReasons?.[name];
  // Unavailable actions are hidden from people, never shown as disabled buttons with a generic refusal.
  return <div hidden={!enabled}>{!enabled&&reason&&reason!=='not-admitted'&&<p>{reasons[reason]}</p>}<Button testid={`native-settlement-${id}`} variant="secondary" disabled={!enabled||busy} onClick={()=>run(props.onAction?()=>props.onAction!(Object.freeze({...request})):undefined,enabled,false,()=>permitted(request,latest.current))}>{label}</Button>
   </div>;
 };
 const effect=(kind:NativeSwapEffectKind)=>metadata?.effects.find(value=>value.kind===kind);
 const retry=(kind:NativeSwapEffectKind)=>{const value=effect(kind);return Boolean(value&&(value.state!=='prepared'||value.attempts>0));};
 const candidate=props.wowTransaction32??'',localFailure=failure?.scope===props.scopeKey&&failure.revision===props.revision;
 return <section class="native-swap-card native-swap-panel" data-testid="native-swap-settlement" data-native-session={metadata?.session32} data-native-graph={metadata?.graphDigest32} data-native-checkpoint={metadata?.checkpointDigest32} data-native-lock-txid={metadata?.unsignedLockTxid} style={{display:'flex',flexDirection:'column',gap:12,minWidth:0,maxWidth:'100%',overflowWrap:'anywhere'}}>
  <h2>Swap settlement and recovery</h2><p>Selected backend: {props.backendLabel||'Not selected'}</p>
  <p>This swap relies on the selected backend's chain view. Its observations are not independent consensus verification.</p>
  {props.metadata.state==='pending'&&<p role="status">Settlement preparation is incomplete. This record cannot authorize funding or recovery effects.</p>}
  {props.metadata.state==='unavailable'&&<p role="alert">Settlement status is unknown. {reasons[props.metadata.reason]}</p>}
  {malformed&&<p role="alert">Settlement metadata is invalid. Its status is unknown.</p>}
  {props.notice&&<p role="alert">{reasons[props.notice]}</p>}
  {localFailure&&!props.notice&&<p role="alert">The action did not complete. Its outcome is unknown; review the current state.</p>}
  {props.foregroundSuspended&&<div><p role="status">Swap actions paused. Resume explicitly when ready.</p><Button testid="native-settlement-resume" variant="secondary" disabled={!context||busy||!props.onResumeForeground}
   onClick={()=>run(props.onResumeForeground,props.foregroundSuspended, false,()=>latest.current.foregroundSuspended&&!latest.current.busy)}>Resume swap actions</Button></div>}
  {busy&&<p role="status">An explicit action is in progress.</p>}
  {metadata&&<div>
   <p>Recovery data is available. This alone does not prove funding or completion.</p>
   <p>{metadata.watchAcknowledged?'Joint-address watch registration acknowledged.':'No watch registration acknowledgement in this snapshot.'} A registered watch does not guarantee monitoring while the wallet is closed or suspended.</p>
   <p>{metadata.fundingObserved?'The selected backend reports funding observation. This is not independent confirmation.':'No funding observation is recorded in this snapshot. This does not prove absence.'}</p>
   <dl><dt>Unsigned {utxoSymbol} lock transaction</dt><dd>{metadata.unsignedLockTxid}</dd><dt>Funding deadline</dt><dd>{formatDeadline(Number(metadata.fundingValidUntil))}</dd>
    <dt>Lock confirmation expires</dt><dd>{formatDeadline(Number(metadata.messageExpiresAt.msg4))}</dd><dt>Release expires</dt><dd>{formatDeadline(Number(metadata.messageExpiresAt.msg5))}</dd>
    <dt>Swap {privacySymbol} watch address</dt><dd>{metadata.wowWatchAddress}</dd><dt>{privacySymbol} restore height</dt><dd>{metadata.wowRestoreOrigin}</dd></dl>
   <details><summary>Recovery identifiers</summary><dl><dt>Session</dt><dd>{metadata.session32}</dd><dt>Graph</dt><dd>{metadata.graphDigest32}</dd><dt>Checkpoint</dt><dd>{metadata.checkpointDigest32}</dd><dt>Revision</dt><dd>{metadata.checkpointRevision}</dd></dl></details>
   <NativeSwapDeadlines observation={metadata.deadlines??null} utxoSymbol={utxoSymbol}/>
   <h3>Recorded effects</h3><p>Submitted is not confirmed. An unknown result may already have reached its destination; retry only the exact saved bytes.</p>
   <ul>{metadata.effects.map(value=><li key={value.kind} data-testid={`native-settlement-effect-${value.kind}`} data-native-state={value.state} data-native-attempts={value.attempts} data-native-digest={value.digest32}>{effectLabel(value.kind)}: {states[value.state]}. Attempts: {value.attempts}. <details><summary>Effect details</summary><code>{value.digest32}</code></details></li>)}</ul>
  </div>}
  <section data-testid="native-settlement-backup-file">
   <h3>Recovery file</h3>
   {(props.backupFile?.phase??'unavailable')==='unavailable'&&<p>Recovery file actions are unavailable in this session.</p>}
   {props.backupFile?.phase==='not-prepared'&&<div><p>Prepare an encrypted recovery file, then save it privately.</p>
    <Button testid="native-settlement-backup-prepare" variant="secondary" disabled={!context||busy||props.foregroundSuspended||!metadata?.watchAcknowledged||!props.backupPreparationAvailable||!props.onPrepareBackupFile}
     onClick={()=>run(props.onPrepareBackupFile,Boolean(metadata?.watchAcknowledged&&props.backupPreparationAvailable&&!props.foregroundSuspended),false,
      ()=>latest.current.backupFile?.phase==='not-prepared'&&Boolean(latest.current.backupPreparationAvailable)&&!latest.current.foregroundSuspended&&!latest.current.busy)}>Prepare recovery file</Button>
    {!props.backupPreparationAvailable&&<p>The recovery file cannot be prepared right now. Reopen the wallet window and try again.</p>}
    {!metadata?.watchAcknowledged&&<p>Register the swap watch before preparing this recovery file.</p>}
   </div>}
   {props.backupFile?.phase==='ready-to-save'&&<div><p>Choose where to save the encrypted recovery file.</p>
    <Button testid="native-settlement-backup-save" variant="secondary" disabled={!context||busy||!filePermitted('ready-to-save')} onClick={()=>fileGesture('ready-to-save')}>
     {props.backupFile.platform==='browser'?'Download recovery file':'Save recovery file'}</Button></div>}
   {props.backupFile?.phase==='needs-reopen'&&<div><p>A download was requested. Reopen the saved recovery file to check it.</p>
    <Button testid="native-settlement-backup-reopen" variant="secondary" disabled={!context||busy||!filePermitted('needs-reopen')} onClick={()=>fileGesture('needs-reopen')}>Reopen saved recovery file</Button></div>}
   {props.backupFile?.phase==='preserved'&&<div><p role="status">Recovery file reopened and checked.</p>
    {props.onDownloadColdRequest&&props.onSelectColdResponse&&<>
     <Button testid="native-settlement-cold-request" variant="secondary" disabled={!context||busy||!metadata||props.foregroundSuspended}
      onClick={()=>run(props.onDownloadColdRequest,Boolean(metadata&&!props.foregroundSuspended),false,
       ()=>latest.current.backupFile?.phase==='preserved'&&!latest.current.busy&&!latest.current.foregroundSuspended)}>Save restore verification request</Button>
     <label>Open the verification receipt from the restored wallet<input type="file" accept=".json,application/json" data-testid="native-settlement-cold-response"
      disabled={!context||busy||!metadata||props.foregroundSuspended} onChange={event=>{
       const file=event.currentTarget.files?.[0];event.currentTarget.value='';
       if(file)run(()=>props.onSelectColdResponse!(file),Boolean(metadata&&!props.foregroundSuspended),false,
        ()=>latest.current.backupFile?.phase==='preserved'&&!latest.current.busy&&!latest.current.foregroundSuspended);
      }}/></label></>}
   </div>}
   {props.backupFile?.phase==='pending-verification'&&<div><p>Verify the saved recovery file for this swap.</p>
    <Button testid="native-settlement-backup-verify" variant="secondary" disabled={!context||busy||!metadata||!props.onVerifyBackupFile}
     onClick={()=>run(props.onVerifyBackupFile,Boolean(metadata),false,()=>latest.current.backupFile?.phase==='pending-verification'&&latest.current.metadata.state==='ready'&&valid(latest.current.metadata.value)&&!latest.current.busy)}>
     {props.foregroundSuspended?'Resume and verify file':'Verify recovery file'}</Button></div>}
   {props.backupFile?.phase==='verifying'&&<p role="status">Verifying the saved recovery file.</p>}
   {props.backupFile?.phase==='verified'&&<p>Saved recovery file verified.{props.enabledActions?.includes('fund-lock')?' Review the current swap before requesting funding.':' Funding remains unavailable.'}</p>}
   {props.backupFile?.phase==='failed'&&<p role="alert">The recovery file action did not complete. Keep any saved file and review this swap.</p>}
   {props.backupFile?.phase==='closed'&&<p>Recovery file actions are closed.</p>}
  </section>
  <h3>Next step</h3>
    {action('watch','Review joint-address watch registration',{action:'register-wow-watch'})}
  {action('fund',`Review initial ${utxoSymbol} funding`,{action:'fund-lock'})}
  <details><summary>Recovery</summary>
  <p>Keep this swap open and unlocked for automatic {utxoSymbol} refund checks. After a restart, reopen this swap before the refund deadline.</p>
  {action('retry-funding','Retry exact saved funding transaction',{action:'retry-funding-intent'})}
    {action('discover-wow',`Look for the ${privacySymbol} deposit`,{action:'discover-wow'})}
  {(props.wowDepositCandidates??[]).filter(hex).slice(0,16).map(id=><Button key={id} testid={`native-settlement-wow-candidate-${id}`} variant="secondary"
   disabled={!context||busy||props.foregroundSuspended||!props.onWowTransactionChange}
   onClick={()=>{if(stillRendered()&&!busy&&!props.foregroundSuspended&&latest.current.wowDepositCandidates?.includes(id))props.onWowTransactionChange?.(id);}}>
   Use deposit …{id.slice(-12)}</Button>)}
  <label>Candidate {privacySymbol} transaction ID<input data-testid="native-settlement-wow-transaction" autoComplete="off" autoCapitalize="none" spellcheck={false} aria-invalid={candidate&&!hex(candidate)?true:undefined} value={candidate} maxLength={64} disabled={!context||busy||props.foregroundSuspended||!props.onWowTransactionChange}
   onInput={event=>{const value=event.currentTarget.value;if(stillRendered()&&!busy&&!props.foregroundSuspended&&value.length<=64)props.onWowTransactionChange?.(value);}}/></label>
  {candidate&&!hex(candidate)&&<p role="alert">Enter exactly 64 lowercase hexadecimal characters.</p>}
  <p>A transaction ID is only a candidate. Native verification must establish the original joint output and its chain conditions.</p>
  {action('observe-wow',`Verify candidate ${privacySymbol} deposit`,{action:'observe-wow',transaction32:candidate})}
  {action('msg4',retry('msg4')?'Retry sending the lock confirmation':'Send lock confirmation',{action:'publish-msg4',retry:retry('msg4')})}
  {action('msg5',retry('msg5')?'Retry release':'Release to the other side',{action:'release-msg5',retry:retry('msg5')})}
  {action('prepare-sweep',`Review fixed ${privacySymbol} sweep preparation`,{action:'prepare-wow-sweep'})}
  {(['refund','refund-spend','wow-sweep'] as const).map(kind=><div key={kind}>{action(kind,`${retry(kind)?'Retry exact':'Review and publish fixed'} ${effectLabel(kind)}`,{action:'publish-recovery',kind,retry:retry(kind)})}</div>)}
  </details>
  <Button testid="native-settlement-refresh" variant="secondary" disabled={!context||busy||props.foregroundSuspended||!props.onRefresh} onClick={()=>run(props.onRefresh,!props.foregroundSuspended,false,()=>!latest.current.foregroundSuspended&&!latest.current.busy)}>Refresh current metadata</Button>
  <p>Closing this view does not cancel the swap, delete recovery records or release inputs.</p>
  <Button testid="native-settlement-close-view" variant="secondary" disabled={!context||!props.onCloseView} onClick={()=>run(props.onCloseView,true,true)}>Close view</Button>
 </section>;
}
