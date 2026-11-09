import test from 'node:test';
import assert from 'node:assert/strict';
import { WOW_ORDINARY_SEND_QUALIFICATION_BRIDGE } from '../wow-ordinary-send-qualification-bridge';
import { runWowOrdinarySendQualification, wowOrdinaryLedgerQualificationFailure } from '../wow-spend-ledger';

test('ordinary synthetic Send owner is closed in the shipping source', async () => {
  assert.equal(WOW_ORDINARY_SEND_QUALIFICATION_BRIDGE, null);
  const signal = new AbortController().signal;
  await assert.rejects(runWowOrdinarySendQualification('synthetic-long-password', signal), error => {
    assert.equal(wowOrdinaryLedgerQualificationFailure(error).cause, 'qualification_closed'); return true;
  });
  await assert.rejects(runWowOrdinarySendQualification('synthetic-long-password', signal), error => {
    assert.equal(wowOrdinaryLedgerQualificationFailure(error).cause, 'qualification_attempt'); return true;
  });
});
