import assert from 'node:assert/strict';
import test from 'node:test';
import {createInPopupApprovalQueue} from '../in-popup-approval';

test('navigation aborts only the matching pending approval and stale completion cannot resolve a new one',async()=>{
 const queue=createInPopupApprovalQueue(),first=new AbortController(),second=new AbortController();let visible:any=null;queue.subscribe(v=>{visible=v;});
 const req1={kind:'connect' as const,origin:{origin:'https://first.example'},requestedAssets:[]};
 const p1=queue.handlerFor({signal:first.signal,commit:async()=>{}})(req1);const old=visible;
 assert.notEqual(old,req1);assert.ok(Object.isFrozen(old));first.abort();assert.equal((await p1).approved,false);assert.equal(visible,null);
 const req2={kind:'connect' as const,origin:{origin:'https://second.example'},requestedAssets:[]};
 const p2=queue.handlerFor({signal:second.signal,commit:async()=>{}})(req2);const current=visible;
 queue.resolveRequest(old,{approved:false});assert.equal(visible,current);assert.equal(queue.guardFor(old),null);assert.ok(queue.guardFor(current));
 queue.resolveRequest(current,{approved:false});assert.equal((await p2).approved,false);
});

test('permission mutations cannot proceed after a canceled document effect',async()=>{
 const {documentPermissions}=await import('../document-permissions');const writes:string[]=[];
 const store={get:async()=>null,list:async()=>[],set:async()=>{writes.push('set');},remove:async()=>{writes.push('remove');}};
 const denied=documentPermissions(store,async()=>{throw Error('document canceled');});
 await assert.rejects(denied.remove('https://example.test'),/canceled/);await assert.rejects(denied.set({origin:'https://example.test',assets:[],grantedAt:1,lastUsedAt:1}),/canceled/);assert.deepEqual(writes,[]);
 const admitted=documentPermissions(store,async()=>{writes.push('commit');});await admitted.remove('https://example.test');assert.deepEqual(writes,['commit','remove']);
});

test('document effect refuses wallet and backend ABA both before and after native commit',async()=>{
 const {bindDocumentEffect}=await import('../document-permissions');const controller=new AbortController(),wallet={},other={};let generation=1,active:object|null=wallet,commits=0;
 let walletGeneration=1;const read=()=>({url:'https://example.test',generation,style:'namespaced',wallet:active,walletGeneration});
 let guard=bindDocumentEffect({signal:controller.signal,commit:async()=>{commits++;}},read);generation+=2;await assert.rejects(guard.commit(),/changed/);assert.equal(commits,0);
 generation=1;guard=bindDocumentEffect({signal:controller.signal,commit:async()=>{commits++;active=other;}},read);await assert.rejects(guard.commit(),/changed/);assert.equal(commits,1);
 active=wallet;guard=bindDocumentEffect({signal:controller.signal,commit:async()=>{}},read);walletGeneration++;await assert.rejects(guard.commit(),/changed/);
 active=null;guard=bindDocumentEffect({signal:controller.signal,commit:async()=>{}},read);active=wallet;await assert.doesNotReject(guard.commit());
});

test('one pending request admits only one execution and a canceled request cannot claim',async()=>{
 const queue=createInPopupApprovalQueue(),controller=new AbortController();let request:any;queue.subscribe(value=>{request=value;});
 const pending=queue.handlerFor({signal:controller.signal,commit:async()=>{}})({kind:'connect',origin:{origin:'https://example.test'},requestedAssets:[]});const captured=request;
 assert.equal(queue.claimExecution(captured),true);assert.equal(queue.claimExecution(captured),false);
 controller.abort();assert.equal((await pending).approved,false);assert.equal(queue.claimExecution(captured),false);
});

test('actual Browse approval handler starts the same pending effect at most once',async()=>{
 const {readFile}=await import('node:fs/promises');const ts=await import('typescript');
 const text=await readFile(new URL('../../popup/routes/browse.tsx',import.meta.url),'utf8'),tree=ts.createSourceFile('browse.tsx',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let init:any;const visit=(node:any)=>{if(ts.isVariableDeclaration(node)&&node.name.getText(tree)==='handleApprove')init=node.initializer;ts.forEachChild(node,visit);};visit(tree);assert.ok(init);
 const code=ts.transpileModule(`const execute=${init.getText(tree)};return execute`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const queue=createInPopupApprovalQueue(),controller=new AbortController();let pending:any;queue.subscribe(value=>{pending=value;});
 const result=queue.handlerFor({signal:controller.signal,commit:async()=>{}})({kind:'connect',origin:{origin:'https://example.test'},requestedAssets:[]});
 let calls=0,release!:()=>void;const deps={pending,queue,normalizePaymentAmount:(request:any)=>({request}),walletStateRef:{current:{kind:'unlocked',wallet:{}}},requiresEffectGuard:true,
  executeApproval:async()=>{calls++;await new Promise<void>(resolve=>{release=resolve;});return {approved:false};},authorizeOperation:()=>{},assertOperationSession:()=>{},ensureWasmInit:()=>{},send:()=>{},claimPublicTip:()=>{},readBootstrapCache:()=>{},rememberedBackendAccounts:()=>{},api:{getBaseUrl:()=>''},store:{load:()=>{},update:()=>{}}};
 const approve=new Function(...Object.keys(deps),code)(...Object.values(deps));const first=approve({kind:'connect',approvedAssets:[]});const second=approve({kind:'connect',approvedAssets:[]});await second;assert.equal(calls,1);release();await first;assert.equal((await result).approved,false);
});

test('local cancellation blocks native commit and any continuation',async()=>{
 const {bindDocumentEffect}=await import('../document-permissions');const controller=new AbortController();let calls=0;
 const guard=bindDocumentEffect({signal:controller.signal,commit:async()=>{calls++;}},()=>({url:'https://example.test',generation:1,style:'namespaced',wallet:null,walletGeneration:null}));
 controller.abort();await assert.rejects(guard.commit(),/canceled/);assert.equal(calls,0);
});
