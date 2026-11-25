/** One normal product UI path. No module injection, actor handles or signing callbacks. */
import {mkdirSync,writeFileSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {need,hex,hash,canonicalBytes,canonicalValue,exact,isBoundRuntimeReview,createEffectJournal,pairScope,publicFile,validateAssociation,privateP8UiStep,PRIVATE_P8_READINESS_MS} from './native-p8-live-policy.mjs';
import {nativeP2PCaptureRestriction} from '../fixtures/native-p2p-capture.mjs';
import {awaitPublicCase,boundedTimeline,encodePublicObservation,NativeRecordRefusal} from './native-p2p-public-record.mjs';
import {capturePrivateP8CompletedReceipt} from './native-p8-receipt-capture.mjs';
import {savePrivateP8StockViews} from './native-p8-stock-view.mjs';
import {minimumConsentOwner} from './native-p8-minimum-dialogs.mjs';
const PROTOCOL_CONSENTS=['protocol-owner-confirm','protocol-messaging-confirm','protocol-leader-confirm','protocol-stage-confirm','settlement-approve'];
const ACTIONS=new Set(['reverse-requester-prepare-connect','reverse-requester-publish-connect','reverse-requester-listen','reverse-requester-accept-ack','reverse-requester-prepare-intent','reverse-requester-publish-intent','reverse-requester-accept-reverse','reverse-requester-take-handoff','reverse-leader-open-catalog','reverse-leader-enroll-catalog','reverse-leader-materialize','reverse-leader-publish-accept','reverse-leader-listen','reverse-leader-prepare-recovery','reverse-leader-open-store','reverse-leader-enroll-store','reverse-leader-prepare-settlement','reverse-leader-take-settlement','native-settlement-watch','native-settlement-backup-prepare','native-settlement-backup-verify','native-settlement-fund','native-settlement-discover-wow','native-settlement-observe-wow','native-settlement-msg4','native-settlement-msg5','native-settlement-prepare-sweep','native-settlement-wow-sweep','native-settlement-refresh','native-recovery-refresh','native-p8-check-claim','native-p8-check-recipient','native-p8-close-continuation']);
const MAX_SESSION_MS=4*60*60*1000;
const BACKUP_REFUSALS=new Set(['owner','metadata','artifact','prior-cases','original-ready','changed','approval','password','authorization','archive','file','retirement']);
export function privateP8BackupRefusalCode(observation,case32,before){
 const revision=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,14})$/.test(value)?Number(value):NaN;
 if(hex(case32)&&observation?.case32===case32&&revision(observation.revision)>revision(before)&&BACKUP_REFUSALS.has(observation.refusal))
  return 'p8-recovery-backup-'+observation.refusal;
 return 'p8-recovery-backup-cause-unknown';
}
export function validateActualAliceStockFacts(value,review){
 const scope=pairScope(review.pairId);
 need(value&&value.schema===1&&value.kind==='native-ordinary-stock-case'&&value.role==='reverse-requester-leader'&&value.direction===scope.direction&&value.phase==='awaiting-accept'&&value.financialAuthority===false&&value.stockReceiptVerified===false,'p8-real-requester-facts');
 need(value.walletFingerprint===review.walletFingerprint&&value.clientSourceCommit40===review.clientSourceCommit40&&value.economicAmounts?.ltcAtoms===review.amounts.utxoAtoms&&value.economicAmounts?.wowAtoms===review.amounts.privacyAtoms&&canonicalValue(value.relayUrls)===canonicalValue(review.relayUrls),'p8-native-case-binding');
 need(value.offer?.eventId32===review.offer.eventId32&&value.offer?.digest32===review.offer.digest32&&value.offer?.offerId28===review.offer.offerId28&&value.offer?.sender33===review.offer.sender33&&Number(value.offer?.proposal?.protocol_version)===8&&Number(value.offer?.proposal?.coin_from)===scope.coinFrom&&Number(value.offer?.proposal?.coin_to)===scope.coinTo,'p8-exact-authenticated-offer');
 for(const key of ['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32'])need(value.source?.[key]===review.nativeTuple[key],'p8-native-case-tuple');
 need(value.source?.sourceCommit40===review.nativeBuildSourceCommit40&&value.source?.algorithmId===`BasicSwap/${scope.utxoTicker}-${scope.privacyTicker}/leader-settlement/v1`&&hex(value.submittedBid?.id28,56)&&hex(value.submittedBid?.eventId32)&&hex(value.submittedBid?.frameDigest32)&&value.acceptedBid===null&&hex(value.backendIdentity32),'p8-submitted-bid-required');
 return value;
}
/** Final public join only. Effect outcomes and stock assertions cannot replace this. */
export function verifyAliceP8Completion({review,facts,metadata,claim,receipt,stock}){
 const scope=pairScope(review.pairId);validateActualAliceStockFacts(facts,review);
 need(claim?.schema===1&&claim.kind==='historical-native-ltc-claim-readiness'&&claim.status==='ready'&&Number.isSafeInteger(claim.confirmations)&&claim.confirmations>=6&&claim.session32===metadata.session32&&claim.fundingTxid32===metadata.unsignedLockTxid&&hex(claim.claimTxid32)&&claim.nativeVerificationRequired===true&&claim.canFund===false&&claim.financialAuthority===false,'p8-owned-native-claim-readiness-required');
 need(receipt?.schema===1&&receipt.kind==='historical-native-wow-recipient-credit'&&receipt.recipientOwnershipVerified===true&&receipt.amountCommitmentsVerified===true&&receipt.canonicalTransactionHashVerified===true&&receipt.nativeSignedWireMatched===true&&receipt.canFund===false&&receipt.financialAuthority===false&&receipt.chainTrust==='selected-backend-daemon'&&receipt.chainworkVerified===false,'p8-verified-recipient-required');
 need(receipt.session32===metadata.session32&&receipt.graphDigest32===metadata.graphDigest32&&receipt.fundingTxid32===metadata.unsignedLockTxid&&receipt.backendIdentity32===facts.backendIdentity32&&hex(receipt.transaction32)&&hex(receipt.fundingWireDigest32),'p8-authenticated-funding-sweep-join');
 for(const key of ['receivedAtoms','principalAtoms','feeAtoms','fundingPrincipalAtoms','fundingFeeAtoms'])need(typeof receipt[key]==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(receipt[key]),'p8-recipient-atoms');
 need(receipt.fundingAsset===scope.utxo&&receipt.asset===scope.privacy&&receipt.pairId===review.pairId&&receipt.fundingPrincipalAtoms===review.amounts.utxoAtoms&&BigInt(receipt.fundingFeeAtoms)<=BigInt(review.feeCaps.utxoFundingAtoms)&&receipt.principalAtoms===review.amounts.privacyAtoms&&BigInt(receipt.receivedAtoms)>0n&&BigInt(receipt.receivedAtoms)+BigInt(receipt.feeAtoms)===BigInt(review.amounts.privacyAtoms)&&BigInt(receipt.feeAtoms)<=BigInt(review.feeCaps.privacySweepAtoms)&&Number.isSafeInteger(receipt.confirmations)&&receipt.confirmations>=10,'p8-actual-recipient-amount-fee-confirmations');
 need(stock?.schema===1&&stock.phase==='bid-status'&&stock.case32===review.case32&&stock.pairId===review.pairId&&stock.direction===scope.direction&&stock.offerId28===facts.offer.offerId28&&stock.bidId28===facts.submittedBid.id28&&stock.protocol===8&&stock.bidState===8&&stock.completed===true&&stock.confirmationDepth===null&&stock.stockAssertionOnly===true&&stock.settlementVerified===false&&stock.financialAuthority===false&&stock.sourceCommit==='d9313b20fc131251b50a4cf1cbcabeefbb006656','p8-same-stock-bid-not-completed');
 return Object.freeze({schema:1,kind:'private-product-ui-p8-completion',walletRole:scope.walletRole,pairId:review.pairId,utxoAsset:scope.utxo,privacyAsset:scope.privacy,offerId28:facts.offer.offerId28,bidId28:facts.submittedBid.id28,session32:receipt.session32,graphDigest32:receipt.graphDigest32,utxoFundingTxid32:receipt.fundingTxid32,utxoPrincipalAtoms:receipt.fundingPrincipalAtoms,utxoFundingFeeAtoms:receipt.fundingFeeAtoms,utxoClaimTxid32:claim.claimTxid32,utxoClaimConfirmations:claim.confirmations,claimReadinessSha256:hash(canonicalBytes(claim)),privacyRecipientTransaction32:receipt.transaction32,recipientReceiptSha256:hash(canonicalBytes(receipt)),stockStatusSha256:hash(canonicalBytes(stock)),stockDepositTransaction32:null,stockDepositIdentity:'not-exported-by-standard-stock-api',chainTrust:'selected-backend-daemon',chainworkVerified:false,releaseQualified:false,financialAuthority:false});
}
/** Finite values copied from the genuine normal funding confirmation before approval. */
export function verifyP8FundingDialog(value,review,metadata){
 const scope=pairScope(review.pairId);exact(value,['title','amount','fee','transaction','backend'],'p8-funding-dialog-fields');
 const atoms=text=>{need(typeof text==='string','p8-funding-dialog-amount');const match=new RegExp('^([0-9]+)(?:\\.([0-9]{1,'+scope.utxoDecimals+'}))? '+scope.utxoTicker+'$').exec(text);need(match&&/^(0|[1-9][0-9]*)$/.test(match[1]),'p8-funding-dialog-amount');const n=BigInt(match[1])*10n**BigInt(scope.utxoDecimals)+BigInt((match[2]??'').padEnd(scope.utxoDecimals,'0'));need(n<=0xffffffffffffffffn,'p8-funding-dialog-amount');return n;};
 need(value.title==='Fund P2P swap'&&atoms(value.amount)===BigInt(review.amounts.utxoAtoms)&&atoms(value.fee)<=BigInt(review.feeCaps.utxoFundingAtoms)&&value.transaction===metadata?.unsignedLockTxid&&hex(value.transaction)&&value.backend===review.backend,'p8-funding-dialog-outside-reviewed-case');
 return Object.freeze({fundingTxid32:value.transaction,principalAtoms:atoms(value.amount).toString(),feeAtoms:atoms(value.fee).toString(),pairId:review.pairId,financialAuthority:false});
}
export function depositObservation(value,metadata,transaction32){
 exact(value,['state','transaction32','session32','graphDigest32','checkpointDigest32','minimumConfirmations','trust','nativeVerificationRequired','verified','canFund','financialAuthority'],'p8-deposit-observation-fields');
 need(['waiting','verified'].includes(value.state)&&value.transaction32===transaction32&&hex(transaction32)&&value.session32===metadata.session32&&value.graphDigest32===metadata.graphDigest32&&hex(value.checkpointDigest32)&&value.minimumConfirmations===10&&value.canFund===false&&value.financialAuthority===false,'p8-deposit-observation-unknown');
 if(value.state==='waiting')need(value.checkpointDigest32===metadata.checkpointDigest32&&value.trust==='untrusted-selected-backend-hint'&&value.nativeVerificationRequired===true&&value.verified===false,'p8-waiting-deposit-checkpoint-changed');else need(value.trust==='native-deposit-admission'&&value.nativeVerificationRequired===false&&value.verified===true,'p8-deposit-not-native-verified');return value.state;
}
/** Only the precise pre-native hint permits refresh and another readonly observation. */
export async function waitForPrivateP8Deposit({current,readMetadata,observe,projection,refresh,wait,deadline,transaction32}){
 do{current();const before={...await readMetadata()};
  try{await observe();}catch(error){const hint=await projection();need(depositObservation(hint,before,transaction32)==='waiting','p8-deposit-operation-unknown');await refresh();await readMetadata();await wait();continue;}
  need(depositObservation(await projection(),before,transaction32)==='verified','p8-deposit-not-verified');await readMetadata();return;
 }while(Date.now()<deadline);need(false,'p8-deposit-readiness-unknown');
}
// After the first subscription, only the existing leader's receive control may be
// retried. Leave the authenticated reply and all confirmations to the caller.
export async function waitForPrivateP8RecoveryReply({page,current,deadline,now=Date.now,wait=pause}){
 const until=Math.min(deadline,now()+15*60*1000);
 let nextListen=now()+30000;
 const panel=page.getByTestId('native-reverse-leader-panel');
 const reply=panel.getByTestId('reverse-leader-prepare-recovery');
 const listen=panel.getByTestId('reverse-leader-listen');
 while(now()<until){
  current();
  need(await panel.count()===1&&await panel.isVisible(),'p8-recovery-panel-changed');
  need(await page.locator('[role="dialog"]:visible, [role="alert"]:visible').count()===0,'p8-recovery-listen-interrupted');
  const replies=await reply.count();
  need(replies<=1,'p8-ambiguous-peer-response');
  if(replies===1&&await reply.isVisible()&&await reply.isEnabled()){
   current();need(now()<until,'p8-peer-message-unknown');return;
  }
  if(replies===0&&now()>=nextListen){
   need(await listen.count()===1,'p8-recovery-listener-not-unique');
   if(await listen.isVisible()&&await listen.isEnabled()){
    current();
    const remaining=until-now();
    need(remaining>0,'p8-peer-message-unknown');
    await listen.click({timeout:Math.min(1000,remaining)});
    nextListen=now()+30000;
   }
  }
  await wait(Math.min(1000,Math.max(0,until-now())));
 }
 need(false,'p8-peer-message-unknown');
}

/** Context and page come only from this caller's retained browser owner. */
export async function drivePrivateAliceP8Ui({context,page,origin,review,coldRecovery,password,assertCurrent,stock,footageTypes,signal}){
 need(isBoundRuntimeReview(review),'p8-ui-review-not-admitted');
 const scope=pairScope(review.pairId);
 const end=Math.min(Date.now()+MAX_SESSION_MS,review.validUntil),journal=createEffectJournal(review.out,review.case32),clips=[];
 let clip=null,footage=null,facts=null,metadata=null,backup=null,fundingPending=false;
 const recovery=()=>({pairId:review.pairId,controllerSourceCommit40:review.controllerSourceCommit40,clientSourceCommit40:review.clientSourceCommit40,nativeBuildSourceCommit40:review.nativeBuildSourceCommit40,nativeCanonicalSourceCommit40:review.nativeCanonicalSourceCommit40,artifactSha256:review.artifactSha256,profile:review.profile,walletFingerprint:review.walletFingerprint,nativeCase32:null,session32:metadata?.session32??null,graphDigest32:metadata?.graphDigest32??null,fundingTxid32:metadata?.unsignedLockTxid??null,offerId28:review.offer.offerId28,bidId28:facts?.submittedBid?.id28??null,backup});
 const current=()=>{signal?.throwIfAborted();assertCurrent();need(Date.now()<end,'p8-owner-session-deadline');need(page.url()===origin+'/popup.html','p8-original-public-page-changed');};
 const minimum=minimumConsentOwner(review,{current,verifyFunding:verifyP8FundingDialog,
  readMetadata:()=>readMetadata(),
  persist:checked=>writeFileSync(join(review.out,'actual-funding-confirmation.json'),canonicalBytes(checked),{mode:0o600,flag:'wx'})});
 const unique=async locator=>{need(await locator.count()===1,'p8-ui-control-not-unique');return locator;};
 const privateWork=async work=>{if(footage)return footage.secret('Private wallet confirmation',work);return work();};
 const confirm=async action=>privateWork(async()=>{
  for(let n=0;n<12;n++){current();let changed=false;
   const passwordBox=page.getByTestId('operation-password');if(await passwordBox.count()&&await passwordBox.isVisible()){
    await passwordBox.fill(password);await page.getByTestId('operation-password-confirm').click();changed=true;
   }else for(const id of PROTOCOL_CONSENTS){const button=page.getByTestId(id);if(await button.count()&&await button.isVisible()){await unique(button);
    if(minimum&&(id==='protocol-leader-confirm'||id==='settlement-approve')){
     const handle=await button.elementHandle({timeout:5000});
     need(handle,'p8-minimum-missing-control');
     try{await minimum.approve(id,handle,action);}finally{await handle.dispose();}
     changed=true;break;
    }
    if(id==='settlement-approve'&&fundingPending){const details=page.getByTestId('settlement-details');const fields={title:await details.locator('h2').innerText()};for(const [key,label]of Object.entries({amount:scope.utxoTicker+' amount',fee:'Funding fee',transaction:'Funding transaction',backend:'Backend'})){const dt=details.locator('dt').filter({hasText:new RegExp('^'+label+'$')});await unique(dt);fields[key]=await dt.locator('xpath=following-sibling::dd').innerText();}const checked=verifyP8FundingDialog(fields,review,metadata);writeFileSync(join(review.out,'actual-funding-confirmation.json'),canonicalBytes(checked),{mode:0o600,flag:'wx'});fundingPending=false;}await button.click();changed=true;break;}}
   if(!changed)return;await pause(100);
  }need(false,'p8-ui-confirmation-bound');
 });
 const idle=async(ms=60000,action)=>{const until=Math.min(end,Date.now()+ms);do{current();await confirm(action);const route=page.getByTestId('native-swap-route');if(await route.count()===1&&await route.getAttribute('data-native-swap-busy')==='false'&&await page.locator('[role="dialog"]').count()===0)return;await pause(200);}while(Date.now()<until);need(false,'p8-ui-step-unknown');};
 const tap=async(id,label)=>{
  need(ACTIONS.has(id),'p8-ui-action-outside-case');current();
  const control=await unique(page.getByTestId(id));need(await control.isEnabled(),'p8-ui-control-unavailable');
  const backupRoute=id==='native-settlement-backup-prepare'?await unique(page.getByTestId('native-swap-route')):null;
  const before=backupRoute?await backupRoute.getAttribute('data-native-swap-revision'):null;
  if(footage)await footage.tap(label,control);else await control.click();
  await pause(100);await idle(undefined,id);
  if(await page.locator('[role="alert"]:visible').count()===0)return;
  if(backupRoute){
   current();
   const observation=await backupRoute.evaluate(route=>({
    case32:route.getAttribute('data-native-private-backup-case'),
    revision:route.getAttribute('data-native-swap-revision'),
    refusal:route.getAttribute('data-native-private-backup-refusal'),
   }));
   current();
   need(false,privateP8BackupRefusalCode(observation,review.offer.eventId32,before));
  }
  need(false,'p8-product-operation-refused');
 };
 const waitControl=async(id,{rearmRequester=false}={})=>{
  const until=Math.min(end,Date.now()+900000);let rearmed=false;
  do{
   current();await confirm();
   const node=page.getByTestId(id),count=await node.count();
   if(count===1&&await node.isVisible()&&await node.isEnabled())return;
   need(count<=1,'p8-ambiguous-peer-response');
   if(rearmRequester&&!rearmed){
    // The acknowledgement subscription may expire while stock accepts the bid.
    // Resume the existing requester history without resending its request.
    const listen=page.getByTestId('reverse-requester-listen');
    if(await listen.count()===1&&await listen.isVisible()&&await listen.isEnabled()){
     await tap('reverse-requester-listen','Listen for accepted swap response');
     rearmed=true;
    }
   }
   await pause(1000);
  }while(Date.now()<until);
  need(false,'p8-peer-message-unknown');
 };
 const startClip=async(label,{allowUnavailable=false}={})=>{
  need(!clip,'p8-clip-already-active');const out=join(review.out,label);mkdirSync(out,{mode:0o700});
  const restriction=nativeP2PCaptureRestriction(review.offer.eventId32,origin);
  let selected;
  try{selected=await awaitPublicCase(context,restriction,{deadline:Math.min(end,Date.now()+60000),stopped:()=>signal?.aborted??false});}
  catch(error){
   if(!allowUnavailable||!(error instanceof NativeRecordRefusal))throw error;
   current();
   writeFileSync(join(out,'capture-status.json'),canonicalBytes({schema:1,recorded:false,reason:'public-case-not-admitted'}),{mode:0o600,flag:'wx'});
   return;
  }
  need(selected===page,'p8-recorder-page-owner-changed');
  const {PageRecorder,WalletTimeline,WalletFootage,Canary}=footageTypes,canary=new Canary();canary.addLiteral(password);
  const timeline=new WalletTimeline(out,review.wallet,review.case32+'-'+label,true),bound=boundedTimeline(timeline),recorder=new PageRecorder(page,review.wallet,timeline,canary,restriction);recorder.start();
  clip={out,timeline,bound,recorder};footage=new WalletFootage(timeline,canary,()=>({page,recorder}));
 };
 const stopClip=async()=>{if(!clip)return;const old=clip;clip=null;footage=null;old.recorder.pause();await old.recorder.stop();old.timeline.close();need(!old.bound.status().exhausted,'p8-recording-bound-exhausted');clips.push(old);};
 const effect=async(action,id,label)=>{const ticket=journal.before(action,recovery());try{await tap(id,label);if(action==='fund-lock')minimum?.requireFunding();if(['msg4','msg5','wow-sweep'].includes(action)){const row=await unique(page.getByTestId('native-settlement-effect-'+action));need(['submitted','confirmed'].includes(await row.getAttribute('data-native-state'))&&await row.getAttribute('data-native-attempts')==='1'&&hex(await row.getAttribute('data-native-digest')),'p8-native-effect-outcome-unknown');}journal.outcome(ticket,'observed');}catch(error){journal.outcome(ticket,'unknown');throw error;}};
 const readMetadata=async()=>{const section=await unique(page.getByTestId('native-swap-settlement')),keys={session32:'data-native-session',graphDigest32:'data-native-graph',checkpointDigest32:'data-native-checkpoint',unsignedLockTxid:'data-native-lock-txid'},row={};for(const [key,attr]of Object.entries(keys)){row[key]=await section.getAttribute(attr);need(hex(row[key]),'p8-current-native-metadata-unavailable');}if(metadata)need(row.session32===metadata.session32&&row.graphDigest32===metadata.graphDigest32&&row.unsignedLockTxid===metadata.unsignedLockTxid,'p8-native-settlement-identity-changed');metadata=row;return row;};
 try{
  const timeout=PRIVATE_P8_READINESS_MS;
  current();
  await privateP8UiStep('browse-utxo',()=>page.getByTestId('native-pair-utxo').selectOption(scope.utxo,{timeout}));
  await privateP8UiStep('browse-privacy',()=>page.getByTestId('native-pair-privacy').selectOption(scope.privacy,{timeout}));
  await privateP8UiStep('browse-direction',()=>page.getByRole('button',{name:scope.privacyTicker+' for '+scope.utxoTicker,exact:true}).click({timeout}));
  const settings=page.getByTestId('reverse-browse-relays');
  await privateP8UiStep('browse-relay-settings',()=>settings.locator('xpath=ancestor::details').evaluate(node=>{node.open=true;},undefined,{timeout}));
  await privateP8UiStep('browse-relay-url',()=>settings.fill(review.relayUrls.join('\n'),{timeout}));
  await privateP8UiStep('browse-scan',()=>page.getByTestId('reverse-browse-scan').click({timeout}));
  const offer=page.locator('article[data-native-offer-digest="'+review.offer.digest32+'"][data-native-offer-event="'+review.offer.eventId32+'"][data-native-offer-id="'+review.offer.offerId28+'"][data-native-offer-sender="'+review.offer.sender33+'"]');
  await privateP8UiStep('browse-exact-offer',()=>offer.waitFor({timeout}));await unique(offer);
  await privateP8UiStep('browse-review-offer',()=>offer.getByRole('button',{name:'Review and take offer',exact:true}).click({timeout}));
  await privateP8UiStep('browse-review-confirmation',confirm);await idle();
  await startClip('01-request');await tap('reverse-requester-prepare-connect','Prepare swap connection');const request=journal.before('request',recovery());
  try{await tap('reverse-requester-publish-connect','Send swap connection');await tap('reverse-requester-listen','Listen for stock reply');await waitControl('reverse-requester-accept-ack');await tap('reverse-requester-accept-ack','Verify stock connection');await tap('reverse-requester-prepare-intent','Prepare exact swap request');await tap('reverse-requester-publish-intent','Send exact swap request');
   await page.getByTestId('native-ordinary-public-details').evaluate(node=>{node.open=true;});await page.getByTestId('native-ordinary-public-show').click();await idle();facts=validateActualAliceStockFacts(JSON.parse(await page.getByTestId('native-ordinary-public-json').inputValue()),review);writeFileSync(join(review.out,'actual-native-request.json'),canonicalBytes(facts),{mode:0o600,flag:'wx'});journal.outcome(request,'observed');
  }catch(error){journal.outcome(request,'unknown');throw error;}
  await footage.settled('Authenticated swap bid submitted');await stopClip();
  const factsSha256=hash(canonicalBytes(facts));
  const association=validateAssociation({
   schema:1,purpose:'alice-p8-exact-wire-association',case32:review.case32,
   controllerSourceCommit40:review.controllerSourceCommit40,clientSourceCommit40:review.clientSourceCommit40,
   nativeBuildSourceCommit40:review.nativeBuildSourceCommit40,nativeCanonicalSourceCommit40:review.nativeCanonicalSourceCommit40,
   factsSha256,createdAt:Date.now(),validUntil:review.validUntil,
   stockAcceptReviewSha256:review.stockAcceptReview.sha256,stockInspectReviewSha256:review.stockInspectReview.sha256,
  },review,factsSha256);
  writeFileSync(review.associationApproval,canonicalBytes(association),{mode:0o600,flag:'wx'});
  const accept=journal.before('stock-accept',recovery());try{await stock.accept(facts);journal.outcome(accept,'observed');}catch(error){journal.outcome(accept,'unknown');throw error;}
  await waitControl('reverse-requester-accept-reverse',{rearmRequester:true});await startClip('02-settlement');minimum?.beginGraph();await tap('reverse-requester-accept-reverse','Verify accepted swap response');minimum?.requireGraph();await tap('reverse-requester-take-handoff','Continue as UTXO payer');
  await tap('reverse-leader-'+review.catalogMode+'-catalog','Open reviewed recovery catalog');await tap('reverse-leader-materialize','Prepare genuine native graph');await tap('reverse-leader-publish-accept','Send swap leader response');await tap('reverse-leader-listen','Listen for recovery message');await waitForPrivateP8RecoveryReply({page,current,deadline:end});await tap('reverse-leader-prepare-recovery','Verify peer recovery message');await tap('reverse-leader-'+review.storeMode+'-store','Open reviewed settlement store');await page.getByTestId('reverse-leader-sweep-fee').fill((BigInt(review.feeCaps.privacySweepAtoms)/10n**BigInt(scope.privacyDecimals)).toString()+'.'+(BigInt(review.feeCaps.privacySweepAtoms)%10n**BigInt(scope.privacyDecimals)).toString().padStart(scope.privacyDecimals,'0'));await tap('reverse-leader-prepare-settlement','Prepare native settlement');await tap('reverse-leader-take-settlement','Review native settlement');await readMetadata();await tap('native-settlement-watch','Register native swap watch');await tap('native-settlement-backup-prepare','Prepare encrypted recovery backup');
  await privateWork(async()=>{const downloaded=page.waitForEvent('download');await page.getByTestId('native-settlement-backup-save').click();const download=await downloaded,path=join(review.out,'original-product-recovery.smkr');await download.saveAs(path);chmodSync(path,0o600);backup={path,sha256:hash(publicFile(path,coldRecovery?32*1024*1024:8*1024*1024))};const choosing=page.waitForEvent('filechooser');await page.getByTestId('native-settlement-backup-reopen').click();await (await choosing).setFiles(path);});await tap('native-settlement-backup-verify','Verify saved product recovery file');
  if(coldRecovery)await privateWork(async()=>{
    const {verifyOriginallyDownloadedCreatedFile}=await import('./native-p8-created-cold-challenge.mjs');
    await verifyOriginallyDownloadedCreatedFile({page,review,selected:coldRecovery,backup,password,current,readMetadata,signal});
  });
  if(coldRecovery){
    await idle();current();const fund=await unique(page.getByTestId('native-settlement-fund'));
    need(await fund.isEnabled()&&await page.locator('[role="alert"]:visible').count()===0,'p8-cold-original-funding-unavailable');
  }
  minimum?.beginFunding();fundingPending=!minimum;await effect('fund-lock','native-settlement-fund','Fund exact native UTXO lock');await footage.result('UTXO funding dispatched and recovery retained');await stopClip();
  // Long chain waits run without a recorder. Each later clip has its own clock.
  await startClip('03-funding-message',{allowUnavailable:true});await effect('msg4','native-settlement-msg4','Send native funding message');await footage?.settled('Funding message dispatched');await stopClip();
  const stockPrivacyLock=await stock.waitPrivacyLock(signal);
  await tap('native-settlement-discover-wow','Discover unverified privacy candidates');const candidates=page.locator('[data-testid^="native-settlement-wow-candidate-"]');need(await candidates.count()===1,'p8-deposit-candidate-not-unique');const candidateId=await candidates.getAttribute('data-testid'),transaction32=candidateId.slice('native-settlement-wow-candidate-'.length);need(hex(transaction32),'p8-deposit-candidate-identity');await candidates.click();
  await waitForPrivateP8Deposit({current,readMetadata,observe:()=>tap('native-settlement-observe-wow','Verify actual privacy deposit'),projection:async()=>{const row=await unique(page.getByTestId('native-p8-deposit-observation'));return JSON.parse(await row.inputValue());},refresh:()=>tap('native-settlement-refresh','Refresh native swap readiness'),wait:()=>pause(15000),deadline:end,transaction32});await startClip('04-deposit-release',{allowUnavailable:true});await effect('msg5','native-settlement-msg5','Send native release message');await footage?.settled('Release message dispatched');await stopClip();
  // Retire the original actor, preserving its genuine Ready row and backup.
  // Saved views remain uncaptured under the existing recorder restrictions.
  const privateStartedAt=Date.now();await page.getByRole('button',{name:'Saved swaps',exact:true}).click();await page.getByTestId('native-close-reverse').click();await confirm();await idle();await tap('native-recovery-refresh','Load authenticated saved recovery');
  const records=page.locator('[data-testid^="native-recovery-"]').filter({hasText:metadata.unsignedLockTxid});need(await records.count()===1,'p8-saved-funding-case-not-unique');const resume=records.locator('[data-testid^="native-recovery-p8-"]');await unique(resume);await resume.click();await confirm('native-recovery-p8-resume');await idle(undefined,'native-recovery-p8-resume');await readMetadata();
  const funding=page.getByTestId('native-settlement-fund');need(await funding.count()===0||!await funding.isEnabled(),'p8-funded-continuation-must-not-fund');
  let claim;do{current();await tap('native-p8-check-claim','Read actual native claim readiness');const row=page.getByTestId('native-p8-claim-public-json');if(await row.count()===1){claim=JSON.parse(await row.inputValue());need(claim.session32===metadata.session32&&claim.fundingTxid32===metadata.unsignedLockTxid&&claim.canFund===false&&claim.financialAuthority===false,'p8-same-owned-claim-required');if(claim.status==='ready'&&Number.isSafeInteger(claim.confirmations)&&claim.confirmations>=6)break;}await pause(15000);}while(Date.now()<end);
  need(claim?.status==='ready'&&claim.confirmations>=6,'p8-native-claim-readiness-unknown');
  await tap('native-settlement-prepare-sweep','Verify UTXO claim and prepare privacy sweep');await effect('wow-sweep','native-settlement-wow-sweep','Send genuine native privacy sweep');await readMetadata();
  let receipt;do{current();await tap('native-p8-check-recipient','Check actual native privacy recipient');const json=page.getByTestId('native-received-wow-public-json');if(await json.count()===1){receipt=JSON.parse(await json.inputValue());break;}await pause(15000);}while(Date.now()<end);
  const stockStatus=await stock.waitCompleted(signal);
  need(receipt,'p8-recipient-receipt-unknown');const completion=verifyAliceP8Completion({review,facts,metadata,claim,receipt,stock:stockStatus});writeFileSync(join(review.out,'verified-recipient-public.json'),canonicalBytes(receipt),{mode:0o600,flag:'wx'});writeFileSync(join(review.out,'completion.json'),canonicalBytes(completion),{mode:0o600,flag:'wx'});
  for(const value of clips)encodePublicObservation(value.out,value.timeline.data);
  const canary=new footageTypes.Canary();canary.addLiteral(password);
  const completedClip=await capturePrivateP8CompletedReceipt({page,context,origin,review,completion,receipt,stockStatus,assertCurrent:current,signal,footageTypes,canary});
  savePrivateP8StockViews({review,completion,privacyLock:stockPrivacyLock,completed:stockStatus});
  return {completion,clips:[...clips.map(value=>({directory:value.out,releaseQualified:false})),{directory:completedClip.out,releaseQualified:false}],withheldSavedContinuation:{from:privateStartedAt,until:Date.now(),recorded:false,reason:'normal-saved-recovery-is-private'},recovery:recovery()};
 }finally{await stopClip();password='';}
}
