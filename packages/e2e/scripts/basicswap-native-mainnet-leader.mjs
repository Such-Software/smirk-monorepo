/** Fixed Mac stock peer-b owner. Public records and pipe messages are not bearer grants. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawn,execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MainnetCampaignBudget, verifyCampaignBaseline } from '../fixtures/basicswap-mainnet-budget.mjs';
import {decodePublicStockJson,publicStockCause,validatePublicStockPlan,reservePublicStockExposure,checkPublicStockExposure,verifyPublicStockIntent,verifyPublicStockCustodyProof,validatePublicStockInventory,verifyPublicStockInventoryResult,validatePublicStockCredit,verifyPublicStockCreditResult,compareForwardFollowerClaim,selectPublicStockCompletedHistory,verifyPublicStockCompletedBudget,verifyPublicStockCompletedCustodyProof,decodeReviewedStockEvidence,nativePrechargeRows,isPrivateP8Precharge,checkNativePrechargeCapacity,nativePrechargePresent,verifyNativePrecharge,publicStockPair,provePrivateP8RefundedStockCase,provePrivateP8UnfundedStockCase,verifyFailedDebianStockPredecessor} from './basicswap-public-stock-budget.mjs';
import {provePrivateP8RetainedC09,inspectPrivateP8Ac2Checkpoint,readPrivateP8RetainedAc2,provePrivateP8RetainedAc2,readPrivateP8RetainedC8,provePrivateP8RetainedC8,publicStockCaseBinding,publicStockCanonical} from './basicswap-public-stock-budget.mjs';
import {btcSuccessorAccountingCause,btcSuccessorReferences,inspectBtcSuccessorBook,verifyBtcSuccessorAccounting} from './basicswap-btc-successor-accounting.mjs';

// Only a separately reviewed source selection can replace this. No environment override.
const ADMISSION = null;

// Separate ordinary scope; no case or offer identity is inferred from prior success.
const PUBLIC_ADMISSION = null;
// Explicitly reviewed accounting only; it never grants a native signing action.
const PUBLIC_NATIVE_PRECHARGE_ADMISSION = null;
// Case identity for the independent BTC-only accounting selection. No caller override.
const BTC_ACCOUNTING_SUCCESSOR_CASE = '9356bbb2956ec6903f0cd52866dbe826de0e1d7787a953d5025045b3b2816aa4';
const BTC_RETAINED_PUBLICATION_CASE = 'be7ead09492658fa47955cc8d5b8cf063e170645a6d2bbb2b142873eb9ee046f';
// Separate, read-only stock credit evidence; never an operation admission.
const PUBLIC_CREDIT_ADMISSION = null;
// Exact finite successor baselines only; history never releases cumulative charges.
const PUBLIC_COMPLETED_HISTORY_ADMISSION = null;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CHILD = path.join(ROOT, 'scripts/control-basicswap-stock-taker.py');
const HIDDEN_READER = path.join(ROOT, 'scripts/stock-hidden-tty-reader.py');
const HIDDEN_READER_SHA = '9cd95c9c076f25bf4abccc028c3fb4dd4d3efc7fcfc7a22fe0c1d4daf2893697';
const HASH = /^[0-9a-f]{64}$/;
const CAPS = Object.freeze({ LTC: '10000000', WOW: '100000000000000' });
const HISTORY = Object.freeze({ LTC: 1402000n, WOW: 1402000000000n });
const MAX = (1n << 64n) - 1n;
const failures = new WeakMap();
const retirementRecords = new WeakMap();
const readerDiagnostics = new WeakMap();
const terminalCleanupUnknown = new WeakSet();
const readerCauses = new Set(['stock_hidden_arguments','stock_hidden_core_limit_failed','stock_hidden_input_bound','stock_hidden_input_canceled','stock_hidden_input_empty','stock_hidden_input_timeout','stock_hidden_input_unavailable','stock_hidden_input_utf8','stock_hidden_output_failed','stock_hidden_output_timeout','stock_hidden_reader_failure','stock_hidden_signal_restore_unknown','stock_hidden_tty_flush_unknown','stock_hidden_tty_restore_unknown','stock_hidden_tty_unavailable','stock_private_auth_channel_required']);
const readerCleanupCauses = new Set(['stock_hidden_tty_flush_unknown','stock_hidden_tty_restore_unknown','stock_hidden_signal_restore_unknown']);
export function readerDiagnostic(raw) {
 try {
  need(raw.length<=2048,'stock-hidden-diagnostic-invalid');const value=JSON.parse(raw.toString('utf8'));
  exact(value,['schema','kind','cause','nativeErrno','cleanupFailed','cleanup']);
  const errno=n=>n===null||(Number.isSafeInteger(n)&&n>=0&&n<=65535);
  need(value.schema===1&&value.kind==='stock-hidden-input-refused'&&readerCauses.has(value.cause)&&errno(value.nativeErrno)&&typeof value.cleanupFailed==='boolean'&&Array.isArray(value.cleanup)&&value.cleanup.length<=3&&value.cleanupFailed===(value.cleanup.length>0),'stock-hidden-diagnostic-invalid');
  for(const item of value.cleanup){exact(item,['cause','nativeErrno']);need(readerCleanupCauses.has(item.cause)&&errno(item.nativeErrno),'stock-hidden-diagnostic-invalid');}
  return value;
 } catch {return null;}
}
const retainedOwners = new Set();
function refuse(code) { const error = new Error('Fixed stock owner refused'); failures.set(error, code); throw error; }
export function stockOperatorCause(value) { return failures.get(value) ?? publicStockCause(value) ?? btcSuccessorAccountingCause(value) ?? retirementRecords.get(value)?.cause ?? 'underlying-cause-withheld'; }
export function stockOperatorDiagnostic(value) { const record=retirementRecords.get(value),reader=readerDiagnostics.get(value);return record ? Object.freeze({cause:record.cause,primaryCaught:record.primaryCaught,cleanupFailed:record.cleanup.length>0||record.childCleanupFailed===true||reader?.cleanupFailed===true||terminalCleanupUnknown.has(value),childCleanupFailed:record.childCleanupFailed,retirementKnown:!record.unknown,...(reader?{readerDiagnostic:reader}:{})}) : Object.freeze({cause:stockOperatorCause(value),primaryCaught:true,cleanupFailed:reader?.cleanupFailed===true||terminalCleanupUnknown.has(value),retirementKnown:true,...(reader?{readerDiagnostic:reader}:{})}); }
function retired(primaryCaught,primary,cleanup,unknown=false,childCleanupFailed=retirementRecords.get(primary)?.childCleanupFailed??null) { const error=new AggregateError([...(primaryCaught?[primary]:[]),...cleanup],'Fixed stock retirement');retirementRecords.set(error,{primaryCaught,primary,cleanup,unknown,childCleanupFailed,cause:primaryCaught?stockOperatorCause(primary):stockOperatorCause(cleanup[0])});const reader=readerDiagnostics.get(primary);if(reader)readerDiagnostics.set(error,reader);if(terminalCleanupUnknown.has(primary))terminalCleanupUnknown.add(error);return error; }
function need(value, code) { if (!value) refuse(code); }
function exact(value, keys) {
  need(value !== null && typeof value === 'object' && !Array.isArray(value), 'record-shape');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  need([Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(descriptors).length === keys.length
    && keys.every(key => Object.hasOwn(descriptors, key) && Object.hasOwn(descriptors[key], 'value')), 'record-fields');
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value !== null && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function same(a, b) { return stable(a) === stable(b); }
function atomic(value) { need(typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value), 'atomic-shape'); const n = BigInt(value); need(n <= MAX, 'atomic-bound'); return n; }
function intent(value) {
  exact(value, ['intentId','caseId','asset','amount','maxSourceFee','sourceWalletScope','backend','targetIdentity']);
  for (const key of ['intentId','caseId','sourceWalletScope','backend','targetIdentity']) need(typeof value[key] === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value[key]), 'intent-identity');
  need(Object.hasOwn(CAPS, value.asset) && atomic(value.amount) > 0n && atomic(value.amount) + atomic(value.maxSourceFee) <= MAX, 'intent-amount');
  return value;
}
/** Readonly comparison only. The caller of this pure verifier receives no live owner. */
export function verifyStockBudgetBinding(review, publicCase, allocationBytes, checkpoint, exported, actual) {
  exact(review.budget_scope, ['campaign','intents']); const campaign = review.budget_scope.campaign;
  exact(campaign, ['campaignId','reviewDigest','network','caps']); exact(campaign.caps, ['LTC','WOW']);
  need(campaign.network === 'mainnet' && same(campaign.caps, CAPS) && HASH.test(campaign.reviewDigest) && campaign.reviewDigest === publicCase.campaign32, 'campaign-binding');
  need(typeof publicCase.case32 === 'string' && HASH.test(publicCase.case32) && hash(allocationBytes) === publicCase.allocationDigest32
    && review.allocation.sha256 === publicCase.allocationDigest32, 'allocation-binding');
  exact(checkpoint, ['version','campaign','reservations']);
  for (const snapshot of [exported, actual]) {
    exact(snapshot, ['version','campaign','reservations','cumulativeReserved','sendPermission','chainConfirmation']);
    need(snapshot.version === 1 && snapshot.sendPermission === false && snapshot.chainConfirmation === 'unknown'
      && same(snapshot.campaign, campaign) && same(snapshot.reservations, checkpoint.reservations), 'complete-snapshot-binding');
  }
  need(checkpoint.version === 1 && same(checkpoint.campaign, campaign) && Array.isArray(checkpoint.reservations)
    && checkpoint.reservations.length >= 4 && checkpoint.reservations.length <= 64, 'checkpoint-binding');
  const totals = { LTC: 0n, WOW: 0n }, historical = { LTC: 0n, WOW: 0n }, own = {}, seen = new Set();
  for (const row of checkpoint.reservations) {
    exact(row, ['intent','reportedTransactionId']); const selected = intent(row.intent);
    need(!seen.has(selected.intentId) && (row.reportedTransactionId === null || typeof row.reportedTransactionId === 'string' && HASH.test(row.reportedTransactionId)), 'reservation-identity'); seen.add(selected.intentId);
    const amount = atomic(selected.amount) + atomic(selected.maxSourceFee); totals[selected.asset] += amount;
    need(totals[selected.asset] <= MAX, 'totals-overflow');
    if (selected.caseId === publicCase.case32) { need(!own[selected.asset] && row.reportedTransactionId === null, 'current-case-not-fresh'); own[selected.asset] = row; }
    else historical[selected.asset] += amount;
  }
  const publicTotals = Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, String(value)]));
  need(Object.keys(own).length === 2 && Object.keys(CAPS).every(asset => own[asset] && historical[asset] >= HISTORY[asset] && totals[asset] <= BigInt(CAPS[asset])), 'history-or-caps');
  need(same(actual.cumulativeReserved, publicTotals) && same(exported.cumulativeReserved, publicTotals), 'complete-totals');
  need(Array.isArray(review.budget_scope.intents) && review.budget_scope.intents.length === 2
    && new Set(review.budget_scope.intents.map(value => intent(value).asset)).size === 2
    && review.budget_scope.intents.every(value => same(own[value.asset].intent, value)), 'requested-intents');
  need(own.LTC.intent.amount === publicCase.proposal.amount_from && own.WOW.intent.amount === publicCase.proposal.amount_to, 'principal-binding');
  const allocation = JSON.parse(allocationBytes.toString('utf8'));
  exact(allocation, ['status','reservationPersisted','reconciliationRequired','sendPermission','budgetEvidenceOnly','chainConfirmation','reservation','cumulativeReserved']);
  need(allocation.status === 'reserved' && allocation.reservationPersisted === true && allocation.reconciliationRequired === false
    && allocation.sendPermission === false && allocation.budgetEvidenceOnly === true && allocation.chainConfirmation === 'unknown'
    && same(allocation.reservation, own.WOW) && same(allocation.cumulativeReserved, publicTotals), 'original-wow-result');
  return Object.freeze({ case32: publicCase.case32, financialAuthority: false, sendPermission: false });
}
const LTC_V5_SUCCESSOR_CASE='ac2dc5f5a9ce9aac5c3df0d0cca01b3a6c7aa358f8fca132342ab4e7eb8f8a5c';
const LTC_V5_PUBLISHED_CLIENT='d9410a1d6426a38a94ab10d0d193a70579542000';
const LTC_V5_PUBLISHED_TERMS_SHA='a09e4bb507867c07ae323ab20797a1bc91750ad9a431baf4ab17a516bf1bf81e';
const LTC_V5_PUBLISHED_CASE_SHA='20ab7e151e96c7fd58eba5281f696ea41a2fbc159e76c3f2ca7c0c51754097bc';

/** The successor may only accept the original case from a separately reviewed new Alice artifact. */
const BTC_F15_CASE='f15b3eead20b621d5a1fbf0a5265fa4911c9b27a3bbda26bdcd76fb35ff01ebe';
const BTC_F15_TERMS='b6838dfaa395cafca1de010a70b5e93b36b8bb8cb1036b8a7d085f87362777a4';
const BTC_F15_ACCOUNTING='35dc9a5ba6c67ffce7e32db21d4906e42d529bed38d4dc789a2f929abe9482c2';
const BTC_F15_PUBLICATION_CHILD='c7c52068dd08135b2e238f7bce928c5b9ffca67b77b1c449462e4ad1635d2046';
const BTC_FOURTH_CASE='9356bbb2956ec6903f0cd52866dbe826de0e1d7787a953d5025045b3b2816aa4';
const BTC_FOURTH_KIND='btc-xmr-fourth-published-accept';
// Supplied only by a future protected review of the real publication and wire.
const BTC_FOURTH_PUBLICATION=Object.freeze({"publicationChildSha256":"83ca8675fc8618cf10ff4ded2d056ae728078c16f935322644b2d1f96b231ae9","publicationInputsSha256":"16b809d4930ea0123e6febb73f73e0c1537e084a2693abacf4ea39f8e3024434","rowSha256":"44d418212d46461175d412b62edd3e361f36aeb40ee2b97435e72af558d6ba8c"});
const stockObjectDigest=value=>hash(Buffer.from(stable(value)));

function btcPublishedAccept(row) {
 if(row?.kind==='btc-xmr-f15b-published-accept')return BTC_FOURTH_PUBLICATION===null;
 return row?.kind===BTC_FOURTH_KIND&&row.case32===BTC_FOURTH_CASE&&BTC_FOURTH_PUBLICATION!==null
  &&stockObjectDigest(row)===BTC_FOURTH_PUBLICATION.rowSha256;
}

// Pure comparison only. The owning entry always passes its protected source selection.
export function compareFourthBtcPublishedAccept(pairId,entry,publication) {
 const row=entry.acceptSuccessor,{owner,precharge}=entry.terms??{};
 need(publication!==null&&typeof publication==='object','private-p8-fourth-publication-closed');
 exact(publication,['rowSha256','publicationChildSha256','publicationInputsSha256']);
 exact(row,['schema','kind','case32','clientSourceCommit40','caseBindingSha256','publishReviewSha256',
  'publishIntentSha256','publishReceiptSha256','offerId28','offerWireDigest32','offerExpiresAt']);
 need(pairId==='btc-xmr'&&row.schema===1&&row.kind===BTC_FOURTH_KIND&&row.case32===BTC_FOURTH_CASE
  &&entry.session===true&&entry.publish===null&&entry.precharge===null&&!Object.hasOwn(entry,'publishRecovery')
  &&owner?.pairId===pairId&&precharge?.pairId===pairId&&row.clientSourceCommit40===owner.clientSourceCommit40
  &&/^[0-9a-f]{40}$/.test(row.clientSourceCommit40)&&row.clientSourceCommit40===precharge.clientSourceCommit40
  &&precharge.cases?.length===1&&precharge.cases[0].caseId===row.case32
  &&Number.isSafeInteger(row.offerExpiresAt)&&row.offerExpiresAt>0&&row.offerExpiresAt<=precharge.notAfter
  &&typeof row.offerId28==='string'&&/^[0-9a-f]{56}$/.test(row.offerId28)
  &&entry.btcAccountingSuccessor?.case32===row.case32
  &&entry.btcAccountingSuccessor.received?.terminal?.sha256==='83d114992ae5c7e5cfd012ba9f66e5a56748421b368fb19fd20c6da86529c301'
  &&['caseBindingSha256','publishReviewSha256','publishIntentSha256','publishReceiptSha256','offerWireDigest32']
   .every(k=>typeof row[k]==='string'&&HASH.test(row[k]))
  &&Object.values(publication).every(v=>typeof v==='string'&&HASH.test(v))
  &&stockObjectDigest(row)===publication.rowSha256,'private-p8-fourth-original-publication');
 const inputs={owner:{...owner,childSha256:publication.publicationChildSha256},precharge,accounting:entry.btcAccountingSuccessor};
 need(stockObjectDigest(inputs)===publication.publicationInputsSha256,'private-p8-fourth-publication-terms');
 return row;
}

function validateBtcF15AcceptSuccessor(pairId,entry){
 const row=entry.acceptSuccessor,{owner,precharge}=entry.terms??{};
 exact(row,['schema','kind','case32','clientSourceCommit40','caseBindingSha256','publishReviewSha256',
  'publishIntentSha256','publishReceiptSha256','offerId28','offerWireDigest32','offerExpiresAt']);
 need(pairId==='btc-xmr'&&row.schema===1&&row.kind==='btc-xmr-f15b-published-accept'
  &&row.case32===BTC_F15_CASE&&entry.session===true&&entry.publish===null&&entry.precharge===null
  &&row.caseBindingSha256==='4ea4f722ee5f81f08f605e42a07ea9b9f90f7016ad47ce58f223c32195a885b5'
  &&row.publishReviewSha256==='aac7b55473802bb5bfaa6228d7eee885cabd788c872c48e4449789bad0d6ff28'
  &&row.clientSourceCommit40===owner?.clientSourceCommit40&&row.clientSourceCommit40===precharge?.clientSourceCommit40
  &&owner.pairId===pairId&&precharge.pairId===pairId&&precharge.cases?.length===1&&precharge.cases[0].caseId===row.case32
  &&Number.isSafeInteger(row.offerExpiresAt)&&row.offerExpiresAt>0&&row.offerExpiresAt<=precharge.notAfter
  &&hash(Buffer.from(stable(entry.btcAccountingSuccessor)))===BTC_F15_ACCOUNTING
  &&hash(Buffer.from(stable({owner:{...owner,childSha256:BTC_F15_PUBLICATION_CHILD},precharge})))===BTC_F15_TERMS,
 'private-p8-btc-f15-accept-scope');
 for(const key of ['publishIntentSha256','publishReceiptSha256','offerWireDigest32'])
  need(typeof row[key]==='string'&&HASH.test(row[key]),'private-p8-accept-successor-digest');
 need(typeof row.offerId28==='string'&&/^[0-9a-f]{56}$/.test(row.offerId28),'private-p8-accept-successor-offer');
 return row;
}

const LTC_C8_ACCEPT_KIND='ltc-wow-c8cf-published-accept';
const LTC_C8_PUBLICATION=Object.freeze({
 case32:"c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b",
 caseBindingSha256:"70b15d565ee89d3febe5569b76102c539b5de82825a02b82dfe727fb1ebe3fb4",
 publishReviewSha256:"11b3a7286a444c9d058a19ca8e51f138f837d36809eb017a00523f44a7a8494e",
 publishIntentSha256:"76f340f47c175dcf1fc96639b275c6d2bcc59f6a4c16fe19bab1b1ee3cac560a",
 publishReceiptSha256:"1e4daccfdcfcbee6c33836dd2d0b7c383950c0d5f9d2397e4bfc7e65f7292f58",
 offerId28:"000000006b0660daa57436a5ebb936214ca5449cab31644ba480000e",
 offerWireDigest32:"216563a36fbc471fd3318427e2c1c667a58e4db59d8311db4c9a86c5612962c8",
 offerExpiresAt:1795590715,
 ownerDeadline:1795590713,
 predecessorClientSourceCommit40:"8586977e907693d98e985050c04c3dd4f5bfe382",
});
function validateLtcC8AcceptSuccessor(pairId,entry){
 const row=entry.acceptSuccessor,{owner,precharge}=entry.terms??{};
 exact(row,['schema','kind','clientSourceCommit40','actorArtifactSha256','actorStageReadbackSha256',...Object.keys(LTC_C8_PUBLICATION)]);
 need(pairId==='ltc-wow'&&row.schema===1&&row.kind===LTC_C8_ACCEPT_KIND
  &&Object.entries(LTC_C8_PUBLICATION).every(([key,value])=>row[key]===value)
  &&entry.session===true&&entry.publish===null&&entry.precharge===null&&!Object.hasOwn(entry,'publishRecovery')
  &&row.clientSourceCommit40==='7b0c971dcc70dc3c77de3690373d464153919f00'
  &&row.actorArtifactSha256==='94a0b694cfc551d3bab013a2a080295e8240eb4531b5077733aeb0e55ec7c23a'
  &&typeof row.actorStageReadbackSha256==='string'&&HASH.test(row.actorStageReadbackSha256)
  &&owner?.pairId===pairId&&precharge?.pairId===pairId
  &&owner.clientSourceCommit40===row.clientSourceCommit40&&precharge.clientSourceCommit40===row.clientSourceCommit40,
 'private-p8-c8-accept-only-publication');
 const previous=row.predecessorClientSourceCommit40;
 const terms={owner:{...owner,clientSourceCommit40:previous},precharge:{...precharge,clientSourceCommit40:previous}};
 const history=Object.fromEntries(Object.entries(entry)
  .filter(([key])=>!['terms','publish','precharge','session','acceptSuccessor'].includes(key)));
 need(hash(Buffer.from(stable(terms)))==='dc3e6a663d02eae6de7f60bd74f08ece563a19f611330795a73a66e1cf4b339e'
  &&hash(Buffer.from(stable(history)))==='dad18e3a7baeb2e31208b84d69ce2a010f9c2edf2e60d0929a586e69817d9442',
 'private-p8-c8-original-terms-and-retained-history');
 return row;
}

const LTC_MINIMUM_ACCEPT_KIND='ltc-wow-minimum-published-accept';
const LTC_MINIMUM_PUBLICATION=Object.freeze({
 "case32":"a2f6af9e177824ad7657fe289f73eeb56c9a7a15905e3d2c5cc4eb8ac4a4edaf",
 "caseBindingSha256":"c1ba8acfc57856a354671d79871c5b4fb664bdfba3550abe36e910f347fa3db3",
 "publishReviewSha256":"fa795a11183c10625bcdede1607cc32d5ddd60aa4ba32ad054a1fb7212b6bd64",
 "publishIntentSha256":"9b808c6b7fbd09203f06c4943824a9d00fcc92cd1b776e26258eb570cd7d94d3",
 "publishReceiptSha256":"28592df678732bbb93820e739b855f037af5ba8a34b25ece293b0441b1371645",
 "offerId28":"000000006b073d8fa6080d3dcfbd5a43da55e8c26171e3ac53b9df66",
 "offerWireDigest32":"75190d73430507a3d56b299cc78c888b92a2918330420f9c42f6a1599bb33e33",
 "offerExpiresAt":1795651023,
 "ownerDeadline":1795654325,
 "predecessorClientSourceCommit40":"8586977e907693d98e985050c04c3dd4f5bfe382"
});
// Source selection requires the completed Alice artifact and actual owner staging receipt.
const LTC_MINIMUM_ACTOR=Object.freeze({"actorArtifactSha256":"89e39b9a421b6f8383e9a5e342e837f24e1db0dbf377c73b3a29d2395b852d40","actorStageReadbackSha256":"48f1d95440743e7a1c132f5c4065426c3426c080663fbd6fd1ff656bf299599a","clientSourceCommit40":"e5620c4592376ebef0bf98956bf813a8bdcdcff2"});
function validateLtcMinimumAcceptSuccessor(pairId,entry){
 const row=entry.acceptSuccessor,{owner,precharge}=entry.terms??{};
 need(LTC_MINIMUM_ACTOR!==null,'private-p8-minimum-actor-not-admitted');
 exact(row,['schema','kind','clientSourceCommit40','actorArtifactSha256','actorStageReadbackSha256',...Object.keys(LTC_MINIMUM_PUBLICATION)]);
 need(pairId==='ltc-wow'&&row.schema===1&&row.kind===LTC_MINIMUM_ACCEPT_KIND
  &&Object.entries(LTC_MINIMUM_PUBLICATION).every(([key,value])=>row[key]===value)
  &&entry.session===true&&entry.publish===null&&entry.precharge===null&&!Object.hasOwn(entry,'publishRecovery')
  &&['clientSourceCommit40','actorArtifactSha256','actorStageReadbackSha256'].every(key=>row[key]===LTC_MINIMUM_ACTOR[key])
  &&/^[0-9a-f]{40}$/.test(row.clientSourceCommit40)&&HASH.test(row.actorArtifactSha256)&&HASH.test(row.actorStageReadbackSha256)
  &&row.clientSourceCommit40!==row.predecessorClientSourceCommit40
  &&owner?.clientSourceCommit40===row.clientSourceCommit40&&precharge?.clientSourceCommit40===row.clientSourceCommit40,
 'private-p8-minimum-accept-only-publication');
 const previous=row.predecessorClientSourceCommit40;
 const original={owner:{...owner,clientSourceCommit40:previous},precharge:{...precharge,clientSourceCommit40:previous}};
 const history=Object.fromEntries(Object.entries(entry).filter(([key])=>!['terms','publish','precharge','session','acceptSuccessor'].includes(key)));
 need(hash(Buffer.from(stable(original)))==='0b0c70c9dd1742bf72f0ed6803c9d61496c5b6a82c4dc33980bf538d4182f82f'
  &&hash(Buffer.from(stable(history)))==='61057d7678ec56ae9b631aae98a5123b5ec9f9d0519c72d93f5d6bc774347377','private-p8-minimum-original-terms-and-history');
 return row;
}

export function validatePrivateP8AcceptSuccessor(pairId,entry) {
  if(entry.acceptSuccessor?.kind===BTC_FOURTH_KIND)return compareFourthBtcPublishedAccept(pairId,entry,BTC_FOURTH_PUBLICATION);
  if(entry.acceptSuccessor?.kind===LTC_MINIMUM_ACCEPT_KIND)return validateLtcMinimumAcceptSuccessor(pairId,entry);
  if(entry.acceptSuccessor?.kind===LTC_C8_ACCEPT_KIND)return validateLtcC8AcceptSuccessor(pairId,entry);
  if(btcPublishedAccept(entry.acceptSuccessor))return validateBtcF15AcceptSuccessor(pairId,entry);
  const row=entry.acceptSuccessor;
  exact(row,['schema','kind','case32','predecessorClientSourceCommit40','clientSourceCommit40','caseBindingSha256',
    'publishReviewSha256','publishIntentSha256','publishReceiptSha256','offerId28','offerWireDigest32']);
  const {owner,precharge}=entry.terms??{};
  need(pairId==='ltc-wow'&&row.schema===1&&row.kind==='ltc-wow-published-client-successor'
    &&row.case32===LTC_V5_SUCCESSOR_CASE&&row.predecessorClientSourceCommit40===LTC_V5_PUBLISHED_CLIENT
    &&row.caseBindingSha256===LTC_V5_PUBLISHED_CASE_SHA
    &&typeof row.clientSourceCommit40==='string'&&/^[0-9a-f]{40}$/.test(row.clientSourceCommit40)
    &&/[1-9a-f]/.test(row.clientSourceCommit40)&&row.clientSourceCommit40!==row.predecessorClientSourceCommit40
    &&entry.session===true&&entry.publish===null&&entry.precharge===null&&!Object.hasOwn(entry,'publishRecovery')
    &&owner?.pairId===pairId&&precharge?.pairId===pairId&&Array.isArray(precharge.cases)
    &&precharge.cases.length===1&&precharge.cases[0]?.caseId===row.case32
    &&owner.clientSourceCommit40===row.clientSourceCommit40&&precharge.clientSourceCommit40===row.clientSourceCommit40
    &&same(owner.source,precharge.source),'private-p8-accept-successor-scope');
  for(const key of ['caseBindingSha256','publishReviewSha256','publishIntentSha256','publishReceiptSha256','offerWireDigest32'])
    need(typeof row[key]==='string'&&HASH.test(row[key]),'private-p8-accept-successor-digest');
  need(typeof row.offerId28==='string'&&/^[0-9a-f]{56}$/.test(row.offerId28),'private-p8-accept-successor-offer');
  const predecessorTerms={
    owner:{...owner,clientSourceCommit40:row.predecessorClientSourceCommit40},
    precharge:{...precharge,clientSourceCommit40:row.predecessorClientSourceCommit40},
  };
  need(hash(Buffer.from(publicStockCanonical(predecessorTerms)))===LTC_V5_PUBLISHED_TERMS_SHA,
    'private-p8-accept-successor-precharge-terms');
  return row;
}

export function verifyPrivateP8AcceptSuccessor(row,controller,facts,intentRaw,receiptRaw) {
  const binding=hash(Buffer.from(publicStockCanonical(publicStockCaseBinding(controller))));
  const btc=btcPublishedAccept(row),c8=row.kind===LTC_C8_ACCEPT_KIND;
  const minimum=row.kind===LTC_MINIMUM_ACCEPT_KIND;
  if(minimum)need(LTC_MINIMUM_ACTOR!==null&&LTC_MINIMUM_ACTOR.clientSourceCommit40===row.clientSourceCommit40
    &&Object.entries(LTC_MINIMUM_PUBLICATION).every(([key,value])=>row[key]===value)
    &&String(row.offerExpiresAt)===facts?.offer?.validUntil&&controller.case.valid_until===row.ownerDeadline
    &&Math.floor(Date.now()/1000)<row.offerExpiresAt,'private-p8-minimum-original-offer-expired-or-changed');
  if(row.kind===BTC_FOURTH_KIND)need(btc,'private-p8-fourth-publication-closed');
  need(controller.schema===5&&controller.case.pairId===(btc?'btc-xmr':'ltc-wow')&&controller.case.case_id===row.case32
    &&(!btc||String(row.offerExpiresAt)===facts?.offer?.validUntil&&Math.floor(Date.now()/1000)<row.offerExpiresAt)
    &&(!c8||String(row.offerExpiresAt)===facts?.offer?.validUntil&&controller.case.valid_until===row.ownerDeadline
      &&Math.floor(Date.now()/1000)<row.ownerDeadline)
    &&controller.action.operation==='accept'&&controller.action.offer_id===row.offerId28
    &&facts?.clientSourceCommit40===row.clientSourceCommit40&&facts.offer?.offerId28===row.offerId28
    &&facts.offer.digest32===row.offerWireDigest32&&binding===row.caseBindingSha256
    &&hash(intentRaw)===row.publishIntentSha256&&hash(receiptRaw)===row.publishReceiptSha256,
    'private-p8-accept-successor-original-case');
  verifyPublicStockIntent(intentRaw,{...controller,action:{operation:'publish'}},row.publishReviewSha256);
  const receipt=decodePublicStockJson(receiptRaw);
  exact(receipt,['schema','case_sha256','operation','offer_id','state']);
  need(receipt.schema===1&&receipt.case_sha256===binding&&receipt.operation==='publish'
    &&receipt.offer_id===row.offerId28&&receipt.state==='unverified_stock_acknowledgement',
    'private-p8-accept-successor-original-ack');
}

// Read-only first-use inspection cannot activate an ordinary financial operation.
function privateP8StockSelection() {
  const file=path.join(ROOT,'packages/e2e/scripts/native-p8-stock-publication-selection.json');
  let bytes;
  try{bytes=readOwned(file,32768,false);}
  catch(error){if(error.code==='ENOENT')return Object.freeze({'ltc-wow':null,'btc-xmr':null});throw error;}
  need(hash(bytes)==='089cad2ed2fb2515ae41dc17c87adc14cbf35a93813ad1e7c6227a7b0246b977','private-p8-stock-selection-changed');
  return decodePrivateP8StockSelection(bytes);
}
function decodePrivateP8StockSelection(bytes) {
  const row=decodePublicStockJson(bytes);
  exact(row,['schema','pairs']);exact(row.pairs,['ltc-wow','btc-xmr']);
  need(row.schema===1,'private-p8-stock-selection-schema');
  for(const [pairId,entry] of Object.entries(row.pairs)){
    if(entry===null)continue;
    exact(entry,['terms','publish','precharge','session',...(Object.hasOwn(entry,'publishRecovery')?['publishRecovery']:[]),...(Object.hasOwn(entry,'quietHistory')?['quietHistory']:[]),...(Object.hasOwn(entry,'refunded')?['refunded']:[]),...(Object.hasOwn(entry,'unfunded')?['unfunded']:[]),...(Object.hasOwn(entry,'unfundedSuccessor')?['unfundedSuccessor']:[]),...(Object.hasOwn(entry,'retainedC09')?['retainedC09']:[]),...(Object.hasOwn(entry,'retainedAc2')?['retainedAc2']:[]),...(Object.hasOwn(entry,'retainedC8')?['retainedC8']:[]),...(Object.hasOwn(entry,'acceptSuccessor')?['acceptSuccessor']:[]),...(Object.hasOwn(entry,'btcAccountingSuccessor')?['btcAccountingSuccessor']:[])]);
    if(Object.hasOwn(entry,'publishRecovery')){
      const later=Object.hasOwn(entry.publishRecovery,'001.retired.json');
      exact(entry.publishRecovery,['binding.json','000.intent.json','000.retired.json',...(later?['001.intent.json','001.retired.json']:[])]);
      need(Object.values(entry.publishRecovery).every(value=>typeof value==='string'&&HASH.test(value)),'private-p8-publish-recovery-digests');
    }
    if(Object.hasOwn(entry,'quietHistory')){
      const history=entry.quietHistory;
      need(HASH.test(history.case32) && ['device','inode'].every(key =>
        Number.isSafeInteger(history[key]) && history[key]>0), 'private-p8-quiet-history');
      if(Object.hasOwn(history,'terminalSnapshot')){
        exact(history,['case32','device','inode','terminalSnapshot']);
        const snapshot=history.terminalSnapshot;
        const refundKeys=['refundedOfferId28','refundedBidId28'];
        const refunded=Object.hasOwn(entry,'refunded');
        const retainedC09=Object.hasOwn(entry,'retainedC09');
        exact(snapshot,['offerCount','bidCount','transactionCount','sha256',...(refunded?refundKeys:[]),
          ...(retainedC09?['retainedUnsignedBidId28','retainedUnsignedLockRowSha256']:[])]);
        if(retainedC09)need(/^[0-9a-f]{56}$/.test(snapshot.retainedUnsignedBidId28)&&HASH.test(snapshot.retainedUnsignedLockRowSha256),
          'private-p8-retained-c09-binding');
        if(refunded){
          need(entry.terms?.owner?.pairId==='ltc-wow'
            &&snapshot.refundedOfferId28===entry.refunded.offerId28
            &&snapshot.refundedBidId28===entry.refunded.bidId28,'private-p8-refunded-history-binding');
        }
        need(['offerCount','bidCount','transactionCount'].every(key =>
          Number.isSafeInteger(snapshot[key]) && snapshot[key]>=0 && snapshot[key]<=16)
          && snapshot.offerCount>0 && snapshot.bidCount>0
          && typeof snapshot.sha256==='string'&&HASH.test(snapshot.sha256),'private-p8-quiet-history');
      }else{
        const retired=['expiredBidSha256','abandonedBidSha256'].filter(key=>Object.hasOwn(history,key));
        exact(history,['case32','device','inode','rowsSha256',...retired]);
        need(HASH.test(history.rowsSha256)
          &&(!retired.includes('abandonedBidSha256')||retired.includes('expiredBidSha256'))
          &&retired.every(key=>typeof history[key]==='string'&&HASH.test(history[key])),'private-p8-quiet-history');
      }
    }
    need(!Object.hasOwn(entry,'refunded')||Object.hasOwn(entry.quietHistory??{},'terminalSnapshot'),'private-p8-refunded-history-binding');
    need(!Object.hasOwn(entry,'unfunded')||Object.hasOwn(entry,'refunded'),'private-p8-unfunded-history-binding');
    if(Object.hasOwn(entry,'unfundedSuccessor')){
      need(entry.terms?.owner?.pairId==='ltc-wow'&&entry.unfunded&&entry.unfundedSuccessor?.priorTerminalSnapshot,
        'private-p8-unfunded-successor-history-binding');
    }
    if(Object.hasOwn(entry,'retainedC09'))need(entry.terms?.owner?.pairId==='ltc-wow'&&entry.unfundedSuccessor
      &&entry.retainedC09?.priorTerminalSnapshot&&entry.quietHistory?.terminalSnapshot,'private-p8-retained-c09-binding');
    if(pairId==='btc-xmr'&&entry.terms?.precharge?.cases?.[0]?.caseId!==BTC_RETAINED_PUBLICATION_CASE)
      need(Object.hasOwn(entry,'btcAccountingSuccessor'),'private-p8-btc-accounting-successor-closed');
    if(Object.hasOwn(entry,'btcAccountingSuccessor')){
      const accepting=Object.hasOwn(entry,'acceptSuccessor'),recovering=Object.hasOwn(entry,'publishRecovery');
      exact(entry,['terms','publish','precharge','session','btcAccountingSuccessor',...(accepting?['acceptSuccessor']:[]),...(recovering?['publishRecovery']:[])]);
      if(recovering)need(!accepting&&entry.btcAccountingSuccessor?.case32==='9356bbb2956ec6903f0cd52866dbe826de0e1d7787a953d5025045b3b2816aa4'
        &&entry.publish==='5981e1c147dc48fe0e4d03fd309a19508d857706c157d65caa128ff75d00f4f9'
        &&!Object.hasOwn(entry.publishRecovery,'001.retired.json'),'private-p8-btc-publication-recovery-scope');
      need(pairId==='btc-xmr'&&BTC_ACCOUNTING_SUCCESSOR_CASE!==null
        &&entry.btcAccountingSuccessor?.case32===BTC_ACCOUNTING_SUCCESSOR_CASE
        &&entry.terms?.precharge?.cases?.[0]?.caseId===BTC_ACCOUNTING_SUCCESSOR_CASE
        &&(accepting?btcPublishedAccept(entry.acceptSuccessor)&&entry.session===true:entry.session===false),
      'private-p8-btc-accounting-successor-closed');
    }
    const ac2Case='ac2dc5f5a9ce9aac5c3df0d0cca01b3a6c7aa358f8fca132342ab4e7eb8f8a5c';
    const futureCase=entry.terms?.precharge?.cases?.[0]?.caseId;
    const minimumAccept=pairId==='ltc-wow'&&futureCase===LTC_MINIMUM_PUBLICATION.case32
      &&entry.session===true&&entry.acceptSuccessor?.kind===LTC_MINIMUM_ACCEPT_KIND;
    if(entry.terms?.owner&&Object.hasOwn(entry.terms.owner,'minimumQuoteSha256')){
      need(pairId==='ltc-wow'&&futureCase==='a2f6af9e177824ad7657fe289f73eeb56c9a7a15905e3d2c5cc4eb8ac4a4edaf'
        &&entry.retainedC8?.case32===futureCase&&(minimumAccept||entry.session===false&&!Object.hasOwn(entry,'acceptSuccessor'))
        &&!Object.hasOwn(entry,'publishRecovery'),'private-p8-minimum-publish-only-scope');
    }
    if(pairId==='ltc-wow'&&futureCase!==ac2Case&&entry.terms?.precharge?.oldCampaignIntentIds?.includes('stock-'+ac2Case+'-LTC')){
      need(Object.hasOwn(entry,'retainedAc2'),'private-p8-ac2-reconciliation-required');
    }
    if(Object.hasOwn(entry,'retainedAc2')){
      need(pairId==='ltc-wow'&&HASH.test(futureCase)&&futureCase!==ac2Case&&entry.retainedAc2?.case32===futureCase
        &&!Object.hasOwn(entry,'publishRecovery')
        &&(entry.session===false&&!Object.hasOwn(entry,'acceptSuccessor')||minimumAccept
          ||futureCase===LTC_C8_PUBLICATION.case32&&entry.session===true&&entry.acceptSuccessor?.kind===LTC_C8_ACCEPT_KIND)
        &&entry.quietHistory?.case32===futureCase&&entry.retainedC09?.evidence?.createdAssessment?.sha256==='18f69f28fc21904b0b1411d555c78dcca1abe4f4431bc5f8e948905e81afa809',
        'private-p8-ac2-source-selection');
    }
    if(pairId==='ltc-wow'&&futureCase!==LTC_C8_PUBLICATION.case32
      &&entry.terms?.precharge?.oldCampaignIntentIds?.includes('stock-'+LTC_C8_PUBLICATION.case32+'-LTC')){
      need(Object.hasOwn(entry,'retainedC8'),'private-p8-c8-reconciliation-required');
    }
    if(Object.hasOwn(entry,'retainedC8')){
      need(pairId==='ltc-wow'&&entry.retainedAc2?.case32===futureCase&&entry.retainedC8?.case32===futureCase
        &&(minimumAccept||entry.session===false&&!Object.hasOwn(entry,'acceptSuccessor'))&&!Object.hasOwn(entry,'publishRecovery'),
        'private-p8-c8-publish-only-source-selection');
    }
    if(Object.hasOwn(entry,'acceptSuccessor'))validatePrivateP8AcceptSuccessor(pairId,entry);
    else if(entry.precharge===null&&Object.hasOwn(entry.terms?.owner??{},'minimumQuoteSha256')){
      need(typeof entry.publish==='string'&&HASH.test(entry.publish),'private-p8-reviewed-publication-required');
    }else if(entry.publish===null&&Object.hasOwn(entry.terms?.owner??{},'minimumQuoteSha256')){
      need(HASH.test(entry.precharge),'private-p8-reviewed-precharge-required');
    }else need(HASH.test(entry.publish)&&HASH.test(entry.precharge)&&typeof entry.session==='boolean','private-p8-reviewed-stock-selection');
    Object.freeze(entry);
  }
  return Object.freeze(row.pairs);
}
function stockInventorySelection() {
  const file = path.join(ROOT, 'packages/e2e/scripts/native-p8-stock-inventory-selection.json');
  let bytes;
  try {
    bytes = readOwned(file, 32 * 1024, false);
  } catch (error) {
    if (error.code === 'ENOENT') return null; // Public source omits the private selector.
    throw error;
  }
  need(hash(bytes) === 'ea4e7cee5bb318cc1aa1988ce4001ab961f451afc2d27e0299e540d22238e1c3', 'inventory-source-selection-changed');
  return Object.freeze(decodePublicStockJson(bytes));
}
const PUBLIC_INVENTORY_ADMISSION = stockInventorySelection();

function identity(stat) { return ['dev','ino','uid','mode','size','nlink','mtimeNs','ctimeNs'].map(key => String(stat[key])).join(':'); }
function readOwned(file, limit = 256 * 1024, privateFile = true) {
  need(typeof file === 'string' && path.isAbsolute(file) && path.resolve(file) === file, 'absolute-owned-path');
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const s = fs.lstatSync(dir); need(s.isDirectory() && (!(s.mode & 0o022) || s.uid===0 && Boolean(s.mode & 0o1000)), 'unsafe-read-ancestor'); if (dir === path.dirname(dir)) break;
  }
  const initial = fs.lstatSync(file, { bigint: true });
  need(initial.isFile() && initial.uid === BigInt(process.getuid()) && initial.nlink === 1n && (privateFile ? (initial.mode & 0o7777n) === 0o600n : (initial.mode & 0o022n) === 0n)
    && initial.size > 0n && initial.size <= BigInt(limit), 'unsafe-owned-file');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW); let primary, caught = false, bytes;
  try {
    need(identity(initial) === identity(fs.fstatSync(fd, { bigint: true })), 'file-replaced'); bytes = fs.readFileSync(fd);
    need(bytes.length === Number(initial.size) && identity(initial) === identity(fs.fstatSync(fd, { bigint: true }))
      && identity(initial) === identity(fs.lstatSync(file, { bigint: true })), 'file-drift');
  } catch (error) { caught = true; primary = error; }
  try { fs.closeSync(fd); } catch (error) { if (caught) throw new AggregateError([primary, error], 'Owned read retirement'); throw error; }
  if (caught) throw primary; return bytes;
}
function reference(ref, privateFile = true) { exact(ref, ['path','sha256']); need(typeof ref.sha256 === 'string' && HASH.test(ref.sha256), 'reference-digest'); const bytes = readOwned(ref.path,256*1024,privateFile); need(hash(bytes) === ref.sha256, 'reference-changed'); return bytes; }
function parse(args) { need(args.length === 4 && args[0] === '--review' && args[2] === '--expect-review' && HASH.test(args[3]), 'fixed-arguments'); return { file: args[1], digest: args[3] }; }

// Same-host clocks bound observation freshness; the original review is never renewed.
// Retained journals keep their original reviewed source; this never selects executable code.
export function retainedMakerSource(schema,digest,current){
 const previous='74764e1e60224e825990c9458562bc40123ffd34e378583b5bae13e4eb911c63';
 const legacy='2adfa1c8d550d8e6b4e7ac5caca5b9a645e3895e15ba83df67e19b7f45eea8ae';
 return (schema===4||schema===5)&&(digest===current||digest==='6f18d7baf88d61fc5c1bd5cc24e7c713abbfd25235db656076daea84aa1f610f'||digest===previous||(schema===4&&digest===legacy));
}
function startInventoryClock(review){
  const wall=Date.now(),mono=performance.now();
  need(Number.isSafeInteger(wall)&&Number.isFinite(mono)&&mono>=0&&wall<review.valid_until*1000,'inventory-clock-admission');
  return {startedAtMs:wall,lastWall:wall,lastMono:mono,deadline:Math.min(review.valid_until*1000,wall+30000),monotonicDeadline:mono+30000,absoluteDeadline:Math.min(review.valid_until*1000,wall+90000),absoluteMonotonicDeadline:mono+90000};
}
function pauseInventoryForAuth(clock,review){
  checkInventoryClock(clock,review);need(!clock.authPaused,'inventory-auth-already-started');clock.authPaused=true;
  clock.deadline=clock.absoluteDeadline;clock.monotonicDeadline=clock.absoluteMonotonicDeadline;
}
function resumeInventoryAfterAuth(clock,review){
  checkInventoryClock(clock,review);need(clock.authPaused,'inventory-auth-not-started');
  const wall=clock.lastWall,mono=clock.lastMono;clock.startedAtMs=wall;
  clock.deadline=Math.min(clock.absoluteDeadline,wall+30000);clock.monotonicDeadline=Math.min(clock.absoluteMonotonicDeadline,mono+30000);clock.authPaused=false;
}
function checkInventoryClock(clock,review){
  const wall=Date.now(),mono=performance.now();
  need(clock&&Number.isSafeInteger(wall)&&Number.isFinite(mono)&&wall>=clock.lastWall&&mono>=clock.lastMono
    &&wall<clock.deadline&&wall<review.valid_until*1000&&mono<clock.monotonicDeadline,'inventory-clock-expired-or-regressed');
  clock.lastWall=wall;clock.lastMono=mono;return {startedAtMs:clock.startedAtMs,nowMs:wall};
}
function ownBoundary(review, caseValue, binding, owner) {
  if(binding.ordinary){
    if(binding.inventory)checkInventoryClock(binding.inventoryClock,review);
    checkPublicStockExposure(owner,binding.exposure);
    if(binding.btcAccounting)need(Date.now()<review.valid_until*1000,'btc-successor-publish-expired');
    for(const ref of binding.refs){reference(ref.value,ref.privateFile);need(identity(fs.lstatSync(ref.value.path,{bigint:true}))===ref.identity,'retained-input-identity-changed');}
    need(hash(readOwned(binding.reviewPath))===binding.reviewDigest,'review-changed');
    need(hash(readOwned(CHILD,256*1024,false))===binding.childSha256,'child-source-changed');
    return;
  }
  // No disk-snapshot flag can substitute for this actual retained budget object.
  const checkpoint = JSON.parse(reference(review.campaign_checkpoint));
  const exported = JSON.parse(reference(review.campaign_snapshot)).snapshot;
  verifyStockBudgetBinding(review, caseValue, binding.allocation, checkpoint, exported, owner.snapshot());
  for (const ref of binding.refs) {reference(ref.value,ref.privateFile);if(ref.identity)need(identity(fs.lstatSync(ref.value.path,{bigint:true}))===ref.identity,'retained-input-identity-changed');}
  if(binding.inventoryExpiresAt)need(Date.now()<binding.inventoryExpiresAt,'inventory-expired-before-dispatch');
  need(hash(readOwned(binding.reviewPath))===binding.reviewDigest,'review-changed');
  if(binding.childSha256)need(hash(readOwned(CHILD,128*1024,false))===binding.childSha256,'child-source-changed');
  need(Date.now() < review.valid_until * 1000, 'review-expired');
}

// Private lifecycle evidence. Local files alone cannot authorize a child or a POST.
function privateDirectory(dir) {
  const node=fs.lstatSync(dir,{bigint:true});
  need(node.isDirectory()&&node.uid===BigInt(process.getuid())&&(node.mode&0o7777n)===0o700n,'pre-intent-directory-custody');
  return [node.dev,node.ino,node.uid,node.mode].map(String).join(':');
}
function syncDirectory(dir){const fd=fs.openSync(dir,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function createPrivateRecord(dir,name,value){
  const prior=privateDirectory(dir),bytes=Buffer.from(stable(value));need(bytes.length<=256*1024,'pre-intent-record-bound');
  const file=path.join(dir,name),fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  syncDirectory(dir);need(privateDirectory(dir)===prior&&readOwned(file).equals(bytes),'pre-intent-record-readback');return hash(bytes);
}
function preIntentJournal(controller){
  const dir=controller.case.directory,operation=controller.action.operation;
  let node;try{node=privateDirectory(dir);}catch(error){if(error?.code==='ENOENT')return null;throw error;}
  const names=fs.readdirSync(dir).sort(),allowed=['binding.json','runtime-owner.json',...(operation==='accept'?['publish.intent.json','publish.receipt.json','publish.custody.json']:[])];
  need(names.length>0&&names.includes('binding.json')&&names.every(name=>allowed.includes(name)),'pre-intent-journal-not-unsigned');
  const files=Object.fromEntries(names.map(name=>[name,hash(readOwned(path.join(dir,name)))]));
  need(privateDirectory(dir)===node&&same(fs.readdirSync(dir).sort(),names),'pre-intent-journal-drift');return {node,files};
}
function inspectPreIntentAttempt(selection,review,controller,input,owner,publishRecovery=null){
  const dir=controller.case.directory+'.owner-'+controller.action.operation;
  const binding={schema:1,kind:'ordinary-stock-pre-intent-owner',case32:controller.case.case_id,operation:controller.action.operation,
    reviewPath:input.file,reviewDigest:input.digest,validUntil:review.valid_until,controllerDigest:review.controller.sha256,
    sourceDigest:hash(readOwned(fileURLToPath(import.meta.url),256*1024,false)),selectionDigest:hash(Buffer.from(stable(selection))),campaign:owner.snapshot().campaign};
  let exists=true;try{privateDirectory(dir);}catch(error){if(error?.code==='ENOENT')exists=false;else throw error;}
  need(!publishRecovery||exists&&controller.action.operation==='publish','pre-intent-publish-recovery-required');
  if(!exists)return {dir,binding,index:0,resume:null,refs:[]};
  const names=fs.readdirSync(dir).sort();need(names.length>=3&&names.length<=513&&names.includes('binding.json'),'pre-intent-retirement-proof-required');
  const retainedBinding=decodePublicStockJson(readOwned(path.join(dir,'binding.json')));
  if(publishRecovery){
    need(same(names,Object.keys(publishRecovery).sort()),'pre-intent-publish-recovery-already-used');
    for(const name of names)need(hash(readOwned(path.join(dir,name)))===publishRecovery[name],'pre-intent-publish-recovery-changed');
    // This exact retired attempt may carry the preceding launcher and child hashes.
    binding.sourceDigest=retainedBinding.sourceDigest;binding.selectionDigest=retainedBinding.selectionDigest;
  }
  need(same(retainedBinding,binding),'pre-intent-owner-binding-changed');
  const count=(names.length-1)/2;need(Number.isSafeInteger(count)&&count>0&&count<=256,'pre-intent-attempt-incomplete');
  let previous=null;const refs=[];
  for(let i=0;i<count;i++){
    const prefix=String(i).padStart(3,'0'),intentName=prefix+'.intent.json',doneName=prefix+'.retired.json';
    need(names.includes(intentName)&&names.includes(doneName),'pre-intent-retirement-proof-required');
    const raw=readOwned(path.join(dir,intentName)),doneRaw=readOwned(path.join(dir,doneName)),intent=decodePublicStockJson(raw),done=decodePublicStockJson(doneRaw);
    exact(intent,['schema','bindingDigest','previousDigest','journal','rows']);exact(done,['schema','intentDigest','childPid','journal','retirement','dispatched']);
    need(intent.schema===1&&intent.bindingDigest===hash(Buffer.from(stable(binding)))&&intent.previousDigest===previous&&done.schema===1&&done.intentDigest===hash(raw)
      &&Number.isSafeInteger(done.childPid)&&done.childPid>1&&done.retirement==='joined-group-absent-clean'&&done.dispatched===false,'pre-intent-retirement-binding');
    need(same(intent.rows,owner.snapshot().reservations.filter(row=>row.intent.caseId===controller.case.case_id)),'pre-intent-charged-rows-changed');
    previous=hash(doneRaw);refs.push({value:{path:path.join(dir,intentName),sha256:hash(raw)},privateFile:true},{value:{path:path.join(dir,doneName),sha256:previous},privateFile:true});
    if(publishRecovery&&controller.case.pairId==='btc-xmr'){
      need(intent.journal===null&&done.journal===null,'pre-intent-btc-publication-journal-exists');
    }
    if(i===count-1)need(same(done.journal,preIntentJournal(controller)),'pre-intent-journal-changed');
  }
  refs.push({value:{path:path.join(dir,'binding.json'),sha256:hash(readOwned(path.join(dir,'binding.json')))},privateFile:true});
  need(count<256,'pre-intent-attempt-bound');
  if(publishRecovery)need(refs.every(ref=>ref.value.sha256===publishRecovery[path.basename(ref.value.path)]),'pre-intent-publish-recovery-changed');
  return {dir,binding,index:count,resume:previous,refs};
}
function beginPreIntentAttempt(attempt,controller,exposure){
  if(attempt.index===0){
    for(let dir=path.dirname(attempt.dir);;dir=path.dirname(dir)){const node=fs.lstatSync(dir);need(node.isDirectory()&&(!(node.mode&0o022)||node.uid===0&&Boolean(node.mode&0o1000)),'pre-intent-parent-custody');if(dir===path.dirname(dir))break;}
    fs.mkdirSync(attempt.dir,{mode:0o700});syncDirectory(path.dirname(attempt.dir));createPrivateRecord(attempt.dir,'binding.json',attempt.binding);}
  const value={schema:1,bindingDigest:hash(Buffer.from(stable(attempt.binding))),previousDigest:attempt.resume,journal:preIntentJournal(controller),rows:exposure.snapshot.reservations.filter(row=>row.intent.caseId===controller.case.case_id)};
  attempt.node=privateDirectory(attempt.dir);attempt.intentDigest=createPrivateRecord(attempt.dir,String(attempt.index).padStart(3,'0')+'.intent.json',value);
  attempt.journal=value.journal;return attempt;
}
function checkPreIntentAttempt(attempt,controller){
  need(privateDirectory(attempt.dir)===attempt.node,'pre-intent-owner-directory-changed');
  need(hash(readOwned(path.join(attempt.dir,String(attempt.index).padStart(3,'0')+'.intent.json')))===attempt.intentDigest,'pre-intent-attempt-changed');
  need(same(preIntentJournal(controller),attempt.journal),'pre-intent-journal-changed');
}

function ttyMode(fd){
 const value=execFileSync('/bin/stty',['-g'],{stdio:[fd,'pipe','ignore'],timeout:2000,maxBuffer:1024,env:{PATH:'/usr/bin:/bin'}}).toString('ascii').trim();
 need(/^gfmt1(?::[a-z][a-z0-9]*=[0-9a-f]+)+$/i.test(value)&&value.length<=512,'stock-terminal-mode-unknown');return value;
}
export function openStockTty(){
 let fd;try{fd=fs.openSync('/dev/tty',fs.constants.O_RDWR|fs.constants.O_NOCTTY);}
 catch(error){if(error?.code==='ENXIO'||error?.code==='ENODEV')return null;throw error;}
 try{need(fs.fstatSync(fd).isCharacterDevice(),'stock-terminal-required');return {fd,mode:ttyMode(fd)};}catch(error){fs.closeSync(fd);throw error;}
}
export function retireStockTty(tty){
 let failed=false;
 try{
  try{execFileSync('/usr/bin/python3',['-I','-B','-c','import termios;termios.tcflush(0,termios.TCIFLUSH)'],{stdio:[tty.fd,'ignore','ignore'],timeout:2000,env:{PATH:'/usr/bin:/bin'}});}catch{failed=true;}
  try{execFileSync('/bin/stty',[tty.mode],{stdio:[tty.fd,'ignore','ignore'],timeout:2000,env:{PATH:'/usr/bin:/bin'}});if(ttyMode(tty.fd)!==tty.mode)failed=true;}catch{failed=true;}
 }finally{try{fs.closeSync(tty.fd);}catch{failed=true;}}
 need(!failed,'stock-terminal-restore-unknown');
}
export function verifyStockAcceptanceReadback(raw,intent,controller,reviewDigest,expected,now){
 const proof=decodePublicStockJson(raw);
 exact(proof,['schema','kind','case32','reviewSha256','intentSha256','offerId28','bidId28','bidState','observedAt','wireIdsSha256','acknowledgementRetained','settlementVerified']);
 need(proof.schema===1&&proof.kind==='owned-stock-accept-readback'&&hash(raw)===expected
  &&proof.case32===controller.case.case_id&&proof.reviewSha256===reviewDigest&&proof.intentSha256===hash(intent)
  &&proof.offerId28===controller.action.offer_id&&proof.bidId28===controller.action.bid_id&&proof.bidState===30
  &&Number.isSafeInteger(proof.observedAt)&&proof.observedAt<=now&&now-proof.observedAt<30
  &&typeof proof.wireIdsSha256==='string'&&HASH.test(proof.wireIdsSha256)&&proof.wireIdsSha256!=='0'.repeat(64)
  &&proof.acknowledgementRetained===false&&proof.settlementVerified===false,'stock-accept-readback-binding');
 verifyPublicStockIntent(intent,controller,reviewDigest);
}

export function stockChildStdio(modern){return ['ignore','pipe','pipe','pipe','pipe',...(modern?['pipe']:[])];}

async function runOwnedStockChild(selection, review, caseValue, binding, owner) {
  let child, terminal, timer, tty, authChild, authTerminal, authKnown=false, authExited=false, authStarted=false, primary, primaryCaught = false, dispatched = false, result, channelPhase = 'binding', terminalKnown=false, rejectFailure, childCleanupFailed=null, childFailureDelivered=false;
  const failure=new Promise((_,reject)=>{rejectFailure=reject;});failure.catch(()=>{});
  const fail=error=>{if(!primaryCaught){primaryCaught=true;primary=error;rejectFailure(error);}};
  const canceled=()=>{try{refuse('owner-canceled');}catch(error){fail(error);}};
  process.on('SIGINT',canceled);process.on('SIGTERM',canceled);
  const pending = new Set(); let sequence = Promise.resolve(), channelBytes = 0, buffer = '';
  const track = job => { pending.add(job); job.then(() => pending.delete(job), () => pending.delete(job)); return job; };
  const childArgs = ['-I','-B',CHILD,'--owned-mv3-child',binding.reviewPath,'--expect-review',binding.reviewDigest];
  try {
    if(binding.inventory)binding.inventoryClock=startInventoryClock(review);
    ownBoundary(review, caseValue, binding, owner);
    if(binding.attempt)checkPreIntentAttempt(binding.attempt,binding.controller);
    need(!primaryCaught,'owner-canceled-before-child');
    child = spawn(selection.python, childArgs, { cwd: ROOT, detached: true, shell: false,
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: os.homedir(), PYTHONDONTWRITEBYTECODE: '1' }, stdio: stockChildStdio(selection.schema===2) });
    terminal = new Promise(resolve => { child.once('close', (code, signal) => {terminalKnown=true;if(authStarted&&!authKnown)try{refuse('stock-child-exited-during-auth');}catch(error){fail(error);}if(code===2)childCleanupFailed=true;else if(signal===null&&(code===0||childFailureDelivered&&code===1))childCleanupFailed??=false;else if(childCleanupFailed!==true)childCleanupFailed=null;resolve({code,signal});}); });
    child.once('error',fail);
    child.stdio[4].on('error',fail);
    const observed = message => {
      if(message?.phase==='failure'){
        try{exact(message,['schema','phase','cause','cleanupFailed']);need(message.schema===1&&typeof message.cause==='string'&&/^[a-z][a-z0-9_]{1,127}$/.test(message.cause)&&typeof message.cleanupFailed==='boolean','child-failure-shape');childFailureDelivered=true;childCleanupFailed=message.cleanupFailed||childCleanupFailed===true;refuse(message.cause);}catch(error){fail(error);}return;
      }
      sequence = sequence.then(async () => {
        need(!primaryCaught, 'child-revoked');
        if(message?.phase==='auth-required'){
          exact(message,['schema','phase','case32','reviewSha256']);
          need(selection.schema===2&&channelPhase==='pre-post'&&!authStarted&&message.schema===1&&message.case32===caseValue.case32&&message.reviewSha256===binding.reviewDigest,'stock-hidden-auth-scope');
          binding.verifyBidDecision?.();
          authStarted=true;ownBoundary(review,caseValue,binding,owner);
          if(binding.inventory){pauseInventoryForAuth(binding.inventoryClock,review);clearTimeout(timer);timer=setTimeout(()=>{try{refuse('child-command-deadline');}catch(error){fail(error);}},Math.max(1,binding.inventoryClock.deadline-Date.now()));}
          tty=openStockTty();need(tty,'stock-hidden-tty-unavailable');
          const reader=readOwned(HIDDEN_READER,32768,false);need(hash(reader)===HIDDEN_READER_SHA,'stock-hidden-reader-changed');
          const program=`import base64,hashlib;raw=base64.b64decode(${JSON.stringify(reader.toString('base64'))},validate=True);assert hashlib.sha256(raw).hexdigest()==${JSON.stringify(HIDDEN_READER_SHA)};exec(compile(raw,'<fixed-stock-tty-reader>','exec'),{'__name__':'__main__'})`;
          authChild=spawn(selection.python,['-I','-B','-c',program],{cwd:ROOT,detached:false,shell:false,
            env:{PATH:'/usr/bin:/bin',PYTHONDONTWRITEBYTECODE:'1'},stdio:['ignore',child.stdio[5],'pipe',tty.fd]});
          let diagnostic=Buffer.alloc(0),diagnosticOverflow=false;
          authChild.stderr.on('data',chunk=>{if(diagnostic.length+chunk.length>2048){diagnosticOverflow=true;return;}diagnostic=Buffer.concat([diagnostic,chunk]);});
          authChild.stderr.on('error',fail);
          authChild.once('exit',()=>{authExited=true;});
          authTerminal=new Promise(resolve=>{authChild.once('close',(code,signal)=>{authKnown=true;resolve({code,signal});});});
          authChild.once('error',fail);child.stdio[5].destroy();
          const outcome=await Promise.race([authTerminal,failure]);
          if(outcome.code!==0||outcome.signal!==null){const detail=diagnosticOverflow?null:readerDiagnostic(diagnostic);try{refuse(detail?.cause??'stock-hidden-reader-refused');}catch(error){if(detail)readerDiagnostics.set(error,detail);throw error;}}
          need(!diagnosticOverflow&&diagnostic.length===0,'stock-hidden-diagnostic-invalid');
          const finishedTty=tty;tty=undefined;try{retireStockTty(finishedTty);}catch(error){terminalCleanupUnknown.add(error);throw error;}ownBoundary(review,caseValue,binding,owner);
          if(binding.inventory){resumeInventoryAfterAuth(binding.inventoryClock,review);clearTimeout(timer);timer=setTimeout(()=>{try{refuse('child-command-deadline');}catch(error){fail(error);}},Math.max(1,binding.inventoryClock.deadline-Date.now()));}
          await track(new Promise((resolve,reject)=>child.stdio[4].write(JSON.stringify({schema:1,phase:'auth-ready',case32:caseValue.case32,reviewSha256:binding.reviewDigest})+'\n',error=>error?reject(error):resolve())));
          return;
        }
        if (channelPhase === 'binding') {
          exact(message, ['schema','phase','case32','reviewSha256']);
          need(message.schema === 1 && message.phase === 'bound' && message.case32 === caseValue.case32 && message.reviewSha256 === binding.reviewDigest, 'child-binding');
          ownBoundary(review, caseValue, binding, owner);if(binding.attempt)checkPreIntentAttempt(binding.attempt,binding.controller); channelPhase = 'pre-post';
          await track(new Promise((resolve,reject)=>child.stdio[4].write(JSON.stringify({schema:1,phase:'bound-go',case32:caseValue.case32,reviewSha256:binding.reviewDigest,...(binding.attempt?{preIntentResume:binding.attempt.resume}: {}),...(binding.ordinary?{stockPlanSha256:selection.stockPlanSha256}: {}),...(binding.session?{observeBid:true}:{}),...(binding.quietHistory?{quietHistory:binding.quietHistory}:{}),...(binding.inventory&&Object.hasOwn(review,'expectedReceiveAddressSha256')?{receiveTargets:selection.receiveTargets}: {}),...(binding.inventory&&Object.hasOwn(review,'includeWowPrimary')?{wowPrimaryTarget:selection.wowPrimaryTarget}: {}),...(binding.credit?{creditNodeSha256:selection.nodeSha256,creditSelectionSha256:binding.creditSelectionDigest}: {})})+'\n',error=>error?reject(error):resolve())));return;
        }
        if(binding.inventory){
          need(channelPhase==='pre-post'&&!dispatched,'inventory-cannot-dispatch');
          const timing=checkInventoryClock(binding.inventoryClock,review);
          result=binding.credit?verifyPublicStockCreditResult(message,review,binding.reviewDigest,binding.creditSelection,timing.startedAtMs,timing.nowMs):verifyPublicStockInventoryResult(message,review,binding.reviewDigest,binding.inventoryRelays,timing.startedAtMs,timing.nowMs,selection,os.homedir());
          ownBoundary(review,caseValue,binding,owner);channelPhase='completed';return;
        }
        if (channelPhase === 'pre-post') {
          binding.verifyBidDecision?.();
          exact(message, ['schema','phase','case32','reviewSha256','intentDigest32',...(binding.ordinary&&(binding.exposure.pendingCustody.length||binding.completed)?['custodyDigest32']:[])]);
          need(message.schema === 1 && message.phase === 'pre-post' && message.case32 === caseValue.case32 && message.reviewSha256 === binding.reviewDigest
            && typeof message.intentDigest32 === 'string' && HASH.test(message.intentDigest32) && !dispatched, 'child-pre-post');
          if(binding.ordinary){
            const raw=readOwned(path.join(binding.controller.case.directory,binding.operation+'.intent.json'));
            need(hash(raw)===message.intentDigest32,'durable-intent-digest');
            const intent=verifyPublicStockIntent(raw,binding.controller,binding.reviewDigest);
            if(binding.operation==='publish'&&caseValue.case32==='a2f6af9e177824ad7657fe289f73eeb56c9a7a15905e3d2c5cc4eb8ac4a4edaf'){
              need(intent.body_sha256==='5bff1794f7633f1a3bb25440741ab1cc8f0b2a5a4bc3949390ef589fddfeaa31','minimum-publication-body-changed');
            }
            if(binding.completed){const proof=readOwned(path.join(binding.controller.case.directory,binding.operation+'.custody.json')),runtime=readOwned(path.join(binding.controller.case.directory,'runtime-owner.json'));need(hash(proof)===message.custodyDigest32,'custody-proof-digest');verifyPublicStockCompletedCustodyProof(proof,runtime,binding.completed,binding.controller);}
            else if(binding.exposure.pendingCustody.length){const proof=readOwned(path.join(binding.controller.case.directory,binding.operation+'.custody.json')),runtime=readOwned(path.join(binding.controller.case.directory,'runtime-owner.json'));need(hash(proof)===message.custodyDigest32,'custody-proof-digest');verifyPublicStockCustodyProof(proof,runtime,binding.exposure,binding.controller);}
            ownBoundary(review,caseValue,binding,owner);binding.verifyBidDecision?.();dispatched=true;channelPhase='result';
            await track(new Promise((resolve,reject)=>child.stdio[4].write(JSON.stringify({schema:1,phase:'go',case32:caseValue.case32,reviewSha256:binding.reviewDigest,intentDigest32:message.intentDigest32})+'\n',error=>error?reject(error):resolve())));return;
          }
          const intentPath = path.join(os.homedir(), 'Library/Application Support', 'Smirk-stock-taker-' + caseValue.case32, 'take.intent.json');
          const raw = readOwned(intentPath); need(hash(raw) === message.intentDigest32, 'durable-intent-digest'); const value = JSON.parse(raw);
          exact(value, ['schema','case_id','review_sha256','operation','path','body','body_sha256','state']);
          need(value.schema === 1 && value.case_id === caseValue.case32 && value.review_sha256 === binding.reviewDigest && value.operation === 'take'
            && value.path === '/json/bids/new' && value.state === 'submission_may_occur' && hash(Buffer.from(stable(value.body))) === value.body_sha256
            && value.body.offer_id === caseValue.offer.offerId28, 'durable-intent-binding');
          exact(value.body,['offer_id','addr_from','amount_from','amount_to','valid_for_seconds']);
          const decimal=(raw,places)=>{const n=BigInt(raw),scale=10n**BigInt(places);return String(n/scale)+'.'+String(n%scale).padStart(places,'0');};
          need(value.body.addr_from===binding.localSender && value.body.amount_from===decimal(caseValue.proposal.amount_from,8) && value.body.amount_to===decimal(caseValue.proposal.amount_to,11)
            && Number.isSafeInteger(value.body.valid_for_seconds) && value.body.valid_for_seconds>=600 && value.body.valid_for_seconds<=Number(caseValue.proposal.time_valid),'durable-intent-terms');
          ownBoundary(review, caseValue, binding, owner); dispatched = true; channelPhase = 'result';
          await track(new Promise((resolve, reject) => child.stdio[4].write(JSON.stringify({ schema: 1, phase: 'go', case32: caseValue.case32, reviewSha256: binding.reviewDigest, intentDigest32: message.intentDigest32 }) + '\n', error => error ? reject(error) : resolve()))); return;
        }
        if(binding.session&&message?.phase==='bid-status'){
          need(channelPhase==='observing','stock-status-before-accept');
          ownBoundary(review,caseValue,binding,owner);const status=verifyPrivateP8StockStatus(message,binding.controller,Math.floor(Date.now()/1000));
          binding.onSession(status);if(status.completed)channelPhase='completed';return;
        }
        if(binding.ordinary){
          const readback=Object.hasOwn(message,'readbackDigest32');
          exact(message,['schema','phase','operation','offerId28','bidId28',...(readback?['readbackDigest32']:[])]);
          need(channelPhase==='result'&&dispatched&&message.schema===1&&message.phase==='result'&&message.operation===binding.operation
            &&typeof message.offerId28==='string'&&/^[0-9a-f]{56}$/.test(message.offerId28)&&/[1-9a-f]/.test(message.offerId28)
            &&(binding.operation==='publish'?message.bidId28===null:typeof message.bidId28==='string'&&/^[0-9a-f]{56}$/.test(message.bidId28)&&/[1-9a-f]/.test(message.bidId28))
            &&(binding.operation==='publish'||message.offerId28===binding.controller.action.offer_id)
            &&(binding.operation!=='accept'||message.bidId28===binding.controller.action.bid_id),'child-result');
          if(readback){
            const debian=selection.pairId==='btc-xmr'&&binding.controller.case.pairId==='btc-xmr'
              &&typeof selection.debianPreflightSha256==='string'&&HASH.test(selection.debianPreflightSha256)
              &&selection.stockPlanSha256==='56e706bcc1a7c5a9cb014c57cfe84913d2f75ee43686f5893fbe57b85f263a9e';
            need(binding.session&&(binding.quietHistory||debian)&&binding.operation==='accept','stock-accept-readback-scope');
            const directory=binding.controller.case.directory;
            verifyStockAcceptanceReadback(readOwned(path.join(directory,'accept.readback.json')),readOwned(path.join(directory,'accept.intent.json')),
              binding.controller,binding.reviewDigest,message.readbackDigest32,Math.floor(Date.now()/1000));
          }
          result=message;channelPhase=binding.session?'observing':'completed';if(binding.session)binding.onSession(message);return;
        }
        exact(message, ['schema','phase','offerId28','bidId28']);
        need(channelPhase === 'result' && dispatched && message.schema === 1 && message.phase === 'result' && message.offerId28 === caseValue.offer.offerId28
          && typeof message.bidId28 === 'string' && /^[0-9a-f]{56}$/.test(message.bidId28), 'child-result');
        result = message; channelPhase = 'completed';
      }); track(sequence); sequence.catch(fail);
    };
    for (const stream of [child.stdout, child.stderr]) { stream.on('data', () => { try { refuse('child-unexpected-output'); } catch (error) { fail(error); } }); stream.on('error', fail); }
    child.stdio[3].on('data', bytes => {
      try {
        channelBytes += bytes.length; need(channelBytes <= (binding.session?8*1024*1024:16384) && bytes.every(byte => byte === 10 || byte >= 32 && byte <= 126), 'child-channel-bound');
        buffer += bytes.toString('ascii'); let at;
        while ((at = buffer.indexOf('\n')) >= 0) { const frame = buffer.slice(0, at); buffer = buffer.slice(at + 1); const modernInventory=binding.inventory&&!binding.credit&&selection.schema===2&&review.schema===4;observed(decodeStockChildFrame(frame,modernInventory)); }
      } catch (error) { fail(error); }
    }); child.stdio[3].on('error', fail);
    timer = setTimeout(() => { try { refuse('child-command-deadline'); } catch (error) { fail(error); } }, Math.max(1, Math.min(binding.session?86400000:90000, (binding.inventory?binding.inventoryClock.deadline:review.valid_until*1000)-Date.now())));
    const outcome = await Promise.race([terminal,failure]); await Promise.race([sequence,failure]);
    need(outcome.code === 0 && outcome.signal === null && channelPhase === 'completed' && buffer === '' && result, 'child-terminal-refused');
    ownBoundary(review, caseValue, binding, owner);
  } catch (error) { if (!primaryCaught) { primaryCaught = true; primary = error; } }
  const cleanup = []; clearTimeout(timer);let unknown=false;
  process.removeListener('SIGINT',canceled);process.removeListener('SIGTERM',canceled);
  if(authChild&&!authKnown){
    const wait=milliseconds=>new Promise(resolve=>{const timer=setTimeout(()=>resolve(false),milliseconds);authTerminal.then(()=>{clearTimeout(timer);resolve(true);});});
    for(const signal of ['SIGTERM','SIGKILL']){if(authKnown)break;if(!authExited)try{authChild.kill(signal);}catch(error){cleanup.push(error);}await wait(1500);}
    if(!authKnown){unknown=true;try{refuse('stock-hidden-reader-retirement-unknown');}catch(error){cleanup.push(error);}}
  }
  if (child) {
    const destroyPipes=()=>{for(const stream of [child.stdio[5],child.stdio[4],child.stdio[3],child.stdout,child.stderr])try{stream?.destroy();}catch(error){cleanup.push(error);}};
    if(!childFailureDelivered)destroyPipes();
    const wait=milliseconds=>new Promise(resolve=>{const timer=setTimeout(()=>resolve(false),milliseconds);terminal.then(()=>{clearTimeout(timer);resolve(true);});});
    for (const [signal,milliseconds]of [[childFailureDelivered?null:'SIGTERM',1500],['SIGKILL',1500]]) {
      if (terminalKnown)break;
      try {if (child.pid&&signal)process.kill(-child.pid,signal);}catch(error){if(error?.code!=='ESRCH')cleanup.push(error);}
      await wait(milliseconds);
    }
    if(childFailureDelivered)destroyPipes();
    if (!terminalKnown) {unknown=true;try{refuse('child-terminal-unknown');}catch(error){cleanup.push(error);}}
    const drains=Promise.allSettled([...pending]);let drainTimer;
    const drained=await Promise.race([drains.then(()=>true),new Promise(resolve=>{drainTimer=setTimeout(()=>resolve(false),2000);})]);clearTimeout(drainTimer);
    if(!drained){unknown=true;try{refuse('child-pipe-retirement-unknown');}catch(error){cleanup.push(error);}}
    if(child.pid)try {process.kill(-child.pid,0);unknown=true;refuse('child-group-still-visible');}catch(error){if(error?.code!=='ESRCH'){unknown=true;cleanup.push(error);}}
  }
  if(tty)try{retireStockTty(tty);}catch(error){unknown=true;cleanup.push(error);}
  if(binding.attempt&&primaryCaught&&!dispatched&&!unknown&&cleanup.length===0&&childCleanupFailed===false&&terminalKnown&&child?.pid){
    try{
      ownBoundary(review,caseValue,binding,owner);
      need(privateDirectory(binding.attempt.dir)===binding.attempt.node,'pre-intent-owner-directory-changed');
      need(hash(readOwned(path.join(binding.attempt.dir,String(binding.attempt.index).padStart(3,'0')+'.intent.json')))===binding.attempt.intentDigest,'pre-intent-attempt-changed');
      const journal=preIntentJournal(binding.controller);
      createPrivateRecord(binding.attempt.dir,String(binding.attempt.index).padStart(3,'0')+'.retired.json',{
        schema:1,intentDigest:binding.attempt.intentDigest,childPid:child.pid,journal,retirement:'joined-group-absent-clean',dispatched:false});
    }catch(error){cleanup.push(error);}
  }
  if (primaryCaught || cleanup.length) throw retired(primaryCaught,primary,cleanup,unknown,childCleanupFailed);
  if(binding.inventory)return binding.credit?result:Object.freeze({...result,phase:undefined,kind:'ordinary-stock-inventory-observation'});
  return Object.freeze({ ...(binding.ordinary?{operation:binding.operation}:{}),schema: 1, kind: binding.ordinary?'ordinary-stock-acknowledgement':'stock-native-leader-bid', offerId28: result.offerId28, bidId28: result.bidId28,
    stockAcknowledgementOnly: !Object.hasOwn(result,'readbackDigest32'), makerReceiptVerified: false, settlementVerified: false, financialAuthority: false });
}

function retireStockBudget(owner,caught,primary,cleanup) {
  const unknown=caught && retirementRecords.get(primary)?.unknown===true;
  if(owner&&unknown)retainedOwners.add(owner);
  else if(owner)try{owner.close();}catch(error){cleanup.push(error);}
  return unknown;
}

/** Keep the reviewed venv invocation while checking its actual executable bytes. */
function assertSelectedRuntime(selection) {
  need(hash(readOwned(fs.realpathSync(process.execPath),128*1024*1024,false))===selection.nodeSha256
    && hash(readOwned(fs.realpathSync(selection.python),128*1024*1024,false))===selection.pythonSha256,'selected-interpreter-changed');
}

function assertInventorySelectionWindow(selected){
 need(Number.isSafeInteger(selected.notAfter)&&selected.notAfter>0&&Date.now()<selected.notAfter*1000,'inventory-source-window-expired');
}
function stockReferenceSources(selection){
 if(selection.schema!==2)return [];
 exact(selection.reference,['id','contractSha256','moduleSha256']);
 const refs=[{value:{path:path.join(ROOT,'scripts/basicswap-stock-reference.json'),sha256:selection.reference.contractSha256},privateFile:false},{value:{path:path.join(ROOT,'packages/e2e/scripts/basicswap-stock-reference.mjs'),sha256:selection.reference.moduleSha256},privateFile:false}];
 for(const item of refs)reference(item.value,false);return refs;
}
export function decodeStockChildFrame(frame,modernInventory){
 need(typeof frame==='string'&&frame.length>0&&frame.length<=(modernInventory?8192:4096),'child-frame-bound');
 const message=JSON.parse(frame);need(frame.length<=4096||modernInventory&&message?.schema===2&&message?.phase==='inventory','child-frame-bound');return message;
}
function persistStockReferenceObservation(home,case32,observation){
 need(HASH.test(case32),'stock-reference-case');const dir=path.join(home,'Build','smirk-stock-reference-evidence');
 for(let ancestor=path.dirname(dir);;ancestor=path.dirname(ancestor)){const node=fs.lstatSync(ancestor);need(node.isDirectory()&&(!(node.mode&0o022)||node.uid===0&&Boolean(node.mode&0o1000)),'unsafe-stock-reference-ancestor');if(ancestor===path.dirname(ancestor))break;}
 try{fs.mkdirSync(dir,{mode:0o700});syncDirectory(path.dirname(dir));}catch(error){if(error?.code!=='EEXIST')throw error;}
 privateDirectory(dir);const sha256=createPrivateRecord(dir,case32+'.json',observation);return Object.freeze({path:path.join(dir,case32+'.json'),sha256});
}
async function inventoryMain(args){
 const selection=PUBLIC_INVENTORY_ADMISSION;need(selection!==null&&ADMISSION===null,'inventory-source-admission-unavailable');assertInventorySelectionWindow(selection);
 need(process.platform==='darwin'&&process.execArgv.length===0&&!process.env.NODE_OPTIONS&&!process.env.NODE_PATH&&path.isAbsolute(process.argv[1])&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url),'fixed-node-launch-required');
 assertSelectedRuntime(selection);const referenceSources=stockReferenceSources(selection);const input=parse(args),raw=readOwned(input.file);need(hash(raw)===input.digest,'review-digest');const review=decodePublicStockJson(raw);
 validatePublicStockInventory(selection,review,Math.floor(Date.now()/1000));
 const refs=[...referenceSources,{value:{path:CHILD,sha256:selection.childSha256},privateFile:false},
  {value:{path:path.join(ROOT,'scripts/control-basicswap-stock-maker.py'),sha256:selection.makerSha256},privateFile:false},
  {value:{path:path.join(ROOT,'packages/e2e/fixtures/basicswap-mainnet-budget.mjs'),sha256:selection.budgetModuleSha256},privateFile:false},
  {value:{path:path.join(ROOT,'packages/e2e/scripts/basicswap-public-stock-budget.mjs'),sha256:selection.comparisonModuleSha256},privateFile:false},
  ...['observer','helper','stock_plan'].map(name=>({value:{path:review.sources[name+'_path'],sha256:review.sources[name+'_sha256']},privateFile:name==='stock_plan'}))];
 for(const ref of refs){reference(ref.value,ref.privateFile);ref.identity=identity(fs.lstatSync(ref.value.path,{bigint:true}));}
 const stockPlan=JSON.parse(reference({path:review.sources.stock_plan_path,sha256:selection.stockPlanSha256}));
 let owner,value,primary,caught=false;const cleanup=[];
 try{owner=MainnetCampaignBudget.open(selection.campaignDirectory,selection.campaign);
  const binding={ordinary:true,inventory:true,inventoryRelays:stockPlan.relays,operation:'inspect',exposure:{snapshot:owner.snapshot(),pendingCustody:[],retiredOfferIds:[],retainedDigest32:null},refs,reviewPath:input.file,reviewDigest:input.digest,childSha256:selection.childSha256};
  value=await runOwnedStockChild(selection,review,{case32:input.digest},binding,owner);
 }catch(error){caught=true;primary=error;}
 const unknown=retireStockBudget(owner,caught,primary,cleanup);if(caught||cleanup.length)throw retired(caught,primary,cleanup,unknown);
 if(selection.schema===2)return Object.freeze({...value,referenceEvidence:persistStockReferenceObservation(os.homedir(),input.digest,value.referenceObservation)});
 return value;
}


async function creditMain(args){
 const selected=PUBLIC_CREDIT_ADMISSION;need(selected!==null&&ADMISSION===null,'credit-source-admission-unavailable');
 const selection=selected.inventory;assertInventorySelectionWindow(selection);
 need(process.platform==='darwin'&&process.execArgv.length===0&&!process.env.NODE_OPTIONS&&!process.env.NODE_PATH&&path.isAbsolute(process.argv[1])&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url),'fixed-node-launch-required');
 assertSelectedRuntime(selection);const referenceSources=stockReferenceSources(selection);const input=parse(args),raw=readOwned(input.file);need(hash(raw)===input.digest,'review-digest');const review=decodePublicStockJson(raw);
 validatePublicStockCredit(selected,review,Math.floor(Date.now()/1000));
 const evidence=review.evidence,acceptPlan=decodePublicStockJson(reference(evidence.acceptPlan)),publishReview=decodePublicStockJson(reference(evidence.publishReview));
 const controller=decodePublicStockJson(reference(acceptPlan.controller));
 let originalReferenceEvidence=null;if(selected.original.schema===2){exact(controller.referenceEvidence,['path','sha256']);need(HASH.test(controller.case?.case_id)&&controller.referenceEvidence.path===path.join(os.homedir(),'Build','smirk-stock-reference-evidence',controller.case.case_id+'.json'),'fixed-stock-reference-evidence');originalReferenceEvidence=reference(controller.referenceEvidence);}
 exact(publishReview,['schema','kind','controller','nativeFacts','valid_until',...(Object.hasOwn(publishReview,'retired')?['retired']:[])]);
 need(publishReview.schema===3&&publishReview.kind==='ordinary-stock-operation'&&publishReview.nativeFacts===null&&publishReview.controller&&acceptPlan?.nativeFacts&&acceptPlan.controller,'credit-original-review');
 const publishedController=decodePublicStockJson(reference(publishReview.controller));
 need(same(publishedController,{...controller,action:{operation:'publish'}})&&publishReview.valid_until===acceptPlan.valid_until&&selected.depositAddressSha256===controller.case.wow_address_sha256,'credit-original-publication');
 const journal=controller.case.directory;
 for(const [key,name]of [['publishIntent','publish.intent.json'],['publishReceipt','publish.receipt.json'],['acceptIntent','accept.intent.json'],['acceptReceipt','accept.receipt.json']])need(evidence[key].path===path.join(journal,name),'credit-original-journal');
 const refs=[...referenceSources,...(originalReferenceEvidence?[{value:controller.referenceEvidence,privateFile:true}]:[]),{value:{path:CHILD,sha256:selection.childSha256},privateFile:false},
  {value:{path:path.join(ROOT,'scripts/control-basicswap-stock-maker.py'),sha256:selection.makerSha256},privateFile:false},
  {value:{path:path.join(ROOT,'packages/e2e/fixtures/basicswap-mainnet-budget.mjs'),sha256:selection.budgetModuleSha256},privateFile:false},
  {value:{path:path.join(ROOT,'packages/e2e/scripts/basicswap-public-stock-budget.mjs'),sha256:selection.comparisonModuleSha256},privateFile:false},
  ...['observer','helper','stock_plan'].map(name=>({value:{path:review.sources[name+'_path'],sha256:review.sources[name+'_sha256']},privateFile:name==='stock_plan'})),
  ...[selected.creditSource,selected.retirement,selected.worker,...Object.values(selected.support)].map(value=>({value,privateFile:false})),
  ...[evidence.acceptPlan,evidence.publishReview,evidence.publishIntent,evidence.publishReceipt,evidence.acceptIntent,evidence.acceptReceipt,evidence.claim,acceptPlan.controller,acceptPlan.nativeFacts,publishReview.controller].map(value=>({value,privateFile:true}))];
 need(selected.creditSource.path===path.join(ROOT,'scripts/inspect-basicswap-stock-wow-recipient.py')&&selected.retirement.path===path.join(ROOT,'scripts/retire-basicswap-unstarted-case.py'),'credit-source-path');
 for(const ref of refs){reference(ref.value,ref.privateFile);ref.identity=identity(fs.lstatSync(ref.value.path,{bigint:true}));}
 const stockPlan=JSON.parse(reference({path:review.sources.stock_plan_path,sha256:selection.stockPlanSha256}));
 const fixedCreditSelection={support:selected.support,retirement:selected.retirement,node:fs.realpathSync(process.execPath),nodeSha256:selection.nodeSha256,worker:selected.worker.path,workerSha256:selected.worker.sha256,cwd:ROOT,mainAddressSha256:selected.mainAddressSha256,depositAddressSha256:selected.depositAddressSha256,daemon:stockPlan.wow_daemon};
 const creditSelectionDigest=hash(Buffer.from(stable(fixedCreditSelection)));
 let owner,value,primary,caught=false;const cleanup=[];
 try{owner=MainnetCampaignBudget.open(selection.campaignDirectory,selection.campaign);
  const checkCase=()=>{
   const factsRaw=reference(acceptPlan.nativeFacts),claimRaw=reference(evidence.claim),claim=decodePublicStockJson(claimRaw);
   compareForwardFollowerClaim({selected:selected.original,plan:acceptPlan,controller,factsRaw,claimRaw,publishIntentRaw:reference(evidence.publishIntent),publishReceiptRaw:reference(evidence.publishReceipt),acceptIntentRaw:reference(evidence.acceptIntent),acceptReceiptRaw:reference(evidence.acceptReceipt),publishReviewDigest:evidence.publishReview.sha256,acceptReviewDigest:evidence.acceptPlan.sha256,acceptedAt:evidence.acceptedAt,now:Math.floor(Date.now()/1000),home:os.homedir(),budget:owner,referenceEvidence:originalReferenceEvidence});
   const o=claim.observation,c=controller.case;
   need(same(review.candidate,{case32:c.case_id,offerId28:claim.offerId28,bidId28:o.bid.id28,native:{role:'forward-requester-follower',direction:'LtcForWow',offerId28:claim.offerId28,bidId28:o.bid.id28,session32:o.session32,depositTransaction32:o.deposit.txid32,depositWireDigest32:o.recovery.depositWireDigest32},ltcAtoms:c.ltc_atoms,wowAtoms:c.wow_atoms,maxSweepFeeAtoms:c.wow_fee_reserve_atoms}),'credit-native-case-changed');
  };
  checkCase();const binding={ordinary:true,inventory:true,credit:true,creditSelection:selected,creditSelectionDigest,operation:'inspect',exposure:{snapshot:owner.snapshot(),pendingCustody:[],retiredOfferIds:[],retainedDigest32:null},refs,reviewPath:input.file,reviewDigest:input.digest,childSha256:selection.childSha256};
  value=await runOwnedStockChild(selection,review,{case32:input.digest},binding,owner);checkCase();
 }catch(error){caught=true;primary=error;}
 const unknown=retireStockBudget(owner,caught,primary,cleanup);if(caught||cleanup.length)throw retired(caught,primary,cleanup,unknown);return value;
}

export function readCompletedPublicStockPrior(old,refs,modern=false) {
    exact(old.evidence,['case_review','stock_completion','ltc_settlement','wow_settlement','campaign_snapshot',...(modern?['reference_observation']:[])]);
    const plan=decodePublicStockJson(reference(old.evidence.case_review)),original=decodePublicStockJson(reference(plan.controller));
    const saved=decodeReviewedStockEvidence(reference(old.evidence.campaign_snapshot));
    need(plan.nativeFacts!==null&&typeof plan.nativeFacts==='object','public-stock-completed-native-facts-required');
    decodePublicStockJson(reference(plan.nativeFacts));
    if(modern)need(HASH.test(original.case?.case_id)&&same(old.evidence.reference_observation,original.referenceEvidence)&&old.evidence.reference_observation.path===path.join(os.homedir(),'Build','smirk-stock-reference-evidence',original.case.case_id+'.json'),'fixed-stock-reference-evidence');
    refs.push({value:plan.controller,privateFile:true},{value:plan.nativeFacts,privateFile:true});
    for(const value of Object.values(old.evidence))refs.push({value,privateFile:true});
    if(plan.completed){exact(plan.completed,['source','baseline','independentReview']);for(const [key,value]of Object.entries(plan.completed))refs.push({value,privateFile:key!=='source'});}
    return {plan,controller:original,snapshot:saved.snapshot??saved,...(modern?{referenceEvidence:reference(old.evidence.reference_observation)}:{})};
}

export function readCompletedPublicStockPriors(baseline,refs) {
  need(Array.isArray(baseline.prior)&&baseline.prior.length>0&&baseline.prior.length<=3,'public-stock-completed-prior-bound');
  return baseline.prior.map(old=>readCompletedPublicStockPrior(old,refs,baseline.schema===2));
}

function selectedCampaignBaseline(profile){
 exact(profile.campaignBaseline,['path','sha256']);need(Array.isArray(profile.oldCampaignIntentIds)&&profile.oldCampaignIntentIds.length<=64&&new Set(profile.oldCampaignIntentIds).size===profile.oldCampaignIntentIds.length&&profile.oldCampaignIntentIds.every(id=>typeof id==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(id)),'private-p8-baseline-intents');
 const raw=reference(profile.campaignBaseline);
 // The Bob book owner retains its hash-bound baseline in original JSON field order.
 const snapshot=profile.pairId==='btc-xmr'?decodeReviewedStockEvidence(raw):decodePublicStockJson(raw);
 return {snapshot,node:identity(fs.lstatSync(profile.campaignBaseline.path,{bigint:true}))};
}
function checkSelectedCampaignBaseline(owner,profile,baseline){
 need(identity(fs.lstatSync(profile.campaignBaseline.path,{bigint:true}))===baseline.node,'private-p8-baseline-changed');reference(profile.campaignBaseline);
 return verifyCampaignBaseline(owner.snapshot(),baseline.snapshot,profile.oldCampaignIntentIds);
}
function retainedStockEvidence(references,refs){
 return Object.fromEntries(Object.entries(references).map(([key,value])=>{
  const bytes=reference(value);
  refs.push({value,privateFile:true,identity:identity(fs.lstatSync(value.path,{bigint:true}))});
  return [key,bytes];
 }));
}
function failedDebianStockEvidence(selected,refs){
 return retainedStockEvidence(selected.failedDebianPredecessor.evidence,refs);
}
function btcAccountingInputs({owner:selected,precharge:profile,btcAccountingSuccessor:admission},case32,now,refs){
 need(admission.case32===case32,'btc-successor-case');
 const home=os.homedir(),scope=btcSuccessorReferences(admission,selected,profile,home);
 const failed=retainedStockEvidence(scope.failed,refs),expired=retainedStockEvidence(scope.expired,refs);
 const {baseline,readiness}=retainedStockEvidence({baseline:scope.baseline,readiness:scope.readiness},refs);
 const evidence={failed,expired,baseline,readiness};
 if(scope.received)evidence.received=retainedStockEvidence(scope.received,refs);
 return {proof:verifyBtcSuccessorAccounting({admission,selected,profile,evidence,now,home}),failed};
}
function reserveBtcAccountingPublication(owner,accounting,controller,attempt,review,refs,publishRecovery){
 const recovering=publishRecovery!==null;
 need(preIntentJournal(controller)===null
  &&(recovering?attempt.index===1&&attempt.resume===publishRecovery['000.retired.json']
    :attempt.index===0&&attempt.resume===null),'btc-successor-publication-already-attempted');
 const {stockRows}=inspectBtcSuccessorBook(accounting.proof,owner.snapshot(),controller,recovering?'publish-recovery':'publish');
 for(const ref of refs){
  reference(ref.value,ref.privateFile);
  need(identity(fs.lstatSync(ref.value.path,{bigint:true}))===ref.identity,'retained-input-identity-changed');
 }
 need(Date.now()<review.valid_until*1000,'btc-successor-publish-expired');
 if(!recovering){
  const result=owner.reserveBatch(stockRows);
  need(result.status==='reserved','btc-successor-fresh-reservations-required');
 }
 const snapshot=owner.snapshot();
 need(inspectBtcSuccessorBook(accounting.proof,snapshot).state==='stock-reserved','btc-successor-stock-rows-missing');
 return Object.freeze({case32:controller.case.case_id,rows:stockRows,snapshot,
  pendingCustody:Object.freeze([]),retiredOfferIds:Object.freeze([]),retainedDigest32:null});
}
function c8HistoryInput(selection,case32,now,refs){
 const entry=selection?.retainedC8;
 if(!entry)return null;
 const evidence=Object.fromEntries(Object.entries(entry.evidence).map(([key,value])=>{
  const raw=reference(value);
  refs.push({value,privateFile:true,identity:identity(fs.lstatSync(value.path,{bigint:true}))});
  return [key,raw];
 }));
 return readPrivateP8RetainedC8(entry,evidence,case32,selection.quietHistory,now);
}
function ac2HistoryInput(selection,case32,now,refs,c8=null){
 const entry=selection.retainedAc2,raw=reference(entry.expiry);
 refs.push({value:entry.expiry,privateFile:true,identity:identity(fs.lstatSync(entry.expiry.path,{bigint:true}))});
 return readPrivateP8RetainedAc2(entry,raw,case32,c8?{...selection.quietHistory,terminalSnapshot:c8.previousSnapshot}:selection.quietHistory,now);
}
async function ordinaryMain(args, session=false, privateSelection=null, publishRecovery=null, quietHistory=null, refunded=null, unfunded=null, unfundedSuccessor=null, retainedC09=null, acceptSuccessor=null) {
  const selection=privateSelection?.owner??PUBLIC_ADMISSION,nativeProfile=privateSelection?.precharge??PUBLIC_NATIVE_PRECHARGE_ADMISSION;need(selection!==null&&ADMISSION===null,'ordinary-source-admission-unavailable');
  need(nativeProfile!==null,'native-precharge-source-admission-unavailable');
  need(process.platform==='darwin'&&process.execArgv.length===0&&!process.env.NODE_OPTIONS&&!process.env.NODE_PATH&&path.isAbsolute(process.argv[1])&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url),'fixed-node-launch-required');
  assertSelectedRuntime(selection);
  const referenceSources=stockReferenceSources(selection);
  const input=parse(args),raw=readOwned(input.file);need(hash(raw)===input.digest,'review-digest');const review=decodePublicStockJson(raw);
  exact(review,['schema','kind','controller','nativeFacts','valid_until',...(Object.hasOwn(review,'retired')?['retired']:[]),...(Object.hasOwn(review,'completed')?['completed']:[])]);
  const controller=decodePublicStockJson(reference(review.controller)),facts=review.nativeFacts===null?null:decodePublicStockJson(reference(review.nativeFacts));
  let verifyBidDecision;
  if(controller.case?.case_id===LTC_MINIMUM_PUBLICATION.case32&&controller.action?.operation==='accept'){
    need(session&&acceptSuccessor?.kind===LTC_MINIMUM_ACCEPT_KIND&&facts!==null,'private-p8-minimum-bid-session');
    const {verifyMinimumBidApproval}=await import('./native-p8-minimum-bid-review.mjs');
    const commit=execFileSync('/usr/bin/git',['-C',ROOT,'rev-parse','HEAD'],{
      encoding:'utf8',timeout:5000,env:{PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_NO_REPLACE_OBJECTS:'1'},
    }).trim();
    verifyBidDecision=()=>verifyMinimumBidApproval(input.digest,commit);
    verifyBidDecision();
  }
  let modernEvidence=null;
  if(selection.schema===2){exact(controller.referenceEvidence,['path','sha256']);need(HASH.test(controller.case?.case_id)&&controller.referenceEvidence.path===path.join(os.homedir(),'Build','smirk-stock-reference-evidence',controller.case.case_id+'.json'),'fixed-stock-reference-evidence');modernEvidence=reference(controller.referenceEvidence);}
  const predecessorRefs=[],planTime=Math.floor(Date.now()/1000);
  let btcAccounting=null;
  if(privateSelection?.btcAccountingSuccessor){
    const accepting=acceptSuccessor!==null&&btcPublishedAccept(acceptSuccessor);
    need((!publishRecovery||!accepting)&&!quietHistory&&!review.retired&&!review.completed
      &&(accepting?session&&controller.action.operation==='accept'&&facts!==null
        :!session&&controller.action.operation==='publish'&&facts===null&&!acceptSuccessor),
    'btc-successor-publish-only');
    btcAccounting=btcAccountingInputs(privateSelection,controller.case.case_id,planTime,predecessorRefs);
  }
  const predecessorEvidence=btcAccounting?.failed
    ??(Object.hasOwn(selection,'failedDebianPredecessor')?failedDebianStockEvidence(selection,predecessorRefs):null);
  const cell=validatePublicStockPlan(selection,review,controller,facts,planTime,os.homedir(),modernEvidence,predecessorEvidence);
  if(privateSelection)validatePrivateP8StockOperation(nativeProfile,controller,cell,session?'accept':'publish');
  const minimumPublish=cell.operation==='publish'&&Object.hasOwn(selection,'minimumQuoteSha256');
  if(minimumPublish)need(planTime+controller.case.offer_ttl_secs+90<controller.case.valid_until,'minimum-publication-full-ttl-required');
  const successorRefs=[];
  if(acceptSuccessor){
    need(session&&privateSelection,'private-p8-accept-successor-scope');
    const intent={path:path.join(controller.case.directory,'publish.intent.json'),sha256:acceptSuccessor.publishIntentSha256};
    const receipt={path:path.join(controller.case.directory,'publish.receipt.json'),sha256:acceptSuccessor.publishReceiptSha256};
    verifyPrivateP8AcceptSuccessor(acceptSuccessor,controller,facts,reference(intent),reference(receipt));
    successorRefs.push(...[intent,receipt].map(value=>({value,privateFile:true})));
  }
  need(!quietHistory||privateSelection&&quietHistory.case32===controller.case.case_id&&controller.case.pairId==='ltc-wow'&&!review.retired&&!review.completed
    &&(!Object.hasOwn(quietHistory,'expiredBidSha256')||session),'private-p8-quiet-history-case');
  const completedSelection=selectPublicStockCompletedHistory(PUBLIC_COMPLETED_HISTORY_ADMISSION,review,controller,os.homedir(),ROOT);
  const refs=[...referenceSources,...predecessorRefs,...successorRefs,...(modernEvidence?[{value:controller.referenceEvidence,privateFile:true}]:[]),{value:review.controller,privateFile:true},...(review.nativeFacts===null?[]:[{value:review.nativeFacts,privateFile:true}]),
    {value:{path:path.join(ROOT,'packages/e2e/fixtures/basicswap-mainnet-budget.mjs'),sha256:selection.budgetModuleSha256},privateFile:false},{value:{path:path.join(ROOT,'packages/e2e/scripts/basicswap-public-stock-budget.mjs'),sha256:selection.comparisonModuleSha256},privateFile:false},
    {value:{path:CHILD,sha256:selection.childSha256},privateFile:false},{value:{path:path.join(ROOT,'scripts/control-basicswap-stock-maker.py'),sha256:selection.makerSha256},privateFile:false},
    ...['observer','helper','stock_plan'].map(name=>({value:{path:controller.sources[name+'_path'],sha256:controller.sources[name+'_sha256']},privateFile:name==='stock_plan'}))];
  const prior=[],offerIds=[],priorObservations=[];if(review.retired){need(review.retired.source.path===path.join(ROOT,'scripts/retire-basicswap-unstarted-case.py'),'fixed-retirement-owner-required');refs.push({value:review.retired.source,privateFile:false});for(const retired of review.retired.prior){const original=decodePublicStockJson(reference(retired.controller));need(original.schema===(selection.schema===2?5:4)&&original.case&&HASH.test(original.case.case_id)&&original.case.directory===path.join(os.homedir(),'Library/Application Support','Smirk-stock-maker-'+original.case.case_id)&&retainedMakerSource(original.schema,original.sources?.self_sha256,selection.makerSha256),'retained-maker-journal-scope');prior.push(original);if(selection.schema===2){need(same(retired.reference_observation,original.referenceEvidence)&&original.referenceEvidence.path===path.join(os.homedir(),'Build','smirk-stock-reference-evidence',original.case.case_id+'.json'),'fixed-stock-reference-evidence');priorObservations.push(reference(original.referenceEvidence));refs.push({value:original.referenceEvidence,privateFile:true});}offerIds.push(decodePublicStockJson(reference({path:path.join(original.case.directory,'publish.receipt.json'),sha256:retired.files['publish.receipt.json']})).offer_id);refs.push({value:retired.controller,privateFile:true},{value:retired.envelope,privateFile:true});for(const [name,sha256]of Object.entries(retired.files))refs.push({value:{path:path.join(original.case.directory,name),sha256},privateFile:true});}}
  let completed=null;
  if(completedSelection){
   const completedRefs=review.completed;
   for(const [key,value]of Object.entries(completedRefs))refs.push({value,privateFile:key!=='source'});
   const baseline=decodePublicStockJson(reference(completedRefs.baseline)),approval=decodePublicStockJson(reference(completedRefs.independentReview));
   const prior=readCompletedPublicStockPriors(baseline,refs);
   for(const value of [baseline.stock?.initial_inventory,baseline.quiet_inventory])refs.push({value,privateFile:true});
   completed=verifyPublicStockCompletedBudget(selection,controller,baseline,approval,prior,Math.floor(Date.now()/1000),os.homedir());
  }
  const retainedEvidence = admission => admission ? Object.fromEntries(Object.entries(admission.evidence).map(([key,value])=>{
    refs.push({value,privateFile:true});
    return [key,reference(value)];
  })) : null;
  const observedAt=Math.floor(Date.now()/1000);
  const c8=c8HistoryInput(privateSelection,controller.case.case_id,observedAt,refs);
  const ac2=privateSelection?.retainedAc2?ac2HistoryInput(privateSelection,controller.case.case_id,observedAt,refs,c8):null;
  const refundEvidence=retainedEvidence(refunded),unfundedEvidence=retainedEvidence(unfunded);
  const successorEvidence=retainedEvidence(unfundedSuccessor), heldEvidence=retainedEvidence(retainedC09);
  for(const ref of refs){
   reference(ref.value,ref.privateFile);
   const observed=identity(fs.lstatSync(ref.value.path,{bigint:true}));
   need(!ref.identity||ref.identity===observed,'retained-input-identity-changed');
   ref.identity=observed;
  }
  const baseline=Object.hasOwn(nativeProfile,'campaignBaseline')?selectedCampaignBaseline(nativeProfile):null;
  if(baseline)refs.push({value:nativeProfile.campaignBaseline,privateFile:true,identity:baseline.node});
  let owner,value,primary,caught=false;const cleanup=[];
  try{owner=MainnetCampaignBudget.open(selection.campaignDirectory,selection.campaign);
    if(baseline)checkSelectedCampaignBaseline(owner,nativeProfile,baseline);
    verifyNativePrecharge(owner,nativeProfile,selection,controller,facts,cell);
    const attempt=inspectPreIntentAttempt(selection,review,controller,input,owner,publishRecovery);
    if(minimumPublish){
      need(attempt.index===0&&attempt.resume===null&&preIntentJournal(controller)===null,'minimum-publication-already-attempted');
      need(hash(Buffer.from(stable(owner.snapshot())))==='20771ffbb89fcd0a47b6f7fd12d73f58466ac7e0fdf1d1e4a2a22eff7f9da1fc','minimum-publication-precharge-changed');
    }
    for(const ref of attempt.refs){reference(ref.value,ref.privateFile);ref.identity=identity(fs.lstatSync(ref.value.path,{bigint:true}));refs.push(ref);}
    const refundProof=refunded?provePrivateP8RefundedStockCase(owner.snapshot(),selection,controller,refunded,refundEvidence):null;
    const now=Math.floor(Date.now()/1000),terminalSnapshot=quietHistory?.terminalSnapshot;
    const firstSnapshot=unfundedSuccessor?.priorTerminalSnapshot??terminalSnapshot;
    const unfundedProof=unfunded?provePrivateP8UnfundedStockCase(owner.snapshot(),selection,controller,unfunded,unfundedEvidence,refundProof,firstSnapshot,now):refundProof;
    const secondSnapshot=retainedC09?.priorTerminalSnapshot??terminalSnapshot;
    const successorProof=unfundedSuccessor?provePrivateP8UnfundedStockCase(owner.snapshot(),selection,controller,unfundedSuccessor,successorEvidence,unfundedProof,secondSnapshot,now):unfundedProof;
    const c09History=ac2?{...quietHistory,...ac2.prior}:quietHistory;
    const c09Proof=retainedC09?provePrivateP8RetainedC09(owner.snapshot(),selection,controller,retainedC09,heldEvidence,successorProof,c09History,now):successorProof;
    const ac2Proof=ac2?provePrivateP8RetainedAc2(owner.snapshot(),controller.case.case_id,c09Proof,ac2,c8):c09Proof;
    const retainedProof=c8?provePrivateP8RetainedC8(owner.snapshot(),selection,controller,ac2Proof,c8):ac2Proof;
    let btcExposure;
    if(btcAccounting&&session){
      need(attempt.index===0&&attempt.resume===null&&preIntentJournal(controller)!==null,
        'btc-successor-accept-already-attempted');
      const snapshot=owner.snapshot(),{stockRows}=inspectBtcSuccessorBook(btcAccounting.proof,snapshot,controller,'accept');
      btcExposure=Object.freeze({case32:controller.case.case_id,rows:stockRows,snapshot,
        pendingCustody:Object.freeze([]),retiredOfferIds:Object.freeze([]),retainedDigest32:null});
    }else if(btcAccounting)btcExposure=reserveBtcAccountingPublication(owner,btcAccounting,controller,attempt,review,refs,publishRecovery);
    const exposure=btcExposure??reservePublicStockExposure(owner,selection,controller,review.retired?{retired:review.retired,prior,offerIds,...(selection.schema===2?{observations:priorObservations}:{})}:null,attempt.resume?owner.snapshot():null,completed,os.homedir(),retainedProof);
    beginPreIntentAttempt(attempt,controller,exposure);
    const binding={ordinary:true,verifyBidDecision,...(btcAccounting?{btcAccounting:true}:{}),...(session?{session:true,onSession:value=>fs.writeSync(3,JSON.stringify(value)+'\n')} : {}),operation:cell.operation,controller,exposure,completed,refs,attempt,quietHistory,reviewPath:input.file,reviewDigest:input.digest,childSha256:selection.childSha256};
    value=await runOwnedStockChild(selection,review,{case32:controller.case.case_id},binding,owner);
  }catch(error){caught=true;primary=error;}
  const unknown=retireStockBudget(owner,caught,primary,cleanup);if(caught||cleanup.length)throw retired(caught,primary,cleanup,unknown);return value;
}
function assertNativePrechargeEntry(selected=PUBLIC_ADMISSION,profile=PUBLIC_NATIVE_PRECHARGE_ADMISSION) {
  need(selected!==null&&profile!==null&&ADMISSION===null,'native-precharge-source-admission-unavailable');
  need(process.platform==='darwin'&&process.execArgv.length===0&&!process.env.NODE_OPTIONS&&!process.env.NODE_PATH
    &&path.isAbsolute(process.argv[1])&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url),'fixed-node-launch-required');
  assertSelectedRuntime(selected);
}
async function nativePrechargeMain(args, privateSelection=null) {
  const selected=privateSelection?.owner??PUBLIC_ADMISSION,profile=privateSelection?.precharge??PUBLIC_NATIVE_PRECHARGE_ADMISSION;
  assertNativePrechargeEntry(selected,profile);
  const input=parse(args),raw=readOwned(input.file);need(hash(raw)===input.digest,'review-digest');
  const review=decodePublicStockJson(raw);exact(review,['schema','kind','selectionSha256','valid_until']);
  const now=Math.floor(Date.now()/1000);
  need(review.schema===1&&review.kind==='ordinary-native-exposure-precharge'&&review.selectionSha256===hash(Buffer.from(stable(profile)))
    &&Number.isSafeInteger(review.valid_until)&&review.valid_until>0&&review.valid_until<=profile.notAfter,'native-precharge-review');
  const rows=nativePrechargeRows(profile,selected);
  const predecessorRefs=[];
  const c8=c8HistoryInput(privateSelection,profile.cases[0].caseId,now,predecessorRefs);
  const ac2=privateSelection?.retainedAc2?ac2HistoryInput(privateSelection,profile.cases[0].caseId,now,predecessorRefs,c8):null;
  const btcAccounting=privateSelection?.btcAccountingSuccessor
    ?btcAccountingInputs(privateSelection,profile.cases[0].caseId,now,predecessorRefs):null;
  if(!btcAccounting&&Object.hasOwn(selected,'failedDebianPredecessor')){
    const proof=failedDebianStockEvidence(selected,predecessorRefs);
    verifyFailedDebianStockPredecessor(selected,proof,profile.cases[0].caseId,now,os.homedir());
  }
  const refs=[{path:path.join(ROOT,'packages/e2e/fixtures/basicswap-mainnet-budget.mjs'),sha256:selected.budgetModuleSha256},
    {path:path.join(ROOT,'packages/e2e/scripts/basicswap-public-stock-budget.mjs'),sha256:selected.comparisonModuleSha256}];
  for(const ref of refs){reference(ref,false);ref.identity=identity(fs.lstatSync(ref.path,{bigint:true}));}
  const baseline=Object.hasOwn(profile,'campaignBaseline')?selectedCampaignBaseline(profile):null;
  let owner,value,snapshot,primary,caught=false;const cleanup=[];
  try{owner=MainnetCampaignBudget.open(profile.campaignDirectory,profile.campaign);
    if(baseline)checkSelectedCampaignBaseline(owner,profile,baseline);
    const before=owner.snapshot(),alreadyCharged=nativePrechargePresent(before,rows);
    if(ac2)inspectPrivateP8Ac2Checkpoint(before,ac2.case32,c8);
    if(btcAccounting)inspectBtcSuccessorBook(btcAccounting.proof,before);
    need(alreadyCharged||(review.valid_until>now&&review.valid_until<=now+86400),'native-precharge-expired');
    if(!alreadyCharged)checkNativePrechargeCapacity(before,rows,selected,profile);
    for(const ref of predecessorRefs){reference(ref.value);need(identity(fs.lstatSync(ref.value.path,{bigint:true}))===ref.identity,'retained-input-identity-changed');}
    value=owner.reserveBatch(rows);
    need(!alreadyCharged||value.status==='reconcile_only','native-precharge-reconciliation-required');
    need(value.reservations.length===rows.length&&value.reservations.every(row=>row.reportedTransactionId===null),'native-precharge-reconciliation-required');
    if(baseline)checkSelectedCampaignBaseline(owner,profile,baseline);
    snapshot=owner.snapshot();need(nativePrechargePresent(snapshot,rows),'native-precharge-reconciliation-required');
    if(ac2)inspectPrivateP8Ac2Checkpoint(snapshot,ac2.case32,c8);
    if(btcAccounting)inspectBtcSuccessorBook(btcAccounting.proof,snapshot);
    for(const ref of refs){const binding={path:ref.path,sha256:ref.sha256};reference(binding,false);need(identity(fs.lstatSync(ref.path,{bigint:true}))===ref.identity,'retained-input-identity-changed');}
    for(const ref of predecessorRefs){reference(ref.value);need(identity(fs.lstatSync(ref.value.path,{bigint:true}))===ref.identity,'retained-input-identity-changed');}
    need(hash(readOwned(input.file))===input.digest,'review-changed');
  }catch(error){caught=true;primary=error;}
  const unknown=retireStockBudget(owner,caught,primary,cleanup);if(caught||cleanup.length)throw retired(caught,primary,cleanup,unknown);
  return Object.freeze({schema:1,kind:'ordinary-native-exposure-accounting',status:value.status,selectionSha256:review.selectionSha256,reviewSha256:input.digest,
    campaignSnapshotSha256:hash(Buffer.from(stable(snapshot))),cumulativeReserved:snapshot.cumulativeReserved,financialAuthority:false,sendPermission:false,settlementVerified:false});
}
/** A normal stock assertion is a hint. Native Core still owns every chain proof. */
export function verifyPrivateP8StockStatus(value,controller,now){
 exact(value,['schema','phase','case32','sourceCommit','protocol','pairId','direction','offerId28','bidId28','observedAt','stateUpdatedAt','bidState','privacyLockObserved','completed','confirmationDepth','stockAssertionOnly','financialAuthority','settlementVerified']);
 const c=controller.case,pair=publicStockPair(c.pairId);
 need(pair.directions.includes(c.direction)&&controller.schema===5&&controller.action.operation==='accept'&&value.schema===1&&value.phase==='bid-status'
  &&value.case32===c.case_id&&value.sourceCommit===c.source_commit&&value.protocol===8&&c.protocol===8
  &&value.pairId===pair.pairId&&value.direction===c.direction&&value.offerId28===controller.action.offer_id&&value.bidId28===controller.action.bid_id,'private-p8-status-binding');
 need(Number.isSafeInteger(now)&&Number.isSafeInteger(value.observedAt)&&value.observedAt<=now&&now-value.observedAt<30
  &&(value.stateUpdatedAt===null||Number.isSafeInteger(value.stateUpdatedAt)&&value.stateUpdatedAt>0&&value.stateUpdatedAt<=value.observedAt),'private-p8-status-time');
 need([1,2,3,4,5,6,7,8,9,10,11,12,13,15,20,27,28,29,30,32,34].includes(value.bidState)
  &&value.privacyLockObserved===[8,11,12,13,15].includes(value.bidState)&&value.completed===(value.bidState===8)
  &&value.confirmationDepth===null&&value.stockAssertionOnly===true&&value.financialAuthority===false&&value.settlementVerified===false,'private-p8-status-assertion');
 return Object.freeze({...value});
}
export function validatePrivateP8StockOperation(profile,controller,cell,operation) {
  need(Object.hasOwn(profile,'campaignBaseline')&&isPrivateP8Precharge(profile)
    &&profile.cases.length===1&&profile.cases[0].caseId===controller.case.case_id
    &&controller.schema===5&&controller.action.operation===operation
    &&cell.role==='reverse-requester-leader','private-p8-source-scope');
}

/** Starts only the fixed source-selected single-case owner. Hashes bind data, never grant authority. */
function selectPrivateP8Admission(pairId,caseId=null,pairs=privateP8StockSelection()){
 const pair=publicStockPair(pairId),entry=pairs[pair.pairId],selected=entry?.terms;
 need(selected!==null&&selected!==undefined,'private-p8-source-admission-unavailable');exact(selected,['owner','precharge']);
 const {owner,precharge}=selected;
 need(owner?.schema===2&&owner.kind==='ordinary-stock-owner-profile'&&(owner.pairId??'ltc-wow')===pair.pairId
  &&isPrivateP8Precharge(precharge)&&(precharge.pairId??'ltc-wow')===pair.pairId
  &&Object.hasOwn(precharge,'campaignBaseline')&&Array.isArray(precharge.cases)&&precharge.cases.length===1
  &&typeof precharge.cases[0].caseId==='string'&&HASH.test(precharge.cases[0].caseId)
  &&(caseId===null||precharge.cases[0].caseId===caseId),'private-p8-selected-case');
 if(Object.hasOwn(entry,'retainedAc2'))return {...selected,retainedAc2:entry.retainedAc2,retainedC8:entry.retainedC8,quietHistory:entry.quietHistory};
 return Object.hasOwn(entry,'btcAccountingSuccessor')?{...selected,btcAccountingSuccessor:entry.btcAccountingSuccessor}:selected;
}
/** Verify the source-selected stock owner before launching the requester. */
export function checkPrivateP8StockOwnerSource(pairId,case32){
 const pairs=privateP8StockSelection();
 const {owner}=selectPrivateP8Admission(pairId,case32,pairs);
 need(pairs[pairId]?.session===true,'private-p8-stock-session-closed');
 assertSelectedRuntime(owner);
 stockReferenceSources(owner);
 for(const [source,sha256] of [
  [CHILD,owner.childSha256],
  [path.join(ROOT,'scripts/control-basicswap-stock-maker.py'),owner.makerSha256],
  [path.join(ROOT,'packages/e2e/fixtures/basicswap-mainnet-budget.mjs'),owner.budgetModuleSha256],
  [path.join(ROOT,'packages/e2e/scripts/basicswap-public-stock-budget.mjs'),owner.comparisonModuleSha256],
 ])reference({path:source,sha256},false);
}
/** Source policy fixes the reservation rows; this only materializes their fresh data reference. */
export async function prechargePrivateP8StockOwner({pairId,directory,validUntil,campaign,campaignDirectory,oldIntentIds}){
 const pairs=privateP8StockSelection(),selected=selectPrivateP8Admission(pairId,null,pairs),profile=selected.precharge;
 need(!Object.hasOwn(pairs[pairId],'acceptSuccessor')&&pairs[pairId].publish!==null&&pairs[pairId].precharge!==null,'private-p8-reviewed-stock-operation');
 need(same(profile.campaign,campaign)&&same(selected.owner.campaign,campaign)&&profile.campaignDirectory===campaignDirectory&&selected.owner.campaignDirectory===campaignDirectory&&same(profile.oldCampaignIntentIds,oldIntentIds),'private-p8-original-campaign-binding');
 need(directory.startsWith(path.join(os.homedir(),'Build')+'/'),'private-p8-precharge-directory');privateDirectory(directory);
 need(Number.isSafeInteger(validUntil)&&validUntil>Math.floor(Date.now()/1000)&&validUntil<=profile.notAfter,'private-p8-precharge-window');
 const value={schema:1,kind:'ordinary-native-exposure-precharge',selectionSha256:hash(Buffer.from(stable(profile))),valid_until:validUntil};
 const sha256=createPrivateRecord(directory,'native-exposure-review.json',value),file=path.join(directory,'native-exposure-review.json');
 return nativePrechargeMain(['--review',file,'--expect-review',sha256],selected);
}
export function openPrivateP8StockOwner({pairId,reviewPath,reviewSha256}){
 const pairs=privateP8StockSelection(),pair=publicStockPair(pairId);
 need(pairs[pairId]?.session===true,'private-p8-stock-session-closed');
 const selected=selectPrivateP8Admission(pairId,null,pairs);
 const input=parse(['--review',reviewPath,'--expect-review',reviewSha256]),raw=readOwned(input.file);need(hash(raw)===input.digest,'review-digest');
 const review=decodePublicStockJson(raw),controller=decodePublicStockJson(reference(review.controller));
 need(controller.schema===5&&controller.action.operation==='accept'&&(controller.case.pairId??'ltc-wow')===pair.pairId,'private-p8-accept-plan');selectPrivateP8Admission(pairId,controller.case.case_id);
 let child,terminal,retirementKnown=false,diagnosticBytes=Buffer.alloc(0),outputBytes=0,childExited=false,childClosed=false,stopSent=false,accepted=false,acknowledged=false,latest=null,failed=null,closed=false,buffer='',bytes=0,ackResolve,ackReject;
 const waiters=new Set();const ack=new Promise((resolve,reject)=>{ackResolve=resolve;ackReject=reject;});ack.catch(()=>{});
 const stop=()=>{if(child&&!childExited&&!childClosed&&!stopSent){stopSent=true;need(child.kill('SIGTERM'),'private-p8-stop-unconfirmed');}};
 const fail=error=>{failed??=error;try{stop();}catch(stopping){failed=new AggregateError([failed,stopping],'Stock retirement unknown');}ackReject(failed);for(const waiter of waiters)waiter.reject(failed);waiters.clear();};
 const waitFor=(predicate,signal)=>new Promise((resolve,reject)=>{
  if(failed){reject(failed);return;}if(signal?.aborted){reject(signal.reason??new Error('Stock observation canceled'));return;}
  if(latest&&predicate(latest)){resolve(latest);return;}if(!accepted||closed){reject(new Error('Stock owner is unavailable'));return;}
  const waiter={predicate,resolve:value=>{signal?.removeEventListener('abort',abort);waiters.delete(waiter);resolve(value);},reject:error=>{signal?.removeEventListener('abort',abort);waiters.delete(waiter);reject(error);}};
  const abort=()=>waiter.reject(signal.reason??new Error('Stock observation canceled'));waiters.add(waiter);signal?.addEventListener('abort',abort,{once:true});
 });
 return Object.freeze({
  async accept(actualNativeFacts){
   need(!accepted&&!closed,'private-p8-accept-once');
   const saved=decodePublicStockJson(reference(review.nativeFacts));need(same(saved,actualNativeFacts),'private-p8-actual-native-facts');accepted=true;
   child=spawn(process.execPath,[fileURLToPath(import.meta.url),'--private-p8-session','--pair',pair.pairId,'--review',reviewPath,'--expect-review',reviewSha256],{cwd:ROOT,detached:false,shell:false,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:os.homedir(),PYTHONDONTWRITEBYTECODE:'1'},stdio:['ignore','pipe','pipe','pipe']});
   // Diagnostics are not public facts. Keep only bounded failure state, never raw output.
   child.once('exit',()=>{childExited=true;});child.stdout.on('data',chunk=>{outputBytes+=chunk.length;if(outputBytes>65536)fail(new Error('Stock output bound exceeded'));});child.stderr.on('data',chunk=>{if(diagnosticBytes.length+chunk.length>4096){fail(new Error('Stock diagnostic bound exceeded'));return;}diagnosticBytes=Buffer.concat([diagnosticBytes,chunk]);});child.once('error',fail);
   child.stdio[3].on('data',chunk=>{try{bytes+=chunk.length;need(bytes<=8*1024*1024&&chunk.every(byte=>byte===10||byte>=32&&byte<=126),'private-p8-channel-bound');buffer+=chunk.toString('ascii');let at;while((at=buffer.indexOf('\n'))>=0){const frame=buffer.slice(0,at);buffer=buffer.slice(at+1);need(frame.length<=4096,'private-p8-frame-bound');const value=JSON.parse(frame);if(value.phase==='result'){const readback=Object.hasOwn(value,'readbackDigest32');exact(value,['schema','phase','operation','offerId28','bidId28',...(readback?['readbackDigest32']:[])]);need(!acknowledged&&value.schema===1&&value.operation==='accept'&&value.offerId28===controller.action.offer_id&&value.bidId28===controller.action.bid_id,'private-p8-accept-binding');need(!readback||typeof value.readbackDigest32==='string'&&HASH.test(value.readbackDigest32),'private-p8-accept-readback-binding');acknowledged=true;ackResolve(Object.freeze({...value,stockAcknowledgementOnly:!readback,financialAuthority:false,settlementVerified:false}));}else{need(acknowledged,'private-p8-status-before-accept');const status=verifyPrivateP8StockStatus(value,controller,Math.floor(Date.now()/1000));need(!latest||status.observedAt>=latest.observedAt,'private-p8-status-regression');latest=status;for(const waiter of [...waiters])if(waiter.predicate(status))waiter.resolve(status);}}need(buffer.length<=4096,'private-p8-frame-bound');}catch(error){fail(error);}});
   child.stdio[3].on('error',fail);
   terminal=new Promise(resolve=>child.once('close',(code,signal)=>{childClosed=true;retirementKnown=code===0&&signal===null;let detail;try{detail=JSON.parse(diagnosticBytes.toString('utf8'));}catch{}diagnosticBytes=Buffer.alloc(0);if(code===1&&signal===null&&detail?.ok===false&&detail.retirementKnown===true&&detail.cleanupFailed===false)retirementKnown=true;if(!closed&&(code!==0||signal!==null||!latest?.completed||buffer.length)){const error=new Error('Stock owner ended without completed observation');if(typeof detail?.cause==='string'&&/^[a-z][a-z0-9_-]{1,127}$/.test(detail.cause))failures.set(error,detail.cause);fail(error);}resolve({code,signal});}));
   return ack;
  },
  waitPrivacyLock:signal=>waitFor(value=>value.privacyLockObserved,signal),
  waitCompleted:signal=>waitFor(value=>value.completed,signal),
  async close(){
   if(closed){need(!child||childClosed&&retirementKnown,'private-p8-retirement-unknown');return;}
   closed=true;ackReject(new Error('Stock owner closed'));for(const waiter of [...waiters])waiter.reject(new Error('Stock owner closed'));
   if(!child)return;stop();let timer;await Promise.race([terminal,new Promise(resolve=>{timer=setTimeout(resolve,10000);})]);clearTimeout(timer);
   need(childClosed&&retirementKnown,'private-p8-retirement-unknown');
  }
 });
}
export async function main(args = process.argv.slice(2)) {
  if(['--private-p8-session','--private-p8-publish','--private-p8-precharge'].includes(args[0])){
    need(args.length===7&&args[1]==='--pair'&&['ltc-wow','btc-xmr'].includes(args[2]),'private-p8-pair-argument');
    const pairId=args[2],pairs=privateP8StockSelection();
    const selected=selectPrivateP8Admission(pairId,null,pairs),reviewArgs=args.slice(3);
    if(args[0]==='--private-p8-session'){
      need(pairs[pairId]?.session===true,'private-p8-stock-session-closed');
      return ordinaryMain(reviewArgs,true,selected,null,pairs[pairId]?.quietHistory??null,pairs[pairId]?.refunded??null,pairs[pairId]?.unfunded??null,pairs[pairId]?.unfundedSuccessor??null,pairs[pairId]?.retainedC09??null,pairs[pairId]?.acceptSuccessor??null);
    }
    const precharge=args[0]==='--private-p8-precharge',operation=precharge?'precharge':'publish';
    const input=parse(reviewArgs);
    const entry=pairs[pairId];
    need(!Object.hasOwn(entry,'acceptSuccessor')&&entry[operation]===input.digest,'private-p8-reviewed-stock-operation');
    return precharge?nativePrechargeMain(reviewArgs,selected):ordinaryMain(reviewArgs,false,selected,pairs[pairId]?.publishRecovery??null,pairs[pairId]?.quietHistory??null,pairs[pairId]?.refunded??null,pairs[pairId]?.unfunded??null,pairs[pairId]?.unfundedSuccessor??null,pairs[pairId]?.retainedC09??null);
  }
  if(PUBLIC_NATIVE_PRECHARGE_ADMISSION!==null){assertNativePrechargeEntry();const input=parse(args),raw=readOwned(input.file);need(hash(raw)===input.digest,'review-digest');if(decodePublicStockJson(raw).kind==='ordinary-native-exposure-precharge')return nativePrechargeMain(args);}
  if(PUBLIC_CREDIT_ADMISSION!==null){
    assertInventorySelectionWindow(PUBLIC_CREDIT_ADMISSION.inventory);
    const input=parse(args),raw=readOwned(input.file);need(hash(raw)===input.digest,'review-digest');
    if(decodePublicStockJson(raw).kind==='ordinary-stock-credit')return creditMain(args);
  }
  if(PUBLIC_INVENTORY_ADMISSION!==null){
    assertInventorySelectionWindow(PUBLIC_INVENTORY_ADMISSION);
    const input=parse(args),raw=readOwned(input.file);need(hash(raw)===input.digest,'review-digest');
    if(decodePublicStockJson(raw).kind==='ordinary-stock-inventory')return inventoryMain(args);
  }
  if(PUBLIC_ADMISSION!==null)return ordinaryMain(args);
  // Cheap CLOSED check precedes files, budget, profile, interpreter and child creation.
  need(ADMISSION !== null, 'case-admission-unavailable'); const selection = ADMISSION;
  need(process.platform === 'darwin', 'supported-mac-required');need(process.execArgv.length===0 && !process.env.NODE_OPTIONS && !process.env.NODE_PATH && path.isAbsolute(process.argv[1]) && path.resolve(process.argv[1])===fileURLToPath(import.meta.url),'fixed-node-launch-required');
  assertSelectedRuntime(selection); const input = parse(args);
  const raw = readOwned(input.file); need(hash(raw) === input.digest, 'review-digest'); const review = JSON.parse(raw);
  need(review.schema === 2 && review.operation === 'take_mv3_stock_once' && review.source_sha256 === selection.childSha256, 'fixed-review-kind');
  need(hash(readOwned(CHILD,256*1024,false)) === selection.childSha256, 'fixed-child-source');
  const caseValue = JSON.parse(reference(review.case_export));
  need(caseValue.schema===1 && caseValue.kind==='native-first-leader-public-case' && caseValue.financialAuthority===false && caseValue.stockReceiptVerified===false && caseValue.network==='mainnet' && caseValue.direction==='LtcForWow','public-case-kind');
  need(caseValue.clientSourceCommit40 === selection.clientSourceCommit40 && same(caseValue.source, selection.source) && caseValue.case32 === selection.case32
    && caseValue.campaign32 === selection.campaign32 && caseValue.allocationDigest32 === selection.allocationDigest32, 'selected-case-source');
  const checkpointPath = review.campaign_checkpoint.path; need(path.basename(checkpointPath) === 'checkpoint.json', 'fixed-checkpoint');
  const inventory=JSON.parse(reference(review.inventory.completion));
  need(Number.isSafeInteger(review.inventory.max_age_seconds) && review.inventory.max_age_seconds>=1 && review.inventory.max_age_seconds<=300
    && typeof inventory.observed_at==='string' && Number.isFinite(Date.parse(inventory.observed_at)), 'inventory-observation-bound');
  const refs=[...[review.case_export,review.allocation,review.campaign_checkpoint,review.campaign_snapshot,review.stock.plan,review.stock.configuration_complete,review.history.e655_completion].map(value=>({value,privateFile:true})),
    ...Object.values(review.sources).map(value=>({value,privateFile:false})),
    ...['stock_history','inventory'].flatMap(key=>['source','review','intent','completion'].map(name=>({value:review[key][name],privateFile:name!=='source'})))];
  for(const ref of refs){reference(ref.value,ref.privateFile);ref.identity=identity(fs.lstatSync(ref.value.path,{bigint:true}));}
  const binding = {reviewPath:input.file,reviewDigest:input.digest,childSha256:selection.childSha256,allocation:reference(review.allocation),refs,
    localSender:inventory.database.local_smsg_address,inventoryExpiresAt:Date.parse(inventory.observed_at)+1000*review.inventory.max_age_seconds};
  let owner, primary, caught = false, value; const cleanup = [];
  try { owner = MainnetCampaignBudget.open(path.dirname(checkpointPath), review.budget_scope.campaign); ownBoundary(review, caseValue, binding, owner); value = await runOwnedStockChild(selection, review, caseValue, binding, owner); }
  catch (error) { caught = true; primary = error; }
  const unknown=retireStockBudget(owner,caught,primary,cleanup);
  if (caught || cleanup.length) throw retired(caught,primary,cleanup,unknown);
  return value;
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().then(value => process.stdout.write(JSON.stringify(value) + '\n'), error => { process.stderr.write(JSON.stringify({ ok: false, ...stockOperatorDiagnostic(error), financialAuthority: false }) + '\n'); process.exitCode = 1; });
}
