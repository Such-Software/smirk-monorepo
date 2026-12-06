import './_chrome-stub';
import test from 'node:test';
import assert from 'node:assert/strict';
import {h,render} from 'preact';
import {nativePairFromAssets} from '@smirk/core';
import {NativeFollowerPanel,clockTime,satPerVb,type NativeFollowerPanelProps} from '../native-follower-panel';
import {followerPollDelay, takerStages} from '../native-follower-progress';
import {byTestId,buttonsByText,click,installMiniDom,miniDocument} from '../../../../ui/src/components/__tests__/mini-dom';

const pair=nativePairFromAssets('ltc','wow'),NOW=1_900_000_000;
const offer=(n:string,ltc:string,wow:string,validUntil:number)=>({digest32:n.repeat(64),eventId32:n.repeat(63)+'e',offerId28:n.repeat(56),validUntil:String(validUntil),sender33:'02'+'22'.repeat(32),
 proposal:{coin_from:pair.utxoCoinId,coin_to:pair.privacyCoinId,amount_from:ltc,amount_to:wow,fee_from:'1000',fee_to:'100000000'}});
const first=offer('a','100000','10000000000',NOW+300),second=offer('b','220000','22000000000',NOW+400);
const baseTaker={phase:'awaiting-accept',busy:false,listening:true,foregroundSuspended:false,tradeDeadline:null,messages:[],deliveries:[],acks:[],accepts:[],
 backupFile:{phase:'not-prepared',platform:null},backupVersion:'none',signedDeposit:null,depositOutcome:'none',economic:null,claimCredit:null,lockWait:null,closedFrom:null,lastCheckedAt:null,relay:'listening'};
const terms={digest32:second.digest32,payPrivacyAtoms:second.proposal.amount_to,receiveUtxoAtoms:second.proposal.amount_from,offerValidUntil:NOW+400,fundingDeadline:NOW+900};
const baseView={scopeKey:'s',revision:1,busy:false,closed:false,maker:null,takerAvailability:'available',offerScan:'elapsed',offers:[first,second],takerTerms:null,taker:null,relays:['wss://r']};
const noop=()=>{};
const props=(over:Partial<NativeFollowerPanelProps>&{view:unknown}):NativeFollowerPanelProps=>({pair,sourceAvailable:true,availability:{state:'available'},relays:['wss://r'],maxFee:'0.01',canTake:true,
 onRelays:noop,onMaxFee:noop,onScan:noop,onStopScan:noop,onTake:noop,onAction:noop,onFile:noop,onSettings:noop,onUnlock:noop,onPersistent:noop,autoAdvance:false,nowMs:NOW*1000,...over}as unknown as NativeFollowerPanelProps);
const mount=()=>{const restore=installMiniDom(),root=miniDocument.createElement('div');return{root,draw:(p:NativeFollowerPanelProps)=>render(h(NativeFollowerPanel,p),root as never),done:()=>{render(null,root as never);restore();}};};

test('the header keeps the selected second offer terms after both offers expire',()=>{
 const m=mount();const taken:string[]=[];
 try{
  m.draw(props({view:baseView,onTake:d=>taken.push(d)}));
  const selects=m.root.childNodes.length?buttonsByText(m.root,/Review and take offer/):[];
  assert.equal(selects.length,2);click(selects[1]!);assert.deepEqual(taken,[second.digest32]);
  const view={...baseView,taker:baseTaker,takerTerms:terms};
  m.draw(props({view}));
  assert.match(byTestId(m.root,'swap-terms')!.textContent,/You send 0\.22 WOW, you get 0\.0022 LTC\./);
  // Advance the clock past both expiries: discovery drops the offers, the trade terms stay.
  m.draw(props({view:{...view,offers:[]},nowMs:(NOW+1000)*1000}));
  assert.match(byTestId(m.root,'swap-terms')!.textContent,/You send 0\.22 WOW, you get 0\.0022 LTC\./);
  assert.doesNotMatch(m.root.textContent,/0\.1 WOW|0\.001 LTC/);
 }finally{m.done();}
});

test('a session closed before funding after its deadline is expired, not done, and offers Back to Swap',()=>{
 const m=mount();let back=0;
 try{
  const taker={...baseTaker,phase:'closed',closedFrom:'awaiting-accept',listening:false};
  m.draw(props({view:{...baseView,closed:true,taker,takerTerms:terms},message:'follower storage lease lost',nowMs:(NOW+1000)*1000,onBack:()=>{back++;}}));
  const outcome=byTestId(m.root,'swap-outcome')!;
  assert.equal(outcome.getAttribute('data-outcome'),'expired');
  assert.match(outcome.textContent,/This swap expired before your WOW was locked\. Nothing left your wallet\./);
  assert.equal(buttonsByText(m.root,/Try again/).length,0);
  click(byTestId(m.root,'swap-primary')!);assert.equal(back,1);
  assert.doesNotMatch(m.root.textContent,/All steps finished/);
  const stages=takerStages(taker as never,'LTC','WOW');
  assert.deepEqual(stages.map(s=>s.state),['done','failed','pending','pending','pending','pending']);
 }finally{m.done();}
});

test('a closed window after the deposit reads Monitoring paused; a verified receipt reads Swap complete',()=>{
 const m=mount();
 try{
  const paused={...baseTaker,phase:'closed',closedFrom:'deposit-submitted',depositOutcome:'submitted',listening:false};
  m.draw(props({view:{...baseView,closed:true,taker:paused,takerTerms:terms}}));
  assert.equal(byTestId(m.root,'swap-outcome')!.getAttribute('data-outcome'),'monitoring-paused');
  assert.match(m.root.textContent,/Monitoring paused/);
  const complete={...baseTaker,phase:'completed',claimCredit:{state:'verified',receivedAtoms:'219000',feeAtoms:'1000',confirmations:6,minimumConfirmations:6}};
  m.draw(props({view:{...baseView,taker:complete,takerTerms:terms}}));
  assert.equal(byTestId(m.root,'swap-outcome')!.getAttribute('data-outcome'),'complete');
  assert.match(m.root.textContent,/Swap complete/);
 }finally{m.done();}
});

test('Try again re-runs the step that failed while the session is live',()=>{
 const m=mount();const calls:string[]=[];
 try{
  const view={...baseView,taker:{...baseTaker,phase:'deposit-observed',depositOutcome:'submitted'},takerTerms:terms};
  m.draw(props({view,onAction:a=>calls.push(a)}));
  click(byTestId(m.root,'native-taker-prepare-sweep')!);assert.deepEqual(calls,['prepare-sweep']);
  m.draw(props({view:{...view,revision:2},onAction:a=>calls.push(a),message:'The backend did not answer.'}));
  const retry=buttonsByText(m.root,/Try again/);assert.equal(retry.length,1);click(retry[0]!);
  assert.deepEqual(calls,['prepare-sweep','prepare-sweep']);
 }finally{m.done();}
});

test('the funding step shows the local lock deadline',()=>{
 const m=mount();
 try{
  m.draw(props({view:{...baseView,taker:{...baseTaker,phase:'recovery-ready',listening:false},takerTerms:terms}}));
  assert.equal(byTestId(m.root,'swap-action-deadline')!.textContent,`Lock your WOW before ${clockTime((NOW+900)*1000)}`);
  m.draw(props({view:{...baseView,taker:{...baseTaker,phase:'awaiting-accept'},takerTerms:terms}}));
  assert.equal(byTestId(m.root,'swap-action-deadline'),null);
 }finally{m.done();}
});

test('the waiting screen is quiet, reports reconnects, and switches to confirmations when the peer lock appears',()=>{
 const m=mount();
 try{
  const checked=(NOW-60)*1000;
  m.draw(props({view:{...baseView,taker:{...baseTaker,lastCheckedAt:checked},takerTerms:terms}}));
  const text=m.root.textContent;
  assert.match(text,/Waiting for the other wallet to accept/);
  assert.match(text,/Your request was sent\. Your WOW is still in your wallet\./);
  assert.match(text,/Swap steps pause in the background and resume when you return\./);
  assert.match(byTestId(m.root,'swap-last-checked')!.textContent,new RegExp(`^Last checked at ${clockTime(checked)}`));
  const step=byTestId(m.root,'swap-step')!;assert.equal(step.getAttribute('aria-live'),'polite');
  assert.equal(byTestId(m.root,'swap-last-checked')!.getAttribute('aria-live'),null);
  m.draw(props({view:{...baseView,taker:{...baseTaker,lastCheckedAt:checked,relay:'reconnecting',listening:false},takerTerms:terms}}));
  assert.match(byTestId(m.root,'swap-last-checked')!.textContent,/^Reconnecting\. Last checked at /);
  m.draw(props({view:{...baseView,taker:{...baseTaker,phase:'awaiting-msg4',lockWait:{confirmations:2,required:6,attempts:3},lastCheckedAt:checked},takerTerms:terms}}));
  assert.match(m.root.textContent,/Waiting for LTC confirmations/);
  assert.match(m.root.textContent,/2 of 6 confirmations/);
 }finally{m.done();}
});

test('an accepted refund broadcast reads Refund sent, never Refunded',()=>{
 const m=mount();
 try{
  const taker={...baseTaker,phase:'recovery-submitted',depositOutcome:'submitted',listening:false,economic:{metadata:{},effect:{kind:'wow-sweep',wireDigest32:'cc'.repeat(32),localId:'dd'.repeat(32),outcome:'submitted'}}};
  m.draw(props({view:{...baseView,taker,takerTerms:terms}}));
  assert.equal(byTestId(m.root,'swap-outcome')!.getAttribute('data-outcome'),'refund-sent');
  assert.match(m.root.textContent,/Refund sent/);assert.doesNotMatch(m.root.textContent,/Refunded/);
 }finally{m.done();}
});

test('after the deposit broadcast the funds line says the WOW is locked, even once the session closed, and routes to Saved swaps',()=>{
 const m=mount();let saved=0;
 try{
  const signedDeposit={operation32:'aa'.repeat(32),txid32:'bb'.repeat(32),feeAtoms:'50'};
  const live={...baseTaker,phase:'deposit-unknown',depositOutcome:'unknown',signedDeposit,depositWait:{attempts:2},lastCheckedAt:(NOW-20)*1000};
  m.draw(props({view:{...baseView,taker:live,takerTerms:terms},message:'The backend did not answer.'}));
  assert.match(m.root.textContent,/Your WOW is locked in the swap\. Your recovery file can claim or refund it\./);
  assert.doesNotMatch(m.root.textContent,/Nothing has left your wallet/);
  m.draw(props({view:{...baseView,taker:live,takerTerms:terms}}));
  assert.match(m.root.textContent,/Waiting for your WOW lock to confirm/);
  assert.match(m.root.textContent,/The network has not mined your WOW lock yet\./);
  const closed={...live,phase:'closed',closedFrom:'deposit-unknown'};
  m.draw(props({view:{...baseView,closed:true,taker:closed,takerTerms:terms},message:'Protocol journal refused: artifact',onOpenSaved:()=>{saved++;}}));
  assert.equal(byTestId(m.root,'swap-outcome')!.getAttribute('data-outcome'),'monitoring-paused');
  assert.match(byTestId(m.root,'swap-notice')!.textContent,/Your funds: Your WOW is locked in the swap\. Your recovery file can claim or refund it\./);
  assert.doesNotMatch(m.root.textContent,/Nothing has left your wallet|Try again/);
  const primary=byTestId(m.root,'swap-primary')!;assert.equal(primary.textContent,'Continue in Saved swaps');click(primary);assert.equal(saved,1);
 }finally{m.done();}
});

test('a session-owned swap delegates funding approval and runs no protocol steps from the panel',async()=>{
 const m=mount();const actions:string[]=[],approvals:(string|undefined)[]=[];
 try{
  const ready={...baseTaker,phase:'connect-prepared'};
  m.draw(props({view:{...baseView,taker:ready,takerTerms:terms,sessionContinuation:true},autoAdvance:true,onAction:a=>actions.push(a),onContinueFunding:()=>approvals.push(undefined)}));
  await new Promise(resolve=>setTimeout(resolve,1700));
  assert.deepEqual(actions,[],'the panel does not drive protocol steps');
  m.draw(props({view:{...baseView,taker:{...baseTaker,phase:'recovery-ready',listening:false},takerTerms:terms,sessionContinuation:true},onContinueFunding:()=>approvals.push(undefined)}));
  click(byTestId(m.root,'swap-primary')!);assert.deepEqual(approvals,[undefined]);
 }finally{m.done();}
});

test('the deposit wait shows the observed confirmation count',()=>{
 const m=mount();
 try{
  const taker={...baseTaker,phase:'deposit-submitted',depositOutcome:'submitted',signedDeposit:{operation32:'aa'.repeat(32),txid32:'bb'.repeat(32),feeAtoms:'50'},depositWait:{attempts:3,confirmations:4,reason:'pending'}};
  m.draw(props({view:{...baseView,taker,takerTerms:terms}}));
  assert.match(m.root.textContent,/Your WOW lock has 4 of 10 confirmations\./);
 }finally{m.done();}
});

test('pending deposits back off to a minute and unreachable backends wait the full minute', () => {
  assert.equal(followerPollDelay({}, true), 1500);
  assert.equal(followerPollDelay({}), 20000);
  assert.deepEqual([1,2,3,4,5].map(attempts => followerPollDelay({depositWait:{attempts,reason:'pending',confirmations:2}})), [30000,40000,50000,60000,60000]);
  assert.equal(followerPollDelay({depositWait:{attempts:1,reason:'unreachable',confirmations:null}}, true), 60000);
});
test('a paused session can resume and a screen with no retry can return to Swap',()=>{
 const m=mount();let retries=0,back=0;
 try{
  const view={...baseView,taker:baseTaker,takerTerms:terms,continuationPaused:true};
  // A paused session has a manager-owned resume action.
  m.draw(props({view,message:'The backend did not answer.',onRetryContinuation:()=>{retries++;},onBack:()=>{back++;}}));
  const retry=buttonsByText(m.root,/^Resume swap$/);assert.equal(retry.length,1);click(retry[0]!);assert.equal(retries,1);
  // With nothing to re-run, the button is not offered and the notice says what to do.
  m.draw(props({view:{...baseView,taker:baseTaker,takerTerms:terms},message:'The backend did not answer.',onBack:()=>{back++;}}));
  assert.equal(buttonsByText(m.root,/^Try again$/).length,0);
  assert.match(byTestId(m.root,'swap-notice')!.textContent,/Next: Go back to Swap and start again\. Nothing is lost\./);
  const primary=byTestId(m.root,'swap-primary')!;assert.equal(primary.textContent,'Back to Swap');click(primary);assert.equal(back,1);
  // Once the lock may be on-chain there is no button that leads away from the swap.
  m.draw(props({view:{...baseView,taker:{...baseTaker,phase:'deposit-observed',depositOutcome:'submitted',listening:true},takerTerms:terms},message:'The backend did not answer.',onBack:()=>{back++;}}));
  assert.equal(byTestId(m.root,'swap-primary'),null);assert.match(byTestId(m.root,'swap-notice')!.textContent,/Next: Keep this window open\./);
 }finally{m.done();}
});
test('offer rows show fee rates in sat/vB and a maker key short enough for a narrow screen',()=>{
 assert.equal(satPerVb('1000'),'1');assert.equal(satPerVb('1234'),'1.234');assert.equal(satPerVb('500'),'0.5');assert.equal(satPerVb('25000'),'25');
 const m=mount();
 try{
  m.draw(props({view:baseView}));
  assert.match(m.root.textContent,/Network fee rates: 1 sat\/vB for LTC, 0\.001 WOW per kB for WOW\./);
  assert.doesNotMatch(m.root.textContent,/satoshis per 1000 virtual bytes/);
  assert.match(m.root.textContent,/Maker 02222222…222222/);
 }finally{m.done();}
});

test('offers with an unset XMR fee show its entry and keep it open while editing',()=>{
 const m=mount(),xmrPair=nativePairFromAssets('btc','xmr');
 try{
  m.draw(props({pair:xmrPair,view:baseView,maxFee:'',canTake:false}));
  assert.match(m.root.textContent,/Enter a maximum XMR fee to review an offer/);
  assert.notEqual(byTestId(m.root,'native-taker-fee-settings')!.getAttribute('open'),null);
  assert.notEqual(byTestId(m.root,'native-taker-select')!.getAttribute('disabled'),null);
  m.draw(props({pair:xmrPair,view:baseView,maxFee:'0.0001',canTake:true}));
  assert.notEqual(byTestId(m.root,'native-taker-fee-settings')!.getAttribute('open'),null);
  assert.equal(byTestId(m.root,'native-taker-select')!.getAttribute('disabled'),null);
 }finally{m.done();}
});
test('a phase deadline alone is never presented as the last safe funding time',()=>{
 const m=mount();
 try{
  m.draw(props({view:{...baseView,taker:{...baseTaker,phase:'recovery-ready',tradeDeadline:NOW+5},takerTerms:{...terms,fundingDeadline:null}}}));
  assert.doesNotMatch(m.root.textContent,/Lock your WOW before/);
 }finally{m.done();}
});

test('an expired offer stops selection and leaves an already connected swap in progress',()=>{
 const m=mount(),expired={...terms,offerValidUntil:NOW-1,fundingDeadline:null};
 try{
  m.draw(props({view:{...baseView,taker:{...baseTaker,phase:'selected'},takerTerms:expired},nowMs:NOW*1000}));
  assert.match(m.root.textContent,/Swap expired/);
  m.draw(props({view:{...baseView,taker:{...baseTaker,phase:'awaiting-accept'},takerTerms:expired},nowMs:NOW*1000}));
  assert.doesNotMatch(m.root.textContent,/Swap expired/);
 }finally{m.done();}
});

test('each forward row exposes only its own public offer identity for exact selection',()=>{
 const m=mount(),taken:string[]=[];
 try{
  m.draw(props({view:{...baseView,offers:[second]},onTake:id=>taken.push(id)}));
  const row=byTestId(m.root,'native-taker-offer')!;
  assert.equal(row.getAttribute('data-native-offer-id'),second.offerId28);
  assert.equal(row.getAttribute('data-native-offer-event'),second.eventId32);
  assert.equal(row.getAttribute('data-native-offer-digest'),second.digest32);
  assert.equal(row.getAttribute('data-native-offer-sender'),second.sender33);
  click(byTestId(row,'native-taker-select')!);
  assert.deepEqual(taken,[second.digest32]);
 }finally{m.done();}
});

test('manual bid preparation and publication describe the action for both forward pairs',()=>{
 const m=mount();
 try {
  for (const selectedPair of [pair,nativePairFromAssets('btc','xmr')]) {
   for (const [phase,id,text] of [['ack-accepted','prepare-bid','Prepare your bid'],['bid-prepared','publish-bid','Send your bid']] as const) {
    const actions:string[]=[];
    m.draw(props({pair:selectedPair,view:{...baseView,taker:{...baseTaker,phase},takerTerms:terms},onAction:action=>actions.push(action)}));
    const button=byTestId(m.root,'native-taker-'+id)!;
    assert.equal(button.textContent,text);
    click(button);
    assert.deepEqual(actions,[id]);
   }
  }
 } finally {m.done();}
});

test('offer search explains each terminal state when the list is empty', () => {
  const m = mount();
  try {
    for (const [offerScan, expected] of Object.entries({
      elapsed: /No matching offers found/, closed: /Search stopped/,
      unknown: /Search incomplete.*relay connection/, limit: /Search incomplete.*traffic limit/,
    })) {
      m.draw(props({ view: { ...baseView, offers: [], offerScan } }));
      assert.match(m.root.textContent, expected);
    }
  } finally { m.done(); }
});
