import {LEGACY_NATIVE_CHAIN_PAIR,nativeChainPair,nativePairAlgorithm,nativePairFromAlgorithm} from '../chain-pair';
import {ordinarySourceFixture} from '../../../__tests__/ordinary-source-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseOrdinaryFollowerSupport,assertOrdinaryFollowerTerms,type OrdinaryFollowerAdmission} from '../../../internal/native-ordinary-follower-admission';
const source={nativeInputsDigest32:'23'.repeat(32),productWasmDigest32:'34'.repeat(32),productGlueDigest32:'45'.repeat(32),walletWasmDigest32:'56'.repeat(32),algorithmId:'BasicSwap/LTC-WOW/follower-recovery/v1'};
const limits={ltcPrincipalAtoms:'1000000',wowPrincipalAtoms:'100000000000',wowDepositFeeAtoms:'50000'};
const admission=()=>({schema:1,purpose:'ordinary-forward-follower',reviewSha256:'67'.repeat(32),surface:'browser',extensionId:'a'.repeat(32),source,limits});
test('closed follower source fixture refuses on both platforms',async()=>ordinarySourceFixture('follower',{},async({currentOrdinaryFollowerAdmission,currentHistoricalFollowerSupport})=>{
 for(const surface of ['browser','desktop'] as const){assert.equal(currentOrdinaryFollowerAdmission(surface),null);assert.equal(currentHistoricalFollowerSupport(surface),null);}
 assert.throws(()=>currentOrdinaryFollowerAdmission('foreign' as never));assert.throws(()=>currentHistoricalFollowerSupport('foreign' as never));
}));
test('policy is value-only, immutable and enforces forward principal and fee limits',()=>{
 const parsed=parseOrdinaryFollowerSupport(admission(),false) as OrdinaryFollowerAdmission;
 assert.ok(Object.isFrozen(parsed)&&Object.isFrozen(parsed.source)&&Object.isFrozen(parsed.limits));
 const terms={protocol_version:'8',coin_from:'3',coin_to:'9',swap_type:'5',amount_from:'1000000',amount_to:'100000000000'};
 assert.doesNotThrow(()=>assertOrdinaryFollowerTerms(parsed,terms,'50000'));
 for(const changed of [{protocol_version:'7'},{coin_from:'9'},{coin_to:'3'},{swap_type:'4'},{amount_from:'1000001'},{amount_to:'100000000001'}])assert.throws(()=>assertOrdinaryFollowerTerms(parsed,{...terms,...changed},'50000'));
 assert.throws(()=>assertOrdinaryFollowerTerms(parsed,terms,'50001'));
 let reads=0;const poisoned={...admission(),get source(){reads++;throw Error('must not execute')}};
 assert.throws(()=>parseOrdinaryFollowerSupport(poisoned,false));assert.equal(reads,0);
 for(const bad of [{...source,productWasmDigest32:'0'.repeat(64)},{...source,algorithmId:'other'}])assert.throws(()=>parseOrdinaryFollowerSupport({...admission(),source:bad},false));
});
test('desktop follower policy accepts only bounded value-only bundle identities',()=>{
 const {extensionId:_,...browser}=admission();const desktop={...browser,surface:'desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleTypes:['app']};
 const parsed=parseOrdinaryFollowerSupport(desktop,false);assert.equal(parsed.surface,'desktop');if(parsed.surface==='desktop')assert(Object.isFrozen(parsed.bundleTypes));
 for(const changes of [{windowLabel:'other'},{appIdentifier:'other'},{bundleTypes:[]},{bundleTypes:['app','app']},{bundleTypes:['unknown']}])assert.throws(()=>parseOrdinaryFollowerSupport({...desktop,...changes},false));
 let reads=0;const poisoned=['app'];Object.defineProperty(poisoned,'0',{get(){reads++;throw Error('must not execute')}});
 assert.throws(()=>parseOrdinaryFollowerSupport({...desktop,bundleTypes:poisoned},false));assert.equal(reads,0);
});
test('historical support is independent of initial trade limits',()=>{
 const {limits:_,...row}=admission();const historical=parseOrdinaryFollowerSupport({...row,purpose:'historical-forward-follower'},true);
 assert.equal(historical.purpose,'historical-forward-follower');assert.equal(Object.hasOwn(historical,'limits'),false);
 assert.throws(()=>parseOrdinaryFollowerSupport({...row,purpose:'historical-forward-follower',limits},true));
});

test('Core forward witness binds native-origin facts to wallet, parent, child, source and backend',async()=>{
 const {readFile}=await import('node:fs/promises'),ts=(await import('typescript')).default,{transform}=await import('esbuild');
 const {sha256}=await import('@noble/hashes/sha256'),{bytesToHex,hexToBytes,concatBytes}=await import('@noble/hashes/utils');
 const {canonicalJson}=await import('../../../state/session-state'),{settlementObject}=await import('../settlement-record');
 const text=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',text,ts.ScriptTarget.Latest,true);
 const names=new Set(['captureOrdinaryFollowerWitness','assertOrdinaryFollowerWitness','assertOrdinaryFollowerInitial','followerHash','followerU64']);
 const body=tree.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name&&names.has(node.name.text)).map(node=>node.getText(tree)).join('\n');
 const code=(await transform(body+';return {captureOrdinaryFollowerWitness,assertOrdinaryFollowerWitness,assertOrdinaryFollowerInitial}',{loader:'ts',target:'es2022'})).code;
 const enc=(v:string)=>new TextEncoder().encode(v+'\0'),h=(...v:Uint8Array[])=>bytesToHex(sha256(concatBytes(...v)));
 const n=(v:string)=>{const b=new Uint8Array(8);new DataView(b.buffer).setBigUint64(0,BigInt(v),false);return b;};
 const fingerprint='11'.repeat(32),wallet32=h(enc('Smirk/native-wallet-scope/v1'),hexToBytes(fingerprint),new Uint8Array([1]));
 const id='12'.repeat(32),backend='13'.repeat(32),parentSession='14'.repeat(32),childSession='15'.repeat(32),intent='16'.repeat(32),offer='17'.repeat(32),feeFrom='1000',feeTo='2000';
 const approval=h(enc('Smirk/native-active-follower/owner-approval/v1'),hexToBytes(intent),hexToBytes(offer),n(feeFrom),n(feeTo));
 const parentNamespace=h(enc('Smirk/native-active-follower-outbox-namespace/v1'),hexToBytes(wallet32),hexToBytes(id),hexToBytes(approval),hexToBytes(backend));
 const artifact={...source,sourceCommit40:'98'.repeat(20)},initial=parseOrdinaryFollowerSupport(admission(),false) as OrdinaryFollowerAdmission;
 const {limits:_,...historicalRow}=admission();const historical=parseOrdinaryFollowerSupport({...historicalRow,purpose:'historical-forward-follower'},true);
 const base={schema:1,kind:'forward-requester',codec:'owned-request-active-v1',wallet32,approvalId32:id,approval32:approval,backend32:backend,parentNamespace32:parentNamespace,parentSession32:parentSession,childSession32:childSession,intent32:intent,activePolicy32:'18'.repeat(32),offerDigest32:offer,generation:'7',deadline:'900',protocol_version:'8',coin_from:'3',coin_to:'9',swap_type:'5',amount_from:'1000000',amount_to:'100000000000',fee_from:feeFrom,fee_to:feeTo};
 function setup(patch:Record<string,unknown>={}){
  const actor={},token={},host={},witnesses=new WeakMap(),facts={...base,...patch};let used=false,selectedInitial:unknown=initial,selectedHistorical:unknown=historical;
  const verifier={consume(value:unknown,actual:unknown,parent:unknown){if(value!==token||actual!==actor||parent!==host||used)throw Error('native origin refused');used=true;return JSON.stringify(facts);}};
  const terms={surface:'browser',wallet:{fingerprint},walletScope32:wallet32,source:artifact,native:actor,maxFee:'50000',negotiatedFeeRateCeiling:feeTo};
  const parent={namespace:hexToBytes(parentNamespace),session:hexToBytes(parentSession)};
  const state={follower:{parent,terms,intent:hexToBytes(intent)},session:hexToBytes(childSession),generation:7n,deadline:900n};
  const factory=new Function('nativePairFromAlgorithm','nativePairAlgorithm','nativeChainPair','LEGACY_NATIVE_CHAIN_PAIR','followerOriginVerifier','ordinaryFollowerWitnesses','currentOrdinaryFollowerAdmission','currentHistoricalFollowerSupport','canonicalJson','followerRuntime','followerProductSource','settlementObject','sha256','hexToBytes','bytesToHex','concatBytes','followerBackendIdentity','assertOrdinaryFollowerTerms','refused','MAX_U64',code);
  const api=factory(nativePairFromAlgorithm,nativePairAlgorithm,nativeChainPair,LEGACY_NATIVE_CHAIN_PAIR,verifier,witnesses,()=>selectedInitial,()=>selectedHistorical,canonicalJson,()=>{},()=>artifact,settlementObject,sha256,hexToBytes,bytesToHex,concatBytes,()=>backend,assertOrdinaryFollowerTerms,()=>Error('refused'),(1n<<64n)-1n);
  return {api,state,token,host,dropInitial(){selectedInitial=null;},dropHistorical(){selectedHistorical=null;}};
 }
 const good=setup();good.api.captureOrdinaryFollowerWitness(good.state,good.token,good.host);good.api.assertOrdinaryFollowerWitness(good.state);good.api.assertOrdinaryFollowerInitial(good.state);
 assert.throws(()=>good.api.captureOrdinaryFollowerWitness(good.state,good.token,good.host));good.dropInitial();good.api.assertOrdinaryFollowerWitness(good.state);assert.throws(()=>good.api.assertOrdinaryFollowerInitial(good.state));good.dropHistorical();assert.throws(()=>good.api.assertOrdinaryFollowerWitness(good.state));
 for(const patch of [{kind:'reverse-responder'},{codec:'other'},{wallet32:'99'.repeat(32)},{backend32:'99'.repeat(32)},{parentNamespace32:'99'.repeat(32)},{childSession32:'99'.repeat(32)},{intent32:'99'.repeat(32)},{amount_to:'100000000001'}]){const f=setup(patch);assert.throws(()=>f.api.captureOrdinaryFollowerWitness(f.state,f.token,f.host));}
 const copied=setup();assert.throws(()=>copied.api.captureOrdinaryFollowerWitness(copied.state,{},copied.host));
 const foreignParent=setup();assert.throws(()=>foreignParent.api.captureOrdinaryFollowerWitness(foreignParent.state,foreignParent.token,{}));
});
