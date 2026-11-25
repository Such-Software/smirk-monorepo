import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {randomBytes,createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {tsImport} from 'tsx/esm/api';
const compiledAuthorityUrl=new URL('../../packages/core/dist/internal/wallet-authority.js',import.meta.url).href;
const {NativeSettlementBackupRefusal}=await tsImport(compiledAuthorityUrl,import.meta.url);
const hash=value=>createHash('sha256').update(value).digest('hex');
const algorithm='BasicSwap/LTC-WOW/leader-settlement/v1';
let identity=0;
async function environment(t,{phase='import',version=1,created=false,withChallenge=false,occupied=false,failRestore=false,wrongResult=false,holdRestore=false,cleanupFailure=false}={}){
 const calls=[],listeners=new Map(),archive=randomBytes(96),password=randomBytes(32).toString('hex');
 const source={sourceCommit40:'a'.repeat(40),nativeInputsDigest32:hash('inputs'),productWasmDigest32:hash('product'),productGlueDigest32:hash('glue'),walletWasmDigest32:hash('wallet'),algorithmId:algorithm};
 const expected={caseId:hash('case'),descriptorDigest32:hash('descriptor'),source,metadataDigest32:hash('metadata'),backendUrl:'https://source.invalid/api/v1',apiStyle:'namespaced'};
 const target={},admission={},wallet={mnemonic:randomBytes(16).toString('hex'),fingerprint:hash('wallet-id')},restart={},ref={};let registeredSignal,release,restoreEntered;
 const entered=new Promise(resolve=>{restoreEntered=resolve;});
 const control=new Promise(resolve=>{release=resolve;});
 const env={calls,source,created,backupRefusal:NativeSettlementBackupRefusal,api:{url:'',style:'flat',epoch:0,getBackendGeneration(){return this.epoch;},getBaseUrl(){return this.url;},getWalletApiStyle(){return this.style;},setBaseUrl(value){calls.push('api-url');this.url=value;this.epoch++;},setWalletApiStyle(value){calls.push('api-style');this.style=value;this.epoch++;}},
 registry:{utxo:null,lws:null,setUtxo(_,value){this.utxo=value;},setLws(_,value){this.lws=value;}},
 async readBackend(){calls.push('read-backend');return{url:expected.backendUrl,apiStyle:expected.apiStyle,chosenAt:1};},
 keystore:{async getState(){calls.push('cold-state');return{kind:phase==='verify'?'locked':'empty'};},
 async stageNativeSettlementRestoreHeader(bytes,digest,signal){calls.push('stage');assert.ok(bytes!==archive);assert.equal(hash(bytes),digest);registeredSignal=signal;return target;},
 captureNativeUnlockAdmission(signal){calls.push('admission');if(phase==='import')assert.equal(signal,registeredSignal);else registeredSignal=signal;return admission;},
 async unlockForNative(value,permit){calls.push('unlock');assert.equal(value===password,true);assert.equal(permit,admission);return wallet;},assertUnlockedWallet(value){assert.equal(value,wallet);},
 async captureNativeSettlementBackupCodec(value){calls.push('codec');assert.equal(value,wallet);return{identifyVersion(bytes){calls.push('version');assert.equal(hash(bytes),hash(archive));if(version===5)throw new NativeSettlementBackupRefusal('schema');return version;},
   attestCompletedCreatedRestart(value){assert.equal(value,restart);assert(calls.includes('probe-multi'));calls.push('cold-attest');return hash('fixture-tag');},
   async openPreservedCreatedFile(bytes){assert.equal(hash(bytes),hash(archive));calls.push('created-authenticated');},close(){calls.push('close-codec');}};},
 async prepareNativeSettlementRestore(value,tgt,context){calls.push('prepare');assert.equal(value,wallet);assert.equal(tgt,target);assert.deepEqual(context,expected);return ref;},
 async captureNativeSettlementRestart(value,bytes,digest,context,signal){calls.push('restart');assert.equal(value,wallet);assert.equal(signal,registeredSignal);assert.deepEqual(context,expected);assert.equal(hash(bytes),digest);return restart;},
 async closeNativeSettlementRestoreTarget(value){calls.push('close-target');assert.equal(value,target);},async lock(){calls.push('lock');if(cleanupFailure)throw false;}},
 async restore(owner,value,reference){calls.push('restore');assert.equal(owner,env.keystore);assert.equal(value,wallet);assert.equal(reference,ref);restoreEntered();if(holdRestore)await control;if(failRestore)throw undefined;calls.push('restore-terminal');return{schema:1,state:wrongResult?'other':'imported-awaiting-historical-verification',caseId:expected.caseId,archiveDigest32:hash(archive),backendIdentity32:hash('backend')};},
 async probe(reference){calls.push('probe');assert.equal(reference,restart);return{schema:1,state:'historical-readonly-verified',caseId:expected.caseId,archiveDigest32:hash(archive),metadataDigest32:expected.metadataDigest32,initialFundingBindingRefused:!wrongResult,fundingWindowRefused:true,resourcesRetired:true};},
 async closeRestart(value){calls.push('close-restart');assert.equal(value,restart);},async initializeWallet(){calls.push('wallet-init');},async initializeProduct(){calls.push('product-init');}};
 env.keystore.getUnlocked=()=>wallet;
 env.api.getAccessToken=()=>env.testAccess;
 env.api.setAccessToken=value=>{env.testAccess=value;calls.push(value?'login-session':'retire-session');};
 env.api.nostrLogin=async(_identity,bound)=>{calls.push('existing-sign-in');bound.assertCurrent();return{data:{accessToken:randomBytes(32).toString('hex')}};};
 env.keystore.prepareNativeSettlementMultiRestore=async(...args)=>{calls.push('prepare-multi');assert.equal(version,2);return env.keystore.prepareNativeSettlementRestore(...args);};
 env.keystore.captureNativeSettlementMultiRestart=async(...args)=>{calls.push('restart-multi');assert.equal(version,2);return env.keystore.captureNativeSettlementRestart(...args);};
 env.keystore.prepareCreatedArchiveRehearsal=async(...args)=>{calls.push('prepare-created');assert(phase==='import'&&version===5&&created);return env.keystore.prepareNativeSettlementRestore(...args);};
 env.keystore.reopenCreatedArchiveRehearsal=async(value,bytes,digest,context,signal)=>{calls.push('reopen-created');assert.equal(value,wallet);assert.equal(signal,registeredSignal);
  assert.deepEqual(context,expected);assert.equal(hash(bytes),digest);return{kind:'created-archive-quarantine-reopened',archiveDigest32:digest,readyCases:3,preservedChildren:1,financialAuthority:wrongResult};};
 env.keystore.captureCreatedArchiveContinuityRestart=async(value,bytes,digest,context,signal,challenge)=>{
   calls.push('cold-continuity-restart');assert(withChallenge&&version===5&&created);assert.equal(challenge.file32,digest);
   assert.equal(challenge.nonce32,hash('fixture nonce'));return env.keystore.captureNativeSettlementRestart(value,bytes,digest,context,signal);
 };
 env.probeMulti=async(...args)=>{calls.push('probe-multi');assert([2,5].includes(version));return env.probe(...args);};
 const originals=new Map();function install(name,value){originals.set(name,Object.getOwnPropertyDescriptor(globalThis,name));Object.defineProperty(globalThis,name,{configurable:true,value});}
 install('__recoveryUnit',env);install('location',{href:`chrome-extension://testidentity/recovery.html?phase=${phase}`});install('chrome',{runtime:{id:'testidentity'},storage:{local:{async get(){calls.push('local-inventory');return occupied?{occupied:true}:{};}},session:{async get(){calls.push('session-inventory');return{};}}}});
 install('window',{addEventListener(name,fn){listeners.set(name,fn);},removeEventListener(name){listeners.delete(name);}});
 install('document',{visibilityState:'visible',hasFocus:()=>true,addEventListener(name,fn){listeners.set(name,fn);},removeEventListener(name){listeners.delete(name);}});
 install('localStorage',{length:0});install('sessionStorage',{length:0});install('navigator',{locks:{async query(){return{held:[],pending:[]};}}});install('indexedDB',{async databases(){return[];}});
 const modules={
 '@smirk/core':`const e=globalThis.__recoveryUnit;export const api=e.api;export const pinBackend=()=>({installToken:v=>e.api.setAccessToken(v)}),deriveNostrIdentity=()=>({privateKey:new Uint8Array(32)}),requireNostrKeySource=w=>w.mnemonic;export const chainProviders={setUtxo:(a,v)=>e.registry.setUtxo(a,v),setLws:(a,v)=>e.registry.setLws(a,v),utxo:()=>e.registry.utxo,lws:()=>e.registry.lws};export class SmirkUtxoProvider{};export class SmirkLwsProvider{};export const readBackendConfig=()=>e.readBackend();`,
 '@smirk/core/internal/wallet-authority':`const e=globalThis.__recoveryUnit;export const requestsCreatedArchiveFile=()=>globalThis.__recoveryUnit.created;export const NativeSettlementBackupRefusal=e.backupRefusal;export const restoreNativeSettlement=(...a)=>e.restore(...a),closeNativeSettlementRestart=(...a)=>e.closeRestart(...a),canonicalJson=JSON.stringify,NATIVE_SETTLEMENT_BACKUP_ALGORITHM=${JSON.stringify(algorithm)},utxoProviderGeneration=()=>1,lwsProviderGeneration=()=>1;`,
 '@smirk/wasm':`export const walletWasmArtifactDigest=()=>({state:'ready',digest32:globalThis.__recoveryUnit.source.walletWasmDigest32});`,
 '../popup/singletons':`export const storage={},walletKeystore=globalThis.__recoveryUnit.keystore;`,
 '../popup/wasm-init':`export const ensureWasmInit=()=>globalThis.__recoveryUnit.initializeWallet();`,
 '../popup/native-swap-product-loader':`export default ()=>globalThis.__recoveryUnit.initializeProduct();`,
 '@smirk/internal/native-swap-product-config':`export const configuration={enabled:true,metadata:{}};`,
 '../popup/native-settlement-backup-export':`export const nativeBackupArtifactSource=()=>globalThis.__recoveryUnit.source;`,
 '../popup/protocol-owner':`export const coldCreatedWalletCurrent=()=>globalThis.__recoveryUnit.calls.push('cold-wallet-current'),probeNativeSettlementRestart=(...a)=>globalThis.__recoveryUnit.probe(...a),probeNativeSettlementMultiRestart=(...a)=>globalThis.__recoveryUnit.probeMulti(...a);`,
 };
 const output=await build({entryPoints:[resolve('packages/extension/src/recovery/native-settlement-restore.ts')],bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent',plugins:[{name:'inert-recovery-model',setup(plugin){plugin.onResolve({filter:/.*/},args=>Object.hasOwn(modules,args.path)?{path:args.path,namespace:'model'}:null);plugin.onLoad({filter:/.*/,namespace:'model'},args=>({contents:modules[args.path],loader:'js'}));}}]});
 const module=await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].contents).toString('base64')+'#'+identity++);
 t.after(()=>{release();archive.fill(0);for(const[name,value]of originals){if(value)Object.defineProperty(globalThis,name,value);else Reflect.deleteProperty(globalThis,name);}});
 return{env,calls,archive,expected,entered,release,listeners,project:module.nativeSettlementRecoveryFailure,run:()=>module.runNativeSettlementRecovery({archive,archiveDigest32:hash(archive),password,expected,...(withChallenge?{coldChallenge:{nonce32:hash('fixture nonce'),file32:hash(archive)}}:{})})};
}
test('import uses original singleton, target and unlock admission in order, returns only after cleanup',async t=>{
 const e=await environment(t),result=await e.run();assert.equal(result.state,'imported-awaiting-historical-verification');assert.equal(result.resourcesRetired,true);
 assert.ok(e.calls.indexOf('stage')<e.calls.indexOf('admission'));assert.ok(e.calls.indexOf('admission')<e.calls.indexOf('unlock'));assert.ok(e.calls.indexOf('prepare')<e.calls.indexOf('restore'));
 assert.ok(e.calls.indexOf('restore')<e.calls.indexOf('restore-terminal'));assert.equal(e.calls.includes('close-target'),false);assert.equal(e.calls.at(-1),'lock');assert.ok(e.archive.every(value=>value===0));assert.equal(e.listeners.size,0);
 await assert.rejects(e.run());assert.equal(e.calls.filter(value=>value==='stage').length,1);
});
test('occupied original target refuses before staging and keeps unknown storage untouched',async t=>{
 const e=await environment(t,{occupied:true});await assert.rejects(e.run());assert.equal(e.calls.includes('stage'),false);assert.equal(e.calls.includes('admission'),false);assert.equal(e.calls.includes('lock'),true);assert.ok(e.archive.every(value=>value===0));
});
test('cold verify uses only restart and requires both exact native refusal booleans',async t=>{
 const e=await environment(t,{phase:'verify'}),result=await e.run();assert.equal(result.initialFundingBindingRefused,true);assert.equal(result.fundingWindowRefused,true);assert.equal(result.resourcesRetired,true);
 assert.equal(e.calls.includes('stage'),false);assert.equal(e.calls.includes('restore'),false);assert.ok(e.calls.indexOf('unlock')<e.calls.indexOf('restart'));assert.ok(e.calls.indexOf('restart')<e.calls.indexOf('probe'));assert.equal(e.calls.includes('close-restart'),false);assert.ok(e.archive.every(value=>value===0));
});
test('arbitrary historical result is not a verification success',async t=>{const e=await environment(t,{phase:'verify',wrongResult:true});await assert.rejects(e.run());assert.ok(e.calls.includes('close-restart'));assert.ok(e.calls.includes('lock'));assert.ok(e.archive.every(value=>value===0));});
test('falsy primary plus cleanup refusal survive and page-owned bytes are wiped',async t=>{
 const e=await environment(t,{failRestore:true,cleanupFailure:true});await assert.rejects(e.run(),error=>error instanceof AggregateError&&error.errors.includes(undefined)&&error.errors.includes(false));assert.ok(e.calls.includes('close-target'));assert.ok(e.archive.every(value=>value===0));
});
test('held import does not expose success; revocation remains latched through actual terminal',async t=>{
 const e=await environment(t,{holdRestore:true});let settled=false;const task=e.run();void task.then(()=>{settled=true;},()=>{settled=true;});await e.entered;assert.equal(settled,false);e.listeners.get('blur')();assert.equal(settled,false);e.release();await assert.rejects(task);assert.ok(e.calls.includes('close-target'));assert.ok(e.calls.includes('lock'));assert.ok(e.archive.every(value=>value===0));
});

test('an unimported cold verify page refuses before any unlock or restart',async t=>{
 const e=await environment(t,{phase:'verify'});e.env.keystore.getState=async()=>({kind:'empty'});await assert.rejects(e.run());
 assert.equal(e.calls.includes('admission'),false);assert.equal(e.calls.includes('restart'),false);assert.ok(e.archive.every(value=>value===0));
});
test('revocation during final wallet retirement cannot expose imported success',async t=>{
 const e=await environment(t),lock=e.env.keystore.lock;
 e.env.keystore.lock=async()=>{await lock();e.listeners.get('blur')();};await assert.rejects(e.run());assert.ok(e.calls.includes('restore-terminal'));assert.ok(e.archive.every(value=>value===0));
});
test('actual route A-B-A while an import is held refuses after its terminal',async t=>{
 const e=await environment(t,{holdRestore:true});const task=e.run();void task.catch(()=>{});await e.entered;e.env.api.setBaseUrl('https://other.invalid/api/v1');e.env.api.setBaseUrl(e.expected.backendUrl);e.release();
 await assert.rejects(task);assert.ok(e.calls.includes('close-target'));assert.ok(e.calls.includes('lock'));assert.ok(e.archive.every(value=>value===0));
});


test('canonical compiled Core refusals retain exact stage before cleanup and aggregate wrapping', async t=>{
 for(const [point,phase,stage] of [['stageNativeSettlementRestoreHeader','import','header-stage'],['unlockForNative','import','unlock'],
  ['prepareNativeSettlementRestore','import','prepare-restore'],['restore','import','import'],['probe','verify','verify']])await t.test(stage,async t=>{
   const e=await environment(t,{phase}),primary=new NativeSettlementBackupRefusal('restore_target_revoked'),cleanup=false;
   const owner=['restore','probe'].includes(point)?e.env:e.env.keystore;
   owner[point]=async()=>{throw primary;};e.env.keystore.lock=async()=>{e.calls.push('lock');throw cleanup;};
   let failure;try{await e.run();}catch(error){failure=error;}
   assert(failure instanceof AggregateError);assert.equal(failure.errors[0],primary);assert(failure.errors.includes(cleanup));
   const diagnostic=e.project(failure);assert.deepEqual(diagnostic,{schema:1,kind:'native-settlement-recovery-entry-refusal',phase,stage,causeKind:'core-backup',cause:'restore_target_revoked'});
   assert(Object.isFrozen(diagnostic));primary.cause='private diagnostic canary';assert.equal(e.project(failure),diagnostic);
   assert(!JSON.stringify(diagnostic).includes('private diagnostic canary'));assert(e.archive.every(value=>value===0));
 });
});

test('entry projector rejects wrong class, copied records, accessors and private causes without reading getters',async t=>{
 const candidates=[new Error('private diagnostic canary'),{cause:'restore_target_revoked',name:'NativeSettlementBackupRefusal'},
  {...new NativeSettlementBackupRefusal('restore_target_revoked')},new NativeSettlementBackupRefusal('private diagnostic canary'),
  new (class extends NativeSettlementBackupRefusal {})('restore_target_revoked')];
 let getters=0;const accessor=new NativeSettlementBackupRefusal('restore_target_revoked');
 Object.defineProperty(accessor,'cause',{get(){getters++;throw Error('private diagnostic canary');}});candidates.push(accessor);
 for(const [index,primary] of candidates.entries())await t.test('withheld-'+index,async t=>{
  const e=await environment(t);e.env.keystore.stageNativeSettlementRestoreHeader=async()=>{throw primary;};
  let failure;try{await e.run();}catch(error){failure=error;}
  assert.equal(failure.errors[0],primary);const projected=e.project(failure);
  assert.equal(projected.stage,'header-stage');assert.equal(projected.causeKind,'unknown');assert.equal(projected.cause,'diagnostic-payload-withheld');
  assert.equal(e.project(primary),undefined);assert.equal(e.project({...failure}),undefined);
  assert(!JSON.stringify(projected).includes('private diagnostic canary'));
 });
 assert.equal(getters,0);
});

test('falsy unknown primary stays first even when later cleanup has a known Core cause',async t=>{
 for(const primary of [undefined,false,null,0])await t.test(String(primary),async t=>{
  const e=await environment(t),cleanup=new NativeSettlementBackupRefusal('retirement');
  e.env.restore=async()=>{throw primary;};e.env.keystore.lock=async()=>{throw cleanup;};
  let failure;try{await e.run();}catch(error){failure=error;}
  assert.equal(failure.errors[0],primary);assert(failure.errors.includes(cleanup));
  assert.deepEqual(e.project(failure),{schema:1,kind:'native-settlement-recovery-entry-refusal',phase:'import',stage:'import',causeKind:'unknown',cause:'diagnostic-payload-withheld'});
 });
});

test('cleanup-only known refusal names its actual retirement stage and still withholds copied failure',async t=>{
 const e=await environment(t),cleanup=new NativeSettlementBackupRefusal('retirement');e.env.keystore.lock=async()=>{throw cleanup;};
 let failure;try{await e.run();}catch(error){failure=error;}
 assert.equal(failure.errors[0],cleanup);
 assert.deepEqual(e.project(failure),{schema:1,kind:'native-settlement-recovery-entry-refusal',phase:'import',stage:'cleanup-wallet',causeKind:'core-backup',cause:'retirement'});
 assert.equal(e.project(new AggregateError(failure.errors,'private diagnostic canary')),undefined);
});

test('owned entry guard is projected without trusting similarly named errors or caller getters',async t=>{
 const e=await environment(t,{occupied:true});let failure;try{await e.run();}catch(error){failure=error;}
 assert.deepEqual(e.project(failure),{schema:1,kind:'native-settlement-recovery-entry-refusal',phase:'import',stage:'target-inventory',causeKind:'entry-guard',cause:'target-occupied'});
 let getters=0;const fake={};for(const key of ['name','cause','stage','errors'])Object.defineProperty(fake,key,{get(){getters++;throw Error('private diagnostic canary');}});
 assert.equal(e.project(fake),undefined);assert.equal(getters,0);
});

for(const version of [1,2])for(const phase of ['import','verify']){
 test(`authenticated V${version} ${phase} selects its owner only after codec retirement`,async t=>{
  const e=await environment(t,{version,phase}),result=await e.run();
  assert.ok(e.calls.indexOf('unlock')<e.calls.indexOf('codec'));
  assert.ok(e.calls.indexOf('version')<e.calls.indexOf('close-codec'));
  assert.ok(e.calls.indexOf('close-codec')<e.calls.indexOf(phase==='import'?'prepare':'restart'));
  assert.equal(e.calls.includes('prepare-multi'),version===2&&phase==='import');
  assert.equal(e.calls.includes('restart-multi'),version===2&&phase==='verify');
  assert.equal(e.calls.includes('probe-multi'),version===2&&phase==='verify');
  assert.equal(result.state,phase==='import'?'imported-awaiting-historical-verification':'historical-readonly-verified');
  if(phase==='verify'){assert.equal(result.initialFundingBindingRefused,true);assert.equal(result.fundingWindowRefused,true);}
  assert.equal(e.calls.at(-1),'lock');assert.ok(e.archive.every(value=>value===0));
 });
 test(`V${version} ${phase} refuses changed source before archive authority`,async t=>{
  const e=await environment(t,{version,phase});e.env.source={...e.source,walletWasmDigest32:hash('different wallet artifact')};
  await assert.rejects(e.run());assert.equal(e.calls.includes('unlock'),false);assert.equal(e.calls.includes('codec'),false);
  assert.equal(e.calls.includes('restore'),false);assert.equal(e.calls.includes('probe'),false);assert.ok(e.archive.every(value=>value===0));
 });
}
for(const phase of ['import','verify'])test(`V2 ${phase} cannot expose an arbitrary success or clear quarantine`,async t=>{
 const e=await environment(t,{version:2,phase,wrongResult:true});await assert.rejects(e.run());
 assert.ok(e.calls.includes(phase==='import'?'close-target':'close-restart'));assert.ok(e.calls.includes('lock'));assert.ok(e.archive.every(value=>value===0));
});
test('authenticated version decoding failure retires the codec and refuses every restore/probe',async t=>{
 const e=await environment(t,{version:2});e.env.keystore.captureNativeSettlementBackupCodec=async()=>({identifyVersion(){throw new NativeSettlementBackupRefusal('restore_target_revoked');},close(){e.calls.push('close-codec');}});
 await assert.rejects(e.run());assert.ok(e.calls.includes('close-codec'));assert.ok(e.calls.includes('close-target'));
 for(const call of ['prepare','prepare-multi','restart','restart-multi','restore','probe','probe-multi'])assert.equal(e.calls.includes(call),false);
 assert.ok(e.archive.every(value=>value===0));
});

for(const phase of ['import','verify'])test('the private V5 '+phase+' reads the exact file and retains a distinct quarantine result',async t=>{
 const closed=await environment(t,{version:5,phase});await assert.rejects(closed.run());
 assert(!closed.calls.includes('created-authenticated'));assert(!closed.calls.includes('reopen-created'));
 const e=await environment(t,{version:5,created:true,phase});const result=await e.run();
 assert(e.calls.includes('created-authenticated'));assert(e.calls.includes(phase==='import'?'prepare-created':'reopen-created'));
 assert.equal(result.kind,phase==='import'?'created-archive-quarantine-import':'created-archive-quarantine-reopened');
 if(phase==='verify')assert.equal(result.financialAuthority,false);
 assert(!e.calls.includes('probe'));assert.equal(e.calls.at(-1),'lock');
});
test('the V5 rehearsal rejects a report with financial authority',async t=>{
 const e=await environment(t,{version:5,created:true,phase:'verify',wrongResult:true});await assert.rejects(e.run());
 assert(e.calls.includes('reopen-created'));assert.equal(e.calls.at(-1),'lock');
});

test('a V5 continuity response requires the genuine native multi-case probe before attestation',async t=>{
 const e=await environment(t,{phase:'verify',version:5,created:true,withChallenge:true});
 const result=await e.run();assert.equal(result.kind,'created-cold-archive-verification');assert.equal(result.tag,hash('fixture-tag'));
 assert(e.calls.indexOf('probe-multi')<e.calls.indexOf('cold-attest'));assert.equal(e.calls.at(-1),'lock');
});
test('a failed native Ready probe emits no continuity response and does not use the storage-only receipt',async t=>{
 const e=await environment(t,{phase:'verify',version:5,created:true,withChallenge:true});
 e.env.probeMulti=async()=>{throw new Error('synthetic native child refusal');};
 await assert.rejects(e.run());assert(!e.calls.includes('cold-attest'));assert(!e.calls.includes('reopen-created'));
 assert(e.calls.includes('close-restart'));assert.equal(e.calls.at(-1),'lock');
});
test('a challenge cannot trigger an import into a cold target',async t=>{
 const e=await environment(t,{phase:'import',version:5,created:true,withChallenge:true});
 await assert.rejects(e.run());assert(!e.calls.includes('stage'));assert(!e.calls.includes('unlock'));
});

test('challenged cold verify admits existing sign-in after authenticated local restart and retires the session on every outcome',async t=>{
 const e=await environment(t,{phase:'verify',version:5,created:true,withChallenge:true});
 await e.run();
 for(const [before,after] of [['cold-continuity-restart','existing-sign-in'],['existing-sign-in','login-session'],
   ['login-session','probe-multi'],['cold-attest','retire-session'],['retire-session','lock']]){
   assert(e.calls.includes(before)&&e.calls.indexOf(before)<e.calls.indexOf(after));
 }
 assert.equal(e.env.api.getAccessToken(),null);
});
test('an unregistered cold identity cannot open a historical evidence request',async t=>{
 const e=await environment(t,{phase:'verify',version:5,created:true,withChallenge:true});
 let attempts=0;e.env.api.nostrLogin=async()=>{attempts++;return{error:'unregistered',status:401};};
 await assert.rejects(e.run());assert.equal(attempts,1);assert(!e.calls.includes('probe-multi'));assert(!e.calls.includes('login-session'));
 assert(e.calls.includes('close-restart'));assert.equal(e.calls.at(-1),'lock');
});
