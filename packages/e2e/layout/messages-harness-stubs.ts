/** Fundless UI seam. No custody, signing, relay sockets, or real API is available. */
import { encodeNpub, type NostrIdentity } from '../../core/src/nostr/identity';
import { setMessagingProvider } from '../../core/src/messaging/registry';
import type { DirectMessage } from '../../core/src/messaging/types';

import { InMemoryStorage } from '../../core/src/state/platform';
import { UiDraftStore } from '../../extension/src/popup/ui-drafts';

export const uiDrafts = new UiDraftStore(new InMemoryStorage());

const identity = (digit: string): NostrIdentity => ({ account: -1, pubkeyHex: digit.repeat(64),
  npub: encodeNpub(Uint8Array.from({ length: 32 }, () => parseInt(digit + digit, 16))),
  // Intentionally invalid: any accidental signing must fail, not produce a real event.
  privateKey: new Uint8Array(32) });
const primary = identity('1'), alternate = identity('2'), alice = identity('3'), bob = identity('4'), spoof = identity('5');
const actors = { primary, alternate, alice, bob, spoof };
type Actor = keyof typeof actors;
let subscription: { key: string; onMessage: (dm: DirectMessage) => void } | undefined;
let nextId = 1;
const names = new Map<string, string>([['alice@home.example', alice.pubkeyHex], ['bob@foreign.example', bob.pubkeyHex], ['self@home.example', primary.pubkeyHex]]);
const paused = new Set<string>();
const pending = new Map<string, (() => void)[]>();
export const harness = {
  actors: Object.fromEntries(Object.entries(actors).map(([name, { npub, pubkeyHex }]) => [name, { npub, pubkeyHex }])) as Record<Actor, { npub: string; pubkeyHex: string }>,
  fetches: [] as { url: string; credentials?: RequestCredentials | undefined; redirect?: RequestRedirect | undefined; referrerPolicy?: ReferrerPolicy | undefined }[],
  unexpected: [] as string[],
  sends: [] as { from: string; to: string; text: string; replyToId?: string | undefined; senderNip05?: string | undefined; rumorId: string }[],
  queries: [] as { pubkeyHex: string; relays: string[] }[],
  clipboard: '',
  active: () => subscription?.key,
  rename(name: string, actor: Actor) { names.set(name, actors[actor].pubkeyHex); },
  pause(name: string) { paused.add(name); },
  release(name: string) { paused.delete(name); for (const finish of pending.get(name) ?? []) finish(); pending.delete(name); },
  emit(actor: Actor, text: string, options: { senderNip05?: string; replyToId?: string; recipient?: Actor; rumorId?: string } = {}) {
    if (!subscription) throw new Error('No active synthetic subscription');
    const sender = actors[actor];
    const rumorId = options.rumorId ?? (nextId++).toString(16).padStart(64, '0');
    subscription.onMessage({ id: 'wrap-' + rumorId, rumorId, fromPubkeyHex: sender.pubkeyHex,
      fromNpub: sender.npub, text, createdAt: nextId++,
      ...(options.senderNip05 ? { senderNip05: options.senderNip05 } : {}),
      ...(options.replyToId ? { replyToId: options.replyToId } : {}),
      ...(options.recipient ? { recipientPubkeyHex: actors[options.recipient].pubkeyHex } : {}),
    });
    return rumorId;
  },
};
export type MessagesHarness = typeof harness;
declare global { interface Window { __messagesHarness: MessagesHarness } }

export const api = {
  getBaseUrl: () => 'https://api.home.example/api/v1',
  getCapabilities: async () => ({ data: { features: { nostr_relay: true }, nip05_domain: 'home.example', messaging: { relay_url: 'wss://relay.home.example', inbound_pow_bits: 0 } } }),
  getMe: async () => ({ data: { username: 'self', nostrPubkey: primary.pubkeyHex } }),
};
export const settingsInputStyle = { color: 'inherit', background: 'transparent', border: '1px solid grey', padding: 8 };
export const nip05HomeDomain = () => 'home.example';
export const authorizeOperation = async () => {};
export const assertOperationSession = () => {};
export const getActiveNostrIdentityFromWallet = async () => ({ identity: primary });
export const resolveNostrIdentityForOrigin = async (_wallet: unknown, _origin: string, pubkey: string) =>
  [primary, alternate].find(i => i.pubkeyHex === pubkey);
export const listNostrIdentitiesForPicker = async () => [
  { pubkeyHex: primary.pubkeyHex, npub: primary.npub, label: 'Primary', source: 'derived' },
  { pubkeyHex: alternate.pubkeyHex, npub: alternate.npub, label: 'Alternate', source: 'burner' },
];

export function installHarness() {
  window.__messagesHarness = harness;
  Object.defineProperty(globalThis, 'chrome', { value: { runtime: { sendMessage: async () => ({ wraps: [] }) } } });
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { harness.clipboard = value; } } });
  globalThis.WebSocket = class { constructor() { harness.unexpected.push('WebSocket'); throw new Error('Network sockets forbidden in fundless harness'); } } as unknown as typeof WebSocket;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    harness.fetches.push({ url, credentials: init?.credentials, redirect: init?.redirect, referrerPolicy: init?.referrerPolicy });
    const parsed = new URL(url);
    if (['home.example', 'foreign.example'].includes(parsed.hostname) && parsed.pathname === '/.well-known/nostr.json') {
      const local = parsed.searchParams.get('name') ?? '';
      const name = `${local}@${parsed.hostname}`;
      // Capture response at request time, so a late response can test cancellation.
      const key = names.get(name);
      if (paused.has(name)) await new Promise<void>(resolve => pending.set(name, [...(pending.get(name) ?? []), resolve]));
      return Response.json({ names: key ? { [local]: key } : {}, relays: key ? { [key]: [`wss://relay.${parsed.hostname}`] } : {} });
    }
    if (['https://relay.home.example/', 'https://relay.foreign.example/'].includes(url)) return Response.json({ limitation: { min_pow_difficulty: 0 } });
    harness.unexpected.push(url);
    throw new Error('Unexpected request in fundless harness');
  };
  setMessagingProvider({
    kind: 'fundless-ui-test',
    subscribeDms({ identity: selected, onMessage }) {
      const current = { key: selected.pubkeyHex, onMessage }; subscription = current;
      return { close() { if (subscription === current) subscription = undefined; } };
    },
    queryDmRelayList: async () => [],
    querySenderNip05: async params => { harness.queries.push(params); return undefined; },
    async sendDm(params) {
      params.assertSession?.();
      const rumorId = (nextId++).toString(16).padStart(64, '0');
      harness.sends.push({ from: params.identity.pubkeyHex, to: params.recipientPubkeyHex,
        text: params.text, replyToId: params.replyToId, senderNip05: params.senderNip05, rumorId });
      params.onAccepted?.();
      if (paused.has('history-copy')) await new Promise<void>(resolve => pending.set('history-copy', [resolve]));
      subscription?.onMessage({ id: 'sent-' + rumorId, rumorId, fromPubkeyHex: params.identity.pubkeyHex,
        fromNpub: params.identity.npub, recipientPubkeyHex: params.recipientPubkeyHex,
        text: params.text, createdAt: nextId++,
        ...(params.replyToId ? { replyToId: params.replyToId } : {}),
        ...(params.senderNip05 ? { senderNip05: params.senderNip05 } : {}) });
      return { senderCopyStored: true };
    },
    queryDmWraps: async () => [],
    publishWrap: async () => { throw new Error('Signing/publishing forbidden in UI harness'); },
    publishDmRelayList: async () => { throw new Error('Signing/publishing forbidden in UI harness'); },
    close() { subscription = undefined; },
  });
}
