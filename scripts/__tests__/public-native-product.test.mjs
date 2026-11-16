import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,mkdirSync,rmSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {assertPublicNativeProvenance,checkPublicNativeProduct} from '../check-public-native-product.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const fixture=()=>({publicRelease:true,publicRoles:{initial:[],historical:['reviewedHistoricalLeaderSupport']},bundledJavaScript:[{fileName:'native-swap/swap_core.js',sha256:hash('public module')}],bundledModuleSha256:hash('public module'),wasmSha256:hash('public wasm')});
test('public provenance rejects private fields and initial authority, independent of financialActivation',()=>{
 const value=fixture();assert.doesNotThrow(()=>assertPublicNativeProvenance(value));
 for(const patch of [{publicRelease:false},{candidateEnabled:false},{candidateEnabled:true,financialActivation:false},{candidateEvidenceSha256:'a'.repeat(64)},{selectedRoles:[]},{publicRoles:{initial:['requester'],historical:[]}}])assert.throws(()=>assertPublicNativeProvenance({...value,...patch}));
});
test('staged public provenance binds actual native and JavaScript bytes and refuses traversal',()=>{
 const root=mkdtempSync(join(tmpdir(),'public-native-'));mkdirSync(join(root,'native-swap'));
 const value=fixture(),save=()=>writeFileSync(join(root,'native-swap/provenance.json'),JSON.stringify(value));
 try{
  writeFileSync(join(root,'native-swap/swap_core.js'),'public module');writeFileSync(join(root,'native-swap/swap_core_bg.wasm'),'public wasm');save();assert.equal(checkPublicNativeProduct(root).publicRelease,true);
  writeFileSync(join(root,'native-swap/swap_core.js'),'different');assert.throws(()=>checkPublicNativeProduct(root));writeFileSync(join(root,'native-swap/swap_core.js'),'public module');
  value.bundledJavaScript[0].fileName='../outside.js';save();assert.throws(()=>checkPublicNativeProduct(root));value.bundledJavaScript[0].fileName='native-swap/swap_core.js';save();
  rmSync(join(root,'native-swap/swap_core_bg.wasm'));symlinkSync('swap_core.js',join(root,'native-swap/swap_core_bg.wasm'));assert.throws(()=>checkPublicNativeProduct(root));
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('public source authoring is closed, qualified historical rows retained, private mode remains explicit',async()=>{
 const {publicNativeReleaseRoles,nativeSwapProductPlugin}=await import('../../packages/extension/native-swap-product-plugin.ts');
 const roles=publicNativeReleaseRoles();assert.deepEqual(roles.initial,[]);assert.ok(roles.historical.includes('reviewedHistoricalLeaderSupport'));assert.ok(roles.historical.includes('reviewedHistoricalBrowserReverseRequesterSupport'));
 const old=process.env.SMIRK_PUBLIC_RELEASE,prior=process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE;
 try{process.env.SMIRK_PUBLIC_RELEASE='1';process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE='/owned/valid-private-evidence.json';assert.throws(()=>nativeSwapProductPlugin('desktop'),/private desktop selector/);
  delete process.env.SMIRK_PUBLIC_RELEASE;delete process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE;assert.ok(nativeSwapProductPlugin('desktop'));
 }finally{if(old===undefined)delete process.env.SMIRK_PUBLIC_RELEASE;else process.env.SMIRK_PUBLIC_RELEASE=old;if(prior===undefined)delete process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE;else process.env.SMIRK_PRIVATE_DESKTOP_CANDIDATE=prior;}
});
