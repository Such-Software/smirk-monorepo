/**
 * `bootstrap-auth` handler: runs the full `bootstrapAuth` pipeline
 * (checkRestore + PoW + extensionRegister) inside the offscreen
 * document so popup close can't abort it mid-flight.
 *
 * Why the whole bootstrap runs here rather than only the PoW solve:
 * with the register step popup-resident, a popup that died mid-solve
 * never made the register call, and the popup that came back redid
 * everything from scratch (new challenge, new solve, new tokens).
 * Running the full bootstrap here means the tokens land in
 * `chrome.storage.session` regardless of which popup (if any) is
 * open when the solve completes; `jobs.list({ dedupKey })` on
 * remount returns the completed job's result and the popup is
 * authenticated without redoing any work.
 *
 * The popup pre-computes the BIP-137 signature over
 * `smirk-auth-${timestamp}` because that's the one step that needs
 * the unlocked-wallet private key, and we never want private keys
 * crossing into the SW / offscreen context. The backend gives a
 * 5-minute drift window on `signedTimestamp` (see
 * `smirk-backend/src/api/auth.rs`) so even slow solves stay within
 * the signature validity window.
 *
 * Single-source-of-truth design: the PoW solve delegates to
 * `@smirk/core::solvePowChallenge` (with our abort signal threaded
 * in) rather than duplicating the altcha-lib invocation here. That
 * keeps the `{ challenge, solution }` envelope shape locked in
 * exactly one place. A bare `Solution` is rejected by the backend
 * with HTTP 422 'altcha_solution: missing field `challenge`'.
 */

import {
  api,
  solvePowChallenge,
  isPowRequiredRejection,
  isNostrIdentityConflict,
  NOSTR_IDENTITY_CONFLICT,
  POW_CHECK_INCOMPLETE,
  requireRestoreState,
  importAuthMode,
  onboardingWalletBirthday,
  registeredRestoreState,
} from '@smirk/core';

import type { JobHandler } from '../types';
import { PAYMENT_PENDING_SENTINEL } from '../types';
import { signInClients } from './sign-in-client';

/** The backend signals a minted+bound-but-not-yet-Settled pay-to-register invoice
 *  with the stable `PAYMENT_PENDING` code (auth.rs `verify_payment_settled`).
 *  Expected during polling, not a failure. Match the machine-readable code
 *  first; fall back to the legacy 400 + string for backends predating the code
 *  so the rollout is not order-dependent. */
function isPaymentPending(result: {
  error?: string;
  status?: number;
  code?: string;
}): boolean {
  return (
    result.code === 'PAYMENT_PENDING' ||
    (result.status === 400 && /payment not yet confirmed/i.test(result.error ?? ''))
  );
}

/**
 * Map a non-2xx `/auth/extension` response to a human-friendly
 * single-line error the OnboardingWizard / popup can show under the
 * password field. The generic surface used to be "Unknown error",
 * which was actively unhelpful: rate-limit replies have no JSON
 * body so `result.error` lands as 'Unknown error' even though the
 * status (429) tells us exactly what happened.
 *
 * Backend pushes a structured `code` on most errors (AUTH_ERROR,
 * VALIDATION_ERROR, RATE_LIMITED, …): use that first; fall back to
 * HTTP status; finally fall back to the raw error string.
 */
function friendlyRegisterError(result: {
  error?: string;
  status?: number;
  code?: string;
}): string {
  const status = result.status;
  // The seed's account is registered under an npub this wallet did not sign in
  // with. Never PoW-shaped, so the handler did not resend; the bare 409 text
  // would otherwise reach the user as the generic fallback below.
  if (isNostrIdentityConflict(result)) return NOSTR_IDENTITY_CONFLICT;
  if (status === 429 || result.code === 'RATE_LIMITED') {
    return 'Too many wallet registrations from this network. Please try again in a few minutes.';
  }
  // Still refused for want of a solution after the handler's own resend: the
  // solve could not run, so this is a connection problem, not an old client.
  if (isPowRequiredRejection(result)) return POW_CHECK_INCOMPLETE;
  if (status === 400) {
    const raw = result.error ?? '';
    if (/proof[- ]of[- ]work|altcha/i.test(raw)) {
      return 'Proof-of-work check failed. Please update Smirk to the latest version and try again.';
    }
    if (/timestamp|signature/i.test(raw)) {
      return 'Network round-trip took too long — the signature timed out. Please try again.';
    }
    return raw || 'Wallet registration was rejected by the server.';
  }
  if (status === 422) {
    // axum's Json-extractor rejection. The body text usually says
    // exactly what's wrong ("missing field `signed_timestamp`",
    // etc.). client.ts now surfaces that text in `error`.
    const raw = result.error ?? '';
    return raw
      ? `Smirk server couldn't read the registration request: ${raw}`
      : "Smirk server couldn't read the registration request (HTTP 422). This is a Smirk bug — please report it.";
  }
  if (status === 401 || status === 403) {
    return result.error || 'Authentication failed — could not register wallet.';
  }
  if (status && status >= 500) {
    return 'The Smirk server is having trouble. Please try again in a moment.';
  }
  if (!status) {
    // No status field = network-level failure (fetch threw / offline /
    // CORS blocked). client.ts returns just `{ error: '<message>' }`.
    return result.error
      ? `Couldn't reach Smirk servers: ${result.error}`
      : "Couldn't reach Smirk servers. Check your internet connection and try again.";
  }
  return result.error || `Registration failed (HTTP ${status}).`;
}

export const bootstrapAuthHandler: JobHandler<'bootstrap-auth'> = {
  kind: 'bootstrap-auth',
  async run(input, ctx) {
    // The runner points this context at the job's backend before calling us.
    // Check it before anything leaves: a sign-in sends the wallet's public keys
    // and a signed proof, and the token it returns is valid only where it was
    // minted, so it must happen at the backend the window will present it to.
    const backendUrl = api.getBaseUrl();
    if (!input.backend?.url || input.backend.url !== backendUrl) {
      throw new Error(
        `Refused to sign in: this job is for ${input.backend?.url || 'no named backend'}, ` +
          `but the background context is pointed at ${backendUrl}. Reopen Smirk and try again.`,
      );
    }
    // Every request below goes through a client bound to that backend, never
    // the shared singleton, which other work can re-point while this job
    // awaits the network (see ./sign-in-client.ts). So the backend named in
    // the result is the one every request went to, including the one that
    // minted the token.
    const creationBirthday = onboardingWalletBirthday(input.onboardingIntent, input.creationBirthday, false);
    const client = signInClients.for(input.backend);

    // Read restore evidence before deriving a new birthday or starting PoW.
    const restore = await requireRestoreState(client, {
      fingerprint: input.fingerprint,
      keys: input.keys as Parameters<typeof client.checkRestore>[0]['keys'],
    });
    if (input.requireExistingWallet && (!restore.exists || restore.keysValid !== true)) throw new Error('This wallet is not registered on the selected server. Review its restore choices before importing.');
    const onboardingIntent = await importAuthMode(client, { fingerprint: input.fingerprint, keys: [...input.keys] }, input.onboardingIntent, restore);
    const importing = input.onboardingIntent?.kind === 'import';
    const isKnownWallet = restore.exists;
    const xmrStartHeight = isKnownWallet ? restore.xmrStartHeight ?? undefined : undefined;
    const wowStartHeight = isKnownWallet ? restore.wowStartHeight ?? undefined : undefined;

    const walletBirthday = isKnownWallet || importing
      ? undefined
      : creationBirthday;

    // ---- 2. PoW solve ----
    // A wallet whose seed fingerprint `checkRestore` does not know always
    // solves; that's the Sybil gate doing its job.
    //
    // A known fingerprint skips the solve as a FAST PATH (saves ~3-5s of
    // CPU on every lock+unlock). It is not the backend's rule: the backend
    // waives PoW only when the submitted BTC key's `pubkey_hash` is already
    // on file, never for a fingerprint alone, so a pre-v0.3 wallet (known
    // by fingerprint under its old `m/44'` key) is refused. Step 3 answers
    // that refusal by solving once and resending.
    //
    // solvePowChallenge returns the `AltchaPayload` envelope ({
    // challenge, solution }); typed alias means a regression to a
    // bare `Solution` is a TS compile error, not a runtime 422.
    let altchaSolution: Awaited<ReturnType<typeof solvePowChallenge>> = null;
    if (!isKnownWallet) {
      altchaSolution = await solvePowChallenge(client, { signal: ctx.signal });
    }

    // ---- 3. extensionRegister (+ optional registration-gate credentials) ----
    // This context holds no private key, so a resend reuses the popup's
    // signature, exactly as the new-wallet path does after its own solve. The
    // backend accepts a signed timestamp for 300 s and binds no nonce to it.
    const register = (solution: typeof altchaSolution) =>
      client.extensionRegister({
        keys: input.keys as Parameters<
          typeof client.extensionRegister
        >[0]['keys'],
        seedFingerprint: input.fingerprint,
        ...(onboardingIntent ? { onboardingIntent } : {}),
        signedTimestamp: input.signedTimestamp,
        signature: input.signature,
        // A known wallet may still be registered under its pre-v0.3 BTC key;
        // the popup's proof lets the backend carry that identity over.
        ...(isKnownWallet && input.rotationPublicKey && input.rotationSignature
          ? {
              rotationPublicKey: input.rotationPublicKey,
              rotationSignature: input.rotationSignature,
            }
          : {}),
        ...(walletBirthday !== undefined ? { walletBirthday } : {}),
        ...(!importing && xmrStartHeight !== undefined ? { xmrStartHeight } : {}),
        ...(!importing && wowStartHeight !== undefined ? { wowStartHeight } : {}),
        ...(solution !== null ? { altchaSolution: solution } : {}),
        ...(input.inviteCode ? { inviteCode: input.inviteCode } : {}),
        ...(input.paymentInvoiceId
          ? { paymentInvoiceId: input.paymentInvoiceId }
          : {}),
      });
    let result = await register(altchaSolution);
    if (
      (result.error || !result.data) &&
      altchaSolution === null &&
      isPowRequiredRejection(result)
    ) {
      altchaSolution = await solvePowChallenge(client, { signal: ctx.signal });
      if (altchaSolution !== null) result = await register(altchaSolution);
    }

    // Pay-to-register: a not-yet-Settled invoice is EXPECTED while the user is
    // paying. Surface it as the stable pending sentinel so the popup's poll
    // keeps waiting (money-safe: the backend consumes only on Settled), rather
    // than a hard failure. Any other error falls through to the friendly throw.
    if (
      input.paymentInvoiceId &&
      (result.error || !result.data) &&
      isPaymentPending(result)
    ) {
      throw new Error(PAYMENT_PENDING_SENTINEL);
    }

    if (result.error || !result.data) {
      // Log the failure context to the offscreen-document DevTools
      // (chrome://extensions, Inspect views, jobs-offscreen.html).
      // Real-money software shouldn't hide what went wrong even if the
      // popup string is friendly. Never the seed fingerprint: it is the
      // lookup key for this wallet's account and restore history.
      console.error('[bootstrap-auth] extensionRegister failed', {
        status: result.status,
        code: result.code,
        error: result.error,
        request: {
          keysSample: input.keys.map((k) => ({
            asset: k.asset,
            publicKeyLen: k.publicKey?.length ?? 0,
          })),
          signedTimestamp: input.signedTimestamp,
          signatureLen: input.signature?.length ?? 0,
          walletBirthday,
          xmrStartHeight,
          wowStartHeight,
          hadAltcha: altchaSolution !== null,
        },
      });
      throw new Error(friendlyRegisterError(result));
    }

    const scanState = await registeredRestoreState(client, {
      fingerprint: input.fingerprint,
      keys: input.keys as Parameters<typeof client.checkRestore>[0]['keys'],
    }, restore);

    return {
      bootstrap: {
        userId: result.data.user.id,
        ...(result.data.user.username !== undefined
          ? { username: result.data.user.username }
          : {}),
        // Namespaced backend puts is_new at the top level (data.isNew); a flat
        // backend may nest it under user. Read both so onboarding branches right.
        isNew: result.data.isNew ?? result.data.user.isNew ?? false,
        restoreState: isKnownWallet ? 'existing' : 'new',
        ...(importing ? { restorePending: true } : {}),
        ...(input.onboardingIntent?.kind === 'create' ? { creationRequested: true as const } : {}),
        ...(scanState.xmrStartHeight != null ? { xmrStartHeight: scanState.xmrStartHeight } : {}),
        ...(scanState.wowStartHeight != null ? { wowStartHeight: scanState.wowStartHeight } : {}),
      },
      accessToken: result.data.accessToken,
      backendUrl: client.getBaseUrl(),
    };
  },
};
