import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { Transaction, p2wpkh } from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { WalletKeystore } from '../../keystore';
import { generateMnemonicPhrase } from '../../hd';
import { readFile } from 'node:fs/promises';
import { initialize } from '@smirk/wasm';
import { ensureSessionSecrets } from '../../../../extension/src/popup/session-signing';
import { reviveForSessionCache, serializeForSessionCache, restoreUnlockedFromCache } from '../../keystore';
import { ChromeLocalStorage, ChromeSessionStorage, InMemoryStorage, WebLocalStorage, type PlatformStorage } from '../../state/platform';
import { chainProviders } from '../../chain/registry';
import { UtxoAddressBook, snapshotLtcBookForBackup } from '../../utxo-addressbook';
import { LTC_SPEND_LEDGER_INSTALLATION_ENABLED, assertNativeBackupUnsignedOperation, assertLtcBackupInventoryUnfunded, consumeProtocolUnsignedCompletion, createLtcSpendPlan, validateSignedLtcPlan, ltcLedgerLatchKey, ltcLedgerNamespace, assertLtcSpendLease, LtcLedgerRefusal, validateLtcLedgerSnapshot, } from '../utxo-spend-ledger';
const network = { bech32: 'ltc', pubKeyHash: 0x30, scriptHash: 0x32, wif: 0xb0 } as const;
async function fixture(storage: PlatformStorage = new InMemoryStorage()) {
  const owner = new WalletKeystore(storage);
  const wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password: randomBytes(24).toString('hex') });
  return { storage, owner, wallet };
}
test('custody seals bounded ledger data, authenticates headers and survives scoped derivation', async () => {
  const { owner, wallet } = await fixture();
  const codec = await owner.captureLtcLedgerCodec(wallet);
  assert.ok(/^[0-9a-f]{64}$/.test(wallet.fingerprint));
  const state = { schema: 1 as const, namespace: codec.namespace, genesis: '11'.repeat(32), revision: 0, fence: '22'.repeat(32), operations: [] };
  const sealed = codec.seal(state);
  assert.ok(!new TextDecoder().decode(sealed.ciphertext).includes('operations'));
  assert.ok(codec.open(sealed).genesis === state.genesis);
  for (const changed of [{ ...sealed, revision: 1 }, { ...sealed, fence: '33'.repeat(32) }, { ...sealed, namespace: '44'.repeat(32) }])
    assert.throws(() => codec.open(changed));
  const other = await fixture();
  try {
    const otherCodec = await other.owner.captureLtcLedgerCodec(other.wallet);
    assert.throws(() => otherCodec.open(sealed));
  }
  finally {
    await other.owner.lock();
  }
  // Restore the real scoped cache without recovering the phrase or seed.
  await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', import.meta.url)));
  const runtime = globalThis as unknown as {
    chrome?: unknown;
  };
  const previous = runtime.chrome;
  runtime.chrome = { runtime: { getURL: () => 'https://public-fixture.invalid/wallet.wasm' } };
  try {
    await ensureSessionSecrets(wallet);
  }
  finally {
    runtime.chrome = previous;
  }
  const cache = reviveForSessionCache(serializeForSessionCache({ keys: wallet.keys, addresses: wallet.addresses, fingerprint: wallet.fingerprint, sessionSecrets: wallet.sessionSecrets })) as Parameters<typeof restoreUnlockedFromCache>[0];
  await owner.lock();
  const restored = restoreUnlockedFromCache(cache);
  assert.ok(owner.admitRestoredSession(restored, owner.captureSessionGeneration(), restored.fingerprint, true) === restored);
  const scoped = await owner.captureLtcLedgerCodec(restored);
  assert.ok(scoped.open(sealed).genesis === state.genesis);
  await owner.lock();
  assert.throws(() => scoped.open(sealed));
});
test('installation remains closed; genuine never-enrolled lease requires no IDB', async () => {
  const { owner, wallet } = await fixture();
  try {
    assert.ok(LTC_SPEND_LEDGER_INSTALLATION_ENABLED === false);
    await assert.rejects(owner.installLtcSpendLedger(wallet), LtcLedgerRefusal);
    const lease = await owner.beginLtcSpend(wallet);
    assert.ok(lease.mode === 'legacy');
    assert.ok(assertLtcSpendLease(lease, wallet) === lease);
    assert.throws(() => assertLtcSpendLease({ ...lease }, wallet));
    await lease.close();
    assert.throws(() => lease.assertCurrent());
  }
  finally {
    await owner.lock();
  }
});
test('unsupported adapters cannot authorize a negative latch or legacy book mutation', async () => {
  const values = new Map<string, string>();
  const web: Storage = {
    get length() { return values.size; },
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
    key: index => [...values.keys()][index] ?? null,
    clear: () => values.clear(),
  };
  const chromeArea = (memory: InMemoryStorage) => ({
    async get(keys: string | string[]) {
      const pairs: [string, unknown][] = [];
      for (const key of typeof keys === 'string' ? [keys] : keys) {
        const p = await memory.readPresence(key);
        if (p.present) pairs.push([key, p.value]);
      }
      return Object.fromEntries(pairs);
    },
    async set(items: Record<string, unknown>) { for (const [key, value] of Object.entries(items)) await memory.set(key, value); },
    async remove(keys: string | string[]) { for (const key of typeof keys === 'string' ? [keys] : keys) await memory.remove(key); },
  });
  const events = { addListener() {}, removeListener() {} };
  class DerivedChromeLocalStorage extends ChromeLocalStorage {}
  const derived = new DerivedChromeLocalStorage({ storage: { local: chromeArea(new InMemoryStorage()), onChanged: events } });
  const custom = new InMemoryStorage();
  const unknown: PlatformStorage = {
    get: custom.get.bind(custom), set: custom.set.bind(custom), remove: custom.remove.bind(custom),
    readPresence: custom.readPresence.bind(custom), subscribe: custom.subscribe.bind(custom),
  };
  for (const storage of [new WebLocalStorage(web), new ChromeSessionStorage({ storage: { session: chromeArea(new InMemoryStorage()), onChanged: events } }), unknown, derived]) {
    const { owner, wallet } = await fixture(storage);
    let reads = 0;
    const readPresence = storage.readPresence!.bind(storage);
    storage.readPresence = key => { reads++; return readPresence(key); };
    try {
      const refused = (error: unknown) => error instanceof LtcLedgerRefusal && error.cause === 'storage_authority_required';
      await assert.rejects(owner.beginLtcSpend(wallet), refused);
      await assert.rejects(new UtxoAddressBook(storage, wallet.fingerprint, 'ltc').reserveChange(), refused);
      assert.equal(reads, 0);
    } finally { await owner.lock(); }
  }
});
test('unknown, null, undefined, corrupt, Installing and missing enrolled state never become absence', async () => {
  for (const value of [null, undefined, {}, { schema: 1, state: 'Installing' }]) {
    const { owner, wallet, storage } = await fixture();
    try {
      await storage.set(ltcLedgerLatchKey(wallet.fingerprint), value);
      await assert.rejects(owner.beginLtcSpend(wallet));
    }
    finally {
      await owner.lock();
    }
  }
  const { owner, wallet, storage } = await fixture();
  try {
    const key = ltcLedgerLatchKey(wallet.fingerprint);
    await storage.set(key, { schema: 1, fingerprint: wallet.fingerprint, namespace: ltcLedgerNamespace(wallet.fingerprint), genesis: '11'.repeat(32), state: 'Enrolled' });
    await assert.rejects(owner.beginLtcSpend(wallet));
    await storage.remove(key);
    await assert.rejects(owner.beginLtcSpend(wallet));
    await assert.rejects(new UtxoAddressBook(storage, wallet.fingerprint, 'ltc').reserveChange());
  }
  finally {
    await owner.lock();
  }
});
test('original wallet and A-to-B-to-A provider generations cannot revive a lease', async () => {
  const { owner, wallet } = await fixture(), provider = chainProviders.utxo('ltc');
  try {
    const lease = await owner.beginLtcSpend(wallet);
    chainProviders.setUtxo('ltc', Object.create(provider));
    chainProviders.setUtxo('ltc', provider);
    assert.throws(() => lease.assertCurrent());
    await lease.close();
    const next = await owner.beginLtcSpend(wallet);
    await owner.lock();
    assert.throws(() => next.assertCurrent());
    await next.close();
  }
  finally {
    chainProviders.setUtxo('ltc', provider);
    await owner.lock();
  }
});
test('signed structure and local txid match the exact immutable plan before POST', () => {
  const txid = bytesToHex(Uint8Array.from({ length: 32 }, (_, index) => index));
  const key = secp256k1.utils.randomPrivateKey();
  try {
    const payment = p2wpkh(secp256k1.getPublicKey(key, true), network), address = payment.address!;
    const plan = createLtcSpendPlan({ inputs: [{ txid, vout: 300, value: 10000, ownerAddress: address }], destination: address, amount: 8000, fee: 1000, feeRate: 2, change: 1000, changeAddress: address, memo: 'public fixture' });
    assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.inputs[0]));
    const make = (alter = false) => {
      const tx = new Transaction({ version: 2, lockTime: 0, allowUnknownOutputs: true });
      tx.addInput({ txid, index: 300, sequence: 0xfffffffd, witnessUtxo: { script: payment.script, amount: 10000n } });
      for (const output of plan.outputs)
        tx.addOutput({ script: Uint8Array.from(Buffer.from(output.script, 'hex')), amount: BigInt(output.valueAtoms) + (alter ? 1n : 0n) });
      tx.sign(key);
      tx.finalize();
      return { wire: bytesToHex(tx.extract()), id: tx.id };
    };
    const actual = make();
    assert.ok(validateSignedLtcPlan(plan, actual.wire).txid === actual.id);
    assert.throws(() => validateSignedLtcPlan(plan, make(true).wire));
    for (const changed of [{ ...plan, lockTime: 1 }, { ...plan, inputs: [{ ...plan.inputs[0]!, sequence: 0xffffffff }] }, { ...plan, outputs: [...plan.outputs].reverse() }])
      assert.throws(() => validateSignedLtcPlan(changed as typeof plan, actual.wire));
  }
  finally {
    key.fill(0);
  }
});

test('unsupported presence and storage errors refuse; clock rollback is terminal', async context => {
  for (const unsupported of [true, false]) {
    const {owner,wallet,storage}=await fixture();
    Object.defineProperty(storage,'readPresence',{value:unsupported?undefined:async()=>{throw new Error('fixture read refusal');}});
    try { await assert.rejects(owner.beginLtcSpend(wallet)); } finally { await owner.lock(); }
  }
  const {owner,wallet}=await fixture();
  try {
    const lease=await owner.beginLtcSpend(wallet), now=Date.now();
    context.mock.method(Date,'now',()=>now-1);
    assert.throws(()=>lease.assertCurrent()); context.mock.restoreAll();
    assert.throws(()=>lease.assertCurrent()); await lease.close();
  } finally { context.mock.restoreAll(); await owner.lock(); }
});

test('protocol adoption rejects raw reference and Created labels even under actual never-enrolled custody',async()=>{
 const {owner,wallet}=await fixture();const lease=await owner.beginLtcSpend(wallet);
 try{
  assert.throws(()=>lease.reserveProtocolUnsigned({type:'committed-created-leader'}));
  const forged={operationId:'11'.repeat(32),planDigest:'22'.repeat(32)};
  await assert.rejects(lease.adoptProtocolUnsigned(forged));
  const association={ownerScope:'33'.repeat(32),makerApproval:'44'.repeat(32),session:'55'.repeat(32),graph:'66'.repeat(32),template:'77'.repeat(32),namespace:'88'.repeat(32),checkpoint:'99'.repeat(32),checkpointRevision:'1'};
  assert.throws(()=>consumeProtocolUnsignedCompletion(forged,wallet,association));
 }finally{await lease.close();await owner.lock();}
});
test('authenticated unsigned protocol associations preserve original authority and validate bounded monotonic history',()=>{
 const key=secp256k1.getPublicKey(randomBytes(32));const address=p2wpkh(key,network).address!;
 const plan=createLtcSpendPlan({inputs:[{txid:bytesToHex(Uint8Array.from({length:32},(_,i)=>i)),vout:300,value:200000,ownerAddress:address}],destination:address,amount:199000,fee:1000,feeRate:1});
 const authority={session:'11'.repeat(32),generation:1,providerGeneration:1,clientGeneration:1,url:'https://public-fixture.invalid/api/v1',dialect:'namespaced',fence:'22'.repeat(32),reservationRevision:1,validUntil:100};
 const association={ownerScope:'33'.repeat(32),makerApproval:'44'.repeat(32),session:'55'.repeat(32),graph:'66'.repeat(32),template:'77'.repeat(32),namespace:'88'.repeat(32),checkpoint:'99'.repeat(32),checkpointRevision:'1'};
 const snapshot={schema:1,namespace:'aa'.repeat(32),genesis:'bb'.repeat(32),revision:3,fence:'cc'.repeat(32),operations:[{id:'dd'.repeat(32),authority,
  state:'ReservedUnsigned',plan,planDigest:createHash('sha256').update(JSON.stringify(plan)).digest('hex'),attempted:false,wire:null as string|null,txid:null,wireDigest:null,
  protocol:{association,adoptions:[{...authority,session:'ee'.repeat(32),fence:'ff'.repeat(32),reservationRevision:3}]}}]};
 const roundtrip=validateLtcLedgerSnapshot(snapshot,snapshot.namespace);assert.deepEqual(roundtrip.operations[0]!.authority,authority);assert.deepEqual(roundtrip.operations[0]!.protocol?.association,association);
 for(const modify of [
  (s:typeof snapshot)=>{s.operations[0]!.protocol.association.checkpointRevision='18446744073709551616';},
  (s:typeof snapshot)=>{s.operations[0]!.protocol.adoptions[0]!.reservationRevision=1;},
  (s:typeof snapshot)=>{s.operations[0]!.protocol.adoptions[0]!.url='https://other-fixture.invalid/api/v1';},
  (s:typeof snapshot)=>{s.operations[0]!.attempted=true;},
  (s:typeof snapshot)=>{s.operations[0]!.wire='00';},
  ...['ExactBroadcastIntent','Unknown','Submitted','Consumed'].map(state=>(s:typeof snapshot)=>{s.operations[0]!.state=state;}),
 ]){const changed=structuredClone(snapshot);modify(changed);assert.throws(()=>validateLtcLedgerSnapshot(changed,snapshot.namespace));}
});


test('backup inventory cannot upgrade memory storage or a copied wallet into profile ownership', async () => {
  const { owner, wallet } = await fixture();
  try {
    const gate = WalletKeystore.ltcSpendGateFor(wallet);
    await assert.rejects(gate.openBackupSnapshot(wallet), LtcLedgerRefusal);
    await assert.rejects(gate.openBackupSnapshot({ ...wallet }), LtcLedgerRefusal);
  } finally { await owner.lock(); }
});


test('backup address book retains explicit presence and rejects getters rather than healing malformed inventory', async () => {
  const storage = new InMemoryStorage(), fingerprint = 'a'.repeat(64), key = `smirk:utxo-addressbook:v1:${fingerprint}:ltc`;
  await assert.rejects(snapshotLtcBookForBackup(storage, fingerprint), error => error instanceof LtcLedgerRefusal && error.cause === 'backup_book_missing');
  await storage.set(key, undefined);
  await assert.rejects(snapshotLtcBookForBackup(storage, fingerprint), error => error instanceof LtcLedgerRefusal && error.cause === 'backup_book_undefined');
  let touched = false;
  await storage.set(key, { version: 1, usedReceiveHigh: -1, receiveHigh: 0, changeNext: 0,
    get changeUsedHigh() { touched = true; throw new Error('PRIVATE_CANARY'); } });
  await assert.rejects(snapshotLtcBookForBackup(storage, fingerprint), error => error instanceof LtcLedgerRefusal && !error.message.includes('PRIVATE_CANARY'));
  assert.equal(touched, false);
});

test('prefunding backup refuses every retained intent, signed wire and funding attachment', () => {
  const unsigned = { state: 'ReservedUnsigned' as const, attempted: false, wire: null, txid: null, wireDigest: null };
  assert.doesNotThrow(() => assertNativeBackupUnsignedOperation(unsigned));
  for (const state of ['ExactBroadcastIntent', 'Submitted', 'Unknown', 'Consumed', 'ReleasedBeforeIntent'] as const)
    assert.throws(() => assertNativeBackupUnsignedOperation({ ...unsigned, state }));
  for (const changed of [{ ...unsigned, attempted: true }, { ...unsigned, wire: '00' }, { ...unsigned, txid: 'ab'.repeat(32) },
    { ...unsigned, wireDigest: 'cd'.repeat(32) }, { ...unsigned, funding: { capsuleDigest32: 'ab'.repeat(32), authorityHistory32: 'cd'.repeat(32), unsignedLockTxid: 'ef'.repeat(32) } }])
    assert.throws(() => assertNativeBackupUnsignedOperation(changed));
  assert.throws(() => assertLtcBackupInventoryUnfunded({} as never, {} as never));
});

test('restore labels do not bypass the wallet-owned persistent gate',async()=>{
 const {WalletKeystore}=await import('../../keystore');const {InMemoryStorage}=await import('../../state/platform');
 const {generateMnemonic}=await import('@scure/bip39');const {wordlist}=await import('@scure/bip39/wordlists/english.js');
 const owner=new WalletKeystore(new InMemoryStorage()),wallet=await owner.createWallet({mnemonic:generateMnemonic(wordlist),password:crypto.randomUUID(),iterations:1000});
 try{const gate=WalletKeystore.ltcSpendGateFor(wallet);await assert.rejects(gate.restoreNativeBackupRows(wallet,{type:'native-settlement-restore'}));await assert.rejects(gate.verifyNativeBackupRows(wallet,{type:'native-settlement-restore'}));}
 finally{await owner.lock();}
});

test('readonly restart labels cannot enter the ledger verification owner',async()=>{
 const {InMemoryStorage}=await import('../../state/platform');const owner=new WalletKeystore(new InMemoryStorage()),wallet=await owner.createWallet({mnemonic:generateMnemonicPhrase(),password:crypto.randomUUID(),iterations:1000});
 try{await assert.rejects(WalletKeystore.ltcSpendGateFor(wallet).verifyNativeRestartRows(wallet,{type:'native-settlement-restart'}));}
 finally{await owner.lock();}
});
