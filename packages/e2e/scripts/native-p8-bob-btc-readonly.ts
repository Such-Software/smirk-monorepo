import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { api } from '../../core/src/api';
import { deriveNostrIdentity } from '../../core/src/nostr/identity';
import { requireNostrKeySource } from '../../core/src/nostr/session-roots';
import type { ApiResponse, BoundedReadOptions } from '../../core/src/api/client';
import { chainProviders, utxoProviderGeneration } from '../../core/src/chain/registry';
import { smirkBackendBinding } from '../../core/src/chain/smirk-backend';
import type { UtxoListing } from '../../core/src/chain/types';
import { activePrivateBrowserCandidate, currentPrivateBrowserCandidatePin } from '../../core/src/internal/native-private-browser-candidate';
import { WalletKeystore, type UnlockedWallet } from '../../core/src/keystore';
import { assessBtcUnreservedPrimary } from '../../core/src/payments/utxo-spend-ledger';

type RetainedInput = Readonly<{ txid: string; vout: number }>;
type Selection = Readonly<{
  evidenceSha256: string;
  retainedInputsSha256: string;
  validUntilMs: number;
}>;
type ReadSnapshot = Awaited<ReturnType<ReturnType<typeof WalletKeystore.utxoSpendGateFor>['openBackupSnapshot']>>;
const reviewedBobBtcReadonlySelection: Selection | null = null;
const backend = 'https://api.smirk.cash/api/v1';

function currentSelection(): Selection | null { return reviewedBobBtcReadonlySelection; }
export function bobBtcReadonlySelected(): boolean { return currentSelection() !== null; }

export const bobBtcRetainedPacketMaxBytes = 32 * 1024;

function retainedInputsForSelection(bytes: Uint8Array, expectedSha: string): readonly RetainedInput[] {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > bobBtcRetainedPacketMaxBytes ||
      bytesToHex(sha256(bytes)) !== expectedSha) throw new Error('bob-btc-retained-binding');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const rows: unknown = JSON.parse(text);
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 256) throw new Error('bob-btc-retained-scope');
  const retained = rows.map(row => {
    if (!row || typeof row.txid !== 'string' || !/^[0-9a-f]{64}$/.test(row.txid) || /^0+$/.test(row.txid)
        || !Number.isSafeInteger(row.vout) || row.vout < 0 || row.vout > 0xffffffff)
      throw new Error('bob-btc-retained-scope');
    return Object.freeze({ txid: row.txid as string, vout: row.vout as number });
  });
  if (JSON.stringify(retained) !== text || new Set(retained.map(row => `${row.txid}:${row.vout}`)).size !== retained.length)
    throw new Error('bob-btc-retained-encoding');
  return Object.freeze(retained);
}

async function runFixedPrimaryBtcRead(
  snapshot: ReadSnapshot,
  wallet: UnlockedWallet,
  retainedInputs: readonly RetainedInput[],
  signal: AbortSignal,
  assertCurrent: () => void,
  height: (options: BoundedReadOptions) => Promise<ApiResponse<{ height: number | null }>>,
  listing: (address: string, options: BoundedReadOptions) => Promise<ApiResponse<UtxoListing>>,
) {
  const pending: Promise<void>[] = [];
  const current = () => {
    signal.throwIfAborted();
    assertCurrent();
    snapshot.assertCurrent();
  };
  const read = async <T>(maxResponseBytes: number, invoke: (options: BoundedReadOptions) => Promise<ApiResponse<T>>): Promise<T> => {
    current();
    const previous = pending.length;
    const result = await invoke({ signal, maxResponseBytes, timeoutMs: 8000, assertCurrent: current,
      trackTerminal(terminal) { pending.push(terminal); void terminal.catch(() => {}); } });
    current();
    if (pending.length !== previous + 1 || result.error || result.status !== 200 || !result.data)
      throw new Error('bob-btc-read-refused');
    await pending[previous];
    current();
    return result.data;
  };

  let result: ReturnType<typeof assessBtcUnreservedPrimary>;
  try {
    current();
    const inventory = await snapshot.read();
    const before = (await read(16_384, height)).height;
    if (!Number.isSafeInteger(before) || before === null || before <= 0) throw new Error('bob-btc-height-unavailable');
    const outputs = await read(256 * 1024, options => listing(wallet.addresses.btc, options));
    const after = (await read(16_384, height)).height;
    if (after !== before) throw new Error('bob-btc-height-changed');
    result = assessBtcUnreservedPrimary(inventory, wallet, { listing: outputs, heightBefore: before,
      heightAfter: after, retainedInputs });
  } finally {
    const terminals = await Promise.allSettled(pending);
    await snapshot.close();
    if (terminals.some(result => result.status === 'rejected')) throw new Error('bob-btc-transport-retirement');
  }
  signal.throwIfAborted();
  assertCurrent();
  return result;
}

export { WalletKeystore as PrivateBobKeystore };

/** Validate the exact closed-by-default selector and popup before any unlock. */
export function privateBobLockedFingerprint(): string {
  const selection = currentSelection();
  if (!selection) throw new Error('bob-btc-read-closed');
  const pin = currentPrivateBrowserCandidatePin(selection.evidenceSha256);
  if (!pin || pin.initial.source.algorithmId !== 'BasicSwap/BTC-XMR/reverse-settlement/v1' ||
      !Number.isSafeInteger(selection.validUntilMs) || Date.now() >= selection.validUntilMs ||
      activePrivateBrowserCandidate() !== null || window.top !== window ||
      location.href !== `chrome-extension://${pin.initial.extensionId}/popup.html`)
    throw new Error('bob-btc-read-binding');
  return pin.walletFingerprint;
}

export function verifyPrivateBobPacket(bytes: Uint8Array): void {
  privateBobLockedFingerprint();
  retainedInputsForSelection(bytes, currentSelection()!.retainedInputsSha256);
}

async function withBobExistingLogin<T>(wallet: UnlockedWallet, signal: AbortSignal,
  assertCurrent: () => void, read: (header: Readonly<{Authorization: string}>) => Promise<T>): Promise<T> {
  assertCurrent();
  if (api.getAccessToken() !== null) throw new Error('bob-btc-cold-session');
  const identity = deriveNostrIdentity(requireNostrKeySource(wallet), 0);
  const transports: Promise<void>[] = [];
  try {
    const result = await api.nostrLogin(identity, { signal, timeoutMs: 8000, maxResponseBytes: 16384,
      assertCurrent, trackTerminal(terminal) { transports.push(terminal); void terminal.catch(() => {}); } });
    if (transports.length !== 1) throw new Error('bob-btc-login-transport');
    await transports[0];
    assertCurrent();
    const session = result.data;
    if (result.error || !session || !('isNew' in session) || session.isNew !== false ||
        !session.user || !('nostrPubkey' in session.user) || session.user.nostrPubkey !== identity.pubkeyHex ||
        typeof session.user.id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(session.user.id) ||
        typeof session.accessToken !== 'string' || !session.accessToken.length || session.accessToken.length > 8192 ||
        api.getAccessToken() !== null) throw new Error('bob-btc-existing-login');
    identity.privateKey.fill(0);
    return await read({Authorization: `Bearer ${session.accessToken}`});
  } finally {
    identity.privateKey.fill(0);
    if ((await Promise.allSettled(transports)).some(row => row.status === 'rejected'))
      throw new Error('bob-btc-login-retirement');
  }
}

/**
 * A private browser caller must already own the exact installed origin and the
 * enrolled Bob profile. This module has no UI, build flag or automation hook.
 */
export async function assessAdmittedBobBtcPrimary(owner: WalletKeystore, submitted: Uint8Array,
  runSignal: AbortSignal, assertOwnerCurrent: () => void) {
  const selection = currentSelection();
  if (!selection) throw new Error('bob-btc-read-closed');
  const pin = currentPrivateBrowserCandidatePin(selection.evidenceSha256);
  if (!pin || pin.initial.source.algorithmId !== 'BasicSwap/BTC-XMR/reverse-settlement/v1' ||
      !Number.isSafeInteger(selection.validUntilMs) || selection.validUntilMs <= Date.now())
    throw new Error('bob-btc-read-binding');
  const retained = (() => {
    try { return retainedInputsForSelection(submitted, selection.retainedInputsSha256); }
    finally { submitted.fill(0); }
  })();
  const wallet = owner.getUnlocked();
  const sessionSignal = owner.captureSessionSignal(wallet);
  const walletGeneration = owner.captureSessionGeneration();
  const provider = chainProviders.utxo('btc');
  const providerGeneration = utxoProviderGeneration(chainProviders, 'btc');
  const backendGeneration = api.getBackendGeneration();
  const binding = smirkBackendBinding(provider);
  const signal = AbortSignal.any([runSignal, sessionSignal, AbortSignal.timeout(30_000)]);

  const assertCurrent = () => {
    signal.throwIfAborted();
    assertOwnerCurrent();
    owner.assertUnlockedWallet(wallet);
    if (api.getAccessToken() !== null || Date.now() >= selection.validUntilMs || activePrivateBrowserCandidate() !== null ||
        window.top !== window || location.protocol !== 'chrome-extension:' || location.hostname !== pin.initial.extensionId ||
        location.pathname !== '/popup.html' || location.search !== '' || location.hash !== '' ||
        wallet.fingerprint !== pin.walletFingerprint || owner.getUnlocked() !== wallet ||
        owner.captureSessionGeneration() !== walletGeneration || owner.captureSessionSignal(wallet) !== sessionSignal ||
        provider.asset !== 'btc' || providerGeneration === undefined || chainProviders.utxo('btc') !== provider ||
        utxoProviderGeneration(chainProviders, 'btc') !== providerGeneration ||
        binding?.asset !== 'btc' || binding.client !== api || smirkBackendBinding(provider) !== binding ||
        api.getBackendGeneration() !== backendGeneration || api.getBaseUrl() !== backend || api.getWalletApiStyle() !== 'namespaced')
      throw new Error('bob-btc-read-owner-changed');
  };

  assertCurrent();
  return withBobExistingLogin(wallet, signal, assertCurrent, async headers => {
    assertCurrent();
    const snapshot = await WalletKeystore.utxoSpendGateFor(wallet, 'btc').openBackupSnapshot(wallet);
    return runFixedPrimaryBtcRead(snapshot, wallet, retained, signal, assertCurrent, async boundedRead => {
      const heights = await api.request<{btc: number | null}>('/wallet/heights', {
        method: 'GET', headers, redirect: 'error', credentials: 'omit', cache: 'no-store', boundedRead,
      });
      return heights.data === undefined ? {error: 'bob-btc-height-unavailable'} :
        {...heights, data: {height: heights.data.btc}};
    },
      (address, boundedRead) => api.request<UtxoListing>('/wallet/utxo/utxos', {
        method: 'POST', headers, body: JSON.stringify({ asset: 'btc', address }), redirect: 'error', credentials: 'omit', cache: 'no-store', boundedRead,
      }));
  });
}
