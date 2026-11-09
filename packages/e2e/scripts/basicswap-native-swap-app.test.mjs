import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installPublicAmountObserver, PUBLIC_AMOUNT_EXPECTATIONS } from '../fixtures/native-public-amount-observer.mjs';
import { expectedPublicAmountReview, admit, allowedAppRequest, admitCoreIdentity, appPublicFieldsMatch, appHandoffFailure, appApprovalFor, appApprovalMatches, confirmAppApproval, appUnlockRefusalSettled, appLauncherCause, createAppControlHolds, retireAppHttp, retireAppServers, main } from './basicswap-native-swap-app.mjs';
const input = () => ['--admission','/private/tmp/admission.json','--admission-sha','a'.repeat(64),'--wallet-pkg','/private/tmp/wallet-pkg','--out','/private/tmp/new-app-output','--browser','chromium'];
test('actual-App driver requires explicit admitted inputs and no unqualified browser or override',()=>{
 assert.equal(admit(input(),{}).browser,'chromium');
 for(const args of [[],input().slice(0,8),[...input(),'--skip'],[...input().slice(0,9),'firefox'],[...input().slice(0,9),'webkit']])assert.throws(()=>admit(args,{}));
 for(const [index,value] of [[1,'relative'],[3,'not-a-digest'],[7,'/private/tmp/wallet-pkg/nested']]){const changed=input();changed[index]=value;assert.throws(()=>admit(changed,{}));}
 for(const key of ['PWDEBUG','DEBUG','NODE_OPTIONS','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','SMIRK_NATIVE_SWAP_ADMISSION'])assert.throws(()=>admit(input(),{[key]:randomUUID()}));
});
test('actual-App pages admit only fixed public navigation and same-origin observed files or APIs',()=>{
 const origin='http://127.0.0.1:19100',files=new Set(['/app-fixture.js','/wasm/smirk_wasm_bg.wasm']);
 for(const path of ['/','/popup.html?ctx=tab&nativeIntent='+randomUUID(),'/app-fixture.js','/fixture/public-session','/api/v1/capabilities'])assert.equal(allowedAppRequest(origin+path,origin,files),true);
 for(const value of ['https://external.invalid/app-fixture.js','http://localhost:19100/','http://127.0.0.1:19101/','http://name@127.0.0.1:19100/','http://127.0.0.1:19100/?approvalId='+randomUUID(),origin+'/?ctx=other',origin+'/?nativeIntent=foreign',origin+'/unknown.js',origin+'/app-fixture.js?override=1'])assert.equal(allowedAppRequest(value,origin,files),false);
});
test('existing App output refuses before Vite, artifact compilation or profile startup',async()=>{
 const out=await mkdtemp(join(tmpdir(),'smirk-app-output-')),marker=join(out,'marker');
 try{await writeFile(marker,'Public marker',{flag:'wx'});const args=input();args[7]=out;await assert.rejects(main(args,{}),error=>error.code==='EEXIST');assert.equal(await readFile(marker,'utf8'),'Public marker');}
 finally{await rm(out,{recursive:true,force:true});}
});

test('compiled wallet authority must be complete and a checkpoint WeakSet cannot be duplicated',()=>{
 const r='/owned/source',dist=r+'/packages/core/dist/',aux=r+'/packages/core/src/payments/send-broadcast-checkpoint.ts';
 const modules=new Set(['keystore.js','api/client.js','chain/registry.js','swaps/basicswap/protocol-bridge-host.js'].map(name=>dist+name));
 assert.equal(admitCoreIdentity(modules,r).auxiliary,null);
 const compiled=new Set(modules);compiled.add(dist+'payments/send-broadcast-checkpoint.js');assert.equal(admitCoreIdentity(compiled,r).auxiliary,null);
 modules.add(aux);assert.equal(admitCoreIdentity(modules,r).auxiliary,aux);
 for(const extra of [dist+'payments/send-broadcast-checkpoint.js',r+'/packages/core/src/keystore.ts','/foreign/packages/core/dist/keystore.js']){const changed=new Set(modules);changed.add(extra);assert.throws(()=>admitCoreIdentity(changed,r));}
 const incomplete=new Set(modules);incomplete.delete(dist+'chain/registry.js');assert.throws(()=>admitCoreIdentity(incomplete,r));
});

test('App relay refusal cannot prevent independent HTTP retirement or lose the actual cause',async()=>{
 const relayCause=new Error('Synthetic relay termination refusal');let httpRetired=false;
 const results=await retireAppServers(()=>{throw relayCause;},async()=>{httpRetired=true;});
 assert.equal(httpRetired,true);assert.equal(results[0].status,'rejected');assert.equal(results[0].reason,relayCause);assert.equal(results[1].status,'fulfilled');
 const httpCause=new Error('Synthetic HTTP termination refusal');let relayRetired=false;
 const reversed=await retireAppServers(async()=>{relayRetired=true;},()=>{throw httpCause;});
 assert.equal(relayRetired,true);assert.equal(reversed[0].status,'fulfilled');assert.equal(reversed[1].reason,httpCause);
});

test('pre-mount launcher cause retains the caught refusal while omitting endpoints and owned paths',()=>{
 const value=appLauncherCause(new Error('Connection refused ws://127.0.0.1:19100/devtools/browser/public-id\nCall log: omitted',{cause:new Error('ENOENT /private/tmp/owned-profile/DevToolsActivePort')}));
 assert.match(value.message,/Connection refused/);assert.ok(!value.message.includes('127.0.0.1'));assert.ok(!value.message.includes('Call log'));assert.ok(!value.underlying.includes('/private/'));assert.match(value.underlying,/ENOENT/);
});

test('positive-only diagnostic selection is exact and defaults still execute both cases',()=>{
 assert.equal(admit(input(),{}).runtimeCases,'both');assert.equal(admit([...input(),'--case','positive'],{}).runtimeCases,'positive-only');
 for(const extra of [['--case'],['--case','closed'],['--case','both'],['--case','arbitrary'],['--case','positive','--case','positive'],['--skip','closed']])assert.throws(()=>admit([...input(),...extra],{}));
});

test('controlled close release includes late arrivals and rearm waits for actual response terminals',async()=>{
 const holds=createAppControlHolds();holds.arm('close');const queued=holds.enter('close');let passed=false;void queued.wait.then(()=>{passed=true;});await Promise.resolve();assert.equal(passed,false);
 holds.release('close');await queued.wait;const late=holds.enter('close');await late.wait;assert.throws(()=>holds.arm('close'));
 let drained=false;const terminal=holds.drain('close').then(()=>{drained=true;});queued.finish();await Promise.resolve();assert.equal(drained,false);late.finish();await terminal;assert.equal(drained,true);
 holds.arm('close');const next=holds.enter('close');let nextPassed=false;void next.wait.then(()=>{nextPassed=true;});await Promise.resolve();assert.equal(nextPassed,false);holds.release('close');await next.wait;next.finish();await holds.drain('close');
 for(const method of ['arm','enter','release','drain'])assert.throws(()=>holds[method]('foreign'));
});

test('control drain rejection cannot skip starting HTTP server close or replace the actual cause',async()=>{
 let closed=false;const cause=new Error('Synthetic rejected control drain');
 await assert.rejects(retireAppHttp(async()=>{closed=true;},async()=>{throw cause;}),error=>error instanceof AggregateError&&error.errors.includes(cause));assert.equal(closed,true);
});

test('App confirmation admission binds exact action to actual prompt and rejects cross-action or unexpected dialogs',()=>{
 const actions=['initialize','prepare-offer','publish-offer'];
 for(const action of actions){const policy=appApprovalFor(action),observed={control:policy.control,dialog:policy.dialog,heading:policy.heading};assert.equal(appApprovalMatches(action,observed),true);
  const password={control:'operation-password-confirm',dialog:'Confirm with password',description:policy.password};assert.equal(appApprovalMatches(action,password),true);
  for(const other of actions.filter(value=>value!==action)){assert.equal(appApprovalMatches(other,observed),false);assert.equal(appApprovalMatches(other,password),false);}
  assert.equal(appApprovalMatches(action,{...observed,control:'unexpected-confirm'}),false);assert.equal(appApprovalMatches(action,{...password,description:'Another action'}),false);
 }
 assert.throws(()=>appApprovalFor('arbitrary'));
});

test('busy actual password verification does not cause a second fill or click',async()=>{
 const policy=appApprovalFor('publish-offer');let fills=0,clicks=0;const button={evaluate:async()=>({control:'operation-password-confirm',dialog:'Confirm with password',description:policy.password}),click:async()=>{clicks++;}};
 const page={locator:()=>({count:async()=>1,first:()=>button}),getByTestId:()=>({isEnabled:async()=>false,fill:async()=>{fills++;}})};
 assert.equal(await confirmAppApproval(page,'RAM-only synthetic test password','publish-offer'),false);assert.equal(fills,0);assert.equal(clicks,0);
});

test('handoff diagnostics emit fixed operation and reason without exception contents',()=>{
 const value=appHandoffFailure(new Error('locator.click: Target page, context or browser has been closed\nPrivate call log is omitted'));
 assert.equal(value.operation,'locator.click');assert.equal(value.reason,'target-closed');assert.ok(!JSON.stringify(value).includes('Private'));
 assert.equal(appHandoffFailure(new Error('unexpected contents')).operation,'unknown');assert.equal(appHandoffFailure(new Error('page.evaluate: app_fixture_control_refused')).reason,'fixed-control-refused');
});

test('public adoption requires every expected current field, not only route presence or one amount',()=>{
 const expected={sendLtc:'0.002',receiveWow:'0.02',feeLtc:'1',feeWow:'0.0004',offerSeconds:'600',relays:'ws://127.0.0.1:19100/relay'};
 assert.equal(appPublicFieldsMatch({...expected},expected),true);assert.equal(appPublicFieldsMatch({},expected),false);
 for(const field of Object.keys(expected))assert.equal(appPublicFieldsMatch({...expected,[field]:''},expected),false);
});

function amountHarness(){
 const backing=new WeakMap(),reads=new WeakMap();let inputListener,time=0,epoch=1;const nodes=new Map();
 class Input{constructor(id,type='text'){this.id=id;this.type=type;backing.set(this,'');}getAttribute(){return this.id;}get value(){reads.set(this,(reads.get(this)??0)+1);return backing.get(this);}set value(value){backing.set(this,value);return undefined;}}
 const document={querySelector:selector=>nodes.get(selector.match(/"([^"]+)"/)[1])??null,addEventListener:(_name,listener)=>{inputListener=listener;},removeEventListener:()=>{inputListener=undefined;}};
 const original=Object.getOwnPropertyDescriptor(Input.prototype,'value');const observer=installPublicAmountObserver({Input,document,readEpoch:()=>epoch,now:()=>++time});
 const add=(id,type)=>{const node=new Input(id,type);nodes.set(id,node);return node;};
 return{Input,observer,original,add,reads,input:node=>inputListener?.({target:node}),epoch:value=>{epoch=value;}};
}
test('passive amount tracing delegates originals and never reads or retains password/foreign input values',()=>{
 const h=amountHarness(),send=h.add('native-draft-sendLtc'),receive=h.add('native-draft-receiveWow'),password=h.add('lockscreen-password-input','password'),forgedPassword=h.add('native-draft-sendLtc','password');
 const opaque=randomUUID();password.value=opaque;h.input(password);forgedPassword.value=opaque;h.input(forgedPassword);assert.equal(h.reads.get(password)??0,0);assert.equal(h.reads.get(forgedPassword)??0,0);
 send.value=PUBLIC_AMOUNT_EXPECTATIONS.sendLtc;h.input(send);receive.value=PUBLIC_AMOUNT_EXPECTATIONS.receiveWow;h.input(receive);const trace=h.observer.snapshot();assert.ok(trace.events.some(row=>row.field==='sendLtc'&&row.classification==='expected'));assert.ok(!JSON.stringify(trace).includes(opaque));
 h.observer.restore();assert.equal(Object.getOwnPropertyDescriptor(h.Input.prototype,'value').set,h.original.set);
});
test('amount order records actual clear/fill classes and emitted slot without state writes or raw values',()=>{
 const h=amountHarness(),send=h.add('native-draft-sendLtc'),receive=h.add('native-draft-receiveWow');send.value=PUBLIC_AMOUNT_EXPECTATIONS.sendLtc;receive.value=PUBLIC_AMOUNT_EXPECTATIONS.receiveWow;h.input(send);send.value='';h.epoch(3);h.observer.markDOM('before-open');
 const slot={intent:{draft:{sendLtc:'',receiveWow:PUBLIC_AMOUNT_EXPECTATIONS.receiveWow}}};h.observer.markSlot(slot);const trace=h.observer.snapshot();assert.ok(trace.events.some(row=>row.kind==='setter'&&row.field==='sendLtc'&&row.classification==='empty'));assert.equal(trace.events.at(-1).fields.sendLtc,'empty');assert.equal(trace.events.at(-1).epoch,3);assert.equal(send.value,'');assert.ok(trace.events.every((row,index)=>!index||row.sequence>trace.events[index-1].sequence));h.observer.restore();
});
test('amount trace overflow is bounded and passive, while unknown marker cannot become an expected review',()=>{
 const h=amountHarness(),send=h.add('native-draft-sendLtc');for(let i=0;i<160;i++)send.value=PUBLIC_AMOUNT_EXPECTATIONS.sendLtc;const trace=h.observer.snapshot();assert.equal(trace.overflow,true);assert.ok(trace.events.length<=128);assert.equal(send.value,PUBLIC_AMOUNT_EXPECTATIONS.sendLtc);assert.equal(expectedPublicAmountReview(trace),false);h.observer.restore();
 const good={schema:1,unavailable:false,overflow:false,events:[{kind:'before-open',fields:{sendLtc:'expected',receiveWow:'expected'}}]};assert.equal(expectedPublicAmountReview(good),true);for(const changed of [{...good,unavailable:true},{...good,overflow:true},{...good,events:[{kind:'input',fields:good.events[0].fields}]},{...good,events:[{kind:'before-open',fields:{sendLtc:'expected'}}]}])assert.equal(expectedPublicAmountReview(changed),false);
});

test('amount observer diagnostic faults are passive and slot getters are never invoked',()=>{
 const h=amountHarness(),send=h.add('native-draft-sendLtc');let invoked=0;const slot={};Object.defineProperty(slot,'intent',{get(){invoked++;throw Error('Must not read a getter');}});h.observer.markSlot(slot);send.value=PUBLIC_AMOUNT_EXPECTATIONS.sendLtc;assert.equal(send.value,PUBLIC_AMOUNT_EXPECTATIONS.sendLtc);assert.equal(invoked,0);assert.equal(h.observer.snapshot().unavailable,true);h.observer.restore();
});
test('public setter observer preserves the original setter error and never clobbers a later hook',()=>{
 const primary=new Error('Synthetic native setter refusal');class Input{getAttribute(){return'native-draft-sendLtc';}get value(){return'';}set value(_value){throw primary;}}
 const doc={querySelector:()=>null,addEventListener(){},removeEventListener(){}};const observer=installPublicAmountObserver({Input,document:doc,readEpoch:()=>1,now:()=>0}),node=new Input();assert.throws(()=>{node.value='public';},error=>error===primary);
 const replacement=()=>{};Object.defineProperty(Input.prototype,'value',{get:()=>'',set:replacement,configurable:true});observer.restore();assert.equal(Object.getOwnPropertyDescriptor(Input.prototype,'value').set,replacement);
});


test('failed unlock retirement has an editable cleared password and disabled submit without another action', async () => {
 const state = { visible: true, editable: true, value: '', disabled: true }; let evaluations = 0;
 const page = { getByTestId(id) {
  if (id === 'lockscreen-error') return { isVisible: async () => state.visible };
  if (id === 'lockscreen-password-input') return { isEditable: async () => state.editable,
   evaluate: async read => { const result = read({ value: state.value }); evaluations++; assert.equal(typeof result, 'boolean'); return result; } };
  if (id === 'lockscreen-unlock-btn') return { isDisabled: async () => state.disabled };
  throw Error('Unexpected unlock observation');
 } };
 assert.equal(await appUnlockRefusalSettled(page), true); assert.ok(evaluations > 0);
 for (const [key, value] of [['visible', false], ['editable', false], ['value', randomUUID()], ['disabled', false]]) {
  const original = state[key]; state[key] = value; assert.equal(await appUnlockRefusalSettled(page), false); state[key] = original;
 }
 assert.equal(await appUnlockRefusalSettled(page), true);
});
