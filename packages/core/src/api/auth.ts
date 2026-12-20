/**
 * Authentication API methods.
 */

import { ApiClient, ApiResponse, type BoundedReadOptions } from './client';
import { snakeToCamel } from './parse';
import type { AltchaPayload } from '../pow';
import {
  buildNip98Event,
  buildSignedActionEvent,
  descriptorSha256,
  nip98AuthHeader,
  requestDescriptor,
  type NostrIdentity,
} from '../nostr';

export interface AuthMethods {
  // NOTE: telegramLogin (POST /auth/telegram) is flat-only / legacy: namespaced
  // smirk-backend-core does not serve it, and no shell code calls it. Kept for a
  // flat backend that still exposes Telegram login; not gated because it is dead.
  telegramLogin(initData: string): Promise<
    ApiResponse<{
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
      user: { id: string; telegramId?: number; telegramUsername?: string };
    }>
  >;

  refreshToken(refreshToken: string): Promise<
    ApiResponse<{
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
    }>
  >;

  extensionRegister(params: {
    keys: Array<{
      asset: string;
      publicKey: string;
      publicSpendKey?: string;
    }>;
    username?: string;
    onboardingIntent?: 'import';
    walletBirthday?: number;
    seedFingerprint?: string;
    xmrStartHeight?: number;
    wowStartHeight?: number;
    /** Unix timestamp (seconds) that was signed. */
    signedTimestamp: number;
    /** Single-use instance-bound Bitcoin login proof from walletLoginProof. */
    signature: string;
    /**
     * Derivation-rotation proof for a wallet registered under its pre-v0.3 BTC
     * key: the old key (hex) and its signature over the `smirk-rotate-v1`
     * message (see `legacy-rotation.ts`). Omitted when there is nothing to rotate.
     */
    rotationPublicKey?: string;
    rotationSignature?: string;
    /**
     * Optional ALTCHA proof-of-work solution. Sent for a NEW wallet,
     * so the backend can run `POW_REQUIRED=true` without a client
     * redeploy; omitted for a returning wallet, which the backend
     * exempts. The `challenge` must be the FULL original
     * Challenge object returned by `/auth/pow-challenge`, NOT the
     * Solution's internal challenge-hash field: the envelope shape
     * matches the backend's `altcha::Payload` struct exactly.
     *
     * The typed alias is in `@smirk/core/pow.ts::AltchaPayload`;
     * `solvePowChallenge` returns it directly.
     */
    altchaSolution?: AltchaPayload;
    /**
     * Registration-gate credentials, sent only when the backend advertises the
     * corresponding gate (see `/capabilities` registration). Ignored by the
     * backend when the gate is off or for a returning wallet. Under
     * `registration_mode: "any"` the client sends AT MOST ONE of these (the
     * chosen method); presenting both is rejected server-side.
     */
    inviteCode?: string;
    paymentInvoiceId?: string;
  }): Promise<
    ApiResponse<{
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
      /** Top-level on namespaced smirk-backend-core; read `isNew ?? user?.isNew`. */
      isNew?: boolean;
      user: { id: string; username?: string; isNew?: boolean };
    }>
  >;

  /**
   * Mint a pay-to-register invoice bound to `sha256(btcPublicKey)`. Pass the
   * SAME BTC public key that will register (the binding anchor). Returns the
   * pay-to target (a checkout URL or raw address), price, and currency. There is
   * no status endpoint: settlement is observed by retrying `extensionRegister`
   * with the returned `invoiceId` until it succeeds (poll-by-register).
   */
  createPaymentInvoice(btcPublicKey: string): Promise<
    ApiResponse<{
      invoiceId: string;
      payTo: string;
      amount: string;
      currency: string;
    }>
  >;

  /**
   * Fetch a fresh ALTCHA proof-of-work challenge. The wallet must solve
   * it (typically via `altcha-lib`'s `solveChallenge`) and pass the
   * resulting payload as `altchaSolution` to `extensionRegister`.
   * Challenges expire after 10 minutes; one challenge → one
   * registration.
   */
  powChallenge(): Promise<ApiResponse<unknown>>;

  /**
   * Merge a pre-v0.3 identity into the signed-in one, for wallets that sign in
   * by npub (the BTC sign-in carries the same proof itself). Needs the session.
   */
  legacyMerge(params: {
    btcPublicKey: string;
    previousPublicKey: string;
    signedTimestamp: number;
    rotationSignature: string;
  }): Promise<ApiResponse<{ outcome: 'merged' | 'nothing_to_merge' | 'conflict'; conflict?: string }>>;

  checkRestore(params: {
    fingerprint: string;
    keys: Array<{
      asset: string;
      publicKey: string;
      publicSpendKey?: string;
    }>;
  }): Promise<
    ApiResponse<{
      exists: boolean;
      userId?: string;
      keysValid?: boolean;
      error?: string;
      xmrStartHeight?: number;
      wowStartHeight?: number;
    }>
  >;

  /**
   * Sign in with a seed-derived Nostr identity (NIP-98). Builds + signs the auth
   * event for POST /auth/nostr and returns a session. The npub must already be
   * linked (see `linkNostr`); 401 otherwise. Shell-agnostic (extension / desktop
   * / mobile): the logic lives here in core.
   */
  nostrLogin(identity: NostrIdentity, boundedRead?:BoundedReadOptions): Promise<
    ApiResponse<{
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
      user: { id: string; telegramId?: number; telegramUsername?: string };
    }>
  >;

  /**
   * Link a Nostr identity (npub) to the CURRENT authenticated user: the JWT on
   * the request identifies them; the NIP-98 proof in the body proves npub
   * control. Stores it so `nostrLogin` resolves to the same wallet.
   */
  linkNostr(identity: NostrIdentity): Promise<ApiResponse<{ nostrPubkey: string }>>;

  /**
   * Register (or resolve) a wallet by its seed-derived Nostr identity: the
   * npub-native path (`POST /auth/nostr/register`), NO BTC signature. Get-or-
   * create: a returning npub resolves without re-gating. Use only when the
   * backend advertises `features.nostr_native_auth`; otherwise
   * `extensionRegister` (BTC). `keys` still ship for tip addresses + restore.
   */
  nostrRegister(params: {
    identity: NostrIdentity;
    keys: Array<{ asset: string; publicKey: string; publicSpendKey?: string }>;
    username?: string;
    onboardingIntent?: 'import';
    walletBirthday?: number;
    seedFingerprint?: string;
    xmrStartHeight?: number;
    wowStartHeight?: number;
    altchaSolution?: AltchaPayload;
    inviteCode?: string;
    paymentInvoiceId?: string;
  }): Promise<
    ApiResponse<{
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
      /** Top-level on namespaced smirk-backend-core; read `isNew ?? user?.isNew`. */
      isNew?: boolean;
      user: { id: string; username?: string; isNew?: boolean };
    }>
  >;

  /**
   * The authenticated user (GET /auth/me). Used by the Settings identity screen
   * to detect whether an npub is already linked. Requires a session token.
   */
  getMe(): Promise<
    ApiResponse<{ id: string; username?: string; nostrPubkey?: string }>
  >;
}

interface AuthResponseCamel {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  /**
   * True when this request created the user. Namespaced smirk-backend-core's
   * AuthResponse serializes `is_new` at the TOP LEVEL (sibling of `user`), so
   * after snakeToCamel it lands here, not under `user`. Consumers must read
   * `data.isNew ?? data.user?.isNew` to stay compatible with any flat backend
   * that nested it under `user`.
   */
  isNew?: boolean;
  user: {
    id: string;
    telegramId?: number;
    telegramUsername?: string;
    username?: string;
    isNew?: boolean;
  };
}

/**
 * Transform a snake_case response to camelCase, or pass error through
 * unchanged. Replaces a manual `{ error, status, code }` spread that
 * trips up `exactOptionalPropertyTypes`.
 */
function transformResponse<T>(
  result: ApiResponse<Record<string, unknown>>,
  transform: (data: Record<string, unknown>) => T,
): ApiResponse<T> {
  if (result.data) {
    return { data: transform(result.data) };
  }
  return result as ApiResponse<T>;
}

interface CheckRestoreResponseCamel {
  exists: boolean;
  userId?: string;
  keysValid?: boolean;
  error?: string;
  xmrStartHeight?: number;
  wowStartHeight?: number;
}

export function createAuthMethods(client: ApiClient): AuthMethods {
  return {
    async telegramLogin(initData) {
      const result = await client.request<Record<string, unknown>>('/auth/telegram', {
        method: 'POST',
        body: JSON.stringify({ init_data: initData }),
      });
      return transformResponse(result, snakeToCamel<AuthResponseCamel>);
    },

    async refreshToken(refreshToken) {
      // Retry OK: refresh is idempotent (returns same token if not expired).
      const result = await client.retryableRequest<Record<string, unknown>>(
        '/auth/refresh',
        {
          method: 'POST',
          body: JSON.stringify({ refresh_token: refreshToken }),
        },
      );
      return transformResponse(result, snakeToCamel<AuthResponseCamel>);
    },

    async extensionRegister(params) {
      const result = await client.request<Record<string, unknown>>('/auth/extension', {
        method: 'POST',
        body: JSON.stringify({
          keys: params.keys.map((k) => ({
            asset: k.asset,
            public_key: k.publicKey,
            public_spend_key: k.publicSpendKey,
          })),
          username: params.username,
          wallet_birthday: params.walletBirthday,
          onboarding_intent: params.onboardingIntent,
          seed_fingerprint: params.seedFingerprint,
          xmr_start_height: params.xmrStartHeight,
          wow_start_height: params.wowStartHeight,
          signed_timestamp: params.signedTimestamp,
          signature: params.signature,
          rotation_public_key: params.rotationPublicKey,
          rotation_signature: params.rotationSignature,
          altcha_solution: params.altchaSolution,
          // Registration-gate credentials. Omitted (undefined) unless the
          // backend advertises the gate; the backend ignores them when the gate
          // is off or for a returning wallet.
          invite_code: params.inviteCode,
          payment_invoice_id: params.paymentInvoiceId,
        }),
      });
      // Older servers expect bare base64. A retry with their timestamp-only
      // format would lose instance binding, so give a concrete upgrade path.
      if (params.signature.startsWith('v2:')) {
        if (result.status === 400 && result.error === 'Invalid signature encoding (expected base64)') {
          result.error = 'This server needs an update for single-use wallet sign-in. Contact its operator.';
        } else if (result.status === 401 && result.error === 'signature verification failed') {
          result.error = 'Wallet sign-in failed. Check that the selected API URL matches the server’s public API URL.';
        }
      }
      return transformResponse(result, snakeToCamel<AuthResponseCamel>);
    },

    async createPaymentInvoice(btcPublicKey) {
      // Mint a pay-to-register invoice bound to sha256(btcPublicKey). MUST be the
      // SAME btc key that will register, else enforce_payment rejects the settled
      // invoice as mis-bound. NOT retryable: a retry could mint a duplicate.
      const result = await client.request<Record<string, unknown>>(
        '/auth/payment-invoice',
        {
          method: 'POST',
          body: JSON.stringify({ btc_public_key: btcPublicKey }),
        },
      );
      return transformResponse(
        result,
        snakeToCamel<{
          invoiceId: string;
          payTo: string;
          amount: string;
          currency: string;
        }>,
      );
    },

    async powChallenge() {
      // Retryable: this is a fresh-issue idempotent on the server
      // (every call mints a new challenge), but transient 5xx
      // shouldn't fail the wallet-creation flow on first try.
      return await client.retryableRequest<unknown>('/auth/pow-challenge', {
        method: 'POST',
      });
    },

    async legacyMerge(params) {
      return await client.request<{ outcome: 'merged' | 'nothing_to_merge' | 'conflict'; conflict?: string }>(
        '/auth/legacy-merge',
        {
          method: 'POST',
          body: JSON.stringify({
            btc_public_key: params.btcPublicKey,
            previous_public_key: params.previousPublicKey,
            signed_timestamp: params.signedTimestamp,
            rotation_signature: params.rotationSignature,
          }),
        },
      );
    },

    async checkRestore(params) {
      // Retry OK: check-restore is a read-only query.
      const result = await client.retryableRequest<Record<string, unknown>>(
        '/auth/check-restore',
        {
          method: 'POST',
          body: JSON.stringify({
            fingerprint: params.fingerprint,
            keys: params.keys.map((k) => ({
              asset: k.asset,
              public_key: k.publicKey,
              public_spend_key: k.publicSpendKey,
            })),
          }),
        },
      );
      return transformResponse(result, snakeToCamel<CheckRestoreResponseCamel>);
    },

    async nostrLogin(identity,boundedRead) {
      // NIP-98: the signed event rides in the Authorization header; the `u` tag
      // must match the absolute URL (baseUrl + path) the backend validates.
      // Trim a trailing slash so the `u` tag matches the server's expected URL,
      // which trims too (a self-hoster's baseUrl ending in '/' would otherwise
      // sign a double-slash path the backend rejects).
      const url = `${client.getBaseUrl().replace(/\/+$/, '')}/auth/nostr`;
      const token = nip98AuthHeader(buildNip98Event({ url, method: 'POST' }, identity));
      const result = await client.request<Record<string, unknown>>('/auth/nostr', {
        method: 'POST',
        headers: { Authorization: token },
        ...(boundedRead?{redirect:'error' as const,credentials:'omit' as const,cache:'no-store' as const,boundedRead}:{}),
      });
      return transformResponse(result, snakeToCamel<AuthResponseCamel>);
    },

    async linkNostr(identity) {
      // 1. Fetch a single-use server nonce (authed: the session JWT is added
      // automatically). The server binds it to THIS account, so a nonce minted
      // for another user cannot be spent here.
      const challenge = await client.request<{ nonce: string }>(
        '/auth/nostr/link-challenge',
        { method: 'GET' },
      );
      if (!challenge.data?.nonce) {
        // Surface the challenge error (auth / feature-off) unchanged. The failed
        // response carries no `data`, only { error, status, code }, so the shape
        // is compatible once the phantom data type is erased.
        return challenge as unknown as ApiResponse<{ nostrPubkey: string }>;
      }
      const nonce = challenge.data.nonce;

      // 2. Build the signed-action proof of npub control, binding the nonce, the
      // `nostr_link` purpose, and the EMPTY-body request descriptor. The path is
      // a fixed cross-impl contract string (matches the server + the pinned KAT),
      // NOT derived from the base URL.
      const url = `${client.getBaseUrl().replace(/\/+$/, '')}/auth/nostr/link`;
      const payloadSha256Hex = descriptorSha256(
        requestDescriptor('POST', '/api/v1/auth/nostr/link', '', ''),
      );
      const nostrToken = nip98AuthHeader(
        buildSignedActionEvent(
          { url, method: 'POST', purpose: 'nostr_link', challenge: nonce, payloadSha256Hex },
          identity,
        ),
      );

      // 3. Submit the proof + the nonce it commits to.
      const result = await client.request<Record<string, unknown>>('/auth/nostr/link', {
        method: 'POST',
        body: JSON.stringify({ nostr_token: nostrToken, nonce }),
      });
      return transformResponse(result, snakeToCamel<{ nostrPubkey: string }>);
    },

    async nostrRegister(params) {
      // The nonce, the proof and the register body all belong to one backend.
      // If the client is re-pointed while the challenge is in flight (a backend
      // switch or reset), the body (keys, invite code, payment invoice) must not
      // go to the new one with the old one's nonce.
      const base = client.getBaseUrl();
      // 1. Unauthenticated single-use register nonce (no JWT; npub-first create).
      const challenge = await client.request<{ nonce: string }>(
        '/auth/nostr/register-challenge',
        { method: 'GET' },
      );
      if (!challenge.data?.nonce) {
        return challenge as unknown as ApiResponse<AuthResponseCamel>;
      }
      if (client.getBaseUrl() !== base) {
        return {
          error:
            `Registration with ${base} was stopped because the client now points at ` +
            `${client.getBaseUrl()}; nothing was sent there.`,
        };
      }
      const nonce = challenge.data.nonce;

      // 2. Signed-action proof of npub control, binding the nonce, the
      // `nostr_register` purpose, and the EMPTY-body descriptor (cross-impl
      // contract string, matches the server + pinned KAT).
      const url = `${client.getBaseUrl().replace(/\/+$/, '')}/auth/nostr/register`;
      const payloadSha256Hex = descriptorSha256(
        requestDescriptor('POST', '/api/v1/auth/nostr/register', '', ''),
      );
      const nostrToken = nip98AuthHeader(
        buildSignedActionEvent(
          { url, method: 'POST', purpose: 'nostr_register', challenge: nonce, payloadSha256Hex },
          params.identity,
        ),
      );

      // 3. POST the register body. The chain `keys` ship for tip addresses +
      // restore; they are NOT the auth proof (the npub is).
      const result = await client.request<Record<string, unknown>>(
        '/auth/nostr/register',
        {
          method: 'POST',
          body: JSON.stringify({
            nostr_token: nostrToken,
            nonce,
            keys: params.keys.map((k) => ({
              asset: k.asset,
              public_key: k.publicKey,
              public_spend_key: k.publicSpendKey,
            })),
            username: params.username,
            wallet_birthday: params.walletBirthday,
          onboarding_intent: params.onboardingIntent,
            seed_fingerprint: params.seedFingerprint,
            xmr_start_height: params.xmrStartHeight,
            wow_start_height: params.wowStartHeight,
            altcha_solution: params.altchaSolution,
            invite_code: params.inviteCode,
            payment_invoice_id: params.paymentInvoiceId,
          }),
        },
      );
      return transformResponse(result, snakeToCamel<AuthResponseCamel>);
    },

    async getMe() {
      // Read-only; safe to retry.
      const result = await client.retryableRequest<Record<string, unknown>>('/auth/me', {
        method: 'GET',
      });
      return transformResponse(
        result,
        snakeToCamel<{ id: string; username?: string; nostrPubkey?: string }>,
      );
    },
  };
}
