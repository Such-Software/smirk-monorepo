import test from 'node:test';
import assert from 'node:assert/strict';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';
import { ensureOrdinarySwapEnrollment } from '../ordinary-swap-enrollment';
import { nativePairFromAssets, type NativeChainPair, type WalletKeystore, type UnlockedWallet } from '@smirk/core';

function model(ltcMode: 'legacy' | 'ledger', wowMode: 'legacy' | 'ledger', failure?: Error, pair:Readonly<NativeChainPair>=nativePairFromAssets('ltc','wow')) {
  const events: string[] = [];
  const wallet={} as UnlockedWallet;
  const selected=(value:unknown,asset:string,expected:string)=>{assert.equal(value,wallet);assert.equal(asset,expected);};
  let ltc = ltcMode, wow = wowMode;
  const owner = {
    async beginUtxoSpend(value:unknown,asset:string) { selected(value,asset,pair.utxo); events.push('open-ltc'); return { mode: ltc, assertCurrent() { events.push('check-ltc'); }, async close() { events.push('close-ltc'); } }; },
    async beginPrivacySpend(value:unknown,asset:string) { selected(value,asset,pair.privacy);
      events.push('open-wow');
      if (failure) throw failure;
      if (wow === 'legacy') throw new WowLedgerRefusal('ledger_enrollment_required');
      return { mode: wow, assertCurrent() { events.push('check-wow'); }, async close() { events.push('close-wow'); } };
    },
    async installUtxoSpendLedger(value:unknown,asset:string) { selected(value,asset,pair.utxo); events.push('install-ltc'); ltc = 'ledger'; },
    async installPrivacySpendLedger(value:unknown,asset:string) { selected(value,asset,pair.privacy); events.push('install-wow'); wow = 'ledger'; },
  } as unknown as WalletKeystore;
  return { owner, wallet, events, pair };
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

for(const [utxo,privacy] of [['btc','xmr'],['btc','wow'],['ltc','xmr']] as const)test(`${utxo}/${privacy} enrollment inspects both selected ledgers before installing`,async()=>{
 const pair=nativePairFromAssets(utxo,privacy),m=model('legacy','legacy',undefined,pair);
 await ensureOrdinarySwapEnrollment(m.owner,m.wallet,()=>{},pair);
 assert.ok(m.events.indexOf('install-ltc')>m.events.indexOf('open-wow'));
 assert.equal(m.events.filter(value=>value==='install-ltc').length,1);assert.equal(m.events.filter(value=>value==='install-wow').length,1);
 const canceled=model('legacy','legacy',undefined,pair);let checks=0;
 await assert.rejects(ensureOrdinarySwapEnrollment(canceled.owner,canceled.wallet,()=>{if(++checks===4)throw Error('canceled');},pair));
 assert.ok(!canceled.events.some(value=>value.startsWith('install-')));assert.ok(canceled.events.includes('close-ltc'));
});
