import { canonicalJson } from '@smirk/core/internal/wallet-authority';
import type { SmirkApi, GrinChainProvider, WizardState } from '@smirk/core';
import type { BoundedReadOptions } from '@smirk/core/internal/wallet-authority';
/**
 * Grin scan and Slatepack helpers for the wallet-owned exchange controller.
 *
 * Initial transcripts are sealed before delivery. The UI receives public
 * summaries and session locators, while signing contexts and approved inputs
 * remain in the wallet-scoped exchange store. The controller owns selection,
 * response consumption, exact reply caching and submission intent.
 *
 * Scans use a view credential. The lightweight wallet service retains scan
 * state; it does not receive spend keys. Local pending input holds survive
 * uncertain submission and are released only by a permitted local cancellation
 * or affirmative scan settlement. Child indices never rewind.
 */

import { grinExtendedKey, grinLegacyExtendedKey, grinSlatepackAddress, type GrinKeySource } from './session-signing';
import {
  api,
  ChromeLocalStorage,
  chainProviders,
  createdGrinScanSelection,
  loadGrinScanCapabilities,
  pricedGrinScan,
  grinRestoreSelection,
  type RestoreContext,
  GrinPendingOverlay,
  type CapabilitiesApi,
  type GrinPending,
  type GrinPendingStore,
  type GrinScanOutput,
  type SlatepackChannels,
  type UnlockedWallet,
  type GrinCreatedOrigin,
} from '@smirk/core';
import { readCreatedGrinOrigin } from './created-grin-origin';
import { GrinSessionRefusal } from '@smirk/core/internal/wallet-authority';
import { assertGrinController, type GrinSessionController } from './grin-session-controller';
import type { GrinSessionRef, GrinSessionSummary } from '@smirk/core/internal/wallet-authority';
import { grin as wasmGrin } from '@smirk/wasm';
import { recordGrinTx, updateGrinTxStatus } from './grin-tx-journal';
import type {
  GrinCreateInvoiceResult,
  GrinCreateSendTxResult,
  GrinUnspentOutput,
} from '@smirk/wasm';

/** Universal invoice paste obtains a retained selected-input quote before Confirm. */
export async function prepareGrinInvoiceWizard(controller: GrinSessionController, armored: string, restoreContext?: RestoreContext): Promise<WizardState> {
  assertGrinController(controller);
  const quote = await controller.quoteInvoice({ armored, ...(restoreContext ? { restoreContext } : {}) });
  return { step: 1, startedAt: Date.now(), fields: { armoredIncoming: armored, inspectedAmount: quote.amount,
    inspectedFee: quote.fee, inspectedSlateId: quote.sessionRef.slateId, sessionRef: quote.sessionRef, quoteId: quote.quoteId } };
}

/** Open only a summary already loaded by the original owner's controller. */
export function grinRecoveryTarget(saved: GrinSessionSummary): { id: string; route: string; wizard: WizardState } {
  const atoms = BigInt(saved.amount), amountText = `${atoms / 1_000_000_000n}.${(atoms % 1_000_000_000n).toString().padStart(9, '0')}`;
  const id = saved.role === 'initiator' ? (saved.flow === 'send' ? 'send' : 'grin-request')
    : (saved.flow === 'send' ? 'grin-paste-incoming' : 'grin-pay-invoice');
  const fields = saved.role === 'initiator' && saved.flow === 'send'
    ? { fromAssetId: 'grin', amountText, toAddress: saved.counterparty?.slatepackAddress ?? saved.counterparty?.pubkeyHex ?? saved.counterparty?.userId ?? 'Saved counterparty',
      grinSessionRef: saved.sessionRef, grinSlateId: saved.sessionRef.slateId, grinArmoredOutgoing: saved.armored, grinPhase: saved.phase,
      ...(saved.phase === 'legacy_preserved' ? { grinLegacyPreserved: true } : {}) }
    : { sessionRef: saved.sessionRef, phase: saved.phase, amountText, armoredIncoming: '',
      ...(saved.phase === 'reply_committed' || saved.role === 'initiator' ? { armoredOutgoing: saved.armored } : {}),
      inspectedAmount: saved.amount, inspectedFee: saved.fee, inspectedSlateId: saved.sessionRef.slateId,
      ...(saved.counterparty?.relayId ? { relayId: saved.counterparty.relayId } : {}),
      ...(saved.quoteId ? { quoteId: saved.quoteId } : {}),
      ...(saved.phase === 'legacy_preserved' ? { grinLegacyPreserved: true } : {}) };
  return { id, route: saved.role === 'initiator' ? (saved.flow === 'send' ? 'home/send/asset/grin' : 'home/receive/grin-request')
    : saved.flow === 'send' ? 'home/receive/grin-incoming' : 'home/inbox/pay-invoice',
    wizard: { startedAt: Date.now(), step: saved.role === 'initiator' && saved.flow === 'send' ? 3
      : saved.role === 'responder' && saved.flow === 'invoice' && saved.phase === 'reply_committed' ? 2 : 1, fields } };
}

/** Grin coinbase maturity: coinbase outputs are unspendable for 1440 blocks. */
const GRIN_COINBASE_MATURITY = 1440;

/**
 * Child-index search span for `identifyOutput`. Scan returns no derivation path,
 * so we search `0..=(persistedNextChildIndex + span)` for each output. Generous
 * enough to cover a fresh-load wallet whose counter hasn't been seeded yet;
 * grin's UTXO set is small so the cost is bounded. Identify runs only at
 * send/receive time, never on a plain balance refresh.
 */
const GRIN_IDENTIFY_SEARCH_SPAN = 2000;

/**
 * Parse a Grin output identifier (`key_id`) into the canonical Smirk spend path.
 *
 * grin-lws recovers `key_id` by rewinding the output's rangeproof, which
 * cryptographically binds the commitment to its value and derivation path, so a
 * `key_id` it returns is already verified server-side. We use it to skip the
 * client-side `identifyOutput` search entirely.
 *
 * A Grin identifier is 17 bytes: a 1-byte depth followed by four big-endian u32
 * path elements. We accept ONLY the exact depth-4 `[0, 0, n, 0]` layout every
 * Smirk output uses, returning `[0, 0, n, 0]`. Anything else (wrong length,
 * non-canonical shape, unparseable) returns null, so the caller falls back to
 * the verified `identifyOutput` search that covers the full candidate matrix.
 * The spendable child index is `path[2]`, NOT the trailing `n_child`. A wrong
 * path can only yield an invalid (node-rejected) tx, never a fund loss.
 */
function parseGrinCanonicalKeyId(
  keyId: string,
): [number, number, number, number] | null {
  if (!/^[0-9a-fA-F]{34}$/.test(keyId)) return null;
  const u32 = (byteOffset: number) => parseInt(keyId.slice(byteOffset * 2, byteOffset * 2 + 8), 16);
  const depth = parseInt(keyId.slice(0, 2), 16);
  const p0 = u32(1);
  const p1 = u32(5);
  const p2 = u32(9);
  const p3 = u32(13);
  // Only the canonical depth-4 [0,0,n,0] layout; defer anything else to the
  // verified identify search.
  if (depth !== 4 || p0 !== 0 || p1 !== 0 || p3 !== 0) return null;
  return [0, 0, p2, 0];
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Derive the canonical (grin-wallet/Grim-compatible) slatepack address
 * from a mnemonic, via wasm. This is the ONLY correct address for Grin
 * signing/encryption: `wallet.addresses.grin` (computed at unlock
 * time by `@smirk/core`'s `deriveGrinKey`) uses a Smirk-custom
 * `SHA256(master || "smirk:grin:v1")` derivation that does NOT match
 * what `slatepack_address_secret` produces. Mixing them means the
 * sender encrypts to one pubkey and the receiver decrypts with a
 * different one: age throws "No matching keys found".
 *
 * Requires wasm to already be initialized (call `ensureWasmInit()`
 * upstream).
 */
export function canonicalGrinSlatepackAddress(mnemonic: GrinKeySource): string {
  return grinSlatepackAddress(mnemonic);
}

/**
 * Compute the wallet's Grin `rewind_hash` (view-only credential) from the
 * mnemonic. This is the only secret handed to `POST /wallet/grin/scan`; it lets
 * the backend recognize this wallet's outputs without spend authority. Requires
 * wasm to be initialized.
 */
export function grinRewindHashFromMnemonic(mnemonic: GrinKeySource): string {
  const extKeyHex = (
    JSON.parse(grinExtendedKey(mnemonic)) as { extended_private_key_hex: string }
  ).extended_private_key_hex;
  return wasmGrin.rewindHash(extKeyHex);
}

/**
 * Wrap a dearmor failure so the resulting Error.message carries enough
 * information to debug in the UI (without forcing the user to open
 * DevTools). Also fires a structured console.error.
 *
 * Triggered most often by:
 *  - Unicode lookalike periods (U+FF0E '．' or U+2024 '‧') in the
 *    armored payload: input passes the eye-test but no ASCII 0x2E byte
 *    is present.
 *  - Silently empty / wrong-typed `armored` from a stale wizard slot.
 *  - Relay-side encoding / quoting that mangled the payload in transit.
 */
function augmentDearmorError(_error: unknown, _armored: string): Error {
  return new Error('The slatepack could not be decoded. Its contents were preserved.');
}


// ============================================================================
// Scan-based spendable resolver (replaces the custodial output store)
// ============================================================================

/** Dependencies for a scan-based spendable resolution. */
export interface GrinScanAuthority { client: SmirkApi; provider: GrinChainProvider; readOptions: BoundedReadOptions }

export interface GrinScanDeps {
  authority?: GrinScanAuthority;
  wallet?: UnlockedWallet;
  /** Runs on the complete validated priced scan, before any filtering/cache removal. */
  onValidatedScan?: (outputs: readonly GrinScanOutput[]) => Promise<readonly string[]>;
  restoreContext?: RestoreContext | undefined;
  /** Mnemonic: derives ext keys for `identifyOutput`. Never logged. */
  mnemonic: GrinKeySource;
  /** View-only credential for the scan (see {@link grinRewindHashFromMnemonic}). */
  rewindHash: string;
  /** Client pending overlay: excludes just-spent inputs + owns the child index. */
  overlay: GrinPendingOverlay;
  /**
   * Where the restore policy that prices the scan comes from. Defaults to the
   * shared backend client, the same one `chainProviders` scans through.
   * Injectable for tests.
   */
  api?: CapabilitiesApi | undefined;
}

/** Spendable inputs resolved from scan, each with its recovered BIP32 path. */
export interface GrinSpendable {
  outputs: GrinUnspentOutput[];
  /**
   * The child-index counter value AFTER seeding from scan: informational only.
   * Do NOT derive a new output's path from this: a read-here / bump-later pair
   * races (two concurrent flows read the same value → duplicate commitment → fund
   * loss). Mint flows MUST call `overlay.reserveNextChildIndex()` to atomically
   * read-and-increment instead.
   */
  nextChildIndex: number;
}

/**
 * Resolve currently-spendable Grin inputs from a fresh scan.
 *
 * 1. chain tip, then the PRICED scan (source of truth): the same depth and
 *    restore proof-of-work as the balance read, via core's `pricedGrinScan`.
 * 2. reconcile the overlay against the scan (clear settled entries first).
 * 3. keep MATURE outputs (coinbase ≥1440 confs; regular past lock_height) that
 *    are NOT in the overlay's pending-spent set (just-broadcast, not yet mined).
 * 4. recover each output's path: prefer grin-lws's `key_id` (skips the search),
 *    else fall back to the `identifyOutput` search. DROP (warn) any output whose
 *    path can't be recovered (never feed a wrong path to the send builder: it
 *    silently yields a bad blind and an invalid tx).
 * 5. seed the child-index counter to max(CLIENT-VERIFIED path[2]) + 1 so a new
 *    output never reuses an index (reuse = duplicate commitment = fund loss).
 *    Only `identifyOutput`-verified indices seed it; a raw `key_id` index is
 *    trusted for spending but never moves the counter (see the seed note below).
 */
/** Observation-only read; it never selects inputs, signs or mutates the pending overlay. */
export async function captureGrinScan(deps: GrinScanDeps): Promise<{ scanned: GrinScanOutput[]; tip: number }> {
  // The scan must be priced exactly like the balance read. A bare
  // `grin.scan({ rewindHash })` lets the backend assume its deepest scan, which
  // a priced operator refuses ("this restore depth requires a 9-bit
  // proof-of-work nonce"), and that refused every Grin send, tip and claim in
  // v0.3.0 while the balance read fine. Resolve the policy by awaiting the
  // cached capabilities, never a synchronous peek, and refuse rather than send
  // a scan we cannot price.
  deps.authority?.readOptions.assertCurrent?.();
  const route = deps.authority?.client ?? api;
  const client = deps.authority?.client ?? deps.api ?? api;
  const wallet = deps.wallet;
  let createdOrigin: GrinCreatedOrigin | undefined;
  if (!deps.restoreContext && wallet) {
    const { storage, walletKeystore } = await import('./singletons');
    createdOrigin = await readCreatedGrinOrigin(storage, route, wallet.fingerprint, deps.rewindHash,
      deps.authority?.readOptions.assertCurrent ?? (() => walletKeystore.assertUnlockedWallet(wallet)));
  }
  const caps = await loadGrinScanCapabilities(client, deps.authority?.readOptions);
  deps.authority?.readOptions.assertCurrent?.();
  if (!caps) {
    throw new Error(
      "Failed to scan Grin outputs: this backend's restore policy (GET /capabilities) " +
        'could not be loaded, so the scan cannot be priced; check the connection and try again',
    );
  }
  const selection = deps.restoreContext ? grinRestoreSelection(deps.restoreContext, client, deps.rewindHash)
    : createdOrigin ? createdGrinScanSelection(createdOrigin, caps) : undefined;
  const { scan: scanRes, height: heightRes } = await pricedGrinScan(
    deps.authority?.provider ?? chainProviders.grin(),
    deps.rewindHash,
    caps.restore ?? {},
    selection,
    deps.authority?.readOptions,
  );
  deps.authority?.readOptions.assertCurrent?.();
  if (scanRes.error || !scanRes.data) {
    throw new Error(`Failed to scan Grin outputs: ${scanRes.error ?? 'network error'}`);
  }
  const scanned: GrinScanOutput[] = scanRes.data.outputs;
  if (!Array.isArray(scanned) || scanned.length > 4096) throw new GrinSessionRefusal('arguments');
  const observed = new Set<string>();
  for (const output of scanned) {
    if (!/^[0-9a-f]{66}$/.test(output.commit) || observed.has(output.commit)
      || !Number.isSafeInteger(output.value) || output.value <= 0
      || !Number.isSafeInteger(output.height) || output.height < 0
      || !Number.isSafeInteger(output.lock_height) || output.lock_height < 0)
      throw new GrinSessionRefusal('arguments');
    observed.add(output.commit);
  }
  return { scanned, tip: heightRes.data?.height ?? 0 };
}

export async function resolveGrinSpendable(deps: GrinScanDeps): Promise<GrinSpendable> {
  const { scanned, tip } = await captureGrinScan(deps);
  const retiredSlateIds = await deps.onValidatedScan?.(scanned) ?? [];
  deps.authority?.readOptions.assertCurrent?.();

  // Only affirmative output observations settle a journal row. Removing an
  // expired output-only display entry does not establish settlement.
  const settledSlateIds = await deps.overlay.reconcile(scanned);
  deps.authority?.readOptions.assertCurrent?.();
  for (const slateId of new Set([...settledSlateIds, ...retiredSlateIds])) {
    void updateGrinTxStatus(slateId, 'finalized').catch(() => undefined);
  }
  const pendingSpent = await deps.overlay.selectablePendingSpent();
  deps.authority?.readOptions.assertCurrent?.();

  const selectable = scanned.filter((o) => {
    const spendableHeight = o.is_coinbase
      ? o.height + GRIN_COINBASE_MATURITY
      : Math.max(o.height, o.lock_height);
    const mature = o.height > 0 && tip >= spendableHeight;
    return mature && !pendingSpent.has(o.commit);
  });

  const extKeyHex = (
    JSON.parse(grinExtendedKey(deps.mnemonic)) as { extended_private_key_hex: string }
  ).extended_private_key_hex;
  const legacyExtKeyHex = grinLegacyExtendedKey(deps.mnemonic);

  const persisted = await deps.overlay.nextChildIndex();
  deps.authority?.readOptions.assertCurrent?.();
  const maxN = persisted + GRIN_IDENTIFY_SEARCH_SPAN;

  const outputs: GrinUnspentOutput[] = [];
  // ONLY indices we cryptographically verified client-side may seed the
  // money-critical child-index counter. `wasmGrin.identifyOutput` re-derives the
  // output's blinding factor and checks that it reproduces `o.commit`, so an
  // index it returns is bound to the rangeproof/commitment. A raw `key_id` index
  // is NOT verified here (grin-lws asserts the rangeproof rewind server-side, but
  // a hostile/buggy LWS could report a wrong index), so it must never move the
  // counter: see the residual-trust note on the seed below.
  const verifiedIndices: number[] = [];
  const selectableCommits = new Set(selectable.map(output => output.commit));
  for (const o of scanned) {
    // SPEND PATH: prefer grin-lws's recovered `key_id`. When it is the canonical
    // Smirk shape we spend directly and skip the O(span) identify search. Fall
    // back to the client-side verified search when the scan carried no usable
    // key_id (the grin-wallet fallback path, or a non-canonical identifier).
    const fromKeyId = o.key_id ? parseGrinCanonicalKeyId(o.key_id) : null;
    let path = fromKeyId && wasmGrin.verifyOutput(extKeyHex, legacyExtKeyHex,
      { path: fromKeyId, amount: o.value, commitment_hex: o.commit, is_coinbase: o.is_coinbase }) ? fromKeyId : null;
    if (!path) path = wasmGrin.identifyOutput(extKeyHex, legacyExtKeyHex, o.commit, BigInt(o.value), maxN);
    if (path) verifiedIndices.push(path[2]);
    if (!path) {
      console.warn(
        '[grin-spend] could not identify derivation path for output; dropping from selection:',
        o.commit,
      );
      continue;
    }
    if (selectableCommits.has(o.commit)) outputs.push({ path, amount: o.value, commitment_hex: o.commit, is_coinbase: o.is_coinbase });
  }

  // Only locally verified ownership can advance the restored counter.
  if (verifiedIndices.length > 0) {
    await deps.overlay.seedNextChildIndex(Math.max(...verifiedIndices) + 1);
  deps.authority?.readOptions.assertCurrent?.();
  }
  const nextChildIndex = await deps.overlay.nextChildIndex();
  deps.authority?.readOptions.assertCurrent?.();
  return { outputs, nextChildIndex };
}

/** Build a {@link GrinSendInputResolver} bound to a scan context. */
export function makeGrinResolver(deps: GrinScanDeps): GrinSendInputResolver {
  return { fetchSpendable: (authority) => resolveGrinSpendable({ ...deps, ...(authority ? { authority } : {}) }) };
}

/** Validate a supplied destination before authorization or reserving send state.
 * Absence allows explicit manual/Nostr delivery; malformed supplied input never does. */
export function validateGrinRecipientAddress(address?: string): string | undefined {
  if (address === undefined) return undefined;
  if (typeof address !== 'string' || !address.trim()) throw new GrinSessionRefusal('arguments');
  const captured = address.trim();
  wasmGrin.slatepackAddressToPubkeyHex(captured);
  return captured;
}


/**
 * Pack a slate JSON into the canonical armored slatepack envelope:
 * what users copy/paste and what we transmit over the backend relay
 * for external-wallet interop.
 *
 * Two modes:
 *
 *   - **Encrypted** (when `recipientSlatepackAddress` is provided): age-
 *     encrypt to the recipient's ed25519 pubkey via
 *     `slatepackPackEncrypted`. Backend relay (and any other observer)
 *     stores only ciphertext. Recipient decrypts with their slatepack
 *     secret. grin-wallet / Grim / v0.2.4 + v0.3 all handle this mode.
 *   - **Plain** (no recipient): falls back to plaintext for clipboard
 *     handoff to a recipient whose address we don't know yet (e.g. the
 *     I1 we just generated for an invoice).
 *
 * Pipeline (encrypted): slate JSON → compact binary → age-encrypt to
 * recipient → SlatepackBin mode=1 → ASCII armor.
 * Pipeline (plain): slate JSON → compact binary → SlatepackBin mode=0
 * → ASCII armor.
 */

export function armorSlate(
  slateJson: string,
  senderSlatepackAddress?: string,
  recipientSlatepackAddress?: string,
): string {
  const recipient = validateGrinRecipientAddress(recipientSlatepackAddress);
  const binHex = wasmGrin.slateV4ToBinHex(slateJson);
  // slatepackPackEncrypted / slatepackPackPlain are one-call helpers that
  // already return the BEGINSLATEPACK…ENDSLATEPACK armored string. Do not
  // wrap them with `slatepackArmor`: that re-armor pass tries to
  // hex-decode "BEGINSLATEPACK…" and dies with "invalid payload_hex:
  // Invalid character 'G' at position 2".
  if (recipient !== undefined) {
    const recipientPubkeyHex = wasmGrin.slatepackAddressToPubkeyHex(
      recipient,
    );
    return wasmGrin.slatepackPackEncrypted(
      binHex,
      senderSlatepackAddress ?? null,
      recipientPubkeyHex,
    );
  }
  return wasmGrin.slatepackPackPlain(binHex, senderSlatepackAddress ?? null);
}

/**
 * Inverse of `armorSlate`: takes a BEGINSLATEPACK…ENDSLATEPACK
 * string and returns the slate JSON. Throws on malformed input.
 *
 * Accepts both plaintext and encrypted slatepacks. For encrypted
 * payloads the caller must pass `secretKeyHex` (the receiver's
 * slatepack ed25519 secret seed, from `slatepackAddressSecret`); pass
 * `undefined` for plain-only decode.
 */
export function dearmorSlate(armored: string, secretKeyHex?: string): string {
  // slatepackUnpack[WithSecret] take an ASCII-armored slatepack and do
  // dearmor + bin-decode internally. Calling slatepackDearmor first and
  // passing the resulting hex to them double-dearmors: the second
  // dearmor sees the hex (no period byte) and throws "no header
  // terminator '.' found".
  let unpackedJson: string;
  try {
    unpackedJson = secretKeyHex
      ? wasmGrin.slatepackUnpackWithSecret(armored, secretKeyHex)
      : wasmGrin.slatepackUnpack(armored);
  } catch (e) {
    throw augmentDearmorError(e, armored);
  }
  const unpacked = JSON.parse(unpackedJson) as { payload_hex: string };
  return wasmGrin.slateV4FromBinHex(unpacked.payload_hex);
}

/**
 * Inspect a slatepack-armored slate without consuming wallet state.
 * Returns the parsed slate state code so the UI can route based on
 * `S1` / `S2` / `I1` / `I2` (sender vs receiver flow direction).
 *
 * `secretKeyHex` is required to decrypt encrypted slatepacks (the
 * default mode v0.3 emits when recipient address is known); pass
 * undefined to inspect plain slatepacks only.
 */
export interface InspectedSlatepack {
  /** Slate state: "S1" | "S2" | "S3" | "I1" | "I2" | "I3" | "NA". */
  sta: string;
  /** Slate UUID. */
  id: string;
  amount: number;
  fee: number;
  slate_json: string;
}

export function inspectSlatepack(armored: string, secretKeyHex?: string): InspectedSlatepack {
  const slateJson = dearmorSlate(armored, secretKeyHex);
  const parsed = JSON.parse(slateJson) as {
    sta: string;
    id: string;
    amt?: number | string;
    fee?: number | string;
  };
  return {
    sta: parsed.sta,
    id: parsed.id,
    amount: typeof parsed.amt === 'string' ? Number(parsed.amt) : parsed.amt ?? 0,
    fee: typeof parsed.fee === 'string' ? Number(parsed.fee) : parsed.fee ?? 0,
    slate_json: slateJson,
  };
}

/**
 * Like `dearmorSlate` but also returns the slatepack's `sender`
 * field (the originator's bech32 slatepack address, when present).
 * Receiver-side flows use this to encrypt the response back to the
 * sender without the user having to type the address again.
 */
export function dearmorSlateAndSender(
  armored: string,
  secretKeyHex?: string,
): { slate_json: string; sender: string | null } {
  // Same as dearmorSlate: pass armored directly; slatepackUnpack*
  // dearmors internally, so the previous pre-dearmor was a
  // double-decode that threw "no header terminator '.' found".
  let unpackedJson: string;
  try {
    unpackedJson = secretKeyHex
      ? wasmGrin.slatepackUnpackWithSecret(armored, secretKeyHex)
      : wasmGrin.slatepackUnpack(armored);
  } catch (e) {
    throw augmentDearmorError(e, armored);
  }
  const unpacked = JSON.parse(unpackedJson) as {
    payload_hex: string;
    sender?: string | null;
  };
  return {
    slate_json: wasmGrin.slateV4FromBinHex(unpacked.payload_hex),
    sender: unpacked.sender ?? null,
  };
}

// ============================================================================
// Fee math
// ============================================================================

/**
 * Grin minimum acceptable fee.
 *
 * Matches `grin_core::global::DEFAULT_ACCEPT_FEE_BASE` (= 500_000
 * nanogrin per weight unit) × the per-component weight formula in
 * `grin_core::core::transaction::TransactionBody::weight`:
 *
 * ```
 * weight = inputs * 1 + outputs * 21 + kernels * 3
 * fee    = weight * 500_000
 * ```
 *
 * For a typical 1-input 2-output 1-kernel send: weight = 46, fee = 23_000_000
 * nanogrin (0.023 GRIN). The v0.2.4 extension uses the same numbers.
 * Do not substitute `BASE_FEE × max(1, 4·out − in + kern)`: it yields
 * 8M nanogrin, which the node rejects with
 * `Failed to update pool: Low fee transaction 8000000`.
 *
 * Used for greedy input selection: iterate, recompute fee per
 * candidate input set, stop when sum(inputs) ≥ amount + fee.
 */
const GRIN_FEE_BASE = 500_000;
const GRIN_INPUT_WEIGHT = 1;
const GRIN_OUTPUT_WEIGHT = 21;
const GRIN_KERNEL_WEIGHT = 3;

export function calcGrinFee(numInputs: number, numOutputs: number, numKernels: number): number {
  const weight =
    numInputs * GRIN_INPUT_WEIGHT +
    numOutputs * GRIN_OUTPUT_WEIGHT +
    Math.max(1, numKernels) * GRIN_KERNEL_WEIGHT;
  return weight * GRIN_FEE_BASE;
}

/**
 * Decide the Grin fee and whether a change output is produced, for a send of
 * `amount` from selected inputs totalling `total` (`numInputs` of them).
 *
 * The builder derives `change = total - (amount + fee)` and emits a change output
 * iff that is > 0, so the fee we pick MUST be consistent with the output count we
 * intend, or the built tx carries the wrong fee for its weight:
 *   - surplus above the 2-output fee is positive  -> change output; fee = fee(2 out)
 *   - otherwise -> NO change output; fee = total - amount, which folds a
 *     sub-change-cost surplus (or an exact match) into the fee. That is always
 *     >= the 1-output minimum, so the node never rejects it as a low fee, and it
 *     never underfunds the inputs the way bumping back to the 2-output fee did.
 *
 * Caller must guarantee `total >= amount + calcGrinFee(numInputs, 1, 1)`.
 */
export function resolveGrinFee(
  total: number,
  amount: number,
  numInputs: number,
): { fee: number; hasChange: boolean } {
  const fee2 = calcGrinFee(numInputs, 2, 1);
  if (total - amount - fee2 > 0) {
    return { fee: fee2, hasChange: true };
  }
  return { fee: total - amount, hasChange: false };
}

// ============================================================================
// Send flow (sender-initiated S1 → S2 → S3)
// ============================================================================

/**
 * Resolves currently-spendable Grin inputs (scan-based). Each output already
 * carries its recovered BIP32 `path`; `nextChildIndex` is the counter for a new
 * change/receive output. Build one with {@link makeGrinResolver}.
 */
export interface GrinSendInputResolver {
  fetchSpendable: (authority?: GrinScanAuthority) => Promise<GrinSpendable>;
}

export type GrinSendInitResult = GrinSessionSummary;

/** Build and retain S1 under the captured owner before delivery or display. */
export async function startGrinSend(args: {
  memo?: string;
  controller: GrinSessionController;
  /** Bound by production callers to the exact unlocked session. */
  assertSession?: () => void;
  mnemonic: GrinKeySource;
  senderSlatepackAddress: string;
  /** Recipient slatepack address (encrypts the S1 to them). Omit for manual
   *  plain-armored delivery to a recipient whose address isn't known up front. */
  recipientSlatepackAddress?: string;
  /** Backend-relay recipient (same-instance user_id). */
  recipientUserId?: string;
  /** Nostr recipient (x-only pubkey hex): the Goblin-interoperable default. */
  recipientPubkeyHex?: string;
  /** Both send transports, built by the caller (`buildSlatepackChannels`). */
  channels: SlatepackChannels;
  amount: number;
  restoreContext?: RestoreContext;
  /** Client pending overlay: reserves the spent inputs + change index at build. */
}): Promise<GrinSendInitResult> {
  assertGrinController(args.controller); args.controller.assertSource(args.mnemonic);
  const recipientSlatepackAddress = validateGrinRecipientAddress(args.recipientSlatepackAddress);
  const delivery = await args.controller.captureSendChannel({ ...args, ...(recipientSlatepackAddress !== undefined ? { recipientSlatepackAddress } : {}) });
  const built = await args.controller.withSelection(async () => {

  // 1. Derive both v3 and legacy ext keys. JS-side; never logged. The
  //    orchestrator tries v3 first per input, falls back to legacy on
  //    commitment mismatch; lets v0.3 spend outputs created by pre-2026-05
  //    v0.2.x wallets. Sunset 2026-11-15.
  const extKeyJson = grinExtendedKey(args.mnemonic);
  const extKey = JSON.parse(extKeyJson) as { extended_private_key_hex: string };
  const extKeyHex = extKey.extended_private_key_hex;
  const legacyExtKeyHex = grinLegacyExtendedKey(args.mnemonic);

  // 2. Pick inputs via greedy + fee iteration. Grin fee depends on input
  //    count, so loop until stable.
  const spendable = await args.controller.fetchSpendable(args.restoreContext);
  if (spendable.outputs.length === 0) {
    throw new Error('No spendable Grin outputs');
  }
  // Sort largest-first for fewest-inputs selection.
  const sorted = [...spendable.outputs].sort((a, b) => b.amount - a.amount);
  let selected: typeof sorted = [];
  let total = 0;
  let fee = 0;
  let estimatedInputs = 1;
  const MAX_ITER = 10;
  for (let i = 0; i < MAX_ITER; i++) {
    // Assume 2 outputs (recipient + change), 1 kernel.
    fee = calcGrinFee(estimatedInputs, 2, 1);
    const target = args.amount + fee;
    selected = [];
    total = 0;
    for (const out of sorted) {
      selected.push(out);
      total += out.amount;
      if (!Number.isSafeInteger(total)) throw new GrinSessionRefusal('arguments');
      if (total >= target) break;
    }
    if (total < target) {
      // Could be sweep: recompute with 1 output (no change).
      const noChangeFee = calcGrinFee(selected.length, 1, 1);
      if (total >= args.amount + noChangeFee) {
        fee = noChangeFee;
        break;
      }
      throw new Error(
        `Insufficient funds: have ${total / 1e9} GRIN, need ${target / 1e9} GRIN (amount + fee)`,
      );
    }
    if (selected.length === estimatedInputs) break;
    estimatedInputs = selected.length;
  }

  // Pick a fee consistent with what the builder will actually emit: a change output
  // only when the surplus exceeds the 2-output fee, otherwise fold the surplus into
  // the fee (single output). Toggling change on/off with a mismatched fee used to
  // produce node-rejected "Low fee" or spurious "insufficient inputs" sends within a
  // ~0.0105-GRIN window near an exact-balance spend.
  fee = resolveGrinFee(total, args.amount, selected.length).fee;

  // 3. Inputs already carry their identified path (from the scan resolver).
  const inputs: GrinUnspentOutput[] = selected;

  // 3b. ATOMICALLY reserve the change index BEFORE the build (the builder needs
  //     the change_path up front, before we know whether a change output is
  //     actually produced). Reserving here, rather than reading spendable's
  //     counter and bumping after, closes the race where two concurrent mint
  //     flows read the same index and mint duplicate (unspendable) commitments.
  //     If this send turns out to have no change, the reserved index is simply
  //     skipped (harmless; the counter never re-hands a value).
  const changeIndex = await grinOverlay.reserveNextChildIndex();

  // 4. Build S1 slate via wasm orchestrator.
  args.controller.assertCurrent();
  const sendResult: GrinCreateSendTxResult = wasmGrin.createSendTransaction({
    extended_private_key_hex: extKeyHex,
    legacy_extended_private_key_hex: legacyExtKeyHex,
    inputs,
    amount: args.amount,
    fee,
    kernel_kind: 'plain',
    change_path: childIndexToPath(changeIndex),
    // Per-slate random kernel offset for kernel-linkability privacy.
    kernel_offset_hex: wasmGrin.randomSecretNonce(),
    kernel_nonce_hex: wasmGrin.randomSecretNonce(),
    bp_rewind_nonce_hex: wasmGrin.randomSecretNonce(),
    bp_private_nonce_hex: wasmGrin.randomSecretNonce(),
  });



  // 4b. Reserve the selected inputs + the change index in the overlay AT BUILD
  //     TIME (before delivery), matching the invoice/receive flows. This is
  //     money-critical: without it a concurrent send/invoice/receive could
  //     re-select the same inputs (double-spend reject) or re-derive the same
  //     change index (duplicate commitment → unspendable → fund loss), because
  //     the overlay wasn't updated until broadcast. The entry starts NOT
  //     broadcast; processGrinS2 flips it, cancelGrinSend frees it while still
  //     before partial signing, or affirmative scan observations settle the hold.
  await grinOverlay.addPending(sendResult.slate_id, {
    spentCommits: inputs.map((i) => i.commitment_hex),
    ...(sendResult.change_output
      ? {
          change: {
            commit: sendResult.change_output.commitment_hex,
            value: sendResult.change_output.amount,
          },
        }
      : {}),
  });
  // The change index was already reserved atomically at step 3b: do NOT bump
  // again here or it would double-advance and skip an index.

  // 5. Deliver over the unified channel seam. Encrypt the S1 to the recipient's
  //    slatepack address when known; else armor plain (gift-wrap / manual still
  //    interoperable). NO backend bookkeeping: the overlay is recorded at
  //    broadcast (processGrinS2).
  const armored = armorSlate(
    sendResult.slate_json,
    args.senderSlatepackAddress,
    // A transport identity cannot override the destination's encryption key.
    recipientSlatepackAddress,
  );

  const sessionRef = await args.controller.retainInitial('send', {
    slateJson: sendResult.slate_json, contextJson: sendResult.sender_context_json, armored,
    inputsJson: JSON.stringify(inputs), ownOutputJson: JSON.stringify(sendResult.change_output ?? null),
    counterparty: delivery.counterparty,
  });
  args.controller.assertCurrent();
  return { sessionRef, armored, slateId: sendResult.slate_id };
  });
  const exposed = await args.controller.expose(built.sessionRef);
  const recipient = {
    ...(args.recipientPubkeyHex ? { pubkeyHex: args.recipientPubkeyHex } : {}),
    ...(args.recipientUserId ? { userId: args.recipientUserId } : {}),
  };
  if (delivery.channel) {
    const channel = delivery.channel;
    args.controller.assertCurrent();
    try {
      await channel.deliver({ slateId: built.slateId, slatepack: built.armored, amountNanogrin: args.amount,
        ...(recipient.pubkeyHex && args.memo ? { memo: args.memo } : {}),
        ...(recipient.pubkeyHex ? { recipientPubkeyHex: recipient.pubkeyHex } : {}),
        ...(recipient.userId ? { recipientUserId: recipient.userId } : {}) }, args.controller.transportOptions());
    } catch { /* Manual fallback exposes the same already sealed original. */ }
    args.controller.assertCurrent();
  }
  void recordGrinTx({ slateId: built.slateId, direction: 'send', amountNanogrin: args.amount,
    fee: exposed.fee, status: 'pending', createdAt: Date.now() }).catch(() => undefined);
  return exposed;
}

export interface GrinSendBroadcastResult {
  /** Slate id: Grin's analog of a txid for wallet bookkeeping. */
  slate_id: string;
  /** On-chain kernel commitment: what block explorers index. */
  kernel_excess_hex: string;
}

/** Continue an existing sealed exchange; callers supply no private finalizer state. */
export async function processGrinS2(args: { controller: GrinSessionController; sessionRef: GrinSessionRef; s2: string }): Promise<GrinSessionSummary> {
  assertGrinController(args.controller);
  return await args.controller.finalize({ sessionRef: args.sessionRef, response: args.s2 });
}
export async function cancelGrinSend(args: { controller: GrinSessionController; sessionRef: GrinSessionRef }): Promise<void> {
  assertGrinController(args.controller);
  await args.controller.cancelBeforeExposure(args.sessionRef);
}

// ============================================================================
// Invoice flow (receiver-initiated I1 → I2 → I3)
// ============================================================================

export type GrinInvoiceInitResult = GrinSessionSummary;

export async function startGrinInvoice(args: {
  controller: GrinSessionController;
  /** Bound by production callers to the exact unlocked session. */
  assertSession?: () => void;
  mnemonic: GrinKeySource;
  receiverSlatepackAddress: string;
  amount: number;
  /** Receiver picks the fee in the invoice; sender accepts or rejects. */
  fee: number;
  restoreContext?: RestoreContext;
}): Promise<GrinInvoiceInitResult> {
  assertGrinController(args.controller); args.controller.assertSource(args.mnemonic);
  const sessionRef = await args.controller.withSelection(async () => {

  const extKey = JSON.parse(grinExtendedKey(args.mnemonic)) as {
    extended_private_key_hex: string;
  };
  await args.controller.fetchSpendable(args.restoreContext);

  // ATOMICALLY reserve the receiver's output index so it can never be reused
  // (reuse = duplicate commitment = fund loss), even if this invoice is
  // abandoned. Reserving in one persisted step (rather than read-now / bump-later)
  // closes the race where a concurrent mint flow reads the same index. But do NOT
  // record the incoming value as pending here: WE created this invoice and nobody
  // has committed to pay it yet, so counting it would inflate the headline pending
  // balance on speculation. The incoming only becomes genuinely in-flight once the
  // payer returns I2 and we finalize + broadcast (processGrinI2).
  const outputIndex = await grinOverlay.reserveNextChildIndex();

  args.controller.assertCurrent();
  const invoice: GrinCreateInvoiceResult = wasmGrin.createInvoice({
    extended_private_key_hex: extKey.extended_private_key_hex,
    amount: args.amount,
    fee: args.fee,
    kernel_kind: 'plain',
    output_path: childIndexToPath(outputIndex),
    kernel_offset_hex: wasmGrin.randomSecretNonce(),
    receiver_kernel_nonce_hex: wasmGrin.randomSecretNonce(),
    bp_rewind_nonce_hex: wasmGrin.randomSecretNonce(),
    bp_private_nonce_hex: wasmGrin.randomSecretNonce(),
  });

    const armored = armorSlate(invoice.slate_json, args.receiverSlatepackAddress);
    return await args.controller.retainInitial('invoice', { slateJson: invoice.slate_json,
      contextJson: invoice.receiver_context_json, armored, inputsJson: '[]', ownOutputJson: JSON.stringify(invoice.output) });
  });
  return await args.controller.expose(sessionRef);
}

export type GrinInvoiceSignedResult = GrinSessionSummary;
export async function signGrinInvoice(args: { controller: GrinSessionController; sessionRef: GrinSessionRef; quoteId: string; approvedFee: number }): Promise<GrinSessionSummary> {
  assertGrinController(args.controller);
  return await args.controller.answerInvoice(args);
}
export async function processGrinI2(args: { controller: GrinSessionController; sessionRef: GrinSessionRef; i2: string }): Promise<GrinSessionSummary> {
  assertGrinController(args.controller);
  return await args.controller.finalize({ sessionRef: args.sessionRef, response: args.i2 });
}
export type GrinSignS1Result = GrinSessionSummary;
export async function signIncomingGrinSlate(args: { controller: GrinSessionController; s1Armored: string; restoreContext?: RestoreContext }): Promise<GrinSessionSummary> {
  assertGrinController(args.controller);
  return await args.controller.answerSend({ armored: args.s1Armored, ...(args.restoreContext ? { restoreContext: args.restoreContext } : {}) });
}

// ============================================================================
// Helpers: path packing
// ============================================================================

function childIndexToPath(nChild: number): [number, number, number, number] {
  return [0, 0, nChild, 0];
}

// ============================================================================
// Pending overlay store adapter (chrome.storage.local)
// ============================================================================

const GRIN_PENDING_STORAGE_KEY = 'grin_pending_v1';

/**
 * A {@link GrinPendingStore} backed by `chrome.storage.local`. Keeps
 * `@smirk/core` platform-agnostic (no `chrome.*` there); the extension wires
 * this adapter and injects the resulting {@link GrinPendingOverlay}.
 */
export function createChromeGrinPendingStore(): GrinPendingStore {
  const host = () => new ChromeLocalStorage();
  const owner = (): string => {
    if (!overlayFingerprint || !/^[0-9a-f]{64}$/.test(overlayFingerprint)) throw new GrinSessionRefusal('wallet_identity');
    return overlayFingerprint;
  };
  const current = (fingerprint: string) => { if (owner() !== fingerprint) throw new GrinSessionRefusal('wallet_changed'); };
  const keyFor = (fingerprint: string) => `${GRIN_PENDING_STORAGE_KEY}:${fingerprint}`;
  const validated = (value: unknown, fingerprint: string): GrinPending => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new GrinSessionRefusal('schema');
    const raw = value as GrinPending & { fingerprint?: string };
    if (raw.fingerprint !== fingerprint || !Number.isSafeInteger(raw.nextChildIndex) || raw.nextChildIndex < 0
      || raw.nextChildIndex > 0xffffffff || !raw.entries || typeof raw.entries !== 'object' || Array.isArray(raw.entries))
      throw new GrinSessionRefusal('schema');
    for (const entry of Object.values(raw.entries)) {
      if (!entry || !Array.isArray(entry.spentCommits) || entry.spentCommits.some(commit => typeof commit !== 'string' || !/^[0-9a-f]{66}$/.test(commit))
        || !Number.isSafeInteger(entry.broadcastAt) || entry.broadcastAt < 0
        || (entry.broadcast !== undefined && typeof entry.broadcast !== 'boolean')) throw new GrinSessionRefusal('schema');
      for (const output of [entry.change, entry.incoming]) if (output && (!/^[0-9a-f]{66}$/.test(output.commit)
        || !Number.isSafeInteger(output.value) || output.value < 0)) throw new GrinSessionRefusal('schema');
    }
    return structuredClone({ entries: raw.entries, nextChildIndex: raw.nextChildIndex });
  };
  return {
    get key() { return keyFor(owner()); },
    async withExclusive<T>(operation: () => Promise<T>): Promise<T> {
      const fingerprint = owner();
      if (!globalThis.navigator?.locks) throw new GrinSessionRefusal('unsupported');
      return await navigator.locks.request(`smirk:GRIN:mainnet:pending:${fingerprint}`, { mode: 'exclusive' }, async () => {
        current(fingerprint); const result = await operation(); current(fingerprint); return result;
      });
    },
    async load(): Promise<GrinPending> {
      const fingerprint = owner(), storage = host();
      const present = await storage.readPresence(keyFor(fingerprint)); current(fingerprint);
      if (present.present) return validated(present.value, fingerprint);
      const legacy = await storage.readPresence(GRIN_PENDING_STORAGE_KEY); current(fingerprint);
      if (!legacy.present) return { entries: {}, nextChildIndex: 0 };
      // Unknown or foreign unscoped state is preserved. Absence is never inferred from it.
      // The first coordinated mutation writes the verified legacy state into
      // its namespace. Read-only callers never race a migration write.
      return validated(legacy.value, fingerprint);
    },
    async save(value: GrinPending): Promise<void> {
      const fingerprint = owner(), storage = host(), stored = { ...structuredClone(value), fingerprint };
      validated(stored, fingerprint);
      await storage.set(keyFor(fingerprint), stored); current(fingerprint);
      const readback = await storage.readPresence(keyFor(fingerprint)); current(fingerprint);
      if (!readback.present) throw new GrinSessionRefusal('outcome_unknown');
      validated(readback.value, fingerprint);
      if (canonicalJson(readback.value) !== canonicalJson(stored)) throw new GrinSessionRefusal('outcome_unknown');
    },
  };
}

/**
 * Which wallet the pending overlay currently belongs to. Set on unlock; see the
 * ownership check in `load` above.
 */
let overlayFingerprint: string | null = null;

/** Assert the local adapter still belongs to the captured actual wallet. */
export function assertGrinOverlayScope(fingerprint: string): void {
  if (overlayFingerprint !== fingerprint) throw new GrinSessionRefusal('wallet_changed');
}

/** Bind the pending overlay to a wallet. Call on unlock, `null` on lock. */
export function setGrinOverlayScope(fingerprint: string | null): void {
  overlayFingerprint = fingerprint;
}

/** Drop the pending overlay outright. Used when a wallet is forgotten. */
export async function clearGrinOverlay(): Promise<void> {
  // Wallet destruction does not authorize deleting unresolved exchanges or their holds.
}

/** Fixed wallet-scoped host used by every normal Grin authoring entry. */
export const grinOverlay = new GrinPendingOverlay(createChromeGrinPendingStore());
