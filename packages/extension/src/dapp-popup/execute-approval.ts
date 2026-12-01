/**
 * Pure executor for an `ApprovalApproval` decision. Runs in any
 * wallet-foreground context that holds an `UnlockedWallet`:
 * the extension's standalone approval popup window, the Tauri
 * desktop's in-popup approval modal, and (future) the Capacitor
 * mobile in-app sheet.
 *
 * The executor produces the `DappApprovalResult` that gets handed
 * back to the WalletHandler / dapp-api dispatcher. It performs the
 * privileged operations (signing, sending, claiming) using the
 * unlocked wallet directly; there is no SW round-trip and no key
 * material crosses the function boundary.
 *
 * Inputs come through `ExecuteApprovalDeps` so the executor stays
 * decoupled from the popup's module-level singletons. That keeps it
 * unit-testable and means the desktop bridge composes the same deps
 * without forking the persistence layer.
 */

import {
  chainProviders,
  recentlySpentInputs,
  smirkBackendBinding,
  resolveFeeRateOrFallback,
  deriveNostrIdentityForOrigin,
  nostrKeySource,
  type SessionState,
  type UnlockedWallet,
} from '@smirk/core';
import { utxoProviderGeneration } from '@smirk/core/internal/wallet-authority';
import {
  signableMessageRefusal,
  websiteChallengeOriginRefusal,
  type ApprovalRequest,
  PAYMENT_STATUS_UNKNOWN,
  type ApprovalResult as DappApprovalResult,
  type SmirkAsset,
} from '@such-software/smirk-dapp-api';
import type { ApprovalApproval } from '@smirk/ui';
import {
  signMessageWithUnlocked,
  signNostrEventWith,
  deriveAppEncKeyWithUnlocked,
  openAppSealWithUnlocked,
  nostrCryptWith,
} from './signers';
import { resolveNostrIdentityForOrigin } from '../popup/nostr-vault';

/**
 * The popup-side dependencies the executor needs. We pass these in
 * rather than importing the popup's module singletons so the
 * executor can run from any callsite: extension approval window,
 * Tauri BrowseTab modal, future Capacitor approval sheet.
 */
export interface ExecuteApprovalDeps {
  wallet: UnlockedWallet;
  commitEffect?: () => Promise<void>;
  effectSignal?: AbortSignal;
  beforePaymentBroadcast?: () => Promise<void>;
  authorizeOperation(kind: 'send' | 'sign', wallet: UnlockedWallet, description: string): Promise<void>;
  assertOperationSession(wallet: UnlockedWallet): void;
  /** Idempotent WASM init. The approval window doesn't always go
   * through the unlock path (which does it eagerly), so we call
   * this on every approval to be sure. */
  ensureWasmInit: () => Promise<void>;
  /**
   * Unified send. We don't type the params strictly here so this
   * module stays decoupled from the popup-internal send-handler
   * shape; the caller passes their `send` function verbatim and the
   * approval-flow code reaches its argument shape locally.
   */
  send: (
    wallet: UnlockedWallet,
    params: {
      fromAssetId: SmirkAsset;
      amountAtomic: bigint;
      toAddress: string;
      feeRateSatPerVb: number;
      sweep: boolean;
      beforeBroadcast?: () => Promise<void>;
    },
    excludeInputs?: Set<string>,
    control?: undefined,
    beforeEffect?: Readonly<{commit():Promise<void>;signal:AbortSignal}>,
  ) => Promise<
    | {
        ok: true;
        txid: string;
        amountAtomic?: bigint;
        feeAtomic?: bigint;
        inputs?: string[];
        inputsTotalAtomic?: bigint;
      }
    | { ok: false; error: string; submissionUnknown?: true }
  >;
  claimPublicTip: (
    wallet: UnlockedWallet,
    userId: string,
    tipId: string,
    fragmentKey: string,
    restoreContext?: undefined,
    beforeEffect?: () => Promise<void>,
    documentScope?: Readonly<{signal:AbortSignal;current():void}>,
  ) => Promise<{ ok: boolean; txid?: string; error?: string }>;
  /** The cached sign-in for `fingerprint` at the backend `api` points at, or
   *  null. Never another backend's: the token would be presented to `api`. */
  readBootstrapCache: (
    fingerprint: string,
  ) => Promise<{ accessToken: string; bootstrap: { userId: string } } | null>;
  /**
   * Every backend the wallet holds an account at (see `backend-accounts.ts`).
   * The NIP-98 guard refuses sign-in tokens for each of them, not only for the
   * backend selected now.
   */
  knownBackends: () => Promise<readonly string[]>;
  api: {
    setAccessToken(token: string): void;
    getBaseUrl(): string;
    getBackendGeneration(): number;
    getWalletApiStyle(): string;
  };
  loadState: () => Promise<SessionState>;
  /** Return type is `unknown` because callers vary: popup's
   * `store.update` returns the new SessionState; the executor
   * doesn't read the return value. */
  updateState: (mutator: (s: SessionState) => void) => Promise<unknown>;
}

/**
 * A Smirk website sign-in challenge signs only for the website it names: the
 * server trades the signature for a full session, so a site that got another
 * site's challenge signed could sign in as the user. Checked here as well as
 * in the dapp handler, because every platform's approval runs through here.
 */
function refuseForeignWebsiteChallenge(message: string, requestingOrigin: string): void {
  const refusal = websiteChallengeOriginRefusal(message, requestingOrigin);
  if (refusal) throw new Error(refusal);
}

/**
 * Run the approval. Returns the result to pass back to the dapp-api
 * `ApprovalHandler`. Throws only on programmer errors (e.g., the
 * `approval.kind` and `request.kind` disagree); operational failures
 * are surfaced as `{success: false, error}` in the result.
 */
export async function executeApproval(
  request: ApprovalRequest,
  approval: ApprovalApproval,
  deps: ExecuteApprovalDeps,
): Promise<DappApprovalResult> {
  const utxo = request.kind === 'requestPayment' && (request.asset === 'btc' || request.asset === 'ltc')
    ? { asset: request.asset, provider: chainProviders.utxo(request.asset), generation: utxoProviderGeneration(chainProviders, request.asset) }
    : null;
  const binding = utxo && smirkBackendBinding(utxo.provider);
  if (utxo && (utxo.provider.asset !== utxo.asset || binding && (binding.asset !== utxo.asset || binding.client !== deps.api))) {
    throw Error('The payment provider does not match the selected asset or backend.');
  }
  const backendPayment = !!binding || request.kind === 'requestPayment' && (request.asset === 'wow' || request.asset === 'xmr');
  const effectBackend = deps.commitEffect || backendPayment
    ? { url: deps.api.getBaseUrl(), generation: deps.api.getBackendGeneration(), style: deps.api.getWalletApiStyle() }
    : null;
  const assertEffectScope = () => {
    deps.assertOperationSession(deps.wallet);
    if (utxo && (chainProviders.utxo(utxo.asset) !== utxo.provider || utxo.provider.asset !== utxo.asset
      || utxoProviderGeneration(chainProviders, utxo.asset) !== utxo.generation)) throw Error('Payment provider changed.');
    if (effectBackend && (deps.api.getBaseUrl() !== effectBackend.url
      || deps.api.getBackendGeneration() !== effectBackend.generation
      || deps.api.getWalletApiStyle() !== effectBackend.style)) throw Error('Backend changed.');
  };
  const commitEffect = async () => {
    assertEffectScope();
    await deps.commitEffect?.();
    assertEffectScope();
  };
  // A message to sign is a non-empty string, checked before anything else
  // (the password prompt included): the stored request is whatever JSON the
  // page sent, and only text is ever signed.
  if (request.kind === 'signMessage' || request.kind === 'signIn') {
    const unsignable = signableMessageRefusal(request.message);
    if (unsignable) throw new Error(unsignable);
  }
  // Payments and tip claims reach the same authorized handlers as the wallet.
  // Public connection/identity grants do not perform a private-key operation.
  if (approval.kind === 'signNostrEvent' && request.kind === 'signNostrEvent' && request.tier === 'money') {
    await deps.authorizeOperation('send', deps.wallet, `Approve ${request.origin.origin}'s payment signature`);

  } else if (['signMessage', 'signIn', 'signNostrEvent', 'appEncKey', 'appSealOpen', 'nostrCrypt'].includes(approval.kind)) {
    await deps.authorizeOperation('sign', deps.wallet, `Approve ${request.origin.origin}'s private-key request`);
  }
  await deps.ensureWasmInit();
  deps.assertOperationSession(deps.wallet);

  switch (approval.kind) {
    case 'connect': {
      await commitEffect();
      return {
        kind: 'connect',
        approved: true,
        // The UI's `ApprovalAsset` and dapp-api's `SmirkAsset` are
        // structurally identical ('btc' | 'ltc' | 'xmr' | 'wow' |
        // 'grin') but distinct nominal types. Cast at the boundary:
        // this is the standalone seam between the UI's approval
        // affordance and the dapp wire protocol.
        approvedAssets: approval.approvedAssets as unknown as SmirkAsset[],
      };
    }

    case 'signMessage': {
      if (request.kind !== 'signMessage') {
        throw new Error('Pending request kind mismatch (expected signMessage)');
      }
      refuseForeignWebsiteChallenge(request.message, request.origin.origin);
      await commitEffect();
      deps.assertOperationSession(deps.wallet);
      const result = signMessageWithUnlocked(
        deps.wallet,
        request.message,
        request.assets,
      );
      return { kind: 'signMessage', approved: true, result };
    }

    case 'signIn': {
      if (request.kind !== 'signIn') {
        throw new Error('Pending request kind mismatch (expected signIn)');
      }
      refuseForeignWebsiteChallenge(request.message, request.origin.origin);
      await commitEffect();
      deps.assertOperationSession(deps.wallet);
      const result = signMessageWithUnlocked(
        deps.wallet,
        request.message,
        request.requestedAssets,
      );
      return {
        kind: 'signIn',
        approved: true,
        approvedAssets: request.requestedAssets,
        result,
      };
    }

    case 'requestPayment': {
      if (request.kind !== 'requestPayment') {
        throw new Error(
          'Pending request kind mismatch (expected requestPayment)',
        );
      }
      const req = request;
      // Defense in depth: the wallet-handler boundary already rejects grin
      // in-page payments (UNSUPPORTED_ASSET), but never let a grin send
      // reach deps.send. A dapp-initiated grin send would write finalize
      // context into a SendWizard slot it never populates, so the returned
      // S2 could never finalize and would lock the user's inputs for ~7
      // days. Refuse here too rather than trust the upstream guard.
      if ((req.asset as SmirkAsset) === 'grin') {
        return {
          kind: 'requestPayment',
          approved: true,
          result: {
            success: false,
            error: 'Grin payments are not supported for in-page requests yet',
          },
        };
      }
      const sessionState = await deps.loadState();
      const excludeInputs = recentlySpentInputs(
        sessionState.pendingOutgoing ?? [],
        req.asset,
      );

      const assertPaymentScope = () => {
        assertEffectScope();
        if (deps.effectSignal?.aborted) throw Error('Payment document canceled.');
      };
      const signInRequired = 'Open Smirk once to sign in, then retry the payment.';
      const signInRefusal = { kind: 'requestPayment', approved: true, result: { success: false, error: signInRequired } } as const;
      const readSession = async () => {
        assertPaymentScope();
        return deps.readBootstrapCache(deps.wallet.fingerprint);
      };

      // The backend serves both the fee estimate and broadcast behind bearer auth.
      // A direct provider owns its own estimate and needs no wallet sign-in.
      let feeRateSatPerVb = 1;
      if (utxo) {
        if (binding) {
          const session = await readSession();
          assertPaymentScope();
          if (!session) return signInRefusal;
          deps.api.setAccessToken(session.accessToken);
        }
        assertPaymentScope();
        const tiers = await utxo.provider.estimateFee().catch(() => null);
        assertPaymentScope();
        const fee = tiers?.data?.model === 'rate-estimate' ? tiers.data : null;
        feeRateSatPerVb = resolveFeeRateOrFallback(fee?.normal);
      }

      const sendEffect = deps.commitEffect ? { commit: commitEffect, signal: deps.effectSignal! } : undefined;
      let signInExpired = false;
      if (backendPayment) {
        const cached = await readSession();
        assertPaymentScope();
        if (!cached) return signInRefusal;
        if (sendEffect) {
          // Desktop confirms in the send handler. Its document or cached session can
          // expire during that wait, so refresh after the document commits.
          sendEffect.commit = async () => {
            await commitEffect();
            const session = await readSession();
            assertPaymentScope();
            if (!session) {
              signInExpired = true;
              throw Error(signInRequired);
            }
            deps.api.setAccessToken(session.accessToken);
          };
        } else {
          deps.api.setAccessToken(cached.accessToken);
        }
      }

      let broadcastStarted = false;
      const beforeBroadcast = async () => {
        assertPaymentScope();
        await deps.beforePaymentBroadcast?.();
        assertPaymentScope();
        broadcastStarted = true;
      };
      const result: Awaited<ReturnType<ExecuteApprovalDeps['send']>> = await deps.send(
        deps.wallet,
        {
          fromAssetId: req.asset,
          amountAtomic: BigInt(req.amount),
          toAddress: req.address,
          feeRateSatPerVb,
          sweep: false,
          beforeBroadcast,
        },
        excludeInputs,
        undefined,
        sendEffect,
      ).catch(() => ({ ok: false as const, error: 'Payment could not be completed.' }));

      if (
        result.ok &&
        result.amountAtomic !== undefined &&
        result.feeAtomic !== undefined
      ) {
        const entry = {
          asset: req.asset,
          txHash: result.txid,
          amount: result.amountAtomic.toString(),
          fee: result.feeAtomic.toString(),
          recipient: req.address,
          submittedAt: Date.now(),
          ...(result.inputs && result.inputs.length > 0
            ? { inputs: result.inputs }
            : {}),
          ...(result.inputsTotalAtomic !== undefined
            ? { inputsTotal: result.inputsTotalAtomic.toString() }
            : {}),
        };
        await deps.updateState((s) => {
          // SessionState's pendingOutgoing is typed loosely at this
          // boundary; the executor doesn't reach into the schema.
          (s.pendingOutgoing as unknown as Array<unknown>).push(entry);
        }).catch(() => {
          // Broadcast already returned a txid. A local cache error cannot undo it.
          console.warn('[smirk] could not cache the submitted dapp payment');
        });
      }

      return {
        kind: 'requestPayment',
        approved: true,
        result: result.ok
          ? { success: true, txid: result.txid }
          : {
              success: false,
              error: broadcastStarted || result.submissionUnknown ? PAYMENT_STATUS_UNKNOWN : signInExpired ? signInRequired : result.error,
              ...(broadcastStarted || result.submissionUnknown ? { outcomeUnknown: true as const } : {}),
            },
      };
    }

    case 'claimPublicTip': {
      if (request.kind !== 'claimPublicTip') {
        throw new Error(
          'Pending request kind mismatch (expected claimPublicTip)',
        );
      }
      const req = request;
      // claimPublicTip orchestrates: getPublicSocialTip
      // (unauthenticated) → claimSocialTip (authenticated) → sweep.
      // The middle step needs the same access token the main popup
      // bootstrapped, otherwise the backend returns 401 and the user
      // sees a "Backend rejected claim" generic message.
      const backend = deps.api.getBaseUrl();
      const cached = await deps.readBootstrapCache(deps.wallet.fingerprint);
      if (!cached) {
        return {
          kind: 'claimPublicTip',
          approved: true,
          result: {
            success: false,
            error: 'Open Smirk once to sign in, then retry the claim.',
          },
        };
      }
      deps.assertOperationSession(deps.wallet);
      const outcome = await deps.claimPublicTip(
        deps.wallet,
        cached.bootstrap.userId,
        req.tipId,
        req.fragmentKey,
        undefined,
        async()=>{if(deps.api.getBaseUrl()!==backend)throw Error('Backend changed.');await commitEffect();deps.assertOperationSession(deps.wallet);if(deps.api.getBaseUrl()!==backend)throw Error('Backend changed.');deps.api.setAccessToken(cached.accessToken);},
        {signal:deps.effectSignal??new AbortController().signal,current(){deps.assertOperationSession(deps.wallet);if(deps.effectSignal?.aborted||deps.api.getBaseUrl()!==backend||effectBackend&&(deps.api.getBackendGeneration()!==effectBackend.generation||deps.api.getWalletApiStyle()!==effectBackend.style))throw Error('The payment document or backend changed.');}},
      );
      return {
        kind: 'claimPublicTip',
        approved: true,
        result: outcome.ok
          ? { success: true, txid: outcome.txid ?? '' }
          : { success: false, error: outcome.error ?? 'claim failed' },
      };
    }

    case 'nostrGrant': {
      if (approval.kind !== 'nostrGrant') {
        throw new Error('Pending approval kind mismatch (expected nostrGrant)');
      }
      // Resolve the identity the user chose to share with this origin: a per-origin
      // compartmentalized one, or their main (account-0) identity. Returned so the
      // handler persists it on OriginPermission.nostrPubkey; getNostrPublicKey +
      // signing then all act as this same identity.
      let nostrPubkey: string | undefined;
      if (approval.perOrigin) {
        // Derive from the scoped per-origin root during the unlock period.
        // Missing authority must never fall back to the user's main identity.
        const source = nostrKeySource(deps.wallet);
        if (!source) {
          throw new Error(
            'The wallet session has no key for this site. Unlock the wallet to continue.',
          );
        }
        nostrPubkey = deriveNostrIdentityForOrigin(
          source,
          request.origin.origin,
        ).pubkeyHex;
      } else {
        const id = await resolveNostrIdentityForOrigin(deps.wallet, request.origin.origin, undefined);
        nostrPubkey = id?.pubkeyHex;
      }
      await commitEffect();
      deps.assertOperationSession(deps.wallet);
      return { kind: 'nostrGrant', approved: true, ...(nostrPubkey ? { nostrPubkey } : {}) };
    }

    case 'signNostrEvent': {
      if (request.kind !== 'signNostrEvent') {
        throw new Error('Pending request kind mismatch (expected signNostrEvent)');
      }
      // Resolve WHICH identity this origin signs as (its granted nostrPubkey, or
      // the user's active identity when unset): account-0 / per-origin / vault.
      const identity = await resolveNostrIdentityForOrigin(
        deps.wallet,
        request.origin.origin,
        request.identityPubkey,
      );
      deps.assertOperationSession(deps.wallet);
      const backends=await deps.knownBackends();
      await commitEffect();
      deps.assertOperationSession(deps.wallet);
      const result = signNostrEventWith(identity, request.event, backends);
      // Forward a "remember for this session" grant (money-tier kinds are filtered
      // out downstream by the wallet-handler's mergeNostrSession).
      return {
        kind: 'signNostrEvent',
        approved: true,
        result,
        ...(approval.grantSession ? { grantSession: approval.grantSession } : {}),
      };
    }

    case 'appEncKey': {
      if (request.kind !== 'appEncKey') {
        throw new Error('Pending request kind mismatch (expected appEncKey)');
      }
      await commitEffect();
      deps.assertOperationSession(deps.wallet);
      const publicKey = deriveAppEncKeyWithUnlocked(
        deps.wallet,
        request.domainScope,
        request.context,
      );
      return { kind: 'appEncKey', approved: true, publicKey };
    }

    case 'appSealOpen': {
      if (request.kind !== 'appSealOpen') {
        throw new Error('Pending request kind mismatch (expected appSealOpen)');
      }
      await commitEffect();
      deps.assertOperationSession(deps.wallet);
      const plaintext = openAppSealWithUnlocked(
        deps.wallet,
        request.domainScope,
        request.sealed,
        request.context,
      );
      return { kind: 'appSealOpen', approved: true, plaintext };
    }

    case 'nostrCrypt': {
      if (request.kind !== 'nostrCrypt') {
        throw new Error('Pending request kind mismatch (expected nostrCrypt)');
      }
      const cryptIdentity = await resolveNostrIdentityForOrigin(
        deps.wallet,
        request.origin.origin,
        request.identityPubkey,
      );
      deps.assertOperationSession(deps.wallet);
      await commitEffect();
      deps.assertOperationSession(deps.wallet);
      const data = nostrCryptWith(
        cryptIdentity,
        request.op,
        request.scheme,
        request.peer,
        request.data,
      );
      return { kind: 'nostrCrypt', approved: true, data };
    }

    default: {
      // Exhaustiveness: if a new ApprovalApproval kind is added
      // upstream, TS will fail to narrow `_unreachable` to `never`.
      const _unreachable: never = approval;
      throw new Error(
        `executeApproval: unhandled approval kind: ${JSON.stringify(_unreachable)}`,
      );
    }
  }
}
