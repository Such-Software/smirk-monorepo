import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { h, options, render } from 'preact';
import { AssetDetailScreen, type AssetDetailTxRow, type AssetDetailScreenProps } from '../AssetDetailScreen';
import { buttonsByText, byTestId, click, installMiniDom, miniDocument } from './mini-dom';

const tick = async () => { for (let i = 0; i < 4; i++) await new Promise<void>((r) => setImmediate(r)); };
const hooks = options as { requestAnimationFrame?: (callback: () => void) => void };
let previousFrame: typeof hooks.requestAnimationFrame;
let restoreDom: () => void;
let root: ReturnType<typeof miniDocument.createElement>;
beforeEach(() => {
  restoreDom = installMiniDom();
  previousFrame = hooks.requestAnimationFrame;
  hooks.requestAnimationFrame = (callback) => { setImmediate(callback); };
  root = miniDocument.createElement('div');
});
afterEach(async () => {
  render(null, root as never);
  await tick();
  if (previousFrame) hooks.requestAnimationFrame = previousFrame;
  else delete hooks.requestAnimationFrame;
  restoreDom();
});
const pending: AssetDetailTxRow = {
  kind: 'pending-outgoing', txid: 'aa'.repeat(32), amountAtomic: 2_000n,
  feeAtomic: 100n, recipient: 'public-test-destination', submittedAt: '2026-10-21T12:00:00Z',
};
const mined: AssetDetailTxRow = {
  kind: 'utxo', txid: pending.txid, direction: 'out', amountAtomic: 2_000n, heightOrPending: 100,
};
function show(history: AssetDetailTxRow[], assetId = 'ltc', tipHeight = 101) {
  render(h(AssetDetailScreen, { assetId, history, balanceAtomic: 0n, tipHeight, onBack() {} }), root as never);
}
async function openFirst() {
  const row = buttonsByText(root, /aaaaaa|pending/)[0];
  assert.ok(row, 'the transaction row is visible');
  click(row);
  await tick();
  assert.ok(byTestId(root, 'tx-detail-sheet'));
}

test('open detail follows the same transaction from pending to mined and later confirmations', async () => {
  show([pending]);
  await openFirst();
  assert.match(byTestId(root, 'tx-detail-sheet')!.textContent, /waiting for confirmation/);
  show([mined]);
  await tick();
  assert.match(byTestId(root, 'tx-detail-sheet')!.textContent, /2 confirmations/);
  assert.doesNotMatch(byTestId(root, 'tx-detail-sheet')!.textContent, /waiting for confirmation/);
  show([mined], 'ltc', 104);
  await tick();
  assert.match(byTestId(root, 'tx-detail-sheet')!.textContent, /5 confirmations/);
});

test('reordering retains the selected identity and removing it closes without later reopening', async () => {
  show([mined]);
  await openFirst();
  const other = { ...mined, txid: 'bb'.repeat(32), heightOrPending: 90 };
  show([other, { ...mined, heightOrPending: 99 }]);
  await tick();
  const sheet = byTestId(root, 'tx-detail-sheet')!;
  assert.match(sheet.textContent, /3 confirmations/);
  assert.match(sheet.textContent, new RegExp(pending.txid));
  show([other]);
  await tick();
  assert.equal(byTestId(root, 'tx-detail-sheet'), null);
  show([mined, other]);
  await tick();
  assert.equal(byTestId(root, 'tx-detail-sheet'), null);
});

test('changing asset closes detail even if the new asset has the same transaction ID', async () => {
  show([mined]);
  await openFirst();
  show([mined], 'btc');
  await tick();
  assert.equal(byTestId(root, 'tx-detail-sheet'), null);
});

const receivedTip: Extract<AssetDetailTxRow, { kind: 'tip-received' }> = {
  kind: 'tip-received', tipId: 'public-received-tip', amountAtomic: 100n,
  ticker: 'LTC', counterparty: 'public sender', timestamp: '2026-10-21T12:00:00Z',
  status: 'pending', fundingConfirmations: 11, confirmationsRequired: 10,
};
function showTip(row: AssetDetailTxRow, onTipClaim: NonNullable<AssetDetailScreenProps['onTipClaim']> = async () => ({ ok: true })) {
  render(h(AssetDetailScreen, { assetId: 'ltc', history: [row], balanceAtomic: 0n,
    onBack() {}, onTipClaim }), root as never);
}

test('tip counts never grant a new claim without explicit backend readiness', async () => {
  for (const isClaimable of [undefined, false]) {
    showTip({ ...receivedTip, ...(isClaimable !== undefined ? { isClaimable } : {}) });
    await tick();
    assert.equal(buttonsByText(root, /🎁 Claim/).length, 0);
    assert.match(root.textContent, /verifying tip status/);
    assert.match(root.textContent, /11\/10/);
  }
  showTip({ ...receivedTip, status: 'pending_confirmation', isClaimable: true });
  await tick();
  assert.equal(buttonsByText(root, /🎁 Claim/).length, 0);
  assert.match(root.textContent, /verifying tip status/);
});

test('explicit verified readiness permits zero-threshold claims without claiming chain confirmation', async () => {
  let claims = 0;
  showTip({ ...receivedTip, fundingConfirmations: 0, confirmationsRequired: 0, isClaimable: true }, async () => {
    claims++; return { ok: true };
  });
  await tick();
  assert.match(root.textContent, /No confirmations required/);
  assert.doesNotMatch(root.textContent, /Confirmed:/);
  const claim = buttonsByText(root, /🎁 Claim/)[0];
  assert.ok(claim);
  assert.equal(claims, 0);
  click(claim); await tick();
  assert.equal(claims, 1);
});

test('unknown counts and terminal states do not expose a new claim, while an existing claim can retry', async () => {
  showTip({ ...receivedTip, fundingConfirmations: Number.NaN, isClaimable: true });
  await tick();
  assert.equal(buttonsByText(root, /🎁 Claim|Retry claim/).length, 0);
  assert.match(root.textContent, /Confirmation status unknown/);
  for (const status of ['claimed', 'clawed_back', 'cancelled', 'funding_mismatch']) {
    showTip({ ...receivedTip, status, isClaimable: true }); await tick();
    assert.equal(buttonsByText(root, /🎁 Claim|Retry claim/).length, 0);
  }
  showTip({ ...receivedTip, status: 'claiming', isClaimable: false }); await tick();
  assert.equal(buttonsByText(root, /🎁 Claim/).length, 0);
  assert.ok(buttonsByText(root, /Retry claim/)[0]);
});

test('sent tip verification preserves the actual count and remains separate from terminal status', async () => {
  const sent: Extract<AssetDetailTxRow, { kind: 'tip-sent' }> = {
    ...receivedTip, kind: 'tip-sent', status: 'pending_confirmation', isClaimable: false,
  };
  showTip(sent); await tick();
  assert.match(root.textContent, /verifying tip status/);
  assert.match(root.textContent, /Confirmed: 11\/10/);
  assert.doesNotMatch(root.textContent, /Confirming: 11\/10|awaiting claim/);
  showTip({ ...sent, status: 'claimed' }); await tick();
  assert.doesNotMatch(root.textContent, /verifying tip status/);
});

for (const confirming of [true, false, undefined]) {
  test(`claim submission preserves its observation without inventing completion (${String(confirming)})`, async () => {
    showTip({ ...receivedTip, isClaimable: true }, async () => ({ ok: true,
      ...(confirming !== undefined ? { confirming } : {}),
    }));
    await tick();
    click(buttonsByText(root, /🎁 Claim/)[0]!); await tick();
    assert.match(root.textContent, /Claim sent/);
    assert.doesNotMatch(root.textContent, /✓ Claimed/);
    if (confirming) assert.match(root.textContent, /Claim sent, confirming/);
    else assert.doesNotMatch(root.textContent, /Claim sent, confirming/);
  });
}
