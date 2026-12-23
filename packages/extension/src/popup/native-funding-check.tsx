import { useEffect, useRef, useState } from 'preact/hooks';
import { basicSwapMinAmountAtoms, swapAmountText } from '@smirk/core';
import { Button } from '@smirk/ui';
import { atomicToText } from './format';

export type CheckFunding = (asset: 'btc'|'ltc', signal: AbortSignal) => Promise<bigint>;

// A manual preview, never an authorization. A snapshot has a short display
// lifetime and is discarded when the selected wallet, route or pair changes.
export function NativeFundingCheck({asset, check, amount, authoring}: {
  asset: 'btc'|'ltc'; check: CheckFunding; amount: bigint | null; authoring: boolean;
}) {
  const request = useRef<AbortController|null>(null);
  const [balance, setBalance] = useState<bigint|'checking'|'failed'|'expired'>();
  useEffect(() => () => { request.current?.abort(); }, []);
  useEffect(() => {
    if (typeof balance !== 'bigint') return;
    const timer = setTimeout(() => setBalance('expired'), 60_000);
    return () => clearTimeout(timer);
  }, [balance]);
  async function refresh() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBalance('checking');
    try {
      const result = await check(asset, controller.signal);
      if (!controller.signal.aborted) setBalance(result);
    } catch {
      if (!controller.signal.aborted) setBalance('failed');
    } finally {
      request.current = null;
    }
  }
  const ticker = asset.toUpperCase();
  const floor = basicSwapMinAmountAtoms(asset);
  const belowMinimum = authoring && typeof balance === 'bigint' && balance <= floor + 1n;
  return <div class="native-funding" data-testid="native-funding-preview">
    <Button variant="secondary" testid="native-funding-check" onClick={() => void refresh()}
      disabled={balance==='checking'}>{balance==='checking' ? 'Checking funds…' : 'Check available '+ticker}</Button>
    <div role="status">
      {balance==='failed' ? 'Could not check funds. Check your connection and unlock the wallet.' :
        balance==='expired' ? 'Refresh to check available funds again.' :
        typeof balance==='bigint' && <>
          <strong>{atomicToText(String(balance),asset)} {ticker}</strong> before fees · Includes unconfirmed funds
          {belowMinimum ?
            <div class="native-funding-shortfall">BasicSwap needs more than {swapAmountText(floor,asset)} {ticker} plus the network fee.</div>
            : amount !== null && amount > 0n && balance <= amount &&
            <div>Leave room for the network fee. Reduce the amount or add {ticker}.</div>}
        </>}
    </div>
  </div>;
}
