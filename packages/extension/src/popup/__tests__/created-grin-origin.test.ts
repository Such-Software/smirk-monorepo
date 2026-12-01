import './_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiClient, InMemoryStorage, admitCreatedWalletScans, fetchAllBalances,
  deriveAllKeys, generateMnemonicPhrase, type BackendCapabilities, type SmirkApi, type UnlockedWallet,
} from '@smirk/core';
import { clearCreatedGrinOrigin, readCreatedGrinOrigin, retainCreatedGrinOrigin } from '../created-grin-origin';
import { clearPendingCreate, readPendingCreate, retainPendingCreateOrigin, writePendingCreate } from '../pending-create';
import { captureGrinScan, grinOverlay } from '../grin-flows';
import { storage } from '../singletons';

const URL = 'https://created-grin-fixture.invalid/api/v1';
const REWIND = 'ab'.repeat(32);
const INITIAL = 1_000_000;
const TIP = INITIAL + 10;
const RESTORE = { policy: 'bounded', max_depth_days: 365, pow_free_days: 90, pow_days_per_bit: 30, pow_max_bits: 24 } as const;

test('fresh bounded legacy Create persists the scanned origin for restart, balance and spend', async t => {
  const backend = new ApiClient(URL) as SmirkApi;
  const capabilities = { restore: RESTORE, chains: { grin: { enabled: true }, xmr: { enabled: false }, wow: { enabled: false } } } as BackendCapabilities;
  const fingerprint = 'public-fixture-wallet';
  const mnemonic = generateMnemonicPhrase();
  const wallet = { fingerprint, mnemonic, addresses: {}, keys: deriveAllKeys(mnemonic, '', 3) } as UnlockedWallet;
  const bootstrap = { userId: 'public-fixture', isNew: true, creationRequested: true as const };
  const requests: unknown[] = [];
  const scan = async (params: Parameters<SmirkApi['scanGrin']>[0]) => {
    requests.push(params);
    return { data: { outputs: [], total_balance: 0, last_pmmr_index: 0 } };
  };
  backend.getCapabilities = async () => ({ data: capabilities });
  backend.getBlockchainHeights = async () => ({ data: { grin: INITIAL } }) as never;
  backend.scanGrin = scan;
  t.after(async () => { await clearCreatedGrinOrigin(storage, backend, fingerprint); });
  await writePendingCreate(storage, URL, fingerprint);
  await admitCreatedWalletScans(backend, wallet, bootstrap, REWIND, {
    retainStartHeight: (asset, height) => retainPendingCreateOrigin(storage, URL, fingerprint, asset, height),
    retainAcknowledgedGrinOrigin: (height) => retainCreatedGrinOrigin(storage, backend, fingerprint, REWIND, height, () => {}),
  });
  await clearPendingCreate(storage, URL, fingerprint);
  assert.equal(await readPendingCreate(storage, URL, fingerprint), null);

  // Reopening has a new API object and no retained bootstrap or in-memory Create context.
  const reopened = new ApiClient(URL) as SmirkApi;
  reopened.getCapabilities = async () => ({ data: capabilities });
  const provider = { getHeight: async () => ({ data: { height: TIP } }), scan };
  const load = () => readCreatedGrinOrigin(storage, reopened, fingerprint, REWIND);
  const first = await fetchAllBalances(wallet, { userId: 'public-fixture', isNew: false }, { api: reopened,
    visibleAssetIds: ['grin'], grinRewindHash: REWIND, loadGrinCreatedOrigin: load,
    providers: { grin: () => provider } as never });
  assert.equal(first.grin.error, undefined);
  await captureGrinScan({ wallet, mnemonic, rewindHash: REWIND, overlay: grinOverlay,
    authority: { client: reopened, provider: provider as never, readOptions: { signal: new AbortController().signal,
      timeoutMs: 10_000, maxResponseBytes: 1024, assertCurrent() {} } } });
  assert.deepEqual(requests, Array.from({ length: 3 }, () => ({ rewindHash: REWIND, startHeight: INITIAL })));
});

test('creation origin does not carry between a wallet, route or API dialect, and detects corruption', async () => {
  const memory = new InMemoryStorage(), client = new ApiClient(URL) as SmirkApi;
  await retainCreatedGrinOrigin(memory, client, 'wallet-a', REWIND, 42, () => {});
  assert.equal((await readCreatedGrinOrigin(memory, client, 'wallet-a', REWIND))?.startHeight, 42);
  assert.equal(await readCreatedGrinOrigin(memory, client, 'wallet-b', REWIND), undefined);
  assert.equal(await readCreatedGrinOrigin(memory, new ApiClient(`${URL}-other`), 'wallet-a', REWIND), undefined);
  await assert.rejects(readCreatedGrinOrigin(memory, client, 'wallet-a', 'ef'.repeat(32)), /verify/);
  await retainCreatedGrinOrigin(memory, client, 'wallet-a', REWIND, 43, () => {});
  assert.equal((await readCreatedGrinOrigin(memory, client, 'wallet-a', REWIND))?.startHeight, 42);
  await retainCreatedGrinOrigin(memory, client, 'wallet-a', REWIND, 40, () => {});
  assert.equal((await readCreatedGrinOrigin(memory, client, 'wallet-a', REWIND))?.startHeight, 40);
  const retained = await readCreatedGrinOrigin(memory, client, 'wallet-a', REWIND);
  client.setWalletApiStyle(client.getWalletApiStyle() === 'namespaced' ? 'flat' : 'namespaced');
  assert.throws(() => retained?.assertCurrent(), /backend changed/);
  assert.equal(await readCreatedGrinOrigin(memory, client, 'wallet-a', REWIND), undefined);
});
