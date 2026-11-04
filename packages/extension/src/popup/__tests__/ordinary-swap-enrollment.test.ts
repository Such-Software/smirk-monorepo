import test from 'node:test';
import assert from 'node:assert/strict';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';
import { ensureOrdinarySwapEnrollment } from '../ordinary-swap-enrollment';
import type { WalletKeystore, UnlockedWallet } from '@smirk/core';

function model(ltcMode: 'legacy' | 'ledger', wowMode: 'legacy' | 'ledger', failure?: Error) {
  const events: string[] = [];
  let ltc = ltcMode, wow = wowMode;
  const owner = {
    async beginLtcSpend() { events.push('open-ltc'); return { mode: ltc, assertCurrent() { events.push('check-ltc'); }, async close() { events.push('close-ltc'); } }; },
    async beginWowSpend() {
      events.push('open-wow');
      if (failure) throw failure;
      if (wow === 'legacy') throw new WowLedgerRefusal('ledger_enrollment_required');
      return { mode: wow, assertCurrent() { events.push('check-wow'); }, async close() { events.push('close-wow'); } };
    },
    async installLtcSpendLedger() { events.push('install-ltc'); ltc = 'ledger'; },
    async installWowSpendLedger() { events.push('install-wow'); wow = 'ledger'; },
  } as unknown as WalletKeystore;
  return { owner, wallet: {} as UnlockedWallet, events };
}

test('existing ordinary ledger enrollment reopens both ledgers without installing', async () => {
  const m = model('ledger', 'ledger');
  await ensureOrdinarySwapEnrollment(m.owner, m.wallet, () => m.events.push('current'));
  assert.equal(m.events.filter(event => event.startsWith('install-')).length, 0);
  assert.equal(m.events.filter(event => event === 'close-ltc').length, 2);
  assert.equal(m.events.filter(event => event === 'close-wow').length, 2);
});

test('absent ordinary ledgers install only after both enrollment inspections', async () => {
  const m = model('legacy', 'legacy');
  await ensureOrdinarySwapEnrollment(m.owner, m.wallet, () => m.events.push('current'));
  const firstInstall = m.events.findIndex(event => event.startsWith('install-'));
  assert.ok(firstInstall > m.events.indexOf('open-ltc'));
  assert.ok(firstInstall > m.events.indexOf('open-wow'));
  assert.ok(m.events.includes('install-ltc'));
  assert.ok(m.events.includes('install-wow'));
});

test('incomplete WOW enrollment refuses before any ledger installation', async () => {
  const m = model('legacy', 'legacy', new WowLedgerRefusal('installation_incomplete'));
  await assert.rejects(ensureOrdinarySwapEnrollment(m.owner, m.wallet, () => m.events.push('current')),
    error => error instanceof WowLedgerRefusal && error.cause === 'installation_incomplete');
  assert.equal(m.events.some(event => event.startsWith('install-')), false);
});
