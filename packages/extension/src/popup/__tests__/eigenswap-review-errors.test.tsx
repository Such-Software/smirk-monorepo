import assert from 'node:assert/strict';
import test from 'node:test';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { byTestId, click, installMiniDom, miniDocument, type MiniElement } from '../../../../ui/src/components/__tests__/mini-dom';
import type { EigenCheckpointReader } from '../eigenswap-checkpoint';
import { EigenQuotePanel, installEigenQuoteReader } from '../eigenswap-quote-panel';
import { installEigenSetup } from '../eigenswap-setup';

function dispatch(element: MiniElement, type: 'input' | 'submit') {
  const handlers = element.listeners.get(type);
  assert.ok(handlers && handlers.size);
  for (const handler of handlers) {
    handler.call(element, { type, currentTarget: element, target: element, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} });
  }
}

// Exercise the form and the async setup boundary together. Both native calls are
// fixtures and the reader deliberately has no signing or submission functions.
for (const [failure, message] of [
  ['eigen-chain-source-unavailable', 'Could not verify the wallet server'],
  ['eigen-connect-failed', 'Could not connect to the maker'],
  ['eigen-setup-stream', 'before input proofs'],
  ['eigen-stream-after-proofs', 'may have received'],
  ['eigen-quote-changed', 'changed the terms'],
  ['eigen-fee-rate-1000-1063-6378', 'Maker fee rate 1 sat/vB. Wallet accepts 1.063–6.378 sat/vB.'],
  ['eigen-fee-path-7000-6979', 'One swap path costs 7000 sat. Wallet limit 6979 sat.'],
  ['eigen-fee-multiplier', 'redeem fee multiplier'],
  ['eigen-fee-deposit', 'refund deposit'],
  ['eigen-fee-dust', 'too small'],
  ['eigen-fee-amount', 'lock amount is invalid'],
  ['eigen-fee-overflow', 'calculate these fees safely'],
  ['eigen-setup-refused', 'Check Saved EigenSwaps'],
] as const) {
  test(`Desktop reports ${failure} without repeating review or offering a lock`, async () => {
    const teardown = installMiniDom();
    const root = miniDocument.createElement('div');
    const field = (id: string) => byTestId(root, 'eigen-' + id)!;
    async function fill(id: string, value: string) {
      await act(async () => {
        const el = field(id);
        Object.assign(el, { value });
        dispatch(el, 'input');
      });
    }
    try {
      const calls: string[] = [];
      const reader = {
        async walletSetupTerms() { return { checkpointKey: new Uint8Array(32), assertCurrent() {} }; },
      } as unknown as EigenCheckpointReader;
      installEigenQuoteReader(async () => {
        calls.push('quote');
        return { makerPeer: 'fixture', priceSatPerXmr: '848711', minSat: '10000', maxSat: '7100000', depositRatio: '0' };
      });
      installEigenSetup(async () => { calls.push('setup'); throw failure; });
      await act(async () => render(h(EigenQuotePanel, { reader, initiallyOpen: true }), root as unknown as Element));
      await fill('peer', 'fixture');
      await fill('address', 'offline-only');
      await act(async () => dispatch(field('check-quote').parentNode as MiniElement, 'submit'));
      await fill('amount', '0.0002');
      await fill('fee', '500');
      assert.ok(root.textContent.includes('0.023565147617 XMR'));
      await act(async () => { assert.ok(click(field('review'))); });
      await act(() => new Promise<void>(resolve => setTimeout(resolve, 0)));
      assert.ok(root.textContent.includes(message));
      assert.equal(byTestId(root, 'eigen-confirm'), null);
      assert.deepEqual(calls, ['quote', 'setup']);
    } finally {
      render(null, root as unknown as Element);
      teardown();
    }
  });
}
