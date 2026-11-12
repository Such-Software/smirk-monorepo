import test from 'node:test';
import assert from 'node:assert/strict';
import {checkOrdinaryStockFacts,checkForwardClaimStockComparison,readRenderedOrdinaryStockFacts,copyRenderedOrdinaryStockFacts,readRenderedOrdinaryFollowerClaim} from './ordinary-stock-facts-oracle.mjs';
import {ordinarySessionProfile} from './ordinary-forward-session-profile.mjs';
import {ORDINARY_CURRENT_SESSION_PROFILE,ORDINARY_RUNNER_SESSION_PROFILE} from './ordinary-current-session-profile.mjs';
import {execFileSync} from 'node:child_process';
const profile=ordinarySessionProfile(),client=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const h=n=>String(n).repeat(64),id=n=>String(n).repeat(56),sender='0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
function facts(role,profile=ordinarySessionProfile()){const reverse=role==='reverse-requester-leader'||role==='reverse-maker-follower',maker=role==='forward-requester-follower'||role==='reverse-requester-leader';return {schema:1,kind:'native-ordinary-stock-case',role,direction:reverse?'WowForLtc':'LtcForWow',phase:maker?'awaiting-accept':'awaiting-connect',offer:{schema:1,kind:'offer',digest32:h(1),eventId32:h(2),offerId28:id(3),sender33:sender,route32:h(4),validUntil:'4102444800',proposal:{protocol_version:'7',coin_from:reverse?'9':'3',coin_to:reverse?'3':'9',amount_from:reverse?'300':'200',amount_to:reverse?'200':'300',min_bid_amount:reverse?'300':'200',time_valid:'3600',lock_type:'2',lock_value:'172800',swap_type:'5',fee_from:'7',fee_to:'8',message_nets:'nostr'}},economicAmounts:{ltcAtoms:'200',wowAtoms:'300'},submittedBid:maker?{id28:id(5),eventId32:h(6),frameDigest32:h(7)}:null,acceptedBid:null,walletFingerprint:h(8),backendIdentity32:h(9),relayUrls:['ws://127.0.0.1:1234/relay'],source:{sourceCommit40:profile.source,nativeInputsDigest32:profile.inputs,productWasmDigest32:profile.pins.productWasm,productGlueDigest32:profile.pins.productJavaScript,walletWasmDigest32:profile.pins.walletWasm,algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'},clientSourceCommit40:client,financialAuthority:false,stockReceiptVerified:false};}
for(const role of ['forward-requester-follower','forward-maker-leader','reverse-requester-leader','reverse-maker-follower'])test(`parent validator accepts bounded genuine-shape ${role} and rejects mutations`,()=>{
 const value=facts(role),before=structuredClone(value),result=checkOrdinaryStockFacts(value,role,2000);assert.equal(result.parentComparisonPassed,true);assert.equal(result.mutationsRefused,true);assert.equal(result.syntheticProfile,true);assert.equal(result.financialAuthority,false);assert.deepEqual(value,before);
});
test('facts are bound to the same fixed association selected by the owning fixture',()=>{
 for(const role of ['forward-requester-follower','forward-maker-leader','reverse-requester-leader','reverse-maker-follower']){
  const current=facts(role,ORDINARY_CURRENT_SESSION_PROFILE),old=facts(role);
  assert.equal(checkOrdinaryStockFacts(current,role,2000,ORDINARY_CURRENT_SESSION_PROFILE).parentComparisonPassed,true);
  assert.throws(()=>checkOrdinaryStockFacts(current,role,2000,profile));
  assert.throws(()=>checkOrdinaryStockFacts(old,role,2000,ORDINARY_CURRENT_SESSION_PROFILE));
  assert.throws(()=>checkOrdinaryStockFacts(current,role,2000,structuredClone(ORDINARY_CURRENT_SESSION_PROFILE)));
 }
});
test('synthetic comparison never accepts a different role or expired offer',()=>{const value=facts('reverse-maker-follower');assert.throws(()=>checkOrdinaryStockFacts(value,'forward-requester-follower',2000));value.offer.validUntil='1999';assert.throws(()=>checkOrdinaryStockFacts(value,'reverse-maker-follower',2000));});
test('runner association compares only protocol 8 facts across all ordinary roles',()=>{
 for(const role of ['forward-requester-follower','forward-maker-leader','reverse-requester-leader','reverse-maker-follower']){const value=facts(role,ORDINARY_RUNNER_SESSION_PROFILE);value.offer.proposal.protocol_version='8';assert.equal(checkOrdinaryStockFacts(value,role,2000,ORDINARY_RUNNER_SESSION_PROFILE).parentComparisonPassed,true);value.offer.proposal.protocol_version='7';assert.throws(()=>checkOrdinaryStockFacts(value,role,2000,ORDINARY_RUNNER_SESSION_PROFILE));}
});

test('the rendered public-details component calls the real Session facts method with no arguments',async()=>{
 const ts=(await import('typescript')).default,{readFile}=await import('node:fs/promises');
 const name='native-ordinary-public-details.tsx',text=await readFile(new URL('../../extension/src/popup/'+name,import.meta.url),'utf8'),source=ts.createSourceFile(name,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let calls=0;
 const visit=node=>{if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text==='publicOrdinaryStockCase'){calls++;assert.equal(node.arguments.length,0);}ts.forEachChild(node,visit);};visit(source);assert.ok(calls>0,'The rendered control must read the actual Session');
});

test('rendered reader opens details, uses the explicit show gesture and parses only its bounded text',async()=>{
 const calls=[],value=facts('reverse-maker-follower');let text=JSON.stringify(value);
 const page={getByTestId(id){if(id==='native-ordinary-public-details')return {async waitFor(){calls.push('details-ready');},locator(name){assert.equal(name,'summary');return {async click(){calls.push('expand');}};}};
  if(id==='native-ordinary-public-show')return {async waitFor(){calls.push('show-ready');},async isEnabled(){return true;},async click(){calls.push('show');}};
  if(id==='native-ordinary-public-json')return {async waitFor(){calls.push('json-ready');},async inputValue(){calls.push('read');return text;}};throw Error('Unexpected control');}};
 assert.deepEqual(await readRenderedOrdinaryStockFacts(page),value);const expanded=calls.indexOf('expand'),shown=calls.indexOf('show'),read=calls.indexOf('read');
 assert.ok(expanded>=0&&shown>expanded&&read>shown,'The explicit expand and show gestures must precede the bounded read');
 text='x'.repeat(65537);await assert.rejects(readRenderedOrdinaryStockFacts(page));
});

test('rendered maker details use explicit show and copy gestures and exact clipboard bytes',async()=>{
 const calls=[],value=facts('forward-maker-leader'),text=JSON.stringify(value);
 const page={url:()=> 'http://127.0.0.1:3456/maker/',context:()=>({async grantPermissions(permissions,scope){assert.deepEqual(permissions,['clipboard-read','clipboard-write']);assert.equal(scope.origin,'http://127.0.0.1:3456');}}),evaluate:async()=>{calls.push('clipboard-read');return text;},getByText(label){assert.equal(label,'Public swap details copied.');return {async waitFor(){}};},getByTestId(id){
  if(id==='native-ordinary-public-details')return {async waitFor(){},locator(){return {async click(){calls.push('expand');}};}};
  if(id==='native-ordinary-public-show')return {async waitFor(){},async isEnabled(){return true;},async click(){calls.push('show');}};
  if(id==='native-ordinary-public-json')return {async waitFor(){},async inputValue(){calls.push('read');return text;}};
  if(id==='native-ordinary-public-copy')return {async waitFor(){},async isEnabled(){return true;},async click(){calls.push('copy');}};throw Error('Unexpected control');}};
 assert.deepEqual(await copyRenderedOrdinaryStockFacts(page),value);
 for(const [a,b] of [['expand','show'],['show','read'],['read','copy'],['copy','clipboard-read']])assert.ok(calls.indexOf(a)>=0&&calls.indexOf(a)<calls.indexOf(b));
});

test('rendered follower claim reader uses explicit show and copy gestures with matching clipboard bytes',async()=>{
 const calls=[],value={role:'forward-requester-follower'},text=JSON.stringify(value);
 const page={url:()=> 'http://127.0.0.1:3456/follower/',context:()=>({async grantPermissions(permissions,scope){assert.deepEqual(permissions,['clipboard-read','clipboard-write']);assert.equal(scope.origin,'http://127.0.0.1:3456');}}),evaluate:async()=>{calls.push('clipboard-read');return text;},getByText(label){assert.equal(label,'Litecoin receipt details copied.');return {async waitFor(){calls.push('copied-status');}};},getByTestId(id){
  if(id==='native-ordinary-public-details')return {async waitFor(){},locator(name){assert.equal(name,'summary');return {async click(){calls.push('expand');}};}};
  if(id==='native-ordinary-claim-show')return {async waitFor(){},async isEnabled(){return true;},async click(){calls.push('show');}};
  if(id==='native-ordinary-claim-json')return {async waitFor(){},async inputValue(){calls.push('read');return text;}};
  if(id==='native-ordinary-claim-copy')return {async waitFor(){},async click(){calls.push('copy');}};throw Error('Unexpected claim control');}};
 assert.deepEqual(await readRenderedOrdinaryFollowerClaim(page),value);
 for(const [a,b] of [['expand','show'],['show','read'],['read','copy'],['copy','clipboard-read']])assert.ok(calls.indexOf(a)>=0&&calls.indexOf(a)<calls.indexOf(b));
});


test('rendered native-shaped claim is compared to the same submitted bid and synthetic stock journal',()=>{
 const f=facts('forward-requester-follower'),claim={schema:1,kind:'native-ordinary-follower-claim-observation',role:f.role,direction:f.direction,offerId28:f.offer.offerId28,offerEventId32:f.offer.eventId32,walletFingerprint:f.walletFingerprint,backendIdentity32:f.backendIdentity32,relayUrls:structuredClone(f.relayUrls),source:structuredClone(f.source),clientSourceCommit40:f.clientSourceCommit40,financialAuthority:false,stockReceiptVerified:false,completedStockCustody:false,observation:{schema:1,kind:'forward-follower-claim-observation',session32:h(1),checkpointDigest32:h(2),offerDigest32:f.offer.digest32,bid:structuredClone(f.submittedBid),recovery:{wallet32:h(3),graph32:h(4),checkpointDigest32:h(5),msg4Receipt32:h(6),depositWireDigest32:h(7)},deposit:{operation32:h(8),txid32:h(9),feeAtoms:'1'},claim:{state:'verified',transaction32:h(1),receivedAtoms:'199',feeAtoms:'1',confirmations:6,minimumConfirmations:6,chainTrust:'selected-backend-node',chainworkVerified:false,financialAuthority:false,wireDigest32:h(2)},observedAt:1010,financialAuthority:false,stockReceiptVerified:false}};
 const result=checkForwardClaimStockComparison(f,claim,1000,1010);assert.equal(result.consistent,true);assert.equal(result.syntheticStock,true);assert.equal(result.completedStockCustody,false);claim.offerId28=id(9);assert.throws(()=>checkForwardClaimStockComparison(f,claim,1000,1010));
});
