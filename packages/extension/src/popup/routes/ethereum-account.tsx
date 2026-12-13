import { useEffect, useRef, useState } from 'preact/hooks';
import { api, ethereumAddress, mnemonicToSeed, parseEthereumAccount, type UnlockedWallet } from '@smirk/core';
import { Button } from '@smirk/ui';
import { ensureWasmInit } from '../wasm-init';
import { assertOperationSession } from '../operation-auth';

export function EthereumAccount({ wallet, hidden, onBack }: { wallet: UnlockedWallet; hidden: boolean; onBack: () => void }) {
  const [account, setAccount] = useState<ReturnType<typeof parseEthereumAccount>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef<AbortController>();
  useEffect(() => () => pending.current?.abort(), [wallet]);
  async function check() {
    if (!wallet.mnemonic || pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setError('');
    setAccount(undefined);
    try {
      assertOperationSession(wallet);
      const generation = api.getBackendGeneration();
      await ensureWasmInit();
      assertOperationSession(wallet);
      if (request.signal.aborted || generation !== api.getBackendGeneration()) return;
      const seed = mnemonicToSeed(wallet.mnemonic);
      let address;
      try { address = ethereumAddress(seed); } finally { seed.fill(0); }
      const reply = await api.request<unknown>('/wallet/eth/account', {
        method: 'POST', body: JSON.stringify({address}), signal: request.signal, timeoutMs: 10000,
      });
      assertOperationSession(wallet);
      if (request.signal.aborted || generation !== api.getBackendGeneration()) return;
      setAccount(parseEthereumAccount(reply.data, address));
    } catch {
      if (!request.signal.aborted) setError('Ethereum balance unavailable. Check your wallet server.');
    } finally {
      pending.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }
  const amount = account?.balance.toString().padStart(19,'0');
  return <section style={{ fontSize: 16, overflowWrap: 'anywhere' }}>
    <Button variant="secondary" fullWidth={false} onClick={onBack}>‹ Home</Button>
    <h2>Ethereum · Mainnet</h2>
    {!wallet.mnemonic ? <p>Unlock with your password to check Ethereum.</p> : <>
      <p>Check account 1 with your wallet server. ETH is separate from the total.</p>
      <Button disabled={busy} onClick={() => void check()}>{busy ? 'Checking Ethereum…' : 'Check ETH balance'}</Button>
      {error && <p role="alert">{error}</p>}
      {account && amount && <div role="status">
        <p>{hidden ? '••••' : (amount.slice(0,-18) + '.' + amount.slice(-18)).replace(/\.?0+$/, '')} ETH</p>
        <p>At block {account.block}</p>
        <p>Receive ETH on Ethereum mainnet</p>
        <code>{account.address}</code>
      </div>}
    </>}
  </section>;
}
