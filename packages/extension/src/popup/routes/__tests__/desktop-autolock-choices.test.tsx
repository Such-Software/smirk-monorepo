import assert from 'node:assert/strict';
import test from 'node:test';
import { h } from 'preact';
import { render } from 'preact-render-to-string';
import { DesktopAutoLockChoices } from '../desktop-autolock-choices';

test('desktop immediate and timed choices use inline, labeled native radio controls', () => {
  const html = render(h(DesktopAutoLockChoices, {
    value: 0,
    options: [{ value: 0, label: 'Immediately when you switch apps' }, { value: 5, label: '5 minutes of inactivity' }],
    onChange() {},
  }));
  assert.match(html, /<fieldset[^>]*>.*<legend[^>]*>Auto-lock wallet<\/legend>/);
  assert.match(html, /<label[^>]*><input type="radio" name="desktop-auto-lock" value="0" checked [^>]*\/>Immediately when you switch apps<\/label>/);
  assert.match(html, /<label[^>]*><input type="radio" name="desktop-auto-lock" value="5" [^>]*\/>5 minutes of inactivity<\/label>/);
  assert.doesNotMatch(html, /<select/);
});
