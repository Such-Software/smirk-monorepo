import {LEGACY_NATIVE_CHAIN_PAIR} from '../chain-pair';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import ts from 'typescript';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { spendLedgerEnvelopeBytes, encodeSpendLedgerBackup } from '../../../payments/spend-ledger-backup';
import { canonicalJson } from '../../../state/session-state';
import { nativeRecoveryEnvelopeDigest, validateRecoveryDescriptor } from '../protocol-recovery';
import { settlementDescriptor } from './backup-selection-fixtures';
import { settlementCaseId, settlementEnvelopeDigest, validateSettlementDescriptor } from '../settlement-record';

/** Actual shipping continuity functions with inert custody, never a genuine host. Historical admission stays closed. */
function functions(file:string,names:string[],bindings:Record<string,unknown>) {
 const tree=ts.createSourceFile(file,readFileSync(new URL('../'+file,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true);
 const bodies=names.map(name=>{const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node,name);return node.getText(tree).replace(/^export\s+/,'');});
 const code=ts.transpileModule(bodies.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 bindings={settlementPair:()=>LEGACY_NATIVE_CHAIN_PAIR,...bindings};
 return new Function(...Object.keys(bindings),code+'\nreturn {'+names.join(',')+'};')(...Object.values(bindings));
}
const h=(n:number)=>n.toString(16).padStart(64,'0'),fail=(cause='continuity')=>{throw new Error(cause);};
function model(historyCount=0) {
 const namespace=h(80),fingerprint=h(81),genesis=h(82),descriptorJson=settlementDescriptor(2,h(7));
 const selected=validateSettlementDescriptor(descriptorJson),id=settlementCaseId(namespace,descriptorJson),decoded=new Map<string,any>();
 const codec={namespace,seal(value:any){const {schema,kind,id,namespace,genesis,revision}=value;const header={schema,kind,id,namespace,genesis,revision};
  const ciphertext=new Uint8Array(randomBytes(80)),envelope={...header,ciphertext};decoded.set(bytesToHex(ciphertext),structuredClone(value));return envelope;
 },open(value:any){const result=decoded.get(bytesToHex(value.ciphertext));assert(result,'owned model ciphertext');for(const key of ['schema','kind','id','namespace','genesis','revision'])assert.equal(value[key],result[key],'authenticated header');return structuredClone(result);}};
 const envelope=(kind:string,id:string,revision:number)=>codec.seal({schema:1,kind,id,namespace,genesis,revision});
 const cases=[envelope('case',id,3)],records=new Map<string,any>();
 const histories=Array.from({length:historyCount},(_,n)=>{
  const descriptor=settlementDescriptor(10+n,h(100+n)),d=validateSettlementDescriptor(descriptor),caseId=settlementCaseId(namespace,descriptor),row=envelope('case',caseId,3);
  cases.push(row);records.set(caseId,{phase:'Ready',capsule:{digest32:h(200+n)},descriptor});
  return {locator32:d.readyLocatorId,operation32:d.reservationOperation32,planDigest32:d.planDigest32,protocolNamespace32:validateRecoveryDescriptor(d.recoveryDescriptorJson).protocolNamespace32,session32:d.session32,graphDigest32:d.graphDigest32,recoveryDescriptorDigest32:d.recoveryDescriptorDigest32,sourceV3Digest32:validateRecoveryDescriptor(d.recoveryDescriptorJson).sourceV3Digest32,catalogEnvelopeDigest32:h(500+n),settlementEnvelopeDigest32:settlementEnvelopeDigest(row)};
 });
 const makeIndex=(revision:number)=>codec.seal({schema:1,kind:'index',id:'index',namespace,genesis,revision,entries:cases.map(row=>({id:row.id,envelopeDigest32:settlementEnvelopeDigest(row),byteLength:row.ciphertext.length}))});
 const rows={anchor:envelope('anchor','anchor',1),index:makeIndex(16),cases};
 const store:any={codec,backupSelections:new Map(),current(){},snapshotCiphertextsForBackup:async()=>structuredClone(rows),snapshotCiphertextsForMultiBackup:async()=>structuredClone(rows),readCase:async(id:string)=>records.get(id)??fail('missing history')};
 const wallet={fingerprint},review={case32:h(90),walletFingerprint:fingerprint,sameSourceSuccessor:true,existingSettlementStore:true,historicalReadyBackupCases:histories};
 const serializeBackupEnvelope=(value:any)=>({schema:1,kind:value.kind,namespace:value.namespace,genesis:value.genesis,id:value.id,revision:value.revision,ciphertextHex:bytesToHex(value.ciphertext)});
 const state:any={id,wallet,descriptorJson,store},saved:any={state,phase:'watching',failed:false,grant:{},watchComplete:true,ltcComplete:true,watchCalls:1,ltcCalls:1,casCalls:0};state.fundingContinuity=saved;
 const owner=(value:any)=>{if(value.failed||value.state.fundingContinuity!==value)fail('owner');};
 const api=functions('protocol-bridge-host.ts',['beginFundingWatchCas','finishFundingWatchCas','settlementComponentFacts','backupComponentFacts'],{canonicalJson,serializeBackupEnvelope,bytesToHex,hexToBytes,sha256,refused:()=>new Error('continuity'),fundingContinuityOwner:owner});
 const projection=()=>store.snapshotCiphertextsForBackup();
 return {api,state,saved,rows,records,histories,store,projection,codec,selected,serializeBackupEnvelope,owner,review,async start(schema=1){const before=await projection();saved.facts={schema,stamp:{revision:3,checkpoint:h(600)},components:{settlement:api.settlementComponentFacts(before)}};return api.beginFundingWatchCas(state,3,4,h(600));},advance(){cases[0]=envelope('case',id,4);rows.index=makeIndex(17);}};
}
test('shipping funding Watch CAS commits only its exact current case and successor',async()=>{
  const f=model(),prior=structuredClone(f.rows.cases.slice(1));await f.start();
  assert.deepEqual(await f.projection(),await f.projection(),'unchanged store snapshot retains its exact ciphertext');
  f.advance();await f.api.finishFundingWatchCas(f.saved,4);
  assert.equal(f.saved.phase,'cas-committed');assert.equal(f.saved.failed,false);
  assert.equal(f.saved.successor.index.revision,17);assert.equal(f.saved.successor.cases[0].id,f.state.id);
  assert.deepEqual(f.rows.cases.slice(1),prior,'CAS does not add historical envelopes');
  assert.deepEqual(f.saved.successor,f.api.settlementComponentFacts(await f.projection()));
});
test('multicase Watch CAS changes only the selected case and index',async()=>{
 for(const fault of ['none','history','missing'] as const){
  const f=model(2),prior=structuredClone(f.rows.cases.slice(1));await f.start(2);f.advance();
  if(fault==='history')f.rows.cases[1]!.ciphertext[0]^=1;
  if(fault==='missing')f.rows.cases.pop();
  if(fault==='none'){await f.api.finishFundingWatchCas(f.saved,4);assert.equal(f.saved.phase,'cas-committed');assert.deepEqual(f.rows.cases.slice(1),prior);}
  else {await assert.rejects(f.api.finishFundingWatchCas(f.saved,4));assert.equal(f.saved.failed,true);}
 }
});
test('shipping funding Watch CAS refuses missing, duplicate, foreign or altered successors',async()=>{
 for(const fault of ['missing-current','duplicate-current','foreign-case','index-revision','case-revision','anchor']){
  const f=model();await f.start();f.advance();
  if(fault==='missing-current')f.rows.cases.shift();
  if(fault==='duplicate-current')f.rows.cases.push(structuredClone(f.rows.cases[0]));
  if(fault==='foreign-case')f.rows.cases[0].id=h(700);
  if(fault==='index-revision')f.rows.index.revision++;
  if(fault==='case-revision')f.rows.cases[0].revision++;
  if(fault==='anchor')f.rows.anchor.ciphertext[0]^=1;
  await assert.rejects(f.api.finishFundingWatchCas(f.saved,4),fault);assert.equal(f.saved.failed,true);
 }
});
test('shipping funding Watch CAS refuses retained history in either enumeration order',async()=>{
 for(const count of [1,4,5])for(const reverse of [false,true]){
  const f=model(count);await f.start();f.advance();if(reverse)f.rows.cases.reverse();
  await assert.rejects(f.api.finishFundingWatchCas(f.saved,4));assert.equal(f.saved.failed,true);
 }
});

function fundingCollector(f:ReturnType<typeof model>) {
 const {state,saved,codec,selected,histories,review}=f,host={},lease={},proof={};
 const hrow=(kind:string,id:string,revision:number)=>codec.seal({schema:1,kind,id,namespace:codec.namespace,genesis:h(82),revision});
 const currentCatalog=hrow('locator',selected.readyLocatorId,2),catalogRows={anchor:hrow('anchor','anchor',1),index:hrow('index','index',11),locators:[currentCatalog]},catalogRecords=new Map();
 for(const prior of histories){
  const priorSettlement=[...f.records.values()].find(row=>JSON.parse(row.descriptor).readyLocatorId===prior.locator32),d=validateSettlementDescriptor(priorSettlement.descriptor);
  const envelope=hrow('locator',prior.locator32,2);prior.catalogEnvelopeDigest32=nativeRecoveryEnvelopeDigest(envelope);catalogRows.locators.push(envelope);
  catalogRecords.set(prior.locator32,{phase:'Ready',prepared:{},descriptorDigest32:d.recoveryDescriptorDigest32,descriptor:d.recoveryDescriptorJson});
 }
 catalogRows.index=codec.seal({...catalogRows.index,ciphertext:undefined,entries:catalogRows.locators.map(row=>({id:row.id,envelopeDigest32:nativeRecoveryEnvelopeDigest(row),byteLength:row.ciphertext.length}))});
 const prepared={public:'synthetic-current'},currentRecord={phase:'Ready',prepared,descriptor:selected.recoveryDescriptorJson};catalogRecords.set(selected.readyLocatorId,currentRecord);
 const catalog:any={codec,backupSelections:new Map(),current(){},read:async(id:string)=>catalogRecords.get(id),snapshotCiphertextsForBackup:async()=>structuredClone(catalogRows)};
 const childBytes=new Uint8Array(80).fill(41),originalV6=sha256(childBytes),checkpoint=h(600);
 state.original={leader:{trade:{recoveryCatalog:catalog}},readbackDigest:originalV6,committedDigest:originalV6,recoveryDescriptor:selected.recoveryDescriptorJson,recoveryReady:prepared};
 state.readback=checkpoint;state.committed=checkpoint;state.backupOwner=()=>{};state.runtime={hasPendingIo:()=>false,observe(){},signal:new AbortController().signal};
 f.records.set(state.id,{phase:'Ready',descriptor:state.descriptorJson,capsule:{digest32:checkpoint}});
 let ledger=hrow('index','index',20);const inventory:any={fingerprint:state.wallet.fingerprint,namespace32:codec.namespace,latch:{present:true,value:{schema:1}},addressBook:{present:true,value:{schema:1}},get ledger(){return ledger;}};
 const operations=[{id:selected.reservationOperation32,state:'ReservedUnsigned',attempted:false,wire:null,txid:null,wireDigest:null},...histories.map(row=>({id:row.operation32,state:'ReleasedBeforeIntent',attempted:false,wire:null,txid:null,wireDigest:null,planDigest:row.planDigest32,protocol:{association:{namespace:row.protocolNamespace32,session:row.session32,graph:row.graphDigest32}}}))];
 const backupInventories=new WeakMap([[inventory,{state:{operations},current(){}}]]);
 const ledgerPath=new URL('../../../payments/utxo-spend-ledger.ts',import.meta.url),ledgerTree=ts.createSourceFile('ledger.ts',readFileSync(ledgerPath,'utf8'),ts.ScriptTarget.Latest,true);
 const guardNames=['assertNativeBackupUnsignedOperation','assertLtcBackupInventoryUnfunded'];
 const guardCode=guardNames.map(name=>{const node=ledgerTree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(ledgerTree).replace(/^export\s+/,'');}).join('\n');
 const guard=new Function('backupInventories','fail','assertNativeBackupReservation',ts.transpileModule(guardCode,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText+';return {assertLtcBackupInventoryUnfunded};')(backupInventories,fail,()=>{});
 const child={namespace32:validateRecoveryDescriptor(selected.recoveryDescriptorJson).protocolNamespace32,fence:{present:true,value:{version:1,token32:h(900),state:'released'}},record:{ciphertext:childBytes}};
 let childReads=0;
 const api=functions('protocol-bridge-host.ts',['collectLeaderBackupPass','bindLeaderFundingLease','backupJob','backupComponentFacts'],{spendLedgerEnvelopeBytes,encodeSpendLedgerBackup,validateSettlementDescriptor,validateRecoveryDescriptor,recoveryStore:()=>catalog,settlementOwner:()=>state,backupFail:fail,assertFundingInventoryOwner:()=>{},readLtcFundingLeaseInventory:async()=>inventory,assertLtcBackupInventoryUnfunded:guard.assertLtcBackupInventoryUnfunded,canonicalJson,ProtocolDatabase:class{async snapshotReleasedForBackup(){childReads++;return structuredClone(child);}revoke(){}async drain(){}close(){}},hexToBytes,bytesToHex,sha256,sameBytes:(a:Uint8Array,b:Uint8Array)=>bytesToHex(a)===bytesToHex(b),MAX_NATIVE_SETTLEMENT_BACKUP_BYTES:32*1024*1024,backupComponents:(value:unknown)=>value,serializeBackupEnvelope:f.serializeBackupEnvelope,fundingContinuity:(ref:object)=>{assert.equal(ref,host);return saved;},fundingContinuityOwner:f.owner,refused:()=>new Error('continuity'),claimLtcFundingLeaseContinuity:()=>proof,assertLtcFundingLeaseContinuity:()=>{}});
 return {api,host,lease,inventory,operations,child,catalogRows,addHistory(ciphertext:Uint8Array){const {history:_history,...head}=ledger;ledger={...head,schema:2,history:[{...head,schema:1,ciphertext}]};},get childReads(){return childReads;},async capture(){const components=await api.collectLeaderBackupPass(host,state,checkpoint,originalV6,{funding:proof});return api.backupComponentFacts(components);},acquire(){ledger=hrow('index','index',21);},async bind(){saved.phase='finished';saved.facts.stamp.originalV6=bytesToHex(originalV6);await api.bindLeaderFundingLease(host,lease);}};
}
test('shipping funding lease collector accepts the exact current case without changing retained components',async()=>{
 const f=model(),collector=fundingCollector(f);await f.start();f.saved.facts.components=await collector.capture();f.advance();await f.api.finishFundingWatchCas(f.saved,4);collector.acquire();await collector.bind();assert.equal(f.saved.phase,'ready');assert.equal(f.saved.failed,false);
});
test('shipping funding lease collector refuses changed retained data or selected funding',async()=>{
 for(const fault of ['child-fence','catalog-ciphertext','selected-funding']){
  const f=model(),collector=fundingCollector(f);await f.start();f.saved.facts.components=await collector.capture();f.advance();await f.api.finishFundingWatchCas(f.saved,4);collector.acquire();
  if(fault==='child-fence')collector.child.fence.value.token32=h(901);
  if(fault==='catalog-ciphertext')collector.catalogRows.locators[0].ciphertext[0]^=1;
  if(fault==='selected-funding')Object.assign(collector.operations[0],{funding:{}});
  await assert.rejects(collector.bind(),fault);assert.equal(f.saved.failed,true);
 }
});

test('shipping collector refuses additional catalog or settlement history before reading child custody',async()=>{
 for(const fault of ['catalog-history','settlement-history']){
  const f=model(),collector=fundingCollector(f);
  if(fault==='catalog-history')collector.catalogRows.locators.push({...collector.catalogRows.locators[0],id:h(701)});
  else f.rows.cases.push({...f.rows.cases[0],id:h(702)});
  await assert.rejects(collector.capture());assert.equal(collector.childReads,0);
 }
});


test('shipping funding backup counts and fingerprints retained ledger history',async()=>{
 const f=model(),collector=fundingCollector(f),page=new Uint8Array(40).fill(7);
 collector.addHistory(page);
 const before=await collector.capture();
 assert.equal(before.ltc.ledger.history[0].bytes,page.length);
 page[0]^=1;
 const after=await collector.capture();
 assert.notEqual(after.ltc.ledger.history[0].ciphertextDigest32,before.ltc.ledger.history[0].ciphertextDigest32);
 collector.addHistory(new Uint8Array(16*1024*1024));
 await assert.rejects(collector.capture(),error=>error instanceof Error&&error.message==='capacity');
});

test('multicase held-lease continuity preserves all children and refuses stale proof or changed history',async()=>{
 for(const schema of [2,5])for(const fault of ['none','child','stale',...(schema===5?['created-fence']:[])] as const){
  const source=readFileSync(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
  const code=ts.transpileModule(['bindLeaderFundingLease','sameMultiBackupHistory'].map(name=>{
   const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(tree).replace(/^export /,'');
  }).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const proof={},lease={},reference={},prior=[{child:'old'},{child:'selected'}],successor={case:'next'};
  const baseline={ltc:{ledger:'before',latch:'same'},settlement:{case:'before'},catalog:'same',child:'same'};
  const created={},preserved={child:{fence:'original',ciphertext:'original'}};
  const state:any={wallet:{},descriptor:{},readback:'checkpoint'},saved:any={state,host:{},phase:'finished',successor,priorProofs:[proof],
   facts:{schema,...(schema===5?{createdProof:created}:{}),ltcEnvelopeDigest32:'before',stamp:{originalV6:'00'.repeat(32)},components:baseline,multiBundle:{schema,children:prior,...(schema===5?{preserved,history:[]}:{})}}};
  let reads=0,checks=0;
  const owner=()=>{checks++;if(fault==='stale'&&checks>3)throw Error('stale');};
  const run=new Function('fundingContinuity','backupJob','fundingContinuityOwner','refused','claimLtcMultiFundingLeaseContinuity','claimLtcFundingLeaseContinuity','hexToBytes','collectLeaderMultiBackupPass','backupComponentFacts','canonicalJson','collectLeaderBackupPass','assertLtcFundingLeaseContinuity','settlementPair','proofsForAsset',code+';return bindLeaderFundingLease;')(
   ()=>saved,(_state:unknown,fn:()=>Promise<unknown>)=>fn(),owner,()=>Error('refused'),(_lease:unknown,_wallet:unknown,_digest:unknown,_descriptor:unknown,proofs:unknown[],actualCreated:unknown)=>{assert.equal(proofs[0],proof);assert.equal(actualCreated,schema===5?created:undefined);return {};},
   ()=>{throw Error('wrong v1 path');},hexToBytes,async(...args:unknown[])=>{reads++;assert.equal(args.at(-1),schema===5);return {...(schema===5?{preserved:fault==='created-fence'?{child:{...preserved.child,fence:'changed'}}:preserved}:{}),components:{...baseline,ltc:{ledger:'after',latch:'same'},settlement:successor},children:fault==='child'?[{child:'changed'},prior[1]]:prior};},
   (v:unknown)=>v,canonicalJson,()=>{throw Error('wrong v1 path');},()=>{},()=>LEGACY_NATIVE_CHAIN_PAIR,(values:unknown[],wallet:unknown,asset:string)=>{assert.equal(asset,'ltc');assert.equal(wallet,state.wallet);assert.deepEqual(values,[proof]);return values;});
  if(fault==='none'){await run(reference,lease);assert.equal(saved.phase,'ready');assert.equal(reads,2);}
  else {await assert.rejects(run(reference,lease));assert.equal(saved.failed,true);}
 }
});

test('multicase funding owns fresh proofs until abandonment and retires them on drift',async()=>{
 for(const schema of [2,5])for(const drift of [false,true]){
  const source=readFileSync(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
  const names=['beginLeaderMultiFundingWatch','beginLeaderCreatedFundingWatch','beginMultiFundingWatch','retireMultiFundingProofs','abandonLeaderFundingContinuity','sameMultiBackupHistory'];
  const code=ts.transpileModule(names.map(name=>{const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(tree).replace(/^export /,'');}).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const host={},proof={},verified={},capability={},binding={},wallet={},file:any={closed:false,...(schema===5?{}:{phase:'verified'})},bundle:any={schema,...(schema===5?{history:[],preserved:{child:{ciphertext:'original'}}}:{}),selected:{},components:{ltc:{ledger:'ledger'}},children:[{id:'child'}]};
  const state:any={wallet,fundingBinding:binding,readback:'checkpoint',descriptor:{},backupResources:new Set()};
  const stamp:any={state,originalV6:'00'.repeat(32)},multi=new WeakMap([[verified,{host,file,stamp,bundle,claimed:false}]]),consents=new WeakMap([[capability,{state,action:'register-wow-watch'}]]),bindings=new WeakMap([[binding,{acknowledgement:{}}]]),stored=new WeakMap(),continuities=new WeakMap(),proofs=new WeakMap([[proof,{}]]);let closed=0,reads=0,proofClosed=0;
  const api=new Function('createdArchiveClaims','assertCreatedFundingRelease','NativeSettlementBackupRefusal','leaderMultiBackupVerified','settledSourceProofs','closeNativeSettledSourceProof','readyBackupOwner','actionConsents','refused','fundingBindings','backupComponentFacts','backupLtcEnvelopeDigest','leaderBackupVerified','fundingContinuities','backupJob','fundingContinuityOwner','WalletKeystore','hexToBytes','collectLeaderMultiBackupPass','canonicalJson','settlementPair',code+';return {beginLeaderMultiFundingWatch,beginLeaderCreatedFundingWatch,abandonLeaderFundingContinuity};')(
   schema===5?multi:new WeakMap(),()=>{assert.equal(schema,5);},Error,schema===5?new WeakMap():multi,proofs,(p:object)=>{proofClosed++;proofs.delete(p);},()=>state,consents,()=>Error('refused'),bindings,(v:unknown)=>v,()=> 'digest',stored,continuities,
   (_state:unknown,fn:()=>Promise<unknown>)=>fn(),()=>{if(!proofs.has(proof))throw Error('stale');},
   {utxoSpendGateFor:(_wallet:unknown,asset:string)=>{assert.equal(asset,'ltc');return {openBackupSnapshot:async()=>({async close(){closed++;}})};}},hexToBytes,
   async(...args:unknown[])=>{assert.equal(args.at(-1),schema===5);reads++;return {components:bundle.components,children:schema===2&&reads===2&&drift?[]:bundle.children,...(schema===5?{preserved:drift?{child:{ciphertext:'changed'}}:bundle.preserved}:{})};},canonicalJson,()=>LEGACY_NATIVE_CHAIN_PAIR);
  const begin=schema===5?api.beginLeaderCreatedFundingWatch:api.beginLeaderMultiFundingWatch;
  if(drift)await assert.rejects(begin(host,verified,capability,[proof]));
  else {const ref=await begin(host,verified,capability,[proof]);assert(proofs.has(proof));api.abandonLeaderFundingContinuity(ref);}
  assert.equal(closed,1);assert.equal(proofClosed,1);assert(!proofs.has(proof));assert.equal(state.backupResources.size,0);
 }
});
