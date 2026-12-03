import assert from 'node:assert/strict';
import { test } from 'node:test';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { ReceiveScreen } from '../ReceiveScreen';
import { byTestId, click, installMiniDom, miniDocument } from './mini-dom';

test('Receive reports failed writes and confirms a successful retry', async () => {
  const restore = installMiniDom();
  const root = miniDocument.createElement('div');
  let succeed = false;
  const copied: string[] = [];
  try {
    await act(() => render(h(ReceiveScreen, {
      assetIds: ['btc'], initialAssetId: 'btc', handle: 'alice@example.test',
      resolveAddress: () => 'example-address', onExit() {},
      async onCopy(value) {
        if (!succeed) throw Error('Clipboard unavailable');
        copied.push(value);
      },
    }), root as never));
    await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });
    for (const [id, label] of [['receive-copy-btn', 'address'], ['receive-handle', 'handle']] as const) {
      await act(async () => { click(byTestId(root, id)!); });
      assert.match(root.textContent, new RegExp('copy the ' + label + ' manually'));
      assert.doesNotMatch(root.textContent, /Copied/i);
    }
    succeed = true;
    await act(async () => { click(byTestId(root, 'receive-copy-btn')!); });
    assert.deepEqual(copied, ['example-address']);
    assert.match(byTestId(root, 'receive-copy-btn')!.textContent, /Copied/);
    assert.doesNotMatch(root.textContent, /copy the address manually/);
  } finally {
    render(null, root as never);
    restore();
  }
});
