/** Actual controller/WASM fixture. Wallet roots and signing contexts remain in a fresh extension profile. */
import { initialize, grin } from '@smirk/wasm';
import { api, generateMnemonicPhrase, requireNostrKeySource, deriveNostrIdentity, writeBackendConfig } from '@smirk/core';
import { BackendRelayChannel, NostrGiftwrapChannel } from '@smirk/core';
import { walletKeystore, storage } from '../../extension/src/popup/singletons';
import { ensureSessionSecrets, grinKeySource, grinExtendedKey, grinSlatepackAddress, grinSlatepackSecret } from '../../extension/src/popup/session-signing';
import { grinOverlay, grinRewindHashFromMnemonic, armorSlate, dearmorSlateAndSender } from '../../extension/src/popup/grin-flows';
import { GrinSessionController } from '../../extension/src/popup/grin-session-controller';
import { GrinSessionStore } from '@smirk/core/internal/wallet-authority';
import type { GrinSessionRef } from '@smirk/core/internal/wallet-authority';
import { chainProviders } from '@smirk/core';
import { SmirkGrinProvider } from '@smirk/core';

let controller: GrinSessionController, password = '', selectedBackend = '', phase = 'not_started';
let wallet: NonNullable<ReturnType<typeof walletKeystore.getUnlocked>>;
const counts = { finalizeSend: 0, finalizeInvoice: 0, signSend: 0, signInvoice: 0 };
const originals = { finalizeSend: grin.finalizeSendSlate, finalizeInvoice: grin.finalizeInvoice,
  signSend: grin.signIncomingSendSlate, signInvoice: grin.signInvoice };
grinPlaceholder();
function grinPlaceholder() {
  grin.finalizeSendSlate = (...args) => { counts.finalizeSend++; return originals.finalizeSend(...args); };
  grin.finalizeInvoice = (...args) => { counts.finalizeInvoice++; return originals.finalizeInvoice(...args); };
  grin.signIncomingSendSlate = (...args) => { counts.signSend++; return originals.signSend(...args); };
  grin.signInvoice = (...args) => { counts.signInvoice++; return originals.signInvoice(...args); };
}
const nonce = () => grin.randomSecretNonce();
const source = () => grinKeySource(wallet);
const refused = async () => { throw new Error('Manual fixture attempted an unused relay'); };
function channels() {
  return { backend: new BackendRelayChannel({ grin: api, userId: 'synthetic-local-user' }),
    nostr: new NostrGiftwrapChannel({ identity: deriveNostrIdentity(requireNostrKeySource(wallet)),
      publish: refused, query: refused, outboundRelays: refused, inboxRelays: refused }) };
}
function check(value: unknown): asserts value { if (!value) throw new Error('Grin ceremony property failed'); }
async function boot(backend: string, resumePassword?: string) {
  phase = 'wasm_load';
  await initialize(await (await fetch(chrome.runtime.getURL('smirk_wasm_bg.wasm'))).arrayBuffer());
  phase = 'backend_selection';
  selectedBackend = backend; api.setBaseUrl(backend); api.setWalletApiStyle('namespaced');
  await writeBackendConfig(storage, { url: backend, apiStyle: 'namespaced', chosenAt: Date.now() });
  phase = 'wallet_unlock';
  password = resumePassword ?? Array.from(crypto.getRandomValues(new Uint8Array(32)), value => value.toString(16).padStart(2, '0')).join('');
  wallet = resumePassword ? await walletKeystore.unlock(password) : await walletKeystore.createWallet({ mnemonic: generateMnemonicPhrase(), password });
  phase = 'session_keys';
  await ensureSessionSecrets(wallet);
  phase = 'synthetic_input';
  if (!resumePassword) {
  const ext = JSON.parse(grinExtendedKey(source())) as { extended_private_key_hex: string };
  // This synthetic output has never existed on a chain.
  const seeded = grin.createInvoice({ extended_private_key_hex: ext.extended_private_key_hex,
    amount: 100_000_000_000, fee: 0, kernel_kind: 'plain', output_path: [0, 0, 0, 0],
    kernel_offset_hex: nonce(), receiver_kernel_nonce_hex: nonce(), bp_rewind_nonce_hex: nonce(), bp_private_nonce_hex: nonce() });
  const seed = await fetch(backend + '/fixture/seed', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rewindHash: grinRewindHashFromMnemonic(source()), output: seeded.output }) });
  check(seed.ok);
  }
  phase = 'controller_open';
  controller = await GrinSessionController.open({ keystore: walletKeystore, wallet });
  return { ready: true, address: grinSlatepackAddress(source()) };
}
async function startSend(address: string) { return await controller.startSend({ amount: 100_000_000, recipientSlatepackAddress: address, channels: channels() }); }
async function startInvoice() { return await controller.startInvoice({ amount: 100_000_000, fee: 0 }); }
async function answerSend(armored: string) { return await controller.answerSend({ armored }); }
async function answerBackendSend(armored: string) {
  const input = JSON.parse(dearmorSlateAndSender(armored, grinSlatepackSecret(source())).slate_json) as { id: string };
  return await controller.answerSend({ armored, relayId: input.id, localUserId: 'synthetic-local-user' });
}
async function deliverCachedReply(sessionRef: GrinSessionRef) { await controller.deliverCachedReply(sessionRef); return true; }
async function reopenReplyOnBackend(sessionRef: GrinSessionRef, backend: string, expected: string) {
  await walletKeystore.lock(); await controller.close();
  selectedBackend = backend; api.setBaseUrl(backend); api.setWalletApiStyle('namespaced');
  await writeBackendConfig(storage, { url: backend, apiStyle: 'namespaced', chosenAt: Date.now() });
  wallet = await walletKeystore.unlock(password);
  controller = await GrinSessionController.open({ keystore: walletKeystore, wallet });
  const before = counts.signSend, retained = await controller.resume(sessionRef);
  let refused = false; try { await controller.deliverCachedReply(sessionRef); } catch { refused = true; }
  return { refused, manualUnchanged: retained.armored === expected, noNewSigning: counts.signSend === before };
}

async function quoteInvoice(armored: string) { return await controller.quoteInvoice({ armored }); }
async function answerInvoice(sessionRef: GrinSessionRef, quoteId: string, fee: number) { return await controller.answerInvoice({ sessionRef, quoteId, approvedFee: fee }); }
async function finalize(sessionRef: GrinSessionRef, response: string) { return await controller.finalize({ sessionRef, response }); }
let pendingFinalization: Promise<{ refused: boolean }> | undefined;
function beginFinalize(sessionRef: GrinSessionRef, response: string) {
  pendingFinalization = finalize(sessionRef, response).then(() => ({ refused: false }), () => ({ refused: true }));
  return true;
}
async function finishFinalization() { return await pendingFinalization; }

async function reopen(sessionRef: GrinSessionRef) {
  await walletKeystore.lock(); await controller.close(); wallet = await walletKeystore.unlock(password);
  controller = await GrinSessionController.open({ keystore: walletKeystore, wallet });
  const result = await controller.resume(sessionRef);
  return { phase: result.phase, count: counts.finalizeSend + counts.finalizeInvoice };
}
async function retry(sessionRef: GrinSessionRef) { return await controller.retryExact(sessionRef); }
async function cachedSend(armored: string, expected: string) {
  const before = counts.signSend, result = await answerSend(armored);
  return { same: result.armored === expected, noNewSigning: counts.signSend === before };
}
async function cachedInvoice(sessionRef: GrinSessionRef, quoteId: string, fee: number, expected: string) {
  const before = counts.signInvoice, result = await answerInvoice(sessionRef, quoteId, fee);
  return { same: result.armored === expected, noNewSigning: counts.signInvoice === before };
}
async function alternativeSend(armored: string) {
  const original = dearmorSlateAndSender(armored, grinSlatepackSecret(source()));
  const ext = JSON.parse(grinExtendedKey(source())) as { extended_private_key_hex: string };
  const index = await grinOverlay.reserveNextChildIndex();
  const reply = grin.signIncomingSendSlate({ extended_private_key_hex: ext.extended_private_key_hex,
    s1_slate_json: original.slate_json, output_path: [0, 0, index, 0], receiver_kernel_nonce_hex: nonce(),
    bp_rewind_nonce_hex: nonce(), bp_private_nonce_hex: nonce() });
  return armorSlate(reply.slate_json, grinSlatepackAddress(source()), original.sender ?? undefined);
}
async function race(sessionRef: GrinSessionRef, first: string, second: string) {
  const inspection = new GrinSessionStore(await walletKeystore.captureGrinSessionCodec(wallet));
  try {
    const record = await inspection.read(sessionRef);
    for (const armored of [first, second]) {
      const decoded = dearmorSlateAndSender(armored, grinSlatepackSecret(source())).slate_json;
      const canonical = grin.prepareFinalizeSend({ s2_slate_json: decoded, sender_context_json: record.original.contextJson,
        sender_inputs: JSON.parse(record.original.inputsJson),
        ...(record.original.ownOutputJson === 'null' ? {} : { change_output: JSON.parse(record.original.ownOutputJson) }) });
      check(typeof canonical === 'string');
    }
  } finally { await inspection.close(); }
  const before = counts.finalizeSend;
  const results = await Promise.allSettled([finalize(sessionRef, first), finalize(sessionRef, second)]);
  return { bothValidated: true, oneSucceeded: results.filter(result => result.status === 'fulfilled').length === 1,
    oneRefused: results.filter(result => result.status === 'rejected').length === 1,
    oneOwnSignature: counts.finalizeSend - before === 1 };
}
async function holds() { return { retained: (await grinOverlay.selectablePendingSpent()).size > 0 }; }
async function changeBackend(sessionRef: GrinSessionRef) {
  api.setBaseUrl(selectedBackend + '/changed'); api.setBaseUrl(selectedBackend);
  let refused = false; try { await controller.resume(sessionRef); } catch { refused = true; }
  return { refused };
}
async function changeProvider(sessionRef: GrinSessionRef) {
  const original = chainProviders.grin();
  chainProviders.setGrin(new SmirkGrinProvider(api)); chainProviders.setGrin(original);
  let refused = false; try { await controller.resume(sessionRef); } catch { refused = true; }
  return { refused };
}
let holdWritePaused = false;
function pauseInvoiceHold(armored: string) {
  const prior = grinOverlay.addPending;
  grinOverlay.addPending = async (..._args: Parameters<typeof prior>) => {
    holdWritePaused = true;
    // The profile is terminated after the actual sealed preparation commits.
    await new Promise<void>(() => {});
  };
  void controller.quoteInvoice({ armored }).catch(() => {});
  return true;
}
async function noNewInputReuse(address: string) {
  const prepared = (await controller.listSummaries()).some(row => row.phase === 'responder_prepared');
  let refused = false;
  try { await startSend(address); }
  catch (error) { refused = error instanceof Error && error.message.startsWith('No spendable Grin outputs'); }
  return { prepared, refused, noReplySignature: counts.signInvoice === 0 };
}
let pendingSend: Promise<boolean> | undefined;
function beginSend(address: string) {
  pendingSend = startSend(address).then(() => false, () => true);
  return true;
}
async function finishSend() { return { refused: await pendingSend }; }
function changeRouteOnly() { api.setBaseUrl(selectedBackend + '/changed'); api.setBaseUrl(selectedBackend); return true; }
// Observation fixtures replace only the loopback UTXO response; no chain confirmation is claimed.
const observationSnapshots = new Map<string, string>();
async function seedExpectedOwnOutput(sessionRef: GrinSessionRef) {
  const inspection = new GrinSessionStore(await walletKeystore.captureGrinSessionCodec(wallet));
  try {
    const record = await inspection.read(sessionRef);
    check(record.phase === 'submitted' && record.signed && !record.reservationRetirement);
    const own = JSON.parse(record.original.ownOutputJson);
    check(own && typeof own.commitment_hex === 'string');
    observationSnapshots.set(sessionRef.slateId, JSON.stringify({ ...record, revision: 0 }));
    const response = await fetch(selectedBackend + '/fixture/seed', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rewindHash: grinRewindHashFromMnemonic(source()), output: own }) });
    check(response.ok); return true;
  } finally { await inspection.close(); }
}
async function inspectObservation(sessionRef: GrinSessionRef) {
  const inspection = new GrinSessionStore(await walletKeystore.captureGrinSessionCodec(wallet));
  try {
    const record = await inspection.read(sessionRef);
    const { reservationRetirement, ...retained } = record;
    const active = await inspection.listSelectionHolds();
    const pending = await grinOverlay.load();
    return { retired: !!reservationRetirement, phase: record.phase,
      artifactsUnchanged: observationSnapshots.get(sessionRef.slateId) === JSON.stringify({ ...retained, revision: 0 }),
      activeHold: active.some(entry => entry.sessionRef.slateId === sessionRef.slateId),
      cacheHold: Object.hasOwn(pending.entries, sessionRef.slateId) };
  } finally { await inspection.close(); }
}
async function observeReservation(sessionRef: GrinSessionRef) {
  await controller.observeReservation(sessionRef); return await inspectObservation(sessionRef);
}
let pendingObservation: Promise<{ refused: boolean }> | undefined;
function beginObservation(sessionRef: GrinSessionRef) {
  pendingObservation = controller.observeReservation(sessionRef).then(() => ({ refused: false }), () => ({ refused: true }));
  return true;
}
async function finishObservation() { return await pendingObservation; }
async function noPrivateWizardFields() {
  const all = await chrome.storage.local.get(null);
  const blocked = new Set(['receiverContextJson', 'grinSenderContextJson', 'grinSenderInputsJson', 'grinChangeOutputJson']);
  function contains(value: unknown): boolean {
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, child]) => blocked.has(key) || contains(child));
  }
  return { absent: !contains(all) };
}
Object.assign(globalThis, { grinCeremonyFixture: { currentPhase: () => phase, boot, startSend, startInvoice, answerSend, answerBackendSend, deliverCachedReply, reopenReplyOnBackend, quoteInvoice,
  answerInvoice, finalize, beginFinalize, finishFinalization, reopen, retry, cachedSend, cachedInvoice, alternativeSend, race, holds, changeBackend,
  seedExpectedOwnOutput, observeReservation, beginObservation, finishObservation, inspectObservation,
  noPrivateWizardFields, pauseInvoiceHold, noNewInputReuse, holdWritePaused: () => holdWritePaused, changeProvider, beginSend, finishSend, changeRouteOnly, handoffForRestart: () => password, signingCounts: () => ({ ...counts }) } });
