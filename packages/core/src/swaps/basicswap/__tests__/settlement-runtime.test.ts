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
const { LEGACY_NATIVE_CHAIN_PAIR, nativePairFromAssets } = await import('../chain-pair');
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
    async capture(pair = LEGACY_NATIVE_CHAIN_PAIR) { const runtime = await SettlementRuntime.capture(store, settlementBackendIdentity(selected, 'namespaced'), pair); captures.push(runtime); return runtime; },
    async close() {
      const failures: unknown[] = [];
      try {
        for (const work of [...captures.map(runtime => () => runtime.close()), () => store.close(), () => keystore.lock()])
          try { await work(); } catch (error) { failures.push(error); }
      } finally {
        chainProviders.setUtxo('ltc', oldLtc); chainProviders.setLws('wow', oldWow); api.setBaseUrl(oldUrl); api.setWalletApiStyle(oldStyle);
      }
      if (failures.length) throw new AggregateError(failures, 'Synthetic fixture retirement failed.');
    } };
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

test('BTC/XMR settlement tracks either selected provider across replacement and ignores unrelated routes', async () => {
  const f = await fixture();
  const pair = nativePairFromAssets('btc', 'xmr');
  const btc = chainProviders.utxo('btc'), xmr = chainProviders.lws('xmr');
  try {
    const checkBitcoin = await f.capture(pair);
    chainProviders.setLws('wow', new SmirkLwsProvider('wow', new SmirkApi(selected)));
    chainProviders.setUtxo('ltc', new SmirkUtxoProvider('ltc', new SmirkApi(selected)));
    checkBitcoin.assertCurrent();
    chainProviders.setUtxo('btc', new SmirkUtxoProvider('btc', api));
    chainProviders.setUtxo('btc', btc);
    assert.throws(() => checkBitcoin.assertCurrent());
    assert.equal(checkBitcoin.signal.aborted, true);
    const checkMonero = await f.capture(pair);
    chainProviders.setLws('xmr', new SmirkLwsProvider('xmr', new SmirkApi(selected)));
    await assert.rejects(f.capture(pair));
    chainProviders.setLws('xmr', xmr);
    assert.throws(() => checkMonero.assertCurrent());
    assert.equal(checkMonero.signal.aborted, true);
  } finally {
    chainProviders.setUtxo('btc', btc);
    chainProviders.setLws('xmr', xmr);
    await f.close();
  }
});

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


class RetirementStorage extends InMemoryStorage {
  onSubscribe: ((listener: (key: string) => void) => void) | undefined;
  onDetach: (() => void) | undefined;
  detaches = 0;
  override subscribe(listener: (key: string) => void): () => void {
    this.onSubscribe?.(listener);
    const release = super.subscribe(listener);
    return () => { this.detaches++; release(); this.onDetach?.(); };
  }
}
function causes(error: unknown): unknown[] {
  return error instanceof AggregateError ? [error, ...error.errors.flatMap(causes)] : [error];
}
function retirement(error: unknown, expected: unknown[]): boolean {
  assert.ok(error instanceof AggregateError); assert.ok(!error.message.includes('PRIVATE_CANARY'));
  for (const cause of expected) assert.ok(causes(error).includes(cause));
  return true;
}

test('close publishes once before abort or unsubscribe reentry and joins every late terminal after detach failure', async () => {
  const storage = new RetirementStorage(), f = await fixture(storage), first = deferred(), late = deferred();
  const detachCause = new Error('PRIVATE_CANARY detach'); let reentered: Promise<void> | undefined, aborts = 0;
  try {
    const runtime = await f.capture(); runtime.trackTerminal(first.promise);
    runtime.signal.addEventListener('abort', () => { aborts++; reentered = runtime.close(); runtime.trackTerminal(late.promise); });
    storage.onDetach = () => { assert.equal(runtime.close(), reentered); throw detachCause; };
    const baseline = storage.detaches, closing = runtime.close(); assert.equal(closing, reentered); assert.equal(runtime.close(), closing);
    assert.equal(aborts, 1); assert.equal(storage.detaches, baseline + 1); assert.throws(() => runtime.observe());
    let settled = false; const outcome = assert.rejects(closing, error => retirement(error, [detachCause])).then(() => { settled = true; });
    await turn(); assert.equal(settled, false); first.resolve(); await turn(); assert.equal(settled, false);
    late.resolve(); await outcome; assert.equal(settled, true); assert.equal(storage.detaches, baseline + 1);
  } finally { first.resolve(); late.resolve(); storage.onDetach = undefined; await f.close().catch(error => { assert.ok(causes(error).includes(detachCause)); }); }
});

test('abort failure still revokes current observation and cannot skip detach, listener retirement or held drain', async () => {
  const storage = new RetirementStorage(), f = await fixture(storage), gate = deferred();
  const abortCause = new Error('PRIVATE_CANARY abort'), listenerCause = new Error('PRIVATE_CANARY listener');
  let restoreAbort: (() => void) | undefined, restoreRemove: (() => void) | undefined, removals = 0;
  try {
    const runtime = await f.capture(); runtime.trackTerminal(gate.promise);
    const abort = runtime.controller.abort, remove = runtime.store.signal.removeEventListener;
    runtime.controller.abort = () => { throw abortCause; }; restoreAbort = () => { runtime.controller.abort = abort; };
    runtime.store.signal.removeEventListener = function(...args) { removals++; remove.apply(this, args); throw listenerCause; };
    restoreRemove = () => { runtime.store.signal.removeEventListener = remove; };
    const baseline = storage.detaches, closing = runtime.close(); assert.equal(runtime.close(), closing);
    assert.equal(runtime.signal.aborted, false); assert.throws(() => runtime.assertCurrent()); assert.throws(() => runtime.observe());
    assert.equal(storage.detaches, baseline + 1); assert.equal(removals, 1);
    let settled = false; const outcome = assert.rejects(closing, error => retirement(error, [abortCause, listenerCause])).then(() => { settled = true; });
    await turn(); assert.equal(settled, false); gate.resolve(); await outcome; assert.equal(settled, true);
  } finally { gate.resolve(); restoreAbort?.(); restoreRemove?.(); await f.close().catch(error => { assert.ok(causes(error).includes(abortCause)); }); }
});

test('capture setup primary refusal survives listener cleanup failure after a throwing subscription', async () => {
  const storage = new RetirementStorage(), f = await fixture(storage);
  const primary = new Error('PRIVATE_CANARY subscribe'), cleanup = new Error('PRIVATE_CANARY remove');
  const remove = f.store.signal.removeEventListener; let removed = 0;
  try {
    storage.onSubscribe = () => { throw primary; };
    f.store.signal.removeEventListener = function(...args) { removed++; remove.apply(this, args); throw cleanup; };
    await assert.rejects(f.capture(), error => retirement(error, [primary, cleanup])); assert.ok(removed > 0);
  } finally { storage.onSubscribe = undefined; f.store.signal.removeEventListener = remove; await f.close(); }
});

test('synchronous setup close owns the late detach once and cannot settle before setup and its real terminal', async () => {
  for (const detachFails of [false, true]) {
    const storage = new RetirementStorage(), f = await fixture(storage), gate = deferred();
    const original = SettlementRuntime.prototype.revoke, detachCause = new Error('PRIVATE_CANARY late detach');
    let runtime: InstanceType<typeof SettlementRuntime> | undefined, closing: Promise<void> | undefined, entered = false, detached = 0;
    try {
      SettlementRuntime.prototype.revoke = function() {
        runtime = this;
        if (!entered) { entered = true; this.trackTerminal(gate.promise); closing = this.close(); }
        return original.call(this);
      };
      storage.onSubscribe = listener => { listener(BACKEND_CONFIG_KEY); };
      storage.onDetach = () => { detached++; assert.ok(closing); assert.equal(runtime!.close(), closing); if (detachFails) throw detachCause; };
      let settled = false; const outcome = assert.rejects(f.capture(), error => {
        if (detachFails) return retirement(error, [detachCause]);
        assert.ok(error instanceof Error && !(error instanceof AggregateError)); return true;
      }).then(() => { settled = true; });
      await turn(); assert.equal(detached, 1); assert.equal(settled, false); assert.equal(runtime!.close(), closing);
      gate.resolve(); await outcome; assert.equal(settled, true); assert.equal(detached, 1);
    } finally { gate.resolve(); SettlementRuntime.prototype.revoke = original; storage.onSubscribe = undefined; storage.onDetach = undefined; await f.close(); }
  }
});


test('a rejected I/O terminal revokes runtime and makes retirement finitely unknown',async()=>{
 const f=await fixture();try{const runtime=await f.capture();runtime.trackTerminal(Promise.reject(new Error('synthetic terminal failure')));
  await turn();assert.throws(()=>runtime.assertCurrent());await assert.rejects(runtime.close(),AggregateError);
 }finally{await assert.rejects(f.close(),AggregateError);}
});
