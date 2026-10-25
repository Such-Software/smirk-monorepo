import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateP2wpkhVsize } from '../payments/utxo-size';

test('recipient and memo bytes affect both single-output and change estimates', () => {
  for (const inputs of [0, 1, 2, 252, 253]) {
    const base = estimateP2wpkhVsize(inputs, [31]);
    for (const bytes of [31, 32, 34, 43]) assert.equal(estimateP2wpkhVsize(inputs, [bytes]) - base, bytes - 31);
    assert.equal(estimateP2wpkhVsize(inputs, [34, 31]) - estimateP2wpkhVsize(inputs, [34]), 31);
    assert.equal(estimateP2wpkhVsize(inputs, [34, 31, 91]) - estimateP2wpkhVsize(inputs, [34, 31]), 91);
  }
});
test('CompactSize count transitions retain their additional serialized bytes', () => {
  const inputIncrement = estimateP2wpkhVsize(253, [34]) - estimateP2wpkhVsize(252, [34]);
  assert(inputIncrement >= 70 && inputIncrement <= 71);
  assert.equal(estimateP2wpkhVsize(1, Array(253).fill(31)) - estimateP2wpkhVsize(1, Array(252).fill(31)), 33);
});
test('invalid size inputs refuse instead of producing an unsafe fee', () => {
  for (const inputs of [-1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER]) assert.throws(() => estimateP2wpkhVsize(inputs, [31]));
  for (const outputs of [[], Array<number>(1), [NaN], [8], [Infinity], [1_000_001]]) assert.throws(() => estimateP2wpkhVsize(1, outputs));
});
