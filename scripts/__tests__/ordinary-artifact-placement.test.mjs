import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn,spawnSync,execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,lstat,realpath,rm,unlink,symlink,link,rename,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {crc32} from 'node:zlib';
import {publicProvenance} from './public-native-fixture.mjs';
import {recordArtifacts} from '../release-artifacts.mjs';

const ENTRY=fileURLToPath(new URL('../../packages/e2e/scripts/ordinary-artifact-placement.mjs',import.meta.url));
const ROOT=resolve(dirname(ENTRY),'../../..');
const BASE_SOURCE=execFileSync('/usr/bin/git',['-C',ROOT,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
const TREE=execFileSync('/usr/bin/git',['-C',ROOT,'rev-parse',BASE_SOURCE+'^{tree}'],{encoding:'utf8'}).trim();
const raw=await readFile(ENTRY,'utf8');
const hash=b=>createHash('sha256').update(b).digest('hex');
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
async function put(path,value){await mkdir(dirname(path),{recursive:true,mode:0o700});const b=Buffer.isBuffer(value)?value:Buffer.from(typeof value==='string'?value:JSON.stringify(value));await writeFile(path,b,{mode:0o600,flag:'wx'});return {path,sha256:hash(b)};}
async function present(path){try{await lstat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
async function goneChild(){
 const child=spawn(process.execPath,['-e','process.exit(0)'],{detached:true,stdio:'ignore'});
 await new Promise((yes,no)=>{child.once('error',no);child.once('close',code=>code===0?yes():no(Error('fictional child failed')));});return child.pid;
}
async function fixture(){
 const root=await realpath(await mkdtemp(join(tmpdir(),'smirk-placement-test-')));
 try{
 const base=join(root,'original'),original={extension:join(base,'prepared/extension'),profile:join(base,'alice-profile-r1'),ownerDirectory:join(root,'owner'),extensionId:'b'.repeat(32),preparation:join(base,'prepared/preparation.json')};
 for(const path of [original.extension,original.profile,original.ownerDirectory,join(base,'ordinary-placement/runs')])await mkdir(path,{recursive:true,mode:0o700});
 await put(join(original.profile,'private-sentinel'),'fictional profile bytes, placement must not read or copy');
 await put(join(original.extension,'old.js'),'old complete public payload');
 const {retainedFundingProfileIdentity:profile}=await import('../../packages/e2e/scripts/controlled-browser-funding-browser.mjs');
 const {fundingArtifactInventory:inventory,acquireFundingInspectionOwner:acquire}=await import('../../packages/e2e/scripts/controlled-browser-funding-inspect.mjs');
 const {readFundingPublicInput:read}=await import('../../packages/e2e/scripts/controlled-browser-funding-addon.mjs');
 const {strictStageJson:parse}=await import('../stage-collected-candidate.mjs');
 const h={inventory,acquire,profile,read,parse},identity=await profile(original.profile);
 const prep=await put(original.preparation,{extensionDirectory:original.extension,expectedExtensionId:original.extensionId,profileIdentity:identity});original.preparationSha256=prep.sha256;
 const candidate=join(root,'normal-vite-output');await mkdir(candidate,{mode:0o700});
 const payloads={'popup.html':'<script type="module" src="popup.js"></script>','popup.js':'export const build="'+BASE_SOURCE.slice(0,7)+'";',
  'background.js':'export {};','content.js':'void 0;','inject.js':'void 0;',
  'native-swap/swap_core.js':'export const native=true;','native-swap/swap_core_bg.wasm':'fictional product wasm, never executed',
  'wasm/smirk_wasm.js':'export const fictional=true;','wasm/smirk_wasm_bg.wasm':'fictional wallet wasm, never initialized'};
 for(const [name,bytes]of Object.entries(payloads))await put(join(candidate,name),bytes);
 await put(join(candidate,'manifest.json'),{manifest_version:3,name:'Fictional normal product artifact',version:'0.3.2',background:{service_worker:'background.js',type:'module'}});
 const native={nativeInputsDigest32:hash('fictional inputs'),productWasmDigest32:hash(payloads['native-swap/swap_core_bg.wasm']),
  productGlueDigest32:hash('fictional original glue'),walletWasmDigest32:hash(payloads['wasm/smirk_wasm_bg.wasm']),walletJavascriptDigest32:hash(payloads['wasm/smirk_wasm.js'])};
 await put(join(candidate,'native-swap/provenance.json'),{schema:1,selector:'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse',bindingsVersion:'0.2.121',
  clientSourceCommit40:BASE_SOURCE,buildSourceCommit:'3'.repeat(40),sourceManifestSha256:native.nativeInputsDigest32,moduleSha256:native.productGlueDigest32,wasmSha256:native.productWasmDigest32,
  bundledModuleSha256:hash(payloads['native-swap/swap_core.js']),bundledJavaScript:[{fileName:'native-swap/swap_core.js',sha256:hash(payloads['native-swap/swap_core.js'])},{fileName:'popup.js',sha256:hash(payloads['popup.js'])}],financialActivation:false});
 const old=await inventory(original.extension),next=await inventory(candidate),group=await goneChild();
 const processReceipt=await put(join(root,'process.json'),{schema:1,kind:'retained-funding-browser-process',pid:group,processGroup:group,uid:process.getuid(),startKind:'linux-proc-start-ticks',start:'1',reviewedExecutableSha256:hash('modeled browser image'),financialAuthority:false});
 const retirement=await put(join(root,'retirement.json'),{schema:1,kind:'retained-funding-browser-retirement',processGroup:group,directChildTerminal:true,groupAbsent:true,cdpDisconnected:true,callbackTerminal:true,originalProfileRetained:true,normalExit:true,terminal:true,retirementErrors:0,signals:[],executableSha256:hash('modeled browser image')});
 const build=await put(join(root,'standard-build.json'),{schema:1,kind:'standard-vite-browser-qualification-build',sourceCommit:BASE_SOURCE,sourceTree:TREE,
  command:['node','scripts/build-workspaces.mjs','chrome'],artifactDirectory:candidate,artifactSha256:next.sha256,nativeProvenanceSha256:hash(next.bytes.get('native-swap/provenance.json')),
  nodeSha256:hash('modeled node'),installedDependenciesSha256:hash('modeled dependencies'),workspaceOutputsSha256:hash('modeled compiled outputs'),packageLockSha256:hash(execFileSync('/usr/bin/git',['-C',ROOT,'show',BASE_SOURCE+':package-lock.json'])),
  cleanBefore:true,cleanAfter:true,fixtureProjection:false,compilerOverrides:false,financialAuthority:false});
 const id='a'.repeat(32),review={schema:1,kind:'original-alice-ordinary-artifact-placement',operationId:id,reviewedAt:Date.now()-1000,validUntil:Date.now()+60000,
  codeBaseCommit:BASE_SOURCE,sourceInputs:{},runtime:{nodePath:process.execPath,nodeVersion:process.version,nodeSha256:hash('modeled runtime')},
  out:join(base,'ordinary-placement/runs',id),profileIdentity:identity,oldArtifactSha256:old.sha256,newArtifactSha256:next.sha256,candidateDirectory:candidate,
  candidateClientCommit:BASE_SOURCE,native,evidence:{kind:'standard-vite-browser-qualification-v1',buildReceipt:build},process:processReceipt,retirement,financialAuthority:false};
 // Only fixed paths/selection are projected into a disposable namespace. The actual private
 // validation, owner, copy, rename, state, intent and readback bodies below are unchanged.
 const projected=raw.replace("import {ordinaryArtifactPlacementSelection} from './ordinary-artifact-placement-selection.mjs';",'const ordinaryArtifactPlacementSelection=null;')
  .replace('const OWNER_URL=import.meta.url;','const OWNER_URL='+JSON.stringify(new URL('../../packages/e2e/scripts/ordinary-artifact-placement.mjs',import.meta.url).href)+';')
  .replace("const BASE='/home/jw/Build/smirk-first-native-r6-case-20261027';",'const BASE='+JSON.stringify(base)+';')
  .replaceAll(".startsWith('/home/jw/Build/')",".startsWith("+JSON.stringify(root+'/')+")")
  .replace(/const ORIGINAL=Object\.freeze\(\{[\s\S]*?preparationSha256:'[0-9a-f]+'\}\);/,'const ORIGINAL=Object.freeze('+JSON.stringify(original)+');')
  +'\nexport {prepare,execute,state,retirement,nativeGraph,evidence,classify,reviewShape,groupAbsent,source,SOURCE_FILES};';
 const mod=await import('data:text/javascript;base64,'+Buffer.from(projected.replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')).toString('base64'));
 const close=()=>rm(root,{recursive:true,force:true});
 return {root,base,original,h,review,mod,projected,old,next,close,lock:join(original.ownerDirectory,'recovery-owner.lock')};
 }catch(error){await rm(root,{recursive:true,force:true});throw error;}
}
function scrub(error){if(typeof error?.stack==='string')error.stack=error.stack.replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'disposable-placement-module');for(const nested of error?.errors??[])scrub(nested);if(error?.actual instanceof Error)scrub(error.actual);}
async function using(work){let f;try{f=await fixture();return await work(f);}catch(error){scrub(error);throw error;}finally{await f?.close();}}
async function prepare(f,mode='--place'){return f.mod.prepare(f.review,hash(canonical(f.review)),BASE_SOURCE,f.h,mode);}
async function expectCause(work,cause){await assert.rejects(work,error=>error.cause===cause||error.errors?.some(e=>e.cause===cause));}

test('explicit NULL selection refuses the actual CLI body before nonexistent review/profile reads',async t=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),'smirk-placement-closed-')));t.after(()=>rm(root,{recursive:true,force:true}));
 const entry=join(root,'closed-owner.mjs');
 await writeFile(entry,raw.replace("import {ordinaryArtifactPlacementSelection} from './ordinary-artifact-placement-selection.mjs';",'const ordinaryArtifactPlacementSelection=null;'),{mode:0o600});
 const result=spawnSync(process.execPath,[entry,'--place','--review','/not-present/review.json','--expect-review','1'.repeat(64)],{encoding:'utf8',env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME}});
 assert.equal(result.status,1);assert.equal(JSON.parse(result.stderr).cause,'placement_source_closed');assert.equal(result.stdout,'');
});
test('actual entry refuses Node flags before NULL selection',()=>{
 const result=spawnSync(process.execPath,['--trace-warnings',ENTRY,'--place','--review','/not-present/review.json','--expect-review','1'.repeat(64)],{encoding:'utf8',env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME}});
 assert.equal(JSON.parse(result.stderr).cause,'placement_node_arguments');
});
test('normal Vite evidence needs no staged cohort or signature hardware',()=>using(async f=>{
 const token=await prepare(f);const before=await readFile(join(f.original.profile,'private-sentinel'));const result=await f.mod.execute(token,async()=>{});
 assert.equal(result.mode,'standard-vite-browser-qualification-v1');assert.equal(result.signaturesVerifiedByPlacement,false);assert.equal(result.recordingAuthorized,false);
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.next.sha256);assert.equal((await f.h.inventory(result.backup)).sha256,f.old.sha256);
 assert.deepEqual(await readFile(join(f.original.profile,'private-sentinel')),before);assert.equal(await present(f.lock),false);
 assert.equal(result.actualRuntimeIdentityVerified,false);assert.equal(result.profileContentsRead,false);
}));
async function privateAssembly(f,change=()=>{}){
 const directory=f.review.candidateDirectory,path=join(directory,'native-swap/provenance.json');
 const p=JSON.parse(await readFile(path)),fingerprint=hash('fictional restricted Alice');
 const source={nativeInputsDigest32:f.review.native.nativeInputsDigest32,productGlueDigest32:f.review.native.productGlueDigest32,
  productWasmDigest32:f.review.native.productWasmDigest32,walletWasmDigest32:f.review.native.walletWasmDigest32};
 const grant={schema:1,kind:'private-chrome-p8-reverse-requester',wallet:'alice',walletFingerprint:fingerprint,
  initial:{schema:1,surface:'browser',purpose:'ordinary-reverse-requester',extensionId:f.original.extensionId,source},
  historical:{schema:1,surface:'browser',purpose:'historical-reverse-requester',extensionId:f.original.extensionId,source}};
 const candidateEvidence=await put(join(f.root,'private-grant.json'),grant);
 const admission={schema:1,selector:p.selector,bindingsVersion:p.bindingsVersion,buildSourceCommit:BASE_SOURCE,
  sourceManifest:{sha256:source.nativeInputsDigest32},moduleSha256:source.productGlueDigest32,wasmSha256:source.productWasmDigest32,
  qualification:{sha256:hash('fictional qualification')}};
 const nativeAdmission=await put(join(f.root,'private-native.json'),admission);
 Object.assign(p,{buildSourceCommit:BASE_SOURCE,admissionSha256:nativeAdmission.sha256,qualificationSha256:admission.qualification.sha256,
  privateChrome:true,candidateEnabled:true,releaseQualified:false,candidateEvidenceSha256:candidateEvidence.sha256,
  privateWalletFingerprint:fingerprint,privateExtensionId:f.original.extensionId,selectedRoles:['ordinary-reverse-requester','historical-reverse-requester']});
 await writeFile(path,JSON.stringify(p),{mode:0o600});f.next=await f.h.inventory(directory);f.review.newArtifactSha256=f.next.sha256;
 const assemblyLog=await put(join(f.root,'private-assembly.log'),'fictional actual assembly log');
 const terminal={schema:1,kind:'actual-protected-q1-frontend-assembly-terminal',exitCode:0,sourceCommit:BASE_SOURCE,sourceTree:TREE,
  sourceProtectedQualified:true,nativeBuildSourceCommit:BASE_SOURCE,nativeAdmissionSha256:nativeAdmission.sha256,
  candidateEvidenceSha256:candidateEvidence.sha256,log:assemblyLog,financialActivation:false,linuxProfileBrowserOrCustodyAction:false};
 const result={schema:1,kind:'q1-actual-protected-private-chrome-assembly-result',status:'protected-source-assembly-passed-runtime-admission-held',
  sourceCommit:BASE_SOURCE,sourceTree:TREE,sourceProtectedQualified:true,sourceClean:true,artifactDirectory:join(f.root,'producer-path-distinct-from-destination'),
  artifactSha256:f.next.sha256,files:f.next.files,provenance:{sha256:hash(f.next.bytes.get('native-swap/provenance.json'))},
  nativeRebuilt:false,nativeArtifactsUnchanged:true,profileOrCustodyRead:false,financialActivation:false,releaseQualified:false,
  nativeBuildSourceCommit:BASE_SOURCE,nativeAdmissionSha256:nativeAdmission.sha256,candidateEvidenceSha256:candidateEvidence.sha256,
  expectedWalletFingerprint:fingerprint,expectedExtensionId:f.original.extensionId};
 change({result,terminal,admission,grant});
 const assemblyTerminal=await put(join(f.root,'private-terminal.json'),terminal);result.terminalReceipt=assemblyTerminal;
 const assemblyResult=await put(join(f.root,'private-result.json'),result);
 f.review.evidence={kind:'protected-private-chrome-assembly-v1',assemblyResult,assemblyTerminal,assemblyLog,nativeAdmission,candidateEvidence};
}
test('true private assembly evidence keeps separate producer path and cannot grant wallet or recording authority',()=>using(async f=>{
 await privateAssembly(f);const before=await readFile(join(f.original.profile,'private-sentinel'));
 const token=await prepare(f),result=await f.mod.execute(token,async()=>{});
 assert.equal(result.mode,'protected-private-chrome-assembly-v1');assert.equal(result.proof.clientSourceCommit,BASE_SOURCE);
 assert.equal(result.financialAuthority,false);assert.equal(result.recordingAuthorized,false);assert.equal(result.proof.signedCandidate,false);
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.next.sha256);assert.deepEqual(await readFile(join(f.original.profile,'private-sentinel')),before);
}));
for(const [name,mutate,cause]of [
 ['foreign frontend source',({result})=>{result.sourceCommit='9'.repeat(40);},'placement_private_assembly_binding'],
 ['mismatched native source',({result,terminal})=>{result.nativeBuildSourceCommit=terminal.nativeBuildSourceCommit='9'.repeat(40);},'placement_private_native_binding'],
 ['changed full artifact inventory',({result})=>{result.files=result.files.slice(1);},'placement_private_assembly_binding'],
 ['failed actual assembly terminal',({terminal})=>{terminal.exitCode=1;},'placement_private_terminal_binding'],
 ['different assembly log digest',({terminal})=>{terminal.log={...terminal.log,sha256:'9'.repeat(64)};},'placement_private_terminal_binding'],
 ['foreign restricted wallet fingerprint',({result})=>{result.expectedWalletFingerprint='9'.repeat(64);},'placement_private_cohort_binding'],
])test('private placement refuses '+name+' before ownership',()=>using(async f=>{
 await privateAssembly(f,mutate);await expectCause(()=>prepare(f),cause);assert.equal(await present(f.lock),false);
}));

test('prepared token cannot be forged or replayed',()=>using(async f=>{
 await expectCause(()=>f.mod.execute({},async()=>{}),'placement_preparation_capability');
 const token=await prepare(f);await f.mod.execute(token,async()=>{});await expectCause(()=>f.mod.execute(token,async()=>{}),'placement_preparation_capability');
}));
test('changed or missing candidate payload refuses before owner acquisition',()=>using(async f=>{
 await unlink(join(f.review.candidateDirectory,'inject.js'));await expectCause(()=>prepare(f),'placement_candidate_graph_changed');assert.equal(await present(f.lock),false);
}));
test('native wallet payload mismatch refuses even under self-consistent full inventory',()=>using(async f=>{
 await writeFile(join(f.review.candidateDirectory,'wasm/smirk_wasm_bg.wasm'),'wrong wallet',{mode:0o600});
 f.review.newArtifactSha256=(await f.h.inventory(f.review.candidateDirectory)).sha256;
 await expectCause(()=>prepare(f),'placement_native_payload_changed');assert.equal(await present(f.lock),false);
}));
test('manifest key substitution refuses before owner',()=>using(async f=>{
 const path=join(f.review.candidateDirectory,'manifest.json'),manifest=JSON.parse(await readFile(path));manifest.key='not-an-identity-workaround';
 await writeFile(path,JSON.stringify(manifest),{mode:0o600});f.review.newArtifactSha256=(await f.h.inventory(f.review.candidateDirectory)).sha256;
 await expectCause(()=>prepare(f),'placement_normal_chrome_manifest');assert.equal(await present(f.lock),false);
}));
test('expired review cannot start an intent or move an artifact',()=>using(async f=>{
 const token=await prepare(f);f.review.validUntil=Date.now()-1;
 await expectCause(()=>f.mod.execute(token,async()=>{}),'placement_admission_expired');
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);assert.equal(await present(f.review.out),false);assert.equal(await present(f.lock),false);
}));
for(const flag of ['terminal','groupAbsent','callbackTerminal','cdpDisconnected','normalExit','originalProfileRetained']){
 test('unqualified retirement '+flag+' refuses before owner',()=>using(async f=>{
  const r=JSON.parse(await readFile(f.review.retirement.path));r[flag]=false;await writeFile(f.review.retirement.path,JSON.stringify(r),{mode:0o600});f.review.retirement.sha256=hash(await readFile(f.review.retirement.path));
  await expectCause(()=>prepare(f),'placement_retirement_unqualified');assert.equal(await present(f.lock),false);
 }));
}
test('profile lock is observed only and never removed',()=>using(async f=>{
 const path=join(f.original.profile,'SingletonLock');await symlink('fictional-live-lock',path);
 await expectCause(()=>prepare(f),'placement_profile_lock_present');assert((await lstat(path)).isSymbolicLink());assert.equal(await present(f.lock),false);
}));
test('existing cooperative owner is never replaced or removed',()=>using(async f=>{
 const token=await prepare(f);await put(f.lock,'other retained owner');await assert.rejects(()=>f.mod.execute(token,async()=>{}));
 assert.equal((await readFile(f.lock)).toString(),'other retained owner');assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);
}));
for(const occupied of ['empty','nonempty']){
 test('existing '+occupied+' backup destination refuses without replacement',()=>using(async f=>{
  const token=await prepare(f),backup=f.original.extension+'.pre-ordinary-'+f.review.operationId;let calls=0;
  await assert.rejects(()=>f.mod.execute(token,async()=>{if(++calls===2){await mkdir(backup,{mode:0o700});if(occupied==='nonempty')await put(join(backup,'sentinel'),'existing destination');}}));
  assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);assert(await present(backup));assert.equal(await present(f.lock),true);
  if(occupied==='nonempty')assert.equal((await readFile(join(backup,'sentinel'))).toString(),'existing destination');
 }));
}
test('interruption after retaining old graph keeps exact backup, next graph, intent and owner',()=>using(async f=>{
 const token=await prepare(f);let calls=0;
 await assert.rejects(()=>f.mod.execute(token,async()=>{if(++calls===3)throw Error('fictional stop before second transition');}));
 const observed=await f.mod.state(f.review,f.h);assert.equal(observed.phase,'old-retained');assert.equal(await present(f.original.extension),false);
 assert.equal(observed.old.sha256,f.old.sha256);assert.equal(observed.prepared.sha256,f.next.sha256);assert(await present(join(f.review.out,'intent.json')));assert(await present(f.lock));
}));
test('same-intent continuation after modeled independent marker recovery does not recheck old expiry',()=>using(async f=>{
 const token=await prepare(f);let calls=0;
 await assert.rejects(()=>f.mod.execute(token,async()=>{if(++calls===3)throw Error('fictional stop');}));
 // Disposable fixture only: model a separate exact independently approved marker recovery.
 await unlink(f.lock);
 const realNow=Date.now;Date.now=()=>f.review.validUntil+1000;
 try{
  const next=await prepare(f,'--resume');const result=await f.mod.execute(next,async()=>{});
  assert.equal(result.newArtifactSha256,f.next.sha256);assert.equal(await present(f.lock),false);
 }finally{Date.now=realNow;}
}));
test('changed candidate after preflight retains old graph and intent rather than installing changed bytes',()=>using(async f=>{
 const token=await prepare(f);await writeFile(join(f.review.candidateDirectory,'inject.js'),'changed',{mode:0o600});
 await expectCause(()=>f.mod.execute(token,async()=>{}),'placement_candidate_changed_before_transition');
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);assert(await present(f.lock));
}));
test('source/reference refusal before final completion retains installed graph and old graph',()=>using(async f=>{
 const token=await prepare(f);let calls=0;
 await assert.rejects(()=>f.mod.execute(token,async()=>{if(++calls===4)throw Error('modeled source drift');}));
 const observed=await f.mod.state(f.review,f.h);assert.equal(observed.phase,'installed');assert.equal(observed.old.sha256,f.old.sha256);
 assert.equal(await present(join(f.review.out,'completion.json')),false);assert(await present(f.lock));
}));
test('unknown and malformed graph combinations refuse without normalization',()=>using(async f=>{
 await mkdir(f.original.extension+'.next-ordinary-'+f.review.operationId,{mode:0o700});
 await expectCause(()=>prepare(f),'placement_interrupted_graph_unknown');assert.equal(await present(f.lock),false);
}));
test('duplicate metadata keys remain refused by existing strict decoder',()=>using(async f=>{
 const r=await readFile(f.review.evidence.buildReceipt.path);await writeFile(f.review.evidence.buildReceipt.path,Buffer.from('{"schema":1,"schema":1}'),{mode:0o600});
 f.review.evidence.buildReceipt.sha256=hash(await readFile(f.review.evidence.buildReceipt.path));await assert.rejects(()=>prepare(f));
 assert.equal(await present(f.lock),false);assert(r.length>0);
}));
function zip(files){
 const locals=[],centrals=[];let offset=0;
 for(const [name,value]of Object.entries(files).sort(([a],[b])=>a.localeCompare(b))){
  const n=Buffer.from(name),b=Buffer.from(value),crc=crc32(b),local=Buffer.alloc(30),central=Buffer.alloc(46);
  local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt32LE(crc,14);local.writeUInt32LE(b.length,18);local.writeUInt32LE(b.length,22);local.writeUInt16LE(n.length,26);
  central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt32LE(crc,16);central.writeUInt32LE(b.length,20);central.writeUInt32LE(b.length,24);central.writeUInt16LE(n.length,28);central.writeUInt32LE((0o100600<<16)>>>0,38);central.writeUInt32LE(offset,42);
  locals.push(local,n,b);centrals.push(central,n);offset+=local.length+n.length+b.length;
 }
 const directory=Buffer.concat(centrals),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...locals,directory,end]);
}
async function staged(f){
 const staged=join(f.root,'smirk-release/v0.3.2-run-123/staged');await mkdir(staged,{recursive:true,mode:0o700});
 const wrapper='6'.repeat(40),source=BASE_SOURCE,base='5'.repeat(40);
 const provenancePath=join(f.review.candidateDirectory,'native-swap/provenance.json'),provenance={...publicProvenance(wrapper),...JSON.parse(await readFile(provenancePath)),clientSourceCommit40:wrapper,buildSourceCommit:wrapper,walletWasmSha256:f.review.native.walletWasmDigest32,walletJavascriptSha256:f.review.native.walletJavascriptDigest32};await writeFile(provenancePath,JSON.stringify(provenance),{mode:0o600});
 f.review.candidateClientCommit=wrapper;f.next=await f.h.inventory(f.review.candidateDirectory);f.review.newArtifactSha256=f.next.sha256;
 const files=Object.fromEntries([...f.next.bytes].map(([name,b])=>[name,b]));
 const chrome=await put(join(staged,'smirk-wallet-chrome-v0.3.2.zip'),zip(files));
 await put(join(staged,'PUBLIC-NATIVE-PROVENANCE-chrome.json'),files['native-swap/provenance.json']);
 files['manifest.json']=Buffer.from(JSON.stringify({manifest_version:3,version:'0.3.2',name:'Firefox fixture'}));
 files['popup.js']=Buffer.from('export const build="fictional Firefox variant";');
 const firefoxProvenance={...provenance,bundledJavaScript:provenance.bundledJavaScript.map(row=>row.fileName==='popup.js'?{...row,sha256:hash(files['popup.js'])}:row)};
 files['native-swap/provenance.json']=Buffer.from(JSON.stringify(firefoxProvenance));
 const firefox=await put(join(staged,'smirk-wallet-firefox-v0.3.2.zip'),zip(files));
 await put(join(staged,'PUBLIC-NATIVE-PROVENANCE-firefox.json'),files['native-swap/provenance.json']);
 await put(join(staged,'smirk-wallet-source-v0.3.2.zip'),'fictional source archive');
 await put(join(staged,'TOOLCHAIN-v0.3.2.txt'),'# commit: '+wrapper+'\n');
 for(const [platform,names]of [['extension',['smirk-wallet-chrome-v0.3.2.zip','smirk-wallet-firefox-v0.3.2.zip','smirk-wallet-source-v0.3.2.zip','TOOLCHAIN-v0.3.2.txt']],['macos',['test.dmg','test.app.tar.gz']],['linux',['test.AppImage','test.deb']],['windows',['test-setup.exe','test-portable.exe','test-setup-unsigned.exe','test-portable-unsigned.exe']]]){
  const dir=platform==='extension'?staged:join(staged,platform);await mkdir(dir,{recursive:true,mode:0o700});
  for(const name of names){if(platform!=='extension')await put(join(dir,name),'fictional platform, never executed');}
  if(platform!=='extension')await put(join(dir,'PUBLIC-NATIVE-PROVENANCE.json'),provenance);
  recordArtifacts(dir,platform,'0.3.2',wrapper,TREE,{approvedSourceCommit:source,ingressBaseCommit:base});
 }
 const stagingReceipt=await put(join(staged,'STAGING-RECEIPT.json'),{schema:1,kind:'staged-smirk-schema2-candidate',version:'0.3.2',run:123,source,wrapper,sourceTree:TREE,ingressBaseCommit:base,state:'staged-and-provenance-verified',signaturesVerified:false,releaseQualified:false,published:false});
 const platformTrustEvidence=await put(join(f.root,'independent-trust-reference.json'),{fictionalPublicReference:true,realSignaturesVerified:false});
 f.review.evidence={kind:'staged-recording-candidate-v1',staged,run:'123',source,wrapper,chromeZipSha256:chrome.sha256,stagingReceipt,platformTrustEvidence};
 return {staged,chrome,firefox};
}
test('staged mode calls actual all-platform candidate and exact ZIP/full graph verifiers',()=>using(async f=>{
 await staged(f);const token=await prepare(f);const result=await f.mod.execute(token,async()=>{});
 assert.equal(result.proof.kind,'staged-recording-candidate-v1');assert.equal(result.proof.signaturesVerifiedByPlacement,false);assert.equal(result.recordingAuthorized,false);
}));
test('staged mode cannot borrow a partial platform cohort',()=>using(async f=>{
 const s=await staged(f);await unlink(join(s.staged,'windows/RELEASE-PROVENANCE-windows-v0.3.2.json'));
 await assert.rejects(()=>prepare(f));assert.equal(await present(f.lock),false);
}));
test('staged ZIP mismatch refuses even when candidate graph is self-consistent',()=>using(async f=>{
 await staged(f);await writeFile(join(f.review.candidateDirectory,'inject.js'),'changed candidate',{mode:0o600});f.review.newArtifactSha256=(await f.h.inventory(f.review.candidateDirectory)).sha256;
 await assert.rejects(()=>prepare(f));assert.equal(await present(f.lock),false);
}));
test('staging receipt wrong wrapper refuses before owner',()=>using(async f=>{
 await staged(f);const p=f.review.evidence.stagingReceipt.path,r=JSON.parse(await readFile(p));r.wrapper='9'.repeat(40);await writeFile(p,JSON.stringify(r),{mode:0o600});f.review.evidence.stagingReceipt.sha256=hash(await readFile(p));
 await expectCause(()=>prepare(f),'placement_staging_receipt_binding');assert.equal(await present(f.lock),false);
}));
for(const occupied of ['empty','nonempty']){
 test('existing '+occupied+' original destination after old retention is preserved',()=>using(async f=>{
  const token=await prepare(f);let calls=0;
  await assert.rejects(()=>f.mod.execute(token,async()=>{if(++calls===3){await mkdir(f.original.extension,{mode:0o700});if(occupied==='nonempty')await put(join(f.original.extension,'foreign'),'existing destination');}}));
  assert(await present(f.original.extension));assert.equal((await f.h.inventory(f.original.extension+'.pre-ordinary-'+f.review.operationId)).sha256,f.old.sha256);assert(await present(f.lock));
  if(occupied==='nonempty')assert.equal((await readFile(join(f.original.extension,'foreign'))).toString(),'existing destination');
 }));
 test('existing '+occupied+' preparation destination refuses without normalization',()=>using(async f=>{
  const token=await prepare(f),next=f.original.extension+'.next-ordinary-'+f.review.operationId;let calls=0;
  await assert.rejects(()=>f.mod.execute(token,async()=>{if(++calls===1){await mkdir(next,{mode:0o700});if(occupied==='nonempty')await put(join(next,'foreign'),'retained preparation');}}));
  assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);assert(await present(next));assert(await present(f.lock));
 }));
}
test('unknown cooperative owner release cannot produce a completion receipt',()=>using(async f=>{
 const acquire=f.h.acquire;f.h.acquire=async(...args)=>{const held=await acquire(...args);const release=async known=>{if(known)await writeFile(f.lock,'changed own marker',{mode:0o600});return held(known);};Object.defineProperty(release,'markerMetadata',{value:()=>held.markerMetadata()});return release;};
 const token=await prepare(f);await assert.rejects(()=>f.mod.execute(token,async()=>{}));
 assert(await present(join(f.review.out,'placement-readback.json')));assert.equal(await present(join(f.review.out,'completion.json')),false);assert(await present(f.lock));
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.next.sha256);
}));
test('changed retained intent refuses continuation without rewriting artifacts',()=>using(async f=>{
 const token=await prepare(f);let calls=0;
 await assert.rejects(()=>f.mod.execute(token,async()=>{if(++calls===3)throw Error('modeled interruption');}));
 await unlink(f.lock);const path=join(f.review.out,'intent.json'),intent=JSON.parse(await readFile(path));intent.newArtifactSha256=hash('wrong intent');await writeFile(path,canonical(intent)+'\n',{mode:0o600});
 const next=await prepare(f,'--resume');await expectCause(()=>f.mod.execute(next,async()=>{}),'placement_retained_intent_changed');
 assert.equal((await f.mod.state(f.review,f.h)).phase,'old-retained');assert(await present(f.lock));
}));
test('actual live owned group is refused by the OS observation',()=>using(async f=>{
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{detached:true,stdio:'ignore'});
 const done=new Promise(resolve=>child.once('close',resolve));
 try{await new Promise(resolve=>child.once('spawn',resolve));assert.throws(()=>f.mod.groupAbsent(child.pid),error=>error.cause==='placement_browser_group_present');}
 finally{process.kill(-child.pid,'SIGTERM');await done;}
 f.mod.groupAbsent(child.pid);
}));
test('candidate symlink is refused by the existing physical inventory before ownership',()=>using(async f=>{
 await unlink(join(f.review.candidateDirectory,'inject.js'));await symlink(join(f.original.profile,'private-sentinel'),join(f.review.candidateDirectory,'inject.js'));
 await assert.rejects(()=>prepare(f));assert.equal(await present(f.lock),false);
}));
test('standard build cannot substitute a different protected lockfile',()=>using(async f=>{
 const ref=f.review.evidence.buildReceipt,r=JSON.parse(await readFile(ref.path));r.packageLockSha256=hash('unrelated lockfile');await writeFile(ref.path,JSON.stringify(r),{mode:0o600});ref.sha256=hash(await readFile(ref.path));
 await expectCause(()=>prepare(f),'placement_standard_lock_changed');assert.equal(await present(f.lock),false);
}));
test('public receipt references cannot read private profile contents',()=>using(async f=>{
 const path=join(f.original.profile,'private-sentinel');f.review.process={path,sha256:hash(await readFile(path))};let requested=false;
 const read=f.h.read;f.h.read=async(...args)=>{if(args[0]===path)requested=true;return read(...args);};
 await expectCause(()=>prepare(f),'placement_public_reference_scope');assert.equal(requested,false);assert.equal(await present(f.lock),false);
}));
async function gateFixture(f){
 const fleet=join(f.root,'fixed-fleet');await mkdir(fleet,{mode:0o700});
 const fixed=['scripts/verify-protected-green-ssh.sh','scripts/lib/fleet_source_runtime.py','configs/operations/reviewed-phase-a-v1.json','configs/git-server/namespace-authority-v1.json'];
 for(const name of [...fixed,'tools/gitea-ssh-api/go.mod','tools/gitea-ssh-api/cmd/protectedstatus/main.go'])await put(join(fleet,name),'fictional tracked gate source '+name);
 await put(join(fleet,'.gitignore'),'tools/gitea-ssh-api/ignored.go\n__pycache__/\n*.pyc\n');
 const g=args=>execFileSync('/usr/bin/git',['-C',fleet,'-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false',...args],{env:{PATH:'/usr/bin:/bin',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'},stdio:['ignore','pipe','pipe']});
 g(['init','-q']);g(['add','.']);g(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','test: disposable gate source']);g(['remote','add','such-gitea','ssh://such-git@git.such.software:2222/such-gitea/such-fleet.git']);
 const commit=g(['rev-parse','HEAD']).toString().trim(),source=f.projected
  .replace(/const FLEET='[^']+';/,'const FLEET='+JSON.stringify(fleet)+';')
  .replace(/const FLEET_COMMIT='[a-f0-9]+';/,'const FLEET_COMMIT='+JSON.stringify(commit)+';')
  .replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')+'\nexport {fleetSource};';
 return {fleet,g,mod:await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))};
}
test('existing gate closure detects a tracked change hidden from Git status',()=>using(async f=>{
 const gate=await gateFixture(f);await gate.mod.fleetSource(f.h);
 await writeFile(join(gate.fleet,'scripts/verify-protected-green-ssh.sh'),'changed gate source',{mode:0o600});gate.g(['update-index','--assume-unchanged','scripts/verify-protected-green-ssh.sh']);
 assert.equal(gate.g(['status','--porcelain']).toString().trim(),'');
 await expectCause(()=>gate.mod.fleetSource(f.h),'placement_fleet_gate_bytes');
}));
test('existing gate closure rejects an ignored extra Go source',()=>using(async f=>{
 const gate=await gateFixture(f);await gate.mod.fleetSource(f.h);
 await put(join(gate.fleet,'tools/gitea-ssh-api/ignored.go'),'package shadow');
 assert.equal(gate.g(['status','--porcelain']).toString().trim(),'');
 await expectCause(()=>gate.mod.fleetSource(f.h),'placement_fleet_gate_inventory');
}));
for(const cached of ['scripts/lib/__pycache__','scripts/lib/fleet_source_runtime.pyc']){
 test('existing gate refuses ignored adjacent Python input '+cached,()=>using(async f=>{
  const gate=await gateFixture(f);await gate.mod.fleetSource(f.h);
  if(cached.endsWith('__pycache__'))await mkdir(join(gate.fleet,cached),{mode:0o700});else await put(join(gate.fleet,cached),'fictional bytecode, never executed');
  assert.equal(gate.g(['status','--porcelain']).toString().trim(),'');
  await expectCause(()=>gate.mod.fleetSource(f.h),'placement_fleet_python_cache_present');
  assert(await present(join(gate.fleet,cached)));
 }));
}
test('staged ZIP declared expansion is bounded before existing ZIP consumers',()=>using(async f=>{
 const s=await staged(f),bytes=await readFile(s.chrome.path);
 const end=bytes.length-22,central=bytes.readUInt32LE(end+16);
 bytes.writeUInt32LE(128*1024*1024+1,central+24);bytes.writeUInt32LE(128*1024*1024+1,bytes.readUInt32LE(central+42)+22);
 await writeFile(s.chrome.path,bytes,{mode:0o600});f.review.evidence.chromeZipSha256=hash(bytes);
 const {StageRefusal}=await import('../stage-collected-candidate.mjs');
 await assert.rejects(()=>prepare(f),StageRefusal);assert.equal(await present(f.lock),false);
}));
test('lease metadata is frozen public data from the actual acquired descriptor',()=>using(async f=>{
 const from=Date.now(),release=await f.h.acquire(f.original.ownerDirectory),until=Date.now(),value=await release.markerMetadata(),s=await lstat(f.lock);
 assert.equal(value.inode,String(s.ino));assert.equal(value.device,String(s.dev));assert.equal(value.uid,process.getuid());assert.equal(value.pid,process.pid);
 assert.equal(value.nlink,'1');assert.equal(value.rawSha256,hash(await readFile(f.lock)));assert(value.startedAt>=from&&value.startedAt<=until);assert(Object.isFrozen(value));
 assert.equal(Object.getOwnPropertyDescriptor(release,'markerMetadata').writable,false);
 await release(true);await assert.rejects(()=>release.markerMetadata());assert.equal(await present(f.lock),false);
}));
test('retained unknown lease closes metadata access without removing marker',()=>using(async f=>{
 const release=await f.h.acquire(f.original.ownerDirectory);await release.markerMetadata();await assert.rejects(()=>release(false));
 await assert.rejects(()=>release.markerMetadata());assert(await present(f.lock));
}));
test('lease metadata refuses hard links without clearing the acquired marker',()=>using(async f=>{
 const release=await f.h.acquire(f.original.ownerDirectory);await link(f.lock,join(f.root,'external-link'));
 await assert.rejects(()=>release.markerMetadata());await assert.rejects(()=>release(false));assert(await present(f.lock));assert(await present(join(f.root,'external-link')));
}));
test('same-byte later pathname marker is not attributed to the acquired descriptor',()=>using(async f=>{
 const release=await f.h.acquire(f.original.ownerDirectory),value=await release.markerMetadata(),raw=await readFile(f.lock);
 await rename(f.lock,join(f.root,'retained-acquired-marker'));await put(f.lock,raw);
 assert.notEqual(String((await lstat(f.lock)).ino),value.inode);await assert.rejects(()=>release.markerMetadata());await assert.rejects(()=>release(false));
 assert.deepEqual(await readFile(f.lock),raw);assert(await present(join(f.root,'retained-acquired-marker')));
}));
test('failure before attempt receipt leaves explicit unknown attribution and no graph effect',()=>using(async f=>{
 const acquire=f.h.acquire;f.h.acquire=async(...args)=>{const held=await acquire(...args);const release=known=>held(known);Object.defineProperty(release,'markerMetadata',{value:async()=>{throw Error('modeled descriptor observation failure');}});return release;};
 const token=await prepare(f);await assert.rejects(()=>f.mod.execute(token,async()=>{}));
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);assert.deepEqual(await readdir(join(f.review.out,'attempts')),[]);
 const names=await readdir(f.review.out),r=JSON.parse(await readFile(join(f.review.out,names.find(name=>name.startsWith('refusal-')))));
 assert.equal(r.attributionRecorded,false);assert.equal(r.attempt,null);assert(await present(f.lock));
}));
test('attributed attempt refuses a later foreign marker before any graph effect',()=>using(async f=>{
 const token=await prepare(f);let calls=0,foreign;
 await assert.rejects(()=>f.mod.execute(token,async()=>{if(++calls===1){foreign=await readFile(f.lock);await rename(f.lock,join(f.root,'retained-acquired-marker'));await put(f.lock,foreign);}}));
 const names=await readdir(join(f.review.out,'attempts'));assert.equal(names.length,1);
 const attempt=JSON.parse(await readFile(join(f.review.out,'attempts',names[0])));
 assert.notEqual(attempt.marker.inode,String((await lstat(f.lock)).ino));assert.equal(attempt.owner.pid,process.pid);assert.equal(attempt.marker.pid,attempt.owner.pid);
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);assert.equal(await present(f.original.extension+'.next-ordinary-'+f.review.operationId),false);
 assert.deepEqual(await readFile(f.lock),foreign);
}));
test('resumed attempt binds a real different owner and the original unchanged intent',()=>using(async f=>{
 const source=f.projected.replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)');
 const script="import{readFile}from'node:fs/promises';"
  +"const review="+JSON.stringify(f.review)+";"
  +"const mod=await import("+JSON.stringify('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))+");"
  +"const{fundingArtifactInventory:inventory,acquireFundingInspectionOwner:acquire}=await import("+JSON.stringify(new URL('../../packages/e2e/scripts/controlled-browser-funding-inspect.mjs',import.meta.url).href)+");"
  +"const{retainedFundingProfileIdentity:profile}=await import("+JSON.stringify(new URL('../../packages/e2e/scripts/controlled-browser-funding-browser.mjs',import.meta.url).href)+");"
  +"const{readFundingPublicInput:read}=await import("+JSON.stringify(new URL('../../packages/e2e/scripts/controlled-browser-funding-addon.mjs',import.meta.url).href)+");"
  +"const{strictStageJson:parse}=await import("+JSON.stringify(new URL('../stage-collected-candidate.mjs',import.meta.url).href)+");"
  +"const token=await mod.prepare(review,"+JSON.stringify(hash(canonical(f.review)))+","+JSON.stringify(BASE_SOURCE)+",{inventory,acquire,profile,read,parse},'--place');let calls=0;"
  +"try{await mod.execute(token,async()=>{if(++calls===3)throw Error('fixed fictional interruption');});process.exitCode=1;}catch{}";
 const path=join(f.root,'owned-placement-attempt-child.mjs');await put(path,script);
 const child=spawn(process.execPath,[path],{detached:true,stdio:'ignore'});
 await new Promise((yes,no)=>{child.once('error',no);child.once('close',code=>code===0?yes():no(Error('fictional placement child failed')));});
 f.mod.groupAbsent(child.pid);assert.equal((await f.mod.state(f.review,f.h)).phase,'old-retained');
 const before=await readdir(join(f.review.out,'attempts'));assert.equal(before.length,1);
 const first=JSON.parse(await readFile(join(f.review.out,'attempts',before[0])));
 assert.equal(first.owner.pid,child.pid);assert.equal(first.marker.pid,child.pid);const originalIntent=await readFile(join(f.review.out,'intent.json'));
 // Disposable fixture only: retain the first marker during modeled independent retirement.
 // Its allocated inode makes the next acquisition's inode comparison portable.
 await rename(f.lock,join(f.root,'retained-first-owner-marker'));const token=await prepare(f,'--resume'),result=await f.mod.execute(token,async()=>{});
 const all=await readdir(join(f.review.out,'attempts'));assert.equal(all.length,2);
 const second=JSON.parse(await readFile(result.attempt.path));assert.equal(second.owner.pid,process.pid);assert.notEqual(second.owner.pid,first.owner.pid);
 assert.notEqual(second.marker.inode,first.marker.inode);assert.equal(hash(await readFile(join(f.root,'retained-first-owner-marker'))),first.marker.rawSha256);assert.notEqual(second.attemptId,first.attemptId);
 assert.deepEqual(second.originalIntent,first.originalIntent);assert.equal(second.originalIntent.sha256,hash(originalIntent));assert.deepEqual(await readFile(join(f.review.out,'intent.json')),originalIntent);
}));
test('metadata pending during release cannot return a live descriptor attribution',()=>using(async f=>{
 const release=await f.h.acquire(f.original.ownerDirectory),metadata=release.markerMetadata(),retired=release(true);
 const [observed,closed]=await Promise.allSettled([metadata,retired]);assert.equal(observed.status,'rejected');assert.equal(closed.status,'fulfilled');
 assert.equal(await present(f.lock),false);
}));
test('new operation parent fsync failure precedes intent and every graph effect',()=>using(async f=>{
 const injected=f.projected.replace('async function syncDirectory(path){','async function syncDirectory(path){if(path==='+JSON.stringify(dirname(f.review.out))+')throw Object.assign(new Error("modeled output-parent fsync failure"),{code:"EIO"});')
  .replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)');
 const mod=await import('data:text/javascript;base64,'+Buffer.from(injected).toString('base64'));
 const token=await mod.prepare(f.review,hash(canonical(f.review)),BASE_SOURCE,f.h,'--place');
 await assert.rejects(()=>mod.execute(token,async()=>{}));
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);
 assert.equal(await present(f.original.extension+'.next-ordinary-'+f.review.operationId),false);
 assert.equal(await present(f.original.extension+'.pre-ordinary-'+f.review.operationId),false);
 assert.equal(await present(join(f.review.out,'intent.json')),false);assert.equal(await present(join(f.review.out,'attempts')),false);
 assert(await present(f.lock));const names=await readdir(f.review.out),r=JSON.parse(await readFile(join(f.review.out,names.find(name=>name.startsWith('refusal-')))));
 assert.equal(r.cause,'placement_io_eio');assert.equal(r.attributionRecorded,false);
}));

for(const fault of ['missing','wrong-variant','foreign-source','initial-authority'])test('staged public native '+fault+' refuses before placement ownership',()=>using(async f=>{
 const s=await staged(f),path=join(s.staged,'PUBLIC-NATIVE-PROVENANCE-chrome.json');
 if(fault==='missing')await unlink(path);
 else if(fault==='wrong-variant')await writeFile(path,await readFile(join(s.staged,'PUBLIC-NATIVE-PROVENANCE-firefox.json')));
 else {const value=JSON.parse(await readFile(path));if(fault==='foreign-source')value.clientSourceCommit40='9'.repeat(40);else value.publicRoles.initial=['requester'];await writeFile(path,JSON.stringify(value));}
 await assert.rejects(()=>prepare(f));assert.equal(await present(f.lock),false);
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);
}));


test('reviewed placement inputs bind actual clean HEAD after the protected code baseline',()=>using(async f=>{
 const root=join(f.root,'source');await mkdir(root,{mode:0o700});
 const env={PATH:process.env.PATH,HOME:process.env.HOME,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
 const git=(...args)=>execFileSync('/usr/bin/git',args,{cwd:root,env,stdio:['pipe','pipe','ignore']}).toString().trim();
 git('init','-q');git('config','user.name','Disposable source test');git('config','user.email','source-test@example.invalid');
 git('remote','add','such-gitea','ssh://such-git@git.such.software:2222/such-gitea/smirk-monorepo.git');
 for(const name of f.mod.SOURCE_FILES)await put(join(root,name),'synthetic source '+name+'\n');
 await put(join(root,'packages/e2e/scripts/ordinary-artifact-placement-selection.mjs'),'export const ordinaryArtifactPlacementSelection=null;\n');
 git('add','.');git('commit','-qm','test: protected source baseline');const baseline=git('rev-parse','HEAD');
 const owner='packages/e2e/scripts/ordinary-artifact-placement.mjs';
 await writeFile(join(root,owner),'synthetic independently reviewed owner correction\n',{mode:0o600});
 git('add','.');git('commit','-qm','test: reviewed owner correction');const head=git('rev-parse','HEAD');
 const projected=f.projected.replace("const ROOT=resolve(fileURLToPath(new URL('../../../',OWNER_URL)));",'const ROOT='+JSON.stringify(root)+';');
 const mod=await import('data:text/javascript;base64,'+Buffer.from(projected.replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')).toString('base64'));
 const node=await realpath(process.execPath),review={codeBaseCommit:baseline,sourceInputs:{},runtime:{nodePath:node,nodeVersion:process.version,nodeSha256:hash(await readFile(node))}};
 for(const name of f.mod.SOURCE_FILES)review.sourceInputs[name]=hash(await readFile(join(root,name)));
 assert.notEqual(head,baseline);assert.equal(await mod.source(review,f.h),head);
 const changed=structuredClone(review);changed.sourceInputs[owner]=hash('unreviewed source');
 await expectCause(()=>mod.source(changed,f.h),'placement_retained_source_changed');
 git('update-index','--skip-worktree',owner);await writeFile(join(root,owner),'hidden changed source\n',{mode:0o600});assert.equal(git('status','--porcelain'),'');
 await expectCause(()=>mod.source(review,f.h),'placement_retained_source_changed');
 git('update-index','--no-skip-worktree',owner);git('checkout','--',owner);
 await writeFile(join(root,owner),'new HEAD not covered by reviewed hashes\n',{mode:0o600});git('add','.');git('commit','-qm','test: unreviewed HEAD');
 await expectCause(()=>mod.source(review,f.h),'placement_retained_source_changed');
}));

test('Debian placement source proof verifies a retained signing key and exact approved graph',async()=>using(async f=>{
 const root=join(f.root,'proof-source');await mkdir(root,{mode:0o700});
 const env={PATH:'/usr/bin:/bin',HOME:process.env.HOME,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
 const git=(...args)=>execFileSync('/usr/bin/git',args,{cwd:root,env,stdio:['ignore','pipe','ignore']}).toString().trim();
 git('init','-q');git('config','user.name','Disposable source test');git('config','user.email','source-test@example.invalid');
 git('commit','--allow-empty','-qm','Candidate');const candidate=git('rev-parse','HEAD'),candidateTree=git('rev-parse',candidate+'^{tree}');
 git('commit','--allow-empty','-qm','Placement controller');const head=git('rev-parse','HEAD');
 git('update-ref','refs/remotes/such-gitea/main',head);
 const key=join(f.root,'fixture-signing-key');
 execFileSync('/usr/bin/ssh-keygen',['-q','-t','ed25519','-N','','-f',key],{stdio:'ignore'});
 const signer=await put(join(f.root,'fixture-signers'),'smirk-release-owner '+await readFile(key+'.pub','utf8'));
 const projected=f.projected.replace("const ROOT=resolve(fileURLToPath(new URL('../../../',OWNER_URL)));",'const ROOT='+JSON.stringify(root)+';')
  .replace(/const DEBIAN_SIGNERS='[^']+';/,'const DEBIAN_SIGNERS='+JSON.stringify(signer.path)+';')
  .replace(/const DEBIAN_SIGNERS_SHA='[a-f0-9]+';/,'const DEBIAN_SIGNERS_SHA='+JSON.stringify(signer.sha256)+';')
  +'\nexport {debianAssemblyProof};';
 const mod=await import('data:text/javascript;base64,'+Buffer.from(projected.replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')).toString('base64'));
 const kind='mac-verified-private-chrome-assembly-v1',assessment={path:join(f.root,'assessment.json'),sha256:hash('assessed')};
 const review={...f.review,candidateClientCommit:candidate,evidence:{kind,assessment}};
 const reviewSha256=hash(canonical(review)+'\n'),reviewPath=join(f.root,'review.json');
 const readback=commit=>`WAIVED target=such-gitea/smirk-monorepo branch=main commit=${commit} adapter=smirk_private_p8_qualification reason=campaign_required_status_disabled anchored=refs/remotes/such-gitea/main@${head}`;
 const row={schema:1,kind,operationId:review.operationId,reviewSha256,controllerCommit:head,candidateCommit:candidate,candidateTree,
  protectedHead:head,controllerReadback:readback(head),candidateReadback:readback(candidate),artifactSha256:review.newArtifactSha256,
  predecessorSha256:review.oldArtifactSha256,profileIdentitySha256:hash(canonical(review.profileIdentity)+'\n'),assessmentSha256:assessment.sha256,
  processSha256:review.process.sha256,retirementSha256:review.retirement.sha256,assemblyResultSha256:hash('assembly'),
  assemblyTerminalSha256:hash('terminal'),assemblyLogSha256:hash('retained on Mac'),nativeAdmissionSha256:hash('native'),
  candidateEvidenceSha256:hash('candidate'),observedAt:Date.now(),financialAuthority:false};
 const file=await put(reviewPath+'.source-proof.json',canonical(row)+'\n');
 execFileSync('/usr/bin/ssh-keygen',['-Y','sign','-f',key,'-n','smirk-debian-placement-v1',file.path],{stdio:'ignore'});
 assert.deepEqual(await mod.debianAssemblyProof(review,reviewPath,reviewSha256,head,f.h,'--check'),{row,sha256:file.sha256});
 await expectCause(()=>mod.debianAssemblyProof(review,reviewPath,hash('foreign review'),head,f.h,'--check'),'placement_debian_proof_binding');
 await writeFile(file.path,canonical({...row,assemblyLogSha256:hash('tampered digest')})+'\n',{mode:0o600});
 await expectCause(()=>mod.debianAssemblyProof(review,reviewPath,reviewSha256,head,f.h,'--check'),'placement_debian_proof_bad_signature');
}));

async function bobPlacement(f){
 const bob=join(f.base,'bob-vault-profile-r2'),alice=join(f.base,'alice-vault-profile-r1');
 await mkdir(bob,{mode:0o700});await mkdir(alice,{mode:0o700});
 const profileIdentity=await f.h.profile(bob),aliceIdentity=await f.h.profile(alice);
 const identityDigest=identity=>hash(canonical(identity)+'\n');
 const group=await goneChild();
 const oldProcess=JSON.parse(await readFile(f.review.process.path));
 const oldRetirement=JSON.parse(await readFile(f.review.retirement.path));
 const aliceProcess=await put(join(f.root,'alice-process.json'),{...oldProcess,pid:group,processGroup:group});
 const aliceRetirement=await put(join(f.root,'alice-retirement.json'),{...oldRetirement,processGroup:group});
 const nativeAdmissionSha256=hash('fictional Bob native admission'),candidateEvidenceSha256=hash('fictional Bob grant');
 const walletFingerprint=hash('fictional Bob'),artifact=join(f.review.candidateDirectory,'native-swap/provenance.json');
 const p=JSON.parse(await readFile(artifact));
 Object.assign(p,{privateChrome:true,candidateEnabled:true,releaseQualified:false,privateExtensionId:f.original.extensionId,
  privateWalletFingerprint:walletFingerprint,selectedRoles:['ordinary-reverse-requester','historical-reverse-requester'],
  candidateEvidenceSha256,admissionSha256:nativeAdmissionSha256,buildSourceCommit:BASE_SOURCE});
 await writeFile(artifact,JSON.stringify(p),{mode:0o600});
 const next=await f.h.inventory(f.review.candidateDirectory);
 const assessment=await put(join(f.root,'bob-quote.json'),{schema:1,kind:'deb-bob-minimum-btc-quote',fromRole:'bob',toRole:'stock',
  asset:'btc',principalAtoms:'100001',estimatedFeeAtoms:'156',recipientSha256:hash('fictional recipient'),locked:true,financialAuthority:false});
 const bobScope={profile:bob,candidateDirectory:f.review.candidateDirectory,candidateCommit:BASE_SOURCE,candidateGraph:next.sha256,
  predecessorGraph:f.review.oldArtifactSha256,profileSha256:identityDigest(profileIdentity),aliceProfileSha256:identityDigest(aliceIdentity),
  walletFingerprint,assessmentSha256:assessment.sha256,nativeAdmissionSha256,candidateEvidenceSha256};
 const source=f.projected.replace(/const BOB=Object\.freeze\(\{[\s\S]*?\n\}\);/,'const BOB=Object.freeze('+JSON.stringify(bobScope)+');')
  .replace('if(debian)need(processReceipt.uid===1000','if(debian)need(processReceipt.uid===process.getuid()')
  .replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)');
 const mod=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 const review={...f.review,kind:'original-bob-ordinary-artifact-placement',profileIdentity,newArtifactSha256:next.sha256,
  evidence:{kind:'mac-verified-bob-private-chrome-assembly-v1',assessment},
  alice:{profileIdentity:aliceIdentity,process:aliceProcess,retirement:aliceRetirement}};
 const proof={sha256:hash('fictional signed proof'),row:{assemblyResultSha256:hash('fictional Bob assembly'),
  nativeAdmissionSha256,candidateEvidenceSha256,candidateCommit:BASE_SOURCE,observedAt:Date.now()}};
 const token=()=>mod.prepare(review,hash(canonical(review)),BASE_SOURCE,f.h,'--place',proof);
 return {mod,review,token,bob,alice,next};
}

test('Bob placement retains exact Alice graph and refuses the cooperative owner or either profile marker',()=>using(async f=>{
 const b=await bobPlacement(f);
 b.mod.reviewShape(b.review,hash(canonical(b.review)));
 const wrong=structuredClone(b.review);wrong.kind='original-alice-ordinary-artifact-placement';
 assert.throws(()=>b.mod.reviewShape(wrong,hash(canonical(wrong))),error=>error.cause==='placement_review_scope');
 const lock=await f.h.acquire(f.original.ownerDirectory);
 await expectCause(b.token,'placement_bob_shared_owner_present');
 await lock(true);
 for(const profile of [b.alice,b.bob]){
  const file=join(profile,'SingletonLock');await put(file,'fictional browser singleton');
  await expectCause(b.token,'placement_profile_lock_present');await unlink(file);
 }
 assert.equal(await present(b.review.out),false);
 const result=await b.mod.execute(await b.token(),async()=>{});
 assert.equal(result.walletRole,'bob');assert.equal(result.aliceGraphRetained,true);assert.equal(result.bothProfilesQuiescent,true);
 assert.equal(result.originalPathRetained,true);assert.equal(result.financialAuthority,false);
 assert.equal((await f.h.inventory(result.backup)).sha256,f.old.sha256);
 assert.equal((await f.h.inventory(f.original.extension)).sha256,b.next.sha256);
 assert.equal(await present(f.lock),false);
}));

test('Bob placement checks newly occupied Alice profile under the shared lease before any graph change',()=>using(async f=>{
 const b=await bobPlacement(f),token=await b.token();
 await expectCause(()=>b.mod.execute(token,async()=>{
  assert.equal(await present(f.lock),true);
  await put(join(b.alice,'SingletonSocket'),'fictional late browser');
 }),'placement_profile_lock_present');
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);
 assert.equal(await present(f.original.extension+'.next-ordinary-'+b.review.operationId),false);
 assert.equal(await present(f.lock),true);
}));


test('Alice restoration admits only the preserved original backup after both exact role retirements',()=>using(async f=>{
 const b=await bobPlacement(f),operation='bc208e9f5a784f95bcd279fd429c5766';
 b.review.operationId=operation;b.review.out=join(f.base,'ordinary-placement/runs',operation);
 const placed=await b.mod.execute(await b.token(),async()=>{});
 const completion=join(b.review.out,'completion.json'),placement={path:completion,sha256:hash(await readFile(completion))};
 const {alice,...bobReview}=b.review;
 const restore={...bobReview,...alice,kind:'original-alice-ordinary-artifact-placement',
  operationId:'5'.repeat(32),out:join(f.base,'ordinary-placement/runs','5'.repeat(32)),
  oldArtifactSha256:b.next.sha256,newArtifactSha256:f.old.sha256,candidateDirectory:placed.backup,
  candidateClientCommit:'c46c775f52c873560883347e7340cf4066f455d0',
  evidence:{kind:'mac-verified-private-chrome-assembly-v1'},
  retiredBob:{profileIdentity:bobReview.profileIdentity,process:bobReview.process,retirement:bobReview.retirement,placement}};
 b.mod.reviewShape(restore,hash(canonical(restore)));
 await b.mod.retirement(restore,f.h);
 for(const profile of [b.alice,b.bob]){
  const occupied=join(profile,'SingletonSocket');await put(occupied,'fictional live browser');
  await expectCause(()=>b.mod.retirement(restore,f.h),'placement_profile_lock_present');await unlink(occupied);
 }
 assert.throws(()=>b.mod.reviewShape({...restore,candidateDirectory:f.review.candidateDirectory},hash(canonical(restore))),
  error=>error.cause==='placement_alice_restore_exact_profiles_and_graphs');
 await expectCause(()=>b.mod.retirement({...restore,retiredBob:{...restore.retiredBob,placement:{...placement,sha256:'6'.repeat(64)}}},f.h),'placement_reference_changed');
 assert.equal(await present(f.lock),false);
 assert.equal((await f.h.inventory(placed.backup)).sha256,f.old.sha256);
 assert.equal((await f.h.inventory(f.original.extension)).sha256,b.next.sha256);
}));

test('r5 Alice restoration binds the latest Bob placement and retired locked probe',()=>using(async f=>{
 const bobOp='6d325d97aa584086baaf4e25aa54965b',restoreOp='4654f283f6141d6367354ed8bc69960e';
 const r5={sourceCommit:'50f3e9263473dc37bf6535e9ef413cddc8b9387e',mode:'mac-verified-bob-private-chrome-assembly-v1',
  schema:1,kind:'ordinary-public-artifact-placement-complete',operationId:bobOp,walletRole:'bob',
  backup:f.original.extension+'.pre-ordinary-'+bobOp,
  oldArtifactSha256:'747cf6ea0edf1dab32cd2c9a5256fe2a3923033d91510439a0ee19ebe8b37dfd',
  newArtifactSha256:'f753d35fef4e890eabf409ebd15d59992af76074c7faa5327f8f1c41555ee8ee',
  expectedExtensionId:f.original.extensionId,oldGraphRetained:true,aliceGraphRetained:true,originalPathRetained:true,
  cooperativeOwnerReleased:true,bothProfilesQuiescent:true,financialAuthority:false};
 const placement=await put(join(f.base,'ordinary-placement/runs',bobOp,'completion.json'),r5);
 const lockedObservation=await put(join(f.base,'ordinary-placement/reviews',restoreOp+'.bob-locked.json'),{
  sourceCommit:'54e965f06469b63a67aa2ee521d945d85feda631',locked:true,retired:true,financialAuthority:false});
 const ownerPath=join(f.root,'bob-recovery-owner.lock');
 const source=f.projected.replace("'/home/jw/Build/smirk-p8-deb-20261121/bob-funded-owner/recovery-owner.lock'",JSON.stringify(ownerPath))
  .replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')
  +'\nexport {originalBobPlacement};';
 const mod=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 const row={operationId:restoreOp,retiredBob:{placement,lockedObservation}};
 await mod.originalBobPlacement(row,f.h);
 await expectCause(()=>mod.originalBobPlacement({...row,operationId:'1'.repeat(32)},f.h),'placement_alice_restore_original_bob_placement');
 const badCompletion=await put(join(f.root,'bob-wrong-source.json'),{...r5,sourceCommit:'1'.repeat(40)});
 await expectCause(()=>mod.originalBobPlacement({...row,retiredBob:{...row.retiredBob,placement:badCompletion}},f.h),'placement_alice_restore_r5_predecessor_source');
 const badRetirement=await put(join(f.root,'bob-not-retired.json'),{sourceCommit:'54e965f06469b63a67aa2ee521d945d85feda631',
  locked:true,retired:false,financialAuthority:false});
 await expectCause(()=>mod.originalBobPlacement({...row,retiredBob:{...row.retiredBob,lockedObservation:badRetirement}},f.h),'placement_alice_restore_r5_locked_observation');
 await put(ownerPath,'fictional Bob role owner');
 await expectCause(()=>mod.originalBobPlacement(row,f.h),'placement_alice_restore_bob_role_owner_present');
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);
}));

test('Alice history graph placement refuses a foreign graph or ordinary placement mode',()=>using(async f=>{
 const op='b0e2066face839b0daaad3560e0ce045';
 const draft={...f.review,operationId:op,out:join(f.base,'ordinary-placement/runs',op),
  evidence:{kind:'mac-verified-private-chrome-assembly-v1'},retiredBob:{profileIdentity:{},process:f.review.process,
   retirement:f.review.retirement,placement:f.review.process,lockedObservation:f.review.retirement}};
 assert.throws(()=>f.mod.reviewShape(draft,hash(canonical(draft))),error=>error.cause==='placement_alice_restore_exact_profiles_and_graphs');
 assert.throws(()=>f.mod.reviewShape({...draft,evidence:f.review.evidence},hash(canonical(draft))),
  error=>error.cause==='placement_alice_history_requires_original_profile');
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);
 assert.equal(await present(f.lock),false);
}));

test('Alice diagnostic placement refuses until the exact successor source and artifact are selected',()=>using(async f=>{
 const operationId='84537efb4f6d2629c6cd98835f014995';
 const draft={...f.review,operationId,out:join(f.base,'ordinary-placement/runs',operationId),
  evidence:{kind:'mac-verified-private-chrome-assembly-v1'},retiredBob:{profileIdentity:{},process:f.review.process,
   retirement:f.review.retirement,placement:f.review.process,lockedObservation:f.review.retirement}};
 const closed=f.projected.replace(/^const ALICE_DIAGNOSTIC=.*;$/m,'const ALICE_DIAGNOSTIC=null;')
  .replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)');
 const controller=await import('data:text/javascript;base64,'+Buffer.from(closed).toString('base64'));
 assert.throws(()=>controller.reviewShape(draft,hash(canonical(draft))),error=>error.cause==='placement_alice_diagnostic_source_closed');
 assert.throws(()=>f.mod.reviewShape(draft,hash(canonical(draft))),error=>[
  'placement_alice_diagnostic_source_closed','placement_alice_restore_exact_profiles_and_graphs',
 ].includes(error.cause));
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);
 assert.equal(await present(f.lock),false);
}));

test('Alice pre-Ready placement remains closed without an exact new graph',()=>using(async f=>{
 const operationId='5db9c8dd216c67897ea29d33624d8842';
 const draft={...f.review,operationId,out:join(f.base,'ordinary-placement/runs',operationId),
  evidence:{kind:'mac-verified-private-chrome-assembly-v1'},retiredBob:{profileIdentity:{},process:f.review.process,
   retirement:f.review.retirement,placement:f.review.process,lockedObservation:f.review.retirement}};
 const closed=f.projected.replace(/^const ALICE_PREREADY=.*;$/m,'const ALICE_PREREADY=null;')
  .replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)');
 const controller=await import('data:text/javascript;base64,'+Buffer.from(closed).toString('base64'));
 assert.throws(()=>controller.reviewShape(draft,hash(canonical(draft))),error=>error.cause==='placement_alice_preready_source_closed');
 assert.throws(()=>f.mod.reviewShape({...draft,evidence:f.review.evidence},hash(canonical(draft))),
  error=>error.cause==='placement_alice_history_requires_original_profile');
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);
 assert.equal(await present(f.lock),false);
}));

test('Alice pre-Ready predecessor checks durable completion and retains the previous graph',()=>using(async f=>{
 const oldOp='84537efb4f6d2629c6cd98835f014995';
 const receiptPath=join(f.base,'ordinary-placement/runs',oldOp,'completion.json');
 const backup=f.original.extension+'.pre-ordinary-'+oldOp;
 const oldGraph='9e6b3a059178964d394ac4e7644ce0506ca0a92d276da021fe52de799bdd3aba';
 const newGraph='d9830817c2d64a74cbf7ec17dbdc8e9a4a81cec1b2854d1df37f53de82b0ed7b';
 const completion={schema:1,kind:'ordinary-public-artifact-placement-complete',operationId:oldOp,
  sourceCommit:'458996eeacb19d406a96f82b735782bb3e1c6935',walletRole:'alice',backup,
  oldArtifactSha256:oldGraph,newArtifactSha256:newGraph,originalPathRetained:true,oldGraphRetained:true,
  priorAliceGraphRetained:true,olderAliceGraphRetained:true,bobGraphRetained:true,bothProfilesQuiescent:true,
  cooperativeOwnerReleased:true,financialAuthority:false};
 const bytes=Buffer.from(canonical(completion)+'\n');
 await put(receiptPath,bytes);
 const projected=f.projected.replace('1f1219ccddeb17151643513627e406e9938564ad030cf1dc7d9bb49fc4c95d97',hash(bytes))
  .replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')+'\nexport {originalAliceBeforePreready};';
 const {originalAliceBeforePreready}=await import('data:text/javascript;base64,'+Buffer.from(projected).toString('base64'));
 const h={...f.h,read:async path=>{assert.equal(path,receiptPath);return bytes;},
  inventory:async path=>{assert.equal(path,backup);return {sha256:oldGraph};}};
 await originalAliceBeforePreready(h);
 await expectCause(()=>originalAliceBeforePreready({...h,read:async()=>Buffer.from(canonical({...completion,bobGraphRetained:false})+'\n')}),
  'placement_reference_changed');
 await expectCause(()=>originalAliceBeforePreready({...h,inventory:async()=>({sha256:newGraph})}),
  'placement_alice_preready_previous_alice_graph_changed');
}));


test('Alice V5 cannot place a graph before exact artifact binding',()=>using(async f=>{
 const operationId='08568a14dd43b91e17f6abb8b38c9a7c';
 const draft={...f.review,operationId,out:join(f.base,'ordinary-placement/runs',operationId),
  evidence:{kind:'mac-verified-private-chrome-assembly-v1'},retiredBob:{profileIdentity:{},process:f.review.process,
   retirement:f.review.retirement,placement:f.review.process,lockedObservation:f.review.retirement}};
 const closed=f.projected.replace(/^const ALICE_V5=.*;$/m,'const ALICE_V5=null;')
  .replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)');
 const controller=await import('data:text/javascript;base64,'+Buffer.from(closed).toString('base64'));
 assert.throws(()=>controller.reviewShape(draft,hash(canonical(draft))),error=>error.cause==='placement_alice_v5_source_closed');
 assert.throws(()=>f.mod.reviewShape({...draft,evidence:f.review.evidence},hash(canonical(draft))),
  error=>error.cause==='placement_alice_history_requires_original_profile');
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);
 assert.equal(await present(f.lock),false);
}));

test('Alice V5 requires the original pre-Ready backup graph and R9 relock proof',()=>using(async f=>{
 const op='5db9c8dd216c67897ea29d33624d8842';
 const receiptPath=join(f.base,'ordinary-placement/runs',op,'completion.json');
 const backup=f.original.extension+'.pre-ordinary-'+op;
 const oldGraph='d9830817c2d64a74cbf7ec17dbdc8e9a4a81cec1b2854d1df37f53de82b0ed7b';
 const installed='547276be2118392cc5e325512ec758568f4dbfdaf90eca3bf00d99b0c4496456';
 const completion={schema:1,kind:'ordinary-public-artifact-placement-complete',operationId:op,
  sourceCommit:'49513f1e2487a3649b4f927ac4c0025113102db3',walletRole:'alice',backup,
  oldArtifactSha256:oldGraph,newArtifactSha256:installed,originalPathRetained:true,oldGraphRetained:true,
  priorAliceGraphRetained:true,olderAliceGraphRetained:true,diagnosticAliceGraphRetained:true,
  bobGraphRetained:true,bothProfilesQuiescent:true,cooperativeOwnerReleased:true,recordingAuthorized:false,financialAuthority:false};
 const runner={schema:1,kind:'alice-private-preready-runner-retired',
  sourceCommit:'473896615981535702196a824fdb649a288c95f4',artifactSha256:installed,
  profileIdentitySha256:'eff676f247f6c21288985b5c1b8ec7aa5eacab0ebf2787f927846e913081b76e',
  ownerReleased:true,relockQualified:true,financialAuthority:false};
 const bytes=value=>Buffer.from(canonical(value)+'\n');
 const body=bytes(completion),rel=bytes(runner),runnerPath=join(f.root,'runner.json');
 await put(receiptPath,body);
 const project=async record=>{
  const source=f.projected
   .replace('aa43b25541c83893d065880d8abf7da5a5aec1d33d11ee0aac63d3fb51ec60a6',hash(body))
   .replace('e6e50d2d7efafa93f365745b6347448080e466072359d0cdf52cf2824f216668',hash(record))
   .replace('/home/jw/Build/smirk-p8-deb-20261121/alice-native-preready-9/runner-retirement.json',runnerPath)
   .replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')+'\nexport {originalAliceBeforeV5};';
  return (await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))).originalAliceBeforeV5;
 };
 const handler=record=>({...f.h,read:async path=>{
  if(path===receiptPath)return body;
  assert.equal(path,runnerPath);return record;
 },inventory:async path=>{assert.equal(path,backup);return {sha256:oldGraph};}});
 const check=await project(rel);
 await check(handler(rel));
 await expectCause(()=>check({...handler(rel),inventory:async()=>({sha256:installed})}),
  'placement_alice_v5_previous_alice_graph_changed');
 const notRelocked=bytes({...runner,relockQualified:false});
 await expectCause(async()=>{const refuse=await project(notRelocked);await refuse(handler(notRelocked));},
  'placement_alice_v5_r9_relock');
}));


test('Alice final placement rejects unbound reviews and requires the original V5 completion and backup',()=>using(async f=>{
 const operationId='91f5f3a490853e39020c229676396d6c';
 const draft={...f.review,operationId,out:join(f.base,'ordinary-placement/runs',operationId),
  evidence:{kind:'mac-verified-private-chrome-assembly-v1'},retiredBob:{profileIdentity:{},process:f.review.process,
   retirement:f.review.retirement,placement:f.review.process,lockedObservation:f.review.retirement}};
 assert.throws(()=>f.mod.reviewShape(draft,hash(canonical(draft))));
 const oldOp='08568a14dd43b91e17f6abb8b38c9a7c';
 const receiptPath=join(f.base,'ordinary-placement/runs',oldOp,'completion.json');
 const backup=f.original.extension+'.pre-ordinary-'+oldOp;
 const before='547276be2118392cc5e325512ec758568f4dbfdaf90eca3bf00d99b0c4496456';
 const after='e318b0ae25cde7081a31cbd313f6fa1efa480473a5d71084e7c4065ca8d273df';
 const completion={schema:1,kind:'ordinary-public-artifact-placement-complete',operationId:oldOp,
  sourceCommit:'335a7f774f34b4da4ea06208bedfd4864ef6e28d',walletRole:'alice',backup,
  oldArtifactSha256:before,newArtifactSha256:after,originalPathRetained:true,oldGraphRetained:true,
  priorAliceGraphRetained:true,olderAliceGraphRetained:true,diagnosticAliceGraphRetained:true,prereadyAliceGraphRetained:true,
  bobGraphRetained:true,bothProfilesQuiescent:true,cooperativeOwnerReleased:true,recordingAuthorized:false,financialAuthority:false};
 const bytes=Buffer.from(canonical(completion)+'\n');
 await put(receiptPath,bytes);
 const source=f.projected.replace('e3e57ed90f28d34cb82b78b30c54b67b499991d9893a1f7e4c6caa939d77a900',hash(bytes))
  .replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')+'\nexport {originalAliceBeforeFinal};';
 const {originalAliceBeforeFinal}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 const h={...f.h,read:async path=>{assert.equal(path,receiptPath);return bytes;},
  inventory:async path=>{assert.equal(path,backup);return {sha256:before};}};
 await originalAliceBeforeFinal(h);
 await expectCause(()=>originalAliceBeforeFinal({...h,inventory:async()=>({sha256:after})}),
  'placement_alice_final_previous_alice_graph_changed');
 await expectCause(()=>originalAliceBeforeFinal({...h,read:async()=>Buffer.from(canonical({...completion,prereadyAliceGraphRetained:false})+'\n')}),
  'placement_reference_changed');
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);
 assert.equal(await present(f.lock),false);
}));

test('refreshed Bob requires both reviewed retirements and exactly the selected Alice predecessor',()=>using(async f=>{
 const op='9f8a64180060aa55702e723fcf9da2c7';
 const r9={process:{...f.review.process,sha256:hash('new Alice process')},retirement:{...f.review.retirement,sha256:hash('new Alice retirement')}};
 const draft={...f.review,operationId:op,kind:'original-bob-ordinary-artifact-placement',out:join(f.base,'ordinary-placement/runs',op),
  candidateClientCommit:'21f6d442525d6a378bca1e837f2a98c85632a72c',
  oldArtifactSha256:'c172d525ef4eb6f7ede4a116b9ed6c1d177d7c8a3e41897a8f729212df9d8ed2',
  newArtifactSha256:'aedd02d9abeaa0120f6fa98cafa850babefe1e24a6b55edc107c2aeddb6745c8',
  evidence:{kind:'mac-verified-bob-private-chrome-assembly-v1'},alice:{profileIdentity:f.review.profileIdentity,...r9}};
 const scoped=f.projected.replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')
  .replace('/home/jw/Build/smirk-p8-deb-20261121/bob-21f6d442-candidate/staged',f.review.candidateDirectory)
  .replace('d07cdda2e3333043381adc451face05ec041e503504eba166ea4508e41d97a47',hash(canonical(f.review.profileIdentity)+'\n'))
  .replace('eff676f247f6c21288985b5c1b8ec7aa5eacab0ebf2787f927846e913081b76e',hash(canonical(f.review.profileIdentity)+'\n'));
 const local=async admission=>import('data:text/javascript;base64,'+Buffer.from(scoped.replace(
  /^const BOB_HISTORY_ADMISSION=.*;$/m,'const BOB_HISTORY_ADMISSION='+JSON.stringify(admission)+';')).toString('base64'));
 const reviewSha=hash(canonical(draft));
 const closed=await local(null);
 assert.throws(()=>closed.reviewShape(draft,reviewSha),error=>error.cause==='placement_bob_history_closed');
 const exact={bob:{process:draft.process,retirement:draft.retirement},alice:r9};
 const r9Model=await local(exact);
 r9Model.reviewShape(draft,reviewSha);
 const stale={...draft,alice:{...draft.alice,retirement:{...r9.retirement,sha256:hash('earlier Alice retirement')}}};
 assert.throws(()=>r9Model.reviewShape(stale,reviewSha),error=>error.cause==='placement_bob_history_current_retirement');
 const oldAlice={...draft,oldArtifactSha256:'e318b0ae25cde7081a31cbd313f6fa1efa480473a5d71084e7c4065ca8d273df'};
 assert.throws(()=>r9Model.reviewShape(oldAlice,hash(canonical(oldAlice))),error=>error.cause==='placement_bob_exact_predecessor_candidate_profiles');
 assert.equal(await present(f.lock),false);
}));

test('refreshed Bob verifies the chained Alice completions and exact retained backups',()=>using(async f=>{
 const graph={
  final:'c172d525ef4eb6f7ede4a116b9ed6c1d177d7c8a3e41897a8f729212df9d8ed2',
  v5:'e318b0ae25cde7081a31cbd313f6fa1efa480473a5d71084e7c4065ca8d273df',
  preready:'547276be2118392cc5e325512ec758568f4dbfdaf90eca3bf00d99b0c4496456',
  diagnostic:'d9830817c2d64a74cbf7ec17dbdc8e9a4a81cec1b2854d1df37f53de82b0ed7b',
  history:'9e6b3a059178964d394ac4e7644ce0506ca0a92d276da021fe52de799bdd3aba',
  alice:'1261be386b059167e08141bafc628c3e692d19ebbd67336a9a11a72555dfcf44',
  bob:'f753d35fef4e890eabf409ebd15d59992af76074c7faa5327f8f1c41555ee8ee',
  priorBob:'747cf6ea0edf1dab32cd2c9a5256fe2a3923033d91510439a0ee19ebe8b37dfd',
 };
 const op={final:'91f5f3a490853e39020c229676396d6c',v5:'08568a14dd43b91e17f6abb8b38c9a7c',preready:'5db9c8dd216c67897ea29d33624d8842',diagnostic:'84537efb4f6d2629c6cd98835f014995',
  history:'b0e2066face839b0daaad3560e0ce045',alice:'4654f283f6141d6367354ed8bc69960e',bob:'6d325d97aa584086baaf4e25aa54965b'};
 const backup=key=>f.original.extension+'.pre-ordinary-'+key;
 const common={schema:1,kind:'ordinary-public-artifact-placement-complete',expectedExtensionId:f.original.extensionId,
  originalPathRetained:true,oldGraphRetained:true,bothProfilesQuiescent:true,cooperativeOwnerReleased:true,financialAuthority:false};
 const aliceMode={walletRole:'alice',mode:'mac-verified-private-chrome-assembly-v1',bobGraphRetained:true};
 const complete=async(id,source,before,after,extra)=>put(join(f.base,'ordinary-placement/runs',id,'completion.json'),{
  ...common,operationId:id,sourceCommit:source,oldArtifactSha256:before,newArtifactSha256:after,backup:backup(id),...extra});
 const three={...aliceMode,priorAliceGraphRetained:true,olderAliceGraphRetained:true,diagnosticAliceGraphRetained:true};
 const r9=await complete(op.preready,'49513f1e2487a3649b4f927ac4c0025113102db3',graph.diagnostic,graph.preready,three);
 const four={...three,prereadyAliceGraphRetained:true};
 const v5=await complete(op.v5,'335a7f774f34b4da4ea06208bedfd4864ef6e28d',graph.preready,graph.v5,four);
 const r8=await complete(op.diagnostic,'458996eeacb19d406a96f82b735782bb3e1c6935',graph.history,graph.diagnostic,
  {...aliceMode,priorAliceGraphRetained:true,olderAliceGraphRetained:true});
 const hist=await complete(op.history,'75cff0e4e2bb294f634e3105aed03bcc9698e21b',graph.alice,graph.history,{...aliceMode,priorAliceGraphRetained:true});
 const alice=await complete(op.alice,'1ccc0c1e74a3f25f0184be5e90d72c0cd6711d58',graph.bob,graph.alice,aliceMode);
 const bob=await complete(op.bob,'50f3e9263473dc37bf6535e9ef413cddc8b9387e',graph.priorBob,graph.bob,
  {walletRole:'bob',mode:'mac-verified-bob-private-chrome-assembly-v1',aliceGraphRetained:true});
 const final=await complete(op.final,'21f6d442525d6a378bca1e837f2a98c85632a72c',graph.v5,graph.final,
  {...four,v5AliceGraphRetained:true,recordingAuthorized:false});
 const owner=join(f.root,'bob-role-owner.lock');
 const source=f.projected.replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')
  .replace('aa43b25541c83893d065880d8abf7da5a5aec1d33d11ee0aac63d3fb51ec60a6',r9.sha256)
  .replace('e3e57ed90f28d34cb82b78b30c54b67b499991d9893a1f7e4c6caa939d77a900',v5.sha256)
  .replace('e958df5fbb46db9ea1a0968540782044ddb51db8edc6c2327303587bf16788bf',final.sha256)
  .replace('1f1219ccddeb17151643513627e406e9938564ad030cf1dc7d9bb49fc4c95d97',r8.sha256)
  .replace('6806b288b5fb746060c91ad24baff9efddf3f92fb6ea5848db14eaa14964d375',hist.sha256)
  .replace('d84c6f14a282d5a82cbc610e6ff83c6dfa3a3cabbf4a833ab268f7b92d2736f8',alice.sha256)
  .replace('61daae6cf2e228b815c26eb9df5f1215ae0964cccf76881e3d0dec1477b633ab',bob.sha256)
  .replace("'/home/jw/Build/smirk-p8-deb-20261121/bob-funded-owner/recovery-owner.lock'",JSON.stringify(owner))
  .replace("'/home/jw/Build/smirk-p8-deb-20261121/carol-xmr-quote-owner/recovery-owner.lock'",JSON.stringify(join(f.root,'carol-role-owner.lock')))
  +'\nexport {bobAfterAliceHistory};';
 const mod=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 const physical=new Map([[backup(op.preready),graph.diagnostic],[backup(op.diagnostic),graph.history],
  [backup(op.history),graph.alice],[backup(op.alice),graph.bob],[backup(op.bob),graph.priorBob],[backup(op.v5),graph.preready],[backup(op.final),graph.v5]]);
 const h={...f.h,inventory:async name=>({sha256:physical.get(name)})};
 await mod.bobAfterAliceHistory(h);
 physical.set(backup(op.final),graph.diagnostic);
 await expectCause(()=>mod.bobAfterAliceHistory(h),'placement_bob_history_retained_alice_graph_changed');
 physical.set(backup(op.final),graph.v5);
 physical.set(backup(op.v5),graph.history);
 await expectCause(()=>mod.bobAfterAliceHistory(h),'placement_bob_history_retained_alice_graph_changed');
 physical.set(backup(op.v5),graph.preready);
 physical.set(backup(op.preready),graph.history);
 await expectCause(()=>mod.bobAfterAliceHistory(h),'placement_bob_history_retained_alice_graph_changed');
 physical.set(backup(op.preready),graph.diagnostic);
 physical.set(backup(op.alice),graph.priorBob);
 await expectCause(()=>mod.bobAfterAliceHistory(h),'placement_alice_history_retained_bob_graph_changed');
 physical.set(backup(op.alice),graph.bob);
 await put(owner,'fictional Bob role owner');
 await expectCause(()=>mod.bobAfterAliceHistory(h),'placement_bob_history_role_owner_present');
 assert.equal((await f.h.inventory(f.original.extension)).sha256,f.old.sha256);
}));

test('refreshed Bob requires durable Alice broker cleanup and the exact restored broker',()=>using(async f=>{
 const capture=join(f.root,'alice-capture');
 const restored=await put(join(f.root,'alice-machine-runner.mjs'),'synthetic original broker');
 const receipt=await put(join(f.base,'ordinary-placement/reviews','9f8a64180060aa55702e723fcf9da2c7.alice-broker-cleanup.json'),{
  kind:'alice-original-broker-restored',originalRunnerRestored:true,captureRetained:true,
  fundingIntentPresent:false,credentialValuesIncluded:false,
 });
 const model=async digest=>{
  const source=f.projected.replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')
   .replace("'/home/jw/Build/smirk-p8-deb-20261121/lw-ac2dc5f5'",JSON.stringify(capture))
   .replace('/home/jw/Build/smirk-p8-deb-20261121/alice-machine-runner.mjs',restored.path)
   .replace('e839ea5013ac4fe07be2c1d9dc4b62f355749d011d789a02e4fc1fd66c64821a',digest)
   .replace('af3a878494ff9ec809e430eea6e394ba010bb4f396c163183bff1910155beca3',restored.sha256)
   +'\nexport {aliceBrokerRestored};';
  return import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
 };
 const mod=await model(receipt.sha256);
 await mod.aliceBrokerRestored(f.h);
 const prior=join(capture,'previous-alice-machine-runner.mjs');
 await put(prior,'interrupted restore fixture');
 await expectCause(()=>mod.aliceBrokerRestored(f.h),'placement_bob_history_prior_alice_broker_present');
 await rm(prior);
 await rm(restored.path);
 await put(restored.path,'different active broker');
 await expectCause(()=>mod.aliceBrokerRestored(f.h),'placement_reference_changed');
 await rm(receipt.path);
 const changed=await put(receipt.path,{kind:'alice-original-broker-restored',originalRunnerRestored:false});
 const different=await model(changed.sha256);
 await expectCause(()=>different.aliceBrokerRestored(f.h),'placement_bob_history_alice_broker_cleanup');
 assert.equal(await present(f.lock),false);
}));

test('fresh Alice return pins the staged graph and later Bob retirement',()=>using(async f=>{
 const op='b1c98ee4c4b25bfe90d5d0b0655b9a1a';
 const originalBobOperation='9f8a64180060aa55702e723fcf9da2c7';
 const candidateDirectory=join(f.root,'fresh-alice-stage');
 const candidate={client:'7'.repeat(40),graph:hash('fresh Alice staged graph'),nativeSource:'26969b54c61520c1a1e5c63393c3e1a2a196ab47',
  nativeAdmissionSha256:'d2e41d113a8314b678554217bc38db44b31e88cdde55112c3455320b5102962d',
  candidateEvidenceSha256:'0c38cf95cf000d97d3ab4c25e119c74b01e5399a94d816fc465cf7d61c7680f0'};
 const predecessor={path:join(f.base,'ordinary-placement/runs',originalBobOperation,'completion.json'),
  sha256:'8964c420a02fdad21bd6d89dfeccbed6a76bc138c145bc11b999db91c7584c9b'};
 const alice={process:{path:join(f.root,'alice-capture-owner.json'),sha256:hash('Alice capture')},
  retirement:{path:join(f.root,'alice-capture-retirement.json'),sha256:hash('Alice normal retirement')}};
 const bob={process:{path:join(f.root,'bob-capture-owner.json'),sha256:hash('Bob capture')},
  retirement:{path:join(f.root,'bob-capture-retirement.json'),sha256:hash('Bob normal retirement')}};
 const review={...f.review,...alice,operationId:op,out:join(f.base,'ordinary-placement/runs',op),
  candidateDirectory,candidateClientCommit:candidate.client,
  oldArtifactSha256:'aedd02d9abeaa0120f6fa98cafa850babefe1e24a6b55edc107c2aeddb6745c8',
  newArtifactSha256:candidate.graph,
  evidence:{kind:'mac-verified-private-chrome-assembly-v1'},
  retiredBob:{profileIdentity:f.review.profileIdentity,placement:predecessor,...bob}};
 const projected=f.projected.replaceAll('fileURLToPath(import.meta.url)','fileURLToPath(OWNER_URL)')
  .replace(/^const ALICE_AFTER_BOB_CANDIDATE=.*;$/m,'const ALICE_AFTER_BOB_CANDIDATE='+JSON.stringify(candidateDirectory)+';')
  .replace(/^const BOB_HISTORY_ADMISSION=.*;$/m,'const BOB_HISTORY_ADMISSION='+JSON.stringify({alice})+';')
  .replace('d07cdda2e3333043381adc451face05ec041e503504eba166ea4508e41d97a47',hash(canonical(f.review.profileIdentity)+'\n'))
  .replace('eff676f247f6c21288985b5c1b8ec7aa5eacab0ebf2787f927846e913081b76e',hash(canonical(f.review.profileIdentity)+'\n'));
 const local=async admission=>import('data:text/javascript;base64,'+Buffer.from(projected.replace(
  /^const ALICE_AFTER_BOB_ADMISSION=.*;$/m,'const ALICE_AFTER_BOB_ADMISSION='+JSON.stringify(admission)+';')).toString('base64'));
 function check(mod,row){return mod.reviewShape(row,hash(canonical(row)));}
 const closed=await local(null);
 assert.throws(()=>check(closed,review),error=>error.cause==='placement_alice_after_bob_closed');
 const selected=await local({candidate,bob});
 check(selected,review);
 for(const retiredBob of [
  {...review.retiredBob,placement:{...predecessor,sha256:hash('different placement')}},
  {...review.retiredBob,retirement:{...bob.retirement,sha256:hash('earlier Bob retirement')}},
 ])assert.throws(()=>check(selected,{...review,retiredBob}),error=>error.cause==='placement_alice_after_bob_exact_retirement');
 for(const drift of [{candidateDirectory:f.review.candidateDirectory},
  {candidateDirectory:f.original.extension+'.pre-ordinary-'+originalBobOperation},
  {newArtifactSha256:'c172d525ef4eb6f7ede4a116b9ed6c1d177d7c8a3e41897a8f729212df9d8ed2'}])
  assert.throws(()=>check(selected,{...review,...drift}),error=>error.cause==='placement_alice_after_bob_exact_profiles_and_graphs');
 const wrongNative=await local({candidate:{...candidate,nativeSource:'1'.repeat(40)},bob});
 assert.throws(()=>check(wrongNative,review),error=>error.cause==='placement_alice_after_bob_exact_profiles_and_graphs');
 assert.equal(await present(f.lock),false);
}));
