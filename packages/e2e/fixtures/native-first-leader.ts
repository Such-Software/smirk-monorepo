/// <reference path="../../extension/src/popup/protocol-owner-wasm.d.ts" />
/// <reference path="../../extension/src/popup/native-swap-product-config.d.ts" />
/** Fixed real-case controls in the actual popup realm. No wallet or maker can be supplied. */
import { currentFirstNativeLeaderAdmission, FirstNativeLeaderRefusal } from '../../core/dist/internal/native-first-leader-admission.js';
import { storage, walletKeystore } from '../../extension/src/popup/singletons';
import { NativeSettlementBackupRefusal } from '../../core/dist/swaps/basicswap/settlement-backup.js';
import { ChromeLocalStorage, api } from '@smirk/core';
import { createFirstNativeLeaderMaker, exportFirstNativeLeaderPublicCase, ProtocolOwnerRefusal,
  type FirstNativeLeaderPublicCase, type OwnedSettlementHandle } from '../../extension/src/popup/protocol-owner';
import { NativeMakerCoordinatorRefusal, type NativeMakerCoordinator } from '../../extension/src/popup/native-maker-coordinator';

type ReadyPhase = 'listening-connect'|'ack-prepared'|'awaiting-bid'|'bid-verified'|'leader-prepared'|'catalog-ready'|'accept-prepared'|'awaiting-msg3'|'recovery-prepared'|'store-ready'|'settlement-ready'|'watch-ready'|'file-save-ready'|'file-saving'|'file-reopen-ready'|'file-reopening'|'file-resume-ready'|'file-verifying'|'file-verified';
type ReadyAction = 'listen'|'answer'|'ack'|'verify'|'leader'|'catalog'|'accept'|'publish-accept'|'recovery'|'store'|'settlement'|'watch'|'file-prepare'|'file-save'|'file-reopen'|'file-resume'|'resume-original';
export type FirstLeaderEconomicAction='fund'|'retry-funding'|'publish-msg4'|'retry-msg4'|'observe-wow'|'release-msg5'|'retry-msg5'|'prepare-wow-sweep'|'wow-sweep'|'retry-wow-sweep'|'refund'|'retry-refund'|'refund-spend'|'retry-refund-spend';
type Phase = 'economic-ready'|'economic-action-ready'|'economic-running'|'not-started' | 'ready-to-create' | 'creating' | 'ready-to-prepare' | 'preparing' | 'ready-to-publish' | 'publishing' | 'published' | 'failed' | 'closed' | ReadyPhase;
type Action = 'create' | 'prepare' | 'publish' | ReadyAction;
let settlement: OwnedSettlementHandle|undefined, selectedBid:string|undefined, removeMakerListener:(()=>void)|undefined;
let filePending=false,reopenPending=false,blurSeen=false,pause:Promise<void>|undefined,archiveClaimed=false;
let fileStatus:HTMLOutputElement|undefined;
let economic:Readonly<{action:FirstLeaderEconomicAction;transaction?:string}>|undefined,fundingAttempted=false,economicStarted=false;
let fundingResult:Readonly<{state:'submitted'|'unknown';transaction32:string}>|undefined;
const readyActions:Partial<Record<Phase,ReadyAction>>={published:'listen','ack-prepared':'ack','bid-verified':'leader','leader-prepared':'catalog','catalog-ready':'accept','accept-prepared':'publish-accept','recovery-prepared':'store','store-ready':'settlement','settlement-ready':'watch','watch-ready':'file-prepare','file-save-ready':'file-save','file-reopen-ready':'file-reopen','file-resume-ready':'file-resume'};
const controller = new AbortController(), pending = new Set<Promise<unknown>>();
let phase: Phase = 'not-started', maker: NativeMakerCoordinator | undefined, panel: HTMLElement | undefined;
let captured: ReturnType<typeof currentFirstNativeLeaderAdmission> | undefined, closing: Promise<void> | undefined;
let firstCaught = false, firstError: unknown, firstCause = 'none', attempted = false;
const failures = new WeakMap<object, string>();
function fail(cause: 'closed' | 'surface' | 'wallet' | 'backend' | 'gesture' | 'phase' | 'busy' | 'retirement' | 'candidate' | 'file' | 'archive'): never {
  const error = new Error('First maker entry refused.'); failures.set(error, cause); throw error;
}
const causeLabels = new Set(['closed','schema','source','surface','wallet','lifetime','storage','installation','association','funding','budget',
  'arguments','backend','clock','foreground','canceled','password','entropy','capability','artifact','peer','busy','retirement',
  'owner','phase','candidate','bounds','operation','gesture','archive','file','address_book','association','authentication','capacity','capture','catalog_association','catalog_index','changed_between_passes','ciphertext','digest','effects','encoding','encrypted_keystore','envelope','header','integer','key_order','keystore_missing','keystore_presence','keystore_undefined','latch','ledger','metadata','released_child','settlement_association','settlement_index','u64','wallet_changed','wallet_identity']);
function project(error: unknown): string {
  try {
    if (!error || typeof error !== 'object') return 'unknown';
    const branded = failures.get(error); if (branded) return branded;
    if (![FirstNativeLeaderRefusal.prototype, ProtocolOwnerRefusal.prototype, NativeMakerCoordinatorRefusal.prototype,NativeSettlementBackupRefusal.prototype].includes(Object.getPrototypeOf(error))) return 'unknown';
    const cause = Object.getOwnPropertyDescriptor(error, 'cause');
    return cause && 'value' in cause && typeof cause.value === 'string' && causeLabels.has(cause.value) ? cause.value : 'unknown';
  } catch { return 'unknown'; }
}
function remember(error: unknown): void {
  if (!firstCaught) { firstCaught = true; firstError = error; firstCause = project(error); }
  phase = 'failed';
}
function current(): ReturnType<typeof currentFirstNativeLeaderAdmission> {
  if (closing || controller.signal.aborted || firstCaught) return fail('closed');
  const selected = currentFirstNativeLeaderAdmission();
  if (captured && selected !== captured) return fail('closed');
  if (Object.getPrototypeOf(storage) !== ChromeLocalStorage.prototype || location.protocol !== 'chrome-extension:'
    || chrome.runtime.id !== selected.extensionId || location.hostname !== selected.extensionId
    || location.pathname !== '/popup.html' || chrome.runtime.getManifest().manifest_version !== 3) return fail('surface');
  const wallet = walletKeystore.getUnlocked(); walletKeystore.assertUnlockedWallet(wallet);
  if (wallet.fingerprint !== selected.walletFingerprint) return fail('wallet');
  if (api.getBaseUrl() !== selected.backend.url || api.getWalletApiStyle() !== selected.backend.dialect) return fail('backend');
  captured = selected; return selected;
}
function track<T>(task: Promise<T>): Promise<T> {
  pending.add(task); void task.then(() => pending.delete(task), () => pending.delete(task)); return task;
}
export function nativeFirstLeaderView(): Readonly<{schema:1;phase:Phase;busy:boolean;cause:string}> {
  return Object.freeze({schema:1,phase,busy:pending.size > 0,cause:firstCause});
}
function renderControls(): void {
  if (!panel) return;
  panel.replaceChildren();
  let action: Action | undefined = phase === 'ready-to-create' ? 'create' : phase === 'ready-to-prepare' ? 'prepare' : phase === 'ready-to-publish' ? 'publish' : readyActions[phase];
  if(phase==='listening-connect'&&maker?.view().connects.length===1)action='answer';
  if(phase==='awaiting-bid'&&maker?.view().bids.length===1&&maker.view().bids[0]?.state==='complete-unverified')action='verify';
  if(phase==='awaiting-msg3'&&maker?.view().recoveryReplies.length===1)action='recovery';
  if(phase==='file-verified'&&maker?.view().foregroundSuspended)action='resume-original';
  publishFileStatus();
  if(phase==='economic-action-ready'&&economic&&!closing){
    const button=document.createElement('button');button.type='button';button.dataset.testid='first-native-leader-economic';button.textContent=economic.action.replace(/-/g,' ');
    button.addEventListener('click',event=>{try{if(!event.isTrusted||!button.isConnected||document.visibilityState!=='visible'||!document.hasFocus())return fail('gesture');void performEconomic().catch(error=>{remember(error);renderControls();});}catch(error){remember(error);renderControls();}});panel.append(button);return;
  }
  if (!action || closing) return;
  const button = document.createElement('button'); button.type = 'button'; button.dataset.testid = action==='file-save'?'ready-backup-file-save':action==='file-reopen'?'ready-backup-file-reopen':action==='file-resume'?'ready-backup-file-resume':'first-native-leader-' + action;
  button.textContent = action === 'create' ? 'Initialize first maker' : action === 'prepare' ? 'Prepare offer' : action==='publish'?'Publish offer':action.replace(/-/g,' ');
  button.addEventListener('click', event => {
    try {
      if (!event.isTrusted || !button.isConnected || document.visibilityState !== 'visible' || !document.hasFocus()) return fail('gesture');
      void perform(action).catch(error => { remember(error); renderControls(); });
    } catch (error) { remember(error); renderControls(); }
  }); panel.append(button);
}
async function perform(action: Action): Promise<void> {
  if (pending.size) return fail('busy'); current();
  if(!['create','prepare','publish'].includes(action))return performReady(action as ReadyAction);
  const expected = action === 'create' ? 'ready-to-create' : action === 'prepare' ? 'ready-to-prepare' : 'ready-to-publish';
  if (phase !== expected || action === 'create' && attempted) return fail('phase');
  if (action === 'create') attempted = true;
  phase = action === 'create' ? 'creating' : action === 'prepare' ? 'preparing' : 'publishing'; renderControls();
  // Publish ownership before invoking any operation or its synchronous callbacks.
  let resolve!: () => void, reject!: (error: unknown) => void;
  const task = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); track(task); void task.catch(() => {});
  void (async () => {
    try {
      if (action === 'create') {
        const acquired = await createFirstNativeLeaderMaker(controller.signal); maker = acquired;
        current(); if (maker.view().phase !== 'local') return fail('phase'); phase = 'ready-to-prepare';
      } else {
        const original = maker; if (!original) return fail('phase');
        if (action === 'prepare') await original.prepareOffer(); else await original.publish('offer');
        current(); if (maker !== original || original.view().busy || original.view().phase !== (action === 'prepare' ? 'offer-prepared' : 'awaiting-connect')) return fail('phase');
        phase = action === 'prepare' ? 'ready-to-publish' : 'published';
      }
      resolve();
    } catch (error) { remember(error); reject(error); }
    finally { renderControls(); }
  })();
  return task;
}
function publishFileStatus():void {
  if(!fileStatus||!settlement)return;
  fileStatus.dataset.phase=settlement.readyBackupFileView().phase;fileStatus.dataset.pending=String(filePending);
  fileStatus.dataset.blur=String(blurSeen);fileStatus.dataset.suspended=String(maker?.view().foregroundSuspended===true);
}
function owned<T>(work:()=>Promise<T>):Promise<T>{
  let yes!:(value:T)=>void,no!:(error:unknown)=>void;const task=new Promise<T>((resolve,reject)=>{yes=resolve;no=reject;});track(task);
  try{void work().then(yes,no);}catch(error){no(error);}return task;
}
const onFileBlur=(event:Event)=>{
  if(closing||!event.isTrusted||!filePending||!reopenPending||!maker)return;
  blurSeen=true;pause??=owned(()=>maker!.suspendForeground());void pause.catch(remember);publishFileStatus();
};
function readyCurrent(original:NativeMakerCoordinator):void {current();if(maker!==original)return fail('phase');}
async function performReady(action:ReadyAction):Promise<void>{
  if(pending.size)return fail('busy');const policy=current(),original=maker;if(!original)return fail('phase');
  const expected:Partial<Record<ReadyAction,Phase>>={listen:'published',answer:'listening-connect',ack:'ack-prepared',verify:'awaiting-bid',leader:'bid-verified',catalog:'leader-prepared',accept:'catalog-ready','publish-accept':'accept-prepared',recovery:'awaiting-msg3',store:'recovery-prepared',settlement:'store-ready',watch:'settlement-ready','file-prepare':'watch-ready','file-save':'file-save-ready','file-reopen':'file-reopen-ready','file-resume':'file-resume-ready','resume-original':'file-verified'};
  if(phase!==expected[action])return fail('phase');
  return owned(async()=>{
    try{
      if(action==='listen'){original.listen();removeMakerListener??=original.subscribe(()=>{if(!closing)renderControls();});phase='listening-connect';}
      else if(action==='answer'){const candidates=original.view().connects;if(candidates.length!==1)return fail('candidate');await original.stopListening();readyCurrent(original);const after=original.view().connects;if(after.length!==1||after[0]!.digest32!==candidates[0]!.digest32||after[0]!.validUntil!==candidates[0]!.validUntil)return fail('candidate');await original.answerConnect(after[0]!.digest32);phase='ack-prepared';}
      else if(action==='ack'){await original.publish('ack');readyCurrent(original);original.listen();phase='awaiting-bid';}
      else if(action==='verify'){const bids=original.view().bids;if(bids.length!==1||bids[0]!.state!=='complete-unverified')return fail('candidate');selectedBid=bids[0]!.parentId28;await original.stopListening();readyCurrent(original);const after=original.view().bids;if(after.length!==1||after[0]!.parentId28!==selectedBid||after[0]!.state!=='complete-unverified'||after[0]!.validUntil!==bids[0]!.validUntil||after[0]!.hasBid!==bids[0]!.hasBid||after[0]!.splitSequences.join(',')!==bids[0]!.splitSequences.join(','))return fail('candidate');original.verifyBid(selectedBid);phase='bid-verified';}
      else if(action==='leader'){if(!selectedBid)return fail('candidate');await original.prepareLeader(selectedBid);phase='leader-prepared';}
      else if(action==='catalog'){await original.enrollRecoveryCatalog();phase='catalog-ready';}
      else if(action==='accept'){await original.materializeLeader();phase='accept-prepared';}
      else if(action==='publish-accept'){await original.publish('accept');readyCurrent(original);original.listen();phase='awaiting-msg3';}
      else if(action==='recovery'){const candidates=original.view().recoveryReplies;if(candidates.length!==1)return fail('candidate');await original.stopListening();readyCurrent(original);const after=original.view().recoveryReplies;if(after.length!==1||after[0]!.digest32!==candidates[0]!.digest32||after[0]!.validUntil!==candidates[0]!.validUntil)return fail('candidate');await original.prepareRecovery(after[0]!.digest32);phase='recovery-prepared';}
      else if(action==='store'){await original.enrollSettlementStore();phase='store-ready';}
      else if(action==='settlement'){settlement=await original.prepareSettlement(policy.fees.wowSweepAtoms);phase='settlement-ready';}
      else if(action==='watch'){if(!settlement)return fail('phase');await settlement.registerWowWatch();phase='watch-ready';}
      else if(action==='file-prepare'){
        if(!settlement)return fail('phase');await settlement.prepareReadyBackupFile();readyCurrent(original);
        fileStatus=document.createElement('output');fileStatus.dataset.testid='ready-backup-file-state';document.body.append(fileStatus);
        window.addEventListener('blur',onFileBlur);phase='file-save-ready';
      }else if(action==='file-save'||action==='file-reopen'){
        if(!settlement)return fail('phase');filePending=true;reopenPending=action==='file-reopen';phase=action==='file-save'?'file-saving':'file-reopening';publishFileStatus();
        // Direct invocation preserves the trusted click's file-picker activation.
        try{await(action==='file-save'?settlement.saveReadyBackupFile():settlement.reopenReadyBackupFile());if(action==='file-reopen'){if(!blurSeen||!pause)return fail('file');await pause;}}
        finally{filePending=false;reopenPending=false;publishFileStatus();}
        phase=action==='file-save'?'file-reopen-ready':'file-resume-ready';
      }else if(action==='file-resume'){
        if(!settlement||!pause||!blurSeen)return fail('file');await pause;readyCurrent(original);if(original.view().foregroundSuspended)original.resumeForeground();
        phase='file-verifying';await settlement.verifyReadyBackupFile();readyCurrent(original);if(settlement.readyBackupFileView().phase!=='verified')return fail('file');phase='file-verified';
      }else if(action==='resume-original'){
        await original.suspendForeground();readyCurrent(original);original.resumeForeground();
      }
      readyCurrent(original);
    }catch(error){remember(error);throw error;}finally{renderControls();}
  });
}
/** Data-only comparison. Exact saved ciphertext is supplied only by the fixed owning runner. */
export async function authenticateFirstLeaderSavedArchive(input:Uint8Array):Promise<Readonly<Record<string,unknown>>>{
  current();if(phase!=='file-verified'||pending.size||!maker||!settlement||archiveClaimed||!(input instanceof Uint8Array)||!(input.buffer instanceof ArrayBuffer)||input.length===0||input.length>32*1024*1024)return fail('archive');
  archiveClaimed=true;const original=maker,handle=settlement,archive=new Uint8Array(input);
  return owned(async()=>{
    let codec:Awaited<ReturnType<typeof walletKeystore.captureNativeSettlementBackupCodec>>|undefined;
    try{
      const {backupMetadata,canonicalJson}=await import('@smirk/core/internal/wallet-authority');
      const {sha256}=await import('@noble/hashes/sha256');const {bytesToHex}=await import('@noble/hashes/utils');
      const {settlementCaseId}=await import('../../core/dist/swaps/basicswap/settlement-record.js');
      const before=backupMetadata(JSON.parse(handle.metadata())),wallet=walletKeystore.getUnlocked();walletKeystore.assertUnlockedWallet(wallet);
      if(!before.watchAcknowledged||before.fundingObserved||before.effects.some(row=>row.state!=='prepared'||row.attempts!==0)||handle.readyBackupFileView().phase!=='verified')return fail('archive');
      codec=await walletKeystore.captureNativeSettlementBackupCodec(wallet);readyCurrent(original);const bundle=await codec.open(archive);readyCurrent(original);
      if(bundle.selected.caseId!==settlementCaseId(bundle.components.settlement.namespace32,bundle.selected.descriptorJson)||canonicalJson(bundle.nativeMetadata)!==canonicalJson(before)||canonicalJson(bundle.source)!==canonicalJson(current().source))return fail('archive');
      codec.close();codec=undefined;readyCurrent(original);
      if(handle!==settlement||canonicalJson(backupMetadata(JSON.parse(handle.metadata())))!==canonicalJson(before))return fail('archive');
      const metadataDigest32=bytesToHex(sha256(new TextEncoder().encode(canonicalJson(before))));
      return Object.freeze({schema:1,kind:'first-native-leader-saved-archive',archiveDigest32:bytesToHex(sha256(archive)),metadataDigest32,
        expected:Object.freeze({caseId:bundle.selected.caseId,descriptorDigest32:bundle.selected.descriptorDigest32,source:Object.freeze({...bundle.source}),metadataDigest32,backendUrl:api.getBaseUrl(),apiStyle:api.getWalletApiStyle()})});
    }catch(error){remember(error);throw error;}finally{try{codec?.close();}finally{archive.fill(0);}}
  });
}
export function firstNativeLeaderReadyView():Readonly<Record<string,unknown>>{
  current();if(!maker||!settlement||phase!=='file-verified'||pending.size)return fail('phase');
  return Object.freeze({schema:1,kind:'first-native-leader-ready',fileVerified:settlement.readyBackupFileView().phase==='verified',watchAcknowledged:JSON.parse(settlement.metadata()).watchAcknowledged===true,
    originalForegroundSuspended:maker.view().foregroundSuspended,initialFundingAttempted:false,financialAuthority:false});
}


/** Selection is data only. Existing settlement grants, prompts and native checks authorize each action. */
export function prepareFirstLeaderEconomicAction(action:FirstLeaderEconomicAction,transaction?:string):void {
  current();if(pending.size||!maker||!settlement||economic||!['file-verified','economic-ready'].includes(phase))return fail('phase');
  const allowed:readonly string[]=['fund','retry-funding','publish-msg4','retry-msg4','observe-wow','release-msg5','retry-msg5','prepare-wow-sweep','wow-sweep','retry-wow-sweep','refund','retry-refund','refund-spend','retry-refund-spend'];
  if(!allowed.includes(action)||(action==='observe-wow'?typeof transaction!=='string'||!(/^[0-9a-f]{64}$/).test(transaction)||!/[1-9a-f]/.test(transaction):transaction!==undefined))return fail('candidate');
  if(action==='fund'?(fundingAttempted||economicStarted||settlement.readyBackupFileView().phase!=='verified'):!fundingAttempted)return fail('phase');
  economic=Object.freeze({action,...(transaction?{transaction}:{})});phase='economic-action-ready';renderControls();
}
async function performEconomic():Promise<void>{
  current();if(pending.size||phase!=='economic-action-ready'||!economic||!maker||!settlement)return fail('phase');
  const selected=economic,original=maker,handle=settlement;economic=undefined;phase='economic-running';
  if(selected.action==='fund'){if(fundingAttempted)return fail('phase');fundingAttempted=true;}economicStarted=true;
  return owned(async()=>{try{
    readyCurrent(original);if(settlement!==handle)return fail('phase');
    const action=selected.action;
    if(action==='fund'||action==='retry-funding'){
      const result=await(action==='fund'?handle.fundLock():handle.retryFundingIntent());readyCurrent(original);
      const transaction32=JSON.parse(handle.metadata()).unsignedLockTxid;
      if(typeof result.ok!=='boolean'||typeof result.txid!=='string'||!(/^[0-9a-f]{64}$/).test(transaction32)||(result.txid!==''&&result.txid!==transaction32)||(result.ok&&result.txid!==transaction32))return fail('candidate');
      // A successful POST is submission only. Confirmation is independently admitted by native evidence.
      fundingResult=Object.freeze({state:result.ok?'submitted':'unknown',transaction32});
    }else if(action==='publish-msg4'||action==='retry-msg4')await handle.publishMsg4(action==='retry-msg4');
    else if(action==='observe-wow')await handle.observeWowDeposit(selected.transaction!);
    else if(action==='release-msg5'||action==='retry-msg5')await handle.releaseMsg5(action==='retry-msg5');
    else if(action==='prepare-wow-sweep')await handle.prepareWowSweep();
    else{const kind=action.replace(/^retry-/,'') as 'wow-sweep'|'refund'|'refund-spend';await handle.publishRecovery(kind,action.startsWith('retry-'));}
    readyCurrent(original);if(settlement!==handle)return fail('phase');phase='economic-ready';
  }catch(error){remember(error);throw error;}finally{renderControls();}});
}
/** Public durable state only, with no inferred completion or confirmation. */
export function firstNativeLeaderEconomicView():Readonly<Record<string,unknown>>{
  current();if(!settlement||!economicStarted)return fail('phase');
  const metadata=JSON.parse(settlement.metadata()) as Record<string,unknown>;
  if(metadata.schema!==1||metadata.tag!=='leader-settlement'||typeof metadata.fundingObserved!=='boolean'||!Array.isArray(metadata.effects))return fail('candidate');
  for(const key of ['session32','unsignedLockTxid'])if(typeof metadata[key]!=='string'||!(/^[0-9a-f]{64}$/).test(metadata[key] as string))return fail('candidate');
  const effects=metadata.effects.map((raw:unknown)=>{if(!raw||typeof raw!=='object')return fail('candidate');const row=raw as Record<string,unknown>;
    if(!['msg4','msg5','refund','refund-spend','wow-sweep'].includes(String(row.kind))||!['prepared','intent','submitted','unknown','confirmed'].includes(String(row.state))||!Number.isSafeInteger(row.attempts)||Number(row.attempts)<0)return fail('candidate');
    return Object.freeze({kind:row.kind,state:row.state,attempts:row.attempts});});
  return Object.freeze({schema:1,kind:'first-native-leader-economic',session32:metadata.session32,lockTransaction32:metadata.unsignedLockTxid,
    fundingAttempted,funding:fundingResult??null,nativeFundingObserved:metadata.fundingObserved,effects:Object.freeze(effects)});
}

/** Called only by the fixed packaged runner after normal popup unlock. */
export function prepareNativeFirstLeaderEntry(): void {
  if (phase !== 'not-started' || panel || closing) return fail('phase');
  try {
    current(); panel = document.createElement('section'); panel.dataset.testid = 'first-native-leader-entry'; document.body.append(panel);
    phase = 'ready-to-create'; renderControls();
  } catch (error) { remember(error); throw error; }
}
/** Public data only. The controller independently rechecks its original private association. */
export async function exportNativeFirstLeaderCase(): Promise<FirstNativeLeaderPublicCase> {
  try {
    current(); if (!['published','listening-connect'].includes(phase) || pending.size || !maker) return fail('phase');
    const original = maker, task = exportFirstNativeLeaderPublicCase(original); track(task);
    const value = await task; current();
    if (maker !== original || !['published','listening-connect'].includes(phase) || value.financialAuthority !== false || value.stockReceiptVerified !== false) return fail('phase');
    return value;
  } catch (error) { remember(error); throw error; }
}
/** Abort first, join submitted operations, then close the exact original maker and lock custody. */
export function closeNativeFirstLeaderEntry(): Promise<void> {
  if (closing) return closing;
  let resolve!: () => void, reject!: (error: unknown) => void;
  closing = new Promise<void>((yes, no) => { resolve = yes; reject = no; }); economic=undefined;phase = 'closed';
  const cleanup: unknown[] = [];
  try { controller.abort(); } catch (error) { cleanup.push(error); }
  try { removeMakerListener?.();window.removeEventListener('blur',onFileBlur);fileStatus?.remove();fileStatus=undefined; } catch(error){cleanup.push(error);}
  try { panel?.remove(); panel = undefined; } catch (error) { cleanup.push(error); }
  void (async () => {
    while (pending.size) await Promise.allSettled([...pending]);
    if (maker) { try { await maker.close(); } catch (error) { cleanup.push(error); } }
    try { await walletKeystore.lock(); } catch (error) { cleanup.push(error); }
    phase = cleanup.length ? 'failed' : 'closed';
    if (firstCaught || cleanup.length) reject(new AggregateError([...(firstCaught ? [firstError] : []), ...cleanup], 'First maker entry or retirement refused.'));
    else resolve();
  })().catch(error => { phase = 'failed'; reject(error); });
  return closing;
}
