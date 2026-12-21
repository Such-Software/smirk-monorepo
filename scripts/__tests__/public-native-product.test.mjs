import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync,rmSync,symlinkSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {assertPublicNativeProvenance,checkChromeFollowerSuccessor,checkChromeReleaseRecovery,checkChromeUpgradeRecovery,checkPublicNativeProduct,checkPublicNativeArchive} from '../check-public-native-product.mjs';
import {publicProvenance,writePublicNativeArchive,hash} from './public-native-fixture.mjs';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const buildCommit='a'.repeat(40),expected={buildCommit};
const fixture=()=>publicProvenance(buildCommit);

test('Chrome packaging requires all four recovery digests from the same qualified build', () => {
 const rows = JSON.parse(readFileSync(new URL('../../packages/core/src/internal/v032-chrome-follower-successors.json', import.meta.url), 'utf8'));
 assert.ok(rows.length > 0);
 for (const row of rows) {
  const recovered = {
   sourceManifestSha256: row.nativeInputsDigest32,
   wasmSha256: row.productWasmDigest32,
   moduleSha256: row.productGlueDigest32,
   walletWasmSha256: row.walletWasmDigest32,
  };
  assert.doesNotThrow(() => checkChromeFollowerSuccessor(recovered));
  for (const field of Object.keys(recovered)) {
   assert.throws(() => checkChromeFollowerSuccessor({...recovered, [field]: '0'.repeat(64)}), /no qualified/);
  }
 }
});

test('v0.3.4 Chrome retains the funded follower and receipt-only transitions for every qualified successor',()=>{
 const load=(file)=>JSON.parse(readFileSync(new URL('../../packages/core/src/internal/'+file,import.meta.url),'utf8'));
 const funds=load('v032-chrome-follower-successors.json');
 const receipts=load('v033-chrome-receipt-successors.json');
 const provenance=row=>({sourceManifestSha256:row.nativeInputsDigest32,wasmSha256:row.productWasmDigest32,
  moduleSha256:row.productGlueDigest32,walletWasmSha256:row.walletWasmDigest32});
 const selected=provenance(receipts[0]);
 const fundedV033=load('v033-chrome-funded-followers.json');
 for(const row of [fundedV033.donor,...fundedV033.successors]){
  assert.doesNotThrow(()=>checkChromeReleaseRecovery(provenance(row)));
  for(const field of Object.keys(selected))
   assert.throws(()=>checkChromeReleaseRecovery({...provenance(row),[field]:'0'.repeat(64)}),/no qualified/);
 }
 const current=load('v034-chrome-funded-followers.json');
 const latest=load('v035-chrome-funded-followers.json');
 assert.equal(latest.donor.sourceCommit40,'0227e1fc091b646f1a7d73f4b5894cb5ded9a179');
 assert.ok(latest.successors.length);
 for(const row of latest.successors){
  const successor=provenance(row);
  assert.doesNotThrow(()=>checkChromeUpgradeRecovery(successor));
  for(const [field,prior] of Object.entries(provenance(latest.donor))){
   if(successor[field]!==prior)
    assert.throws(()=>checkChromeUpgradeRecovery({...successor,[field]:prior}),/no qualified/);
  }
 }
 assert.ok(current.successors.length);
 assert.doesNotThrow(()=>checkChromeReleaseRecovery(provenance(current.donor)));
 assert.throws(()=>checkChromeUpgradeRecovery(provenance(current.donor)),/v0.3.4 funded/);
 for(const row of current.successors){
  assert.doesNotThrow(()=>checkChromeUpgradeRecovery(provenance(row)));
  for(const field of Object.keys(selected))
   assert.throws(()=>checkChromeUpgradeRecovery({...provenance(row),[field]:'0'.repeat(64)}),/no qualified/);
 }
 const old=funds.map(provenance).find(row=>Object.keys(selected).some(key=>row[key]!==selected[key]));
 assert.ok(old);
 assert.doesNotThrow(()=>checkChromeFollowerSuccessor(old));
 assert.throws(()=>checkChromeReleaseRecovery(old),/run-21009 receipt-only/);
 for(const field of Object.keys(selected)){
  assert.throws(()=>checkChromeReleaseRecovery({...selected,[field]:'0'.repeat(64)}),/no qualified/);
 }
});

test('public provenance rejects private fields and initial authority, independent of financialActivation',()=>{
 const value=fixture();assert.doesNotThrow(()=>assertPublicNativeProvenance(value,expected));
 for(const patch of [{publicRelease:false},{candidateEnabled:false},{candidateEnabled:true,financialActivation:false},{candidateEvidenceSha256:'a'.repeat(64)},{selectedRoles:[]},{publicRoles:{initial:['requester'],historical:[]}}])assert.throws(()=>assertPublicNativeProvenance({...value,...patch},expected));
});
test('staged public provenance binds actual native and JavaScript bytes and refuses traversal',()=>{
 const root=mkdtempSync(join(tmpdir(),'public-native-'));mkdirSync(join(root,'native-swap'));mkdirSync(join(root,'wasm'));
 const value=fixture(),save=()=>writeFileSync(join(root,'native-swap/provenance.json'),JSON.stringify(value));
 try{
  writeFileSync(join(root,'wasm/smirk_wasm_bg.wasm'),'public wallet wasm');writeFileSync(join(root,'wasm/smirk_wasm.js'),'public wallet glue');
  writeFileSync(join(root,'native-swap/swap_core.js'),'public module');writeFileSync(join(root,'native-swap/swap_core_bg.wasm'),'public wasm');save();assert.equal(checkPublicNativeProduct(root,expected).publicRelease,true);
  writeFileSync(join(root,'native-swap/swap_core.js'),'different');assert.throws(()=>checkPublicNativeProduct(root,expected));writeFileSync(join(root,'native-swap/swap_core.js'),'public module');
  value.bundledJavaScript[0].fileName='../outside.js';save();assert.throws(()=>checkPublicNativeProduct(root,expected));value.bundledJavaScript[0].fileName='native-swap/swap_core.js';save();
  rmSync(join(root,'native-swap/swap_core_bg.wasm'));symlinkSync('swap_core.js',join(root,'native-swap/swap_core_bg.wasm'));assert.throws(()=>checkPublicNativeProduct(root,expected));
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('public source authoring is open for the compiled product, qualified historical rows retained, private mode remains explicit',async()=>{
 const {publicNativeReleaseRoles,nativeSwapProductPlugin}=await import('../../packages/extension/native-swap-product-plugin.ts');
 const {reviewedHistoricalLeaderSupport}=await import('../../packages/core/src/internal/native-ordinary-leader-admission.ts');
 const tuple=reviewedHistoricalLeaderSupport.source,roles=publicNativeReleaseRoles(tuple,'browser');assert.ok(roles.initial.includes('reviewedOrdinaryLeaderAdmission')&&roles.initial.includes('reviewedOrdinaryBrowserReverseRequesterAdmission')&&!roles.initial.some(name=>/Desktop/.test(name)));assert.ok(publicNativeReleaseRoles(tuple,'desktop').initial.every(name=>/Desktop/.test(name)));assert.ok(roles.historical.includes('reviewedHistoricalLeaderSupport'));assert.ok(roles.historical.includes('reviewedHistoricalBrowserReverseRequesterSupport'));
 assert.deepEqual(publicNativeReleaseRoles().historical,[]);assert.deepEqual(publicNativeReleaseRoles(tuple,'desktop').historical,[]);assert.deepEqual(publicNativeReleaseRoles({...tuple,walletWasmDigest32:'f'.repeat(64)},'browser').historical,[]);
 const old=process.env.SMIRK_PUBLIC_RELEASE,prior=process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE;
 try{process.env.SMIRK_PUBLIC_RELEASE='1';process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE='/owned/valid-private-evidence.json';assert.throws(()=>nativeSwapProductPlugin('desktop'),/private desktop selector/);
  delete process.env.SMIRK_PUBLIC_RELEASE;delete process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE;assert.ok(nativeSwapProductPlugin('desktop'));
 }finally{if(old===undefined)delete process.env.SMIRK_PUBLIC_RELEASE;else process.env.SMIRK_PUBLIC_RELEASE=old;if(prior===undefined)delete process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE;else process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE=prior;}
});

test('old or foreign public source and native transport provenance is refused',()=>{
 const value=fixture();
 for(const patch of [{clientSourceCommit40:'b'.repeat(40)},{buildSourceCommit:'b'.repeat(40)}])assert.throws(()=>assertPublicNativeProvenance({...value,...patch},expected));
 assert.throws(()=>assertPublicNativeProvenance(value,{...expected,nativeTuple:{...value,wasmSha256:'0'.repeat(64)}}));
});
test('each actual variant archive must match its own internal provenance and bytes',()=>{
 const directory=mkdtempSync(join(tmpdir(),'public-variants-'));
 try{
  const chrome=writePublicNativeArchive(directory,'chrome','0.3.2',buildCommit),firefox=writePublicNativeArchive(directory,'firefox','0.3.2',buildCommit);
  assert.doesNotThrow(()=>checkPublicNativeArchive(chrome.archive,expected,chrome.raw));assert.doesNotThrow(()=>checkPublicNativeArchive(firefox.archive,expected,firefox.raw));
  assert.notDeepEqual(chrome.raw,firefox.raw);assert.throws(()=>checkPublicNativeArchive(chrome.archive,expected,firefox.raw));
  assert.throws(()=>checkPublicNativeArchive(chrome.archive,{buildCommit:'b'.repeat(40)},chrome.raw));
 }finally{rmSync(directory,{recursive:true,force:true});}
});
test('actual shell public packer refuses ambient private selection and missing mode before make',()=>{
 const directory=mkdtempSync(join(tmpdir(),'public-pack-boundary-')),marker=join(directory,'make-ran');
 try{
  writeFileSync(join(directory,'make'),'#!/bin/sh\nprintf ran > "'+marker+'"\nexit 97\n',{mode:0o700});
  const script=fileURLToPath(new URL('../pack-release.sh',import.meta.url));
  for(const env of [{},{SMIRK_PRIVATE_DESKTOP_CANDIDATE:'/owned/reviewed-private.json'},{SMIRK_PUBLIC_RELEASE:'1',SMIRK_PRIVATE_DESKTOP_CANDIDATE:'/owned/reviewed-private.json'},{SMIRK_PUBLIC_RELEASE:'0'}]){
   const result=spawnSync('/bin/bash',[script,'0.3.2'],{encoding:'utf8',env:{PATH:directory+':'+process.env.PATH,...env}});
   assert.notEqual(result.status,0);assert.match(result.stderr,/explicit public release mode|refuses a private desktop selector/);assert.equal(existsSync(marker),false);
  }
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('copied wallet bytes are checked in staged trees and both variant ZIPs',()=>{
 const directory=mkdtempSync(join(tmpdir(),'public-wallet-bytes-'));
 try{for(const [name,original] of [['smirk_wasm_bg.wasm','public wallet wasm'],['smirk_wasm.js','public wallet glue']]){
  const tree=join(directory,'tree-'+name);mkdirSync(tree);mkdirSync(join(tree,'native-swap'));mkdirSync(join(tree,'wasm'));
  const value=fixture();writeFileSync(join(tree,'native-swap/provenance.json'),JSON.stringify(value));writeFileSync(join(tree,'native-swap/swap_core.js'),'public module');writeFileSync(join(tree,'native-swap/swap_core_bg.wasm'),'public wasm');
  writeFileSync(join(tree,'wasm/smirk_wasm_bg.wasm'),'public wallet wasm');writeFileSync(join(tree,'wasm/smirk_wasm.js'),'public wallet glue');
  assert.doesNotThrow(()=>checkPublicNativeProduct(tree,expected));writeFileSync(join(tree,'wasm',name),'changed wallet bytes');assert.throws(()=>checkPublicNativeProduct(tree,expected),/wallet (WASM|JavaScript) differs/);
  for(const variant of ['chrome','firefox']){const f=writePublicNativeArchive(directory,variant,'0.3.2',buildCommit);writeFileSync(join(tree,'wasm',name),'changed wallet bytes');execFileSync('zip',['-q',f.archive,'wasm/'+name],{cwd:tree});assert.throws(()=>checkPublicNativeArchive(f.archive,expected,f.raw),/wallet (WASM|JavaScript) differs/);}
 }}finally{rmSync(directory,{recursive:true,force:true});}
});
