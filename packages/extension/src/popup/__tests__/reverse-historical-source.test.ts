import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,type NativeChainPair} from '../../../../core/src/swaps/basicswap/chain-pair';
/** Actual read-only source checker with fixed modeled platform/module dependencies. No owner is minted. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {extensionPageOkFor} from './extension-page-fixture';
async function model(surface:'browser'|'desktop'='browser',pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR){
 const text=await readFile(new URL('../native-reverse-historical-source.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('source.ts',text,ts.ScriptTarget.Latest,true),node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='captureReverseHistoricalSource');assert(node);
 const transform:ts.TransformerFactory<ts.SourceFile>=context=>root=>ts.visitNode(root,function visit(n):ts.VisitResult<ts.Node>{
  if(ts.isCallExpression(n)&&n.expression.kind===ts.SyntaxKind.ImportKeyword){assert(ts.isStringLiteral(n.arguments[0]!));return ts.factory.createCallExpression(ts.factory.createIdentifier('fixedImport'),undefined,[n.arguments[0]!]);}return ts.visitEachChild(n,visit,context);
 }) as ts.SourceFile;
 const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None},transformers:{before:[transform]}}).outputText;
 const source={nativeInputsDigest32:'11'.repeat(32),productWasmDigest32:'22'.repeat(32),productGlueDigest32:'33'.repeat(32),walletWasmDigest32:'44'.repeat(32)};
 let policy:any={surface,extensionId:'a'.repeat(32),source},backend=true,live=true,generation=1;
 const wallet={},signal=new AbortController(),storage=Object.create(class ChromeLocalStorage{}.prototype),window:any={};window.top=window;
 const ChromeLocalStorage=storage.constructor,calls:string[]=[],metadata={selector:'fixed-reverse'},configuration={enabled:true,metadata},loaded={...source};
 const selected=(_surface:unknown,actualPair:unknown)=>{assert.equal(actualPair,pair);return policy;};
 const deps={LEGACY_NATIVE_CHAIN_PAIR,currentHistoricalReverseMakerSupport:selected,currentHistoricalReverseRequesterSupport:selected,ORDINARY_LEADER_BUILD_SURFACE:surface,canonicalJson:JSON.stringify,
  backendScope:()=>({current:()=>backend}),api:{getBackendGeneration:()=>generation},walletKeystore:{captureSessionSignal:(w:unknown)=>{assert.equal(w,wallet);return signal.signal;},assertUnlockedWallet:(w:unknown)=>{assert.equal(w,wallet);if(!live)throw Error('locked');},async prepareOrdinaryReverseMakerDesktopContext(){calls.push('prepare-maker');},async prepareOrdinaryReverseRequesterDesktopContext(){calls.push('prepare-requester');}},
  WalletKeystore:{assertOrdinaryReverseMakerDesktopContext(w:unknown,p:unknown,s:unknown){assert.equal(w,wallet);assert.equal(p,policy);assert.equal(s,storage);calls.push('check-maker');},assertOrdinaryReverseRequesterDesktopContext(w:unknown,p:unknown,s:unknown){assert.equal(w,wallet);assert.equal(p,policy);assert.equal(s,storage);calls.push('check-requester');}},
  fixedImport:async(id:string)=>{calls.push(id);if(id==='@smirk/internal/native-swap-product-config')return {configuration};if(id==='@smirk/wasm')return {walletWasmArtifactDigest:()=>({state:'ready',digest32:source.walletWasmDigest32})};throw Error('Unknown module');},
  nativeBackupArtifactSource:()=>loaded,REVERSE_PRODUCT_SELECTOR:'fixed-reverse',ChromeLocalStorage,storage,window,location:{protocol:'chrome-extension:',hostname:'a'.repeat(32)},chrome:{runtime:{id:'a'.repeat(32),getManifest:()=>({manifest_version:3})}},
 };
 const capture=new Function(...Object.keys(deps),'extensionPageOk',code+';return captureReverseHistoricalSource;')(...Object.values(deps),await extensionPageOkFor(deps.location));
 return {capture,wallet,calls,source,loaded,configuration,deps,signal,setPolicy(value:any){policy=value;},policy:()=>policy,lock(){live=false;},backend(){backend=false;},generation(){generation++;}};
}
test('historical support does not require initial admission, limits or a new-trade expiry',async()=>{
 for(const participant of ['maker','requester'] as const){const f=await model(),support=await f.capture(f.wallet,participant);assert.equal(support.initial,null);support.check(false);assert.throws(()=>support.check(true));assert.equal(support.fund,undefined);assert.equal(support.host,undefined);}
});
test('NULL historical source refuses before module loading or desktop preparation',async()=>{
 const f=await model('desktop');f.setPolicy(null);await assert.rejects(f.capture(f.wallet,'requester'));assert.deepEqual(f.calls,[]);
});
test('captured historical checks refuse source, artifact, platform, wallet and backend drift',async()=>{
 for(const drift of ['source','artifact','selector','platform','wallet','backend','generation','abort'] as const){
  const f=await model(),support=await f.capture(f.wallet,'requester');
  if(drift==='source')f.setPolicy({...f.policy(),extensionId:'b'.repeat(32)});
  if(drift==='artifact')f.loaded.productWasmDigest32='aa'.repeat(32);
  if(drift==='selector')f.configuration.metadata.selector='other';
  if(drift==='platform')f.deps.chrome.runtime.id='b'.repeat(32);
  if(drift==='wallet')f.lock();if(drift==='backend')f.backend();if(drift==='generation')f.generation();if(drift==='abort')f.signal.abort();
  assert.throws(()=>support.check(false),drift);
 }
});
test('desktop historical roles recheck the actual captured protocol storage singleton',async()=>{
 for(const participant of ['maker','requester'] as const){const f=await model('desktop'),support=await f.capture(f.wallet,participant);support.check(false);assert(f.calls.includes('prepare-'+participant));assert(f.calls.includes('check-'+participant));assert(!f.calls.includes('check-'+(participant==='maker'?'requester':'maker')));}
});


test('historical source selectors retain the explicit authenticated pair across rechecks',async()=>{
 for(const utxo of ['btc','ltc'] as const)for(const privacy of ['xmr','wow'] as const){const pair=nativePairFromAssets(utxo,privacy),f=await model('browser',pair);const support=await f.capture(f.wallet,'requester',pair);support.check(false);assert.equal(support.initial,null);f.setPolicy(null);assert.throws(()=>support.check(false));}
});
