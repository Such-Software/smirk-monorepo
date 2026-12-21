/** Verify the staged public frontend, before it is archived or embedded. */
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {assertPublicReleaseEnvironment,inspectBuildIdentity} from './release-admission.mjs';
import {nativeReleaseBundleFiles,validatePortableNativeBundle} from './native-release-product.mjs';
import {lstatSync, readFileSync, realpathSync} from 'node:fs';
import {resolve, join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const need=(ok,cause)=>{if(!ok)throw new Error('Public native product refused: '+cause);};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const commit=value=>typeof value==='string'&&/^[a-f0-9]{40}$/.test(value)&&/[1-9a-f]/.test(value);
const tupleKeys=['selector','bindingsVersion','sourceManifestSha256','moduleSha256','wasmSha256','qualificationSha256','walletWasmSha256','walletJavascriptSha256'];
const chromeRecoveryFields = {
 nativeInputsDigest32:'sourceManifestSha256',productWasmDigest32:'wasmSha256',
 productGlueDigest32:'moduleSha256',walletWasmDigest32:'walletWasmSha256',
};
function checkChromeRecoveryTuple(value,filename,cause) {
 const rows=JSON.parse(readFileSync(new URL('../packages/core/src/internal/'+filename,import.meta.url),'utf8'));
 need(rows.some(row=>matchesChromeRecoveryTuple(row,value)),cause);
}
function matchesChromeRecoveryTuple(row,value) {
 return Object.entries(chromeRecoveryFields).every(([policy,provenance])=>hex(row[policy])&&row[policy]===value[provenance]);
}
export function checkChromeFollowerSuccessor(value) {
 checkChromeRecoveryTuple(value,'v032-chrome-follower-successors.json','Chrome binaries have no qualified v0.3.2 funded follower recovery tuple');
}
export function checkChromeReleaseRecovery(value) {
 checkChromeFollowerSuccessor(value);
 checkChromeRecoveryTuple(value,'v033-chrome-receipt-successors.json','Chrome binaries have no qualified run-21009 receipt-only recovery tuple');
 const funded=JSON.parse(readFileSync(new URL('../packages/core/src/internal/v033-chrome-funded-followers.json',import.meta.url),'utf8'));
 need([funded.donor,...funded.successors].some(row=>matchesChromeRecoveryTuple(row,value)),'Chrome binaries have no qualified run-21020 funded follower recovery tuple');
}
export function checkChromeUpgradeRecovery(value) {
 checkChromeReleaseRecovery(value);
 const funded=JSON.parse(readFileSync(new URL('../packages/core/src/internal/v034-chrome-funded-followers.json',import.meta.url),'utf8'));
 need(funded.successors.some(row=>matchesChromeRecoveryTuple(row,value)),'Chrome binaries have no qualified v0.3.4 funded follower recovery tuple');
 const latest=JSON.parse(readFileSync(new URL('../packages/core/src/internal/v035-chrome-funded-followers.json',import.meta.url),'utf8'));
 need([latest.donor,...latest.successors].some(row=>matchesChromeRecoveryTuple(row,value)),'Chrome binaries have no qualified v0.3.5 funded follower recovery tuple');
}
export function provenanceNativeTuple(value) {return Object.fromEntries(tupleKeys.map(key=>[key,value[key]]));}
export function publicNativeTuple(original,walletWasmSha256,walletJavascriptSha256) {
 return {selector:original.selector,bindingsVersion:original.bindingsVersion,sourceManifestSha256:original.sourceManifest.sha256,
  moduleSha256:original.moduleSha256,wasmSha256:original.wasmSha256,qualificationSha256:original.qualification.sha256,walletWasmSha256,walletJavascriptSha256};
}
export function assertPublicNativeProvenance(value,expected) {
 need(commit(expected?.buildCommit),'selected build commit missing');
 need(value&&value.clientSourceCommit40===expected.buildCommit&&value.buildSourceCommit===expected.buildCommit,'public product belongs to another source/build');
 need(typeof value.selector==='string'&&value.bindingsVersion==='0.2.121'&&tupleKeys.slice(2).every(key=>hex(value[key])),'public product tuple invalid');
 if(expected.nativeTuple)need(tupleKeys.every(key=>value[key]===expected.nativeTuple[key]),'public product differs from selected native transport');
 need(value&&value.publicRelease===true,'public build provenance missing');
 need(!['candidateEnabled','candidateEvidenceSha256','selectedRoles'].some(key=>Object.hasOwn(value,key)),'private cohort provenance present');
 const roles=value.publicRoles;
 need(roles&&Array.isArray(roles.initial)&&roles.initial.every(name=>typeof name==='string'&&/^reviewedOrdinary[A-Za-z]+$/.test(name))&&new Set(roles.initial).size===roles.initial.length,'initial role inventory invalid');
 need(Array.isArray(roles.historical)&&roles.historical.every(name=>typeof name==='string'&&/^reviewedHistorical[A-Za-z]+$/.test(name))&&new Set(roles.historical).size===roles.historical.length,'historical role inventory invalid');
 need(Array.isArray(value.bundledJavaScript)&&value.bundledJavaScript.length>0&&value.bundledJavaScript.length<=256,'bundled JavaScript inventory missing');
 need(hex(value.wasmSha256)&&hex(value.bundledModuleSha256),'native digest missing');
 return value;
}
/** Reuse the owning sealed transport validator when a collected bundle is present. */
export function selectedPublicNativeTuple(directory,buildCommit) {
 const root=realpathSync(directory);need(resolve(directory)===root&&!lstatSync(directory).isSymbolicLink(),'selected native directory is noncanonical');
 const bytes=new Map(),rows=[];let total=0;
 for(const name of nativeReleaseBundleFiles){
  const path=join(root,name);for(let at=path;at!==root;at=dirname(at))need(!lstatSync(at).isSymbolicLink(),'selected native symlink');
  const before=lstatSync(path);
  need(before.isFile()&&!before.isSymbolicLink()&&before.size<=16*1024*1024,'selected native file invalid');
  const raw=readFileSync(path),after=lstatSync(path);total+=raw.length;
  need(total<=48*1024*1024&&raw.length===before.size&&['dev','ino','size','mtimeMs','ctimeMs'].every(key=>before[key]===after[key]),'selected native file changed');
  bytes.set(name,raw);rows.push({path:name,bytes:raw.length,sha256:digest(raw)});
 }
 rows.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 const validated=validatePortableNativeBundle(JSON.parse(bytes.get('manifest.json')),{rows,bytes},buildCommit);
 return publicNativeTuple(validated.original,digest(bytes.get('wallet/smirk_wasm_bg.wasm')),digest(bytes.get('wallet/smirk_wasm.js')));
}

/** The selected transport was already source-admitted; bind its exact bytes again. */
export function publicNativeEnvironment(root,env=process.env) {
 assertPublicReleaseEnvironment(env);
 const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const binding=inspectBuildIdentity(root,git('rev-parse','HEAD'));
 need(env.SMIRK_NATIVE_SWAP_ADMISSION&&hex(env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256),'selected native admission missing');
 const raw=readFileSync(env.SMIRK_NATIVE_SWAP_ADMISSION);
 need(raw.length<=128*1024&&digest(raw)===env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256,'selected native admission changed');
 const original=JSON.parse(raw);need(original.buildSourceCommit===binding.sourceCommit,'selected native transport belongs to another build');
 need(env.SMIRK_SEALED_WALLET_BUNDLE,'selected sealed native bundle missing');
 // Before make runs, the generated wallet package may not exist yet. Its
 // selected bytes already live in the validated sealed transport.
 const nativeTuple=selectedPublicNativeTuple(env.SMIRK_SEALED_WALLET_BUNDLE,binding.sourceCommit);
 const admittedTuple=publicNativeTuple(original,nativeTuple.walletWasmSha256,nativeTuple.walletJavascriptSha256);
 need(tupleKeys.every(key=>admittedTuple[key]===nativeTuple[key]),'local admission differs from selected sealed transport');
 return {buildCommit:binding.sourceCommit,nativeTuple};
}
function memberName(name) {
 need(typeof name==='string'&&name.length<=512&&/^[A-Za-z0-9_./@+-]+$/.test(name)&&!name.split('/').some(part=>!part||part==='.'||part==='..'),'noncanonical staged path');return name;
}
export function checkPublicNativeReader(read,expected) {
 const value=assertPublicNativeProvenance(JSON.parse(read('native-swap/provenance.json',256*1024)),expected);
 const names=new Set();let total=0;
 for(const row of value.bundledJavaScript){
  need(row&&typeof row.fileName==='string'&&row.fileName.endsWith('.js')&&!names.has(row.fileName)&&hex(row.sha256),'JavaScript inventory invalid');names.add(row.fileName);memberName(row.fileName);
  const bytes=read(row.fileName,32*1024*1024);total+=bytes.length;need(total<=128*1024*1024&&digest(bytes)===row.sha256,'staged JavaScript differs');
 }
 need(names.has('native-swap/swap_core.js')&&digest(read('native-swap/swap_core.js',32*1024*1024))===value.bundledModuleSha256,'native module differs');
 need(digest(read('native-swap/swap_core_bg.wasm',16*1024*1024))===value.wasmSha256,'native WASM differs');
 need(digest(read('wasm/smirk_wasm_bg.wasm',16*1024*1024))===value.walletWasmSha256,'wallet WASM differs');
 need(digest(read('wasm/smirk_wasm.js',4*1024*1024))===value.walletJavascriptSha256,'wallet JavaScript differs');
 return value;
}
export function checkPublicNativeArchive(archive,expected,sidecar) {
 const read=(name,maximum)=>{
  memberName(name);
  return execFileSync('unzip',['-p',archive,name],{timeout:10000,maxBuffer:maximum,stdio:['ignore','pipe','pipe']});
 };
 const raw=read('native-swap/provenance.json',256*1024);
 need(raw.equals(sidecar),'archive public provenance differs from its variant sidecar');
 return checkPublicNativeReader(read,expected);
}
export function checkPublicNativeProduct(directory,expected) {
 const root=realpathSync(directory);
 const read=(name,maximum)=>{
  need(typeof name==='string'&&name.length<=512&&!name.includes('\\')&&!name.split('/').some(part=>!part||part==='.'||part==='..'),'noncanonical staged path');
  const path=join(root,name);
  for(let at=path;at!==root;at=dirname(at))need(!lstatSync(at).isSymbolicLink(),'staged symlink');
  const before=lstatSync(path);need(before.isFile()&&before.size<=maximum,'staged file exceeds bound');
  const bytes=readFileSync(path),after=lstatSync(path);
  need(bytes.length===before.size&&['dev','ino','size','mtimeMs','ctimeMs'].every(key=>before[key]===after[key]),'staged file changed');
  return bytes;
 };
 return checkPublicNativeReader(read,expected);
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try {
  const recoveryCheck=process.argv[3];
  need((process.argv.length===3 || process.argv.length===4) &&
   (recoveryCheck===undefined || recoveryCheck==='--v032-chrome-recovery' || recoveryCheck==='--v034-chrome-recovery' || recoveryCheck==='--chrome-upgrade-recovery'),
   'expected staged frontend directory and optional Chrome recovery check');
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
  const value=checkPublicNativeProduct(process.argv[2],publicNativeEnvironment(root));
  if(recoveryCheck==='--chrome-upgrade-recovery')checkChromeUpgradeRecovery(value);
  else if(recoveryCheck==='--v034-chrome-recovery')checkChromeReleaseRecovery(value);
  else if(recoveryCheck==='--v032-chrome-recovery')checkChromeFollowerSuccessor(value);
  console.log('Verified staged public native product.');
 }
 catch(error){console.error(error.message);process.exitCode=1;}
}
