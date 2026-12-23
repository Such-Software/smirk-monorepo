import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import { ActiveSwaps, swapAmount } from '../ActiveSwaps';
import { byTestId, click, installMiniDom, miniDocument } from './mini-dom';

test('local and server Trocador records have one action; a same-id THORChain order and BasicSwap stay separate', async () => {
  const restore = installMiniDom();
  const old = options.requestAnimationFrame;
  options.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  const root = miniDocument.createElement('div'),
    node = root as unknown as Element;
  const local = {
    id: 'same',
    pay: '1 LTC',
    receive: '2 WOW',
    status: 'Saved status: waiting',
    testId: 'old-trocador',
    resume: () => {
      opens++;
    },
  };
  const remote = {
    id: 'same',
    fromAsset: 'btc',
    toAsset: 'wow',
    fromAmountAtomic: '100000000',
    toAmountEstimateAtomic: '123',
    depositAddress: 'unrelated',
    status: 'confirming',
    createdAt: '2026-11-28',
  };
  let opens = 0,
    reads = 0;
  try {
    render(
      h(ActiveSwaps, {
        local: [
          { ...local, provider: 'Trocador', evidence: 'local terms' },
          { ...local, provider: 'THORChain', testId: 'thor' },
        ],
        peer: h('div', null, 'BasicSwap'),
        load: async () => {
          reads++;
          return [remote, { ...remote, status: 'finished' }];
        },
        resume: () => {
          throw Error('wrong source');
        },
      }),
      node,
    );
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(reads, 1);
    assert.ok(root.textContent.includes('BasicSwap'));
    assert.ok(root.textContent.includes('1 LTC'));
    assert.ok(root.textContent.includes('Est. receive 2 WOW'));
    assert.ok(root.textContent.includes('Saved status: waiting'));
    assert.equal(root.textContent.includes('Swap history'), false);
    assert.ok(byTestId(root, 'thor'));
    assert.equal(byTestId(root, 'swap-recent-resume-btc-wow'), null);
    const resume = byTestId(root, 'old-trocador')!;
    click(resume);
    await Promise.resolve();
    assert.equal(opens, 1);
    render(null, node);
    click(resume);
    await Promise.resolve();
    assert.equal(opens, 1);
  } finally {
    render(null, node);
    options.requestAnimationFrame = old;
    restore();
  }
});
test('missing estimate stays distinct from an explicitly recorded zero', () => {
  assert.equal(swapAmount('', 'wow'), 'WOW (amount unavailable)');
  assert.equal(swapAmount('0', 'wow'), '0 WOW');
});

test('a provider-expired order appears in history, without an active heading or deposit action', async () => {
  const restore = installMiniDom(), old = options.requestAnimationFrame;
  options.requestAnimationFrame = cb => setTimeout(cb, 0);
  const root = miniDocument.createElement('div'), node = root as unknown as Element;
  const trade = { id: 'expired', fromAsset: 'btc', toAsset: 'ltc', fromAmountAtomic: '500',
    toAmountEstimateAtomic: '', depositAddress: 'recorded', createdAt: '2026-11-29', status: 'expired' };
  try {
    let opened = '';
    render(h(ActiveSwaps, { local: [], load: async () => [trade], resume: row => { opened = row.id; } }), node);
    await new Promise(r => setTimeout(r,30));
    assert.ok(root.textContent.includes('Swap history'));
    assert.ok(!root.textContent.includes('Active swaps'));
    assert.ok(root.textContent.includes('Recorded status: expired'));
    click(byTestId(root,'swap-recent-resume-btc-ltc')!); await Promise.resolve();
    assert.equal(opened,'expired');
  } finally {
    render(null,node); options.requestAnimationFrame=old; restore();
  }
});
