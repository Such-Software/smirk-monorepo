import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {nativePairFromAssets,LEGACY_NATIVE_CHAIN_PAIR} from '../../../../core/src/swaps/basicswap/chain-pair';

/** Actual V2 popup loop with actual Core store and host-close implementations; all custody is synthetic. */
async function fixture(order:string[],fault?:'close'|'falsy'|'once'|'open-falsy'|'after-capture'|'constructor'|'session-close'|'session-drain'|'old-provider-drift'|'wrong-asset', mixed=false,cold=false){
 const root=new URL('../../../../',import.meta.url);
 const declaration=async(path:string,name:string)=>{const text=await readFile(new URL(path,root),'utf8'),tree=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true,path.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);const node=tree.statements.find(n=>(ts.isFunctionDeclaration(n)||ts.isClassDeclaration(n))&&n.name?.text===name);assert(node);return ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;};
 const CoreStore=new Function('WalletKeystore','settlementNamespace','settlementFail',(await declaration('core/src/swaps/basicswap/settlement-store.ts','SettlementStore'))+';return SettlementStore;')({assertSettlementCodec(){}},()=> 'synthetic',(cause:string)=>{throw Object.assign(new Error('synthetic'),{cause});});
 const closeState=new Function((await declaration('core/src/swaps/basicswap/protocol-bridge-host.ts','closeSettlementState'))+';return closeSettlementState;')();
 const source=await declaration('extension/src/popup/protocol-owner.tsx','probeNativeSettlementMultiRestart');
 const coldRef={},events:string[]=[],stores:any[]=[],created:string[]=[],signal=new AbortController().signal,wallet={seed:new Uint8Array(64),fingerprint:'a',sessionExpiresAtMs:Date.now()+60000};
 const api={getBaseUrl:()=>'/synthetic',getWalletApiStyle:()=> 'namespaced',getBackendGeneration:()=>1};const providers=Object.fromEntries(['ltc','wow','btc','xmr'].map(asset=>[asset,{asset}])),bindings=Object.fromEntries(Object.keys(providers).map(asset=>[asset,{client:api,asset}]));
 const requested:string[]=[],sessions:any[]=[],captures:string[]=[];let drift=false;
 const getProvider=(asset:string)=>{requested.push(asset);return providers[asset];};
 const chainProviders={utxo:getProvider,lws:getProvider};
 const pairFor=(id:string)=>mixed&&id==='b'?nativePairFromAssets('btc','xmr'):LEGACY_NATIVE_CHAIN_PAIR;
 let afterCapture=false;const rows=order.map((caseId,i)=>({caseId,selected:i===0,source:{fixed:true},metadata:{},archiveDigest32:'archive',metadataDigest32:'metadata',...(cold?{createdColdVerification:true}:{})}));let index=0,registered=false,closed=false,confirmed=0;
 const dependencies:any={walletKeystore:{getUnlocked:()=>wallet,assertUnlockedWallet(){if(fault==='after-capture'&&afterCapture)throw Error('synthetic current');},captureSessionSignal:()=>signal,captureSessionGeneration:()=>1,async captureSettlementCodec(){events.push('codec');afterCapture=true;return {fingerprint:'synthetic',namespace:'synthetic',signal,assertCurrent(){if(fault==='constructor')throw Error('synthetic codec');}};}},
 consumeNativeSettlementMultiRestartProbe:()=>{if(index>0){assert(stores[index-1]);assert.throws(()=>stores[index-1].assertCurrent(),(e:any)=>e.cause==='closed');events.push('prior-store-closed');}return rows[index++];},
 trackNativeSettlementRestartProbe:()=>{registered=true;},completeNativeSettlementRestart:async()=>{events.push('complete');},closeNativeSettlementRestart:async()=>{closed=true;events.push('abort');},
 clock:()=>Date.now(),performance,foreground(){},api,chainProviders,smirkBackendBinding:(p:any)=>fault==='wrong-asset'&&p.asset==='btc'?bindings.ltc:bindings[p.asset],utxoProviderGeneration:(_p:any,asset:string)=>drift&&asset==='ltc'?2:1,lwsProviderGeneration:()=>1,fail:(cause:string)=>{throw Object.assign(new Error('finite'),{cause});},
 capture:async(_deadline:unknown,trade:boolean,pair=LEGACY_NATIVE_CHAIN_PAIR)=>{assert(sessions.every(s=>s.retired&&s.drained));captures.push(trade?pair.id:'provider-free');events.push('session-'+captures.at(-1));const session={retired:false,drained:false,deadline:Math.floor(Date.now()/1000)+60,checkOwner(){assert(!this.retired);},dispose(){events.push('session-dispose');if(fault==='session-close')throw Error('synthetic retirement');this.retired=true;},async drain(){events.push('session-drain');if(fault==='session-drain')throw Error('synthetic drain');this.drained=true;}};sessions.push(session);return session;},
 readHistoricalSettlementPair:async(_w:any,store:any,id:string)=>{store.assertCurrent();events.push('pair-'+id);return pairFor(id);},settlementBackupArtifact:async()=>({value:{fixed:true},assertCurrent(){}}),canonicalJson:JSON.stringify,
 SettlementStore:class extends CoreStore{constructor(w:any,c:any){super(w,c);stores.push(this);events.push('store-create');}},
 openHistoricalLeaderSettlement:async(_w:any,store:any,id:string)=>{store.assertCurrent();created.push(id);if(fault==='open-falsy')throw undefined;events.push('open-'+id);const runtime={signal:new AbortController().signal,revoke(){},async close(){if(fault==='close'&&id===order[0])throw Error('synthetic close');}};return {host:{store,runtime,closed:false},wallet32:'f'.repeat(64),descriptor:'{}'};},
 closeLeaderSettlement:async(host:any)=>{events.push('host-close');await closeState(host);},
 bytesToHex:()=> 'a',sha256:()=>new Uint8Array(32),h32:()=>new Uint8Array(32),hkdf:()=>new Uint8Array(32),concatBytes:()=>new Uint8Array(),d:()=>new Uint8Array(),historicalSettlements:new Map(),
 artifact:async()=>({PlatformLeaderSettlement:{open:async()=>({metadata:()=> '{}',async close(){events.push('native-close');if(fault==='falsy'||fault==='once'&&events.filter(event=>event==='native-close').length===1)throw undefined;},free(){events.push('native-free');}})}}),
 readyBackupMetadata:()=>({}),assertBackupMetadataUnchanged(){events.push('metadata');},requireHistoricalFundingRefusal:(_n:any,kind:string)=>events.push('refuse-'+kind),
 captureNativeOriginalChildProof:async()=>({}),confirmNativeSettlementMultiRestartCase(){confirmed++;events.push('confirm');if(fault==='old-provider-drift'&&confirmed===2)drift=true;},closeNativeOriginalChildProof(){events.push('proof-close');},
 verifyNativeSettlementRestartRows:async()=>{assert(stores.every(s=>{try{s.assertCurrent();return false;}catch{return true;}}));events.push('final-row-check');}};
 dependencies.openCreatedColdHistoricalLeaderSettlement=async(owner:any,ref:any,w:any,store:any,id:string)=>{
  assert.equal(owner,dependencies.walletKeystore);assert.equal(ref,coldRef);events.push('cold-open-'+id);
  return dependencies.openHistoricalLeaderSettlement(w,store,id);
 };
 const fn=new Function(...Object.keys(dependencies),source+';return probeNativeSettlementMultiRestart;')(...Object.values(dependencies));
 return {run:()=>fn(coldRef),events,stores,created,requested,sessions,captures,get confirmed(){return confirmed;},get registered(){return registered;},get closed(){return closed;}};
}

test('V2 actual loop reopens independent Core stores and joins each retirement in both case orders',async()=>{
 for(const order of [['a','b'],['b','a']]){const x=await fixture(order),value=await x.run();assert.equal(value.caseId,order[0]);assert.deepEqual(x.created,order);assert.equal(x.stores.length,2);assert.notEqual(x.stores[0],x.stores[1]);assert.equal(x.confirmed,2);assert(x.events.includes('final-row-check'));assert(x.events.indexOf('prior-store-closed')<x.events.indexOf('open-'+order[1]));assert(x.events.includes('complete'));assert.equal(x.events.filter(event=>event==='native-free').length,2);}
});
test('case retirement failure or falsy native failure closes restart without advancing to another case',async()=>{
 for(const fault of ['close','falsy','once','open-falsy'] as const){const x=await fixture(['a','b'],fault);let rejected=false;try{await x.run();}catch{rejected=true;}assert(rejected);assert.deepEqual(x.created,['a']);assert.equal(x.stores.length,1);assert(x.closed);assert(!x.events.includes('final-row-check'));assert(!x.events.includes('complete'));if(fault==='falsy'||fault==='once'){assert.equal(x.events.filter(event=>event==='native-close').length,2);assert.equal(x.events.filter(event=>event==='native-free').length,fault==='once'?1:0);}}
});

test('failure after codec capture or during store construction opens no actor and closes restart',async()=>{
 for(const fault of ['after-capture','constructor'] as const){const x=await fixture(['a','b'],fault);await assert.rejects(x.run());assert.deepEqual(x.created,[]);assert.equal(x.stores.length,0);assert(x.closed);assert(!x.events.includes('native-close'));assert(!x.events.includes('native-free'));assert(!x.events.includes('complete'));}
});


test('mixed restart binds only authenticated encountered assets and retires each Session before rebinding',async()=>{
 for(const order of [['a','b'],['b','a']]){const x=await fixture(order,undefined,true);await x.run();assert.deepEqual(x.captures,['provider-free',...order.map(id=>id==='a'?'ltc-wow':'btc-xmr')]);assert.deepEqual(new Set(x.requested),new Set(['ltc','wow','btc','xmr']));assert(x.sessions.every(s=>s.retired&&s.drained));for(const id of order)assert(x.events.indexOf('pair-'+id)<x.events.indexOf('open-'+id));assert(x.events.includes('final-row-check'));}
 const legacy=await fixture(['a']);await legacy.run();assert.deepEqual(new Set(legacy.requested),new Set(['ltc','wow']));
});

test('mixed restart refuses stale earlier provider, wrong selected asset and unretired Session',async()=>{
 for(const fault of ['old-provider-drift','wrong-asset','session-close','session-drain'] as const){const x=await fixture(['a','b'],fault,true);await assert.rejects(x.run());assert(x.closed);assert(!x.events.includes('final-row-check'));assert(!x.events.includes('complete'));if(fault==='wrong-asset')assert.deepEqual(x.created,['a']);if(fault==='session-close'||fault==='session-drain'){assert.deepEqual(x.created,[]);assert.deepEqual(x.captures,['provider-free']);}}
});

test('only the challenged cold projection invokes the dedicated opener using its exact restart ref',async()=>{
 const ordinary=await fixture(['a','b']);
 await ordinary.run();
 assert.equal(ordinary.events.some(event=>event.startsWith('cold-open-')),false);
 const cold=await fixture(['a','b'],undefined,false,true);
 await cold.run();
 assert.deepEqual(cold.events.filter(event=>event.startsWith('cold-open-')),['cold-open-a','cold-open-b']);
 assert.equal(cold.events.filter(event=>event==='refuse-binding').length,2);
 assert.equal(cold.events.filter(event=>event==='refuse-window').length,2);
});
