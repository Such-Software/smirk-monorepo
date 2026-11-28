import test from 'node:test';
import assert from 'node:assert/strict';
import { clearRecoveredReminder, dismissLegacySwapReminder, LEGACY_SWAP_RESUME_KEY, legacySwapReminder, readLegacySwapReminder, readSwapReminder, updateSwapReminder } from '../swap-resume-marker';
import type { NativeSwapSessionView } from '../native-swap-session';

function store(): Storage {
  const rows = new Map<string,string>();
  return { get length() { return rows.size; }, clear() { rows.clear(); },
    key(i) { return [...rows.keys()][i] ?? null; }, removeItem(key) { rows.delete(key); },
    setItem(key, value) { rows.set(key, value); }, getItem(key) { return rows.get(key) ?? null; } };
}
function view(reminderId: string, phase: string, funded = false, complete = false) {
  return { taker:{reminderId, phase, tradeDeadline:100, depositOutcome:funded?'submitted':'none',claimCredit:complete?{state:'verified'}:null},
    takerTerms:null, closed:false } as unknown as NativeSwapSessionView;
}
test('restart reminders isolate wallet, backend and simultaneous trades and preserve the funded warning', () => {
  const storage = store(), scope = 'wallet A and backend A';
  updateSwapReminder(storage, scope, 'ltc-wow', view('first','deposit-submitted',true), 20);
  updateSwapReminder(storage, scope, 'btc-xmr', view('second','awaiting-accept'), 20);
  updateSwapReminder(storage, scope, 'ltc-wow', view('first','awaiting-accept'), 20);
  assert.equal(readSwapReminder(storage, 'wallet B and backend A', 30), null);
  assert.equal(readSwapReminder(storage, 'wallet A and backend B', 30), null);
  assert.deepEqual(readSwapReminder(storage, scope, 30), {pair:'ltc-wow',funded:true,recoverable:true,expires:100});
  assert.equal(storage.length, 2);
  updateSwapReminder(storage, scope, 'ltc-wow', view('first','completed',true,true), 40);
  assert.deepEqual(readSwapReminder(storage, scope, 40), {pair:'btc-xmr',funded:false,recoverable:false,expires:100});
  assert.equal(readSwapReminder(storage, scope, 100), null);
  assert.equal(storage.length, 0);
});

test('only verified recovery of the matching deposit clears its reminder', () => {
  const storage = store(), scope = 'scoped backend and wallet';
  const txid = 'af'.repeat(32), active = view('saved','deposit-submitted',true);
  updateSwapReminder(storage, scope, 'btc-xmr', {...active, taker:{
    ...active.taker!, signedDeposit:{txid32:txid, operation32:'ff'.repeat(32), feeAtoms:null}
  }}, 20);
  assert.ok(!storage.getItem(storage.key(0)!)!.includes(txid));
  const recovery = (state: string, transaction32: string) => ({phase:'completed', claimCredit:{state}, metadata:{signedDeposit:{transaction32}}}) as NonNullable<NativeSwapSessionView['followerRecovery']>;
  clearRecoveredReminder(storage, scope, recovery('unknown', txid));
  clearRecoveredReminder(storage, scope, recovery('verified', 'aa'.repeat(32)));
  clearRecoveredReminder(storage, 'another scope', recovery('verified', txid));
  assert.equal(storage.length, 1);
  clearRecoveredReminder(storage, scope, recovery('verified', txid));
  assert.equal(storage.length, 0);
});

test('an actual v0.3.2 extension storage row remains a wallet-only review hint across an upgrade', async () => {
  const row = {schema:1, fingerprint:'wallet_a', pair:'btc-xmr', fundsMayHaveLeft:true, savedAt:12345};
  const reads:string[] = [], dismissals = store();
  const original = { async get(key: string) {
    reads.push(key); return {[key]:row};
  }} as Pick<chrome.storage.StorageArea, 'get'>;
  const read = (fingerprint: string) => readLegacySwapReminder(original, fingerprint, dismissals);
  assert.equal(await read('wallet_b'), null);
  const marker = await read('wallet_a');
  assert.deepEqual(marker, {fingerprint:'wallet_a',pair:'btc-xmr',supportedPair:'btc-xmr',funded:true,savedAt:12345});
  assert.equal(dismissals.length, 0, 'reading under a new backend never adopts or migrates the row');
  assert.ok(reads.every(key => key === 'smirk.swap-resume.v1'));
  assert.equal(LEGACY_SWAP_RESUME_KEY, 'smirk.swap-resume.v1');
  dismissLegacySwapReminder(dismissals, marker!);
  assert.equal(await read('wallet_a'), null);
  assert.equal(row.fundsMayHaveLeft, true, 'dismissal preserves the original v0.3.2 slot');
  row.savedAt++;
  assert.ok(await read('wallet_a'), 'a later record is independently reviewable');
  row.fundsMayHaveLeft = false;
  assert.equal((await read('wallet_a'))?.funded, false);
  assert.equal(legacySwapReminder({...row,pair:'abc-xyz'},'wallet_a')?.supportedPair, null);
  for (const invalid of [null, {}, {...row,schema:2}, {...row,pair:null}, {...row,savedAt:'12345'}, {...row,fundsMayHaveLeft:1}]) {
    assert.equal(legacySwapReminder(invalid, 'wallet_a'), null);
  }
});
