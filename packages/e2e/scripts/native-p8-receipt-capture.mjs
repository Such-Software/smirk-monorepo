/** One source-admitted, actual client receipt region. Never the private Saved viewport. */
import {mkdirSync,lstatSync,realpathSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {setTimeout as pause} from 'node:timers/promises';
import * as sourceSelection from './native-p8-live-selection.mjs';
import {need,hex,hash,canonicalBytes,canonicalValue,validatePolicy,isBoundRuntimeReview,pairScope} from './native-p8-live-policy.mjs';
import {RECORD_LIMITS,boundedTimeline,encodePublicObservation} from './native-p2p-public-record.mjs';
import {HOLD} from '../fixtures/E-swaps-policy.mjs';

// Only the existing source-selection owner can enable this separately reviewed scope.
// A missing export, null policy or runtime completed JSON grants no capture.
const HASH_FIELDS=Object.freeze(['session32','transaction32','wireDigest32','recipientAddressSha256','tipHash32','settlementCaseId32','descriptorDigest32','openedCheckpointDigest32','checkpointDigest32','graphDigest32','sourceV5Digest32','backendIdentity32','operation32','planDigest32','authorityHistory32','fundingTxid32','fundingWireDigest32','capsuleDigest32']);
const RECEIPT_FIELDS=Object.freeze(['schema','kind','asset','pairId',...HASH_FIELDS,'receivedAtoms','feeAtoms','principalAtoms','fundingAsset','fundingPrincipalAtoms','fundingFeeAtoms','confirmations','inclusionHeight','tipHeight','recipientOwnershipVerified','amountCommitmentsVerified','canonicalTransactionHashVerified','nativeSignedWireMatched','chainTrust','chainworkVerified','canFund','financialAuthority']);
const atomic=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(value)&&BigInt(value)<=0xffffffffffffffffn;

/** Cheap source admission, called by the owning CLI before custody or any effect. */
export function requirePrivateP8ReceiptCapture(review){
 const enabled=sourceSelection.privateP8ReceiptCapture;
 need(review&&enabled&&Object.isFrozen(enabled)&&enabled[review.pairId]===true,'p8-receipt-capture-source-closed');
 const policy=sourceSelection.privateAliceP8Policy(review.pairId);validatePolicy(policy);
 need(isBoundRuntimeReview(review),'p8-receipt-unadmitted-runtime');
 for(const key of ['pairId','case32','walletFingerprint','extensionId','clientSourceCommit40','nativeBuildSourceCommit40','nativeCanonicalSourceCommit40'])need(policy[key]===review[key],'p8-receipt-source-binding');
 need(canonicalValue(policy.nativeTuple)===canonicalValue(review.nativeTuple)&&review.wallet===pairScope(review.pairId).walletRole,'p8-receipt-source-owner');
 need(Date.now()<review.validUntil,'p8-receipt-review-expired');return policy;
}

/** Comparison only. This neither grants capture nor establishes native proof itself. */
export function validateCompletedReceiptBinding({review,completion,receipt,stockStatus}){
 const scope=pairScope(review.pairId);
 need(receipt&&Object.keys(receipt).sort().join('|')===[...RECEIPT_FIELDS].sort().join('|'),'p8-receipt-public-fields');
 need(receipt.schema===1&&receipt.kind==='historical-native-wow-recipient-credit'&&receipt.pairId===review.pairId&&receipt.asset===scope.privacy&&receipt.fundingAsset===scope.utxo,'p8-receipt-public-pair');
 need(HASH_FIELDS.every(key=>hex(receipt[key])),'p8-receipt-public-identities');
 need(['receivedAtoms','feeAtoms','principalAtoms','fundingPrincipalAtoms','fundingFeeAtoms'].every(key=>atomic(receipt[key])),'p8-receipt-public-amounts');
 need(receipt.fundingPrincipalAtoms===review.amounts.utxoAtoms&&receipt.principalAtoms===review.amounts.privacyAtoms&&BigInt(receipt.receivedAtoms)>0n&&BigInt(receipt.receivedAtoms)+BigInt(receipt.feeAtoms)===BigInt(receipt.principalAtoms)&&BigInt(receipt.feeAtoms)<=BigInt(review.feeCaps.privacySweepAtoms)&&BigInt(receipt.fundingFeeAtoms)<=BigInt(review.feeCaps.utxoFundingAtoms),'p8-receipt-public-fees');
 need(Number.isSafeInteger(receipt.confirmations)&&receipt.confirmations>=10&&Number.isSafeInteger(receipt.inclusionHeight)&&receipt.inclusionHeight>0&&Number.isSafeInteger(receipt.tipHeight)&&receipt.tipHeight-receipt.inclusionHeight+1===receipt.confirmations,'p8-receipt-public-confirmations');
 need(['recipientOwnershipVerified','amountCommitmentsVerified','canonicalTransactionHashVerified','nativeSignedWireMatched'].every(key=>receipt[key]===true)&&receipt.canFund===false&&receipt.financialAuthority===false&&receipt.chainTrust==='selected-backend-daemon'&&receipt.chainworkVerified===false,'p8-receipt-native-verification');
 need(completion?.schema===1&&completion.kind==='private-product-ui-p8-completion'&&completion.walletRole===review.wallet&&completion.pairId===review.pairId&&completion.financialAuthority===false&&completion.releaseQualified===false&&completion.utxoAsset===scope.utxo&&completion.privacyAsset===scope.privacy,'p8-receipt-completion-owner');
 need(completion.session32===receipt.session32&&completion.graphDigest32===receipt.graphDigest32&&completion.utxoFundingTxid32===receipt.fundingTxid32&&completion.utxoPrincipalAtoms===receipt.fundingPrincipalAtoms&&completion.utxoFundingFeeAtoms===receipt.fundingFeeAtoms&&completion.chainTrust===receipt.chainTrust&&completion.chainworkVerified===false&&completion.privacyRecipientTransaction32===receipt.transaction32&&completion.recipientReceiptSha256===hash(canonicalBytes(receipt))&&completion.offerId28===review.offer.offerId28&&hex(completion.bidId28,56)&&hex(completion.utxoClaimTxid32)&&Number.isSafeInteger(completion.utxoClaimConfirmations)&&completion.utxoClaimConfirmations>=6,'p8-receipt-completion-binding');
 need(stockStatus?.schema===1&&stockStatus.phase==='bid-status'&&stockStatus.case32===review.case32&&stockStatus.pairId===review.pairId&&stockStatus.direction===scope.direction&&stockStatus.protocol===8&&stockStatus.sourceCommit==='d9313b20fc131251b50a4cf1cbcabeefbb006656'&&stockStatus.offerId28===completion.offerId28&&stockStatus.bidId28===completion.bidId28&&stockStatus.bidState===8&&stockStatus.completed===true&&stockStatus.stockAssertionOnly===true&&stockStatus.confirmationDepth===null&&stockStatus.financialAuthority===false&&stockStatus.settlementVerified===false&&completion.stockStatusSha256===hash(canonicalBytes(stockStatus)),'p8-receipt-stock-case');
 return Object.freeze({case32:review.case32,session32:receipt.session32,graphDigest32:receipt.graphDigest32,fundingTxid32:receipt.fundingTxid32,receiptSha256:hash(canonicalBytes(receipt))});
}

/** Browser-side inspection. Returns only the already public receipt subtree. */
export function inspectCompletedReceiptRegion(binding){
 const no=()=>({eligible:false});
 if(window.top!==window||document.visibilityState!=='visible'||location.protocol+'//'+location.host!==binding.origin)return no();
 const visible=e=>{const b=e.getBoundingClientRect(),s=getComputedStyle(e);return b.width>0&&b.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&s.opacity!=='0';};
 if(document.querySelectorAll('*').length>4096)return no();
 if([...document.querySelectorAll('[role="dialog"],input[type="password"],input[type="file"]')].some(visible))return no();
 const routes=[...document.querySelectorAll('[data-testid="native-swap-route"]')],targets=[...document.querySelectorAll('[data-testid="native-received-wow"]')],metadata=[...document.querySelectorAll('[data-testid="native-swap-settlement"]')];
 if(routes.length!==1||targets.length!==1||metadata.length!==1)return no();
 const route=routes[0],target=targets[0],meta=metadata[0];
 if(!route.contains(target)||!route.contains(meta)||!visible(target)||route.getAttribute('data-native-private-wallet-admitted')!=='true'||route.getAttribute('data-native-swap-busy')!=='false')return no();
 if(meta.getAttribute('data-native-session')!==binding.session32||meta.getAttribute('data-native-graph')!==binding.graphDigest32||meta.getAttribute('data-native-lock-txid')!==binding.fundingTxid32)return no();
 const revision=route.getAttribute('data-native-swap-revision');if(!/^(0|[1-9][0-9]{0,14})$/.test(revision??'')||!Number.isSafeInteger(Number(revision)))return no();
 if(target.querySelectorAll('*').length>1024)return no();
 const tags=new Set(['SECTION','H2','P','DL','DT','DD','DETAILS','SUMMARY','TEXTAREA','BUTTON','SPAN','DIV']);
 const ids=new Set(['native-received-wow','native-received-wow-verified','native-received-wow-public-json','native-received-wow-check','native-received-wow-close']);
 for(const e of [target,...target.querySelectorAll('*')])if(!tags.has(e.tagName)||e.shadowRoot||e.getAttribute('contenteditable')==='true'||e.hasAttribute('src')||e.hasAttribute('href')||(e.hasAttribute('data-testid')&&!ids.has(e.getAttribute('data-testid'))))return no();
 const fields=target.querySelectorAll('textarea');if(fields.length!==1||!fields[0].readOnly||fields[0].getAttribute('data-testid')!=='native-received-wow-public-json'||!visible(fields[0])||fields[0].value.length>16384)return no();
 const box=target.getBoundingClientRect(),width=innerWidth,height=innerHeight;
 if(![box.x,box.y,box.width,box.height,width,height].every(Number.isFinite)||box.width<44||box.height<44||width>4096||height>4096||width*height>8388608||box.x<0||box.y<0||box.right>width||box.bottom>height)return no();
 for(let p=target;p;p=p.parentElement){const s=getComputedStyle(p);if(s.opacity!=='1'||s.filter!=='none')return no();if(p!==target&&/(auto|scroll|hidden|clip)/.test(s.overflowX+' '+s.overflowY)){const b=p.getBoundingClientRect();if(box.left<b.left||box.right>b.right||box.top<b.top||box.bottom>b.bottom)return no();}}
 const overlap=b=>b.right>box.left&&b.left<box.right&&b.bottom>box.top&&b.top<box.bottom;
 const privateNodes=document.querySelectorAll('[data-testid*="mnemonic"],[data-testid*="seed"],[data-testid^="native-recovery-"],[data-testid="native-swap-recovery"],[data-testid^="native-settlement-backup"]');
 for(const e of privateNodes)if(!target.contains(e)&&visible(e)&&overlap(e.getBoundingClientRect()))return no();
 for(const e of document.querySelectorAll('body *'))if(e!==target&&!target.contains(e)&&!e.contains(target)&&visible(e)&&overlap(e.getBoundingClientRect()))return no();
 for(const x of [.2,.5,.8])for(const y of [.2,.5,.8]){const e=document.elementFromPoint(box.x+box.width*x,box.y+box.height*y);if(!e||!target.contains(e))return no();}
 const text=target.innerText;if(text.length>32768||!Number.isFinite(performance.timeOrigin)||performance.timeOrigin<=0)return no();
 return {eligible:true,revision,timeOrigin:performance.timeOrigin,raw:fields[0].value,text,values:[fields[0].value],box:{x:box.x,y:box.y,width:box.width,height:box.height}};
}

function receiptFromRegion(region,expected){
 need(region?.eligible===true,'p8-receipt-region-private-or-unfit');let value;try{value=JSON.parse(region.raw);}catch{need(false,'p8-receipt-region-json');}
 need(JSON.stringify(value,null,2)===region.raw&&canonicalValue(value)===canonicalValue(expected),'p8-receipt-region-changed');return value;
}

/** Actual locator pixels only. No whole-page screenshot, saved-window capture or HTML rendering. */
export async function capturePrivateP8CompletedReceipt({page,context,origin,review,completion,receipt,stockStatus,assertCurrent,signal,footageTypes,canary}){
 requirePrivateP8ReceiptCapture(review);
 const binding=validateCompletedReceiptBinding({review,completion,receipt,stockStatus});
 need(origin==='chrome-extension://'+review.extensionId&&page.context()===context&&context.pages().includes(page),'p8-receipt-page-owner');
 need(typeof assertCurrent==='function'&&typeof canary?.hit==='function'&&typeof footageTypes?.WalletTimeline==='function','p8-receipt-owner-primitives');
 const current=()=>{assertCurrent();need(!signal?.aborted&&Date.now()<review.validUntil&&!page.isClosed(),'p8-receipt-owner-retired');};
 const target=page.getByTestId('native-received-wow');current();need(await target.count()===1,'p8-receipt-target-not-unique');
 const details=target.locator('details');need(await details.count()===1,'p8-receipt-disclosure-not-unique');
 if(!await details.evaluate(e=>e.open))await details.locator('summary').click();
 await target.scrollIntoViewIfNeeded();current();
 const inspect=async()=>{current();const frame=await page.evaluate(inspectCompletedReceiptRegion,{...binding,origin});receiptFromRegion(frame,receipt);need(!canary.hit({card:null,masked:[],text:frame.text,values:frame.values}),'p8-receipt-known-secret');return frame;};
 await inspect();
 const out=join(review.out,'05-public-completion');need(resolve(out)===out&&realpathSync(review.out)===review.out,'p8-receipt-output-path');
 const parent=lstatSync(review.out);need(parent.isDirectory()&&parent.uid===process.getuid()&&!(parent.mode&0o077),'p8-receipt-output-custody');
 need(review.validUntil-Date.now()>HOLD.resultMs+6000,'p8-receipt-recording-window');mkdirSync(out,{mode:0o700});
 const timeline=new footageTypes.WalletTimeline(out,review.wallet,review.case32+'-public-completion',true),bounded=boundedTimeline(timeline);
 const begin=Date.now(),start=performance.now(),label='Verified native recipient receipt';let frames=0,bytes=0,done=false;
 try{
  do{
   const before=await inspect();let jpeg;
   try{jpeg=await target.screenshot({type:'jpeg',quality:85,caret:'hide',timeout:5000});const after=await inspect();need(canonicalValue(before)===canonicalValue(after),'p8-receipt-frame-epoch-changed');
    need(Buffer.isBuffer(jpeg)&&jpeg.length>0&&frames<RECORD_LIMITS.frames&&bytes+jpeg.length<=RECORD_LIMITS.bytes,'p8-receipt-frame-bound');
    timeline.frame(review.wallet,jpeg,hash(jpeg),'clean',[],Date.now());frames++;bytes+=jpeg.length;need(!bounded.status().exhausted,'p8-receipt-frame-bound');
   }finally{jpeg?.fill(0);}
   if(performance.now()-start>=HOLD.resultMs)break;
   await pause(250);
  }while(true);
  current();timeline.hold({kind:'result',label,from:begin,until:Date.now(),requiredMs:HOLD.resultMs});done=true;
 }finally{timeline.close();}
 need(done&&frames>0,'p8-receipt-recording-incomplete');
 const video=encodePublicObservation(out,timeline.data);
 const result={schema:1,kind:'private-p8-completed-public-receipt-clip',pairId:review.pairId,walletRole:review.wallet,...binding,completionSha256:hash(canonicalBytes(completion)),frames,bytes,video,actualClientDom:true,fixtureProjection:false,privateSavedViewportRecorded:false,financialAuthority:false,releaseQualified:false};
 writeFileSync(join(out,'receipt-capture.json'),canonicalBytes(result),{mode:0o600,flag:'wx'});return Object.freeze({out,...result});
}
