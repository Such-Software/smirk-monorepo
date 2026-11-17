import {LEGACY_NATIVE_CHAIN_PAIR} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,...values);};
import {currentNativeHistoricalProduct} from '../../../../core/src/internal/native-historical-product';
import {currentHistoricalFollowerSupport} from '../../../../core/src/internal/native-ordinary-follower-admission';
/** Actual presentation policy body with modeled compile-time inputs, never runtime activation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
test('taker presentation requires the exact recovery product and every actual source gate',async()=>{
 const text=await readFile(new URL('../native-swap-policy.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('policy.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='readNativeSwapSourcePolicy');assert(node);
 const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const selector='browser-funded-leader,browser-owned-follower-recovery';
 const tuple=currentHistoricalFollowerSupport('browser')!.source;
 const read=(configuration:any,ltc:boolean,wow:boolean,follower:boolean,initial=true,historical=true,campaign=false)=>compileWithPair('currentNativeHistoricalProduct','nativeHistoricalProductSource','ORDINARY_LEADER_BUILD_SURFACE','configuration','LTC_SPEND_LEDGER_INSTALLATION_ENABLED','WOW_SPEND_LEDGER_INSTALLATION_ENABLED','INITIAL_ACTIVE_FOLLOWER_ENABLED','FOLLOWER_RECOVERY_PRODUCT_SELECTOR','REVERSE_PRODUCT_SELECTOR','currentOrdinaryLeaderAdmission','currentHistoricalLeaderSupport','currentOrdinaryFollowerAdmission','currentHistoricalFollowerSupport','currentForwardFollowerCampaign',code+';return readNativeSwapSourcePolicy;')(currentNativeHistoricalProduct,()=>tuple,'browser',configuration,ltc,wow,follower,selector,'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse',()=>({}),()=>({}),()=>initial?{}:null,()=>historical?{}:null,()=>campaign?{}:null);
 assert.equal(read({enabled:true,metadata:{selector}},true,true,true)().takerAuthoring,'available');
 assert.equal(read({enabled:true,metadata:{selector}},true,true,false)().makerAuthoring,'available');
 assert.equal(read({enabled:true,metadata:{selector}},true,false,false)().makerAuthoring,'unavailable');
 for(const [config,ltc,wow,follower]of [[{enabled:false},true,true,true],[{enabled:true,metadata:{selector:'browser-funded-leader'}},true,true,true],[{enabled:true,metadata:{selector}},false,true,true],[{enabled:true,metadata:{selector}},true,false,true],[{enabled:true,metadata:{selector}},true,true,false]] as const){const actual=read(config,ltc,wow,follower);assert.equal(actual().takerAuthoring,'unavailable');assert.equal(actual({enabled:true,approved:true}).takerAuthoring,'unavailable');}
 const combined='browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse',config={enabled:true,metadata:{selector:combined}};
 assert.equal(read(config,true,true,true)().takerAuthoring,'available');assert.equal(read(config,true,true,false)().takerAuthoring,'unavailable');
 assert.equal(read(config,true,true,true,false,true)().takerAuthoring,'unavailable');assert.equal(read(config,true,true,true,true,false)().takerAuthoring,'unavailable');
 assert.equal(read(config,false,false,false,true,true,true)().takerAuthoring,'available');
 assert.equal(read(config,false,false,false,false,true,true)().takerAuthoring,'unavailable');
 assert.equal(read(config,false,false,false,true,false,true)().takerAuthoring,'unavailable');
 assert.equal(read({enabled:true,metadata:{selector:combined+',other'}},true,true,true)().takerAuthoring,'unavailable');
});

test('existing follower recovery requires the fixed recovery product but cannot be disabled by new-funding gates',async()=>{
 const text=await readFile(new URL('../native-swap-policy.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('policy.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='readNativeSwapSourcePolicy');assert(node);
 const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const selector='browser-funded-leader,browser-owned-follower-recovery';
 const tuple=currentHistoricalFollowerSupport('browser')!.source;
 const read=(configuration:any)=>compileWithPair('currentNativeHistoricalProduct','nativeHistoricalProductSource','ORDINARY_LEADER_BUILD_SURFACE','configuration','LTC_SPEND_LEDGER_INSTALLATION_ENABLED','WOW_SPEND_LEDGER_INSTALLATION_ENABLED','INITIAL_ACTIVE_FOLLOWER_ENABLED','FOLLOWER_RECOVERY_PRODUCT_SELECTOR','REVERSE_PRODUCT_SELECTOR',code+';return readNativeSwapSourcePolicy();')(currentNativeHistoricalProduct,()=>tuple,'browser',configuration,false,false,false,selector,'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse');
 assert.equal(read({enabled:true,metadata:{selector}}).followerRecovery,'available');
 assert.equal(read({enabled:true,metadata:{selector:'browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse'}}).followerRecovery,'available');
 assert.equal(read({enabled:true,metadata:{selector}}).takerAuthoring,'unavailable');
 assert.equal(read({enabled:false}).followerRecovery,'unavailable');
 assert.equal(read({enabled:true,metadata:{selector:'browser-funded-leader'}}).followerRecovery,'unavailable');
});
