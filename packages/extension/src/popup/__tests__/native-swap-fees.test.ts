import assert from 'node:assert/strict';
import test from 'node:test';
import {nativeSwapFees} from '../native-swap-fees';

test('the net amount and refund cost match the ordinary Rust transaction graph', () => {
  assert.equal(nativeSwapFees('101000', '999'), null);
  assert.equal(nativeSwapFees('3000293', '10000000'), null);
  assert.equal(nativeSwapFees('3000294', '10000001'), null);
  assert.deepEqual(nativeSwapFees('101000', '1000'),
    {netAtoms: '100838', claimAtoms: '162', refundPathAtoms: '300'});
  assert.deepEqual(nativeSwapFees('10000000', '1013'),
    {netAtoms: '9999836', claimAtoms: '164', refundPathAtoms: '304'});
  assert.deepEqual(nativeSwapFees('2000000', '6000000'),
    {netAtoms: '1099988', claimAtoms: '900012', refundPathAtoms: '1800000'});
});
