import {LEGACY_NATIVE_CHAIN_PAIR} from '@smirk/core';
import {currentNativeHistoricalProduct} from '../../../../core/src/internal/native-historical-product';
import {currentHistoricalReverseMakerSupport} from '../../../../core/src/internal/native-ordinary-reverse-admission';
/** Presentation policy properties with modeled source inputs, never capability activation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {extensionPageOkFor} from './extension-page-fixture';

test('reverse participant initial and history presentation gates remain independent and closed on unknown inputs',async()=>{
 const text=await readFile(new URL('../native-reverse-source.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('reverse.ts',text,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='readNativeReverseSourcePolicy');assert(node);
 const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const selector='browser-funded-leader,browser-owned-follower-recovery,browser-owned-reverse';
 const run=(config:any,ltc:boolean,wow:boolean,maker:boolean,makerHistory:boolean,requester:boolean,requesterHistory:boolean,matching=true)=>new Function('LEGACY_NATIVE_CHAIN_PAIR','currentNativeHistoricalProduct','nativeHistoricalProductSource','configuration','selector','LTC_SPEND_LEDGER_INSTALLATION_ENABLED','WOW_SPEND_LEDGER_INSTALLATION_ENABLED','ORDINARY_LEADER_BUILD_SURFACE','matchesRuntime','sameSource','currentOrdinaryReverseMakerAdmission','currentHistoricalReverseMakerSupport','currentOrdinaryReverseRequesterAdmission','currentHistoricalReverseRequesterSupport',code+';return readNativeReverseSourcePolicy();')(
  LEGACY_NATIVE_CHAIN_PAIR,currentNativeHistoricalProduct,()=>currentHistoricalReverseMakerSupport('browser')!.source,config,selector,ltc,wow,'browser',(policy:unknown)=>Boolean(policy),()=>matching,()=>maker?{}:null,()=>makerHistory?{}:null,()=>requester?{}:null,()=>requesterHistory?{}:null);
 const product={enabled:true,metadata:{selector}};
 assert.deepEqual(run(product,true,true,true,true,true,true),{maker:true,requester:true,historicalMaker:true,historicalRequester:true});
 assert.deepEqual(run(product,true,true,true,false,true,true),{maker:false,requester:true,historicalMaker:false,historicalRequester:true});
 assert.deepEqual(run(product,true,true,true,true,true,false),{maker:true,requester:false,historicalMaker:true,historicalRequester:false});
 assert.deepEqual(run(product,false,true,true,true,true,true),{maker:false,requester:false,historicalMaker:true,historicalRequester:true});
 assert.deepEqual(run(product,true,true,false,true,false,true),{maker:false,requester:false,historicalMaker:true,historicalRequester:true});
 assert.deepEqual(run(product,true,true,true,true,true,true,false),{maker:false,requester:false,historicalMaker:true,historicalRequester:true});
 assert.deepEqual(run({enabled:true,metadata:{selector:selector+',other'}},true,true,true,true,true,true),{maker:false,requester:false,historicalMaker:false,historicalRequester:false});
 assert.deepEqual(run({enabled:false},true,true,true,true,true,true),{maker:false,requester:false,historicalMaker:false,historicalRequester:false});
});
test('reverse initial and historical source tuples must match every content binding',async()=>{
 const text=await readFile(new URL('../native-reverse-source.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('reverse.ts',text,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='sameSource');assert(node);
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText,match=new Function(code+';return sameSource;')();
 const source={nativeInputsDigest32:'1',productWasmDigest32:'2',productGlueDigest32:'3',walletWasmDigest32:'4',algorithmId:'fixed'},policy={source};assert.equal(match(policy,{source:{...source}}),true);
 for(const field of Object.keys(source))assert.equal(match(policy,{source:{...source,[field]:'changed'}}),false);assert.equal(match(null,policy),false);
});
test('reverse source presentation accepts only the fixed current browser or desktop identity',async()=>{
 const text=await readFile(new URL('../native-reverse-source.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('reverse.ts',text,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='matchesRuntime');assert(node);
 const code=ts.transpileModule(node.getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const browser={surface:'browser',extensionId:'a'.repeat(32)},runtime={id:browser.extensionId,getManifest:()=>({manifest_version:3})},win:any={};win.top=win;
 const pageOk=(location:unknown)=>extensionPageOkFor(location);
 const match=async(surface:string,platform:unknown,chrome:unknown,location:unknown,window:unknown,policy:unknown)=>new Function('ORDINARY_LEADER_BUILD_SURFACE','readOrdinaryLeaderPlatform','chrome','location','window','extensionPageOk',code+';return matchesRuntime;')(surface,()=>platform,chrome,location,window,await pageOk(location))(policy);
 assert.equal(await match('browser',undefined,{runtime},{protocol:'chrome-extension:',hostname:browser.extensionId},win,browser),true);
 assert.equal(await match('browser',undefined,{runtime:{...runtime,id:'b'.repeat(32)}},{protocol:'chrome-extension:',hostname:browser.extensionId},win,browser),false);
 assert.equal(await match('browser',undefined,{runtime},{protocol:'https:',hostname:browser.extensionId},win,browser),false);
 const desktop={surface:'desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleTypes:['app']};
 assert.equal(await match('desktop',{...desktop,bundleType:'app'},undefined,undefined,undefined,desktop),true);
 assert.equal(await match('desktop',{...desktop,appVersion:'0.3.3',bundleType:'app'},undefined,undefined,undefined,desktop),false);
 assert.equal(await match('browser',{...desktop,bundleType:'app'},undefined,undefined,undefined,desktop),false);
});
