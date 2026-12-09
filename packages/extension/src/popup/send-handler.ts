import {prefetchPublicXmrDecoys} from './xmr-decoy-prefetch';
import {PaymentFeeRefusal} from './fee-plan-refusal';
import {assertUnsignedUtxoFeePlan,assertSignedUtxoFeePlan} from './utxo-fee-plan';
import {captureSendFeeScope,approveExactFee,approveFeeOrMandate,type SendFeeScope,type FeeAsset} from './send-fee-consent';
import {exactCryptonoteFeePlan} from './cryptonote-fee-plan';
/**
 * Send handler: turns SendWizard's `onSubmit({ assetId, atomic, recipient })`
 * into a real network transaction.
 *
 * Per-asset dispatch:
 * - BTC / LTC: UTXO fetch → greedy selection → buildPsbt → signPsbt
 *   → extractTx → broadcast.
 * - XMR / WOW: LWS unspent fetch → key-image verification → greedy input
 *   selection → decoy fetch → wasm sign → broadcast.
 * - GRIN: not sent from here. The slatepack ceremony lives in
 *   `grin-flows.ts`; this handler returns an explicit error for it so the
 *   wizard surfaces a real message rather than a fake-success stub.
 *
 * Architecture per `docs/SEND_FLOW.md`. The handler stays inside the
 * extension package because it ties together the asset-specific
 * choices the shell makes (which API endpoint, which derivation path,
 * which fee tier). `@smirk/core` provides the network primitives;
 * `@smirk/wasm` provides the crypto; this glue is platform-side.
 */

import { admitControlledSend, CheckpointRefusal, controlledFailure, sanitizeControlledResult, preparedSend, submitControlled, utxoTransactionId, type AdmittedSend, type ControlledSend } from './send-broadcast-checkpoint';
import { readUtxoScan } from './receive-utxo';
import { signUtxoSessionTransaction } from './utxo-session-signing';
import { authorizeOperation, assertOperationSession } from './operation-auth';
import { enterOrdinaryPrivacySpend } from './ordinary-wow-enrollment';
import {
  WalletKeystore,
  createUtxoSpendPlan,
  assertUtxoSpendLease,
  utxoRecipientOutputBytes,
  utxoRelayWarning,
  estimateP2wpkhVsize,
  LtcLedgerRefusal,
  type LtcSpendLease,
  chainProviders,
  api,
  readEffectiveBackendConfig,
  smirkBackendBinding,
  applyRelayFloor,
  utxoAddressAt,
  type UnlockedWallet,
  fetchDecoyRings,
} from '@smirk/core';
import { assertPrivacySpendAdmission, WowLedgerRefusal, type WowSpendAdmission } from '@smirk/core/internal/wallet-authority';
import { storage, utxoSpendLedger, walletKeystore } from './singletons';
import { mustGetAsset } from '@smirk/assets';
import {
  bitcoin as wasmBitcoin,
  monero as wasmMonero,
  type BtcNetwork,
} from '@smirk/wasm';
import type { SendSubmitResult } from '@smirk/ui';
import { recordSend, sendJournalKey } from './send-journal';

function bytesToHex(b: Uint8Array): string {
  return Array.from(b)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Normalize an LWS output's `subaddr_index` into "the index to pass to the
 * signer", or `undefined` for the primary address.
 *
 * `undefined` is returned for BOTH "the backend didn't say" (legacy flat
 * dialect) and an explicit `(0, 0)`: Monero's primary address IS account 0 /
 * minor 0, and the wasm spend path treats an absent index and `(0,0)`
 * identically. Collapsing them here means the primary-output payload is
 * byte-identical to the pre-subaddress one.
 *
 * Anything malformed (non-integer, negative) is treated as primary rather than
 * passed through: a bogus index would silently produce a key image that does
 * not match the output, and the send would be rejected at submit. Primary is
 * the only value we can reason about without server input.
 */
function subaddrOf(out: {
  subaddr_index?: { major: number; minor: number };
}): { major: number; minor: number } | undefined {
  const s = out.subaddr_index;
  if (!s) return undefined;
  const ok = (v: number) => Number.isInteger(v) && v >= 0;
  if (!ok(s.major) || !ok(s.minor)) return undefined;
  if (s.major === 0 && s.minor === 0) return undefined;
  return { major: s.major, minor: s.minor };
}

/**
 * Parse a `WasmResult` envelope JSON (`{ success, data?, error? }`) and
 * return `data` on success. Throws with the envelope's `error` on failure.
 */
function parseWasmResult<T>(json: string): T {
  const parsed = JSON.parse(json) as { success: boolean; data?: T; error?: string };
  if (!parsed.success) {
    throw new Error(parsed.error ?? 'wasm call returned success=false with no error');
  }
  if (parsed.data === undefined) {
    throw new Error('wasm call returned success=true with no data');
  }
  return parsed.data;
}

/**
 * Largest atomic amount the CryptoNote wire format can carry (u64 max).
 *
 * The bound that matters is the protocol's, not JavaScript's: atomic amounts
 * travel as BigInt here and as decimal strings across the wasm boundary, so
 * values above 2^53 are exact the whole way.
 */
const MAX_U64_ATOMIC = 2n ** 64n - 1n;

/** Conservative input weight, exact recipient output, optional BIP84 change and memo. */
function estimateVsize(numInputs: number, numOutputs: number, extraVbytes = 0, recipientBytes = 31): number {
  return estimateP2wpkhVsize(numInputs, [recipientBytes, ...(numOutputs === 2 ? [31] : []), ...(extraVbytes ? [extraVbytes] : [])]);
}

/**
 * vbytes an `OP_RETURN` output carrying `memo` adds: 8-byte value, 1-byte
 * script length, OP_RETURN, a push opcode (OP_PUSHDATA1 + length above 75
 * bytes), and the payload.
 */
export function opReturnVbytes(memo: string | undefined): number {
  if (memo === undefined) return 0;
  const len = new TextEncoder().encode(memo).length;
  return 8 + 1 + 1 + (len > 75 ? 2 : 1) + len;
}

/**
 * Selected input set + per-output amounts.
 *
 * In **sweep** mode: numOutputs = 1, no change output ever, recipient
 * gets `sum(inputs) - feeSat`. Source address ends at 0.
 *
 * In **normal** mode: numOutputs = 2 unless change would be dust
 * (< 294 sat), in which case the dust is forfeit to the miner and we
 * fall back to numOutputs = 1. recipient gets the user-entered
 * amount, change gets the rest.
 */
interface SelectedSet {
  inputs: Array<{ txid: string; vout: number; value: number }>;
  /** Amount the recipient will receive (in atomic units). */
  recipientSat: number;
  /** Change amount; 0 means no change output. */
  changeSat: number;
  /** Computed fee. */
  feeSat: number;
}

/**
 * Sweep all UTXOs into a single 1-output tx to the recipient. Fee comes
 * out of the recipient amount: user pays the fee implicitly. Final
 * source-address balance is exactly 0.
 */
function selectUtxosForSweep(
  utxos: Array<{ txid: string; vout: number; value: number; height: number }>,
  feeRateSatPerVb: number,
  recipientBytes: number,
): SelectedSet | { error: string } {
  if (utxos.length === 0) {
    return { error: 'No spendable UTXOs to sweep' };
  }
  const inputs = utxos.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value }));
  const total = inputs.reduce((s, i) => s + i.value, 0);
  const feeSat = Math.ceil(estimateVsize(inputs.length, 1, 0, recipientBytes) * feeRateSatPerVb);
  if (!Number.isSafeInteger(feeSat)) return { error: 'Transaction fee exceeds the supported amount range.' };
  const recipientSat = total - feeSat;
  if (recipientSat <= 0) {
    return {
      error: `Sweep impossible: total ${total} sat ≤ fee ${feeSat} sat at ${feeRateSatPerVb} sat/vB`,
    };
  }
  return { inputs, recipientSat, changeSat: 0, feeSat };
}

/**
 * Normal greedy UTXO selection: largest-first until selected ≥ amount + fee.
 *
 * Fee depends on input count, which depends on selection, so we
 * loop: start with 1 input, compute fee, add inputs if short, retry.
 * Caps at 50 iterations as a sanity bound (caller's UTXO set should
 * never need more).
 */
function selectUtxos(
  utxos: Array<{ txid: string; vout: number; value: number; height: number }>,
  targetSat: number,
  feeRateSatPerVb: number,
  extraVbytes = 0,
  recipientBytes = 31,
): SelectedSet | { error: string } {
  // Sort largest-first. Confirmed-only would be more conservative;
  // for v0.3 we include unconfirmed (height === 0): explorers + LWS
  // agree on RBF semantics for our paths.
  const sorted = [...utxos].sort((a, b) => b.value - a.value);

  const selected: typeof sorted = [];
  let selectedSat = 0;
  // We always produce 1-2 outputs (recipient + optional change).
  // Start with both, recompute if change ends up dust.
  let numOutputs = 2;

  for (let iter = 0; iter < 50; iter++) {
    // Add the next largest UTXO until we cover target + fee.
    while (
      selectedSat <
        targetSat + estimateVsize(selected.length, numOutputs, extraVbytes, recipientBytes) * feeRateSatPerVb &&
      selected.length < sorted.length
    ) {
      const next = sorted[selected.length]!;
      selected.push(next);
      selectedSat += next.value;
    }

    const feeSat = Math.ceil(estimateVsize(selected.length, numOutputs, extraVbytes, recipientBytes) * feeRateSatPerVb);
    if (!Number.isSafeInteger(feeSat)) return { error: 'Transaction fee exceeds the supported amount range.' };
    const changeSat = selectedSat - targetSat - feeSat;

    if (changeSat < 0) {
      // Even with every UTXO selected we can't cover it.
      return {
        error: `Insufficient funds: have ${selectedSat} sat, need ${targetSat + feeSat} sat (target + fee)`,
      };
    }

    // If change would be dust (sub-294 sat for P2WPKH), drop the
    // change output and let the excess go to the miner. Recompute
    // fee with 1 output instead of 2.
    if (changeSat > 0 && changeSat < 294 && numOutputs === 2) {
      numOutputs = 1;
      continue;
    }

    return {
      inputs: selected.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value })),
      recipientSat: targetSat,
      changeSat: numOutputs === 1 ? 0 : changeSat,
      feeSat: numOutputs === 1 ? selectedSat - targetSat : feeSat,
    };
  }
  return { error: 'UTXO selection did not converge (too many inputs needed)' };
}

/**
 * Send BTC or LTC.
 *
 * Flow: UTXO fetch → selection (sweep-all or greedy) → buildPsbt →
 * signPsbt → extractTx → broadcast. BIP84 inputs pay an admitted recipient;
 * change goes back to the from-address (Smirk's single-address scheme;
 * see `docs/SEND_FLOW.md`).
 *
 * Caller supplies the fee rate (chosen via Compose-screen fee picker)
 * and the sweep flag: no hidden defaults or magic multipliers here.
 *
 * - `feeRateSatPerVb`: rate the user picked from the fee tiers shown
 *   on the Compose screen (Fast / Normal / Slow).
 * - `sweep`: when true, ignore `amountAtomic` and send **every UTXO**
 *   to `toAddress` as a single 1-output tx; recipient gets
 *   `sum(utxos) - fee`, source address ends at exactly 0. When false,
 *   normal greedy selection: recipient gets `amountAtomic`, change
 *   (if non-dust) goes back to from-address.
 *
 * Throws on missing keys, surfaces all other errors as
 * `{ ok: false, error }` for the wizard to display.
 */
async function sendBtcLtc(
  wallet: UnlockedWallet,
  asset: 'btc' | 'ltc',
  amountAtomic: bigint,
  toAddress: string,
  feeRateSatPerVb: number,
  sweep: boolean,
  /**
   * UTXO ids (`${txid}:${vout}`) of inputs spent by still-pending
   * sends from this wallet. We exclude these from selection so a
   * fast second-send doesn't try to spend a UTXO that's already in
   * the mempool: Electrum would reject as "missing inputs".
   */
  excludeInputs: Set<string>,
  /**
   * Optional swap memo, written as a trailing zero-value `OP_RETURN` output
   * (THORChain reads its swap instruction there). Never combined with sweep:
   * a swap deposit is an exact amount the quote was priced on.
   */
  memo?: string,
  controlled?: AdmittedSend,
  ltcLease?: LtcSpendLease,
  feeScope?: SendFeeScope,
  beforeBroadcast?: (txid: string) => Promise<void>,
): Promise<SendSubmitResult> {
  if (!feeScope) throw Error('Exact fee consent scope is required.');
  feeScope.current();
  const lease = assertUtxoSpendLease(ltcLease, wallet, asset);
  if (lease.mode !== 'ledger') throw new LtcLedgerRefusal('ledger_not_enrolled');
  const recipientBytes = utxoRecipientOutputBytes(asset, toAddress);
  if (recipientBytes === null) return { ok: false, error: `Not a valid ${asset.toUpperCase()} address` };
  if (memo !== undefined && sweep) {
    return { ok: false, error: 'A swap deposit cannot be a sweep. Enter the quoted amount.' };
  }
  if (!wallet.mnemonic && !wallet.sessionSecrets?.[asset]) {
    return { ok: false, error: 'Signing keys are unavailable. Unlock the wallet again.' };
  }

  const fromAddress = (wallet.addresses as unknown as Record<string, string | undefined>)[asset];
  if (!fromAddress) {
    return { ok: false, error: `No ${asset.toUpperCase()} address in wallet` };
  }

  const provider = lease.provider;
  lease.assertCurrent();
  const scan = await readUtxoScan(wallet, asset, lease);
  const refs = scan?.refs;
  const coin = asset === 'btc' ? 0 : 2;
  const singlePath = `m/84'/${coin}'/0'/0/0`;

  // 1. Fetch UTXOs and filter out any we've already spent in a
  //    still-pending tx (Electrum may not have reflected the spend
  //    yet). Without this filter, a fast second-send picks the
  //    largest UTXO, which is the one we just spent, and Electrum
  //    rejects with "missing inputs / already in mempool".
  //
  //    In fresh-address mode we fetch across the whole address book
  //    (receive + reserved change indices) via the multi endpoint, so
  //    every returned UTXO carries its own owning-address + master path
  //    tag; the signer uses that tag and never re-guesses (money gate G9).
  type WalletUtxo = {
    txid: string;
    vout: number;
    value: number;
    height: number;
    masterPath?: string;
    address?: string;
  };
  let fetchedUtxos: WalletUtxo[];
  if (refs) {
    const resp = await provider.listOutputsMulti(refs);
    if (resp.error || !resp.data) {
      return { ok: false, error: resp.error ?? 'Failed to fetch UTXOs' };
    }
    fetchedUtxos = resp.data.utxos;
  } else {
    const utxosResp = await provider.listOutputs(fromAddress);
    if (utxosResp.error || !utxosResp.data) {
      return { ok: false, error: utxosResp.error ?? 'Failed to fetch UTXOs' };
    }
    fetchedUtxos = utxosResp.data.utxos;
  }

  await scan?.book.read();
  lease.assertCurrent();
  const held = lease.excludedInputs();
  const utxos = fetchedUtxos.filter((u) => !excludeInputs.has(`${u.txid}:${u.vout}`) && !held.has(`${u.txid}:${u.vout}`));
  if (utxos.length === 0) {
    if (fetchedUtxos.length > 0) {
      return {
        ok: false,
        error:
          'All UTXOs at this address are tied up in recent sends — wait for confirmation and try again.',
      };
    }
    return { ok: false, error: 'No spendable UTXOs at this address' };
  }

  // Owning-address + path tag map, keyed by `txid:vout`. In fresh mode this
  // comes straight off the tagged multi listing; in single-address mode it's
  // the fixed primary leaf. Selection below only carries `{txid,vout,value}`,
  // so we recover each selected input's path/owner from this map: the path
  // is never re-derived from the amount or re-guessed (money gate G9).
  const tagByOutpoint = new Map<string, { masterPath: string; ownerAddress?: string }>();
  for (const u of utxos) {
    if (refs && (!u.masterPath || !u.address)) return { ok: false, error: 'An input is missing its owning address.' };
    tagByOutpoint.set(`${u.txid}:${u.vout}`, {
      masterPath: refs ? u.masterPath! : singlePath,
      ...(refs && u.address ? { ownerAddress: u.address } : {}),
    });
  }

  // 2. UTXO selection. Sweep ignores amountAtomic; normal mode uses it.
  let selection: SelectedSet;
  if (sweep) {
    const r = selectUtxosForSweep(utxos, feeRateSatPerVb, recipientBytes);
    if ('error' in r) return { ok: false, error: r.error };
    selection = r;
  } else {
    const target = Number(amountAtomic);
    if (target > Number.MAX_SAFE_INTEGER) {
      return { ok: false, error: 'Amount exceeds JS-safe-integer range' };
    }
    const r = selectUtxos(utxos, target, feeRateSatPerVb, opReturnVbytes(memo), recipientBytes);
    if ('error' in r) return { ok: false, error: r.error };
    selection = r;
  }

  // Quote the next change address without reserving it. A canceled quote leaves the gap intact.
  const changeIndex = scan?.freshChange && selection.changeSat > 0 ? (await scan.book.read()).changeNext : undefined;
  const changeAddress = changeIndex === undefined ? fromAddress : utxoAddressAt(asset, scan!.xpub, 1, changeIndex);

  // Detach selected public inputs from a mutable provider response before review.
  selection = JSON.parse(JSON.stringify(selection));
  if (![selection.recipientSat,selection.changeSat,selection.feeSat,...selection.inputs.map(input=>input.value)].every(value=>Number.isSafeInteger(value)&&value>=0)) throw new PaymentFeeRefusal('The selected payment amounts exceed the supported range.');
  const exactPlan = JSON.stringify({asset,selection,toAddress,changeAddress,memo,feeRateSatPerVb});
  const feeApproval = await approveFeeOrMandate(feeScope,{asset,destination:toAddress,amountAtomic:String(selection.recipientSat),maxFeeAtomic:String(selection.feeSat)},
    exactPlan,fromAddress,selection.inputs.map(input=>`${input.txid}:${input.vout}`),sweep,controlled);
  feeApproval.assertCurrent(JSON.stringify({asset,selection,toAddress,changeAddress,memo,feeRateSatPerVb}));
  if (controlled) {
    try { controlled.assertCurrent(); } catch (error) { return controlledFailure(error); }
  }
  assertOperationSession(wallet);
  lease.assertCurrent();
  const operation = await lease.reserve(createUtxoSpendPlan(asset, {
    inputs: selection.inputs.map(input => ({ ...input, ownerAddress: tagByOutpoint.get(`${input.txid}:${input.vout}`)?.ownerAddress ?? fromAddress })),
    destination: toAddress, amount: selection.recipientSat,
    changeAddress, change: selection.changeSat, fee: selection.feeSat, feeRate: feeRateSatPerVb,
    ...(memo !== undefined ? { memo } : {}),
  }));
  lease.assertCurrent();
  // An unsigned failure retains its hold until explicit pre-intent release.
  let txHex: string;
  if (wallet.sessionSecrets?.[asset]) {
    try {
      feeApproval.consume(exactPlan);
      txHex = signUtxoSessionTransaction({
        wallet, asset,
        inputs: selection.inputs.map((input) => ({
          ...input,
          masterPath: tagByOutpoint.get(`${input.txid}:${input.vout}`)?.masterPath ?? singlePath,
          ...(tagByOutpoint.get(`${input.txid}:${input.vout}`)?.ownerAddress
            ? { ownerAddress: tagByOutpoint.get(`${input.txid}:${input.vout}`)!.ownerAddress! } : {}),
        })),
        recipientAddress: toAddress, recipientSat: selection.recipientSat,
        changeAddress, changeSat: selection.changeSat, feeSat: selection.feeSat,
        ...(memo !== undefined ? { opReturnMemo: memo } : {}),
      });
    } catch (e) {
      return { ok: false, error: `Sign transaction failed: ${e instanceof Error ? e.message : 'Unknown signing error'}` };
    }
  } else {
  // 3. Build the unsigned PSBT. Each input carries the path (and, in fresh
  //    mode, the owner-address tag for the fail-closed G9 script assertion)
  //    resolved from `tagByOutpoint`.
  const network: BtcNetwork = asset === 'btc' ? 'btc-mainnet' : 'ltc-mainnet';
  let unsignedPsbt: string;
  try {
    unsignedPsbt = wasmBitcoin.buildPsbt({
      network,
      inputs: selection.inputs.map((i) => {
        const tag = tagByOutpoint.get(`${i.txid}:${i.vout}`);
        return {
          txid: i.txid,
          vout: i.vout,
          valueSat: i.value,
          masterPath: tag?.masterPath ?? singlePath,
          ...(tag?.ownerAddress ? { ownerAddress: tag.ownerAddress } : {}),
        };
      }),
      recipientAddress: toAddress,
      recipientSat: selection.recipientSat,
      ...(selection.changeSat > 0
        ? { changeAddress, changeSat: selection.changeSat }
        : {}),
      ...(memo !== undefined ? { opReturnMemo: memo } : {}),
      mnemonic: wallet.mnemonic!,
      passphrase: '',
    });
  } catch (e) {
    return { ok: false, error: `Build PSBT failed: ${e instanceof Error ? e.message : String(e)}` };
  }

  // 5. Sign. signPsbt's masterPath is the *account* level: its
  //    descendant resolves against bip32_derivation entries we put
  //    in during build.
  let signedJson: string;
  try {
    assertUnsignedUtxoFeePlan(unsignedPsbt,{asset,inputs:selection.inputs.map(input=>({...input,ownerAddress:tagByOutpoint.get(`${input.txid}:${input.vout}`)?.ownerAddress??fromAddress})),
      destination:toAddress,amount:selection.recipientSat,changeAddress,change:selection.changeSat,fee:selection.feeSat,...memo!==undefined?{memo}:{}});
    feeApproval.consume(exactPlan);
    signedJson = wasmBitcoin.signPsbt(
      wallet.mnemonic!,
      '',
      network,
      `m/84'/${asset === 'btc' ? 0 : 2}'/0'`,
      unsignedPsbt,
    );
  } catch (e) {
    return { ok: false, error: `Sign PSBT failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  const parsed = JSON.parse(signedJson) as {
    psbt: string;
    inputs_total: number;
    inputs_signed: number;
  };
  if (parsed.inputs_signed !== parsed.inputs_total) {
    return {
      ok: false,
      error: `Only signed ${parsed.inputs_signed} of ${parsed.inputs_total} inputs — derivation mismatch?`,
    };
  }

  // 6. Extract tx hex.
  try {
    txHex = wasmBitcoin.extractTx(parsed.psbt);
  } catch (e) {
    return { ok: false, error: `Extract tx failed: ${e instanceof Error ? e.message : String(e)}` };
  }

  }

  feeApproval.assertCurrent(exactPlan);
  assertSignedUtxoFeePlan(txHex,{asset,inputs:selection.inputs.map(input=>({...input,ownerAddress:tagByOutpoint.get(`${input.txid}:${input.vout}`)?.ownerAddress??fromAddress})),
    destination:toAddress,amount:selection.recipientSat,changeAddress,change:selection.changeSat,fee:selection.feeSat,...memo!==undefined?{memo}:{}});
  const commitChange = async () => {
    const current = () => {
      feeApproval.assertCurrent(exactPlan);
      lease.assertCurrent();
      controlled?.assertCurrent();
    };
    current();
    if (scan && changeIndex !== undefined) await scan.book.commitChange(changeIndex, current);
    current();
  };

  let txid: string;
  if (controlled) {
    try {
      if (![selection.recipientSat, selection.feeSat, ...selection.inputs.map((i) => i.value)].every(Number.isSafeInteger)) throw new Error('unsafe atomic amount');
      txid = utxoTransactionId(txHex);
      const statement = preparedSend(controlled, {
        asset, walletFingerprint: wallet.fingerprint, sourceAddress: fromAddress,
        destination: toAddress, amountAtomic: String(selection.recipientSat), feeAtomic: String(selection.feeSat),
        inputIds: selection.inputs.map((i) => `${i.txid}:${i.vout}`), signedWire: txHex, txid,
      });
      const result = await submitControlled(controlled, statement, async () => {
        await commitChange();
        return (await operation.submit(txHex)).ok;
      });
      if (!result.ok) return result;
    } catch (error) { return controlledFailure(error); }
  } else {
    await commitChange();
    if (beforeBroadcast) {
      await beforeBroadcast(utxoTransactionId(txHex));
      feeApproval.assertCurrent(exactPlan);
      lease.assertCurrent();
    }
    const result = await operation.submit(txHex);
    if (!result.ok) {
      const relayWarning = utxoRelayWarning(result.relayWarning);
      return {
        ok: false,
        submissionUnknown: true,
        error: result.error ?? 'Payment submission outcome unknown; intent retained.',
        ...(relayWarning ? { relayWarning } : {}),
      };
    }
    txid = result.txid;
  }

  // Record the destination. It is recoverable from the chain for a UTXO send,
  // but only by someone who already knows which output was the recipient's and
  // which was change, so the wallet keeps its own answer.
  recordSendFor(wallet, {
    txid,
    asset,
    destination: toAddress,
    amountAtomic: String(selection.recipientSat),
    feeAtomic: String(selection.feeSat),
    createdAt: Date.now(),
  });

  return {
    ok: true,
    txid,
    amountAtomic: BigInt(selection.recipientSat),
    feeAtomic: BigInt(selection.feeSat),
    inputs: selection.inputs.map((i) => `${i.txid}:${i.vout}`),
    inputsTotalAtomic: selection.inputs.reduce(
      (acc, i) => acc + BigInt(i.value),
      0n,
    ),
  };
}

/**
 * Send XMR or WOW.
 *
 * Flow: get_unspent_outs → greedy input selection (iterating fee estimate
 * with the wasm helper) → get_random_outs (ring-size − 1 decoys per
 * input, distributed across inputs) → wasm.sign_transaction → broadcast
 * of the signed tx hex. Only the signed transaction is submitted; the
 * rationale for withholding the recipient and amount is at the submit
 * call below.
 *
 * No fee picker. Fee comes from LWS's `per_byte_fee` (rounded to
 * `fee_mask`); change always goes back to the account's PRIMARY address.
 * Sweep is supported: it selects every spendable output and sends
 * sum(inputs) − fee.
 *
 * Subaddresses: each unspent output carries the `subaddr_index` the LWS
 * attributed it to, and that index is threaded verbatim into BOTH the
 * key-image computation and the wasm signing params. It is never
 * re-derived or guessed. A subaddress output's key image folds the
 * subaddress secret into the key offset, so spending one under the
 * primary index yields a key image the network rejects and strands the
 * output. Absent or `(0,0)` means the primary address and the call is
 * byte-identical to the pre-subaddress path, which is what every output
 * looks like while `ENABLE_SUBADDRESS_RECEIVE` is off (nothing ever
 * hands out a subaddress, so nothing can be received on one).
 *
 * Privacy-critical: every transaction must use a fresh `outgoing_view_key`
 * from OS randomness. That happens inside `wasm.sign_transaction`:
 * NEVER hardcoded, never zero-init. Pre-2026-05-10 the wasm had a
 * `Zeroizing::new([0u8; 32])` bug there that killed amount privacy on
 * every Smirk XMR/WOW tx; the regression test
 * `test_outgoing_view_key_is_fresh_per_call` guards it now.
 */
type BeforePrivacyBroadcast = (txid: string) => Promise<void>;

async function sendXmrWow(
  wallet: UnlockedWallet, asset: 'xmr' | 'wow', amountAtomic: bigint, toAddress: string,
  excludeInputs: Set<string>, sweep: boolean, memo?: string, controlled?: AdmittedSend, feeScope?: SendFeeScope,
  beforePrivacyBroadcast?: BeforePrivacyBroadcast,
): Promise<SendSubmitResult> {
  if (!feeScope) throw Error('Exact fee consent scope is required.');
  feeScope.current();
  if (asset === 'xmr' && !controlled && api.getWalletApiStyle() === 'namespaced') {
    // Fetch a small decoy sample before opening the spend ledger. A cold node
    // can take more time than the ledger grants for approving a payment.
    const walletSignal = walletKeystore.captureSessionSignal(wallet);
    const signal = feeScope.signal ? AbortSignal.any([walletSignal, feeScope.signal]) : walletSignal;
    if (!await prefetchPublicXmrDecoys(api, signal, feeScope.current)) {
      return { ok: false, error: 'No XMR was sent. Your wallet server couldn’t load the payment data. Wait a moment and try again.' };
    }
  }
  let admission = await enterOrdinaryPrivacySpend(wallet, asset, feeScope.signal).catch(error => {
    feeScope.current();
    throw error;
  });
  try {
    feeScope.current();
    assertPrivacySpendAdmission(admission,wallet,asset);
    if (admission.mode === 'ledger') {
      if (memo !== undefined) return { ok: false, error: `${asset.toUpperCase()} payments with a swap memo are unavailable.` };
      const gate = WalletKeystore.privacySpendGateFor(wallet,asset);
      let pendingInputs: { inputs: string[]; inputsTotalAtomic: bigint } | undefined;
      const reserved = await gate.reserveOrdinaryWalletSend(admission, { recipient: toAddress, amountAtomic: amountAtomic.toString(), sweep,
        excludedKeyImages: new Set(excludeInputs), authorizeFee:async(planJson:string)=>{
          const plan = JSON.parse(planJson) as {
            recipient: { address: string; amount: string }; maxFee: string;
            inputs: { keyImage32: string; amount: string }[];
          };
          const approval = await approveExactFee(feeScope, {
            asset, destination: plan.recipient.address, amountAtomic: plan.recipient.amount, maxFeeAtomic: plan.maxFee,
          }, planJson);
          // Core verifies this same plan before reserving. The local balance overlay
          // can retire the debit once LWS reflects these exact inputs.
          pendingInputs = {
            inputs: plan.inputs.map(input => input.keyImage32),
            inputsTotalAtomic: plan.inputs.reduce((total, input) => total + BigInt(input.amount), 0n),
          };
          return () => approval.consume(planJson);
        } }, controlled);
      admission = reserved.admission;
      feeScope.current();
      const signed = await gate.prepareAndSignExact(admission, reserved.reference);
      feeScope.current();
      if (signed.phase !== 'Signed' || !signed.feeAtoms || !signed.txid32) throw new WowLedgerRefusal('signed_missing');
      let txid: string;
      if (controlled) {
        const submitted = await gate.broadcastControlledSignedOnce(admission, reserved.reference, controlled);
        if (!submitted.outcome.ok) return submitted.outcome;
        txid = submitted.broadcast.txid32;
      } else {
        if (beforePrivacyBroadcast) {
          await beforePrivacyBroadcast(signed.txid32);
          feeScope.current();
          assertPrivacySpendAdmission(admission, wallet, asset);
        }
        const broadcast = await gate.broadcastSignedOnce(admission, reserved.reference);
        if (broadcast.state !== 'submitted') {
          await gate.reconcileSignedAttempt(admission, reserved.reference);
          return { ok: false, submissionUnknown: true, error: `${asset.toUpperCase()} submission is uncertain. The signed payment remains saved; check its status before sending again.` };
        }
        txid = broadcast.txid32;
      }
      recordSendFor(wallet, { txid, asset, destination: toAddress,
        amountAtomic: reserved.amountAtomic, feeAtomic: signed.feeAtoms, createdAt: Date.now() });
      return { ok: true, txid, amountAtomic: BigInt(reserved.amountAtomic), feeAtomic: BigInt(signed.feeAtoms), ...pendingInputs };
    }
    admission.assertLegacySpend();
    const excluded = new Set([...excludeInputs, ...admission.excludedKeyImages()]);
    return await sendXmrWowLegacy(wallet, asset, amountAtomic, toAddress, excluded, sweep, memo, controlled, admission, feeScope, beforePrivacyBroadcast);
  } catch (error) {
    if (controlled) return controlledFailure(error);
    throw error;
  } finally { await admission.close(); }
}

async function sendXmrWowLegacy(
  wallet: UnlockedWallet,
  asset: 'xmr' | 'wow',
  amountAtomic: bigint,
  toAddress: string,
  /**
   * Lowercase-hex computed key images of inputs spent by still-pending
   * sends from this wallet. We exclude these from selection: the LWS
   * `spend_key_images` filter (Phase 1) catches outputs the *server*
   * thinks are spent, but doesn't catch the window where we just
   * broadcast a tx and LWS hasn't yet reflected it. This cache covers
   * that window.
   */
  excludeInputs: Set<string>,
  /**
   * Sweep mode: select every spendable output, send `sum(inputs) − fee`
   * to recipient, no meaningful change. `amountAtomic` is ignored.
   * RingCT requires a 2-output minimum, so monero-oxide will still
   * create a small/zero-value change output to the sender's own
   * address; that's protocol-mandated padding, not "real" change.
   */
  sweep: boolean,
  /**
   * Optional swap memo, carried as `tx_extra` arbitrary data (THORChain reads
   * its swap instruction there). Never combined with sweep: a swap deposit is
   * an exact amount the quote was priced on.
   */
  memo?: string,
  controlled?: AdmittedSend,
  wowAdmission?: WowSpendAdmission,
  feeScope?: SendFeeScope,
  beforePrivacyBroadcast?: BeforePrivacyBroadcast,
): Promise<SendSubmitResult> {
  if (!feeScope) throw Error('Exact fee consent scope is required.');
  feeScope.current();
  if(!wowAdmission)throw Error('Selected payment admission required.');
  assertPrivacySpendAdmission(wowAdmission,wallet,asset);
  wowAdmission?.assertLegacySpend();
  const fromAddress = wallet.addresses[asset];
  if (!fromAddress) {
    return { ok: false, error: `No ${asset.toUpperCase()} address in wallet` };
  }
  if (memo !== undefined && sweep) {
    return { ok: false, error: 'A swap deposit cannot be a sweep. Enter the quoted amount.' };
  }
  // The memo adds its bytes plus a few bytes of tx_extra framing to the
  // transaction. Price them into selection so the signer's own fee check
  // cannot come up short after the inputs are chosen.
  const memoFeeBytes = memo === undefined ? 0n : BigInt(new TextEncoder().encode(memo).length + 8);
  const keys = wallet.keys[asset];
  const viewKeyHex = bytesToHex(keys.privateViewKey);
  const spendKeyHex = bytesToHex(keys.privateSpendKey);

  // 1. Fetch unspent outputs from LWS. The endpoint applies a server-side
  //    lock-window cushion (XMR ≥10 confs, WOW ≥4 confs) so anything
  //    returned here is past lock-time. BUT LWS still returns outputs
  //    that look spendable to it without the spend key, including ones
  //    we've already spent (the spend-key-images list ships candidates
  //    the daemon flagged, and we have to verify them ourselves).
  const unspentResp = await chainProviders.lws(asset).listOutputs(fromAddress, viewKeyHex);
  wowAdmission?.assertLegacySpend();
  if (unspentResp.error || !unspentResp.data) {
    return { ok: false, error: unspentResp.error ?? 'Failed to fetch unspent outputs' };
  }
  const { outputs: lwsOutputs, per_byte_fee, fee_mask } = unspentResp.data;
  if (lwsOutputs.length === 0) {
    return { ok: false, error: 'No spendable outputs at this address' };
  }

  // 1a. Compute every output's key image up front, then exclude:
  //     (a) outputs whose key image matches one of the server's
  //         `spend_key_images` candidates (LWS-reflected spend), and
  //     (b) outputs whose key image is in `excludeInputs` (a still-
  //         pending send from this wallet; LWS hasn't reflected yet).
  //     Each kept output is annotated with its key image so the post-
  //     send pendingOutgoing entry can capture them for the next call.
  //     Bug closed by (a) alone: legacy 500 on second-WOW-send after
  //     spent output was reused. Bug closed by (b): mempool double-
  //     spend rejection when two sends fire before LWS reflects the
  //     first.
  type SpendableOutput = (typeof lwsOutputs)[number] & { keyImage: string };
  const spendableOutputs: SpendableOutput[] = [];
  let blockedByLocalCache = 0;
  for (const out of lwsOutputs) {
    // Subaddress the LWS attributed this output to. Absent (legacy backend) or
    // `(0,0)` is the primary address: pass `undefined` so the wasm call is the
    // exact pre-subaddress call. A non-primary index MUST reach both the key
    // image here and the signing params below, or the output is unspendable.
    const sub = subaddrOf(out);
    let computedKi: string;
    try {
      const kiJson = wasmMonero.computeKeyImage(
        viewKeyHex,
        spendKeyHex,
        out.tx_pub_key,
        out.index,
        sub?.major,
        sub?.minor,
      );
      computedKi = parseWasmResult<string>(kiJson).toLowerCase();
    } catch (e) {
      // Failure to compute key image is unusual; fall back to treating
      // this output as spent to be safe (would rather skip than risk
      // double-spend rejection at submit).
      if (!controlled) console.warn('[smirk send xmr/wow] key-image compute failed; skipping output', {
        global_index: out.global_index,
        error: e instanceof Error ? e.message : String(e),
      });
      continue;
    }
    // LWS-reported spend (server-side reconciliation already happened).
    const lwsSaysSpent = out.spend_key_images.some(
      (ki) => ki.toLowerCase() === computedKi,
    );
    if (lwsSaysSpent) continue;
    // Local pending-outgoing cache (we spent this; LWS hasn't seen yet).
    if (excludeInputs.has(computedKi)) {
      blockedByLocalCache++;
      continue;
    }
    spendableOutputs.push({ ...out, keyImage: computedKi });
  }
  if (spendableOutputs.length === 0) {
    return {
      ok: false,
      error:
        blockedByLocalCache > 0
          ? 'All outputs are tied up in recent sends — wait for confirmation and try again.'
          : 'No unspent outputs available — recent sends may still be pending. Try again in a minute.',
    };
  }

  // 2. Input selection.
  //
  // - Normal mode: greedy largest-first until sum(inputs) ≥ amount + fee.
  //   Re-estimates fee each loop because each input adds ~2500 bytes
  //   to the RingCT signature, so n changes the target each iteration.
  //
  // - Sweep mode: select every spendable output. amount = sum − fee
  //   (computed once, since N is known). RingCT requires a 2-output
  //   minimum, so monero-oxide will still write a small/zero-value
  //   change output to fromAddress: protocol-mandated padding, not
  //   "real" change. Any tiny residual (estimated_fee − actual_fee,
  //   rounded down to fee_mask granularity) stays with the user.
  // Atomic amounts are strings (may exceed 2^53); sort by BigInt, largest-first.
  const sortedOutputs = [...spendableOutputs].sort((a, b) => {
    const d = BigInt(b.amount) - BigInt(a.amount);
    return d > 0n ? 1 : d < 0n ? -1 : 0;
  });
  const feePerByteBig = BigInt(per_byte_fee);
  const feeMaskBig = BigInt(fee_mask);

  let selected: typeof sortedOutputs;
  let selectedTotal: bigint;
  let feeAtomic: bigint;
  let effectiveAmount: bigint; // amount the recipient receives

  if (sweep) {
    selected = sortedOutputs;
    selectedTotal = selected.reduce((s, o) => s + BigInt(o.amount), 0n);
    const feeJson = wasmMonero.estimateFee(selected.length, 2, feePerByteBig, feeMaskBig);
    let feeNum: number;
    try {
      feeNum = parseWasmResult<number>(feeJson);
    } catch (e) {
      return { ok: false, error: `Fee estimate failed: ${e instanceof Error ? e.message : String(e)}` };
    }
    feeAtomic = BigInt(feeNum);
    if (selectedTotal <= feeAtomic) {
      return {
        ok: false,
        error: `Sweep impossible: have ${selectedTotal} atomic, fee ${feeAtomic} atomic`,
      };
    }
    effectiveAmount = selectedTotal - feeAtomic;
  } else {
    const target = amountAtomic;
    // Selection, fee math and the destination amount are BigInt end-to-end and
    // the amount reaches the signer as a decimal string (`de_u64_flex`), so the
    // only real bound is the protocol's u64. The old 2^53 cap was left over from
    // the JS-number era and rejected legitimate sends: at WOW's 11 decimals it
    // capped a single send at ~90k WOW, an ordinary holding for that chain.
    if (target <= 0n) {
      return { ok: false, error: 'Amount must be greater than zero' };
    }
    if (target > MAX_U64_ATOMIC) {
      return { ok: false, error: 'Amount exceeds the maximum u64 atomic value' };
    }
    const acc: typeof sortedOutputs = [];
    let accTotal = 0n;
    let accFee = 0n;
    let covered = false;
    for (const out of sortedOutputs) {
      acc.push(out);
      accTotal += BigInt(out.amount);
      const feeJson = wasmMonero.estimateFee(acc.length, 2, feePerByteBig, feeMaskBig);
      let feeNum: number;
      try {
        feeNum = parseWasmResult<number>(feeJson);
      } catch (e) {
        return { ok: false, error: `Fee estimate failed: ${e instanceof Error ? e.message : String(e)}` };
      }
      accFee = BigInt(feeNum) + memoFeeBytes * feePerByteBig;
      if (accTotal >= target + accFee) {
        covered = true;
        break;
      }
    }
    if (!covered) {
      return {
        ok: false,
        error: `Insufficient funds: have ${accTotal} atomic, need ${target + accFee} atomic (amount + fee)`,
      };
    }
    selected = acc;
    selectedTotal = accTotal;
    feeAtomic = accFee;
    effectiveAmount = target;
  }

  // Replenish duplicate-heavy pools before signing, within a fixed request bound.
  const ringSize = asset === 'wow' ? 22 : 16;
  const ringsResult = await fetchDecoyRings(
    async (count) => {
      wowAdmission?.assertLegacySpend();
      const response = await chainProviders.lws(asset).getRandomOutputs(count);
      wowAdmission?.assertLegacySpend();
      return response;
    },
    selected.map((o) => o.global_index),
    ringSize - 1,
  );
  if (!ringsResult.ok) return { ok: false, error: ringsResult.error };
  const rings = ringsResult.rings;

  // 4. Build TxParams JSON. Field names are snake_case to match the
  //    Rust serde contract (see crates/smirk-wasm/src/signing.rs::TxParams).
  //    Each input's `subaddr_index` is threaded through only when the output
  //    was actually received on a subaddress; for a primary output the field is
  //    omitted entirely, so the JSON is identical to the pre-subaddress payload
  //    and the Rust side takes its unchanged primary path.
  const inputs = selected.map((out, i) => {
    const sub = subaddrOf(out);
    return {
      output: {
        amount: out.amount,
        public_key: out.public_key,
        tx_pub_key: out.tx_pub_key,
        index: out.index,
        global_index: out.global_index,
        height: out.height,
        rct: out.rct,
        ...(sub ? { subaddr_index: { major: sub.major, minor: sub.minor } } : {}),
      },
      decoys: rings[i] ?? [],
    };
  });
  // Decimal string, never `Number()`: a sweep of a large balance exceeds 2^53
  // atomic units and a JS number would silently round the destination amount.
  // `TxDestination.amount` deserializes with `de_u64_flex`, which takes either.
  const amountStr = effectiveAmount.toString();
  const params = {
    inputs,
    destinations: [{ address: toAddress, amount: amountStr }],
    change_address: fromAddress,
    fee_per_byte: per_byte_fee,
    fee_mask,
    view_key: viewKeyHex,
    spend_key: spendKeyHex,
    network: 'mainnet',
    coin: asset,
    ...(memo !== undefined ? { memo } : {}),
  };

  const quoted=exactCryptonoteFeePlan(params,sweep);
  effectiveAmount=BigInt(quoted.amountAtomic);
  const feeApproval=await approveFeeOrMandate(feeScope,{asset,destination:toAddress,amountAtomic:quoted.amountAtomic,maxFeeAtomic:quoted.feeAtomic},
    quoted.parametersJson,fromAddress,selected.map(input=>input.keyImage),sweep,controlled);
  // 5. Sign. `wasm.sign_transaction` generates a fresh outgoing_view_key
  //    from OsRng internally (see signing.rs::fresh_outgoing_view_key).
  let signed: {
    tx_hex: string;
    tx_hash: string;
    fee: number;
    outgoing_view_key?: string;
    tx_key?: string;
  };
  try {
    controlled?.assertCurrent();
    assertOperationSession(wallet);
    wowAdmission?.assertLegacySpend();
    feeApproval.consume(quoted.parametersJson);
    const signedJson = wasmMonero.signTransaction(quoted.parametersJson);
    signed = parseWasmResult<{
      tx_hex: string;
      tx_hash: string;
      fee: number;
      outgoing_view_key?: string;
      tx_key?: string;
    }>(signedJson);
  } catch (e) {
    return { ok: false, error: `Sign tx failed: ${e instanceof Error ? e.message : String(e)}` };
  }

  feeApproval.assertCurrent(quoted.parametersJson);
  if (!Number.isSafeInteger(signed.fee) || signed.fee < 0 || BigInt(signed.fee)>BigInt(quoted.feeAtomic)) throw Error('The signed fee differs from the approved native plan.');
  if (controlled) {
    try {
      if (!Number.isSafeInteger(signed.fee) || signed.fee < 0) throw new Error('unsafe atomic fee');
      const statement = preparedSend(controlled, {
        asset, walletFingerprint: wallet.fingerprint, sourceAddress: fromAddress,
        destination: toAddress, amountAtomic: effectiveAmount.toString(), feeAtomic: String(signed.fee),
        inputIds: selected.map((s) => s.keyImage), signedWire: signed.tx_hex, txid: signed.tx_hash,
      });
      const result = await submitControlled(controlled, statement, async () => {
        wowAdmission?.assertLegacySpend();
        const response = await chainProviders.lws(asset).broadcast(signed.tx_hex);
        return !response.error && response.data?.success === true;
      });
      if (!result.ok) return result;
    } catch (error) { return controlledFailure(error); }
  } else {
  // 6. Submit. Only the signed tx is sent: the recipient address + amount are NOT
  //    transmitted (the backend broadcasts from the raw tx and no longer uses that
  //    metadata; sending it would leak a sender<->recipient<->amount link to the
  //    operator on every send, including external ones). If the pending-transfer
  //    "you have incoming funds" hint returns, deliver it over the E2EE channel.
  assertOperationSession(wallet);
  wowAdmission?.assertLegacySpend();
  if (beforePrivacyBroadcast) {
    await beforePrivacyBroadcast(signed.tx_hash);
    feeApproval.assertCurrent(quoted.parametersJson);
    wowAdmission.assertLegacySpend();
  }
  const submit = await chainProviders.lws(asset).broadcast(signed.tx_hex);
  if (submit.error || !submit.data || (beforePrivacyBroadcast && submit.data.success !== true)) {
    console.error('[smirk send xmr/wow] submit failed', {
      asset,
      recipient: toAddress,
      amount: amountStr,
      txHash: signed.tx_hash,
      fee: signed.fee,
      inputCount: selected.length,
      backendError: submit.error,
    });
    return { ok: false, error: submit.error ?? 'Submit failed' };
  }

  }

  // Record what only the sender can know. The chain records neither who was
  // paid nor the key a payment proof is built from, and the signing step is the
  // only moment either exists. Best-effort and deliberately after the broadcast
  // succeeded: a receipt must never fail a payment that already went out.
  recordSendFor(wallet, {
    txid: signed.tx_hash,
    asset,
    destination: toAddress,
    amountAtomic: effectiveAmount.toString(),
    feeAtomic: String(signed.fee),
    ...(signed.tx_key ? { txKeyHex: signed.tx_key } : {}),
    ...(signed.outgoing_view_key ? { outgoingViewKeyHex: signed.outgoing_view_key } : {}),
    createdAt: Date.now(),
  });

  return {
    ok: true,
    txid: signed.tx_hash,
    amountAtomic: effectiveAmount,
    feeAtomic: BigInt(signed.fee),
    inputs: selected.map((s) => s.keyImage),
    inputsTotalAtomic: selected.reduce((acc, s) => acc + BigInt(s.amount), 0n),
  };
}

/**
 * Write a send receipt under this wallet's journal key. Fire-and-forget: the
 * journal never rejects, and a wallet without a BTC key (none today) simply
 * records nothing rather than recording in clear.
 */
function recordSendFor(wallet: UnlockedWallet, entry: Parameters<typeof recordSend>[0]): void {
  const btcPrivateKey = wallet.keys.btc?.privateKey;
  if (!btcPrivateKey) return;
  void recordSend(entry, sendJournalKey(btcPrivateKey)).catch(() => undefined);
}

/** Resolve the wallet server before asking for XMR or WOW fee confirmation.
 * The ledger independently checks the same selection after confirmation. */
async function preflightPrivacyBackendSelection(wallet: UnlockedWallet): Promise<void> {
  assertOperationSession(wallet);
  const generation = api.getBackendGeneration(), url = api.getBaseUrl(), dialect = api.getWalletApiStyle();
  let selected;
  try { selected = await readEffectiveBackendConfig(storage, { url, apiStyle: dialect }); }
  catch { throw new WowLedgerRefusal('backend_selection_unavailable'); }
  assertOperationSession(wallet);
  if (api.getBackendGeneration() !== generation || api.getBaseUrl() !== url || api.getWalletApiStyle() !== dialect)
    throw new WowLedgerRefusal('routing_changed');
  if (!selected || selected.url !== url || selected.apiStyle !== dialect || !Number.isSafeInteger(selected.chosenAt))
    throw new WowLedgerRefusal('backend_selection_required');
}

/**
 * Top-level send dispatcher. SendWizard.onSubmit calls this with the
 * collected Compose-screen fields; we route to per-asset implementations.
 *
 * `excludeInputs` is the set of identifiers (chain-appropriate format:
 * `txid:vout` for UTXO chains, lowercase-hex key image for
 * CryptoNote) of inputs spent by still-pending sends from the same
 * wallet. The popup builds this from `sessionState.pendingOutgoing`
 * via `recentlySpentInputs()` and passes it on every call.
 */
export async function send(
  wallet: UnlockedWallet,
  fields: {
    fromAssetId: string;
    amountAtomic: bigint;
    toAddress: string;
    feeRateSatPerVb: number;
    sweep: boolean;
    /**
     * Swap memo for a provider deposit (THORChain). BTC/LTC carry it in an
     * `OP_RETURN` output, XMR in `tx_extra` arbitrary data. WOW and Grin
     * refuse it: no provider reads a memo there.
     */
    memo?: string;
    beforePrivacyBroadcast?: BeforePrivacyBroadcast;
    beforeBroadcast?: (txid: string) => Promise<void>;
    cancelSignal?: AbortSignal;
  },
  excludeInputs: Set<string> = new Set(),
  control?: ControlledSend,
  beforeEffect?: Readonly<{commit():Promise<void>;signal:AbortSignal}>,
): Promise<SendSubmitResult> {
  if (beforeEffect && control) throw Error('Controlled send cannot use a page effect.');
  fields=Object.freeze({...fields});
  if (beforeEffect && !(beforeEffect.signal instanceof AbortSignal)) throw Error('Payment document cancellation scope required.');
  if ((fields.fromAssetId === 'btc' || fields.fromAssetId === 'ltc')
    && utxoRecipientOutputBytes(fields.fromAssetId, fields.toAddress) === null)
    return { ok: false, error: `Not a valid ${fields.fromAssetId.toUpperCase()} address` };
  if ((fields.fromAssetId === 'btc' || fields.fromAssetId === 'ltc')
    && (!Number.isFinite(fields.feeRateSatPerVb) || fields.feeRateSatPerVb <= 0))
    return { ok: false, error: 'Transaction fee rate must be finite and positive.' };
  let lease: LtcSpendLease | undefined;
  try {
    const signal = fields.cancelSignal && beforeEffect
      ? AbortSignal.any([fields.cancelSignal, beforeEffect.signal])
      : fields.cancelSignal ?? beforeEffect?.signal;
    const feeScope = ['btc', 'ltc', 'xmr', 'wow'].includes(fields.fromAssetId)
      ? captureSendFeeScope(wallet, fields.fromAssetId as FeeAsset, signal) : undefined;
    if (fields.fromAssetId === 'wow'||fields.fromAssetId === 'xmr') await preflightPrivacyBackendSelection(wallet);
    if (beforeEffect) { await authorizeOperation('send',wallet,`Send ${fields.fromAssetId.toUpperCase()} to ${fields.toAddress}`); assertOperationSession(wallet); await beforeEffect.commit(); feeScope?.current(); assertOperationSession(wallet); }
    if (fields.fromAssetId === 'btc'||fields.fromAssetId === 'ltc') lease = await utxoSpendLedger.beginForSend(wallet, fields.fromAssetId, signal);
    return await sendAuthorized(wallet, fields, excludeInputs, control, lease, !!beforeEffect, feeScope);
  } catch (error) {
    if (error instanceof PaymentFeeRefusal) return control?controlledFailure(error):{ok:false,error:error.message};
    if ((fields.fromAssetId === 'wow' || fields.fromAssetId === 'xmr') &&
        error instanceof WowLedgerRefusal && error.cause === 'operation_lifetime_or_module_changed') {
      const symbol = fields.fromAssetId.toUpperCase();
      return { ok: false, refusalCode: error.cause,
        error: `The wallet could not finish this ${symbol} payment in the original signing session. Check Activity for the payment before trying again.` };
    }
    if ((fields.fromAssetId === 'xmr' || fields.fromAssetId === 'wow') &&
        error instanceof WowLedgerRefusal && error.cause === 'ordinary_operation_unresolved') {
      const symbol = fields.fromAssetId.toUpperCase();
      return { ok: false, refusalCode: error.cause,
        error: `Another ${symbol} payment is still open. Choose “Review saved ${symbol} payments” to check its status.` };
    }
    if (error instanceof WowLedgerRefusal && error.cause === 'ordinary_fee_plan_changed')
      return { ok: false, error: 'The payment amount, fee, or selected funds changed while you reviewed. Review the updated payment before sending.' };
    if (error instanceof WowLedgerRefusal && error.cause === 'ordinary_fee_review_source_changed')
      return { ok: false, error: 'The wallet, server, or signing library changed while you reviewed. Review the payment again.' };
    if (fields.fromAssetId === 'wow'||fields.fromAssetId === 'xmr') { const symbol=fields.fromAssetId.toUpperCase();
      if (error instanceof WowLedgerRefusal && error.cause === 'ordinary_inputs_unavailable')
        return { ok: false, error: `No ${symbol} was sent. Check your unlocked balance before trying again.` };
      if (error instanceof WowLedgerRefusal && error.cause === 'ordinary_fee_unavailable')
        return { ok: false, error: `No ${symbol} was sent. Check your available balance and review the amount and fee again.` };
      if (error instanceof WowLedgerRefusal && error.cause === 'backend_selection_required')
        return { ok: false, refusalCode: error.cause, error: `Confirm your wallet server before sending ${symbol}.` };
      return { ok: false, error: error instanceof WowLedgerRefusal && error.cause === 'backend_selection_unavailable'
      ? 'Could not read your saved server selection. Check Settings > Backend and try again.'
      : error instanceof WowLedgerRefusal && error.cause === 'operation_capacity'
      ? `Saved ${symbol} payment history has reached its limit. New payments are unavailable; unfinished saved payments can still be reviewed.`
      : error instanceof WowLedgerRefusal && error.cause === 'enrollment_password_unlock_required'
      ? `Lock Smirk, then unlock it with your password and try the ${symbol} payment again.`
      : error instanceof WowLedgerRefusal && error.cause === 'ordinary_query_unavailable' ? error.message
      : `${symbol} payment unavailable. Check Activity before trying again.` };}
    if (fields.fromAssetId !== 'ltc'&&fields.fromAssetId!=='btc') throw error;
    if (error instanceof LtcLedgerRefusal && error.cause === 'enrollment_password_unlock_required')
      return { ok: false, error: 'Unlock the wallet with its password to set up payment protection for this asset.' };
    return { ok: false, error: error instanceof LtcLedgerRefusal ? error.message : `${fields.fromAssetId.toUpperCase()} payment unavailable: unlock the wallet and check its saved payment records.` };
  } finally { await lease?.close(); }
}

async function sendAuthorized(
  wallet: UnlockedWallet,
  fields: {
    fromAssetId: string;
    amountAtomic: bigint;
    toAddress: string;
    feeRateSatPerVb: number;
    sweep: boolean;
    /**
     * Swap memo for a provider deposit (THORChain). BTC/LTC carry it in an
     * `OP_RETURN` output, XMR in `tx_extra` arbitrary data. WOW and Grin
     * refuse it: no provider reads a memo there.
     */
    memo?: string;
    beforePrivacyBroadcast?: BeforePrivacyBroadcast;
    beforeBroadcast?: (txid: string) => Promise<void>;
  },
  excludeInputs: Set<string> = new Set(),
  control?: ControlledSend,
  ltcLease?: LtcSpendLease,
  alreadyAuthorized = false,
  feeScope?: SendFeeScope,
): Promise<SendSubmitResult> {
  const asset = mustGetAsset(fields.fromAssetId);
  let controlled: AdmittedSend | undefined;
  if (control) {
    try {
      const requested = { assetId: fields.fromAssetId, amount: fields.amountAtomic, destination: fields.toAddress, feeRate: fields.feeRateSatPerVb, sweep: fields.sweep, memo: fields.memo };
      const backend = api.getBaseUrl();
      const fingerprint = wallet.fingerprint;
      const sourceAddress = wallet.addresses[asset.id as 'btc' | 'ltc' | 'xmr' | 'wow'];
      const provider = asset.id === 'btc' || asset.id === 'ltc' ? chainProviders.utxo(asset.id)
        : asset.id === 'xmr' || asset.id === 'wow' ? chainProviders.lws(asset.id) : null;
      if (!provider) return { ok: false, error: 'Controlled send asset unsupported.' };
      const binding = smirkBackendBinding(provider);
      if (binding?.client !== api || binding.asset !== asset.id || provider.asset !== binding.asset) return { ok: false, error: 'Controlled send requires the reviewed default backend provider.' };
      controlled = admitControlledSend(control, fingerprint, backend, () => {
        try { assertOperationSession(wallet); } catch { throw new CheckpointRefusal('active_wallet_unavailable'); }
        const current = asset.id === 'btc' || asset.id === 'ltc' ? chainProviders.utxo(asset.id)
          : chainProviders.lws(asset.id as 'xmr' | 'wow');
        if (fields.fromAssetId !== requested.assetId || fields.amountAtomic !== requested.amount || fields.toAddress !== requested.destination || fields.feeRateSatPerVb !== requested.feeRate || fields.sweep !== requested.sweep || fields.memo !== requested.memo) throw new CheckpointRefusal('controlled_request_changed');
        if (current !== provider || current.asset !== binding.asset || smirkBackendBinding(current) !== binding || api.getBaseUrl() !== backend || wallet.fingerprint !== fingerprint
          || wallet.addresses[asset.id as 'btc' | 'ltc' | 'xmr' | 'wow'] !== sourceAddress) throw new CheckpointRefusal('controlled_binding_changed');
      }, { asset: asset.id as 'btc' | 'ltc' | 'xmr' | 'wow', sourceAddress, destination: fields.toAddress, requestedAmountAtomic: fields.amountAtomic.toString(), sweep: fields.sweep });
    } catch (error) { return controlledFailure(error); }
  }

  try {
    if (!alreadyAuthorized) await authorizeOperation('send', wallet, `Send ${asset.ticker} to ${fields.toAddress}`);
  } catch (error) {
    if (controlled) return controlledFailure(new CheckpointRefusal('authorization_refused'));
    return { ok: false, error: error instanceof Error ? error.message : 'Send confirmation failed.' };
  }

  if (controlled) {
    try { await controlled.admit(); } catch (error) { return controlledFailure(error); }
  }

  if (asset.id === 'btc' || asset.id === 'ltc') {
    // Clamp to the relay floor: every BTC/LTC broadcast path must, or
    // an at-floor Electrum estimate (e.g. 1.0 sat/vB) is rejected by
    // network rules. The SendWizard already floors for display; this is
    // the defensive backstop for non-wizard callers (tip funding, dapp).
    const submitted = sendBtcLtc(
      wallet,
      asset.id,
      fields.amountAtomic,
      fields.toAddress,
      applyRelayFloor(fields.feeRateSatPerVb),
      fields.sweep,
      excludeInputs,
      fields.memo,
      controlled,
      ltcLease,
      feeScope,
      fields.beforeBroadcast,
    );
    return controlled ? submitted.then(sanitizeControlledResult).catch((error) => controlledFailure(error)) : submitted;
  }

  if (fields.memo !== undefined && asset.id !== 'btc' && asset.id !== 'ltc' && asset.id !== 'xmr') {
    return { ok: false, error: `${asset.ticker} sends cannot carry a swap memo.` };
  }

  if (asset.id === 'xmr' || asset.id === 'wow') {
    // Single-recipient; change returns to the account's primary
    // address. Inputs received on a subaddress are spent under their
    // own `subaddr_index` (threaded from the LWS unspent list into both
    // the key image and the signing params). Fee
    // comes from LWS (per_byte_fee / fee_mask); wizard's
    // feeRateSatPerVb is deliberately ignored. `sweep` is honored:
    // selects every spendable output, recipient gets sum − fee.
    const submitted = sendXmrWow(
      wallet,
      asset.id,
      fields.amountAtomic,
      fields.toAddress,
      excludeInputs,
      fields.sweep,
      fields.memo,
      controlled,
      feeScope,
      fields.beforePrivacyBroadcast ?? fields.beforeBroadcast,
    );
    return controlled ? submitted.then(sanitizeControlledResult).catch((error) => controlledFailure(error)) : submitted;
  }

  // Stub for assets we haven't wired yet (Grin). Returning an explicit
  // error means the wizard surfaces "Send not implemented for <asset>"
  // rather than the previous fake-success stub that pretended a fake
  // txid was valid. Closes the footgun.
  return {
    ok: false,
    error: `Send is not yet implemented in v0.3 for ${asset.ticker}. Use the legacy Smirk extension v0.2.x, or run scripts/seed-to-keys to extract keys for an external wallet.`,
  };
}
