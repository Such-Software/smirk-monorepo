import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {minimumConsentOwner, readMinimumConsent} from './native-p8-minimum-dialogs.mjs';
import {verifyP8FundingDialog} from './native-p8-alice-ui.mjs';

const case32 = 'a2f6af9e177824ad7657fe289f73eeb56c9a7a15905e3d2c5cc4eb8ac4a4edaf';
const hash = '42'.repeat(32);
const graph = {id:'protocol-leader-confirm', title:'Prepare local swap graph', amount:'0.00100001 LTC', fee:'0.00000153 LTC'};
const fund = {id:'settlement-approve', title:'Fund P2P swap', amount:graph.amount, fee:graph.fee, transaction:hash, backend:'https://fixture.invalid/api/'};

function handle(fields, recheck=fields) {
 let effects = 0;
 return {evaluate:async (fn,approval)=>{assert.equal(fn,readMinimumConsent);if(!approval)return fields;
   if(JSON.stringify(approval.fields)!==JSON.stringify(recheck))return false;effects++;return true;},
   click:async options=>{assert.equal(options.trial,true);},effects:()=>effects};
}
function fixture(readMetadata) {
 const now = Date.now();
 const review = {case32, mode:'run', pairId:'ltc-wow', wallet:'alice', createdAt:now-1000, validUntil:now+60000,
   amounts:{utxoAtoms:'100001', privacyAtoms:'10000100000'},
   feeCaps:{utxoFundingAtoms:'2500',privacyDepositAtoms:'2000000000',privacySweepAtoms:'2000000000'},backend:fund.backend};
 const outs=[], metadata={unsignedLockTxid:hash};
 let current=true;
 const minimum=minimumConsentOwner(review,{current(){assert(current);},readMetadata:readMetadata??(async()=>metadata),
   verifyFunding:verifyP8FundingDialog,persist:row=>outs.push(row)});
 const owner={...minimum,approve:(id,control,action=id===graph.id?'reverse-requester-accept-reverse':'native-settlement-fund')=>
   minimum.approve(id,control,action)};
 return {review,owner,outs,metadata,invalidate:()=>{current=false;}};
}
test('the same displayed fee binds both approvals including the cap boundary',async()=>{
 for(const fee of ['0.00000153 LTC','0.00002500 LTC']){
   const {owner,outs}=fixture(), prepare=handle({...graph,fee}), sign=handle({...fund,fee});
   owner.beginGraph();await owner.approve(graph.id,prepare);owner.requireGraph();
   owner.beginFunding();await owner.approve(fund.id,sign);owner.requireFunding();
   assert.equal(prepare.effects(),1);assert.equal(sign.effects(),1);
   assert.equal(outs[0].fundingTxid32,hash);assert.equal(outs[0].principalAtoms,'100001');
   await assert.rejects(owner.approve(fund.id,sign));assert.equal(sign.effects(),1);
 }
});
test('missing amount, wrong label, wrong fee, stale review, or nonunique control refuses before graph confirmation',async()=>{
 for(const change of [r=>delete r.amount,r=>r.amount='0.00100002 LTC',
   r=>r.title='Fund P2P swap',r=>r.fee='0.00002501 LTC',r=>r.fee='0.00010000 LTC',
   r=>r.fee='0.00000153 BTC',r=>r.fee='0 LTC',r=>r.id='settlement-approve']){
   const {owner}=fixture(),row={...graph};change(row);const control=handle(row);
   owner.beginGraph();await assert.rejects(owner.approve(graph.id,control));
   assert.equal(control.effects(),0);
 }
 const {owner,review}=fixture();owner.beginGraph();review.validUntil=Date.now()-1;
 const control=handle(graph);await assert.rejects(owner.approve(graph.id,control));assert.equal(control.effects(),0);
});
test('funding cannot precede graph acceptance or silently accept changed fee, txid, principal, backend or missing graph proof',async()=>{
 const early=fixture(), premature=handle(fund);
 assert.throws(()=>early.owner.beginFunding());await assert.rejects(early.owner.approve(fund.id,premature));assert.equal(premature.effects(),0);
 for(const change of [r=>r.fee='0.00000154 LTC',r=>r.fee='0.00002501 LTC',r=>r.amount='0.00110000 LTC',
   r=>r.transaction='24'.repeat(32),r=>r.backend='https://other.invalid/',r=>r.title='Publish recovery']){
   const {owner,outs}=fixture(),later={...fund};change(later);owner.beginGraph();
   await owner.approve(graph.id,handle(graph));owner.beginFunding();const control=handle(later);
   await assert.rejects(owner.approve(fund.id,control));assert.equal(control.effects(),0);assert.equal(outs.length,0);
 }
});
test('replaced controls, late native identity loss or a changed current unsigned txid deny the click',async()=>{
 const owner=fixture().owner;owner.beginGraph();
 const control=handle(graph,{...graph,fee:'0.00000154 LTC'});await assert.rejects(owner.approve(graph.id,control));assert.equal(control.effects(),0);
 const f=fixture();f.owner.beginGraph();await f.owner.approve(graph.id,handle(graph));
 f.owner.beginFunding();f.metadata.unsignedLockTxid='12'.repeat(32);
 const button=handle(fund);await assert.rejects(f.owner.approve(fund.id,button));assert.equal(button.effects(),0);
 const other=fixture();other.owner.beginGraph();other.invalidate();
 const inactive=handle(graph);await assert.rejects(other.owner.approve(graph.id,inactive));assert.equal(inactive.effects(),0);
});
test('unrelated cases continue through their existing owner',()=>{
 assert.equal(minimumConsentOwner({case32:'00'.repeat(32)},{}),null);
});
test('the one-case controller reaches the cap guards in the two real consent branches',()=>{
 const source=readFileSync(new URL('./native-p8-alice-ui.mjs',import.meta.url),'utf8');
 const ordered=(...terms)=>{let offset=0;for(const term of terms){const i=source.indexOf(term,offset);assert(i>=offset,term);offset=i+term.length;}};
 ordered('await stock.accept(facts)','minimum?.beginGraph()', "await tap('reverse-requester-accept-reverse'",'minimum?.requireGraph()',
   'minimum?.beginFunding()', "effect('fund-lock','native-settlement-fund'");
 ordered("if(action==='fund-lock')minimum?.requireFunding()","journal.outcome(ticket,'observed')");
 ordered("if(minimum&&(id==='protocol-leader-confirm'||id==='settlement-approve'))",
   'await minimum.approve(id,handle,action)','changed=true;break;', "if(id==='settlement-approve'&&fundingPending)");
 assert.equal(source.match(/effect\('fund-lock',/g).length,1);
});
test('the node projection only reads the two required graph fields and refuses multiple dialogs or hidden heading',()=>{
 const requested=[];
 const rows=[
   ['Swap amount',graph.amount],['Maximum funding fee',graph.fee],['Refund and change address',null]
 ].map(([name,value])=>({innerText:name,nextElementSibling:{tagName:'DD',checkVisibility:()=>true,get innerText(){requested.push(name);assert.notEqual(value,null);return value;}}}));
 const heading={innerText:graph.title,checkVisibility:()=>true};
 const dialog={querySelectorAll:q=>q==='h2'?[heading]:rows,getAttribute:()=>graph.title};
 const btn={closest:()=>dialog,isConnected:true,disabled:false,checkVisibility:()=>true,dataset:{testid:graph.id}};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'document');
 try{
   globalThis.document={querySelectorAll:()=>[dialog]};
   assert.deepEqual(readMinimumConsent(btn),graph);assert.deepEqual(requested,['Swap amount','Maximum funding fee']);
   globalThis.document.querySelectorAll=()=>[dialog,dialog];assert.equal(readMinimumConsent(btn),null);
   globalThis.document.querySelectorAll=()=>[dialog];heading.checkVisibility=()=>false;assert.equal(readMinimumConsent(btn),null);
 }finally{if(saved)Object.defineProperty(globalThis,'document',saved);else delete globalThis.document;}
});

test('an identity change between trial and final approval refuses before receipt or click',async()=>{
 let reads=0;
 const f=fixture(async()=>({unsignedLockTxid:++reads===1?hash:'35'.repeat(32)}));
 f.owner.beginGraph();await f.owner.approve(graph.id,handle(graph));f.owner.beginFunding();
 const control=handle(fund);
 await assert.rejects(f.owner.approve(fund.id,control));
 assert.equal(reads,2);assert.equal(control.effects(),0);assert.equal(f.outs.length,0);
 assert.throws(()=>f.owner.requireFunding());
});

test('only the initiating app action can approve its known settlement dialog, and retry is always refused',async()=>{
 for(const [action,title] of [['native-settlement-watch','Unexpected action'],['native-settlement-watch','Save swap recovery backup'],
   ['native-settlement-fund','Retry saved funding transaction'],['native-settlement-watch','Retry saved funding transaction'],
   [null,'Register swap monitoring']]){
   const {owner}=fixture();owner.beginGraph();await owner.approve(graph.id,handle(graph));
   if(action==='native-settlement-fund')owner.beginFunding();
   const control=handle({id:fund.id,title});
   await assert.rejects(owner.approve(fund.id,control,action));assert.equal(control.effects(),0);
 }
 const {owner}=fixture();owner.beginGraph();await owner.approve(graph.id,handle(graph));
 const control=handle({id:fund.id,title:'Register swap monitoring'});
 await owner.approve(fund.id,control,'native-settlement-watch');assert.equal(control.effects(),1);
});

test('same connected funding button refuses changed fields or native identity within the click turn',()=>{
 const metadata={session32:'11'.repeat(32),graphDigest32:'22'.repeat(32),checkpointDigest32:'33'.repeat(32),unsignedLockTxid:hash};
 const attributes={'data-native-session':metadata.session32,'data-native-graph':metadata.graphDigest32,
   'data-native-checkpoint':metadata.checkpointDigest32,'data-native-lock-txid':metadata.unsignedLockTxid};
 const values={'LTC amount':fund.amount,'Funding fee':fund.fee,'Funding transaction':fund.transaction,Backend:fund.backend};
 const details=Object.keys(values).map(name=>({innerText:name,nextElementSibling:{tagName:'DD',checkVisibility:()=>true,
   get innerText(){return values[name];}}}));
 const dialog={querySelectorAll:q=>q==='h2'?[{innerText:fund.title,checkVisibility:()=>true}]:details,getAttribute:()=>fund.title};
 let clicks=0;
 const button={closest:()=>dialog,isConnected:true,disabled:false,checkVisibility:()=>true,dataset:{testid:fund.id},click:()=>clicks++};
 const window={};window.top=window;
 const globals={window,document:{visibilityState:'visible',hasFocus:()=>true,querySelectorAll:q=>
   q.startsWith('[role=')?[dialog]:[{getAttribute:key=>attributes[key]}]}};
 const saved=Object.fromEntries(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 try{
   for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{value,configurable:true});
   const expected={fields:readMinimumConsent(button),metadata,validUntil:Date.now()+60_000};
   values['Funding fee']='0.00002501 LTC';assert.equal(readMinimumConsent(button,expected),false);
   values['Funding fee']=fund.fee;attributes['data-native-lock-txid']='24'.repeat(32);
   assert.equal(readMinimumConsent(button,expected),false);assert.equal(clicks,0);
   attributes['data-native-lock-txid']=metadata.unsignedLockTxid;
   assert.equal(readMinimumConsent(button,expected),true);assert.equal(clicks,1);
 }finally{for(const [key,property] of Object.entries(saved))if(property)Object.defineProperty(globalThis,key,property);else delete globalThis[key];}
});
