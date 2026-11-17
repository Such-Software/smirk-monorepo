import {LEGACY_NATIVE_CHAIN_PAIR} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,...values);};
/** Actual fixed-source routing functions; modeled metadata confers no wallet authority. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
async function fixture(surface:'browser'|'desktop'){
 const source=await readFile(new URL('../native-ordinary-leader-source.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('source.ts',source,ts.ScriptTarget.Latest,true);
 const body=tree.statements.filter(node=>ts.isFunctionDeclaration(node)).map(node=>node.getText(tree).replace(/^export /,'')).join('\n');
 const code=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 let selected:any=surface==='desktop'?{surface:'native-desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleTypes:['app']}:{surface:'persistent-browser-mv3',extensionId:'a'.repeat(32)},runtime:any=undefined;
 const reads:string[]=[];
 const api=compileWithPair('ORDINARY_LEADER_BUILD_SURFACE','readOrdinaryLeaderPlatform','readInitial','readHistorical',code+';return {currentOrdinaryLeaderAdmission,currentHistoricalLeaderSupport};')(
 surface,()=>runtime,(actual:string)=>{reads.push(actual);return selected;},(actual:string)=>{reads.push(actual);return selected;});
 return{api,reads,setRuntime(value:unknown){runtime=value;},setPolicy(value:unknown){selected=value;}};
}
test('desktop policy is unavailable until matching native runtime metadata exists',async()=>{
 const f=await fixture('desktop');assert.equal(f.api.currentOrdinaryLeaderAdmission(),null);assert.equal(f.api.currentHistoricalLeaderSupport(),null);
 const runtime={surface:'desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleType:'app'};
 for(const patch of [{appIdentifier:'other.app'},{appVersion:'0.3.3'},{windowLabel:'browser-tab'},{bundleType:'nsis'}]){f.setRuntime({...runtime,...patch});assert.equal(f.api.currentOrdinaryLeaderAdmission(),null);}
 f.setRuntime(runtime);assert.equal(f.api.currentOrdinaryLeaderAdmission().surface,'native-desktop');assert.equal(f.api.currentHistoricalLeaderSupport().surface,'native-desktop');assert.ok(f.reads.every(value=>value==='desktop'));
 f.setPolicy(null);assert.equal(f.api.currentOrdinaryLeaderAdmission(),null);assert.equal(f.api.currentHistoricalLeaderSupport(),null);
});
test('browser build selects only browser source data and cannot accept a desktop hint',async()=>{
 const f=await fixture('browser');assert.equal(f.api.currentOrdinaryLeaderAdmission().surface,'persistent-browser-mv3');assert.ok(f.reads.every(value=>value==='browser'));
 f.setPolicy({surface:'native-desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleTypes:['app']});f.setRuntime({surface:'desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleType:'app'});assert.equal(f.api.currentOrdinaryLeaderAdmission(),null);
});
