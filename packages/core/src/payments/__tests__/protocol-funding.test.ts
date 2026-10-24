import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { Transaction, RawTx, p2wpkh, Script } from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { validateLtcSpendPlan, validateSignedProtocolLtcPlan, validateLtcLedgerSnapshot, type WalletLtcLedgerSnapshot } from '../utxo-spend-ledger';
import { consumeNativeFundingBinding, openLeaderSettlement } from '../../swaps/basicswap/protocol-bridge-host';

const network = { bech32: 'ltc', pubKeyHash: 0x30, scriptHash: 0x32, wif: 0xb0 } as const;
const hash = (n: number) => n.toString(16).padStart(64, '0');
function fixture() {
  const key = secp256k1.utils.randomPrivateKey(), second = secp256k1.utils.randomPrivateKey();
  try {
    const pub = secp256k1.getPublicKey(key, true), payment = p2wpkh(pub, network);
    const script = Script.encode([2, pub, secp256k1.getPublicKey(second, true), 2, 'CHECKMULTISIG']);
    const plan = validateLtcSpendPlan({ schema: 1, version: 2, lockTime: 0,
      inputs: [{ txid: hash(1), vout: 300, valueAtoms: '10000', ownerScript: bytesToHex(payment.script), sequence: 0xfffffffd }],
      outputs: [{ script: bytesToHex(concatBytes(new Uint8Array([0, 32]), sha256(script))), valueAtoms: '8000' },
        { script: bytesToHex(payment.script), valueAtoms: '1000' }], amountAtoms: '8000', feeAtoms: '1000', feeRate: 2 });
    const tx = new Transaction({ version: 2, lockTime: 0, allowUnknownOutputs: true });
    tx.addInput({ txid: hash(1), index: 300, sequence: 0xfffffffd, witnessUtxo: { script: payment.script, amount: 10000n } });
    for (const output of plan.outputs) tx.addOutput({ script: hexToBytes(output.script), amount: BigInt(output.valueAtoms) });
    const unsignedId = createHash('sha256').update(createHash('sha256').update(tx.unsignedTx).digest()).digest().reverse().toString('hex');
    tx.sign(key); tx.finalize();
    assert.equal(tx.id, unsignedId);
    return { plan, unsignedId, wire: bytesToHex(tx.extract()) };
  } finally { key.fill(0); second.fill(0); }
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('native funding accepts valid SIGHASH_ALL witnesses while preserving the exact native lock txid', () => {
  const f = fixture(), validated = validateSignedProtocolLtcPlan(f.plan, f.wire, f.unsignedId);
  assert.equal(validated.txid, f.unsignedId);
  assert.equal(validated.wireDigest, bytesToHex(sha256(hexToBytes(f.wire))));
  assert.throws(() => validateSignedProtocolLtcPlan(f.plan, f.wire, hash(99)));
});

test('a witness-only signature alteration cannot satisfy the native funding gate', () => {
  const f = fixture();
  for (const mutate of [
    (w: Uint8Array[][]) => { w[0]![0]![8] = w[0]![0]![8]! ^ 1; },
    (w: Uint8Array[][]) => { w[0]![0]![w[0]![0]!.length - 1] = 0x81; },
    (w: Uint8Array[][]) => { w[0]![0] = new Uint8Array([1]); },
  ]) {
    const decoded = RawTx.decode(hexToBytes(f.wire)); mutate(decoded.witnesses!);
    const wire = bytesToHex(RawTx.encode(decoded));
    assert.equal(Transaction.fromRaw(hexToBytes(wire), { allowUnknownOutputs: true }).id, f.unsignedId);
    assert.throws(() => validateSignedProtocolLtcPlan(f.plan, wire, f.unsignedId));
  }
});

test('funded protocol snapshots retain the exact capsule and canonical original authority history', () => {
  const f = fixture();
  const authority = { session: hash(2), generation: 0, providerGeneration: 1, clientGeneration: 1,
    url: 'https://backend.example.invalid/api/v1', dialect: 'namespaced' as const, fence: hash(3), reservationRevision: 1, validUntil: 2000000000 };
  const association = { ownerScope: hash(4), makerApproval: hash(5), session: hash(6), graph: hash(7), template: hash(8),
    namespace: hash(9), checkpoint: hash(10), checkpointRevision: '1' };
  const before: WalletLtcLedgerSnapshot = { schema: 1, namespace: hash(11), genesis: hash(12), revision: 2, fence: hash(13), operations: [{
    id: hash(14), authority, protocol: { association, adoptions: [] }, state: 'ReservedUnsigned', plan: f.plan,
    planDigest: digest(f.plan), attempted: false, wire: null, txid: null, wireDigest: null }] };
  const normalized = validateLtcLedgerSnapshot(before, before.namespace), op = normalized.operations[0]!;
  const history = digest({ authority: op.authority, protocol: op.protocol });
  Object.assign(op, { state: 'ExactBroadcastIntent', attempted: true, wire: f.wire, txid: f.unsignedId,
    wireDigest: bytesToHex(sha256(hexToBytes(f.wire))),
    funding: { capsuleDigest32: hash(15), authorityHistory32: history, unsignedLockTxid: f.unsignedId } });
  const reopened = validateLtcLedgerSnapshot(normalized, normalized.namespace);
  assert.equal(reopened.operations[0]!.wire, f.wire);
  assert.equal(reopened.operations[0]!.funding!.authorityHistory32, history);
  for (const change of [
    (s: WalletLtcLedgerSnapshot) => { delete s.operations[0]!.funding; },
    (s: WalletLtcLedgerSnapshot) => { s.operations[0]!.funding = { ...s.operations[0]!.funding!, authorityHistory32: hash(99) }; },
    (s: WalletLtcLedgerSnapshot) => { s.operations[0]!.funding = { ...s.operations[0]!.funding!, unsignedLockTxid: hash(99) }; },
    (s: WalletLtcLedgerSnapshot) => { delete s.operations[0]!.protocol; },
  ]) {
    const altered = structuredClone(reopened); change(altered);
    assert.throws(() => validateLtcLedgerSnapshot(altered, altered.namespace));
  }
});

test('copied funding labels cannot mint a native binding or open a settlement host', async () => {
  assert.throws(() => consumeNativeFundingBinding({ type: 'native-prepared-funding' }, {} as never));
  await assert.rejects(openLeaderSettlement({ type: 'protocol-bridge-host' }, JSON.stringify({ approved: true })));
});

test('funded snapshots authenticate the unchanged original history through same-route unsigned adoption',()=>{
  const f=fixture(),authority={session:hash(21),generation:0,providerGeneration:1,clientGeneration:1,
    url:'https://backend.example.invalid/api/v1',dialect:'namespaced' as const,fence:hash(22),reservationRevision:1,validUntil:2000000000};
  const association={ownerScope:hash(23),makerApproval:hash(24),session:hash(25),graph:hash(26),template:hash(27),namespace:hash(28),checkpoint:hash(29),checkpointRevision:'1'};
  const state:WalletLtcLedgerSnapshot={schema:1,namespace:hash(30),genesis:hash(31),revision:5,fence:hash(32),operations:[{
    id:hash(33),authority,protocol:{association,adoptions:[]},state:'ReservedUnsigned',plan:f.plan,planDigest:digest(f.plan),attempted:false,wire:null,txid:null,wireDigest:null}]};
  const canonical=validateLtcLedgerSnapshot(state,state.namespace),operation=canonical.operations[0]!;
  const originalHistory=digest({authority:operation.authority,protocol:operation.protocol});
  operation.protocol!.adoptions.push({...operation.authority,session:hash(34),fence:hash(35),reservationRevision:3},
    {...operation.authority,session:hash(36),fence:hash(37),reservationRevision:4});
  const retained=structuredClone(operation.protocol!.adoptions);
  Object.assign(operation,{state:'ExactBroadcastIntent',attempted:true,wire:f.wire,txid:f.unsignedId,wireDigest:bytesToHex(sha256(hexToBytes(f.wire))),
    funding:{capsuleDigest32:hash(38),authorityHistory32:originalHistory,unsignedLockTxid:f.unsignedId}});
  const reopened=validateLtcLedgerSnapshot(canonical,canonical.namespace);
  assert.deepEqual(reopened.operations[0]!.protocol!.adoptions,retained);
  assert.equal(reopened.operations[0]!.funding!.authorityHistory32,originalHistory);
  for(const mutate of[
    (s:WalletLtcLedgerSnapshot)=>{s.operations[0]!.authority.session=hash(99);},
    (s:WalletLtcLedgerSnapshot)=>{s.operations[0]!.protocol!.adoptions[0]!.url='https://other.example.invalid/api/v1';},
    (s:WalletLtcLedgerSnapshot)=>{s.operations[0]!.protocol!.adoptions[1]!.reservationRevision=2;},
    (s:WalletLtcLedgerSnapshot)=>{s.operations[0]!.funding={...s.operations[0]!.funding!,authorityHistory32:hash(99)};},
  ]){const changed=structuredClone(reopened);mutate(changed);assert.throws(()=>validateLtcLedgerSnapshot(changed,changed.namespace));}
});
