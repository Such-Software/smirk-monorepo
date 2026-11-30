/** Fixed synthetic-only bridge for the dedicated qualification bundle. */
import { render } from 'preact';
import { SendWizard, StateProvider } from '@smirk/ui';
import { api, chainProviders, type UnlockedWallet } from '@smirk/core';
import { bytesToHex } from '@noble/hashes/utils';
import { WowLedgerRefusal } from '@smirk/core/internal/wallet-authority';
import { monero } from '@smirk/wasm';
import type { LwsRandomOutput, LwsUnspentOutput } from '../../core/dist/chain/types';
import type { WowOrdinarySendQualificationBridge } from '../../core/dist/payments/wow-ordinary-send-qualification-bridge';
import { walletKeystore, store, router } from '../../extension/src/popup/singletons';
import { send } from '../../extension/src/popup/send-handler';
import { readSendJournal, sendJournalKey, setSendJournalScope } from '../../extension/src/popup/send-journal';
import { validateSendRecipient } from '../../extension/src/popup/address';
import { parseAmount } from '../../extension/src/popup/format';

const BASE = 'http://127.0.0.1:1/api/v1';
let active: { destination: string; finish: () => void } | undefined;
let syntheticBridgeStage = 'not-started';
export function syntheticWowBridgeStage(): string { return syntheticBridgeStage; }
function need(value: unknown): asserts value { if (!value) throw new Error('Synthetic WOW send qualification refused.'); }
export function syntheticWowDestination(): string { need(active); return active.destination; }
export function finishSyntheticWowSend(): void { need(active); active.finish(); }

async function run(wallet: UnlockedWallet, outputs: readonly LwsUnspentOutput[], decoys: readonly LwsRandomOutput[], signal: AbortSignal) {
  syntheticBridgeStage = 'admission'; need(!active && !signal.aborted && outputs.length === 30 && decoys.length === 630);
  walletKeystore.assertUnlockedWallet(wallet);
  const destination = wallet.addresses.wow, total = outputs.reduce((sum, row) => sum + BigInt(row.amount), 0n);
  need(typeof destination === 'string' && !!destination && total > 0n);
  const oldFetch = globalThis.fetch, randomRequests: number[] = [];
  let journalKey: Uint8Array | undefined, root: HTMLElement | undefined, fixtureFetch: typeof fetch | undefined;
  let closed = false;
  let aborted: (() => void) | undefined, pendingSend: ReturnType<typeof send> | undefined;
  let scopeSet = false, listenerAdded = false, fetchInstalled = false, tokenSet = false;
  let primaryCaught = false, primary: unknown;
  try {
  syntheticBridgeStage = 'journal'; journalKey = sendJournalKey(wallet.keys.btc.privateKey);
  setSendJournalScope(wallet.fingerprint); scopeSet = true;
  let submissions = 0, parsed = false, result: Awaited<ReturnType<typeof send>> | undefined, finish!: () => void;
  let sendFailed = false, sendFailure: unknown;
  const completed = new Promise<void>(resolve => { finish = resolve; });
  aborted = () => finish(); signal.addEventListener('abort', aborted, { once: true }); listenerAdded = true;
  syntheticBridgeStage = 'dom'; root = document.createElement('div'); document.body.appendChild(root);
  active = { destination, finish: () => {
    need(!closed && result?.ok === true && submissions === 1 && parsed && !!root?.querySelector('[data-testid="send-done-txid"]'));
    closed = true; finish();
  } };
  syntheticBridgeStage = 'transport'; fixtureFetch = async (input, init) => {
    need(!signal.aborted && typeof input === 'string' && input.startsWith(BASE + '/') && init?.method === 'POST' && typeof init.body === 'string');
    const path = input.slice(BASE.length), body = JSON.parse(init.body) as Record<string, unknown>;
    need(body.asset === 'wow'); let value: unknown;
    if (path === '/wallet/lws/unspent_outs') value = { asset: 'wow', outputs, per_byte_fee: 1, fee_mask: 1, fork_version: 16 };
    else if (path === '/wallet/lws/random_outs') {
      need(body.count === 21 && Array.isArray(body.amounts) && body.amounts.length === 31 && body.amounts.every(v => v === '0') && randomRequests.length < 3);
      randomRequests.push(body.amounts.length * 21);
      const sample = Array.from({ length: 651 }, (_, index) => decoys[index % (randomRequests.length === 1 ? 400 : decoys.length)]!);
      value = { asset: 'wow', amount_outs: [{ amount: '0', outputs: sample }] };
    } else {
      need(path === '/wallet/lws/submit_tx' && submissions === 0 && typeof body.tx_hex === 'string');
      const transaction = JSON.parse(monero.parseTx(body.tx_hex)) as { success?: boolean; data?: { inputs?: number; outputs?: number; version?: number } };
      need(transaction.success === true && transaction.data?.inputs === 30 && transaction.data.outputs === 2 && transaction.data.version === 2);
      parsed = true; submissions++; value = { ok: true };
    }
    const response = new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
    Object.defineProperty(response, 'url', { value: input }); return response;
  };
  globalThis.fetch = fixtureFetch; fetchInstalled = true;
  api.setAccessToken(crypto.randomUUID()); tokenSet = true;
    syntheticBridgeStage = 'render'; render(<StateProvider store={store} router={router}><SendWizard initialAssetId="wow" assetIds={['wow']}
      validateAddress={validateSendRecipient} parseAmount={parseAmount} resolveBalance={() => total}
      resolveFeeRates={async () => ({ fast: null, normal: null, slow: null })}
      resolveSendFeeEstimate={async (_asset, options) => {
        const unspent = await chainProviders.lws('wow').listOutputs(wallet.addresses.wow, bytesToHex(wallet.keys.wow.privateViewKey));
        if (unspent.error || !unspent.data) return null;
        const { outputs: source, per_byte_fee, fee_mask } = unspent.data;
        const estimate = JSON.parse(monero.estimateFee(options?.sweep && source.length ? source.length : 1, 2, BigInt(per_byte_fee), BigInt(fee_mask))) as { success?: boolean; data?: number };
        return estimate.success && Number.isSafeInteger(estimate.data) ? BigInt(estimate.data!) : null;
      }}
      onSubmit={async fields => {
        need(!signal.aborted && fields.fromAssetId === 'wow' && fields.sweep && fields.toAddress === destination && !pendingSend && !result);
        syntheticBridgeStage = 'send'; pendingSend = send(wallet, fields);
        try { result = await pendingSend; if (!result.ok) { closed = true; finish(); } return result; }
        catch (error) { sendFailed = true; sendFailure = error; closed = true; finish(); return { ok: false, error: 'Synthetic send failed.' }; }
      }} onExit={() => {}} /></StateProvider>, root);
    syntheticBridgeStage = 'gesture'; await completed;
    if (sendFailed) throw sendFailure;
    if (result && !result.ok) {
      const allowed = ['ordinary_query_unavailable', 'ordinary_inputs_unavailable', 'follower_decoy_capacity', 'follower_decoy_conflict',
        'operation_lifetime_or_module_changed', 'native_preparation_result', 'native_signed_result', 'wallet_module_unqualified'];
      const cause = allowed.find(value => result && !result.ok && (result.refusalCode === value || result.error === `WOW spend refused: ${value}.`));
      throw new WowLedgerRefusal(cause ?? 'qualification_send_refused');
    }
    need(!signal.aborted && closed && result?.ok === true && result.feeAtomic !== undefined && result.amountAtomic !== undefined
      && result.amountAtomic + result.feeAtomic <= total && /^[0-9a-f]{64}$/.test(result.txid)
      && randomRequests.length > 1 && randomRequests.every(count => count === 651) && submissions === 1 && parsed);
    syntheticBridgeStage = 'journal-readback'; const txid = result.txid, journal = await readSendJournal(journalKey);
    need(journal.some(row => row.txid === txid));
    return Object.freeze({ inputCount: outputs.length, randomRequests: Object.freeze([...randomRequests]), submissionCount: submissions,
      nativeParsed: parsed, amountAtomic: result.amountAtomic.toString(), feeAtomic: result.feeAtomic.toString(), txid32: result.txid, journalReadback: true });
  } catch (error) { primaryCaught = true; primary = error; throw error; }
  finally {
    const cleanup: unknown[] = [];
    active = undefined; closed = true;
    if (listenerAdded && aborted) try { signal.removeEventListener('abort', aborted); } catch (error) { cleanup.push(error); }
    if (pendingSend) try { await Promise.allSettled([pendingSend]); } catch (error) { cleanup.push(error); }
    if (root) try { render(null, root); root.remove(); } catch (error) { cleanup.push(error); }
    try { await store.update(state => state); store.destroy(); } catch (error) { cleanup.push(error); }
    if (fetchInstalled) try { if (globalThis.fetch !== fixtureFetch) throw new Error('Synthetic fetch ownership changed.'); globalThis.fetch = oldFetch; } catch (error) { cleanup.push(error); }
    if (tokenSet) try { api.setAccessToken(null); } catch (error) { cleanup.push(error); }
    if (journalKey) {
      try { await readSendJournal(journalKey); } catch (error) { cleanup.push(error); }
      finally { journalKey.fill(0); }
    }
    if (scopeSet) try { setSendJournalScope(null); } catch (error) { cleanup.push(error); }
    if (cleanup.length) throw new AggregateError(primaryCaught ? [primary, ...cleanup] : cleanup, 'Synthetic Send retirement failed.');
  }
}
export const WOW_ORDINARY_SEND_QUALIFICATION_BRIDGE: WowOrdinarySendQualificationBridge = Object.freeze({ owner: () => walletKeystore, run });
