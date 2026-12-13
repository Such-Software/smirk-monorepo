/**
 * @smirk/wasm: TypeScript bindings for the smirk-wasm WASM crypto bundle.
 *
 * This package re-exports every function from the wasm-bindgen output of
 * `crates/smirk-wasm`, organized into namespaces by chain. The underlying
 * WASM bundle is built by `make wasm` (or `make wasm-node` for the
 * Node-target variant); this package depends on the browser-target build
 * at `crates/smirk-wasm/pkg/`.
 *
 * Consumers must initialize once, through {@link initialize} or the fixed
 * {@link initializeWithArtifactDigest} byte path, before using crypto functions. In a browser, no arguments are needed:
 *
 * ```ts
 * import { initialize, grin } from '@smirk/wasm';
 * await initialize();
 * const addr = grin.slatepackAddress(mnemonic, 0, 'mainnet');
 * ```
 *
 * In a non-browser environment (Node, Deno, mobile WebView with restricted
 * fetch), pass the WASM bytes explicitly:
 *
 * ```ts
 * import { initialize, grin } from '@smirk/wasm';
 * import wasmBytes from '@smirk/wasm/pkg/smirk_wasm_bg.wasm';
 * await initialize(wasmBytes);
 * ```
 */

// `--target no-modules` output: an IIFE that binds `wasm_bindgen` at the
// top level. The build script (Makefile + crates/smirk-wasm/build.sh)
// appends `export { wasm_bindgen };` so we can import it as ESM. Calling
// `wasm_bindgen({ module_or_path })` loads/instantiates the WASM and
// attaches every exported function to the `wasm_bindgen` function object.
// We use `wasm_bindgen` itself as our `wasm.*` lookup target.
// @ts-expect-error:  generated file has no type declarations for the
//                    no-modules export shim. The .d.ts only documents the
//                    `--target web` shape.
import { wasm_bindgen } from '../../../crates/smirk-wasm/pkg/smirk_wasm.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const wasm = wasm_bindgen as any;

/** Public code input bound, shared with the fixed local-asset reader. */
export const MAX_WALLET_WASM_ARTIFACT_BYTES = 16 * 1024 * 1024;
export type WalletWasmArtifactDigest = Readonly<{ schema: 1; state: 'ready'; digest32: string; byteLength: number }>
  | Readonly<{ schema: 1; state: 'unknown'; cause: 'uninitialized' | 'untracked-initialization' | 'observer-unavailable' | 'module-changed' }>;
type ModuleIdentity = Readonly<{ module: WebAssembly.Module | undefined; generation: bigint; ready: boolean }>;
type PinnedArtifact = Readonly<{ module: WebAssembly.Module; generation: bigint;
  report: Readonly<{ schema: 1; state: 'ready'; digest32: string; byteLength: number }> }>;
let initialized = false;
let initialization: Promise<void> | undefined;
let pinnedArtifact: PinnedArtifact | undefined;
const unknown = (cause: Extract<WalletWasmArtifactDigest, { state: 'unknown' }>['cause']): WalletWasmArtifactDigest =>
  Object.freeze({ schema: 1, state: 'unknown', cause });

/** The generated source-owned observer never returns instance exports or memory. */
function moduleIdentity(): ModuleIdentity | undefined {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(wasm_bindgen, '__smirkReadInitializedModule');
    if (!descriptor || !('value' in descriptor) || typeof descriptor.value !== 'function'
      || descriptor.configurable !== false || descriptor.writable !== false) return undefined;
    const value: unknown = descriptor.value();
    if (!value || typeof value !== 'object' || !Object.isFrozen(value)) return undefined;
    const fields = Object.getOwnPropertyDescriptors(value);
    if (Reflect.ownKeys(value).length !== 3 || ['module', 'generation', 'ready'].some(key => !fields[key] || !('value' in fields[key]!))) return undefined;
    const module = fields.module!.value as unknown, generation = fields.generation!.value as unknown, ready = fields.ready!.value as unknown;
    if ((module !== undefined && !(module instanceof WebAssembly.Module)) || typeof generation !== 'bigint' || generation < 0n
      || typeof ready !== 'boolean' || (ready && (!(module instanceof WebAssembly.Module) || generation === 0n))) return undefined;
    return { module: module as WebAssembly.Module | undefined, generation, ready };
  } catch { return undefined; }
}

/** Readonly actual-module observation. Public metadata is not source, release or funding authority. */
export function walletWasmArtifactDigest(): WalletWasmArtifactDigest {
  if (arguments.length !== 0) throw new Error('Wallet WASM provenance getter accepts no arguments.');
  const actual = moduleIdentity();
  if (pinnedArtifact) {
    return actual?.ready && actual.module === pinnedArtifact.module && actual.generation === pinnedArtifact.generation
      ? pinnedArtifact.report : unknown('module-changed');
  }
  if (!actual) return unknown('observer-unavailable');
  return unknown(actual.ready ? 'untracked-initialization' : 'uninitialized');
}

/** Join an existing initializer without creating or upgrading module provenance. */
export function joinExistingWalletWasmInitialization(): Promise<void> | undefined {
  if (arguments.length !== 0) throw new Error('Wallet WASM initialization join accepts no arguments.');
  if (initialization) return initialization;
  if (initialized || moduleIdentity()?.ready) return Promise.resolve();
  return undefined;
}

function copyArtifactBytes(input: BufferSource): ArrayBuffer {
  try {
    const view = input instanceof ArrayBuffer ? new Uint8Array(input)
      : ArrayBuffer.isView(input) && input.buffer instanceof ArrayBuffer
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : undefined;
    if (!view || view.byteLength < 8 || view.byteLength > MAX_WALLET_WASM_ARTIFACT_BYTES)
      throw new Error('arguments');
    const bytes = new Uint8Array(view.byteLength); bytes.set(view);
    if (![0, 97, 115, 109, 1, 0, 0, 0].every((byte, n) => bytes[n] === byte)) throw new Error('arguments');
    return bytes.buffer;
  } catch { throw new Error('Wallet WASM artifact input refused.'); }
}

/** Publish ownership before invoking even a potentially reentrant input or generated loader. */
function initializeOnce(prepare: () => () => Promise<void>): Promise<void> {
  if (initialized) return Promise.resolve();
  if (initialization) return initialization;
  let resolve!: () => void, reject!: (error: unknown) => void;
  const pending = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  initialization = pending;
  let work: () => Promise<void>;
  try { work = prepare(); }
  catch (error) { initialization = undefined; reject(error); return pending; }
  void Promise.resolve().then(work).then(() => {
    initialized = true; initialization = undefined; resolve();
  }, error => { initialization = undefined; reject(error); });
  return pending;
}

/** Legacy optional input behavior remains untracked; subsequent/in-flight calls join the first owner. */
export function initialize(moduleOrPath?: BufferSource | URL | string): Promise<void> {
  return initializeOnce(() => async () => {
    await wasm_bindgen(moduleOrPath ? { module_or_path: moduleOrPath } : undefined);
  });
}

/** Explicit byte tracking only. It never adopts a prior legacy/raw module from later equal bytes. */
export function initializeWithArtifactDigest(input: BufferSource): Promise<void> {
  return initializeOnce(() => {
    const before = moduleIdentity();
    if (before && before.generation > 0n) {
      // Existing raw initialization owns the module. The provided input is ignored, never hashed.
      return async () => { await wasm_bindgen(); };
    }
    // Own the exact view slice synchronously, before any returned Promise or compiler work.
    const bytes = copyArtifactBytes(input);
    return async () => {
      if (!before) {
        // Older generated glue remains usable, but it cannot establish provenance.
        await wasm_bindgen({ module_or_path: bytes }); return;
      }
      let digest: ArrayBuffer, module: WebAssembly.Module;
      try { [digest, module] = await Promise.all([crypto.subtle.digest('SHA-256', bytes), WebAssembly.compile(bytes)]); }
      catch { throw new Error('Wallet WASM artifact compilation refused.'); }
      const admitting = moduleIdentity();
      await wasm_bindgen({ module_or_path: module });
      const actual = moduleIdentity();
      if (admitting && admitting.generation === 0n && !admitting.ready
        && actual?.ready && actual.module === module && actual.generation === 1n) {
        const digest32 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        pinnedArtifact = Object.freeze({ module, generation: actual.generation,
          report: Object.freeze({ schema: 1, state: 'ready', digest32, byteLength: bytes.byteLength }) });
      }
      // Raw concurrent callers are unsupported and can still instantiate. Their later finalize
      // changes the generation, so the pure getter can never credit this receipt afterward.
    };
  });
}

// =============================================================================
// Generic
// =============================================================================

/** Sanity check: returns "smirk-wasm ready" if the bundle is loaded. */
export const test = (): string => wasm.test();

/** Bundle version + build tag (e.g. `"0.1.0-wow25"`). */
export const version = (): string => wasm.version();

/** grin-ext crate version. Useful for runtime sanity-check assertions. */
export const grinExtVersion = (): string => wasm.grin_ext_version();

// =============================================================================
// Monero / Wownero
// =============================================================================

export class FeeLimitedWalletApiError extends Error {}
/** This checks API compatibility only; reviewed artifact evidence owns activation. */
export function feeLimitedMoneroOperations(module: Record<string, unknown>) {
  return {
    quoteTransaction(paramsJson:string):string {
      if(typeof module.quote_transaction!=='function')throw new FeeLimitedWalletApiError('This wallet library cannot quote an exact fee. Update before sending.');
      return module.quote_transaction(paramsJson);
    },
    signTransaction(paramsJson:string):string {
      if(typeof module.quote_transaction!=='function'||typeof module.sign_transaction!=='function')throw new FeeLimitedWalletApiError('This wallet library cannot enforce an approved fee. Update before sending.');
      const params=JSON.parse(paramsJson);
      if(typeof params.max_fee!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(params.max_fee)||BigInt(params.max_fee)>0xffff_ffff_ffff_ffffn)throw new FeeLimitedWalletApiError('The exact approved maximum fee is required.');
      return module.sign_transaction(paramsJson);
    },
  };
}
const feeLimitedMonero=feeLimitedMoneroOperations(wasm);
export const monero = {
  validateAddress: (address: string): string => wasm.validate_address(address),
  parseTx: (hexData: string): string => wasm.parse_tx(hexData),
  estimateFee: (
    numInputs: number,
    numOutputs: number,
    feePerByte: bigint,
    feeMask: bigint,
  ): string => wasm.estimate_fee(numInputs, numOutputs, feePerByte, feeMask),
  /**
   * Build and sign a Monero/Wownero transaction from LWS-format data.
   *
   * `paramsJson` is the JSON-serialized `TxParams` (see
   * `crates/smirk-wasm/src/signing.rs`). Each owned output inside
   * `inputs[].output` MAY carry an optional `subaddr_index: { major, minor }`
   * field naming the subaddress it was received on. Absent (or `{0,0}`) means
   * the primary address and the spend path is unchanged; a non-zero index folds
   * the subaddress spend secret into the key offset so the output is spendable.
   * send-handler.ts passes this per input.
   */
  quoteTransaction:feeLimitedMonero.quoteTransaction,
  signTransaction:feeLimitedMonero.signTransaction,
  deriveKeyImage: (
    outputPublicKeyHex: string,
    spendKeyHex: string,
    keyOffsetHex: string,
  ): string => wasm.derive_key_image(outputPublicKeyHex, spendKeyHex, keyOffsetHex),
  /**
   * Derive an output's key image from the output public key.
   *
   * `subaddrMajor` / `subaddrMinor` are optional. Both omitted (or `(0, 0)`)
   * means the output was received on the primary address (unchanged). For a
   * subaddress output BOTH must be supplied so the subaddress secret is folded
   * into the key offset; otherwise the key image would not match on-chain.
   */
  deriveOutputKeyImage: (
    viewKey: string,
    spendKey: string,
    txPubKey: string,
    outputIndex: number,
    outputKey: string,
    subaddrMajor?: number,
    subaddrMinor?: number,
  ): string =>
    wasm.derive_output_key_image(
      viewKey,
      spendKey,
      txPubKey,
      outputIndex,
      outputKey,
      subaddrMajor,
      subaddrMinor,
    ),
  /**
   * Compute an output's key image without its public key (LWS spend detection).
   *
   * `subaddrMajor` / `subaddrMinor` are optional; both omitted (or `(0, 0)`) =
   * primary address (unchanged). For a subaddress output BOTH must be supplied.
   */
  computeKeyImage: (
    viewKey: string,
    spendKey: string,
    txPubKey: string,
    outputIndex: number,
    subaddrMajor?: number,
    subaddrMinor?: number,
  ): string =>
    wasm.compute_key_image(viewKey, spendKey, txPubKey, outputIndex, subaddrMajor, subaddrMinor),
  /**
   * Prove a tip output's key image for the sweep report (`/confirm-sweep`
   * `key_images`): the key image the sweep spends the output with, and a
   * proof, bound to `tipId`, that it is that output's. Only the tip's spend
   * key can make it, and it reveals nothing about the key.
   *
   * Returns a `WasmResult` JSON string whose `data` is
   * `{ output_key, key_image, proof }`; an error when the keys do not control
   * `outputKey`. Tip addresses are primary addresses (no subaddress index).
   */
  proveTipKeyImage: (
    viewKey: string,
    spendKey: string,
    txPubKey: string,
    outputIndex: number,
    outputKey: string,
    tipId: string,
  ): string =>
    wasm.prove_tip_key_image(viewKey, spendKey, txPubKey, outputIndex, outputKey, tipId),
};

// =============================================================================
// Grin
// =============================================================================

export type GrinNetwork = 'mainnet' | 'testnet';
export type GrinKernelKind = 'plain' | 'coinbase' | 'height_locked' | 'nrd';

export const grin = {
  // ---- Seed / keys / addresses
  deriveExtendedKey: (mnemonic: string): string => wasm.grin_derive_extended_key(mnemonic),
  /** LEGACY: derive the v1/v2-style ext key (PBKDF2-then-HMAC) for the
   *  pre-2026-05 derivation. Used as a fallback in the orchestrators
   *  when the v3 derivation can't reproduce a stored input
   *  commitment. Returns 64-byte ext key as hex (128 chars). */
  deriveExtendedKeyLegacyBip39: (mnemonic: string): string =>
    wasm.grin_derive_extended_key_legacy_bip39(mnemonic),
  secp256k1PublicKey: (secretKeyHex: string): string =>
    wasm.grin_secp256k1_public_key(secretKeyHex),
  slatepackAddress: (mnemonic: string, index: number, network: GrinNetwork): string =>
    wasm.grin_slatepack_address(mnemonic, index, network),
  slatepackAddressSecret: (mnemonic: string, index: number): string =>
    wasm.grin_slatepack_address_secret(mnemonic, index),
  /** Compute the wallet's `rewind_hash` (32-byte view credential, 64 hex
   *  chars) from the 64-byte extended private key (hex). This is the only
   *  secret handed to `POST /wallet/grin/scan`: it lets the backend's
   *  view-only rewind scan recognize this wallet's outputs without spend
   *  authority. */
  rewindHash: (extKeyHex: string): string => wasm.grin_rewind_hash(extKeyHex),
  /** Decode a bech32 slatepack address back to its 32-byte ed25519
   *  public key (hex). Used to encrypt outgoing slatepacks to a
   *  recipient via `slatepackPackEncrypted`. */
  slatepackAddressToPubkeyHex: (address: string): string =>
    wasm.grin_slatepack_address_to_pubkey_hex(address),
  deriveKeys: (mnemonic: string, network: GrinNetwork): string =>
    wasm.grin_derive_keys(mnemonic, network),

  // ---- Schnorr
  schnorrSign: (secretKeyHex: string, secretNonceHex: string, messageHex: string): string =>
    wasm.grin_schnorr_sign(secretKeyHex, secretNonceHex, messageHex),
  schnorrVerify: (signatureHex: string, messageHex: string, publicKeyHex: string): boolean =>
    wasm.grin_schnorr_verify(signatureHex, messageHex, publicKeyHex),

  // ---- Multi-party Schnorr
  pointAdd: (aHex: string, bHex: string): string => wasm.grin_point_add(aHex, bHex),
  pointSum: (pointsConcatHex: string): string => wasm.grin_point_sum(pointsConcatHex),
  schnorrPartialSign: (
    secretKeyHex: string,
    secretNonceHex: string,
    publicNonceTotalHex: string,
    publicKeyTotalHex: string,
    messageHex: string,
  ): string =>
    wasm.grin_schnorr_partial_sign(
      secretKeyHex,
      secretNonceHex,
      publicNonceTotalHex,
      publicKeyTotalHex,
      messageHex,
    ),
  schnorrPartialVerify: (
    partialSHex: string,
    publicNonceIHex: string,
    publicKeyIHex: string,
    publicNonceTotalHex: string,
    publicKeyTotalHex: string,
    messageHex: string,
  ): boolean =>
    wasm.grin_schnorr_partial_verify(
      partialSHex,
      publicNonceIHex,
      publicKeyIHex,
      publicNonceTotalHex,
      publicKeyTotalHex,
      messageHex,
    ),
  schnorrAggregatePartials: (partialsConcatHex: string): string =>
    wasm.grin_schnorr_aggregate_partials(partialsConcatHex),
  schnorrFinalSignature: (publicNonceTotalHex: string, aggregateSHex: string): string =>
    wasm.grin_schnorr_final_signature(publicNonceTotalHex, aggregateSHex),

  // ---- Adaptor signatures (atomic-swap building block)
  adaptorPartialSign: (
    secretKeyHex: string,
    secretNonceHex: string,
    publicNonceTotalNoTHex: string,
    publicKeyTotalHex: string,
    adaptorPointTHex: string,
    messageHex: string,
  ): string =>
    wasm.grin_adaptor_partial_sign(
      secretKeyHex,
      secretNonceHex,
      publicNonceTotalNoTHex,
      publicKeyTotalHex,
      adaptorPointTHex,
      messageHex,
    ),
  adaptorPartialVerify: (
    adaptorPartialSHex: string,
    publicNonceIHex: string,
    publicKeyIHex: string,
    publicNonceTotalNoTHex: string,
    publicKeyTotalHex: string,
    adaptorPointTHex: string,
    messageHex: string,
  ): boolean =>
    wasm.grin_adaptor_partial_verify(
      adaptorPartialSHex,
      publicNonceIHex,
      publicKeyIHex,
      publicNonceTotalNoTHex,
      publicKeyTotalHex,
      adaptorPointTHex,
      messageHex,
    ),
  adaptorComplete: (
    adaptorPartialSHex: string,
    adaptorSecretTHex: string,
    publicNonceTotalNoTHex: string,
    adaptorPointTHex: string,
  ): string =>
    wasm.grin_adaptor_complete(
      adaptorPartialSHex,
      adaptorSecretTHex,
      publicNonceTotalNoTHex,
      adaptorPointTHex,
    ),
  adaptorExtractSecret: (
    completedScalarHex: string,
    presignatureScalarHex: string,
    publicNonceTotalNoTHex: string,
    adaptorPointTHex: string,
  ): string =>
    wasm.grin_adaptor_extract_secret(
      completedScalarHex,
      presignatureScalarHex,
      publicNonceTotalNoTHex,
      adaptorPointTHex,
    ),

  // ---- Slate v4
  slateRoundTrip: (slateJson: string): string => wasm.grin_slate_round_trip(slateJson),
  slateSummary: (slateJson: string): string => wasm.grin_slate_summary(slateJson),

  // ---- Slate construction
  blindAdd: (aHex: string, bHex: string): string => wasm.grin_blind_add(aHex, bHex),
  blindSub: (aHex: string, bHex: string): string => wasm.grin_blind_sub(aHex, bHex),
  blindSum: (scalarsConcatHex: string): string => wasm.grin_blind_sum(scalarsConcatHex),
  senderBlindExcess: (
    inputBlindsConcatHex: string,
    senderOutputBlindsConcatHex: string,
    kernelOffsetHex: string,
  ): string =>
    wasm.grin_sender_blind_excess(
      inputBlindsConcatHex,
      senderOutputBlindsConcatHex,
      kernelOffsetHex,
    ),
  senderInitS1: (
    slateId: string,
    amount: bigint,
    fee: bigint,
    kernelKind: GrinKernelKind,
    lockHeight: bigint | null,
    relativeHeight: number | null,
    senderBlindExcessHex: string,
    kernelOffsetHex: string,
    kernelNonceHex: string,
  ): string =>
    wasm.grin_sender_init_s1(
      slateId,
      amount,
      fee,
      kernelKind,
      lockHeight,
      relativeHeight,
      senderBlindExcessHex,
      kernelOffsetHex,
      kernelNonceHex,
    ),
  receiverRoundS2: (
    s1SlateJson: string,
    receiverOutputBlindHex: string,
    receiverKernelNonceHex: string,
    bpRewindNonceHex: string,
    bpPrivateNonceHex: string,
  ): string =>
    wasm.grin_receiver_round_s2(
      s1SlateJson,
      receiverOutputBlindHex,
      receiverKernelNonceHex,
      bpRewindNonceHex,
      bpPrivateNonceHex,
    ),
  senderFinalizeS3: (
    s2SlateJson: string,
    contextSlateId: string,
    contextAmount: bigint,
    contextFee: bigint,
    contextKernelKind: GrinKernelKind,
    contextLockHeight: bigint | null,
    contextRelativeHeight: number | null,
    contextSenderBlindExcessHex: string,
    contextKernelOffsetHex: string,
    contextKernelNonceHex: string,
  ): string =>
    wasm.grin_sender_finalize_s3(
      s2SlateJson,
      contextSlateId,
      contextAmount,
      contextFee,
      contextKernelKind,
      contextLockHeight,
      contextRelativeHeight,
      contextSenderBlindExcessHex,
      contextKernelOffsetHex,
      contextKernelNonceHex,
    ),
  receiverInitI1: (
    slateId: string,
    amount: bigint,
    fee: bigint,
    kernelKind: GrinKernelKind,
    lockHeight: bigint | null,
    relativeHeight: number | null,
    receiverOutputBlindHex: string,
    receiverKernelNonceHex: string,
    bpRewindNonceHex: string,
    bpPrivateNonceHex: string,
    kernelOffsetHex: string,
  ): string =>
    wasm.grin_receiver_init_i1(
      slateId,
      amount,
      fee,
      kernelKind,
      lockHeight,
      relativeHeight,
      receiverOutputBlindHex,
      receiverKernelNonceHex,
      bpRewindNonceHex,
      bpPrivateNonceHex,
      kernelOffsetHex,
    ),
  senderRoundI2: (
    i1SlateJson: string,
    senderBlindExcessHex: string,
    senderKernelNonceHex: string,
  ): string =>
    wasm.grin_sender_round_i2(i1SlateJson, senderBlindExcessHex, senderKernelNonceHex),
  receiverFinalizeI3: (
    i2SlateJson: string,
    contextSlateId: string,
    contextAmount: bigint,
    contextOutputBlindHex: string,
    contextKernelNonceHex: string,
    contextCommitmentHex: string,
    contextRewindNonceHex: string,
  ): string =>
    wasm.grin_receiver_finalize_i3(
      i2SlateJson,
      contextSlateId,
      contextAmount,
      contextOutputBlindHex,
      contextKernelNonceHex,
      contextCommitmentHex,
      contextRewindNonceHex,
    ),

  // ---- Kernels
  kernelSigMsg: (
    kind: GrinKernelKind,
    fee: bigint | null,
    lockHeight: bigint | null,
    relativeHeight: number | null,
  ): string => wasm.grin_kernel_sig_msg(kind, fee, lockHeight, relativeHeight),
  kernelFeaturesBytes: (
    kind: GrinKernelKind,
    fee: bigint | null,
    lockHeight: bigint | null,
    relativeHeight: number | null,
  ): string => wasm.grin_kernel_features_bytes(kind, fee, lockHeight, relativeHeight),

  // ---- Pedersen + Bulletproofs
  pedersenCommit: (value: bigint, blindingFactorHex: string): string =>
    wasm.grin_pedersen_commit(value, blindingFactorHex),
  bulletProofCreate: (
    value: bigint,
    blindingFactorHex: string,
    rewindNonceHex: string,
    privateNonceHex: string,
  ): string =>
    wasm.grin_bullet_proof_create(value, blindingFactorHex, rewindNonceHex, privateNonceHex),
  bulletProofVerify: (commitHex: string, proofHex: string): boolean =>
    wasm.grin_bullet_proof_verify(commitHex, proofHex),
  bulletProofRewind: (
    commitHex: string,
    rewindNonceHex: string,
    proofHex: string,
  ): string => wasm.grin_bullet_proof_rewind(commitHex, rewindNonceHex, proofHex),
  /**
   * Seed-only output recovery (view-key scheme). Given the 64-byte
   * extended private key and an on-chain output (commitment + rangeproof),
   * returns JSON `{value, key_id_hex, path, n_child, depth, switch,
   * blinding_factor_hex}` if the output belongs to this wallet, or the
   * string `"null"` otherwise. NOTE: for Smirk's depth-4 `[0,0,n,0]` layout
   * the spendable child index is `path[2]`, NOT `n_child` (which is grin's
   * `path[depth-1]` = the trailing 0). Used by the Grin recovery flow.
   */
  recoverOutput: (
    extKeyHex: string,
    commitHex: string,
    proofHex: string,
  ): string => wasm.grin_recover_output(extKeyHex, commitHex, proofHex),

  // ---- Slatepack codec
  slatepackArmor: (payloadHex: string): string => wasm.grin_slatepack_armor(payloadHex),
  slatepackDearmor: (armored: string): string => wasm.grin_slatepack_dearmor(armored),
  slatepackBinEncodePlain: (innerPayloadHex: string, sender: string | null): string =>
    wasm.grin_slatepack_bin_encode_plain(innerPayloadHex, sender ?? undefined),
  slatepackBinDecode: (binHex: string): string => wasm.grin_slatepack_bin_decode(binHex),
  slatepackPackPlain: (innerPayloadHex: string, sender: string | null): string =>
    wasm.grin_slatepack_pack_plain(innerPayloadHex, sender ?? undefined),
  slatepackUnpack: (armored: string): string => wasm.grin_slatepack_unpack(armored),
  slatepackEncrypt: (payloadHex: string, recipientPubkeyHex: string): string =>
    wasm.grin_slatepack_encrypt(payloadHex, recipientPubkeyHex),
  /** age-encrypt arbitrary bytes to a standard ed25519 pubkey, NO slatepack
   *  framing. For payloads that are not slates (a targeted tip to a CryptoNote
   *  recipient's encryption subkey). */
  ageSeal: (payloadHex: string, recipientPubkeyHex: string): string =>
    wasm.smirk_age_seal(payloadHex, recipientPubkeyHex),
  /** Inverse of `ageSeal`; `secretKeyHex` is the 32-byte ed25519 SEED. */
  ageOpen: (ciphertextHex: string, secretKeyHex: string): string =>
    wasm.smirk_age_open(ciphertextHex, secretKeyHex),
  slatepackDecrypt: (encryptedPayloadHex: string, secretKeyHex: string): string =>
    wasm.grin_slatepack_decrypt(encryptedPayloadHex, secretKeyHex),
  slatepackPackEncrypted: (
    innerPayloadHex: string,
    sender: string | null,
    recipientPubkeyHex: string,
  ): string =>
    wasm.grin_slatepack_pack_encrypted(
      innerPayloadHex,
      sender ?? undefined,
      recipientPubkeyHex,
    ),
  slatepackUnpackWithSecret: (armored: string, secretKeyHex: string): string =>
    wasm.grin_slatepack_unpack_with_secret(armored, secretKeyHex),

  // ---- Transaction assembly + payment proofs
  pubkeyToCommitment: (pubkeyHex: string): string =>
    wasm.grin_pubkey_to_commitment(pubkeyHex),
  slateToTransactionBytes: (
    s3SlateJson: string,
    senderInputsConcatHex: string,
    senderChangeOutputsJson: string,
    aggregatedKernelSignatureHex: string,
  ): string =>
    wasm.grin_slate_to_transaction_bytes(
      s3SlateJson,
      senderInputsConcatHex,
      senderChangeOutputsJson,
      aggregatedKernelSignatureHex,
    ),
  signPaymentProof: (
    amount: bigint,
    kernelCommitmentHex: string,
    senderAddressHex: string,
    receiverSecretHex: string,
  ): string =>
    wasm.grin_sign_payment_proof(
      amount,
      kernelCommitmentHex,
      senderAddressHex,
      receiverSecretHex,
    ),
  verifyPaymentProof: (
    amount: bigint,
    kernelCommitmentHex: string,
    senderAddressHex: string,
    receiverAddressHex: string,
    signatureHex: string,
  ): boolean =>
    wasm.grin_verify_payment_proof(
      amount,
      kernelCommitmentHex,
      senderAddressHex,
      receiverAddressHex,
      signatureHex,
    ),

  // ---- High-level wallet orchestrators
  //
  // These wrap the 6 send/invoice ceremonies. Each takes a typed
  // params struct, marshals to JSON for the wasm call, and parses
  // the JSON result into a typed return. The wasm shim is the API
  // boundary; see crates/smirk-wasm/src/grin/wallet_flows.rs for the
  // canonical DTO shapes.

  randomSecretNonce: (): string => wasm.grin_random_secret_nonce(),

  slateV4ToBinHex: (slateJson: string): string =>
    wasm.grin_slate_v4_to_bin_hex(slateJson),
  slateV4FromBinHex: (binHex: string): string =>
    wasm.grin_slate_v4_from_bin_hex(binHex),

  createSendTransaction: (params: GrinCreateSendTxParams): GrinCreateSendTxResult => {
    const json = wasm.grin_create_send_transaction(JSON.stringify(params));
    return JSON.parse(json) as GrinCreateSendTxResult;
  },
  /**
   * Recover the BIP32 path of one of the wallet's own on-chain outputs from its
   * commitment + value alone. Enables stateless scan-based spending: the v3
   * `/wallet/grin/scan` returns `{commit, value, ...}` but NOT the derivation
   * path, while {@link createSendTransaction} requires each input's `path`.
   *
   * Searches child indices `0..=maxN` over the standard `[0,0,n,0]` layout,
   * applying the same v3/legacy x Regular/None x depth-3/4 candidate matrix the
   * send builder uses per input. Returns the matching 4-level path, or `null`
   * when no index in range reproduces the commitment; the caller MUST then drop
   * that output (never feed an unidentified input to the send builder: a wrong
   * path silently yields a bad blind and an invalid tx).
   *
   * `legacyExtKeyHex` may be `''` to skip the legacy fallback. `value` is in
   * nanogrin.
   */
  identifyOutput: (
    extKeyHex: string,
    legacyExtKeyHex: string,
    commitHex: string,
    value: bigint,
    maxN: number,
  ): [number, number, number, number] | null => {
    const json = wasm.grin_identify_output(extKeyHex, legacyExtKeyHex, commitHex, value, maxN);
    return JSON.parse(json) as [number, number, number, number] | null;
  },
  /** Ownership proof only. It does not certify an old signing nonce unused. */
  verifyLegacySession: (extKeyHex: string, legacyExtKeyHex: string, session: {
    original_slate_json: string; context_json: string; inputs: GrinUnspentOutput[]; own_output: GrinChangeOutputInfo | null;
  }): boolean => wasm.grin_verify_legacy_session(extKeyHex, legacyExtKeyHex, JSON.stringify(session)),
  /** Check one exact public output path against this wallet's existing derivations. */
  verifyOutput: (extKeyHex: string, legacyExtKeyHex: string, input: GrinUnspentOutput): boolean =>
    wasm.grin_verify_output(extKeyHex, legacyExtKeyHex, JSON.stringify(input)),
  signIncomingSendSlate: (
    params: GrinSignIncomingSendParams,
  ): GrinSignIncomingSendResult => {
    const json = wasm.grin_sign_incoming_send_slate(JSON.stringify(params));
    return JSON.parse(json) as GrinSignIncomingSendResult;
  },
  /** Returns a validated canonical public reply without creating our signature. */
  prepareFinalizeSend: (params: GrinFinalizeSendParams): string =>
    wasm.grin_prepare_finalize_send(JSON.stringify(params)),
  prepareFinalizeInvoice: (params: GrinFinalizeInvoiceParams): string =>
    wasm.grin_prepare_finalize_invoice(JSON.stringify(params)),
  /** Checked payer fee in nanogrin; selection and consent precede signing. */
  quoteInvoiceFee: (i1SlateJson: string, inputs: GrinUnspentOutput[]): bigint =>
    BigInt(wasm.grin_quote_invoice_fee(i1SlateJson, JSON.stringify(inputs))),
  finalizeSendSlate: (params: GrinFinalizeSendParams): GrinFinalizeSendResult => {
    const json = wasm.grin_finalize_send_slate(JSON.stringify(params));
    return JSON.parse(json) as GrinFinalizeSendResult;
  },
  createInvoice: (params: GrinCreateInvoiceParams): GrinCreateInvoiceResult => {
    const json = wasm.grin_create_invoice(JSON.stringify(params));
    return JSON.parse(json) as GrinCreateInvoiceResult;
  },
  signInvoice: (params: GrinSignInvoiceParams): GrinSignInvoiceResult => {
    const json = wasm.grin_sign_invoice(JSON.stringify(params));
    return JSON.parse(json) as GrinSignInvoiceResult;
  },
  finalizeInvoice: (
    params: GrinFinalizeInvoiceParams,
  ): GrinFinalizeInvoiceResult => {
    const json = wasm.grin_finalize_invoice(JSON.stringify(params));
    return JSON.parse(json) as GrinFinalizeInvoiceResult;
  },
  /** Sender-side: build a single-party voucher tx that places a UTXO
   *  on chain whose blinding factor the recipient will decrypt + use
   *  to sweep. Returns broadcastable tx bytes + the SECRET blind. */
  createGrinVoucher: (params: GrinCreateVoucherParams): GrinCreateVoucherResult => {
    const json = wasm.grin_create_grin_voucher(JSON.stringify(params));
    return JSON.parse(json) as GrinCreateVoucherResult;
  },
  /** Claimer-side: build a single-party sweep tx that spends a
   *  voucher commitment into the claimer's keychain. Caller has
   *  already decrypted `voucher_blind_hex`. */
  sweepGrinVoucher: (params: GrinSweepVoucherParams): GrinSweepVoucherResult => {
    const json = wasm.grin_sweep_grin_voucher(JSON.stringify(params));
    return JSON.parse(json) as GrinSweepVoucherResult;
  },
};

// ---- High-level wallet-flow params + results -------------------------------
//
// JSON-shape DTOs that match the Rust serde structs in
// `crates/smirk-wasm/src/grin/wallet_flows.rs::dto`. Strings are
// snake_case where the Rust side expects snake_case; otherwise camelCase.
// Byte arrays are always lowercase hex.

/** Pair of (4-level BIP32 path, amount) describing a wallet UTXO. */
export interface GrinUnspentOutput {
  /** BIP32 path that derives the output's blinding factor. */
  path: [number, number, number, number];
  amount: number;
  /** 33-byte Pedersen commitment, lowercase hex (66 chars). */
  commitment_hex: string;
  /** Defaults to false; set true for coinbase outputs. */
  is_coinbase?: boolean;
}

/** Change output the wallet just produced; persist for later spending. */
export interface GrinChangeOutputInfo {
  path: [number, number, number, number];
  amount: number;
  commitment_hex: string;
  proof_hex: string;
}

/** Receiver's new output created at I1 or S2. Persist for later spending. */
export interface GrinReceiverOutputInfo {
  path: [number, number, number, number];
  amount: number;
  commitment_hex: string;
  proof_hex: string;
}

export interface GrinCreateSendTxParams {
  extended_private_key_hex: string;
  /** LEGACY: optional v1/v2 ext key (PBKDF2-then-HMAC). When set,
   *  the orchestrator falls back to this key if v3 derivation can't
   *  reproduce an input commitment. Lets v0.3 spend pre-2026-05
   *  outputs whose blinds were derived legacy-style. Sunset 2026-11-15. */
  legacy_extended_private_key_hex?: string;
  inputs: GrinUnspentOutput[];
  amount: number;
  fee: number;
  kernel_kind: GrinKernelKind;
  lock_height?: number;
  relative_height?: number;
  change_path: [number, number, number, number];
  kernel_offset_hex: string;
  kernel_nonce_hex: string;
  bp_rewind_nonce_hex: string;
  bp_private_nonce_hex: string;
  /** Optional pre-chosen UUID; omitted → wasm picks one. */
  slate_id?: string;
}

export interface GrinCreateSendTxResult {
  /** Slate v4 JSON; canonical wire form for the relay path. */
  slate_json: string;
  /** Compact binary form (external slatepacks), hex. */
  slate_bin_hex: string;
  slate_id: string;
  /** Opaque JSON. Persist; pass back to `finalize_send_slate`. */
  sender_context_json: string;
  change_output?: GrinChangeOutputInfo;
  /** Per-input label of which derivation candidate matched
   *  ("v3+Regular", "legacy+Regular", "v3+None", "legacy+None").
   *  Same length and order as the input list. Diagnostic. */
  input_derivations: string[];
}

export interface GrinSignIncomingSendParams {
  extended_private_key_hex: string;
  /** S1 slate as JSON (callers can derive from compact-binary via
   *  `slateV4FromBinHex`). */
  s1_slate_json: string;
  output_path: [number, number, number, number];
  receiver_kernel_nonce_hex: string;
  bp_rewind_nonce_hex: string;
  bp_private_nonce_hex: string;
}

export interface GrinSignIncomingSendResult {
  slate_json: string;
  slate_bin_hex: string;
  output: GrinReceiverOutputInfo;
  /** Kernel-excess 33-byte commitment, hex. Persist on receive row
   *  so confirmed kernels can be correlated back. */
  kernel_excess_hex: string;
  receiver_context_json: string;
}

export interface GrinFinalizeSendParams {
  s2_slate_json: string;
  sender_context_json: string;
  sender_inputs: GrinUnspentOutput[];
  change_output?: GrinChangeOutputInfo;
}

export interface GrinFinalizeSendResult {
  slate_json: string;
  final_signature_hex: string;
  kernel_excess_hex: string;
  /** Binary wire format transaction bytes, hex. */
  tx_bytes_hex: string;
  /** JSON-shaped Transaction object: the format the Grin node's
   *  `/v2/foreign push_transaction` JSON-RPC expects. Pass this
   *  through to the backend broadcast endpoint as the `tx` field
   *  unchanged. Sending `{tx_bytes_hex}` instead fails with
   *  `InvalidArgStructure "tx" at position 0`. */
  tx_json: unknown;
}

export interface GrinCreateInvoiceParams {
  extended_private_key_hex: string;
  amount: number;
  fee: number;
  kernel_kind: GrinKernelKind;
  lock_height?: number;
  relative_height?: number;
  output_path: [number, number, number, number];
  kernel_offset_hex: string;
  receiver_kernel_nonce_hex: string;
  bp_rewind_nonce_hex: string;
  bp_private_nonce_hex: string;
  slate_id?: string;
}

export interface GrinCreateInvoiceResult {
  slate_json: string;
  slate_bin_hex: string;
  slate_id: string;
  receiver_context_json: string;
  output: GrinReceiverOutputInfo;
}

export interface GrinSignInvoiceParams {
  extended_private_key_hex: string;
  /** LEGACY: see GrinCreateSendTxParams.legacy_extended_private_key_hex. */
  legacy_extended_private_key_hex?: string;
  i1_slate_json: string;
  inputs: GrinUnspentOutput[];
  change_path: [number, number, number, number];
  sender_kernel_nonce_hex: string;
  sender_kernel_offset_hex: string;
  bp_rewind_nonce_hex: string;
  bp_private_nonce_hex: string;
}

export interface GrinSignInvoiceResult {
  slate_json: string;
  slate_bin_hex: string;
  sender_context_json: string;
  change_output?: GrinChangeOutputInfo;
  /** Per-input label of which derivation candidate matched. Diagnostic. */
  input_derivations: string[];
}

export interface GrinFinalizeInvoiceParams {
  i2_slate_json: string;
  receiver_context_json: string;
  sender_inputs: GrinUnspentOutput[];
}

export interface GrinFinalizeInvoiceResult {
  slate_json: string;
  final_signature_hex: string;
  kernel_excess_hex: string;
  tx_bytes_hex: string;
  /** JSON-shaped Transaction: see GrinFinalizeSendResult.tx_json. */
  tx_json: unknown;
}

// ---- Voucher tx (social-tipping primitive) --------------------------------

export interface GrinVoucherChangePath {
  path: [number, number, number, number];
  amount: number;
}

export interface GrinCreateVoucherParams {
  extended_private_key_hex: string;
  /** LEGACY (pre-2026-05 / Grim) ext key for input-blind fallback: needed
   *  to tip a recovered legacy/depth-3 output. Omit for v3-only wallets. */
  legacy_extended_private_key_hex?: string;
  inputs: GrinUnspentOutput[];
  voucher_amount: number;
  fee: number;
  voucher_path: [number, number, number, number];
  change?: GrinVoucherChangePath;
  kernel_offset_hex: string;
  kernel_nonce_hex: string;
  bp_rewind_nonce_hex: string;
  bp_private_nonce_hex: string;
  /** Required when `change` is set. */
  change_bp_rewind_nonce_hex?: string;
  change_bp_private_nonce_hex?: string;
}

/** Voucher output details: `blinding_factor_hex` is the SECRET that
 *  grants spend authority. Caller (JS shell) encrypts this to recipient
 *  via ECIES (targeted tip) or stores in URL fragment (public tip). */
export interface GrinVoucherOutput {
  path: [number, number, number, number];
  amount: number;
  commitment_hex: string;
  proof_hex: string;
  /** SECRET: never log, never transmit plaintext. */
  blinding_factor_hex: string;
}

export interface GrinCreateVoucherResult {
  voucher: GrinVoucherOutput;
  change: GrinChangeOutputInfo | null;
  kernel_excess_hex: string;
  tx_bytes_hex: string;
  /** JSON-shaped Transaction body for `/v2/foreign push_transaction`.
   *  Hand to backend broadcast as the `tx` field unchanged. Same
   *  contract as `GrinFinalizeSendResult.tx_json` /
   *  `GrinSweepVoucherResult.tx_json`. */
  tx_json: unknown;
}

export interface GrinSweepVoucherParams {
  extended_private_key_hex: string;
  voucher_commitment_hex: string;
  /** SECRET: decrypted from the sender's encrypted payload. */
  voucher_blind_hex: string;
  voucher_amount: number;
  /** 0 = plain (default), 1 = coinbase. */
  voucher_features?: number;
  claimer_path: [number, number, number, number];
  fee: number;
  kernel_offset_hex: string;
  kernel_nonce_hex: string;
  bp_rewind_nonce_hex: string;
  bp_private_nonce_hex: string;
}

export interface GrinSweepVoucherResult {
  /** Claimer's new output: persist in their grin_outputs table. */
  output: GrinChangeOutputInfo;
  kernel_excess_hex: string;
  tx_bytes_hex: string;
  /** JSON-shaped Transaction body: the format the Grin node's
   *  `/v2/foreign push_transaction` JSON-RPC expects. Hand to the
   *  backend broadcast endpoint as `tx` unchanged. Same contract as
   *  GrinFinalizeSendResult.tx_json. */
  tx_json: unknown;
}

// =============================================================================
// Bitcoin / Litecoin
// =============================================================================
//
// One namespace covers both chains; they differ only in network params
// (HRP, version bytes), which are passed via the `network` argument.

export type BtcNetwork = 'btc-mainnet' | 'btc-testnet' | 'ltc-mainnet' | 'ltc-testnet';
export type BtcAddressKind = 'p2wpkh' | 'p2tr';

/**
 * Parameters for {@link bitcoin.buildPsbt}. Mirrors `BuildPsbtParamsJson`
 * in `crates/smirk-wasm/src/bitcoin.rs`; keep the shapes in sync.
 */
export interface BtcBuildPsbtParams {
  network: BtcNetwork;
  inputs: Array<{
    /** Hex-encoded prevout txid. */
    txid: string;
    /** Output index in the prevout tx. */
    vout: number;
    /** UTXO value in satoshis. */
    valueSat: number;
    /**
     * BIP32 path from the master xprv to the key that controls this UTXO.
     * e.g. `"m/84'/0'/0'/0/3"` for the 4th receive address on the first
     * BIP84 mainnet account. Used to populate `bip32_derivation` so
     * `signPsbt` can later resolve the right child key.
     */
    masterPath: string;
    /**
     * Optional owning-address tag (the wallet's own record of which
     * receive/change address this UTXO belongs to). When set, `build_psbt`
     * fails closed unless the P2WPKH script derived from `masterPath` equals
     * this address's script (money gate G9). Omit for the single-address
     * (flag-off) path to keep behavior byte-for-byte unchanged.
     */
    ownerAddress?: string;
  }>;
  recipientAddress: string;
  recipientSat: number;
  /** Optional change output. Omit + set `changeSat: 0` to skip. */
  changeAddress?: string;
  changeSat?: number;
  /**
   * Optional swap memo (THORChain), written as a trailing zero-value
   * `OP_RETURN` output. At most 80 bytes; the builder refuses longer.
   */
  opReturnMemo?: string;
  /** BIP39 mnemonic: needed to derive the master xprv at build time. */
  mnemonic: string;
  /** BIP39 passphrase (empty string if unused). */
  passphrase?: string;
}

export const bitcoin = {
  /**
   * Derive a BTC or LTC address from a BIP39 mnemonic + BIP32 path.
   *
   * @example
   * ```ts
   * // Native segwit (BIP84):
   * bitcoin.deriveAddress(mnemonic, '', 'btc-mainnet', "m/84'/0'/0'/0/0", 'p2wpkh')
   * // Taproot (BIP86):
   * bitcoin.deriveAddress(mnemonic, '', 'btc-mainnet', "m/86'/0'/0'/0/0", 'p2tr')
   * // Litecoin segwit:
   * bitcoin.deriveAddress(mnemonic, '', 'ltc-mainnet', "m/84'/2'/0'/0/0", 'p2wpkh')
   * ```
   */
  deriveAddress: (
    mnemonic: string,
    passphrase: string,
    network: BtcNetwork,
    path: string,
    kind: BtcAddressKind,
  ): string => wasm.btc_derive_address(mnemonic, passphrase, network, path, kind),

  /**
   * Sign a base64-encoded PSBT. Walks the per-input `bip32_derivation`
   * map and signs every input whose origin matches `mnemonic` derived at
   * `masterPath`. Inputs that don't match are left untouched.
   *
   * Returns JSON: `{ "psbt": "<base64>", "inputs_total": N, "inputs_signed": M }`.
   */
  signPsbt: (
    mnemonic: string,
    passphrase: string,
    network: BtcNetwork,
    masterPath: string,
    psbtBase64: string,
  ): string => wasm.btc_sign_psbt(mnemonic, passphrase, network, masterPath, psbtBase64),

  /**
   * Build an unsigned base64-encoded PSBT for a single-recipient
   * P2WPKH (BIP84) send. The returned PSBT is ready to feed into
   * {@link signPsbt} (using the same mnemonic). After signing, call
   * {@link extractTx} to get the final transaction hex.
   *
   * Caller's responsibility: UTXO selection, fee math (the difference
   * between `sum(inputs)` and `recipientSat + changeSat` is the fee;
   * we don't validate it here). Dust-limit on the change output is
   * checked (rejects change below 294 sat) but the recipient amount
   * is not.
   *
   * See `docs/SEND_FLOW.md` for the surrounding send-flow design.
   */
  buildPsbt: (params: BtcBuildPsbtParams): string => {
    // Rust side reads JSON; serialize with snake_case keys to match
    // `BuildPsbtParamsJson` field names exactly.
    const body = {
      network: params.network,
      inputs: params.inputs.map((i) => ({
        txid: i.txid,
        vout: i.vout,
        value_sat: i.valueSat,
        master_path: i.masterPath,
        ...(i.ownerAddress !== undefined ? { owner_address: i.ownerAddress } : {}),
      })),
      recipient_address: params.recipientAddress,
      recipient_sat: params.recipientSat,
      ...(params.changeAddress !== undefined ? { change_address: params.changeAddress } : {}),
      ...(params.changeSat !== undefined ? { change_sat: params.changeSat } : {}),
      ...(params.opReturnMemo !== undefined ? { op_return_memo: params.opReturnMemo } : {}),
      mnemonic: params.mnemonic,
      ...(params.passphrase !== undefined ? { passphrase: params.passphrase } : {}),
    };
    return wasm.btc_build_psbt(JSON.stringify(body));
  },

  /**
   * Extract the final network-broadcastable transaction hex from a
   * fully-signed PSBT. After {@link signPsbt} has populated every
   * input's witness, call this to get the hex ready for the
   * `/wallet/broadcast` endpoint.
   */
  extractTx: (psbtBase64: string): string => wasm.btc_extract_tx(psbtBase64),
};

/** Fixed default-off WOW recipe operations on this package's initialized module.
 * Private recipe/receipt bytes belong only in the authenticated wallet ledger.
 * These crypto operations do not authorize a payment or submission.
 */
function assertWalletWowSpendInputs(context: string, view: Uint8Array, spend: Uint8Array, prepared?: Uint8Array, wire?: Uint8Array, label: 'WOW' | 'XMR' = 'WOW'): void {
  if (typeof context !== 'string' || context.length === 0 || context.length > 1_048_576 || /[^\x00-\x7f]/.test(context))
    throw new Error(`Wallet ${label} context bounds or encoding refused.`);
  for (const key of [view, spend]) if (!(key instanceof Uint8Array) || key.byteLength !== 32 || !(key.buffer instanceof ArrayBuffer))
    throw new Error(`Wallet ${label} custody bytes refused.`);
  for (const [bytes, limit] of [[prepared, 4_194_304], [wire, 1_000_000]] as const)
    if (bytes !== undefined && (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > limit || !(bytes.buffer instanceof ArrayBuffer)))
      throw new Error(`Wallet ${label} private byte bounds refused.`);
}
export const walletWowSpend = Object.freeze({
  prepare(contextJson: string, viewKey: Uint8Array, spendKey: Uint8Array): {summary: string; prepared: Uint8Array} {
    if (!initialized || typeof wasm.prepare_wallet_wow_spend !== 'function') throw new Error('Wallet WOW preparation is unavailable.');
    assertWalletWowSpendInputs(contextJson, viewKey, spendKey);
    return wasm.prepare_wallet_wow_spend(contextJson, viewKey, spendKey);
  },
  validatePreparation(contextJson: string, prepared: Uint8Array, viewKey: Uint8Array, spendKey: Uint8Array): string {
    if (!initialized || typeof wasm.validate_wallet_wow_spend_preparation !== 'function') throw new Error('Wallet WOW preparation validation is unavailable.');
    assertWalletWowSpendInputs(contextJson, viewKey, spendKey, prepared);
    return wasm.validate_wallet_wow_spend_preparation(contextJson, prepared, viewKey, spendKey);
  },
  signExact(contextJson: string, prepared: Uint8Array, viewKey: Uint8Array, spendKey: Uint8Array): {summary: string; wire: Uint8Array; paymentReceipt: Uint8Array} {
    if (!initialized || typeof wasm.sign_wallet_wow_spend_exact !== 'function') throw new Error('Wallet WOW exact signing is unavailable.');
    assertWalletWowSpendInputs(contextJson, viewKey, spendKey, prepared);
    return wasm.sign_wallet_wow_spend_exact(contextJson, prepared, viewKey, spendKey);
  },
  validateSigned(contextJson: string, prepared: Uint8Array, wire: Uint8Array, txid32: string, viewKey: Uint8Array, spendKey: Uint8Array): string {
    if (!initialized || typeof wasm.validate_wallet_wow_spend_signed !== 'function') throw new Error('Wallet WOW signed validation is unavailable.');
    assertWalletWowSpendInputs(contextJson, viewKey, spendKey, prepared, wire);
    if (typeof txid32 !== 'string' || !/^[0-9a-f]{64}$/.test(txid32)) throw new Error('Wallet WOW transaction identity refused.');
    return wasm.validate_wallet_wow_spend_signed(contextJson, prepared, wire, txid32, viewKey, spendKey);
  },
});

/** Separate exact XMR replay. Missing generated exports refuse closed. */
const walletXmrSpend = Object.freeze({
  prepare(contextJson: string, viewKey: Uint8Array, spendKey: Uint8Array): {summary: string; prepared: Uint8Array} {
    const xmr = wasm as unknown as {prepare_wallet_xmr_spend?: typeof wasm.prepare_wallet_wow_spend};
    if (!initialized || typeof xmr.prepare_wallet_xmr_spend !== 'function') throw new Error('Wallet XMR preparation is unavailable.');
    assertWalletWowSpendInputs(contextJson, viewKey, spendKey, undefined, undefined, 'XMR'); return xmr.prepare_wallet_xmr_spend(contextJson, viewKey, spendKey);
  },
  validatePreparation(contextJson: string, prepared: Uint8Array, viewKey: Uint8Array, spendKey: Uint8Array): string {
    const xmr = wasm as unknown as {validate_wallet_xmr_spend_preparation?: typeof wasm.validate_wallet_wow_spend_preparation};
    if (!initialized || typeof xmr.validate_wallet_xmr_spend_preparation !== 'function') throw new Error('Wallet XMR preparation validation is unavailable.');
    assertWalletWowSpendInputs(contextJson, viewKey, spendKey, prepared, undefined, 'XMR'); return xmr.validate_wallet_xmr_spend_preparation(contextJson, prepared, viewKey, spendKey);
  },
  signExact(contextJson: string, prepared: Uint8Array, viewKey: Uint8Array, spendKey: Uint8Array): {summary: string; wire: Uint8Array; paymentReceipt: Uint8Array} {
    const xmr = wasm as unknown as {sign_wallet_xmr_spend_exact?: typeof wasm.sign_wallet_wow_spend_exact};
    if (!initialized || typeof xmr.sign_wallet_xmr_spend_exact !== 'function') throw new Error('Wallet XMR exact signing is unavailable.');
    assertWalletWowSpendInputs(contextJson, viewKey, spendKey, prepared, undefined, 'XMR'); return xmr.sign_wallet_xmr_spend_exact(contextJson, prepared, viewKey, spendKey);
  },
  validateSigned(contextJson: string, prepared: Uint8Array, wire: Uint8Array, txid32: string, viewKey: Uint8Array, spendKey: Uint8Array): string {
    const xmr = wasm as unknown as {validate_wallet_xmr_spend_signed?: typeof wasm.validate_wallet_wow_spend_signed};
    if (!initialized || typeof xmr.validate_wallet_xmr_spend_signed !== 'function') throw new Error('Wallet XMR signed validation is unavailable.');
    assertWalletWowSpendInputs(contextJson, viewKey, spendKey, prepared, wire, 'XMR');
    if (typeof txid32 !== 'string' || !/^[0-9a-f]{64}$/.test(txid32)) throw new Error('Wallet XMR transaction identity refused.');
    return xmr.validate_wallet_xmr_spend_signed(contextJson, prepared, wire, txid32, viewKey, spendKey);
  },
});
export const walletPrivacySpend = Object.freeze({
  recoverXmrTransferProof(contextJson: string, prepared: Uint8Array, wire: Uint8Array, txid32: string,
    viewKey: Uint8Array, spendKey: Uint8Array): Uint8Array {
    type RecoverProof = (context: string, recipe: Uint8Array, wire: Uint8Array, txid: string,
      view: Uint8Array, spend: Uint8Array) => Uint8Array;
    const recover = (wasm as unknown as {recover_wallet_xmr_transfer_proof?: RecoverProof}).recover_wallet_xmr_transfer_proof;
    if (!initialized || !recover) throw new Error('Wallet XMR transfer proof recovery is unavailable.');
    assertWalletWowSpendInputs(contextJson, viewKey, spendKey, prepared, wire, 'XMR');
    if (!/^[0-9a-f]{64}$/.test(txid32)) throw new Error('Wallet XMR transaction identity refused.');
    return recover(contextJson, prepared, wire, txid32, viewKey, spendKey);
  },
  forAsset(asset: 'xmr' | 'wow'): typeof walletWowSpend {
    if (asset === 'xmr') {
      const xmr = wasm as unknown as Record<string, unknown>;
      if (!initialized || !['prepare_wallet_xmr_spend', 'validate_wallet_xmr_spend_preparation', 'sign_wallet_xmr_spend_exact', 'validate_wallet_xmr_spend_signed'].every(name => typeof xmr[name] === 'function'))
        throw new Error('Complete wallet XMR spend support is unavailable.');
      return walletXmrSpend;
    }
    if (asset === 'wow') return walletWowSpend;
    throw new Error('Wallet privacy asset refused.');
  },
});

/** Offline, first-account ETH only. No raw digest, calldata or arbitrary path. */
export type EthTransfer = Readonly<{
  /** If set, to and value are the token recipient and base units. WASM constructs the contract call. */
  token?: 'USDC' | 'USDT' | 'DAI';
  type: 'eip1559';
  chainId: 1;
  nonce: number;
  gas: bigint;
  to: string;
  value: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}>;

function ethFields(transfer: EthTransfer): string {
  const { type, ...fields } = transfer;
  if (type !== 'eip1559' || !Number.isSafeInteger(fields.nonce)) {
    throw Error('Invalid ETH transfer type or nonce.');
  }
  return JSON.stringify(fields, (_, v) => typeof v === 'bigint' ? v.toString() : v);
}

export const eth = {
  address: (seed: Uint8Array): `0x${string}` => wasm.eth_address(seed),
  review: (transfer: EthTransfer): { to: `0x${string}`; unsigned: `0x${string}` } =>
    JSON.parse(wasm.eth_review_transfer(ethFields(transfer))),
  sign: (seed: Uint8Array, transfer: EthTransfer, from: string, reviewed: string):
    { raw: `0x${string}`; hash: `0x${string}` } =>
    JSON.parse(wasm.eth_sign_transfer(seed, ethFields(transfer), from, reviewed)),
};
