/** Bounded public navigation data only. This is never custody or protocol authority. */
import { BASICSWAP_MAX_RELAYS, swapPeerMinimumHint, nativeOfferAmountIssues, nativePairCompletionBudgetSeconds, nativePairFromAssets, type NativeChainPair, type NativePairId, type PlatformStorage, type SwapAmountIssue } from '@smirk/core';
import type { OwnedJournalProposal } from './protocol-owner';
import { parseAmount } from './format';
import { nativeSwapFees } from './native-swap-fees';
import { nativeMakerRelaySelection } from './native-maker-relay';
import { NATIVE_SWAP_DEFAULTS, NATIVE_DEFAULT_RELAYS } from './native-swap-defaults';
/** Legacy field names remain stable in handoffs; pair supplies their asset units. */
/** Which coin the user means to pay. Persisted so changing views cannot silently reverse the trade. */
export type NativeSwapPay = 'utxo' | 'privacy';
export interface NativeSwapDraft {
 readonly pair?: NativePairId;
 readonly pay?: NativeSwapPay;
 readonly sendLtc: string; readonly receiveWow: string; readonly offerSeconds: string;
 readonly lockSeconds: string; readonly feeLtc: string; readonly feeWow: string; readonly relays: readonly string[];
}
export interface NativeSwapIntent {
 readonly schema: 1; readonly fingerprint: string; readonly backendUrl: string; readonly apiStyle: 'flat' | 'namespaced';
 readonly backendChosenAt: number | null; readonly expiresAtMs: number; readonly action: 'draft' | 'browse' | 'saved'; readonly savedId: string | null; readonly draft: NativeSwapDraft;
}
const draftKeys = ['sendLtc', 'receiveWow', 'offerSeconds', 'lockSeconds', 'feeLtc', 'feeWow', 'relays'];
const intentKeys = ['schema', 'fingerprint', 'backendUrl', 'apiStyle', 'backendChosenAt', 'expiresAtMs', 'action', 'savedId', 'draft'];
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
 if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw Error('Invalid public swap intent.');
 const fields = Object.getOwnPropertyDescriptors(value);
 if (Reflect.ownKeys(value).length !== keys.length || keys.some(key => !fields[key] || !('value' in fields[key]!))) throw Error('Unexpected public swap intent fields.');
 return value as Record<string, unknown>;
}
export function nativeDraftPair(draft: Pick<NativeSwapDraft, 'pair'>): Readonly<NativeChainPair> {
 const value = draft.pair ?? 'ltc-wow';
 if (typeof value !== 'string') throw Error('Invalid public swap pair.');
 const parts = value.split('-');
 const pair = nativePairFromAssets(parts[0], parts[1]);
 if (pair.id !== value) throw Error('Invalid public swap pair.');
 return pair;
}
export function nativeSwapDraft(value: unknown): NativeSwapDraft {
 const hasPair = Boolean(value && typeof value === 'object' && Object.hasOwn(value, 'pair'));
 const hasPay = Boolean(value && typeof value === 'object' && Object.hasOwn(value, 'pay'));
 const row = record(value, [...draftKeys, ...(hasPair ? ['pair'] : []), ...(hasPay ? ['pay'] : [])]), copy: Record<string, unknown> = {};
 if (hasPay) { if (row.pay !== 'utxo' && row.pay !== 'privacy') throw Error('Invalid public swap direction.'); copy.pay = row.pay; }
 if (hasPair) {
  if (typeof row.pair !== 'string') throw Error('Invalid public swap pair.');
  const pair = nativeDraftPair({ pair: row.pair as NativePairId });
  if (pair.id !== row.pair) throw Error('Invalid public swap pair.');
  copy.pair = pair.id;
 }
 for (const key of draftKeys.filter(key => key !== 'relays')) {
  if (typeof row[key] !== 'string' || row[key].length > 32 || !/^[0-9.]*$/.test(row[key] as string)) throw Error('Invalid public swap draft field.');
  copy[key] = row[key];
 }
 if (!Array.isArray(row.relays) || row.relays.length > BASICSWAP_MAX_RELAYS) throw Error('Invalid public relay selection.');
 copy.relays = row.relays.length ? Object.freeze([...nativeMakerRelaySelection(row.relays)]) : Object.freeze([]);
 return Object.freeze(copy) as unknown as NativeSwapDraft;
}
export function nativeSwapIntent(value: unknown, now: number): NativeSwapIntent {
 const row = record(value, intentKeys);
 if (!Number.isSafeInteger(now) || row.schema !== 1 || typeof row.fingerprint !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(row.fingerprint)
  || typeof row.backendUrl !== 'string' || row.backendUrl.length > 2048 || !['flat', 'namespaced'].includes(row.apiStyle as string)
  || row.backendChosenAt !== null && (!Number.isSafeInteger(row.backendChosenAt) || (row.backendChosenAt as number) < 0)
  || !Number.isSafeInteger(row.expiresAtMs) || (row.expiresAtMs as number) <= now || (row.expiresAtMs as number) > now + 300000
  || !['draft', 'browse', 'saved'].includes(row.action as string) || (row.action !== 'saved' ? row.savedId !== null : row.savedId !== null && (typeof row.savedId !== 'string' || !/^[0-9a-f]{64}$/.test(row.savedId)))) throw Error('Public swap intent expired or malformed.');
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

/**
 * Which entered totals a stock BasicSwap peer would refuse, for live form feedback.
 * `complete` is false until both amounts parse; an empty or half-typed field is not an error yet.
 */
export function nativeDraftAmountCheck(draft: Pick<NativeSwapDraft, 'pair' | 'sendLtc' | 'receiveWow'>): Readonly<{ complete: boolean; issues: readonly SwapAmountIssue[]; peerMinimumHint?: string }> {
 const pair = nativeDraftPair(draft);
 let utxo: bigint | null = null, privacy: bigint | null = null;
 try { utxo = parseAmount(pair.utxo, draft.sendLtc); privacy = parseAmount(pair.privacy, draft.receiveWow); } catch { /* unparseable text is incomplete, not too small */ }
 // Each side is judged as soon as it parses, so the message appears under the field being typed.
 const issues = nativeOfferAmountIssues(pair, utxo ?? 1n << 40n, privacy ?? 1n << 40n).filter(issue => issue.side === 'utxo' ? utxo !== null : privacy !== null);
 const hint = utxo !== null && privacy !== null && issues.length === 0 ? swapPeerMinimumHint(pair, utxo, privacy) : null;
 return Object.freeze({ complete: utxo !== null && privacy !== null, issues: Object.freeze(issues), ...(hint ? { peerMinimumHint: hint } : {}) });
}
export const emptyNativeSwapDraft = (): NativeSwapDraft => Object.freeze({ sendLtc: '', receiveWow: '', offerSeconds: NATIVE_SWAP_DEFAULTS.offerSeconds,
 lockSeconds: '172800', feeLtc: NATIVE_SWAP_DEFAULTS.feeLtc, feeWow: NATIVE_SWAP_DEFAULTS.feeWow, relays: NATIVE_DEFAULT_RELAYS });
/** Public terms only; native authoring independently validates every field and clock. */
export function nativeSwapProposal(draft: NativeSwapDraft, nowMs: number, walletExpiryMs?: number): OwnedJournalProposal {
 return proposalWithWindow(draft,nowMs,walletExpiryMs,1800,0);
}
/** Explicit recovery-profile terms retain enough time for both original native roles. */
export function nativeSwapRecoveryProposal(draft:NativeSwapDraft,nowMs:number,walletExpiryMs:number|undefined):OwnedJournalProposal {
 if(walletExpiryMs===undefined||!Number.isSafeInteger(walletExpiryMs))throw Error('Choose a finite wallet auto-lock duration of at least four hours, then lock and unlock the wallet again.');
 const budget=nativePairCompletionBudgetSeconds(nativeDraftPair(draft));
 return proposalWithWindow(draft,nowMs,walletExpiryMs,budget+3000,budget);
}
/** Reverse maker terms are constructed in WOW-first offer order before approval. */
export function nativeReverseMakerProposal(draft:NativeSwapDraft,nowMs:number,walletExpiryMs:number|undefined):OwnedJournalProposal & Readonly<{protocol_version:'8';coin_from:'6'|'9';coin_to:'2'|'3';lock_type:'2';swap_type:'5';message_nets:'nostr'}> {
 const checked=nativeSwapDraft(draft);
 if(!Number.isSafeInteger(nowMs)||nowMs<0||walletExpiryMs===undefined||!Number.isSafeInteger(walletExpiryMs))throw Error('Choose a finite wallet auto-lock duration of at least four hours, then lock and unlock the wallet again.');
 const pair=nativeDraftPair(checked);
 const wow=parseAmount(pair.privacy,checked.receiveWow),ltc=parseAmount(pair.utxo,checked.sendLtc),wowFee=parseAmount(pair.privacy,checked.feeWow);
 const fee=/^([0-9]{1,16})(?:\.([0-9]{1,3}))?$/.exec(checked.feeLtc);
 const ltcFee=fee?BigInt(fee[1]!)*1000n+BigInt((fee[2]??'').padEnd(3,'0')||'0'):null;
 if(!/^[1-9][0-9]{0,5}$/.test(checked.offerSeconds))throw Error('Offer lifetime must be a whole number of seconds.');
 const lifetime=BigInt(checked.offerSeconds);
 const reverseAmounts=wow===null||ltc===null?[]:nativeOfferAmountIssues(pair,ltc,wow);
 if(reverseAmounts.length)throw Error(reverseAmounts.map(issue=>issue.message).join(' '));
 if(wow===null||ltc===null
  ||wowFee===null||wowFee<=0n||wowFee>0xffffffffffffffffn||ltcFee===null||ltcFee<=0n||ltcFee>0xffffffffffffffffn
  ||lifetime<600n||lifetime>172800n||checked.lockSeconds!=='172800'||!checked.relays.length)throw Error('Enter valid amounts, explicit relay choices and positive fees in the shown units.');
 checkOfferFees(ltc, ltcFee);
 const budget=nativePairCompletionBudgetSeconds(pair),now=Math.floor(nowMs/1000),deadline=Math.min(now+budget+3000,Math.floor(walletExpiryMs/1000));
 if(deadline-now<=budget)throw Error(`This pair requires more than ${Math.ceil(nativePairCompletionBudgetSeconds(nativeDraftPair(draft))/60)} minutes remaining in the wallet unlock. Choose a longer auto-lock duration, then lock and unlock again.`);
 if(BigInt(deadline-now)<lifetime+120n)throw Error('The wallet unlock has insufficient time for this offer. Unlock normally or review auto-lock settings before initializing.');
 return Object.freeze({protocol_version:'8',coin_from:pair.privacyCoinId,coin_to:pair.utxoCoinId,amount_from:wow.toString(),amount_to:ltc.toString(),min_bid_amount:wow.toString(),
  time_valid:lifetime.toString(),lock_type:'2',lock_value:'172800',swap_type:'5',fee_from:wowFee.toString(),fee_to:ltcFee.toString(),message_nets:'nostr',deadline:String(deadline)});
}
function checkOfferFees(amount: bigint, rate: bigint) {
 if (rate < 1_000n) throw Error('Choose at least 1 sat/vB for the swap.');
 if (!nativeSwapFees(amount.toString(), rate.toString())) throw Error('Lower the swap fee to leave enough for a refund.');
}
function proposalWithWindow(draft:NativeSwapDraft,nowMs:number,walletExpiryMs:number|undefined,maximumSeconds:number,completionSeconds:number):OwnedJournalProposal {
 const checked = nativeSwapDraft(draft);
 if (!Number.isSafeInteger(nowMs) || nowMs < 0 || (walletExpiryMs !== undefined && !Number.isSafeInteger(walletExpiryMs))) throw Error('Wallet authoring deadline is unavailable.');
 const pair = nativeDraftPair(checked);
 const amountFrom = parseAmount(pair.utxo, checked.sendLtc), amountTo = parseAmount(pair.privacy, checked.receiveWow), feeTo = parseAmount(pair.privacy, checked.feeWow);
 const fee = /^([0-9]{1,16})(?:\.([0-9]{1,3}))?$/.exec(checked.feeLtc);
 const feeFrom = fee ? BigInt(fee[1]!) * 1000n + BigInt((fee[2] ?? '').padEnd(3, '0') || '0') : null;
 if (!/^[1-9][0-9]{0,5}$/.test(checked.offerSeconds)) throw Error('Offer lifetime must be a whole number of seconds.');
 const lifetime = BigInt(checked.offerSeconds);
 const amountIssues = amountFrom === null || amountTo === null ? [] : nativeOfferAmountIssues(pair, amountFrom, amountTo);
 if (amountIssues.length) throw Error(amountIssues.map(issue => issue.message).join(' '));
 if (amountFrom === null || amountTo === null
  || feeFrom === null || feeFrom <= 0n || feeFrom > 0xffffffffffffffffn || feeTo === null || feeTo <= 0n || feeTo > 0xffffffffffffffffn
  || lifetime < 600n || lifetime > 172800n || checked.lockSeconds !== '172800' || checked.relays.length === 0) throw Error('Enter valid amounts, explicit relay choices and positive fees in the shown units.');
 checkOfferFees(amountFrom, feeFrom);
 const now = Math.floor(nowMs / 1000), deadline = Math.min(now + maximumSeconds, walletExpiryMs === undefined ? now + maximumSeconds : Math.floor(walletExpiryMs / 1000));
 if(deadline-now<=completionSeconds)throw Error(`This pair requires more than ${Math.ceil(nativePairCompletionBudgetSeconds(nativeDraftPair(draft))/60)} minutes remaining in the wallet unlock. Choose a longer auto-lock duration, then lock and unlock again.`);
 if (BigInt(deadline - now) < lifetime + 120n) throw Error('The wallet unlock has insufficient time for this offer. Unlock normally or review auto-lock settings before initializing.');
 return Object.freeze({ protocol_version: '8', coin_from: pair.utxoCoinId, coin_to: pair.privacyCoinId, amount_from: amountFrom.toString(), amount_to: amountTo.toString(),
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
