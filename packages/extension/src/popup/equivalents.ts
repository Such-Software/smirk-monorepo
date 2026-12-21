import { listAssets, mustGetAsset } from '@smirk/assets';
import { QUOTE_TTL_MS, type Balances, type Prices } from '@smirk/core';
import { formatUsd } from './format';

export const units = ['USD', ...listAssets().map(a => a.ticker), 'Off'];
export function displayUnit(saved: string): string {
  return units.includes(saved) ? saved : 'Off';
}

type Observation = Balances[keyof Balances];
export function available(b?: Observation): b is Observation {
  return !!b && !b.error && !b.stale && !b.scanProgress && !!b.observedAt
    && b.observedAt <= Date.now() && Date.now() - b.observedAt <= 10 * 60_000;
}

// Only approximate values cross the bigint boundary. Never used for signing.
export function equivalent(unit: string, prices: Prices | null | undefined,
  amounts: ReadonlyArray<readonly [string, bigint]>, withUnit = true): string | null {
  if (unit === 'Off' || !amounts.length) return null;
  const target = listAssets().find(a => a.ticker === unit);
  if (!target && unit !== 'USD') return null;
  const price = (id: string) => {
    if (!prices?.quotedAt || prices.quotedAt > Date.now() + 60_000 ||
        Date.now() - prices.quotedAt > QUOTE_TTL_MS) return null;
    const rate = prices[id as keyof Balances];
    return rate && Number.isFinite(rate) && rate > 0 ? rate : null;
  };
  let total = 0;
  for (const [id, atoms] of amounts) {
    if (!atoms) continue;
    const coins = Number(atoms) / 10 ** mustGetAsset(id).decimals;
    if (target?.id === id) total += coins;
    else {
      const numerator = price(id);
      const denominator = target ? price(target.id) : 1;
      if (!numerator || !denominator) return null;
      total += coins * numerator / denominator;
    }
  }
  if (!Number.isFinite(total)) return null;
  if (!target) return total > 0 && total < 0.01 ? '<$0.01' : formatUsd(total);
  // Keep XMR estimates compact without turning a small holding into a displayed zero.
  const value = unit === 'XMR' && total > 0 && total < 0.001
    ? '<0.001'
    : total.toLocaleString('en-US', unit === 'XMR'
      ? { maximumFractionDigits: 3 }
      : { maximumSignificantDigits: 8 });
  return withUnit ? value + ' ' + unit : value;
}
