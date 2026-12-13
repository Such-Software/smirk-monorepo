import { formatApproximateUsd } from '../format';

/** Display only. Fiat estimates never enter transaction construction. */
export function UsdEstimate({ amount, assetId, price, formatEquivalent, testid }: {
  amount: bigint | null;
  assetId: string;
  price: number | null | undefined;
  formatEquivalent?: ((id: string, amount: bigint) => string | null) | undefined;
  testid: string;
}) {
  if (amount === null || amount <= 0n) return null;
  const estimate = formatEquivalent ? formatEquivalent(assetId, amount) : formatApproximateUsd(amount, assetId, price);
  if (formatEquivalent && !estimate) return null;
  return <div data-testid={testid} aria-live="polite" style={{ fontSize: 14, color: 'var(--smirk-fg-muted)' }}>
    {formatEquivalent ? '≈ ' + estimate : estimate ?? 'USD estimate unavailable'}
  </div>;
}
