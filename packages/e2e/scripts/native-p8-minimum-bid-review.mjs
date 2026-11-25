/** Exact one-case decision on the Mac before stock acceptance. All inputs are public commitments. */
import {constants,closeSync,fstatSync,fsyncSync,lstatSync,openSync,readSync,realpathSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {privateAliceP8Policy,privateP8CaptureScopes} from './native-p8-live-selection.mjs';
import {validateActualAliceStockFacts} from './native-p8-alice-ui.mjs';
import {canonicalBytes,canonicalValue,hash,hex,MINIMUM_LTC_CASE,PRIVATE_P8_READINESS_MS,need,publicFile} from './native-p8-live-policy.mjs';

const CASE=MINIMUM_LTC_CASE, OFFER='75190d73430507a3d56b299cc78c888b92a2918330420f9c42f6a1599bb33e33';
const OFFER_ID='000000006b073d8fa6080d3dcfbd5a43da55e8c26171e3ac53b9df66', EXPIRY=1795651023, STOCK=1795654325;
const ACTOR='e5620c4592376ebef0bf98956bf813a8bdcdcff2';
const ALLOWED='a041dc5e886008edaa6be0b96e50fbfa39c8defbba78d72f1e901ea460e5265e';
// The remote controller and its browser stop at offer expiry. Leave time for the fixed
// Settings and lock-screen waits, browser retirement, and one controller poll.
const LAST_DECISION=EXPIRY-(4*PRIVATE_P8_READINESS_MS+15000)/1000-1;
export const minimumReviewNamespace='smirk-ltc-wow-a2f6-pre-accept-v1';
export const minimumBidDirectory=join(homedir(),'Build','smirk-private-p8-'+CASE);
function privateBytes(name){
 const path=join(minimumBidDirectory,name),st=lstatSync(path);
 need(st.isFile()&&st.uid===process.getuid()&&st.nlink===1&&(st.mode&0o7777)===0o600,'p8-bid-file-custody');
 return publicFile(path,131072);
}
function directory(){
 const st=lstatSync(minimumBidDirectory);
 need(process.platform==='darwin'&&realpathSync(minimumBidDirectory)===minimumBidDirectory&&st.isDirectory()&&st.uid===process.getuid()&&(st.mode&0o7777)===0o700,'p8-bid-directory-custody');
}
export function minimumBidProposal({facts,review,controller,commit,reviewDigest,observedAt}){
 const f=review.nativeFacts,c=review.controller,bid=facts?.submittedBid;
 const binding=hash(Buffer.from(canonicalValue({case:controller.case,sources:controller.sources,referenceEvidence:controller.referenceEvidence})));
 need(binding==='c1ba8acfc57856a354671d79871c5b4fb664bdfba3550abe36e910f347fa3db3'&&
  controller.case.pairId==='ltc-wow','p8-bid-case-binding');
 need(hex(commit,40)&&hex(reviewDigest)&&Number.isSafeInteger(observedAt)&&observedAt>0&&observedAt<LAST_DECISION&&controller.schema===5&&
   controller.case?.case_id===CASE&&controller.case.valid_until===STOCK&&controller.case.direction==='WowForLtc'&&
   controller.case.ltc_atoms==='100001'&&controller.case.wow_atoms==='10000100000'&&controller.case.ltc_fee_reserve_atoms==='2500'&&
   controller.case.wow_fee_reserve_atoms==='2000000000'&&controller.case.max_ltc_exposure_atoms==='102501'&&
   controller.action?.operation==='accept'&&controller.action.offer_id===OFFER_ID&&controller.action.bid_id===bid?.id28&&
   facts?.schema===1&&facts.kind==='native-ordinary-stock-case'&&facts.role==='reverse-requester-leader'&&facts.direction==='WowForLtc'&&
   facts.phase==='awaiting-accept'&&facts.acceptedBid===null&&facts.financialAuthority===false&&facts.stockReceiptVerified===false&&
   facts.economicAmounts?.ltcAtoms==='100001'&&facts.economicAmounts.wowAtoms==='10000100000'&&facts.clientSourceCommit40===ACTOR&&
   facts.offer?.digest32===OFFER&&facts.offer.offerId28===OFFER_ID&&String(facts.offer.validUntil)===String(EXPIRY)&&
   hex(bid.id28,56)&&hex(bid.eventId32)&&hex(bid.frameDigest32)&&hex(f?.sha256)&&hex(c?.sha256)&&review.valid_until===STOCK,
   'p8-bid-proposal-evidence');
 const policy=privateAliceP8Policy('ltc-wow'),scope=privateP8CaptureScopes['ltc-wow'];
 need(policy?.case32===CASE&&scope?.case32===CASE&&scope.runtimeCeilingMs===EXPIRY*1000&&
  scope.stockAcceptReviewSha256==='38e0a6603d63abcda1c608e19c1ab73595557ec9bed4c78927da0c7b954992eb','p8-bid-policy');
 validateActualAliceStockFacts(facts,{pairId:'ltc-wow',walletFingerprint:policy.walletFingerprint,clientSourceCommit40:ACTOR,
  amounts:policy.amounts,relayUrls:policy.relayUrls,offer:scope.publishedOffer,nativeTuple:policy.nativeTuple,
  nativeBuildSourceCommit40:policy.nativeBuildSourceCommit40});
 return {schema:1,kind:'a2f6-minimum-stock-bid',case32:CASE,controllerSourceCommit40:commit,clientSourceCommit40:ACTOR,
   offerWireDigest32:OFFER,offerId28:OFFER_ID,bidId28:bid.id28,bidEventId32:bid.eventId32,bidFrameDigest32:bid.frameDigest32,
   actualReviewSha256:reviewDigest,controllerSha256:c.sha256,factsSha256:f.sha256,
   ltcPrincipalAtoms:'100001',utxoFundingFeeCeilingAtoms:'2500',wowPrincipalAtoms:'10000100000',wowFeeCeilingAtoms:'2000000000',
   observedAt,validUntil:Math.min(observedAt+180,LAST_DECISION),financialAuthority:false};
}
export function readMinimumBidProposal(reviewDigest,commit,observedAt){
 directory();
 const load=(name,expected)=>{
  const bytes=privateBytes(name);
  need(hash(bytes)===expected,'p8-bid-bound-input');
  const value=JSON.parse(bytes);
  need(bytes.toString('utf8')===canonicalValue(value),'p8-bid-material-canonical');
  return value;
 };
 const review=load('actual-stock-review.json',reviewDigest);
 need(review.controller?.path===join(minimumBidDirectory,'actual-stock-controller.json')&&
  review.nativeFacts?.path===join(minimumBidDirectory,'actual-native-facts.json'),'p8-bid-material-paths');
 return minimumBidProposal({facts:load('actual-native-facts.json',review.nativeFacts.sha256),controller:load('actual-stock-controller.json',review.controller.sha256),review,commit,reviewDigest,observedAt});
}
function save(name,raw){
 const fd=openSync(join(minimumBidDirectory,name),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
 try{writeFileSync(fd,raw);fsyncSync(fd);}finally{closeSync(fd);}
 const parent=openSync(minimumBidDirectory,constants.O_RDONLY|constants.O_DIRECTORY);
 try{fsyncSync(parent);}finally{closeSync(parent);}
}
export function minimumApprovalPayload(proposal,decision,now){
 const expected={schema:1,kind:'independent-stock-pre-accept-review',decision:'approved',reviewSha256:hash(canonicalBytes(proposal)),financialAuthority:false};
 need(canonicalValue(decision)===canonicalValue(expected)&&Number.isSafeInteger(now)&&proposal.observedAt<=now&&now<proposal.validUntil&&
  proposal.validUntil===Math.min(proposal.observedAt+180,LAST_DECISION),'p8-bid-decision-absent-stale-or-different');
 return canonicalBytes({receipt:proposal,independentReview:decision});
}
function verifyMinimumSignature(payload){
 const files=[];
 try{
  for(const [name,maximum] of [['pre-accept-allowed-signers',131072],['pre-accept-approval.sig',4096]]){
   const path=join(minimumBidDirectory,name);
   const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   const file={path,fd};files.push(file);
   const st=fstatSync(fd,{bigint:true});file.st=st;
   need(st.isFile()&&st.uid===BigInt(process.getuid())&&st.nlink===1n&&(st.mode&0o7777n)===0o600n
    &&st.size>0n&&st.size<=BigInt(maximum),'p8-bid-file-custody');
   const bytes=Buffer.alloc(Number(st.size));
   need(readSync(fd,bytes,0,bytes.length,0)===bytes.length,'p8-bid-file-read');
   if(name==='pre-accept-allowed-signers')need(hash(bytes)===ALLOWED,'p8-bid-approval-key');
  }
  const result=spawnSync('/usr/bin/ssh-keygen',['-Y','verify','-f','/dev/fd/3',
   '-I','smirk-mac-stock-budget','-n',minimumReviewNamespace,'-s','/dev/fd/4'],
   {input:payload,stdio:['pipe','pipe','pipe',files[0].fd,files[1].fd],timeout:5000,maxBuffer:8192,env:{PATH:'/usr/bin:/bin'}});
  need(result.status===0,'p8-bid-approval-signature');
  for(const {path,fd,st} of files){
   const same=after=>['dev','ino','size','ctimeNs','mtimeNs','nlink','mode','uid'].every(key=>after[key]===st[key]);
   need(same(fstatSync(fd,{bigint:true}))&&same(lstatSync(path,{bigint:true})),'p8-bid-signature-custody-changed');
  }
 }finally{for(const file of files)closeSync(file.fd);}
}
export function verifyMinimumBidApproval(reviewDigest,commit){
 const ready=lstatSync(join(minimumBidDirectory,'pre-accept-ready'),{throwIfNoEntry:false});
 need(ready?.isFile()&&ready.uid===process.getuid()&&ready.nlink===1&&(ready.mode&0o7777)===0o600&&ready.size===0,'p8-bid-approval-absent');
 const raw=privateBytes('pre-accept-review.json'),proposal=JSON.parse(raw);
 const expected=readMinimumBidProposal(reviewDigest,commit,proposal.observedAt);
 need(raw.equals(canonicalBytes(expected)),'p8-bid-proposal-drift');
 const decisionRaw=privateBytes('pre-accept-independent-review.json'),decision=JSON.parse(decisionRaw);
 need(decisionRaw.equals(canonicalBytes(decision)),'p8-bid-decision-canonical');
 const payload=minimumApprovalPayload(expected,decision,Math.floor(Date.now()/1000));
 verifyMinimumSignature(payload);
 minimumApprovalPayload(expected,decision,Math.floor(Date.now()/1000));
 return expected;
}
export async function waitMinimumBidApproval(reviewDigest,commit,interrupted){
 const proposal=readMinimumBidProposal(reviewDigest,commit,Math.floor(Date.now()/1000));
 save('pre-accept-review.json',canonicalBytes(proposal));
 save('pre-accept-proposal-ready',Buffer.alloc(0));
 const end=performance.now()+(proposal.validUntil*1000-Date.now());
 while(!interrupted()&&Date.now()<proposal.validUntil*1000&&performance.now()<end){
  if(lstatSync(join(minimumBidDirectory,'pre-accept-declined'),{throwIfNoEntry:false})){
   const decline={schema:1,kind:'independent-stock-pre-accept-review',decision:'declined',reviewSha256:hash(canonicalBytes(proposal)),financialAuthority:false};
   need(!privateBytes('pre-accept-independent-review.json').equals(canonicalBytes(decline)),'p8-bid-review-declined');
   need(false,'p8-bid-decision-absent-stale-or-different');
  }
  if(lstatSync(join(minimumBidDirectory,'pre-accept-ready'),{throwIfNoEntry:false})){
   verifyMinimumBidApproval(reviewDigest,commit);return;
  }
  await delay(200);
 }
 need(false,'p8-bid-review-interrupted-or-expired');
}
