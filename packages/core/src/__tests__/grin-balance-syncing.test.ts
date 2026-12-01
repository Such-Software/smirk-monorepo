/**
 * Grin balance read through `fetchAllBalances` with a stubbed scanner.
 *
 * Production answered SCAN_SYNCING to every Grin scan of a freshly registered
 * wallet, and the wallet showed that as a plain error with a zero balance. The
 * server is not broken in that state, it is backfilling, so the wallet must
 * report scan progress (and keep an earlier balance), and must still report a
 * real balance the moment the scan completes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchAllBalances, mergeBalancesKeepLastKnown, type Balances } from '../wallet-flow';
import type { UnlockedWallet } from '../keystore';
import type { BootstrapAuthResult } from '../wallet-flow';

const REWIND = 'ab'.repeat(32);
const TIP = 4_100_000;
const wallet = { keys: { xmr: { privateViewKey: new Uint8Array(32), privateSpendKey: new Uint8Array(32) }, wow: { privateViewKey: new Uint8Array(32), privateSpendKey: new Uint8Array(32) } }, addresses: {}, fingerprint: 'fp' } as unknown as UnlockedWallet;
const bootstrap = { userId: 'u', restorePending: false } as unknown as BootstrapAuthResult;

function run(scan: unknown, origin?: unknown, tip = TIP) {
  const providers = {
    grin: () => ({ getHeight: async () => ({ data: { height: tip }, status: 200 }), scan: async () => scan }),
  } as never;
  const api = { getGrinRestoreOrigin: async () => origin ?? { error: 'none' } } as never;
  return fetchAllBalances(wallet, bootstrap, { providers, api, restorePolicy: {}, visibleAssetIds: ['grin'], grinRewindHash: REWIND });
}

test('SCAN_SYNCING reports scan progress from the retained origin, not a bare failure', async () => {
  const b = await run(
    { error: 'catching up', code: 'SCAN_SYNCING', status: 503 },
    { data: { version: 2, exists: true, start_height: 3_000_000, scan_height: 3_550_000, scan_generation: 1, completed_scan_generation: -1 }, status: 200 },
  );
  assert.equal(b.grin.confirmed, 0n);
  assert.match(b.grin.error ?? '', /still scanning/);
  assert.equal(b.grin.scanProgress?.scannedHeight, 3_550_000);
  assert.equal(b.grin.scanProgress?.blockchainHeight, TIP);
  assert.ok(Math.abs(b.grin.scanProgress!.fraction - 0.5) < 1e-9);
});

test('SCAN_SYNCING with an unreadable origin still reads as scanning, never as 0 GRIN OK', async () => {
  const b = await run({ error: 'catching up', code: 'SCAN_SYNCING', status: 503 });
  assert.ok(b.grin.error);
  assert.equal(b.grin.scanProgress, undefined);
});

test('SCAN_SYNCING keeps a last-known balance instead of flashing to zero', async () => {
  const fresh = await run({ error: 'catching up', code: 'SCAN_SYNCING', status: 503 });
  const last = { btc: { confirmed: 0n, pending: 0n }, ltc: { confirmed: 0n, pending: 0n }, xmr: { confirmed: 0n, pending: 0n }, wow: { confirmed: 0n, pending: 0n }, grin: { confirmed: 2_000_000_000n, pending: 0n } } as Balances;
  assert.equal(mergeBalancesKeepLastKnown(last, fresh).grin.confirmed, 2_000_000_000n);
});

test('a completed scan reports the mature balance, locks immature coinbase, and carries no error', async () => {
  const out = (value: number, height: number, is_coinbase: boolean) => ({ commit: '08' + String(value).padStart(64, '0'), value, height, mmr_index: 1, is_coinbase, lock_height: 0 });
  const b = await run({ status: 200, data: { total_balance: 0, last_pmmr_index: 1, outputs: [out(1_500_000_000, TIP - 100, false), out(500_000_000, TIP - 10, true)] } });
  assert.equal(b.grin.error, undefined);
  assert.equal(b.grin.confirmed, 1_500_000_000n);
  assert.equal(b.grin.locked, 500_000_000n);
  assert.equal(b.grin.scanProgress, undefined);
});

test('Grin waits at the retained wallet birth for legacy zero cursors and same-height tips', async () => {
  const syncing = { error: 'catching up', code: 'SCAN_SYNCING', status: 503 };
  for (const [start_height, tip] of [[TIP - 10, TIP], [TIP, TIP], [0, 0]] as const) {
    const b = await run(syncing, {
      data: { version: 2, exists: true, start_height, scan_height: 0 }, status: 200,
    }, tip);
    assert.deepEqual(b.grin.scanProgress, {
      scannedHeight: start_height,
      blockchainHeight: tip,
      fraction: 0,
      grin: { birthHeight: start_height, phase: 'waiting-for-birth' },
    });
    assert.match(b.grin.error ?? '', /still scanning/);
  }
});

test('reported Grin progress is preferred over legacy coverage but cannot complete a pending scan', async () => {
  const syncing = { error: 'catching up', code: 'SCAN_SYNCING', status: 503 };
  const origin = { version: 2, exists: true, start_height: TIP - 4, scan_height: 0, scan_pending: true };
  const active = await run(syncing, { data: { ...origin, scan_progress_height: TIP - 1 }, status: 200 });
  assert.equal(active.grin.scanProgress?.fraction, 0.75);
  assert.equal(active.grin.scanProgress?.grin?.phase, 'scanning');
  const atTip = await run(syncing, { data: { ...origin, scan_progress_height: TIP }, status: 200 });
  assert.equal(atTip.grin.scanProgress?.fraction, 0.99);
  assert.equal(atTip.grin.scanProgress?.grin?.phase, 'awaiting-coverage');
  assert.match(atTip.grin.error ?? '', /still scanning/);
});

test('a fresh Grin scan observation survives last-known balance merging and becomes stale after a read failure', async () => {
  const last = { ...await run({ error: 'none' }), grin: { confirmed: 2n, pending: 0n } };
  const fresh = await run(
    { error: 'catching up', code: 'SCAN_SYNCING', status: 503 },
    { data: { version: 2, exists: true, start_height: TIP - 4, scan_height: TIP - 2 }, status: 200 },
  );
  const merged = mergeBalancesKeepLastKnown(last, fresh);
  assert.equal(merged.grin.confirmed, 2n);
  assert.equal(merged.grin.stale, true);
  assert.equal(merged.grin.scanProgress?.grin?.phase, 'scanning');
  assert.equal(merged.grin.scanProgress?.grin?.sampleStale, undefined);
  const later = mergeBalancesKeepLastKnown(merged, await run({ error: 'offline' }));
  assert.equal(later.grin.scanProgress?.grin?.sampleStale, true);
});
