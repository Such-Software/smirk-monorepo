import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {inspectPrivacyCreditBlock,verifyHistoricalNativePrivacyCredit,verifyHistoricalNativeWowCredit} from '../../swaps/basicswap/native-wow-recipient-credit';
import {firstNativeCreditFixture} from '../../../../e2e/fixtures/native-first-leader-credit-fixture';
import {inspectPrivacyOrdinaryConflictWire,verifyPrivacyOrdinaryConflict} from '../wow-ordinary-conflict';
import {verifyPrivacyOrdinaryInclusion} from '../wow-ordinary-inclusion';
import {wowLedgerDigest} from '../wow-spend-ledger-record';

test('tracked Monero CLSAG wire and synthetic selected-source block bind XMR only',()=>{
 const vector=JSON.parse(readFileSync(new URL('../../../../../crates/monero-oxide/monero-oxide/src/tests/vectors/clsag_tx.json',import.meta.url),'utf8')) as {hex:string};
 const wire=vector.hex;
 const parsed=inspectPrivacyOrdinaryConflictWire('xmr',wire);
 assert(parsed.keyImages32.length>0);assert.equal(parsed.signatureVerified,false);
 assert.throws(()=>inspectPrivacyOrdinaryConflictWire('wow',wire));
 // Minimal canonical HF16 block with a synthetic coinbase and the tracked txid.
 const block=(height:number)=>Buffer.concat([Buffer.from([16,16,0]),Buffer.alloc(32),Buffer.alloc(4),
   Buffer.from([1,0,1,255,height,1,0,2]),Buffer.alloc(32,1),Buffer.from([0,1]),Buffer.from(parsed.transaction32,'hex')]).toString('hex');
 const first=block(1),tip=block(10),firstInfo=inspectPrivacyCreditBlock('xmr',first),tipInfo=inspectPrivacyCreditBlock('xmr',tip);
 assert.equal(firstInfo.height,1);assert.equal(tipInfo.height,10);assert.deepEqual(firstInfo.transactions,[parsed.transaction32]);
 assert.throws(()=>inspectPrivacyCreditBlock('wow',first));
 const evidence={asset:'xmr' as const,schema_version:1 as const,transaction:parsed.transaction32,transaction_blob:wire,inclusion_height:1,output_indices:[],tip_height:10,tip_hash:tipInfo.hash,
   blocks:[{height:1,hash:firstInfo.hash,blob:first},{height:10,hash:tipInfo.hash,blob:tip}],outputs:[],ring:[]};
 const saved={transaction32:parsed.transaction32,wireDigest32:wowLedgerDigest(Buffer.from(wire,'hex')),wireHex:wire};
 assert.equal(verifyPrivacyOrdinaryInclusion('xmr',saved,evidence).confirmations,10);
 // A pruned node no longer serves the bytes: an empty blob proves inclusion by id alone,
 // while wrong bytes, a missing blob or a block without this id still refuse.
 assert.equal(verifyPrivacyOrdinaryInclusion('xmr',saved,{...evidence,transaction_blob:''}).confirmations,10);
 assert.throws(()=>verifyPrivacyOrdinaryInclusion('xmr',saved,{...evidence,transaction_blob:wire.slice(0,-2)+'00'}));
 assert.throws(()=>verifyPrivacyOrdinaryInclusion('xmr',saved,{...evidence,transaction_blob:undefined as unknown as string}));
 assert.throws(()=>verifyPrivacyOrdinaryInclusion('xmr',{...saved,transaction32:'ab'.repeat(32)},{...evidence,transaction_blob:'',transaction:'ab'.repeat(32)}));
 assert.equal(verifyPrivacyOrdinaryConflict('xmr',parsed.keyImages32,evidence).chainworkVerified,false);
 assert.throws(()=>verifyPrivacyOrdinaryInclusion('wow',saved,evidence));
 assert.throws(()=>verifyPrivacyOrdinaryInclusion('xmr',saved,{...evidence,asset:undefined}));
 assert.throws(()=>verifyPrivacyOrdinaryConflict('xmr',['00'.repeat(32)],evidence));
 assert.throws(()=>verifyPrivacyOrdinaryInclusion('xmr',{...saved,wireDigest32:'00'.repeat(32)},evidence));
});

test('XMR recipient credit verifies owned type-6 commitments and rejects cross-asset evidence',()=>{
 const f=firstNativeCreditFixture({asset:'xmr'}),hex='a'.repeat(64);
 const identity={...f.identity,asset:'xmr' as const,kind:'historical-native-wow-sweep' as const,canFund:false as const,financialAuthority:false as const,
  settlementCaseId32:hex,descriptorDigest32:hex,openedCheckpointDigest32:hex,checkpointDigest32:hex,graphDigest32:hex,sourceV5Digest32:hex,backendIdentity32:hex,
  operation32:hex,planDigest32:hex,authorityHistory32:hex,fundingTxid32:hex,fundingWireDigest32:hex,capsuleDigest32:hex};
 const verified=verifyHistoricalNativePrivacyCredit(identity,f.evidence,f.keys);
 assert.equal(verified.asset,'xmr');assert.equal(verified.amountCommitmentsVerified,true);assert.equal(verified.chainworkVerified,false);
 assert.throws(()=>verifyHistoricalNativeWowCredit(identity,f.evidence,f.keys));
 assert.throws(()=>verifyHistoricalNativePrivacyCredit(identity,{...f.evidence,asset:undefined},f.keys));
 const wrong=firstNativeCreditFixture({asset:'xmr',rctType:8});
 assert.throws(()=>verifyHistoricalNativePrivacyCredit({...identity,...wrong.identity},wrong.evidence,wrong.keys));
 const divided=firstNativeCreditFixture({asset:'xmr',dividedCommitment:true});
 assert.throws(()=>verifyHistoricalNativePrivacyCredit({...identity,...divided.identity},divided.evidence,divided.keys));
 const changed=firstNativeCreditFixture({asset:'xmr'});changed.evidence.transaction_blob+='00';
 assert.throws(()=>verifyHistoricalNativePrivacyCredit({...identity,...changed.identity},changed.evidence,changed.keys));
});
