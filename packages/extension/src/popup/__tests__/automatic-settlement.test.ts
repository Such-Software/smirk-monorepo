import test from 'node:test';
import assert from 'node:assert/strict';
import { automaticSettlementActive, withAutomaticSettlement } from '../automatic-settlement';

test('only the allow-listed actions are automatic, and only inside the scope', async () => {
  assert.equal(automaticSettlementActive('observe-wow'), false);
  await withAutomaticSettlement(async () => {
    for (const a of ['observe-wow', 'discover-wow', 'publish-refund', 'publish-refund-spend']) assert.equal(automaticSettlementActive(a), true);
    for (const a of ['fund-lock', 'release-msg5', 'publish-msg4', 'register-wow-watch', 'prepare-wow-sweep', 'publish-wow-sweep']) assert.equal(automaticSettlementActive(a), false);
  });
  assert.equal(automaticSettlementActive('publish-refund'), false);
});
test('the scope ends when the work throws', async () => {
  await assert.rejects(withAutomaticSettlement(async () => { throw new Error('x'); }));
  assert.equal(automaticSettlementActive('observe-wow'), false);
});
