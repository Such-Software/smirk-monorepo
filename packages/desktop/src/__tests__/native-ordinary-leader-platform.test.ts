/** Actual platform adapter with modeled native IPC; this does not qualify a native package. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {ChromeLocalStorage,capturedChromeLocalStorageMatches} from '../../../core/src/state/platform';
async function fixture(){
 const source=await readFile(new URL('../native-ordinary-leader-platform.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('platform.ts',source,ts.ScriptTarget.Latest,true);
 const body=tree.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(tree)).join('\n');
 const code=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const area=Object.freeze({async get(){return{};},async set(){},async remove(){}}),events=Object.freeze({addListener(){},removeListener(){}});
 const storage=new ChromeLocalStorage({storage:{local:area,onChanged:events}}),invoke=()=>{},window:any={location:{href:'tauri://localhost/index.html'},__TAURI_INTERNALS__:{invoke}};window.top=window;
 let identifier='cash.smirk.wallet',version:Promise<string>|string='0.3.2',bundle='app',label='main',reads=0;
 const timers=new Map<object,()=>void>();const api=new Function('exports','getIdentifier','getVersion','getBundleType','getCurrentWebviewWindow','assertNativeFirstLeaderStorage','window','setTimeout','clearTimeout',code+';return exports;')(
 {},async()=>{reads++;return identifier;},async()=>{reads++;return version;},async()=>{reads++;return bundle;},()=>({label}),
 (value:unknown)=>{if(!capturedChromeLocalStorageMatches(value as any,area,events))throw Error('Synthetic adapter substitution refused');},window,
 (callback:()=>void)=>{const timer={};timers.set(timer,callback);return timer;},(timer:object)=>{timers.delete(timer);});
 return {api,storage,window,invoke,get reads(){return reads;},setIdentifier(value:string){identifier=value;},setVersion(value:Promise<string>|string){version=value;},setBundle(value:string){bundle=value;},setLabel(value:string){label=value;},expire(){for(const callback of [...timers.values()])callback();}};
}
test('desktop runtime reads native identity once and binds an opaque real captured adapter',async()=>{
 const f=await fixture();assert.equal(f.api.readOrdinaryLeaderPlatform(),undefined);
 const first=f.api.initializeOrdinaryLeaderPlatform(),second=f.api.initializeOrdinaryLeaderPlatform();assert.equal(first,second);await first;
 assert.equal(f.reads,3);const identity=f.api.readOrdinaryLeaderPlatform();assert.ok(Object.isFrozen(identity));assert.equal(identity.appIdentifier,'cash.smirk.wallet');
 const signal=new AbortController(),reference=f.api.captureOrdinaryLeaderStorage(f.storage,signal.signal);
 assert.equal(f.api.readOrdinaryLeaderStorage(reference,f.storage),identity);
 assert.throws(()=>f.api.readOrdinaryLeaderStorage({},f.storage));assert.throws(()=>f.api.readOrdinaryLeaderStorage({...reference},f.storage));
 assert.throws(()=>f.api.readOrdinaryLeaderStorage(reference,Object.create(ChromeLocalStorage.prototype)));
 signal.abort();assert.throws(()=>f.api.readOrdinaryLeaderStorage(reference,f.storage));f.api.closeOrdinaryLeaderStorage(reference);
});
test('wrong app, unknown bundle, foreign or development renderer never creates a context',async()=>{
 for(const change of [(f:any)=>f.setIdentifier('other.app'),(f:any)=>f.setVersion('unknown'),(f:any)=>f.setBundle('unpackaged'),(f:any)=>f.setLabel('browser-tab'),(f:any)=>{f.window.top={};},(f:any)=>{f.window.location.href='http://localhost:1420/';},(f:any)=>{f.window.location.href='https://example.invalid/';}]){
  const f=await fixture();change(f);await assert.rejects(async()=>f.api.initializeOrdinaryLeaderPlatform());assert.equal(f.api.readOrdinaryLeaderPlatform(),undefined);
  assert.throws(()=>f.api.captureOrdinaryLeaderStorage(f.storage,new AbortController().signal));
 }
});
test('native runtime or invoke replacement invalidates an already captured context',async()=>{
 for(const change of [(f:any)=>f.setLabel('browser-tab'),(f:any)=>{f.window.__TAURI_INTERNALS__={invoke:f.invoke};},(f:any)=>{f.window.__TAURI_INTERNALS__.invoke=()=>{};}]){
  const f=await fixture();await f.api.initializeOrdinaryLeaderPlatform();const ref=f.api.captureOrdinaryLeaderStorage(f.storage,new AbortController().signal);change(f);assert.throws(()=>f.api.readOrdinaryLeaderStorage(ref,f.storage));
 }
});
test('late or failed native identity acquisition cannot be adopted after its bounded attempt',async()=>{
 const f=await fixture();let resolve!:(version:string)=>void;f.setVersion(new Promise<string>(yes=>{resolve=yes;}));
 const pending=f.api.initializeOrdinaryLeaderPlatform();f.expire();await assert.rejects(pending);resolve('0.3.2');await new Promise(yes=>setImmediate(yes));
 assert.equal(f.api.readOrdinaryLeaderPlatform(),undefined);f.setVersion('0.3.2');await f.api.initializeOrdinaryLeaderPlatform();assert.equal(f.api.readOrdinaryLeaderPlatform().surface,'desktop');
 const drift=await fixture();let done!:(version:string)=>void;drift.setVersion(new Promise<string>(yes=>{done=yes;}));const attempt=drift.api.initializeOrdinaryLeaderPlatform();drift.setLabel('browser-tab');done('0.3.2');await assert.rejects(attempt);assert.equal(drift.api.readOrdinaryLeaderPlatform(),undefined);
});
