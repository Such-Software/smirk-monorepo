import {LEGACY_NATIVE_CHAIN_PAIR} from '@smirk/core';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import ts from 'typescript';

/** Run the actual loader module and actual Core observer against synthetic custody/source inputs. */
async function load(sealed=true,legacy=false){
 const bytes=Uint8Array.from([0,97,115,109,1,0,0,0]),sha=createHash('sha256').update(bytes).digest('hex');
 const config=`export const configuration={enabled:true,wasmUrl:'https://fixture.invalid/product.wasm',metadata:{wasmBytes:8,wasmSha256:${JSON.stringify(sha)},selector:'browser-funded-leader'}};
 class PlatformOwnedJournal{} class PlatformHistoricalPrepared{} class PlatformLeaderSettlement{metadata(){return JSON.stringify({capsuleDigest32:'e'.repeat(64)})}ltcEvidenceRequest(){return JSON.stringify({lock_txid:'f'.repeat(64)})}sweepInclusionRequest(){return JSON.stringify({transaction:'a'.repeat(64),prior_tip_height:350})}observeSettledSources(){throw Error('must not verify')}}
 class PlatformSettledSources{inspect(){}free(){}} ${sealed?'Object.freeze(PlatformSettledSources.prototype);Object.freeze(PlatformSettledSources);':''} Object.freeze(PlatformLeaderSettlement.prototype);Object.freeze(PlatformLeaderSettlement);
 export const product={PlatformOwnedJournal,PlatformHistoricalPrepared,PlatformLeaderSettlement,PlatformSettledSources,default:async()=>{}};export const loadProduct=async()=>product;`;
 const policy=`export const FOLLOWER_PRODUCT_SELECTOR='follower',FOLLOWER_RECOVERY_PRODUCT_SELECTOR='recovery',REVERSE_PRODUCT_SELECTOR='reverse';export function assertNativeProductExports(){globalThis.__syntheticAbiChecks++}export function nativeProductModuleNames(){return ['default','PlatformOwnedJournal','PlatformHistoricalPrepared','PlatformLeaderSettlement','PlatformSettledSources']}`;
 const result=await build({entryPoints:[new URL('../native-swap-product-loader.ts',import.meta.url).pathname],bundle:true,write:false,format:'esm',platform:'browser',plugins:[{name:'synthetic-fixed-product',setup(b){if(legacy)b.onLoad({filter:/native-swap-product-loader\.ts$/},async args=>{let text=await readFile(args.path,'utf8');for(const line of ["export let PlatformSettledSources: typeof import('@smirk/internal/protocol-owner-wasm').PlatformSettledSources;\n",'    PlatformSettledSources = product.PlatformSettledSources;\n']){assert.equal(text.split(line).length,2);text=text.replace(line,'');}return {contents:text,loader:'ts'};});b.onResolve({filter:/^@smirk\/internal\/native-swap-product-config$/},()=>({path:'config',namespace:'test'}));b.onResolve({filter:/native-swap-product-policy$/},()=>({path:'policy',namespace:'test'}));b.onLoad({filter:/.*/,namespace:'test'},args=>({contents:args.path==='config'?config:policy,loader:'js'}));}}]});
 const previous={fetch:globalThis.fetch,location:globalThis.location};globalThis.location={href:'https://fixture.invalid/'};globalThis.__syntheticAbiChecks=0;
 globalThis.fetch=async()=>{const response=new Response(bytes);Object.defineProperty(response,'url',{value:'https://fixture.invalid/product.wasm'});return response;};
 const loader=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
 return {loader,restore(){globalThis.fetch=previous.fetch;globalThis.location=previous.location;delete globalThis.__syntheticAbiChecks;}};
}

async function coreObserver(loader){
  const raw=await readFile(new URL('../../../../core/src/swaps/basicswap/protocol-bridge-host.ts',import.meta.url),'utf8');const ast=ts.createSourceFile('host.ts',raw,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const declaration=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='observeHistoricalSettledSources');assert(declaration);
  const source=declaration.getText(ast).replace(/^export /,'').replace("await import('@smirk/internal/protocol-owner-wasm')",'await Promise.resolve(mockProduct)');
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const host={},binding={},state={original:false,readback:'checkpoint',committed:'checkpoint',revision:1,runtime:{signal:new AbortController().signal,client:{},hasPendingIo:()=>false,assertCurrent(){}}},funding={capsuleDigest32:'e'.repeat(64),fundingTxid32:'f'.repeat(64)},calls=[];
  const recipients=new WeakMap([[binding,{state,funding}]]),hosts=new WeakMap([[state,binding]]);
  const observer=new Function('settlementPair','mockProduct','historicalRecipients','historicalRecipientHosts','settledSourceIoUnknown','settlementOwner','settlementOwnerFromState','historicalRecipientMetadata','settlementObject','transportLtc','refused',js+';return observeHistoricalSettledSources;')(
   (actual)=>{assert.equal(actual,state);return LEGACY_NATIVE_CHAIN_PAIR;},loader,recipients,hosts,new WeakSet(),()=>state,()=>{},(_state,text)=>JSON.parse(text),value=>value,async()=>{calls.push('ltc');throw new Error('synthetic stop');},()=>new Error('guard'));
  return {observer,binding,host,actor:new loader.PlatformLeaderSettlement(),calls};
}

test('actual loader binds the frozen proof class and the actual Core observer reaches its source path',async()=>{
 const x=await load();try{
  assert.equal(x.loader.PlatformSettledSources,undefined);await x.loader.default();assert.equal(globalThis.__syntheticAbiChecks,1);
  const proof=x.loader.PlatformSettledSources;assert.equal(typeof proof,'function');assert(Object.isFrozen(proof)&&Object.isFrozen(proof.prototype));
  for(const name of ['PlatformOwnedJournal','PlatformHistoricalPrepared','PlatformLeaderSettlement','PlatformSettledSources'])assert.equal(typeof x.loader[name],'function');
  for(const name of ['PlatformFollowerFundingOrigin','PlatformFollowerRecoveryIssued','PlatformReverseFollowerFundingOrigin','PlatformReverseLeaderFundingOrigin'])assert.equal(Object.hasOwn(x.loader,name),false);
  const c=await coreObserver(x.loader);await assert.rejects(c.observer(c.binding,c.host,c.actor),/synthetic stop/);assert.deepEqual(c.calls,['ltc']);
 }finally{x.restore();}
});
test('actual loader refuses an unsealed proof class before exposing any class',async()=>{
 const x=await load(false);try{await assert.rejects(x.loader.default(),/Native settlement class is unavailable/);assert.equal(x.loader.PlatformSettledSources,undefined);assert.equal(x.loader.PlatformLeaderSettlement,undefined);}finally{x.restore();}
});

test('legacy loader omission makes the actual Core observer refuse before any source call',async()=>{
 const x=await load(true,true);try{await x.loader.default();assert.equal(x.loader.PlatformSettledSources,undefined);const c=await coreObserver(x.loader);await assert.rejects(c.observer(c.binding,c.host,c.actor),/guard/);assert.deepEqual(c.calls,[]);}finally{x.restore();}
});
