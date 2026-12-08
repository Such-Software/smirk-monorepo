import { EigenRegtestPanel } from './eigenswap-regtest-panel';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { EigenCheckpointReader, EigenFolderStatus, SavedEigenTrade, VerifiedEigenFile } from './eigenswap-checkpoint';
import { atomicToText } from './format';

export function EigenRecoveryPanel({reader}: {reader: EigenCheckpointReader}) {
  const [ids, setIds] = useState<string[]>([]);
  const [trade, setTrade] = useState<SavedEigenTrade | null>(null);
  const [folder, setFolder] = useState<EigenFolderStatus | null>(null);
  const [verifiedFile, setVerifiedFile] = useState<VerifiedEigenFile | null>(null);
  const [chainRead,setChainRead]=useState<{id:string;message:string}|null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  const resumeId=trade?.ordinary_execution && !trade.terminal ? trade.swap_id : undefined;
  useEffect(()=>{
    if(!resumeId)return;
    let active=true;
    let timer:ReturnType<typeof setTimeout>|undefined;
    async function poll(){
      try{
        const current=await reader.resumeOrdinary(resumeId!);
        if(active){setTrade(current);setError('');if(!current.terminal)timer=setTimeout(poll,2000);}
      }catch{
        if(active){setError('Waiting for the private chains and maker. Your swap is saved.');timer=setTimeout(poll,8000);}
      }
    }
    void poll();
    return ()=>{active=false;clearTimeout(timer);};
  },[resumeId,reader.walletId]);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    const token = generation.current;
    setBusy(true); setError('');
    try { await work(); }
    catch (e) { if (token === generation.current) setError(e instanceof Error ? e.message : 'The saved swap could not be verified.'); }
    finally { if (token === generation.current) setBusy(false); }
  }
  return <details class="native-swap-card" onToggle={e => {
    if (e.currentTarget.open) void run(async () => {
      setIds(await reader.list());
      if (reader.folder) setFolder(await reader.folder('status'));
    });
  }}>
    <summary>Saved eigenswaps · BTC to XMR</summary>
    <p>Inspect a Smirk eigenswap engine checkpoint. Open a saved swap to inspect its recovery details.</p>
    {reader.folder && <details>
      <summary>Backup folder{folder?.needsAttention ? ' · Check folder' : ''}</summary>
      <p>{folder?.enabled
        ? 'Newly saved and restored checkpoints are copied here until Desktop quits.'
        : 'Choose a folder to copy this wallet’s saved checkpoints for this desktop session.'}</p>
      <p>Anyone with a file can see its wallet fingerprint and swap ID. A sync service also sees when it changes.</p>
      <button type="button" disabled={busy} onClick={() => void run(async () => {
        setFolder(await reader.folder!('choose'));
      })}>{folder?.enabled ? 'Change backup folder' : 'Choose backup folder'}</button>
      {folder?.enabled && <button type="button" disabled={busy} onClick={() => void run(async () => {
        setFolder(await reader.folder!('disconnect'));
      })}>Disconnect folder</button>}
      {folder?.needsAttention && <p role="alert">Your swap is saved on this device. Retry the folder copy, or choose another folder if this one is full. <button type="button" disabled={busy} onClick={() => void run(async () => {
        setFolder(await reader.folder!('retry'));
      })}>Retry copy</button></p>}
    </details>}
    {ids.map(id => <button type="button" key={id} disabled={busy} onClick={() => {
      void run(async () => { setVerifiedFile(null); setTrade(await reader.read(id)); });
    }}>Open swap {id.slice(0, 8)}…{id.slice(-4)}</button>)}
    <label>Check a backup file <input type="file" disabled={busy} onChange={e => {
      const file = e.currentTarget.files?.[0]; e.currentTarget.value = '';
      if (file) void run(async () => {
        setVerifiedFile(null); setTrade(null);
        const preview = await reader.verify(file);
        setTrade(preview.trade); setVerifiedFile(preview);
      });
    }}/></label>
    {trade && <div role="status">
      <p>Saved stage · {trade.stage.replace(/-/g, ' ')}</p>
      {trade.funding_recovery && <>
        <p>Bitcoin lock ({trade.funding_recovery.network}) · <code>{trade.funding_recovery.txid}</code></p>
        {['Mainnet','Regtest'].includes(trade.funding_recovery.network) && trade.funding_recovery.spends && !verifiedFile && <>
          <button type="button" disabled={busy} onClick={()=>void run(async()=>{
            setChainRead(null);
            const rows=await reader.inspectBitcoinGraph(trade.swap_id,AbortSignal.timeout(30000));
            setChainRead({id:trade.swap_id,message:rows.length
              ? rows.map(row=>row.kind+' confirmed in Bitcoin block '+row.height).join(' · ')
              : 'The selected node has no confirmed transaction spending a swap output in its history.'});
          })}>Check Bitcoin transactions</button>
          {chainRead?.id===trade.swap_id && <p>{chainRead.message}</p>}
        </>}
        <p>Monero payout · <code>{trade.funding_recovery.payout}</code></p>
      </>}
      <p>Agreed locks · {atomicToText(trade.btc_lock_sat, 'btc')} BTC for {atomicToText(trade.xmr_lock_piconero, 'xmr')} XMR before sweep fees.</p>
    </div>}
    {trade && !trade.terminal && !verifiedFile && <EigenRegtestPanel key={trade.swap_id} recovery={reader} savedId={trade.swap_id} />}
    {verifiedFile && <div>
      <p role="status">Backup verified for this wallet.</p>
      <button type="button" disabled={busy} onClick={() => void run(async () => {
        const restored = await verifiedFile.restore();
        setTrade(restored); setVerifiedFile(null); setIds(await reader.list());
        if (reader.folder) setFolder(await reader.folder('status'));
      })}>Restore this swap</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
