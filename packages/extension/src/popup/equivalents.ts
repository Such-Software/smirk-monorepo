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

/** What a balance row can honestly show. */
export type BalanceState = 'observed' | 'last-known' | 'scanning' | 'unknown';

/**
 * `scanning` comes first: a server that is still reading this wallet's history
 * reports an error with the read, and that is progress, not a broken coin.
 */
export function balanceState(b: Observation | undefined, sessionFailed = false): BalanceState {
  if (!b) return 'unknown';
  if (b.scanProgress || b.syncing) return 'scanning';
  if (b.error || !b.observedAt) return 'unknown';
  return !available(b) || sessionFailed ? 'last-known' : 'observed';
}

export const balanceStateLabel: Record<Exclude<BalanceState, 'observed'>, string> = {
  'last-known': 'Last known', scanning: 'Scanning', unknown: 'Unavailable',
};

/**
 * The Home total adds exactly the rows that show a number. A coin with no
 * number is named in the label instead of blanking the whole total, and a
 * carried-over number marks the total as last known.
 */
export function homeTotal(
  rows: ReadonlyArray<{ id: string; ticker: string; balance: Observation | undefined }>,
  sessionFailed = false,
): { amounts: [string, bigint][]; without: string[]; lastKnown: boolean } {
  const amounts: [string, bigint][] = [];
  const without: string[] = [];
  let lastKnown = false;
  for (const { id, ticker, balance: b } of rows) {
    const state = balanceState(b, sessionFailed);
    if (!b || state === 'unknown' || state === 'scanning') { without.push(ticker); continue; }
    if (state === 'last-known') lastKnown = true;
    amounts.push([id, b.confirmed + b.pending + (b.locked ?? 0n)]);
  }
  return { amounts, without, lastKnown };
}

/** The line under the Home total. `shown` is false when there is no number. */
export function homeTotalLabel(unit: string, shown: boolean, refreshing: boolean,
  total: { without: readonly string[]; lastKnown: boolean }): string {
  if (!shown) return refreshing ? 'Updating ' + unit : unit + ' total unavailable';
  const without = total.without.length > 2 ? total.without.length + ' coins' : total.without.join(', ');
  return [unit, total.lastKnown ? 'last known' : '', without ? 'without ' + without : '']
    .filter(Boolean).join(' · ');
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
