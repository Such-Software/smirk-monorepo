import type { NativePrivacyAsset } from '../swaps/basicswap/chain-pair';
/** Fixed follower payment data only. A plan never confers operation authority. */
import { ed25519 } from '@noble/curves/ed25519';
import { bytesToHex } from '@noble/hashes/utils';
import { buildDecoyRings } from '../decoy-ring';
import type { LwsUnspent, LwsRandomOuts, LwsUnspentOutput } from '../chain/types';
import { canonicalJson } from '../state/session-state';
import { privacySpendAlgorithm, privacyLedgerAsset, WOW_LEDGER_MAX_INPUTS, wowLedgerDigest, wowLedgerFail as fail,
  validateWowSpendPlan, type WowSpendPlan, type WowPlanInput } from './wow-spend-ledger-record';

export interface FollowerWowPayment {
  readonly address: string; readonly amount: string; readonly negotiatedRatePer1000: string; readonly maxFee: string;
}
export interface FollowerWowPlanIdentity {
  readonly walletPublicSpend32: string; readonly walletPublicView32: string; readonly changeAddress: string;
}
type SelectedInput = Omit<WowPlanInput, 'ring'>;
export interface FollowerWowSelection {
  readonly inputs: readonly SelectedInput[]; readonly feeRate: string; readonly feeMask: string; readonly sourceDigest32: string;
}
const U64 = 0xffff_ffff_ffff_ffffn, MAX_OUTPUTS = 4096;
function data(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return fail('follower_source_schema');
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || !Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value'))) return fail('follower_source_schema');
}
function integer(value: unknown, positive = false, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (positive ? 1 : 0) || value > maximum) return fail('follower_source_integer'); return value;
}
function atoms(value: unknown, positive = true): string {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > U64 || positive && value === '0') return fail('follower_source_atoms'); return value;
}
function point(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) return fail('follower_source_point');
  try {
    const p = ed25519.ExtendedPoint.fromHex(value);
    if (p.equals(ed25519.ExtendedPoint.ZERO) || !p.isTorsionFree() || bytesToHex(p.toRawBytes()) !== value) return fail('follower_source_point');
  } catch { return fail('follower_source_point'); }
  return value;
}
function commitment(value: unknown): string {
  if (typeof value !== 'string' || value.length < 64 || value.length > 1024 || value.length % 2 || !/^[0-9a-f]+$/.test(value)) return fail('follower_source_commitment');
  // The existing native LWS adapter uses the first32 bytes as the commitment.
  return point(value.slice(0, 64));
}
function list(value: unknown, maximum: number): readonly unknown[] {
  if (!Array.isArray(value) || value.length > maximum || Reflect.ownKeys(value).length !== value.length + 1) return fail('follower_source_bounds');
  for (let i = 0; i < value.length; i++) if (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, String(i)) ?? {}, 'value')) return fail('follower_source_schema');
  return value;
}
function paymentScope(payment: FollowerWowPayment): void {
  data(payment); const amount = BigInt(atoms(payment.amount)), fee = BigInt(atoms(payment.maxFee)); atoms(payment.negotiatedRatePer1000);
  if (amount + fee > U64 || typeof payment.address !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{1,256}$/.test(payment.address)) return fail('follower_payment_scope');
}
/** Safe copied source fields before any real wallet ownership derivation. */
export function followerWowSourceOutputs(source: LwsUnspent): readonly LwsUnspentOutput[] {
  data(source); integer(source.per_byte_fee, true); integer(source.fee_mask, true);
  return Object.freeze(list(source.outputs, MAX_OUTPUTS).map(raw => {
    data(raw); const sub = raw.subaddr_index ?? { major: 0, minor: 0 }; data(sub);
    return Object.freeze({ amount: atoms(raw.amount), public_key: point(raw.public_key), tx_pub_key: point(raw.tx_pub_key),
      index: integer(raw.index, false, 0xffff_ffff), global_index: integer(raw.global_index), height: integer(raw.height),
      rct: commitment(raw.rct), spend_key_images: list(raw.spend_key_images, MAX_OUTPUTS).map(point),
      subaddr_index: Object.freeze({ major: integer(sub.major, false, 0xffff_ffff), minor: integer(sub.minor, false, 0xffff_ffff) }) });
  }));
}
export function selectFollowerWowInputs(source: LwsUnspent, keyImages: ReadonlyMap<string, string>, excluded: ReadonlySet<string>, payment: FollowerWowPayment): FollowerWowSelection {
  data(source); paymentScope(payment);
  const feeRate = BigInt(integer(source.per_byte_fee, true)), feeMask = BigInt(integer(source.fee_mask, true));
  if (feeRate * 1000n > U64 || feeRate * 1000n > BigInt(payment.negotiatedRatePer1000)) return fail('follower_fee_rate');
  const seen = new Set<string>(), eligible: SelectedInput[] = [], normalized: unknown[] = [];
  for (const raw of list(source.outputs, MAX_OUTPUTS)) {
    data(raw);
    const publicKey32 = point(raw.public_key), transactionPublicKey32 = point(raw.tx_pub_key), globalIndex = String(integer(raw.global_index));
    const outputIndex = integer(raw.index, false, 0xffff_ffff), amount = atoms(raw.amount), height = integer(raw.height);
    const commitment32 = commitment(raw.rct), keyImage32 = point(keyImages.get(publicKey32));
    const sub = raw.subaddr_index ?? { major: 0, minor: 0 }; data(sub);
    const subaddress = Object.freeze({ major: integer(sub.major, false, 0xffff_ffff), minor: integer(sub.minor, false, 0xffff_ffff) });
    const spent = list(raw.spend_key_images, MAX_OUTPUTS).map(point);
    for (const id of ['key:' + publicKey32, 'index:' + globalIndex, 'image:' + keyImage32, 'output:' + transactionPublicKey32 + ':' + outputIndex]) {
      if (seen.has(id)) return fail('duplicate_input'); seen.add(id);
    }
    const input = Object.freeze({ publicKey32, transactionPublicKey32, outputIndex, globalIndex, amount, commitment32, subaddress, keyImage32, source: null });
    normalized.push({ input, height, spent });
    if (!spent.includes(keyImage32) && !excluded.has(keyImage32)) eligible.push(input);
  }
  eligible.sort((a, b) => BigInt(a.amount) === BigInt(b.amount) ? a.publicKey32.localeCompare(b.publicKey32) : BigInt(a.amount) > BigInt(b.amount) ? -1 : 1);
  const selected: SelectedInput[] = []; let total = 0n; const required = BigInt(payment.amount) + BigInt(payment.maxFee);
  for (const input of eligible) {
    if (selected.length >= WOW_LEDGER_MAX_INPUTS) break;
    selected.push(input); total += BigInt(input.amount); if (total > U64) return fail('plan_balance'); if (total >= required) break;
  }
  if (!selected.length || total < required) return fail('follower_insufficient_inputs');
  return Object.freeze({ inputs: Object.freeze(selected), feeRate: feeRate.toString(), feeMask: feeMask.toString(),
    sourceDigest32: wowLedgerDigest(new TextEncoder().encode(canonicalJson({ outputs: normalized, feeRate: feeRate.toString(), feeMask: feeMask.toString() }))) });
}
/** Validate every sampled decoy before it can enter a bounded shared pool. */
export function normalizeFollowerWowDecoys(random: LwsRandomOuts): LwsRandomOuts['outputs'] {
  data(random);
  return list(random.outputs, 21 * (WOW_LEDGER_MAX_INPUTS + 1)).map(raw => {
    data(raw); return { global_index: integer(raw.global_index), public_key: point(raw.public_key), rct: commitment(raw.rct) };
  });
}
export function buildFollowerWowPlan(selection: FollowerWowSelection, random: LwsRandomOuts, identity: FollowerWowPlanIdentity, payment: FollowerWowPayment, asset:NativePrivacyAsset='wow'): Readonly<{ plan: WowSpendPlan; queryDigest32: string }> {
  privacyLedgerAsset(asset); paymentScope(payment); data(identity);
  const real = selection.inputs.map(row => integer(Number(row.globalIndex))), realSet = new Set(real);
  const pool = normalizeFollowerWowDecoys(random).map(row => ({ global_index: row.global_index, key32: row.public_key, commitment32: row.rct }));
  const unique = new Map<number, (typeof pool)[number]>();
  for (const member of pool) {
    const prior = unique.get(member.global_index);
    if (prior && canonicalJson(prior) !== canonicalJson(member)) return fail('follower_decoy_conflict');
    unique.set(member.global_index, member);
  }
  const result = buildDecoyRings([...unique.values()].filter(row => !realSet.has(row.global_index)), real, asset==='wow'?21:15);
  if (!result.ok) return fail('follower_decoy_capacity');
  const inputs = selection.inputs.map((row, i) => ({ ...row, ring: [...result.rings[i]!.map(member => ({ globalIndex: String(member.global_index), key32: member.key32, commitment32: member.commitment32 })),
    { globalIndex: row.globalIndex, key32: row.publicKey32, commitment32: row.commitment32 }].sort((a, b) => BigInt(a.globalIndex) < BigInt(b.globalIndex) ? -1 : 1) }));
  const plan = validateWowSpendPlan({ schema: 1, asset, network: 'mainnet', algorithm32: privacySpendAlgorithm(asset),
    walletPublicSpend32: point(identity.walletPublicSpend32), walletPublicView32: point(identity.walletPublicView32), inputs,
    recipient: { address: payment.address, amount: payment.amount }, change: { address: identity.changeAddress, subaddress: { major: 0, minor: 0 } },
    feeRate: selection.feeRate, feeMask: selection.feeMask, maxFee: payment.maxFee, unlockTime: '0', memo: null });
  if (BigInt(plan.feeRate) * 1000n > BigInt(payment.negotiatedRatePer1000)) return fail('follower_fee_rate');
  return Object.freeze({ plan, queryDigest32: wowLedgerDigest(new TextEncoder().encode(canonicalJson({ sourceDigest32: selection.sourceDigest32, random: pool, plan }))) });
}
