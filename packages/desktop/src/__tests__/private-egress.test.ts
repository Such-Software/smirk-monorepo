import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createDesktopEgress } from '../private-egress';

test('the bundled WebKit policy admits the binary checkpoint IPC origin', () => {
  const path = new URL('../../src-tauri/tauri.conf.json', import.meta.url);
  const config = JSON.parse(readFileSync(path, 'utf8'));
  const directives = config.app.security.csp.split(';').map((part: string) => part.trim().split(/\s+/));
  const connect = directives.find(([name]: string[]) => name === 'connect-src');
  assert.ok(connect?.includes('ipc://localhost'));
});

function fixture() {
  const policies: HTMLMetaElement[] = [];
  const calls: string[] = [];
  let error = false;
  const target = {
    createElement: (tag: string) => { assert.equal(tag, 'meta'); return {}; },
    head: { prepend: (element: HTMLMetaElement) => policies.push(element) },
  } as unknown as Document;
  const egress = createDesktopEgress(target, async command => {
    calls.push(command);
    assert.equal(policies.length, 1);
    if (error) throw new Error('close failed');
  });
  return { policies, calls, egress, fail: (value: boolean) => { error = value; } };
}

test('restricts WebView egress before opening Tor and keeps the policy until native restart', async () => {
  const { egress, policies, calls } = fixture();
  assert.equal(egress.restartRequired(), false);
  await egress.restartDirect();
  assert.deepEqual(calls, []);
  await Promise.all([egress.enter(), egress.enter()]);
  const [{ httpEquiv, content }] = policies;
  assert.equal(httpEquiv, 'Content-Security-Policy');
  assert.match(content, /connect-src 'self' ipc: http:\/\/ipc\.localhost https:\/\/ipc\.localhost;/);
  assert.match(content, /frame-src 'none'/);
  assert.match(content, /form-action 'none'/);
  assert.deepEqual(calls, ['smirk_wallet_enter_private_egress']);
  assert.equal(egress.restartRequired(), true);
  await egress.restartDirect();
  assert.deepEqual(calls, ['smirk_wallet_enter_private_egress', 'smirk_wallet_restart_direct']);
});

test('failed native retirement stays restrictive and can be retried', async () => {
  const { egress, policies, calls, fail } = fixture();
  fail(true);
  await assert.rejects(egress.enter(), /close failed/);
  assert.equal(egress.restartRequired(), true);
  fail(false);
  await egress.enter();
  assert.equal(policies.length, 1);
  assert.equal(calls.length, 2);
});
