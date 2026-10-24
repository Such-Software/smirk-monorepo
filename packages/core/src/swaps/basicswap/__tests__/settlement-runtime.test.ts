import test from 'node:test';
import assert from 'node:assert/strict';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

// Capture a controlled builtin only at module load, in this isolated test worker.
// Production has no clock injection or synthetic authority constructor.
let wallNow = Date.now();
const originalNow = Date.now;
let runtimeModule: typeof import('../settlement-runtime');
try { Date.now = () => wallNow; runtimeModule = await import('../settlement-runtime'); }
finally { Date.now = originalNow; }
const { SettlementRuntime, settlementBackendIdentity } = runtimeModule;
const { WalletKeystore } = await import('../../../keystore');
const { InMemoryStorage } = await import('../../../state/platform');
const { api, SmirkApi } = await import('../../../api');
const { BACKEND_CONFIG_KEY, writeBackendConfig } = await import('../../../api/backend-config');
const { chainProviders, createChainProviders, lwsProviderGeneration } = await import('../../../chain/registry');
const { SmirkLwsProvider, SmirkUtxoProvider } = await import('../../../chain/smirk-backend');
const { SettlementStore } = await import('../settlement-store');

const selected = 'https://selected-runtime.invalid/api/v1';
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred() { let resolve!: () => void; return { promise: new Promise<void>(r => { resolve = r; }), resolve: () => resolve() }; }

async function fixture(storage = new InMemoryStorage()) {
  const oldUrl = api.getBaseUrl(), oldStyle = api.getWalletApiStyle();
  const oldLtc = chainProviders.utxo('ltc'), oldWow = chainProviders.lws('wow');
  api.setBaseUrl(selected); api.setWalletApiStyle('namespaced');
  chainProviders.setUtxo('ltc', new SmirkUtxoProvider('ltc', api));
  chainProviders.setLws('wow', new SmirkLwsProvider('wow', api));
  await writeBackendConfig(storage, { url: selected, apiStyle: 'namespaced', chosenAt: originalNow() });
  const keystore = new WalletKeystore(storage);
  const wallet = await keystore.createWallet({ mnemonic: generateMnemonic(wordlist), password: crypto.randomUUID(), iterations: 1000 });
  const codec = await keystore.captureSettlementCodec(wallet);
  const store = new SettlementStore(wallet, codec);
  wallNow = originalNow();
  const captures: InstanceType<typeof SettlementRuntime>[] = [];
  return { storage, keystore, wallet, codec, store,
    async capture() { const runtime = await SettlementRuntime.capture(store, settlementBackendIdentity(selected, 'namespaced')); captures.push(runtime); return runtime; },
    async close() { for (const runtime of captures) await runtime.close(); await store.close(); await keystore.lock();
      chainProviders.setUtxo('ltc', oldLtc); chainProviders.setLws('wow', oldWow); api.setBaseUrl(oldUrl); api.setWalletApiStyle(oldStyle); } };
}

test('actual LWS registry epochs include A-B-A without advancing on a no-op', () => {
  const registry = createChainProviders(new SmirkApi('https://registry.invalid/api/v1'));
  const original = registry.lws('wow'), epoch = lwsProviderGeneration(registry, 'wow');
  registry.setLws('wow', original); assert.equal(lwsProviderGeneration(registry, 'wow'), epoch);
  registry.setLws('wow', new SmirkLwsProvider('wow', api)); registry.setLws('wow', original);
  assert.ok(lwsProviderGeneration(registry, 'wow')! > epoch!);
  assert.equal(lwsProviderGeneration({} as never, 'wow'), undefined);
});

for (const mutation of ['wow-provider', 'ltc-provider', 'url', 'dialect'] as const) {
  test(`genuine runtime permanently revokes after actual ${mutation} A-B-A`, async () => {
    const f = await fixture();
    try {
      const runtime = await f.capture(); runtime.assertCurrent();
      if (mutation === 'wow-provider') { const a = chainProviders.lws('wow'); chainProviders.setLws('wow', new SmirkLwsProvider('wow', api)); chainProviders.setLws('wow', a); }
      if (mutation === 'ltc-provider') { const a = chainProviders.utxo('ltc'); chainProviders.setUtxo('ltc', new SmirkUtxoProvider('ltc', api)); chainProviders.setUtxo('ltc', a); }
      if (mutation === 'url') { api.setBaseUrl('https://other-runtime.invalid/api/v1'); api.setBaseUrl(selected); }
      if (mutation === 'dialect') { api.setWalletApiStyle('flat'); api.setWalletApiStyle('namespaced'); }
      assert.throws(() => runtime.assertCurrent()); assert.equal(runtime.signal.aborted, true);
      assert.throws(() => runtime.assertCurrent());
    } finally { await f.close(); }
  });
}

test('genuine capture refuses mismatched saved route and a provider bound to another client', async () => {
  const f = await fixture();
  try {
    await writeBackendConfig(f.storage, { url: 'https://saved-other.invalid/api/v1', apiStyle: 'namespaced', chosenAt: originalNow() });
    await assert.rejects(f.capture());
    await writeBackendConfig(f.storage, { url: selected, apiStyle: 'namespaced', chosenAt: originalNow() });
    chainProviders.setLws('wow', new SmirkLwsProvider('wow', new SmirkApi(selected)));
    await assert.rejects(f.capture());
  } finally { await f.close(); }
});

test('saved backend notification and genuine wallet lock abort live captured custody', async () => {
  const f = await fixture();
  try {
    const first = await f.capture();
    await writeBackendConfig(f.storage, { url: selected, apiStyle: 'namespaced', chosenAt: originalNow() + 1 });
    assert.equal(first.signal.aborted, true); assert.throws(() => first.assertCurrent());
    const second = await f.capture(); await f.keystore.lock();
    assert.equal(second.signal.aborted, true); assert.throws(() => second.assertCurrent());
  } finally { await f.close(); }
});

test('saved A-B-A while the actual storage read is pending cannot admit a captured runtime', async () => {
  class DeferredStorage extends InMemoryStorage {
    gate: ReturnType<typeof deferred> | undefined;
    entered = deferred();
    override async get<T>(key: string): Promise<T | null> {
      const value = await super.get<T>(key);
      if (key === BACKEND_CONFIG_KEY && this.gate) { this.entered.resolve(); await this.gate.promise; }
      return value;
    }
  }
  const storage = new DeferredStorage(), f = await fixture(storage);
  try {
    storage.gate = deferred();
    const pending = f.capture(); await storage.entered.promise;
    await writeBackendConfig(storage, { url: 'https://temporary.invalid/api/v1', apiStyle: 'namespaced', chosenAt: originalNow() });
    await writeBackendConfig(storage, { url: selected, apiStyle: 'namespaced', chosenAt: originalNow() });
    storage.gate.resolve(); await assert.rejects(pending);
  } finally { storage.gate?.resolve(); await f.close(); }
});

test('wall and monotonic rollback revoke the actual captured runtime', async () => {
  for (const kind of ['wall', 'monotonic'] as const) {
    const f = await fixture(); const own = Object.getOwnPropertyDescriptor(performance, 'now'); let mono = 100;
    try {
      Object.defineProperty(performance, 'now', { configurable: true, value: () => mono });
      const runtime = await f.capture(); runtime.observe();
      if (kind === 'wall') wallNow -= 1; else mono -= 1;
      assert.throws(() => runtime.observe(), `actual ${kind} rollback must revoke`); assert.equal(runtime.signal.aborted, true);
    } finally {
      if (own) Object.defineProperty(performance, 'now', own); else Reflect.deleteProperty(performance, 'now');
      await f.close();
    }
  }
});

test('abort closes admission immediately but actual terminal drain includes late registered cleanup', async () => {
  const f = await fixture(), first = deferred(), late = deferred();
  try {
    const runtime = await f.capture(); runtime.trackTerminal(first.promise);
    runtime.revoke(); assert.equal(runtime.signal.aborted, true); assert.throws(() => runtime.assertCurrent());
    let closed = false; const closing = runtime.close().then(() => { closed = true; });
    runtime.trackTerminal(late.promise); await turn(); assert.equal(closed, false);
    first.resolve(); await turn(); assert.equal(closed, false);
    late.resolve(); await closing; assert.equal(closed, true);
  } finally { first.resolve(); late.resolve(); await f.close(); }
});
