/** Render the finite public status returned by the authenticated stock owner. */
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {canonicalBytes, exact, hash, hex, need, pairScope} from './native-p8-live-policy.mjs';

const STATUS_FIELDS = [
  'schema', 'phase', 'case32', 'sourceCommit', 'protocol', 'pairId', 'direction',
  'offerId28', 'bidId28', 'observedAt', 'stateUpdatedAt', 'bidState',
  'privacyLockObserved', 'completed', 'confirmationDepth', 'stockAssertionOnly',
  'financialAuthority', 'settlementVerified',
];
const STOCK_0192 = 'd9313b20fc131251b50a4cf1cbcabeefbb006656';
const STOCK_STATES = Object.freeze({
  8: 'Completed',
  11: 'Privacy coin locked',
  12: 'Script coin lock released',
  13: 'Script transaction redeemed',
  15: 'Privacy transaction redeemed',
});

function renderStatus(status, scope) {
  const observed = new Date(status.observedAt * 1000).toISOString();
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>BasicSwap peer status</title>
<style>
  body { margin: 0; padding: 32px; background: #111821; color: #eef3f8; font: 18px/1.5 system-ui, sans-serif; }
  main { max-width: 42rem; padding: 24px; background: #1b2836; border: 1px solid #43566a; border-radius: 12px; }
  h1 { margin: 0; font-size: 20px; }
  h2 { margin: 16px 0; font-size: 34px; line-height: 1.2; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 8px 24px; }
  dt, footer { color: #bdccda; }
  dd { margin: 0; overflow-wrap: anywhere; }
</style>
<main>
  <h1>BasicSwap peer status</h1>
  <h2>${STOCK_STATES[status.bidState]}</h2>
  <dl>
    <dt>Pair</dt><dd>${scope.utxoTicker} / ${scope.privacyTicker}</dd>
    <dt>Protocol</dt><dd>8</dd>
    <dt>Bid</dt><dd><code>${status.bidId28.slice(0, 12)}</code></dd>
    <dt>Observed</dt><dd><time datetime="${observed}">${observed}</time></dd>
  </dl>
  <footer>Reported by the BasicSwap peer</footer>
</main>
</html>
`;
}

export function savePrivateP8StockViews({review, completion, privacyLock, completed}) {
  const scope = pairScope(review.pairId);
  const observations = [['privacy-lock', privacyLock], ['completed', completed]];
  for (const [, status] of observations) {
    exact(status, STATUS_FIELDS, 'p8-stock-view-status-fields');
    need(
      status.schema === 1 && status.phase === 'bid-status' && status.protocol === 8 &&
      status.sourceCommit === STOCK_0192 && status.case32 === review.case32 &&
      hex(status.case32) && status.pairId === review.pairId && status.direction === scope.direction &&
      status.offerId28 === review.offer.offerId28 && status.offerId28 === completion.offerId28 &&
      status.bidId28 === completion.bidId28 && hex(status.offerId28, 56) && hex(status.bidId28, 56),
      'p8-stock-view-case-binding',
    );
    need(
      Number.isSafeInteger(status.bidState) && Object.hasOwn(STOCK_STATES, status.bidState) &&
      status.completed === (status.bidState === 8) && status.privacyLockObserved === true &&
      status.confirmationDepth === null && status.stockAssertionOnly === true &&
      status.financialAuthority === false && status.settlementVerified === false &&
      Number.isSafeInteger(status.observedAt) && status.observedAt > 0 &&
      status.observedAt * 1000 <= review.validUntil &&
      (status.stateUpdatedAt === null ||
        Number.isSafeInteger(status.stateUpdatedAt) && status.stateUpdatedAt > 0 &&
        status.stateUpdatedAt <= status.observedAt),
      'p8-stock-view-status-binding',
    );
  }
  need(
    completed.completed && completed.observedAt >= privacyLock.observedAt &&
    hash(canonicalBytes(completed)) === completion.stockStatusSha256,
    'p8-stock-view-completion-binding',
  );

  const out = join(review.out, 'stock-status');
  mkdirSync(out, {mode: 0o700});
  const frames = observations
    .filter(([label, status]) => label === 'completed' || !status.completed)
    .map(([label, status]) => {
      const file = label + '.html';
      const markup = renderStatus(status, scope);
      writeFileSync(join(out, file), markup, {mode: 0o600, flag: 'wx'});
      return {file, observedAt: status.observedAt, state: status.bidState, htmlSha256: hash(Buffer.from(markup)),
        stockStatusSha256: hash(canonicalBytes(status))};
    });
  const receipt = {schema: 1, kind: 'private-p8-basic-swap-status-views', pairId: review.pairId,
    case32: review.case32, offerId28: completion.offerId28, bidId28: completion.bidId28,
    fundingTxid32: completion.utxoFundingTxid32, frames};
  writeFileSync(join(out, 'observations.json'), canonicalBytes(receipt), {mode: 0o600, flag: 'wx'});
}
