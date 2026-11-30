/** Drive the real two-role Session panels. No direct product owner methods are exposed. */
import assert from 'node:assert/strict';
import {checkOrdinaryStockFacts,readRenderedOrdinaryStockFacts,copyRenderedOrdinaryStockFacts} from './ordinary-stock-facts-oracle.mjs';
const controls=Object.freeze(['protocol-owner-confirm','protocol-stage-confirm','protocol-messaging-confirm','protocol-leader-confirm','settlement-approve','native-recovery-confirm']);
const resumeControls=Object.freeze(['reverse-maker-resume','reverse-requester-resume','reverse-leader-resume','native-taker-resume','native-settlement-resume']);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const causes=new Set(['closed','canceled','changed','expired','locked','unavailable','outcome-unknown','deadline']);
const phases=new Set(['local','offer-prepared','awaiting-connect','ack-prepared','awaiting-intent','connect-prepared','awaiting-ack','ack-accepted','intent-prepared','awaiting-accept','handoff-ready','handed-off','leader-prepared','accept-prepared','awaiting-msg3','recovery-prepared','bid-prepared','msg3-prepared','awaiting-msg4','closed']);
const own=(value,key)=>value&&typeof value==='object'?Object.getOwnPropertyDescriptor(value,key)?.value:undefined;
/** Fixed, public Session state only. No arbitrary error text crosses the boundary. */
export function ordinaryReverseUiFailure(error,current,hasAlert=false){const cause=own(error,'reverseUiCause'),value={cause:causes.has(cause)?cause:'unknown',closed:own(current,'closed')===true,busy:own(current,'busy')===true,hasAlert:hasAlert===true};for(const key of ['reverseMaker','reverseRequester','reverseLeader','taker']){const phase=own(own(current,key),'phase');value[key]=phases.has(phase)?phase:null;}return value;}
export function createOrdinaryReverseSessionDriver({raw,relay,association}){
 const passwords=new WeakMap();let checkpoint='initialize';
 const view=page=>page.evaluate(()=>globalThis.reverseFixture.sessionView());
 async function settle(page,predicate,seconds=300){
  const until=Date.now()+seconds*1000;
  while(Date.now()<until){
   const password=page.getByTestId('operation-password');
   if(await password.isVisible()){assert.ok(passwords.has(page),'Disposable approval context missing');await password.fill(passwords.get(page));await page.getByTestId('operation-password-confirm').click();}
   else for(const id of controls){const button=page.getByTestId(id);if(await button.isVisible()&&await button.isEnabled()){await button.click();break;}}
   const current=await view(page);if(current.closed||current.notice)throw Object.assign(Error('Current Session is unavailable'),{reverseUiCause:current.closed?'closed':causes.has(current.notice)?current.notice:'unknown'});if(predicate(current))return current;await delay(40);
  }
  throw Object.assign(Error('Bounded Session/UI phase expired'),{reverseUiCause:'deadline'});
 }
 async function resume(page){await page.bringToFront();await settle(page,current=>!current.busy);
  for(const id of resumeControls){const button=page.getByTestId(id);if(await button.isVisible()&&await button.isEnabled()){await button.click();await settle(page,current=>!current.busy);}}
 }
 async function click(page,id,predicate){await resume(page);const button=page.getByTestId(id).first();await button.waitFor({state:'visible'});assert.ok(await button.isEnabled(),'Required public control is disabled');await button.click();return settle(page,current=>!current.busy&&predicate(current));}
 async function listen(page,prefix,predicate){await resume(page);let current=await view(page);if(!predicate(current)){
  const listenButton=page.getByTestId(prefix+'-listen');if(await listenButton.isVisible()&&await listenButton.isEnabled())await listenButton.click();current=await settle(page,value=>!value.busy&&predicate(value));}
  const stop=page.getByTestId(prefix+'-stop-listening');if(await stop.isVisible()&&await stop.isEnabled()){await stop.click();await settle(page,value=>!value.busy);}return current;
 }
 const reverseMaker=phase=>value=>value.reverseMaker?.phase===phase,reverseRequester=phase=>value=>value.reverseRequester?.phase===phase,reverseLeader=phase=>value=>value.reverseLeader?.phase===phase,taker=phase=>value=>value.taker?.phase===phase;
 return Object.freeze({
  checkpoint:()=>checkpoint,async failure(page,error){let current=null,alert=false;try{current=await view(page);alert=(await page.getByRole('alert').count())>0;}catch{}return ordinaryReverseUiFailure(error,current,alert);},
  async initialize(page,role,password,epoch,cold=false){checkpoint='initialize';assert.ok(['maker','requester','forward-maker'].includes(role));passwords.set(page,password);await raw(page,'initializeRole',{role,password,epoch,cold});const current=await view(page);assert.equal(current.closed,false);return {role,cold,sessionUi:true};},
  async forwardMakerOffer(page){checkpoint='forward-maker-offer';
   for(const [name,value]of [['sendLtc','0.00101'],['receiveWow','0.5'],['feeLtc','1'],['feeWow','0.0026'],['offerSeconds','1200']])await page.getByTestId('native-draft-'+name).fill(value);
   await click(page,'native-maker-initialize',value=>value.maker?.phase==='local');
   await click(page,'native-maker-prepare-offer',value=>value.maker?.phase==='offer-prepared');
   await click(page,'native-maker-publish-offer',value=>value.maker?.phase==='awaiting-connect');},
  async forwardMakerStockFacts(page){checkpoint='forward-maker-stock-facts';await resume(page);const before=await raw(page,'ledgerFacts'),value=await copyRenderedOrdinaryStockFacts(page),after=await raw(page,'ledgerFacts');
   assert.deepEqual(after,before,'Read-only maker facts changed ledger state');assert.ok(value.relayUrls.length===1&&value.relayUrls[0]===relay,'Session relay differs from signed loopback relay');checkOrdinaryStockFacts(value,'forward-maker-leader',undefined,association);return value;},
  async makerOffer(page){checkpoint='maker-offer';await page.getByTestId('native-direction-pay-privacy').click();
   for(const [name,value]of [['receiveWow','0.5'],['sendLtc','0.00101'],['feeWow','0.0026'],['feeLtc','1'],['offerSeconds','3600']])await page.getByTestId('native-draft-'+name).fill(value);
   assert.equal(await page.getByTestId('reverse-maker-relays').inputValue(),relay);await click(page,'reverse-maker-initialize',reverseMaker('local'));
   await click(page,'reverse-maker-prepare-offer',reverseMaker('offer-prepared'));await click(page,'reverse-maker-publish-offer',reverseMaker('awaiting-connect'));},
  async requesterConnect(page){checkpoint='requester-connect';await page.getByTestId('native-direction-pay-utxo').click();assert.equal(await page.getByTestId('reverse-browse-relays').inputValue(),relay);
   await click(page,'reverse-browse-scan',value=>value.reverseOffers.length===1);const stop=page.getByRole('button',{name:'Stop search',exact:true});if(await stop.isVisible()&&await stop.isEnabled())await stop.click();await settle(page,value=>!value.busy&&value.reverseOffers.length===1);
   const take=page.getByRole('button',{name:'Review and take offer',exact:true});await take.click();await settle(page,value=>!value.busy&&value.reverseRequester?.phase==='local');
   await click(page,'reverse-requester-prepare-connect',reverseRequester('connect-prepared'));await click(page,'reverse-requester-publish-connect',reverseRequester('awaiting-ack'));},
  async makerAck(page){checkpoint='maker-ack';await listen(page,'reverse-maker',value=>value.reverseMaker?.connects.length===1);await click(page,'reverse-maker-answer-connect',reverseMaker('ack-prepared'));await click(page,'reverse-maker-publish-ack',reverseMaker('awaiting-intent'));},
  async requesterIntent(page){checkpoint='requester-intent';await listen(page,'reverse-requester',value=>value.reverseRequester?.acks.length===1);await click(page,'reverse-requester-accept-ack',reverseRequester('ack-accepted'));
   await click(page,'reverse-requester-prepare-intent',reverseRequester('intent-prepared'));await click(page,'reverse-requester-publish-intent',reverseRequester('awaiting-accept'));},
  async makerHandoff(page){checkpoint='maker-handoff';await listen(page,'reverse-maker',value=>value.reverseMaker?.intents.length===1);await page.getByTestId('reverse-maker-max-fee').fill('0.01');
   await click(page,'reverse-maker-accept-intent',reverseMaker('handoff-ready'));await click(page,'reverse-maker-take-handoff',taker('ack-accepted'));
   await click(page,'native-taker-prepare-bid',taker('bid-prepared'));await click(page,'native-taker-publish-bid',taker('awaiting-accept'));},
  async requesterHandoff(page){checkpoint='requester-handoff';await listen(page,'reverse-requester',value=>value.reverseRequester?.accepts.some(row=>row.state==='complete-unverified'));
   await click(page,'reverse-requester-accept-reverse',reverseRequester('handoff-ready'));await click(page,'reverse-requester-take-handoff',reverseLeader('leader-prepared'));
   await click(page,'reverse-leader-enroll-catalog',value=>value.reverseLeader?.recoveryCatalogEnrolled===true);await click(page,'reverse-leader-materialize',reverseLeader('accept-prepared'));await click(page,'reverse-leader-publish-accept',reverseLeader('awaiting-msg3'));},
  async makerRecoveryReply(page){checkpoint='maker-recovery-reply';await listen(page,'native-taker',value=>value.taker?.accepts.some(row=>row.state==='complete-unverified'));
   await click(page,'native-taker-verify-accept',value=>value.taker?.accepts.some(row=>row.state==='verified'));await click(page,'native-taker-prepare-msg3',taker('msg3-prepared'));await click(page,'native-taker-publish-msg3',taker('awaiting-msg4'));},
  async requesterRecovery(page){checkpoint='requester-recovery';await listen(page,'reverse-leader',value=>value.reverseLeader?.replies.length===1);await click(page,'reverse-leader-prepare-recovery',reverseLeader('recovery-prepared'));
   await click(page,'reverse-leader-enroll-store',value=>value.reverseLeader?.settlementStoreEnrolled===true);await page.getByTestId('reverse-leader-sweep-fee').fill('0.01');
   await click(page,'reverse-leader-prepare-settlement',reverseLeader('handoff-ready'));await click(page,'reverse-leader-take-settlement',value=>value.settlement.state==='ready');},
  async requesterFile(page){checkpoint='requester-file-watch';await click(page,'native-settlement-watch',value=>value.settlement.state==='ready'&&value.settlement.value.watchAcknowledged);
   checkpoint='requester-file-prepare';await click(page,'native-settlement-backup-prepare',value=>value.backupFile.phase==='ready-to-save');await resume(page);
   checkpoint='requester-file-save';const downloadPromise=page.waitForEvent('download');await page.getByTestId('native-settlement-backup-save').click();const download=await downloadPromise;await settle(page,value=>value.backupFile.phase==='needs-reopen');
   checkpoint='requester-file-reopen';const chooserPromise=page.waitForEvent('filechooser');await page.getByTestId('native-settlement-backup-reopen').click();const chooser=await chooserPromise;const file=await download.path();assert.ok(file,'Saved recovery file unavailable');await chooser.setFiles(file);
   checkpoint='requester-file-verify';await settle(page,value=>value.backupFile.phase==='pending-verification');await click(page,'native-settlement-backup-verify',value=>value.backupFile.phase==='verified');},
  async coldRecovery(page){checkpoint='cold-recovery';await click(page,'native-recovery-refresh',value=>value.recoveries.state==='ready'&&value.recoveries.summaries.length===1);
   const open=page.getByRole('button',{name:'Open recovery record',exact:true});assert.ok(await open.isEnabled());await open.click();const current=await settle(page,value=>!value.busy&&value.settlement.state==='ready');assert.equal(current.reverseRequester,null);assert.equal(current.reverseLeader,null);assert.ok(!current.settlementActions.includes('fund-lock'),'Cold historical view exposed initial funding');const fund=page.getByTestId('native-settlement-fund');assert.ok(await fund.isVisible());assert.equal(await fund.isEnabled(),false,'Cold funding control was enabled');return {opened:true,historicalFundingUnavailable:true};},
  async stockFacts(page,role){checkpoint='ordinary-stock-facts';await resume(page);const before=await raw(page,'ledgerFacts'),value=await readRenderedOrdinaryStockFacts(page),after=await raw(page,'ledgerFacts');
   assert.ok(JSON.stringify(after)===JSON.stringify(before),'Read-only facts changed ledger state');assert.ok(value.relayUrls.length===1&&value.relayUrls[0]===relay,'Session relay differs from the signed loopback relay');checkOrdinaryStockFacts(value,role,undefined,association);return value;},
  async facts(page){return raw(page,'ledgerFacts');},async close(page){return raw(page,'closeRole');}
 });
}
