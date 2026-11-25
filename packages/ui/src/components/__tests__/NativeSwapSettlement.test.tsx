import {beforeEach,afterEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {h,render} from 'preact';
import {NativeSwapSettlement,type NativeSwapSettlementProps,type NativeSwapSettlementMetadata,type NativeSwapSettlementRequest,type NativeSwapSettlementActionName} from '../NativeSwapSettlement';
import {installMiniDom,miniDocument,byTestId,click,isDisabled,type MiniElement,type MiniEvent} from './mini-dom';
const hash=(n:number)=>n.toString(16).padStart(64,'0');
const metadata=(extra:Partial<NativeSwapSettlementMetadata>={}):NativeSwapSettlementMetadata=>({schema:1,tag:'leader-settlement',session32:hash(1),graphDigest32:hash(2),preparationDigest32:hash(3),capsuleDigest32:hash(4),checkpointDigest32:hash(5),unsignedLockTxid:hash(6),checkpointRevision:'2',fundingReady:false,fundingObserved:false,watchAcknowledged:false,messageExpiresAt:{msg4:'2000000000',msg5:'2000000000'},fundingValidUntil:'1999999900',wowWatchAddress:'SyntheticJointWowAddress1',wowRestoreOrigin:'10',effects:[{kind:'msg4',digest32:hash(10),attempts:0,state:'prepared'},{kind:'msg5',digest32:hash(11),attempts:0,state:'prepared'},{kind:'refund',digest32:hash(12),attempts:0,state:'prepared'},{kind:'refund-spend',digest32:hash(13),attempts:0,state:'prepared'}],...extra});
const all:readonly NativeSwapSettlementActionName[]=['register-wow-watch','fund-lock','retry-funding-intent','observe-wow','publish-msg4','release-msg5','prepare-wow-sweep','publish-recovery:refund','publish-recovery:refund-spend','publish-recovery:wow-sweep'];
const base:NativeSwapSettlementProps={scopeKey:'wallet/backend/case',revision:1,metadata:{state:'ready',value:metadata()},backendLabel:'Selected backend',busy:false,foregroundSuspended:false};
const gate=()=>{let resolve!:()=>void,reject!:(error:unknown)=>void;return{promise:new Promise<void>((yes,no)=>{resolve=yes;reject=no;}),resolve:()=>resolve(),reject};};
const flush=()=>new Promise(resolve=>setTimeout(resolve,0));
let root:MiniElement,restore:()=>void;
const show=(extra:Partial<NativeSwapSettlementProps>={})=>render(h(NativeSwapSettlement,{...base,...extra}),root as unknown as Element);
const element=(id:string)=>{const value=byTestId(root,'native-settlement-'+id);assert.ok(value);return value;};
beforeEach(()=>{restore=installMiniDom();root=miniDocument.createElement('div');});
afterEach(()=>{render(null,root as unknown as Element);restore();});
test('mounting or updating valid metadata never registers, observes, funds, publishes or refreshes',async()=>{
 const requests:NativeSwapSettlementRequest[]=[];let refreshes=0;
 show({enabledActions:all,onAction:request=>{requests.push(request);},onRefresh:()=>{refreshes++;}});await flush();assert.equal(requests.length,0);assert.equal(refreshes,0);
 show({revision:2,metadata:{state:'ready',value:metadata({watchAcknowledged:true,fundingObserved:true})},enabledActions:all,onAction:request=>{requests.push(request);}});await flush();assert.equal(requests.length,0);assert.match(root.textContent,/does not prove funding or completion/);assert.match(root.textContent,/not independent confirmation/);
});
test('default gates, Pending and unavailable remain unknown and never enable effects',async()=>{
 const requests:NativeSwapSettlementRequest[]=[];
 for(const result of [base.metadata,{state:'pending'},{state:'unavailable',reason:'source-unknown'}] as const){
  show({metadata:result,onAction:request=>{requests.push(request);},...(result.state==='ready'?{}:{enabledActions:all})});const fund=element('fund');assert.ok(isDisabled(fund));fund.removeAttribute('disabled');click(fund);fund.setAttribute('disabled','');await flush();assert.deepEqual(requests,[]);assert.ok(!root.textContent.includes('Swap completed'));
 }
 assert.match(root.textContent,/status is unknown/);
});
test('historical/source refusals win over a stale funding-enabled name, watch and observation booleans',async()=>{
 const requests:NativeSwapSettlementRequest[]=[];
 for(const reason of ['historical-only','source-unknown','not-admitted'] as const){
  show({metadata:{state:'ready',value:metadata({watchAcknowledged:true,fundingObserved:true})},enabledActions:['fund-lock'],refusalReasons:{'fund-lock':reason},onAction:request=>{requests.push(request);}});
  const fund=element('fund');assert.ok(isDisabled(fund));fund.removeAttribute('disabled');click(fund);fund.setAttribute('disabled','');await flush();assert.deepEqual(requests,[]);
 }
});
test('new funding and saved exact funding-intent retry are separate explicit requests',async()=>{
 const requests:NativeSwapSettlementRequest[]=[];show({enabledActions:['retry-funding-intent'],onAction:request=>{requests.push(request);}});
 assert.ok(isDisabled(element('fund')));click(element('retry-funding'));await flush();assert.deepEqual(requests,[{action:'retry-funding-intent'}]);
 show({revision:2,enabledActions:['fund-lock'],onAction:request=>{requests.push(request);}});click(element('fund'));await flush();assert.deepEqual(requests,[{action:'retry-funding-intent'},{action:'fund-lock'}]);
});
test('submitted/unknown stay distinct, and retries forward exact kind plus retry choice without a chain',async()=>{
 const requests:NativeSwapSettlementRequest[]=[];show({metadata:{state:'ready',value:metadata({effects:[{kind:'msg4',digest32:hash(10),state:'unknown',attempts:2},{kind:'msg5',digest32:hash(11),state:'submitted',attempts:1},{kind:'refund',digest32:hash(12),state:'prepared',attempts:0}]})},enabledActions:['publish-msg4','release-msg5','publish-recovery:refund'],onAction:request=>{requests.push(request);}});
 assert.match(root.textContent,/Outcome unknown/);assert.match(root.textContent,/Submitted, not confirmed/);assert.match(element('msg4').textContent,/Retry exact/);
 click(element('msg4'));await flush();assert.deepEqual(requests,[{action:'publish-msg4',retry:true}]);click(element('msg5'));await flush();click(element('refund'));await flush();
 assert.deepEqual(requests,[{action:'publish-msg4',retry:true},{action:'release-msg5',retry:true},{action:'publish-recovery',kind:'refund',retry:false}]);
 const blocked=element('refund-spend');blocked.removeAttribute('disabled');click(blocked);await flush();assert.ok(!requests.some(request=>request.action==='publish-recovery'&&request.kind==='refund-spend'));
});
test('WOW transaction text is a bounded candidate and verification needs an explicit valid request',async()=>{
 const requests:NativeSwapSettlementRequest[]=[];for(const candidate of ['bad','A'.repeat(64),'0'.repeat(63),'1'.repeat(65)]){
  show({wowTransaction32:candidate,enabledActions:['observe-wow'],onAction:request=>{requests.push(request);}});const observe=element('observe-wow');assert.ok(isDisabled(observe));observe.removeAttribute('disabled');click(observe);observe.setAttribute('disabled','');await flush();assert.deepEqual(requests,[]);
 }
 show({revision:2,wowTransaction32:hash(30),enabledActions:['observe-wow'],onAction:request=>{requests.push(request);}});assert.deepEqual(requests,[]);click(element('observe-wow'));await flush();assert.deepEqual(requests,[{action:'observe-wow',transaction32:hash(30)}]);assert.match(root.textContent,/only a candidate/);
});
test('editing the controlled candidate never observes it or invents a callback result',()=>{
 const changed:string[]=[];const requests:NativeSwapSettlementRequest[]=[];show({onWowTransactionChange:value=>{changed.push(value);},onAction:request=>{requests.push(request);}});
 const input=element('wow-transaction');(input as unknown as {value:string}).value=hash(32);const event:MiniEvent={type:'input',target:input,currentTarget:input,defaultPrevented:false,preventDefault(){},stopPropagation(){}};
 for(const listener of input.listeners.get('input')??[])listener.call(input,event);assert.deepEqual(changed,[hash(32)]);assert.deepEqual(requests,[]);
});
test('busy or suspended props refuse all effects/refresh, while resume is explicit and Close remains independent',async()=>{
 const requests:NativeSwapSettlementRequest[]=[];let resumes=0,closes=0,refreshes=0;
 const callbacks={onAction:(request:NativeSwapSettlementRequest)=>{requests.push(request);},onResumeForeground:()=>{resumes++;},onCloseView:()=>{closes++;},onRefresh:()=>{refreshes++;}};
 for(const state of [{busy:true,foregroundSuspended:false},{busy:false,foregroundSuspended:true}]){
  show({...state,enabledActions:all,wowTransaction32:hash(40),...callbacks});for(const id of ['watch','fund','msg4','msg5','prepare-sweep','refund','observe-wow','refresh']){const button=element(id);button.removeAttribute('disabled');click(button);}await flush();assert.deepEqual(requests,[]);assert.equal(refreshes,0);click(element('close-view'));await flush();
 }
 assert.equal(closes,2);assert.equal(resumes,0);click(element('resume'));await flush();assert.equal(resumes,1);assert.deepEqual(requests,[]);
});
test('queued scope/revision changes or a newly closed gate prevent old dispatch',async()=>{
 let calls=0;show({enabledActions:['fund-lock'],onAction:()=>{calls++;}});click(element('fund'));show({revision:2});await flush();assert.equal(calls,0);
 show({scopeKey:'same-case',enabledActions:['fund-lock'],onAction:()=>{calls++;}});click(element('fund'));show({scopeKey:'same-case',enabledActions:['fund-lock'],refusalReasons:{'fund-lock':'source-unknown'},onAction:()=>{calls++;}});await flush();assert.equal(calls,0);
});
test('pending actions block duplicate requests, and old failures cannot clear new scope work or print payloads',async()=>{
 const old=gate(),next=gate();let calls=0;show({enabledActions:['publish-msg4'],onAction:()=>old.promise});const first=element('msg4');click(first);click(first);await flush();
 show({scopeKey:'new-case',enabledActions:['publish-msg4'],onAction:()=>{calls++;return next.promise;}});click(element('msg4'));await flush();assert.equal(calls,1);old.reject(new Error('PRIVATE_PAYLOAD_CANARY'));await flush();assert.ok(!root.textContent.includes('PRIVATE_PAYLOAD_CANARY'));assert.ok(!root.textContent.includes('outcome is unknown; review'));
 const again=element('msg4');again.removeAttribute('disabled');click(again);await flush();assert.equal(calls,1);next.resolve();await flush();
});
test('full u64 metadata is displayed without precision loss, while malformed snapshots cannot enable actions',async()=>{
 const maximum='18446744073709551615';show({metadata:{state:'ready',value:metadata({checkpointRevision:maximum,fundingValidUntil:maximum})}});assert.ok(root.textContent.includes(maximum));
 let calls=0;for(const invalid of [{checkpointRevision:'01'},{fundingValidUntil:'18446744073709551616'},{fundingReady:true},{effects:[{kind:'msg4',digest32:hash(1),attempts:0,state:'prepared'},{kind:'msg4',digest32:hash(2),attempts:0,state:'prepared'}]}]){
  show({metadata:{state:'ready',value:metadata(invalid as Partial<NativeSwapSettlementMetadata>)},enabledActions:all,onAction:()=>{calls++;}});assert.match(root.textContent,/metadata is invalid/);const fund=element('fund');fund.removeAttribute('disabled');click(fund);fund.setAttribute('disabled','');await flush();assert.equal(calls,0);
 }
});
test('refresh is explicit metadata-only, and unmount/Close view never invoke another effect',async()=>{
 let refreshes=0,closes=0;const requests:NativeSwapSettlementRequest[]=[];show({enabledActions:all,onAction:request=>{requests.push(request);},onRefresh:()=>{refreshes++;},onCloseView:()=>{closes++;}});assert.equal(refreshes,0);click(element('refresh'));await flush();assert.equal(refreshes,1);assert.deepEqual(requests,[]);const close=element('close-view');render(null,root as unknown as Element);click(close);await flush();assert.equal(closes,0);assert.deepEqual(requests,[]);
});

test('long addresses and effect digests wrap without replacing their full technical values',()=>{
 const value=metadata({wowWatchAddress:'W'.repeat(200)});show({metadata:{state:'ready',value}});
 const surface=byTestId(root,'native-swap-settlement')!;assert.equal(surface.style.overflowWrap,'anywhere');assert.equal(Number.parseFloat(surface.style.minWidth!),0);assert.equal(surface.style.maxWidth,'100%');
 assert.ok(root.textContent.includes(value.wowWatchAddress));assert.ok(root.textContent.includes(value.effects[0]!.digest32));assert.match(root.textContent,/Effect details/);
});


test('backup download and reopen callbacks run in the click stack, including expected paused state',async()=>{
 let inClick=false,saves=0,reopens=0;
 show({backupFile:{phase:'ready-to-save',platform:'browser'},foregroundSuspended:true,onSaveBackupFile:()=>{assert(inClick);saves++;}});
 const save=element('backup-save');assert(!isDisabled(save));inClick=true;click(save);inClick=false;assert.equal(saves,1);await flush();
 show({revision:2,backupFile:{phase:'needs-reopen',platform:'browser'},foregroundSuspended:true,onReopenBackupFile:()=>{assert(inClick);reopens++;}});
 inClick=true;click(element('backup-reopen'));inClick=false;assert.equal(reopens,1);await flush();
});
test('backup preparation requires original not-prepared view, source preparation and actual watch snapshot',async()=>{
 let prepares=0;
 for(const extra of [
  {backupFile:{phase:'not-prepared',platform:null},backupPreparationAvailable:false,metadata:{state:'ready',value:metadata({watchAcknowledged:true})}},
  {backupFile:{phase:'not-prepared',platform:null},backupPreparationAvailable:true},
 ] as const){show({...extra,onPrepareBackupFile:()=>{prepares++;}});const button=element('backup-prepare');assert(isDisabled(button));button.removeAttribute('disabled');click(button);button.setAttribute('disabled','');await flush();}
 assert.equal(prepares,0);show({backupFile:{phase:'unavailable',platform:null},backupPreparationAvailable:true,onPrepareBackupFile:()=>{prepares++;}});
 assert.equal(byTestId(root,'native-settlement-backup-prepare'),null);await flush();assert.equal(prepares,0);
 show({revision:2,metadata:{state:'ready',value:metadata({watchAcknowledged:true})},backupFile:{phase:'not-prepared',platform:null},backupPreparationAvailable:true,onPrepareBackupFile:()=>{prepares++;}});
 click(element('backup-prepare'));await flush();assert.equal(prepares,1);
});
test('saved readback requires explicit verification even without blur and never changes funding gates',async()=>{
 let verifies=0;show({backupFile:{phase:'pending-verification',platform:'desktop'},onVerifyBackupFile:()=>{verifies++;}});await flush();assert.equal(verifies,0);
 click(element('backup-verify'));await flush();assert.equal(verifies,1);assert(isDisabled(element('fund')));
 show({revision:2,backupFile:{phase:'verified',platform:'desktop'}});assert(isDisabled(element('fund')));
});
test('verified backup copy distinguishes an admitted funding action from the default closed view',()=>{
 show({backupFile:{phase:'verified',platform:'browser'}});assert(isDisabled(element('fund')));assert.match(root.textContent,/Funding remains unavailable/);
 show({backupFile:{phase:'verified',platform:'browser'},enabledActions:['fund-lock'],onAction:()=>{}});
 assert(!isDisabled(element('fund')));assert(!root.textContent.includes('Funding remains unavailable'));assert.match(root.textContent,/Saved recovery file verified/);
});
test('backup gesture ignores detached scope/revision and busy clicks, while owning a pending callback',async()=>{
 const pending=gate();let saves=0;
 show({backupFile:{phase:'ready-to-save',platform:'browser'},onSaveBackupFile:()=>{saves++;return pending.promise;}});const old=element('backup-save');click(old);click(old);assert.equal(saves,1);
 render(null,root as unknown as Element);show({scopeKey:'replacement',backupFile:{phase:'ready-to-save',platform:'browser'},onSaveBackupFile:()=>{saves++;}});click(old);assert.equal(saves,1);
 show({scopeKey:'replacement',revision:2,busy:true,backupFile:{phase:'ready-to-save',platform:'browser'},onSaveBackupFile:()=>{saves++;}});const busy=element('backup-save');busy.removeAttribute('disabled');click(busy);assert.equal(saves,1);
 pending.reject(new Error('PRIVATE_ARCHIVE_CANARY'));await flush();assert(!root.textContent.includes('PRIVATE_ARCHIVE_CANARY'));
});

test('discovery requires explicit enabled action and candidate selection never verifies or dispatches',async()=>{
 const requests:NativeSwapSettlementRequest[]=[],selected:string[]=[];const id=hash(60);
 show({wowDepositCandidates:[id],onAction:request=>{requests.push(request);},onWowTransactionChange:value=>selected.push(value)});
 click(element('discover-wow'));await flush();assert.deepEqual(requests,[]);
 show({revision:2,wowDepositCandidates:[id],enabledActions:['discover-wow'],onAction:request=>{requests.push(request);},onWowTransactionChange:value=>selected.push(value)});
 click(element('wow-candidate-'+id));assert.deepEqual(selected,[id]);assert.deepEqual(requests,[]);assert.match(root.textContent,/unverified WOW candidate/);
 click(element('discover-wow'));await flush();assert.deepEqual(requests,[{action:'discover-wow'}]);
});

test('readonly recovery attributes come only from the currently validated metadata',()=>{
 show();
 const owner=byTestId(root,'native-swap-settlement');assert.ok(owner);assert.equal(owner.getAttribute('data-native-session'),metadata().session32);
 assert.equal(owner.getAttribute('data-native-graph'),metadata().graphDigest32);assert.equal(owner.getAttribute('data-native-checkpoint'),metadata().checkpointDigest32);assert.equal(owner.getAttribute('data-native-lock-txid'),metadata().unsignedLockTxid);
 show({revision:2,metadata:{state:'pending'}});const unknown=byTestId(root,'native-swap-settlement');assert.ok(unknown);assert.equal(unknown.getAttribute('data-native-session'),null);
});

test('a candidate button from an earlier public revision cannot fill or observe a later view',async()=>{
 const selected:string[]=[],requests:NativeSwapSettlementRequest[]=[],id=hash(61);
 const callbacks={onWowTransactionChange:(value:string)=>selected.push(value),onAction:(request:NativeSwapSettlementRequest)=>{requests.push(request);}};
 show({wowDepositCandidates:[id],enabledActions:['discover-wow','observe-wow'],...callbacks});const stale=element('wow-candidate-'+id);
 show({revision:2,wowDepositCandidates:[],enabledActions:['observe-wow'],...callbacks});click(stale);await flush();assert.deepEqual(selected,[]);assert.deepEqual(requests,[]);
});

test('selected BTC/XMR labels preserve explicit unverified selection and do not imply LTC/WOW',async()=>{
 const requests:NativeSwapSettlementRequest[]=[],selected:string[]=[],id=hash(62);
 show({utxoSymbol:'BTC',privacySymbol:'XMR',enabledActions:['discover-wow'],wowDepositCandidates:[id],onAction:request=>{requests.push(request);},onWowTransactionChange:value=>selected.push(value)});
 assert.match(root.textContent,/Unsigned BTC lock transaction/);assert.match(root.textContent,/Swap XMR watch address/);assert.match(root.textContent,/Candidate XMR transaction ID/);
 assert.match(element('discover-wow').textContent,/XMR/);assert.match(element('observe-wow').textContent,/XMR/);assert.ok(!element('wow-candidate-'+id).textContent.includes(id));
 click(element('wow-candidate-'+id));assert.deepEqual(selected,[id]);await flush();assert.deepEqual(requests,[]);
 click(element('discover-wow'));await flush();assert.deepEqual(requests,[{action:'discover-wow'}]);
});

test('cold verification controls require a preserved file and never start funding',async()=>{
 let requests=0;
 const controls={onDownloadColdRequest:()=>{requests++;},onSelectColdResponse:()=>{},onAction:()=>assert.fail('funding action')};
 show({...controls,backupFile:{phase:'needs-reopen',platform:'browser'}});
 assert.ok(!byTestId(root,'native-settlement-cold-request'));
 show({...controls,backupFile:{phase:'preserved',platform:'browser'}});click(element('cold-request'));await flush();
 assert.equal(requests,1);assert(isDisabled(element('fund')));
});
