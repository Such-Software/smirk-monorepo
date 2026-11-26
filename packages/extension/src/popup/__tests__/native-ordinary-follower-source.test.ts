import {LEGACY_NATIVE_CHAIN_PAIR} from '@smirk/core';
const compileWithPair=(...args:string[])=>{const fn=new Function('LEGACY_NATIVE_CHAIN_PAIR',...args);return (...values:unknown[])=>fn(LEGACY_NATIVE_CHAIN_PAIR,...values);};
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {extensionPageOkFor} from './extension-page-fixture';
async function model(surface:'browser'|'desktop',runtime:unknown,location:unknown,window:unknown,desktop?:unknown){
 const source=await readFile(new URL('../native-ordinary-follower-source.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('source.ts',source,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(row=>ts.isFunctionDeclaration(row)&&row.name?.text==='available');assert(node);
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return compileWithPair('ORDINARY_LEADER_BUILD_SURFACE','chrome','location','window','readOrdinaryLeaderPlatform','extensionPageOk',code+';return available;')(surface,{runtime},location,window,()=>desktop,await extensionPageOkFor(location)) as (value:unknown)=>boolean;
}
test('follower presentation requires its selected browser or native desktop identity',async()=>{
 const id='a'.repeat(32),policy={surface:'browser',extensionId:id},runtime={id,getManifest:()=>({manifest_version:3})},window:any={};window.top=window;
 const valid=await model('browser',runtime,{protocol:'chrome-extension:',hostname:id},window);assert.equal(valid(policy),true);assert.equal(valid(null),false);
 assert.equal((await model('desktop',runtime,{protocol:'chrome-extension:',hostname:id},window))(policy),false);
 const desktop={surface:'desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleType:'app'},desktopPolicy={surface:'desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleTypes:['app']};
 assert.equal((await model('desktop',runtime,{},window,desktop))(desktopPolicy),true);
 assert.equal((await model('desktop',runtime,{},window,{...desktop,appVersion:'0.3.3'}))(desktopPolicy),false);
 assert.equal((await model('browser',{...runtime,id:'b'.repeat(32)},{protocol:'chrome-extension:',hostname:id},window))(policy),false);
 assert.equal((await model('browser',runtime,{protocol:'https:',hostname:id},window))(policy),false);
 assert.equal((await model('browser',runtime,{protocol:'chrome-extension:',hostname:id},{top:{}}))(policy),false);
});

test('desktop follower rechecks the exact UI storage adapter and retained support identity',async()=>{
 const source=await readFile(new URL('../protocol-owner.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const node=tree.statements.find(row=>ts.isFunctionDeclaration(row)&&row.name?.text==='assertFollowerDesktopSession');assert(node);
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const wallet={},ownedStorage={},foreignStorage={},support={surface:'desktop',revision:1};let selected:unknown=support,calls=0;
 const authority={assertOrdinaryFollowerDesktopContext(actual:unknown,policy:unknown,adapter:unknown){calls++;assert.equal(actual,wallet);assert.equal(policy,support);if(adapter!==ownedStorage)throw Error('foreign adapter');}};
 const make=(adapter:unknown)=>compileWithPair('currentHistoricalFollowerSupport','canonicalJson','WalletKeystore','storage','fail',code+';return assertFollowerDesktopSession;')(()=>selected,JSON.stringify,authority,adapter,()=>{throw Error('closed');});
 const check=make(ownedStorage),identity=JSON.stringify(support);assert.doesNotThrow(()=>check(wallet,identity));assert.equal(calls,1);
 assert.throws(()=>make(foreignStorage)(wallet,identity));assert.equal(calls,2);
 selected={...support,revision:2};assert.throws(()=>check(wallet,identity));assert.equal(calls,2);
});
