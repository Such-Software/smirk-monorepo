import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { h, render } from 'preact';
import { NativeSwapRecovery, type NativeSwapRecoveryProps, type NativeSwapRecoverySummary } from '../NativeSwapRecovery';
import { byTestId, click, installMiniDom, isDisabled, miniDocument, type MiniElement } from './mini-dom';

const hash = (n: number) => n.toString(16).padStart(64, '0');
const row = (phase: 'Pending' | 'Ready', n = 1): NativeSwapRecoverySummary => ({ id: hash(n), phase,
  backendIdentity32: hash(20), unsignedLockTxid: hash(30), fundingValidUntil: '2000000000' });
let root: MiniElement, restore: () => void, refreshes: number, opens: string[];
const show = (result: NativeSwapRecoveryProps['result'], backend: string | null = hash(20)) => render(h(NativeSwapRecovery,
  { result, canOpen: true, currentBackendIdentity32: backend, onRefresh: () => { refreshes++; }, onOpen: id => { opens.push(id); } }), root as unknown as Element);
const element = (id: string) => { const value = byTestId(root, id); assert.ok(value); return value; };
beforeEach(() => { restore = installMiniDom(); root = miniDocument.createElement('div'); refreshes = 0; opens = []; });
afterEach(() => { render(null, root as unknown as Element); restore(); });

test('mounting and prop changes never load, poll or open; load and refresh are explicit', () => {
  show({ state: 'not-loaded' }); assert.equal(refreshes, 0); assert.deepEqual(opens, []);
  click(element('native-recovery-refresh')); assert.equal(refreshes, 1);
  show({ state: 'loading' }); const busy = element('native-recovery-refresh'); assert.ok(isDisabled(busy));
  busy.removeAttribute('disabled'); click(busy); assert.equal(refreshes, 1);
  show({ state: 'ready', summaries: [] }); assert.match(root.textContent, /authenticated wallet catalog/);
  assert.equal(refreshes, 1); click(element('native-recovery-refresh')); assert.equal(refreshes, 2);
});

test('Pending is incomplete, Ready describes retained recovery only, and only an explicit matching-backend open is forwarded', () => {
  const pending = row('Pending'), ready = row('Ready', 2);
  show({ state: 'ready', summaries: [pending, ready] });
  assert.match(root.textContent, /does not prove.*funded or completed/);
  assert.match(element(`native-recovery-${pending.id}`).textContent, /Preparation incomplete/);
  assert.match(element(`native-recovery-${ready.id}`).textContent, /Recovery record available/);
  const unavailable = element(`native-recovery-open-${pending.id}`); assert.ok(isDisabled(unavailable));
  unavailable.removeAttribute('disabled'); click(unavailable); assert.deepEqual(opens, []);
  click(element(`native-recovery-open-${ready.id}`)); assert.deepEqual(opens, [ready.id]);
  assert.equal(refreshes, 0);
});

test('different or unknown selected backend blocks open including a forced disabled event', () => {
  const ready = row('Ready');
  for (const backend of [hash(21), null]) {
    show({ state: 'ready', summaries: [ready] }, backend); assert.match(root.textContent, /Cannot resume with the chosen backend/);
    const button = element(`native-recovery-open-${ready.id}`); assert.ok(isDisabled(button));
    button.removeAttribute('disabled'); click(button); button.setAttribute('disabled', '');
  }
  assert.deepEqual(opens, []);
});

test('unavailable, conflict, corrupt and locked are distinct unknown states, never empty or successful history', () => {
  const messages: string[] = [];
  for (const reason of ['unavailable', 'conflict', 'corrupt', 'locked'] as const) {
    show({ state: 'unknown', reason }); messages.push(root.textContent);
    assert.ok(!root.textContent.includes('No recovery records were found'));
    assert.equal(byTestId(root, `native-recovery-open-${hash(1)}`), null);
  }
  for (let n = 0; n < messages.length; n++) for (let m = n + 1; m < messages.length; m++) assert.notEqual(messages[n], messages[m]);
  assert.equal(refreshes, 0); assert.deepEqual(opens, []);
});

test('new controlled results replace stale rows, and malformed or duplicate summaries refuse presentation as usable records', () => {
  const first = row('Ready'), next = row('Ready', 2);
  show({ state: 'ready', summaries: [first] }); show({ state: 'ready', summaries: [next] });
  assert.equal(byTestId(root, `native-recovery-open-${first.id}`), null);
  for (const summaries of [[next, next], [{ ...next, phase: 'Completed' }], [{ ...next, fundingValidUntil: '18446744073709551616' }]]) {
    show({ state: 'ready', summaries: summaries as NativeSwapRecoverySummary[] });
    assert.match(root.textContent, /status is unknown/); assert.equal(byTestId(root, `native-recovery-open-${next.id}`), null);
  }
  assert.deepEqual(opens, []);
});

test('Ready and matching backend alone never enable opening; refresh remains explicit and usable', () => {
 const ready = row('Ready'); render(h(NativeSwapRecovery, { result: { state: 'ready', summaries: [ready] }, currentBackendIdentity32: ready.backendIdentity32,
 onRefresh: () => { refreshes++; }, onOpen: id => { opens.push(id); } }), root as unknown as Element);
 const open = element(`native-recovery-open-${ready.id}`); assert.ok(isDisabled(open)); open.removeAttribute('disabled'); click(open); assert.deepEqual(opens, []);
 click(element('native-recovery-refresh')); assert.equal(refreshes, 1); assert.match(root.textContent, /Opening recovery records is unavailable/);
});

test('received-payment inspection is explicit and preserves Ready and backend restrictions',()=>{
 const selected=row('Ready'),pending=row('Pending',2),inspected:string[]=[];
 const display=(backend:string)=>render(h(NativeSwapRecovery,{result:{state:'ready',summaries:[selected,pending]},currentBackendIdentity32:backend,canOpen:true,onRefresh(){},onOpen(){throw Error('Unexpected ordinary open');},onInspectFunded:id=>inspected.push(id)}),root as unknown as Element);
 display(hash(20));assert.deepEqual(inspected,[]);
 const denied=element(`native-recovery-credit-${pending.id}`);denied.removeAttribute('disabled');click(denied);assert.deepEqual(inspected,[]);
 click(element(`native-recovery-credit-${selected.id}`));assert.deepEqual(inspected,[selected.id]);
 display(hash(21));const changed=element(`native-recovery-credit-${selected.id}`);changed.removeAttribute('disabled');click(changed);assert.deepEqual(inspected,[selected.id]);
});
