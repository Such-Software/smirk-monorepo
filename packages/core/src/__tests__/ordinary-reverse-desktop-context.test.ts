/** Actual Core context methods with modeled native IPC and owner fields; no financial qualification. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {ChromeLocalStorage,capturedChromeLocalStorageMatches} from '../state/platform';
import {canonicalJson} from '../state/session-state';
async function fixture(){
 const source=await readFile(new URL('../keystore.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('keystore.ts',source,ts.ScriptTarget.Latest,true);
 const owner=tree.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WalletKeystore') as ts.ClassDeclaration;
 const names=['prepareOrdinaryReverseMakerDesktopContext','prepareOrdinaryReverseRequesterDesktopContext','prepareOrdinaryReverseDesktopContext','captureOrdinaryReverseDesktopContext','assertOrdinaryReverseDesktopContext','assertOrdinaryReverseMakerDesktopContext','assertOrdinaryReverseRequesterDesktopContext'];
 const methods=owner.members.filter(node=>ts.isMethodDeclaration(node)&&ts.isIdentifier(node.name)&&names.includes(node.name.text));for(const name of names)assert.ok(methods.some(node=>ts.isMethodDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text===name),`Missing Core context method: ${name}`);
 const unit=ts.createSourceFile('context.ts','export class WalletKeystore{'+methods.map(node=>node.getText(tree)).join('\n')+'}',ts.ScriptTarget.Latest,true);
 const transformed=ts.transform(unit,[context=>{const visit=(node:ts.Node):ts.VisitResult<ts.Node>=>{
  if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword){assert.equal((node.arguments[0] as ts.StringLiteral).text,'@smirk/internal/native-ordinary-leader-platform');return context.factory.createCallExpression(context.factory.createPropertyAccessExpression(context.factory.createIdentifier('Promise'),'resolve'),undefined,[context.factory.createIdentifier('testPlatform')]);}
  return ts.visitEachChild(node,visit,context);
 };return node=>ts.visitNode(node,visit) as ts.SourceFile;}]);
 const printed=ts.createPrinter().printFile(transformed.transformed[0]!);transformed.dispose();const code=ts.transpileModule(printed,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 const listeners=new Set<(...args:any[])=>void>(),area=Object.freeze({async get(){return{};},async set(){},async remove(){}}),events=Object.freeze({addListener(fn:(...args:any[])=>void){listeners.add(fn);},removeListener(fn:(...args:any[])=>void){listeners.delete(fn);}});
 const storage=new ChromeLocalStorage({storage:{local:area,onChanged:events}}),wallet={},controller=new AbortController(),owners=new WeakMap(),contexts={maker:new WeakMap(),requester:new WeakMap()},pending={maker:new WeakMap(),requester:new WeakMap()};
 let policy:any={purpose:'historical-reverse-maker',surface:'desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleTypes:['app']},runtime:any={surface:'desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleType:'app'},initialize:()=>Promise<void>=async()=>{},captures=0,closed=0;
 let requesterPolicy:any={...policy,purpose:'historical-reverse-requester'};
 const references=new WeakMap<object,{closed:boolean}>();
 const platform={async initializeOrdinaryLeaderPlatform(){await initialize();},captureOrdinaryLeaderStorage(value:unknown,signal:AbortSignal){assert.equal(value,storage);assert.equal(signal,controller.signal);assert.equal(capturedChromeLocalStorageMatches(storage,area,events),true);captures++;const reference={};references.set(reference,{closed:false});return reference;},readOrdinaryLeaderStorage(reference:object,value:unknown){const state=references.get(reference);if(!state||state.closed||value!==storage)throw Error('Synthetic platform binding refused');return runtime;},closeOrdinaryLeaderStorage(reference:object){const state=references.get(reference);if(!state)throw Error('Synthetic unknown platform reference');if(!state.closed){state.closed=true;closed++;}}};
 const api=new Function('exports','reverseDesktopSupport','ltcWalletOwners','reverseDesktopContexts','reverseDesktopAcquisitions','ChromeLocalStorage','canonicalJson','KEYSTORE_KEY','testPlatform',code+';return exports.WalletKeystore;')({},(participant:string)=>participant==='maker'?policy:requesterPolicy,owners,contexts,pending,ChromeLocalStorage,canonicalJson,'synthetic-header',platform);
 const instance:any=new api();Object.assign(instance,{storage,lockGeneration:1,captureSessionSignal(value:unknown){this.assertUnlockedWallet(value);return controller.signal;},assertUnlockedWallet(value:unknown){if(value!==wallet||owners.get(wallet)!==instance||controller.signal.aborted)throw Error('Synthetic wallet revoked');}});owners.set(wallet,instance);
 return {api,instance,wallet,controller,storage,contexts,listeners,get captures(){return captures;},get closed(){return closed;},get policy(){return policy;},setPolicy(value:unknown){policy=value;},get requesterPolicy(){return requesterPolicy;},setRequesterPolicy(value:unknown){requesterPolicy=value;},setRuntime(value:object){runtime=value;},setInitialize(value:()=>Promise<void>){initialize=value;},headerChanged(){for(const listener of [...listeners])listener({'synthetic-header':{}},'local');}};
}
test('reverse desktop acquisition is serialized per participant and verifies the exact UI storage',async()=>{
 const f=await fixture();let release!:()=>void;f.setInitialize(()=>new Promise<void>(yes=>{release=yes;}));
 const first=f.instance.prepareOrdinaryReverseMakerDesktopContext(f.wallet),second=f.instance.prepareOrdinaryReverseMakerDesktopContext(f.wallet);await new Promise(yes=>setImmediate(yes));release();await Promise.all([first,second]);
 assert.equal(f.captures,1);assert.equal(f.api.assertOrdinaryReverseMakerDesktopContext(f.wallet,f.policy,f.storage).appIdentifier,'cash.smirk.wallet');
 assert.throws(()=>f.api.assertOrdinaryReverseMakerDesktopContext(f.wallet,f.policy,{}));assert.throws(()=>f.api.assertOrdinaryReverseRequesterDesktopContext(f.wallet,f.policy,f.storage));assert.equal(f.contexts.maker.has(f.wallet),true);
 f.setInitialize(async()=>{});await f.instance.prepareOrdinaryReverseRequesterDesktopContext(f.wallet);assert.equal(f.captures,2);assert.equal(f.api.assertOrdinaryReverseRequesterDesktopContext(f.wallet,f.requesterPolicy,f.storage).appIdentifier,'cash.smirk.wallet');
 assert.throws(()=>f.api.assertOrdinaryReverseRequesterDesktopContext(f.wallet,f.policy,f.storage));assert.throws(()=>f.api.assertOrdinaryReverseMakerDesktopContext(f.wallet,f.requesterPolicy,f.storage));
 f.headerChanged();assert.equal(f.contexts.maker.has(f.wallet),false);assert.equal(f.contexts.requester.has(f.wallet),false);assert.equal(f.closed,2);assert.equal(f.listeners.size,0);
});
test('reverse closed source and revoked late native acquisition register no context',async()=>{
 for(const participant of ['Maker','Requester']){
  const closed=await fixture();if(participant==='Maker')closed.setPolicy(null);else closed.setRequesterPolicy(null);await assert.rejects(closed.instance['prepareOrdinaryReverse'+participant+'DesktopContext'](closed.wallet));assert.equal(closed.captures,0);
  const f=await fixture();let release!:()=>void;f.setInitialize(()=>new Promise<void>(yes=>{release=yes;}));const pending=f.instance['prepareOrdinaryReverse'+participant+'DesktopContext'](f.wallet);await new Promise(yes=>setImmediate(yes));f.instance.lockGeneration++;release();await assert.rejects(pending);assert.equal(f.captures,0);assert.equal(f.contexts.maker.has(f.wallet),false);assert.equal(f.contexts.requester.has(f.wallet),false);assert.equal(f.listeners.size,0);
 }
});
test('reverse wallet lock retires both contexts and changed policy retires only its participant',async()=>{
 const f=await fixture();await f.instance.prepareOrdinaryReverseMakerDesktopContext(f.wallet);await f.instance.prepareOrdinaryReverseRequesterDesktopContext(f.wallet);f.setPolicy({...f.policy,reviewSha256:'changed'});
 assert.throws(()=>f.api.assertOrdinaryReverseMakerDesktopContext(f.wallet,f.policy,f.storage));assert.equal(f.contexts.maker.has(f.wallet),false);assert.equal(f.contexts.requester.has(f.wallet),true);assert.equal(f.closed,1);
 f.controller.abort();assert.equal(f.contexts.requester.has(f.wallet),false);assert.equal(f.closed,2);assert.equal(f.listeners.size,0);
});
test('reverse runtime mismatch retires the exact retained context',async()=>{
 const f=await fixture();await f.instance.prepareOrdinaryReverseRequesterDesktopContext(f.wallet);f.setRuntime({surface:'desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.3',windowLabel:'main',bundleType:'app'});
 assert.throws(()=>f.api.assertOrdinaryReverseRequesterDesktopContext(f.wallet,f.requesterPolicy,f.storage));assert.equal(f.contexts.requester.has(f.wallet),false);assert.equal(f.closed,1);assert.equal(f.listeners.size,0);
});
