/** @jsx h */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { useState } from 'preact/hooks';
import { act } from 'preact/test-utils';
import { miniDocument, buttonsByText, click } from '../../../../../ui/src/components/__tests__/mini-dom';
import { OnboardingConnection } from '../onboarding-connection';
import { actionDialogFixture } from '../../__tests__/action-dialog-fixture';
import type { DesktopTransportStartup, PrivateTransportController, TorStatusView } from '../../private-transport-controller';

const off: TorStatusView = { state: 'off' };
const starting: TorStatusView = { state: 'starting', fraction: 0.1, blocked: null };
const ready: TorStatusView = { state: 'ready', adopted: false };

function fixture(startup: DesktopTransportStartup, overrides: Partial<PrivateTransportController> = {}, savedDirect = false) {
  const dom = actionDialogFixture();
  const host = miniDocument.createElement('div');
  const element = host as unknown as Element;
  const events: string[] = [];
  const controller: PrivateTransportController = {
    async choice() { return null; },
    async status() { return off; },
    async enable() { return starting; },
    async disable() { events.push('disable Tor'); return off; },
    async probeLocal() { return []; },
    ...overrides,
  };
  function App() {
    const [continued, setContinued] = useState(false);
    return continued
      ? <div>{['Create wallet', 'Import wallet', 'Choose server', 'Restore wallet'].map(action => (
          <button key={action} onClick={() => events.push(action)}>{action}</button>
        ))}</div>
      : <OnboardingConnection
          startup={startup} controller={startup === 'absent' ? undefined : controller}
          readDirectChoice={async () => savedDirect}
          rememberDirectChoice={async () => { events.push('save direct'); }}
          onContinue={() => { events.push('setup admitted'); setContinued(true); }}
        />;
  }
  return {
    async mount() {
      await act(async () => render(h(App, {}), element));
      await act(async () => {});
    },
    async press(label: string) {
      const button = buttonsByText(host, new RegExp(`^${label}$`))[0];
      assert.ok(button, `Missing ${label}`);
      await act(async () => click(button));
    },
    assertBlocked() {
      assert.doesNotMatch(host.textContent, /Create wallet|Import wallet|Choose server|Restore wallet/);
      assert.ok(!events.includes('setup admitted'));
    },
    host, events,
    close() { render(null, element); dom.close(); },
  };
}

test('fresh setup requires an explicit direct choice before the setup or picker appears', async () => {
  const f = fixture('off');
  try {
    await f.mount();
    f.assertBlocked();
    assert.deepEqual(f.events, []);
    await f.press('Continue without Tor');
    assert.match(f.host.textContent, /Create walletImport walletChoose serverRestore wallet/);
    assert.deepEqual(f.events, ['save direct', 'setup admitted']);
  } finally {
    f.close();
  }
});

test('Tor startup holds Create, Import and server probing until the native circuit is ready', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let state: TorStatusView = starting;
  const f = fixture('off', {
    async enable(choice) {
      assert.deepEqual(choice, { mode: 'managed' });
      return starting;
    },
    async status() { return state; },
  });
  try {
    await f.mount();
    await f.press('Use built-in Tor');
    assert.match(f.host.textContent, /Connecting to Tor/);
    f.assertBlocked();
    await act(async () => t.mock.timers.tick(1_000));
    f.assertBlocked();
    state = ready;
    await act(async () => t.mock.timers.tick(1_000));
    assert.deepEqual(f.events, ['setup admitted']);
  } finally {
    f.close();
  }
});

test('an unavailable remembered Tor stays paused on restart despite an old direct acknowledgement', async () => {
  const f = fixture('failed', {
    async choice() { return { mode: 'managed' }; },
    async status() { return ready; }, // A sidecar status cannot undo failed route setup.
    async enable() { throw Error('unavailable'); },
  }, true);
  try {
    await f.mount();
    f.assertBlocked();
    assert.match(f.host.textContent, /Tor is unavailable/);
    await f.press('Use built-in Tor');
    f.assertBlocked();
    await f.press('Continue without Tor');
    assert.deepEqual(f.events, ['disable Tor', 'save direct', 'setup admitted']);
  } finally {
    f.close();
  }
});

test('an unreadable native preference cannot silently reuse the prior direct choice', async () => {
  const f = fixture('failed', { async choice() { throw Error('unreadable'); } }, true);
  try {
    await f.mount();
    f.assertBlocked();
    assert.match(f.host.textContent, /saved connection choice could not be read/);
    assert.deepEqual(f.events, []);
  } finally {
    f.close();
  }
});


test('a previous direct choice or a ready remembered Tor resumes setup without another prompt', async () => {
  for (const mode of ['off', 'on'] as const) {
    const f = fixture(mode, {
      async choice() { return mode === 'on' ? { mode: 'managed' } : null; },
      async status() { return ready; },
    }, mode === 'off');
    try {
      await f.mount();
      assert.deepEqual(f.events, ['setup admitted']);
      assert.match(f.host.textContent, /Create wallet/);
    } finally {
      f.close();
    }
  }
});

test('first use adopts only the explicitly selected and freshly detected port', async () => {
  let available = true;
  const enabled: unknown[] = [];
  const f = fixture('off', {
    async probeLocal() { return available ? [9150] : []; },
    async enable(choice) { enabled.push(choice); return ready; },
  });
  try {
    await f.mount();
    f.assertBlocked();
    assert.match(f.host.textContent, /9050\) · Not detected/);
    assert.match(f.host.textContent, /9150\) · Detected/);
    assert.doesNotMatch(f.host.textContent, /Tor Browser/);
    available = false;
    await f.press('Use local SOCKS \\(9150\\) · Detected');
    assert.deepEqual(enabled, []);
    assert.match(f.host.textContent, /stopped answering/);
    available = true;
    await f.press('Use local SOCKS \\(9150\\) · Detected');
    assert.deepEqual(enabled, [{ mode: 'adopt', port: 9150 }]);
    assert.deepEqual(f.events, ['setup admitted']);
  } finally {
    f.close();
  }
});
