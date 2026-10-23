/** Fundless source fixture. Installation is transformed only in this isolated bundle. */
import { test } from '../fixtures/private-test';
import { noteStep } from '../fixtures/failure-context';
import { expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import ts from 'typescript';
import { createHash, randomBytes } from 'node:crypto';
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
import { Transaction } from '@scure/btc-signer';
import { initialize, bitcoin } from './packages/wasm/src/index';
import { api } from './packages/core/src/api';
import { chainProviders } from './packages/core/src/chain/registry';
import { SmirkUtxoProvider } from './packages/core/src/chain/smirk-backend';
import { createLtcSpendPlan, ltcLedgerLatchKey, LTC_LEDGER_DB } from './packages/core/src/payments/utxo-spend-ledger';
import { UtxoAddressBook, prepareLtcBookInstallation } from './packages/core/src/utxo-addressbook';
// This fixture models the shared asynchronous Chrome/Tauri storage host.
const PLATFORM_DB = 'smirk-ltc-fixture-platform-storage-v1';
let platformDatabase;
async function platformDb() {
 if (!platformDatabase) platformDatabase = new Promise((resolve, reject) => {
  const request = indexedDB.open(PLATFORM_DB, 1);
  let refused = false;
  request.onupgradeneeded = () => { if (refused) request.transaction.abort(); else request.result.createObjectStore('values'); };
  request.onerror = () => { refused = true; reject(new Error('fixture platform open refused')); };
  request.onblocked = () => { refused = true; reject(new Error('fixture platform open blocked')); };
  request.onsuccess = () => { const database = request.result; if (refused) { database.close(); return; } database.onversionchange = () => database.close(); resolve(database); };
 });
 return platformDatabase;
}
async function platformTransaction(mode, work) {
 const database = await platformDb();
 return new Promise((resolve, reject) => {
  const tx = database.transaction('values', mode);
  let result, cause;
  tx.onerror = () => { cause = new Error('fixture platform request refused'); };
  tx.onabort = () => reject(cause ?? new Error('fixture platform transaction aborted'));
  tx.oncomplete = () => cause ? reject(cause) : resolve(result?.());
  try { result = work(tx.objectStore('values')); }
  catch (error) { cause = error; tx.abort(); }
 });
}
const area = {
 async get(keys) {
  return platformTransaction('readonly', store => {
   const values = new Map();
   const request = store.openCursor();
   request.onsuccess = () => { const cursor = request.result; if (cursor) { values.set(cursor.key, cursor.value.value); cursor.continue(); } };
   return () => {
    const names = keys === undefined || keys === null ? [...values.keys()] : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
    return Object.fromEntries(names.filter(key => values.has(key) || (keys && !Array.isArray(keys) && typeof keys === 'object'))
     .map(key => [key, values.has(key) ? values.get(key) : keys[key]]));
   };
  });
 },
 async set(items) {
  await platformTransaction('readwrite', store => { for (const [key, value] of Object.entries(items)) store.put({ value }, key); });
 },
 async remove(keys) {
  await platformTransaction('readwrite', store => { for (const key of typeof keys === 'string' ? [keys] : keys) store.delete(key); });
 }
};
async function storageBoundary() {
 const first = 'public-fixture-storage-null', second = 'public-fixture-storage-undefined';
 const database = await platformDb(), original = database.transaction.bind(database);
 let complete = false;
 database.transaction = (...args) => { const tx = original(...args); tx.addEventListener('complete', () => { complete = true; }); return tx; };
 try { await area.set({ [first]: null, [second]: undefined }); }
 finally { database.transaction = original; }
 const committedBeforeResolve = complete;
 const own = await area.get([first, second]);
 const defaults = await area.get({ [first]: 'public-default', 'public-fixture-storage-absent': 'public-default' });
 const all = await area.get(null);
 let aborted = false;
 try { await area.set({ 'public-fixture-abort-first': true, 'public-fixture-abort-second': () => {} }); }
 catch { aborted = true; }
 const afterAbort = await area.get(['public-fixture-abort-first', 'public-fixture-abort-second']);
 await area.remove([first, second]);
 return { nullPresent: Object.hasOwn(own, first) && own[first] === null,
  undefinedPresent: Object.hasOwn(own, second) && own[second] === undefined,
  defaultsPreserved: defaults[first] === null && defaults['public-fixture-storage-absent'] === 'public-default',
  allOwnKeys: Object.hasOwn(all, first) && Object.hasOwn(all, second),
  committedBeforeResolve, aborted, atomicAbort: Object.keys(afterAbort).length === 0 };
}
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
let signs = 0, bookFailure, bookReads = 0;
const originalSign = bitcoin.signPsbt;
bitcoin.signPsbt = (...args) => { signs++; return originalSign(...args); };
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
 const codec = await owner.captureLtcLedgerCodec(wallet);
 const db = await new Promise((resolve, reject) => { const q = indexedDB.open(LTC_LEDGER_DB, 1); q.onsuccess = () => resolve(q.result); q.onerror = () => reject(new Error('fixture database read')); });
 try {
  const stored = await new Promise((resolve, reject) => { const tx = db.transaction('wallets', 'readonly'), q = tx.objectStore('wallets').get(codec.namespace); q.onsuccess = () => resolve(q.result); q.onerror = () => reject(new Error('fixture record read')); });
  return stored ? codec.open(stored) : undefined;
 }
 finally {
  db.close();
 }
}
async function boot(password, create) {
 await initialize(await (await fetch('/wallet.wasm')).arrayBuffer());
 wallet = create ? await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password }) : await owner.unlock(password);
 await ensureSessionSecrets(wallet);
 installed = (await storage.readPresence(ltcLedgerLatchKey(wallet.fingerprint))).present;
 api.setBaseUrl('https://public-fixture.invalid/api/v1');
 provider = new SmirkUtxoProvider('ltc', api);
 provider.listOutputs = async (address) => { if (pendingLegacy) {
  pendingLegacy();
  await new Promise(resolve => { releaseLegacy = resolve; });
 } return { data: { asset: 'ltc', address, utxos: [{ txid: candidate, vout: 0, value: 100000, height: 1 }] } }; };
 provider.listOutputsMulti = async () => {
  const key = 'smirk:utxo-addressbook:v1:' + wallet.fingerprint + ':ltc';
  if (bookFailure === 'corrupt') await storage.set(key, null);
  if (bookFailure === 'write') {
   const write = storage.set.bind(storage);
   storage.set = async (name, value) => { if (name === key) throw new Error('fixture book write refusal'); return write(name, value); };
  }
  if (bookFailure === 'readback') {
   const read = storage.readPresence.bind(storage);
   storage.readPresence = async name => { if (name === key && ++bookReads === 2) return {present:true,value:null}; return read(name); };
  }
  return {data:{asset:'ltc',utxos:[{txid:candidate,vout:0,value:100000,height:1,address:wallet.addresses.ltc,masterPath:"m/84'/2'/0'/0/0"}]}};
 };
 provider.estimateFee = async () => ({ data: { model: 'rate-estimate', normal: 2 } });
 provider.broadcast = async (wire) => { posts++; if (installed) {
  const s = await state();
  const op = s.operations.find(o => o.wire === wire);
  observedIntent = !!op && op.attempted && op.state === 'ExactBroadcastIntent';
 } if (response === 'throw')
  throw new Error('fixture transport refusal'); const tx = Transaction.fromRaw(Uint8Array.from(wire.match(/../g), b => parseInt(b, 16)), { allowUnknownOutputs: true }); return { data: { asset: 'ltc', txid: response === 'mismatch' ? '44'.repeat(32) : tx.id } }; };
 chainProviders.setUtxo('ltc', provider);
 return true;
}
async function spend(options = {}) {
  if (options.candidate) candidate = options.candidate;
  if (options.response) response = options.response;
  globalThis.__SMIRK_ENABLE_BTCLTC_FRESH_ADDRS__ = options.fresh === true;
  const scoped = wallet.sessionSecrets;
  if (options.mnemonic) delete wallet.sessionSecrets;
  try {
    const result = await send(wallet, { fromAssetId: 'ltc', amountAtomic: 80000n, toAddress: wallet.addresses.ltc, feeRateSatPerVb: 2, sweep: options.sweep === true, ...(options.memo ? { memo: 'public fixture' } : {}) });
    return { ok: result.ok, posts, observedIntent, refusal: result.error?.match(/^LTC spend refused: ([a-z_:]+)$/)?.[1] ?? 'send_refused' };
  } finally { if (options.mnemonic) wallet.sessionSecrets = scoped; }
}
async function tip() {
  const result = await dispatchSocialTip({wallet,senderUserId:'public-fixture-sender',fields:{assetId:'ltc',amountAtomic:80000n,username:'',platform:'telegram',isPublic:true,senderAnonymous:false}});
  return {ok:result.ok,posts,observedIntent};
}
async function install() { try {
 await owner.installLtcSpendLedger(wallet);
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
  const oldExports=Object.keys(module).filter(key=>key!=='prepareLtcBookInstallation').every(key=>core[key]===module[key]);
  return {refused,absent,barrelAbsent:!Object.hasOwn(core,'prepareLtcBookInstallation'),oldExports};
 },
 boot, install, spend, tip, reserve, summary, migrate, bookReserve, storageBoundary, unsupportedInstallations, wrongLease, beginLegacy, releaseScan, enrollmentRequired,
 fault(mode, remaining) { fault = { mode, remaining }; return true; }, counts() { return { posts, observedIntent }; },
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
  if (initializers.length !== 1 || initializers[0]!.kind !== ts.SyntaxKind.FalseKeyword)
    throw new Error('Fixture requires one closed installation initializer');
  const initializer = initializers[0]!;
  const activated = source.slice(0, initializer.getStart(tree)) + 'true' + source.slice(initializer.end);
  const pins = [];
  for (const [name, input] of [['closed', source], ['synthetic-activated', activated]] as const) {
    const result = await build({ stdin: { contents: fixture, resolveDir: root, loader: 'ts' }, write: false, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', alias: Object.fromEntries(['core', 'assets', 'wasm', 'ui', 'dapp-browser'].map(name => [`@smirk/${name}`, resolve(root, `packages/${name}/src/index.ts`)])), plugins: [{ name: 'fixed-installation-fixture', setup(builder) { builder.onLoad({ filter: /utxo-spend-ledger\.ts$/ }, async (args) => { if (resolve(args.path) !== ledgerPath)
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
test.afterAll(async () => { await new Promise<void>(resolve => server?.close(() => resolve())); });
async function call<T = unknown>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(async ({ method, args }) => { const fixture = (window as unknown as {
    ledgerFixture: Record<string, (...args: unknown[]) => unknown>;
  }).ledgerFixture; return await fixture[method]!(...args); }, { method, args }) as Promise<T>;
}
async function load(page: Page, password: string, create: boolean, closed = false) {
  await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.goto(base);
  await page.addScriptTag({ type: 'module', url: `${base}/${closed ? 'closed' : 'synthetic-activated'}.js` });
  await page.waitForFunction(() => Object.hasOwn(window, 'ledgerFixture'));
  expect(await call(page, 'boot', password, create)).toBe(true);
}
test('the shared storage host commits atomically and unsupported custodians cannot enroll', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true);
  expect(await call(page, 'storageBoundary')).toMatchObject({ nullPresent: true, undefinedPresent: true, defaultsPreserved: true, allOwnKeys: true, committedBeforeResolve: true, aborted: true, atomicAbort: true });
  expect(await call(page, 'unsupportedInstallations')).toBe(true);
});
test('unmodified installer is closed and never-enrolled common sends preserve legacy behavior', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true, true);
  expect(await call(page, 'install')).toBe(false);
  expect(await call(page, 'spend')).toMatchObject({ ok: true, posts: 1 });
});
test('two windows share held inputs, disjoint spends proceed and reload never rebroadcasts', async ({ page, context }) => {
  const password = randomBytes(24).toString('hex');
  await load(page, password, true);
  expect(await call(page, 'install')).toBe(true);
  const second = await context.newPage();
  await load(second, password, false);
  const results = await Promise.all([call<{
      ok: boolean;
    }>(page, 'spend'), call<{
      ok: boolean;
    }>(second, 'tip')]);
  expect(results.filter(result => result.ok).length).toBe(1);
  expect(await call(page, 'summary')).toMatchObject({ held: 1, intents: 1, submitted: true });
  const disjoint = await call<{
    ok: boolean;
    refusal: string;
    observedIntent: boolean;
  }>(second, 'spend', { candidate: '22'.repeat(32), memo: true });
  expect(disjoint.ok, disjoint.refusal).toBe(true);
  expect(disjoint.observedIntent).toBe(true);
  await page.reload();
  await page.addScriptTag({ type: 'module', url: `${base}/synthetic-activated.js` });
  await page.waitForFunction(() => Object.hasOwn(window, 'ledgerFixture'));
  await call(page, 'boot', password, false);
  expect(await call(page, 'counts')).toMatchObject({ posts: 0 });
  expect(await call(page, 'spend')).toMatchObject({ ok: false, posts: 0 });
});
for (const [phase, mode, remaining, intents, posts] of [['reservation commit', 'readwrite', 2, 0, 0], ['intent commit', 'readwrite', 3, 1, 0], ['intent readback', 'readonly', 4, 1, 0], ['outcome commit', 'readwrite', 4, 1, 1]] as const) {
  test(`lost ${phase} acknowledgement retains committed holds and refuses unsafe continuation`, async ({ page }) => {
    await load(page, randomBytes(24).toString('hex'), true);
    expect(await call(page, 'install')).toBe(true);
    await call(page, 'fault', mode, remaining);
    expect(await call(page, 'spend')).toMatchObject({ ok: false, posts });
    expect(await call(page, 'summary')).toMatchObject({ held: 1, intents });
    await call(page, 'forgetDisplay');
    expect(await call(page, 'spend')).toMatchObject({ ok: false, posts });
  });
}
test('uncertain POST remains held; a positive pre-intent cancellation releases only unsigned work', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true);
  expect(await call(page, 'install')).toBe(true);
  expect(await call(page, 'reserve', true)).toBe(true);
  expect(await call(page, 'spend', { response: 'throw' })).toMatchObject({ ok: false, posts: 1, observedIntent: true });
  expect(await call(page, 'summary')).toMatchObject({ held: 1, intents: 1, unknown: true });
  expect(await call(page, 'spend')).toMatchObject({ ok: false, posts: 1 });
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
  expect(await call(page, 'spend', { fresh: true })).toMatchObject({ ok: true, posts: 1, observedIntent: true });
  noteStep('ledger final change advancement');
  expect(await call(page, 'bookReserve')).toBeGreaterThan(Math.max(...indices) + 1);
});
test('client A-to-B-to-A invalidates original authority and absent required locks refuse', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true);
  expect(await call(page, 'install')).toBe(true);
  expect(await call(page, 'stale')).toBe(true);
  await page.evaluate(() => Object.defineProperty(navigator, 'locks', { value: undefined }));
  expect(await call(page, 'spend')).toMatchObject({ ok: false, posts: 0 });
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
  expect(await call(page, 'spend')).toMatchObject({ ok: false, posts: 0 });
});

test('existing Rust and scoped signers preserve nonpalindromic displayed input txids', async ({ page }) => {
  await load(page, randomBytes(24).toString('hex'), true); expect(await call(page, 'install')).toBe(true);
  const candidate = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, '0')).join('');
  expect(await call(page, 'spend', { candidate, mnemonic: true })).toMatchObject({ ok: true, observedIntent: true });
  const scoped = Array.from({ length: 32 }, (_, index) => (index + 32).toString(16).padStart(2, '0')).join('');
  expect(await call(page, 'spend', { candidate: scoped })).toMatchObject({ ok: true, observedIntent: true });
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
  expect(await call(page, 'spend', {fresh:true,sweep:true})).toMatchObject({ ok: false, posts: 0 });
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
  expect(await call(page, 'releaseScan')).toMatchObject({ ok: true, posts: 1 });
  expect(await call(second, 'finishInstaller')).toBe(true);
  expect(await second.evaluate(async () => Object.entries(await chrome.storage.local.get(null))
    .some(([key, value]) => key.startsWith('smirk_ltc_spend_required_v1:') && value.state === 'Enrolled'))).toBe(true);
});
