import {LEGACY_NATIVE_CHAIN_PAIR,nativePairFromAssets,type NativeChainPair,nativePairAlgorithm,nativePairFromAlgorithm} from '../chain-pair';
import {settlementObject} from '../settlement-record';
import {assertNativeHistoricalProduct,nativeHistoricalTupleMatches} from '../../../internal/native-historical-product';
import {currentHistoricalFollowerSupport} from '../../../internal/native-ordinary-follower-admission';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {sha256} from '@noble/hashes/sha256';
import {hkdf} from '@noble/hashes/hkdf';
import {WalletKeystore} from '../../../keystore';
import {InMemoryStorage} from '../../../state/platform';
import {nativeFollowerRecoveryLocator,nativeFollowerOriginalNamespace} from '../follower-backup';
import {bytesToHex,hexToBytes,concatBytes} from '@noble/hashes/utils';

// Actual Core factory and claim bodies. Native, codec and storage dependencies are modeled.
// This checks authority ordering and cleanup, not ciphertext or browser qualification.
async function model(mode:'success'|'missing-store'|'late-wallet'|'ledger-mismatch'|'held-native'|'unsupported-source'|'missing-identity'|'copied-labels'|'receipt-only'='success',rawGeneration?:number,reverse=false,selectedPair:NativeChainPair=LEGACY_NATIVE_CHAIN_PAIR){
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const names=new Set(['restoreFollowerRecovery','followerProductSource','nativeProductIdentity','nativeProductSurface','nativeProductTuple','settlementObject','restoredFollowerNativeRetirement','claimRestoredFollowerRecovery','followerHash','followerJson','actualRecovery','economicTerms','economicAction','economicRecoveryForAction','restoredFollowerOrigin','restoredFollowerPair']);
 const nodes=tree.statements.filter(n=>ts.isFunctionDeclaration(n)&&n.name&&names.has(n.name.text)||ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&['restoredFollowerClaims','followerActionPins','followerEconomicActions'].includes(d.name.text)));
 const transform:ts.TransformerFactory<ts.SourceFile>=context=>root=>ts.visitNode(root,function visit(node):ts.VisitResult<ts.Node>{
  if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword){assert.equal(node.arguments.length,1);assert.ok(ts.isStringLiteral(node.arguments[0]!));assert.equal(node.arguments[0]!.text,'@smirk/internal/protocol-owner-wasm');return ts.factory.createCallExpression(ts.factory.createIdentifier('__fixedNativeModule'),undefined,[]);}return ts.visitEachChild(node,visit,context);
 }) as ts.SourceFile;
 const code=ts.transpileModule(nodes.map(n=>n.getText(tree).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None},transformers:{before:[transform]}}).outputText;
 const seed=new Uint8Array(64).fill(7),fingerprint=bytesToHex(sha256(sha256(seed)));
 const wallet={seed,fingerprint},abort=new AbortController(),states:any[]=[],hostStates=new WeakMap<object,any>();
 const h=(n:number)=>bytesToHex(new Uint8Array(32).fill(n)),checkpoint=new Uint8Array(40).fill(8);
 const wallet32=bytesToHex(sha256(concatBytes(new TextEncoder().encode('Smirk/native-wallet-scope/v1\0'),hexToBytes(fingerprint),new Uint8Array([1]))));
 const meta:any={schema:1,kind:'follower-recovery',wallet32,session32:h(3),graph32:h(4),source32:h(5),artifact32:h(6),v4Digest32:h(7),v4Revision:'4',msg4Receipt32:h(8),baseCapsuleDigest32:h(9),policyDigest32:h(10),watchReceiptDigest32:h(11),targetDigest32:h(12),revision:'1',checkpointDigest32:bytesToHex(checkpoint),c1:null,signedDeposit:null};
 const locator={wallet32,scope32:h(2),session32:h(3),capsule32:h(9),namespace32:h(14),...(reverse?{reverseOrigin:'reverse-maker-follower-v1'}:{})};
 const retainedSource=currentHistoricalFollowerSupport('browser')!.source;
 const bundle={backend:{url:'/fixed',apiStyle:'namespaced'},fingerprint,source:{...retainedSource,algorithmId:nativePairAlgorithm(selectedPair,'follower-recovery'),sourceCommit40:'a'.repeat(40)},native:{locatorJson:JSON.stringify(locator),metadataJson:JSON.stringify(meta)}};
 let closes=0,frees=0,authenticated=0,opened=0,called=0,moduleLoads=0;
 let walletDigest=retainedSource.walletWasmDigest32;
 const loadedIdentity=mode==='missing-identity'?undefined:{surface:'browser',sourceCommit40:'a'.repeat(40),nativeInputsDigest32:retainedSource.nativeInputsDigest32,productWasmDigest32:['unsupported-source','copied-labels'].includes(mode)?'f'.repeat(64):retainedSource.productWasmDigest32,productGlueDigest32:retainedSource.productGlueDigest32,...(mode==='copied-labels'?{publicRoles:{historical:['reviewedHistoricalBrowserFollowerSupport']}}:{})};
 let releaseNative!:()=>void,releaseClose!:()=>void,enteredNative!:()=>void;
 const nativeGate=new Promise<void>(yes=>releaseNative=yes),closeGate=new Promise<void>(yes=>releaseClose=yes),entered=new Promise<void>(yes=>enteredNative=yes);const drained:any[]=[],transfers:Uint8Array[]=[];let claimed:any;
 const ownerKeystore=new WalletKeystore(new InMemoryStorage()),ownerGeneration=ownerKeystore.captureSessionGeneration();
 const codec={generation:rawGeneration??ownerGeneration,signal:abort.signal,assertCurrent(){if(abort.signal.aborted||ownerKeystore.captureSessionGeneration()!==ownerGeneration)throw Error('closed');},open(){opened++;return bundle;},authenticate(){authenticated++;if(mode==='ledger-mismatch')throw Error('actual ledger differs');}};
 const native={metadata:()=>JSON.stringify(meta),async archive(){return {locatorJson:JSON.stringify(locator),metadataJson:JSON.stringify(meta),checkpoint:new Uint8Array(checkpoint)};},async close(){closes++;if(mode==='held-native')await closeGate;},free(){frees++;}};
 const client={getBackendGeneration:()=>1,getBaseUrl:()=>'/fixed',getWalletApiStyle:()=> 'namespaced',request(){}};
 const scope={signal:abort.signal,validUntil:Math.floor(Date.now()/1000)+3600,transport:{client,signal:abort.signal,trackTerminal(){},assertCurrent(){if(abort.signal.aborted)throw Error('wallet closed');}},assertCurrent(){if(abort.signal.aborted)throw Error('scope closed');},action(){throw Error('not an action');}};
 let api:any;
 const factory={async restore(cap:unknown){called++;claimed=api.claimRestoredFollowerRecovery(cap);assert.ok(claimed.generation>0n&&claimed.generation<=(1n<<64n)-1n,'native recovery requires a nonzero u64 epoch');for(const state of states)assert.equal(state.generation,claimed.generation);transfers.push(claimed.root);const root=new Uint8Array(claimed.root);claimed.root.fill(0);assert.ok(root.some(Boolean));root.fill(0);
  assert.throws(()=>api.claimRestoredFollowerRecovery(cap));
  if(mode==='missing-store')throw Error('one ciphertext missing');
  for(const state of states){state.claimed=true;state.grant={};state.readbackDigest=checkpoint;state.committedDigest=checkpoint;}
  if(mode==='held-native'){enteredNative();await nativeGate;}if(mode==='late-wallet')abort.abort();return native;}};
 const deps={LEGACY_NATIVE_CHAIN_PAIR,nativePairAlgorithm,nativePairFromAlgorithm,settlementObject,assertNativeSavedFollowerProduct:(role:any,surface:any,expected:any,loaded:any,pair:NativeChainPair)=>{if(selectedPair===LEGACY_NATIVE_CHAIN_PAIR)return assertNativeHistoricalProduct(role,surface,expected,loaded,pair);assert.equal(pair,selectedPair);assert.equal(role,reverse?'reverse-maker':'follower');assert.equal(expected.algorithmId,nativePairAlgorithm(pair,'follower-recovery'));assert.equal(loaded.algorithmId,expected.algorithmId);assert.ok(nativeHistoricalTupleMatches({surface,source:expected},loaded,surface));return mode==='receipt-only'?'receipt-only':undefined;},ordinaryBuiltProduct:loadedIdentity,walletWasmArtifactDigest:()=>({state:'ready',digest32:walletDigest}),__fixedNativeModule:async()=>{moduleLoads++;return {default:async()=>{},PlatformFollowerRecovery:factory};},sha256,hkdf,bytesToHex,hexToBytes,concatBytes,MAX_U64:(1n<<64n)-1n,api:client,
  WalletKeystore:{assertNativeFollowerBackupCodec(value:unknown,w:unknown){assert.equal(value,codec);assert.equal(w,wallet);},privacySpendGateFor(w:unknown,asset:unknown){assert.equal(w,wallet);assert.equal(asset,selectedPair.privacy);return {captureFollowerBackupSnapshot:async()=>({})};}},
  nativeFollowerRecoveryLocator,nativeFollowerOriginalNamespace,nativeFollowerRecoveryMetadata:(v:unknown)=>v,validateNativeFollowerBackupBundle:(v:unknown)=>v,
  validateCurrentFollowerCheckpointBundle:(archived:any,current:any,wow:any)=>({schema:1,kind:'native-follower-backup',fingerprint:archived.fingerprint,source:archived.source,native:current,wow}),
  canonicalJson:JSON.stringify,
  createProtocolBridgeHost(namespace:Uint8Array,session:Uint8Array,generation:bigint,admission:any){const host={},state={namespace,session,generation,admission,stopped:false,claimed:false,supervisor:{observeTerminalCleanup:()=>Promise.resolve(),checkLive(grant:unknown){assert.ok(grant);if(abort.signal.aborted)throw Error('revoked');}}};states.push(state);hostStates.set(host,state);return host;},
  owner(host:object){const value=hostStates.get(host);if(!value)throw Error('foreign host');return value;},
  stop(state:any){state.stopped=true;},async drain(state:any){drained.push(state);state.stopped=true;},refused:()=>new Error('refused'),
  sameBytes:(a:Uint8Array,b:Uint8Array)=>bytesToHex(a)===bytesToHex(b),followerTerms(){throw Error('original authoring is absent');},
 };
 api=new Function(...Object.keys(deps),code+';return {restoreFollowerRecovery,claimRestoredFollowerRecovery,actualRecovery,economicRecoveryForAction,economicTerms,economicAction,restoredFollowerOrigin,restoredFollowerPair};')(...Object.values(deps));
 return {api,wallet,codec,scope,client,factory,states,drained,transfers,abort,entered,releaseNative,releaseClose,ownerKeystore,changeWalletArtifact(){walletDigest='f'.repeat(64);},counts:()=>({closes,frees,authenticated,opened,called,moduleLoads}),archive:new Uint8Array(40),get claim(){return claimed;}};
}
test('fresh authenticated restore fences three stores and cannot recreate original funding custody',async()=>{
 const f=await model();const value=await f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope);
 assert.equal(f.states.length,3);assert.equal(new Set(f.states.map(v=>bytesToHex(v.namespace))).size,3);
 assert.throws(()=>f.api.actualRecovery(value.host));assert.equal(f.counts().authenticated,1);
 const recovered=f.api.economicRecoveryForAction(value.host);assert.equal(recovered.host,f.claim.recoveryHost);
 assert.equal(recovered.native.metadata(),JSON.stringify(value.metadata));
 const close=value.close();assert.equal(value.close(),close);await close;
 assert.equal(f.drained.length,3);assert.equal(f.counts().closes,1);assert.equal(f.counts().frees,1);
 assert.ok(f.transfers.every(v=>v.every(n=>n===0)));
});
test('caller-shaped codec is refused before archive opening, native invocation or root transfer',async()=>{
 const f=await model();await assert.rejects(f.api.restoreFollowerRecovery(f.wallet,{...f.codec},f.archive,f.scope));
 assert.equal(f.counts().opened,0);assert.equal(f.counts().called,0);assert.equal(f.transfers.length,0);
 assert.throws(()=>f.api.claimRestoredFollowerRecovery({schema:1,locator:'caller'}));
});
for(const mode of ['missing-store','late-wallet','ledger-mismatch'] as const)test(`restore refuses ${mode} and joins every acquired native/store owner`,async()=>{
 const f=await model(mode);await assert.rejects(f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope));
 assert.equal(f.drained.length,3);assert.ok(f.transfers.every(v=>v.every(n=>n===0)));
 assert.equal(f.counts().closes,mode==='missing-store'?0:1);assert.equal(f.counts().frees,mode==='missing-store'?0:1);
});

test('caller-selected native factory argument cannot receive custody or root',async()=>{
 const f=await model();let called=false;
 await assert.rejects(f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,{restore(){called=true;}},f.scope));
 assert.equal(called,false);assert.equal(f.counts().opened,0);assert.equal(f.counts().called,0);assert.equal(f.transfers.length,0);
});

test('wallet cancellation joins a late actual factory result and its native retirement',async()=>{
 const f=await model('held-native');let ended=false;
 const pending=f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope);void pending.then(()=>{ended=true;},()=>{ended=true;});
 await f.entered;f.abort.abort();await new Promise<void>(yes=>setImmediate(yes));assert.equal(ended,false);
 f.releaseNative();await new Promise<void>(yes=>setImmediate(yes));assert.equal(ended,false);assert.equal(f.counts().closes,1);
 f.releaseClose();await assert.rejects(pending);assert.equal(f.counts().frees,1);assert.equal(f.drained.length,3);
});


test('a fresh keystore zero generation maps to one nonzero native epoch without altering raw custody',async()=>{
 const f=await model();assert.equal(f.ownerKeystore.captureSessionGeneration(),0);assert.equal(f.codec.generation,0);
 const value=await f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope);
 assert.equal(f.claim.generation,1n);for(const state of f.states)assert.equal(state.generation,f.claim.generation);
 assert.equal(f.codec.generation,0);await f.ownerKeystore.lock();assert.throws(()=>f.api.economicRecoveryForAction(value.host));await value.close();
});
test('the maximum safe raw generation maps through BigInt without number rounding',async()=>{
 const f=await model('success',Number.MAX_SAFE_INTEGER);const value=await f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope);
 assert.equal(f.claim.generation,BigInt(Number.MAX_SAFE_INTEGER)+1n);await value.close();
});
test('invalid raw generations refuse before host creation, native custody transfer or factory entry',async()=>{
 for(const generation of [-1,0.5,Number.MAX_SAFE_INTEGER+1,NaN,Infinity]){
  const f=await model('success',generation);await assert.rejects(f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope));
  assert.equal(f.states.length,0);assert.equal(f.counts().opened,0);assert.equal(f.counts().called,0);assert.equal(f.transfers.length,0);
 }
});


test('authenticated reverse restore selects its one original namespace before native custody transfer',async()=>{
 const forward=await model(),reverse=await model('success',undefined,true);
 for(const f of [forward,reverse]){
  const opened=await f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope);
  const locator=JSON.parse(f.claim.locator);
  assert.equal(bytesToHex(f.states[1].namespace),nativeFollowerOriginalNamespace(locator));
  assert.equal(f.counts().called,1);await opened.close();
 }
 assert.notEqual(bytesToHex(forward.states[1].namespace),bytesToHex(reverse.states[1].namespace));
});


test('live recovery host accepts only the original actor namespace and refuses the opposite domain before allocation',async()=>{
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(row=>ts.isFunctionDeclaration(row)&&row.name?.text==='createOriginalFollowerRecoveryHost');assert.ok(node);
 const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const h=(n:number)=>bytesToHex(new Uint8Array(32).fill(n));
 for(const reverse of [false,true])for(const opposite of [false,true]){
  const host={},child={},parent={namespace:hexToBytes(h(2))},locator={wallet32:h(1),scope32:h(2),session32:h(3),capsule32:h(4),namespace32:h(5),...(reverse?{reverseOrigin:'reverse-maker-follower-v1'}:{})};
  const original:any={namespace:hexToBytes(nativeFollowerOriginalNamespace(locator)),session:hexToBytes(h(3)),generation:1n,deadline:5000n,admission:{signal:new AbortController().signal,now:()=>100},follower:{parent}},childState:any={};
  const followerPreparations=new WeakMap();followerPreparations.set(original,{action:{}});let allocations=0;
  const dependencies={owner(value:unknown){if(value===host)return original;if(value===child)return childState;throw Error('foreign host');},followerTerms(value:unknown){assert.equal(value,original);return {walletScope32:h(1)};},followerPreparations,followerAction(value:unknown){assert.equal(value,original);},nativeFollowerRecoveryLocator,nativeFollowerOriginalNamespace,followerJson:JSON.parse,followerHash:(value:string)=>value,hexToBytes,bytesToHex,createProtocolBridgeHost(namespace:Uint8Array){allocations++;assert.equal(bytesToHex(namespace),h(5));return child;},refused(){return Error('refused');}};
  const invoke=new Function(...Object.keys(dependencies),code+';return createOriginalFollowerRecoveryHost;')(...Object.values(dependencies));
  const supplied:any={...locator};if(opposite){if(reverse)delete supplied.reverseOrigin;else supplied.reverseOrigin='reverse-maker-follower-v1';}
  if(opposite){assert.throws(()=>invoke(host,JSON.stringify(supplied)));assert.equal(allocations,0);assert.equal(original.recoveryGroup,undefined);}
  else{assert.equal(invoke(host,JSON.stringify(supplied)),child);assert.equal(allocations,1);assert.equal(childState.recoveryGroup.original,original);}
 }
});


test('restored origin is available only after authenticated native custody and stays read-only',async()=>{
 for(const reverse of [false,true]){
  const f=await model('success',undefined,reverse);
  assert.throws(()=>f.api.restoredFollowerOrigin({}));assert.throws(()=>f.api.restoredFollowerPair({}));
  const opened=await f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope);
  assert.equal(f.api.restoredFollowerOrigin(opened.host),reverse?'reverse-maker-follower-v1':'forward-requester');assert.equal(f.api.restoredFollowerPair(opened.host),LEGACY_NATIVE_CHAIN_PAIR);assert.throws(()=>f.api.restoredFollowerPair({...opened.host}));
  assert.throws(()=>f.api.restoredFollowerOrigin({...opened.host}));
  const saved=f.states[1].restoredFollower.recovery;f.states[1].restoredFollower.recovery=undefined;
  assert.throws(()=>f.api.restoredFollowerOrigin(opened.host));f.states[1].restoredFollower.recovery=saved;
  assert.throws(()=>f.api.actualRecovery(opened.host));
  await opened.close();assert.throws(()=>f.api.restoredFollowerOrigin(opened.host));assert.throws(()=>f.api.restoredFollowerPair(opened.host));
 }
});

test('unsupported generation, missing identity and copied labels refuse before native import or store creation',async()=>{
 for(const mode of ['unsupported-source','missing-identity','copied-labels'] as const){const f=await model(mode);await assert.rejects(f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope));assert.equal(f.counts().moduleLoads,0);assert.equal(f.counts().called,0);assert.equal(f.states.length,0);assert.equal(f.transfers.length,0);}
});
test('loaded wallet artifact drift revokes a restored economic owner before any later action',async()=>{
 const f=await model();const opened=await f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope);f.changeWalletArtifact();assert.throws(()=>f.api.economicRecoveryForAction(opened.host));await opened.close();assert.equal(f.counts().closes,1);
});

// Only historical selector rows are modeled here; the native/crypto backend remains an inert factory.
for(const utxo of ['btc','ltc']as const)for(const privacy of ['xmr','wow']as const)test(`restored ${utxo}/${privacy} routes derive from the authenticated source and retain callback ownership`,async()=>{
 const pair=nativePairFromAssets(utxo,privacy),f=await model('success',undefined,false,pair);let checks=0,terminals=0;
 f.scope.transport.assertCurrent=function(){assert.equal(this,f.scope.transport);checks++;};
 f.scope.transport.trackTerminal=function(){assert.equal(this,f.scope.transport);terminals++;};
 const opened=await f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope);
 const original=f.states[1],transport=f.api.economicTerms(original).transport;
 assert.equal(f.api.restoredFollowerPair(opened.host),pair);assert.equal(transport.pair,pair);assert(Object.isFrozen(transport));
 assert.notEqual(transport,f.scope.transport);transport.assertCurrent();transport.trackTerminal(Promise.resolve());assert.ok(checks>0);assert.equal(terminals,1);
 (f.scope.transport as any).pair=nativePairFromAssets(utxo==='btc'?'ltc':'btc',privacy);assert.throws(()=>transport.assertCurrent());
 await opened.close();
});
test('an explicit caller transport pair cannot replace the authenticated original pair',async()=>{
 const f=await model();(f.scope.transport as any).pair=nativePairFromAssets('btc','xmr');
 await assert.rejects(f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope));assert.equal(f.states.length,0);assert.equal(f.counts().called,0);
});


test('restored credit checks admit only their current read scope and cannot grant deposit signing',async()=>{
 const f=await model('success',undefined,false,nativePairFromAssets('btc','xmr'));
 const scope={kind:'observe-claim-credit',signal:f.abort.signal,deadline:Date.now()+20000,monotonicDeadline:performance.now()+20000,assertCurrent(){}};
 let current=scope;
 Object.assign(f.scope,{action:()=>current});
 const opened=await f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope);
 try{
  f.api.economicAction(f.states[1],scope);
  current={...scope,kind:'fund-wow'};
  assert.throws(()=>f.api.economicAction(f.states[1],current));
  assert.throws(()=>f.api.economicAction(f.states[1],scope));
 }finally{await opened.close();}
});

test('receipt-only restore checks its recorded backend and refuses mutated actions',async()=>{
 const f=await model('receipt-only',undefined,false,nativePairFromAssets('btc','xmr'));
 const read={kind:'observe-claim-credit',signal:f.abort.signal,deadline:Date.now()+20000,monotonicDeadline:performance.now()+20000,assertCurrent(){}};
 let current=read;Object.assign(f.scope,{action:()=>current});
 f.client.getBaseUrl=()=>'/other';
 await assert.rejects(f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope));assert.equal(f.counts().moduleLoads,0);
 f.client.getBaseUrl=()=>'/fixed';
 const opened=await f.api.restoreFollowerRecovery(f.wallet,f.codec,f.archive,f.scope);
 try{
  assert.equal(opened.receiptOnly,true);f.api.economicAction(f.states[1],read);
  for(const kind of ['prepare-claim','dispatch-claim','retry-refund','sign-sweep','fund-wow','observe-deposit']){
   current={...read,kind};assert.throws(()=>f.api.economicAction(f.states[1],current));
  }
  current=read;f.client.getBaseUrl=()=>'/other';assert.throws(()=>f.api.economicAction(f.states[1],read));
 }finally{await opened.close();}
});
