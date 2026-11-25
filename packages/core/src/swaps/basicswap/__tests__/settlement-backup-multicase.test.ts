import test from 'node:test';
import assert from 'node:assert/strict';
import {validateLtcSpendPlan} from '../../../payments/utxo-spend-ledger';
import {fixture} from './backup-archive-fixtures';
import {validateNativeSettlementBackupBundle,validateNativeSettlementBackupBundleV2,inspectNativeSettlementBackupBundleV2,encodeBackupBodyV2,decodeBackupBodyV2,decodeBackupBody,validateNativeSettlementBackupBundleV3,inspectNativeSettlementBackupBundleV3,decodeBackupBodyV3} from '../settlement-backup';

test('versioned multi-case structure preserves v1 reading and requires every child',async()=>{
 const f=await fixture();try{
  const original=f.bundle;
  assert.equal(validateNativeSettlementBackupBundle(original).schema,1);
  const v2={...original,schema:2,kind:'ready-maker-multicase-backup',children:[{child:original.components.child,originalChildDigest32:original.components.child.record.digest32}]};
  const validated=validateNativeSettlementBackupBundleV2(v2);
  assert.equal(validated.children.length,1);
  const inspected=inspectNativeSettlementBackupBundleV2(validated,f.lc,f.cc,f.sc);
  assert.equal(inspected.length,1);assert.equal(inspected[0]!.caseId,original.selected.caseId);
  assert.equal(inspected[0]!.originalChildDigest32,original.components.child.record.digest32);
  assert.throws(()=>validateNativeSettlementBackupBundle(v2));
  assert.throws(()=>validateNativeSettlementBackupBundleV2({...v2,children:[]}));
  assert.throws(()=>validateNativeSettlementBackupBundleV2({...v2,children:[{...v2.children[0],originalChildDigest32:'f'.repeat(64)}]}));
  assert.throws(()=>validateNativeSettlementBackupBundleV2({...v2,children:[v2.children[0],v2.children[0]]}));
 }finally{f.close();}
});

for(const mixed of [false,true])test(`two encrypted synthetic cases bind every index and ledger association, mixed=${mixed}`,async()=>{
 const {sha256}=await import('@noble/hashes/sha256');
 const {bytesToHex,hexToBytes,concatBytes}=await import('@noble/hashes/utils');
 const {Transaction}=await import('@scure/btc-signer');
 const {nativeRecoveryLocatorId,nativeRecoveryEnvelopeDigest}=await import('../protocol-recovery');
 const {settlementCaseId,settlementEnvelopeDigest}=await import('../settlement-record');
 const {serializeBackupEnvelope}=await import('../settlement-backup');
 const h=(n:number)=>n.toString(16).padStart(64,'0'),enc=new TextEncoder();
 const digest=(v:Uint8Array)=>bytesToHex(sha256(v)),jd=(v:unknown)=>digest(enc.encode(JSON.stringify(v)));
 const f=await fixture();try{
  const first=f.bundle, original=JSON.parse(first.selected.descriptorJson), recovery=JSON.parse(original.recoveryDescriptorJson);
  const row=structuredClone(f.state.operations[0]!),session=h(101),graph=h(102),operation=h(103);
  const namespace=digest(concatBytes(enc.encode('Smirk/protocol-vault/async-namespace/v3\0'),hexToBytes(session)));
  row.id=operation;row.plan.inputs[0]!.txid=h(104);if(mixed){Object.assign(row.plan,{asset:'btc'});const owner=JSON.parse(recovery.ownerDescriptorJson);owner.direction='btc-for-xmr';recovery.session.direction=3;recovery.ownerDescriptorJson=JSON.stringify(owner);}row.plan=validateLtcSpendPlan(row.plan);row.planDigest=jd(row.plan);
  row.protocol.association.session=session;row.protocol.association.graph=graph;row.protocol.association.namespace=namespace;
  const history=jd({authority:row.authority,protocol:row.protocol});
  recovery.session32=session;recovery.graphDigest32=graph;recovery.protocolNamespace32=namespace;
  recovery.reservation={operationId:operation,planDigest:row.planDigest,authorityHistory:history};
  const recoveryText=JSON.stringify(recovery),locatorId=nativeRecoveryLocatorId(recoveryText),oldLocator=f.cc.open(f.locator);
  assert.equal(oldLocator.kind,'locator');if(oldLocator.kind!=='locator'||!oldLocator.prepared)throw Error('fixture');
  const ack={...oldLocator.prepared,locatorId,descriptorDigest32:digest(enc.encode(recoveryText)),session32:session,protocolNamespace32:namespace,
    graphDigest32:graph,preparedDigest32:h(105),checkpointDigest32:h(106)};
  const locator=f.cc.seal({...oldLocator,id:locatorId,descriptor:recoveryText,descriptorDigest32:ack.descriptorDigest32,prepared:ack});
  const oldCatalog=f.cc.open(f.ci);assert.equal(oldCatalog.kind,'index');if(oldCatalog.kind!=='index')throw Error('fixture');
  const catalogRows=[f.locator,locator].sort((a,b)=>a.id.localeCompare(b.id));
  const catalogIndex=f.cc.seal({...oldCatalog,entries:catalogRows.map(v=>{const x=f.cc.open(v);if(x.kind!=='locator')throw Error('fixture');return {id:x.id,descriptorDigest32:x.descriptorDigest32,revision:x.revision,envelopeDigest32:nativeRecoveryEnvelopeDigest(v)};})});
  const tx=new Transaction({version:2,lockTime:0,allowUnknownOutputs:true});tx.addInput({txid:h(104),index:0,sequence:row.plan.inputs[0]!.sequence});
  tx.addOutput({script:hexToBytes(row.plan.outputs[0]!.script),amount:BigInt(row.plan.outputs[0]!.valueAtoms)});
  const second={...original,session32:session,graphDigest32:graph,sourceV5Digest32:ack.checkpointDigest32,readyLocatorId:locatorId,
    readyPreparedDigest32:ack.preparedDigest32,readyAcknowledgementDigest32:jd(ack),reservationOperation32:operation,planDigest32:row.planDigest,
    authorityHistory32:history,unsignedLockTxid:bytesToHex(sha256(sha256(tx.unsignedTx)).reverse()),recoveryDescriptorJson:recoveryText,recoveryDescriptorDigest32:digest(enc.encode(recoveryText))};
  const secondText=JSON.stringify(second),caseId=settlementCaseId(f.sc.namespace,secondText),oldRecord=f.sc.open(f.record);
  assert.equal(oldRecord.kind,'case');if(oldRecord.kind!=='case')throw Error('fixture');
  const record=f.sc.seal({...oldRecord,id:caseId,descriptor:secondText});
  const caseRows=[f.record,record].sort((a,b)=>a.id.localeCompare(b.id)),oldIndex=f.sc.open(f.si);
  assert.equal(oldIndex.kind,'index');if(oldIndex.kind!=='index')throw Error('fixture');
  const settlementIndex=f.sc.seal({...oldIndex,entries:caseRows.map(v=>({id:v.id,envelopeDigest32:settlementEnvelopeDigest(v),byteLength:v.ciphertext.length}))});
  const ledger=f.lc.seal({...f.state,operations:mixed?f.state.operations:[...f.state.operations,row]}),{ciphertext,...header}=ledger;
  const child={...first.components.child,namespace32:namespace};
  const v2={...first,schema:2,kind:'ready-maker-multicase-backup',components:{...first.components,
    ltc:{...first.components.ltc,ledger:{...header,ciphertextHex:bytesToHex(ciphertext)}},
    catalog:{...first.components.catalog,index:serializeBackupEnvelope(catalogIndex),locators:catalogRows.map(serializeBackupEnvelope)},
    settlement:{...first.components.settlement,index:serializeBackupEnvelope(settlementIndex),cases:caseRows.map(serializeBackupEnvelope)}},
    children:[{child:first.components.child,originalChildDigest32:first.components.child.record.digest32},{child,originalChildDigest32:child.record.digest32}].sort((a,b)=>a.child.namespace32<b.child.namespace32?-1:a.child.namespace32>b.child.namespace32?1:0)};
  if(mixed){
    const btc=await f.ks.captureUtxoLedgerCodec(f.wallet,'btc');
    const btcState={...f.state,asset:'btc' as const,namespace:btc.namespace,operations:[row]},sealed=btc.seal(btcState),{ciphertext,...header}=sealed;
    const inventory={...first.components.ltc,namespace32:btc.namespace,ledger:{...header,ciphertextHex:bytesToHex(ciphertext)},
      latch:{...first.components.ltc.latch,value:{...first.components.ltc.latch.value,namespace:btc.namespace}}};
    inventory.latch.digest32=digest(enc.encode((await import('../../../state/session-state')).canonicalJson(inventory.latch.value)));
    const v3=validateNativeSettlementBackupBundleV3({...v2,schema:3,kind:'ready-maker-mixed-pair-backup',ledgers:[{asset:'btc',inventory},{asset:'ltc',inventory:v2.components.ltc}]});
    const rows=inspectNativeSettlementBackupBundleV3(v3,{ltc:f.lc,btc},f.cc,f.sc);assert.deepEqual(new Set(rows.map(r=>r.caseId)),new Set([first.selected.caseId,caseId]));
    const archive=f.codec.sealMulti(v3);assert.equal(f.codec.identifyVersion(archive),3);const restored=f.codec.openMulti(archive);assert.equal(restored.schema,3);assert.deepEqual(restored,v3);
    assert.throws(()=>f.codec.open(archive));assert.throws(()=>validateNativeSettlementBackupBundleV2(v3));
    assert.throws(()=>decodeBackupBodyV2(new TextEncoder().encode(JSON.stringify(v3))));
    assert.throws(()=>decodeBackupBodyV3(new TextEncoder().encode(JSON.stringify(v2))));
    assert.throws(()=>inspectNativeSettlementBackupBundleV3(validateNativeSettlementBackupBundleV3({...v3,ledgers:[v3.ledgers[1]]}),{ltc:f.lc,btc},f.cc,f.sc));
    assert.throws(()=>validateNativeSettlementBackupBundleV3({...v3,ledgers:[v3.ledgers[1],v3.ledgers[0]]}));
    assert.throws(()=>validateNativeSettlementBackupBundleV3({...v3,ledgers:[{asset:'btc',inventory:v3.ledgers[1]!.inventory},v3.ledgers[1]]}));
    assert.throws(()=>inspectNativeSettlementBackupBundleV3(v3,{ltc:btc,btc:f.lc},f.cc,f.sc));
    const corrupt=structuredClone(v3);corrupt.ledgers[0]!.inventory.ledger.ciphertextHex='00'+corrupt.ledgers[0]!.inventory.ledger.ciphertextHex.slice(2);
    assert.throws(()=>f.codec.sealMulti(corrupt));const altered=new Uint8Array(archive);altered[altered.length-1]!^=1;assert.throws(()=>f.codec.openMulti(altered));
    return;
  }
  const body=encodeBackupBodyV2(v2),parsed=decodeBackupBodyV2(body);
  assert.throws(()=>decodeBackupBody(body));
  const rows=inspectNativeSettlementBackupBundleV2(parsed,f.lc,f.cc,f.sc);assert.equal(rows.length,2);
  const archive=f.codec.sealMulti(parsed),reopened=f.codec.openMulti(archive);
  assert.equal(f.codec.identifyVersion(archive),2);const altered=new Uint8Array(archive);altered[altered.length-1]!^=1;assert.throws(()=>f.codec.identifyVersion(altered));
  assert.equal(inspectNativeSettlementBackupBundleV2(reopened,f.lc,f.cc,f.sc).length,2);
  assert.throws(()=>f.codec.open(archive));
  const corruptedArchive=new Uint8Array(archive);corruptedArchive[corruptedArchive.length-1]^=1;
  assert.throws(()=>f.codec.openMulti(corruptedArchive));
  assert.deepEqual(new Set(rows.map(v=>v.caseId)),new Set([first.selected.caseId,caseId]));
  const corrupted=structuredClone(v2);
  const value=corrupted.components.settlement.cases[0]!;
  value.ciphertextHex=(value.ciphertextHex[0]==='0'?'1':'0')+value.ciphertextHex.slice(1);
  const structurallyValid=validateNativeSettlementBackupBundleV2(corrupted);
  assert.throws(()=>inspectNativeSettlementBackupBundleV2(structurallyValid,f.lc,f.cc,f.sc));
  // The synthetic child is not native-authenticated; this inspection never admits restore or spending.
  assert.throws(()=>validateNativeSettlementBackupBundle(v2));
 }finally{f.close();}
});
