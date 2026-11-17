/** Bounded public navigation data only. This is never custody or protocol authority. */
import type { PlatformStorage } from '@smirk/core';
import type { OwnedJournalProposal } from './protocol-owner';
import { parseAmount } from './format';
import { nativeMakerRelaySelection } from './native-maker-relay';
import { NATIVE_SWAP_DEFAULTS } from './native-swap-defaults';
export interface NativeSwapDraft {
 readonly sendLtc: string; readonly receiveWow: string; readonly offerSeconds: string;
 readonly lockSeconds: string; readonly feeLtc: string; readonly feeWow: string; readonly relays: readonly string[];
}
export interface NativeSwapIntent {
 readonly schema: 1; readonly fingerprint: string; readonly backendUrl: string; readonly apiStyle: 'flat' | 'namespaced';
 readonly backendChosenAt: number | null; readonly expiresAtMs: number; readonly action: 'draft' | 'saved'; readonly savedId: string | null; readonly draft: NativeSwapDraft;
}
const draftKeys = ['sendLtc', 'receiveWow', 'offerSeconds', 'lockSeconds', 'feeLtc', 'feeWow', 'relays'];
const intentKeys = ['schema', 'fingerprint', 'backendUrl', 'apiStyle', 'backendChosenAt', 'expiresAtMs', 'action', 'savedId', 'draft'];
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
 if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw Error('Invalid public swap intent.');
 const fields = Object.getOwnPropertyDescriptors(value);
 if (Reflect.ownKeys(value).length !== keys.length || keys.some(key => !fields[key] || !('value' in fields[key]!))) throw Error('Unexpected public swap intent fields.');
 return value as Record<string, unknown>;
}
export function nativeSwapDraft(value: unknown): NativeSwapDraft {
 const row = record(value, draftKeys), copy: Record<string, unknown> = {};
 for (const key of draftKeys.filter(key => key !== 'relays')) {
  if (typeof row[key] !== 'string' || row[key].length > 32 || !/^[0-9.]*$/.test(row[key] as string)) throw Error('Invalid public swap draft field.');
  copy[key] = row[key];
 }
 if (!Array.isArray(row.relays) || row.relays.length > 3) throw Error('Invalid public relay selection.');
 copy.relays = row.relays.length ? Object.freeze([...nativeMakerRelaySelection(row.relays)]) : Object.freeze([]);
 return Object.freeze(copy) as unknown as NativeSwapDraft;
}
export function nativeSwapIntent(value: unknown, now: number): NativeSwapIntent {
 const row = record(value, intentKeys);
 if (!Number.isSafeInteger(now) || row.schema !== 1 || typeof row.fingerprint !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(row.fingerprint)
  || typeof row.backendUrl !== 'string' || row.backendUrl.length > 2048 || !['flat', 'namespaced'].includes(row.apiStyle as string)
  || row.backendChosenAt !== null && (!Number.isSafeInteger(row.backendChosenAt) || (row.backendChosenAt as number) < 0)
  || !Number.isSafeInteger(row.expiresAtMs) || (row.expiresAtMs as number) <= now || (row.expiresAtMs as number) > now + 300000
  || !['draft', 'saved'].includes(row.action as string) || (row.action === 'draft' ? row.savedId !== null : row.savedId !== null && (typeof row.savedId !== 'string' || !/^[0-9a-f]{64}$/.test(row.savedId)))) throw Error('Public swap intent expired or malformed.');
 const url = new URL(row.backendUrl); if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.href !== row.backendUrl) throw Error('Public swap backend is invalid.');
 return Object.freeze({ schema: 1, fingerprint: row.fingerprint, backendUrl: row.backendUrl, apiStyle: row.apiStyle,
  backendChosenAt: row.backendChosenAt, expiresAtMs: row.expiresAtMs, action: row.action, savedId: row.savedId, draft: nativeSwapDraft(row.draft) }) as NativeSwapIntent;
}
export function readNativeSwapIntent(text: string, context: { fingerprint: string; backendUrl: string; apiStyle: string; backendChosenAt: number | null }, now: number): NativeSwapIntent {
 if (typeof text !== 'string' || text.length > 8192) throw Error('Public swap intent exceeds its bound.');
 const intent = nativeSwapIntent(JSON.parse(text), now);
 if (intent.fingerprint !== context.fingerprint || intent.backendUrl !== context.backendUrl || intent.apiStyle !== context.apiStyle || intent.backendChosenAt !== context.backendChosenAt) throw Error('Public swap intent belongs to another wallet or backend.');
 return intent;
}

export const emptyNativeSwapDraft = (): NativeSwapDraft => Object.freeze({ sendLtc: '', receiveWow: '', offerSeconds: NATIVE_SWAP_DEFAULTS.offerSeconds,
 lockSeconds: '172800', feeLtc: NATIVE_SWAP_DEFAULTS.feeLtc, feeWow: NATIVE_SWAP_DEFAULTS.feeWow, relays: Object.freeze([]) });
/** Public terms only; native authoring independently validates every field and clock. */
export function nativeSwapProposal(draft: NativeSwapDraft, nowMs: number, walletExpiryMs?: number): OwnedJournalProposal {
 return proposalWithWindow(draft,nowMs,walletExpiryMs,1800,0);
}
/** Explicit recovery-profile terms retain enough time for both original native roles. */
export function nativeSwapRecoveryProposal(draft:NativeSwapDraft,nowMs:number,walletExpiryMs:number|undefined):OwnedJournalProposal {
 if(walletExpiryMs===undefined||!Number.isSafeInteger(walletExpiryMs))throw Error('Choose a finite wallet auto-lock duration of at least four hours, then lock and unlock the wallet again.');
 return proposalWithWindow(draft,nowMs,walletExpiryMs,14400,11400);
}
/** Reverse maker terms are constructed in WOW-first offer order before approval. */
export function nativeReverseMakerProposal(draft:NativeSwapDraft,nowMs:number,walletExpiryMs:number|undefined):OwnedJournalProposal & Readonly<{protocol_version:'8';coin_from:'9';coin_to:'3';lock_type:'2';swap_type:'5';message_nets:'nostr'}> {
 const checked=nativeSwapDraft(draft);
 if(!Number.isSafeInteger(nowMs)||nowMs<0||walletExpiryMs===undefined||!Number.isSafeInteger(walletExpiryMs))throw Error('Choose a finite wallet auto-lock duration of at least four hours, then lock and unlock the wallet again.');
 const wow=parseAmount('wow',checked.receiveWow),ltc=parseAmount('ltc',checked.sendLtc),wowFee=parseAmount('wow',checked.feeWow);
 const fee=/^([0-9]{1,16})(?:\.([0-9]{1,3}))?$/.exec(checked.feeLtc);
 const ltcFee=fee?BigInt(fee[1]!)*1000n+BigInt((fee[2]??'').padEnd(3,'0')||'0'):null;
 if(!/^[1-9][0-9]{0,5}$/.test(checked.offerSeconds))throw Error('Offer lifetime must be a whole number of seconds.');
 const lifetime=BigInt(checked.offerSeconds);
 if(wow===null||wow<=100000000n||wow>=1000000000000000000n||ltc===null||ltc<=100000n||ltc>=1000000000000000n
  ||wowFee===null||wowFee<=0n||wowFee>0xffffffffffffffffn||ltcFee===null||ltcFee<=0n||ltcFee>0xffffffffffffffffn
  ||lifetime<600n||lifetime>172800n||checked.lockSeconds!=='172800'||!checked.relays.length)throw Error('Enter valid amounts, explicit relay choices and positive fees in the shown units.');
 const now=Math.floor(nowMs/1000),deadline=Math.min(now+14400,Math.floor(walletExpiryMs/1000));
 if(deadline-now<=11400)throw Error('This swap requires more than three hours and ten minutes remaining in the captured wallet unlock. Choose at least four hours, then lock and unlock again.');
 if(BigInt(deadline-now)<lifetime+120n)throw Error('The wallet unlock has insufficient time for this offer. Unlock normally or review auto-lock settings before initializing.');
 return Object.freeze({protocol_version:'8',coin_from:'9',coin_to:'3',amount_from:wow.toString(),amount_to:ltc.toString(),min_bid_amount:wow.toString(),
  time_valid:lifetime.toString(),lock_type:'2',lock_value:'172800',swap_type:'5',fee_from:wowFee.toString(),fee_to:ltcFee.toString(),message_nets:'nostr',deadline:String(deadline)});
}
function proposalWithWindow(draft:NativeSwapDraft,nowMs:number,walletExpiryMs:number|undefined,maximumSeconds:number,completionSeconds:number):OwnedJournalProposal {
 const checked = nativeSwapDraft(draft);
 if (!Number.isSafeInteger(nowMs) || nowMs < 0 || (walletExpiryMs !== undefined && !Number.isSafeInteger(walletExpiryMs))) throw Error('Wallet authoring deadline is unavailable.');
 const amountFrom = parseAmount('ltc', checked.sendLtc), amountTo = parseAmount('wow', checked.receiveWow), feeTo = parseAmount('wow', checked.feeWow);
 const fee = /^([0-9]{1,16})(?:\.([0-9]{1,3}))?$/.exec(checked.feeLtc);
 const feeFrom = fee ? BigInt(fee[1]!) * 1000n + BigInt((fee[2] ?? '').padEnd(3, '0') || '0') : null;
 if (!/^[1-9][0-9]{0,5}$/.test(checked.offerSeconds)) throw Error('Offer lifetime must be a whole number of seconds.');
 const lifetime = BigInt(checked.offerSeconds);
 if (amountFrom === null || amountFrom <= 100000n || amountFrom >= 1000000000000000n || amountTo === null || amountTo <= 100000000n || amountTo >= 1000000000000000000n
  || feeFrom === null || feeFrom <= 0n || feeFrom > 0xffffffffffffffffn || feeTo === null || feeTo <= 0n || feeTo > 0xffffffffffffffffn
  || lifetime < 600n || lifetime > 172800n || checked.lockSeconds !== '172800' || checked.relays.length === 0) throw Error('Enter valid amounts, explicit relay choices and positive fees in the shown units.');
 const now = Math.floor(nowMs / 1000), deadline = Math.min(now + maximumSeconds, walletExpiryMs === undefined ? now + maximumSeconds : Math.floor(walletExpiryMs / 1000));
 if(deadline-now<=completionSeconds)throw Error('This swap requires more than three hours and ten minutes remaining in the captured wallet unlock. Choose at least four hours, then lock and unlock again.');
 if (BigInt(deadline - now) < lifetime + 120n) throw Error('The wallet unlock has insufficient time for this offer. Unlock normally or review auto-lock settings before initializing.');
 return Object.freeze({ protocol_version: '8', coin_from: '3', coin_to: '9', amount_from: amountFrom.toString(), amount_to: amountTo.toString(),
  min_bid_amount: amountFrom.toString(), time_valid: lifetime.toString(), lock_type: '2', lock_value: '172800', swap_type: '5',
  fee_from: feeFrom.toString(), fee_to: feeTo.toString(), message_nets: 'nostr', deadline: String(deadline) });
}

const handoffKey = 'smirk:native-public-intent';
const handoffToken = (value: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
/** A single last-writer-wins public preference slot, never an actor handoff. */
export async function writeNativeSwapIntent(storage: PlatformStorage, token: string, intent: NativeSwapIntent, now: number): Promise<void> {
 if (!handoffToken(token)) throw Error('Invalid public draft handoff token.');
 const value = nativeSwapIntent(intent, now); await storage.set(handoffKey, { token, intent: value });
}
/** Read-only preference snapshot. Concurrent readers never remove a newer writer. */
export async function readNativeSwapHandoff(storage: PlatformStorage, token: string): Promise<string | null> {
 if (!handoffToken(token)) throw Error('Invalid public draft handoff token.');
 const value = await storage.get<unknown>(handoffKey); if (value === null) return null;
 const row = record(value, ['token', 'intent']);
 if (row.token !== token) throw Error('A newer public draft replaced this handoff.');
 const encoded = JSON.stringify(nativeSwapIntent(row.intent, Date.now())); if (encoded.length > 8192) throw Error('Public swap intent exceeds its bound.');
 return encoded;
}
