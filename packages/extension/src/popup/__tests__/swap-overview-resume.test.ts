import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionStateStore, InMemoryStorage } from '@smirk/core';
import { TROCADOR_WIZARD_ID } from '@smirk/ui';
import { resumeTrocadorOrder } from '../swap-overview-resume';

test('reopening a mirrored ID preserves scoped reviewed terms even when they were retained after the list read', async () => {
  const store = new SessionStateStore(new InMemoryStorage());
  const order = {
    id: 'same',
    ownerScope: 'here',
    fromAsset: 'ltc',
    toAsset: 'wow',
    fromAmountAtomic: '100',
    toAmountEstimateAtomic: '300',
    depositAddress: 'reviewed',
    state: { state: 'pending', reason: 'awaiting_confirmations' },
  };
  const foreign = { ...order, ownerScope: 'elsewhere', depositAddress: 'other' };
  try {
    await store.update((s) => {
      s.wizards[TROCADOR_WIZARD_ID] = {
        startedAt: 1,
        step: 0,
        fields: {
          step: 0,
          inFlight: foreign,
          retainedViews: [{ step: 2, inFlight: order, trackedAt: 'original' }],
        },
      };
    });
    await resumeTrocadorOrder(
      store,
      {
        id: 'same',
        fromAsset: 'btc',
        toAsset: 'xmr',
        fromAmountAtomic: '1',
        toAmountEstimateAtomic: '4',
        depositAddress: 'mirror',
        status: 'finished',
        createdAt: '',
      },
      'here',
      'selected',
      () => {},
    );
    const f = (await store.load()).wizards[TROCADOR_WIZARD_ID]!.fields;
    assert.deepEqual(f.inFlight, order);
    assert.equal(f.trackedAt, 'original');
    assert.equal(f.step, 3);
    assert.deepEqual(
      (f.retainedViews as any[]).map((v) => v.inFlight),
      [foreign],
    );
  } finally {
    store.destroy();
  }
});
