import {LEGACY_NATIVE_CHAIN_PAIR,nativeChainPair,nativePairAlgorithm,nativePairFromAlgorithm,nativePairFromDirection,nativePairDirectionTag} from '../chain-pair';
/** Actual private registry and transport bodies with inert native epochs, never a native enrollment. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
function gate(){let resolve!:()=>void;return{promise:new Promise<void>(yes=>{resolve=yes;}),resolve:()=>resolve()};}
async function model(){
 const declarations=async(path:string,names:readonly string[])=>{const source=ts.createSourceFile(path,await readFile(new URL(path,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);return names.map(name=>{const node=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(source).replace(/^export /,'');}).join('\n');};
 const bridge=await declarations('../protocol-bridge-host.ts',['firstOriginalForState','checkFirstOriginalState','checkFirstSettlementState','settlementTransport','refreshSettlementTransportNative']);
 const transport=await declarations('../settlement-transport.ts',['check','frameLive','publishOne','post']);
 const code=ts.transpileModule(bridge+'\n'+transport,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const originals=new WeakMap(),hosts=new WeakMap(),scopes=new WeakMap(),host={},grant={},signal=new AbortController(),wallet={},policy={surface:'native-desktop-macos'},enrollment={};
 let native=true,local=true,waiting:Promise<void>|undefined,checks=0,posts=0;
 const current=()=>{if(!local||signal.signal.aborted)throw Error('Local original retired');};
 const parent={stopped:false,admission:{signal:signal.signal,assertCurrent:current}},child={stopped:false,leader:{parent},admission:{assertCurrent:current}};
 const terminals:Promise<void>[]=[],client={getWalletApiStyle:()=> 'namespaced',async request(){posts++;return{data:{ok:true}};}};
 const state={closed:false,original:child,wallet,runtime:{client,signal:signal.signal,trackTerminal(value:Promise<void>){terminals.push(value);}}};
 const original={enrollment,wallet,parent,policy};originals.set(parent,original);hosts.set(state,original);
 const consent={state,signal:signal.signal};
 const values={settlementPair(value:unknown){assert.equal(value,state);return LEGACY_NATIVE_CHAIN_PAIR;},firstNativeLeaderOriginals:originals,firstNativeLeaderHosts:hosts,settlementTransportOwners:scopes,
  WalletKeystore:{assertFirstNativeLeaderEnrollment(ref:object,w:object,s:AbortSignal){current();assert.equal(ref,enrollment);assert.equal(w,wallet);assert.equal(s,signal.signal);return policy;},assertFirstNativeLeaderHost(ref:object,w:object,p:object,h:object){current();assert.equal(ref,enrollment);assert.equal(w,wallet);assert.equal(p,parent);assert.equal(h,state);return policy;},async checkFirstNativeLeaderEnrollment(){checks++;if(waiting)await waiting;if(!native)throw Error('Native epoch retired');return policy;}},
  refused:()=>Error('Original continuity refused'),settlementOwnerFromState(s:typeof state){current();if(s!==state||s.closed)throw Error('Settlement retired');},
  settlementGrant(h:object,g:object){current();if(h!==host||g!==grant)throw Error('Foreign settlement');return consent;},wallClock:()=>Date.now(),WebSocket:Socket,
  limits:()=>({wasTracked:()=>true}),failure:()=>({error:'unknown'})};
 const actual=new Function(...Object.keys(values),code+';return {settlementTransport,refreshSettlementTransportNative,checkFirstOriginalState,checkFirstSettlementState,publishOne,post};')(...Object.values(values));
 const scope=actual.settlementTransport(host,grant,['release-msg5']);
 return{actual,scope,parent,child,state,original,originals,hosts,terminals,signal,get checks(){return checks;},get posts(){return posts;},hold(p:Promise<void>){waiting=p;},revoke(){native=false;},revokeLocal(){local=false;}};
}
class Socket extends EventTarget {
 static instances:Socket[]=[];sent:string[]=[];closedRequested=false;
 constructor(_url:string){super();Socket.instances.push(this);}
 send(frame:string){this.sent.push(frame);}
 close(){this.closedRequested=true;}
 open(){this.dispatchEvent(new Event('open'));}
 closed(){this.dispatchEvent(new Event('close'));}
}
test('native epoch loss while MSG5 socket opens blocks send and retains pending native check until retirement',async()=>{
 Socket.instances=[];const f=await model(),held=gate();f.hold(held.promise);
 const pending=f.actual.publishOne(f.scope,'wss://inert.example.invalid','fixed-msg5','event',BigInt(Math.floor(Date.now()/1000)+600));
 const socket=Socket.instances[0]!;socket.open();await turn();assert.equal(f.checks,1);assert.equal(socket.sent.length,0);
 f.revoke();f.signal.abort();socket.closed();assert.equal(await pending,false);
 let retired=false;void Promise.all(f.terminals).then(()=>{retired=true;});await turn();assert.equal(retired,false);
 held.resolve();await Promise.all(f.terminals);assert.equal(socket.sent.length,0);
});
test('replacement original and descendant registries cannot survive a native check await',async()=>{
 for(const replace of ['parent','descendant','original'] as const){const f=await model(),held=gate();f.hold(held.promise);
  const pending=f.actual.refreshSettlementTransportNative(f.scope);const refusal=assert.rejects(pending);await turn();
  if(replace==='parent')f.originals.set(f.parent,{...f.original});
  else if(replace==='descendant')f.hosts.set(f.state,{...f.original});
  else f.state.original={...f.child,leader:{parent:{...f.parent}}};
  held.resolve();await refusal;assert.equal(f.posts,0);
 }
});
test('native revocation during HTTP preparation blocks the next request after its asynchronous check',async()=>{
 const f=await model(),held=gate();f.hold(held.promise);
 const pending=f.actual.post(f.scope,'/inert',{},4096);await turn();assert.equal(f.checks,1);assert.equal(f.posts,0);
 f.revoke();held.resolve();assert((await pending).error);assert.equal(f.posts,0);
});
