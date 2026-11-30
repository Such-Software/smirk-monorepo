/** Fundless source fixture. Installation is transformed only in this isolated bundle. */
import { test } from '../fixtures/private-test';
import { noteStep } from '../fixtures/failure-context';
import { closedPrivateNativeModule } from '../fixtures/closed-private-native-module';
import { expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import ts from 'typescript';
import { createHash, randomBytes } from 'node:crypto';
import { getEventListeners, type EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const ledgerPath = resolve(root, 'packages/core/src/payments/utxo-spend-ledger.ts');
const hash = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex');
const fixture = String.raw `
import { generateMnemonicPhrase } from './packages/core/src/hd';
import { WebLocalStorage, InMemoryStorage } from './packages/core/src/state/platform';
import { WalletKeystore } from './packages/core/src/keystore';
import { Address, OutScript, Transaction } from '@scure/btc-signer';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { initialize, bitcoin } from './packages/wasm/src/index';
import { api } from './packages/core/src/api';
import { invalidateCapabilities } from './packages/core/src/api/capabilities-cache';
import { chainProviders } from './packages/core/src/chain/registry';
import { SmirkUtxoProvider } from './packages/core/src/chain/smirk-backend';
import { createLtcSpendPlan, createUtxoSpendPlan, ltcLedgerLatchKey, utxoLedgerLatchKey, utxoLedgerDatabase, utxoLedgerNetwork, validateSignedProtocolLtcPlan, LTC_LEDGER_DB } from './packages/core/src/payments/utxo-spend-ledger';
import { UtxoAddressBook, prepareLtcBookInstallation, utxoAddressAt, bip84MasterPath } from './packages/core/src/utxo-addressbook';
import { authoritativeChromeStorage } from './packages/e2e/fixtures/authoritative-chrome-storage';
const { area, storageBoundary } = authoritativeChromeStorage('smirk-ltc-fixture-platform-storage-v1');
async function unsupportedInstallations() {
 const results = [];
 for (const adapter of [new InMemoryStorage(), new WebLocalStorage(localStorage)]) {
  const keystore = new WalletKeystore(adapter);
  const password = Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
  const currentWallet = await keystore.createWallet({ mnemonic: generateMnemonicPhrase(), password });
  let writes = 0, refused = false;
  const set = adapter.set.bind(adapter);
  adapter.set = (key, value) => { if (key.startsWith('smirk_ltc_spend_required_v1:') || key.startsWith('smirk:utxo-addressbook:v1:')) writes++; return set(key, value); };
  try { await keystore.installLtcSpendLedger(currentWallet); }
  catch (error) { refused = error.cause === 'persistent_storage_required' || error.cause === 'storage_authority_required'; }
  finally { await keystore.lock(); }
  results.push(refused && writes === 0);
 }
 return results.every(Boolean);
}
globalThis.chrome = { runtime: { getURL() { return new URL('/wallet.wasm', location.href).href; } }, storage: { local: area, session: area, onChanged: { addListener() { }, removeListener() { } } } };
const { walletKeystore: owner, storage } = await import('./packages/extension/src/popup/singletons');
const { ensureSessionSecrets } = await import('./packages/extension/src/popup/session-signing');
const { send } = await import('./packages/extension/src/popup/send-handler');
const { dispatchSocialTip } = await import('./packages/extension/src/popup/tip-handler');
const { sweepLegacyBtcLtc } = await import('./packages/core/src/migration');
let wallet, provider, posts = 0, candidate = '11'.repeat(32), response = 'success', fault, pendingLegacy, releaseLegacy, installed = false;
let signs = 0, bookFailure, bookReads = 0, freshAddresses = false, secondary, tertiary, queuedPayment, spendAsset = 'ltc';
let tipDrafts = 0, tipAttachments = 0, tipCancels = 0, tipDestination;
let ledgerRequests = 0, ledgerGrants = 0, heldInputObserved = false, holdBroadcast = false, broadcastReady = false, releaseBroadcast;
const originalBeginUtxoSpend = owner.beginUtxoSpend.bind(owner);
owner.beginUtxoSpend = async (...args) => { if (args[1] !== spendAsset) throw new Error('Fixture observed another ledger asset'); ledgerRequests++; const lease = await originalBeginUtxoSpend(...args); ledgerGrants++; heldInputObserved = lease.excludedInputs().has(candidate + ':0'); return lease; };
const originalSign = bitcoin.signPsbt;
bitcoin.signPsbt = (...args) => { signs++; return originalSign(...args); };
const originalScopedSign = Transaction.prototype.signIdx;
Transaction.prototype.signIdx = function (...args) { signs++; return originalScopedSign.apply(this, args); };
let observedIntent = false, faultRelease, delayedFault, faultReady = false, pendingSpend, pendingClose, closeDone = false, installerDone = false, installerWork;
const originalTransaction = IDBDatabase.prototype.transaction;
IDBDatabase.prototype.transaction = function (...args) { const tx = originalTransaction.apply(this, args); if (delayedFault && this.name === LTC_LEDGER_DB && tx.mode === 'readwrite' && --delayedFault === 0) {
 queueMicrotask(() => { let hold = true; faultRelease = () => { hold = false; }; const tick = () => { if (!hold) {
  tx.abort();
  return;
 } const q = tx.objectStore('wallets').get('public-fixture-keepalive'); q.onsuccess = tick; }; tx.dispatchEvent(new Event('error')); faultReady = true; tick(); });
} return tx; };
const desc = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
Object.defineProperty(IDBTransaction.prototype, 'oncomplete', { ...desc, set(callback) { const tx = this; desc.set.call(tx, function (event) { if (fault && tx.db.name === LTC_LEDGER_DB && tx.mode === fault.mode && --fault.remaining === 0) {
  fault = undefined;
  tx.onabort?.call(tx, new Event('abort'));
  return;
 } callback?.call(tx, event); }); } });
async function state() {
 const codec = await owner.captureUtxoLedgerCodec(wallet, spendAsset);
 const db = await new Promise((resolve, reject) => { const q = indexedDB.open(utxoLedgerDatabase(spendAsset), 1); q.onsuccess = () => resolve(q.result); q.onerror = () => reject(new Error('fixture database read')); });
 try {
  const stored = await new Promise((resolve, reject) => { const tx = db.transaction('wallets', 'readonly'), q = tx.objectStore('wallets').get(codec.namespace); q.onsuccess = () => resolve(q.result); q.onerror = () => reject(new Error('fixture record read')); });
  return stored ? codec.open(stored) : undefined;
 }
 finally {
  db.close();
 }
}
async function boot(password, create, asset = 'ltc') {
 spendAsset = asset;
 await initialize(await (await fetch('/wallet.wasm')).arrayBuffer());
 wallet = create ? await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password }) : await owner.unlock(password);
 await ensureSessionSecrets(wallet);
 installed = (await storage.readPresence(utxoLedgerLatchKey(wallet.fingerprint, spendAsset))).present;
 api.setBaseUrl('https://public-fixture.invalid/api/v1');
 // Synthetic draft transport only. Actual tip backup, send, fee UI and ledger remain real.
 api.createSocialTip = async request => { tipDrafts++; tipDestination = request.tip_address; return {data:{tip_id:'public-fixture-tip'}}; };
 api.cancelSocialTip = async () => { tipCancels++; return {data:{ok:true}}; };
 api.attachSocialTipFunding = async () => { tipAttachments++; return {data:{ok:true}}; };
 api.getCapabilities = async () => ({ data: { receive: freshAddresses ? { [spendAsset]: { activity_multi: true, max_addresses: 32 } } : {} } });
 api.getUtxoActivityMulti = async (asset, addresses) => {
  const key = 'smirk:utxo-addressbook:v1:' + wallet.fingerprint + ':' + spendAsset;
  const failure = bookFailure;
  bookFailure = undefined;
  if (failure === 'corrupt') await storage.set(key, null);
  if (failure === 'write') {
   const write = storage.set.bind(storage);
   storage.set = async (name, value) => { if (name === key) throw new Error('fixture book write refusal'); return write(name, value); };
  }
  if (failure === 'readback') {
   const read = storage.readPresence.bind(storage);
   storage.readPresence = async name => { if (name === key && ++bookReads === 2) return {present:true,value:null}; return read(name); };
  }
  return { data: { asset, addresses: addresses.map(address => ({ address, used: address === wallet.addresses[spendAsset], confirmed: 0, unconfirmed: 0 })) } };
 };
 provider = new SmirkUtxoProvider(spendAsset, api);
 provider.listOutputs = async (address) => { if (pendingLegacy) {
  pendingLegacy();
  await new Promise(resolve => { releaseLegacy = resolve; });
 } return { data: { asset: spendAsset, address, utxos: [{ txid: candidate, vout: 0, value: 100000, height: 1 }] } }; };
 provider.listOutputsMulti = async () => {
  return { data: { asset: spendAsset, utxos: [candidate, ...(secondary ? [secondary] : []), ...(tertiary ? [tertiary] : [])].map(txid => ({
    txid, vout: 0, value: 100000, height: 1, address: wallet.addresses[spendAsset], masterPath: bip84MasterPath(spendAsset, 0, 0),
  })) } };
 };
 provider.estimateFee = async () => ({ data: { model: 'rate-estimate', normal: 2 } });
 provider.broadcast = async (wire) => { posts++; if (installed) {
  const s = await state();
  const op = s.operations.find(o => o.wire === wire);
  observedIntent = !!op && op.attempted && op.state === 'ExactBroadcastIntent';
 } if (holdBroadcast) { broadcastReady = true; await new Promise(resolve => { releaseBroadcast = resolve; }); holdBroadcast = false; } if (response === 'throw')
  throw new Error('fixture transport refusal'); const tx = Transaction.fromRaw(Uint8Array.from(wire.match(/../g), b => parseInt(b, 16)), { allowUnknownOutputs: true }); return { data: { asset: spendAsset, txid: response === 'mismatch' ? '44'.repeat(32) : tx.id } }; };
 chainProviders.setUtxo(spendAsset, provider);
 return true;
}
async function spend(options = {}) {
  if (options.candidate) candidate = options.candidate;
  secondary = options.secondary;
  tertiary = options.tertiary;
  const cancel = options.cancelable ? new AbortController() : undefined;
  queuedPayment = cancel;
  if (options.response) response = options.response;
  freshAddresses = options.fresh === true;
  invalidateCapabilities();
  const scoped = wallet.sessionSecrets;
  if (options.mnemonic) delete wallet.sessionSecrets;
  try {
    const result = await send(wallet, { fromAssetId: spendAsset, amountAtomic: 80000n, toAddress: wallet.addresses[spendAsset], feeRateSatPerVb: 2, sweep: options.sweep === true, ...(options.memo ? { memo: 'public fixture' } : {}) }, new Set(), undefined,
      cancel ? { signal: cancel.signal, async commit() {} } : undefined);
    return { ok: result.ok, posts, observedIntent, submissionUnknown: result.submissionUnknown === true, refusal: result.error?.match(/^LTC spend refused: ([a-z_:]+)$/)?.[1] ?? 'send_refused' };
  } finally { if (options.mnemonic) wallet.sessionSecrets = scoped; }
}
async function tip() {
  const result = await dispatchSocialTip({wallet,senderUserId:'public-fixture-sender',fields:{assetId:'ltc',amountAtomic:80000n,username:'',platform:'telegram',isPublic:true,senderAnonymous:false}});
  return {ok:result.ok,posts,observedIntent};
}
async function install() { try {
 await owner.installUtxoSpendLedger(wallet, spendAsset);
 installed = true;
 return true;
}
catch {
 return false;
} }
async function reserve(release) { const lease = await owner.beginLtcSpend(wallet); try {
 const op = await lease.reserve(createLtcSpendPlan({ inputs: [{ txid: candidate, vout: 0, value: 100000, ownerAddress: wallet.addresses.ltc }], destination: wallet.addresses.ltc, amount: 80000, changeAddress: wallet.addresses.ltc, change: 19000, fee: 1000, feeRate: 2 }));
 if (release)
  await op.releaseBeforeIntent();
 return true;
}
finally {
 await lease.close();
} }
/** Synthetic authenticated history seed. No chain confirmation is claimed. */
async function seedPagedHistory() {
 const current = await state();
 const original = current.operations.find(row => row.state === 'Submitted' && !row.protocol);
 if (!original || current.history?.length) throw new Error('fixture history precondition');
 const prefix = original.id.startsWith('ff') ? '00' : 'ff';
 const released = Array.from({ length: 2048 }, (_, index) => ({
  authority: structuredClone(original.authority), id: prefix + (index + 1).toString(16).padStart(62, '0'),
  state: 'ReleasedBeforeIntent', plan: structuredClone(original.plan), planDigest: original.planDigest,
  attempted: false, wire: null, txid: null, wireDigest: null,
 }));
 const observed = { ...original, observation: { transaction32: original.txid, inclusionHeight: 1,
  tipHeight: 6, observedAt: Date.now(), url: original.authority.url, dialect: original.authority.dialect } };
 const page = { schema: 1, namespace: current.namespace, genesis: current.genesis,
  revision: current.revision, fence: current.fence };
 const codec = await owner.captureLtcLedgerCodec(wallet);
 const encrypted = codec.seal({ ...current, schema: 2, revision: current.revision + 2, operations: [],
  history: [{ ...page, operations: released }, { ...page, revision: page.revision + 1, operations: [observed] }] });
 const db = await new Promise((resolve, reject) => { const q = indexedDB.open(LTC_LEDGER_DB, 1);
  q.onsuccess = () => resolve(q.result); q.onerror = q.onblocked = () => reject(new Error('fixture history open')); });
 try { await new Promise((resolve, reject) => { const tx = db.transaction('wallets', 'readwrite', { durability: 'strict' });
  tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(new Error('fixture history write'));
  tx.objectStore('wallets').put(encrypted, codec.namespace);
 }); } finally { db.close(); }
 return historySummary();
}
// Import only locally signed synthetic funding rows. Reopening and unrelated
// ordinary spending below use the actual wallet and ledger gates.
async function seedRetainedNativeLocks(inputs) {
 const snapshot = await state();
 if (snapshot.operations.length || inputs.length !== 2) throw new Error('fixture native lock precondition');
 const codec = await owner.captureUtxoLedgerCodec(wallet, spendAsset);
 const addr = wallet.addresses[spendAsset];
 const digest = value => bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))));
 const field = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
 const operations = inputs.map(txid => {
  const route = utxoLedgerNetwork(spendAsset);
  const lock = Address(route).encode(OutScript.decode(hexToBytes('0020' + field())));
  const plan = createUtxoSpendPlan(spendAsset, { inputs: [{ txid, vout: 0, ownerAddress: addr, value: 100000, sequence: 0xfffffffd }],
    destination: lock, amount: 80000, changeAddress: addr, change: 19000, fee: 1000, feeRate: 2 });
  const tx = new Transaction({ version: 2, lockTime: 0 });
  for (const input of plan.inputs) tx.addInput({ txid: input.txid, index: input.vout, sequence: input.sequence,
    witnessUtxo: { script: hexToBytes(input.ownerScript), amount: BigInt(input.valueAtoms) } });
  for (const output of plan.outputs) tx.addOutput({ script: hexToBytes(output.script), amount: BigInt(output.valueAtoms) });
  tx.sign(wallet.keys[spendAsset].privateKey);
  tx.finalize();
  const wire = bytesToHex(tx.extract()), verified = validateSignedProtocolLtcPlan(plan, wire, tx.id);
  const authority = { session: field(), generation: 1, providerGeneration: 1, clientGeneration: 1,
    url: api.getBaseUrl(), dialect: api.getWalletApiStyle(), fence: field(), reservationRevision: 1, validUntil: Date.now() + 60000 };
  const protocol = { association: { ownerScope: field(), makerApproval: field(), session: field(), graph: field(),
    template: field(), namespace: field(), checkpoint: field(), checkpointRevision: '1' }, adoptions: [] };
  return { authority, protocol, id: field(), state: 'Submitted', plan, planDigest: digest(plan), attempted: true, wire, ...verified,
    funding: { capsuleDigest32: field(), authorityHistory32: digest({ authority, protocol }), unsignedLockTxid: verified.txid } };
 });
 const encrypted = codec.seal({ ...snapshot, revision: 1, operations });
 const db = await new Promise((resolve, reject) => { const request = indexedDB.open(utxoLedgerDatabase(spendAsset), 1);
  request.onsuccess = () => resolve(request.result); request.onerror = request.onblocked = () => reject(new Error('fixture native locks open')); });
 try { await new Promise((resolve, reject) => { const tx = db.transaction('wallets', 'readwrite', { durability: 'strict' });
  tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(new Error('fixture native locks set'));
  tx.objectStore('wallets').put(encrypted, codec.namespace);
 }); } finally { db.close(); }
 return true;
}
async function nativeHoldSummary() {
 const snapshot = await state(), native = snapshot.operations.filter(row => row.protocol && row.funding);
 const ordinary = snapshot.operations.find(row => !row.protocol && row.state === 'Submitted');
 const route = utxoLedgerNetwork(spendAsset);
 const rotatedChange = utxoAddressAt(spendAsset, wallet.keys[spendAsset].accountXpub, 1, 0);
 const changeScript = bytesToHex(OutScript.encode(Address(route).decode(rotatedChange)));
 return { nativeLocks: new Set(native.map(row => row.funding.unsignedLockTxid)).size,
  bothNativeSubmitted: native.length === 2 && native.every(row => row.state === 'Submitted'),
  disjointInputs: new Set(snapshot.operations.flatMap(row => row.plan.inputs.map(input => input.txid + ':' + input.vout))).size,
  exactOrdinaryChange: ordinary?.plan.outputs[1]?.script === changeScript };
}
async function historySummary() {
 const snapshot = await state(), history = (snapshot.history ?? []).flatMap(page => page.operations);
 const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(snapshot.history ?? [])));
 const historyDigest = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
 return { schema: snapshot.schema, historyRows: history.length, historyDigest,
  retainedSigned: history.filter(row => row.attempted && row.wire && row.state === 'Submitted').length,
  active: snapshot.operations.length,
  held: [...snapshot.operations, ...history].filter(row => row.state !== 'ReleasedBeforeIntent').length };
}
async function summary() { const s = await state(); return { operations: s.operations.length, held: s.operations.filter(o => o.state !== 'ReleasedBeforeIntent').length, intents: s.operations.filter(o => o.attempted).length, unknown: s.operations.some(o => o.state === 'Unknown'), submitted: s.operations.some(o => o.state === 'Submitted'), posts, observedIntent }; }
async function migrate() { const lease = await owner.beginLtcSpend(wallet); try {
 const result = await sweepLegacyBtcLtc('ltc', wallet, storage, { ltcSpend: lease, async authorize() { }, assertActive() { owner.assertUnlockedWallet(wallet); } });
 return { ok: result.status === 'swept', posts, observedIntent };
}
finally {
 await lease.close();
} }
async function bookReserve() { const book = new UtxoAddressBook(storage, wallet.fingerprint, 'ltc'); return book.reserveChange(); }
async function wrongLease() { try {
 await sweepLegacyBtcLtc('ltc', wallet, storage, { async authorize() { }, assertActive() { } });
 return false;
}
catch {
 return posts === 0;
} }
async function beginLegacy() { let entered; const ready = new Promise(resolve => { entered = resolve; }); pendingLegacy = () => { pendingLegacy = undefined; entered(true); }; const work = spend({ fresh: false }); await ready; globalThis.legacyResult = work; return true; }
async function releaseScan() { releaseLegacy?.(); return globalThis.legacyResult; }
async function enrollmentRequired(value) { await storage.set(ltcLedgerLatchKey(wallet.fingerprint), value); const result = await spend(); return !result.ok && posts === 0; }
globalThis.ledgerFixture = {
 async startDelayedError() { const lease = await owner.beginLtcSpend(wallet); delayedFault = 1; pendingSpend = lease.reserve(createLtcSpendPlan({ inputs: [{ txid: candidate, vout: 0, value: 100000, ownerAddress: wallet.addresses.ltc }], destination: wallet.addresses.ltc, amount: 99000, fee: 1000, feeRate: 2 })).then(() => ({ ok: true, posts }), () => ({ ok: false, posts })); while (!faultReady)
  await new Promise(resolve => setTimeout(resolve, 0)); const first = lease.close(), second = lease.close(); pendingClose = first.then(() => { closeDone = true; }); return { same: first === second, closed: closeDone }; },
 errorPending() { return faultReady; },
 async finishDelayedError() { faultRelease(); const result = await pendingSpend; await pendingClose; return { ...result, closed: closeDone }; },
 queueInstaller() { installerWork = owner.installLtcSpendLedger(wallet).catch(() => { }).finally(() => { installerDone = true; }); return true; },
 installerDone() { return installerDone; },
 async finishInstaller() { await installerWork; return installerDone; },
 async bookSweepFailure(cause) { bookFailure = cause; const result = await spend({fresh:true,sweep:true,mnemonic:true}); return {...result,signs}; },
 async postGrantSetupFailure() {
  const request = navigator.locks.request.bind(navigator.locks), entropy = crypto.getRandomValues.bind(crypto);
  let granted = false, refused = false;
  navigator.locks.request = (name, options, callback) => request(name, options, grant => {if(options.mode==='shared')granted=true;return callback(grant);});
  crypto.getRandomValues = value => {if(granted)throw new DOMException('fixture entropy refusal','OperationError');return entropy(value);};
  try { await owner.beginLtcSpend(wallet); } catch { refused=true; }
  finally { navigator.locks.request=request;crypto.getRandomValues=entropy; }
  return {granted,refused};
 },
 async rawBookRepairRefused() {
  const core = await import('./packages/core/src/index');
  const module = await import('./packages/core/src/utxo-addressbook');
  const key='smirk:utxo-addressbook:v1:'+wallet.fingerprint+':ltc';
  await storage.remove(key);
  let refused=true;
  for(const permit of [undefined,{}, {storage,fingerprint:wallet.fingerprint}]) {
   try {await prepareLtcBookInstallation(storage,wallet.fingerprint,permit);refused=false;}catch{}
  }
  const absent=!(await storage.readPresence(key)).present;
  const oldExports=['GAP_LIMIT','ENABLE_BTCLTC_FRESH_ADDRS_DEFAULT','btcLtcFreshAddrsEnabled','GapLimitError','UtxoAddressBook',
   'bip84MasterPath','utxoAddressAt','buildUtxoScanRefs','parseBip84MasterPath','recordUtxoActivity']
   .every(key=>Object.hasOwn(core,key)&&core[key]===module[key]);
  const barrelAbsent=['prepareLtcBookInstallation','snapshotLtcBookForBackup'].every(key=>!Object.hasOwn(core,key));
  return {refused,absent,barrelAbsent,oldExports};
 },
 async checkIndependentChange() {
  const snapshot = await state();
  const rows = snapshot.operations.filter(row => row.plan.outputs.length >= 2 && row.attempted);
  const network = spendAsset === 'btc' ? undefined : { bech32:'ltc', pubKeyHash:48, scriptHash:50, wif:176 };
  const scripts = [0, 1].map(i => Array.from(OutScript.encode(Address(network).decode(utxoAddressAt(spendAsset, wallet.keys[spendAsset].accountXpub, 1, i))), byte => byte.toString(16).padStart(2,'0')).join(''));
  const book = await new UtxoAddressBook(storage, wallet.fingerprint, spendAsset).read();
  return { rows: rows.length, distinctInputs: new Set(rows.flatMap(row => row.plan.inputs.map(input => input.txid + ':' + input.vout))).size,
    providerDeposit: rows.some(row => row.plan.outputs.length === 3 && row.plan.outputs[2].script.startsWith('6a')),
    exactScripts: rows.length === scripts.length && scripts.every(script => rows.some(row => row.plan.outputs[1].script === script)), next: book.changeNext };
 },
 boot, install, spend, tip, reserve, summary, seedPagedHistory, seedRetainedNativeLocks, nativeHoldSummary, historySummary, migrate, bookReserve, storageBoundary, unsupportedInstallations, wrongLease, beginLegacy, releaseScan, enrollmentRequired,
 fault(mode, remaining) { fault = { mode, remaining }; return true; },
 counts() { return { posts, signs, observedIntent, ledgerRequests, ledgerGrants, heldInputObserved, tipDrafts, tipAttachments, tipCancels }; },
 publicFeeFacts(method) { return {destination:method==='tip'?tipDestination:wallet.addresses[spendAsset],amountAtomic:'80000',inputAtomic:'100000'}; },
 armBroadcast() { holdBroadcast = true; return true; },
 broadcastPending() { return broadcastReady; },
 cancelQueuedPayment() { queuedPayment?.abort(); },
 releaseBroadcastGate() { releaseBroadcast?.(); return true; },
 async forgetDisplay() { await storage.remove('smirk_session_v1'); return true; },
 async stale() { const lease = await owner.beginLtcSpend(wallet); api.setBaseUrl('https://other-fixture.invalid'); api.setBaseUrl('https://public-fixture.invalid/api/v1'); try {
  lease.assertCurrent();
  return false;
 }
 catch {
  return true;
 }
 finally {
  await lease.close();
 } },
 async holdAndInstall() { const lease = await owner.beginLtcSpend(wallet); globalThis.installDone = false; const installer = owner.installLtcSpendLedger(wallet).then(() => { installed = true; globalThis.installDone = true; }); const book = new UtxoAddressBook(storage, wallet.fingerprint, 'ltc', lease); const index = await book.reserveChange(); await lease.close(); await installer; return { index, installed: globalThis.installDone }; }
};
`;
let server: Server, base: string;
const bundles = new Map<string, string | Uint8Array>();
test.beforeAll(async () => {
  const source = await readFile(ledgerPath, 'utf8');
  const tree = ts.createSourceFile(ledgerPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const initializers: ts.Expression[] = [];
  function visit(node: ts.Node) { if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'LTC_SPEND_LEDGER_INSTALLATION_ENABLED' && node.initializer)
    initializers.push(node.initializer); ts.forEachChild(node, visit); }
  visit(tree);
  if (initializers.length !== 1 || ![ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.TrueKeyword].includes(initializers[0]!.kind))
    throw new Error('Fixture requires one literal installation initializer');
  const initializer = initializers[0]!;
  const closed = source.slice(0, initializer.getStart(tree)) + 'false' + source.slice(initializer.end);
  const activated = source.slice(0, initializer.getStart(tree)) + 'true' + source.slice(initializer.end);
  const pins = [];
  for (const [name, input] of [['closed', closed], ['synthetic-activated', activated]] as const) {
    const result = await build({ stdin: { contents: fixture, resolveDir: root, loader: 'ts' }, write: false, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', alias: {
      '@smirk/core/internal/wallet-authority': resolve(root, 'packages/core/src/internal/wallet-authority.ts'),
      '@smirk/core/internal/send-broadcast-checkpoint': resolve(root, 'packages/core/src/payments/send-broadcast-checkpoint.ts'),
      ...Object.fromEntries(['core', 'assets', 'wasm', 'ui', 'dapp-browser']
        .map(name => [`@smirk/${name}`, resolve(root, `packages/${name}/src/index.ts`)])),
    }, plugins: [closedPrivateNativeModule(root), { name: 'fixed-installation-fixture', setup(builder) { builder.onLoad({ filter: /utxo-spend-ledger\.ts$/ }, async (args) => { if (resolve(args.path) !== ledgerPath)
            throw new Error('Unexpected ledger input'); return { contents: input, loader: 'ts' }; }); } }] });
    const code = result.outputFiles[0]!.text;
    bundles.set(`/${name}.js`, code);
    pins.push({ kind: name, originalSourceSha256: hash(source), fixtureSourceSha256: hash(input), artifactSha256: hash(code), initializer: { start: initializer.getStart(tree), end: initializer.end }, activation: name === 'synthetic-activated' });
  }
  if (await readFile(ledgerPath, 'utf8') !== source)
    throw new Error('Product source changed during fixture build');
  bundles.set('/wallet.wasm', await readFile(resolve(root, 'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm')));
  if (process.env.LTC_LEDGER_FIXTURE_EVIDENCE_DIR) {
    await mkdir(process.env.LTC_LEDGER_FIXTURE_EVIDENCE_DIR, { recursive: true });
    await writeFile(resolve(process.env.LTC_LEDGER_FIXTURE_EVIDENCE_DIR, `fixture-provenance-${test.info().project.name}.json`), JSON.stringify({ syntheticOnly: true, pins }, null, 2));
  }
  server = createServer((req, res) => { const content = bundles.get(req.url ?? ''); if (content) {
    res.setHeader('content-type', req.url?.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
    res.end(content);
  }
  else {
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><title>Fundless LTC storage fixture</title>');
  } });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Fixture server unavailable');
  base = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => {
  if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});
async function call<T = unknown>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  noteStep(method === 'boot' ? 'ledger wallet boot' : method === 'spend' ? 'ledger send action'
    : method === 'tip' ? 'ledger tip funding' : method === 'releaseScan' ? 'ledger legacy send completion' : 'ledger fixture operation');
  return page.evaluate(async ({ method, args }) => { const fixture = (window as unknown as {
    ledgerFixture: Record<string, (...args: unknown[]) => unknown>;
  }).ledgerFixture; return await fixture[method]!(...args); }, { method, args }) as Promise<T>;
}
const feeReviews = new WeakMap<Page, number>();
/** Explicit synthetic owner decision through the actual self-mounted product dialog. */
async function feeCall<T = unknown>(page: Page, method: string, decision: 'continue' | 'cancel', args: unknown[] = [], beforeDecision?: () => Promise<void>): Promise<T> {
  if (!['spend', 'tip', 'releaseScan'].includes(method)) throw new Error('Unreviewed fixture payment entry');
  await page.bringToFront();
  let done = false, value: T | undefined, failure: unknown;
  const pending = call<T>(page, method, ...args).then(result => { value = result; done = true; }, error => { failure = error; done = true; });
  try {
    const dialog = page.getByTestId('action-dialog');
    await expect.poll(async () => done || await dialog.isVisible(), { timeout: 30000, message: 'Ledger action must complete or request real fee consent' }).toBe(true);
    if (!done) {
      noteStep('ledger exact fee confirmation');
      await page.bringToFront();
      expect(await page.evaluate(() => document.visibilityState === 'visible')).toBe(true);
      const facts = await page.evaluate(method => (window as any).ledgerFixture.publicFeeFacts(method), method);
      // Only booleans leave this check; no address or displayed payment facts enter diagnostics.
      const exact = await dialog.locator('#action-dialog-message').evaluate((node, facts) => {
        const text = node.textContent ?? '';
        const amounts = [...text.matchAll(/(?:^|\n)[^\n]*?([0-9][0-9.,]*) (?:LTC|BTC)(?=\s|$)/g)].map(match => match[1]!);
        const atomic = (text: string) => { const parts = text.replaceAll(',', '').split('.'); return parts.length <= 2 && (parts[1]?.length ?? 0) <= 8 ? BigInt(parts[0]!) * 100000000n + BigInt((parts[1] ?? '').padEnd(8, '0')) : -1n; };
        return typeof facts.destination === 'string' && text.includes(facts.destination) && amounts.length === 3
          && atomic(amounts[0]!) === BigInt(facts.amountAtomic) && atomic(amounts[1]!) > 0n
          && atomic(amounts[2]!) === atomic(amounts[0]!) + atomic(amounts[1]!) && atomic(amounts[2]!) <= BigInt(facts.inputAtomic);
      }, facts);
      expect(exact).toBe(true);
      expect(await page.getByTestId('action-dialog-continue').count()).toBe(1);
      expect(await page.getByTestId('action-dialog-cancel').count()).toBe(1);
      await beforeDecision?.();
      await page.getByTestId('action-dialog-' + decision).click();
      feeReviews.set(page, (feeReviews.get(page) ?? 0) + 1);
    }
    await pending;
    if (failure) throw failure;
    return value as T;
  } catch (error) {
    // This fixture owns the page. Retire its pending evaluation before another operation.
    if (!done) { await page.close(); await pending; }
    throw error;
  }
}
function approvedCall<T = unknown>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return feeCall<T>(page, method, 'continue', args);
}
/** Only module initialization runs here; wallet boot follows successful readiness. */
async function loadModule(page: Page, url: string) {
  noteStep('ledger module startup');
  let rejectFailure!: (error: Error) => void;
  const failed = new Promise<never>((_, reject) => { rejectFailure = reject; });
  const onError = (error: Error) => rejectFailure(error);
  page.on('pageerror', onError);
  try {
    await Promise.race([failed, (async () => {
      await page.addScriptTag({ type: 'module', url });
      await page.waitForFunction(() => Object.hasOwn(window, 'ledgerFixture'));
    })()]);
  } catch (error) {
    // Static labels keep the actual pre-boot class visible in the private report.
    const kind = error instanceof Error ? error.name : '';
    noteStep(kind === 'ReferenceError' ? 'ledger module reference error'
      : kind === 'TypeError' ? 'ledger module type error'
      : kind === 'SyntaxError' ? 'ledger module syntax error' : 'ledger module startup refusal');
    throw error;
  } finally {
    page.off('pageerror', onError);
  }
}
async function load(page: Page, password: string, create: boolean, closed = false, asset: 'btc' | 'ltc' = 'ltc') {
  await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.goto(base);
  await loadModule(page, `${base}/${closed ? 'closed' : 'synthetic-activated'}.js`);
  expect(await call(page, 'boot', password, create, asset)).toBe(true);
}
test('module initialization preserves the underlying failure before boot and removes its listener', async ({ page }) => {
  const message = 'Public synthetic module initialization refusal';
  await page.route(`${base}/startup-refusal.js`, route => route.fulfill({ contentType: 'text/javascript',
    body: `throw new ReferenceError(${JSON.stringify(message)});` }));
  await page.goto(base);
  const listeners = getEventListeners(page as unknown as EventEmitter, 'pageerror');
  let caught: Error | undefined;
  try { await loadModule(page, `${base}/startup-refusal.js`); }
  catch (error) { caught = error as Error; }
  expect(caught?.name).toBe('ReferenceError');
  expect(caught?.message).toBe(message);
  expect(getEventListeners(page as unknown as EventEmitter, 'pageerror')).toEqual(listeners);
  expect(await page.evaluate(() => Object.hasOwn(window, 'ledgerFixture'))).toBe(false);
});
test('successful module readiness removes its pre-boot failure listener', async ({ page }) => {
  await page.goto(base);
  const listeners = getEventListeners(page as unknown as EventEmitter, 'pageerror');
  await loadModule(page, `${base}/closed.js`);
  expect(getEventListeners(page as unknown as EventEmitter, 'pageerror')).toEqual(listeners);
  expect(await page.evaluate(() => Object.hasOwn(window, 'ledgerFixture'))).toBe(true);
});
test('the shared storage host commits atomically and unsupported custodians cannot enroll', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true);
  expect(await call(page, 'storageBoundary')).toMatchObject({ nullPresent: true, undefinedPresent: true, defaultsPreserved: true, allOwnKeys: true, committedBeforeResolve: true, aborted: true, atomicAbort: true });
  expect(await call(page, 'unsupportedInstallations')).toBe(true);
});
test('unmodified installer is closed and never-enrolled common sends preserve legacy behavior', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true, true);
  expect(await call(page, 'install')).toBe(false);
  expect(await approvedCall(page, 'spend')).toMatchObject({ ok: true, posts: 1 });
});
test('actual fee consent can cancel before native signing and broadcast', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true);
  expect(await call(page, 'install')).toBe(true);
  const canceled = await feeCall<{ok:boolean;posts:number}>(page, 'spend', 'cancel', [], async () => {
    expect(await call(page, 'counts')).toMatchObject({signs:0,posts:0});
  });
  expect(canceled).toMatchObject({ok:false,posts:0});
  expect(feeReviews.get(page)).toBe(1);
  expect(await call(page, 'counts')).toMatchObject({signs:0,posts:0});
  expect(await call(page, 'summary')).toMatchObject({operations:0,held:0});
  expect(await page.getByTestId('action-dialog').count()).toBe(0);
});
test('tip funding reviews the real fee dialog and records intent before broadcast', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true);
  expect(await call(page, 'install')).toBe(true);
  expect(await approvedCall(page, 'tip')).toMatchObject({ok:true,posts:1,observedIntent:true});
  expect(feeReviews.get(page)).toBe(1);
  expect(await call(page, 'counts')).toMatchObject({ledgerRequests:1,ledgerGrants:1,signs:1,tipDrafts:1,tipAttachments:1,tipCancels:0});
});
test('two windows share held inputs, disjoint spends proceed and reload never rebroadcasts', async ({ page, context }) => {
  const password = randomBytes(24).toString('hex');
  await load(page, password, true);
  expect(await call(page, 'install')).toBe(true);
  const second = await context.newPage();
  await load(second, password, false);
  expect(await call(page, 'armBroadcast')).toBe(true);
  const sending = approvedCall<{ok: boolean}>(page, 'spend');
  await expect.poll(() => call(page, 'broadcastPending')).toBe(true);
  const tipping = approvedCall<{ok: boolean; posts: number}>(second, 'tip');
  await expect.poll(async () => (await call<{ledgerRequests: number; tipDrafts: number}>(second, 'counts')).ledgerRequests).toBeGreaterThan(0);
  expect(await call<{tipDrafts: number}>(second, 'counts')).toMatchObject({tipDrafts:1});
  expect(await call(page, 'releaseBroadcastGate')).toBe(true);
  const [sent, tipped] = await Promise.all([sending, tipping]);
  expect(sent.ok).toBe(true);
  expect(tipped).toMatchObject({ok:false,posts:0});
  expect(await call(second, 'counts')).toMatchObject({ledgerRequests:1,ledgerGrants:1,heldInputObserved:true,signs:0,tipDrafts:1,tipCancels:1,tipAttachments:0});
  expect(feeReviews.get(page)).toBe(1); expect(feeReviews.get(second) ?? 0).toBe(0);
  expect(await call(page, 'summary')).toMatchObject({ held: 1, intents: 1, submitted: true });
  const disjoint = await approvedCall<{
    ok: boolean;
    refusal: string;
    observedIntent: boolean;
  }>(second, 'spend', { candidate: '22'.repeat(32), memo: true });
  expect(disjoint.ok, disjoint.refusal).toBe(true);
  expect(disjoint.observedIntent).toBe(true);
  await page.reload();
  await loadModule(page, `${base}/synthetic-activated.js`);
  await call(page, 'boot', password, false);
  expect(await call(page, 'counts')).toMatchObject({ posts: 0 });
  expect(await approvedCall(page, 'spend')).toMatchObject({ ok: false, posts: 0 });
});
test('paged history survives real IndexedDB mutation, another window and reload without forgetting spent inputs', async ({ page, context }) => {
  const password = randomBytes(24).toString('hex');
  await load(page, password, true);
  expect(await call(page, 'install')).toBe(true);
  expect(await approvedCall(page, 'spend')).toMatchObject({ ok: true, posts: 1 });
  const seeded = await call<{ schema: number; historyRows: number; retainedSigned: number; historyDigest: string }>(page, 'seedPagedHistory');
  expect(seeded.schema).toBe(2);
  expect(seeded.historyRows).toBeGreaterThan(2048);
  expect(seeded.retainedSigned).toBe(1);
  const second = await context.newPage();
  await load(second, password, false);
  expect(await approvedCall(second, 'spend')).toMatchObject({ ok: false, posts: 0 });
  expect(await approvedCall(second, 'spend', { candidate: '22'.repeat(32), memo: true })).toMatchObject({ ok: true, posts: 1 });
  expect(await call(second, 'historySummary')).toMatchObject({ schema: 2, historyRows: seeded.historyRows, historyDigest: seeded.historyDigest,
    retainedSigned: 1, active: 1, held: 2 });
  await second.reload();
  await loadModule(second, `${base}/synthetic-activated.js`);
  expect(await call(second, 'boot', password, false)).toBe(true);
  expect(await call(second, 'counts')).toMatchObject({ posts: 0 });
  expect(await approvedCall(second, 'spend')).toMatchObject({ ok: false, posts: 0 });
  expect(await call(second, 'historySummary')).toMatchObject({ schema: 2, historyRows: seeded.historyRows, historyDigest: seeded.historyDigest,
    retainedSigned: 1, active: 1, held: 2 });
});
for (const [phase, mode, remaining, intents, posts] of [['reservation commit', 'readwrite', 2, 0, 0], ['intent commit', 'readwrite', 3, 1, 0], ['intent readback', 'readonly', 4, 1, 0], ['outcome commit', 'readwrite', 4, 1, 1]] as const) {
  test(`lost ${phase} acknowledgement retains committed holds and refuses unsafe continuation`, async ({ page }) => {
    await load(page, randomBytes(24).toString('hex'), true);
    expect(await call(page, 'install')).toBe(true);
    await call(page, 'fault', mode, remaining);
    expect(await approvedCall(page, 'spend')).toMatchObject({ ok: false, posts });
    expect(await call(page, 'summary')).toMatchObject({ held: 1, intents });
    await call(page, 'forgetDisplay');
    expect(await approvedCall(page, 'spend')).toMatchObject({ ok: false, posts });
  });
}
test('uncertain POST remains held; a positive pre-intent cancellation releases only unsigned work', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true);
  expect(await call(page, 'install')).toBe(true);
  expect(await call(page, 'reserve', true)).toBe(true);
  expect(await approvedCall(page, 'spend', { response: 'throw' })).toMatchObject({ ok: false, posts: 1, observedIntent: true });
  expect(await call(page, 'summary')).toMatchObject({ held: 1, intents: 1, unknown: true });
  expect(await approvedCall(page, 'spend')).toMatchObject({ ok: false, posts: 1 });
});
test('migration uses exact intent and rejects a missing custody lease', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true);
  expect(await call(page, 'install')).toBe(true);
  expect(await call(page, 'wrongLease')).toBe(true);
  expect(await call(page, 'migrate')).toMatchObject({ ok: true, posts: 1, observedIntent: true });
});
test('fresh indices are monotonic across windows and a queued installer cannot deadlock the held profile lease', async ({ page, context }) => {
  const password = randomBytes(24).toString('hex');
  await load(page, password, true);
  noteStep('ledger held lease installation');
  expect(await call(page, 'holdAndInstall')).toMatchObject({ index: 0, installed: true });
  const second = await context.newPage();
  await load(second, password, false);
  noteStep('ledger concurrent change reservations');
  const indices = await Promise.all([call<number>(page, 'bookReserve'), call<number>(second, 'bookReserve')]);
  expect(new Set(indices).size).toBe(indices.length);
  expect(indices.every(index => index > 0)).toBe(true);
  noteStep('ledger fresh change send');
  expect(await approvedCall(page, 'spend', { fresh: true })).toMatchObject({ ok: true, posts: 1, observedIntent: true });
  noteStep('ledger final change advancement');
  expect(await call(page, 'bookReserve')).toBeGreaterThan(Math.max(...indices) + 1);
});
test('client A-to-B-to-A invalidates original authority and absent required locks refuse', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true);
  expect(await call(page, 'install')).toBe(true);
  expect(await call(page, 'stale')).toBe(true);
  await page.evaluate(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
  expect(await approvedCall(page, 'spend')).toMatchObject({ ok: false, posts: 0 });
});
test('synthetic transaction error ordering retains the profile lease until actual abort', async ({ page, context }) => {
  const password = randomBytes(24).toString('hex');
  await load(page, password, true);
  expect(await call(page, 'install')).toBe(true);
  const second = await context.newPage();
  await load(second, password, false);
  expect(await call(page, 'startDelayedError')).toMatchObject({ same: true, closed: false });
  await expect.poll(() => call(page, 'errorPending')).toBe(true);
  expect(await call(second, 'queueInstaller')).toBe(true);
  expect(await call(second, 'installerDone')).toBe(false);
  expect(await call(page, 'finishDelayedError')).toMatchObject({ ok: false, posts: 0, closed: true });
  expect(await call(second, 'finishInstaller')).toBe(true);
});
test('required strict durability cannot fall back to a relaxed transaction', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true);
  expect(await call(page, 'install')).toBe(true);
  await page.evaluate(() => Object.defineProperty(IDBTransaction.prototype, 'durability', { configurable: true, get: () => 'relaxed' }));
  expect(await approvedCall(page, 'spend')).toMatchObject({ ok: false, posts: 0 });
});

test('existing Rust and scoped signers preserve nonpalindromic displayed input txids', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true); expect(await call(page, 'install')).toBe(true);
  const candidate = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, '0')).join('');
  expect(await approvedCall(page, 'spend', { candidate, mnemonic: true })).toMatchObject({ ok: true, observedIntent: true });
  const scoped = Array.from({ length: 32 }, (_, index) => (index + 32).toString(16).padStart(2, '0')).join('');
  expect(await approvedCall(page, 'spend', { candidate: scoped })).toMatchObject({ ok: true, observedIntent: true });
});

for (const cause of ['corrupt', 'write', 'readback'] as const) {
  test(`enrolled fresh sweep refuses ${cause} activity-book failure before signing or POST`, async ({ page }) => {
    await load(page, randomBytes(24).toString('hex'), true); expect(await call(page, 'install')).toBe(true);
    expect(await call(page, 'bookSweepFailure', cause)).toMatchObject({ ok: false, signs: 0, posts: 0 });
    expect(await call(page, 'summary')).toMatchObject({ operations: 0, posts: 0 });
  });
}
test('post-grant synchronous setup failure releases the profile transition for installation', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true);
  expect(await call(page, 'postGrantSetupFailure')).toMatchObject({ granted: true, refused: true });
  expect(await call(page, 'install')).toBe(true);
});
test('raw labels cannot repair a missing enrolled book and the installer helper stays off the public barrel', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true); expect(await call(page, 'install')).toBe(true);
  expect(await call(page, 'rawBookRepairRefused')).toMatchObject({ refused: true, absent: true, barrelAbsent: true, oldExports: true });
  expect(await approvedCall(page, 'spend', {fresh:true,sweep:true})).toMatchObject({ ok: false, posts: 0 });
});

test('actual common legacy send drains before the queued exclusive installer', async ({ page, context }) => {
  const password = randomBytes(24).toString('hex');
  await load(page, password, true);
  const second = await context.newPage();
  await load(second, password, false);
  expect(await call(page, 'beginLegacy')).toBe(true);
  expect(await call(page, 'counts')).toMatchObject({ posts: 0 });
  expect(await call(second, 'queueInstaller')).toBe(true);
  await expect.poll(() => second.evaluate(async () => {
    const snapshot = await navigator.locks.query();
    return snapshot.pending?.some(lock => lock.name === 'smirk-wallet-ltc-spend-profile-transition-v1' && lock.mode === 'exclusive') === true;
  })).toBe(true);
  expect(await call(second, 'installerDone')).toBe(false);
  expect(await approvedCall(page, 'releaseScan')).toMatchObject({ ok: true, posts: 1 });
  expect(await call(second, 'finishInstaller')).toBe(true);
  expect(await second.evaluate(async () => Object.entries(await chrome.storage.local.get(null))
    .some(([key, value]) => key.startsWith('smirk_ltc_spend_required_v1:') && value.state === 'Enrolled'))).toBe(true);
});


for (const asset of ['btc', 'ltc'] as const) test(`enrolled ${asset} send and provider swap share inputs and retain distinct rotated change after restart`, async ({ page, context }) => {
  const password = randomBytes(24).toString('hex');
  const secondary = 'bb'.repeat(32);
  await load(page, password, true, false, asset);
  expect(await call(page, 'install')).toBe(true);
  const second = await context.newPage();
  await load(second, password, false, false, asset);
  await call(page, 'armBroadcast');
  // Keep an uncertain first POST held on one asset. A lost reply must protect
  // its exact input and change address just as a positive acknowledgement does.
  const first = approvedCall(page, 'spend', { fresh: true, secondary, ...(asset === 'ltc' ? { response: 'throw' } : {}) });
  await expect.poll(() => call(page, 'broadcastPending')).toBe(true);
  let other;
  const waitingForOwner = () => second.evaluate(async () => (await navigator.locks.query()).pending?.some(lock =>
    lock.name.startsWith('smirk-ltc-ledger-owner:') && lock.mode === 'exclusive'));
  try {
    const canceled = approvedCall(second, 'spend', { fresh: true, secondary, cancelable: true });
    await expect.poll(waitingForOwner).toBe(true);
    await call(second, 'cancelQueuedPayment');
    expect(await canceled).toMatchObject({ ok: false, posts: 0 });
    expect(await call(second, 'counts')).toMatchObject({ ledgerGrants: 0 });
    other = approvedCall(second, 'spend', { fresh: true, secondary, memo: true });
    await expect.poll(waitingForOwner).toBe(true);
  } finally {
    await call(page, 'releaseBroadcastGate');
  }
  expect(await first).toMatchObject({ ok: asset === 'btc', posts: 1, observedIntent: true, submissionUnknown: asset === 'ltc' });
  expect(await other).toMatchObject({ ok: true, posts: 1, observedIntent: true });
  await page.close();
  await second.close();
  const restarted = await context.newPage();
  await load(restarted, password, false, false, asset);
  expect(await call(restarted, 'checkIndependentChange')).toEqual({
    rows: 2, distinctInputs: 2, exactScripts: true, providerDeposit: true, next: 2,
  });
  expect(await approvedCall(restarted, 'spend', { fresh: true, secondary })).toMatchObject({ ok: false, posts: 0 });
});


for (const asset of ['btc', 'ltc'] as const) test(`two retained ${asset} native locks stay held across restart and an ordinary send uses only its own input`, async ({ page, context }) => {
  const password = randomBytes(24).toString('hex');
  const primary = '11'.repeat(32), secondary = 'bb'.repeat(32);
  await load(page, password, true, false, asset);
  expect(await call(page, 'install')).toBe(true);
  expect(await call(page, 'seedRetainedNativeLocks', [primary, secondary])).toBe(true);
  await page.close();
  const restarted = await context.newPage();
  await load(restarted, password, false, false, asset);
  expect(await approvedCall(restarted, 'spend', { fresh: true, secondary })).toMatchObject({ ok: false, posts: 0 });
  expect(await approvedCall(restarted, 'spend', { fresh: true, secondary, tertiary: 'cc'.repeat(32) })).toMatchObject({ ok: true, posts: 1 });
  expect(await call(restarted, 'nativeHoldSummary')).toEqual({
    nativeLocks: 2, bothNativeSubmitted: true, disjointInputs: 3, exactOrdinaryChange: true,
  });
});
