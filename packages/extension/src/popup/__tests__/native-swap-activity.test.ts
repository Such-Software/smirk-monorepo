import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeSwapActivity } from '../native-swap-activity';
import type { NativeSwapSessionView } from '../native-swap-session';

test('maker terms and offer deadline come from its owner and use actual listening state', () => {
  const maker = { phase: 'awaiting-connect', listening: false, offerExpiresAt: 1200 };
  const view = { maker, proposal: { amount_from: '100000000', amount_to: '200000000000' } };
  const read = (now: number) =>
    nativeSwapActivity(view as unknown as NativeSwapSessionView, 'ltc-wow', now);
  assert.equal(read(900).terms, 'Pay 1 LTC · Receive 2 WOW');
  assert.equal(read(900).status, 'Offer listening paused');
  maker.listening = true;
  assert.equal(read(900).status, 'Listening for a peer');
  assert.deepEqual(read(900).deadline, { label: 'Offer expires', seconds: 1200 });
  assert.equal(read(1200).status, 'Offer expired');
});
test('reverse roles show opposite sides of the same agreed offer', () => {
  const role = {
    offerAmounts: { amountFrom: '200000000000', amountTo: '100000000' },
    phase: 'idle',
    tradeDeadline: 1200,
  };
  const read = (key: string) =>
    nativeSwapActivity({ [key]: role } as unknown as NativeSwapSessionView, 'ltc-wow', 900);
  assert.equal(read('reverseMaker').terms, 'Pay 2 WOW · Receive 1 LTC');
  assert.equal(read('reverseRequester').terms, 'Pay 1 LTC · Receive 2 WOW');
});
