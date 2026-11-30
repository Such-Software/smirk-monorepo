/** Real rendered follower controls, without direct owner/native operation calls. */
import assert from 'node:assert/strict';
import {checkOrdinaryStockFacts,checkForwardClaimStockComparison,readRenderedOrdinaryStockFacts,readRenderedOrdinaryFollowerClaim} from './ordinary-stock-facts-oracle.mjs';
const consentIds=Object.freeze(['protocol-owner-confirm','protocol-stage-confirm','protocol-messaging-confirm','protocol-leader-confirm','settlement-approve','native-recovery-confirm']);
const observations=new WeakMap();
const stockCaptures=new WeakMap();
const delay=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
const bidCheckpoints=new Set(['listen-ack','accept-ack','prepare-bid','publish-bid']);
const followerPhases=new Set(['selected','connect-prepared','awaiting-ack','ack-accepted','bid-prepared','awaiting-accept','msg3-prepared','awaiting-msg4','lock-retained','recovery-ready','deposit-signed','deposit-submitted','deposit-unknown','deposit-observed','claim-ready','claim-submitted','completed','closed']);
const own=(value,key)=>value&&typeof value==='object'?Object.getOwnPropertyDescriptor(value,key)?.value:undefined;
const count=value=>Array.isArray(value)&&value.length<=32?value.length:null;
/** Public state only. No identifiers, notices, event payloads or wallet fields leave the page. */
export function ordinaryBidObservation(view,checkpoint,events,now){
 const taker=own(view,'taker'),phase=own(taker,'phase');let lastEventAgeSeconds=null,lastEventMatchesOfferAuthor=null;
 try{if(Array.isArray(events)&&events.length>1&&events.length<=32){const first=JSON.parse(events[0]),last=JSON.parse(events.at(-1));
  if(typeof first.pubkey==='string'&&/^[0-9a-f]{64}$/.test(first.pubkey)&&typeof last.pubkey==='string'&&/^[0-9a-f]{64}$/.test(last.pubkey))lastEventMatchesOfferAuthor=first.pubkey===last.pubkey;
  const age=now-last.created_at;if(Number.isSafeInteger(now)&&Number.isSafeInteger(last.created_at)&&Number.isSafeInteger(age)&&age>=0&&age<=86400)lastEventAgeSeconds=age;
 }}catch{/* Malformed public metadata remains unknown. */}
 return {checkpoint:bidCheckpoints.has(checkpoint)?checkpoint:'unknown',phase:followerPhases.has(phase)?phase:'unknown',
  busy:own(view,'busy')===true,takerBusy:own(taker,'busy')===true,listening:own(taker,'listening')===true,foregroundSuspended:own(taker,'foregroundSuspended')===true,hasNotice:Boolean(own(view,'notice')),
  ackCount:count(own(taker,'acks')),acceptCount:count(own(taker,'accepts')),messageCount:count(own(taker,'messages')),relayEventCount:count(events),lastEventAgeSeconds,lastEventMatchesOfferAuthor};
}
/** Re-project closed error diagnostics without invoking getters or retaining arbitrary fields. */
function retainedBidObservation(value){
 if(!value||typeof value!=='object')return null;const result={checkpoint:bidCheckpoints.has(own(value,'checkpoint'))?own(value,'checkpoint'):'unknown',phase:followerPhases.has(own(value,'phase'))?own(value,'phase'):'unknown'};
 for(const key of ['busy','takerBusy','listening','foregroundSuspended','hasNotice'])result[key]=own(value,key)===true;
 for(const key of ['ackCount','acceptCount','messageCount','relayEventCount']){const n=own(value,key);result[key]=Number.isSafeInteger(n)&&n>=0&&n<=32?n:null;}
 const age=own(value,'lastEventAgeSeconds');result.lastEventAgeSeconds=Number.isSafeInteger(age)&&age>=0&&age<=86400?age:null;
 const matches=own(value,'lastEventMatchesOfferAuthor');result.lastEventMatchesOfferAuthor=typeof matches==='boolean'?matches:null;return result;
}
export function createOrdinarySessionDriver({state,relay,raw,association}){
 const passwords=new WeakMap();let bidCheckpoint='unknown';
 const view=page=>page.evaluate(()=>globalThis.followerFixture.sessionView());
 async function settle(page,predicate,{seconds=120,allowNotice=false}={}){
  const until=Date.now()+seconds*1000;
  while(Date.now()<until){
   const password=page.getByTestId('operation-password');
   if(await password.isVisible()){
    assert.ok(passwords.has(page),'Disposable wallet approval context missing');
    await password.fill(passwords.get(page));await page.getByTestId('operation-password-confirm').click();
   }else for(const id of consentIds){const button=page.getByTestId(id);if(await button.isVisible()&&await button.isEnabled()){await button.click();break;}}
   const current=await view(page);
   if(!allowNotice&&(current.closed||current.notice))throw Object.assign(Error('Actual public Session refused or closed'),{ordinaryUiCause:current.closed?'closed':['canceled','changed','expired','locked','unavailable','outcome-unknown'].includes(current.notice)?current.notice:'unknown'});
   if(predicate(current))return current;
   await delay(40);
  }
  throw Object.assign(Error('Bounded public Session/UI stage did not complete'),{ordinaryUiCause:'deadline'});
 }
 async function resume(page){
  await settle(page,current=>!current.busy&&!current.taker?.busy);
  const button=page.getByTestId('native-taker-resume');
  if(await button.isVisible()&&await button.isEnabled()){
   await button.click();await settle(page,current=>!current.busy&&!current.taker?.foregroundSuspended);
  }
 }
 async function click(page,id,predicate){
  await resume(page);const button=page.getByTestId(id).first();
  await button.waitFor({state:'visible'});await button.click();return settle(page,current=>!current.busy&&!current.taker?.busy&&predicate(current));
 }
 async function listen(page,predicate){
  await resume(page);const before=await view(page);if(predicate(before))return before;
  const button=page.getByTestId('native-taker-listen');
  if(await button.isVisible()&&await button.isEnabled())await button.click();
  const found=await settle(page,current=>!current.busy&&!current.taker?.busy&&predicate(current));
  const stop=page.getByTestId('native-taker-stop-listening');
  if(await stop.isVisible()&&await stop.isEnabled()){await stop.click();await settle(page,current=>!current.busy&&!current.taker?.listening);}
  return found;
 }
 const phase=value=>current=>current.taker?.phase===value;
 const events=()=>state().events;
 const actualEvent=(offset=1)=>Array.from(Buffer.from(events().at(-offset),'utf8'));
 async function fileView(page){return raw(page,'fileView')}
 return Object.freeze({
  async perform(page,name,args){
   try{
   if(name==='initializeRole'){
    assert.equal(args[0]?.role,'follower');passwords.set(page,args[0].password);
    const result=await raw(page,name,...args);const current=await view(page);
    assert.equal(current.takerAvailability,'available');assert.equal(current.taker,null);
    observations.set(page,{ui:true,discovery:false,productGeneratedClaim:false});return result;
   }
   if(name==='followerConnect'){
    await page.getByTestId('native-taker-fee').fill('0.01');
    assert.equal(await page.getByTestId('native-taker-relays').inputValue(),relay);
    await page.getByTestId('native-taker-scan').click();await settle(page,current=>current.offers.length===1);
    const stop=page.getByRole('button',{name:'Stop search',exact:true});if(await stop.isVisible()&&await stop.isEnabled())await stop.click();
    await settle(page,current=>!current.busy&&current.offers.length===1);
    await click(page,'native-taker-select',current=>Boolean(current.taker));
    await click(page,'native-taker-prepare-connect',phase('connect-prepared'));
    const before=events().length;await click(page,'native-taker-publish-connect',phase('awaiting-ack'));
    assert.equal(events().length,before+1);observations.get(page).discovery=true;return actualEvent();
   }
   if(name==='followerBid'){
    bidCheckpoint='listen-ack';await listen(page,current=>current.taker?.acks.length===1);
    bidCheckpoint='accept-ack';await click(page,'native-taker-accept-ack',phase('ack-accepted'));
    bidCheckpoint='prepare-bid';await click(page,'native-taker-prepare-bid',phase('bid-prepared'));
    const before=events().length;bidCheckpoint='publish-bid';await click(page,'native-taker-publish-bid',phase('awaiting-accept'));
    assert.equal(events().length,before+5);return events().slice(-5).map(text=>Array.from(Buffer.from(text,'utf8')));
   }
   if(name==='followerMsg3'){
    await listen(page,current=>current.taker?.accepts.some(row=>row.state==='complete-unverified'));
    await click(page,'native-taker-verify-accept',current=>current.taker?.accepts.some(row=>row.state==='verified'));
    await click(page,'native-taker-prepare-msg3',phase('msg3-prepared'));
    const before=events().length;await click(page,'native-taker-publish-msg3',phase('awaiting-msg4'));
    assert.equal(events().length,before+1);return actualEvent();
   }
   if(name==='followerRetain'){
    await listen(page,current=>current.taker?.messages.some(row=>row.stage==='lock'));
    await click(page,'native-taker-retain-lock',phase('lock-retained'));return {retained:true};
   }
   if(name==='followerRecovery'){await click(page,'native-taker-prepare-recovery',phase('recovery-ready'));return {prepared:true};}
   if(name==='prepareFile'){await click(page,'native-taker-prepare-file',current=>current.taker?.backupFile.phase==='save');return fileView(page);}
   if(name==='finishFileInteraction'){await settle(page,current=>!current.busy&&['reopen','verify'].includes(current.taker?.backupFile.phase));return {finished:true};}
   if(name==='fileView')return fileView(page);
   if(name==='verifyFile'){await click(page,'native-taker-verify-file',current=>current.taker?.backupFile.phase==='verified');return fileView(page);}
   if(name==='prepareDeposit'){
    const current=await click(page,'native-taker-prepare-deposit',phase('deposit-signed'));
    return {phase:'Signed',operation32:current.taker.signedDeposit.operation32};
   }
   if(name==='broadcastDeposit'){
    const current=await click(page,'native-taker-broadcast-deposit',current=>['deposit-submitted','deposit-unknown'].includes(current.taker?.phase));
    return {state:current.taker.phase==='deposit-submitted'?'submitted':'unknown'};
   }
   if(name==='followerObserveDeposit'){
    const current=await click(page,'native-taker-observe-deposit',phase('deposit-observed'));return {metadata:current.taker.economic.metadata};
   }
   if(name==='followerClaim'){
    await listen(page,current=>current.taker?.messages.some(row=>row.stage==='claim'));
    const prepared=await click(page,'native-taker-prepare-claim',phase('claim-ready'));
    const dispatched=await click(page,'native-taker-dispatch-claim',phase('claim-submitted'));
    assert.equal(dispatched.taker.economic.effect.kind,'claim');observations.get(page).productGeneratedClaim=true;
    return {prepared:prepared.taker.economic.metadata,dispatched:{effect:dispatched.taker.economic.effect}};
   }
   if(name==='rejectRepeatClaim'||name==='rejectRepeatBroadcast'){
    const id=name==='rejectRepeatClaim'?'native-taker-dispatch-claim':'native-taker-broadcast-deposit',button=page.getByTestId(id);
    assert.ok(!await button.count()||!await button.isEnabled(),'Consumed action is still exposed');return {refused:true,scope:'rendered-UI'};
   }
   if(name==='observeClaimCredit'){
    const before=state().ltcReads;
    const current=await click(page,'native-taker-observe-claim-credit',current=>Boolean(current.taker?.claimCredit));
    assert.ok(state().ltcReads>before,'Claim credit did not read the selected source');
    const value=current.taker.claimCredit;assert.ok(['unknown','waiting','verified'].includes(value.state));
    const facts={reason:['evidence-unavailable','verification-refused'].includes(value.reason)?value.reason:null,state:value.state,phase:current.taker.phase,completed:current.taker.phase==='completed',transaction32:value.transaction32??null,receivedAtoms:value.receivedAtoms??null,feeAtoms:value.feeAtoms??null,confirmations:value.confirmations??null,minimumConfirmations:value.minimumConfirmations??null,chainworkVerified:value.chainworkVerified??false,financialAuthority:value.financialAuthority??false};
    assert.equal(facts.completed,value.state==='verified');return facts;
   }
   if(name==='followerClaimObservation'){
    const counters=()=>['fundingPosts','wowPosts','claimPosts','wowSweepPosts','watchPosts','ltcReads','apiRequests'].map(key=>state()[key]);
    const before=await raw(page,'ledgerFacts'),networkBefore=counters(),eventsBefore=events().length,value=await readRenderedOrdinaryFollowerClaim(page),after=await raw(page,'ledgerFacts');
    assert.deepEqual(after,before,'Claim observation changed ledger state');assert.deepEqual(counters(),networkBefore,'Claim observation performed backend I/O');assert.equal(events().length,eventsBefore,'Claim observation published a frame');
    assert.equal(value.role,'forward-requester-follower');assert.equal(value.direction,'LtcForWow');assert.equal(value.observation.claim.state,'verified');
    assert.equal(value.observation.claim.chainTrust,'selected-backend-node');assert.equal(value.observation.claim.chainworkVerified,false);
    assert.equal(value.financialAuthority,false);assert.equal(value.stockReceiptVerified,false);assert.equal(value.completedStockCustody,false);
    const capture=stockCaptures.get(page);assert.ok(capture,'Original rendered stock facts missing');const comparison=checkForwardClaimStockComparison(capture.facts,value,capture.acceptedAt,undefined,association);
    assert.equal(comparison.consistent,true);assert.equal(comparison.syntheticStock,true);assert.equal(comparison.completedStockCustody,false);
    return {nativeClaimObservation:true,selectedBackendTrust:true,financialAuthority:false,completedStockCustody:false,syntheticSource:true,syntheticStockComparison:true};
   }
   if(name==='stockFacts'){
    const counters=()=>['fundingPosts','wowPosts','claimPosts','wowSweepPosts','watchPosts','ltcReads','apiRequests'].map(key=>state()[key]);
    const before=await raw(page,'ledgerFacts'),eventsBefore=events().length,networkBefore=counters(),value=await readRenderedOrdinaryStockFacts(page),after=await raw(page,'ledgerFacts');
    assert.ok(JSON.stringify(after)===JSON.stringify(before),'Read-only facts changed ledger state');assert.equal(events().length,eventsBefore,'Read-only facts published a frame');
    assert.ok(JSON.stringify(counters())===JSON.stringify(networkBefore),'Read-only facts made a backend request');
    assert.ok(value.relayUrls.length===1&&value.relayUrls[0]===relay,'Session relay differs from the signed loopback relay');checkOrdinaryStockFacts(value,'forward-requester-follower',undefined,association);assert.ok(events().some(text=>JSON.parse(text).id===value.submittedBid.eventId32),'Submitted native bid was not observed at the signed relay');stockCaptures.set(page,{facts:value,acceptedAt:Math.floor(Date.now()/1000)});observations.get(page).ordinaryStockFacts=true;return value;
   }
   if(name==='uiFacts')return {...observations.get(page),productInstrumentation:false,counterpartyInstrumentation:true,syntheticChain:true,twoOrdinaryProductRolesQualified:false};
   if(['ledgerFacts','sessionView','retireRole','closeRole'].includes(name))return raw(page,name,...args);
   throw Error('Unadmitted public Session/UI operation');
   }catch(error){
    if(name==='followerBid'&&error&&typeof error==='object')try{
     let current;try{current=await view(page)}catch{/* Closed page state remains unknown. */}
     Object.defineProperty(error,'ordinaryBidObservation',{value:ordinaryBidObservation(current,bidCheckpoint,events(),Math.floor(Date.now()/1000))});
    }catch{/* Diagnostics never replace the original operation failure. */}
    throw error;
   }
  }
 });
}

/** Public UI checks against deliberately synthetic selected-source observations. */
export async function exerciseOrdinaryClaimCredit(perform,page,state,installClaimSource){
 const initialPosts=state.claimPosts, stages=[];
 const observe=async(expected)=>{const value=await perform(page,'observeClaimCredit');try{
  assert.equal(value.state,expected);assert.equal(value.completed,expected==='verified');assert.equal(state.claimPosts,initialPosts,'Read-only credit check broadcast another claim');
 }catch(error){try{Object.defineProperty(error,'ordinaryCreditObservation',{value:{expected,observed:value.state,reason:value.reason,phase:value.phase,completed:value.completed,claimPostsUnchanged:state.claimPosts===initialPosts}})}catch{/* Diagnostics preserve the original assertion. */}throw error;}
 stages.push(value);return value;};
 await observe('waiting');
 state.claimSourceMode='unavailable';try{await observe('unknown');}finally{state.claimSourceMode='normal';}
 await installClaimSource();
 const verified=await observe('verified');assert.equal(verified.minimumConfirmations,6);assert.ok(verified.confirmations>=6);assert.ok(BigInt(verified.receivedAtoms)>0n&&BigInt(verified.feeAtoms)>0n);
 assert.equal(verified.chainworkVerified,false);assert.equal(verified.financialAuthority,false);
 state.claimSourceMode='reported-anchor-change';try{await observe('unknown');}finally{state.claimSourceMode='normal';}
 const restored=await observe('verified');assert.equal(restored.transaction32,verified.transaction32);
 const nativeClaimObservation=await perform(page,'followerClaimObservation');assert.equal(nativeClaimObservation.nativeClaimObservation,true);
 return {stages,nativeClaimObservation,syntheticSource:true,reportedAnchorChangeDowngraded:true,liveReorgQualified:false,claimPostsUnchanged:true};
}

/** Fixed stage and cause vocabulary only. Raw errors and public payloads stay inside the page. */
export function ordinaryUiFailure(error,stage){
 const stages=new Set(['initializeRole','followerConnect','followerBid','followerMsg3','followerRetain','followerRecovery','prepareFile','finishFileInteraction','fileView','verifyFile','prepareDeposit','broadcastDeposit','followerObserveDeposit','followerClaim','rejectRepeatClaim','rejectRepeatBroadcast','observeClaimCredit','followerClaimObservation','uiFacts','ledgerFacts','sessionView','retireRole','closeRole']);
 const cause=error&&typeof error==='object'?Object.getOwnPropertyDescriptor(error,'ordinaryUiCause')?.value:undefined;
 return {uiBidObservation:retainedBidObservation(own(error,'ordinaryBidObservation')),uiStage:stages.has(stage)?stage:'unknown',uiCause:['closed','canceled','changed','expired','locked','unavailable','outcome-unknown','deadline'].includes(cause)?cause:'unknown'};
}


/** A failed credit assertion retains only its public state transition and fixed reason. */
export function ordinaryCreditFailure(error){
 const value=own(error,'ordinaryCreditObservation');if(!value||typeof value!=='object')return {};
 const states=new Set(['unknown','waiting','verified']);return {uiCreditObservation:{expected:states.has(own(value,'expected'))?own(value,'expected'):null,observed:states.has(own(value,'observed'))?own(value,'observed'):null,
  reason:['evidence-unavailable','verification-refused'].includes(own(value,'reason'))?own(value,'reason'):null,phase:followerPhases.has(own(value,'phase'))?own(value,'phase'):'unknown',completed:own(value,'completed')===true,claimPostsUnchanged:own(value,'claimPostsUnchanged')===true}};
}
