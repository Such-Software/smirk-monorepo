import {settlementBackendIdentity} from '../swaps/basicswap/settlement-runtime';
import type { NativeRetainedHistory } from '../swaps/basicswap/settlement-backup';
import { matchesCreatedReadyHistory, selectedPrivateC8ReadyHistory } from '../internal/native-private-c8-history';
import {nativePairFromDirection} from '../swaps/basicswap/chain-pair';
import type { NativeUtxoAsset } from '../swaps/basicswap/chain-pair';
import { decodeSpendLedgerBackup, assertLedgerHistoryBudget, assertOrdinaryLedgerBudget } from './spend-ledger-backup';
import { sameNativeBackupStorageRecord } from '../swaps/basicswap/settlement-backup-format';
import { readNativeRestartLtc, assertNativeRestartCurrent, assertNativeRestartStorage, nativeRestartSignal, type NativeSettlementRestartRef } from '../swaps/basicswap/settlement-restore';
import { claimNativeRestoreLtc, readNativeRestoreLtc, assertNativeRestoreCurrent, assertNativeRestoreStorage, nativeRestoreSignal, type NativeSettlementRestoreRef } from '../swaps/basicswap/settlement-restore';
/** Wallet-wide LTC holds and exact, single-attempt signed intents. Installation is closed. */
import { sha256 } from '@noble/hashes/sha256';
import { secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { Address, OutScript, Script, Transaction, p2wpkh } from '@scure/btc-signer';
import type { UtxoListing } from '../chain/types';
import { WalletKeystore, type UnlockedWallet, type WalletLtcLedgerCodec } from '../keystore';
import { ChromeLocalStorage, InMemoryStorage, type PlatformStorage, type StoragePresence } from '../state/platform';
import { chainProviders, utxoProviderGeneration } from '../chain/registry';
import { smirkBackendBinding } from '../chain/smirk-backend';
import { api } from '../api';
import { type NativeRecoveryLocator, validateRecoveryDescriptor } from '../swaps/basicswap/protocol-recovery';
import type { SettlementDescriptor } from '../swaps/basicswap/settlement-record';
import type { BoundedReadOptions } from '../api/client';
import { pendingBackupDescriptor,createdFundingPredecessor,type LeaderCreatedContinuityData,consumeCreatedLeaderBinding, consumeNativeFundingBinding, consumeExactFundingRetry, assertNativeSettledSourceProof, assertNativeRetainedHistoryProof, type NativePriorCaseProof, type NativeExactFundingRetryBinding, type NativePreparedFundingBinding, type CreatedLeaderBinding } from '../swaps/basicswap/protocol-bridge-host';
import { prepareLtcBookInstallation, snapshotLtcBookForBackup, restoreLtcBookFromNativeBackup, type UtxoAddressBookState } from '../utxo-addressbook';
/** Only an isolated fundless test build may transform this initializer. */
export const LTC_SPEND_LEDGER_INSTALLATION_ENABLED = true;
export const LTC_LEDGER_DB = 'smirk-wallet-ltc-spend-ledger-v1';
export const utxoLedgerDatabase=(asset:NativeUtxoAsset):string => `smirk-wallet-${utxoLedgerAsset(asset)}-spend-ledger-v1`;
const STORE = 'wallets';
export const WALLET_SPEND_PROFILE_LOCK = 'smirk-wallet-ltc-spend-profile-transition-v1';
const PROFILE_LOCK = WALLET_SPEND_PROFILE_LOCK;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_OPS = 2048;
const MONEY = 8400000000000000;
const HEX32 = /^[0-9a-f]{64}$/;
const LTC = {
  bech32: 'ltc', pubKeyHash: 0x30, scriptHash: 0x32, wif: 0xb0
} as const;
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const digest = (value: Uint8Array) => bytesToHex(sha256(value));
const randomID = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));
export class LtcLedgerRefusal extends Error {
  constructor(readonly cause: string) { super(`LTC spend refused: ${cause}`); }
}
const fail = (cause: string): never => { throw new LtcLedgerRefusal(cause); };
const integer = (value: unknown, max = Number.MAX_SAFE_INTEGER): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
const amount = (value: unknown): value is string => typeof value === 'string' && value.length <= 16 && /^(0|[1-9][0-9]*)$/.test(value) && BigInt(value) <= BigInt(MONEY);
const hex = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && /^(?:[0-9a-f]{2})*$/.test(value);
function plain(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
    return fail('invalid_record');
  if (Object.values(Object.getOwnPropertyDescriptors(value)).some(field => !Object.hasOwn(field,'value'))) return fail('invalid_record');
  return value as Record<string, unknown>;
}
export function utxoLedgerAsset(value:unknown):NativeUtxoAsset { if(value==='btc'||value==='ltc')return value;return fail('asset_scope'); }
export function utxoRecordAsset(value:unknown):NativeUtxoAsset {
 const row=plain(value);if(!Object.hasOwn(row,'asset'))return 'ltc';if(row.asset!=='btc')return fail('asset_scope');return 'btc';
}
export const utxoAssetHeader=(asset:NativeUtxoAsset):Readonly<{asset?:'btc'}>=>utxoLedgerAsset(asset)==='btc'?{asset:'btc'}:{};
export const utxoLedgerNetwork=(asset:NativeUtxoAsset)=>utxoLedgerAsset(asset)==='ltc'?LTC:{bech32:'bc',pubKeyHash:0,scriptHash:5,wif:128};
export function ltcLedgerNamespace(fingerprint:string):string { return utxoLedgerNamespace(fingerprint,'ltc'); }
export function utxoLedgerNamespace(fingerprint: string,asset:NativeUtxoAsset): string {
  utxoLedgerAsset(asset);
  if (!HEX32.test(fingerprint))
    return fail('wallet_identity');
  return digest(new Uint8Array([...new TextEncoder().encode(`Smirk/wallet/${asset.toUpperCase()}/mainnet/spend-ledger/v1\0`), ...hexToBytes(fingerprint)]));
}
export const utxoLedgerLatchKey=(fingerprint:string,asset:NativeUtxoAsset)=>`smirk_${utxoLedgerAsset(asset)}_spend_required_v1:${fingerprint}`;
export const ltcLedgerLatchKey = (fingerprint: string) => utxoLedgerLatchKey(fingerprint,'ltc');
export type LtcPlanInput = Readonly<{
  txid: string;
  vout: number;
  valueAtoms: string;
  ownerScript: string;
  sequence: number;
}>;
export interface LtcSpendPlan {
  readonly asset?: 'btc';
  readonly schema: 1;
  readonly version: 2;
  readonly lockTime: number;
  readonly eigenLock?: Readonly<{swapId: string; makerKey: string; takerKey: string; returnScript: string}>;
  readonly inputs: readonly LtcPlanInput[];
  readonly outputs: readonly Readonly<{
    script: string;
    valueAtoms: string;
  }>[];
  readonly amountAtoms: string;
  readonly feeAtoms: string;
  readonly feeRate: number;
}
export function createLtcSpendPlan(args: {
  asset?:NativeUtxoAsset;
  inputs: readonly {
    txid: string;
    vout: number;
    value: number;
    ownerAddress: string;
    sequence?: number;
  }[];
  destination: string;
  amount: number;
  changeAddress?: string;
  change?: number;
  fee: number;
  feeRate: number;
  memo?: string;
}): LtcSpendPlan {
  const asset=utxoLedgerAsset(args.asset??'ltc');
  const script = (address: string) => bytesToHex(OutScript.encode(Address(utxoLedgerNetwork(asset)).decode(address)));
  const outputs = [{
      script: script(args.destination), valueAtoms: String(args.amount)
    }];
  if (args.change)
    outputs.push({
      script: script(args.changeAddress ?? fail('change_address')), valueAtoms: String(args.change)
    });
  if (args.memo !== undefined) {
    const memo = new TextEncoder().encode(args.memo);
    if (memo.length < 1 || memo.length > 80)
      return fail('memo_bounds');
    outputs.push({
      script: bytesToHex(Script.encode(['RETURN', memo])), valueAtoms: '0'
    });
  }
  return validateLtcSpendPlan({
    ...utxoAssetHeader(asset), schema: 1, version: 2, lockTime: 0,
    inputs: args.inputs.map(i => ({
      txid: i.txid, vout: i.vout, valueAtoms: String(i.value), ownerScript: script(i.ownerAddress), sequence: i.sequence ?? 0xfffffffd
    })),
    outputs, amountAtoms: String(args.amount), feeAtoms: String(args.fee), feeRate: args.feeRate
  });
}
export function createUtxoSpendPlan(asset:NativeUtxoAsset,args:Omit<Parameters<typeof createLtcSpendPlan>[0],'asset'>):LtcSpendPlan { return createLtcSpendPlan({...args,asset:utxoLedgerAsset(asset)}); }
export function validateLtcSpendPlan(value: unknown): LtcSpendPlan {
  const p = plain(value),asset=utxoRecordAsset(value),maximum=asset==='btc'?2100000000000000:MONEY;
  if (p.schema !== 1 || p.version !== 2 || !integer(p.lockTime, 499999999) || !Array.isArray(p.inputs) || p.inputs.length < 1 || p.inputs.length > 4096
    || !Array.isArray(p.outputs) || p.outputs.length < 1 || p.outputs.length > 3 || !amount(p.amountAtoms) || BigInt(p.amountAtoms) === 0n || !amount(p.feeAtoms)
    || typeof p.feeRate !== 'number' || !Number.isFinite(p.feeRate) || p.feeRate <= 0)
    return fail('invalid_plan');
  const seen = new Set<string>();
  const inputs = p.inputs.map(value => {
    const i = plain(value);
    if (typeof i.txid !== 'string' || !HEX32.test(i.txid) || !integer(i.vout, 0xffffffff) || !amount(i.valueAtoms) || typeof i.ownerScript !== 'string' || !/^0014[0-9a-f]{40}$/.test(i.ownerScript) || !integer(i.sequence, 0xffffffff))
      return fail('invalid_plan');
    const id = `${i.txid}:${i.vout}`;
    if (seen.has(id))
      return fail('duplicate_input');
    seen.add(id);
    return Object.freeze({
      txid: i.txid, vout: i.vout, valueAtoms: i.valueAtoms, ownerScript: i.ownerScript, sequence: i.sequence
    });
  });
  const outputs = p.outputs.map(value => {
    const o = plain(value);
    if (!hex(o.script, 10000) || !amount(o.valueAtoms))
      return fail('invalid_plan');
    return Object.freeze({
      script: o.script, valueAtoms: o.valueAtoms
    });
  });
  let eigenLock: LtcSpendPlan['eigenLock'];
  if (p.eigenLock !== undefined) {
    const e = plain(p.eigenLock);
    const compressed = (v: unknown): v is string => typeof v === 'string' && /^(02|03)[0-9a-f]{64}$/.test(v) && secp256k1.utils.isValidPublicKey(hexToBytes(v));
    if (asset !== 'btc' || !p.lockTime || typeof e.swapId !== 'string' || !/^[0-9a-f]{32}$/.test(e.swapId)
      || !compressed(e.makerKey) || !compressed(e.takerKey) || e.makerKey === e.takerKey
      || typeof e.returnScript !== 'string' || !/^0014[0-9a-f]{40}$/.test(e.returnScript)
      || inputs.length > 25 || inputs.some(i => i.sequence !== 0xfffffffd) || outputs.length > 2
      || (outputs.length === 2 && outputs[1]!.script !== e.returnScript)) return fail('invalid_eigen_lock');
    const witness = hexToBytes('21' + e.makerKey + 'ad21' + e.takerKey + 'ac');
    if (outputs[0]!.script !== '0020' + digest(witness) || p.feeAtoms === '0') return fail('invalid_eigen_lock');
    eigenLock = Object.freeze({swapId:e.swapId, makerKey:e.makerKey, takerKey:e.takerKey, returnScript:e.returnScript});
  } else if (p.lockTime !== 0) return fail('invalid_plan');
  const total = inputs.reduce((s, i) => s + BigInt(i.valueAtoms), 0n), paid = outputs.reduce((s, o) => s + BigInt(o.valueAtoms), 0n);
  if (total > BigInt(maximum) || paid > total || total - paid !== BigInt(p.feeAtoms) || outputs[0]!.valueAtoms !== p.amountAtoms)
    return fail('plan_totals');
  return Object.freeze({
    ...utxoAssetHeader(asset), schema: 1, version: 2, lockTime: p.lockTime as number, ...(eigenLock ? {eigenLock} : {}), inputs: Object.freeze(inputs), outputs: Object.freeze(outputs), amountAtoms: p.amountAtoms, feeAtoms: p.feeAtoms, feeRate: p.feeRate
  });
}
export function validateSignedLtcPlan(plan: LtcSpendPlan, wire: string): {
  txid: string;
  wireDigest: string;
} {
  if (!hex(wire, 2 * 1024 * 1024) || wire.length === 0)
    return fail('invalid_signed_wire');
  try {
    const tx = Transaction.fromRaw(hexToBytes(wire), {
      allowUnknownOutputs: true
    });
    if (tx.version !== plan.version || tx.lockTime !== plan.lockTime || tx.inputsLength !== plan.inputs.length || tx.outputsLength !== plan.outputs.length || !tx.isFinal)
      return fail('signed_plan_mismatch');
    for (let n = 0; n < plan.inputs.length; n++) {
      const actual = tx.getInput(n), expected = plan.inputs[n]!;
      if (!actual.txid || bytesToHex(actual.txid) !== expected.txid || actual.index !== expected.vout || actual.sequence !== expected.sequence
        || (actual.finalScriptSig?.length ?? 0) !== 0 || actual.finalScriptWitness?.length !== 2 || bytesToHex(p2wpkh(actual.finalScriptWitness[1]!, utxoLedgerNetwork(utxoRecordAsset(plan))).script) !== expected.ownerScript)
        return fail('signed_plan_mismatch');
    }
    for (let n = 0; n < plan.outputs.length; n++) {
      const actual = tx.getOutput(n), expected = plan.outputs[n]!;
      if (!actual.script || bytesToHex(actual.script) !== expected.script || actual.amount !== BigInt(expected.valueAtoms))
        return fail('signed_plan_mismatch');
    }
    return {
      txid: tx.id, wireDigest: digest(hexToBytes(wire))
    };
  }
  catch (e) {
    if (e instanceof LtcLedgerRefusal)
      throw e;
    return fail('invalid_signed_wire');
  }
}
/** Verify each actual SIGHASH_ALL witness as well as the immutable native funding target. */
export function validateSignedProtocolLtcPlan(plan: LtcSpendPlan, wire: string, unsignedLockTxid: string): { txid: string; wireDigest: string } {
  const actual = validateSignedLtcPlan(plan, wire);
  if (!HEX32.test(unsignedLockTxid) || actual.txid !== unsignedLockTxid) return fail('protocol_funding_txid');
  try {
    const tx = Transaction.fromRaw(hexToBytes(wire), { allowUnknownOutputs: true });
    for (let n = 0; n < plan.inputs.length; n++) {
      const expected = plan.inputs[n]!, witness = tx.getInput(n).finalScriptWitness!;
      const signature = witness[0]!, publicKey = witness[1]!;
      if (signature.length < 9 || signature.length > 73 || signature[signature.length - 1] !== 1
        || publicKey.length !== 33) return fail('protocol_funding_signature');
      const scriptCode = Script.encode(['DUP', 'HASH160', hexToBytes(expected.ownerScript).subarray(2), 'EQUALVERIFY', 'CHECKSIG']);
      const sighash = tx.preimageWitnessV0(n, scriptCode, 1, BigInt(expected.valueAtoms));
      if (!secp256k1.verify(signature.subarray(0, -1), sighash, publicKey, { format: 'der', lowS: true, prehash: false }))
        return fail('protocol_funding_signature');
    }
    return actual;
  } catch (error) { if (error instanceof LtcLedgerRefusal) throw error; return fail('protocol_funding_signature'); }
}

export type LedgerOperationState = 'ReservedUnsigned' | 'ExactBroadcastIntent' | 'Submitted' | 'Unknown' | 'Consumed' | 'ReleasedBeforeIntent';
interface RoutingAuthority {
  session: string;
  generation: number;
  providerGeneration: number;
  clientGeneration: number;
  url: string;
  dialect: 'flat' | 'namespaced';
  fence: string;
  reservationRevision: number;
  validUntil: number;
}
export interface ProtocolReservationAssociation {
  readonly ownerScope: string;
  readonly makerApproval: string;
  readonly session: string;
  readonly graph: string;
  readonly template: string;
  readonly namespace: string;
  readonly checkpoint: string;
  readonly checkpointRevision: string;
}
interface StoredProtocolReservation {
  association: ProtocolReservationAssociation;
  adoptions: RoutingAuthority[];
}
export interface LtcOrdinaryObservation {
  readonly transaction32: string; readonly inclusionHeight: number; readonly tipHeight: number;
  readonly observedAt: number; readonly url: string; readonly dialect: 'flat' | 'namespaced';
}
interface StoredOperation {
  observation?: LtcOrdinaryObservation;
  authority: RoutingAuthority;
  protocol?: StoredProtocolReservation;
  funding?: Readonly<{ capsuleDigest32: string; authorityHistory32: string; unsignedLockTxid: string }>;
  id: string;
  state: LedgerOperationState;
  plan: LtcSpendPlan;
  planDigest: string;
  attempted: boolean;
  wire: string | null;
  txid: string | null;
  wireDigest: string | null;
}
export interface WalletLtcLedgerSnapshot {
  readonly asset?: 'btc';
  schema: 1 | 2;
  namespace: string;
  genesis: string;
  revision: number;
  fence: string;
  operations: StoredOperation[];
  /** Each history page keeps the original bounded, authenticated rows. */
  history?: WalletLtcLedgerSnapshot[];
}
export interface WalletLtcLedgerEnvelope {
  readonly asset?: 'btc';
  schema: 1 | 2;
  namespace: string;
  genesis: string;
  revision: number;
  fence: string;
  ciphertext: Uint8Array;
  history?: readonly WalletLtcLedgerEnvelope[];
}
function validateAuthority(value: unknown, revision: number): RoutingAuthority {
  const a = plain(value);
  if (!HEX32.test(String(a.session)) || !integer(a.generation) || !integer(a.providerGeneration) || !integer(a.clientGeneration)
    || !safeBackend(a.url) || !['flat', 'namespaced'].includes(String(a.dialect)) || !HEX32.test(String(a.fence))
    || !integer(a.validUntil) || !integer(a.reservationRevision) || a.reservationRevision > revision) return fail('invalid_authority');
  return { session: a.session as string, generation: a.generation as number, providerGeneration: a.providerGeneration as number,
    clientGeneration: a.clientGeneration as number, url: a.url as string, dialect: a.dialect as RoutingAuthority['dialect'],
    fence: a.fence as string, reservationRevision: a.reservationRevision as number, validUntil: a.validUntil as number };
}
function validateProtocolAssociation(value: unknown): ProtocolReservationAssociation {
  const p = plain(value), keys = ['ownerScope', 'makerApproval', 'session', 'graph', 'template', 'namespace', 'checkpoint'] as const;
  if (keys.some(k => typeof p[k] !== 'string' || !HEX32.test(p[k] as string))
    || typeof p.checkpointRevision !== 'string' || (!/^[1-9][0-9]{0,19}$/.test(p.checkpointRevision) || BigInt(p.checkpointRevision) > (1n << 64n)-1n)) return fail('protocol_association');
  return Object.freeze({ ownerScope: p.ownerScope as string, makerApproval: p.makerApproval as string, session: p.session as string,
    graph: p.graph as string, template: p.template as string, namespace: p.namespace as string, checkpoint: p.checkpoint as string,
    checkpointRevision: p.checkpointRevision });
}
export function validateLtcLedgerSnapshot(value: unknown, namespace: string): WalletLtcLedgerSnapshot {
  const s = plain(value),asset=utxoRecordAsset(value);
  if ((s.schema !== 1 && s.schema !== 2) || s.namespace !== namespace || typeof s.genesis !== 'string' || !HEX32.test(s.genesis) || !integer(s.revision)
    || typeof s.fence !== 'string' || !HEX32.test(s.fence) || !Array.isArray(s.operations) || s.operations.length > MAX_OPS)
    return fail('invalid_record');
  const ids = new Set<string>(), holds = new Set<string>();
  const operations = s.operations.map(value => {
    const o = plain(value), plan = validateLtcSpendPlan(o.plan), a = validateAuthority(o.authority, s.revision as number);
    if(utxoRecordAsset(plan)!==asset)return fail('asset_scope');
    let protocol: StoredProtocolReservation | undefined;
    if (Object.hasOwn(o, 'protocol')) {
      const p = plain(o.protocol), association = validateProtocolAssociation(p.association);
      if (!Array.isArray(p.adoptions) || p.adoptions.length > 32) return fail('adoption_capacity');
      const adoptions = p.adoptions.map(v => validateAuthority(v, s.revision as number));
      let revision = a.reservationRevision;
      for (const next of adoptions) {
        if (next.reservationRevision <= revision || next.url !== a.url || next.dialect !== a.dialect) return fail('adoption_history');
        revision = next.reservationRevision;
      }
      protocol = { association, adoptions };
    }
    if (typeof o.id !== 'string' || !HEX32.test(o.id) || ids.has(o.id) || !['ReservedUnsigned', 'ExactBroadcastIntent', 'Submitted', 'Unknown', 'Consumed', 'ReleasedBeforeIntent'].includes(String(o.state))
      || o.planDigest !== digest(encode(plan)) || typeof o.attempted !== 'boolean')
      return fail('invalid_record');
    ids.add(o.id);
    const intent = !['ReservedUnsigned', 'ReleasedBeforeIntent'].includes(String(o.state));
    if (intent !== o.attempted || (intent ? !hex(o.wire, 2 * 1024 * 1024) || !HEX32.test(String(o.txid)) || !HEX32.test(String(o.wireDigest)) : o.wire !== null || o.txid !== null || o.wireDigest !== null))
      return fail('invalid_record');
    if (intent) {
      const actual = validateSignedLtcPlan(plan, o.wire as string);
      if (actual.txid !== o.txid || actual.wireDigest !== o.wireDigest)
        return fail('invalid_record');
    }
    // Match the existing operation encoding exactly; adoption rows retain their own established encoding.
    const retainedAuthority: RoutingAuthority = { session: a.session, generation: a.generation,
      providerGeneration: a.providerGeneration, clientGeneration: a.clientGeneration, url: a.url, dialect: a.dialect,
      fence: a.fence, reservationRevision: a.reservationRevision, validUntil: a.validUntil };
    let funding: StoredOperation['funding'];
    if (Object.hasOwn(o, 'funding')) {
      const f = plain(o.funding);
      if (Object.keys(f).length !== 3 || !HEX32.test(String(f.capsuleDigest32)) || !HEX32.test(String(f.authorityHistory32))
        || !HEX32.test(String(f.unsignedLockTxid)) || !protocol || !intent || f.unsignedLockTxid !== o.txid
        || !protocolAuthorityIncludes({authority:retainedAuthority,protocol},String(f.authorityHistory32))) return fail('protocol_funding_association');
      validateSignedProtocolLtcPlan(plan, o.wire as string, f.unsignedLockTxid as string);
      funding = Object.freeze({ capsuleDigest32: f.capsuleDigest32 as string, authorityHistory32: f.authorityHistory32 as string,
        unsignedLockTxid: f.unsignedLockTxid as string });
    } else if (protocol && intent) return fail('protocol_funding_association');
    if (o.state !== 'ReleasedBeforeIntent')
      for (const input of plan.inputs) {
        const id = `${input.txid}:${input.vout}`;
        if (holds.has(id))
          return fail('conflicting_holds');
        holds.add(id);
      }
    let observation: LtcOrdinaryObservation | undefined;
    if (Object.hasOwn(o, 'observation')) {
      const v = plain(o.observation);
      if (Object.keys(v).length !== 6 || protocol || o.state !== 'Submitted' || v.transaction32 !== o.txid
        || !integer(v.inclusionHeight) || v.inclusionHeight < 1 || !integer(v.tipHeight) || v.tipHeight - v.inclusionHeight + 1 < 6
        || !integer(v.observedAt) || v.url !== a.url || v.dialect !== a.dialect) return fail('ordinary_observation_binding');
      observation = { transaction32: v.transaction32 as string, inclusionHeight: v.inclusionHeight, tipHeight: v.tipHeight,
        observedAt: v.observedAt, url: v.url as string, dialect: v.dialect as LtcOrdinaryObservation['dialect'] };
    }
    return {
      ...(observation ? { observation } : {}), authority: retainedAuthority, ...(protocol ? { protocol } : {}), ...(funding ? { funding } : {}), id: o.id, state: o.state as LedgerOperationState, plan, planDigest: o.planDigest as string, attempted: o.attempted, wire: o.wire as string | null, txid: o.txid as string | null, wireDigest: o.wireDigest as string | null
    };
  });
  let history: WalletLtcLedgerSnapshot[] | undefined;
  if (s.schema === 2) {
    if (!Array.isArray(s.history)) return fail('history_schema');
    history = [];
    assertLedgerHistoryBudget(s.history, raw => {
      if (plain(raw).schema !== 1 || Object.hasOwn(plain(raw), 'history')) return fail('history_schema');
      const page = validateLtcLedgerSnapshot(raw, namespace);
      if (utxoRecordAsset(page)!==asset || page.genesis !== s.genesis || page.revision >= Number(s.revision) || !page.operations.length || page.operations.some(row => !ltcHistoryEligible(row))) return fail('history_binding');
      history!.push(page); return encode(page).length;
    }, fail);
  } else if (Object.hasOwn(s, 'history')) return fail('history_schema');
  for (const page of history ?? []) for (const row of page.operations) {
    if (ids.has(row.id)) return fail('duplicate_operation'); ids.add(row.id);
    if (row.state !== 'ReleasedBeforeIntent') for (const input of row.plan.inputs) {
      const id = `${input.txid}:${input.vout}`; if (holds.has(id)) return fail('conflicting_holds'); holds.add(id);
    }
  }
  const result: WalletLtcLedgerSnapshot = {
    ...utxoAssetHeader(asset), schema: s.schema as 1 | 2, namespace, genesis: s.genesis, revision: s.revision, fence: s.fence, operations, ...(history ? { history } : {})
  };
  if (encode({ ...result, ...(history ? { history: [] } : {}) }).length > MAX_BYTES)
    return fail('ledger_capacity');
  return result;
}
export const ltcHistoryEligible = (row: StoredOperation): boolean => !row.protocol &&
  (row.state === 'ReleasedBeforeIntent' || row.state === 'Submitted' && row.observation !== undefined);
export const allLtcLedgerRows = (state: WalletLtcLedgerSnapshot): readonly StoredOperation[] =>
  [...state.operations, ...(state.history ?? []).flatMap(page => page.operations)];
export const excludedUtxoInputs = (state: WalletLtcLedgerSnapshot): Set<string> =>
  new Set(allLtcLedgerRows(state).filter(row => row.state !== 'ReleasedBeforeIntent')
    .flatMap(row => row.plan.inputs.map(input => `${input.txid}:${input.vout}`)));
export function archiveLtcLedgerRows(state: WalletLtcLedgerSnapshot, freshlyConfirmed: ReadonlySet<string> = new Set()): WalletLtcLedgerSnapshot {
  const selected = (row: StoredOperation) => ltcHistoryEligible(row) && (row.state === 'ReleasedBeforeIntent' || freshlyConfirmed.has(row.id));
  const rows = state.operations.filter(selected);
  if (!rows.length) return state;
  const page: WalletLtcLedgerSnapshot = { ...utxoAssetHeader(utxoRecordAsset(state)), schema: 1, namespace: state.namespace, genesis: state.genesis,
    revision: state.revision, fence: state.fence, operations: rows };
  return validateLtcLedgerSnapshot({ ...state, schema: 2, revision: state.revision + 1,
    operations: state.operations.filter(row => !selected(row)), history: [...(state.history ?? []), page] }, state.namespace);
}
function envelope(value: unknown, namespace: string): WalletLtcLedgerEnvelope {
  const e = plain(value),asset=utxoRecordAsset(value);
  if ((e.schema !== 1 && e.schema !== 2) || e.namespace !== namespace || typeof e.genesis !== 'string' || !HEX32.test(e.genesis) || !integer(e.revision)
    || typeof e.fence !== 'string' || !HEX32.test(e.fence) || !(e.ciphertext instanceof Uint8Array) || e.ciphertext.length < 40 || e.ciphertext.length > MAX_BYTES + 40)
    return fail('invalid_envelope');
  let history: WalletLtcLedgerEnvelope[] | undefined;
  if (e.schema === 2) {
    if (!Array.isArray(e.history)) return fail('history_schema');
    assertLedgerHistoryBudget(e.history, page => (plain(page).ciphertext as Uint8Array)?.byteLength ?? NaN, fail);
    history = e.history.map(raw => {
      if (plain(raw).schema !== 1) return fail('history_schema');
      const page = envelope(raw, namespace);
      if (utxoRecordAsset(page)!==asset || page.genesis !== e.genesis || page.revision >= Number(e.revision)) return fail('history_binding');
      return page;
    });
  } else if (Object.hasOwn(e, 'history')) return fail('history_schema');
  return { ...utxoAssetHeader(asset), schema: e.schema as 1 | 2, namespace, genesis: e.genesis, revision: e.revision, fence: e.fence,
    ciphertext: new Uint8Array(e.ciphertext), ...(history ? { history } : {}) };

}
export function validateLtcLedgerEnvelope(value: unknown, namespace: string): WalletLtcLedgerEnvelope { return envelope(value, namespace); }
export function ltcLedgerAad(e: Omit<WalletLtcLedgerEnvelope, 'ciphertext'>): Uint8Array {
  return encode([`Smirk/wallet/${utxoRecordAsset(e).toUpperCase()}/mainnet/spend-ledger-envelope/v1`, e.schema, e.namespace, e.genesis, e.revision, e.fence, ...(e.schema === 2 ? [(e.history ?? []).map(envelopeDigest)] : [])]);
}
const envelopeDigest = (e: WalletLtcLedgerEnvelope) => digest(concatBytes(ltcLedgerAad(e), e.ciphertext));
interface LockLease {
  close(): Promise<void>;
}
async function lock(name: string, mode: 'shared' | 'exclusive', signal: AbortSignal, required: boolean, ifAvailable = false): Promise<LockLease> {
  const locks = globalThis.navigator?.locks;
  if (!locks || typeof locks.request !== 'function') {
    if (required)
      return fail('web_locks_required');
    return {
      async close() { }
    };
  }
  let release!: () => void, yes!: () => void, no!: (e: unknown) => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const acquired = new Promise<void>((resolve, reject) => { yes = resolve; no = reject; });
  const pending = locks.request(name, {
    mode, ...(ifAvailable ? { ifAvailable: true } : { signal }),
  }, async (grant) => {
    if (!grant)
      throw new LtcLedgerRefusal('lock_unavailable');
    yes();
    await held;
  });
  void pending.catch(no);
  await acquired;
  return {
    async close() { release(); await pending; }
  };
}
const DOM_CAUSES = new Set(['AbortError', 'ConstraintError', 'DataError', 'InvalidStateError', 'NotFoundError', 'QuotaExceededError', 'ReadOnlyError', 'SecurityError', 'TransactionInactiveError', 'UnknownError', 'VersionError', 'TimeoutError']);
function databaseCause(prefix: string, error: unknown): string {
  const name = error && typeof error === 'object' ? (error as {
    name?: unknown;
  }).name : undefined;
  return typeof name === 'string' && DOM_CAUSES.has(name) ? `${prefix}:${name}` : prefix;
}
class Database {
  private constructor(private db: IDBDatabase) { }
  private pending = new Set<Promise<unknown>>();
  static async open(signal: AbortSignal, existingOnly = false, terminalOnly = false,asset:NativeUtxoAsset='ltc'): Promise<Database> {
    if (!globalThis.indexedDB)
      return fail('indexeddb_required');
    if (signal.aborted)
      return fail('wallet_changed');
    return new Promise((resolve, reject) => {
      let refused = false, settled = false, pendingCause: string | undefined;
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(utxoLedgerDatabase(asset), 1);
      }
      catch (error) {
        reject(new LtcLedgerRefusal(databaseCause('database_open', error)));
        return;
      }
      const finish = (cause?: string, database?: Database) => {
        if (settled)
          return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (cause) {
          refused = true;
          reject(new LtcLedgerRefusal(cause));
        }
        else
          resolve(database!);
      };
      const refuse = (cause: string) => {
        if (existingOnly || terminalOnly) { refused = true; pendingCause ??= cause; }
        else finish(cause);
      };
      const abort = () => refuse('database_open_revoked');
      const timer = setTimeout(() => refuse('database_open_timeout'), 10000);
      signal.addEventListener('abort', abort, {
        once: true
      });
      request.onupgradeneeded = () => {
        if (existingOnly || refused || signal.aborted) {
          if (existingOnly) pendingCause ??= 'backup_database_missing';
          request.transaction?.abort();
          return;
        }
        request.result.createObjectStore(STORE);
      };
      request.onerror = () => finish(pendingCause ?? databaseCause('database_open', request.error));
      request.onblocked = () => refuse('database_blocked');
      request.onsuccess = () => {
        const db = request.result;
        if (refused || signal.aborted) {
          db.close();
          finish(pendingCause ?? 'database_open_revoked');
          return;
        }
        if (db.version !== 1 || !db.objectStoreNames.contains(STORE) || terminalOnly && db.objectStoreNames.length !== 1) {
          db.close();
          finish('database_schema');
          return;
        }
        db.onversionchange = () => db.close();
        finish(undefined, new Database(db));
      };
      if (signal.aborted)
        abort();
    });
  }
  private track<T>(work: Promise<T>): Promise<T> {
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work)).catch(() => { });
    return work;
  }
  read(namespace: string): Promise<WalletLtcLedgerEnvelope | null> {
    return this.track(new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = this.db.transaction(STORE, 'readonly');
      }
      catch (error) {
        reject(new LtcLedgerRefusal(databaseCause('database_read', error)));
        return;
      }
      let result: unknown, cause: string | undefined;
      tx.onerror = event => { cause ??= databaseCause('database_read', (event.target as IDBRequest | null)?.error ?? tx.error); };
      tx.onabort = () => reject(new LtcLedgerRefusal(cause ?? databaseCause('database_read', tx.error)));
      tx.oncomplete = () => {
        if (cause) {
          reject(new LtcLedgerRefusal(cause));
          return;
        }
        try {
          resolve(result === undefined ? null : envelope(result, namespace));
        }
        catch (error) {
          reject(error);
        }
      };
      try {
        const req = tx.objectStore(STORE).get(namespace);
        req.onsuccess = () => { result = req.result; };
        req.onerror = () => { cause = databaseCause('database_read', req.error); };
      }
      catch (error) {
        cause = databaseCause('database_read', error);
        tx.abort();
      }
    }));
  }
  /** Presence and ciphertext are read in the same terminal readonly transaction. */
  readBackup(namespace: string): Promise<WalletLtcLedgerEnvelope> {
    return this.track(new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try { tx = this.db.transaction(STORE, 'readonly'); }
      catch (error) { reject(new LtcLedgerRefusal(databaseCause('backup_database', error))); return; }
      let cause: string | undefined, result: unknown, key: unknown, ready = 0;
      tx.onerror = event => { cause ??= databaseCause('backup_database', (event.target as IDBRequest | null)?.error ?? tx.error); };
      tx.onabort = () => reject(new LtcLedgerRefusal(cause ?? databaseCause('backup_database', tx.error)));
      tx.oncomplete = () => {
        try {
          if (cause || ready !== 2) return fail(cause ?? 'backup_database_result');
          if (key === undefined) return fail('backup_ledger_missing');
          if (result === undefined) return fail('backup_ledger_undefined');
          resolve(envelope(result, namespace));
        } catch (error) { reject(error); }
      };
      try {
        const store = tx.objectStore(STORE);
        if (store.keyPath !== null || store.autoIncrement || store.indexNames.length) return fail('backup_database_schema');
        const row = store.get(namespace), presence = store.getKey(namespace);
        row.onsuccess = () => { result = row.result; ready++; };
        presence.onsuccess = () => { key = presence.result; ready++; };
      } catch (error) { cause = error instanceof LtcLedgerRefusal ? error.cause : databaseCause('backup_database', error); tx.abort(); }
    }));
  }
  /** Empty database only. add() preserves exact authenticated revision and fence. */
  restoreBackup(namespace: string, expected: WalletLtcLedgerEnvelope, signal: AbortSignal, current: () => void): Promise<void> {
    return this.track(new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try { current(); tx = this.db.transaction(STORE, 'readwrite', { durability: 'strict' }); }
      catch (error) { reject(new LtcLedgerRefusal(databaseCause('restore_database', error))); return; }
      let cause: string | undefined;
      const abort = () => { cause ??= 'restore_revoked'; try { tx.abort(); } catch { /* Terminal event owns retirement. */ } };
      signal.addEventListener('abort', abort, { once: true });
      tx.onerror = event => { cause ??= databaseCause('restore_database', (event.target as IDBRequest | null)?.error ?? tx.error); };
      tx.onabort = () => { signal.removeEventListener('abort', abort); reject(new LtcLedgerRefusal(cause ?? 'restore_terminal_abort')); };
      tx.oncomplete = () => { signal.removeEventListener('abort', abort); try { current(); if (cause) return fail(cause); resolve(); } catch (error) { reject(error); } };
      try {
        if (tx.durability !== 'strict') return abort();
        const store = tx.objectStore(STORE);
        if (store.keyPath !== null || store.autoIncrement || store.indexNames.length) { cause = 'restore_schema'; return abort(); }
        const count = store.count();
        count.onsuccess = () => { try { current(); if (count.result !== 0) { cause = 'restore_occupied'; return abort(); } store.add(expected, namespace); } catch (error) { cause = databaseCause('restore_refused', error); abort(); } };
        if (signal.aborted) abort();
      } catch (error) { cause = databaseCause('restore_database', error); abort(); }
    }));
  }
  assertExactBackupKey(namespace: string): Promise<void> {
    return this.track(new Promise((resolve, reject) => {
      let tx: IDBTransaction; try { tx = this.db.transaction(STORE, 'readonly'); } catch (error) { reject(error); return; }
      let valid = false, failure: unknown;
      tx.onerror = event => { failure ??= (event.target as IDBRequest | null)?.error ?? tx.error; };
      tx.onabort = () => reject(failure ?? new LtcLedgerRefusal('restore_readback_abort'));
      tx.oncomplete = () => valid && !failure ? resolve() : reject(new LtcLedgerRefusal('restore_key_set'));
      try { const request = tx.objectStore(STORE).getAllKeys(undefined, 2); request.onsuccess = () => { valid = request.result.length === 1 && request.result[0] === namespace; }; }
      catch (error) { failure = error; try { tx.abort(); } catch { /* Native terminal owns retirement. */ } }
    }));
  }
  write(namespace: string, expected: WalletLtcLedgerEnvelope | null, next: WalletLtcLedgerEnvelope): Promise<void> {
    return this.track(new Promise((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = this.db.transaction(STORE, 'readwrite', {
          durability: 'strict'
        });
      }
      catch (error) {
        reject(new LtcLedgerRefusal(databaseCause('strict_durability_required', error)));
        return;
      }
      let cause: string | undefined;
      tx.onerror = event => { cause ??= databaseCause('database_write_unknown', (event.target as IDBRequest | null)?.error ?? tx.error); };
      tx.onabort = () => reject(new LtcLedgerRefusal(cause ?? databaseCause('database_write_unknown', tx.error)));
      tx.oncomplete = () => cause ? reject(new LtcLedgerRefusal(cause)) : resolve();
      try {
        if (tx.durability !== 'strict') {
          cause = 'strict_durability_required';
          tx.abort();
          return;
        }
        const store = tx.objectStore(STORE), req = store.get(namespace);
        req.onerror = () => { cause = databaseCause('database_write_unknown', req.error); };
        req.onsuccess = () => {
          try {
            const actual = req.result === undefined ? null : envelope(req.result, namespace);
            if ((actual === null) !== (expected === null) || (actual && expected && envelopeDigest(actual) !== envelopeDigest(expected))) {
              cause = 'revision_conflict';
              tx.abort();
              return;
            }
            const write = store.put(next, namespace);
            write.onerror = () => { cause = databaseCause('database_write_unknown', write.error); };
          }
          catch (error) {
            cause = databaseCause('database_write_unknown', error);
            tx.abort();
          }
        };
      }
      catch (error) {
        cause = databaseCause('database_write_unknown', error);
        tx.abort();
      }
    }));
  }
  async close(): Promise<void> { await Promise.allSettled([...this.pending]); this.db.close(); }
}
interface Latch {
  schema: 1;
  fingerprint: string;
  namespace: string;
  genesis: string;
  state: 'Installing' | 'Enrolled';
}
const requiredProfiles = new Set<string>();
/** The fixed app host supplies shared persistent Chrome/Tauri storage. */
function storageAuthority(storage: PlatformStorage): 'persistent' | 'memory' {
  if (Object.getPrototypeOf(storage) === ChromeLocalStorage.prototype) return 'persistent';
  if (Object.getPrototypeOf(storage) === InMemoryStorage.prototype) return 'memory';
  return fail('storage_authority_required');
}
async function presence(storage: PlatformStorage, key: string): Promise<StoragePresence> {
  if (typeof storage.readPresence !== 'function')
    return fail('enrollment_unknown');
  let value: unknown;
  try {
    value = await storage.readPresence(key);
  }
  catch {
    return fail('enrollment_unknown');
  }
  const p = plain(value);
  if (p.present === false && Reflect.ownKeys(p).length === 1)
    return {
      present: false
    };
  if (p.present === true && Object.hasOwn(p, 'value'))
    return {
      present: true, value: p.value
    };
  return fail('enrollment_unknown');
}
function latch(value: unknown, fingerprint: string, namespace: string): Latch {
  const l = plain(value);
  if (l.schema !== 1 || l.fingerprint !== fingerprint || l.namespace !== namespace || typeof l.genesis !== 'string' || !HEX32.test(l.genesis) || !['Installing', 'Enrolled'].includes(String(l.state)))
    return fail('enrollment_corrupt');
  return l as unknown as Latch;
}
/** Read enrollment without acquiring the profile transition lock. */
export async function readUtxoBookEnrollment(storage: PlatformStorage, fingerprint: string, asset: NativeUtxoAsset): Promise<boolean> {
  const key = utxoLedgerLatchKey(fingerprint, asset);
  const record = await presence(storage, key);
  if (!record.present && !requiredProfiles.has(key)) return false;
  requiredProfiles.add(key);
  if (storageAuthority(storage) !== 'persistent' || !record.present ||
      latch(record.value, fingerprint, utxoLedgerNamespace(fingerprint, asset)).state !== 'Enrolled')
    return fail('book_enrollment_unavailable');
  return true;
}

/** Reuse only a genuine held profile lease to avoid nested-lock inversion. */
export function withLtcBookMutation<T>(storage:PlatformStorage,fingerprint:string,work:(enrolled:boolean)=>Promise<T>,lease?:LtcSpendLease):Promise<T> { return withUtxoBookMutation(storage,fingerprint,'ltc',work,lease); }
export async function withUtxoBookMutation<T>(storage: PlatformStorage, fingerprint: string, asset:NativeUtxoAsset, work: (enrolled: boolean) => Promise<T>, lease?: LtcSpendLease, defer = false): Promise<T> {
  utxoLedgerAsset(asset);
  if (lease && (leases.get(lease)?.storage !== storage || leases.get(lease)?.wallet.fingerprint !== fingerprint || leases.get(lease)?.gate.asset!==asset))
    return fail('book_lease_mismatch');
  const authority = storageAuthority(storage);
  lease?.assertCurrent();
  const profile = lease ? undefined : await lock(PROFILE_LOCK, 'shared', new AbortController().signal, false, defer);
  let book: LockLease | undefined;
  let owner: LockLease | undefined;
  try {
    const key = utxoLedgerLatchKey(fingerprint,asset), p = await presence(storage, key);
    const required = p.present || requiredProfiles.has(key);
    if (required) {
      requiredProfiles.add(key);
      if (authority !== 'persistent') return fail('persistent_storage_required');
      if (!p.present || latch(p.value, fingerprint, utxoLedgerNamespace(fingerprint,asset)).state !== 'Enrolled')
        return fail('book_enrollment_unavailable');
      if (!lease) owner = await lock(`smirk-ltc-ledger-owner:${utxoLedgerNamespace(fingerprint,asset)}`, 'exclusive',
        new AbortController().signal, true, defer);
    }
    book = await lock(`smirk-${asset}-address-book:${authority === 'persistent' ? utxoLedgerNamespace(fingerprint,asset) : fingerprint}`, 'exclusive',
      new AbortController().signal, authority === 'persistent', defer);
    const [leader, follower] = await Promise.all([
      presence(storage, 'smirk_native_settlement_quarantine_v1'),
      presence(storage, 'smirk_follower_recovery_only_v1'),
    ]);
    if (leader.present || follower.present) return fail('book_recovery_profile');
    lease?.assertCurrent();
    const result = await work(required);
    lease?.assertCurrent();
    return result;
  }
  finally {
    await book?.close();
    await owner?.close();
    await profile?.close();
  }
}
export interface LtcSpendOperation {
  readonly id: string;
  readonly planDigest: string;
  submit(wire: string, persistEigenRecovery?: (wire:string,txid:string)=>Promise<void>): Promise<{
    ok: boolean;
    txid: string;
    error?: string;
    relayWarning?: string;
  }>;
  releaseBeforeIntent(): Promise<void>;
}
export interface ProtocolFundingOperation {
  readonly id: string; readonly planDigest: string; readonly unsignedLockTxid: string;
  signAndSubmit(sign: (plan: LtcSpendPlan) => string): Promise<{ ok: boolean; txid: string; error?: string }>;
}
export interface ProtocolFundingRetryOperation {
  readonly id:string;readonly planDigest:string;readonly unsignedLockTxid:string;
  submitExact():Promise<{ok:boolean;txid:string;error?:string}>;
}
export interface ProtocolUnsignedRef {
  readonly operationId: string;
  readonly planDigest: string;
}
export interface ProtocolUnsignedReceipt extends ProtocolUnsignedRef {
  readonly fundingReady: false;
  readonly authorityCount: number;
}
export interface ProtocolUnsignedReservation {
  readonly reference: ProtocolUnsignedRef;
  readonly committed: Promise<ProtocolUnsignedReceipt>;
}
interface UnsignedIdentity {
  gate: WalletLtcSpendGate;
  fingerprint: string;
  association: ProtocolReservationAssociation;
  plan: LtcSpendPlan;
  id: string;
  planDigest: string;
  history: string | null;
  uncertain: boolean;
  busy: boolean;
  initialCompletion: boolean;
  assertOwner(): void;
  assertAction(): void;
}
const unsignedReferences = new WeakMap<ProtocolUnsignedRef, UnsignedIdentity>();
/** Relative fixed bridge consumer only; no package export or spend authority. */
export function consumeProtocolUnsignedCompletion(reference: ProtocolUnsignedRef, wallet: UnlockedWallet,
  association: ProtocolReservationAssociation): Readonly<{ operationId: string; planDigest: string; authorityHistory: string }> {
  const identity = unsignedReferences.get(reference);
  if (!identity || identity.gate !== WalletKeystore.utxoSpendGateFor(wallet,identity.gate.asset) || identity.fingerprint !== wallet.fingerprint
    || digest(encode(identity.association)) !== digest(encode(association))) return fail('protocol_reference_required');
  identity.assertOwner(); identity.assertAction();
  if (identity.uncertain || identity.busy || identity.history === null || identity.initialCompletion)
    return fail('reservation_unresolved');
  identity.initialCompletion = true;
  return Object.freeze({ operationId: identity.id, planDigest: identity.planDigest, authorityHistory: identity.history });
}
export interface LtcSpendLease {
  readonly asset:NativeUtxoAsset;
  readonly mode: 'legacy' | 'ledger';
  readonly walletFingerprint: string;
  readonly provider: ReturnType<typeof chainProviders.utxo>;
  assertCurrent(): void;
  excludedInputs(): ReadonlySet<string>;
  reserve(plan: LtcSpendPlan): Promise<LtcSpendOperation>;
  reserveProtocolUnsigned(binding: CreatedLeaderBinding): ProtocolUnsignedReservation;
  reserveProtocolFunding(binding: NativePreparedFundingBinding): ProtocolFundingOperation;
  reserveProtocolFundingRetry(binding:NativeExactFundingRetryBinding):ProtocolFundingRetryOperation;
  adoptProtocolUnsigned(reference: ProtocolUnsignedRef): Promise<ProtocolUnsignedReceipt>;
  /** Release the unsigned reservations of a swap that ended without broadcasting its lock. Returns how many rows were released. */
  releaseTerminalProtocolHolds(reference: ProtocolUnsignedRef): Promise<number>;
  close(): Promise<void>;
}
const leases = new WeakMap<LtcSpendLease, {
  wallet: UnlockedWallet;
  gate: WalletLtcSpendGate;
  storage: PlatformStorage;
  session?: Session;
}>();
const retainedCleanup = new Set<Promise<void>>();
export function assertLtcSpendLease(value: LtcSpendLease | undefined, wallet: UnlockedWallet): LtcSpendLease {
  if (!value || leases.get(value)?.wallet !== wallet || leases.get(value)?.gate !== WalletKeystore.utxoSpendGateFor(wallet,leases.get(value)!.gate.asset))
    return fail('custodian_admission_required');
  value.assertCurrent();
  return value;
}
export function assertUtxoSpendLease(value:LtcSpendLease|undefined,wallet:UnlockedWallet,asset:NativeUtxoAsset):LtcSpendLease {
  utxoLedgerAsset(asset);const held=assertLtcSpendLease(value,wallet);if(leases.get(held)!.gate.asset!==asset||held.asset!==asset)return fail('asset_scope');return held;
}
// Read-only projection from the authenticated wallet ledger. No signed wire,
// private key, retry permit or input-release authority leaves the session.
export function signedEigenBitcoinLocks(lease: LtcSpendLease, wallet: UnlockedWallet) {
  assertUtxoSpendLease(lease, wallet, 'btc');
  return leases.get(lease)!.session?.signedEigenLocks() ?? [];
}

function safeBackend(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || new TextEncoder().encode(value).length > 2048 || /[\u0000-\u0020\u007f?#\\]/.test(value))
    return false;
  try {
    const u = new URL(value);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !value.slice(value.indexOf('://') + 3).split('/')[0]!.includes('@');
  }
  catch {
    return false;
  }
}
async function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new LtcLedgerRefusal('outcome_timeout')), ms); })]);
  }
  finally {
    clearTimeout(timer);
  }
}
interface LtcLedgerAcquisition {
  readonly predecessorDigest32: string;
  readonly predecessor: WalletLtcLedgerSnapshot;
  readonly successorDigest32: string;
  readonly successor: WalletLtcLedgerSnapshot;
}
const copyLedgerState = (value: WalletLtcLedgerSnapshot): WalletLtcLedgerSnapshot => validateLtcLedgerSnapshot(JSON.parse(JSON.stringify(value)), value.namespace);
const ledgerStateIdentity = (value: WalletLtcLedgerSnapshot): string => digest(encode(copyLedgerState(value)));
interface FundingLedgerCursor {
  readonly proof: LtcFundingLeaseContinuity;
  readonly operationId: string;
  phase: 'acquired' | 'consumed' | 'intent' | 'outcome';
  dead: boolean; signingUsed: boolean; mutating: boolean;
  recordDigest32: string;
  snapshot: WalletLtcLedgerSnapshot;
  readonly assertPriorProofs?:()=>void;
}
/** Relative Core identity only. Its public label never grants a signer or a reservation. */
export interface LtcFundingLeaseContinuity { readonly type: 'ltc-funding-lease-continuity' }
const fundingLeaseProofs = new WeakMap<LtcFundingLeaseContinuity, {lease:LtcSpendLease;wallet:UnlockedWallet;session:Session;cursor:FundingLedgerCursor;storage:PlatformStorage}>();
class Session {
  private tail: Promise<unknown> = Promise.resolve();
  private mutations = 0;
  private fundingCursor?: FundingLedgerCursor;
  private readonly fundingAbort = new AbortController();
  private readonly fundingIo = new Set<Promise<void>>();
  private ordinaryIoRetirementFailed = false;
  get hasUnknownIoRetirement(): boolean { return this.ordinaryIoRetirementFailed; }
  private trackOrdinaryIo(terminal: Promise<void>): void {
    this.fundingIo.add(terminal);
    void terminal.then(() => this.fundingIo.delete(terminal), () => {
      this.ordinaryIoRetirementFailed = true; this.fundingIo.delete(terminal); this.stopFunding();
    });
  }
  private readonly stopFunding = () => this.fundingAbort.abort();
  constructor(readonly codec: WalletLtcLedgerCodec, readonly database: Database, private record: WalletLtcLedgerEnvelope,
    private state: WalletLtcLedgerSnapshot, private current: () => void,
    private readonly fundingRoute: { url: string; dialect: 'flat' | 'namespaced'; signal: AbortSignal;
      broadcast: (wire: string, read: BoundedReadOptions) => ReturnType<LtcSpendLease['provider']['broadcast']> },
    private readonly acquisition?: LtcLedgerAcquisition,
    private readonly observeOrdinary?: (row: StoredOperation, track: (terminal: Promise<void>) => void, signal: AbortSignal) => Promise<LtcOrdinaryObservation | null>) {
    const ownerCurrent = this.current;
    this.current = () => { ownerCurrent(); if (this.hasUnknownIoRetirement) return fail('io_terminal_unobserved'); };
    fundingRoute.signal.addEventListener('abort', this.stopFunding, { once: true });
    if (fundingRoute.signal.aborted) this.stopFunding();
  }
  excluded(): Set<string> { return excludedUtxoInputs(this.state); }
  signedEigenLocks() {
    this.current();
    return this.state.operations.flatMap(row => {
      const lock = row.plan.eigenLock;
      if (!lock || row.protocol || !row.attempted || !row.txid) return [];
      const input = row.plan.inputs[0]!;
      return [{ id: lock.swapId, txid: row.txid, state: row.state,
        script: row.plan.outputs[0]!.script, fundingTxid: input.txid, vout: input.vout,
        sameBackend: row.authority.url === this.fundingRoute.url && row.authority.dialect === this.fundingRoute.dialect }];
    });
  }
  claimFundingContinuity(proof: LtcFundingLeaseContinuity, predecessorDigest32: string, descriptor: SettlementDescriptor,
    multi?:Readonly<{wallet:UnlockedWallet;proofs:readonly NativePriorCaseProof[];created?:LeaderCreatedContinuityData}>): FundingLedgerCursor {
    this.current();const acquired=this.acquisition;
    if(!acquired||this.fundingCursor||this.mutations||!HEX32.test(predecessorDigest32)
      ||predecessorDigest32!==acquired.predecessorDigest32||envelopeDigest(this.record)!==acquired.successorDigest32
      ||ledgerStateIdentity(this.state)!==ledgerStateIdentity(acquired.successor))return fail('funding_acquisition_differs');
    const expected=copyLedgerState(acquired.predecessor);expected.fence=acquired.successor.fence;
    if(!Number.isSafeInteger(expected.revision+1))return fail('ledger_capacity');expected.revision++;
    if(ledgerStateIdentity(expected)!==ledgerStateIdentity(acquired.successor))return fail('funding_acquisition_differs');
    const assertPriorProofs=multi?()=>{
      if(multi.created){
        assertCreatedLedgerPredecessor(acquired.predecessor,descriptor,multi.wallet,multi.proofs,multi.created);
      }else assertLtcMultiSnapshotUnfunded(acquired.predecessor,descriptor,multi.wallet,multi.proofs);
    }:undefined;
    if(assertPriorProofs)assertPriorProofs();else assertNativeBackupReservation(acquired.predecessor,descriptor);
    const operation=acquired.predecessor.operations.find(row=>row.id===descriptor.reservationOperation32);
    if(!operation)return fail('backup_protocol_reservation');assertNativeBackupUnsignedOperation(operation);
    const cursor:FundingLedgerCursor={proof,operationId:descriptor.reservationOperation32,phase:'acquired',dead:false,signingUsed:false,mutating:false,
      recordDigest32:acquired.successorDigest32,snapshot:copyLedgerState(acquired.successor),...(assertPriorProofs?{assertPriorProofs}:{})};
    this.fundingCursor=cursor;this.assertFundingContinuity(cursor);return cursor;
  }
  assertFundingContinuity(cursor:FundingLedgerCursor):void {
    this.current();
    if(cursor!==this.fundingCursor||cursor.dead||this.fundingAbort.signal.aborted||this.mutations!==(cursor.mutating?1:0)
      ||envelopeDigest(this.record)!==cursor.recordDigest32||ledgerStateIdentity(this.state)!==ledgerStateIdentity(cursor.snapshot))return fail('funding_continuity_changed');
    try{cursor.assertPriorProofs?.();this.current();}catch(error){cursor.dead=true;throw error;}
  }
  private readonly siblingReads=new Set<Promise<unknown>>();
  private readonly siblingInventories=new Map<NativeUtxoAsset,Awaited<ReturnType<typeof acquireSiblingInventory>>>();
  readSiblingInventory(owner:WalletKeystore,storage:PlatformStorage,wallet:UnlockedWallet,asset:NativeUtxoAsset,cursor:FundingLedgerCursor):Promise<LtcBackupInventory>{
    const task=Promise.resolve().then(async()=>{
      this.assertFundingContinuity(cursor);if(asset===utxoRecordAsset(this.state))return this.readFundingInventory(storage,wallet.fingerprint,cursor);
      const current=()=>this.assertFundingContinuity(cursor);let row=this.siblingInventories.get(asset);
      if(!row){row=await acquireSiblingInventory(owner,storage,wallet,asset,current,this.fundingRoute.signal);this.siblingInventories.set(asset,row);current();}return row.read();
    });this.siblingReads.add(task);void task.then(()=>this.siblingReads.delete(task),()=>this.siblingReads.delete(task));return task;
  }
  async readFundingInventory(storage:PlatformStorage,fingerprint:string,cursor:FundingLedgerCursor):Promise<LtcBackupInventory> {
    this.assertFundingContinuity(cursor);if(cursor.phase!=='acquired'||cursor.mutating)return fail('funding_continuity_changed');
    const current=()=>{this.assertFundingContinuity(cursor);if(cursor.phase!=='acquired'||cursor.mutating)return fail('funding_continuity_changed');};
    const inventory=await readOwnedLtcBackupInventory(storage,fingerprint,this.codec,this.database,current);current();
    if(envelopeDigest(inventory.ledger)!==cursor.recordDigest32)return fail('funding_continuity_changed');
    return inventory;
  }
  consumeFundingContinuity(cursor:FundingLedgerCursor):void {
    this.assertFundingContinuity(cursor);
    if(cursor.phase!=='acquired'||cursor.mutating)return fail('funding_continuity_used');cursor.phase='consumed';
  }
  private mutate(change: (s: WalletLtcLedgerSnapshot) => void | Promise<void>, funding?:Readonly<{cursor:FundingLedgerCursor;expected:WalletLtcLedgerSnapshot;phase:'intent'|'outcome'}>): Promise<void> {
    const cursor=this.fundingCursor;
    if(cursor){
      if(!funding||funding.cursor!==cursor){cursor.dead=true;return fail('funding_continuity_changed');}
      this.assertFundingContinuity(cursor);if(cursor.mutating)return fail('funding_continuity_changed');cursor.mutating=true;
    }else if(funding)return fail('funding_continuity_required');
    this.mutations++;
    const work = this.tail.then(async () => {
      this.current();if(cursor)this.assertFundingContinuity(cursor);
      const next = copyLedgerState(this.state);
      if (!Number.isSafeInteger(next.revision + 1)) return fail('ledger_capacity');
      next.revision++;await change(next);this.current();
      const oldPages = this.state.history ?? [], newPages = next.history ?? [];
      if (newPages.length < oldPages.length || oldPages.some((page, index) => digest(encode(page)) !== digest(encode(newPages[index])))) return fail('history_changed');
      if(funding&&ledgerStateIdentity(next)!==ledgerStateIdentity(funding.expected))return fail('funding_successor_differs');
      const sealed = this.codec.seal(next);this.current();if(cursor)this.assertFundingContinuity(cursor);
      await this.database.write(this.codec.namespace, this.record, sealed);this.current();
      const readback = await this.database.read(this.codec.namespace);this.current();
      if (!readback || envelopeDigest(readback) !== envelopeDigest(sealed)) return fail('exact_readback_required');
      const decoded=copyLedgerState(this.codec.open(readback));
      if(ledgerStateIdentity(decoded)!==ledgerStateIdentity(next))return fail('exact_readback_required');
      this.state=decoded;this.record=readback;
      if(funding){funding.cursor.snapshot=copyLedgerState(decoded);funding.cursor.recordDigest32=envelopeDigest(readback);funding.cursor.phase=funding.phase;}
    }).catch(error=>{if(cursor)cursor.dead=true;throw error;}).finally(()=>{this.mutations--;if(cursor)cursor.mutating=false;});
    this.tail=work;return work;
  }
  private fundingSuccessor(cursor:FundingLedgerCursor, native:ReturnType<typeof consumeNativeFundingBinding>, wire:string,
    actual:Readonly<{txid:string;wireDigest:string}>, submitted?:boolean):Readonly<{cursor:FundingLedgerCursor;expected:WalletLtcLedgerSnapshot;phase:'intent'|'outcome'}> {
    this.assertFundingContinuity(cursor);const expected=copyLedgerState(cursor.snapshot);
    if(!Number.isSafeInteger(expected.revision+1))return fail('ledger_capacity');expected.revision++;
    const operation=expected.operations.find(row=>row.id===cursor.operationId);if(!operation)return fail('protocol_funding_association');
    if(submitted===undefined){
      if(cursor.phase!=='consumed'||!cursor.signingUsed)return fail('funding_continuity_used');assertNativeBackupUnsignedOperation(operation);
      Object.assign(operation,{state:'ExactBroadcastIntent',attempted:true,wire,txid:actual.txid,wireDigest:actual.wireDigest,
        funding:{capsuleDigest32:native.capsuleDigest32,authorityHistory32:native.authorityHistory,unsignedLockTxid:native.unsignedLockTxid}});
      return {cursor,expected,phase:'intent'};
    }
    if(cursor.phase!=='intent'||!operation.funding||operation.state!=='ExactBroadcastIntent'||!operation.attempted
      ||operation.wire!==wire||operation.txid!==actual.txid||operation.wireDigest!==actual.wireDigest)return fail('intent_retained');
    operation.state=submitted?'Submitted':'Unknown';return {cursor,expected,phase:'outcome'};
  }
  reserveProtocol(binding: CreatedLeaderBinding, lease: LtcSpendLease, gate: WalletLtcSpendGate,
    authority: Omit<RoutingAuthority, 'fence' | 'reservationRevision'>): ProtocolUnsignedReservation {
    this.current();
    const created = consumeCreatedLeaderBinding(binding, lease);
    const plan = validateLtcSpendPlan(created.plan), association = validateProtocolAssociation(created.association);
    if(utxoRecordAsset(plan)!==gate.asset || lease.asset!==gate.asset) return fail('asset_scope');
    const id = randomID(), planDigest = digest(encode(plan));
    const reference: ProtocolUnsignedRef = Object.freeze({ operationId: id, planDigest });
    const identity: UnsignedIdentity = { gate, fingerprint: lease.walletFingerprint, association, plan, id, planDigest,
      history: null, uncertain: false, busy: true, initialCompletion: false, assertOwner: created.assertOwner, assertAction: created.assertAction };
    unsignedReferences.set(reference, identity);
    // The returned identity is available before CAS. Failure never creates a replacement ID.
    const committed = this.mutate(s => {
      identity.assertAction();
      if (s.operations.length >= MAX_OPS) return fail('ledger_capacity');
      const held = excludedUtxoInputs(s);
      if (plan.inputs.some(i => held.has(`${i.txid}:${i.vout}`))) return fail('input_reserved');
      s.operations.push({ authority: { ...authority, fence: s.fence, reservationRevision: s.revision },
        protocol: { association, adoptions: [] }, id, state: 'ReservedUnsigned', plan, planDigest,
        attempted: false, wire: null, txid: null, wireDigest: null });
    }).then(() => {
      identity.assertAction();
      const op = this.state.operations.find(o => o.id === id)!;
      identity.history = digest(encode({ authority: op.authority, protocol: op.protocol }));
      return Object.freeze({ ...reference, fundingReady: false as const, authorityCount: 1 });
    }).catch(error => { identity.uncertain = true; throw error; }).finally(() => { identity.busy = false; });
    return Object.freeze({ reference, committed });
  }
  async adoptProtocol(reference: ProtocolUnsignedRef, lease: LtcSpendLease, gate: WalletLtcSpendGate,
    authority: Omit<RoutingAuthority, 'fence' | 'reservationRevision'>): Promise<ProtocolUnsignedReceipt> {
    this.current();
    const identity = unsignedReferences.get(reference);
    if (!identity || identity.gate !== gate || identity.fingerprint !== lease.walletFingerprint) return fail('protocol_reference_required');
    identity.assertOwner(); identity.assertAction();
    if (identity.uncertain || identity.busy || identity.history === null) return fail('reservation_unresolved');
    identity.busy = true;
    try {
      await this.mutate(s => {
        identity.assertAction();
        const op = s.operations.find(o => o.id === identity.id);
        if (!op || !op.protocol || op.state !== 'ReservedUnsigned' || op.attempted || op.wire !== null || op.txid !== null || op.wireDigest !== null
          || op.planDigest !== identity.planDigest || digest(encode(op.plan)) !== identity.planDigest
          || digest(encode(op.protocol.association)) !== digest(encode(identity.association))
          || digest(encode({ authority: op.authority, protocol: op.protocol })) !== identity.history
          || op.authority.url !== authority.url || op.authority.dialect !== authority.dialect) return fail('protocol_reservation_differs');
        if (op.protocol.adoptions.length >= 32) return fail('adoption_capacity');
        op.protocol.adoptions.push({ ...authority, fence: s.fence, reservationRevision: s.revision });
      });
      identity.assertOwner(); identity.assertAction(); this.current();
      const op = this.state.operations.find(o => o.id === identity.id)!;
      identity.history = digest(encode({ authority: op.authority, protocol: op.protocol }));
      return Object.freeze({ operationId: identity.id, planDigest: identity.planDigest, fundingReady: false,
        authorityCount: 1 + op.protocol!.adoptions.length });
    } catch (error) { identity.uncertain = true; throw error; }
    finally { identity.busy = false; }
  }
  reserveProtocolFunding(binding: NativePreparedFundingBinding, lease: LtcSpendLease): ProtocolFundingOperation {
    this.current();
    return this.protocolFunding(consumeNativeFundingBinding(binding,lease),true);
  }
  reserveProtocolFundingRetry(binding:NativeExactFundingRetryBinding,lease:LtcSpendLease):ProtocolFundingRetryOperation {
    this.current();const retry=consumeExactFundingRetry(binding,lease);
    const retained=this.state.operations.find(row=>row.id===retry.operationId);
    if(!retained?.funding||!retained.attempted||!retained.wire||!['ExactBroadcastIntent','Submitted','Unknown'].includes(retained.state))return fail('exact_intent_required');
    const operation=this.protocolFunding(Object.freeze({...retry,plan:validateLtcSpendPlan(retained.plan)}),false);
    return Object.freeze({id:operation.id,planDigest:operation.planDigest,unsignedLockTxid:operation.unsignedLockTxid,
      submitExact:()=>operation.signAndSubmit(()=>fail('funding_retry_cannot_sign'))});
  }
  private protocolFunding(native:Omit<ReturnType<typeof consumeNativeFundingBinding>,'continuity'>&{continuity?:LtcFundingLeaseContinuity},allowSignature:boolean):ProtocolFundingOperation {
    const cursor=allowSignature?this.fundingCursor:undefined;
    if(allowSignature&&(!cursor||cursor.proof!==native.continuity||cursor.phase!=='consumed')||!allowSignature&&this.fundingCursor)return fail('funding_continuity_required');
    const check = () => { this.current();if(cursor)this.assertFundingContinuity(cursor); native.assertCurrent(); };
    const operation = () => {
      check();
      const op = this.state.operations.find(row => row.id === native.operationId);
      if (!op || !op.protocol || op.state === 'ReleasedBeforeIntent' || op.state === 'Consumed'
        || op.planDigest !== native.planDigest || digest(encode(op.plan)) !== native.planDigest
        || digest(encode(op.plan)) !== digest(encode(native.plan))
        || digest(encode(op.protocol.association)) !== digest(encode(native.association))
        || !protocolAuthorityIncludes(op,native.authorityHistory))
        return fail('protocol_funding_association');
      if (op.funding && (op.funding.capsuleDigest32 !== native.capsuleDigest32
        || op.funding.authorityHistory32 !== native.authorityHistory || op.funding.unsignedLockTxid !== native.unsignedLockTxid))
        return fail('protocol_funding_association');
      if (op.authority.url !== this.fundingRoute.url || op.authority.dialect !== this.fundingRoute.dialect)
        return fail('routing_changed');
      return op;
    };
    const admitted = operation(), plan = validateLtcSpendPlan(admitted.plan);
    let used = false;
    return Object.freeze({ id: admitted.id, planDigest: admitted.planDigest, unsignedLockTxid: native.unsignedLockTxid,
      signAndSubmit: async (sign: (plan: LtcSpendPlan) => string) => {
        if (used) return fail('submission_already_reserved'); used = true;check();
        const observe=(label:'signer-entered'|'intent-readback'|'post-entered'|'outcome-readback')=>{const wallet=cursor?fundingLeaseProofs.get(cursor.proof)?.wallet:undefined;if(wallet)WalletKeystore.observeSyntheticLeaderFunding(wallet,label);};
        let op = operation();
        let wire: string;
        if (op.attempted) {
          if (!op.wire || !op.funding || !['ExactBroadcastIntent', 'Submitted', 'Unknown'].includes(op.state))
            return fail('intent_retained');
          wire = op.wire;
        } else {
          if (!allowSignature || op.state !== 'ReservedUnsigned' || op.funding || typeof sign !== 'function') return fail('intent_retained');
          // The fixed caller signs only this frozen plan. No transaction leaves before exact readback.
          if(!cursor||cursor.signingUsed)return fail('funding_continuity_used');cursor.signingUsed=true;
          await native.refreshNative();check();op=operation();
          if(op.state!=='ReservedUnsigned'||op.attempted||op.funding)return fail('intent_retained');
          observe('signer-entered');wire = sign(plan); check();
          const actual = validateSignedProtocolLtcPlan(plan, wire, native.unsignedLockTxid);
          if (actual.txid !== native.unsignedLockTxid) return fail('protocol_funding_txid');
          const intent=this.fundingSuccessor(cursor!,native as ReturnType<typeof consumeNativeFundingBinding>,wire,actual);
          await this.mutate(snapshot => {
            check(); const retained = snapshot.operations.find(row => row.id === native.operationId);
            if (!retained || !retained.protocol || retained.state !== 'ReservedUnsigned' || retained.attempted || retained.funding
              || retained.planDigest !== native.planDigest
              || !protocolAuthorityIncludes(retained,native.authorityHistory))
              return fail('intent_retained');
            Object.assign(retained, { state: 'ExactBroadcastIntent', attempted: true, wire,
              txid: actual.txid, wireDigest: actual.wireDigest,
              funding: { capsuleDigest32: native.capsuleDigest32, authorityHistory32: native.authorityHistory,
                unsignedLockTxid: native.unsignedLockTxid } });
          },intent);
          check(); op = operation();observe('intent-readback');
        }
        const actual = validateSignedProtocolLtcPlan(plan, wire, native.unsignedLockTxid);
        if (actual.txid !== native.unsignedLockTxid || actual.txid !== op.txid || actual.wireDigest !== op.wireDigest
          || wire !== op.wire) return fail('intent_retained');
        await native.refreshNative();check();op=operation();
        if(wire!==op.wire||actual.txid!==op.txid||actual.wireDigest!==op.wireDigest)return fail('intent_retained');
        check(); let submitted = false;
        try {
          observe('post-entered');const response = await this.fundingRoute.broadcast(wire, {
            signal: this.fundingAbort.signal, timeoutMs: 10000, maxResponseBytes: 4096, assertCurrent: check,
            trackTerminal: terminal => {
              this.fundingIo.add(terminal);
              void terminal.then(() => this.fundingIo.delete(terminal), () => this.fundingIo.delete(terminal));
            },
          });
          check(); submitted = !response.error && response.data?.txid === actual.txid;
        } catch { /* Every uncertain submission retains the identical signed intent and all inputs. */ }
        try {
          const outcome=cursor?this.fundingSuccessor(cursor,native as ReturnType<typeof consumeNativeFundingBinding>,wire,actual,submitted):undefined;
          await bounded(this.mutate(snapshot => {
            check(); const retained = snapshot.operations.find(row => row.id === native.operationId);
            if (!retained?.funding || !retained.attempted || retained.wire !== wire || retained.txid !== actual.txid
              || retained.wireDigest !== actual.wireDigest || retained.funding.capsuleDigest32 !== native.capsuleDigest32)
              return fail('intent_retained');
            retained.state = submitted ? 'Submitted' : 'Unknown';
          },outcome), 10000);observe('outcome-readback');
        } catch { return { ok: false, txid: actual.txid, error: 'LTC funding outcome unknown; exact intent and inputs remain reserved.' }; }
        return submitted ? { ok: true, txid: actual.txid }
          : { ok: false, txid: actual.txid, error: 'LTC funding outcome unknown; exact intent and inputs remain reserved.' };
      },
    });
  }
  async reserve(input: LtcSpendPlan, broadcast: (wire: string) => ReturnType<LtcSpendLease['provider']['broadcast']>, authority: Omit<RoutingAuthority, 'fence' | 'reservationRevision'>): Promise<LtcSpendOperation> {
    const plan = validateLtcSpendPlan(input), id = randomID(), planDigest = digest(encode(plan));
    await this.mutate(async s => {
      if (utxoRecordAsset(plan) !== utxoRecordAsset(s)) return fail('asset_scope');
      const pendingWireBytes = (s.operations.filter(row => row.state === 'ReservedUnsigned').length + 1) * (2*1024*1024 + 4096);
      if (s.operations.length >= MAX_OPS || encode({...s,history:[]}).length + encode(plan).length + pendingWireBytes > MAX_BYTES) {
        const freshlyConfirmed = new Set<string>();
        // Unknown/intent/protocol rows never become history through acknowledgement or absence.
        if (!s.operations.some(row => row.state === 'ReleasedBeforeIntent' && !row.protocol) && this.observeOrdinary) {
          for (const row of s.operations) {
            if (row.protocol || row.funding || !['Submitted','Unknown','ExactBroadcastIntent'].includes(row.state)) continue;
            const evidence = await this.observeOrdinary(row, terminal => this.trackOrdinaryIo(terminal), this.fundingAbort.signal); this.current();
            if (evidence) {
              // A positive inclusion for this exact wire supersedes an
              // interrupted response. Retain all historical input exclusions.
              row.state = 'Submitted';
              row.observation = evidence;
              freshlyConfirmed.add(row.id);
              break;
            }
          }
        }
        const next = archiveLtcLedgerRows(s, freshlyConfirmed);
        if (next.operations.length >= MAX_OPS) return fail('ledger_capacity');
        Object.assign(s, next);
      }
      const held = excludedUtxoInputs(s);
      if (plan.inputs.some(i => held.has(`${i.txid}:${i.vout}`)))
        return fail('input_reserved');
      if (encode({...s,history:[]}).length + encode(plan).length + pendingWireBytes > MAX_BYTES) return fail('ledger_capacity');
      // Reserve the largest admitted exact wire for every still-unsigned operation.
      const unsigned = s.operations.filter(row => row.state === 'ReservedUnsigned').length + 1;
      assertOrdinaryLedgerBudget(encode(s).length + encode(plan).length + 2048, unsigned * (2 * 1024 * 1024 + 4096), (s.history ?? []).length, fail);
      s.operations.push({
        authority: {
          ...authority, fence: s.fence, reservationRevision: s.revision
        }, id, state: 'ReservedUnsigned', plan, planDigest, attempted: false, wire: null, txid: null, wireDigest: null
      });
    });
    let attempted = false;
    return Object.freeze({
      id, planDigest,
      releaseBeforeIntent: async () => {
        this.current();
        if (attempted)
          return fail('intent_retained');
        await this.mutate(s => {
          const op = s.operations.find(o => o.id === id);
          if (!op || op.protocol || op.state !== 'ReservedUnsigned' || op.attempted)
            return fail('intent_retained');
          op.state = 'ReleasedBeforeIntent';
        });
      },
      submit: async (wire: string, persistEigenRecovery?: (wire:string,txid:string)=>Promise<void>) => {
        this.current();
        if (Boolean(plan.eigenLock) !== (typeof persistEigenRecovery==='function')) return fail('eigen_recovery_required');
        if (attempted)
          return fail('submission_already_reserved');
        attempted = true;
        const actual = validateSignedLtcPlan(plan, wire);
        await this.mutate(s => {
          const op = s.operations.find(o => o.id === id);
          if (!op || op.protocol || op.state !== 'ReservedUnsigned' || op.attempted || op.planDigest !== planDigest)
            return fail('intent_retained');
          Object.assign(op, {
            state: 'ExactBroadcastIntent', attempted: true, wire, txid: actual.txid, wireDigest: actual.wireDigest
          });
        });
        this.current();
        let submitted = false;
        let relayWarning: string | undefined;
        let recoveryPending = Boolean(persistEigenRecovery);
        try {
          if (persistEigenRecovery) {
            // SET-69 permits 10s to write Commit, 60s for confirmation and
            // 2s to close. Leave time to seal and read back both local records.
            await bounded(persistEigenRecovery(wire,actual.txid), 100_000);
            this.current();
            recoveryPending = false;
          }
          const response = await bounded(broadcast(wire), 10000);
          submitted = !response.error && response.data?.txid === actual.txid;
          relayWarning = response.relayWarning;
        }
        catch { /* Retain the exact intent. */ }
        const unverified = {
          ok: false, txid: actual.txid, error: recoveryPending
            ? 'The swap recovery checkpoint could not be confirmed. The wallet retained the signed lock for reconciliation.'
            : 'Payment submission outcome unknown; retained intent requires reconciliation.',
          ...(relayWarning ? { relayWarning } : {}),
        };
        try {
          await bounded(this.mutate(s => {
            const op = s.operations.find(o => o.id === id);
            if (!op || !op.attempted || op.txid !== actual.txid)
              return fail('intent_retained');
            op.state = submitted ? 'Submitted' : 'Unknown';
          }), 10000);
        }
        catch {
          return unverified;
        }
        return submitted ? { ok: true, txid: actual.txid } : unverified;
      },
    });
  }
  /**
   * A swap that ended (refunded, settled, abandoned or expired) without ever signing its lock must give its inputs back.
   * Only rows that never reached exact-intent are released. A row that signed keeps its hold, because its inputs are
   * spent, or in flight, on chain and releasing them could allow a conflicting spend.
   */
  async releaseTerminalProtocolHolds(reference: ProtocolUnsignedRef): Promise<number> {
    const { operationId, planDigest } = reference;
    let released = 0;
    await this.mutate(s => {
      for (const row of s.operations) {
        const a = row.protocol?.association;
        if (!a || row.state !== 'ReservedUnsigned' || row.attempted || row.wire !== null || row.txid !== null || row.wireDigest !== null || row.funding) continue;
        if (row.id === operationId && row.planDigest === planDigest) { row.state = 'ReleasedBeforeIntent'; released++; }
      }
    });
    return released;
  }
  async close(): Promise<void> {
    this.stopFunding();
    await this.tail.catch(() => { });
    while (this.fundingIo.size > 0) await Promise.allSettled([...this.fundingIo]);
    if (this.hasUnknownIoRetirement) return fail('io_terminal_unobserved');
    this.fundingRoute.signal.removeEventListener('abort', this.stopFunding);
    await Promise.allSettled([...this.siblingReads]);
    const siblings=await Promise.allSettled(Array.from(this.siblingInventories.values(),row=>row.close()));
    if(siblings.some(row=>row.status==='rejected')){this.ordinaryIoRetirementFailed=true;return fail('backup_retirement');}
    await this.database.close();
  }
}
interface BookInstallationGrant {
  readonly asset:NativeUtxoAsset;
  readonly storage: PlatformStorage;
  readonly fingerprint: string;
  readonly owner: WalletKeystore;
  readonly wallet: UnlockedWallet;
  readonly transition: LockLease;
  assertCurrent(): void;
}
const bookInstallationGrants = new WeakMap<object, BookInstallationGrant>();
/** Internal validation only. Grants are minted inside the exclusive installer. */
export function assertLtcBookInstallationPermit(permit: unknown, storage: PlatformStorage, fingerprint: string,asset:NativeUtxoAsset='ltc'): void {
  utxoLedgerAsset(asset);
  const grant = permit && typeof permit === 'object' ? bookInstallationGrants.get(permit) : undefined;
  if (!grant || grant.storage !== storage || grant.fingerprint !== fingerprint || grant.asset!==asset) return fail('book_installation_permit_required');
  grant.owner.assertUnlockedWallet(grant.wallet);
  grant.assertCurrent();
}
/** Read-only inventory ownership, relative Core use only. Never a spend or installation permit. */
export interface LtcBackupInventory {
  readonly fingerprint: string;
  readonly namespace32: string;
  readonly ledger: WalletLtcLedgerEnvelope;
  readonly latch: Readonly<{ present: true; value: Readonly<Latch> }>;
  readonly addressBook: Readonly<{ present: true; value: Readonly<UtxoAddressBookState> }>;
}
const backupInventories = new WeakMap<LtcBackupInventory, { state: WalletLtcLedgerSnapshot; wallet?: UnlockedWallet; current(): void }>();
/**
 * Existing authenticated BTC ledger plus a caller-bound, on-demand primary
 * address chain read. The owning caller must bind the reviewed provider and
 * exact retained outpoint packet before invoking this read-only projection.
 */
export function assessBtcUnreservedPrimary(inventory: LtcBackupInventory, wallet: UnlockedWallet, observation: {
  listing: UtxoListing;
  heightBefore: number;
  heightAfter: number;
  retainedInputs: readonly Readonly<{ txid: string; vout: number }>[];
}) {
  const owned = backupInventories.get(inventory);
  if (!owned || owned.wallet !== wallet || inventory.fingerprint !== wallet.fingerprint || utxoRecordAsset(owned.state) !== 'btc')
    return fail('btc_read_inventory');
  owned.current();
  const { listing, heightBefore, heightAfter, retainedInputs } = observation;
  const address = wallet.addresses.btc;
  if (!integer(heightBefore) || heightBefore === 0 || heightAfter !== heightBefore ||
      !listing || listing.asset !== 'btc' || listing.address !== address || !Array.isArray(listing.utxos) ||
      listing.utxos.length > 256 || !Array.isArray(retainedInputs) || retainedInputs.length < 1 || retainedInputs.length > 256)
    return fail('btc_read_chain_scope');
  let script: Uint8Array;
  try { script = OutScript.encode(Address(utxoLedgerNetwork('btc')).decode(address)); }
  catch { return fail('btc_read_primary_script'); }
  if (script.length !== 22 || script[0] !== 0 || script[1] !== 20) return fail('btc_read_primary_script');

  const outpoint = (txid: unknown, vout: unknown): string => {
    if (typeof txid !== 'string' || !HEX32.test(txid) || /^0+$/.test(txid) || !integer(vout, 0xffffffff))
      return fail('btc_read_outpoint');
    return `${txid}:${vout}`;
  };
  const held = excludedUtxoInputs(owned.state);
  const retained = new Set(retainedInputs.map(({ txid, vout }) => outpoint(txid, vout)));
  if (retained.size !== retainedInputs.length) return fail('btc_read_retained_duplicate');
  const retainedHeldCount = [...retained].filter(key => held.has(key)).length;
  const listed = new Set<string>();
  const maximum = 2100000000000000;
  let confirmedPrimaryAtoms = 0, availableConfirmedPrimaryAtoms = 0, availableCount = 0;
  let retainedListedCount = 0, heldListedCount = 0;
  for (const row of listing.utxos) {
    const key = outpoint(row.txid, row.vout);
    if (listed.has(key) || !integer(row.value, maximum) || row.value === 0 || !integer(row.height, heightAfter) ||
        (row.address !== undefined && row.address !== address) || row.masterPath !== undefined)
      return fail('btc_read_listing');
    listed.add(key);
    if (retained.has(key)) retainedListedCount++;
    if (held.has(key)) heldListedCount++;
    if (row.height === 0) continue;
    confirmedPrimaryAtoms += row.value;
    if (confirmedPrimaryAtoms > maximum) return fail('btc_read_supply');
    // The independent historical set stays off-limits even if the wallet
    // cannot corroborate every member as part of an authenticated hold.
    if (held.has(key) || retained.has(key)) continue;
    availableConfirmedPrimaryAtoms += row.value;
    availableCount++;
  }
  owned.current();
  return Object.freeze({ confirmedPrimaryAtoms, availableConfirmedPrimaryAtoms, availableCount,
    retainedCount: retained.size, retainedListedCount, retainedHeldCount, heldListedCount, financialAuthority: false as const });
}
/** Relative fixed collector check. Copied inventory labels cannot pass this authentication seam. */
export function assertLtcBackupInventoryAssociation(inventory: LtcBackupInventory, descriptor: SettlementDescriptor): void {
  const value = backupInventories.get(inventory);
  if (!value) return fail('backup_inventory_required');
  value.current(); assertNativeBackupReservation(value.state, descriptor); value.current();
}
/** Public commitments from an external observation, used only for equality. */
export interface OriginalLtcInputIdentity {
  readonly unsignedLockTxid: string;
  readonly unsignedLockWireSha256: string;
  readonly originalInputSha256: string;
}
/** Public state of one authenticated association. No wire, signer, retry or release permit. */
export function leaderSettlementFundingPhase(inventory:LtcBackupInventory,descriptor:SettlementDescriptor,
  original?: Readonly<OriginalLtcInputIdentity>): Readonly<{
    state:'ReservedUnsigned'|'ExactBroadcastIntent'|'Unknown'|'Submitted';
    capsuleDigest32:string|null;
    originalInputMatched?: true;
  }> {
  const owned=backupInventories.get(inventory);if(!owned)return fail('backup_inventory_required');owned.current();
  const { wireHash: unsignedWireSha256 } = authenticateNativeBackupAssociation(owned.state,descriptor);
  const matches=owned.state.operations.filter(row=>row.id===descriptor.reservationOperation32);
  if(matches.length!==1)return fail('historical_funding_required');const row=matches[0]!;
  if (original !== undefined) {
    assertOriginalLtcInput(owned.state,descriptor,row,unsignedWireSha256,original);
    owned.current();
    return Object.freeze({ state:'ReservedUnsigned', capsuleDigest32:null, originalInputMatched:true });
  }
  if(row.state==='ReservedUnsigned'){assertNativeBackupUnsignedOperation(row);owned.current();return Object.freeze({state:'ReservedUnsigned',capsuleDigest32:null});}
  if(!['ExactBroadcastIntent','Unknown','Submitted'].includes(row.state)||!row.attempted||!row.wire||!row.wireDigest||!row.funding
    ||row.txid!==descriptor.unsignedLockTxid||row.funding.unsignedLockTxid!==row.txid||row.funding.authorityHistory32!==descriptor.authorityHistory32
    ||row.authority.url!==api.getBaseUrl()||row.authority.dialect!==api.getWalletApiStyle())return fail('historical_funding_required');
  owned.current();return Object.freeze({state:row.state as 'ExactBroadcastIntent'|'Unknown'|'Submitted',capsuleDigest32:row.funding.capsuleDigest32});
}
/** Authenticated retained funding facts only. This is not a signer, retry, or hold-release capability. */
export function historicalSettlementFunding(inventory:LtcBackupInventory,descriptor:SettlementDescriptor) {
  const owned=backupInventories.get(inventory);if(!owned)return fail('backup_inventory_required');owned.current();
  authenticateNativeBackupAssociation(owned.state,descriptor);
  const matches=owned.state.operations.filter(row=>row.id===descriptor.reservationOperation32);
  if(matches.length!==1)return fail('historical_funding_required');
  const operation=matches[0]!;
  if(!['Submitted','Unknown'].includes(operation.state)||!operation.attempted||!operation.wire||!operation.wireDigest
    ||operation.txid!==descriptor.unsignedLockTxid||!operation.funding
    ||operation.funding.unsignedLockTxid!==operation.txid||operation.funding.authorityHistory32!==descriptor.authorityHistory32
    ||operation.authority.url!==api.getBaseUrl()||operation.authority.dialect!==api.getWalletApiStyle())return fail('historical_funding_required');
  const result=Object.freeze({operation32:operation.id,planDigest32:operation.planDigest,authorityHistory32:operation.funding.authorityHistory32,
    capsuleDigest32:operation.funding.capsuleDigest32,fundingTxid32:operation.txid,fundingWireDigest32:operation.wireDigest,
    fundingState:operation.state as 'Submitted'|'Unknown',fundingAsset:utxoRecordAsset(owned.state),amountAtoms:operation.plan.amountAtoms,fundingFeeAtoms:operation.plan.feeAtoms});
  owned.current();return result;
}
/** Read-only prefunding predicate. Callers cannot turn this result into a reservation or grant. */
export function assertNativeBackupUnsignedOperation(operation: Pick<StoredOperation, 'state' | 'attempted' | 'wire' | 'txid' | 'wireDigest' | 'funding'>): void {
  if (operation.state !== 'ReservedUnsigned' || operation.attempted || operation.wire !== null || operation.txid !== null
    || operation.wireDigest !== null || operation.funding !== undefined) return fail('backup_funding_already_started');
}
/** Only the fixed collector's genuine authenticated inventory may satisfy this boundary. */
export function assertLtcBackupInventoryUnfunded(inventory: LtcBackupInventory, descriptor: SettlementDescriptor): void {
  const value = backupInventories.get(inventory);
  if (!value) return fail('backup_inventory_required');
  value.current(); assertNativeBackupReservation(value.state, descriptor);
  const operation = value.state.operations.find(candidate => candidate.id === descriptor.reservationOperation32);
  if (!operation) return fail('backup_protocol_reservation');
  assertNativeBackupUnsignedOperation(operation); value.current();
}

/** V2 inspection only: every additional protocol hold needs its own live branded source proof.
 * This does not alter the v1 reservation or funding gates and does not release inputs.
 */
export function assertLtcMultiBackupInventoryUnfunded(inventory:LtcBackupInventory,descriptor:SettlementDescriptor,
  wallet:UnlockedWallet,proofs:readonly NativePriorCaseProof[]):void {
  const value=backupInventories.get(inventory);
  if(!value||wallet.fingerprint!==inventory.fingerprint||!Array.isArray(proofs)||proofs.length>256)return fail('backup_inventory_required');
  value.current();assertLtcMultiSnapshotUnfunded(value.state,descriptor,wallet,proofs);value.current();
}
/** Historical-only asset inventory still requires every protocol hold's live source proof. */
export function assertUtxoSettledBackupInventory(inventory:LtcBackupInventory,wallet:UnlockedWallet,proofs:readonly NativePriorCaseProof[]):void {
 const value=backupInventories.get(inventory);if(!value||inventory.fingerprint!==wallet.fingerprint)return fail('backup_inventory_required');
 value.current();assertLtcMultiSnapshotUnfunded(value.state,undefined,wallet,proofs);value.current();
}
/** Inspect one extra unsigned hold after independently matching both historical proofs.
 * This reads the held inventory. It cannot admit a backup, release an input, or attach funding. */
export function readLtcPreReadyAssociation(inventory:LtcBackupInventory,wallet:UnlockedWallet,
 proofs:readonly NativePriorCaseProof[]):Readonly<ProtocolReservationAssociation & {unsignedLockSha256:string}> {
  return readLtcCreatedArchiveRow(inventory,wallet,proofs).association;
}

/** Bind the optional new Ready operation separately from the reviewed historical proofs and the original Created row. */
export function readLtcCreatedArchiveRow(inventory:LtcBackupInventory,wallet:UnlockedWallet,
 proofs:readonly NativePriorCaseProof[],selected?:SettlementDescriptor) {
  const value=backupInventories.get(inventory);
  if(!value||inventory.fingerprint!==wallet.fingerprint)return fail('backup_inventory_required');
  value.current();
  const row=matchCreatedArchiveRow(value.state,wallet,proofs,selected);value.current();return row;
}
function assertCreatedLedgerPredecessor(state:WalletLtcLedgerSnapshot,descriptor:SettlementDescriptor,wallet:UnlockedWallet,
 proofs:readonly NativePriorCaseProof[],created:LeaderCreatedContinuityData):void {
 const old=createdFundingPredecessor(created,wallet,descriptor),row=matchCreatedArchiveRow(state,wallet,proofs,descriptor);
 if(row.operation32!==old.operation32||row.planDigest32!==old.planDigest32||row.association.session!==old.session32
   ||row.association.graph!==old.graphDigest32||row.association.namespace!==old.child.namespace32||
   row.association.checkpoint!==old.child.record.digest32||row.association.checkpointRevision!=='1')return fail('backup_protocol_association');
}
function matchCreatedArchiveRow(state:WalletLtcLedgerSnapshot,wallet:UnlockedWallet,proofs:readonly NativePriorCaseProof[],selected?:SettlementDescriptor) {
  const c8=selectedPrivateC8ReadyHistory(wallet.fingerprint);
  if(utxoRecordAsset(state)!=='ltc'||proofs.length!==(c8?3:2)||new Set(proofs).size!==proofs.length)
    return fail('backup_inventory_required');
  const holds=state.operations.filter(row=>row.protocol&&row.state!=='ReleasedBeforeIntent');
  if(holds.length!==proofs.length+(selected?2:1))return fail('backup_additional_protocol_hold');
  const matched=new Set<StoredOperation>();
  if(selected){
    authenticateNativeBackupAssociation(state,selected);
    const active=holds.find(row=>row.id===selected.reservationOperation32);
    if(!active)return fail('backup_protocol_reservation');
    assertNativeBackupUnsignedOperation(active);
    matched.add(active);
  }
  const history:NativeRetainedHistory[]=[];
  for(const proof of proofs){
    if(proof.type!=='native-retained-history-proof')return fail('backup_additional_protocol_hold');
    const matches=holds.flatMap(row=>{
      const a=row.protocol!.association;
      try{
        const saved=assertNativeRetainedHistoryProof(proof,wallet,{operation32:row.id,planDigest32:row.planDigest,
          session32:a.session,graphDigest32:a.graph,protocolNamespace32:a.namespace});
        assertNativeBackupAssociationForInspection(state,saved.descriptor,false,saved.history);
        return [{row,history:saved.history}];
      }catch{return [];}
    });
    const match=matches[0];
    if(matches.length!==1||!match||matched.has(match.row))return fail('backup_additional_protocol_hold');
    matched.add(match.row);history.push(match.history);
  }
  if(c8&&!matchesCreatedReadyHistory(history,c8))return fail('backup_additional_protocol_hold');
  const remaining=holds.filter(row=>!matched.has(row));
  if(remaining.length!==1)return fail('backup_additional_protocol_hold');
  const row=remaining[0]!;
  assertNativeBackupUnsignedOperation(row);
  if(row.authority.url!==api.getBaseUrl()||row.authority.dialect!==api.getWalletApiStyle())
    return fail('backup_protocol_association');
  const a=row.protocol!.association;
  if(holds.some(other=>other!==row&&(other.protocol!.association.namespace===a.namespace||
    other.protocol!.association.session===a.session)))return fail('backup_protocol_association');
  const association=originalUnsignedBinding(row);return Object.freeze({operation32:row.id,planDigest32:row.planDigest,association});
}

function originalUnsignedBinding(row:StoredOperation):Readonly<ProtocolReservationAssociation & {unsignedLockSha256:string}> {
  const tx = new Transaction({ version: row.plan.version, lockTime: row.plan.lockTime, allowUnknownOutputs: true });
  for (const input of row.plan.inputs) tx.addInput({ txid: input.txid, index: input.vout, sequence: input.sequence });
  for (const output of row.plan.outputs) tx.addOutput({ script: hexToBytes(output.script), amount: BigInt(output.valueAtoms) });
  return Object.freeze({...row.protocol!.association,unsignedLockSha256:bytesToHex(sha256(tx.unsignedTx))});
}

/** Scoped to a current encrypted ledger read and the exact archived operation. */
export function readPreservedCreatedAssociation(inventory:LtcBackupInventory,wallet:UnlockedWallet,operation32:string,planDigest32:string) {
  const value=backupInventories.get(inventory);
  if(!value||wallet.fingerprint!==inventory.fingerprint||utxoRecordAsset(value.state)!=='ltc')return fail('backup_inventory_required');
  value.current();
  const result=readCreatedArchiveOperation(value.state,operation32,planDigest32,settlementBackendIdentity(api.getBaseUrl(),api.getWalletApiStyle()));
  value.current();return result;
}

/** Data comparison only. The caller authenticates the encrypted ledger before using this projection. */
export function readCreatedArchiveOperation(state:WalletLtcLedgerSnapshot,operation32:string,planDigest32:string,backendIdentity32:string) {
  if(utxoRecordAsset(state)!=='ltc')return fail('backup_protocol_association');
  const rows=state.operations.filter(row=>row.id===operation32);
  if(rows.length!==1)return fail('backup_protocol_association');
  const row=rows[0]!;
  if(!row.protocol||settlementBackendIdentity(row.authority.url,row.authority.dialect)!==backendIdentity32
    ||row.planDigest!==planDigest32)return fail('backup_protocol_association');
  assertNativeBackupUnsignedOperation(row);
  return originalUnsignedBinding(row);
}

/** Internal fixed predecessor check, usable without reacquiring the profile lock. */
function assertLtcMultiSnapshotUnfunded(state:WalletLtcLedgerSnapshot,descriptor:SettlementDescriptor|undefined,
 wallet:UnlockedWallet,proofs:readonly NativePriorCaseProof[]):void {
  if(!Array.isArray(proofs)||proofs.length>256)return fail('backup_inventory_required');
  const descriptors=Object.getOwnPropertyDescriptors(proofs);
  if(Reflect.ownKeys(proofs).length!==proofs.length+1||Array.from({length:proofs.length},(_,i)=>i).some(i=>!descriptors[i]||!Object.hasOwn(descriptors[i]!, 'value')))return fail('backup_inventory_required');
  const copied=Array.from({length:proofs.length},(_,i)=>descriptors[i]!.value as NativePriorCaseProof);
  const selected=descriptor?state.operations.find(row=>row.id===descriptor.reservationOperation32):undefined;
  if(descriptor){authenticateNativeBackupAssociation(state,descriptor);if(!selected)return fail('backup_protocol_reservation');assertNativeBackupUnsignedOperation(selected);}
  const pendingIds=new Set<string>();
  for(const proof of copied){
    if(!proof||Object.getOwnPropertyDescriptor(proof,'type')?.value!=='native-pending-case-proof')continue;
    const pending=pendingBackupDescriptor(proof,wallet);
    const id='kind' in pending?validateRecoveryDescriptor(pending.descriptor).reservation.operationId:pending.reservationOperation32;
    if(id===selected?.id||pendingIds.has(id))return fail('backup_additional_protocol_hold');
    assertPendingBackupAssociation(state,pending);
    pendingIds.add(id);
  }
  const additional=state.operations.filter(row=>row.protocol&&row.id!==selected?.id&&row.state!=='ReleasedBeforeIntent'&&!pendingIds.has(row.id));
  if(additional.length+pendingIds.size!==copied.length||new Set(copied).size!==copied.length)return fail('backup_additional_protocol_hold');
  const used=new Set<NativePriorCaseProof>();
  for(const row of additional){
    if (!row.protocol) return fail('backup_additional_protocol_hold');
    const association = row.protocol.association;
    const expected = {operation32:row.id,planDigest32:row.planDigest,session32:association.session,
      graphDigest32:association.graph,protocolNamespace32:association.namespace};
    const matches = copied.filter(proof => {
      if (!proof || typeof proof !== 'object') return false;
      try {
        if (Object.getOwnPropertyDescriptor(proof,'type')?.value === 'native-retained-history-proof') {
          const owned = assertNativeRetainedHistoryProof(proof as Extract<NativePriorCaseProof,{type:'native-retained-history-proof'}>,wallet,expected);
          assertNativeBackupAssociationForInspection(state,owned.descriptor,false,owned.history);
        } else {
          if (!row.funding || !row.txid || !row.wireDigest) return false;
          assertNativeSettledSourceProof(proof as Extract<NativePriorCaseProof,{type:'native-settled-source-proof'}>,wallet,
            {...expected,authorityHistory32:row.funding.authorityHistory32,fundingTxid32:row.txid,fundingWireDigest32:row.wireDigest});
        }
        return true;
      } catch { return false; }
    });
    if(matches.length!==1||used.has(matches[0]!))return fail('backup_additional_protocol_hold');
    used.add(matches[0]!);
  }
}

async function readOwnedLtcBackupInventory(storage: PlatformStorage, fingerprint: string, codec: WalletLtcLedgerCodec, database: Database, current: () => void, wallet?: UnlockedWallet): Promise<LtcBackupInventory> {
        current();
        const marker = await presence(storage, utxoLedgerLatchKey(fingerprint,codec.asset??'ltc')); current();
        if (!marker.present) return fail('backup_latch_missing');
        if (marker.value === undefined) return fail('backup_latch_undefined');
        const markerFields = ['schema', 'fingerprint', 'namespace', 'genesis', 'state'];
        const markerProperties = marker.value && typeof marker.value === 'object' ? Object.getOwnPropertyDescriptors(marker.value) : {};
        if (!marker.value || typeof marker.value !== 'object' || Reflect.ownKeys(marker.value).length !== markerFields.length
          || markerFields.some(key => !markerProperties[key] || !('value' in markerProperties[key]!))) return fail('backup_latch_corrupt');
        const enrolled = latch(Object.fromEntries(markerFields.map(key => [key, markerProperties[key]!.value])), fingerprint, codec.namespace);
        if (enrolled.state !== 'Enrolled') return fail('backup_latch_corrupt');
        const book = await snapshotLtcBookForBackup(storage, fingerprint,codec.asset??'ltc'); current();
        const encrypted = await database.readBackup(codec.namespace); current();
        const state = codec.open(encrypted); current();
        if (state.genesis !== enrolled.genesis) return fail('backup_ledger_genesis');
        const inventory: LtcBackupInventory = Object.freeze({ fingerprint, namespace32: codec.namespace, ledger: encrypted,
          latch: Object.freeze({ present: true, value: Object.freeze({ schema: 1, fingerprint,
            namespace: codec.namespace, genesis: enrolled.genesis, state: 'Enrolled' }) }), addressBook: book });
        backupInventories.set(inventory, { state, current, ...(wallet ? { wallet } : {}) }); return inventory;
}
/** Fixed held-lease lane, relative Core only. It never acquires another profile or owner lock. */
export function claimLtcFundingLeaseContinuity(lease:LtcSpendLease,wallet:UnlockedWallet,predecessorDigest32:string,descriptor:SettlementDescriptor):LtcFundingLeaseContinuity {
  assertLtcSpendLease(lease,wallet);const held=leases.get(lease);
  if(!held?.session||lease.mode!=='ledger'||storageAuthority(held.storage)!=='persistent')return fail('funding_lease_required');
  const proof:LtcFundingLeaseContinuity=Object.freeze({type:'ltc-funding-lease-continuity'});
  const cursor=held.session.claimFundingContinuity(proof,predecessorDigest32,descriptor);
  fundingLeaseProofs.set(proof,{lease,wallet,session:held.session,cursor,storage:held.storage});return proof;
}
/** Fixed multicase held-lease lane. Every prior proof remains live through each cursor check. */
export function claimLtcMultiFundingLeaseContinuity(lease:LtcSpendLease,wallet:UnlockedWallet,predecessorDigest32:string,
 descriptor:SettlementDescriptor,proofs:readonly NativePriorCaseProof[],created?:LeaderCreatedContinuityData):LtcFundingLeaseContinuity {
  assertLtcSpendLease(lease,wallet);const held=leases.get(lease);
  if(!held?.session||lease.mode!=='ledger'||storageAuthority(held.storage)!=='persistent'||!Array.isArray(proofs)||proofs.length>256)return fail('funding_lease_required');
  const descriptors=Object.getOwnPropertyDescriptors(proofs);
  if(Reflect.ownKeys(proofs).length!==proofs.length+1||Array.from({length:proofs.length},(_,i)=>i).some(i=>!descriptors[i]||!Object.hasOwn(descriptors[i]!,'value')))return fail('funding_lease_required');
  const owned=Object.freeze(Array.from({length:proofs.length},(_,i)=>descriptors[i]!.value as NativePriorCaseProof));
  const proof:LtcFundingLeaseContinuity=Object.freeze({type:'ltc-funding-lease-continuity'});
  const cursor=held.session.claimFundingContinuity(proof,predecessorDigest32,descriptor,{wallet,proofs:owned,...(created?{created}:{})});
  fundingLeaseProofs.set(proof,{lease,wallet,session:held.session,cursor,storage:held.storage});return proof;
}
function fundingLease(proof:LtcFundingLeaseContinuity,lease?:LtcSpendLease) {
  const saved=proof&&typeof proof==='object'?fundingLeaseProofs.get(proof):undefined;
  if(!saved||lease&&saved.lease!==lease||leases.get(saved.lease)?.session!==saved.session)return fail('funding_lease_required');
  assertLtcSpendLease(saved.lease,saved.wallet);saved.session.assertFundingContinuity(saved.cursor);return saved;
}
export function assertLtcFundingLeaseContinuity(proof:LtcFundingLeaseContinuity,lease:LtcSpendLease):void {fundingLease(proof,lease);}
export function consumeLtcFundingLeaseContinuity(proof:LtcFundingLeaseContinuity,lease:LtcSpendLease):void {
  const saved=fundingLease(proof,lease);saved.session.consumeFundingContinuity(saved.cursor);
}
export function readUtxoFundingLeaseAssetInventory(proof:LtcFundingLeaseContinuity,asset:NativeUtxoAsset):Promise<LtcBackupInventory> {
 const saved=fundingLease(proof),held=leases.get(saved.lease);if(!held)return fail('funding_lease_required');return held.gate.readFundingSiblingInventory(proof,asset);
}
export function readLtcFundingLeaseInventory(proof:LtcFundingLeaseContinuity):Promise<LtcBackupInventory> {
  const saved=fundingLease(proof);return saved.session.readFundingInventory(saved.storage,saved.wallet.fingerprint,saved.cursor);
}
async function acquireSiblingInventory(owner:WalletKeystore,storage:PlatformStorage,wallet:UnlockedWallet,asset:NativeUtxoAsset,current:()=>void,signal:AbortSignal) {
 current();const codec=await owner.captureUtxoLedgerCodec(wallet,asset);current();
 const held=await backupLock(`smirk-ltc-ledger-owner:${codec.namespace}`,signal);let database:Database|undefined;
 try{current();database=await Database.open(signal,true,false,asset);current();const db=database;
   return {read:()=>readOwnedLtcBackupInventory(storage,wallet.fingerprint,codec,db,current),async close(){try{await db.close();}finally{await held.close();}}};
 }catch(error){try{await database?.close();}finally{await held.close();}throw error;}
}
export interface LtcBackupSnapshotSession {
  assertCurrent(): void;
  read(): Promise<LtcBackupInventory>;
  readAsset(asset:NativeUtxoAsset):Promise<LtcBackupInventory>;
  close(): Promise<void>;
}
async function backupLock(name: string, signal: AbortSignal): Promise<LockLease> {
  if (!globalThis.navigator?.locks || signal.aborted) return fail('backup_locks_unavailable');
  let release!: () => void, acquired!: () => void, refuse!: (error: unknown) => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>((resolve, reject) => { acquired = resolve; refuse = reject; });
  const terminal = navigator.locks.request(name, { mode: 'exclusive', ifAvailable: true }, async grant => {
    if (!grant || signal.aborted) return fail('backup_busy');
    acquired(); await held;
  });
  void terminal.catch(refuse);
  await ready;
  return { async close() { release(); await terminal; } };
}
export class WalletLtcSpendGate {
  constructor(private owner: WalletKeystore, private storage: PlatformStorage,readonly asset:NativeUtxoAsset='ltc') { utxoLedgerAsset(asset); }
  /** Fixed actual-wallet snapshot. Holds the exclusive profile lock across all read passes. */
  async openBackupSnapshot(wallet: UnlockedWallet): Promise<LtcBackupSnapshotSession> {
    if (WalletKeystore.utxoSpendGateFor(wallet,this.asset) !== this || storageAuthority(this.storage) !== 'persistent')
      return fail('backup_wallet_authority');
    const generation = this.owner.captureSessionGeneration(), signal = this.owner.captureSessionSignal(wallet);
    const fingerprint = wallet.fingerprint, originalExpiry = wallet.sessionExpiresAtMs;
    const initialWall = Date.now(), initialMono = performance.now();
    let lastWall = -1, lastMono = -1, closed = false, closing: Promise<void> | undefined;
    const pending = new Set<Promise<unknown>>();
    const current = () => {
      this.owner.assertUnlockedWallet(wallet);
      const now = Date.now(), mono = performance.now();
      if (closed || signal.aborted || this.owner.captureSessionGeneration() !== generation
        || this.owner.captureSessionSignal(wallet) !== signal || wallet.fingerprint !== fingerprint
        || !(wallet.seed instanceof Uint8Array) || wallet.seed.length !== 64
        || digest(sha256(wallet.seed)) !== fingerprint || !Number.isSafeInteger(now) || now < 0 || now < lastWall
        || !Number.isFinite(initialMono) || !Number.isSafeInteger(initialWall) || !Number.isFinite(mono) || mono < 0 || mono < lastMono
        || (originalExpiry !== undefined && (!Number.isSafeInteger(originalExpiry) || now >= originalExpiry
          || mono - initialMono >= originalExpiry - initialWall)))
        return fail('backup_wallet_changed');
      lastWall = now; lastMono = mono;
    };
    current();
    const profile = await backupLock(PROFILE_LOCK, signal);
    const siblings=new Map<NativeUtxoAsset,Awaited<ReturnType<typeof acquireSiblingInventory>>>();
    let ownerLock: LockLease | undefined, database: Database | undefined;
    const close = (): Promise<void> => {
      if (closing) return closing;
      let yes!: () => void, no!: (error: unknown) => void;
      closing = new Promise<void>((resolve, reject) => { yes = resolve; no = reject; });
      closed = true; signal.removeEventListener('abort', abort);
      void (async () => {
        const results = await Promise.allSettled([...pending]);
        const cleanup = await Promise.allSettled([Promise.resolve().then(() => database?.close()),...Array.from(siblings.values(),row=>Promise.resolve().then(()=>row.close()))]);
        const locks = await Promise.allSettled([Promise.resolve().then(() => ownerLock?.close()), Promise.resolve().then(() => profile.close())]);
        if (cleanup.some(r => r.status === 'rejected') || locks.some(r => r.status === 'rejected')) return fail('backup_retirement');
        // Failed reads are operation refusals, not proof that their native terminal remains live.
        void results;
      })().then(yes, no);
      return closing;
    };
    const abort = () => { void close().catch(() => { /* The owner collector also awaits the shared retirement. */ }); };
    signal.addEventListener('abort', abort, { once: true });
    try {
      current();
      const capturing = Promise.resolve().then(() => this.owner.captureUtxoLedgerCodec(wallet,this.asset)); pending.add(capturing);
      let codec: WalletLtcLedgerCodec;
      try { codec = await capturing; } finally { pending.delete(capturing); }
      current();
      const ownerAcquisition = Promise.resolve().then(() => backupLock(`smirk-ltc-ledger-owner:${codec.namespace}`, signal)).then(value => { ownerLock = value; });
      pending.add(ownerAcquisition);
      try { await ownerAcquisition; } finally { pending.delete(ownerAcquisition); }
      current();
      const opened = Promise.resolve().then(() => Database.open(signal, true,false,this.asset)).then(value => { database = value; }); pending.add(opened);
      try { await opened; } finally { pending.delete(opened); }
      current();
      const read = (): Promise<LtcBackupInventory> => readOwnedLtcBackupInventory(this.storage, fingerprint, codec, database!, current, wallet);
      return Object.freeze({ assertCurrent: current,
        readAsset:(asset:NativeUtxoAsset)=>{current();const task=Promise.resolve().then(async()=>{current();if(asset===this.asset)return read();
          let row=siblings.get(asset);if(!row){row=await acquireSiblingInventory(this.owner,this.storage,wallet,asset,current,signal);siblings.set(asset,row);current();}return row.read();});
          pending.add(task);void task.then(()=>pending.delete(task),()=>pending.delete(task));return task;},
        read: () => { current(); const job = Promise.resolve().then(read); pending.add(job); void job.then(() => pending.delete(job), () => pending.delete(job)); return job; }, close });
    } catch (error) {
      try { await close(); } catch { return fail('backup_retirement'); }
      throw error;
    }
  }
  async readFundingSiblingInventory(proof:LtcFundingLeaseContinuity,asset:NativeUtxoAsset):Promise<LtcBackupInventory> {
    const saved=fundingLease(proof);if(leases.get(saved.lease)?.gate!==this)return fail('funding_lease_required');
    return saved.session.readSiblingInventory(this.owner,this.storage,saved.wallet,asset,saved.cursor);
  }
  /** Recovery import only, under the privately held existing profile-transition lock. */
  async restoreNativeBackupRows(wallet: UnlockedWallet, ref: NativeSettlementRestoreRef): Promise<void> {
    if (WalletKeystore.utxoSpendGateFor(wallet,this.asset) !== this || storageAuthority(this.storage) !== 'persistent') return fail('restore_wallet_authority');
    const expected = claimNativeRestoreLtc(ref, this.owner, wallet,this.asset); assertNativeRestoreStorage(ref, this.storage, wallet);
    const codec = await this.owner.captureUtxoLedgerCodec(wallet,this.asset); assertNativeRestoreCurrent(ref);
    const encrypted = validateLtcLedgerEnvelope(decodeSpendLedgerBackup(expected.ledger), codec.namespace);
    codec.open(encrypted);
    const signal = nativeRestoreSignal(ref), held = await backupLock(`smirk-ltc-ledger-owner:${codec.namespace}`, signal);
    let database: Database | undefined, failure: unknown;
    try {
      database = await Database.open(signal, false, true,this.asset); assertNativeRestoreCurrent(ref);
      await database.restoreBackup(codec.namespace, encrypted, signal, () => assertNativeRestoreCurrent(ref)); assertNativeRestoreCurrent(ref);
      const key = utxoLedgerLatchKey(wallet.fingerprint,this.asset), prior = await presence(this.storage, key); assertNativeRestoreCurrent(ref);
      if (prior.present) return fail('restore_latch_occupied');
      await this.storage.set(key, expected.latch.value); assertNativeRestoreCurrent(ref);
      await restoreLtcBookFromNativeBackup(this.storage, wallet, ref); assertNativeRestoreCurrent(ref);
    } catch (error) { failure = error; }
    const retired = await Promise.allSettled([Promise.resolve().then(() => database?.close()), Promise.resolve().then(() => held.close())]);
    if (retired.some(row => row.status === 'rejected')) throw new AggregateError([...(failure ? [failure] : []), ...retired.flatMap(row => row.status === 'rejected' ? [row.reason] : [])], 'Native ledger restore or retirement failed.');
    if (failure) throw failure;
    await this.verifyNativeBackupRows(wallet, ref);
  }
  async verifyNativeBackupRows(wallet: UnlockedWallet, ref: NativeSettlementRestoreRef): Promise<void> {
    const expected = readNativeRestoreLtc(ref, this.owner, wallet,this.asset); assertNativeRestoreStorage(ref, this.storage, wallet);
    await this.verifyNativeRows(wallet, expected, () => assertNativeRestoreCurrent(ref), nativeRestoreSignal(ref));
  }
  async verifyNativeRestartRows(wallet: UnlockedWallet, ref: NativeSettlementRestartRef): Promise<void> {
    const expected = readNativeRestartLtc(ref, this.owner, wallet,this.asset); assertNativeRestartStorage(ref, this.storage, wallet);
    await this.verifyNativeRows(wallet, expected, () => assertNativeRestartCurrent(ref), nativeRestartSignal(ref));
  }
  private async verifyNativeRows(wallet: UnlockedWallet, expected: ReturnType<typeof readNativeRestoreLtc>, current: () => void, signal: AbortSignal): Promise<void> {
    const codec = await this.owner.captureUtxoLedgerCodec(wallet,this.asset); current();
    const held = await backupLock(`smirk-ltc-ledger-owner:${codec.namespace}`, signal);
    let database: Database | undefined, failure: unknown;
    try {
      database = await Database.open(signal, true, true,this.asset); current();
      await database.assertExactBackupKey(codec.namespace); current();
      const actual = await database.readBackup(codec.namespace); current(); codec.open(actual);
      if (envelopeDigest(actual) !== envelopeDigest(validateLtcLedgerEnvelope(decodeSpendLedgerBackup(expected.ledger), codec.namespace))) return fail('restore_ledger_readback');
      const marker = await presence(this.storage, utxoLedgerLatchKey(wallet.fingerprint,this.asset)); current();
      if (!marker.present || !sameNativeBackupStorageRecord(marker.value, expected.latch.value)) return fail('restore_latch_readback');
      const book = await snapshotLtcBookForBackup(this.storage, wallet.fingerprint,this.asset); current();
      if (!sameNativeBackupStorageRecord(book.value, expected.addressBook.value)) return fail('restore_book_readback');
    } catch (error) { failure = error; }
    const retired = await Promise.allSettled([Promise.resolve().then(() => database?.close()), Promise.resolve().then(() => held.close())]);
    if (retired.some(row => row.status === 'rejected')) throw new AggregateError([...(failure ? [failure] : []), ...retired.flatMap(row => row.status === 'rejected' ? [row.reason] : [])], 'Native ledger restore verification or retirement failed.');
    if (failure) throw failure;
  }
  async enter(wallet: UnlockedWallet,cancelSignal?:AbortSignal): Promise<LtcSpendLease> {
    return this.enterOwned(wallet, cancelSignal);
  }
  private async enterOwned(wallet: UnlockedWallet, cancelSignal?: AbortSignal, eigenSwapId?: string, forSend = false): Promise<LtcSpendLease> {
    if (eigenSwapId !== undefined && (this.asset !== 'btc' || !/^[0-9a-f]{32}$/.test(eigenSwapId))) return fail('invalid_eigen_lock');
    // Only covers setup. Settlement and recovery never depend on this lease.
    // Allow for the full negotiation, maker decision and confirmation windows.
    const lifetime = eigenSwapId ? 15 * 60_000 : 90_000;
    let reserved = false;
    const requireOrdinary = () => { if (eigenSwapId) return fail('eigen_scope'); };
    if (WalletKeystore.isPortableFollowerOnly(wallet)) return fail('follower_recovery_only');
    const firstCaseRequired=WalletKeystore.firstNativeLeaderRequiresLedger(wallet);
    const authority = storageAuthority(this.storage);
    const codec = await this.owner.captureUtxoLedgerCodec(wallet,this.asset), walletSignal = this.owner.captureSessionSignal(wallet), signal=cancelSignal?AbortSignal.any([walletSignal,cancelSignal]):walletSignal, fingerprint = codec.fingerprint;
    const profile = await lock(PROFILE_LOCK, 'shared', signal, false);
    let walletLock: LockLease | undefined, session: Session | undefined, database: Database | undefined, closed = false, closing: Promise<void> | undefined;
    try {
      const provider = chainProviders.utxo(this.asset), epoch = utxoProviderGeneration(chainProviders, this.asset), binding = smirkBackendBinding(provider);
      const broadcastMethod = provider.broadcast;
      const fundingMethod = binding?.client.broadcastTx;
      const broadcast = (wire: string) => broadcastMethod.call(provider, wire);
      const sessionId = randomID(), generation = this.owner.captureSessionGeneration();
      const client = binding?.client, url = client?.getBaseUrl(), dialect = client?.getWalletApiStyle(), clientEpoch = client?.getBackendGeneration();
      let last = Date.now(), lastMono = performance.now();
      const start = last, mono = lastMono;
      let revoked = false;
      const current = () => {
        if (revoked)
          return fail('authority_revoked');
        try {
          if (closed || signal.aborted)
            return fail('lease_closed');
          codec.assertCurrent();
          const now = Date.now();
          const nowMono = performance.now();
          if (!integer(now) || now < last || now - start >= lifetime || !Number.isFinite(nowMono) || nowMono < lastMono || nowMono - mono >= lifetime)
            return fail('spend_expired');
          last = now;
          lastMono = nowMono;
          if (provider.asset !== this.asset || smirkBackendBinding(provider) !== binding || provider.broadcast !== broadcastMethod || chainProviders.utxo(this.asset) !== provider || utxoProviderGeneration(chainProviders, this.asset) !== epoch || (client && (client.getBaseUrl() !== url || client.getWalletApiStyle() !== dialect || client.getBackendGeneration() !== clientEpoch || client.broadcastTx !== fundingMethod || smirkBackendBinding(provider)?.client !== client)))
            return fail('routing_changed');
        }
        catch (error) {
          revoked = true;
          throw error;
        }
      };
      const historyMethod = provider.getHistory, heightMethod = provider.getHeight;
      const observeOrdinary = async (row: StoredOperation, track: (terminal: Promise<void>) => void, ownedSignal = signal): Promise<LtcOrdinaryObservation | null> => {
        const check = () => { current(); if (provider.getHistory !== historyMethod || provider.getHeight !== heightMethod) return fail('routing_changed'); };
        check(); if (row.protocol || row.funding || !['Submitted','Unknown','ExactBroadcastIntent'].includes(row.state) || !row.attempted || !row.wire || !row.txid
          || row.authority.url !== url || row.authority.dialect !== dialect) return null;
        const signed = validateSignedLtcPlan(row.plan, row.wire);
        if (signed.txid !== row.txid || signed.wireDigest !== row.wireDigest) return fail('invalid_record');
        const request = async <T>(invoke: (read: BoundedReadOptions) => Promise<T>): Promise<T> => {
          check();
          const terminals: Promise<void>[] = [];
          let release!: () => void, rejectRetirement!: (error: unknown) => void;
          const ownership = new Promise<void>((resolve, reject) => { release = resolve; rejectRetirement = reject; });
          void ownership.catch(() => {}); track(ownership);
          try {
            return await invoke({ signal: ownedSignal, timeoutMs: 5000, maxResponseBytes: 1024 * 1024, assertCurrent: check,
              trackTerminal(terminal) { terminals.push(terminal); void terminal.catch(() => {}); } });
          } finally {
            const results = await Promise.allSettled(terminals);
            if (!terminals.length || results.some(result => result.status === 'rejected')) {
              const error = new LtcLedgerRefusal('io_terminal_unobserved'); rejectRetirement(error); throw error;
            }
            release(); check();
          }
        };
        try {
          const before = await request(read => heightMethod.call(provider, read)); check();
          const height = before.data?.height;
          if (before.error || !integer(height) || height < 1) return null;
          let inclusion: number | undefined;
          const addresses = new Set(row.plan.inputs.map(input => Address(utxoLedgerNetwork(this.asset)).encode(OutScript.decode(hexToBytes(input.ownerScript)))));
          for (const address of addresses) {
            const result = await request(read => historyMethod.call(provider, address, read)); check();
            if (result.error || !result.data || result.data.asset !== this.asset || result.data.address !== address || !Array.isArray(result.data.transactions)) return null;
            const matches = result.data.transactions.filter(item => item.txid === row.txid);
            if (matches.length !== 1 || !integer(matches[0]!.height) || matches[0]!.height < 1 || height - matches[0]!.height + 1 < 6
              || inclusion !== undefined && inclusion !== matches[0]!.height) return null;
            inclusion = matches[0]!.height;
          }
          const after = await request(read => heightMethod.call(provider, read)); check();
          if (after.error || after.data?.height !== height || inclusion === undefined) return null;
          return { transaction32: row.txid, inclusionHeight: inclusion, tipHeight: height, observedAt: Date.now(), url: url!, dialect: dialect! };
        } catch (error) { check(); if (error instanceof LtcLedgerRefusal && error.cause === 'io_terminal_unobserved') throw error; return null; }
      };
      current();
      const key = utxoLedgerLatchKey(fingerprint,this.asset), p = await presence(this.storage, key);
      current();
      const required = firstCaseRequired || p.present || requiredProfiles.has(key);
      if (required) {
        requiredProfiles.add(key);
        if (authority !== 'persistent') return fail('persistent_storage_required');
        if (!p.present)
          return fail('enrollment_missing');
        const marker = latch(p.value, fingerprint, codec.namespace);
        if (marker.state !== 'Enrolled')
          return fail('installation_incomplete');
        if (!safeBackend(url))
          return fail('backend_identity');
        if (!binding || binding.asset !== this.asset || client !== api || !integer(epoch) || !integer(clientEpoch) || !['flat', 'namespaced'].includes(String(dialect)))
          return fail('reviewed_provider_required');
        walletLock = await lock(`smirk-ltc-ledger-owner:${codec.namespace}`, 'exclusive', signal, true);
        current();
        database = await Database.open(signal,false,false,this.asset);
        current();
        const stored = await database.read(codec.namespace);
        current();
        if (!stored || stored.genesis !== marker.genesis)
          return fail('ledger_genesis_missing');
        const predecessor = copyLedgerState(codec.open(stored));
        const state = copyLedgerState(predecessor);
        // Only a fresh exclusive owner can reach this point. A previous
        // renderer can no longer sign or submit through the retired lease.
        // Retire abandoned BTC and LTC reviews in the same authenticated
        // compare-and-swap as the new fence. Never infer absence of a relay.
        if (forSend) {
          for (const row of state.operations) {
            if (row.protocol || row.funding || row.observation ||
                row.authority.url !== url || row.authority.dialect !== dialect ||
                row.state !== 'ReservedUnsigned' || row.attempted !== false ||
                row.wire !== null || row.txid !== null || row.wireDigest !== null) continue;
            row.state = 'ReleasedBeforeIntent';
          }
        }
        if (!Number.isSafeInteger(state.revision + 1)) return fail('ledger_capacity');
        state.fence = randomID();
        state.revision++;
        const next = codec.seal(state);
        await database.write(codec.namespace, stored, next);
        current();
        const readback = await database.read(codec.namespace);
        current();
        if (!readback || envelopeDigest(readback) !== envelopeDigest(next))
          return fail('exact_readback_required');
        const successor = copyLedgerState(codec.open(readback));
        if (ledgerStateIdentity(successor) !== ledgerStateIdentity(state)) return fail('exact_readback_required');
        session = new Session(codec, database, readback, successor, current, { url: url!, dialect: dialect!, signal,
          broadcast: (wire, read) => fundingMethod!.call(client!, this.asset, wire, read) },
          {predecessorDigest32:envelopeDigest(stored),predecessor,successorDigest32:envelopeDigest(readback),successor:copyLedgerState(successor)}, observeOrdinary);
      }
      const lease: LtcSpendLease = Object.freeze({
        asset:this.asset,
        mode: required ? 'ledger' : 'legacy', walletFingerprint: fingerprint, provider, assertCurrent: current,
        excludedInputs: () => { current(); return session?.excluded() ?? new Set<string>(); },
        reserve: async (plan: LtcSpendPlan) => {
          current();
          if (!session)
            return fail('ledger_not_enrolled');
          const checked = validateLtcSpendPlan(plan);
          if (eigenSwapId) {
            if (reserved || checked.eigenLock?.swapId !== eigenSwapId) return fail('eigen_scope');
            reserved = true;
          }
          return session.reserve(checked, broadcast, {
            session: sessionId, generation, providerGeneration: epoch!, clientGeneration: clientEpoch!, url: url!, dialect: dialect!, validUntil: Math.min(start + lifetime, wallet.sessionExpiresAtMs ?? Number.MAX_SAFE_INTEGER)
          });
        },
        reserveProtocolUnsigned: (binding: CreatedLeaderBinding) => {
          requireOrdinary(); current(); if (!session) return fail('ledger_not_enrolled');
          return session.reserveProtocol(binding, lease, this, { session: sessionId, generation,
            providerGeneration: epoch!, clientGeneration: clientEpoch!, url: url!, dialect: dialect!,
            validUntil: Math.min(start + 90000, wallet.sessionExpiresAtMs ?? Number.MAX_SAFE_INTEGER) });
        },
        reserveProtocolFunding: (binding: NativePreparedFundingBinding) => {
          requireOrdinary(); current(); if (!session) return fail('ledger_not_enrolled');
          return session.reserveProtocolFunding(binding, lease);
        },
        reserveProtocolFundingRetry:(binding:NativeExactFundingRetryBinding)=>{
          requireOrdinary(); current();if(!session)return fail('ledger_not_enrolled');return session.reserveProtocolFundingRetry(binding,lease);
        },
        adoptProtocolUnsigned: async (reference: ProtocolUnsignedRef) => {
          requireOrdinary(); current(); if (!session) return fail('ledger_not_enrolled');
          return session.adoptProtocol(reference, lease, this, { session: sessionId, generation,
            providerGeneration: epoch!, clientGeneration: clientEpoch!, url: url!, dialect: dialect!,
            validUntil: Math.min(start + 90000, wallet.sessionExpiresAtMs ?? Number.MAX_SAFE_INTEGER) });
        },
        releaseTerminalProtocolHolds: async (reference: ProtocolUnsignedRef) => {
          requireOrdinary(); current(); if (!session) return fail('ledger_not_enrolled');
          const identity = unsignedReferences.get(reference);
          if (!identity || identity.gate !== this || identity.fingerprint !== fingerprint ||
            identity.id !== reference.operationId || identity.planDigest !== reference.planDigest)
            return fail('protocol_reference_required');
          return session.releaseTerminalProtocolHolds(reference);
        },
        close: () => {
          if (closing)
            return closing;
          closed = true;
          const cleanup = (async () => {
            try {
              if (session)
                await session.close();
              else
                await database?.close();
            }
            finally {
              // Unknown transport retirement is a finite failure, not successful custody release.
              if (!session?.hasUnknownIoRetirement) {
                await walletLock?.close();
                await profile.close();
              }
            }
          })();
          closing = cleanup;
          retainedCleanup.add(cleanup);
          void cleanup.finally(() => retainedCleanup.delete(cleanup)).catch(() => { });
          return cleanup;
        },
      });
      leases.set(lease, {
        wallet, gate: this, storage: this.storage, ...(session?{session}:{})
      });
      return lease;
    }
    catch (e) {
      closed = true;
      await database?.close();
      await walletLock?.close();
      await profile.close();
      throw e;
    }
  }
  /** Wallet sends require durable input holds. Swap and read-only callers keep their existing admission. */
  async enterForSend(wallet: UnlockedWallet, cancelSignal?: AbortSignal, eigenSwapId?: string): Promise<LtcSpendLease> {
    const lease = await this.enterOwned(wallet, cancelSignal, eigenSwapId, true);
    if (lease.mode === 'ledger') return lease;
    try {
      lease.assertCurrent();
      const binding = smirkBackendBinding(lease.provider);
      if (binding?.asset !== this.asset || binding.client !== api || !safeBackend(api.getBaseUrl()))
        return fail('reviewed_provider_required');
    } finally {
      await lease.close();
    }
    try {
      await this.install(wallet, cancelSignal);
    } catch (error) {
      // Another wallet window may have installed while this one retired its legacy lease.
      if (!(error instanceof LtcLedgerRefusal) || error.cause !== 'enrollment_already_required') throw error;
    }
    const protectedLease = await this.enterOwned(wallet, cancelSignal, eigenSwapId, true);
    if (protectedLease.mode === 'ledger') return protectedLease;
    await protectedLease.close();
    return fail('ledger_not_enrolled');
  }
  async install(wallet: UnlockedWallet, cancelSignal?: AbortSignal): Promise<void> {
    if (WalletKeystore.isPortableFollowerOnly(wallet)) return fail('follower_recovery_only');
    const firstCase=WalletKeystore.firstNativeLeaderRequiresLedger(wallet);
    const campaign=this.asset==='ltc'&&!firstCase&&WalletKeystore.consumeForwardCampaignInstallation(wallet,this.owner,this.storage,'ltc');
    const synthetic=!firstCase&&!campaign&&!LTC_SPEND_LEDGER_INSTALLATION_ENABLED;
    if(firstCase)WalletKeystore.consumeFirstNativeLeaderInstallation(wallet,this.owner,this.storage);
    else if(synthetic){try{WalletKeystore.consumeSyntheticLeaderInstallation(wallet,this.owner,this.storage);}catch{return fail('installation_closed');}}
    try{
      await this.installOwned(wallet,firstCase,campaign,cancelSignal);
      if(firstCase)WalletKeystore.completeFirstNativeLeaderInstallation(wallet,this.owner,this.storage);
    }catch(error){
      if(firstCase)WalletKeystore.revokeFirstNativeLeaderWallet(wallet);
      if(synthetic)WalletKeystore.revokeSyntheticLeaderQualification(wallet);
      throw error;
    }
  }
  private async installOwned(wallet:UnlockedWallet,firstCase=false,campaign=false,cancelSignal?:AbortSignal):Promise<void> {
    const checkEnrollment=()=>{if(firstCase)WalletKeystore.assertFirstNativeLeaderInstallation(wallet,this.owner,this.storage);
      if(campaign)WalletKeystore.assertForwardCampaignInstallation(wallet,this.owner,this.storage,'ltc');};checkEnrollment();
    if (storageAuthority(this.storage) !== 'persistent') return fail('persistent_storage_required');
    if (!wallet.mnemonic && !wallet.seed)
      return fail('enrollment_password_unlock_required');
    const codec = await this.owner.captureUtxoLedgerCodec(wallet,this.asset);checkEnrollment();
    const parentSignal=firstCase?WalletKeystore.firstNativeLeaderInstallationSignal(wallet,this.owner,this.storage):campaign?WalletKeystore.forwardCampaignInstallationSignal(wallet,this.owner,this.storage,'ltc'):this.owner.captureSessionSignal(wallet);
    const signal = cancelSignal ? AbortSignal.any([parentSignal, cancelSignal]) : parentSignal;
    const current = () => { parentSignal.throwIfAborted(); codec.assertCurrent(); checkEnrollment(); };
    const transition = await lock(PROFILE_LOCK, 'exclusive', signal, true);
    let database: Database | undefined, bookPermit: object | undefined,primary:unknown,caught=false;
    try {
      signal.throwIfAborted();
      current();
      if (WalletKeystore.utxoSpendGateFor(wallet,this.asset) !== this) return fail('custodian_admission_required');
      const key = utxoLedgerLatchKey(codec.fingerprint,this.asset), prior = await presence(this.storage, key);
      current();
      if (prior.present || requiredProfiles.has(key))
        return fail('enrollment_already_required');
      const marker: Latch = {
        schema: 1, fingerprint: codec.fingerprint, namespace: codec.namespace, genesis: randomID(), state: 'Installing'
      };
      database = await Database.open(signal, false, false, this.asset);
      current();
      if (await database.read(codec.namespace)) return fail('unexpected_ledger');
      current();
      bookPermit = Object.freeze({});
      bookInstallationGrants.set(bookPermit, {
        asset:this.asset, storage: this.storage, fingerprint: codec.fingerprint, owner: this.owner, wallet, transition,
        assertCurrent: () => {
          current();
          if (WalletKeystore.utxoSpendGateFor(wallet,this.asset) !== this) return fail('custodian_admission_required');
        },
      });
      await prepareLtcBookInstallation(this.storage, codec.fingerprint, bookPermit,this.asset);
      signal.throwIfAborted();
      current();
      // Once the Installing marker is written, finish under the wallet's existing custody.
      // Leaving the Send screen cannot strand the migration between durable writes.
      requiredProfiles.add(key);
      current();await this.storage.set(key, marker);
      current();
      const written = await presence(this.storage, key);current();
      if (!written.present || !sameNativeBackupStorageRecord(written.value, {...marker}))
        return fail('enrollment_readback');
      current();
      const state: WalletLtcLedgerSnapshot = {
        ...utxoAssetHeader(this.asset), schema: 1, namespace: codec.namespace, genesis: marker.genesis, revision: 0, fence: randomID(), operations: []
      };
      const sealed = codec.seal(state);
      await database.write(codec.namespace, null, sealed);
      current();
      const readback = await database.read(codec.namespace);current();
      if (!readback || envelopeDigest(readback) !== envelopeDigest(sealed))
        return fail('exact_readback_required');
      codec.open(readback);
      marker.state = 'Enrolled';
      current();await this.storage.set(key, marker);
      current();
      const done = await presence(this.storage, key);current();
      if (!done.present || !sameNativeBackupStorageRecord(done.value, {...marker}))
        return fail('enrollment_readback');
    } catch(error){caught=true;primary=error;}
    const cleanup:unknown[]=[];
    for(const close of [()=>{if(bookPermit)bookInstallationGrants.delete(bookPermit);},()=>database?.close(),()=>transition.close()])
      try{await close();}catch(error){cleanup.push(error);}
    if(cleanup.length)throw new AggregateError([...(caught?[primary]:[]),...cleanup],'LTC enrollment or retirement refused.');
    if(caught)throw primary;
  }
}

function protocolAuthorityIncludes(operation:{authority:RoutingAuthority;protocol?:StoredProtocolReservation},expected:string):boolean {
  if(!operation.protocol||!HEX32.test(expected))return false;
  const protocol=operation.protocol;
  for(let length=0;length<=protocol.adoptions.length;length++){
    if(digest(encode({authority:operation.authority,protocol:{association:protocol.association,adoptions:protocol.adoptions.slice(0,length)}}))===expected)return true;
  }
  return false;
}

/** Fixed data check only; no hold mutation or permission is returned. */
function authenticateNativeBackupAssociation(state: WalletLtcLedgerSnapshot, descriptor: SettlementDescriptor, pendingHistory = false) {
  const retained = validateRecoveryDescriptor(descriptor.recoveryDescriptorJson);
  if (retained.reservation.operationId !== descriptor.reservationOperation32 || retained.reservation.planDigest !== descriptor.planDigest32
    || retained.reservation.authorityHistory !== descriptor.authorityHistory32) return fail('backup_protocol_reservation');
  const selected = authenticateRecoveryReservation(state, retained, pendingHistory);
  const tx = new Transaction({ version: selected.plan.version, lockTime: selected.plan.lockTime, allowUnknownOutputs: true });
  for (const input of selected.plan.inputs) tx.addInput({ txid: input.txid, index: input.vout, sequence: input.sequence });
  for (const output of selected.plan.outputs) tx.addOutput({ script: hexToBytes(output.script), amount: BigInt(output.valueAtoms) });
  const wireHash = sha256(tx.unsignedTx);
  if (bytesToHex(sha256(wireHash).reverse()) !== descriptor.unsignedLockTxid) return fail('backup_protocol_txid');
  return { wireHash, operation: selected };
}

function authenticateRecoveryReservation(state: WalletLtcLedgerSnapshot, retained: ReturnType<typeof validateRecoveryDescriptor>, pendingHistory: boolean) {
  const original = JSON.parse(retained.ownerDescriptorJson) as { storeNamespace32: string; approvalCommitment32: string;direction:string };
  if(nativePairFromDirection(original.direction).pair.utxoAsset!==utxoRecordAsset(state))return fail('backup_protocol_asset');
  const selected = state.operations.find(operation => operation.id === retained.reservation.operationId);
  if (!selected?.protocol || (!pendingHistory && selected.state === 'ReleasedBeforeIntent') || selected.planDigest !== retained.reservation.planDigest
    || !protocolAuthorityIncludes(selected, retained.reservation.authorityHistory)) return fail('backup_protocol_reservation');
  const association = selected.protocol.association;
  if (association.ownerScope !== original.storeNamespace32 || association.makerApproval !== original.approvalCommitment32
    || association.session !== retained.session32 || association.graph !== retained.graphDigest32
    || association.template !== retained.templateCommitment32 || association.namespace !== retained.protocolNamespace32
    || association.checkpoint !== retained.createdCheckpointDigest32 || association.checkpointRevision !== retained.createdCheckpointRevision)
    return fail('backup_protocol_association');
  return selected;
}
/** Preservation only. Never reactivate a released row or infer settlement. */
export function assertPendingBackupAssociation(state: WalletLtcLedgerSnapshot, descriptor: SettlementDescriptor | NativeRecoveryLocator) {
  const recovery = 'kind' in descriptor ? validateRecoveryDescriptor(descriptor.descriptor) : undefined;
  const operation = 'kind' in descriptor ? authenticateRecoveryReservation(state, recovery!, true)
    : authenticateNativeBackupAssociation(state, descriptor, true).operation;
  const backend = 'kind' in descriptor ? JSON.parse(recovery!.ownerDescriptorJson).backendIdentity32 : descriptor.backendIdentity32;
  if ((operation.state !== 'ReservedUnsigned' && operation.state !== 'ReleasedBeforeIntent')
    || operation.attempted || operation.wire !== null || operation.txid !== null
    || operation.wireDigest !== null || operation.funding !== undefined
    || settlementBackendIdentity(operation.authority.url, operation.authority.dialect) !== backend)
    return fail('backup_funding_already_started');
  return operation.state;
}
function assertOriginalLtcInput(state: WalletLtcLedgerSnapshot, descriptor: SettlementDescriptor,
  operation: StoredOperation, unsignedWireHash: Uint8Array, original: Readonly<OriginalLtcInputIdentity>): void {
  assertNativeBackupUnsignedOperation(operation);
  const input = operation.plan.inputs[0];
  if (utxoRecordAsset(state) !== 'ltc' || !input || descriptor.unsignedLockTxid !== original.unsignedLockTxid
    || bytesToHex(unsignedWireHash) !== original.unsignedLockWireSha256) return fail('historical_unsigned_lock_mismatch');
  const { ownerScript, txid, valueAtoms, vout } = input;
  if (digest(encode({ ownerScript, txid, valueAtoms, vout })) !== original.originalInputSha256)
    return fail('historical_original_input_mismatch');
}
/** Match an encrypted case to its exact held reservation. */
export function assertNativeBackupAssociationForInspection(state: WalletLtcLedgerSnapshot, descriptor: SettlementDescriptor, selected: boolean, retained?: NativeRetainedHistory, requireHistory = false): void {
  const { operation, wireHash } = authenticateNativeBackupAssociation(state, descriptor);
  if (selected) assertNativeBackupUnsignedOperation(operation);
  else if (requireHistory && operation.state === 'ReservedUnsigned' && retained?.disposition !== 'retained-unsigned')
    return fail('historical_unsigned_proof_required');
  if (retained?.disposition === 'retained-unsigned') assertOriginalLtcInput(state, descriptor, operation, wireHash, retained.original);
  if (retained?.disposition === 'confirmed-refund' && (utxoRecordAsset(state) !== 'ltc'
    || (operation.state !== 'Submitted' && operation.state !== 'Unknown')
    || operation.wireDigest !== retained.fundingWireDigest32 || operation.funding?.capsuleDigest32 !== retained.capsuleDigest32
    || operation.funding?.authorityHistory32 !== descriptor.authorityHistory32))
    return fail('historical_refund_funding_mismatch');
}
export function assertNativeBackupReservation(state: WalletLtcLedgerSnapshot, descriptor: SettlementDescriptor): void {
  authenticateNativeBackupAssociation(state, descriptor);
  if (state.operations.some(operation => operation.protocol && operation.id !== descriptor.reservationOperation32 && operation.state !== 'ReleasedBeforeIntent'))
    return fail('backup_additional_protocol_hold');
}
