import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { afterDmAccepted, DmComposer } from '../dm-composer';
import { byTestId, click, installMiniDom, isDisabled, miniDocument, type MiniElement } from '../../../../ui/src/components/__tests__/mini-dom';

let root: MiniElement | undefined;
let restore: (() => void) | undefined;
afterEach(() => { if (root) render(null, root as unknown as Element); restore?.(); root = undefined; });
function mount(text: string, cooldownMs = 0, disabled = false, sending = false) {
  if (!root) { restore = installMiniDom(); root = miniDocument.createElement('div'); }
  let sends = 0; const edits: string[] = [];
  render(h(DmComposer, { text, cooldownMs, disabled, sending, onText: (v: string) => edits.push(v), onSend: () => { sends++; } }), root as unknown as Element);
  return { count: byTestId(root, 'dm-text-count')!, button: byTestId(root, 'dm-send-btn')!,
    input: byTestId(root, 'dm-text-input')!, root, sends: () => sends, edits };
}

test('visible counter counts Unicode code points rather than UTF16 units', () => {
  const f = mount('😀'.repeat(480));
  assert.equal(f.count.textContent, '480/480'); assert.equal(isDisabled(f.button), false);
  click(f.button); assert.equal(f.sends(), 1);
  assert.equal(f.input.getAttribute('aria-describedby'), 'dm-text-count');
});

test('overlong paste stays intact and cannot send', () => {
  const text = '😀'.repeat(481); const f = mount(text);
  assert.match(f.count.textContent, /481\/480/); assert.equal(isDisabled(f.button), true);
  assert.equal(click(f.button), false); assert.equal(f.sends(), 0);
  assert.equal(f.input.getAttribute('value'), text, 'never truncate the draft');
  assert.equal(f.input.getAttribute('aria-invalid'), 'true');
});

test('combining marks and emoji joiners are explicit separate code points', () => {
  const f = mount('e\u0301👩‍💻'); assert.equal(f.count.textContent, '5/480');
});

test('invalid scalar and blank draft cannot send; existing whitespace omission matches count', () => {
  assert.equal(isDisabled(mount('\ud800').button), true);
  assert.equal(isDisabled(mount('   ').button), true);
  assert.equal(mount('  hello  ').count.textContent, '5/480');
});

test('cooldown visibly blocks sends, then releases without discarding the draft', () => {
  let f = mount('retained message', 1501);
  assert.match(byTestId(f.root, 'dm-cooldown')!.textContent, /2 seconds/);
  assert.equal(click(f.button), false);
  f = mount('retained message', 0); assert.equal(byTestId(f.root, 'dm-cooldown'), null);
  assert.equal(click(f.button), true); assert.equal(f.sends(), 1);
});

test('host disabled and in-flight sending cannot be bypassed by clicking', () => {
  assert.equal(click(mount('draft', 0, true).button), false);
  assert.equal(click(mount('draft', 0, false, true).button), false);
});

test('a delayed relay acknowledgement leaves newer text or a new recipient intact', () => {
  const sent = { recipient: 'alice', text: 'First message' };
  assert.deepEqual(afterDmAccepted({ ...sent }, sent), { recipient: 'alice', text: '' });
  for (const current of [{ ...sent, text: 'Next message' }, { ...sent, recipient: 'bob' }]) {
    assert.equal(afterDmAccepted(current, sent), current);
  }
});
