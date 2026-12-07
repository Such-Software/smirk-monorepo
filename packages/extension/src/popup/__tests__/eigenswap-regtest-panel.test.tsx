import assert from 'node:assert/strict';
import test from 'node:test';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { buttonsByText, installMiniDom, miniDocument, type MiniElement } from '../../../../ui/src/components/__tests__/mini-dom';
import type { EigenCheckpointReader } from '../eigenswap-checkpoint';
import { EigenRegtestPanel, installEigenOrder } from '../eigenswap-regtest-panel';

test('a bound private order can only be continued from its approving wallet', async () => {
  const restore = installMiniDom();
  const root = miniDocument.createElement('div');
  const calls: string[] = [];
  installEigenOrder(async ({action}) => {
    calls.push(String(action));
    if (action === 'available') return { initialized: true, savedOrder: true, backupWallet: 'first' };
    return { trade: { swap_id: 'ab'.repeat(16), stage: 'btc-locked', terminal: false } };
  });
  try {
    for (const [walletId,savedId,canResume] of [['first',undefined,true], ['second',undefined,false], ['first','ab'.repeat(16),true], ['first','cd'.repeat(16),false]] as const) {
      const recovery = { walletId } as EigenCheckpointReader;
      act(() => render(h(EigenRegtestPanel, {key: walletId + (savedId ?? ''), recovery, ...(savedId ? {savedId} : {})}), root as unknown as Element));
      const panel = root.childNodes[0] as MiniElement & {open: boolean};
      panel.open = true;
      await act(async () => {
        for (const [name, handlers] of panel.listeners) {
          if (name.toLowerCase() !== 'toggle') continue;
          for (const handler of handlers) handler.call(panel, {type: name, currentTarget: panel, target: panel, defaultPrevented: false, preventDefault() {}, stopPropagation() {}});
        }
      });
      await act(() => new Promise(resolve => setTimeout(resolve, 0)));
      assert.equal(buttonsByText(root, /Continue approved order/).length, canResume ? 1 : 0);
      if (savedId && !canResume) assert.match(root.textContent, /no matching local execution record/);
      if (walletId === 'second') assert.match(root.textContent, /Unlock the wallet that approved/);
    }
    assert.deepEqual(calls, Array(4).fill(['available','status']).flat());
  } finally {
    render(null, root as unknown as Element);
    restore();
  }
});
