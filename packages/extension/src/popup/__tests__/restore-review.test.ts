import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retainReviewedRestoreChoices, restoreReviewNotice } from '../restore-review';
import { preflightImport } from '../../../../core/src/restore-plan';
import { SmirkApi } from '../../../../core/src/api';

const current = () => {};
test('failed preflight preserves the previous choices and admitted context', async () => {
  let writes = 0, retirements = 0;
  await assert.rejects(retainReviewedRestoreChoices({ assertCurrent: current,
    preflight: async () => { throw new Error('Origin unavailable'); },
    persist: async () => { writes++; }, retirePrevious: () => { retirements++; },
  }));
  assert.equal(writes, 0); assert.equal(retirements, 0);
});
test('retirement follows successful durable readback; failed storage keeps the previous context', async () => {
  const events: string[] = [];
  await retainReviewedRestoreChoices({ assertCurrent: current,
    preflight: async () => { events.push('verified'); }, persist: async () => { events.push('retained'); },
    retirePrevious: () => { events.push('retired'); },
  });
  assert.deepEqual(events, ['verified', 'retained', 'retired']);
  await assert.rejects(retainReviewedRestoreChoices({ assertCurrent: current, preflight: async () => {},
    persist: async () => { throw new Error('Readback unavailable'); }, retirePrevious: () => { events.push('unexpected'); },
  }));
  assert(!events.includes('unexpected'));
});
test('a changed backend or wallet during preflight never replaces choices or retires another context', async () => {
  let live = true, writes = 0, retired = false;
  await assert.rejects(retainReviewedRestoreChoices({ assertCurrent: () => { if (!live) throw new Error('Changed'); },
    preflight: async () => { live = false; }, persist: async () => { writes++; }, retirePrevious: () => { retired = true; },
  }));
  assert.equal(writes, 0); assert.equal(retired, false);
});
test('actual Grin repair preflight rejects missing history, then retains real block zero without registration', async () => {
  const api = new SmirkApi({ baseUrl: 'https://restore.invalid/api/v1' });
  api.getCapabilities = async () => ({ data: { contract_version: 1, features: { grin_retained_origin_v2: true }, chains: { grin: { enabled: true } }, restore: { policy: 'existing-only' } } });
  api.checkRestore = async () => ({ data: { exists: true, keysValid: true } });
  let exists = false, scans = 0, writes = 0, retired = false;
  api.getGrinRestoreOrigin = async () => ({ data: { version: 2, exists, start_height: exists ? 0 : null, scan_height: exists ? 100 : null, scan_generation: exists ? 0 : null, completed_scan_generation: exists ? 0 : null } });
  api.scanGrin = async () => { scans++; throw new Error('No scan expected'); };
  const intent = { kind: 'import' as const, assets: { xmr: { kind: 'skip' as const }, wow: { kind: 'skip' as const }, grin: { kind: 'resume' as const } } };
  const run = () => retainReviewedRestoreChoices({ assertCurrent: current,
    preflight: () => preflightImport(api, { fingerprint: 'a'.repeat(64), keys: [] }, intent, { verifyRetainedGrin: true, grinRewindHash: '1'.repeat(64) }),
    persist: async () => { writes++; }, retirePrevious: () => { retired = true; },
  });
  await assert.rejects(run(), error => { assert.equal(restoreReviewNotice(error).pending, false); return true; }); assert.equal(writes, 0); assert.equal(retired, false);
  exists = true;
  api.getGrinRestoreOrigin = async () => ({ data: { version: 2, exists: true, start_height: 0, scan_height: 0, scan_generation: 1, completed_scan_generation: -1 } });
  await assert.rejects(run(), error => { assert.equal(restoreReviewNotice(error).pending, true); return true; });
  assert.equal(writes, 0); assert.equal(retired, false);
  api.getGrinRestoreOrigin = async () => ({ data: { version: 2, exists: true, start_height: 0, scan_height: 100, scan_generation: 1, completed_scan_generation: 1 } });
  await run(); assert.equal(writes, 1); assert.equal(retired, true); assert.equal(scans, 0);
});
