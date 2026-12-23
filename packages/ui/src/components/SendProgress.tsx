/** Follow the actual send phase. Elapsed time cannot predict a receipt. */
export function SendProgress({ phase, amount, ticker }: {
  phase: 'preparing' | 'submitting';
  amount: string;
  ticker: string;
}) {
  const preparing = phase === 'preparing';
  const label = (
    <span class="smirk-send-progress" data-testid="send-progress">
      <span class="smirk-send-ring" aria-hidden="true" />
      <span>{preparing ? 'Preparing' : 'Submitting'} {amount} {ticker}…</span>
    </span>
  );
  return (
    <div role="status" aria-atomic="true" class="smirk-send-status" data-phase={phase}>
      {preparing ? (
        <button type="button" disabled data-testid="send-review-submit">{label}</button>
      ) : label}
    </div>
  );
}
