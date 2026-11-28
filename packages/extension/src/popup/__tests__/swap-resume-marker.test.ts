import test from 'node:test';
import assert from 'node:assert/strict';
import { clearRecoveredReminder, readSwapReminder, updateSwapReminder } from '../swap-resume-marker';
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
