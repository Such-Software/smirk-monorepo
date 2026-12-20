import { EigenRegtestPanel } from './eigenswap-regtest-panel';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { EigenCheckpointReader, EigenFolderStatus, FolderAction, SavedEigenTrade, VerifiedEigenFile } from './eigenswap-checkpoint';
import { EigenProgress, EigenSummary, useEigenSettlement } from './eigenswap-journey';

type SignedLock = Awaited<ReturnType<EigenCheckpointReader['signedLocks']>>[number];
type Selection =
  | { kind: 'preview'; file: VerifiedEigenFile }
  | { kind: 'restored' | 'opened'; trade: SavedEigenTrade };

export function EigenRecoveryPanel({reader}: {reader: EigenCheckpointReader}) {
  return <WalletRecovery key={reader.walletId} reader={reader}/>;
}

function WalletRecovery({reader}: {reader: EigenCheckpointReader}) {
  const [ids, setIds] = useState<string[]>([]);
  const [pendingLocks, setPendingLocks] = useState<SignedLock[]>([]);
  const [selection, select] = useState<Selection>();
  const [folder, setFolder] = useState<EigenFolderStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const generation = useRef(0);
  const active = useRef(false);
  const pending = useRef(false);
  useLayoutEffect(() => () => { generation.current++; active.current = false; }, []);

  const verifiedFile = selection?.kind === 'preview' ? selection.file : undefined;
  const restored = selection?.kind === 'restored' ? selection.trade : undefined;
  const opened = selection?.kind === 'opened' ? selection.trade : undefined;
  const selected = verifiedFile?.trade ?? opened;

  async function run(work: (current: () => boolean) => Promise<void>) {
    if (!active.current || pending.current) return;
    pending.current = true;
    const token = ++generation.current;
    const current = () => token === generation.current;
    setBusy(true); setError('');
    try { await work(current); }
    catch (e) { if (current()) setError(e instanceof Error ? e.message : 'The saved swap could not be verified.'); }
    finally { if (current()) { pending.current = false; setBusy(false); } }
  }

  async function updateFolder(action: FolderAction, current: () => boolean) {
    if (!reader.folder) return;
    const state = await reader.folder(action);
    if (current()) setFolder(state);
  }

  async function refresh(current: () => boolean) {
    // A maker may not have confirmed setup. The encrypted Bitcoin ledger
    // outlives the panel and can hold signed locks without any native archive.
    const [archives, ledger] = await Promise.allSettled([reader.list(), reader.signedLocks?.() ?? []]);
    if (!current()) return;
    const saved = archives.status === 'fulfilled' ? archives.value : [];
    const locks = ledger.status === 'fulfilled' ? ledger.value : [];
    const unresolved: SignedLock[] = [];
    for (const lock of locks) {
      if (saved.includes(lock.id)) {
        // Verify the matching lock before treating an existing archive as
        // executable. An inspection-only record cannot resume an order.
        const trade = await reader.read(lock.id).catch(() => undefined);
        if (!current()) return;
        if (trade?.ordinary_execution && trade.funding_recovery?.txid === lock.txid) continue;
      }
      unresolved.push(lock);
    }
    setPendingLocks(unresolved);
    setIds(saved.filter(id => !unresolved.some(lock => lock.id === id)));
    if (archives.status === 'rejected' || ledger.status === 'rejected')
      setError('Could not check all saved swaps and Bitcoin locks. Reopen this panel before starting a new order.');
    await updateFolder('status', current);
  }

  function openSwap(id: string) {
    void run(async current => {
      select(undefined);
      const saved = await reader.read(id);
      if (!current()) return;
      if (saved.swap_id !== id) throw Error('This swap does not match your selection.');
      select({kind:'opened', trade:saved});
    });
  }

  function visibility(visible: boolean) {
    if (active.current === visible) return;
    active.current = visible;
    generation.current++;
    setOpen(visible); setBusy(false); select(undefined); setIds([]); setPendingLocks([]); setError('');
    pending.current = false;
    if (visible) void run(refresh);
  }

  return <details class="native-swap-card eigen" data-testid="eigen-recovery"
    onClick={e => {
      // Browsers can defer or coalesce toggle events. Retire the selection
      // on the outer summary's closing click, including keyboard activation.
      if (e.currentTarget.open && e.currentTarget.firstElementChild?.contains(e.target as Node)) visibility(false);
    }}
    onToggle={e => visibility(e.currentTarget.open)}>
    <EigenSummary saved/>
    <div class="eigen-stack">
    {!restored && <p>Opening an active swap resumes approved transactions.</p>}
    {open && !busy && !error && !ids.length && !pendingLocks.length && !selection && <p>No saved swaps on this wallet.</p>}
    {open && pendingLocks.map(lock => <PendingLock key={lock.txid} lock={lock} busy={busy} run={run}/>)}
    <div class="eigen-actions" role="group" aria-label="Saved swaps">
      {ids.filter(id => id !== restored?.swap_id).map(id =>
        <button type="button" key={id} disabled={busy} onClick={() => openSwap(id)}>Open swap {id.slice(0, 8)}…{id.slice(-4)}</button>)}
    </div>
    {reader.folder && <details>
      <summary>Backup folder{folder?.needsAttention ? ' · Check folder' : ''}</summary>
      <p>{folder?.enabled
        ? 'Newly saved and restored checkpoints are copied here until Desktop quits.'
        : 'Choose a folder to copy this wallet’s saved checkpoints for this desktop session.'}</p>
      <p>Anyone with a file can see its wallet fingerprint and swap ID. A sync service also sees when it changes.</p>
      <div class="eigen-actions">
        <button type="button" disabled={busy} onClick={() => void run(current => updateFolder('choose', current))}>{folder?.enabled ? 'Change backup folder' : 'Choose backup folder'}</button>
        {folder?.enabled && <button type="button" disabled={busy} onClick={() => void run(current => updateFolder('disconnect', current))}>Disconnect folder</button>}
      </div>
      {folder?.needsAttention && <p role="alert">Your swap is saved on this device. Retry the folder copy, or choose another folder if this one is full. <button type="button" disabled={busy} onClick={() => void run(current => updateFolder('retry', current))}>Retry copy</button></p>}
    </details>}
    <label>Check a backup file <input data-testid="eigen-file" type="file" disabled={busy} onChange={e => {
      const file = e.currentTarget.files?.[0]; e.currentTarget.value = '';
      if (file) void run(async current => {
        select(undefined);
        const preview = await reader.verify(file);
        if (current()) select({kind:'preview', file:preview});
      });
    }}/></label>
    {open && selected && <SwapDetails key={(verifiedFile ? 'preview' : 'opened') + selected.swap_id}
      reader={reader} saved={selected} preview={!!verifiedFile} busy={busy} run={run}/>}
    {verifiedFile && <div class="eigen-stack">
      {verifiedFile.trade.ordinary_execution
        ? <p class="eigen-note">Use only the latest backup. Stop using the original session to avoid conflicting transactions.</p>
        : <p>This backup saves history only. It cannot resume an ordinary swap.</p>}
      <button type="button" disabled={busy} onClick={() => void run(async current => {
        const saved = await verifiedFile.restore();
        if (!current()) return;
        setIds([]);
        select({kind:'restored', trade:saved});
        await refresh(current);
      })}>Restore this swap</button>
    </div>}
    {restored && <div class="eigen-stack">
      <p role="status">{restored.ordinary_execution && !restored.terminal
        ? 'Restored and paused. Opening this swap resumes approved transactions.'
        : 'Swap history restored.'}</p>
      <code>{restored.swap_id}</code>
      {ids.includes(restored.swap_id) && <button type="button" disabled={busy} onClick={() => openSwap(restored.swap_id)}>
        Open restored swap
      </button>}
    </div>}
    {error && <p role="alert">{error}</p>}
    </div>
  </details>;
}

function PendingLock({lock, busy, run}: {
  lock: SignedLock;
  busy: boolean;
  run: (work: (current: () => boolean) => Promise<void>) => Promise<void>;
}) {
  const [result, setResult] = useState('');
  return <section class="eigen-stack" data-testid="eigen-pending-lock">
    <h2>Signed Bitcoin lock</h2>
    <p role="alert">{lock.state === 'Submitted' ? 'Submission acknowledged.' : 'Submission uncertain.'}
      {' '}No verified execution record. Keep this profile and avoid another order.</p>
    <p>Swap ID<code>{lock.id}</code>Bitcoin lock<code>{lock.txid}</code></p>
    <button type="button" disabled={busy} onClick={() => void run(async current => {
      setResult('');
      const height = await lock.inspect(AbortSignal.timeout(30_000));
      if (current()) setResult(height
        ? 'Lock confirmed in Bitcoin block ' + height + '. Check the latest execution backup immediately.'
        : 'No confirmation found on this server. The signed inputs remain reserved.');
    })}>Check Bitcoin lock</button>
    {result && <p role="status">{result}</p>}
    <p>Check the latest backup file below. A missing confirmation cannot release a signed lock.</p>
  </section>;
}

// Unmount the polling hook with the selection so no timer outlives a close,
// wallet change or new preview. Restore does not mount this view.
function SwapDetails({reader, saved, preview, busy, run}: {
  reader: EigenCheckpointReader;
  saved: SavedEigenTrade;
  preview: boolean;
  busy: boolean;
  run: (work: (current: () => boolean) => Promise<void>) => Promise<void>;
}) {
  const [chainRead, setChainRead] = useState<string | null>(null);
  const resumeId = !preview && saved.ordinary_execution && !saved.terminal ? saved.swap_id : undefined;
  const status = useEigenSettlement(reader, resumeId);
  const trade = status?.trade ?? saved;
  return <>
    <div class="eigen-stack">
      {!status?.needsNewerBackup && <EigenProgress trade={trade} preview={preview} reader={reader}/>}
      {status?.error && <p role="alert">{status.error}</p>}
      <p>Swap ID<code>{trade.swap_id}</code></p>
      {trade.funding_recovery && <>
        <p>Bitcoin lock ({trade.funding_recovery.network}) · <code>{trade.funding_recovery.txid}</code></p>
        {['Mainnet','Regtest'].includes(trade.funding_recovery.network) && trade.funding_recovery.spends && !preview && <>
          <button type="button" disabled={busy} onClick={()=>void run(async current => {
            setChainRead(null);
            const rows=await reader.inspectBitcoinGraph(trade.swap_id,AbortSignal.timeout(30000));
            if (current()) setChainRead(rows.length
              ? rows.map(row=>row.kind+' confirmed in Bitcoin block '+row.height).join(' · ')
              : 'The selected node has no confirmed transaction spending a swap output in its history.');
          })}>Check Bitcoin transactions</button>
          {chainRead && <p>{chainRead}</p>}
        </>}
        <p>Monero payout · <code>{trade.funding_recovery.payout}</code></p>
      </>}
      {!preview && !trade.terminal && !trade.ordinary_execution && <p>Check the original Desktop profile for the execution record. This view shows the saved state.</p>}
    </div>
    {!trade.ordinary_execution && !trade.terminal && !preview && <EigenRegtestPanel key={trade.swap_id} recovery={reader} savedId={trade.swap_id} />}
  </>;
}
