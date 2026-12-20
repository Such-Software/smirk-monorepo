import {LEGACY_NATIVE_CHAIN_PAIR} from '../chain-pair';
import test from 'node:test';
import { matchesCreatedReadyHistory, selectedPrivateC8ReadyHistory } from '../../../internal/native-private-c8-history';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex,concatBytes,hexToBytes} from '@noble/hashes/utils';
import {canonicalJson} from '../../../state/session-state';

async function model(pending=false){
 const text=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',text,ts.ScriptTarget.Latest,true);
 const js=ts.transpileModule(['collectLeaderMultiBackupPass','readRetainedBackupChild'].map(name=>{
  const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(tree);
 }).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const h=(n:number)=>n.toString(16).padStart(64,'0'),same=(a:Uint8Array,b:Uint8Array)=>bytesToHex(a)===bytesToHex(b);
 const selectedBytes=new Uint8Array(80).fill(1),oldBytes=new Uint8Array(80).fill(2),originalV6=sha256(selectedBytes),oldDigest=bytesToHex(sha256(oldBytes));
 const selectedRecovery=JSON.stringify({protocolNamespace32:h(10)}),oldRecovery=JSON.stringify({protocolNamespace32:h(11)});
 const prepared={checkpointDigest32:pending?oldDigest:h(20),preparedDigest32:h(21)},ack=bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(prepared))));
 const descriptor=(id:string,recovery:string)=>({readyLocatorId:id,recoveryDescriptorJson:recovery,sourceV5Digest32:prepared.checkpointDigest32,readyPreparedDigest32:h(21),readyAcknowledgementDigest32:ack});
 const selected=JSON.stringify(descriptor('selected-locator',selectedRecovery)),old=JSON.stringify(descriptor('old-locator',oldRecovery)),wallet={fingerprint:h(4)},host={},checkpoint=h(30);
 const records:any={'selected':{id:'selected',phase:'Ready',descriptor:selected,capsule:{digest32:checkpoint}},'old':{id:'old',phase:'Ready',descriptor:old,capsule:{digest32:h(31)}}};
 if(pending)Object.assign(records.old,{phase:'Pending',revision:1,capsule:null});
 const rows=(ids:string[])=>ids.map(id=>({id,ciphertext:new Uint8Array(80).fill(3)}));
 const catalogRows={anchor:{namespace:h(5),ciphertext:new Uint8Array(80)},index:{ciphertext:new Uint8Array(80)},locators:rows(['selected-locator','old-locator'])};
 const settlementRows={anchor:{namespace:h(6),ciphertext:new Uint8Array(80)},index:{ciphertext:new Uint8Array(80)},cases:rows(['selected','old'])};
 const catalog={async snapshotCiphertextsForMultiBackup(){return catalogRows;},async read(id:string){return {id,phase:'Ready',descriptor:id==='selected-locator'?selectedRecovery:oldRecovery,prepared};}};
 const ledger={ciphertext:new Uint8Array(80)},snapshot={assertCurrent(){},async read(){return {namespace32:h(7),ledger,latch:{value:{}},addressBook:{value:{}}};}};
 const state:any={id:'selected',wallet,descriptorJson:selected,readback:checkpoint,committed:checkpoint,original:{leader:{trade:{recoveryCatalog:catalog}},readbackDigest:originalV6,committedDigest:originalV6},
  runtime:{signal:new AbortController().signal,hasPendingIo:()=>false,observe(){}},store:{async snapshotCiphertextsForMultiBackup(){return settlementRows;},async readCase(id:string){return records[id];}}};
 const proof={},saved:any={pending,state:{id:'old',wallet,descriptorJson:old},facts:{checkpointDigest32:h(31),originalChildDigest32:oldDigest},current(){if(saved.revoked)throw Error('stale');}};
 const proofMap=new WeakMap([[proof,saved]]);let reads=0,closes=0;
 class DB{key:string;constructor(namespace:Uint8Array){this.key=bytesToHex(namespace);}async snapshotReleasedForBackup(){reads++;return {namespace32:this.key,fence:{present:true,value:{version:1,token32:h(50),state:'released'}},record:{present:true,ciphertext:this.key===h(10)?selectedBytes:oldBytes}};}revoke(){}async drain(){}close(){closes++;}}
 const collect=new Function('settledSourceProofs','validateSettlementDescriptor','validateRecoveryDescriptor','recoveryStore','settlementOwner','backupFail','sameBytes','assertLtcMultiBackupInventoryUnfunded','canonicalJson','ProtocolDatabase','hexToBytes','bytesToHex','sha256','MAX_NATIVE_SETTLEMENT_BACKUP_BYTES','spendLedgerEnvelopeBytes','backupComponents','encodeSpendLedgerBackup','serializeBackupEnvelope','assertFundingInventoryOwner','readLtcFundingLeaseInventory','settlementPair','proofsForAsset',js+';return collectLeaderMultiBackupPass;')(
  proofMap,JSON.parse,JSON.parse,()=>catalog,(v:unknown)=>{assert.equal(v,host);return state;},(v:string)=>{throw Error(v);},same,()=>{},canonicalJson,DB,hexToBytes,bytesToHex,sha256,32*1024*1024,()=>80,(v:unknown)=>v,(v:unknown)=>v,(v:any)=>({...v,ciphertextHex:bytesToHex(v.ciphertext)}),
  (_state:unknown,lease:unknown)=>{if(lease!==proof)throw Error('lease');},async(lease:unknown)=>{if(lease!==proof)throw Error('lease');return snapshot.read();},()=>LEGACY_NATIVE_CHAIN_PAIR,(values:unknown[],w:unknown,asset:string)=>{assert.equal(w,wallet);assert.equal(asset,'ltc');assert.deepEqual(values,[proof]);return values;});
 return {records,settlementRows,catalog,async run(){return collect(host,state,checkpoint,originalV6,snapshot,[proof]);},async runLease(){return collect(host,state,checkpoint,originalV6,{funding:proof},[proof]);},saved,oldBytes,get reads(){return reads;},get closes(){return closes;}};
}
test('multi-case collector captures both exact children and refuses drift or revoked proof',async()=>{
 const good=await model(),result=await good.run();assert.equal(result.children.length,2);assert.equal(good.reads,2);assert.equal(good.closes,2);
 const held=await model(),heldResult=await held.runLease();assert.equal(heldResult.children.length,2);assert.equal(held.reads,2);assert.equal(held.closes,2);
 const changed=await model();changed.oldBytes[0]^=1;await assert.rejects(changed.run(),/original_child_digest/);assert.equal(changed.reads,2);assert.equal(changed.closes,2);
 const stale=await model();stale.saved.revoked=true;await assert.rejects(stale.run(),/stale/);assert.equal(stale.reads,0);
});

test('retained history travels with the same ciphertext into file and held funding snapshots', async()=>{
 const f=await model();
 const history={caseId:'old',disposition:'confirmed-refund',refundSpendTxid32:'a'.repeat(64)};
 f.saved.history=history;
 const first=await f.run(), successor=await f.runLease();
 assert.deepEqual(first,successor);
 assert.deepEqual(first.history,[history]);
 assert.equal(first.ledgers?.[0]?.asset,'ltc');
 assert.equal(first.children.length,2);
 f.saved.revoked=true;
 await assert.rejects(f.runLease(),/stale/);
});

test('multi-case capture retires every owned proof on success and changed readback',async()=>{
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const nodes=['collectLeaderSettlementMultiBackupComponents','closeLeaderSettlementMultiBackupRef'].map(name=>{const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(tree).replace(/^export /,'');});
 const js=ts.transpileModule(nodes.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const mismatch of [false,true]){
  const digest=new Uint8Array(32).fill(1),hash=bytesToHex(digest),host={},wallet={},proof={},proofs=new WeakMap([[proof,{}]]),refs=new WeakMap();
  const ready={locatorId:'l',checkpointDigest32:'c',preparedDigest32:'p'},reservation={operationId:'o',planDigest:'d',authorityHistory:'h'};
  const original={leader:{trade:{recoveryCatalog:{}}},recoveryReadyAcknowledged:true,recoveryReady:ready,initialCompletion:{},reservation,
   recoveryDescriptor:'recovery',readbackDigest:digest,committedDigest:digest,namespace:digest};
  const descriptor={recoveryDescriptorJson:'recovery',readyLocatorId:'l',sourceV5Digest32:'c',readyPreparedDigest32:'p',reservationOperation32:'o',planDigest32:'d',authorityHistory32:'h'};
  const state={wallet,original,descriptorJson:'descriptor',readback:'checkpoint',committed:'checkpoint',runtime:{hasPendingIo:()=>false}};
  let reads=0,closed=0,proofClosed=0;
  const fn=new Function('settlementOwner','backupFail','sameBytes','validateSettlementDescriptor','validateRecoveryDescriptor','bytesToHex','WalletKeystore','collectLeaderMultiBackupPass','canonicalJson','multiBackupRefs','settledSourceProofs','closeNativeSettledSourceProof','settlementPair',js+';return {collect:collectLeaderSettlementMultiBackupComponents,close:closeLeaderSettlementMultiBackupRef};')(
   ()=>state,(cause:string)=>{throw Error(cause);},(a:Uint8Array,b:Uint8Array)=>bytesToHex(a)===bytesToHex(b),()=>descriptor,()=>({protocolNamespace32:hash}),bytesToHex,
   {utxoSpendGateFor:(_wallet:unknown,asset:string)=>{assert.equal(asset,'ltc');return {openBackupSnapshot:async()=>({async close(){closed++;}})};}},async()=>({children:[],components:{value:++reads===2&&mismatch?2:1}}),canonicalJson,refs,proofs,
   (p:object)=>{proofClosed++;proofs.delete(p);},()=>LEGACY_NATIVE_CHAIN_PAIR);
  if(mismatch)await assert.rejects(fn.collect(host,[proof]),/changed_between_passes/);
  else {const ref=await fn.collect(host,[proof]);assert(refs.has(ref));assert.equal(proofClosed,0);fn.close(ref);}
  assert.equal(reads,2);assert.equal(closed,1);assert.equal(proofClosed,1);assert(!proofs.has(proof));
 }
});

test('v2 export retains proof through encryption and disposes it on both paths',async()=>{
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const names=['captureLeaderReadyMultiBackupExport','discardLeaderReadyMultiBackupExport'];
 const code=ts.transpileModule(names.map(name=>{const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(tree).replace(/^export /,'');}).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const failSeal of [false,true]){
  const host={},wallet={fingerprint:'wallet'},proof={},componentRef={},state:any={wallet,backupResources:new Set()},proofMap=new WeakMap([[proof,{}]]),exports=new WeakMap();
  let checked=0,closed=0,encrypted=0,discarded=0;
  const codec={sealMulti(){encrypted++;assert(proofMap.has(proof),'proof must survive encryption');if(failSeal)throw Error('seal');return new Uint8Array([1,2]);}};
  const api=new Function('NativeSettlementBackupRefusal','readyBackupOwner','WalletKeystore','registerBackupLifetime','backupJob','backupStamp','backupAction','collectLeaderSettlementMultiBackupComponents','leaderSettlementMultiBackupSnapshot','validateNativeSettlementBackupBundleV2','leaderMultiBackupExports','settledSourceProofs','closeNativeSettledSourceProof','closeLeaderSettlementMultiBackupRef',code+';return {captureLeaderReadyMultiBackupExport,discardLeaderReadyMultiBackupExport};')(
   Error,()=>state,{assertNativeSettlementBackupCodec(){}},()=>{},(_state:unknown,fn:()=>Promise<unknown>)=>fn(),()=>({source:{},metadata:{},state}),()=>{},
   async()=>componentRef,()=>{checked++;return {selected:{},components:{},children:[]};},(v:unknown)=>v,exports,proofMap,
   (value:object)=>{proofMap.delete(value);},()=>{closed++;proofMap.delete(proof);});
  if(failSeal)await assert.rejects(api.captureLeaderReadyMultiBackupExport(host,codec,{},'metadata',[proof]),/seal/);
  else {const ref=await api.captureLeaderReadyMultiBackupExport(host,codec,{},'metadata',[proof]);assert(exports.has(ref));api.discardLeaderReadyMultiBackupExport(ref);discarded++;}
  assert.equal(encrypted,1);assert.equal(closed,1);assert.equal(proofMap.has(proof),false);assert.equal(checked,failSeal?1:2);
  assert.equal(state.backupResources.size,0);assert.equal(discarded,failSeal?0:1);
 }
});

test('v2 file verification binds readback and fresh proofs, and retires them on success or drift',async()=>{
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const code=ts.transpileModule(['verifyLeaderReadyMultiBackupFile','sameMultiBackupHistory'].map(name=>{
  const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(node);return node.getText(tree).replace(/^export /,'');
 }).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const mode of ['ok','drift','owner-refusal','history-drift'] as const){
  const host={},wallet={},proof={},componentRef={},reference={},bytes=new Uint8Array([1,2,3]);
  const bundle={schema:mode==='history-drift'?4:2,selected:{id:'s'},components:{id:'c'},children:[{id:'child'}],
   ...(mode==='history-drift'?{ledgers:[{}],history:[{caseId:'old',disposition:'confirmed-refund'}]}:{})};
  const state:any={wallet,backupResources:new Set()},file:any={stamp:{host},phase:'pending-verification',flow:{},proof:{},bundle};
  const proofs=new WeakMap([[proof,{}]]),verified=new WeakMap();let retired=0,read=0;
  const codec={openMulti(input:Uint8Array){assert.equal(input,bytes);return bundle;}};
  const run=new Function('NativeSettlementBackupRefusal','backupFile','backupFail','readyBackupOwner','WalletKeystore','settledSourceProofs','closeNativeSettledSourceProof','backupFileJob','backupStamp','backupAction','consumeReadyBackupFileReadback','canonicalJson','collectLeaderSettlementMultiBackupComponents','leaderSettlementMultiBackupSnapshot','leaderMultiBackupVerified','closeLeaderSettlementMultiBackupRef',code+';return verifyLeaderReadyMultiBackupFile;')(
   Error,()=>{if(mode==='owner-refusal')throw Error('owner');return file;},(why:string)=>{throw Error(why);},()=>state,{assertNativeSettlementBackupCodec(){}},proofs,
   (p:object)=>{retired++;proofs.delete(p);},(_file:unknown,fn:()=>Promise<unknown>)=>fn(),()=>({}),()=>{},()=>{read++;return bytes;},canonicalJson,
   async()=>componentRef,()=>({selected:bundle.selected,components:bundle.components,children:mode==='drift'?[]:bundle.children}),verified,
   ()=>{retired++;proofs.delete(proof);});
  if(mode==='drift'||mode==='history-drift')await assert.rejects(run(host,reference,codec,{},'metadata',[proof]),/changed/);
  else if(mode==='owner-refusal')await assert.rejects(run(host,reference,codec,{},'metadata',[proof]),/owner/);
  else {const result=await run(host,reference,codec,{},'metadata',[proof]);assert(verified.has(result));assert.equal(file.phase,'verified');}
  assert.equal(read,mode==='owner-refusal'?0:1);assert.equal(retired,1);assert(!proofs.has(proof));
  assert.deepEqual([...bytes],mode==='owner-refusal'?[1,2,3]:[0,0,0]);
 }
});

test('prior case discovery distinguishes pending history from the required Ready owner',async()=>{
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const node=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='readLeaderPriorBackupCases');assert(node);
 const code=ts.transpileModule(node.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const host={},row=(id:string)=>({id,phase:'Ready',backendIdentity32:'backend'}),rows=[row('current'),row('b'),row('a')];let live=true;
 const state:any={id:'current',readback:'checkpoint',revision:2,descriptor:{backendIdentity32:'backend'},store:{async readRecoverySummaries(){return {state:'ready',summaries:rows};}}};
 const locators=rows.map(row=>({id:row.id}));
 state.original={leader:{trade:{recoveryCatalog:{}}}};
 state.store.readCase=async(id:string)=>({id,descriptor:{readyLocatorId:id}});
 const run=new Function('recoveryStore','validateSettlementDescriptor','readyBackupOwner','backupFail',code+';return readLeaderPriorBackupCases;')(
  ()=>({async snapshotCiphertextsForMultiBackup(){return {locators};}}),(value:unknown)=>value,
  (value:unknown)=>{if(value!==host||!live)throw Error('owner');return state;},(why:string)=>{throw Error(why);});
 assert.deepEqual(await run(host),['a','b']);rows.push(row('a'));await assert.rejects(run(host));rows.pop();
 locators.push({id:'extra'});assert.deepEqual(await run(host),['a','b','prepared:extra']);locators.pop();
 rows[1]!.backendIdentity32='other';await assert.rejects(run(host));rows[1]!.backendIdentity32='backend';
 rows[1]!.phase='Pending';assert.deepEqual(await run(host),['a','pending:b']);
 rows[0]!.phase='Pending';await assert.rejects(run(host));rows[0]!.phase='Ready';
 rows[1]!.phase='Unknown';await assert.rejects(run(host));rows[1]!.phase='Ready';
 live=false;await assert.rejects(run(host));
});

test('standalone history inspection requires both opaque holds and a stable released child and ledger readback',async()=>{
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('host.ts',source,ts.ScriptTarget.Latest,true);
 const name='inspectNativeRetainedHistoryHolds';
 const entry=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(entry);
 const code=ts.transpileModule(entry.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const fault of ['none','created','created-refused','ledger-drift','child-drift','case-drift','retirement','foreign-proof','revoked'] as const){
  const wallet={},first={},second={},proofs=[first,second],signal=new AbortController().signal;
  const admissions=new WeakMap(proofs.map((proof,index)=>[proof,{
   state:{wallet,id:String(index),descriptorJson:'sealed descriptor',revision:2,store:{async readCase(id:string){
    return {id,phase:'Ready',descriptor:fault==='case-drift'?'other':'sealed descriptor',capsule:{digest32:'checkpoint'+index},revision:2};
   }}},history:{caseId:String(index),disposition:index===0?'confirmed-refund':'retained-unsigned',privateCanary:'excluded'},
   facts:{protocolNamespace32:'ns'+index,originalChildDigest32:'child'+index,checkpointDigest32:'checkpoint'+index},
   current(){if(fault==='revoked'&&reads===1)throw Error('proof-revoked');},
  }]));
  const withThird=fault==='created'||fault==='created-refused';
  const archived:Uint8Array[]=[];
  const ciphertexts=[Uint8Array.of(1),Uint8Array.of(2)];
  let opens=0,closes=0,reads=0,ledgerChecks=0,childReads=0;
  const gate={async openBackupSnapshot(owner:object){
   assert.equal(owner,wallet);opens++;
   return {async read(){reads++;return {ledger:{id:fault==='ledger-drift'?reads:1}};},async close(){closes++;if(fault==='retirement')throw Error('failed-close');}};
  }};
  const bindings={WalletKeystore:{utxoSpendGateFor(owner:object,asset:string){assert.equal(owner,wallet);assert.equal(asset,'ltc');return gate;}},
   selectedPrivateC8ReadyHistory:()=>null,matchesCreatedReadyHistory,
   settledSourceProofs:admissions,settlementPair:()=>LEGACY_NATIVE_CHAIN_PAIR,LEGACY_NATIVE_CHAIN_PAIR,backupFail:(why:string)=>{throw Error(why);},
   assertUtxoSettledBackupInventory(_row:object,w:object,seen:object[]){assert.equal(w,wallet);assert.deepEqual(seen,proofs);ledgerChecks++;},
   readLtcPreReadyAssociation(_inventory:unknown,owner:object,seen:object[]){assert.equal(owner,wallet);assert.deepEqual(seen,proofs);ledgerChecks++;return {namespace:'orphan',checkpoint:'ciphertext-hash'};},
   async inspectReleasedCreated(owner:object,row:{namespace:string},cipher:Uint8Array,packet:string,check:()=>void){
    check();assert.equal(owner,wallet);assert.equal(row.namespace,'orphan');assert.equal(packet,'reviewed');
    assert(archived.includes(cipher));if(fault==='created-refused')throw Error('native refusal');
   },
   async readRetainedBackupChild(namespace:string,checksum:string,check:()=>void,currentSignal:AbortSignal){
    if(namespace==='orphan'){assert.equal(checksum,'ciphertext-hash');const bytes=Uint8Array.of(42);archived.push(bytes);return {record:{ciphertext:bytes}};}
    const n=childReads++;assert.equal(namespace,'ns'+n);assert.equal(checksum,'child'+n);assert.equal(currentSignal,signal);check();
    if(fault==='child-drift')throw Error('original_child_digest');
    return {record:{ciphertext:ciphertexts[n]!}};
   },backupLtcEnvelopeDigest:canonicalJson,encodeSpendLedgerBackup:(row:object)=>row};
  const inspect=new Function(...Object.keys(bindings),code+';return '+name+';')(...Object.values(bindings));
  const work=inspect(wallet,fault==='foreign-proof'?[{...first},second]:proofs,{signal,assertCurrent(){},...(withThird?{createdPacket:'reviewed'}:{})});
  if(fault==='none'||fault==='created'){
   const result=await work;
   assert.deepEqual(result,[{caseId:'0',disposition:'confirmed-refund'},{caseId:'1',disposition:'retained-unsigned'}]);
   assert.equal(ledgerChecks,2);assert.equal(reads,2);assert.equal(childReads,2);
   assert.deepEqual(ciphertexts.map(value=>[...value]),[[0],[0]]);
  }else{
   await assert.rejects(work);
   if(fault==='foreign-proof')assert.equal(opens,0);
  }
  assert.equal(archived.length,withThird?(fault==='created-refused'?1:2):0);
  assert(archived.every(bytes=>bytes.every(x=>x===0)));assert.equal(closes,opens);
 }
});

test('Created preservation matches each reviewed Ready proof and retains the exact original unsigned LTC hold',async()=>{
 const {Transaction}=await import('@scure/btc-signer');
 const source=await readFile(new URL('../../../payments/utxo-spend-ledger.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true);
 const names=['readLtcPreReadyAssociation','readLtcCreatedArchiveRow','matchCreatedArchiveRow','assertNativeBackupUnsignedOperation','originalUnsignedBinding'];
 const code=ts.transpileModule(names.map(name=>{
   const n=tree.statements.find(e=>ts.isFunctionDeclaration(e)&&e.name?.text===name);assert(n);
   return n.getText(tree).replace(/^export /,'');
 }).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 for(const fault of ['none','missing','extra','duplicate-proof','foreign-proof','second-match','attempted','wire','funding','wrong-backend','same-child','other-wallet','other-asset',
   'private-c8','private-c8-wrong-identity','private-c8-wrong-case','private-c8-closed']){
  const wallet={fingerprint:'original'},inventory={fingerprint:wallet.fingerprint},h=(n:number)=>n.toString(16).padStart(64,'0');
  const c8=fault.startsWith('private-c8');
  const originalInput={unsignedLockTxid:h(96),unsignedLockWireSha256:h(97),originalInputSha256:h(98)};
  const profile={evidenceSha256:h(90),refundCaseId:h(1),unsignedCaseId:h(2),c8CaseId:h(4),inputReceiptSha256:h(91),original:originalInput};
  assert.equal(selectedPrivateC8ReadyHistory(wallet.fingerprint),null);
  const proofs=(c8?[1,2,4]:[1,2]).map(i=>({type:'native-retained-history-proof',i}));
  const rows=(c8?[1,2,3,4]:[1,2,3]).map(i=>({id:h(i),state:i===1?'Unknown':'ReservedUnsigned',attempted:false,wire:null as null|string,txid:null,wireDigest:null,
    planDigest:h(i+30),plan:{version:2,lockTime:0,inputs:[{txid:h(30),vout:1,sequence:0xfffffffd}],
      outputs:[{script:'0014'+'01'.repeat(20),valueAtoms:'110000'}]},
    authority:{url:'source',dialect:'namespaced'},protocol:{association:{ownerScope:h(i+4),makerApproval:h(i+10),
      session:h(i+20),graph:h(i+25),template:h(i+45),namespace:h(i+50),checkpoint:h(i+60),checkpointRevision:'1'}}}));
  const orphan=rows[2]!;
  if(fault==='missing')rows.pop();
  if(fault==='extra')rows.push({...orphan});
  if(fault==='duplicate-proof')proofs[1]=proofs[0]!;
  if(fault==='attempted')orphan.attempted=true;
  if(fault==='wire')orphan.wire='existing';
  if(fault==='funding')Object.assign(orphan,{funding:{}});
  if(fault==='wrong-backend')orphan.authority.url='other';
  if(fault==='same-child')orphan.protocol.association.namespace=rows[0]!.protocol.association.namespace;
  const original=canonicalJson(rows);
  const fail=(s:string):never=>{throw new Error(s);};
  const args={backupInventories:new WeakMap([[inventory,{state:{operations:rows},current(){}}]]),utxoRecordAsset:()=>fault==='other-asset'?'btc':'ltc',fail,
    selectedPrivateC8ReadyHistory:()=>c8&&fault!=='private-c8-closed'?profile:null,matchesCreatedReadyHistory,
    assertNativeRetainedHistoryProof(p:typeof proofs[number],_:unknown,expected:{operation32:string}){
      if(!proofs.includes(p)||fault==='foreign-proof'||(expected.operation32!==h(p.i)&&!(fault==='second-match'&&p.i===1&&expected.operation32===orphan.id)))fail('foreign');
      const caseId=p.i===4&&fault==='private-c8-wrong-case'?h(9):h(p.i);
      return {descriptor:{},history:p.i===1?{caseId,disposition:'confirmed-refund'}:
        {caseId,disposition:'retained-unsigned',original:p.i===4&&fault==='private-c8-wrong-identity'
          ?{...originalInput,originalInputSha256:h(99)}:originalInput}};
    },assertNativeBackupAssociationForInspection(){},api:{getBaseUrl:()=> 'source',getWalletApiStyle:()=> 'namespaced'},
    Transaction,hexToBytes,bytesToHex,sha256};
  const read=new Function(...Object.keys(args),code+';return readLtcPreReadyAssociation')(...Object.values(args));
  const call=()=>read(inventory,fault==='other-wallet'?{fingerprint:'other'}:wallet,proofs);
  if(fault==='none'||fault==='private-c8'){
    const result=call();assert.equal(result.namespace,orphan.protocol.association.namespace);
    assert.match(result.unsignedLockSha256,/^[0-9a-f]{64}$/);assert(Object.isFrozen(result));
    const selected={reservationOperation32:h(5)};
    rows.push({...orphan,id:h(5),protocol:{association:{...orphan.protocol.association,session:h(201),namespace:h(202)}}});
    const combined={...args,authenticateNativeBackupAssociation(state:unknown,descriptor:typeof selected) {
      assert.equal(descriptor.reservationOperation32,h(5));assert.deepEqual(state,{operations:rows});
    }};
    const archiveRow=new Function(...Object.keys(combined),code+';return readLtcCreatedArchiveRow')(...Object.values(combined));
    const bound=archiveRow(inventory,wallet,proofs,selected);
    assert.equal(bound.operation32,orphan.id);assert.equal(bound.planDigest32,orphan.planDigest);
    assert.equal(bound.association.namespace,orphan.protocol.association.namespace);
    assert.throws(call);
    if(c8)assert.throws(()=>archiveRow(inventory,wallet,proofs.slice(0,2),selected));
    assert.throws(()=>archiveRow(inventory,wallet,proofs,{reservationOperation32:orphan.id}));
    rows.pop();
  }else assert.throws(call);
  assert.equal(canonicalJson(rows),original);
 }
});

test('Created observer requires the pinned native import to take one current capability and retires its scoped root',async()=>{
 const text=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');
 const tsfile=ts.createSourceFile('bridge.ts',text,ts.ScriptTarget.Latest,true);
 const funcs=['claimHistoricalCreated','inspectReleasedCreated'].map(name=>{
   const node=tsfile.statements.find(x=>ts.isFunctionDeclaration(x)&&x.name?.text===name);assert(node);
   return node.getText(tsfile).replace(/^export /,'');
 });
 const js=ts.transpileModule(funcs.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
   .replace('import.meta.__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__','compiledSelection')
   .replace("await import('@smirk/internal/protocol-owner-wasm')","await loadProduct()").replace(/export \{\};?/g,'');
 const seed=new Uint8Array(64).fill(9),wallet={seed,fingerprint:bytesToHex(sha256(sha256(seed)))};
 const evidence=JSON.stringify({bidIdSha256:'b'.repeat(64),offerEventSha256:'a'.repeat(64)});
 for(const fault of ['none','no-selection','wrong-wallet','wrong-source','wrong-packet','unclaimed','double-claim','native-refusal','stale']){
   let root:Uint8Array|undefined,claims=0,closed=false;
   const registry=new WeakMap(),pin={walletFingerprint:wallet.fingerprint,evidenceSha256:'source',initial:{source:{algorithmId:'BasicSwap/LTC-WOW/reverse-settlement/v1'}},historical:{source:{}}};
   if(fault==='wrong-wallet')pin.walletFingerprint='other';
   const row=Object.freeze({namespace:'n'}),ciphertext=Uint8Array.of(42);
   const fail=(cause:string):never=>{throw new Error(cause);};
   let claim:(x:object)=>{root:Uint8Array;association:object;ciphertext:Uint8Array};
   const bindings={compiledSelection:fault==='no-selection'?null:{createdPacket:evidence,evidenceSha256:'source'},createdHistoryClaims:registry,activePrivateBrowserCandidate:()=>pin,
     nativeProductSurface:()=> 'browser',LEGACY_NATIVE_CHAIN_PAIR,assertNativeHistoricalProduct(){if(fault==='wrong-source')fail('source');},followerProductSource:()=>({}),
     bytesToHex,hexToBytes,sha256:(input:Uint8Array)=>new TextDecoder().decode(input)===evidence?hexToBytes('b83e6e17011458a493172b6c7abf79822e013984b185f1e72f17cd30b4e8ce81'):sha256(input),
     concatBytes:(...arrays:Uint8Array[])=>Uint8Array.from(arrays.flatMap(a=>Array.from(a))),hkdf:()=>{root=new Uint8Array(32).fill(8);return root;},
     settlementBackendIdentity:()=> 'backend',api:{getBaseUrl:()=> 'source',getWalletApiStyle:()=> 'namespaced'},backupFail:fail,
     loadProduct:async()=>({default:async()=>{},PlatformHistoricalPrepared:{inspectCreated(cap:object){
       if(fault==='unclaimed')return true;
       const v=claim(cap);claims++;assert.equal(v.association,row);assert.equal(v.ciphertext,ciphertext);assert.equal(v.root,root);
       if(fault==='double-claim')claim(cap);if(fault==='stale')closed=true;
       return fault!=='native-refusal';
     }}})};
   const impl=new Function(...Object.keys(bindings),js+';return {claimHistoricalCreated,inspectReleasedCreated}')(...Object.values(bindings));
   claim=impl.claimHistoricalCreated;
   await assert.rejects(async()=>claim({}));
   const run=()=>impl.inspectReleasedCreated(wallet,row,ciphertext,fault==='wrong-packet'?'changed':evidence,()=>{if(closed)fail('revoked');});
   if(fault==='none'){await run();assert.equal(claims,1);}else await assert.rejects(run);
   if(root)assert(root.every(x=>x===0));
 }
});

test('preservation copy checks the original released child and held ledger twice before returning sealed bytes',async()=>{
 const source=await readFile(new URL('../protocol-bridge-host.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('bridge.ts',source,ts.ScriptTarget.Latest,true);
 const entries=['selectedCreatedArchivePacket','withNativeCreatedArchiveSource'].map(name=>{
   const entry=tree.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);assert(entry);
   return entry.getText(tree).replace(/^export /,'');
 });
 const code=ts.transpileModule(entries.join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
   .replace('import.meta.__SMIRK_PRIVATE_LTC_RETAINED_HISTORY__','compiledSelection').replace(/export \{\};?/g,'');
 const packetDigest='b83e6e17011458a493172b6c7abf79822e013984b185f1e72f17cd30b4e8ce81',wallet={};
 for(const fault of ['none','closed','ledger','late-ledger','late-fence','native','late-native','close']){
  let opens=0,reads=0,checks=0,copies=0,closes=0;
  const copied=Uint8Array.of(9),buffers:Uint8Array[]=[];
  const fail=(cause:string):never=>{throw new Error(cause);};
  const child={namespace32:'ns',fence:{value:{token32:'old-fence'}},record:{digest32:'cipher-digest'}};
  const bundle={components:{ltc:{ledger:'source-ledger'}},preserved:{child,session32:'session',graphDigest32:'graph',operation32:'op',planDigest32:'plan'}};
  const bindings={compiledSelection:fault==='closed'?{}:{createdPacket:'fixture',createdArchivePacketSha256:packetDigest},validateNativeSettlementCreatedArchive:(v:unknown)=>v,
   sha256:()=>hexToBytes(packetDigest),bytesToHex,backupFail:fail,encodeSpendLedgerBackup:(x:unknown)=>x,backupLtcEnvelopeDigest:(x:unknown)=>x,
   WalletKeystore:{utxoSpendGateFor:()=>({async openBackupSnapshot(){opens++;return {async read(){reads++;return {ledger:fault==='ledger'||(fault==='late-ledger'&&reads===2)?'changed':'source-ledger'};},
    async close(){closes++;if(fault==='close')fail('retirement');}};}})},
   readPreservedCreatedAssociation:(_:unknown,w:object,id:string,plan:string)=>{assert.equal(w,wallet);assert.equal(id,'op');assert.equal(plan,'plan');
    return {session:'session',graph:'graph',namespace:'ns',checkpoint:'cipher-digest'};},
   async readRetainedBackupChild(){const bytes=Uint8Array.of(8);buffers.push(bytes);return {fence:{value:{token32:fault==='late-fence'&&reads===2?'other':'old-fence'}},record:{ciphertext:bytes}};},
   async inspectReleasedCreated(_:object,__:object,bytes:Uint8Array){checks++;assert.equal(bytes[0],8);if(fault==='native'||(fault==='late-native'&&checks===2))fail('native');}};
  const run=new Function(...Object.keys(bindings),code+';return withNativeCreatedArchiveSource;')(...Object.values(bindings));
  const pending=run(wallet,bundle,new AbortController().signal,()=>{},()=>{copies++;return copied;});
  if(fault==='none'){assert.equal(await pending,copied);assert.equal(checks,2);assert.equal(reads,2);}
  else await assert.rejects(pending);
  assert.equal(opens,fault==='closed'?0:1);assert.equal(closes,opens);
  assert.equal(copies,['none','late-ledger','late-fence','late-native','close'].includes(fault)?1:0);
  if(copies===1)assert.equal(copied[0],fault==='none'?9:0);
  assert(buffers.every(b=>b.every(v=>v===0)));
 }
});

test('V5 admits the additional Ready archive entry only in the exact private C8 scope', async()=>{
 const source=await readFile(new URL('../settlement-backup.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('backup.ts',source,ts.ScriptTarget.Latest,true);
 const entry=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='validateNativeSettlementCreatedArchive');assert(entry);
 const code=ts.transpileModule(entry.getText(tree).replace(/^export /,''),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const legacy='BasicSwap/LTC-WOW/leader-settlement/v1',id=(n:number)=>n.toString(16).padStart(64,'0');
 const session32=id(9),preservedNs=bytesToHex(sha256(new Uint8Array([
  ...new TextEncoder().encode('Smirk/reverse-requester-leader/protocol-namespace/v1\0'),...hexToBytes(session32)])));
 const original={unsignedLockTxid:id(4),unsignedLockWireSha256:id(5),originalInputSha256:id(6)};
 const refund={caseId:id(1),disposition:'confirmed-refund' as const,capsuleDigest32:id(11),fundingWireDigest32:id(12),refundSpendTxid32:id(13)};
 const previous={caseId:id(2),disposition:'retained-unsigned' as const,original};
 const additional={caseId:id(3),disposition:'retained-unsigned' as const,original};
 const approved={evidenceSha256:id(8),refundCaseId:refund.caseId,unsignedCaseId:previous.caseId,c8CaseId:additional.caseId,
  inputReceiptSha256:id(7),original};
 const input={schema:5,kind:'ready-maker-preserved-created-backup',fingerprint:id(15),source:{algorithmId:legacy},components:{},children:[],
  history:[refund,previous,additional],preserved:{packetSha256:'b83e6e17011458a493172b6c7abf79822e013984b185f1e72f17cd30b4e8ce81',
    operation32:id(16),planDigest32:id(17),session32,graphDigest32:id(18),child:{namespace32:preservedNs}}};
 let enabled=false;
 const bindings={prewalk(){},object:(value:object)=>value,validateNativeSettlementBackupBundleV4:(value:object)=>value,
  NATIVE_SETTLEMENT_BACKUP_ALGORITHM:legacy,matchesCreatedReadyHistory,
  selectedPrivateC8ReadyHistory:(fingerprint:string)=>enabled&&fingerprint===input.fingerprint?approved:null,
  backupFail:(cause:string)=>{throw Error(cause);},digest:(value:string)=>value,
  backupComponents:(value:object)=>value,LEGACY_NATIVE_CHAIN_PAIR,
  hash:(bytes:Uint8Array)=>bytesToHex(sha256(bytes)),concatBytes,encoder:new TextEncoder(),hexToBytes};
 const validate=new Function(...Object.keys(bindings),code+';return validateNativeSettlementCreatedArchive')(...Object.values(bindings));
 assert.throws(()=>validate(input),/history_binding/);
 assert.deepEqual(validate({...input,history:[refund,previous]}).history,[refund,previous]);
 enabled=true;
 assert.deepEqual(validate(input),input);
 assert.deepEqual(validate({...input,history:[refund,previous]}).history,[refund,previous]);
 for(const row of [
  {...input,fingerprint:id(19)},
  {...input,history:[refund,previous,{...additional,caseId:id(20)}]},
  {...input,history:[refund,previous,{...additional,original:{...original,originalInputSha256:id(21)}}]},
  {...input,history:[refund,previous,{...refund,caseId:additional.caseId}]},
 ])assert.throws(()=>validate(row),/history_binding/);
});

test('multi-case snapshots preserve pending children and refuse phase or child drift',async()=>{
 const f=await model(true);
 const file=await f.run();
 assert.equal(file.children.length,2);
 assert.deepEqual(await f.runLease(),file);
 f.records.old.revision=2;
 await assert.rejects(f.run(),/pending_association/);
 f.records.old.revision=1;
 f.oldBytes[0]^=1;
 await assert.rejects(f.runLease(),/original_child_digest/);
});

test('prepared-only catalog records require a matching authenticated locator and released V5 child',async()=>{
 const f=await model(true);
 f.settlementRows.cases.pop();
 await assert.rejects(f.run(),/additional_settlement_case/);
 f.saved.preparedOnly=await f.catalog.read('old-locator');
 const file=await f.run();
 assert.equal(file.children.length,2);
 assert.deepEqual(await f.runLease(),file);
 f.oldBytes[0]^=1;
 await assert.rejects(f.runLease(),/original_child_digest/);
 f.saved.preparedOnly.phase='Pending';
 await assert.rejects(f.run(),/catalog_association/);
});
