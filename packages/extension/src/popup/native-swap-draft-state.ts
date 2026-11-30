import { BASICSWAP_MAX_RELAYS } from '@smirk/core';
/** Public preferences and local lifetime comparisons. These records confer no authority. */
import { emptyNativeSwapDraft, nativeDraftPair, type NativeSwapDraft, type NativeSwapIntent } from './native-swap-intent';

export interface NativeSwapDraftScope {
 readonly fingerprint: string;
 readonly backendUrl: string;
 readonly apiStyle: NativeSwapIntent['apiStyle'];
 readonly apiEpoch: number;
}
export interface NativeSwapDraftState {
 readonly scope: NativeSwapDraftScope | null;
 readonly revision: number;
 readonly draft: NativeSwapDraft;
 readonly editedFields: readonly NativeSwapDraftPatch['field'][];
}
export type NativeSwapDraftPatch =
 | { readonly field: 'pair'; readonly value: string; readonly pay?: 'utxo' | 'privacy' }
 | { readonly field: Exclude<keyof NativeSwapDraft, 'relays' | 'lockSeconds' | 'pair'>; readonly value: string }
 | { readonly field: 'relays'; readonly value: readonly string[] };
export interface NativeSwapContextOwner {
 readonly wallet: object | null;
 readonly generation: number;
 readonly fingerprint: string | null;
 readonly backendUrl: string;
 readonly apiStyle: NativeSwapIntent['apiStyle'];
 readonly apiEpoch: number;
 readonly resolved: boolean;
}
export function sameNativeDraftScope(a: NativeSwapDraftScope | null, b: NativeSwapDraftScope | null): boolean {
 return a === b || Boolean(a && b && a.fingerprint === b.fingerprint && a.backendUrl === b.backendUrl && a.apiStyle === b.apiStyle && a.apiEpoch === b.apiEpoch);
}
export function sameNativeContextOwner(a: NativeSwapContextOwner, b: NativeSwapContextOwner): boolean {
 return a.wallet === b.wallet && a.generation === b.generation && a.fingerprint === b.fingerprint && a.backendUrl === b.backendUrl
  && a.apiStyle === b.apiStyle && a.apiEpoch === b.apiEpoch && a.resolved === b.resolved;
}
function copyScope(scope: NativeSwapDraftScope | null): NativeSwapDraftScope | null {
 if (scope === null) return null;
 if (typeof scope.fingerprint !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(scope.fingerprint)
  || typeof scope.backendUrl !== 'string' || scope.backendUrl.length === 0 || scope.backendUrl.length > 2048
  || !['flat', 'namespaced'].includes(scope.apiStyle) || !Number.isSafeInteger(scope.apiEpoch) || scope.apiEpoch < 0) throw Error('Public draft scope is unavailable.');
 return Object.freeze({ fingerprint: scope.fingerprint, backendUrl: scope.backendUrl, apiStyle: scope.apiStyle, apiEpoch: scope.apiEpoch });
}
const textFields = ['sendLtc', 'receiveWow', 'offerSeconds', 'lockSeconds', 'feeLtc', 'feeWow'] as const;
function copyPartialDraft(draft: NativeSwapDraft): NativeSwapDraft {
 const fields = Object.getOwnPropertyDescriptors(draft);
 if (Reflect.ownKeys(draft).length !== textFields.length + 1 + (Object.hasOwn(draft, 'pair') ? 1 : 0) + (Object.hasOwn(draft, 'pay') ? 1 : 0) || !fields.relays || !('value' in fields.relays)) throw Error('Public draft fields are invalid.');
 if (fields.pay && (!('value' in fields.pay) || (fields.pay.value !== 'utxo' && fields.pay.value !== 'privacy'))) throw Error('Public draft direction is invalid.');
 for (const key of textFields) if (!fields[key] || !('value' in fields[key]!) || typeof fields[key]!.value !== 'string' || fields[key]!.value.length > 32) throw Error('Public draft text is too large.');
 const relays = fields.relays.value as unknown;
 if (!Array.isArray(relays) || relays.length > BASICSWAP_MAX_RELAYS) throw Error('Public relay choices are too large.');
 const copied: string[] = [];
 for (let i = 0; i < relays.length; i++) {
  const field = Object.getOwnPropertyDescriptor(relays, String(i));
  if (!field || !('value' in field) || typeof field.value !== 'string' || field.value.length > 2048) throw Error('Public relay text is too large.');
  copied.push(field.value);
 }
 if (fields.pair && (!('value' in fields.pair) || typeof fields.pair.value !== 'string')) throw Error('Public draft pair is invalid.');
 const pair = Object.hasOwn(draft, 'pair') ? nativeDraftPair({pair: fields.pair!.value as NonNullable<NativeSwapDraft['pair']>}) : null;
 return Object.freeze({ ...(pair ? { pair: pair.id } : {}), ...(fields.pay ? { pay: fields.pay.value as 'utxo' | 'privacy' } : {}), sendLtc: fields.sendLtc!.value as string, receiveWow: fields.receiveWow!.value as string, offerSeconds: fields.offerSeconds!.value as string,
  lockSeconds: fields.lockSeconds!.value as string, feeLtc: fields.feeLtc!.value as string, feeWow: fields.feeWow!.value as string, relays: Object.freeze(copied) });
}
function nextRevision(state: NativeSwapDraftState): number {
 if (!Number.isSafeInteger(state.revision) || state.revision < 0 || state.revision >= Number.MAX_SAFE_INTEGER) throw Error('Public draft revision is exhausted.');
 return state.revision + 1;
}
export function initialNativeDraftState(scope: NativeSwapDraftScope | null = null): NativeSwapDraftState {
 return Object.freeze({ scope: copyScope(scope), revision: 0, draft: emptyNativeSwapDraft(), editedFields: Object.freeze([]) });
}
export function reconcileNativeDraftState(state: NativeSwapDraftState, scope: NativeSwapDraftScope | null): NativeSwapDraftState {
 return sameNativeDraftScope(state.scope, scope) ? state : Object.freeze({ scope: copyScope(scope), revision: nextRevision(state), draft: emptyNativeSwapDraft(), editedFields: Object.freeze([]) });
}
export function resetNativeDraftState(state: NativeSwapDraftState, scope: NativeSwapDraftScope): NativeSwapDraftState {
 return Object.freeze({ scope: copyScope(scope), revision: nextRevision(state), draft: emptyNativeSwapDraft(), editedFields: Object.freeze([]) });
}
export function patchNativeDraftState(state: NativeSwapDraftState, scope: NativeSwapDraftScope, patch: NativeSwapDraftPatch): NativeSwapDraftState {
 if (!['pair', 'pay', 'sendLtc', 'receiveWow', 'offerSeconds', 'feeLtc', 'feeWow', 'relays'].includes(patch.field)) throw Error('Public draft field is unavailable.');
 const current = reconcileNativeDraftState(state, scope);
 if (patch.field === 'pair') {
  const pair = nativeDraftPair({ pair: patch.value as NonNullable<NativeSwapDraft['pair']> });
  if (pair.id === nativeDraftPair(current.draft).id) {
   return patch.pay && patch.pay !== current.draft.pay
    ? patchNativeDraftState(current, scope, {field:'pay',value:patch.pay}) : current;
  }
  const pay = patch.pay ?? current.draft.pay;
  // Amounts and privacy fee rates must never inherit another coin's units.
  const draft = copyPartialDraft({ ...emptyNativeSwapDraft(), pair: pair.id, ...(pay ? { pay } : {}), relays: current.draft.relays,
   feeWow: pair.privacy === 'wow' ? emptyNativeSwapDraft().feeWow : '' });
  return Object.freeze({ scope: current.scope, revision: nextRevision(current), draft,
   editedFields: Object.freeze(['pair' as const, ...(current.editedFields.includes('relays') ? ['relays'] as const : []), ...(pay ? ['pay'] as const : [])]) });
 }
 return Object.freeze({ scope: current.scope, revision: nextRevision(current), draft: copyPartialDraft({ ...current.draft, [patch.field]: patch.value }),
  editedFields: Object.freeze([...new Set([...current.editedFields, patch.field])]) });
}
export function replaceNativeDraftState(state: NativeSwapDraftState, scope: NativeSwapDraftScope, draft: NativeSwapDraft): NativeSwapDraftState {
 const current = reconcileNativeDraftState(state, scope);
 return Object.freeze({ scope: current.scope, revision: nextRevision(current), draft: copyPartialDraft(draft),
  editedFields: Object.freeze(['sendLtc', 'receiveWow', 'offerSeconds', 'feeLtc', 'feeWow', 'relays'] as const) });
}
/** Late public suggestions cannot overwrite user edits, handoffs or another backend. */
export function applyNativeDraftSuggestions(state: NativeSwapDraftState, scope: NativeSwapDraftScope,
 suggestions: Readonly<{ feeLtc?: string; relays?: readonly string[] }>): NativeSwapDraftState {
 if (!sameNativeDraftScope(state.scope, scope)) return state;
 let draft = state.draft;
 if (suggestions.feeLtc !== undefined && !state.editedFields.includes('feeLtc') && suggestions.feeLtc !== draft.feeLtc) draft = { ...draft, feeLtc: suggestions.feeLtc };
 if (suggestions.relays !== undefined && !state.editedFields.includes('relays') && JSON.stringify(suggestions.relays) !== JSON.stringify(draft.relays)) draft = { ...draft, relays: suggestions.relays };
 return draft === state.draft ? state : Object.freeze({ scope: state.scope, revision: nextRevision(state), draft: copyPartialDraft(draft), editedFields: state.editedFields });
}
export function nativeDraftSnapshotCurrent(state: NativeSwapDraftState, snapshot: NativeSwapDraftState, scope: NativeSwapDraftScope): boolean {
 return state.revision === snapshot.revision && sameNativeDraftScope(state.scope, snapshot.scope) && sameNativeDraftScope(snapshot.scope, scope);
}
