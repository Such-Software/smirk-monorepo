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
  assert.match(html, /Messaging and swaps still connect directly/);
});
