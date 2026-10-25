import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admit, allowedAppRequest, admitCoreIdentity, appPublicFieldsMatch, appHandoffFailure, appApprovalFor, appApprovalMatches, confirmAppApproval, appLauncherCause, createAppControlHolds, retireAppHttp, retireAppServers, main } from './basicswap-native-swap-app.mjs';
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
 assert.equal(admitCoreIdentity(modules,r).auxiliary,null);modules.add(aux);assert.equal(admitCoreIdentity(modules,r).auxiliary,aux);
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
