/** The Mac stock owner receives genuine UI facts over a public channel.
 * A fresh data file cannot activate the owning source-selected stock policy. */
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {MINIMUM_LTC_CASE,minimumLtcCaptureCeiling,need,P8Refusal,privateP8StockFailure,exact,canonicalBytes,canonicalValue,hash,publicFile,decodePublic} from './native-p8-live-policy.mjs';
import {waitMinimumBidApproval} from './native-p8-minimum-bid-review.mjs';
import {validateActualAliceStockFacts} from './native-p8-alice-ui.mjs';
export function assertPrivateP8StockInputs(review){
 const evidence=review.stockReference,reference=review.stockInspectReview;
 need(reference.path===evidence.receiptPath&&reference.sha256===evidence.receiptSha256,'p8-stock-observation-reference');
 const raw=publicFile(reference.path);
 need(hash(raw)===reference.sha256,'p8-stock-observation-changed');
 const receipt=JSON.parse(raw);
 need(receipt.schema===1&&receipt.kind==='stock-reference-observation'&&receipt.case32===review.case32&&
   receipt.sourceCommit===evidence.source&&receipt.version===evidence.version&&receipt.protocol===evidence.protocol&&
   receipt.peer===evidence.peer&&receipt.observedAt===evidence.observedAt&&receipt.validUntil===evidence.validUntil&&
   receipt.financialAuthority===false,'p8-stock-observation-binding');
 const original=publicFile(review.stockAcceptReview.path);need(hash(original)===review.stockAcceptReview.sha256,'p8-stock-template-changed');const template=decodePublic(original);
 exact(template,['schema','kind','controller','nativeFacts','valid_until',...(Object.hasOwn(template,'retired')?['retired']:[]),...(Object.hasOwn(template,'completed')?['completed']:[])],'p8-stock-template-fields');
 need(template.schema===3&&template.kind==='ordinary-stock-operation'&&template.nativeFacts===null,'p8-stock-template-kind');
 exact(template.controller,['path','sha256'],'p8-stock-controller-reference');const controllerRaw=publicFile(template.controller.path);need(hash(controllerRaw)===template.controller.sha256,'p8-stock-controller-template-changed');const controller=decodePublic(controllerRaw);
 need(controller.schema===5&&controller.case?.case_id===review.case32&&(controller.case.pairId??'ltc-wow')===review.pairId&&controller.case.protocol===8&&controller.action?.operation==='accept'&&controller.action.offer_id===review.offer.offerId28&&controller.action.bid_id===null,'p8-stock-delegated-case-template');
 exact(controller.referenceEvidence,['path','sha256'],'p8-stock-template-observation');
 need(controller.referenceEvidence.path===reference.path&&controller.referenceEvidence.sha256===reference.sha256,'p8-stock-template-observation-changed');
 need(template.valid_until===controller.case.valid_until&&template.valid_until>Math.floor(Date.now()/1000),'p8-stock-template-lifetime');
 if(review.case32===MINIMUM_LTC_CASE){
  minimumLtcCaptureCeiling(review);
  const publicationCase={case:controller.case,sources:controller.sources,referenceEvidence:controller.referenceEvidence};
  need(template.valid_until===review.stockReference.validUntil&&Date.now()<review.validUntil
   &&hash(Buffer.from(canonicalValue(publicationCase)))==='c1ba8acfc57856a354671d79871c5b4fb664bdfba3550abe36e910f347fa3db3',
   'p8-stock-minimum-published-controller');
 }else need(template.valid_until<=Math.floor(review.validUntil/1000),'p8-stock-template-lifetime');
 return {template,controller};
}
export function materializePrivateP8StockData(review,facts,directory){
 validateActualAliceStockFacts(facts,review);
 need(directory.startsWith(join(homedir(),'Build')+'/'),'p8-stock-data-root');
 const {template,controller}=assertPrivateP8StockInputs(review);
 const chosen={...controller,action:{...controller.action,bid_id:facts.submittedBid.id28}};
 mkdirSync(directory,{mode:0o700});const save=(name,value)=>{const path=join(directory,name),raw=Buffer.from(canonicalValue(value));writeFileSync(path,raw,{mode:0o600,flag:'wx'});need(hash(publicFile(path))===hash(raw),'p8-stock-data-readback');return {path,sha256:hash(raw)};};
 const nativeFacts=save('actual-native-facts.json',facts),selectedController=save('actual-stock-controller.json',chosen),selected=save('actual-stock-review.json',{...template,controller:selectedController,nativeFacts});
 return {reviewPath:selected.path,reviewSha256:selected.sha256};
}
async function ownedStockFailure(error){
 const {stockOperatorCause}=await import('./basicswap-native-mainnet-leader.mjs');
 return privateP8StockFailure(stockOperatorCause(error));
}
export async function servePrivateP8Stock(input,output,review,openOwner){
 let bytes=0,buffer='',sequence=0,owner=null,busy=false,accepted=false,terminal=false,interrupted=false,retirement;
 const retire=()=>retirement??=Promise.resolve().then(()=>owner?.close());
 const interrupt=()=>{
  if(terminal)return;
  interrupted=true;
  // The iterator can be suspended in an owner call. Closing it must not
  // depend on the operator completing a pre-accept approval first.
  void retire().catch(()=>{});
 };
 input.once('end',interrupt);
 for(const stream of [input,output]){stream.once('close',interrupt);stream.once('error',interrupt);}
 const write=value=>new Promise((yes,no)=>output.write(canonicalBytes(value),error=>error?no(Error('p8-stock-public-write-unknown')):yes()));
 try{
  for await(const chunk of input){need(!terminal&&!interrupted&&Buffer.isBuffer(chunk)&&chunk.every(b=>b===10||b>=32&&b<=126),'p8-stock-public-channel');bytes+=chunk.length;need(bytes<=8*1024*1024&&buffer.length+chunk.length<=131072,'p8-stock-public-bound');buffer+=chunk.toString('ascii');let at;
   while((at=buffer.indexOf('\n'))>=0){need(!busy&&!interrupted&&at>0&&at<=65536,'p8-stock-public-frame-bound');const frame=JSON.parse(buffer.slice(0,at));buffer=buffer.slice(at+1);exact(frame,frame.method==='accept'?['schema','sequence','method','pairId','case32','facts']:['schema','sequence','method','pairId','case32'],'p8-stock-public-frame-fields');
    need(frame.schema===1&&frame.sequence===++sequence&&sequence<=4&&frame.pairId===review.pairId&&frame.case32===review.case32&&frame.method===['accept','waitPrivacyLock','waitCompleted','close'][sequence-1],'p8-stock-public-case-binding');busy=true;
    let value,refusedBeforeOwner=false;try{if(frame.method==='accept'){need(!accepted,'p8-stock-accept-once');accepted=true;validateActualAliceStockFacts(frame.facts,review);const data=materializePrivateP8StockData(review,frame.facts,join(homedir(),'Build','smirk-private-p8-'+review.case32));if(review.case32===MINIMUM_LTC_CASE){
      try{await waitMinimumBidApproval(data.reviewSha256,review.controllerSourceCommit40,()=>interrupted);}
      catch(error){refusedBeforeOwner=true;throw error;}
      need(!interrupted,'p8-stock-public-owner-interrupted');
     }
     owner=openOwner({pairId:review.pairId,reviewPath:data.reviewPath,reviewSha256:data.reviewSha256});value=await owner.accept(frame.facts);}else if(frame.method==='close'){await retire();terminal=true;value={closed:true};}else{need(owner&&accepted,'p8-stock-owner-not-accepted');value=await owner[frame.method]();}need(!interrupted,'p8-stock-public-owner-interrupted');await write({schema:1,sequence,ok:true,value});}catch(error){
     if(interrupted)throw Error('p8-stock-owner-unknown');
     if(refusedBeforeOwner&&!owner){
      const cause=error instanceof P8Refusal&&error.message==='p8-bid-review-declined'?'p8-stock-bid-review-declined'
       :error instanceof P8Refusal&&error.message==='p8-bid-review-interrupted-or-expired'?'p8-stock-bid-review-expired':'p8-stock-bid-review-evidence-refused';
      await write({schema:1,sequence,ok:false,cause});
      terminal=true;return {refusedBeforeOwner:cause};
     }
     let cause='p8-stock-owner-unknown';
     if(owner&&frame.method==='accept'){
      cause=await ownedStockFailure(error);
     }
     await write({schema:1,sequence,ok:false,cause});
     throw new P8Refusal(cause);
    }finally{busy=false;}
   }
  }
  need(terminal&&buffer.length===0,'p8-stock-public-owner-ended-unknown');
 }finally{
  input.off('end',interrupt);
  for(const stream of [input,output]){stream.off('close',interrupt);stream.off('error',interrupt);}
  await retire();
 }
}
