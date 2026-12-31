import { waitForReview } from './review.js';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { deriveAllKeys } from '../../core/src/hd.js';
import { ltcAddress, wowAddress, xmrAddress } from '../../core/src/address.js';
import { test, expect, readWalletPhrase, type LiveLane, type LiveWallet } from '../fixtures/B-send-receive-history-wallets.js';
import { LANE } from '../fixtures/B-send-receive-history-dirs.js';
import { goHome, openDetail, closeDetail, readCoinHeader } from '../fixtures/B-send-receive-history-flows.js';
import { BROADCAST_PATH, toAtomic, fromAtomic } from '../fixtures/live-send.js';
import { check, terms, verifyFee, relayGate, isConfirmed, type Asset } from './terms.js';

// Verify each browser profile against the owner-only source, independently
// of its marker. Neither the caller nor a backend supplies an address.
function primary(wallet: LiveWallet, asset: Asset) {
  const words = readWalletPhrase(process.env.E2E_LIVE_WALLET_FILE!, 'SMOKE_' + wallet.name.toUpperCase() + '_MNEMONIC');
  try {
    const keys = deriveAllKeys(words.join(' '), '', 3);
    try {
      return asset === 'ltc' ? ltcAddress(keys.ltc.publicKey)
        : asset === 'xmr' ? xmrAddress(keys.xmr.publicSpendKey, keys.xmr.publicViewKey)
        : wowAddress(keys.wow.publicSpendKey, keys.wow.publicViewKey);
    } finally {
      for (const group of Object.values(keys))
        for (const value of Object.values(group)) if (value instanceof Uint8Array) value.fill(0);
    }
  } finally { words.fill(''); }
}

async function verifyIdentity(live: LiveLane, wallet: LiveWallet, asset: Asset) {
  const id = (name: string) => wallet.page.getByTestId(name);
  const address = primary(wallet, asset);
  await goHome(wallet);
  await id('home-action-receive').click();
  await id('receive-asset-' + asset).click();
  await id('receive-copy-btn').waitFor();
  check(await id('receive-address').textContent() === address, 'Receive is not the locally derived primary address');
  live.book.register(wallet.name, asset, address);
  return address;
}

async function balance(wallet: LiveWallet, asset: Asset, before: boolean) {
  const { page } = wallet;
  await page.bringToFront();
  await goHome(wallet);
  const refresh = page.getByRole('button', {name:'Refresh balances', exact:true});
  await refresh.click({timeout: 90_000});
  await expect(refresh).toBeEnabled({timeout: 90_000});
  await expect(page.getByTestId('balance-freshness-cue')).toHaveAttribute('data-freshness','fresh',{timeout:90_000});
  if (before) check(await page.getByTestId('wallet-review').count() === 0, 'Review pending or unresolved wallet activity first');
  await page.getByTestId('asset-row-' + asset).click();
  const amount = page.getByTestId('asset-detail-balance');
  await amount.waitFor({timeout:30_000});
  check(!/last known|unavailable|unknown|scanning/i.test(await amount.locator('..').innerText()), 'Stale or unavailable balance');
  const current = await readCoinHeader(wallet, asset);
  if (before) check(current.locked === 0n && current.pending === 0n, 'Balance has locked or pending funds');
  return current;
}

async function review(sender: LiveWallet, asset: Asset, address: string, progress: LiveLane['progress']) {
  const page = sender.page;
  const id = (name: string) => page.getByTestId(name);
  await page.getByRole('button', {name:/^↗\s*Send$/}).click();
  // An existing review, nonempty recipient or amount belongs to another
  // draft. Never change or dismiss it, even when its inputs match this test.
  check(await id('send-address-input').inputValue({timeout:15_000}) === '', 'Existing recipient draft');
  await id('send-address-input').fill(address);
  await id('send-address-continue').click();
  check(await id('send-amount-input').inputValue({timeout:15_000}) === '', 'Existing amount draft');
  await id('send-amount-input').fill(terms[asset].amount);
  if (asset === 'ltc') await id('send-fee-tier-normal').click({timeout:60_000});
  await id('send-compose-continue').click({timeout:90_000});
  await expect(page.getByText(address, {exact:true})).toBeVisible();
  await id('send-review-submit').click({timeout:90_000});
  const dialog = id('action-dialog');
  await waitForReview(page, asset, true, progress);
  if (await id('operation-password').isVisible()) {
    check(await page.locator('form[role=dialog] p').first().textContent() === 'Send ' + asset.toUpperCase() + ' to ' + address,
      'Unexpected password purpose');
    check(await sender.answerPasswordPrompt(), 'Unable to verify sender');
    await waitForReview(page, asset, false, progress);
  }
  await expect(dialog.locator('#action-dialog-title')).toHaveText('Review payment fee');
  await expect(id('action-dialog-continue')).toHaveText('Send payment');
  const message = await dialog.locator('#action-dialog-message').textContent();
  check(message, 'Missing final payment review');
  const fee = verifyFee(asset, address, message);
  return {fee, message, dialog};
}

async function reconcile(live: LiveLane, asset: Asset, txid: string, destination: string,
  maximumFee: bigint, beforeSender: bigint, beforeRecipient: bigint) {
  const {recipient, amount} = terms[asset];
  const amountAtomic = toAtomic(asset, amount);
  const ticker = asset.toUpperCase();
  // Coin headers truncate to eight places: WOW has 11 decimals, XMR has 12.
  const displayQuantum = asset === 'wow' ? 1000n : asset === 'xmr' ? 10_000n : 1n;
  const deadline = Date.now() + 3 * 60 * 60_000;
  const remaining = new Set([live.wallets[recipient], live.wallets.alice]);
  while (remaining.size) {
    for (const wallet of remaining) {
      const current = await balance(wallet, asset, false);
      if (current.pending || current.locked) continue;
      // The coin header renders before the asynchronous history read. Wait
      // for this exact ID, not the first truncated ID in the list.
      const row = wallet.page.locator('[data-npub="' + txid + '"][aria-label="Copy transaction ID"]').first();
      if (!await row.waitFor({state:'visible',timeout:15_000}).then(()=>true,()=>false)) continue;
      const detail = await openDetail(wallet, { txid });
      if (!detail) continue;
      await closeDetail(wallet);
      const f = detail.fields;
      check(f['Transaction ID'] === txid, 'Payment history identified a different transaction');
      if (!isConfirmed(asset, f.Status)) continue;
      if (wallet.name === 'alice') {
        check(f.Direction === 'Sent' && f['Sent to'] === destination, 'Sender journal mismatch');
        const feeText = /^(\d+(?:\.\d+)?) [A-Z]+$/.exec(f['Network fee'] ?? '')?.[1];
        check(feeText && f['Network fee'] === feeText + ' ' + ticker, 'Missing exact sender fee');
        const fee = toAtomic(asset, feeText);
        check(fee > 0n && fee <= maximumFee, 'Sender fee exceeded approval');
        const debit = amountAtomic + fee;
        check(f.Amount === amount + ' ' + ticker || f.Amount === fromAtomic(asset, debit) + ' ' + ticker,
          'Sender history did not match the debit');
        // For WOW, if the exact fee is finer than the display, allow only the
        // two possible truncated deltas. Amount and fee above are full precision.
        const observed = beforeSender - current.confirmed;
        if (observed !== debit / displayQuantum * displayQuantum &&
            observed !== (debit + displayQuantum - 1n) / displayQuantum * displayQuantum) continue;
        live.ledger.broadcast(asset + '-alice-' + recipient, {txid, feeAtomic:fee});
      } else {
        check(f.Direction === 'Received' && f.Amount === amount + ' ' + ticker, 'Recipient history mismatch');
        if (current.confirmed !== beforeRecipient + amountAtomic) continue;
      }
      remaining.delete(wallet);
      live.progress(asset + ' ' + wallet.name + ': transaction detail, confirmations and balance reconciled');
    }
    if (remaining.size) {
      check(Date.now() < deadline, 'Confirmation unknown. Preserve the original profile and check the existing payment.');
      await new Promise(resolve => setTimeout(resolve, 30_000));
    }
  }
}

test('one controlled payment from Alice with verified primary destination', async ({live}) => {
  test.setTimeout(4 * 60 * 60_000);
  const asset = process.env.E2E_SINGLE_LEG;
  check(asset === 'ltc' || asset === 'wow' || asset === 'xmr', 'Choose exactly one asset');
  const send = process.env.E2E_SINGLE_MODE === 'send';
  check(send ? live.moneyAllowed().ok : process.env.E2E_SINGLE_MODE === 'dry' && !live.moneyAllowed().ok,
    'Money gates disagree with requested mode');
  const {recipient, amount, feeCap} = terms[asset];
  const amountAtomic = toAtomic(asset, amount);
  const legId = asset + '-alice-' + recipient;
  const gate = relayGate(asset);
  const alice = live.wallets.alice, receiver = live.wallets[recipient];
  check(live.ledger.entries().every(e => e.status === 'broadcast' && e.asset !== asset),
    'Unresolved or prior payment. Do not retry.');
  for (const wallet of Object.values(live.wallets)) {
    check(wallet.broadcasts.count() === 0, 'Unexpected broadcast at startup');
    await wallet.context.route(BROADCAST_PATH, async route => {
      const request = route.request();
      if (request.method() === 'OPTIONS') return route.fallback();
      let coin: unknown;
      try { coin = request.postDataJSON()?.asset; } catch { /* unknown body refused */ }
      if (!gate.permit(wallet.name, request.method(), request.url(), coin)) return route.abort('blockedbyclient');
      return route.fallback();
    });
  }
  live.progress(legId + ': verifying primary addresses and balances');
  const source = await verifyIdentity(live, alice, asset);
  const destination = await verifyIdentity(live, receiver, asset);
  check(source !== destination && live.book.require(asset, destination) === recipient, 'Wrong destination');
  const credit = await balance(receiver, asset, true);
  const debit = await balance(alice, asset, true);
  check(debit.confirmed >= amountAtomic + toAtomic(asset, feeCap), 'Insufficient available funds');
  live.progress(legId + ': entering exact amount for fee review');
  const { fee, message, dialog } = await review(alice, asset, destination, live.progress);
  gate.verify(0);
  live.progress(legId + ': exact destination, amount, network fee ' + fromAtomic(asset,fee) + ' and total verified');
  if (!send) {
    await dialog.getByTestId('action-dialog-cancel').click();
    await expect(dialog).toHaveCount(0);
    await expect(alice.page.getByTestId('send-review-submit')).toBeEnabled({timeout:60_000});
    // An asset-specific wizard exits on Back from the recipient screen.
    // Navigate only our exact draft, checking each step before leaving it.
    const back = alice.page.getByTestId('send-wizard-header-back');
    await expect(alice.page.getByText(destination, {exact:true})).toBeVisible();
    await back.click();
    await expect(alice.page.getByTestId('send-amount-input')).toHaveValue(amount);
    await back.click();
    await expect(alice.page.getByTestId('send-address-input')).toHaveValue(destination);
    await back.click();
    await expect(back).toHaveCount(0);
    gate.verify(0);
    live.progress(legId + ': canceled at fee review with zero broadcast attempts');
    return;
  }
  // Both this exclusive marker and the B ledger survive any error, including
  // an unknown response or a crash between consent and receipt.
  writeFileSync(join(live.runDir, LANE, asset + '.attempt'), legId + '\n', {mode:0o600,flag:'wx'});
  check(live.ledger.reserve({ legId, asset, from:'alice', destination, amountAtomic }) === recipient, 'Reservation mismatch');
  check(await dialog.locator('#action-dialog-message').textContent() === message, 'Review changed before consent');
  gate.arm();
  await dialog.getByTestId('action-dialog-continue').click();
  const receipt = alice.page.getByTestId('send-done-txid');
  await receipt.waitFor({timeout:180_000});
  const txid = (await receipt.textContent())?.trim();
  check(txid && /^[0-9a-f]{64}$/.test(txid), 'No confirmed broadcast receipt. Do not retry.');
  gate.verify(1);
  check(alice.broadcasts.count() === 1, 'Expected exactly one wallet submission');
  live.ledger.broadcast(legId,{ txid, senderProfile:alice.profileId, recipientProfile:receiver.profileId });
  live.progress(legId + ': one submission, checking both wallets');
  await reconcile(live,asset,txid,destination,fee,debit.confirmed,credit.confirmed);
  gate.verify(1);
  writeFileSync(join(live.runDir, LANE, asset + '.reconciled'), legId + '\n', {mode:0o600,flag:'wx'});
});
