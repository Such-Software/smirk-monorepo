/** Two fixed requester wallets and stock privacy-maker variants. Public evidence never mints signing authority. */
import {createHash} from 'node:crypto';
import {readFileSync,lstatSync,fstatSync,readSync,openSync,writeSync,fsyncSync,closeSync,constants} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,isAbsolute,join,resolve} from 'node:path';
export const PURPOSE='private-chrome-p8-two-pair-reverse-requester';
export function privateP8MachineSelection(root,review){
 const route=decodePublic(publicFile(join(root,'packages/e2e/scripts/native-p8-machine-selection.json'),4096));
 if(route===null)return null;
 exact(route,['pairId','case32','runnerSha256'],'p8-machine-selection-fields');
 need(typeof route.pairId==='string','p8-machine-selection');
 pairScope(route.pairId);
 need(hex(route.case32)&&hex(route.runnerSha256),'p8-machine-selection');
 if(route.pairId!==review.pairId)return null;
 need(route.case32===review.case32,'p8-machine-selection-case');
 return route;
}
export const PAIR_SCOPES=Object.freeze({
 'ltc-wow':Object.freeze({walletRole:'alice',utxo:'ltc',privacy:'wow',utxoTicker:'LTC',privacyTicker:'WOW',utxoDecimals:8,privacyDecimals:11,coinFrom:9,coinTo:3,direction:'WowForLtc',amounts:Object.freeze({utxoAtoms:'110000',privacyAtoms:'11000000000'}),feeCaps:Object.freeze({utxoFundingAtoms:'10000',privacyDepositAtoms:'2000000000',privacySweepAtoms:'2000000000'})}),
 'btc-xmr':Object.freeze({walletRole:'bob',utxo:'btc',privacy:'xmr',utxoTicker:'BTC',privacyTicker:'XMR',utxoDecimals:8,privacyDecimals:12,coinFrom:6,coinTo:2,direction:'XmrForBtc',amounts:Object.freeze({utxoAtoms:'100001',privacyAtoms:'1000000001'}),feeCaps:Object.freeze({utxoFundingAtoms:'10000',privacyDepositAtoms:'100000000',privacySweepAtoms:'100000000'})}),
});
// Compatibility names refer only to the original fixed LTC/WOW variant.
export const AMOUNTS=PAIR_SCOPES['ltc-wow'].amounts,FEE_CAPS=PAIR_SCOPES['ltc-wow'].feeCaps;
export const MINIMUM_LTC_CASE='a2f6af9e177824ad7657fe289f73eeb56c9a7a15905e3d2c5cc4eb8ac4a4edaf';
export function pairScope(pairId){need(Object.hasOwn(PAIR_SCOPES,pairId),'p8-pair-outside-reviewed-variants');return PAIR_SCOPES[pairId];}
export const STOCK=Object.freeze({source:'d9313b20fc131251b50a4cf1cbcabeefbb006656',version:'0.19.2',protocol:8,peer:'peer-a'});
export class P8Refusal extends Error {constructor(cause){super(cause);this.name='P8Refusal';}}
// Only known stock guard constants may cross the public UI pipe.
const stockFailureCodes = new Map([
 'private_p8_history_current_bid', 'private_p8_history_inventory', 'private_p8_history_pending_work',
 'private_p8_history_database', 'private_p8_history_database_changed', 'private_p8_history_database_journal',
 'private_p8_history_summary_changed', 'private_p8_history_related_rows_changed', 'private_p8_history_rows_changed',
 'private_p8_terminal_snapshot_rows', 'private_p8_terminal_retained_unsigned_row',
 'stock_reference_runtime_evidence_changed', 'owned_public_relays_changed', 'other_stock_work_present',
 'exclusive_maker_case_unknown', 'dedicated_wallet_locked_or_unknown', 'isolated_nostr_readiness_unknown',
 'wow_principal_and_fee_reserve_unavailable', 'wow_wallet_sync_unknown', 'wow_locked_balance_present',
 'exact_retained_publication_required', 'operation_already_attempted_never_replay', 'bid_role_mismatch',
 'bid_not_exact_received_or_accepted_state', 'bid_peer_pair_or_offer_mismatch', 'bid_amount_mismatch',
 'offer_peer_pair_or_identity_mismatch', 'offer_amount_mismatch', 'offer_role_or_state_mismatch',
 'modern_authenticated_bid_sender_required', 'stock_version_unknown', 'stock_network_unknown',
 'bid_review_declined', 'bid_review_expired', 'bid_review_evidence_refused',
 'invalid_public_integer', 'command_admission_expired', 'stock_reference_observation_expired',
].map(code => [code, 'p8-stock-' + code.replaceAll('_', '-')]));
const publicStockFailures = new Set(stockFailureCodes.values());
export function privateP8StockFailure(code) { return stockFailureCodes.get(code) ?? 'p8-stock-owner-unknown'; }
export function isPrivateP8StockFailure(code) { return publicStockFailures.has(code); }
export const need=(ok,cause)=>{if(!ok)throw new P8Refusal(cause);};
export const PRIVATE_P8_READINESS_MS=60_000;
export async function privateP8UiStep(stage,operation){
 try{return await operation();}
 catch(error){
  if(error instanceof P8Refusal)throw error;
  throw new P8Refusal('p8-'+stage+(error?.name==='TimeoutError'?'-timeout':'-failed'));
 }
}
export const hash=raw=>createHash('sha256').update(raw).digest('hex');
export function canonicalValue(value){
 if(Array.isArray(value))return '['+value.map(canonicalValue).join(',')+']';
 if(value&&typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalValue(value[key])).join(',')+'}';
 return JSON.stringify(value);
}
export const canonicalBytes=value=>Buffer.from(canonicalValue(value)+'\n');
export function exact(value,keys,cause){need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join('|')===[...keys].sort().join('|'),cause);}
export const hex=(value,n=64)=>typeof value==='string'&&new RegExp('^(?!0{'+n+'}$)[0-9a-f]{'+n+'}$').test(value);
const boundRuntimeReviews=new WeakSet();
export const isBoundRuntimeReview=value=>value&&typeof value==='object'&&boundRuntimeReviews.has(value);
export function publicFile(path,maximum=262144){
 need(typeof path==='string'&&isAbsolute(path)&&resolve(path)===path,'p8-public-path');
 for(let parent=dirname(path);;parent=dirname(parent)){
  const stat=lstatSync(parent);need(stat.isDirectory()&&!stat.isSymbolicLink()&&(!(stat.mode&0o022)||['/tmp','/private/tmp'].includes(parent)&&stat.uid===0&&(stat.mode&0o1000)),'p8-public-parent');
  if(parent===dirname(parent))break;
 }
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const before=fstatSync(fd,{bigint:true});need(before.isFile()&&before.nlink===1n&&before.uid===BigInt(process.getuid())&&!(before.mode&0o022n)&&before.size>0n&&before.size<=BigInt(maximum),'p8-public-file');
  const buffer=Buffer.alloc(Number(before.size)+1);let total=0;
  while(total<buffer.length){const count=readSync(fd,buffer,total,buffer.length-total,null);if(!count)break;total+=count;}
  const after=fstatSync(fd,{bigint:true}),named=lstatSync(path,{bigint:true});need(total===Number(before.size)&&['dev','ino','size','mtimeNs','ctimeNs'].every(key=>before[key]===after[key]&&before[key]===named[key]),'p8-public-file-changed');return buffer.subarray(0,total);
 }finally{closeSync(fd);}
}
export function decodePublic(raw){
 need(Buffer.isBuffer(raw)&&raw.length<=262144,'p8-public-json-bound');
 let value;try{value=JSON.parse(raw.toString('utf8'));}catch{throw new P8Refusal('p8-public-json');}
 need(canonicalBytes(value).equals(raw),'p8-public-json-canonical');return value;
}
export function validatePolicy(value){
 need(value!==null,'p8-source-closed');
 exact(value,['schema','purpose','pairId','custody','amounts','feeCaps','case32','profileIdentitySha256','runtimeSha256','assetsSha256','chromiumSha256','nativeBuildSourceCommit40','nativeCanonicalSourceCommit40','clientSourceCommit40','artifactSha256','activationReviewSha256','walletFingerprint','extensionId','candidateEvidenceSha256','nativeTuple','backend','relayUrls','custodyConsumerSha256','stockOwnerSha256','campaignDirectory','campaign','oldIntentIds'],'p8-policy-fields');
 need(hex(value.nativeBuildSourceCommit40,40)&&hex(value.nativeCanonicalSourceCommit40,40)&&hex(value.clientSourceCommit40,40),'p8-policy-source-identities');
 const scope=pairScope(value.pairId);
 exact(value.custody,['walletRole','profile','ownerDirectory'],'p8-policy-custody-fields');
 need(value.custody.walletRole===scope.walletRole,'p8-policy-wallet-role');
 for(const key of ['profile','ownerDirectory'])need(typeof value.custody[key]==='string'&&value.custody[key].startsWith('/home/jw/Build/')&&value.custody[key].length<=4096&&!/[\x00-\x1f\x7f]/.test(value.custody[key])&&resolve(value.custody[key])===value.custody[key],'p8-policy-custody-path');
 need(!overlap(value.custody.profile,value.custody.ownerDirectory),'p8-policy-custody-overlap');
 const minimum=value.case32===MINIMUM_LTC_CASE;
 if(minimum)need(value.pairId==='ltc-wow'&&value.feeCaps?.utxoFundingAtoms==='2500'
  &&value.feeCaps.privacyDepositAtoms==='2000000000'&&value.feeCaps.privacySweepAtoms==='2000000000','p8-minimum-policy');
 const amounts=minimum?{utxoAtoms:'100001',privacyAtoms:'10000100000'}:scope.amounts;
 need(canonicalValue(value.amounts)===canonicalValue(amounts),'p8-policy-principals');
 exact(value.feeCaps,Object.keys(scope.feeCaps),'p8-policy-fee-caps');
 for(const key of Object.keys(scope.feeCaps))need(typeof value.feeCaps[key]==='string'&&/^[1-9][0-9]{0,19}$/.test(value.feeCaps[key])&&BigInt(value.feeCaps[key])<=BigInt(scope.feeCaps[key]),'p8-policy-fee-ceiling');
 need(value.schema===1&&value.purpose===PURPOSE&&/^[a-p]{32}$/.test(value.extensionId),'p8-policy-scope');
 for(const key of ['case32','profileIdentitySha256','runtimeSha256','assetsSha256','chromiumSha256','artifactSha256','activationReviewSha256','walletFingerprint','candidateEvidenceSha256','custodyConsumerSha256','stockOwnerSha256'])need(hex(value[key]),'p8-policy-digest');
 exact(value.nativeTuple,['nativeInputsDigest32','productWasmDigest32','productGlueDigest32','walletWasmDigest32','algorithmId'],'p8-policy-native-tuple');
 need(value.nativeTuple.algorithmId===`BasicSwap/${scope.utxoTicker}-${scope.privacyTicker}/reverse-settlement/v1`&&Object.entries(value.nativeTuple).every(([key,digest])=>key==='algorithmId'||hex(digest)),'p8-policy-native-source');
 need(typeof value.backend==='string'&&value.backend.length<=2048,'p8-policy-backend');
 const backend=new URL(value.backend);need(backend.protocol==='https:'&&!backend.username&&!backend.password&&!backend.search&&!backend.hash&&backend.href===value.backend,'p8-policy-backend');
 need(Array.isArray(value.relayUrls)&&value.relayUrls.length>0&&value.relayUrls.length<=3&&new Set(value.relayUrls).size===value.relayUrls.length,'p8-policy-relays');
 for(const item of value.relayUrls){need(typeof item==='string'&&item.length<=2048,'p8-policy-relay');const url=new URL(item);need(url.href===item&&!url.username&&!url.password&&!url.search&&!url.hash&&(url.protocol==='wss:'||url.protocol==='ws:'&&['127.0.0.1','[::1]'].includes(url.hostname)),'p8-policy-relay');}
 need(typeof value.campaignDirectory==='string'&&isAbsolute(value.campaignDirectory)&&value.campaignDirectory.length<=4096&&resolve(value.campaignDirectory)===value.campaignDirectory,'p8-policy-campaign-path');
 exact(value.campaign,['campaignId','reviewDigest','network','caps'],'p8-policy-campaign');exact(value.campaign.caps,[scope.utxoTicker,scope.privacyTicker],'p8-policy-campaign-caps');
 need(typeof value.campaign.campaignId==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value.campaign.campaignId)&&hex(value.campaign.reviewDigest)&&value.campaign.network==='mainnet'&&Object.values(value.campaign.caps).every(amount=>typeof amount==='string'&&/^[1-9][0-9]{0,19}$/.test(amount)&&BigInt(amount)<=0xffffffffffffffffn),'p8-policy-campaign');
 need(Array.isArray(value.oldIntentIds)&&value.oldIntentIds.length<=64&&new Set(value.oldIntentIds).size===value.oldIntentIds.length&&value.oldIntentIds.every(id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(id)),'p8-policy-old-intents');
 return value;
}
// Both entries remain source-selected. Runtime data cannot substitute a wallet or reuse another case.
const overlap=(a,b)=>a===b||a.startsWith(b+'/')||b.startsWith(a+'/');
export function validatePrivateP8PolicyTable(table){
 exact(table,['ltc-wow','btc-xmr'],'p8-source-pair-table');
 for(const [pair,value] of Object.entries(table))if(value!==null){validatePolicy(value);need(value.pairId===pair,'p8-source-pair-binding');}
 const a=table['ltc-wow'],b=table['btc-xmr'];
 if(a&&b){
  for(const field of ['case32','walletFingerprint','profileIdentitySha256'])need(a[field]!==b[field],'p8-source-case-or-wallet-reused');
  for(const left of [a.custody.profile,a.custody.ownerDirectory,a.campaignDirectory])for(const right of [b.custody.profile,b.custody.ownerDirectory,b.campaignDirectory])need(!overlap(left,right),'p8-source-private-roots-overlap');
 }
 return table;
}
/** The source-selected scope is authority; a runtime hash binds fresh data only.
 * As in the owning stock CLI, the lead reviews --review/--expect-review bytes.
 * This reader cannot replace the stock owner's actual ledger/history checks. */
export function readBoundRuntime(reviewPath,expectedSha256,policy,source,now=Date.now()){
 validatePolicy(policy);
 const raw=publicFile(reviewPath);need(hex(expectedSha256)&&hash(raw)===expectedSha256,'p8-initial-review-changed');
 const value=validateRuntimeReview(decodePublic(raw),policy,source,now);
 const freeze=value=>{if(value&&typeof value==='object'){for(const child of Object.values(value))freeze(child);Object.freeze(value);}return value;};
 freeze(value);boundRuntimeReviews.add(value);return value;
}
export function validateRuntimeReview(value,policy,source,now=Date.now()){
 validatePolicy(policy);
 exact(value,['schema','purpose','pairId','mode','case32','createdAt','validUntil','controllerSourceCommit40','clientSourceCommit40','nativeBuildSourceCommit40','nativeCanonicalSourceCommit40','artifactSha256','artifactDirectory','profile','out','wallet','walletFingerprint','extensionId','nativeTuple','amounts','feeCaps','backend','relayUrls','stockReference','offer','campaign','associationApproval','stockAcceptReview','stockInspectReview','catalogMode','storeMode','remoteSourceDirectory','remoteReviewPath'],'p8-runtime-fields');
 need(['assess','run'].includes(value.mode),'p8-runtime-mode');
 need(value.schema===1&&value.purpose===PURPOSE&&value.pairId===policy.pairId&&value.wallet===pairScope(policy.pairId).walletRole&&value.profile===policy.custody.profile&&value.walletFingerprint===policy.walletFingerprint&&value.extensionId===policy.extensionId
  &&value.controllerSourceCommit40===source&&hex(source,40)&&value.clientSourceCommit40===policy.clientSourceCommit40&&value.nativeBuildSourceCommit40===policy.nativeBuildSourceCommit40&&value.nativeCanonicalSourceCommit40===policy.nativeCanonicalSourceCommit40&&value.artifactSha256===policy.artifactSha256&&value.case32===policy.case32&&hex(value.case32)&&hex(value.artifactSha256),'p8-runtime-identity');
 need(Number.isSafeInteger(value.createdAt)&&Number.isSafeInteger(value.validUntil)&&value.createdAt<=now&&now<value.validUntil&&value.validUntil-value.createdAt<=86400000,'p8-runtime-24h-window');
 need(canonicalValue(value.nativeTuple)===canonicalValue(policy.nativeTuple)&&canonicalValue(value.amounts)===canonicalValue(policy.amounts)&&canonicalValue(value.feeCaps)===canonicalValue(policy.feeCaps),'p8-runtime-economics-or-source');
 need(value.backend===policy.backend&&canonicalValue(value.relayUrls)===canonicalValue(policy.relayUrls),'p8-runtime-network-binding');
 need(['open','enroll'].includes(value.catalogMode)&&['open','enroll'].includes(value.storeMode),'p8-explicit-recovery-enrollment-mode');
 for(const name of ['artifactDirectory','profile','out','remoteReviewPath'])need(typeof value[name]==='string'&&value[name].startsWith('/home/jw/Build/')&&resolve(value[name])===value[name],'p8-runtime-path');
 need(typeof value.remoteSourceDirectory==='string'&&value.remoteSourceDirectory.startsWith('/home/jw/src/')&&resolve(value.remoteSourceDirectory)===value.remoteSourceDirectory&&!/[\x00-\x20\x7f]/.test(value.remoteSourceDirectory),'p8-remote-source-path');
 need(value.profile!==value.out&&!value.profile.startsWith(value.out+'/')&&!value.out.startsWith(value.profile+'/')&&value.artifactDirectory!==value.profile&&value.artifactDirectory!==value.out,'p8-runtime-root-overlap');
 need(canonicalValue(value.campaign)===canonicalValue(policy.campaign),'p8-runtime-original-campaign');
 if(value.mode==='assess'){need(['offer','stockReference','stockAcceptReview','stockInspectReview','associationApproval'].every(key=>value[key]===null),'p8-assessment-cannot-carry-stock-or-effect-scope');return value;}
 need(value.associationApproval===join(value.out,'stock-association.json'),'p8-stock-association-path');
 for(const name of ['stockAcceptReview','stockInspectReview']){exact(value[name],['path','sha256'],'p8-stock-review-fields');need(typeof value[name].path==='string'&&isAbsolute(value[name].path)&&resolve(value[name].path)===value[name].path&&hex(value[name].sha256),'p8-stock-review-reference');}
 exact(value.stockReference,['source','version','protocol','peer','observedAt','validUntil','receiptPath','receiptSha256'],'p8-stock-reference-fields');
 need(Object.entries(STOCK).every(([key,item])=>value.stockReference[key]===item)&&hex(value.stockReference.receiptSha256)
  &&Number.isSafeInteger(value.stockReference.observedAt)&&value.stockReference.observedAt<=Math.floor(now/1000)
  &&Number.isSafeInteger(value.stockReference.validUntil)&&Math.floor(now/1000)<value.stockReference.validUntil
  &&value.stockReference.validUntil-value.stockReference.observedAt<=86400,'p8-fresh-modern-stock-required');
 exact(value.offer,['eventId32','digest32','offerId28','sender33','validUntil'],'p8-offer-fields');
 need(hex(value.offer.eventId32)&&hex(value.offer.digest32)&&hex(value.offer.offerId28,56)&&/^(02|03)[0-9a-f]{64}$/.test(value.offer.sender33)
  &&Number.isSafeInteger(value.offer.validUntil)&&Math.floor(now/1000)<value.offer.validUntil,'p8-exact-fresh-offer');
 // No runtime JSON reconciliation label is admitted. The original stock owner
 // reads actual reservations and strict completed/retired evidence before accept.
 return value;
}
export function validateAssociation(value,review,factsSha256,now=Date.now()){
 exact(value,['schema','purpose','case32','controllerSourceCommit40','clientSourceCommit40','nativeBuildSourceCommit40','nativeCanonicalSourceCommit40','factsSha256','createdAt','validUntil','stockAcceptReviewSha256','stockInspectReviewSha256'],'p8-association-fields');
 need(value.schema===1&&value.purpose==='alice-p8-exact-wire-association'&&value.case32===review.case32&&value.controllerSourceCommit40===review.controllerSourceCommit40&&value.clientSourceCommit40===review.clientSourceCommit40&&value.nativeBuildSourceCommit40===review.nativeBuildSourceCommit40&&value.nativeCanonicalSourceCommit40===review.nativeCanonicalSourceCommit40
  &&value.factsSha256===factsSha256&&value.stockAcceptReviewSha256===review.stockAcceptReview.sha256&&value.stockInspectReviewSha256===review.stockInspectReview.sha256,'p8-association-binding');
 need(Number.isSafeInteger(value.createdAt)&&value.createdAt<=now&&Number.isSafeInteger(value.validUntil)&&now<value.validUntil&&value.validUntil<=review.validUntil,'p8-association-expired');
 return value;
}
// The signed offer expires before the immutable stock controller for this case.
export function minimumLtcCaptureCeiling(review){
 const ceiling=1795651023000;
 need(review.pairId==='ltc-wow'&&review.case32===MINIMUM_LTC_CASE&&review.stockReference.validUntil===1795654325
  &&review.stockReference.receiptSha256==='32a4f3fce7b749b5f539361f22413c84c2a0212e30077029b0175dadddd9a892'
  &&review.offer.validUntil===ceiling/1000&&review.offer.digest32==='75190d73430507a3d56b299cc78c888b92a2918330420f9c42f6a1599bb33e33'
  &&review.offer.eventId32==='b99cdc1887eb340a38b4593e61f3886e9254ec3bf730be15b38b96b9abdd34ea'
  &&Number.isSafeInteger(review.validUntil)&&review.validUntil>0&&review.validUntil<=ceiling,'p8-exact-minimum-offer-lifetime');
 return ceiling;
}
/** The capture selector binds the independently reviewed signed offer and stock inputs. */
export function requirePrivateP8ExactCase(review,policy,scope){
 const {walletRole}=pairScope(review.pairId);
 need(scope&&Object.isFrozen(scope)&&hash(canonicalBytes(scope))===policy.activationReviewSha256&&
  scope.schema===1&&scope.kind===`private-${walletRole}-${review.pairId}-qualification-scope`&&review.wallet===walletRole&&
  scope.case32===review.case32&&scope.clientSourceCommit40===review.clientSourceCommit40&&scope.artifactSha256===review.artifactSha256&&
  scope.profileIdentitySha256===policy.profileIdentitySha256&&scope.runtimeSha256===policy.runtimeSha256&&
  canonicalValue(scope.publishedOffer)===canonicalValue(review.offer)&&
  scope.stockAcceptReviewSha256===review.stockAcceptReview.sha256&&scope.stockObservationSha256===review.stockReference.receiptSha256&&
  scope.stockObservationSha256===review.stockInspectReview.sha256&&
  scope.fundingPrincipalAtoms===review.amounts.utxoAtoms&&scope.privacyPrincipalAtoms===review.amounts.privacyAtoms&&
  scope.utxoFeeCeilingAtoms===review.feeCaps.utxoFundingAtoms&&scope.privacyFeeCeilingAtoms===review.feeCaps.privacySweepAtoms,
  'p8-exact-funded-case-changed');
 if(review.pairId==='btc-xmr'){
  need(hex(scope.storageModeReceiptSha256)&&scope.catalogMode===review.catalogMode&&scope.storeMode===review.storeMode,
   'p8-exact-bob-storage-mode-changed');
 }
 if(review.case32==='c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b'){
  // The signed relay expiry is observational. The original stock decision controls funding time.
  need(review.pairId==='ltc-wow'&&scope.runtimeCeilingMs===1795590713000&&review.offer.validUntil===1795590715
   &&review.offer.digest32==='216563a36fbc471fd3318427e2c1c667a58e4db59d8311db4c9a86c5612962c8'
   &&Number.isSafeInteger(review.validUntil)&&review.validUntil<=scope.runtimeCeilingMs,'p8-exact-funded-runtime-ceiling');
 }else if(review.case32===MINIMUM_LTC_CASE){
  need(scope.runtimeCeilingMs===minimumLtcCaptureCeiling(review),'p8-exact-funded-runtime-ceiling');
 }else if(Object.hasOwn(scope,'runtimeCeilingMs')){
  const ceiling=scope.runtimeCeilingMs;
  // The signed offer keeps its observed expiry. The earlier stock approval remains the clock authority.
  need(review.pairId==='ltc-wow'&&Number.isSafeInteger(ceiling)&&ceiling===review.stockReference.validUntil*1000
   &&review.offer.validUntil*1000===ceiling+1000&&review.validUntil<=ceiling,'p8-exact-funded-runtime-ceiling');
 }
}
/** Public recovery identity retained before an effect. Encrypted product backups
 * stay in their original private file; their plaintext is never copied here. */
export function validateRecoveryIdentity(value){
 exact(value,['pairId','controllerSourceCommit40','clientSourceCommit40','nativeBuildSourceCommit40','nativeCanonicalSourceCommit40','artifactSha256','profile','walletFingerprint','nativeCase32','session32','graphDigest32','fundingTxid32','offerId28','bidId28','backup'],'p8-recovery-fields');
 pairScope(value.pairId);
 need(hex(value.controllerSourceCommit40,40)&&hex(value.clientSourceCommit40,40)&&hex(value.nativeBuildSourceCommit40,40)&&hex(value.nativeCanonicalSourceCommit40,40)&&hex(value.artifactSha256)&&hex(value.walletFingerprint)&&hex(value.offerId28,56),'p8-recovery-source');
 for(const key of ['nativeCase32','session32','graphDigest32','fundingTxid32'])need(value[key]===null||hex(value[key]),'p8-recovery-native-identity');
 need(value.bidId28===null||hex(value.bidId28,56),'p8-recovery-bid');
 need(typeof value.profile==='string'&&value.profile.length<=4096&&isAbsolute(value.profile)&&resolve(value.profile)===value.profile,'p8-recovery-profile');
 if(value.backup!==null){exact(value.backup,['path','sha256'],'p8-recovery-backup-fields');need(isAbsolute(value.backup.path)&&resolve(value.backup.path)===value.backup.path&&hex(value.backup.sha256),'p8-recovery-backup');}
 return value;
}
function writeNewPublic(path,value){
 const bytes=canonicalBytes(value),fd=openSync(path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
 try{let total=0;while(total<bytes.length)total+=writeSync(fd,bytes,total,bytes.length-total);fsyncSync(fd);}finally{closeSync(fd);}
 const parent=openSync(dirname(path),constants.O_RDONLY|constants.O_DIRECTORY);try{fsyncSync(parent);}finally{closeSync(parent);}
 need(hash(publicFile(path))===hash(bytes),'p8-journal-write-changed');
}
/** One attempt per effect. Unknown retains the real profile, product backup and
 * exact identities for the product's normal saved recovery route. No replay. */
export function createEffectJournal(directory,case32){
 need(hex(case32),'p8-journal-case');
 const initial=lstatSync(directory,{bigint:true});need(initial.isDirectory()&&!initial.isSymbolicLink()&&initial.uid===BigInt(process.getuid())&&(initial.mode&0o777n)===0o700n,'p8-journal-directory');
 const current=()=>{const next=lstatSync(directory,{bigint:true});need(['dev','ino','uid','mode'].every(key=>initial[key]===next[key]),'p8-journal-directory-changed');};
 const attempts=new WeakMap();
 return Object.freeze({before(action,recovery){
  need(['request','stock-accept','fund-lock','msg4','msg5','wow-sweep'].includes(action),'p8-effect-outside-case');current();validateRecoveryIdentity(recovery);
  const captured=decodePublic(canonicalBytes(recovery));if(captured.backup)Object.freeze(captured.backup);Object.freeze(captured);
  const file=join(directory,action+'.intent.json');
  writeNewPublic(file,{schema:1,purpose:PURPOSE,case32,action,attempted:true,recovery:captured});
  const ticket=Object.freeze({action,intentPath:file,recovery:captured});attempts.set(ticket,{action,recovery:captured});return ticket;
 },outcome(ticket,state){
  const row=attempts.get(ticket);need(row&&['observed','unknown'].includes(state),'p8-effect-outcome');current();
  // observed is a UI/owner response, never a chain or recipient verdict.
  writeNewPublic(join(directory,row.action+'.result.json'),{schema:1,purpose:PURPOSE,case32,action:row.action,state,settlementVerified:false,releaseQualified:false,recovery:row.recovery,normalProductRecoveryRequired:state==='unknown',blindReplayAllowed:false});
  attempts.delete(ticket);
 }});
}
