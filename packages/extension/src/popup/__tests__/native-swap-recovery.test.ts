/** Recovery discovery uses genuine wallet custody; storage seams exercise wrapper ordering. */
import './_chrome-stub';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { initialize } from '@smirk/wasm';
import { generateMnemonicPhrase } from '@smirk/core';
import { SettlementStore, type SettlementRecoverySummaryResult } from '@smirk/core/internal/wallet-authority';
import { walletKeystore } from '../singletons';
import { listNativeSettlementSummaries, ProtocolOwnerRefusal } from '../protocol-owner';

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalFetch = globalThis.fetch;
let outbound = 0;
const unknown = (reason: 'unavailable' | 'conflict' | 'corrupt' | 'locked'): SettlementRecoverySummaryResult =>
  Object.freeze({ state: 'unknown', reason });
const ready: SettlementRecoverySummaryResult = Object.freeze({ state: 'ready', summaries: Object.freeze([
  Object.freeze({ id: '11'.repeat(32), phase: 'Ready' as const, backendIdentity32: '22'.repeat(32),
    unsignedLockTxid: '33'.repeat(32), fundingValidUntil: '2000000000' }),
]) });
const foreground = (visible = true) => Object.defineProperty(globalThis, 'document', { configurable: true,
  value: { visibilityState: visible ? 'visible' : 'hidden', hasFocus: () => visible } });
async function unlock() {
  await walletKeystore.destroy();
  return walletKeystore.createWallet({ mnemonic: generateMnemonicPhrase(), password: crypto.randomUUID(), iterations: 1000 });
}
before(async () => {
  foreground();
  globalThis.fetch = async () => { outbound++; throw new Error('Unexpected recovery network request.'); };
  await initialize(await readFile(new URL('../../../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', import.meta.url)));
});
after(() => {
  walletKeystore.lock(); globalThis.fetch = originalFetch;
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
  assert.equal(outbound, 0);
});

test('missing storage reports unknown without enrollment, native work or a service call', async context => {
  await unlock();
  context.mock.method(SettlementStore.prototype, 'enroll', async () => { assert.fail('Discovery must not enroll.'); });
  const result = await listNativeSettlementSummaries();
  assert.deepEqual(result, unknown('unavailable'));
});

test('public summaries are returned only after the actual store closes', async context => {
  await unlock();
  let closed = false, reading = false;
  const close = SettlementStore.prototype.close;
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async function(this: SettlementStore) {
    this.assertCurrent(); reading = true; return ready;
  });
  context.mock.method(SettlementStore.prototype, 'close', async function(this: SettlementStore) {
    assert.equal(reading, true); await close.call(this); closed = true;
  });
  const result = await listNativeSettlementSummaries();
  assert.equal(closed, true); assert.equal(result, ready);
});

test('authenticated unknown outcomes are preserved rather than converted into empty history', async context => {
  await unlock();
  for (const reason of ['unavailable', 'conflict', 'corrupt', 'locked'] as const) {
    const result = unknown(reason);
    const mock = context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async () => result);
    assert.equal(await listNativeSettlementSummaries(), result); mock.mock.restore();
  }
});

test('wallet lock while the store drains prevents a stale successful result', async context => {
  await unlock();
  const close = SettlementStore.prototype.close;
  let release!: () => void, entered!: () => void;
  const enteredClose = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async () => ready);
  context.mock.method(SettlementStore.prototype, 'close', async function(this: SettlementStore) {
    entered(); await held; await close.call(this);
  });
  const pending = listNativeSettlementSummaries(); await enteredClose;
  walletKeystore.lock(); release();
  assert.deepEqual(await pending, unknown('locked'));
});

test('loss of foreground before summary exposure refuses without returning metadata', async context => {
  await unlock();
  const close = SettlementStore.prototype.close;
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async () => ready);
  context.mock.method(SettlementStore.prototype, 'close', async function(this: SettlementStore) {
    await close.call(this); foreground(false);
  });
  try {
    await assert.rejects(listNativeSettlementSummaries(), error => {
      assert.ok(error instanceof ProtocolOwnerRefusal); assert.equal(error.cause, 'foreground'); return true;
    });
  } finally { foreground(); }
});

test('locked wallet remains unknown and does not open a store', async context => {
  walletKeystore.lock();
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async () => { assert.fail('Locked discovery must not read.'); });
  assert.deepEqual(await listNativeSettlementSummaries(), unknown('locked'));
});

test('manager cancellation closes the real summary store before refusing a late ready result', async context => {
  await unlock(); const controller = new AbortController();
  let started!: () => void, release!: () => void, closed = false;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const close = SettlementStore.prototype.close;
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async () => { started(); await held; return ready; });
  context.mock.method(SettlementStore.prototype, 'close', async function(this: SettlementStore) {
    await close.call(this); closed = true; release();
  });
  const pending = listNativeSettlementSummaries(controller.signal);
  const refused = assert.rejects(pending, error => { assert(error instanceof ProtocolOwnerRefusal); assert.equal(error.cause, 'canceled'); return true; });
  await reading; controller.abort(); await refused; assert.equal(closed, true);
});
test('a failed store retirement is reported rather than downgraded to unavailable history', async context => {
  await unlock(); let store!: SettlementStore;
  const close = SettlementStore.prototype.close;
  context.mock.method(SettlementStore.prototype, 'readRecoverySummaries', async function(this: SettlementStore) { store = this; return ready; });
  context.mock.method(SettlementStore.prototype, 'close', async () => { throw new Error('Synthetic resource retirement failure.'); });
  try {
    await assert.rejects(listNativeSettlementSummaries(), error => { assert(error instanceof ProtocolOwnerRefusal); assert.equal(error.cause, 'retirement'); return true; });
  } finally { await close.call(store); }
});
