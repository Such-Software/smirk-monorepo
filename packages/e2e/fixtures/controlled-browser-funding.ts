/** Fundless component proof only. Synthetic wallet/outputs, no live backend. */
import { api } from '@smirk/core';
import { generateMnemonicPhrase } from '../../core/src/hd';
import { initializeWithArtifactDigest, monero, walletWasmArtifactDigest } from '@smirk/wasm';
import { ed25519 } from '@noble/curves/ed25519';
import { keccak_256 } from '@noble/hashes/sha3';
import { storage, walletKeystore } from '../../extension/src/popup/singletons';
import { OPERATION_POLICY_KEY } from '../../extension/src/popup/operation-auth';
import { send } from '../../extension/src/popup/send-handler';
import { WalletKeystore, type UnlockedWallet } from '@smirk/core';
import { browserFundingSink, FUNDING_BRIDGE_NAME } from '../../../scripts/lib/controlled-browser-funding-wire';
import type { ControlledSendReview } from '../../core/src/payments/send-broadcast-checkpoint';
const BASE = 'https://synthetic-funding.invalid/api/v1';
let wallet: UnlockedWallet | undefined, posts = 0, queries = 0, storageMode: string | undefined;
function need(value: unknown): asserts value { if (!value) throw Error('Fundless browser funding proof refused.'); }
function fictionalInputs(owned: UnlockedWallet) {
 // Reuse the self-consistent nonchain output/ring construction from the
 // existing real WOW producer regression. No real chain output is selected.
 const Point = ed25519.ExtendedPoint, G = Point.BASE;
 const H = Point.fromHex('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94');
 const le = (bytes: Uint8Array) => BigInt('0x' + [...bytes].reverse().map(value => value.toString(16).padStart(2, '0')).join(''));
 const R = G.multiply(13n), shared = R.multiply((8n * le(owned.keys.wow.privateViewKey)) % ed25519.CURVE.n);
 const offset = le(keccak_256(new Uint8Array([...shared.toRawBytes(), 0]))) % ed25519.CURVE.n;
 const P = G.multiply(offset).add(Point.fromHex(owned.keys.wow.publicSpendKey));
 const amount = 5000000000000n, commitment = G.add(H.multiply(amount));
 const output = { tx_hash: '22'.repeat(32), subaddr_index: { major: 0, minor: 0 }, amount: amount.toString(), public_key: P.toHex(), tx_pub_key: R.toHex(), index: 0, global_index: 100, height: 1, rct: commitment.toHex(), spend_key_images: [] };
 const decoys = Array.from({ length: 42 }, (_, i) => ({ global_index: 200 + i, public_key: G.multiply(BigInt(i + 40)).toHex(), rct: G.multiply(BigInt(i + 2)).add(H.multiply(amount)).toHex() }));
 return { output, decoys };
}
async function bootstrap(input: { password: string; create: boolean; expectedWallet32?: string }) {
 need(location.protocol === 'chrome-extension:' && location.hostname === chrome.runtime.id && location.pathname === '/popup.html' && !location.search && !location.hash);
 need(typeof navigator.locks?.request === 'function' && typeof indexedDB.databases === 'function');
 const response = await fetch(chrome.runtime.getURL('wallet.wasm'));
 need(response.ok); await initializeWithArtifactDigest(await response.arrayBuffer());
 const before = await chrome.storage.local.get(null), databases = await indexedDB.databases();
 if (input.create) {
  need(Object.keys(before).length === 0 && databases.length === 0);
  let phrase = generateMnemonicPhrase();
  try { wallet = await walletKeystore.createWallet({ mnemonic: phrase, password: input.password, iterations: 1000 }); }
  finally { phrase = ''; }
  await storage.set('smirk_backend_v1', { url: BASE, apiStyle: 'namespaced', chosenAt: Date.now() });
  await storage.set(OPERATION_POLICY_KEY, { requirePasswordForSends: true, requirePasswordForSigning: true });
 } else {
  need(typeof input.expectedWallet32 === 'string' && Object.keys(before).length > 0);
  wallet = await walletKeystore.unlock(input.password); need(wallet.fingerprint === input.expectedWallet32);
 }
 input.password = '';
 api.setBaseUrl(BASE); api.setWalletApiStyle('namespaced'); api.setAccessToken(crypto.randomUUID());
 const owned = wallet; walletKeystore.assertUnlockedWallet(owned);
 const admission = await WalletKeystore.wowSpendGateFor(owned).enter(owned);
 try { storageMode = admission.mode; need(storageMode === 'legacy'); } finally { await admission.close(); }
 const fixture = fictionalInputs(owned);
 globalThis.fetch = async (input, init) => {
  walletKeystore.assertUnlockedWallet(owned);
  need(typeof input === 'string' && input.startsWith(BASE + '/') && init?.method === 'POST' && typeof init.body === 'string');
  const path = input.slice(BASE.length), body = JSON.parse(init.body); need(body.asset === 'wow');
  let value: unknown;
  if (path === '/wallet/lws/unspent_outs') { queries++; value = { asset: 'wow', outputs: [fixture.output], per_byte_fee: 1, fee_mask: 1, fork_version: 16 }; }
  else if (path === '/wallet/lws/random_outs') { queries++; value = { asset: 'wow', amount_outs: [{ amount: '0', outputs: fixture.decoys }] }; }
  else {
   need(path === '/wallet/lws/submit_tx' && posts === 0 && typeof body.tx_hex === 'string');
   const parsed = JSON.parse(monero.parseTx(body.tx_hex)); need(parsed.success === true && parsed.data.inputs === 1 && parsed.data.outputs === 2 && parsed.data.version === 2);
   posts++; value = { ok: true };
  }
  const result = new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
  Object.defineProperty(result, 'url', { value: input }); return result;
 };
 return { wallet32: owned.fingerprint, sourceAddress: owned.addresses.wow, storageMode, realChromeStorage: true, realIndexedDB: true,
  realWebLocks: true, walletArtifact: walletWasmArtifactDigest(), syntheticChain: true, financialActivation: false };
}
async function operate(review: ControlledSendReview) {
 const owned = wallet; need(owned); walletKeystore.assertUnlockedWallet(owned);
 const binding = (globalThis as unknown as Record<string, (raw: string) => Promise<unknown>>)[FUNDING_BRIDGE_NAME]; need(typeof binding === 'function');
 const result = await send(owned, { fromAssetId: 'wow', amountAtomic: 100000000000n, toAddress: owned.addresses.wow, feeRateSatPerVb: 1.1, sweep: false },
  new Set(), { mode: 'durable-required', review, sink: browserFundingSink(binding) });
 return { ok: result.ok, txid: result.ok ? result.txid : null, feeAtoms: result.ok ? result.feeAtomic?.toString() : null,
  posts, queries, storageMode, syntheticChain: true, financialActivation: false };
}
Object.assign(globalThis, { controlledFundingFixture: Object.freeze({ bootstrap, operate, async lock() { await walletKeystore.lock(); wallet = undefined; api.setAccessToken(null); } }) });
