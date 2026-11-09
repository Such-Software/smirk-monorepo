/** Actual early-entry body with synthetic UI and Core ports. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {h,render} from 'preact';
import {useEffect,useRef,useState} from 'preact/hooks';
import {installMiniDom,miniDocument,byTestId,click} from '../../../../ui/src/components/__tests__/mini-dom';

const flush=()=>new Promise<void>(done=>setImmediate(done));
function deferred(){let resolve!:()=>void,reject!:(error:unknown)=>void;const promise=new Promise<void>((done,fail)=>{resolve=done;reject=fail;});return {promise,resolve,reject};}
class SyntheticFile {size=52;async arrayBuffer(){return new Uint8Array(this.size).buffer;}}
async function fixture(available=true){
 const source=await readFile(new URL('../portable-follower-recovery-entry.tsx',import.meta.url),'utf8');
 const tree=ts.createSourceFile('entry.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 const body=tree.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getText(tree).replace(/^export /,'')).join('\n');
 const code=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None,jsx:ts.JsxEmit.React,jsxFactory:'h'}}).outputText;
 const restore=installMiniDom(),root=miniDocument.createElement('div'),ready=deferred(),calls:string[]=[];
 const browserWindow={addEventListener(){},removeEventListener(){},location:{assign(href:string){calls.push('navigate-'+href);}}};
 (miniDocument as unknown as {addEventListener:()=>void;removeEventListener:()=>void}).addEventListener=()=>{};
 (miniDocument as unknown as {addEventListener:()=>void;removeEventListener:()=>void}).removeEventListener=()=>{};
 let backend='https://selected.invalid/api/v1',style='namespaced',generation=0,occupied=false,coreCleanupFailed=false,holding:ReturnType<typeof deferred>|undefined,closing:ReturnType<typeof deferred>|undefined;
 const api={getBaseUrl:()=>backend,getWalletApiStyle:()=>style,getBackendGeneration:()=>generation};
 const port={async openPortable(_password:string,_bytes:Uint8Array,mode:string){calls.push('open-'+mode);await holding?.promise;
  if(coreCleanupFailed)throw new AggregateError([Error('Synthetic Core cleanup failed.')],'Portable opening and retirement failed.');
  if(occupied)throw Error('occupied profile');
  return {view:()=>({mode:'historical-only'}),subscribe:()=>()=>{},async close(){calls.push('close');await closing?.promise;}};}};
 const env={h,useEffect,useRef,useState,api,window:browserWindow,File:SyntheticFile,MAX_NATIVE_SETTLEMENT_BACKUP_BYTES:32*1024*1024,
  applyBackendConfig:(value:{url:string;apiStyle:string})=>{calls.push('select');backend=value.url;style=value.apiStyle;generation++;},
  NativeFollowerRecoveryController:port,NativeFollowerRecoveryPanel:(props:{onOpen:(file:SyntheticFile)=>void;onClose:()=>void})=>h('section',null,
   h('button',{'data-testid':'synthetic-open',onClick:()=>props.onOpen(new SyntheticFile())},'Open'),
   h('button',{'data-testid':'synthetic-cancel',onClick:props.onClose},'Cancel')),
  portableFollowerImportSource:available?{selected:true}:null,
  readNativeSwapSourcePolicy:()=>({followerRecovery:available?'available':'unavailable'}),onBackendMovedElsewhere:()=>()=>{},nativeMakerRelaySelection:()=>[],
 };
 const parts=new Function(...Object.keys(env),code+';return {Entry:PortableFollowerRecoveryEntry,Link:PortableFollowerRecoveryLink,route:isPortableFollowerRecoveryRoute};')(...Object.values(env)) as {
  Entry:(props:{backendReady:Promise<void>})=>unknown;Link:()=>unknown;route:(href:string)=>boolean};
 const Entry=parts.Entry;
 render(h(Entry,{backendReady:ready.promise}),root as unknown as Element);await flush();
 return {root,calls,ready,restore,link:parts.Link,route:parts.route,occupied(){occupied=true;},failCoreCleanup(){coreCleanupFailed=true;},hold(){holding=deferred();return holding;},holdClose(){closing=deferred();return closing;},async open(){click(byTestId(root,'synthetic-open')!);await flush();},
  async cancel(){click(byTestId(root,'synthetic-cancel')!);await flush();},
  select(){click(byTestId(root,'portable-recovery-select-backend')!);},forceSelect(){const button=byTestId(root,'portable-recovery-select-backend')!;const event={type:'click',target:button,currentTarget:button,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},stopPropagation(){}};for(const handler of button.listeners.get('click')??[])handler.call(button,event);},password(){(byTestId(root,'portable-recovery-password') as unknown as HTMLInputElement).value='synthetic-password';},
  cleanup(){render(null,root as unknown as Element);restore();}};
}
test('entry and return links force a document navigation through the owned query route',async()=>{
 const f=await fixture(),linkRoot=miniDocument.createElement('div');render(h(f.link,{}),linkRoot as unknown as Element);
 const enter=byTestId(linkRoot,'portable-recovery-enter'),back=byTestId(f.root,'portable-recovery-return');
 assert.equal(enter?.getAttribute('href'),'popup.html?followerRecovery=1');assert.equal(back?.getAttribute('href'),'popup.html');
 assert.equal(f.route('chrome-extension://test/popup.html#follower-recovery'),false);
 assert.equal(f.route('chrome-extension://test/popup.html?followerRecovery=1'),true);
 assert.equal(f.route('chrome-extension://test/popup.html'),false);
 render(null,linkRoot as unknown as Element);f.cleanup();
});
test('early recovery entry has no backend request or Core call before explicit selection',async()=>{
 const f=await fixture();await f.open();assert.deepEqual(f.calls,[]);
 f.ready.resolve();await flush();await f.open();assert.deepEqual(f.calls,[]);
 f.select();await flush();f.password();await f.open();assert.deepEqual(f.calls,['select','open-fresh-import']);f.cleanup();
});
test('source-closed entry refuses before file, password, and Core',async()=>{
 const closed=await fixture(false);closed.ready.resolve();await flush();await flush();closed.forceSelect();closed.password();await closed.open();assert.deepEqual(closed.calls,[]);closed.cleanup();
});
test('occupied profile is reported without an ordinary wallet session',async()=>{
 const occupied=await fixture();await occupied.open();occupied.ready.resolve();await flush();await flush();occupied.select();await flush();occupied.password();occupied.occupied();await occupied.open();
 assert.deepEqual(occupied.calls,['select','open-fresh-import']);assert.match(occupied.root.textContent,/occupied profile/);occupied.cleanup();
});
test('cancel joins a held historical opening and closes any late handle',async()=>{
 const f=await fixture();await f.open();f.ready.resolve();await flush();f.select();await flush();f.password();
 const gate=f.hold();await f.open();assert(f.calls.includes('open-fresh-import'));await f.cancel();
 assert(!f.calls.includes('close'));gate.resolve();await flush();await flush();
 assert(f.calls.includes('close'));f.cleanup();
});
test('return navigation waits for the active historical owner to retire',async()=>{
 const f=await fixture();await f.open();f.ready.resolve();await flush();f.select();await flush();f.password();await f.open();
 const gate=f.holdClose();click(byTestId(f.root,'portable-recovery-return')!);await flush();
 assert(f.calls.includes('close'));assert(!f.calls.includes('navigate-popup.html'));
 gate.resolve();await flush();assert(f.calls.includes('navigate-popup.html'));f.cleanup();
});
test('Return refuses when a canceled opening acquires a late handle whose close fails',async()=>{
 const f=await fixture();await f.open();f.ready.resolve();await flush();f.select();await flush();f.password();
 const opening=f.hold(),closing=f.holdClose();await f.open();click(byTestId(f.root,'portable-recovery-return')!);
 assert(!f.calls.includes('navigate-popup.html'));opening.resolve();await flush();
 assert(f.calls.includes('close'));closing.reject(Error('Synthetic native close failed.'));await flush();await flush();
 assert(!f.calls.includes('navigate-popup.html'));assert.match(f.root.textContent,/retirement did not settle/);
 f.cleanup();
});
test('Core opening cleanup aggregate blocks Return while an ordinary refusal may leave',async()=>{
 const failed=await fixture();await failed.open();failed.ready.resolve();await flush();failed.select();await flush();failed.password();failed.failCoreCleanup();await failed.open();
 click(byTestId(failed.root,'portable-recovery-return')!);await flush();assert(!failed.calls.includes('navigate-popup.html'));failed.cleanup();
 const ordinary=await fixture();await ordinary.open();ordinary.ready.resolve();await flush();ordinary.select();await flush();ordinary.password();ordinary.occupied();await ordinary.open();
 click(byTestId(ordinary.root,'portable-recovery-return')!);await flush();assert(ordinary.calls.includes('navigate-popup.html'));ordinary.cleanup();
});
