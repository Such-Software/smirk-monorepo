import test from 'node:test';
import assert from 'node:assert/strict';
import {privateWowDiscoveryAllowed,wowDepositCandidates,wowDepositDiscoveryBinding,currentWowDepositCandidates} from '../native-wow-deposit-discovery';
const pin={walletFingerprint:'alice',initial:{source:{algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1'}}},h='12'.repeat(32),preparation='34'.repeat(32);
test('discovery defaults closed and admits only private Alice browser WOW reverse owner',()=>{
 assert.equal(privateWowDiscoveryAllowed(pin,'browser','alice','ltc','wow',true),true);
 for(const values of [[null,'browser','alice','ltc','wow',true],[pin,'native-desktop','alice','ltc','wow',true],[pin,'browser','bob','ltc','wow',true],[pin,'browser','alice','btc','wow',true],[pin,'browser','alice','ltc','xmr',true],[pin,'browser','alice','ltc','wow',false]] as const)
  assert.equal(privateWowDiscoveryAllowed(...values),false);
});
test('public discovery DTO cannot claim verification and rejects foreign preparation and unbounded IDs',()=>{
 const value={schema:1,preparationDigest32:preparation,candidates:[h],verified:false};
 const ids=wowDepositCandidates(value,preparation);assert.deepEqual(ids,[h]);assert(Object.isFrozen(ids));assert.notEqual(ids,value.candidates);
 for(const changed of [{...value,verified:true},{...value,preparationDigest32:h},{...value,candidates:['bad']},{...value,candidates:[h,h]}, {...value,candidates:Array(17).fill(h)},{...value,viewKey:h}])assert.throws(()=>wowDepositCandidates(changed,preparation));
});

test('retained candidates are invalidated by every native checkpoint or live host identity change',()=>{
 const metadata={session32:h,graphDigest32:h,preparationDigest32:h,capsuleDigest32:h,checkpointDigest32:h,unsignedLockTxid:h,checkpointRevision:'2'},scope={session32:h,backend32:h,generation:1n};
 const binding=wowDepositDiscoveryBinding(metadata,scope),saved={binding,ids:Object.freeze([h])};
 assert.deepEqual(currentWowDepositCandidates(saved,binding),[h]);
 for(const field of ['graphDigest32','preparationDigest32','capsuleDigest32','checkpointDigest32','unsignedLockTxid','checkpointRevision']){
  const changed={...metadata,[field]:field==='checkpointRevision'?'3':preparation};
  assert.deepEqual(currentWowDepositCandidates(saved,wowDepositDiscoveryBinding(changed,scope)),[]);
 }
 for(const changed of [{...scope,backend32:preparation},{...scope,generation:2n}])assert.deepEqual(currentWowDepositCandidates(saved,wowDepositDiscoveryBinding(metadata,changed)),[]);
 assert.throws(()=>wowDepositDiscoveryBinding(metadata,{...scope,session32:preparation}));
 assert.deepEqual(currentWowDepositCandidates(undefined,binding),[]);
});

test('actual Session snapshot retires IDs before exposing any newer revision, busy state or closed scope',async()=>{
 const {readFile}=await import('node:fs/promises'),ts=(await import('typescript')).default;
 const source=ts.createSourceFile('session.ts',await readFile(new URL('../native-swap-session.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const owner=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='NativeSwapSession');assert(owner&&ts.isClassDeclaration(owner));
 const method=owner.members.find(n=>ts.isMethodDeclaration(n)&&n.name.getText(source)==='#currentDepositCandidates');assert(method);
 const code=ts.transpileModule(`class CandidateSession{#closing=false;#busy=false;#revision=2;#depositDiscoveryRevision=2;#settlement;constructor(handle){this.#settlement=handle;}read(){return this.#currentDepositCandidates();}change(mode){if(mode==='revision')this.#revision++;if(mode==='busy')this.#busy=true;if(mode==='closed')this.#closing=true;} ${method.getText(source)}}`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const Session=new Function(code+';return CandidateSession')();
 for(const mode of ['revision','busy','closed']){
  let ids:readonly string[]=Object.freeze([h]),clears=0;
  const manager=new Session({wowDepositCandidates:()=>ids,clearWowDepositCandidates:()=>{clears++;ids=Object.freeze([]);}});
  assert.deepEqual(manager.read(),[h]);manager.change(mode);assert.deepEqual(manager.read(),[]);assert.equal(clears,1);assert.deepEqual(ids,[]);
 }
});

test('only the selected reviewed pair may discover, with mixed pairs and wrong algorithm roles closed',()=>{
 const btc={walletFingerprint:'alice',initial:{source:{algorithmId:'BasicSwap/BTC-XMR/reverse-settlement/v1'}}};
 assert.equal(privateWowDiscoveryAllowed(btc,'browser','alice','btc','xmr',true),true);
 for(const [selected,utxo,privacy] of [[btc,'ltc','wow'],[btc,'btc','wow'],[btc,'ltc','xmr'],[pin,'btc','xmr']] as const)
  assert.equal(privateWowDiscoveryAllowed(selected,'browser','alice',utxo,privacy,true),false);
 for(const algorithmId of ['BasicSwap/BTC-XMR/leader-settlement/v1','BasicSwap/BTC-WOW/reverse-settlement/v1','BasicSwap/LTC-XMR/reverse-settlement/v1','unreviewed'])
  assert.equal(privateWowDiscoveryAllowed({walletFingerprint:'alice',initial:{source:{algorithmId}}},'browser','alice','btc','xmr',true),false);
 assert.equal(privateWowDiscoveryAllowed(btc,'browser','bob','btc','xmr',true),false);
 assert.equal(privateWowDiscoveryAllowed(btc,'native-desktop','alice','btc','xmr',true),false);
 assert.equal(privateWowDiscoveryAllowed(btc,'browser','alice','btc','xmr',false),false);
});
