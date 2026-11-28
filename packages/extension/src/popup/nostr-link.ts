/**
 * Nostr account linking + NIP-05 profile publishing.
 *
 * Linking binds the wallet's PRIMARY (account-0) identity to the backend account via
 * the authenticated `POST /auth/nostr/link`: the backend sets `nostr_pubkey` ONLY
 * from a NIP-98 signature, so this is the single path that makes
 * `<username>@<domain>` resolve. After a successful link we publish an account-0
 * kind-0 profile so external Nostr clients render the handle as verified.
 *
 * Shared by the explicit Settings "Link" action and by onboarding's name claim, so
 * claiming a handle makes it usable on Nostr immediately.
 */
import {
  api,
  deriveNostrIdentity,
  buildProfileEvent,
  loadCapabilities,
  NostrClient,
  PROFILE_KIND,
  type NostrProfile,
  type NostrIdentity,
  type UnlockedWallet,
  requireNostrKeySource,
} from '@smirk/core';

import { readRelaySnapshot } from './feed-sources';
import { verifyEvent } from 'nostr-tools/pure';
import { backendScope } from './backend-generation';
import { nip05HomeDomain } from './nip05';
import { authorizeOperation, assertOperationSession } from './operation-auth';

/**
 * Reports an outcome rather than succeeding quietly: the common failure is not an
 * exception, it is `username == null` (this account never claimed a handle), which
 * is otherwise indistinguishable from success. With nothing to report, the Settings
 * button spins and stops with no output, reading as a dead control. Callers that
 * genuinely do not care (the onboarding path) ignore the value.
 */
export type PublishNip05Result =
  | { ok: true; nip05: string }
  | { ok: false; reason: 'no-handle' | 'no-relays' | 'failed'; detail?: string };

export async function profileTarget(assertSession: () => void) {
  const scope = backendScope(api),
    style = api.getWalletApiStyle();
  const current = () => {
    assertSession();
    if (!scope.current() || api.getWalletApiStyle() !== style)
      throw Error('The profile publishing backend changed.');
  };
  current();
  const caps = await loadCapabilities(api);
  current();
  const relay = caps?.messaging?.relay_url || null;
  return {
    relay,
    current,
    description: relay ? ' and publish your primary profile to ' + relay : '',
  };
}

/**
 * Publish an account-0 kind-0 profile advertising `nip05 = <username>@<homeDomain>`.
 * Fetches any existing kind-0 on our relays and MERGES (never clobbers a user's
 * about/picture set elsewhere). Only the PRIMARY identity carries the handle, never
 * a burner/imported. Never throws: the outcome comes back as a value.
 */
export async function publishNip05Profile(
  identity: NostrIdentity,
  target: Awaited<ReturnType<typeof profileTarget>>,
): Promise<PublishNip05Result> {
  try {
    target.current();
    if (!target.relay) return { ok: false, reason: 'no-relays' };
    const relays = [target.relay];
    const response = await api.getMySmirkUsername();
    target.current();
    if (response.error) throw Error('Could not read the handle from this backend.');
    const username = response.data;
    if (!username) return { ok: false, reason: 'no-handle' };
    const nip05 = `${username}@${nip05HomeDomain()}`;
    const client = new NostrClient();
    try {
      let base: NostrProfile = {};
      const existing: { id: string; created_at: number; content: string }[] = [];
      await readRelaySnapshot(
        target.relay,
        { kinds: [PROFILE_KIND], authors: [identity.pubkeyHex], limit: 1 },
        new AbortController().signal,
        (event) => {
          if (
            event.kind === PROFILE_KIND &&
            event.pubkey === identity.pubkeyHex &&
            verifyEvent(event)
          )
            existing.push(event);
        },
      );
      target.current();
      const prev = existing.sort(
        (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
      )[0];
      if (prev) {
        if (prev.created_at >= Math.floor(Date.now() / 1000))
          throw Error('The current profile is newer. Check your clock and try again.');
        const parsed: unknown = JSON.parse(prev.content);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
          throw Error('The current profile could not be merged.');
        base = parsed as NostrProfile;
      }
      target.current();
      const event = buildProfileEvent(identity, { ...base, name: base.name ?? username, nip05 });
      await client.publish(relays, event);
      target.current();
    } finally {
      client.close();
    }
    return { ok: true, nip05 };
  } catch (e) {
    // `exactOptionalPropertyTypes` is on, so omit `detail` rather than set undefined.
    return e instanceof Error
      ? { ok: false, reason: 'failed', detail: e.message }
      : { ok: false, reason: 'failed' };
  }
}

/**
 * Link the wallet's PRIMARY (account-0) identity to the backend account, then
 * publish its verified profile. Fire-and-forget for the onboarding path: a link
 * hiccup must never fail the name claim (the user can always Link later in Settings).
 */
export async function linkPrimaryNostrIdentity(wallet: UnlockedWallet): Promise<void> {
  try {
    const target = await profileTarget(() => assertOperationSession(wallet));
    await authorizeOperation('sign', wallet, 'Link your primary identity' + target.description);
    target.current();
    const primary = deriveNostrIdentity(requireNostrKeySource(wallet), 0);
    const r = await api.linkNostr(primary);
    if (r.data?.nostrPubkey === primary.pubkeyHex) await publishNip05Profile(primary, target);
  } catch {
    /* non-fatal: claiming the handle already succeeded */
  }
}
