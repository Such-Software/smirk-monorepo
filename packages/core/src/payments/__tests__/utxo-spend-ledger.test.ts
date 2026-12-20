import {nativePairFromDirection} from '../../swaps/basicswap/chain-pair';
import {closedLedgerInstall} from '../../__tests__/ordinary-source-fixture';
import { test } from 'node:test';
import type {Block,Node} from 'typescript';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { Transaction, p2wpkh } from '@scure/btc-signer';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex,hexToBytes } from '@noble/hashes/utils';
import {sha256} from '@noble/hashes/sha256';
import {validateRecoveryDescriptor} from '../../swaps/basicswap/protocol-recovery';
import { WalletKeystore } from '../../keystore';
import { generateMnemonicPhrase } from '../../hd';
import { readFile } from 'node:fs/promises';
import { initialize } from '@smirk/wasm';
import { ensureSessionSecrets } from '../../../../extension/src/popup/session-signing';
import { reviveForSessionCache, serializeForSessionCache, restoreUnlockedFromCache } from '../../keystore';
import { ChromeLocalStorage, ChromeSessionStorage, InMemoryStorage, WebLocalStorage, type PlatformStorage } from '../../state/platform';
import { chainProviders } from '../../chain/registry';
import { UtxoAddressBook, snapshotLtcBookForBackup } from '../../utxo-addressbook';
import { assertNativeBackupUnsignedOperation, assertLtcBackupInventoryUnfunded, consumeProtocolUnsignedCompletion, createLtcSpendPlan, validateSignedLtcPlan, ltcLedgerLatchKey, ltcLedgerNamespace, assertLtcSpendLease, LtcLedgerRefusal, validateLtcLedgerSnapshot, excludedUtxoInputs, } from '../utxo-spend-ledger';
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
    const install=await closedLedgerInstall('ltc',{WalletKeystore,fail:(cause:string)=>{throw new LtcLedgerRefusal(cause as never);}});
    let downstream=false;
    await assert.rejects(install.call({owner,storage:{},installOwned(){downstream=true;throw Error('Unexpected installation');}},wallet),error=>error instanceof LtcLedgerRefusal&&error.cause==='installation_closed');
    assert.equal(downstream,false);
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
    const now=Date.now(); let clock=now;
    context.mock.method(Date,'now',()=>clock);
    const lease=await owner.beginLtcSpend(wallet); clock=now-1;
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
test('a released protocol reservation no longer holds its inputs (U20)',()=>{
 const key=secp256k1.getPublicKey(randomBytes(32));const address=p2wpkh(key,network).address!;
 const plan=createLtcSpendPlan({inputs:[{txid:bytesToHex(Uint8Array.from({length:32},(_,i)=>i)),vout:300,value:200000,ownerAddress:address}],destination:address,amount:199000,fee:1000,feeRate:1});
 const authority={session:'11'.repeat(32),generation:1,providerGeneration:1,clientGeneration:1,url:'https://public-fixture.invalid/api/v1',dialect:'namespaced',fence:'22'.repeat(32),reservationRevision:1,validUntil:100};
 const association={ownerScope:'33'.repeat(32),makerApproval:'44'.repeat(32),session:'55'.repeat(32),graph:'66'.repeat(32),template:'77'.repeat(32),namespace:'88'.repeat(32),checkpoint:'99'.repeat(32),checkpointRevision:'1'};
 const snapshot={schema:1,namespace:'aa'.repeat(32),genesis:'bb'.repeat(32),revision:3,fence:'cc'.repeat(32),operations:[{id:'dd'.repeat(32),authority,
  state:'ReservedUnsigned',plan,planDigest:createHash('sha256').update(JSON.stringify(plan)).digest('hex'),attempted:false,wire:null as string|null,txid:null,wireDigest:null,
  protocol:{association,adoptions:[{...authority,session:'ee'.repeat(32),fence:'ff'.repeat(32),reservationRevision:3}]}}]};
   const held=excludedUtxoInputs(validateLtcLedgerSnapshot(snapshot,snapshot.namespace));
  assert.equal(held.size,1);
  const released=structuredClone(snapshot) as unknown as typeof snapshot;released.operations[0]!.state='ReleasedBeforeIntent' as never;
  const after=validateLtcLedgerSnapshot(released,snapshot.namespace);
  assert.equal(after.operations[0]!.state,'ReleasedBeforeIntent');
  assert.equal(excludedUtxoInputs(after).size,0);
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

/** Actual Session class, authenticated wallet codec, inert database and route. No genuine lease/host admission. */
async function fundingSessionModel(multiGuard?:(_state:unknown,_descriptor:unknown,_wallet:unknown,_proofs:readonly unknown[])=>void) {
  const ts=(await import('typescript')).default;const {transform}=await import('esbuild');const source=await readFile(new URL('../utxo-spend-ledger.ts',import.meta.url),'utf8');const ast=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const session=ast.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='Session');assert(session);
  const helperNames=['copyLedgerState','ledgerStateIdentity','randomID','MAX_OPS','MAX_BYTES'];const helpers=ast.statements.filter(node=>ts.isVariableStatement(node)&&node.declarationList.declarations.some(item=>ts.isIdentifier(item.name)&&helperNames.includes(item.name.text))).map(node=>node.getText(ast));
  const authorityHelper=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text==='protocolAuthorityIncludes');assert(authorityHelper);
  const readHelpers=['readOwnedLtcBackupInventory','presence','latch','plain'].map(name=>{const node=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(node);return node.getText(ast);});
  const compiled=await transform([...helpers,...readHelpers,authorityHelper.getText(ast),session.getText(ast)].join('\n'),{loader:'ts',format:'esm',target:'node22'});
  let acquisition:Block|undefined;
  const findAcquisition=(node:Node)=>{if(ts.isBlock(node)&&node.statements.some(statement=>ts.isVariableStatement(statement)&&statement.declarationList.declarations.some(item=>ts.isIdentifier(item.name)&&item.name.text==='predecessor')))acquisition=node;ts.forEachChild(node,findAcquisition);};findAcquisition(ast);assert(acquisition);
  const first=acquisition.statements.findIndex(statement=>ts.isVariableStatement(statement)&&statement.declarationList.declarations.some(item=>ts.isIdentifier(item.name)&&item.name.text==='predecessor'));
  const acquisitionCode=(await transform('async function acquireActual(){let session;'+acquisition.statements.slice(first).map(node=>node.getText(ast)).join('\n')+';return session;}',{loader:'ts',format:'esm',target:'node22'})).code;

  const actual=await import('../utxo-spend-ledger');const h=(n:number)=>n.toString(16).padStart(64,'0'),hash=(value:Uint8Array)=>createHash('sha256').update(value).digest('hex'),encode=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value));
  const retryBindings=new WeakMap<object,unknown>(),proofRegistry=new WeakMap<object,{wallet:unknown}>(),observed:string[]=[];
  const constructor=new Function('validateLtcLedgerSnapshot','assertNativeBackupReservation','assertLtcMultiSnapshotUnfunded','assertNativeBackupUnsignedOperation','validateLtcSpendPlan','validateSignedProtocolLtcPlan','validateSignedLtcPlan','envelopeDigest','digest','encode','fail','consumeNativeFundingBinding','consumeExactFundingRetry','bounded','HEX32','bytesToHex','ltcLedgerLatchKey','snapshotLtcBookForBackup','backupInventories','fundingLeaseProofs','WalletKeystore','allLtcLedgerRows','excludedUtxoInputs','archiveLtcLedgerRows','assertOrdinaryLedgerBudget','utxoRecordAsset','utxoLedgerLatchKey',compiled.code+';return Session;')(
    actual.validateLtcLedgerSnapshot,actual.assertNativeBackupReservation,multiGuard??(()=>{throw Error('unexpected multicase');}),actual.assertNativeBackupUnsignedOperation,actual.validateLtcSpendPlan,actual.validateSignedProtocolLtcPlan,actual.validateSignedLtcPlan,
    (value:Parameters<typeof actual.ltcLedgerAad>[0]&{ciphertext:Uint8Array})=>hash(new Uint8Array([...actual.ltcLedgerAad(value),...value.ciphertext])),hash,encode,(cause:string)=>{throw new actual.LtcLedgerRefusal(cause);},()=>{throw Error('No model Core admission');},(binding:object)=>{const value=retryBindings.get(binding);if(!value)throw new actual.LtcLedgerRefusal('exact_intent_required');retryBindings.delete(binding);return value;},(work:Promise<unknown>)=>work,
    /^[0-9a-f]{64}$/,bytesToHex,actual.ltcLedgerLatchKey,snapshotLtcBookForBackup,new WeakMap(),proofRegistry,{observeSyntheticLeaderFunding(_wallet:unknown,label:string){observed.push(label);}},actual.allLtcLedgerRows,actual.excludedUtxoInputs,actual.archiveLtcLedgerRows,(await import('../spend-ledger-backup')).assertOrdinaryLedgerBudget,actual.utxoRecordAsset,actual.utxoLedgerLatchKey);
  const f=await fixture(),codec=await f.owner.captureLtcLedgerCodec(f.wallet);const key=secp256k1.utils.randomPrivateKey();
  const payment=p2wpkh(secp256k1.getPublicKey(key,true),network),ownerScript=bytesToHex(payment.script),plan=actual.validateLtcSpendPlan({schema:1,version:2,lockTime:0,
    inputs:[{txid:h(17),vout:0,valueAtoms:'11000',ownerScript,sequence:0xfffffffd}],outputs:[{script:'0020'+h(19),valueAtoms:'10000'}],amountAtoms:'10000',feeAtoms:'1000',feeRate:2});
  const tx=new Transaction({version:2,lockTime:0,allowUnknownOutputs:true});for(const row of plan.inputs)tx.addInput({txid:row.txid,index:row.vout,sequence:row.sequence,witnessUtxo:{script:payment.script,amount:BigInt(row.valueAtoms)}});for(const row of plan.outputs)tx.addOutput({script:Uint8Array.from(Buffer.from(row.script,'hex')),amount:BigInt(row.valueAtoms)});
  const unsignedLockTxid=createHash('sha256').update(createHash('sha256').update(tx.unsignedTx).digest()).digest().reverse().toString('hex');const scope=h(10),session32=h(11),graph=h(12),namespace=hash(new Uint8Array([...new TextEncoder().encode('Smirk/protocol-vault/async-namespace/v3\0'),...Buffer.from(session32,'hex')]));
  const authority={session:h(20),generation:0,providerGeneration:0,clientGeneration:0,url:'http://127.0.0.1:12345',dialect:'namespaced' as const,fence:h(21),reservationRevision:1,validUntil:2000000000000};
  const association={ownerScope:h(13),makerApproval:h(14),session:session32,graph,template:h(16),namespace,checkpoint:h(22),checkpointRevision:'1'},protocol={association,adoptions:[]},id=h(23),planDigest=hash(encode(plan)),history=hash(encode({authority,protocol}));
  const ownerDescriptorJson=JSON.stringify({schema:1,kdfVersion:1,codec:'owned-offer-v2',network:'mainnet',role:'leader',direction:'ltc-for-wow',walletScope32:scope,approvalID32:h(24),approvalCommitment32:h(14),backendIdentity32:h(15),storeNamespace32:h(13)});
  const recoveryDescriptorJson=JSON.stringify({schema:1,ownerDescriptorJson,session:{walletScope32:scope,scope32:h(25),offerId28:'01'.repeat(28),leaderMessaging33:'02'+h(26),followerMessaging33:'03'+h(27),leaderRoute32:h(28),followerRoute32:h(29),deadline:'2000000000'},publicContextJson:'{}',session32,protocolNamespace32:namespace,graphDigest32:graph,templateCommitment32:h(16),peerViewCommitment32:h(30),createdCheckpointDigest32:h(22),createdCheckpointRevision:'1',sourceV3Digest32:h(31),sourceV3Revision:'1',msg3Digest32:h(32),reservation:{operationId:id,planDigest,authorityHistory:history}});
  const descriptor={recoveryDescriptorJson,reservationOperation32:id,planDigest32:planDigest,authorityHistory32:history,unsignedLockTxid};
  const otherPlan=actual.validateLtcSpendPlan({...plan,inputs:plan.inputs.map(input=>({...input,txid:h(88)}))});
  const predecessor=actual.validateLtcLedgerSnapshot({schema:1,namespace:codec.namespace,genesis:h(40),revision:1,fence:h(41),operations:[{authority,protocol,id,state:'ReservedUnsigned',plan,planDigest,attempted:false,wire:null,txid:null,wireDigest:null},{authority:{...authority,session:h(87)},id:h(86),state:'ReservedUnsigned',plan:otherPlan,planDigest:hash(encode(otherPlan)),attempted:false,wire:null,txid:null,wireDigest:null}]},codec.namespace);
  const before=codec.seal(predecessor);let stored=before,live=true,signs=0,posts=0,readbackMismatch=false,readThrown=false,readFailure:unknown,broadcastUnknown=false,nativeEpoch=true,nativeChecks=0,revokeNativeAt=0;
  const envelopeIdentity=(value:typeof before)=>hash(new Uint8Array([...actual.ltcLedgerAad(value),...value.ciphertext]));
  const database={async write(_namespace:string,expected:typeof before,next:typeof before){assert.equal(envelopeIdentity(expected),envelopeIdentity(stored));stored=next;},async readBackup(){return stored;},async read(){if(readThrown)throw readFailure;return readbackMismatch?{...stored,ciphertext:new Uint8Array(stored.ciphertext).fill(0)}:stored;},async close(){}};
  const route={url:authority.url,dialect:authority.dialect,signal:new AbortController().signal,async broadcast(wire:string){posts++;const saved=codec.open(stored).operations[0]!;assert.ok(['ExactBroadcastIntent','Submitted','Unknown'].includes(saved.state));assert.equal(saved.wire,wire);if(broadcastUnknown)throw undefined;return{data:{txid:unsignedLockTxid}};}};
  const clone=(value:Parameters<typeof actual.validateLtcLedgerSnapshot>[0])=>actual.validateLtcLedgerSnapshot(JSON.parse(JSON.stringify(value)),codec.namespace);
  const stateIdentity=(value:Parameters<typeof clone>[0])=>hash(encode(clone(value)));
  const acquire=new Function('codec','stored','database','current','Session','url','dialect','signal','fundingMethod','client','copyLedgerState','randomID','ledgerStateIdentity','envelopeDigest','fail','const observeOrdinary=undefined,forSend=false;'+acquisitionCode+';return acquireActual;');
  const instance=await acquire(codec,before,database,()=>{if(!live)throw new LtcLedgerRefusal('lease_closed');},constructor,route.url,route.dialect,route.signal,(_asset:string,wire:string)=>route.broadcast(wire),{},clone,()=>bytesToHex(crypto.getRandomValues(new Uint8Array(32))),stateIdentity,envelopeIdentity,(cause:string)=>{throw new LtcLedgerRefusal(cause);})();
  let instanceClosed=false;const closeInstance=async()=>{if(instanceClosed)return;instanceClosed=true;await instance.close();};
  const proof={type:'ltc-funding-lease-continuity'};proofRegistry.set(proof,{wallet:f.wallet});const claim=()=>instance.claimFundingContinuity(proof,envelopeIdentity(before),descriptor);
  const native={operationId:id,planDigest,authorityHistory:history,association,plan,unsignedLockTxid,capsuleDigest32:h(55),continuity:proof,assertCurrent(){instance.assertFundingContinuity(instance.fundingCursor);},async refreshNative(){nativeChecks++;if(revokeNativeAt===nativeChecks)nativeEpoch=false;if(!nativeEpoch)throw new LtcLedgerRefusal('native_epoch_revoked');}};
  const sign=()=>{signs++;tx.sign(key);tx.finalize();return bytesToHex(tx.extract());};
  return{instance,claim,async acquireForSend(){
    const open=new Function('codec','stored','database','current','Session','url','dialect','signal','fundingMethod','client','copyLedgerState','randomID','ledgerStateIdentity','envelopeDigest','fail','const observeOrdinary=undefined,forSend=true;'+acquisitionCode+';return acquireActual;');
    return open(codec,stored,database,()=>{},constructor,route.url,route.dialect,route.signal,()=>{}, {},clone,()=>bytesToHex(crypto.getRandomValues(new Uint8Array(32))),stateIdentity,envelopeIdentity,(cause:string)=>{throw new LtcLedgerRefusal(cause);})();
  },claimMulti:(proofs:readonly unknown[])=>instance.claimFundingContinuity(proof,envelopeIdentity(before),descriptor,{wallet:f.wallet,proofs}),native,sign,plan,descriptor,predecessor,proof,observed,
    codec, route, ordinary(state:Parameters<typeof codec.seal>[0], observer?:unknown){stored=codec.seal(state);return new constructor(codec,database,stored,codec.open(stored),()=>{if(!live)throw new LtcLedgerRefusal('lease_closed');},route,undefined,observer);},
    get envelope(){return stored;}, storage:f.storage,wallet:f.wallet,codec,revokeNativeBefore(check:number){revokeNativeAt=check;},get nativeChecks(){return nativeChecks;},get signs(){return signs;},get posts(){return posts;},get stored(){return codec.open(stored);},mismatch(){readbackMismatch=true;},readThrow(value:unknown){readThrown=true;readFailure=value;},uncertain(){broadcastUnknown=true;},revoke(){live=false;},async retry(){await closeInstance();const next=new constructor(codec,database,stored,codec.open(stored),()=>{if(!live)throw new LtcLedgerRefusal('lease_closed');},route);const binding={};retryBindings.set(binding,{...native,continuity:undefined,assertCurrent(){codec.assertCurrent();if(!live)throw new LtcLedgerRefusal('lease_closed');}});try{const operation=next.reserveProtocolFundingRetry(binding,{});assert.equal('signAndSubmit'in operation,false);return await operation.submitExact();}finally{await next.close();}},async close(){key.fill(0);await closeInstance();await f.owner.lock();}};
}
test('funding continuity real Session accepts only its fence-only acquisition and a one-use cursor',async()=>{
  const f=await fundingSessionModel();try{const cursor=f.claim();assert.equal(cursor.phase,'acquired');assert.throws(()=>f.claim());f.instance.consumeFundingContinuity(cursor);assert.throws(()=>f.instance.consumeFundingContinuity(cursor));f.revoke();assert.throws(()=>f.instance.assertFundingContinuity(cursor));}finally{await f.close();}
});
test('multicase funding rechecks live prior proof before any signing or post',async()=>{
 let live=true,checks=0;const priorProof={};
 const f=await fundingSessionModel((_state,_descriptor,_wallet,proofs)=>{checks++;if(!live||proofs.length!==1||proofs[0]!==priorProof)throw new LtcLedgerRefusal('stale');});
 try{const cursor=f.claimMulti([priorProof]);f.instance.consumeFundingContinuity(cursor);const operation=f.instance.protocolFunding(f.native,true);
  live=false;await assert.rejects(operation.signAndSubmit(f.sign));assert.equal(f.signs,0);assert.equal(f.posts,0);assert.equal(cursor.dead,true);
  live=true;await assert.rejects(operation.signAndSubmit(f.sign));assert.equal(f.signs,0);assert(checks>=3);
 }finally{await f.close();}
});
test('funding continuity real Session follows only its exact durable intent and outcome before a second sign is refused',async()=>{
  const f=await fundingSessionModel();try{const cursor=f.claim();f.instance.consumeFundingContinuity(cursor);const operation=f.instance.protocolFunding(f.native,true);const result=await operation.signAndSubmit(f.sign);assert.equal(result.ok,true);assert.equal(f.signs,1);assert.equal(f.posts,1);assert.equal(f.stored.operations[0]!.state,'Submitted');assert.deepEqual(f.stored.operations[1],f.predecessor.operations[1]);assert.equal(cursor.phase,'outcome');assert.equal(f.stored.fence,f.instance.acquisition.successor.fence);assert.notEqual(f.stored.fence,f.predecessor.fence);await assert.rejects(operation.signAndSubmit(f.sign));assert.equal(f.signs,1);}finally{await f.close();}
});
test('funding continuity unrelated mutation and uncertain readback never rearm a signer',async()=>{
  for(const mode of ['mutation','readback']as const){const f=await fundingSessionModel();try{const cursor=f.claim();f.instance.consumeFundingContinuity(cursor);const operation=f.instance.protocolFunding(f.native,true);
    if(mode==='mutation')await assert.rejects(f.instance.reserve(f.plan,async()=>({}),{}),(error:unknown)=>error instanceof LtcLedgerRefusal&&error.cause==='funding_continuity_changed');else f.mismatch();
    await assert.rejects(operation.signAndSubmit(f.sign));await assert.rejects(operation.signAndSubmit(f.sign));assert.equal(f.posts,0);assert.equal(f.signs,mode==='readback'?1:0);assert.equal(cursor.dead,true);
  }finally{await f.close();}}
});
test('funding continuity foreign lease proofs refuse before accessing caller identity fields',async()=>{
  const actual=await import('../utxo-spend-ledger');let invoked=false;const fake=Object.defineProperty({},'assertCurrent',{get(){invoked=true;throw Error('PRIVATE_CANARY');}});
  assert.throws(()=>actual.readLtcFundingLeaseInventory(fake as never));assert.throws(()=>actual.consumeLtcFundingLeaseContinuity(fake as never,fake as never));assert.throws(()=>actual.assertLtcFundingLeaseContinuity(fake as never,fake as never));assert.equal(invoked,false);
});

test('funding continuity acquisition proof rejects changed predecessor history and any later ledger cursor change',async()=>{
 for(const fault of ['predecessor-history','revision','fence','reservation','adoption']as const){const f=await fundingSessionModel();try{
  if(fault==='predecessor-history'){f.instance.acquisition.predecessor.operations[0].authority.session='9'.repeat(64);assert.throws(()=>f.claim());continue;}
  const cursor=f.claim();if(fault==='revision')f.instance.state.revision++;else if(fault==='fence')f.instance.state.fence='9'.repeat(64);else if(fault==='reservation')f.instance.state.operations[0].authority.session='9'.repeat(64);else f.instance.state.operations[0].protocol.adoptions.push({...f.instance.state.operations[0].authority,reservationRevision:2});
  assert.throws(()=>f.instance.assertFundingContinuity(cursor));
 }finally{await f.close();}}
});

test('funding continuity held-session inventory uses fixed authenticated readers without requesting profile locks',async()=>{
 const f=await fundingSessionModel(),original=Object.getOwnPropertyDescriptor(globalThis,'navigator');let locks=0;
 try{const cursor=f.claim();await f.storage.set(ltcLedgerLatchKey(f.wallet.fingerprint),{schema:1,fingerprint:f.wallet.fingerprint,namespace:f.codec.namespace,genesis:f.predecessor.genesis,state:'Enrolled'});
  await f.storage.set(`smirk:utxo-addressbook:v1:${f.wallet.fingerprint}:ltc`,{version:1,usedReceiveHigh:-1,receiveHigh:0,changeNext:0,changeUsedHigh:-1});
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request(){locks++;throw Error('Unexpected nested profile lock');}}}});
  const inventory=await f.instance.readFundingInventory(f.storage,f.wallet.fingerprint,cursor);assert.equal(locks,0);assert.equal(inventory.ledger.fence,f.instance.acquisition.successor.fence);assert.equal(inventory.latch.value.genesis,f.predecessor.genesis);
  // Local extraction registry is not the product's genuine inventory registry.
  assert.throws(()=>assertLtcBackupInventoryUnfunded(inventory,f.descriptor as never));
 }finally{if(original)Object.defineProperty(globalThis,'navigator',original);else Reflect.deleteProperty(globalThis,'navigator');await f.close();}
});

test('funding continuity nonfunding mutation while readiness is still acquired permanently spends it',async()=>{
 const f=await fundingSessionModel();try{const cursor=f.claim(),other={...f.plan,inputs:f.plan.inputs.map(input=>({...input,txid:'9'.repeat(64)}))};
  await assert.rejects(f.instance.reserve(other,async()=>({}),f.predecessor.operations[0]!.authority),(error:unknown)=>error instanceof LtcLedgerRefusal&&error.cause==='funding_continuity_changed');
  assert.equal(cursor.dead,true);assert.throws(()=>f.instance.consumeFundingContinuity(cursor));assert.throws(()=>f.claim());assert.equal(f.signs,0);assert.equal(f.posts,0);
 }finally{await f.close();}
});
test('funding continuity falsy readback failures preserve the exact unsubmitted intent and cannot sign again',async()=>{
 for(const value of [undefined,false]){const f=await fundingSessionModel();try{const cursor=f.claim();f.instance.consumeFundingContinuity(cursor);const operation=f.instance.protocolFunding(f.native,true);f.readThrow(value);
  await assert.rejects(operation.signAndSubmit(f.sign),(error:unknown)=>error===value);assert.equal(cursor.dead,true);assert.equal(f.posts,0);assert.equal(f.signs,1);assert.equal(f.stored.operations[0]!.state,'ExactBroadcastIntent');await assert.rejects(operation.signAndSubmit(f.sign));assert.equal(f.signs,1);
 }finally{await f.close();}}
});
test('funding continuity uncertain submission retains only the same exact signed intent and never rearms',async()=>{
 const f=await fundingSessionModel();try{const cursor=f.claim();f.instance.consumeFundingContinuity(cursor);const operation=f.instance.protocolFunding(f.native,true);f.uncertain();const result=await operation.signAndSubmit(f.sign);
  assert.equal(result.ok,false);assert.equal(f.posts,1);assert.equal(f.signs,1);assert.equal(f.stored.operations[0]!.state,'Unknown');assert.equal(f.stored.operations[0]!.attempted,true);assert.equal(f.stored.operations[0]!.txid,f.native.unsignedLockTxid);assert.deepEqual(f.stored.operations[1],f.predecessor.operations[1]);await assert.rejects(operation.signAndSubmit(f.sign));assert.throws(()=>f.instance.protocolFunding(f.native,true));assert.equal(f.signs,1);
 }finally{await f.close();}
});

test('funding continuity exact retry cannot upgrade unsigned state or invoke a signer and retains identical bytes',async()=>{
 const unsigned=await fundingSessionModel();try{await assert.rejects(unsigned.retry(),(error:unknown)=>error instanceof LtcLedgerRefusal&&error.cause==='exact_intent_required');assert.equal(unsigned.signs,0);assert.equal(unsigned.posts,0);}finally{await unsigned.close();}
 const f=await fundingSessionModel();try{const cursor=f.claim();f.instance.consumeFundingContinuity(cursor);await f.instance.protocolFunding(f.native,true).signAndSubmit(f.sign);const saved=f.stored.operations[0]!;assert.equal((await f.retry()).ok,true);assert.equal(f.signs,1);assert.equal(f.posts,2);assert.equal(f.stored.operations[0]!.wire,saved.wire);assert.equal(f.stored.operations[0]!.wireDigest,saved.wireDigest);assert.equal(f.stored.operations[0]!.txid,saved.txid);}finally{await f.close();}
});

test('qualification origin cannot install an arbitrary wallet or promote an ordinary source gate',async()=>{
 const {WalletKeystore}=await import('../../keystore');const {InMemoryStorage}=await import('../../state/platform');
 const storage=new InMemoryStorage(),owner=new WalletKeystore(storage);let writes=0;storage.set=async()=>{writes++;throw undefined;};
 assert.throws(()=>WalletKeystore.consumeSyntheticLeaderInstallation({} as never,owner,storage));
 assert.throws(()=>WalletKeystore.assertSyntheticLeaderFunding({type:'synthetic-leader-creation'},{} as never,{}));
 assert.equal(writes,0);
});

test('actual funding observer records only completed readback boundaries and never promotes an applied but unacknowledged intent',async()=>{
 for(const fault of [false,true]){const f=await fundingSessionModel();try{const cursor=f.claim();f.instance.consumeFundingContinuity(cursor);const operation=f.instance.protocolFunding(f.native,true);if(fault)f.readThrow(undefined);
 if(fault){let caught=false;try{await operation.signAndSubmit(f.sign);}catch(error){caught=true;assert.equal(error,undefined);}assert(caught);assert.deepEqual(f.observed,['signer-entered']);assert.equal(f.posts,0);assert.equal(f.stored.operations[0]!.state,'ExactBroadcastIntent');}
 else{f.uncertain();await operation.signAndSubmit(f.sign);assert.deepEqual(f.observed,['signer-entered','intent-readback','post-entered','outcome-readback']);assert.equal(f.stored.operations[0]!.state,'Unknown');}
 assert.equal(f.signs,1);await assert.rejects(operation.signAndSubmit(f.sign));assert.equal(f.signs,1);
 }finally{await f.close();}}
});
test('actual ledger installation readbacks accept Chrome sorted flat markers and reject altered keys or accessors',async()=>{
 const ts=(await import('typescript')).default,source=ts.createSourceFile('ledger.ts',await readFile(new URL('../utxo-spend-ledger.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const declaration=source.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='WalletLtcSpendGate');assert(declaration&&ts.isClassDeclaration(declaration));const method=declaration.members.find(node=>node.name?.getText(source)==='installOwned');assert(method);
 const code=ts.transpileModule('class Actual{constructor(owner,storage){this.owner=owner;this.storage=storage;this.asset="ltc";}'+method.getText(source)+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {sameNativeBackupStorageRecord}=await import('../../swaps/basicswap/settlement-backup-format');
 for(const malformed of [undefined,'extra','missing','changed','accessor'])for(const atState of ['Installing','Enrolled']){
  let record:unknown,stored:unknown,gate:unknown,getters=0,closed=0;const grants=new WeakMap(),profile=new Set();
  const storage={async set(_key:string,value:Record<string,unknown>){stored=Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)));},async readPresence(){return stored?{present:true,value:stored}:{present:false};}};
  const codec={fingerprint:'1'.repeat(64),namespace:'2'.repeat(64),assertCurrent(){},seal(value:unknown){return value;},open(value:unknown){return value;}};
  const owner={async captureUtxoLedgerCodec(_wallet:unknown,asset:unknown){assert.equal(asset,'ltc');return codec;},captureSessionSignal(){return new AbortController().signal;}},database={async read(){return record;},async write(_namespace:string,_prior:unknown,value:unknown){record=value;},async close(){closed++;}};
  const values={storageAuthority:()=> 'persistent',fail:(cause:string)=>{throw new LtcLedgerRefusal(cause);},WalletKeystore:{utxoSpendGateFor:(_wallet:unknown,asset:unknown)=>{assert.equal(asset,'ltc');return gate;}},lock:async()=>({async close(){closed++;}}),PROFILE_LOCK:'inert',utxoAssetHeader:(asset:unknown)=>{assert.equal(asset,'ltc');return {};},utxoLedgerLatchKey:()=> 'inert-marker',presence:async()=>{if(!stored)return{present:false};const value={...(stored as Record<string,unknown>)};if(malformed&&value.state===atState){if(malformed==='extra')value.extra=0;if(malformed==='missing')delete value.schema;if(malformed==='changed')value.schema=2;if(malformed==='accessor')Object.defineProperty(value,'schema',{enumerable:true,get(){getters++;throw undefined;}});}return{present:true,value};},requiredProfiles:profile,randomID:()=> '3'.repeat(64),bookInstallationGrants:grants,prepareLtcBookInstallation:async()=>{},Database:{open:async()=>database},envelopeDigest:JSON.stringify,sameNativeBackupStorageRecord};
  const Actual=new Function(...Object.keys(values),code+';return Actual;')(...Object.values(values));gate=new Actual(owner,storage);
  if(malformed)await assert.rejects((gate as {installOwned(wallet:unknown):Promise<void>}).installOwned({mnemonic:'inert'}));else await(gate as {installOwned(wallet:unknown):Promise<void>}).installOwned({mnemonic:'inert'});
  assert.equal(getters,0);assert(closed>=1);if(atState==='Enrolled'||!malformed)assert.equal(closed,2);
 }
});

/** Actual fixed gate methods with inert profile/IDB storage, never an enrollment capability. */
async function firstInstallGateModel(fault?:'write'|'readback'|'close'){
 const ts=(await import('typescript')).default,source=ts.createSourceFile('ledger.ts',await readFile(new URL('../utxo-spend-ledger.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const declaration=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='WalletLtcSpendGate');assert(declaration&&ts.isClassDeclaration(declaration));
 const methods=['install','installOwned','enter','enterOwned'].map(name=>{const n=declaration.members.find(n=>n.name?.getText(source)===name);assert(n);return n.getText(source);}).join('\n');
 const code=ts.transpileModule('class Actual {constructor(owner,storage){this.owner=owner;this.storage=storage;this.asset="ltc";}'+methods+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 let used=false,live=true,installed=false,gate:unknown,marker:unknown,record:unknown,closed=0;const signal=new AbortController().signal,events:string[]=[],requiredProfiles=new Set();
 const codec={fingerprint:'1'.repeat(64),namespace:'2'.repeat(64),assertCurrent(){},seal:(v:unknown)=>v,open:(v:unknown)=>v},owner={captureUtxoLedgerCodec:async(_wallet:unknown,asset:unknown)=>{assert.equal(asset,'ltc');return codec;},captureSessionSignal:()=>signal,captureSessionGeneration:()=>0};
 const storage={async set(_key:string,value:unknown){assert(used);events.push('write');marker=structuredClone(value);if(fault==='write')throw undefined;}},client={getBaseUrl:()=> 'https://backend.invalid/',getWalletApiStyle:()=> 'namespaced',getBackendGeneration:()=>1,broadcastTx:async()=>({})},provider={asset:'ltc',broadcast:async()=>({})},binding={asset:'ltc',client},database={async read(){if(fault==='readback'&&record)return undefined;return record;},async write(_ns:string,_old:unknown,value:unknown){record=value;},async close(){events.push('database-close');closed++;if(fault==='close')throw false;}};
 const wallet={mnemonic:'inert',fingerprint:codec.fingerprint},values={LTC_SPEND_LEDGER_INSTALLATION_ENABLED:false,WalletKeystore:{isPortableFollowerOnly:WalletKeystore.isPortableFollowerOnly,firstNativeLeaderRequiresLedger:()=>true,consumeFirstNativeLeaderInstallation(){events.push('consume');if(used||!live)throw Error('spent');used=true;},assertFirstNativeLeaderInstallation(){if(!used||!live||installed)throw Error('unavailable');},firstNativeLeaderInstallationSignal:()=>signal,completeFirstNativeLeaderInstallation(){if(!live)throw Error('unavailable');installed=true;events.push('installed');},revokeFirstNativeLeaderWallet(){live=false;},utxoSpendGateFor:(_wallet:unknown,asset:unknown)=>{assert.equal(asset,'ltc');return gate;}},storageAuthority:()=> 'persistent',fail:(cause:string)=>{throw new LtcLedgerRefusal(cause);},lock:async()=>({async close(){events.push('profile-close');closed++;}}),PROFILE_LOCK:'inert-profile',utxoAssetHeader:(asset:unknown)=>{assert.equal(asset,'ltc');return {};},utxoLedgerLatchKey:()=> 'inert-latch',presence:async()=>marker===undefined?{present:false}:{present:true,value:structuredClone(marker)},requiredProfiles,randomID:()=> '3'.repeat(64),bookInstallationGrants:new WeakMap(),prepareLtcBookInstallation:async()=>{events.push('book');},Database:{open:async()=>database},envelopeDigest:JSON.stringify,sameNativeBackupStorageRecord:(await import('../../swaps/basicswap/settlement-backup-format')).sameNativeBackupStorageRecord,chainProviders:{utxo:()=>provider},utxoProviderGeneration:()=>1,smirkBackendBinding:()=>binding,api:client,integer:Number.isSafeInteger,safeBackend:()=>true,leases:new WeakMap(),retainedCleanup:new Set()};
 const Actual=new Function(...Object.keys(values),code+';return Actual;')(...Object.values(values));gate=new Actual(owner,storage);
 return{gate:gate as {install(wallet:unknown):Promise<void>;enter(wallet:unknown):Promise<unknown>},wallet,events,get used(){return used;},get live(){return live;},get installed(){return installed;},get marker(){return marker;},get closed(){return closed;}};
}
test('selected real wallet cannot use legacy absence even before its one-use installation',async()=>{
 const f=await firstInstallGateModel();await assert.rejects(f.gate.enter(f.wallet),(error:unknown)=>error instanceof LtcLedgerRefusal&&error.cause==='enrollment_missing');assert.equal(f.closed,1);assert.equal(f.used,false);assert.equal(f.marker,undefined);
});
test('actual real installation spends before writes and exposes completion only after terminal retirement',async()=>{
 const f=await firstInstallGateModel();const work=f.gate.install(f.wallet);assert.equal(f.used,true);await work;assert.equal(f.installed,true);assert(f.events.indexOf('consume')<f.events.indexOf('write'));assert(f.events.indexOf('database-close')<f.events.indexOf('installed'));assert(f.events.indexOf('profile-close')<f.events.indexOf('installed'));await assert.rejects(f.gate.install(f.wallet));
 for(const fault of ['write','readback','close'] as const){const g=await firstInstallGateModel(fault);await assert.rejects(g.gate.install(g.wallet));assert.equal(g.used,true);assert.equal(g.live,false);assert.equal(g.installed,false);assert(g.marker);await assert.rejects(g.gate.install(g.wallet));assert(g.events.includes('profile-close'));}
});


test('native epoch refresh before the actual signer refuses without creating signed intent',async()=>{
 const f=await fundingSessionModel();try{const cursor=f.claim();f.instance.consumeFundingContinuity(cursor);f.revokeNativeBefore(1);
  const operation=f.instance.protocolFunding(f.native,true);await assert.rejects(operation.signAndSubmit(f.sign),{cause:'native_epoch_revoked'});
  assert.equal(f.signs,0);assert.equal(f.posts,0);assert.equal(f.stored.operations[0]!.state,'ReservedUnsigned');
 }finally{await f.close();}
});
test('native epoch loss after durable signed intent refuses the next broadcast and preserves exact intent',async()=>{
 const f=await fundingSessionModel();try{const cursor=f.claim();f.instance.consumeFundingContinuity(cursor);f.revokeNativeBefore(2);
  const operation=f.instance.protocolFunding(f.native,true);await assert.rejects(operation.signAndSubmit(f.sign),{cause:'native_epoch_revoked'});
  assert.equal(f.signs,1);assert.equal(f.posts,0);assert(f.observed.includes('intent-readback'));
  const intent=f.stored.operations[0]!;assert.equal(intent.state,'ExactBroadcastIntent');assert.equal(intent.attempted,true);assert(intent.wire);assert.equal(intent.txid,f.native.unsignedLockTxid);
  await assert.rejects(operation.signAndSubmit(f.sign));assert.equal(f.signs,1);assert.equal(f.posts,0);
 }finally{await f.close();}
});

test('historical recipient funding uses authenticated exact signed ledger state without mutation or funding authority',async()=>{
  const f=await fundingSessionModel();
  try{
    const cursor=f.claim();f.instance.consumeFundingContinuity(cursor);await f.instance.protocolFunding(f.native,true).signAndSubmit(f.sign);
    const actual=await import('../utxo-spend-ledger'),ts=(await import('typescript')).default;
    const source=await readFile(new URL('../utxo-spend-ledger.ts',import.meta.url),'utf8');
    const ast=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
    const nodes=ast.statements.filter(n=>ts.isFunctionDeclaration(n)&&['historicalSettlementFunding','leaderSettlementFundingPhase','assertNativeBackupUnsignedOperation','authenticateNativeBackupAssociation','authenticateRecoveryReservation','assertOriginalLtcInput','protocolAuthorityIncludes'].includes(n.name?.text??''));
    const code=ts.transpileModule(nodes.map(n=>n.getText(ast).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
    const registry=new WeakMap<object,unknown>(),inventory={};let live=true;
    const route={getBaseUrl:()=>f.stored.operations[0]!.authority.url,getWalletApiStyle:()=>f.stored.operations[0]!.authority.dialect};
    const readers=new Function('backupInventories','validateRecoveryDescriptor','Transaction','hexToBytes','bytesToHex','sha256','digest','encode','HEX32','api','fail','nativePairFromDirection','utxoRecordAsset',code+';return {read:historicalSettlementFunding,phase:leaderSettlementFundingPhase};')(
      registry,validateRecoveryDescriptor,Transaction,hexToBytes,bytesToHex,sha256,(value:Uint8Array)=>bytesToHex(sha256(value)),(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)),/^[0-9a-f]{64}$/,route,(cause:string)=>{throw new LtcLedgerRefusal(cause);},nativePairFromDirection,actual.utxoRecordAsset);
    const {read,phase}=readers;
    const state=f.codec.open(f.codec.seal(f.stored)),before=JSON.stringify(state);
    const install=(value:unknown)=>registry.set(inventory,{state:value,current(){if(!live)throw new Error('revoked');}});
    install(state);const result=read(inventory,f.descriptor);
    assert.equal(result.fundingTxid32,f.descriptor.unsignedLockTxid);assert.equal(result.capsuleDigest32,f.native.capsuleDigest32);
    assert.equal(result.fundingState,'Submitted');assert.equal('wire'in result,false);assert.equal('signAndSubmit'in result,false);
    assert.equal(JSON.stringify(state),before);assert.throws(()=>read({...inventory},f.descriptor));
    assert.deepEqual(phase(inventory,f.descriptor),{state:'Submitted',capsuleDigest32:f.native.capsuleDigest32});
    assert.throws(()=>phase({...inventory},f.descriptor));
    for(const status of ['ExactBroadcastIntent','Unknown']){const signed=JSON.parse(before);signed.operations[0].state=status;install(signed);
      assert.equal(phase(inventory,f.descriptor).state,status);assert.equal(JSON.stringify(signed.operations[0].wire),JSON.stringify(state.operations[0]!.wire));}
    const unsigned=JSON.parse(before);Object.assign(unsigned.operations[0],{state:'ReservedUnsigned',attempted:false,wire:null,wireDigest:null,txid:null});delete unsigned.operations[0].funding;install(unsigned);
    assert.deepEqual(phase(inventory,f.descriptor),{state:'ReservedUnsigned',capsuleDigest32:null});
    // The authentic pre-funding reservation can be inspected after its owner
    // exits. A clean unsigned row alone cannot prove expiry or authorize reuse.
    const originalEnvelope = f.codec.seal(f.predecessor);
    const originalBytes = new Uint8Array(originalEnvelope.ciphertext);
    const originalRows = f.codec.open(originalEnvelope);
    install(originalRows);
    assert.deepEqual(phase(inventory, f.descriptor), {state: 'ReservedUnsigned', capsuleDigest32: null});
    const syntheticInput = originalRows.operations[0]!.plan.inputs[0]!;
    const syntheticWire = Transaction.fromRaw(hexToBytes(state.operations[0]!.wire!),
      { allowUnknownOutputs:true }).unsignedTx;
    const observations = {
      unsignedLockTxid:f.descriptor.unsignedLockTxid,
      unsignedLockWireSha256:createHash('sha256').update(syntheticWire).digest('hex'),
      originalInputSha256:createHash('sha256').update(JSON.stringify({
        ownerScript:syntheticInput.ownerScript, txid:syntheticInput.txid,
        valueAtoms:syntheticInput.valueAtoms, vout:syntheticInput.vout,
      })).digest('hex'),
    };
    assert.deepEqual(phase(inventory, f.descriptor, observations),
      { state:'ReservedUnsigned', capsuleDigest32:null, originalInputMatched:true });
    for (const name of Object.keys(observations)) {
      assert.throws(() => phase(inventory, f.descriptor, {...observations,[name]:'fa'.repeat(32)}));
    }
    assert.throws(() => phase({...inventory}, f.descriptor, observations));
    install(state);
    assert.throws(() => phase(inventory, f.descriptor, observations));
    install(originalRows);
    assert.throws(() => read(inventory, f.descriptor),
      (error: unknown) => error instanceof LtcLedgerRefusal && error.cause === 'historical_funding_required');
    assert.deepEqual(f.codec.open(originalEnvelope), originalRows);
    assert.deepEqual(new Uint8Array(originalEnvelope.ciphertext), originalBytes);
    install(unsigned);
    for(const field of ['wire','wireDigest','txid']){const changed=JSON.parse(JSON.stringify(unsigned));changed.operations[0][field]=state.operations[0]![field as 'wire'];install(changed);assert.throws(()=>phase(inventory,f.descriptor));}
    for(const status of ['ReleasedBeforeIntent','Consumed']){const changed=JSON.parse(before);changed.operations[0].state=status;install(changed);assert.throws(()=>phase(inventory,f.descriptor));}
    install(state);

    const held=JSON.parse(before);held.operations.push({...held.operations[0],id:'ab'.repeat(32)});install(held);
    assert.equal(read(inventory,f.descriptor).fundingTxid32,result.fundingTxid32);
    assert.throws(()=>actual.assertNativeBackupReservation(held,f.descriptor),(error:unknown)=>error instanceof LtcLedgerRefusal&&error.cause==='backup_additional_protocol_hold');
    const ambiguous=JSON.parse(before);ambiguous.operations.push({...ambiguous.operations[0]});install(ambiguous);assert.throws(()=>read(inventory,f.descriptor));
    install(state);
    for(const change of [
      (s:typeof state)=>{s.operations[0]!.attempted=false;},
      (s:typeof state)=>{s.operations[0]!.state='ReservedUnsigned';},
      (s:typeof state)=>{s.operations[0]!.funding=undefined;},
      (s:typeof state)=>{s.operations[0]!.authority.url='https://foreign.invalid';},
      (s:typeof state)=>{s.operations[0]!.protocol!.association.session='ff'.repeat(32);},
    ]){const changed=JSON.parse(before);change(changed);install(changed);assert.throws(()=>read(inventory,f.descriptor));}
    const damaged=JSON.parse(before);damaged.operations[0].wire='00';assert.throws(()=>f.codec.open(f.codec.seal(damaged)));
    install(state);assert.throws(()=>read(inventory,{...f.descriptor,planDigest32:'ff'.repeat(32)}));
    live=false;assert.throws(()=>read(inventory,f.descriptor));assert.equal(f.signs,1);assert.equal(f.posts,1);
  }finally{await f.close();}
});

test('external cancellation revokes the genuine LTC lease without changing wallet ownership', async () => {
  const {owner,wallet}=await fixture(),controller=new AbortController();
  try {
    const lease=await owner.beginLtcSpend(wallet,controller.signal);lease.assertCurrent();controller.abort();
    assert.throws(()=>lease.assertCurrent());await lease.close();owner.assertUnlockedWallet(wallet);
  } finally {await owner.lock();}
});


test('ordinary LTC lifetime exceeds the old active count with complete authenticated history and stale-CAS refusal', async()=>{
  const actual=await import('../utxo-spend-ledger'), backup=await import('../spend-ledger-backup'), f=await fundingSessionModel();
  let session:ReturnType<typeof f.ordinary>|undefined;
  try {
    const original=f.predecessor.operations[0]!, {protocol: _protocol,...ordinary}=original;
    const rows=Array.from({length:2048},(_,index)=>({...ordinary,id:createHash('sha256').update('released-'+index).digest('hex'),state:'ReleasedBeforeIntent' as const}));
    const initial=actual.validateLtcLedgerSnapshot({...f.predecessor,operations:rows},f.codec.namespace);
    const old=f.codec.seal(initial); session=f.ordinary(initial);
    for(let i=0;i<4;i++){
      const op=await session.reserve(f.plan,async()=>{throw Error('No broadcast in released lifecycle');},ordinary.authority);
      await op.releaseBeforeIntent();
    }
    const current=f.stored, all=actual.allLtcLedgerRows(current);
    assert.equal(all.length,2052); assert.ok(current.operations.length<2048); assert.equal(current.schema,2);
    assert.deepEqual(current.history?.[0]?.operations,initial.operations);
    assert.equal(session.excluded().size,0);
    const encoded=backup.encodeSpendLedgerBackup(f.envelope);
    const restored=backup.decodeSpendLedgerBackup(backup.validateSpendLedgerBackup(encoded,f.codec.namespace,4*1024*1024+40,cause=>{throw Error(cause);}));
    assert.deepEqual(f.codec.open(restored),current);
    assert.ok(JSON.stringify(encoded).length<32*1024*1024);
    assert.throws(()=>f.codec.open({...f.envelope,history:[]}));
    const tampered=structuredClone(f.envelope);tampered.history![0]!.ciphertext[0]^=1;
    assert.throws(()=>f.codec.open(tampered));
    // A pre-migration writer cannot match the current whole-envelope CAS identity.
    assert.notEqual(createHash('sha256').update(actual.ltcLedgerAad(old)).digest('hex'),createHash('sha256').update(actual.ltcLedgerAad(f.envelope)).digest('hex'));
    assert.deepEqual(f.codec.open(old),initial);
  } finally {await session?.close();await f.close();}
});

test('ordinary LTC surfaces the relay warning and retains its unverified signed intent', async () => {
  const f = await fundingSessionModel();
  const session = f.ordinary({ ...f.predecessor, operations: [] });
  try {
    const wire = f.sign();
    const warning = 'The relay returned a warning.';
    let posts = 0;
    const operation = await session.reserve(f.plan, async (submitted: string) => {
      posts++;
      assert.equal(submitted, wire);
      assert.equal(f.stored.operations[0]?.state, 'ExactBroadcastIntent');
      return { error: 'Unverified submission', relayWarning: warning };
    }, f.predecessor.operations[0]!.authority);
    const result = await operation.submit(wire);
    assert.equal(result.ok, false);
    assert.equal(result.relayWarning, warning);
    assert.equal(posts, 1);
    assert.equal(f.stored.operations[0]?.state, 'Unknown');
    assert.equal(f.stored.operations[0]?.wire, wire);
    assert.equal(Object.hasOwn(f.stored.operations[0]!, 'relayWarning'), false);
  } finally {
    await session.close();
    await f.close();
  }
});

test('ordinary LTC history admission never archives unknown intent or acknowledgement without current positive evidence',async()=>{
  const actual=await import('../utxo-spend-ledger'),f=await fundingSessionModel();
  try{
    const {protocol:_protocol,...base}=f.predecessor.operations[0]!,wire=f.sign(),signed=actual.validateSignedLtcPlan(f.plan,wire);
    const row={...base,state:'Unknown' as const,attempted:true,wire,txid:signed.txid,wireDigest:signed.wireDigest};
    const state=actual.validateLtcLedgerSnapshot({...f.predecessor,operations:[row]},f.codec.namespace);
    assert.deepEqual(actual.archiveLtcLedgerRows(state,new Set([row.id])),state);
    const submitted=actual.validateLtcLedgerSnapshot({...state,operations:[{...row,state:'Submitted'}]},f.codec.namespace);
    assert.deepEqual(actual.archiveLtcLedgerRows(submitted,new Set([row.id])),submitted);
    const observed=actual.validateLtcLedgerSnapshot({...submitted,operations:[{...row,state:'Submitted',observation:{transaction32:signed.txid,inclusionHeight:100,tipHeight:105,observedAt:Date.now(),url:base.authority.url,dialect:base.authority.dialect}}]},f.codec.namespace);
    assert.deepEqual(actual.archiveLtcLedgerRows(observed),observed);
    const archived=actual.archiveLtcLedgerRows(observed,new Set([row.id]));
    const session=f.ordinary(archived);
    try{
      assert.ok(session.excluded().has(f.plan.inputs[0]!.txid+':'+f.plan.inputs[0]!.vout));
      await assert.rejects(session.reserve(f.plan,async()=>{throw Error('No broadcast');},base.authority),error=>error instanceof LtcLedgerRefusal&&error.cause==='input_reserved');
      assert.equal(actual.allLtcLedgerRows(f.stored)[0]!.wire,wire);
    }finally{await session.close();}
  }finally{await f.close();}
});


test('actual ordinary LTC evidence owner joins reads, requires stable depth and exact source, and never treats errors as confirmation',async()=>{
  const ts=await import('typescript'),source=await readFile(new URL('../utxo-spend-ledger.ts',import.meta.url),'utf8'),tree=ts.createSourceFile('owner.ts',source,ts.ScriptTarget.Latest,true);
  let node:import('typescript').VariableDeclaration|undefined;
  const visit=(item:import('typescript').Node)=>{if(ts.isVariableDeclaration(item)&&item.name.getText(tree)==='observeOrdinary')node=item;ts.forEachChild(item,visit);};visit(tree);assert.ok(node);
  const js=ts.transpileModule('const '+node.getText(tree)+';return observeOrdinary;', {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const actual=await import('../utxo-spend-ledger'),btc=await import('@scure/btc-signer'),f=await fundingSessionModel();
  try{
    const {protocol:_protocol,...base}=f.predecessor.operations[0]!,wire=f.sign(),signed=actual.validateSignedLtcPlan(f.plan,wire);
    const row={...base,state:'Submitted',attempted:true,wire,txid:signed.txid,wireDigest:signed.wireDigest};
    let mode='valid',heightReads=0,historyReads=0,live=true;
    const provider={async getHeight(read:any){heightReads++;read.assertCurrent();if(mode!=='no-terminal')read.trackTerminal(mode==='rejected-terminal'?Promise.reject(new Error('synthetic terminal failure')):Promise.resolve());return {data:{height:mode==='reorg'&&heightReads%2===0?106:105}};},
      async getHistory(address:string,read:any){historyReads++;read.assertCurrent();read.trackTerminal(Promise.resolve());if(mode==='stale')live=false;return mode==='error'?{error:'inert'}:{data:{asset:'ltc',address,transactions:[{txid:row.txid,height:mode==='shallow'?104:100}]}};}};
    const current=()=>{if(!live)throw new LtcLedgerRefusal('routing_changed');};
    const observer=new Function('provider','historyMethod','heightMethod','current','url','dialect','signal','validateSignedLtcPlan','integer','Address','OutScript','hexToBytes','LTC','fail','LtcLedgerRefusal','utxoLedgerNetwork',js).call({asset:'ltc'},provider,provider.getHistory,provider.getHeight,current,base.authority.url,base.authority.dialect,new AbortController().signal,actual.validateSignedLtcPlan,(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0,btc.Address,btc.OutScript,hexToBytes,network,(cause:string)=>{throw new LtcLedgerRefusal(cause);},LtcLedgerRefusal,actual.utxoLedgerNetwork);
    const obligations:Promise<void>[]=[];
    const evidence=await observer.call({asset:'ltc'},row,(p:Promise<void>)=>obligations.push(p));await Promise.all(obligations);
    assert.equal(evidence.transaction32,row.txid);assert.equal(evidence.tipHeight-evidence.inclusionHeight+1,6);assert.equal(historyReads,1);
    for(mode of ['shallow','reorg','error']){heightReads=0;assert.equal(await observer(row,()=>{}),null);}
    mode='stale';await assert.rejects(observer(row,()=>{}));live=true;
    mode='no-terminal';await assert.rejects(observer(row,()=>{}),error=>error instanceof LtcLedgerRefusal&&error.cause==='io_terminal_unobserved');
    for (const state of ['Unknown','ExactBroadcastIntent']) {
      mode='valid';heightReads=0;
      assert.equal((await observer.call({asset:'ltc'},{...row,state},()=>{})).transaction32,row.txid);
      mode='shallow';heightReads=0;
      assert.equal(await observer.call({asset:'ltc'},{...row,state},()=>{}),null);
      const previous=historyReads;
      assert.equal(await observer({...row,state,protocol:{}},()=>{}),null);assert.equal(historyReads,previous);
    }
    let closeArrow:import('typescript').ArrowFunction|undefined;
    const findClose=(item:import('typescript').Node)=>{if(ts.isArrowFunction(item)&&item.body.getText(tree).includes('retainedCleanup.add(cleanup)'))closeArrow=item;ts.forEachChild(item,findClose);};findClose(tree);assert.ok(closeArrow);
    const closeJs=ts.transpileModule('let closing;let closed=false;const close='+closeArrow.getText(tree)+';return close;', {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
    for(mode of ['no-terminal','rejected-terminal']){
      live=true;const instance=f.ordinary({...f.predecessor,operations:[]}),before=structuredClone(f.envelope),priorSigns=f.signs,priorPosts=f.posts;
      let databaseCloses=0,walletReleases=0,profileReleases=0;
      instance.database.close=async()=>{databaseCloses++;};
      await assert.rejects(observer(row,(terminal:Promise<void>)=>instance.trackOrdinaryIo(terminal)),error=>error instanceof LtcLedgerRefusal&&error.cause==='io_terminal_unobserved');
      const boundedClose=async(work:Promise<unknown>)=>{
        let timer:ReturnType<typeof setTimeout>|undefined;
        try{await assert.rejects(Promise.race([work,new Promise((_yes,no)=>{timer=setTimeout(()=>no(new Error('close deadline exceeded')),250);})]),error=>error instanceof LtcLedgerRefusal&&error.cause==='io_terminal_unobserved');}
        finally{if(timer)clearTimeout(timer);}
      };
      await boundedClose(instance.close());assert.equal(instance.hasUnknownIoRetirement,true);
      await assert.rejects(instance.reserve(f.plan,async()=>{throw Error('No broadcast');},base.authority),error=>error instanceof LtcLedgerRefusal&&error.cause==='io_terminal_unobserved');
      const closeLease=new Function('session','database','walletLock','profile','retainedCleanup',closeJs)(instance,instance.database,{async close(){walletReleases++;}},{async close(){profileReleases++;}},new Set());
      await boundedClose(closeLease());await boundedClose(closeLease());
      assert.equal(databaseCloses,0);assert.equal(walletReleases,0);assert.equal(profileReleases,0);
      assert.deepEqual(f.envelope,before);assert.equal(f.signs,priorSigns);assert.equal(f.posts,priorPosts);
    }

  }finally{await f.close();}
});


test('ordinary LTC reserves every pending wire against the active page before another operation can sign',async()=>{
 const f=await fundingSessionModel();let session:ReturnType<typeof f.ordinary>|undefined;
 try{
  const {protocol:_protocol,...existing}=f.predecessor.operations[0]!;
  const state={...f.predecessor,operations:[existing]};session=f.ordinary(state);const before=structuredClone(f.envelope);
  const plan={...f.plan,inputs:f.plan.inputs.map(input=>({...input,txid:'77'.repeat(32)}))};
  await assert.rejects(session.reserve(plan,async()=>{throw Error('No broadcast');},existing.authority),error=>error instanceof LtcLedgerRefusal&&error.cause==='ledger_capacity');
  assert.deepEqual(f.envelope,before);assert.equal(f.signs,0);assert.equal(f.posts,0);assert.deepEqual(f.stored,state);
 }finally{await session?.close();await f.close();}
});


test('fresh send lease recovers a prior unsigned ordinary review while protecting protocol holds',async()=>{
  const f=await fundingSessionModel();
  try{
    await f.instance.close();
    const next=await f.acquireForSend();
    try {
      const [protocol,ordinary]=f.stored.operations;
      assert.equal(ordinary!.state,'ReleasedBeforeIntent');
      assert.equal(protocol!.state,'ReservedUnsigned');
      // A live protocol hold still reserves space for its future signed wire.
      assert.equal(await next.releaseTerminalProtocolHolds({operationId:protocol!.id,planDigest:protocol!.planDigest}),1);
      const reservation=await next.reserve(ordinary!.plan,async()=>{throw Error('no relay');},ordinary!.authority);
      await reservation.releaseBeforeIntent();
      assert.equal(f.signs+f.posts,0);
    } finally {await next.close();}
  } finally {await f.close();}
});

test('terminal owner releases only its exact unsigned protocol reservation',async()=>{
  const f=await fundingSessionModel();
  try{
    const [row,other]=f.stored.operations;
    const ref={operationId:row!.id,planDigest:row!.planDigest};
    assert.equal(await f.instance.releaseTerminalProtocolHolds({...ref,planDigest:other!.planDigest}),0);
    assert.equal(await f.instance.releaseTerminalProtocolHolds(ref),1);
    assert.equal(await f.instance.releaseTerminalProtocolHolds(ref),0);
    assert.equal(f.stored.operations[0]!.state,'ReleasedBeforeIntent');
    assert.deepEqual(f.stored.operations[1],other);
  }finally{await f.close();}
});
