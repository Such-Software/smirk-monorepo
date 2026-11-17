import {LEGACY_NATIVE_CHAIN_PAIR} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,...values);};
import test from 'node:test';import assert from 'node:assert/strict';import ts from 'typescript';import {readFile} from 'node:fs/promises';
import {currentNativeHistoricalProduct} from '../../../../core/src/internal/native-historical-product';
import {currentOrdinaryLeaderAdmission,currentHistoricalLeaderSupport} from '../../../../core/src/internal/native-ordinary-leader-admission';
import {currentOrdinaryFollowerAdmission,currentHistoricalFollowerSupport} from '../../../../core/src/internal/native-ordinary-follower-admission';
import {FOLLOWER_RECOVERY_PRODUCT_SELECTOR,REVERSE_PRODUCT_SELECTOR} from '../native-swap-product-policy';
async function owner(configuration:unknown,surface='browser'){
 const text=await readFile(new URL('../native-swap-policy.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('policy.ts',text,ts.ScriptTarget.Latest,true);
 const names=['nativeHistoricalProductSource','readNativeSwapSourcePolicy'];const code=ts.transpileModule(tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text??'')).map(n=>n.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const deps={configuration,currentNativeHistoricalProduct,ORDINARY_LEADER_BUILD_SURFACE:surface,currentOrdinaryLeaderAdmission:()=>currentOrdinaryLeaderAdmission(),currentHistoricalLeaderSupport:()=>currentHistoricalLeaderSupport(),currentOrdinaryFollowerAdmission:()=>currentOrdinaryFollowerAdmission('browser'),currentHistoricalFollowerSupport:()=>currentHistoricalFollowerSupport('browser'),LTC_SPEND_LEDGER_INSTALLATION_ENABLED:true,WOW_SPEND_LEDGER_INSTALLATION_ENABLED:true,INITIAL_ACTIVE_FOLLOWER_ENABLED:false,currentForwardFollowerCampaign:()=>null,FOLLOWER_RECOVERY_PRODUCT_SELECTOR,REVERSE_PRODUCT_SELECTOR};
 return compileWithPair(...Object.keys(deps),code+';return readNativeSwapSourcePolicy;')(...Object.values(deps));
}
const old=currentHistoricalFollowerSupport('browser')!.source;
const config=()=>({enabled:true,clientSourceCommit40:'a'.repeat(40),walletWasmSha256:old.walletWasmDigest32,metadata:{selector:REVERSE_PRODUCT_SELECTOR,buildSourceCommit:'b'.repeat(40),sourceManifestSha256:old.nativeInputsDigest32,wasmSha256:old.productWasmDigest32,moduleSha256:old.productGlueDigest32}});
test('supported exact retained tuple does not open any initial role and may retain its distinct native build identity',async()=>{
 const read=await owner(config()),v=read();assert.equal(v.historicalRecovery,'available');assert.equal(v.followerRecovery,'available');assert.equal(v.makerAuthoring,'unavailable');assert.equal(v.takerAuthoring,'unavailable');assert.equal(v.funding,'unavailable');
});
test('fresh product, copied role labels, missing identity and wrong surface cannot advertise old recovery',async()=>{
 const changed={...config(),walletWasmSha256:'f'.repeat(64),publicRoles:{initial:[],historical:['reviewedHistoricalBrowserFollowerSupport']}};
 for(const v of [changed,{...config(),clientSourceCommit40:undefined},{...config(),walletWasmSha256:undefined}]){const read=await owner(v);assert.equal(read().historicalRecovery,'unavailable');assert.equal(read().followerRecovery,'unavailable');assert.equal(read({supported:true,approved:true}).historicalRecovery,'unavailable');}
 const desktop=await owner(config(),'desktop');assert.equal(desktop().historicalRecovery,'unavailable');
});
