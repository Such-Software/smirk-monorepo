import { useEffect, useRef, useState } from 'preact/hooks';
import type { EigenCheckpointReader, SavedEigenTrade } from './eigenswap-checkpoint';
import { atomicToText } from './format';

export function EigenRecoveryPanel({reader}: {reader: EigenCheckpointReader}) {
  const [ids, setIds] = useState<string[]>([]);
  const [trade, setTrade] = useState<SavedEigenTrade | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    const token = generation.current;
    setBusy(true); setError('');
    try { await work(); }
    catch (e) { if (token === generation.current) setError(e instanceof Error ? e.message : 'The saved swap could not be verified.'); }
    finally { if (token === generation.current) setBusy(false); }
  }
  return <details class="native-swap-card" onToggle={e => {
    if (e.currentTarget.open) void run(async () => { setIds(await reader.list()); });
  }}>
    <summary>Saved eigenswaps · BTC to XMR</summary>
    <p>Inspect a Smirk eigenswap engine checkpoint. The saved state has no live chain updates.</p>
    {ids.map(id => <button type="button" key={id} disabled={busy} onClick={() => {
      void run(async () => { setTrade(await reader.read(id)); });
    }}>Open swap {id.slice(0, 8)}…{id.slice(-4)}</button>)}
    <label>Restore encrypted checkpoint <input type="file" disabled={busy} onChange={e => {
      const file = e.currentTarget.files?.[0]; e.currentTarget.value = '';
      if (file) void run(async () => {
        const restored = await reader.restore(file); setTrade(restored);
        setIds(await reader.list());
      });
    }}/></label>
    {trade && <div role="status">
      <p>Saved stage · {trade.stage.replace(/-/g, ' ')}</p>
      <p>Agreed locks · {atomicToText(trade.btc_lock_sat, 'btc')} BTC for {atomicToText(trade.xmr_lock_piconero, 'xmr')} XMR before sweep fees.</p>
    </div>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
