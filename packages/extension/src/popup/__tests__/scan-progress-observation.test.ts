import { test } from 'node:test';
import assert from 'node:assert/strict';
import { observeScanProgress, scanProgressStatus, scanEntryForDisplay, type ScanEntry } from '../routes/scan-progress-observation';
const xmr: ScanEntry = { assetId: 'xmr', scannedHeight: 100, blockchainHeight: 200, fraction: 0.5 };
const wow: ScanEntry = { ...xmr, assetId: 'wow' };

test('unchanged successful polls and growing chain tip never reset scan observation age', () => {
  const first = observeScanProgress(null, 'wallet/server', [xmr], 1000);
  let state = observeScanProgress(first, 'wallet/server', [xmr], 6000);
  const grown = { ...xmr, blockchainHeight: 220, fraction: 100 / 220 };
  state = observeScanProgress(state, 'wallet/server', [grown], 12000);
  assert.equal(state.chains.xmr, first.chains.xmr);
  assert.deepEqual(scanProgressStatus(grown, state.chains.xmr!, 12000), { status: 'waiting', seconds: 11, remainingBlocks: 120 });
});

test('each chain records only its own observed advance and subsequent polls leave its clock alone', () => {
  let state = observeScanProgress(null, 'wallet/server', [xmr, wow], 1000);
  const advanced = { ...xmr, scannedHeight: 110, fraction: 0.55 };
  state = observeScanProgress(state, 'wallet/server', [advanced, wow], 7000);
  state = observeScanProgress(state, 'wallet/server', [advanced, wow], 10000);
  assert.equal(scanProgressStatus(advanced, state.chains.xmr!, 10000).seconds, 3);
  assert.equal(scanProgressStatus(wow, state.chains.wow!, 10000).seconds, 9);
  assert.equal(scanProgressStatus(wow, state.chains.wow!, 10000).status, 'waiting');
  const advancedAgain = { ...advanced, scannedHeight: 120 };
  state = observeScanProgress(state, 'wallet/server', [advancedAgain, wow], 15000);
  assert.equal(state.chains.xmr!.advancedAt, 15000);
  assert.equal(state.chains.wow!.advancedAt, null);
});

test('failed or stale samples cannot assert progress or refresh its clock, including cached higher heights', () => {
  let state = observeScanProgress(null, 'wallet/server', [xmr], 1000);
  const advanced = { ...xmr, scannedHeight: 110 };
  state = observeScanProgress(state, 'wallet/server', [advanced], 5000);
  const prior = state.chains.xmr;
  const stale = { ...xmr, scannedHeight: 150, stale: true };
  state = observeScanProgress(state, 'wallet/server', [stale], 10000);
  assert.equal(state.chains.xmr, prior);
  assert.equal(scanProgressStatus(stale, state.chains.xmr!, 10000).status, 'unavailable');
  state = observeScanProgress(state, 'wallet/server', [advanced], 15000);
  assert.equal(scanProgressStatus(advanced, state.chains.xmr!, 15000).seconds, 10);
  const cold = observeScanProgress(null, 'wallet/server', [stale], 1000);
  assert.equal(cold.chains.xmr!.height, null);
  const fresh = observeScanProgress(cold, 'wallet/server', [advanced], 5000);
  assert.equal(fresh.chains.xmr!.advancedAt, null);
});

test('wallet/backend scope, restarted height, and completed then reappearing scans get new baselines', () => {
  let state = observeScanProgress(null, 'wallet/server', [xmr], 1000);
  state = observeScanProgress(state, 'wallet/server', [{ ...xmr, scannedHeight: 110 }], 2000);
  const scoped = observeScanProgress(state, 'other-wallet/server', [xmr], 3000);
  assert.deepEqual(scoped.chains.xmr, { height: 100, since: 3000, advancedAt: null });
  const backend = observeScanProgress(state, 'wallet/other-server-generation', [xmr], 4000);
  assert.equal(backend.chains.xmr!.advancedAt, null);
  const restarted = observeScanProgress(state, 'wallet/server', [xmr], 5000);
  assert.deepEqual(restarted.chains.xmr, { height: 100, since: 5000, advancedAt: null });
  const complete = observeScanProgress(state, 'wallet/server', [wow], 6000);
  const reappeared = observeScanProgress(complete, 'wallet/server', [xmr, wow], 7000);
  assert.equal(reappeared.chains.xmr!.since, 7000);
  assert.equal(reappeared.chains.xmr!.advancedAt, null);
});


test('display freshness distinguishes live chain samples from cache and failed polling', () => {
  const session = { bootstrap: { userId: 'public-fixture' }, error: null };
  const balance = { scanProgress: { scannedHeight: 100, blockchainHeight: 200, fraction: 0.5 } };
  assert.equal(scanEntryForDisplay('xmr', balance, session).stale, false);
  for (const unavailable of [null, { ...session, bootstrap: { userId: '' } },
    { ...session, lastRefreshFailed: true }, { ...session, error: 'fixture failure' }]) {
    assert.equal(scanEntryForDisplay('xmr', balance, unavailable).stale, true);
  }
  assert.equal(scanEntryForDisplay('xmr', { ...balance, stale: true }, session).stale, true);
  assert.equal(scanEntryForDisplay('xmr', { ...balance, error: 'fixture failure' }, session).stale, true);
});

test('banner renders per-chain remaining blocks and identifies unavailable cached heights', async () => {
  const { h } = await import('preact');
  const { render } = await import('preact-render-to-string');
  const { ScanProgressBanner } = await import('../routes/misc');
  const html = render(h(ScanProgressBanner, { scope: 'public-wallet/server', entries: [
    { ...xmr, scannedHeight: 131, blockchainHeight: 200, fraction: 0 },
    { ...wow, scannedHeight: 67, blockchainHeight: 100, fraction: 0, stale: true },
  ] }));
  assert.match(html, /XMR/);
  assert.match(html, /WOW/);
  assert.match(html, /69 blocks/);
  assert.match(html, /33 blocks/);
  assert.match(html, /waiting/i);
  assert.match(html, /last-known/i);
  assert.match(html, /unavailable/i);
  assert.doesNotMatch(html, /refresh|healthy/i);
});

test('a fresh Grin scan sample stays current even when the amount is provisional', () => {
  const session = { bootstrap: { userId: 'public-fixture' }, error: null };
  const progress = {
    scannedHeight: 100, blockchainHeight: 200, fraction: 0,
    grin: { birthHeight: 100, phase: 'waiting-for-birth' as const },
  };
  assert.equal(scanEntryForDisplay('grin', { scanProgress: progress, stale: true, error: 'still scanning' }, session).stale, false);
  const cached = { ...progress, grin: { ...progress.grin, sampleStale: true as const } };
  assert.equal(scanEntryForDisplay('grin', { scanProgress: cached }, session).stale, true);
  assert.equal(scanEntryForDisplay('grin', { scanProgress: progress }, { ...session, lastRefreshFailed: true }).stale, true);
});

test('Grin banner identifies its birth block and keeps pending coverage below 100%', async () => {
  const { h } = await import('preact');
  const { render } = await import('preact-render-to-string');
  const { ScanProgressBanner } = await import('../routes/misc');
  const show = (entry: ScanEntry) => render(h(ScanProgressBanner, { scope: 'public-wallet/server', entries: [entry] }));
  const waiting: ScanEntry = {
    assetId: 'grin', scannedHeight: 1200, blockchainHeight: 1200, fraction: 0,
    grin: { birthHeight: 1200, phase: 'waiting-for-birth' },
  };
  assert.match(show(waiting), /Grin scan queued from block 1,200/);
  assert.doesNotMatch(show(waiting), /100%|0 blocks remaining/);
  const active: ScanEntry = {
    assetId: 'grin', scannedHeight: 1299, blockchainHeight: 1300, fraction: 0.999,
    grin: { birthHeight: 1200, phase: 'scanning' },
  };
  assert.match(show(active), /99%/);
  assert.doesNotMatch(show(active), /(?:>|width:)100%/);
  const pending: ScanEntry = { ...active, scannedHeight: 1300, grin: { birthHeight: 1200, phase: 'awaiting-coverage' } };
  assert.match(show(pending), /Finishing Grin scan/);
  assert.doesNotMatch(show(pending), /100%|0 blocks remaining/);
});
