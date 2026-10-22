import './_chrome-stub';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, SmirkApi, deriveAllKeys, mnemonicToSeed, bootstrapAuth, type ImportIntent, type UnlockedWallet } from '@smirk/core';
import { bootstrapAuthInExtension } from '../jobs/bootstrap-in-extension';
import { bootstrapAuthHandler } from '../../background/jobs/handlers/bootstrap-auth';

// Existing published BIP39 zero-entropy test vector, never an owner wallet.
const phrase = `${Array(11).fill('abandon').join(' ')} about`;
const wallet = (): UnlockedWallet => ({ fingerprint: `fixture-${crypto.randomUUID()}`, mnemonic: phrase,
  seed: mnemonicToSeed(phrase), keys: deriveAllKeys(phrase, '', 3),
  addresses: { btc: 'public-btc', ltc: 'public-ltc', xmr: 'public-xmr', wow: 'public-wow', grin: 'public-grin' },
} as UnlockedWallet);
const intent: ImportIntent = { kind: 'import', assets: { xmr: { kind: 'height', startHeight: 0 }, wow: { kind: 'skip' }, grin: { kind: 'skip' } } };

for (const lane of ['inline', 'nostr', 'job'] as const) {
  test(`${lane} import authenticates with deferred intent and never sends a fresh birthday or scan height`, async t => {
    const endpoint = 'https://fixture.invalid/api';
    const oldUrl = api.getBaseUrl(); const oldStyle = api.getWalletApiStyle();
    api.setBaseUrl(endpoint); api.setWalletApiStyle('namespaced');
    const client = lane === 'inline' ? new SmirkApi(endpoint) : api;
    const original = globalThis.fetch;
    let registered = false;
    const bodies: Record<string, unknown>[] = [];
    const caps = { features: { nostr_native_auth: lane === 'nostr' }, chains: {}, restore: { policy: 'unlimited', max_depth_days: null,
      planning: { version: 1, deferred_import: true, date_selection: false } } };
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      let data: unknown;
      if (url.endsWith('/capabilities')) data = caps;
      else if (url.endsWith('/auth/check-restore')) data = { exists: registered, keys_valid: registered ? true : null };
      else if (url.endsWith('/auth/nostr/register-challenge')) data = { nonce: 'public-test-nonce', expires_at: Math.floor(Date.now() / 1000) + 100 };
      else if (url.endsWith('/auth/extension') || url.endsWith('/auth/nostr/register')) {
        bodies.push(JSON.parse(String(init?.body))); registered = true;
        data = { access_token: crypto.randomUUID(), refresh_token: crypto.randomUUID(), expires_in: 600, user: { id: 'public-user' }, is_new: true };
      } else if (url.endsWith('/auth/pow-challenge')) return new Response('{}', { status: 404 });
      else throw new Error('Unexpected route in import auth fixture');
      return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    t.after(() => { globalThis.fetch = original; api.setBaseUrl(oldUrl); api.setWalletApiStyle(oldStyle); api.setAccessToken(null); });
    const w = wallet();
    let result;
    if (lane === 'inline') result = await bootstrapAuth(client, w, { onboardingIntent: intent, powSolver: async () => null });
    else if (lane === 'nostr') result = await bootstrapAuthInExtension(client, w, undefined, { onboardingIntent: intent });
    else {
      const output = await bootstrapAuthHandler.run({ backend: { url: endpoint, apiStyle: 'namespaced' }, fingerprint: w.fingerprint,
        keys: [], signedTimestamp: 1, signature: 'public-invalid-signature', onboardingIntent: intent }, {
        signal: new AbortController().signal, progress: () => {}, checkpoint: async () => {},
      } as never);
      result = output.bootstrap;
    }
    assert.equal(result.restorePending, true);
    assert.equal(result.xmrStartHeight, undefined);
    assert.equal(result.wowStartHeight, undefined);
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0]!.onboarding_intent, 'import');
    for (const name of ['wallet_birthday', 'xmr_start_height', 'wow_start_height']) assert.equal(name in bodies[0]!, false);
  });
}

for (const lane of ['inline', 'nostr', 'job', 'btc-wrapper'] as const) {
  test(`${lane} ordinary unlock refuses an unknown backend account before auth, PoW or a background job`, async t => {
    const endpoint = 'https://fixture.invalid/api'; const oldUrl = api.getBaseUrl();
    api.setBaseUrl(endpoint);
    const original = globalThis.fetch; const routes: string[] = [];
    globalThis.fetch = async input => {
      const path = new URL(String(input)).pathname; routes.push(path);
      const data = path.endsWith('/capabilities') ? { features: { nostr_native_auth: lane === 'nostr' }, chains: {} }
        : path.endsWith('/auth/check-restore') ? { exists: false } : null;
      if (!data) throw new Error('Unexpected mutation or PoW request');
      return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    t.after(() => { globalThis.fetch = original; api.setBaseUrl(oldUrl); });
    const w = wallet();
    await assert.rejects(async () => {
      if (lane === 'inline') await bootstrapAuth(api, w, { requireExistingWallet: true });
      else if (lane === 'job') await bootstrapAuthHandler.run({ backend: { url: endpoint, apiStyle: 'namespaced' },
        fingerprint: w.fingerprint, keys: [], signedTimestamp: 1, signature: 'public-invalid-signature', requireExistingWallet: true }, { signal: new AbortController().signal } as never);
      else await bootstrapAuthInExtension(api, w, undefined, { requireExistingWallet: true });
    }, /not registered/);
    assert.ok(routes.every(p => p.endsWith('/capabilities') || p.endsWith('/auth/check-restore')));
  });
}


for (const lane of ['inline', 'nostr', 'job'] as const) {
  test(`${lane} explicit Create sends its retained birthday on a delayed first authentication`, async t => {
    const endpoint = 'https://create-fixture.invalid/api'; const oldUrl = api.getBaseUrl();
    api.setBaseUrl(endpoint); const original = globalThis.fetch;
    const birthday = Math.floor(Date.now() / 1000) - 120;
    let registered = false;
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = async (input, init) => {
      const path = new URL(String(input)).pathname; let data: unknown;
      if (path.endsWith('/capabilities')) data = { features: { nostr_native_auth: lane === 'nostr' }, chains: {} };
      else if (path.endsWith('/auth/check-restore')) data = { exists: registered, keys_valid: registered ? true : null };
      else if (path.endsWith('/auth/nostr/register-challenge')) data = { nonce: 'public-test-nonce', expires_at: Math.floor(Date.now() / 1000) + 60 };
      else if (path.endsWith('/auth/extension') || path.endsWith('/auth/nostr/register')) {
        bodies.push(JSON.parse(String(init?.body))); registered = true;
        data = { access_token: crypto.randomUUID(), refresh_token: crypto.randomUUID(), expires_in: 600, user: { id: 'public-user' }, is_new: true };
      } else if (path.endsWith('/auth/pow-challenge')) return new Response('{}', { status: 404 });
      else throw new Error('Unexpected route in public Create fixture');
      return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    t.after(() => { globalThis.fetch = original; api.setBaseUrl(oldUrl); api.setAccessToken(null); });
    const w = wallet(); const options = { onboardingIntent: { kind: 'create' as const }, creationBirthday: birthday };
    const result = lane === 'inline' ? await bootstrapAuth(api, w, { ...options, powSolver: async () => null })
      : lane === 'nostr' ? await bootstrapAuthInExtension(api, w, undefined, options)
      : (await bootstrapAuthHandler.run({ ...options, backend: { url: endpoint, apiStyle: 'namespaced' }, fingerprint: w.fingerprint,
        keys: [], signedTimestamp: 1, signature: 'public-invalid-signature' }, { signal: new AbortController().signal, progress: () => {}, checkpoint: async () => {} } as never)).bootstrap;
    assert.equal(result.creationRequested, true);
    assert.equal(bodies.length, 1); assert.equal(bodies[0]!.wallet_birthday, birthday);
    assert.equal(bodies[0]!.onboarding_intent, undefined);
  });
}
