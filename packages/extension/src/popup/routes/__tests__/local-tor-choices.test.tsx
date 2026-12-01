import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { LocalTorChoices, useLocalSocks } from '../local-tor-choices';
import { TorSettings } from '../tor-settings';
import type { PrivateTransportController } from '../../private-transport-controller';
import { actionDialogFixture } from '../../__tests__/action-dialog-fixture';
import { buttonsByText, click } from '../../../../../ui/src/components/__tests__/mini-dom';

const base: PrivateTransportController = {
  status: async () => ({ state: 'off' }),
  choice: async () => null,
  probeLocal: async () => [],
  enable: async () => { throw Error('No enable expected'); },
  disable: async () => { throw Error('No disable expected'); },
};

test('the visible detector refreshes, drops retired replies on hide, and resumes immediately', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = actionDialogFixture();
  const waiting: Array<(ports: number[]) => void> = [];
  const controller = { ...base, probeLocal: () => new Promise<number[]>(resolve => waiting.push(resolve)) };
  const host = f.body as unknown as Element;
  function Page() {
    const detection = useLocalSocks(controller);
    return h(LocalTorChoices, { detection, disabled: false, testId: 'test' });
  }
  try {
    await act(async () => render(h(Page, {}), host));
    assert.match(f.body.textContent, /9050 · Checking/);
    await act(async () => waiting[0]!([9050]));
    assert.match(f.body.textContent, /9050 · Detected/);
    await act(async () => t.mock.timers.tick(3_000));
    assert.equal(waiting.length, 2);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => f.emit('visibilitychange'));
    await act(async () => waiting[1]!([9150]));
    await act(async () => t.mock.timers.tick(6_000));
    assert.equal(waiting.length, 2);
    assert.doesNotMatch(f.body.textContent, /9150 · Detected/);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    await act(async () => f.emit('visibilitychange'));
    await act(async () => waiting[2]!([9150]));
    assert.match(f.body.textContent, /9050 · Not detected/);
    assert.match(f.body.textContent, /9150 · Detected/);
  } finally {
    render(null, host);
    f.close();
  }
});

test('Connections shows an adopted listener going offline and recovering without automatic fallback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = actionDialogFixture();
  const host = f.body as unknown as Element;
  let available = true;
  const changed: unknown[] = [];
  const controller: PrivateTransportController = {
    ...base,
    async status() { return available ? { state: 'ready', adopted: true } : { state: 'failed', reason: 'listener closed' }; },
    async choice() { return { mode: 'adopt', port: 9050 }; },
    async probeLocal() { return available ? [9050] : []; },
    async enableAfterRestart(choice) {
      changed.push(choice);
      return { state: 'starting', fraction: 0, blocked: null };
    },
  };
  try {
    await act(async () => render(h(TorSettings, { controller }), host));
    await act(async () => {});
    assert.match(f.body.textContent, /Using local SOCKS on port 9050/);
    assert.match(f.body.textContent, /9050 · Detected/);
    available = false;
    await act(async () => t.mock.timers.tick(3_000));
    await act(async () => {});
    assert.match(f.body.textContent, /9050 is unavailable. Requests stay on that route/);
    assert.match(f.body.textContent, /9050\) · Not detected/);
    assert.equal(buttonsByText(f.body, /Restart with built-in Tor/).length, 1);
    assert.deepEqual(changed, []);
    available = true;
    await act(async () => t.mock.timers.tick(3_000));
    await act(async () => {});
    assert.match(f.body.textContent, /Using local SOCKS on port 9050/);
    assert.match(f.body.textContent, /9050 · Detected/);
    assert.deepEqual(changed, []);
  } finally {
    render(null, host);
    f.close();
  }
});

test('Connections uses the fenced restart flow only after the selected listener revalidates', async () => {
  const f = actionDialogFixture();
  const host = f.body as unknown as Element;
  let available = true;
  const restarted: unknown[] = [];
  const controller: PrivateTransportController = {
    ...base,
    async probeLocal() { return available ? [9150] : []; },
    async enableAfterRestart(choice) {
      restarted.push(choice);
      return { state: 'starting', fraction: 0, blocked: null };
    },
  };
  try {
    await act(async () => render(h(TorSettings, { controller }), host));
    await act(async () => {});
    assert.match(f.body.textContent, /Restart with my Tor \(9150\) · Detected/);
    const button = buttonsByText(f.body, /Restart with my Tor \(9150\)/)[0]!;
    available = false;
    await act(async () => { assert.equal(click(button), true); });
    await act(async () => {});
    assert.match(f.body.textContent, /stopped answering/);
    assert.deepEqual(restarted, []);
    available = true;
    await act(async () => { assert.equal(click(button), true); });
    await act(async () => {});
    assert.deepEqual(restarted, [{ mode: 'adopt', port: 9150 }]);
  } finally {
    render(null, host);
    f.close();
  }
});

test('an unreadable preference leaves the native refusal visible and allows explicit recovery', async () => {
  const f = actionDialogFixture();
  const host = f.body as unknown as Element;
  const controller: PrivateTransportController = {
    ...base,
    async status() { return { state: 'failed', reason: 'The saved Tor choice could not be read' }; },
    async choice() { throw Error('unreadable'); },
  };
  try {
    await act(async () => render(h(TorSettings, { controller }), host));
    await act(async () => {});
    assert.match(f.body.textContent, /Requests to the backend are not sent/);
    assert.equal(buttonsByText(f.body, /Turn off Tor/).length, 1);
  } finally {
    render(null, host);
    f.close();
  }
});
