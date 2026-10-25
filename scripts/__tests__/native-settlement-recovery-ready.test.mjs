/** Orchestrator structure and ownership only. No browser, native instance or restore proof. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdtemp,mkdir,realpath,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir,homedir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash,randomBytes} from 'node:crypto';
import {admitNativeReadyRecovery,nativeReadyRecoveryFailure} from '../native-settlement-recovery-ready.mjs';
const hash=value=>createHash('sha256').update(value).digest('hex');
const args=()=>['--admission','/owned/native/admission.json','--admission-sha',hash('reviewed native'),'--peer-pkg','/owned/peer','--wallet-pkg','/owned/wallet','--recovery-build','/owned/recovery/build.json','--recovery-build-sha',hash('reviewed recovery'),'--case-directory',join(homedir(),'Build','new-inert-case')];
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function privateSource(){
 const original=new URL('../native-settlement-recovery-ready.mjs',import.meta.url);let source=await readFile(original,'utf8');
 source=source.replace(/from (['"])(\.[^'"]+)\1/g,(_all,_quote,path)=>'from '+JSON.stringify(new URL(path,original).href));
 source=source.replace("new URL('../packages/core/dist/swaps/basicswap/settlement-runtime.js', import.meta.url).href",JSON.stringify(new URL('../../packages/core/dist/swaps/basicswap/settlement-runtime.js',import.meta.url).href));
 source=source.replaceAll('createRequire(import.meta.url)','createRequire('+JSON.stringify(original.href)+')');
 const directory=await realpath(await mkdtemp(join(tmpdir(),'ready-recovery-source-')));await mkdir(join(directory,'scripts'));const path=join(directory,'scripts','source.mjs');
 await writeFile(path,source+'\nexport {checkRecoveryBuildInputs as __inputs,recoveryToolPaths as __tools,observeReadyRecoveryConsumer as __consumer,RecoveryRefusal as __refusal,assertProducerArtifactJoin as __join,runRecoveryPhases as __phases,validateRecoveryResult as __result,withRecoveryOwner as __owned,recoveryEntryDiagnostic as __entryDiagnostic,recoveryEntryResult as __entryResult,failures as __failures};\n');
 try{return {api:await import(pathToFileURL(path).href),root:directory,close:()=>rm(directory,{recursive:true})};}catch(error){await rm(directory,{recursive:true});throw error;}
}
function payload(){return {archive:Buffer.from('public inert encrypted archive'),archiveDigest32:hash('public inert encrypted archive'),passwordBytes:randomBytes(32),expected:{caseId:hash('case'),metadataDigest32:hash('metadata'),backendUrl:'http://127.0.0.1:12345/api/v1',apiStyle:'namespaced'}};}
function verify(value){return {schema:1,kind:'native-settlement-ready-archive-recovery',phase:'verify',state:'historical-readonly-verified',caseId:value.expected.caseId,archiveDigest32:value.archiveDigest32,metadataDigest32:value.expected.metadataDigest32,resourcesRetired:true,initialFundingBindingRefused:true,fundingWindowRefused:true};}
async function imported(value){const {tsImport}=await import('tsx/esm/api');const {settlementBackendIdentity}=await tsImport(new URL('../../packages/core/dist/swaps/basicswap/settlement-runtime.js',import.meta.url).href,import.meta.url);return {schema:1,kind:'native-settlement-ready-archive-recovery',phase:'import',state:'imported-awaiting-historical-verification',caseId:value.expected.caseId,archiveDigest32:value.archiveDigest32,metadataDigest32:value.expected.metadataDigest32,resourcesRetired:true,backendIdentity32:settlementBackendIdentity(value.expected.backendUrl,value.expected.apiStyle)};}
const terminal=artifact=>({ok:true,workCompleted:true,retirementUnknown:false,pendingTasks:0,profile:{retained:true},ownedPageTerminal:true,process:{directChildTerminal:true,groupAbsent:true,cdpDisconnected:true},artifactDigest32:artifact.artifactDigest32});

test('operator admits only artifact paths/digests and a new private-case path, with no secret or command options',()=>{
 assert(Object.isFrozen(admitNativeReadyRecovery(args(),{})));
 for(const bad of [[],args().slice(0,-2),[...args(),'--archive','/not-read'],[...args(),'--password','public canary'],args().map((value,index)=>index===13?'/outside/build':value),args().map((value,index)=>index===3?'wrong-digest':value)])assert.throws(()=>admitNativeReadyRecovery(bad,{}));
 for(const name of ['NODE_OPTIONS','PWDEBUG','VITE_ENABLE','SMIRK_NATIVE_SWAP_ADMISSION'])assert.throws(()=>admitNativeReadyRecovery(args(),{[name]:'public override'}));
});

test('fixed phases wait import terminal before verify and erase owned serialization/password references',async()=>{
 const f=await privateSource(),value=payload(),artifact={artifactDigest32:hash('artifact')},gate=deferred(),order=[],seen=[],results=[],receipts=[];
 try{
  const importResult=await imported(value);
  const owner={async runPhase(phase,work,observe){order.push(phase+'-start');await work({page:{async evaluate(_fixed,input){seen.push(input);assert.equal(hash(Buffer.from(input.archive)),value.archiveDigest32);assert(input.password===value.passwordBytes.toString('hex'),'private synthetic password equality');return phase==='import'?importResult:verify(value);}}});order.push(phase+'-work');if(phase==='import')await gate.promise;const receipt=terminal(artifact);observe(receipt);order.push(phase+'-terminal');return receipt;}};
  const run=f.api.__phases(owner,value,artifact,results,receipts);for(let n=0;n<8&&!order.includes('import-work');n++)await turn();
  assert(!order.includes('verify-start'));gate.resolve();await run;
  assert(order.indexOf('import-terminal')<order.indexOf('verify-start'));assert.equal(results[1].initialFundingBindingRefused,true);assert.equal(receipts.length,2);
  for(const input of seen){assert(input.archive.every(byte=>byte===0));assert.equal(input.password,'');}
  assert.equal(hash(value.archive),value.archiveDigest32,'source bytes remain owned until pipeline retirement');
 }finally{value.archive.fill(0);value.passwordBytes.fill(0);await f.close();}
});

test('unknown import terminal and changed result associations never advance verify',async()=>{
 const f=await privateSource();
 try{
  for(const mode of ['terminal','case','refusals','extra']){
   const value=payload(),artifact={artifactDigest32:hash('artifact')},phases=[],inputs=[];const good=await imported(value);
   const owner={async runPhase(phase,work,observe){phases.push(phase);await work({page:{async evaluate(_fixed,input){inputs.push(input);if(mode==='case')return {...good,caseId:hash('changed')};if(phase==='verify'&&mode==='refusals')return {...verify(value),fundingWindowRefused:false};if(mode==='extra')return {...good,archive:'public diagnostic canary'};return phase==='import'?good:verify(value);}}});const receipt={...terminal(artifact),...(mode==='terminal'?{retirementUnknown:true}: {})};observe(receipt);return receipt;}};
   await assert.rejects(f.api.__phases(owner,value,artifact,[],[]));if(mode!=='refusals')assert.deepEqual(phases,['import']);
   for(const input of inputs){assert(input.archive.every(byte=>byte===0));assert.equal(input.password,'');}
   value.archive.fill(0);value.passwordBytes.fill(0);
  }
 }finally{await f.close();}
});

test('actual owner finalizer joins held close and preserves undefined primary plus cleanup',async()=>{
 const f=await privateSource();
 try{
  const held=deferred(),cleanup=Object.freeze({cause:'inert close'}),state={owner:{close:()=>held.promise}};let completed=false;
  const raw=f.api.__owned(state,async()=>{throw undefined;});const denied=assert.rejects(raw,error=>{const own=f.api.__failures.get(error);return own.errors[0]===undefined&&own.errors[1]===cleanup;}).then(()=>{completed=true;});
  await turn();assert.equal(completed,false);held.reject(cleanup);await denied;assert.equal(completed,true);
 }finally{await f.close();}
});

test('public diagnostic projection never invokes caller getters or trusts labels',()=>{
 const fake={name:'RecoveryRefusal',cause:'private diagnostic canary',stage:'verify'};let invoked=false;Object.defineProperty(fake,'code',{get(){invoked=true;throw Error('private diagnostic canary');}});
 const result=nativeReadyRecoveryFailure(fake);assert.equal(invoked,false);assert(!JSON.stringify(result).includes('private diagnostic canary'));assert.equal(result.kind,'unknown');
});


test('artifact join uses private producer values and rejects recovery manifest or source mismatches',async()=>{
 const f=await privateSource();
 try{
  const artifact={product:{admissionSha256:hash('native admission'),moduleSha256:hash('product glue')},wallet:{javascriptDigest32:hash('wallet glue'),wasmDigest32:hash('wallet module')},productWasmDigest32:hash('product module'),walletWasmDigest32:hash('wallet module')};
  const value={producerArtifacts:{product:{...artifact.product},wallet:{...artifact.wallet}},expected:{source:{productWasmDigest32:artifact.productWasmDigest32,walletWasmDigest32:artifact.walletWasmDigest32}}};
  f.api.__join(value,artifact);
  for(const changed of [ {...value,producerArtifacts:{...value.producerArtifacts,product:{...artifact.product,admissionSha256:hash('foreign')}}},
    {...value,producerArtifacts:{...value.producerArtifacts,wallet:{...artifact.wallet,javascriptDigest32:hash('foreign')}}},
    {...value,expected:{source:{...value.expected.source,productWasmDigest32:hash('foreign')}}} ])assert.throws(()=>f.api.__join(changed,artifact));
 }finally{await f.close();}
});


async function producerFinalizerSource() {
 const original=new URL('../../packages/e2e/scripts/basicswap-native-ready-backup.mjs',import.meta.url);
 let source=await readFile(original,'utf8');source=source.replace(/from (['"])(\.[^'"]+)\1/g,(_all,_quote,path)=>'from '+JSON.stringify(new URL(path,original).href));
 const directory=await mkdtemp(join(tmpdir(),'ready-producer-finalizer-')),path=join(directory,'source.mjs');
 await writeFile(path,source+'\nexport {completeReadyBackupRecovery as complete};\n');
 try{return {api:await import(pathToFileURL(path).href),close:()=>rm(directory,{recursive:true})};}catch(error){await rm(directory,{recursive:true});throw error;}
}

test('first safe consumer failure survives actual producer aggregation and final CLI projection',async()=>{
 const f=await privateSource(),producer=await producerFinalizerSource();
 try{
  let artifactError;try{f.api.__join({},{});}catch(error){artifactError=error;}
  const {createNativeSettlementRecoverySupervisor}=await import('../lib/native-settlement-recovery-browser.mjs');
  let supervisorError;try{await createNativeSettlementRecoverySupervisor({});}catch(error){supervisorError=error;}
  let inputError;try{await f.api.__inputs({inputs:[],tools:[]});}catch(error){inputError=error;}
  assert(artifactError);assert(supervisorError);assert(inputError);
  for(const primary of [artifactError,supervisorError,inputError,undefined,false,0,null]){
   const passwordBytes=randomBytes(32),cleanup=primary==null||typeof primary!=='object'?artifactError:Object.freeze({cause:'private diagnostic canary'});
   let calls=0;const consumer=f.api.__consumer(async()=>{if(calls++===0)throw primary;throw artifactError;});let wrapped,caught=false;
   try{await producer.api.complete({passwordBytes,handoff:{consume:(_summary,_bytes,work)=>work({}),close(){throw cleanup;}}},async()=>({status:'passed',result:{}}),async()=>{},consumer.run);}
   catch(error){caught=true;wrapped=error;}
   assert(caught);assert(wrapped instanceof AggregateError);assert.equal(wrapped.errors[0],primary);assert.equal(wrapped.errors[1],cleanup);assert(passwordBytes.every(byte=>byte===0));
   const expected=f.api.nativeReadyRecoveryFailure(primary),saved=consumer.failure();assert.deepEqual(saved,expected);assert(Object.isFrozen(saved));
   try{await consumer.run({});}catch{}assert.equal(consumer.failure(),saved,'later known failure cannot replace first safe projection');
   const outer=new f.api.__refusal('pipeline-failed',[wrapped],saved);assert.equal(f.api.nativeReadyRecoveryFailure(outer),saved);
   assert(!JSON.stringify(f.api.nativeReadyRecoveryFailure(outer)).includes('private diagnostic canary'));
   assert(!JSON.stringify(f.api.nativeReadyRecoveryFailure(outer)).includes('archive'));
  }
 }finally{await producer.close();await f.close();}
});


test('current build input/tool bytes are rehashed; changed, foreign and malformed pins refuse safely',async()=>{
 const f=await privateSource();
 try{
  const input=join(f.root,'packages','public-input.ts');await mkdir(join(f.root,'packages'));await writeFile(input,'public inert source');
  const tools=[];for(const path of await f.api.__tools()){const bytes=await readFile(path);tools.push({path,bytes:bytes.length,sha256:hash(bytes)});}
  const metadata={inputs:[{path:input,sha256:hash('public inert source')}],tools};await f.api.__inputs(metadata);
  await writeFile(input,'changed public source');await assert.rejects(f.api.__inputs(metadata),error=>f.api.nativeReadyRecoveryFailure(error).cause==='recovery-input-differs');await writeFile(input,'public inert source');
  for(const changed of [{...metadata,inputs:[{...metadata.inputs[0],extra:'private diagnostic canary'}]},
   {...metadata,inputs:[metadata.inputs[0],metadata.inputs[0]]}, {...metadata,inputs:[{path:'/outside/source/private-canary',sha256:hash('unread')}]},
   {...metadata,tools:tools.map((row,index)=>index?row:{...row,sha256:hash('changed tool')})}])
    await assert.rejects(f.api.__inputs(changed),error=>{const projected=f.api.nativeReadyRecoveryFailure(error);return projected.cause==='recovery-input-differs'&&!JSON.stringify(projected).includes('private-canary');});
 }finally{await f.close();}
});


const entryDiagnostic=(changes={})=>({schema:1,kind:'native-settlement-recovery-entry-refusal',phase:'import',stage:'header-stage',causeKind:'core-backup',cause:'restore_target_revoked',...changes});
test('entry diagnostic transport validates closed data and compatible phase-stage-cause pairs without getters',async()=>{
 const f=await privateSource();
 try{
  assert(Object.isFrozen(f.api.__entryDiagnostic(entryDiagnostic())));
  for(const value of [entryDiagnostic({phase:'verify'}),entryDiagnostic({phase:'unavailable'}),entryDiagnostic({causeKind:'entry-guard'}),
   entryDiagnostic({causeKind:'unknown'}),entryDiagnostic({cause:'private diagnostic canary'}),entryDiagnostic({extra:'private diagnostic canary'})])assert.throws(()=>f.api.__entryDiagnostic(value));
  let getters=0;const value=entryDiagnostic();Object.defineProperty(value,'stage',{get(){getters++;throw Error('private diagnostic canary');}});
  assert.throws(()=>f.api.__entryDiagnostic(value));assert.equal(getters,0);
  assert.equal(f.api.__entryDiagnostic(entryDiagnostic({phase:'verify',stage:'verify'})).stage,'verify');
  assert.equal(f.api.__entryDiagnostic(entryDiagnostic({phase:'unavailable',stage:'entry-evaluation',causeKind:'unknown',cause:'diagnostic-payload-withheld'})).causeKind,'unknown');
 }finally{await f.close();}
});

test('first safe entry projection is captured inside work before actual supervisor and producer wrapping',async()=>{
 const f=await privateSource(),producer=await producerFinalizerSource();
 try{
  const {createNativeSettlementRecoverySupervisor}=await import('../lib/native-settlement-recovery-browser.mjs');
  let supervisor;try{await createNativeSettlementRecoverySupervisor({});}catch(error){supervisor=error;}
  assert(supervisor);
  for(const diagnostic of [entryDiagnostic(),entryDiagnostic({stage:'import',causeKind:'unknown',cause:'diagnostic-payload-withheld'})]){
   const value=payload(),artifact={artifactDigest32:hash('artifact')};let original;
   const consumer=f.api.__consumer(async()=>f.api.__phases({async runPhase(_phase,work){
    try{await work({page:{evaluate:async()=>({schema:1,kind:'native-settlement-recovery-entry-refused',diagnostic})}});}
    catch(error){original=error;throw supervisor;}
   }},value,artifact,[],[],consumer.capture));
   const passwordBytes=randomBytes(32),cleanup=Object.freeze({cause:'private diagnostic canary'});let wrapped;
   try{await producer.api.complete({passwordBytes,handoff:{consume:(_summary,_bytes,work)=>work({}),close(){throw cleanup;}}},async()=>({status:'passed',result:{}}),async()=>{},consumer.run);}
   catch(error){wrapped=error;}
   assert(original);assert.equal(wrapped.errors[0],supervisor);assert.equal(wrapped.errors[1],cleanup);
   const saved=consumer.failure();assert.deepEqual(saved,diagnostic);assert(Object.isFrozen(saved));
   consumer.capture(new f.api.__refusal('entry-refused',[],entryDiagnostic({stage:'cleanup-wallet',cause:'retirement'})));
   assert.equal(consumer.failure(),saved,'known cleanup cannot upgrade an unknown first entry failure');
   const outer=new f.api.__refusal('pipeline-failed',[wrapped],saved);assert.equal(f.api.nativeReadyRecoveryFailure(outer),saved);
   assert(!JSON.stringify(saved).includes('private diagnostic canary'));assert(passwordBytes.every(byte=>byte===0));value.archive.fill(0);value.passwordBytes.fill(0);
  }
 }finally{await producer.close();await f.close();}
});

test('actual fixed evaluator calls the same-realm entry projector before returning only refused data',async()=>{
 const f=await privateSource();
 try{
  for(const primary of [undefined,false,null,0,new Error('private diagnostic canary')]){
   const value=payload(),artifact={artifactDigest32:hash('artifact')},diagnostic=entryDiagnostic({stage:'import',causeKind:'unknown',cause:'diagnostic-payload-withheld'});
   let projected=false,caught=false,seen;
   const entry={async runNativeSettlementRecovery(){throw primary;},nativeSettlementRecoveryFailure(error){assert.equal(error,primary);projected=true;return diagnostic;}};
   const owner={async runPhase(_phase,work){await work({page:{async evaluate(fn,input){
    const original=fn.toString(),site="await import(chrome.runtime.getURL('recovery.js'))";
    assert.equal(original.split(site).length,2,'Only the fixed module location is replaced in this inert evaluation');
    const evaluate=new Function('__fixedEntry','return ('+original.replace(site,'await Promise.resolve(__fixedEntry)')+');')(entry);
    seen=input;return await evaluate(input);
   }}});}};
   const consumer=f.api.__consumer(()=>f.api.__phases(owner,value,artifact,[],[],consumer.capture));
   try{await consumer.run(value);}catch(error){caught=true;assert.deepEqual(f.api.nativeReadyRecoveryFailure(error),diagnostic);}
   assert.equal(caught,true);assert.equal(projected,true);assert(seen.archive.every(byte=>byte===0));assert.equal(seen.password,'');
   assert.deepEqual(consumer.failure(),diagnostic);assert(!JSON.stringify(consumer.failure()).includes('private diagnostic canary'));
   value.archive.fill(0);value.passwordBytes.fill(0);
  }
 }finally{await f.close();}
});
