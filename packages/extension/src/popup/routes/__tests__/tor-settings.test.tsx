import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h } from 'preact';
import { TorSettings } from '../tor-settings';
import type { PrivateTransportController } from '../../private-transport-controller';

const controller: PrivateTransportController = {
  status: async () => ({ state: 'off' }),
  probeLocal: async () => [],
  enable: async () => ({ state: 'ready', adopted: false }),
  disable: async () => ({ state: 'off' }),
  choice: async () => null,
};

test('the extension build, which has no controller, shows no Tor section', async () => {
  const { render } = await import('preact-render-to-string');
  assert.equal(render(h(TorSettings, { controller: undefined })), '');
});

test('with the desktop controller the section explains itself before it acts', async () => {
  const { render } = await import('preact-render-to-string');
  const html = render(h(TorSettings, { controller }));
  assert.match(html, /data-testid="settings-tor"/);
  // The scope of what goes over Tor is said up front, including what does not.
  assert.match(html, /Browse, external links, updates and the local swap engine are paused/);
});

test('Connections can explain a missing native Tor capability without offering a nonfunctional toggle', async () => {
  const { render } = await import('preact-render-to-string');
  const html = render(h(TorSettings, { showUnavailable: true }));
  assert.match(html, /Tor is unavailable in this desktop build/);
  assert.doesNotMatch(html, /Use built-in Tor/);
});

test('Tor settings find a controller installed after their module was loaded', async () => {
  const { render } = await import('preact-render-to-string');
  const host = globalThis as typeof globalThis & { __smirk_private_transport__?: PrivateTransportController };
  const old = host.__smirk_private_transport__;
  host.__smirk_private_transport__ = controller;
  try {
    assert.match(render(h(TorSettings, {})), /Use built-in Tor/);
  } finally {
    if (old) host.__smirk_private_transport__ = old;
    else delete host.__smirk_private_transport__;
  }
});

test('settings require a restart to restore a fenced Direct session', async () => {
  const { render } = await import('preact-render-to-string');
  const html = render(h(TorSettings, {
    controller: { ...controller, restartRequired: () => true, restartDirect: async () => {} },
  }));
  assert.match(html, /Restart Smirk to use a direct connection/);
  assert.doesNotMatch(html, /Use built-in Tor/);
});
