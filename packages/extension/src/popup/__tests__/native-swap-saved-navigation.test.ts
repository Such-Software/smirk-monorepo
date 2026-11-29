/** Exercise the actual navigation and popup handoff callbacks with synthetic state only. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import ts from 'typescript';
const source=await readFile(new URL('../index.tsx',import.meta.url),'utf8');
const tree=ts.createSourceFile('index.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function callback(name:string){let found:ts.VariableDeclaration|undefined;const visit=(n:ts.Node)=>{if(ts.isVariableDeclaration(n)&&n.name.getText(tree)===name)found=n;ts.forEachChild(n,visit);};visit(tree);assert.ok(found?.initializer);return ts.transpileModule('return ('+found.initializer.getText(tree)+');',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;}
test('saved entry and authoring entry only navigate, without acquiring a native owner',async()=>{
 for(const [entry,expected] of [['saved','swap/native/saved'],['browse','swap/native/browse'],['my-offers','swap/native/my-offers']] as const){const paths:string[]=[];const run=new Function('ACTION_POPUP','nativeEntry','findActiveSwapWindow','activeWindowScope','router',callback('openNativeView'))(false,entry,()=>null,'test',{async navigate(v:string){paths.push(v);}});await run();assert.deepEqual(paths,[expected]);}
});
test('an active swap takes priority over fresh discovery', async () => {
 const events:string[]=[];
 const open=new Function('ACTION_POPUP','nativeEntry','findActiveSwapWindow','activeWindowScope','router',callback('openNativeView'))(
  false,'browse',()=>({open:async()=>events.push('focused')}),'test',{navigate:async()=>events.push('navigated')});
 await open(); assert.deepEqual(events,['focused']);
});
async function transferFixture(options:{active?:boolean;changeRoute?:boolean;changeWallet?:boolean;changeBackend?:boolean;lateActor?:boolean;lateRoute?:boolean}={}){
 const events:string[]=[],wallet={fingerprint:'synthetic'},other={fingerprint:'other'};let route='swap/native/saved',currentWallet=wallet,epoch=1,stored:any;
 const deps={ACTION_POPUP:true,findActiveSwapWindow:()=>null,activeWindowScope:'test',nativeCurrentWallet:()=>currentWallet,backendScope:()=>({url:'https://example.invalid/',current:()=>true}),api:{getBackendGeneration:()=>epoch,getWalletApiStyle:()=> 'namespaced'},nativeManagerRef:{current:options.active?{}:null},captureNativeDraft:()=>({snapshot:{draft:{}}}),router:{async get(){return {current:route};}},assertNativeDraft(){},initialNativeDraftState:()=>({draft:{}}),nativeDraftPair:()=>({id:'btc-xmr'}),nativeSwapDraft:(x:unknown)=>x,readNativeBackendChoice:async()=>{if(options.changeRoute)route='swap/native/my-offers';if(options.changeWallet)currentWallet=other;if(options.changeBackend)epoch++;return 1;},nativeSwapIntent:(x:unknown)=>x,crypto:{randomUUID:()=> 'synthetic-id'},writeNativeSwapIntent:async(_:unknown,_id:unknown,intent:unknown)=>{events.push('write');stored=intent;if(options.lateActor)deps.nativeManagerRef.current={};},sessionStorage:{},chrome:{runtime:{getURL:(x:string)=>x},tabs:{async create(){events.push('tab');if(options.lateRoute)route='swap/native/my-offers';}}},window:{close(){events.push('close');}}};
 const fn=new Function(...Object.keys(deps),callback('openNativePersistent'))(...Object.values(deps));return {fn,events,get stored(){return stored;}};
}
test('cold saved handoff transfers only a saved-index intent after explicit click',async()=>{
 const f=await transferFixture();assert.deepEqual(f.events,[]);await f.fn();assert.equal(f.stored.action,'saved');assert.equal(f.stored.savedId,null);assert.deepEqual(f.events,['write','tab','close']);
});
test('fresh popup entry hands the selected role to a persistent wallet with one click', async () => {
 for(const role of ['browse','my-offers'] as const) {
  const f=await transferFixture();
  const open=new Function('ACTION_POPUP','nativeEntry','findActiveSwapWindow','activeWindowScope','openNativePersistent',callback('openNativeView'))(
   true,role,()=>null,'test',f.fn);
  await open();
  assert.equal(f.stored.action, role==='browse'?'browse':'draft');
  assert.deepEqual(f.events,['write','tab','close']);
 }
});
test('retained session, changed route and changed wallet never open or close another surface',async()=>{
 for(const options of [{active:true},{changeRoute:true},{changeWallet:true},{changeBackend:true}]){const f=await transferFixture(options);await assert.rejects(f.fn());assert.deepEqual(f.events,[]);}
});


test('a newly retained actor prevents opening or closing a surface after intent write',async()=>{
 const f=await transferFixture({lateActor:true});await assert.rejects(f.fn());assert.deepEqual(f.events,['write']);
});

test('saved handoff opens the saved index without adopting a draft or an actor',async()=>{
 let effect:ts.ArrowFunction|undefined;const visit=(n:ts.Node)=>{if(ts.isCallExpression(n)&&n.expression.getText(tree)==='useEffect'&&n.arguments[0]&&ts.isArrowFunction(n.arguments[0])&&n.getText(tree).includes('readNativeSwapHandoff'))effect=n.arguments[0];ts.forEachChild(n,visit);};visit(tree);assert.ok(effect);
 const code=ts.transpileModule('return ('+effect.getText(tree)+');',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const paths:string[]=[],events:string[]=[],wallet={fingerprint:'synthetic'},snapshot={scope:{},draft:{}},url='https://wallet.invalid/popup.html?nativeIntent=11111111-1111-1111-1111-111111111111';
 const deps={nativeWallet:wallet,backendSelectionResolved:true,nativeTransferRead:{current:false},nativeTransferOrigin:{current:{id:'11111111-1111-1111-1111-111111111111',snapshot}},window:{location:{href:url},history:{replaceState(){events.push('cleared');}}},nativeScopeNow:()=>snapshot.scope,nativeDraftSnapshotCurrent:()=>true,nativeDraftRef:{current:snapshot},backendScope:()=>({url:'https://example.invalid/',current:()=>true}),api:{getBackendGeneration:()=>1,getWalletApiStyle:()=> 'namespaced'},readNativeSwapHandoff:async()=> 'public',sessionStorage:{},nativeCurrentWallet:()=>wallet,readNativeBackendChoice:async()=>1,readNativeSwapIntent:()=>({action:'saved',draft:{}}),replaceNativeDraftState:()=>{throw Error('saved handoff must not adopt a draft');},writeNativeDraft:()=>{throw Error('saved handoff must not write a draft');},router:{async navigate(path:string){paths.push(path);}}};
 const fn=new Function(...Object.keys(deps),code)(...Object.values(deps));const cleanup=fn();await new Promise(resolve=>setTimeout(resolve,0));assert.deepEqual(paths,['swap/native/saved']);assert.deepEqual(events,['cleared']);cleanup();
});

test('route change during tab creation never closes the original surface',async()=>{
 const f=await transferFixture({lateRoute:true});await assert.rejects(f.fn());assert.deepEqual(f.events,['write','tab']);
});

test('persistent handoff focuses the existing scoped owner before touching the draft', async () => {
 const events:string[]=[];
 for(const available of [true,false]){
  events.length=0;
  const owner={async open(){events.push('focus');if(!available)throw new Error('window closed');}};
  const open=new Function('ACTION_POPUP','activeWindowScope','findActiveSwapWindow',callback('openNativePersistent'))(
   true,'test-scope',(scope:string)=>{assert.equal(scope,'test-scope');return owner;});
  if(available)await open();else await assert.rejects(open(),/window closed/);
  assert.deepEqual(events,['focus']);
 }
});
