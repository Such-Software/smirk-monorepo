/** Fundless component proof only. Synthetic wallet/outputs, no live backend. */
import { api } from '@smirk/core';
import { generateMnemonicPhrase } from '../../core/src/hd';
import { initializeWithArtifactDigest, monero, walletWasmArtifactDigest } from '@smirk/wasm';
import { ed25519 } from '@noble/curves/ed25519';
import { keccak_256 } from '@noble/hashes/sha3';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { storage, walletKeystore } from '../../extension/src/popup/singletons';
import { OPERATION_POLICY_KEY } from '../../extension/src/popup/operation-auth';
import { send } from '../../extension/src/popup/send-handler';
import { WalletKeystore, type UnlockedWallet } from '@smirk/core';
import { WowLedgerRefusal } from '../../core/src/payments/wow-spend-ledger-record';
import { browserFundingSink, FUNDING_BRIDGE_NAME } from '../../../scripts/lib/controlled-browser-funding-wire';
import { createInputAssessmentGuard, fundingTransport } from '../../../scripts/lib/controlled-funding-network';
import { fundingBridgeCanonical } from '../../../scripts/lib/controlled-browser-funding-wire';
import type { ControlledSendReview } from '../../core/src/payments/send-broadcast-checkpoint';
// The fixed production route is exercised only through the in-memory fake below.
// The owning Chromium context blocks all HTTP/WebSocket egress.
const BASE = 'https://api.smirk.cash/api/v1';
let syntheticFetch: typeof fetch, fictional: ReturnType<typeof fictionalInputs>;
const digest = (value: unknown) => bytesToHex(sha256(new TextEncoder().encode(fundingBridgeCanonical(value))));
let wallet: UnlockedWallet | undefined, posts = 0, queries = 0, storageMode: string | undefined, fictionalWire: string | undefined;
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
async function bootstrap(input: { password: string; create: boolean; expectedWallet32?: string; allowMissingWow?: boolean }) {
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
 let admission: Awaited<ReturnType<WalletKeystore['beginWowSpend']>>|undefined;
 try { admission=await WalletKeystore.wowSpendGateFor(owned).enter(owned); storageMode=admission.mode; need(storageMode==='legacy'); }
 catch(error) { if(input.allowMissingWow && error instanceof WowLedgerRefusal && error.cause==='ledger_enrollment_required') storageMode='missing'; else throw error; }
 finally { await admission?.close(); }
 const fixture = fictionalInputs(owned); fictional = fixture;
 syntheticFetch = async (input, init) => {
  walletKeystore.assertUnlockedWallet(owned);
  need(typeof input === 'string' && input.startsWith(BASE + '/') && init?.method === 'POST' && typeof init.body === 'string');
  const path = input.slice(BASE.length), body = JSON.parse(init.body); need(body.asset === 'wow');
  let value: unknown;
  if (path === '/wallet/lws/unspent_outs') { queries++; value = { asset: 'wow', outputs: [fixture.output], per_byte_fee: 1, fee_mask: 1, fork_version: 16 }; }
  else if (path === '/wallet/lws/random_outs') { queries++; value = { asset: 'wow', amount_outs: [{ amount: '0', outputs: fixture.decoys }] }; }
  else {
   need(path === '/wallet/lws/submit_tx' && posts === 0 && typeof body.tx_hex === 'string');
   const parsed = JSON.parse(monero.parseTx(body.tx_hex)); need(parsed.success === true && parsed.data.inputs === 1 && parsed.data.outputs === 2 && parsed.data.version === 2);
   fictionalWire=body.tx_hex;posts++; value = { ok: true };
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
 const now = Date.now(), output = fictional.output;
 const operation = { review, asset: 'wow' as const, sourceAddress: owned.addresses.wow, destination: owned.addresses.wow, amountAtomic: '100000000000', maxSourceFeeAtomic: '1000000' };
 const scope = { policy: { operations: [operation], walletFingerprint: owned.fingerprint }, reviewedAt: now, validUntil: review.validUntil, backendAdmission: { receiptSha256: 'a'.repeat(64) } };
 const assessment = { schema: 1, kind: 'smirk-existing-account-funding-assessment', wallet: 'alice', checkedAt: now, reviewSha256: 'b'.repeat(64), sourceSha256: 'c'.repeat(64), backendReceiptSha256: scope.backendAdmission.receiptSha256, walletFingerprint: owned.fingerprint, network: 'mainnet', fundingAuthority: false,
  wow: { asset: 'WOW', sourceAddress: owned.addresses.wow, planning: { targetAtomic: operation.amountAtomic, feeEstimateOnly: true }, fundingAuthority: false, blockchainHeight: 200,
   candidateInputs: [{ txid: output.tx_hash, index: output.index, globalIndex: output.global_index, amountAtomic: output.amount, height: output.height, subaddress: output.subaddr_index, unlockTime: 0, observedInputSha256: digest(output), maturity: 'explicit-block-unlock-and-age4' }],
   observedInventory: [{ txid: output.tx_hash, index: output.index, observedInputSha256: digest(output), candidacy: 'candidate' }], feeParameters: { perByteAtomic: '1', maskAtomic: '1', forkVersion: 16 } } };
 const inputGuard = createInputAssessmentGuard(assessment, scope);
 const controller = new AbortController(), transport = fundingTransport(syntheticFetch, [operation], performance.now() + 60000, controller.signal, inputGuard);
 const priorFetch = globalThis.fetch; globalThis.fetch = transport.fetch;
 let result; try { result = await send(owned, { fromAssetId: 'wow', amountAtomic: 100000000000n, toAddress: owned.addresses.wow, feeRateSatPerVb: 1.1, sweep: false },
  new Set(), { mode: 'durable-required', review, sink: transport.wrapSink(browserFundingSink(binding)) });
 } finally { controller.abort(); transport.close(); globalThis.fetch = priorFetch; }
 let vector: {wireHex:string;transaction32:string;keyImages32:string[]}|null=null;
 if(result.ok&&fictionalWire){
  const image=JSON.parse(monero.deriveOutputKeyImage(bytesToHex(owned.keys.wow.privateViewKey),bytesToHex(owned.keys.wow.privateSpendKey),output.tx_pub_key,output.index,output.public_key,0,0));
  need(image.success===true&&typeof image.data==='string'&&/^[0-9a-f]{64}$/.test(image.data));
  vector={wireHex:fictionalWire,transaction32:result.txid,keyImages32:[image.data]};
 }
 return { ok: result.ok, txid: result.ok ? result.txid : null, feeAtoms: result.ok ? result.feeAtomic?.toString() : null,
  posts, queries, storageMode, vector, sharedAssessmentAndWirePermit: true, syntheticChain: true, financialActivation: false };
}
Object.assign(globalThis, { controlledFundingFixture: Object.freeze({ bootstrap, operate, async lock() { await walletKeystore.lock(); wallet = undefined; api.setAccessToken(null); } }) });
