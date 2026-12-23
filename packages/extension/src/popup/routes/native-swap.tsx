import { NativeFundingCheck, type CheckFunding } from '../native-funding-check';
import { formatDuration } from '@smirk/ui';
import { NativeOfferAmounts } from '../native-offer-amounts';
import { Fragment } from 'preact';
import { BASICSWAP_MAX_RELAYS, nativePairCompletionBudgetSeconds, nextAutoRecoveryAction, swapMinimumHint } from '@smirk/core';
import {activePrivateBrowserCandidate} from '../../../../core/dist/internal/native-private-browser-candidate.js';
import { nativeSwapLayoutCss } from '../native-swap-layout';
import { withAutomaticSettlement } from '../automatic-settlement';
import { NATIVE_SWAP_DEFAULTS } from '../native-swap-defaults';
import {NativeSwapReminderPanel} from '../native-swap-reminder-panel';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Button, copyText, LockScreen, NativeSwapMaker, NativeSwapRecovery, NativeSwapReceivedWow, NativeSwapSettlement, useRoute,
 type NativeSwapAvailability, type NativeSwapMakerActions } from '@smirk/ui';
import {NativeFollowerRecoveryPanel} from '../native-follower-recovery-panel';
import { currentLinkedOffer, linkedOfferSummary, registerLinkedOfferBook, type LinkedOffer } from '../linked-basicswap-offer';
import { NativeFollowerPanel, OfferSearchStatus } from '../native-follower-panel';
import {NativeReverseMakerPanel,NativeReverseRequesterPanel} from '../native-reverse-panels';
import {NativeReverseLeaderPanel} from '../native-reverse-leader-panel';
import {NativeOrdinaryPublicDetails} from '../native-ordinary-public-details';
import {NativePrechargeIdentityPanel} from '../native-precharge-identity-panel';
import type { NativeSwapSession, NativeSwapSessionView } from '../native-swap-session';
import { nativeDraftAmountCheck, nativeDraftPair, nativeSwapProposal, nativeSwapRecoveryProposal, type NativeSwapDraft } from '../native-swap-intent';
import { swapErrorText } from '../native-swap-error-copy';
import { sameNativeDraftScope, type NativeSwapDraftScope, type NativeSwapDraftPatch } from '../native-swap-draft-state';
import { atomicToText, parseAmount } from '../format';
import { makerSettlementContext, makerSweepFeeCap } from '../native-maker-settlement-policy';

import { EigenPrivateMakerPanel, EigenRegtestPanel } from '../eigenswap-regtest-panel';
import { EigenMakerInventory, EigenQuotePanel, hasEigenQuotes } from '../eigenswap-quote-panel';
import { EigenRecoveryPanel } from '../eigenswap-recovery-panel';
import type { EigenCheckpointReader } from '../eigenswap-checkpoint';

export interface NativeSwapRouteProps {
 readonly checkFunding?: CheckFunding;
 readonly eigenRecovery?: EigenCheckpointReader | undefined;
 readonly manager: NativeSwapSession | null;
 readonly availability: NativeSwapAvailability;
 readonly draft: NativeSwapDraft;
 readonly recoveryOpeningAvailable: boolean;
 readonly recoveryOpeningReason: 'unavailable' | 'full-unlock' | 'persistent-window' | 'active-session';
 readonly walletExpiryMs?: number;
 readonly backendLabel: string;
 readonly draftScope: NativeSwapDraftScope | null;
 readonly onDraftPatch: (scope: NativeSwapDraftScope | null, patch: NativeSwapDraftPatch) => void;
 readonly onLoadRecoveries: () => Promise<void>;
 readonly onLoadDefaults?: (signal: AbortSignal) => Promise<void>;
 readonly onInitialize: () => Promise<void>;
 readonly onInitializeFirst?: () => Promise<void>;
 readonly reverseMakerAvailable?:boolean;
 readonly reverseRequesterAvailable?:boolean;
 readonly onInitializeReverse?:()=>Promise<void>;
 readonly onScanReverseOffers?:(relays:readonly string[],signal:AbortSignal)=>Promise<void>;
 readonly takerAuthoringAvailable:boolean;
 readonly followerRecoveryAvailable:boolean;
 readonly onOpenFollowerRecovery:(file:File,signal:AbortSignal)=>Promise<void>;
 readonly onScanOffers:(relays:readonly string[],signal:AbortSignal)=>Promise<void>;
 readonly onFullUnlock: (password: string) => Promise<void>;
 /** Unlock again with a session long enough for the whole swap. The password is entered inline; it is never stored. */
 readonly onExtendUnlock?: (password: string) => Promise<void>;
 readonly onCancelUnlock: () => void;
 readonly onOpenPersistent: () => Promise<void>;
}
const inputStyle = {boxSizing:'border-box' as const,display:'block',width:'100%',minWidth:0,minHeight:44,padding:10,marginTop:4,
 border:'1px solid var(--smirk-border-strong, var(--smirk-border))',borderRadius:'var(--smirk-radius, 8px)',background:'var(--smirk-bg-elevated, var(--smirk-bg))',color:'var(--smirk-fg)',font:'inherit'};
const relayStyle = {...inputStyle,resize:'vertical' as const};
type PublicOfferDetails = Readonly<{
 manager: NativeSwapSession; scopeKey: string; case32: string; revision: number; epoch: number;
 expiresAt: number; text: string;
}>;
// The WASM leader rejects with a data record rather than a JavaScript Error.
function savedNativeHistoryFailure(error: object) {
 try {
  if (Object.getPrototypeOf(error) !== Object.prototype) return 'unverified';
  const fields = Object.getOwnPropertyDescriptors(error);
  if (Reflect.ownKeys(fields).length !== 5 || fields.schema?.value !== 1) return 'unverified';
  const kind: unknown = fields.kind?.value, cause: unknown = fields.cause?.value;
  const operation: unknown = fields.operation?.value, notWritten: unknown = fields.notWritten?.value;
  if (typeof operation !== 'bigint' || operation < 0n || operation > 0xffffffffffffffffn) return 'unverified';
  if (cause === 'leader storage refused') {
   if ((kind === 'Conflict' || kind === 'LeaseLost') && operation === 0n && notWritten === null
     || kind === 'OutcomeUnknown' && notWritten === null
     || kind === 'ConfirmedNotWritten' && (notWritten === 'NotSubmitted' || notWritten === 'TerminalAbort')) return 'native-storage';
   return 'unverified';
  }
  if (kind !== 'Refused' || operation !== 0n || notWritten !== null) return 'unverified';
  switch (cause) {
   case 'leader admission differs': return 'native-identity';
   case 'leader preparation expired': return 'native-clock';
   case 'leader busy': return 'native-busy';
   case 'leader entropy unavailable': return 'native-entropy';
   case 'leader preparation refused': return 'native-refused';
   default: return 'unverified';
  }
 } catch {
  return 'unverified';
 }
}
function savedHistoryFailure(error: unknown) {
 if (error !== null && typeof error === 'object' && !(error instanceof Error)) return savedNativeHistoryFailure(error);
 const cause: unknown = error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'cause')?.value : undefined;
 switch (cause) {
  case 'backend': case 'artifact': case 'storage': case 'retirement': case 'canceled':
  case 'changed': case 'unavailable': case 'foreground': case 'clock': case 'busy':
  case 'wallet': case 'capability': case 'selection': case 'settlement_association':
  case 'additional_settlement_case': case 'original_child_digest': case 'changed_between_passes':
   return cause;
  default:
   return 'unverified';
 }
}
/** Route lifetime owns presentation subscriptions only, never the wallet-scoped actor. */
export function NativeSwapRoute(props: NativeSwapRouteProps) {
 const { route, navigate } = useRoute();
 const [snapshot, setSnapshot] = useState<{ manager: NativeSwapSession | null; view: NativeSwapSessionView | null }>(() => {
  try{return{manager:props.manager,view:props.manager?.view()??null};}catch{return{manager:props.manager,view:null};}
 });
 const selectedPair = nativeDraftPair(props.draft);
 const ownerView = snapshot.manager === props.manager ? snapshot.view : null;
 const tradeFixed = Boolean(ownerView?.maker || ownerView?.taker || ownerView?.reverseMaker || ownerView?.reverseRequester || ownerView?.reverseLeader || ownerView?.settlement.state === 'ready');
 const browsing = route.current === 'swap/native/browse';
 const ownerPair = props.manager?.pair;
 const pair = browsing && tradeFixed && ownerPair ? ownerPair : selectedPair;
 const utxoSymbol = pair.utxo.toUpperCase(), privacySymbol = pair.privacy.toUpperCase();
 // An idle manager may still hold the previous pair's public scan until the next discovery.
 const browseOwner = browsing && ownerPair && ownerPair.id !== pair.id ? null : props.manager;
 const view = browseOwner ? ownerView : null;
 const latest = useRef(props); latest.current = props;
 const alive = useRef(true),scanAbort=useRef<AbortController|null>(null);
 const cancelScan=()=>{scanAbort.current?.abort();scanAbort.current=null;};
 useLayoutEffect(()=>{cancelScan();return cancelScan;},[route.current,props.draftScope?.fingerprint,props.draftScope?.backendUrl,props.draftScope?.apiStyle,props.draftScope?.apiEpoch,selectedPair.id]);
 const previousScanManager=useRef(browseOwner);useLayoutEffect(()=>{const previous=previousScanManager.current;previousScanManager.current=browseOwner;if(previous&&previous!==browseOwner)cancelScan();},[browseOwner]);
 useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; latest.current.onCancelUnlock(); }; }, []);
 const [sweepFee,setSweepFee]=useState<string>(pair.privacy==='wow'?NATIVE_SWAP_DEFAULTS.maxWowFee:''),[wowTransaction,setWowTransaction]=useState(''),[takerFee,setTakerFee]=useState<string>(pair.privacy==='wow'?NATIVE_SWAP_DEFAULTS.maxWowFee:'');
 useLayoutEffect(()=>{setSweepFee(pair.privacy==='wow'?NATIVE_SWAP_DEFAULTS.maxWowFee:'');setTakerFee(pair.privacy==='wow'?NATIVE_SWAP_DEFAULTS.maxWowFee:'');},[pair.id]);
 const validWowFee=(text:string)=>{try{const value=parseAmount(pair.privacy,text);return value!==null&&value>0n&&value<=0xffffffffffffffffn;}catch{return false;}};
 const authoringLimit = props.takerAuthoringAvailable ? nativePairCompletionBudgetSeconds(pair) + 3000 : 1800;
 const offerLimit = Math.min(authoringLimit, props.walletExpiryMs === undefined ? authoringLimit :
   Math.floor(props.walletExpiryMs / 1000) - Math.floor(Date.now() / 1000)) - 120;
 const swapWalletReady=!['needs-full-unlock','needs-persistent-window'].includes(props.availability.state)&&Number.isSafeInteger(props.walletExpiryMs)
  &&props.walletExpiryMs!==undefined&&props.walletExpiryMs-Date.now()>nativePairCompletionBudgetSeconds(pair)*1000;
 const [unlocking, setUnlocking] = useState(false), [message, setMessage] = useState<string | null>(null);
 const [publicOffer, setPublicOffer] = useState<PublicOfferDetails | null>(null);
 const [publicPreparing, setPublicPreparing] = useState(false);
 const [publicCopy, setPublicCopy] = useState<'copied' | 'failed' | null>(null);
 const publicEpoch = useRef(0), publicPending = useRef(false), latestRoute = useRef(route.current);
 latestRoute.current = route.current;
 const invalidatePublicOffer = () => { publicEpoch.current++; publicPending.current=false; setPublicPreparing(false); setPublicOffer(null); setPublicCopy(null); };
 useLayoutEffect(() => { invalidatePublicOffer(); return () => { publicEpoch.current++; }; },
  [props.manager, route.current, props.draftScope?.fingerprint, props.draftScope?.backendUrl, props.draftScope?.apiStyle, props.draftScope?.apiEpoch, props.walletExpiryMs, unlocking]);
 const [extendMode,setExtendMode]=useState(false);
 const startUnlock = () => { invalidatePublicOffer(); setExtendMode(false); setUnlocking(true); };
 const startExtend = () => { invalidatePublicOffer(); setExtendMode(true); setUnlocking(true); };

 useEffect(() => {
  const manager = props.manager;
  try { setSnapshot({manager,view:manager?.view()??null});if(manager)return manager.subscribe(view => setSnapshot({ manager, view })); }
  catch { setSnapshot({manager,view:null});setMessage('The wallet or backend changed. Return to Swap and reopen this view.'); }
 }, [props.manager]);
 const privatePin=activePrivateBrowserCandidate();
 const pairQualified=pair.id==='ltc-wow'||pair.id==='btc-xmr';
 const reverseActive=Boolean(view?.reverseMaker||view?.reverseRequester||view?.reverseLeader);
 const current = (captured: NativeSwapSession, revision: number) => {
  const state = captured.view();
  if (!alive.current || latest.current.manager !== captured || state.closed || state.revision !== revision) throw Error('The native swap view changed. Review it before continuing.');
 };
 const invoke = (operation: (manager: NativeSwapSession) => Promise<void> | void) => async () => {
  const manager = props.manager; if (!manager || !view) throw Error('The native swap session is unavailable.');
  current(manager, view.revision); await operation(manager);
  if (latest.current.manager !== manager) throw Error('The wallet changed while the action was pending.');
 };
 const setBackupFolder = (enable: boolean) => {
  if (!view || !props.manager) return;
  const manager = props.manager;
  void invoke(owner => owner.setFollowerBackupFolder(enable, {scopeKey:view.scopeKey,revision:view.revision}))()
    .catch(() => { if (alive.current && latest.current.manager === manager) setMessage('Could not select the recovery folder. Choose it again or save the file manually.'); });
 };
 const report = (work: () => void | Promise<void>) => {
  setMessage(null); const captured = props;
  void Promise.resolve().then(() => { if (alive.current && latest.current === captured) return work(); }).catch(error => {
   // The view re-renders while an action runs, so the captured props are routinely stale by the time it fails.
   // Never drop the failure for that reason: log it and always tell the user.
   try{console.error('[swap-owner] swap action failed',{name:(error as Error)?.name,message:String((error as Error)?.message??error).slice(0,500),stack:String((error as Error)?.stack??'').slice(0,2000)});}catch{/* diagnostics only */}
   if (alive.current) setMessage(swapErrorText(error instanceof Error ? error : undefined));
  });
 };
 const closeView = () => { invalidatePublicOffer(); cancelScan();props.onCancelUnlock(); void navigate('swap'); };
 const sourcePolicy={settlementPreparation:view?.settlementPreparation??'unavailable',settlementActions:view?.settlementActions??[]};
 const settlementRequest=(request:Parameters<NativeSwapSession['requestSettlement']>[0],automatic=false)=>{
  if(!view||view.settlement.state!=='ready')return Promise.reject(Error('The settlement view changed.'));
  const context=makerSettlementContext(view.scopeKey,view.revision,view.settlement.value);
  return invoke(manager=>automatic?withAutomaticSettlement(()=>manager.requestSettlement(request,context)):manager.requestSettlement(request,context))();
 };
 // Auto-refund: a refund only returns the user's own funds and the native owner refuses before maturity, so firing is a scheduling decision.
 // It runs only while this window is open and unlocked; the reminder alarm covers the locked case.
 const [refundTick,setRefundTick]=useState(0),autoRefundFired=useRef('');
 useEffect(()=>{const t=setInterval(()=>setRefundTick(n=>n+1),30000);return()=>clearInterval(t);},[]);
 useEffect(()=>{
  if(!view||view.closed||view.busy||view.settlement.state!=='ready'||props.availability.state!=='ready')return;
  const enabled=sourcePolicy.settlementActions.flatMap(name=>name==='publish-recovery:refund'?['publish-refund']:name==='publish-recovery:refund-spend'?['publish-refund-spend']:[]);
  const refundSubmitted=view.settlement.value.effects.some(effect=>effect.kind==='refund'&&effect.attempts>0&&['submitted','confirmed'].includes(effect.state));
  const next=nextAutoRecoveryAction(enabled,view.settlement.value.deadlines??null,Date.now(),refundSubmitted);
  if(!next)return;
  const key=`${view.revision}:${next}`;if(autoRefundFired.current===key)return;autoRefundFired.current=key;
  report(()=>settlementRequest({action:'publish-recovery',kind:next==='publish-refund'?'refund':'refund-spend',retry:false},true).then(()=>undefined));
 },[view?.revision,view?.busy,refundTick,props.availability.state]);
 // Read-only observations need no tap: look for the counterparty deposit and verify it when exactly one candidate exists.
 // Watch registration, funding, lock confirmation and release keep their explicit confirmations.
 const [observeTick,setObserveTick]=useState(0),autoObserveFired=useRef('');
 useEffect(()=>{const t=setInterval(()=>setObserveTick(n=>n+1),20000);return()=>clearInterval(t);},[]);
 useEffect(()=>{
  if(!view||view.closed||view.busy||view.settlement.state!=='ready'||props.availability.state!=='ready'||view.maker?.foregroundSuspended)return;
  const enabled=sourcePolicy.settlementActions as readonly string[];
  const candidates=(view.wowDepositCandidates??[]).filter(id=>/^[0-9a-f]{64}$/.test(id));
  const next=enabled.includes('observe-wow')&&candidates.length===1?{action:'observe-wow' as const,transaction32:candidates[0]!}:enabled.includes('discover-wow')?{action:'discover-wow' as const}:null;
  if(!next)return;
  const key=`${view.revision}:${next.action}:${observeTick}`;if(autoObserveFired.current===key)return;autoObserveFired.current=key;
  report(()=>settlementRequest(next as Parameters<NativeSwapSession['requestSettlement']>[0],true).then(()=>undefined));
 },[view?.revision,view?.busy,observeTick,props.availability.state]);
 const firstMaker=view?.firstMaker??null;
 const renderedRevision=view?.revision;
 const firstCase=firstMaker?.active&&firstMaker.availability.state==='ready'&&view&&!view.closed&&!view.notice
   &&/^[0-9a-f]{64}$/.test(firstMaker.terms.case32)?firstMaker.terms.case32:undefined;
 const captureBusy=!view||view.closed||view.busy||unlocking||Boolean(view.maker?.busy||view.taker?.busy||view.followerRecovery?.busy||view.reverseMaker?.busy||view.reverseRequester?.busy||view.reverseLeader?.busy
  ||view.maker?.foregroundSuspended||view.taker?.foregroundSuspended||view.followerRecovery?.foregroundSuspended||view.reverseMaker?.foregroundSuspended||view.reverseRequester?.foregroundSuspended||view.reverseLeader?.foregroundSuspended);
 const publicAvailable = (state: NativeSwapSessionView): boolean => {
  const until=Number(state.firstMaker?.terms.proposal.deadline)*1000;
  return Boolean(state.firstMaker?.active && state.firstMaker.availability.state==='ready'
   && /^[0-9a-f]{64}$/.test(state.firstMaker.terms.case32) && !state.closed && !state.busy && !state.notice
   && state.maker?.phase==='awaiting-connect' && state.maker.offerEvent && !state.maker.busy && !state.maker.foregroundSuspended
   && !state.taker?.busy && !state.followerRecovery?.busy && Number.isSafeInteger(until) && Date.now()<until
   && (props.walletExpiryMs===undefined || Date.now()<props.walletExpiryMs));
 };
 const publicBound = (details: PublicOfferDetails, state: NativeSwapSessionView): boolean =>
  alive.current && latest.current.manager===details.manager && latestRoute.current==='swap/native/my-offers'
  && !unlocking && details.epoch===publicEpoch.current && state.scopeKey===details.scopeKey
  && state.revision===details.revision && state.firstMaker?.terms.case32===details.case32
  && Date.now()<details.expiresAt && publicAvailable(state);
 const preparedPublicOffer=publicOffer && view && publicBound(publicOffer,view) ? publicOffer : null;
 useLayoutEffect(() => {
  if(publicOffer && !preparedPublicOffer){setPublicOffer(null);setPublicCopy(null);}
 },[publicOffer,preparedPublicOffer]);
 useEffect(() => {
  if(!preparedPublicOffer)return;
  const timer=setTimeout(()=>{setPublicOffer(null);setPublicCopy(null);},Math.min(2147483647,Math.max(0,preparedPublicOffer.expiresAt-Date.now())));
  return ()=>clearTimeout(timer);
 },[preparedPublicOffer]);
 const showPublicOffer = async () => {
  const manager=props.manager, rendered=view, epoch=publicEpoch.current;
  const here=()=>alive.current && latest.current.manager===manager && latestRoute.current==='swap/native/my-offers' && publicEpoch.current===epoch && !unlocking;
  try {
   if(!manager||!rendered||!here()||publicPending.current)return;
   current(manager,rendered.revision);
   const before=manager.view();
   if(!publicAvailable(before)||before.scopeKey!==rendered.scopeKey||before.firstMaker?.terms.case32!==rendered.firstMaker?.terms.case32)return;
   publicPending.current=true;setPublicPreparing(true);setPublicOffer(null);setPublicCopy(null);setMessage(null);
   const value=await manager.publicStockCase();
   if(!here())return;
   const after=manager.view();
   // The manager rejects intervening changes; bind its current completed revision.
   if(after.scopeKey!==rendered.scopeKey||!publicAvailable(after)
    ||after.firstMaker?.terms.case32!==rendered.firstMaker?.terms.case32||value.case32!==after.firstMaker?.terms.case32
    ||value.financialAuthority!==false||value.stockReceiptVerified!==false)return;
   const expiresAt=Math.min(Number(value.offer.validUntil)*1000,Number(after.firstMaker.terms.proposal.deadline)*1000,props.walletExpiryMs??Infinity);
   if(!Number.isSafeInteger(expiresAt)||Date.now()>=expiresAt)return;
   setPublicOffer({manager,scopeKey:after.scopeKey,case32:value.case32,revision:after.revision,epoch,expiresAt,text:JSON.stringify(value,null,2)});
  } catch {
   if(here())setMessage('Public offer details are unavailable. Review the current offer before trying again.');
  } finally {
   if(here()){publicPending.current=false;setPublicPreparing(false);}
  }
 };
 const copyPublicOffer = async () => {
  const details=preparedPublicOffer;
  if(!details)return;
  try {
   current(details.manager,details.revision);
   if(!publicBound(details,details.manager.view()))return;
   setPublicCopy(null);
   // Keep the clipboard call on the original click stack.
   await copyText(details.text);
   if(publicBound(details,details.manager.view()))setPublicCopy('copied');
  } catch {
   try{if(publicBound(details,details.manager.view()))setPublicCopy('failed');}catch{/* A stale view has no clipboard status. */}
  }
 };

 let maximumSweepFee:string|undefined=firstMaker?.active?firstMaker.terms.wowSweepFeeAtoms:undefined;
 try{const parsed=parseAmount(pair.privacy,sweepFee);if(!firstMaker?.active&&parsed!==null&&view?.proposal)maximumSweepFee=makerSweepFeeCap(parsed.toString(),view.proposal.amount_to);}catch{/* A malformed fee cap never starts a quote. */}

 const availability = !pairQualified ? {state:'unavailable' as const} : firstMaker?.active?firstMaker.availability:props.availability.state === 'ready' && view ? view.availability : props.availability;
 let preview: ReturnType<typeof nativeSwapProposal> | null = null, draftError: string | null = null;
 try { preview = props.takerAuthoringAvailable?nativeSwapRecoveryProposal(props.draft,Date.now(),props.walletExpiryMs):nativeSwapProposal(props.draft, Date.now(), props.walletExpiryMs); }
 catch (error) { draftError = error instanceof Error ? error.message : 'Review the public offer terms.'; }
 const proposal = view?.proposal ?? firstMaker?.terms.proposal ?? preview;
 const terms = proposal ? [
  { label: `Send ${utxoSymbol}`, value: atomicToText(proposal.amount_from, pair.utxo) },
  { label: `Receive ${privacySymbol}`, value: atomicToText(proposal.amount_to, pair.privacy) },
  { label: 'Offer lifetime', value: formatDuration(Number(proposal.time_valid)) },
  { label: `Requested ${utxoSymbol} refund delay`, value: 'About 48 hours (173,056 seconds on chain)' },
  { label: `${utxoSymbol} fee`, value: `${proposal.fee_from} satoshis per 1000 virtual bytes` },
  { label: `${privacySymbol} fee`, value: `${atomicToText(proposal.fee_to, pair.privacy)} ${privacySymbol} per 1000 bytes` },
  { label: 'Local authoring deadline', value: new Date(Number(proposal.deadline) * 1000).toLocaleString() },
 ] : [];
 const actions: NativeSwapMakerActions = {
  ...(pairQualified && preview && !draftError && !view?.busy ? { onInitialize: props.onInitialize } : {}),
  ...(sourcePolicy.settlementPreparation==='available'&&maximumSweepFee&&!view?.busy?{onPrepareSettlement:invoke(manager=>manager.prepareSettlement(maximumSweepFee!))}:{}),
  onRequestFullUnlock: startUnlock, onOpenPersistentSurface: props.onOpenPersistent,
  onResumeForeground: invoke(manager => manager.resumeForeground()), onPrepareOffer: invoke(manager => manager.prepareOffer()),
  onPublishOffer: invoke(manager => manager.publishOffer()), onPublishAck: invoke(manager => manager.publishAck()), onPublishAccept: invoke(manager => manager.publishAccept()),
  onListen: invoke(manager => manager.listen()), onStopListening: invoke(manager => manager.stopListening()),
  onAnswerConnect: digest => invoke(manager => manager.answerConnect(digest))(), onVerifyBid: id => invoke(manager => manager.verifyBid(id))(),
  onSelectVerifiedBid: id => invoke(manager => manager.selectBid(id))(), onOpenExistingCatalog: invoke(manager => manager.openExistingCatalog()),
  onCreateCatalog: invoke(manager => manager.createCatalog()), onMaterializeAccept: invoke(manager => manager.materializeAccept()),
  onPrepareRecovery: digest => invoke(manager => manager.prepareRecovery(digest))(), onOpenExistingStore: invoke(manager => manager.openExistingStore()),
  onCreateStore: invoke(manager => manager.createStore()), onStopLocalOffer: invoke(manager => manager.stopLocalOffer()), onCloseView: closeView,
 };
 const backupActions={backupFile:view?.backupFile??{phase:'unavailable' as const,platform:null},backupPreparationAvailable:sourcePolicy.settlementPreparation==='available',
  onPrepareBackupFile:invoke(manager=>manager.prepareReadyBackupFile()),
  // invoke calls the manager synchronously before its first await; no report/Promise.then on file gestures.
  onSaveBackupFile:invoke(manager=>manager.saveReadyBackupFile()),onReopenBackupFile:invoke(manager=>manager.reopenReadyBackupFile()),
  onVerifyBackupFile:invoke(manager=>manager.resumeForeground()),
  ...(view?.backupFile.phase==='preserved'?{
    onDownloadColdRequest:invoke(manager=>{
      const request=manager.createdRecoveryChallenge();
      const url=URL.createObjectURL(new Blob([JSON.stringify(request)],{type:'application/json'}));
      try{const link=document.createElement('a');link.href=url;link.download='smirk-restore-verification-request.json';link.click();}
      finally{setTimeout(()=>URL.revokeObjectURL(url),0);}
    }),
    onSelectColdResponse:(file:File)=>invoke(manager=>manager.acceptCreatedRecoveryFile(file))(),
  }:{})};
 const section = route.current.split('/')[2] ?? 'my-offers';
 // The draft keeps which coin the user pays; each view maps it to its own protocol direction.
 const defaultBrowsePay = !props.takerAuthoringAvailable && props.reverseRequesterAvailable ? 'utxo' : 'privacy';
 const defaultMakerPay = props.availability.state === 'unavailable' && props.reverseMakerAvailable ? 'privacy' : 'utxo';
 const pays = props.draft.pay ?? (section === 'browse' ? defaultBrowsePay : defaultMakerPay);
 const showEigen = section === 'browse' && !tradeFixed && !unlocking && hasEigenQuotes();
 const eigenPair = pair.id === 'btc-xmr' && pays === 'utxo';
 const [openEigen, setOpenEigen] = useState(false);
 useEffect(() => { if (!showEigen || !eigenPair) setOpenEigen(false); }, [showEigen, eigenPair]);
 const direction=(section==='browse'?pays==='privacy':pays==='utxo')?'ltc-for-wow' as const:'wow-for-ltc' as const;
 const effectiveDirection=view?.reverseMaker||view?.reverseRequester||view?.reverseLeader?'wow-for-ltc':section==='browse'&&view?.taker?'ltc-for-wow':direction;
 const [linkedOffer,setLinkedOffer]=useState<LinkedOffer|null>(null);
 useLayoutEffect(()=>{
   setLinkedOffer(null);
   if(globalThis.chrome?.runtime?.id!=='smirk-desktop'||section!=='browse'||effectiveDirection!=='ltc-for-wow'||!browseOwner||!props.takerAuthoringAvailable)return;
   return registerLinkedOfferBook({snapshot:()=>{
     const p=latest.current;
     if(p.manager!==browseOwner || !p.draftScope || nativeDraftPair(p.draft).id!==browseOwner.pair.id ||
       !sameNativeDraftScope(p.draftScope,props.draftScope))throw Error('The desktop wallet or server changed.');
     const live=browseOwner.view();
     if(JSON.stringify(live.relays)!==JSON.stringify(p.draft.relays))throw Error('The relay selection changed.');
     return live;
   },select:setLinkedOffer});
 },[section,effectiveDirection,browseOwner,props.takerAuthoringAvailable,props.draftScope?.fingerprint,props.draftScope?.apiEpoch,props.draftScope?.apiStyle,props.draftScope?.backendUrl]);
 const linkedView=linkedOffer && view && !view.taker
   ? {...view,offers:view.offers.filter(o=>o.digest32===linkedOffer.digest && view.scopeKey===linkedOffer.scope)}
   : view;
 const payReceive=(key:'ltc-for-wow'|'wow-for-ltc')=>(section==='browse')===(key==='ltc-for-wow')?[privacySymbol,utxoSymbol] as const:[utxoSymbol,privacySymbol] as const;
 const takerTerms=view?.takerTerms,fixedPay=takerTerms?`${atomicToText(takerTerms.payPrivacyAtoms,pair.privacy)} ${privacySymbol}`:payReceive(effectiveDirection)[0],fixedReceive=takerTerms?`${atomicToText(takerTerms.receiveUtxoAtoms,pair.utxo)} ${utxoSymbol}`:payReceive(effectiveDirection)[1];
 const historyScope = useMemo(() => ({ manager: props.manager, key: view?.scopeKey }), [
  props.manager, view?.scopeKey, route.current, unlocking, props.walletExpiryMs,
  props.draftScope?.fingerprint, props.draftScope?.backendUrl, props.draftScope?.apiStyle, props.draftScope?.apiEpoch,
 ]);
 const currentHistoryScope = useRef(historyScope);
 currentHistoryScope.current = historyScope;
 const historyAttempt = useRef(0);
 const [historyFailure, setHistoryFailure] = useState<{scope: typeof historyScope; cause: ReturnType<typeof savedHistoryFailure>} | null>(null);
 const checkSavedHistory = async () => {
  if (section !== 'saved' || !view?.privateRetainedHistory || view.busy || !props.manager) return;
  const attempt = ++historyAttempt.current;
  setHistoryFailure(null);
  setMessage(null);
  try {
   await invoke(manager => manager.checkPrivateRetainedHistory(props.draft.relays))();
  } catch (error) {
   if (alive.current && currentHistoryScope.current === historyScope && historyAttempt.current === attempt) {
    setHistoryFailure({scope: historyScope, cause: savedHistoryFailure(error)});
   }
  }
 };
 useEffect(() => {
  if (!['swap/native/my-offers', 'swap/native/browse'].includes(route.current) || !props.onLoadDefaults) return;
  const controller = new AbortController();
  void props.onLoadDefaults(controller.signal).catch(() => {});
  return () => controller.abort();
 }, [route.current, props.draftScope?.fingerprint, props.draftScope?.backendUrl, props.draftScope?.apiStyle, props.draftScope?.apiEpoch, props.draft.pair]);
 const captureCase=section==='saved'||captureBusy||!view||view.closed||view.notice?undefined:firstCase??(/^[0-9a-f]{64}$/.test(view.captureCase32??'')&&/[1-9a-f]/.test(view.captureCase32??'')?view.captureCase32??undefined:undefined);
 const backupRefusal=section!=='saved'&&privatePin&&!captureBusy&&view?.notice&&view.captureCase32?view.backupPreparationRefusal:undefined;
 const edit = (key: keyof Omit<NativeSwapDraft, 'pair' | 'relays' | 'lockSeconds'>, value: string) => { if (alive.current && latest.current === props && value.length <= 32) props.onDraftPatch(props.draftScope, { field: key, value }); };
 // Both totals must clear the other wallets' per-coin floor, so the form says so before anything is prepared.
 const amountCheck=nativeDraftAmountCheck(props.draft),amountsReady=amountCheck.complete&&amountCheck.issues.length===0;
 const peerMinimumHint = amountCheck.peerMinimumHint && <small data-testid="native-draft-peer-minimum">{amountCheck.peerMinimumHint}</small>;
 const field = (key: keyof Omit<NativeSwapDraft, 'pair' | 'relays' | 'lockSeconds'>, label: string, side?: 'utxo' | 'privacy') => {
  const issue=side?amountCheck.issues.find(row=>row.side===side):undefined;
  return <label style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>{label}
  <input data-testid={`native-draft-${key}`} inputMode="decimal" maxLength={32} value={props.draft[key]} disabled={Boolean(view?.maker) || view?.busy} aria-invalid={issue?'true':undefined}
   onInput={event => edit(key, event.currentTarget.value)} style={inputStyle} />
  {side&&<small data-testid={`native-draft-${key}-minimum`} style={{opacity:0.8}}>{swapMinimumHint(side==='utxo'?pair.utxo:pair.privacy)}</small>}
  {issue&&<span role="alert" data-testid={`native-draft-${key}-refused`} data-side={issue.side} data-reason={issue.reason} style={{color:'var(--smirk-danger, #c53030)'}}>{issue.message}</span>}</label>;
 };
 const ltcAmount=parseAmount(pair.utxo,props.draft.sendLtc),wowAmount=parseAmount(pair.privacy,props.draft.receiveWow);
 const rate=ltcAmount!==null&&ltcAmount>0n&&wowAmount!==null&&wowAmount>0n?(wowAmount*10n**BigInt(pair.utxoDecimals)*1000000n/(ltcAmount*10n**BigInt(pair.privacyDecimals))):null;
 const satsEach=rate===null||wowAmount===null||ltcAmount===null?null:ltcAmount*10n**BigInt(pair.privacyDecimals)*100n/wowAmount;
 const priceText=satsEach===null?'':satsEach===0n?` (1 ${privacySymbol} is less than 0.01 sats)`:` (1 ${privacySymbol} = ${satsEach/100n}${satsEach%100n?`.${(satsEach%100n).toString().padStart(2,'0').replace(/0+$/,'')}`:''} sats)`;
 const rateText=rate===null?'Enter both amounts to see the rate.':rate===0n?`Less than 0.000001 ${privacySymbol} per ${utxoSymbol}`:`${rate/1000000n}.${(rate%1000000n).toString().padStart(6,'0').replace(/0+$/,'')||'0'} ${privacySymbol} per ${utxoSymbol}`;
 return <section class="native-swap-page" data-testid="native-swap-route" data-native-swap-case={captureCase} data-native-private-wallet-admitted={view?.privateContinuationAvailable===true?'true':'false'}
  data-native-swap-revision={Number.isSafeInteger(renderedRevision)&&renderedRevision!==undefined&&renderedRevision>=0?renderedRevision:undefined}
  data-native-private-backup-refusal={backupRefusal} data-native-private-backup-case={backupRefusal?view?.captureCase32:undefined}
  data-native-swap-busy={String(captureBusy)} style={{ minWidth: 0, maxWidth: '100%', overflowWrap: 'anywhere', display: 'flex', flexDirection: 'column', gap: 12 }}>
  <style>{nativeSwapLayoutCss}</style>
  <h1>Peer-to-peer swaps</h1>
  <NativePrechargeIdentityPanel manager={props.manager} view={view} route={route.current} unlocking={unlocking} walletExpiryMs={props.walletExpiryMs} />
  <NativeOrdinaryPublicDetails manager={props.manager} view={view} route={route.current} unlocking={unlocking} walletExpiryMs={props.walletExpiryMs} />
  <nav class="native-trade-nav" aria-label="Peer-to-peer views">
   {([['my-offers', 'My offers'], ['browse', 'Browse'], ['saved', 'Saved swaps']] as const).map(([key, label]) => <button key={key} type="button" aria-current={section===key?'page':undefined} onClick={() => { invalidatePublicOffer();cancelScan();props.onCancelUnlock(); setUnlocking(false); void navigate(`swap/native/${key}`); }}>{label}</button>)}
  </nav>
  {section!=='saved'&&!tradeFixed&&<div class="native-trade-picker" role="group" aria-label="Trade pair">
   {(['pay','receive'] as const).map((side, index) => {
    const utxoSide = (side === 'pay') === (pays === 'utxo');
    const locked = Boolean(view?.maker || view?.taker || reverseActive || view?.busy);
    return <Fragment key={side}>
     {index === 1 && <button class="native-flip" type="button" aria-label="Reverse trade direction" data-testid={`native-direction-pay-${pays === 'utxo' ? 'privacy' : 'utxo'}`} disabled={locked} onClick={() => {
      if (locked) return;
      cancelScan();
      props.onDraftPatch(props.draftScope, {field:'pay', value:pays === 'utxo' ? 'privacy' : 'utxo'});
     }}>⇄</button>}
     <label class="native-trade-leg"><span>{side === 'pay' ? 'You pay' : 'You receive'}</span>
      <div class="native-trade-asset">
      <b aria-hidden="true">{utxoSide ? utxoSymbol : privacySymbol}</b>
      <select aria-label={side === 'pay' ? 'You pay' : 'You receive'} data-testid={utxoSide ? 'native-pair-utxo' : 'native-pair-privacy'} disabled={locked} value={utxoSide ? pair.utxo : pair.privacy} onChange={event => {
       const asset = event.currentTarget.value;
       if (locked || !['btc', 'ltc', 'xmr', 'wow'].includes(asset)) return;
       cancelScan();
       const pickedUtxo = asset === 'btc' || asset === 'ltc';
       props.onDraftPatch(props.draftScope, {
        field: 'pair', value: asset === 'btc' || asset === 'xmr' ? 'btc-xmr' : 'ltc-wow',
        pay: (side === 'pay') === pickedUtxo ? 'utxo' : 'privacy',
       });
      }}>
       <option value="btc">Bitcoin (BTC)</option><option value="ltc">Litecoin (LTC)</option>
       <option value="xmr">Monero (XMR)</option><option value="wow">Wownero (WOW)</option>
      </select>
      </div>
     </label>
    </Fragment>;
   })}
  </div>}
  {section!=='saved'&&!pairQualified&&<p role="status">{utxoSymbol}/{privacySymbol} swaps are not open yet. Pick LTC/WOW or BTC/XMR, or use Trocador or THORChain.</p>}
  {section!=='saved'&&pairQualified&&<p role="note" data-testid="native-pair-beta" class="native-swap-card"><strong>Beta.</strong> Start small and keep your recovery file.</p>}
  {section!=='saved'&&tradeFixed&&<p data-testid="native-trade-summary" class="native-swap-card">You pay <strong>{fixedPay}</strong> · You receive <strong>{fixedReceive}</strong></p>}
  {section!=='saved' && pays==='utxo' && !tradeFixed && !unlocking && pairQualified &&
    props.checkFunding && props.draftScope && props.availability.state==='ready' &&
    <NativeFundingCheck key={JSON.stringify([route.current,pair.id,props.draftScope.fingerprint,props.draftScope.apiEpoch])}
      asset={pair.utxo} authoring={section==='my-offers'} check={props.checkFunding} amount={section==='my-offers' ? ltcAmount : null}/>}
  {section==='my-offers' && pair.id==='btc-xmr' && pays==='privacy' && !tradeFixed && !unlocking && props.eigenRecovery &&
    <Fragment key={props.eigenRecovery.walletId}><EigenMakerInventory read={props.eigenRecovery.availableMoneroFunding} /><EigenPrivateMakerPanel recovery={props.eigenRecovery} /></Fragment>}
  {showEigen && !eigenPair && <Button variant="secondary" testid="eigen-choose-pair"
    disabled={Boolean(view?.busy || reverseActive || !props.draftScope)}
    onClick={() => {
      cancelScan();
      setOpenEigen(true);
      props.onDraftPatch(props.draftScope, {field:'pair', value:'btc-xmr', pay:'utxo'});
    }}>Choose BTC → XMR for EigenSwap over Tor</Button>}
  {section==='browse'&&eigenPair&&!tradeFixed&&!unlocking&&<><EigenQuotePanel initiallyOpen={openEigen} key={props.eigenRecovery?.walletId ?? 'locked'} funding={props.eigenRecovery?.availableBitcoinFunding} reader={props.eigenRecovery} onSaved={()=>{cancelScan();void navigate('swap/native/saved');}} /><EigenRegtestPanel key={props.eigenRecovery?.walletId ?? 'unbound'} recovery={props.eigenRecovery} /></>}
  {message && <p role="alert">{message}</p>}
  {view?.privateDepositObservation&&<textarea data-testid="native-p8-deposit-observation" readOnly value={JSON.stringify(view.privateDepositObservation)} rows={5}/>}
  {unlocking ? <div data-testid="native-full-unlock"><p>{extendMode?`Enter your password to keep the wallet unlocked while this swap runs (about ${Math.ceil((nativePairCompletionBudgetSeconds(pair)+1800)/3600)} hours). It locks again after that.`:'A normal wallet unlock is required here. This replaces scoped custody; it does not start or resume a swap.'}</p>
   <LockScreen onUnlock={async password => { if (!alive.current || latest.current !== props) throw Error('The full unlock view changed.'); await (extendMode&&props.onExtendUnlock?props.onExtendUnlock(password):props.onFullUnlock(password)); if (!alive.current) return; setExtendMode(false); setUnlocking(false); setMessage('Wallet unlocked. Review the current terms or saved record and choose the action again.'); }} />
   <Button variant="secondary" onClick={() => { props.onCancelUnlock(); setUnlocking(false); setExtendMode(false); }}>Cancel</Button>
  </div> : section === 'browse' && effectiveDirection==='wow-for-ltc' ? <div>
   {view?.reverseLeader?<NativeReverseLeaderPanel view={view.reverseLeader} sourceAvailable={Boolean(view.reverseAvailability.requester)} canPrepareSettlement={Boolean(props.reverseRequesterAvailable)&&validWowFee(sweepFee)} onAction={(action,id)=>{if(!view)return;
    const fee=action==='prepare-settlement'?parseAmount(pair.privacy,sweepFee):undefined;if(action==='prepare-settlement'&&(fee===null||fee===undefined||fee<=0n))return;
    report(invoke(manager=>manager.requestReverseLeader(action,{scopeKey:view.scopeKey,revision:view.revision},id,fee?.toString())));}} />
    :view?.reverseRequester?<NativeReverseRequesterPanel view={view.reverseRequester} sourceAvailable={view.reverseAvailability.requester} onAction={(action,id)=>{if(view)report(invoke(manager=>manager.requestReverseRequester(action,{scopeKey:view.scopeKey,revision:view.revision},id)));}} />
    :<div class="native-offer-browser"><h2>{showEigen && eigenPair ? 'Relay offers' : 'Offers'}</h2>
     {view?.offerScan !== 'scanning' && <Button testid="reverse-browse-scan" disabled={!pairQualified||!props.reverseRequesterAvailable||!swapWalletReady||!props.onScanReverseOffers||!props.draft.relays.length||Boolean(view?.busy||view?.maker||view?.taker||view?.reverseMaker)} onClick={()=>{if(!props.reverseRequesterAvailable||!swapWalletReady||!props.onScanReverseOffers||!props.draft.relays.length||view?.busy||view?.maker||view?.taker||view?.reverseMaker)return;cancelScan();const controller=new AbortController();scanAbort.current=controller;report(()=>props.onScanReverseOffers!(props.draft.relays,controller.signal));}}>Find offers</Button>}
     {view?.offerScan==='scanning' && <Button variant="secondary" disabled={view.busy} onClick={()=>report(invoke(manager=>manager.stopOfferScan()))}>Stop search</Button>}
     <OfferSearchStatus state={view?.offerScan} count={view?.reverseOffers.length ?? 0}/>
     <details class="native-swap-card"><summary>Search settings</summary><div class="native-swap-stack">
     <label>Offer relays (one per line)<textarea style={relayStyle} rows={2} data-testid="reverse-browse-relays" value={props.draft.relays.join('\n')} maxLength={BASICSWAP_MAX_RELAYS * 2048 + BASICSWAP_MAX_RELAYS - 1} disabled={view?.busy} onInput={event=>{const lines=event.currentTarget.value.split('\n');if(alive.current&&latest.current===props&&lines.length<=BASICSWAP_MAX_RELAYS&&lines.every(line=>line.length<=2048))props.onDraftPatch(props.draftScope,{field:'relays',value:Object.freeze(lines)});}} /></label>
      {!props.draft.relays.length&&<p role="status">No compatible swap relay is selected. Enter one here before scanning.</p>}
     </div></details>
     {!props.reverseRequesterAvailable && <p role="status">{showEigen && eigenPair
       ? 'Relay offers are unavailable. Open EigenSwap above to check a maker’s quote over Tor.'
       : 'This swap direction is not available right now. Use Trocador or THORChain to swap in the meantime.'}</p>}
     {props.reverseRequesterAvailable&&!swapWalletReady&&<p role="status">Use a fully unlocked persistent wallet with more than {Math.ceil(nativePairCompletionBudgetSeconds(pair)/60)} minutes remaining.</p>}
     {props.reverseRequesterAvailable&&props.availability.state==='needs-full-unlock'&&<Button variant="secondary" onClick={startUnlock}>Unlock fully</Button>}
     {props.reverseRequesterAvailable&&props.availability.state==='needs-persistent-window'&&<Button variant="secondary" onClick={()=>report(props.onOpenPersistent)}>Open persistent wallet</Button>}
     {props.reverseRequesterAvailable&&!swapWalletReady&&!['needs-full-unlock','needs-persistent-window'].includes(props.availability.state)&&<Button variant="secondary" onClick={startExtend}>Keep wallet unlocked for this swap</Button>}
     {view?.reverseOffers.map(offer=><article class="native-swap-card native-offer" key={offer.digest32} data-native-offer-digest={offer.digest32} data-native-offer-event={offer.eventId32} data-native-offer-id={offer.offerId28} data-native-offer-sender={offer.sender33}><NativeOfferAmounts pay={`${atomicToText(offer.proposal.amount_to,pair.utxo)} ${utxoSymbol}`} receive={`${atomicToText(offer.proposal.amount_from,pair.privacy)} ${privacySymbol}`}/>
      <p>Expires {new Date(Number(offer.validUntil)*1000).toLocaleString()}.</p><Button disabled={!view.reverseAvailability.requester||view.busy} onClick={()=>{if(view.reverseAvailability.requester&&!view.busy)report(invoke(manager=>manager.takeReverseOffer(offer.digest32,{scopeKey:view.scopeKey,revision:view.revision})));}}>Review and take offer</Button></article>)}
    </div>}
   {view?.reverseLeader?.phase==='recovery-prepared'&&<label>Maximum total {privacySymbol} sweep fee<input data-testid="reverse-leader-sweep-fee" style={inputStyle} value={sweepFee} inputMode="decimal" maxLength={32} onInput={event=>setSweepFee(event.currentTarget.value)} /></label>}
   {view?.settlement.state==='ready'&&<NativeSwapSettlement scopeKey={view.scopeKey} revision={view.revision} metadata={view.settlement} backendLabel={view.backendLabel} busy={view.busy}
    foregroundSuspended={Boolean(view.reverseLeader?.foregroundSuspended)} enabledActions={sourcePolicy.settlementActions} utxoSymbol={(props.manager?.pair??pair).utxo.toUpperCase() as 'BTC'|'LTC'} privacySymbol={(props.manager?.pair??pair).privacy.toUpperCase() as 'XMR'|'WOW'} wowDepositCandidates={view.wowDepositCandidates} wowTransaction32={wowTransaction} onWowTransactionChange={setWowTransaction} onAction={settlementRequest}
    {...backupActions} onResumeForeground={invoke(manager=>manager.resumeForeground())} onRefresh={invoke(manager=>manager.refreshSettlement())} onCloseView={closeView}/>}
   {(view?.reverseRequester||view?.reverseLeader)&&<Button variant="secondary" disabled={view.busy} onClick={()=>{if(view)report(invoke(manager=>manager.closeReverse({scopeKey:view.scopeKey,revision:view.revision})));}}>Close swap session</Button>}
   {view?.settlement.state==='ready'&&<NativeSwapReminderPanel metadata={view.settlement.value} busy={view.busy}/>}
   <Button variant="secondary" onClick={closeView}>Back to Swap</Button></div>
  : section === 'browse' ? <div>{linkedOffer && !view?.taker && <section aria-label="Offer from linked browser">
    <h3>Offer from your browser</h3>
    <p>{linkedOfferSummary(linkedOffer)}</p>
    {!linkedView?.offers.length && <p role="status">This offer is no longer available.</p>}
    <button type="button" onClick={()=>setLinkedOffer(null)}>Show all offers</button>
  </section>}<NativeFollowerPanel key={pair.id} onBackupFolder={setBackupFolder} message={message} pair={pair} view={linkedView} sourceAvailable={pairQualified&&(view?.taker?view.takerAvailability==='available':props.takerAuthoringAvailable)} initialFundingAvailable={props.takerAuthoringAvailable} availability={props.availability} relays={props.draft.relays} maxFee={takerFee}
   canTake={(()=>{try{const value=parseAmount(pair.privacy,takerFee);return value!==null&&value>0n&&value<=0xffffffffffffffffn;}catch{return false;}})()}
   onMaxFee={setTakerFee} onRelays={value=>{if(alive.current&&latest.current===props)props.onDraftPatch(props.draftScope,{field:'relays',value});}}
   onScan={()=>{cancelScan();const controller=new AbortController();scanAbort.current=controller;report(()=>props.onScanOffers(props.draft.relays,controller.signal));}} onStopScan={()=>report(invoke(manager=>manager.stopOfferScan()))}
   onTake={digest=>{const value=parseAmount(pair.privacy,takerFee);if(value===null||value<=0n||!view)return;report(invoke(manager=>{
     if(linkedOffer && currentLinkedOffer(JSON.stringify(linkedOffer)).digest!==digest)throw Error('The selected offer changed.');
     return manager.takeOffer(digest,value.toString(),{scopeKey:view.scopeKey,revision:view.revision});
   }));}}
   onAction={(action,id)=>{if(!view)return;report(invoke(manager=>manager.requestTaker(action,{scopeKey:view.scopeKey,revision:view.revision},id)));}}
   onFile={action=>{if(!view)return;setMessage(null);void invoke(manager=>manager.takerFileGesture(action,{scopeKey:view.scopeKey,revision:view.revision}))().catch(()=>{if(alive.current&&latest.current===props)setMessage('The file operation did not finish. Review its current state before continuing.');});}}
   onRetryContinuation={()=>{if(view)report(invoke(manager=>manager.retryTakerContinuation({scopeKey:view.scopeKey,revision:view.revision})));}}
   onContinueFunding={()=>{if(view)report(invoke(manager=>manager.continueFunding({scopeKey:view.scopeKey,revision:view.revision})));}}
   onSettings={startExtend} onUnlock={startUnlock} onPersistent={()=>report(props.onOpenPersistent)} onBack={closeView} onOpenSaved={()=>{cancelScan();void navigate('swap/native/saved');}}
  /><Button variant="secondary" onClick={closeView}>Back to Swap</Button></div>
  : section === 'saved' ? <div class="native-swap-stack">
   {props.eigenRecovery && <EigenRecoveryPanel key={props.eigenRecovery.walletId} reader={props.eigenRecovery} />}
   <p class="native-swap-description">Resume a saved swap on this device, or open an encrypted recovery file. Keep your original wallet data and recovery file.</p>
   {view&&reverseActive?<Button testid="native-close-reverse" variant="secondary" disabled={view.busy||Boolean(view.taker?.busy||view.reverseMaker?.busy||view.reverseRequester?.busy||view.reverseLeader?.busy)} onClick={()=>{if(!view.busy)report(invoke(manager=>manager.closeReverse({scopeKey:view.scopeKey,revision:view.revision})));}}>Close original swap session to open saved recovery</Button>
    :view?.taker&&<Button testid="native-close-taker" variant="secondary" disabled={view.busy||view.taker.busy} onClick={()=>{if(!view.busy&&!view.taker?.busy)report(invoke(manager=>manager.closeTaker({scopeKey:view.scopeKey,revision:view.revision})));}}>Close original swap session to open saved recovery</Button>}
   {props.availability.state === 'needs-full-unlock' && <Button variant="secondary" onClick={startUnlock}>Unlock fully to open a record</Button>}
   {props.availability.state === 'needs-persistent-window' && <Button variant="secondary" onClick={() => report(props.onOpenPersistent)}>Open persistent wallet surface</Button>}
   <NativeSwapRecovery canRefresh={!['needs-full-unlock','needs-persistent-window'].includes(props.availability.state)} result={view?.recoveries ?? { state: 'not-loaded' }} currentBackendIdentity32={view?.backendIdentity32 ?? null} canOpen={props.recoveryOpeningAvailable && !view?.busy && !view?.maker && !view?.taker && !view?.followerRecovery && !view?.fundedRecovery && !reverseActive && view?.settlement.state !== 'ready'} openingReason={view?.maker ||view?.taker||view?.followerRecovery||view?.fundedRecovery||reverseActive|| view?.settlement.state === 'ready' ? 'active-session' : props.recoveryOpeningReason}
    onInspectFunded={id=>report(invoke(manager=>manager.checkReceivedWow(id,props.draft.relays)))}
    {...(view?.privateContinuationAvailable?{onOpenPrivateP8:(id:string)=>report(invoke(manager=>manager.openPrivateP8Continuation(id,props.draft.relays)))}:{})}
    onRefresh={() => report(props.onLoadRecoveries)}
    onOpen={id => {
     if (props.availability.state === 'needs-persistent-window') { report(props.onOpenPersistent); return; }
     if (props.availability.state === 'needs-full-unlock') { startUnlock(); return; }
     report(invoke(manager => manager.openRecovery(id, props.draft.relays)));
    }} />
   {view?.privateRetainedHistory&&<section>
    <Button testid="native-p8-check-retained-history" variant="secondary" disabled={view.busy} onClick={checkSavedHistory}>
     Verify two saved Litecoin cases
    </Button>
    {historyFailure?.scope === historyScope && !view.privateRetainedHistory.result &&
     <p role="alert" data-testid="native-p8-retained-history-refusal" data-cause={historyFailure.cause}>
      Saved Litecoin history verification failed ({historyFailure.cause}).
     </p>}
    {view.privateRetainedHistory.result&&<textarea data-testid="native-p8-retained-history-public-json" aria-label="Saved Litecoin history check" readOnly
     value={JSON.stringify(view.privateRetainedHistory.result)} rows={6}/>}
   </section>}
   <details class="native-swap-card native-swap-file-recovery" data-testid="native-recovery-file-section" open={view?.followerRecovery ? true : undefined}>
    <summary>Restore from a recovery file</summary>
   <NativeFollowerRecoveryPanel available={props.followerRecoveryAvailable&&props.availability.state!=='needs-full-unlock'&&props.availability.state!=='needs-persistent-window'} busy={Boolean(view?.busy)} activeSession={Boolean(view?.maker||view?.taker||view?.settlement.state==='ready'||reverseActive)} view={view?.followerRecovery??null} relays={props.draft.relays}
    onOpen={file=>{cancelScan();const controller=new AbortController();scanAbort.current=controller;report(()=>props.onOpenFollowerRecovery(file,controller.signal));}}
    onAction={(action,digest)=>{if(view)report(invoke(manager=>manager.requestFollowerRecovery(action,{scopeKey:view.scopeKey,revision:view.revision},digest)));}}
    onClaimCredit={()=>{if(view)report(invoke(manager=>manager.observeFollowerRecoveryClaim({scopeKey:view.scopeKey,revision:view.revision})));}}
    onMessage={text=>{if(view)report(invoke(manager=>manager.followerRecoveryMessage(text,{scopeKey:view.scopeKey,revision:view.revision})));}}
    onScan={()=>{if(view)report(invoke(manager=>manager.scanFollowerRecoveryMessages(props.draft.relays,{scopeKey:view.scopeKey,revision:view.revision})));}}
    onResume={()=>{if(view)report(invoke(manager=>manager.resumeFollowerRecovery({scopeKey:view.scopeKey,revision:view.revision})));}}
    onClose={()=>{if(view)report(invoke(manager=>manager.closeFollowerRecovery({scopeKey:view.scopeKey,revision:view.revision})));}} />
   </details>
   <p class="native-swap-description">Opening this page does not migrate records. Earlier unsigned input holds may require their original recovery path.</p>
   {view?.fundedRecovery && <NativeSwapReceivedWow privacyAsset={pair.privacy} result={view.fundedRecovery.result} backendLabel={view.backendLabel} busy={view.busy}
    onCheck={()=>report(invoke(manager=>manager.checkReceivedWow(view.fundedRecovery!.id,props.draft.relays)))} onClose={()=>report(invoke(manager=>manager.closeFundedRecovery()))} />}
   {view?.privateContinuation&&<section data-testid="native-p8-funded-continuation">
    <p>This authenticated saved case cannot create or rebroadcast funding.</p>
    <Button testid="native-p8-check-claim" variant="secondary" disabled={view.busy} onClick={()=>report(invoke(manager=>manager.checkPrivateP8Claim()))}>Check {utxoSymbol} claim readiness</Button>
    {view.privateContinuation.claim&&<textarea data-testid="native-p8-claim-public-json" readOnly value={JSON.stringify(view.privateContinuation.claim)} rows={6}/>}
    <Button testid="native-p8-check-recipient" variant="secondary" disabled={view.busy} onClick={()=>report(invoke(manager=>manager.checkPrivateP8Recipient()))}>Check actual {privacySymbol} receipt</Button>
    {view.privateContinuation.recipient&&<NativeSwapReceivedWow privacyAsset={pair.privacy} result={view.privateContinuation.recipient} backendLabel={view.backendLabel} busy={view.busy}
     onCheck={()=>report(invoke(manager=>manager.checkPrivateP8Recipient()))} onClose={()=>report(invoke(manager=>manager.closePrivateP8Continuation()))}/>}
    <Button testid="native-p8-close-continuation" variant="secondary" disabled={view.busy} onClick={()=>report(invoke(manager=>manager.closePrivateP8Continuation()))}>Close private continuation</Button>
   </section>}
   {view?.settlement.state === 'ready' && <NativeSwapSettlement scopeKey={view.scopeKey} revision={view.revision} metadata={view.settlement} backendLabel={view.backendLabel} busy={view.busy}
    foregroundSuspended={Boolean(view.maker?.foregroundSuspended)} enabledActions={sourcePolicy.settlementActions} utxoSymbol={(props.manager?.pair??pair).utxo.toUpperCase() as 'BTC'|'LTC'} privacySymbol={(props.manager?.pair??pair).privacy.toUpperCase() as 'XMR'|'WOW'} wowDepositCandidates={view.wowDepositCandidates} wowTransaction32={wowTransaction} onWowTransactionChange={setWowTransaction} onAction={settlementRequest}
    {...backupActions} onResumeForeground={invoke(manager => manager.resumeForeground())} onRefresh={invoke(manager => manager.refreshSettlement())} onCloseView={closeView} />}
   {view?.settlement.state==='ready'&&<NativeSwapReminderPanel metadata={view.settlement.value} busy={view.busy}/>}
   <Button variant="secondary" onClick={closeView}>Back to Swap</Button>
  </div> : effectiveDirection==='wow-for-ltc' ? <div style={{display:'flex',flexDirection:'column',gap:12,minWidth:0}}>
   {!view?.reverseMaker&&<><h2>Create an offer</h2>
    {field('receiveWow',`${privacySymbol} to give`,'privacy')}{field('sendLtc',`${utxoSymbol} to receive`,'utxo')}{peerMinimumHint}<p data-testid="native-draft-rate">Indicative rate: {rateText}{priceText}</p>
    <details class="native-swap-card"><summary>Fees, relays and offer duration</summary><div class="native-swap-stack">
    {field('feeWow',`${privacySymbol} fee, ${privacySymbol} per 1000 bytes`)}{field('feeLtc',`${utxoSymbol} fee rate, sat/vB (up to 3 decimal places)`)}{field('offerSeconds','Public offer lifetime, seconds (at least 600)')}
    <label>Offer relays (one per line)<textarea style={relayStyle} rows={2} data-testid="reverse-maker-relays" value={props.draft.relays.join('\n')} maxLength={BASICSWAP_MAX_RELAYS * 2048 + BASICSWAP_MAX_RELAYS - 1} disabled={view?.busy} onInput={event=>{const lines=event.currentTarget.value.split('\n');if(alive.current&&latest.current===props&&lines.length<=BASICSWAP_MAX_RELAYS&&lines.every(line=>line.length<=2048))props.onDraftPatch(props.draftScope,{field:'relays',value:Object.freeze(lines)});}} /></label></div></details>
    {!props.reverseMakerAvailable&&<p role="status">This swap direction is not available right now. Use Trocador or THORChain to swap in the meantime.</p>}
    {props.reverseMakerAvailable&&!swapWalletReady&&<p role="status">Use a fully unlocked persistent wallet with more than {Math.ceil(nativePairCompletionBudgetSeconds(pair)/60)} minutes remaining.</p>}
    {props.reverseMakerAvailable&&props.availability.state==='needs-full-unlock'&&<Button variant="secondary" onClick={startUnlock}>Unlock fully</Button>}
    {props.reverseMakerAvailable&&props.availability.state==='needs-persistent-window'&&<Button variant="secondary" onClick={()=>report(props.onOpenPersistent)}>Open persistent wallet</Button>}
    {props.reverseMakerAvailable&&!swapWalletReady&&!['needs-full-unlock','needs-persistent-window'].includes(props.availability.state)&&<Button variant="secondary" onClick={startExtend}>Keep wallet unlocked for this swap</Button>}
    {!amountsReady&&<p role="status" data-testid="reverse-maker-amounts-needed">{amountCheck.issues.length?'Fix the amount marked above to continue.':'Enter both amounts to continue.'}</p>}
    <Button testid="reverse-maker-initialize" disabled={!amountsReady||!pairQualified||!props.reverseMakerAvailable||!swapWalletReady||!props.onInitializeReverse||Boolean(view?.busy||view?.maker||view?.taker||view?.reverseRequester)} onClick={()=>{if(amountsReady&&props.reverseMakerAvailable&&swapWalletReady&&props.onInitializeReverse&&!view?.busy&&!view?.maker&&!view?.taker&&!view?.reverseRequester)report(props.onInitializeReverse);}}>Review and initialize offer</Button>
   </>}
   {view?.reverseMaker&&!view.taker&&<>{['awaiting-intent','handoff-ready'].includes(view.reverseMaker.phase)&&<label>Maximum fee per {privacySymbol} transaction<input data-testid="reverse-maker-max-fee" style={inputStyle} value={view.reverseMaker.phase==='handoff-ready'&&view.reverseMakerMaxFeeAtoms?atomicToText(view.reverseMakerMaxFeeAtoms,pair.privacy):takerFee} inputMode="decimal" maxLength={32} disabled={view.reverseMaker.phase==='handoff-ready'} onInput={event=>setTakerFee(event.currentTarget.value)} /></label>}
    <NativeReverseMakerPanel view={view.reverseMaker} sourceAvailable={view.reverseAvailability.maker} canAcceptIntent={validWowFee(takerFee)} canHandoff={Boolean(view.reverseMakerMaxFeeAtoms&&/^[1-9][0-9]{0,19}$/.test(view.reverseMakerMaxFeeAtoms)&&BigInt(view.reverseMakerMaxFeeAtoms)<=0xffffffffffffffffn)} onAction={(action,id)=>{if(!view)return;
    const fee=action==='accept-intent'?parseAmount(pair.privacy,takerFee)?.toString():action==='take-handoff'?view.reverseMakerMaxFeeAtoms:undefined;
    if((action==='accept-intent'||action==='take-handoff')&&(!fee||!/^[1-9][0-9]{0,19}$/.test(fee)||BigInt(fee)>0xffffffffffffffffn))return;
    report(invoke(manager=>manager.requestReverseMaker(action,{scopeKey:view.scopeKey,revision:view.revision},id,fee??undefined)));}} />
   </>}
   {view?.reverseMaker&&view.taker&&<NativeFollowerPanel onBackupFolder={setBackupFolder} message={message} pair={props.manager?.pair??pair} reverseMaker initialFundingAvailable={Boolean(props.reverseMakerAvailable)} view={view} sourceAvailable={view.takerAvailability==='available'} availability={props.availability} relays={view.relays} maxFee={takerFee} canTake={false}
    onRelays={()=>{}} onMaxFee={setTakerFee} onScan={()=>{}} onStopScan={()=>{}} onTake={()=>{}} onAction={(action,id)=>{if(view)report(invoke(manager=>manager.requestTaker(action,{scopeKey:view.scopeKey,revision:view.revision},id)));}}
    onFile={action=>{if(!view)return;void invoke(manager=>manager.takerFileGesture(action,{scopeKey:view.scopeKey,revision:view.revision}))().catch(()=>{if(alive.current&&latest.current===props)setMessage('The file operation did not finish. Review its current state before continuing.');});}}
    onRetryContinuation={()=>{if(view)report(invoke(manager=>manager.retryTakerContinuation({scopeKey:view.scopeKey,revision:view.revision})));}}
   onContinueFunding={()=>{if(view)report(invoke(manager=>manager.continueFunding({scopeKey:view.scopeKey,revision:view.revision})));}}
   onSettings={startExtend} onUnlock={startUnlock} onPersistent={()=>report(props.onOpenPersistent)} onBack={closeView} onOpenSaved={()=>{cancelScan();void navigate('swap/native/saved');}} />}
   {view?.reverseMaker&&<Button variant="secondary" disabled={view.busy} onClick={()=>{if(view)report(invoke(manager=>manager.closeReverse({scopeKey:view.scopeKey,revision:view.revision})));}}>Close swap session</Button>}
   <Button variant="secondary" onClick={closeView}>Back to Swap</Button></div>
  : <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
   {view && publicAvailable(view) && <div data-testid="native-public-offer" style={{display:'flex',flexDirection:'column',gap:8,minWidth:0}}>
    <p>Public offer details are for counterparty review. Payment and settlement require separate confirmation.</p>
    <Button testid="native-public-offer-show" variant="secondary" disabled={publicPreparing} onClick={()=>{void showPublicOffer();}}>Show public offer details</Button>
    {preparedPublicOffer && <>
     <label>Public offer details JSON<textarea data-testid="native-public-offer-json" readOnly value={preparedPublicOffer.text} rows={12} style={{boxSizing:'border-box',width:'100%',minWidth:0}} /></label>
     <Button testid="native-public-offer-copy" variant="secondary" onClick={()=>{void copyPublicOffer();}}>Copy public offer details</Button>
     {publicCopy==='copied' && <p role="status">Public offer details copied.</p>}
     {publicCopy==='failed' && <p role="alert">Clipboard copy failed. Select and copy the read-only public offer details manually.</p>}
    </>}
   </div>}

   {view && !view.maker && firstMaker && <div data-testid="native-first-maker" style={{display:'flex',flexDirection:'column',gap:12,minWidth:0}}>
    <h2>Reviewed LTC for WOW offer</h2><p>This offer uses the fixed terms and relays admitted for this wallet and backend. Initialization still requires the normal terms review and password approval.</p>
    <dl>{terms.map(term=><div key={term.label}><dt>{term.label}</dt><dd>{term.value}</dd></div>)}</dl>
    <p>Selected relays: {firstMaker.terms.relays.join(', ')}</p>
    <p>Maximum total {privacySymbol} sweep fee: {atomicToText(firstMaker.terms.wowSweepFeeAtoms,pair.privacy)} {privacySymbol}</p>
    <Button testid="native-first-maker-initialize" disabled={firstMaker.availability.state!=='ready'||view.busy||!props.onInitializeFirst}
     onClick={()=>{if(firstMaker.availability.state!=='ready'||view.busy||!props.onInitializeFirst||!props.manager)return;
      report(async()=>{current(props.manager!,renderedRevision!);const state=props.manager!.view();if(state.firstMaker?.availability.state!=='ready'||state.maker)throw Error('The reviewed offer changed.');await props.onInitializeFirst!();});}}>Initialize reviewed offer</Button>
    {firstMaker.availability.state==='needs-full-unlock'&&<Button variant="secondary" onClick={startUnlock}>Unlock fully to review this offer</Button>}
    {firstMaker.availability.state==='needs-persistent-window'&&<Button variant="secondary" onClick={()=>report(props.onOpenPersistent)}>Open persistent wallet surface</Button>}
   </div>}
   {!view?.maker && !firstMaker && <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
    <h2>Create an offer</h2>
    {field('sendLtc', `You give · ${utxoSymbol}`,'utxo')}{field('receiveWow', `You receive · ${privacySymbol}`,'privacy')}{peerMinimumHint}<p data-testid="native-draft-rate">Indicative rate: {rateText}{priceText}</p>
    <details class="native-swap-card"><summary>Fees, relays and offer duration</summary><div class="native-swap-stack">
    {field('feeLtc', `${utxoSymbol} fee rate, sat/vB (up to 3 decimal places)`)}{field('feeWow', `${privacySymbol} fee, ${privacySymbol} per 1000 bytes`)}{field('offerSeconds', 'Public offer lifetime, seconds (at least 600)')}
    <div role="group" aria-label="Offer duration presets" style={{display:'flex',gap:6,flexWrap:'wrap'}}>
      {[[600,'10 min'],[1200,'20 min'],[3600,'1 hr'],[10800,'3 hr']].map(([seconds,label]) =>
        <button key={seconds} type="button" aria-pressed={props.draft.offerSeconds===String(seconds)}
          disabled={view?.busy || Number(seconds)>offerLimit}
          onClick={() => props.onDraftPatch(props.draftScope,{field:'offerSeconds',value:String(seconds)})}>
          {label}
        </button>)}
    </div>
    <label>Selected relays, one URL per line (WSS or local WS, 1 to {BASICSWAP_MAX_RELAYS})
     <textarea data-testid="native-draft-relays" maxLength={BASICSWAP_MAX_RELAYS * 2048 + BASICSWAP_MAX_RELAYS - 1} value={props.draft.relays.join('\n')} disabled={view?.busy}
      onInput={event => { const lines = event.currentTarget.value.split('\n'); if (alive.current && latest.current === props && lines.length <= BASICSWAP_MAX_RELAYS && lines.every(line => line.length <= 2048)) props.onDraftPatch(props.draftScope, { field: 'relays', value: Object.freeze(lines) }); }}
      rows={2} style={relayStyle} />
    </label>
    <p>{offerLimit >= 600 ? <>Allow two minutes for approval. Offers can run up to {Math.floor(offerLimit/60)} minutes with this unlock.</>
      : 'Extend the wallet unlock before creating an offer.'}</p></div></details>
    {props.takerAuthoringAvailable && props.onExtendUnlock && availability.state === 'ready' && !swapWalletReady &&
     <Button testid="native-maker-extend-unlock" variant="secondary" onClick={startExtend}>Keep wallet unlocked for this swap</Button>}
    {draftError && amountCheck.issues.length===0 && (props.draft.sendLtc.trim()||props.draft.receiveWow.trim()) && <p role="status">{draftError}</p>}
    {amountCheck.issues.length>0 && <p role="status" data-testid="native-draft-amounts-needed">Fix the amount marked above to continue.</p>}
   </div>}
   {(!firstMaker||view?.maker)&&<NativeSwapMaker scopeKey={view?.scopeKey ?? 'native-public-draft'} revision={view?.revision ?? 0} availability={availability} view={view?.maker ?? null}
    terms={terms} relays={view?.relays.length ? view.relays : props.draft.relays} backendLabel={view?.backendLabel ?? props.backendLabel} {...(view?.notice ? { notice: view.notice } : {})} actions={actions} />}
   {view?.maker?.phase === 'recovery-prepared' && <div>
    {firstMaker?.active?<p>Maximum total {privacySymbol} sweep fee: {atomicToText(firstMaker.terms.wowSweepFeeAtoms,pair.privacy)} {privacySymbol}</p>:<label>Maximum total {privacySymbol} sweep fee
     <input data-testid="native-maker-sweep-fee" style={inputStyle} inputMode="decimal" maxLength={32} value={sweepFee} disabled={view.busy}
      onInput={event=>setSweepFee(event.currentTarget.value)} />
    </label>}
    <p>This cap is separate from the offer fee rate. Preparing reads the selected {privacySymbol} service with the wallet's view credential; no ordinary {privacySymbol} inputs are selected.</p>
    <p role="status">{sourcePolicy.settlementPreparation==='available'?'Review the fee cap before requesting the current quote. Funding remains unavailable until backup, monitoring and case admission are complete.':'Settlement preparation is unavailable in this build. Keep the recovery checkpoint. No funding action is enabled.'}</p>
   </div>}
   {view?.fundedRecovery && <NativeSwapReceivedWow privacyAsset={pair.privacy} result={view.fundedRecovery.result} backendLabel={view.backendLabel} busy={view.busy}
    onCheck={()=>report(invoke(manager=>manager.checkReceivedWow(view.fundedRecovery!.id,props.draft.relays)))} onClose={()=>report(invoke(manager=>manager.closeFundedRecovery()))} />}
   {view?.settlement.state === 'ready' && <NativeSwapSettlement scopeKey={view.scopeKey} revision={view.revision} metadata={view.settlement} backendLabel={view.backendLabel} busy={view.busy}
    foregroundSuspended={Boolean(view.maker?.foregroundSuspended)} enabledActions={sourcePolicy.settlementActions} utxoSymbol={(props.manager?.pair??pair).utxo.toUpperCase() as 'BTC'|'LTC'} privacySymbol={(props.manager?.pair??pair).privacy.toUpperCase() as 'XMR'|'WOW'} wowDepositCandidates={view.wowDepositCandidates} wowTransaction32={wowTransaction} onWowTransactionChange={setWowTransaction} onAction={settlementRequest}
    {...backupActions} onResumeForeground={invoke(manager => manager.resumeForeground())} onRefresh={invoke(manager => manager.refreshSettlement())} onCloseView={closeView} />}
   {view?.settlement.state==='ready'&&<NativeSwapReminderPanel metadata={view.settlement.value} busy={view.busy}/>}
  </div>}
 </section>;
}
