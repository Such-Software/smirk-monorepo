import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { WalletKeystore } from '@smirk/core';
import { generateMnemonicPhrase } from '@smirk/core';
import { InMemoryStorage } from '@smirk/core';
import { SmirkApi } from '@smirk/core';
import { createChainProviders } from '@smirk/core';
import { SmirkGrinProvider } from '@smirk/core';
import { GrinSessionStore, type GrinSessionRecord, GrinSessionRefusal } from '@smirk/core/internal/wallet-authority';
import { GrinSessionController, grinBroadcastAccepted } from '../grin-session-controller';

async function fixture() {
  const owner = new WalletKeystore(new InMemoryStorage());
  const password = randomBytes(32).toString('hex');
  const wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password });
  const client = new SmirkApi('https://public-test.invalid');
  const registry = createChainProviders(client);
  return { owner, password, wallet, client, registry };
}

test('Actual controller rejects backend and provider A-B-A epochs, including unchanged final URL/object', async () => {
  for (const change of ['url', 'style', 'provider'] as const) {
    const f = await fixture();
    const controller = await GrinSessionController.open({ keystore: f.owner, wallet: f.wallet, client: f.client, registry: f.registry });
    try {
      controller.assertCurrent();
      if (change === 'url') { const original = f.client.getBaseUrl(); f.client.setBaseUrl('https://other-public-test.invalid'); f.client.setBaseUrl(original); }
      if (change === 'style') { f.client.setWalletApiStyle('namespaced'); f.client.setWalletApiStyle('flat'); }
      if (change === 'provider') { const original = f.registry.grin(); f.registry.setGrin(new SmirkGrinProvider(f.client)); f.registry.setGrin(original); }
      assert.throws(() => controller.assertCurrent(), error => error instanceof GrinSessionRefusal && error.cause === 'wallet_changed');
    } finally { await controller.close(); f.owner.lock(); }
  }
});

test('Original unlock revocation cannot be revived by reopening the same wallet', async () => {
  const f = await fixture();
  const original = await GrinSessionController.open({ keystore: f.owner, wallet: f.wallet, client: f.client, registry: f.registry });
  let fresh: GrinSessionController | undefined;
  try {
    f.owner.lock();
    const wallet = await f.owner.unlock(f.password);
    fresh = await GrinSessionController.open({ keystore: f.owner, wallet, client: f.client, registry: f.registry });
    fresh.assertCurrent();
    assert.throws(() => original.assertCurrent());
    await original.close(); await original.close();
    fresh.assertCurrent();
  } finally { await original.close(); await fresh?.close(); f.owner.lock(); }
});

test('Controller refuses a structurally similar registry and mismatched delegated client', async () => {
  const f = await fixture();
  try {
    await assert.rejects(GrinSessionController.open({ keystore: f.owner, wallet: f.wallet, client: f.client,
      registry: { ...f.registry } }), error => error instanceof GrinSessionRefusal && error.cause === 'unsupported');
    await assert.rejects(GrinSessionController.open({ keystore: f.owner, wallet: f.wallet,
      client: new SmirkApi('https://public-test.invalid'), registry: f.registry }), error => error instanceof GrinSessionRefusal && error.cause === 'unsupported');
  } finally { f.owner.lock(); }
});

test('Missing browser resources refuse before any WASM producer or network dispatch', async () => {
  const f = await fixture();
  const controller = await GrinSessionController.open({ keystore: f.owner, wallet: f.wallet, client: f.client, registry: f.registry });
  try {
    await assert.rejects(controller.startInvoice({ amount: 100, fee: 0 }), error => error instanceof GrinSessionRefusal && error.cause === 'unsupported');
    assert.ok(f.owner.getUnlocked() === f.wallet);
  } finally { await controller.close(); f.owner.lock(); }
});

test('The authoritative pending adapter accepts Chrome dictionary key reordering without weakening readback', async () => {
  const { createChromeGrinPendingStore } = await import('../grin-flows');
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  const stored = new Map<string, unknown>();
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted((value as Record<string, unknown>)[key])]));
  };
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { storage: {
    local: { get: async (key: string) => stored.has(key) ? { [key]: sorted(stored.get(key)) } : {},
      set: async (values: Record<string, unknown>) => { for (const [key, value] of Object.entries(values)) stored.set(key, structuredClone(value)); },
      remove: async (key: string) => { stored.delete(key); } },
    onChanged: { addListener() {}, removeListener() {} },
  } } });
  const f = await fixture();
  const controller = await GrinSessionController.open({ keystore: f.owner, wallet: f.wallet, client: f.client, registry: f.registry });
  try {
    const host = createChromeGrinPendingStore();
    const commit = '09' + randomBytes(32).toString('hex');
    await host.save({ entries: { 'synthetic-public-exchange': { spentCommits: [commit], broadcastAt: 100,
      change: { commit, value: 42 }, broadcast: true } }, nextChildIndex: 3 });
    const recovered = await host.load();
    assert.ok(recovered.nextChildIndex === 3);
    assert.ok(recovered.entries['synthetic-public-exchange']?.spentCommits.includes(commit));
    const key = host.key!;
    stored.set(key, null);
    await assert.rejects(host.load(), GrinSessionRefusal);
  } finally {
    await controller.close(); f.owner.lock();
    if (descriptor) Object.defineProperty(globalThis, 'chrome', descriptor);
    else Reflect.deleteProperty(globalThis, 'chrome');
  }
});


test('Captured voucher recipient lookup refuses a route A-B-A change before a later funding step', async (t) => {
  const f = await fixture();
  const controller = await GrinSessionController.open({ keystore: f.owner, wallet: f.wallet, client: f.client, registry: f.registry });
  let release!: (value: never) => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  t.mock.method(f.client, 'lookupSmirkName', async (...[_name, read]: Parameters<SmirkApi['lookupSmirkName']>) => {
    assert.ok(read?.signal && read.assertCurrent);
    entered(); return new Promise(resolve => { release = resolve; });
  });
  try {
    const lookup = controller.lookupVoucherRecipient('smirk', 'public-fixture');
    await waiting;
    const original = f.client.getBaseUrl(); f.client.setBaseUrl('https://other-public-test.invalid'); f.client.setBaseUrl(original);
    release({ data: { registered: true } } as never);
    await assert.rejects(lookup, error => error instanceof GrinSessionRefusal && error.cause === 'wallet_changed');
    assert.throws(() => controller.assertCurrent());
  } finally { await controller.close(); f.owner.lock(); }
});


test('named observation remains closed without real selection coordination resources', async () => {
  const f = await fixture();
  const controller = await GrinSessionController.open({ keystore: f.owner, wallet: f.wallet, client: f.client, registry: f.registry });
  try {
    const codec = await f.owner.captureGrinSessionCodec(f.wallet);
    await assert.rejects(controller.observeReservation({ namespace: codec.namespace, slateId: crypto.randomUUID() }),
      error => error instanceof GrinSessionRefusal && error.cause === 'unsupported');
  } finally { await controller.close(); await f.owner.lock(); }
});

test('A 200 with the backend broadcast reply { ok: true } counts as submitted; anything else stays unknown', () => {
  // smirk-backend-core GrinBroadcastResponse is { ok: bool }. Checking a `success`
  // field marked every accepted Grin broadcast "Submission is unknown".
  assert.equal(grinBroadcastAccepted({ status: 200, data: { ok: true } }), true);
  assert.equal(grinBroadcastAccepted({ status: 200, data: { success: true } as never }), false);
  assert.equal(grinBroadcastAccepted({ status: 200, data: { ok: false } }), false);
  assert.equal(grinBroadcastAccepted({ status: 503, data: { ok: true } }), false);
  assert.equal(grinBroadcastAccepted({ status: 200, data: { ok: true }, error: 'x' }), false);
  assert.equal(grinBroadcastAccepted({ data: { ok: true } }), false);
});


test('Activity reads one outgoing slate from the current wallet namespace, even when two amounts match', async t => {
  const f = await fixture();
  const ctl = await GrinSessionController.open({ keystore: f.owner, wallet: f.wallet, client: f.client, registry: f.registry });
  const codec = await f.owner.captureGrinSessionCodec(f.wallet);
  const first = crypto.randomUUID(), second = crypto.randomUUID();
  const requested: string[] = [];
  let phase: GrinSessionRecord['phase'] = 'awaiting_response';
  t.mock.method(GrinSessionStore.prototype, 'read', async (ref: { namespace: string; slateId: string }) => {
    assert.equal(ref.namespace, codec.namespace); requested.push(ref.slateId);
    if (![first,second].some(id => id === ref.slateId)) throw new GrinSessionRefusal('storage');
    return { namespace:codec.namespace, slateId:ref.slateId, role:'initiator', flow:'send', phase, exposed:true,
      original:{ slateJson:JSON.stringify({amt:'2500000000',fee:'1000'}), armored:'public test slate',
        counterparty:{channel:'manual',backendUrl:f.client.getBaseUrl(),apiStyle:f.client.getWalletApiStyle()} } };
  });
  try {
    assert.equal((await ctl.openActivitySend(second, 2500000000n)).sessionRef.slateId,second);
    assert.equal((await ctl.openActivitySend(first, 2500000000n)).sessionRef.slateId,first);
    await assert.rejects(ctl.openActivitySend(second, 3n),/does not match/);
    const absent = crypto.randomUUID();
    await assert.rejects(ctl.openActivitySend(absent,2500000000n),/could not open/);
    phase = 'legacy_preserved';
    await assert.rejects(ctl.openActivitySend(second,2500000000n),/historical/);
    assert.deepEqual(requested,[second,first,second,absent,second]);
  } finally { await ctl.close(); f.owner.lock(); }
});
