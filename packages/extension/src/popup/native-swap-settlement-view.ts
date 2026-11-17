import {nativeSwapDeadlineObservation} from '@smirk/core';
import type { NativeSwapSettlementMetadata, NativeSwapEffectKind, NativeSwapEffectState } from '@smirk/ui';

export class NativeSwapMetadataRefusal extends Error {
  constructor() { super('Native settlement metadata is invalid.'); }
}
const refuse = (): never => { throw new NativeSwapMetadataRefusal(); };
const fields = ['schema', 'tag', 'session32', 'graphDigest32', 'preparationDigest32', 'capsuleDigest32',
  'checkpointDigest32', 'unsignedLockTxid', 'checkpointRevision', 'fundingReady', 'fundingObserved',
  'watchAcknowledged', 'messageExpiresAt', 'fundingValidUntil', 'wowWatchAddress', 'wowRestoreOrigin', 'effects'];
const kinds = new Set(['msg4', 'msg5', 'refund', 'refund-spend', 'wow-sweep']);
const states = new Set(['prepared', 'intent', 'submitted', 'unknown', 'confirmed']);
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return refuse();
  const own = Object.keys(value);
  if (own.length !== keys.length || own.some(key => !keys.includes(key))) return refuse();
  return value as Record<string, unknown>;
}
function hash(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) return refuse(); return value;
}
function integer(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value) || BigInt(value) > 0xffff_ffff_ffff_ffffn) return refuse();
  return value;
}
/** Copies a closed public snapshot. This parser grants no action or spending authority. */
export function nativeSwapSettlementView(text: string): NativeSwapSettlementMetadata {
  if (typeof text !== 'string' || text.length === 0 || text.length > 64 * 1024) return refuse();
  let input: unknown; try { input = JSON.parse(text); } catch { return refuse(); }
  const hasDeadlines=Boolean(input&&typeof input==='object'&&Object.hasOwn(input,'deadlines'));
  const value = record(input, hasDeadlines?[...fields,'deadlines']:fields), expiry = record(value.messageExpiresAt, ['msg4', 'msg5']);
  if (value.schema !== 1 || value.tag !== 'leader-settlement' || value.fundingReady !== false
    || typeof value.fundingObserved !== 'boolean' || typeof value.watchAcknowledged !== 'boolean'
    || typeof value.wowWatchAddress !== 'string' || !/^[A-Za-z0-9]{1,256}$/.test(value.wowWatchAddress)
    || !Array.isArray(value.effects) || value.effects.length > 5) return refuse();
  const effects = value.effects.map(raw => {
    const effect = record(raw, ['kind', 'digest32', 'attempts', 'state']);
    if (typeof effect.kind !== 'string' || !kinds.has(effect.kind) || typeof effect.state !== 'string' || !states.has(effect.state)
      || typeof effect.attempts !== 'number' || !Number.isSafeInteger(effect.attempts) || effect.attempts < 0 || effect.attempts > 0xffff_ffff) return refuse();
    return Object.freeze({ kind: effect.kind as NativeSwapEffectKind, digest32: hash(effect.digest32), attempts: effect.attempts,
      state: effect.state as NativeSwapEffectState });
  });
  if (new Set(effects.map(effect => effect.kind)).size !== effects.length) return refuse();
  let deadlines;try{if(hasDeadlines&&value.deadlines===undefined)return refuse();deadlines=nativeSwapDeadlineObservation(value.deadlines);}catch{return refuse();}
  return Object.freeze({ schema: 1, tag: 'leader-settlement', session32: hash(value.session32), graphDigest32: hash(value.graphDigest32),
    preparationDigest32: hash(value.preparationDigest32), capsuleDigest32: hash(value.capsuleDigest32), checkpointDigest32: hash(value.checkpointDigest32),
    unsignedLockTxid: hash(value.unsignedLockTxid), checkpointRevision: integer(value.checkpointRevision), fundingReady: false,
    fundingObserved: value.fundingObserved, watchAcknowledged: value.watchAcknowledged,
    messageExpiresAt: Object.freeze({ msg4: integer(expiry.msg4), msg5: integer(expiry.msg5) }),
    fundingValidUntil: integer(value.fundingValidUntil), wowWatchAddress: value.wowWatchAddress,
    wowRestoreOrigin: integer(value.wowRestoreOrigin), effects: Object.freeze(effects),
    ...(hasDeadlines?{deadlines}:{} ) });
}
