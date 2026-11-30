import './_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryStorage, xmrSubaddress, wowSubaddress, type BackendCapabilities, type UnlockedWallet } from '@smirk/core';
import { ReceiveSubaddressIndex, privacyReceiveEnabled } from '../receive-subaddress-index';
import { resolveAddressForAsset, primaryAddressForAsset } from '../address';

const fixture = { wallet: 'coin-receive-fixture', asset: 'xmr' as const };
const current = () => {};
const grant = (overrides: Partial<{ asset: string; version: number; provisioned_minor_max: number; highest_used_minor: number }> = {}) =>
  async () => ({ asset: 'xmr', version: 1, provisioned_minor_max: 199, highest_used_minor: 0, ...overrides });

test('only the exact capability for the selected enabled coin permits issuance', () => {
  const caps = { chains: { xmr: { enabled: true }, wow: { enabled: true } },
    receive: { xmr: { version: 1, max_minor: 199 }, wow: { version: 2, max_minor: 199 } } } as BackendCapabilities;
  assert.equal(privacyReceiveEnabled(caps, 'xmr'), true);
  assert.equal(privacyReceiveEnabled(caps, 'wow'), false);
  assert.equal(privacyReceiveEnabled(null, 'xmr'), false);
  assert.equal(privacyReceiveEnabled({ ...caps, receive: {} }, 'xmr'), false);
  caps.chains.xmr!.enabled = false;
  assert.equal(privacyReceiveEnabled(caps, 'xmr'), false);
});

test('different instances share the wallet-and-coin lock across tab-shaped callers', async () => {
  const storage = new InMemoryStorage();
  const first = new ReceiveSubaddressIndex(storage, fixture.wallet, fixture.asset);
  const other = new ReceiveSubaddressIndex(storage, fixture.wallet, fixture.asset);
  let entered!: () => void;
  let release!: () => void;
  const firstEntered = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let otherEntered = false;
  const one = first.advance(async () => { entered(); await blocked; return grant()(); }, current);
  await firstEntered;
  const two = other.advance(async () => { otherEntered = true; return grant()(); }, current);
  await Promise.resolve();
  assert.equal(otherEntered, false);
  assert.equal(await other.currentIssued(), 0);
  release();
  assert.deepEqual(await Promise.all([one, two]), [1, 2]);
  assert.equal(await first.currentIssued(), 2);
});

test('a fresh book advances above the scanner-discovered minor and never regresses', async () => {
  const issuer = new ReceiveSubaddressIndex(new InMemoryStorage(), fixture.wallet, fixture.asset);
  assert.equal(await issuer.advance(grant({ highest_used_minor: 17 }), current), 18);
  assert.equal(await issuer.advance(grant({ highest_used_minor: 2 }), current), 19);
});

test('a short, missing or cross-coin scanner grant preserves the issued address', async () => {
  const storage = new InMemoryStorage();
  const issuer = new ReceiveSubaddressIndex(storage, fixture.wallet, fixture.asset);
  assert.equal(await issuer.advance(grant(), current), 1);
  for (const bad of [grant({ provisioned_minor_max: 1 }), grant({ asset: 'wow' }),
    grant({ highest_used_minor: NaN }), async () => { throw Error('Scanner unavailable'); }]) {
    await assert.rejects(issuer.advance(bad, current));
    assert.equal(await issuer.currentIssued(), 1);
  }
  assert.equal(await issuer.advance(grant(), current), 2);
});

test('a session change before a grant settles prevents reservation', async () => {
  const issuer = new ReceiveSubaddressIndex(new InMemoryStorage(), fixture.wallet, fixture.asset);
  let obsolete = false;
  const assertCurrent = () => { if (obsolete) throw Error('Backend changed'); };
  await assert.rejects(issuer.advance(async () => { obsolete = true; return grant()(); }, assertCurrent), /Backend changed/);
  assert.equal(await issuer.currentIssued(), 0);
});

test('a session change during persistent write cannot release an address to the stale session', async () => {
  const storage = new InMemoryStorage();
  let obsolete = false;
  const write = storage.set.bind(storage);
  storage.set = async (key, value) => { await write(key, value); obsolete = true; };
  const issuer = new ReceiveSubaddressIndex(storage, fixture.wallet, fixture.asset);
  await assert.rejects(issuer.advance(grant(), () => { if (obsolete) throw Error('Wallet changed'); }), /Wallet changed/);
  assert.equal(await issuer.currentIssued(), 1);
});

test('no Web Locks means no read or write to claim a fresh address', async () => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  try {
    const issuer = new ReceiveSubaddressIndex(new InMemoryStorage(), fixture.wallet, fixture.asset);
    await assert.rejects(issuer.advance(grant(), current), /locking/);
    assert.equal(await issuer.currentIssued(), 0);
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
});

test('the wallet preserves v2 issued addresses from any prior backend and filters other accounts', async () => {
  const fingerprint = 'issued-legacy';
  const keys = { publicSpendKey: Uint8Array.from(Buffer.from('4faa93763d0702316ddef05a7921b30b30e81530b44cf9f35773ffee16f68638','hex')),
    privateViewKey: new Uint8Array(32).fill(7) };
  const wallet = { fingerprint, addresses: { xmr: 'primary-xmr', wow: 'primary-wow' }, keys: { xmr: keys, wow: keys } } as unknown as UnlockedWallet;
  const primary = await resolveAddressForAsset(wallet, 'xmr');
  assert.equal(primary, 'primary-xmr');
  const values = Object.fromEntries([['a:xmr', 1], ['b:xmr', 6], ['a:wow', 2]].map(([pair, issued]) => {
    const [backend, asset] = String(pair).split(':');
    return [`smirk:receive-subaddr:v2:${backend}:${fingerprint}:${asset}`, { version: 1, issued, provisionedCeiling: 0 }];
  }));
  try {
    await chrome.storage.local.set(values);
    assert.equal(await resolveAddressForAsset(wallet, 'xmr'), xmrSubaddress(keys.publicSpendKey, keys.privateViewKey, 0, 6));
    assert.equal(await resolveAddressForAsset(wallet, 'wow'), wowSubaddress(keys.publicSpendKey, keys.privateViewKey, 0, 2));
    assert.equal(primaryAddressForAsset(wallet, 'xmr'), primary);
    assert.equal(await resolveAddressForAsset({ ...wallet, fingerprint: 'other' }, 'xmr'), primary);
  } finally { await chrome.storage.local.remove(Object.keys(values)); }
});

test('paid minors and retained reservations cannot exceed the qualified cap', async () => {
  const issuer = new ReceiveSubaddressIndex(new InMemoryStorage(), fixture.wallet, fixture.asset);
  assert.equal(await issuer.advance(grant({ highest_used_minor: 198 }), current), 199);
  await assert.rejects(issuer.advance(grant(), current), /All available/);
  assert.equal(await issuer.currentIssued(), 199);
});
