/**
 * Shared create/import flow. Server policy arrives through explicit host actions.
 * Import chooses retained scan history or permitted heights before password setup.
 * Recovery phrases remain in component memory and are never written by the UI.
 */

import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { OnboardingIntent } from '@smirk/core';
import { ImportRestore, ImportRestoreSummary, type ImportRestorePolicy } from './ImportRestore';
import { Button } from './Button';
import { BackendPicker, RestorePolicyNotice, type BackendProbeInfo, type BackendCurrent, type CommunityServer } from './BackendPicker';
import { copyText } from '../clipboard';

/**
 * One linked third-party social (Telegram, Discord, Matrix, …).
 * Mirrors `LinkedSocialAccount` from `@smirk/core` so we don't
 * import that here: keeps `@smirk/ui` API-free. Caller projects
 * the backend response into this shape.
 */
export interface ExistingSocial {
  /** Lowercase machine name: `'telegram'`, `'discord'`, `'matrix'`, … */
  readonly platform: string;
  /** Display handle to show next to the platform. */
  readonly username: string;
  /** Already-verified via the platform's bot/OAuth flow. */
  readonly verified: boolean;
}

/**
 * Backend-derived identity that survives a wallet import. Either
 * field may be empty; a non-empty `smirkName` OR non-empty
 * `linkedSocials` is enough to render the "Welcome back" panel.
 */
export interface ExistingIdentity {
  /** Reserved Smirk @handle, or omitted if none. */
  readonly smirkName?: string;
  /** Linked third-party socials, in display order. */
  readonly linkedSocials: readonly ExistingSocial[];
}

export interface OnboardingWizardProps {
  /** Generate a fresh BIP39 mnemonic. Caller wires `generateMnemonicPhrase` from `@smirk/core`. */
  generateMnemonic: (length: 12 | 24) => string;
  /**
   * When set, "create" hands off here instead of generating a phrase inline.
   *
   * Creating shows a phrase the user must copy somewhere safe, which usually
   * means leaving this window. A surface the browser destroys on blur (the
   * MV3 action popup) loses the phrase, and pressing create again mints a
   * DIFFERENT one, so a user can end up holding the recovery phrase for a
   * wallet that is not theirs. Import has no such hazard: the phrase already
   * exists and losing the screen costs only retyping, so import stays inline.
   */
  onRequestDurableSurface?: (() => void) | undefined;
  /** Validate a user-supplied mnemonic. Caller wires `isValidMnemonic` from `@smirk/core`. */
  isValidMnemonic: (mnemonic: string) => boolean;
  /**
   * Persist the wallet AND bootstrap (auth + token) so the optional
   * setup step has a JWT for backend calls. Caller wires this to
   * `walletKeystore.createWallet` + `bootstrapAuth`. May throw:
   * the wizard surfaces the error and lets the user retry the password.
   *
   * `gate` carries a registration-gate credential when the backend requires one
   * (the free path passes none). The payment method does NOT use `onComplete`
   * (it drives {@link OnboardingWizardProps.payment} instead).
   */
  onComplete: (
    mnemonic: string,
    password: string,
    gate?: { inviteCode?: string },
    intent?: OnboardingIntent,
  ) => Promise<void>;
  /**
   * Called once the user finishes (or skips) the post-create setup
   * step. Caller refreshes wallet state here to unmount the wizard
   * and reveal the main app. If omitted, the wizard renders the
   * "Wallet ready." status until the parent un-renders it.
   */
  onFullyDone?: () => Promise<void> | void;
  /**
   * Fired once, when the user leaves the welcome screen via Create or Import.
   *
   * This is the consent boundary. Merely opening the popup must not cause any
   * network activity, so the shell defers its `/capabilities` read until this
   * fires. See the `first-launch-exposure` e2e spec, which asserts a cold launch
   * contacts zero endpoints.
   */
  onBegin?: () => void;
  /**
   * Reserve a Smirk @handle. If omitted, the handle row in the
   * setup step doesn't render. The caller is expected to have a
   * valid auth token before the setup step runs (i.e., onComplete
   * also bootstraps). Should throw with a user-friendly message:
   * the wizard surfaces it inline and keeps the field editable.
   */
  reserveSmirkName?: (handle: string) => Promise<void>;
  /**
   * Identity the imported wallet already owns on the backend (Smirk
   * handle + linked third-party socials). Set when the caller's
   * `onComplete` resolves a prior identity, typical on import to a
   * fresh device. The setup step renders a "Welcome back" panel
   * summarising what carries over instead of the reserve-handle
   * prompt. Omit on create or when both lookups returned empty.
   *
   * `linkedSocials` is treated as opaque rows by the wizard: caller
   * passes whatever platforms the backend reports, including future
   * ones (Matrix, Bluesky, etc.) without a wizard update.
   */
  existingIdentity?: ExistingIdentity;
  /**
   * Persist the user's choice for `window.smirk` injection on
   * websites. If omitted, the privacy toggle in the setup step
   * doesn't render. Defaults to enabled when shown.
   */
  setInjectEnabled?: (enabled: boolean) => Promise<void>;
  /** Number of words to require during the verification step (create flow). Default 3. */
  verifyCount?: number;
  /**
   * URL the consumer serves the "doge mining" animated WebP from.
   * Drawn during the PoW solve in the submitting step. Falls back
   * to a bouncing 🐕 emoji when omitted, for hosts that don't ship
   * the asset (tests, Storybook).
   *
   * Why a URL prop rather than a bundled import: `@smirk/ui` stays
   * asset-free so themes / bundlers don't have to learn about a new
   * non-font asset. Each consumer (the extension, the Tauri desktop,
   * the Capacitor mobile build) maps it to its own runtime path.
   */
  dogeMiningImageUrl?: string;
  /**
   * Server selection before wallet creation or import. The host resolves its
   * durable selection without network activity and supplies the explicit
   * compatibility check and selection callbacks.
   */
  backendPicker?: {
    probe: (
      url: string,
    ) => Promise<{ ok: boolean; info?: BackendProbeInfo; error?: string }>;
    onUse: (info: BackendProbeInfo) => Promise<void>;
    current?: BackendCurrent;
    communityServers?: readonly CommunityServer[];
    selectionResolved?: boolean;
    selectionError?: string;
    onRetrySelection?: () => void;
    selectionLocked?: boolean;
    defaultUrl?: string;
  };
  /**
   * The active backend's registration policy (from `planRegistration` in
   * `@smirk/core`, projected to this plain shape so the wizard stays API-free).
   * Drives the gate router between the password step and register:
   * `free` proceeds straight through; `invite`/`payment` route to that step;
   * `choose` shows method buttons (`registration_mode: any`); `sequential`
   * collects every required gate in turn (`all` with 2+ gates). Absent ⇒ `free`.
   */
  registration?: OnboardingRegistration;
  /** Advertised policy from the explicitly selected server. No network work in the UI. */
  restorePolicy?: ImportRestorePolicy;
  /** Use wallet and signing terminology specific to the browser extension. */
  extensionWelcome?: boolean;
  desktopLinkAction?: ComponentChildren;
  /** Secondary actions shown only at the entry to the wizard. */
  welcomeFooter?: ComponentChildren;
  /**
   * Whether the backend's registration policy has actually been RESOLVED (a
   * successful capabilities read). When explicitly `false`, the wizard refuses to
   * proceed past the password step: it must NOT fall back to the `free` path and
   * commit a durable keystore on a gated backend whose gate it simply hasn't
   * learned yet; that bricks onboarding. Omitted/undefined preserves the
   * legacy behavior for hosts that don't gate on capabilities.
   */
  registrationResolved?: boolean;
  /** Pending reads and backoff are distinct from a completed failure. */
  registrationChecking?: boolean;
  /** Retry the selected server without submitting the password. */
  onRetryRegistration?: () => void;
  /**
   * Pay-to-register callbacks, required only when `registration` can reach the
   * payment method. `begin` creates the wallet (once) + mints an invoice bound to
   * its BTC key and returns the pay-to target; `poll` makes one register attempt
   * with a FRESH signature (the wizard loops it), resolving `'done'` on
   * settlement or `'pending'` while unpaid. `inviteCode` is threaded only for the
   * rare `sequential` (invite AND payment) config.
   */
  payment?: {
    begin: (
      mnemonic: string,
      password: string,
      inviteCode?: string,
      intent?: OnboardingIntent,
    ) => Promise<
      { payTo: string; amount: string; currency: string } | { alreadyRegistered: true }
    >;
    poll: (attempt: number, inviteCode?: string) => Promise<'pending' | 'done'>;
  };
  /**
   * Whether this seed is ALREADY registered on the active backend. A returning
   * wallet bypasses every gate server-side, so when this resolves true the wizard
   * skips the gate step entirely (a re-import has no invite code and needs no
   * payment). Only consulted when a gate is present. Failures are treated as
   * "new" (the gate applies); the backend is the safety net either way.
   */
  isReturningWallet?: (mnemonic: string) => Promise<boolean>;
  class?: string;
}

/** The active backend's registration branch, projected from `@smirk/core`'s
 *  `RegistrationPlan` (kept local so `@smirk/ui` imports no API types). */
export interface OnboardingRegistration {
  kind: 'free' | 'invite' | 'payment' | 'choose' | 'sequential';
  methods: Array<'invite' | 'payment'>;
  price?: string;
}

type Step =
  | { kind: 'welcome' }
  | { kind: 'backend-picker' }
  | { kind: 'show'; mnemonic: string }
  | { kind: 'verify'; mnemonic: string; indices: number[] }
  | { kind: 'import-warning' }
  | { kind: 'import' }
  | { kind: 'restore'; mnemonic: string }
  | { kind: 'password'; mnemonic: string; isImport: boolean }
  | { kind: 'choose-method'; mnemonic: string; password: string; isImport: boolean }
  | {
      kind: 'invite';
      mnemonic: string;
      password: string;
      isImport: boolean;
      /** sequential (`all` + both gates): collect invite, then go to payment. */
      thenPayment: boolean;
    }
  | {
      kind: 'payment';
      mnemonic: string;
      password: string;
      isImport: boolean;
      /** carried only for the sequential invite+payment config. */
      inviteCode?: string;
    }
  | { kind: 'submitting' }
  | { kind: 'setup' }
  | { kind: 'done' };

export function OnboardingWizard(props: OnboardingWizardProps) {
  const [step, setStep] = useState<Step>({ kind: 'welcome' });
  const [error, setError] = useState<string | null>(null);
  const [importIntent, setImportIntent] = useState<OnboardingIntent>({ kind: 'import', assets: { xmr: { kind: 'resume' }, wow: { kind: 'resume' }, grin: { kind: 'resume' } } });

  // `onBegin` fires the moment the user leaves the welcome screen, which is the
  // first point at which they have actually asked for anything. The shell uses
  // it to start work that would otherwise have to happen on mount, notably the
  // /capabilities read. Opening the popup is not consent, so nothing that
  // touches the network may run before this.
  const startCreate = (length: 12 | 24) => {
    if (props.backendPicker?.selectionResolved === false) return;
    // Divert before generating: a phrase that is never minted here cannot be
    // lost here. See `onRequestDurableSurface`.
    if (props.onRequestDurableSurface) {
      props.onRequestDurableSurface();
      return;
    }
    props.onBegin?.();
    setStep({ kind: 'show', mnemonic: props.generateMnemonic(length) });
  };
  const startImport = () => {
    if (props.backendPicker?.selectionResolved === false) return;
    props.onBegin?.();
    setStep({ kind: 'import-warning' });
  };
  const proceedToVerify = (mnemonic: string) => {
    const wordCount = mnemonic.trim().split(/\s+/).length;
    // 3/12 matches the industry middle of the road: Stack Wallet
    // does 1-2, Cake Wallet does 2-3, BlueWallet does 3-4. Going
    // higher catches a few more transposition mistakes but costs
    // real onboarding-completion rate, especially on mobile.
    // Override via the `verifyCount` prop if a wallet variant
    // genuinely needs a different number.
    const indices = pickRandomIndices(wordCount, props.verifyCount ?? 3);
    setStep({ kind: 'verify', mnemonic, indices });
  };
  const proceedToPassword = (mnemonic: string, isImport: boolean) =>
    setStep({ kind: 'password', mnemonic, isImport });

  // The setup step renders only when the caller wired at least one
  // post-create action. Old callers that didn't pass either callback
  // skip straight to 'done': no UI change for them.
  const hasSetupStep = Boolean(props.reserveSmirkName ?? props.setInjectEnabled);

  const finishSetup = async () => {
    setStep({ kind: 'done' });
    // Defer to the next tick so the "Wallet ready." status renders
    // briefly before the parent un-renders us: avoids a flash of
    // empty space if the parent refresh is synchronous.
    setTimeout(() => {
      void props.onFullyDone?.();
    }, 250);
  };

  /** Advance past a completed register to the setup step (or straight to done). */
  const finishAfterRegister = async () => {
    if (hasSetupStep) setStep({ kind: 'setup' });
    else await finishSetup();
  };

  /** Create + bootstrap (optionally with an invite gate), then advance. Register
   *  errors drop back to the password step. Not used for the payment method. */
  const runRegister = async (
    mnemonic: string,
    password: string,
    isImport: boolean,
    gate?: { inviteCode?: string },
  ) => {
    setStep({ kind: 'submitting' });
    setError(null);
    try {
      await props.onComplete(mnemonic, password, gate, isImport ? importIntent : { kind: 'create' });
      await finishAfterRegister();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create wallet');
      setStep({ kind: 'password', mnemonic, isImport });
    }
  };

  // Block import before collecting words. Create can finish backing up
  // locally while the host checks the server, but never register early.
  const policyNotice = props.registrationResolved === false ? (
    <ServerCheck checking={!!props.registrationChecking}
      url={props.backendPicker?.current?.url ?? props.backendPicker?.defaultUrl}
      retry={props.onRetryRegistration} />
  ) : null;

  // After the password, route by the backend's registration policy. Free (or an
  // absent policy) registers immediately; a gate routes to its step first.
  const handleSubmit = async (mnemonic: string, password: string, isImport: boolean) => {
    if (props.registrationResolved === false) return;
    const kind = props.registration?.kind ?? 'free';
    // A seed already registered on THIS backend bypasses gates server-side, so
    // skip the gate UI (a re-import has no invite / needs no payment). Only
    // costs a checkRestore round-trip on gated backends; free is unaffected.
    if (kind !== 'free' && props.isReturningWallet) {
      let known = false;
      try {
        known = await props.isReturningWallet(mnemonic);
      } catch {
        known = false;
      }
      if (known) {
        await runRegister(mnemonic, password, isImport);
        return;
      }
    }
    switch (kind) {
      case 'invite':
        setStep({ kind: 'invite', mnemonic, password, isImport, thenPayment: false });
        return;
      case 'payment':
        setStep({ kind: 'payment', mnemonic, password, isImport });
        return;
      case 'choose':
        setStep({ kind: 'choose-method', mnemonic, password, isImport });
        return;
      case 'sequential':
        // `all` with both gates: collect the invite, then pay.
        setStep({ kind: 'invite', mnemonic, password, isImport, thenPayment: true });
        return;
      default:
        await runRegister(mnemonic, password, isImport);
    }
  };

  return (
    <div
      class={props.class}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 16,
        padding: step.kind === 'show' || step.kind === 'import' ? '0 4px' : '8px 4px 16px',
        minHeight: 0,
      }}
    >
      {props.backendPicker && !['welcome', 'backend-picker', 'show', 'verify', 'import'].includes(step.kind) && (
        <WalletServerSummary
          selection={props.backendPicker}
          importing={step.kind === 'import-warning' || step.kind === 'restore' || (step.kind === 'password' && step.isImport)}
        />
      )}
      {step.kind === 'welcome' && (
        <Welcome
          desktopLinkAction={props.desktopLinkAction}
          extensionWelcome={props.extensionWelcome ?? false}
          canGenerateHere={!props.onRequestDurableSurface}
          onCreate={startCreate}
          onImport={startImport}
          {...(props.backendPicker
            ? { backendPicker: props.backendPicker, onChooseBackend: () => setStep({ kind: 'backend-picker' }) }
            : {})}
        />
      )}

      {step.kind === 'welcome' && props.welcomeFooter}

      {step.kind === 'backend-picker' && props.backendPicker && (
        <BackendPicker
          context="onboarding"
          {...(props.backendPicker.current ? { current: props.backendPicker.current } : {})}
          {...(props.backendPicker.defaultUrl
            ? { defaultUrl: props.backendPicker.defaultUrl }
            : {})}
          {...(props.backendPicker.communityServers ? { communityServers: props.backendPicker.communityServers } : {})}
          probe={props.backendPicker.probe}
          onUse={async (info) => {
            await props.backendPicker!.onUse(info);
            setStep({ kind: 'welcome' });
          }}
          onBack={() => setStep({ kind: 'welcome' })}
        />
      )}

      {step.kind === 'show' && (
        <ShowMnemonic
          mnemonic={step.mnemonic}
          onContinue={() => proceedToVerify(step.mnemonic)}
          onBack={() => setStep({ kind: 'welcome' })}
        />
      )}

      {step.kind === 'verify' && (
        <VerifyMnemonic
          mnemonic={step.mnemonic}
          indices={step.indices}
          onSuccess={() => proceedToPassword(step.mnemonic, false)}
          onBack={() => setStep({ kind: 'show', mnemonic: step.mnemonic })}
        />
      )}

      {step.kind === 'import-warning' && (
        <ImportWarning
          policyNotice={policyNotice}
          policy={props.restorePolicy}
          onContinue={() => setStep({ kind: 'import' })}
          onBack={() => setStep({ kind: 'welcome' })}
        />
      )}

      {step.kind === 'import' && (
        <ImportMnemonic
          isValidMnemonic={props.isValidMnemonic}
          onContinue={(mnemonic) => setStep({ kind: 'restore', mnemonic })}
          onBack={() => setStep({ kind: 'import-warning' })}
        />
      )}

      {step.kind === 'restore' && (
        <ImportRestore
          policy={props.restorePolicy}
          initial={importIntent}
          locked={!!props.backendPicker?.selectionLocked}
          onRetryPolicy={props.onRetryRegistration}
          onContinue={(intent) => { setImportIntent(intent); proceedToPassword(step.mnemonic, true); }}
          onBack={() => setStep({ kind: 'import' })}
        />
      )}

      {step.kind === 'password' && (
        <SetPassword
          policyNotice={policyNotice}
          {...(error ? { error } : {})}
          isImport={step.isImport}
          onSubmit={(pw) => void handleSubmit(step.mnemonic, pw, step.isImport)}
          onBack={() => setStep(step.isImport ? { kind: 'restore', mnemonic: step.mnemonic } : { kind: 'welcome' })}
        />
      )}

      {step.kind === 'choose-method' && (
        <ChooseMethod
          methods={props.registration?.methods ?? []}
          {...(props.registration?.price ? { price: props.registration.price } : {})}
          onInvite={() =>
            setStep({
              kind: 'invite',
              mnemonic: step.mnemonic,
              password: step.password,
              isImport: step.isImport,
              thenPayment: false,
            })
          }
          onPayment={() =>
            setStep({
              kind: 'payment',
              mnemonic: step.mnemonic,
              password: step.password,
              isImport: step.isImport,
            })
          }
          onBack={() => setStep({ kind: 'welcome' })}
        />
      )}

      {step.kind === 'invite' && (
        <InviteStep
          onSubmit={async (code) => {
            if (step.thenPayment) {
              // sequential: carry the code to the payment step; the register
              // (with both credentials) happens there.
              setStep({
                kind: 'payment',
                mnemonic: step.mnemonic,
                password: step.password,
                isImport: step.isImport,
                inviteCode: code,
              });
              return;
            }
            await runRegister(step.mnemonic, step.password, step.isImport, {
              inviteCode: code,
            });
          }}
          onBack={() => setStep({ kind: 'welcome' })}
        />
      )}

      {step.kind === 'payment' && props.payment && (
        <PaymentStep
          {...(props.registration?.price ? { price: props.registration.price } : {})}
          begin={() =>
            props.payment!.begin(step.mnemonic, step.password, step.inviteCode, step.isImport ? importIntent : { kind: 'create' })
          }
          poll={(attempt) => props.payment!.poll(attempt, step.inviteCode)}
          onDone={() => void finishAfterRegister()}
          onBack={() => setStep({ kind: 'welcome' })}
        />
      )}

      {step.kind === 'submitting' && (
        <PowSubmittingStatus
          {...(props.dogeMiningImageUrl
            ? { dogeImageUrl: props.dogeMiningImageUrl }
            : {})}
        />
      )}

      {step.kind === 'setup' && (
        <SmirkSetup
          {...(props.reserveSmirkName ? { reserveSmirkName: props.reserveSmirkName } : {})}
          {...(props.setInjectEnabled ? { setInjectEnabled: props.setInjectEnabled } : {})}
          {...(props.existingIdentity ? { existingIdentity: props.existingIdentity } : {})}
          onContinue={finishSetup}
        />
      )}

      {step.kind === 'done' && <FullPageStatus>Wallet ready.</FullPageStatus>}
    </div>
  );
}

// ============================================================================
// Step components
// ============================================================================

function PhraseSize({ value, onChange }: { value: 12 | 24; onChange: (length: 12 | 24) => void }) {
  return <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    gap: 8, fontSize: 15, fontWeight: 500 }}>
    Recovery phrase
    <select data-testid="phrase-size" value={value} onChange={e => onChange(e.currentTarget.value === '24' ? 24 : 12)}
      style={{ minHeight: 44, padding: '0 10px', font: 'inherit', color: 'var(--smirk-fg)',
        background: 'var(--smirk-bg-elevated)', border: '1px solid var(--smirk-border-strong, var(--smirk-border))', borderRadius: 8 }}>
      <option value="12">12 words</option>
      <option value="24">24 words</option>
    </select>
  </label>;
}

function Welcome({
  canGenerateHere,
  extensionWelcome,
  desktopLinkAction,
  onCreate,
  onImport,
  onChooseBackend,
  backendPicker,
}: {
  extensionWelcome: boolean;
  desktopLinkAction?: ComponentChildren;
  canGenerateHere: boolean;
  onCreate: (length: 12 | 24) => void;
  onImport: () => void;
  onChooseBackend?: () => void;
  backendPicker?: OnboardingWizardProps['backendPicker'];
}) {
  const [length, setLength] = useState<12 | 24>(12);
  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      textAlign: 'center',
      padding: extensionWelcome ? '4px' : '12px',
      gap: extensionWelcome ? 10 : 14,
    }}>
      <div>
        <h1 style={{ fontSize: 26, fontWeight: 700, margin: 0 }}>Welcome to Smirk</h1>
        {!extensionWelcome && <p style={{ fontSize: 13, opacity: 0.65, margin: '10px 0 0', lineHeight: 1.45 }}>
          Five chains. Tip by username.
          <br />
          Non-custodial. You hold the keys.
        </p>}
      </div>
      {backendPicker && (
        <div data-testid="onboarding-server-choice" style={{ width: '100%', textAlign: 'left', border: '1px solid var(--smirk-border)', borderRadius: 8, padding: 12, boxSizing: 'border-box' }}>
          {extensionWelcome ? (
            <>
              <details open={backendPicker.selectionError ? true : undefined}>
                <summary data-testid="onboarding-selected-server" style={{ fontSize: 12, cursor: 'pointer', lineHeight: 1.45 }}>
                  <WalletServerLabel selection={backendPicker} />
                </summary>
                <div style={{ marginTop: 10 }}>
                  <WalletServerActions selection={backendPicker} onChooseBackend={onChooseBackend} />
                </div>
              </details>
              <WalletServerSelectionError selection={backendPicker} />
            </>
          ) : (
            <>
              <WalletServerSummary selection={backendPicker} />
              <WalletServerActions selection={backendPicker} onChooseBackend={onChooseBackend} />
            </>
          )}
        </div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
        {canGenerateHere && <PhraseSize value={length} onChange={setLength} />}
        <Button onClick={() => onCreate(length)} testid="onboarding-create-btn" disabled={backendPicker?.selectionResolved === false}>
          {extensionWelcome ? 'Create separate wallet' : 'Create new wallet'}
        </Button>
        <Button variant="secondary" onClick={onImport} testid="onboarding-import-btn" disabled={backendPicker?.selectionResolved === false}>
          {extensionWelcome ? 'Import recovery phrase' : 'Import existing'}
        </Button>
        {extensionWelcome && <p style={{ margin: 0, fontSize: 12, lineHeight: 1.45, color: 'var(--smirk-fg-muted)' }}>
          Importing gives this browser keys to the same wallet.
        </p>}
        {desktopLinkAction}
      </div>
    </div>
  );
}

type BackendPicker = NonNullable<OnboardingWizardProps['backendPicker']>;

function WalletServerActions({ selection, onChooseBackend }: {
  selection: BackendPicker;
  onChooseBackend?: (() => void) | undefined;
}) {
  return <>
    <p style={{ fontSize: 12, lineHeight: 1.45, margin: '8px 0' }}>
      Use the default, a community server, or your own Smirk server.
    </p>
    {selection.selectionLocked && (
      <p data-testid="onboarding-server-locked" style={{ fontSize: 12, margin: '8px 0', color: 'var(--smirk-fg-muted)' }}>
        Keep this server while wallet setup or a registration payment is pending.
      </p>
    )}
    {onChooseBackend && (
      <Button variant="secondary" onClick={onChooseBackend} testid="onboarding-choose-backend" disabled={selection.selectionResolved === false || !!selection.selectionLocked}>
        Choose server
      </Button>
    )}
  </>;
}

function WalletServerLabel({ selection }: { selection: BackendPicker }) {
  const current = selection.current;
  const url = current?.url ?? selection.defaultUrl;
  const loading = selection.selectionResolved === false;
  return <>
    <strong>Wallet server{!loading && (current?.isDefault ?? !!selection.defaultUrl) ? ' (default)' : ''}</strong>
    <span style={{ display: 'block', overflowWrap: 'anywhere', color: 'var(--smirk-fg-muted)', marginTop: 3 }}>
      {loading ? (selection.selectionError ? 'Server selection unavailable.' : 'Loading server selection…') : url ?? 'Choose a server before continuing.'}
    </span>
  </>;
}

function WalletServerSelectionError({ selection }: { selection: BackendPicker }) {
  if (!selection.selectionError) return null;
  return (
    <div role="alert" data-testid="onboarding-server-error" style={{ marginTop: 8 }}>
      <p style={{ margin: '0 0 8px' }}>{selection.selectionError}</p>
      {selection.onRetrySelection && (
        <Button variant="secondary" testid="onboarding-server-retry" onClick={selection.onRetrySelection}>
          Retry saved server selection
        </Button>
      )}
    </div>
  );
}

function WalletServerSummary({ selection, importing = false }: { selection: BackendPicker; importing?: boolean }) {
  return (
    <div data-testid="onboarding-selected-server" style={{
      fontSize: 12, lineHeight: 1.45, textAlign: 'left', minWidth: 0,
      padding: '10px 12px', border: '1px solid var(--smirk-border)', borderRadius: 'var(--smirk-radius, 8px)',
    }}>
      <WalletServerLabel selection={selection} />
      <WalletServerSelectionError selection={selection} />
      {importing && <RestorePolicyNotice policy={selection.current?.restorePolicy} />}
    </div>
  );
}

/**
 * Reduce a mnemonic to exactly what belongs on a clipboard: the words,
 * single-spaced, nothing else.
 *
 * The seed screen renders every word beside its position number, so a
 * hand-dragged selection yields "01 abandon 02 ability …". That pastes into a
 * recovery field as a phrase that does not restore, and the user finds out
 * when they need it most. Every path that copies the phrase goes through here.
 */
export function formatMnemonicForClipboard(mnemonic: string): string {
  return mnemonic.trim().split(/\s+/).filter(Boolean).join(' ');
}

/** How long the copy confirmation stays up before reverting to the caveat. */
const COPY_FEEDBACK_MS = 2500;

function ShowMnemonic({
  mnemonic,
  onContinue,
  onBack,
}: {
  mnemonic: string;
  onContinue: () => void;
  onBack: () => void;
}) {
  // One source of truth for what is shown and what gets copied: the grid can
  // never drift from the phrase the clipboard receives.
  const phrase = formatMnemonicForClipboard(mnemonic);
  const words = phrase.split(' ');
  const [offset, setOffset] = useState(0);
  const more = words.length > offset + 12;
  const [acknowledged, setAcknowledged] = useState(false);
  const [copyState, setCopyState] = useState<
    { kind: 'idle' } | { kind: 'copied' } | { kind: 'error'; message: string }
  >({ kind: 'idle' });
  const copyResetRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The user can leave this screen (Back, or Continue) while the reset is
  // pending; stop it landing on an unmounted component.
  useEffect(
    () => () => {
      if (copyResetRef.current !== null) clearTimeout(copyResetRef.current);
    },
    [],
  );

  const copyPhrase = async () => {
    if (copyResetRef.current !== null) clearTimeout(copyResetRef.current);
    try {
      // `navigator.clipboard` is the one API available in all three hosts: the
      // popup (manifest has clipboardWrite) and the Tauri webview. A chrome.*
      // call would break desktop. It can also be undefined outright in an
      // insecure context, which throws in here and lands in the catch.
      await copyText(phrase);
      setCopyState({ kind: 'copied' });
      // Confirmation is transient: a permanent "Copied" would read as a promise
      // that the phrase is still sitting on the clipboard, which we can't make.
      copyResetRef.current = setTimeout(
        () => setCopyState({ kind: 'idle' }),
        COPY_FEEDBACK_MS,
      );
    } catch {
      // Never fail silently on a seed screen: tell the user the phrase did NOT
      // reach the clipboard, and point at the manual route that still works.
      setCopyState({
        kind: 'error',
        message:
          "Copy failed. Write down every word in order.",
      });
    }
  };

  const copyStatus =
    copyState.kind === 'copied'
      ? `Copied all ${words.length} words. Clear the clipboard after use.`
      : copyState.kind === 'error'
        ? copyState.message
        : 'Other apps can read the clipboard.';

  return (
    <div>
      <ScreenHeader compact title={words.length === 12 ? 'Your recovery phrase' : `Words ${offset + 1}–${offset + 12} of 24`}
        onBack={offset ? () => { setOffset(0); setAcknowledged(false); } : onBack} />
      <p style={{ ...bodyTextStyle, fontSize: 15, marginBottom: 10 }}>
        Keep all {words.length} words private. Anyone with them can spend your funds.
      </p>
      <ol
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gap: 6,
          padding: '6px 4px',
          background: 'var(--smirk-bg-sunken)',
          border: '1px solid var(--smirk-border)',
          borderRadius: 10,
          fontSize: 16,
          fontFamily: 'monospace',
          margin: '0 0 10px',
          listStyle: 'none',
          counterReset: 'word',
        }}
      >
        {words.slice(offset, offset + 12).map((w, i) => (
          <li
            key={offset + i}
            style={{
              display: 'flex',
              alignItems: 'baseline',
              gap: 5,
              padding: '2px 0',
            }}
          >
            <span
              style={{
                color: 'var(--smirk-fg-muted)',
                fontSize: 13,
                width: 20,
                textAlign: 'right',
                // Keep the position numbers out of a hand-dragged selection, so
                // manually copying the grid still yields words only. Matches the
                // import grid, which has always done this.
                userSelect: 'none',
              }}
            >
              {(offset + i + 1).toString().padStart(2, '0')}
            </span>
            <span style={{ overflowWrap: 'anywhere' }} data-testid={`onboarding-create-seed-word-${offset + i}`}>{w}</span>
          </li>
        ))}
      </ol>
      {more ? <Button onClick={() => setOffset(12)} testid="phrase-next">Show words 13–24</Button> : <>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
            margin: '0 0 4px',
          }}
        >
          <Button
            variant="secondary"
            fullWidth={false}
            onClick={() => void copyPhrase()}
            testid="onboarding-create-copy-seed"
          >
            {copyState.kind === 'copied' ? 'Copied' : `Copy all ${words.length}`}
          </Button>
          <span
            role="status"
            aria-live="polite"
            data-testid="onboarding-create-copy-seed-status"
            style={{
              flex: 1,
              minWidth: 110,
              fontSize: 14,
              lineHeight: 1.4,
              color: copyState.kind === 'error' ? 'var(--smirk-negative)' : 'inherit',
            }}
          >
            {copyStatus}
          </span>
        </div>
        <label
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 10,
            fontSize: 14,
            minHeight: 44,
            padding: '6px 0',
            boxSizing: 'border-box',
            opacity: 0.85,
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(e) => setAcknowledged((e.target as HTMLInputElement).checked)}
            style={{ marginTop: 2 }}
          />
          <span>I saved all {words.length} words in order.</span>
        </label>
        <Button
          disabled={!acknowledged}
          onClick={onContinue}
          testid="onboarding-create-backed-up-continue"
        >
          Continue
        </Button>
      </>}
    </div>
  );
}

function VerifyMnemonic({
  mnemonic,
  indices,
  onSuccess,
  onBack,
}: {
  mnemonic: string;
  indices: number[];
  onSuccess: () => void;
  onBack: () => void;
}) {
  const words = useMemo(() => mnemonic.trim().split(/\s+/), [mnemonic]);
  const [entries, setEntries] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = () => {
    for (const i of indices) {
      const expected = words[i];
      const got = (entries[i] ?? '').trim().toLowerCase();
      if (got !== expected) {
        setError(`Word #${i + 1} doesn't match.`);
        return;
      }
    }
    setError(null);
    onSuccess();
  };

  return (
    <div>
      <ScreenHeader title="Verify your phrase" onBack={onBack} />
      <p style={bodyTextStyle}>
        Type the requested words from your recovery phrase to confirm you wrote
        them down.
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 }}>
        {indices.map((i, idx) => (
          <label
            key={i}
            style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}
          >
            <span style={{ width: 72, opacity: 0.6 }}>Word #{i + 1}</span>
            <input
              type="text"
              autoComplete="off"
              autoCapitalize="off"
              autoFocus={idx === 0}
              spellcheck={false}
              value={entries[i] ?? ''}
              data-testid={`onboarding-verify-word-${i}`}
              onInput={e => {
                const value = e.currentTarget.value;
                setEntries(previous => ({ ...previous, [i]: value }));
              }}
              style={inputStyle}
            />
          </label>
        ))}
      </div>
      {error && <FieldError>{error}</FieldError>}
      <Button onClick={handleSubmit} testid="onboarding-create-continue">Continue</Button>
    </div>
  );
}

function ImportMnemonic({
  isValidMnemonic,
  onContinue,
  onBack,
}: {
  isValidMnemonic: (m: string) => boolean;
  onContinue: (m: string) => void;
  onBack: () => void;
}) {
  const [words, setWords] = useState<string[]>(() => Array(12).fill(''));
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const changeLength = (length: 12 | 24) => {
    // Never leave a valid but unintended prefix after shortening a phrase.
    setWords(Array(length).fill(''));
    setOffset(0);
    setError(null);
  };
  const setWordAt = (idx: number, value: string) => {
    setWords(prev => prev.map((word, i) => i === idx ? value : word));
    setError(null);
  };

  const handlePaste = (idx: number, e: ClipboardEvent) => {
    const tokens = e.clipboardData?.getData('text').trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!tokens || tokens.length <= 1) return;
    e.preventDefault();
    setError(null);
    if (tokens.length === 24 || (tokens.length === 12 && words.length === 12)) {
      setWords(tokens);
      setOffset(0);
    } else if (tokens.length <= 12 && idx + tokens.length <= offset + 12) {
      const next = words.slice();
      next.splice(idx, tokens.length, ...tokens);
      setWords(next);
    } else {
      setError('Paste all 12 or 24 words, or enter one word per box.');
    }
  };

  const handleKey = (idx: number, e: KeyboardEvent) => {
    if (e.key === ' ' && (e.target as HTMLInputElement).value.trim() !== '') {
      e.preventDefault();
      inputRefs.current[idx + 1]?.focus();
    }
  };

  const handleSubmit = () => {
    const phrase = words.map((w) => w.trim().toLowerCase()).filter(Boolean).join(' ');
    if (words.slice(offset, offset + 12).some(w => !/^[a-z]+$/i.test(w.trim()))) {
      setError('Enter one English word in each box.');
      return;
    }
    if (offset + 12 < words.length) {
      setOffset(12);
      setError(null);
      return;
    }
    if (!isValidMnemonic(phrase)) {
      setError('Not a valid BIP39 phrase. Check spelling and word order.');
      return;
    }
    setError(null);
    onContinue(phrase);
  };

  return (
    <div>
      <ScreenHeader compact title={words.length === 12 ? 'Import recovery phrase' : `Words ${offset + 1}–${offset + 12} of 24`}
        onBack={offset ? () => { setOffset(0); setError(null); } : onBack} />
      {offset === 0 && <PhraseSize value={words.length === 24 ? 24 : 12} onChange={changeLength} />}
      <p style={{ ...bodyTextStyle, fontSize: 14, margin: '4px 0 6px' }}>
        {offset ? 'Check the last 12 words.' : 'Type or paste all the words.'}
      </p>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gap: 4,
          marginBottom: 10,
        }}
      >
        {words.map((w, i) => i < offset || i >= offset + 12 ? null : (
          <div
            key={i}
            class="smirk-mnemonic-cell"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              background: 'var(--smirk-bg-elevated)',
              border: '1px solid var(--smirk-border)',
              borderRadius: 8,
              padding: '0 6px', minWidth: 0,
              transition: 'border-color 120ms ease, background 120ms ease',
            }}
          >
            <span
              style={{
                color: 'var(--smirk-fg-muted)',
                fontSize: 13,
                minWidth: 18,
                textAlign: 'right',
                fontFamily: 'monospace',
                userSelect: 'none',
              }}
            >
              {(i + 1).toString().padStart(2, '0')}
            </span>
            <input
              ref={(el) => {
                inputRefs.current[i] = el;
              }}
              type="text"
              aria-label={`Word ${i + 1}`}
              value={w}
              data-testid={`onboarding-import-word-${i}`}
              onInput={(e) => setWordAt(i, (e.target as HTMLInputElement).value)}
              onPaste={(e) => handlePaste(i, e as ClipboardEvent)}
              onKeyDown={(e) => handleKey(i, e as KeyboardEvent)}
              autoComplete="off"
              autoCapitalize="off"
              spellcheck={false}
              style={{
                flex: 1,
                background: 'transparent',
                border: 'none',
                color: 'inherit',
                fontFamily: 'monospace',
                fontSize: 16, minHeight: 44, boxSizing: 'border-box',
                padding: '2px 0',
                width: '100%',
                minWidth: 0,
              }}
            />
          </div>
        ))}
      </div>

      {error && <FieldError>{error}</FieldError>}
      <Button onClick={handleSubmit} testid="onboarding-import-continue">
        {words.length === 24 && !offset ? 'Check words 13–24' : 'Continue'}
      </Button>
    </div>
  );
}

function ServerCheck({ checking, url, retry }: {
  checking: boolean;
  url: string | undefined;
  retry: (() => void) | undefined;
}) {
  let server = 'the selected server';
  if (url) {
    try { server = new URL(url).host || server; } catch { /* Never echo an invalid URL. */ }
  }
  return <div data-testid="onboarding-policy" style={{ overflowWrap: 'anywhere' }}>
    <p role={checking ? 'status' : 'alert'} style={{ ...bodyTextStyle, marginBottom: 12 }}>
      {checking ? `Checking sign-up requirements on ${server}…`
        : `Couldn’t verify sign-up requirements on ${server}. Check your connection and retry.`}
    </p>
    {!checking && retry && <Button testid="onboarding-retry-policy" onClick={retry}>Retry server check</Button>}
  </div>;
}

function SetPassword({
  policyNotice,
  onSubmit,
  onBack,
  error,
  isImport,
}: {
  policyNotice: ComponentChildren;
  onSubmit: (password: string) => void;
  onBack: () => void;
  error?: string;
  isImport: boolean;
}) {
  const [pw1, setPw1] = useState('');
  const [pw2, setPw2] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const minLen = 8;
  const handleSubmit = () => {
    if (policyNotice) return;
    if (pw1.length < minLen) {
      setLocalError(`Password must be at least ${minLen} characters.`);
      return;
    }
    if (pw1 !== pw2) {
      setLocalError("Passwords don't match.");
      return;
    }
    setLocalError(null);
    onSubmit(pw1);
  };

  return (
    <div>
      <ScreenHeader title="Set a password" onBack={onBack} />
      <p style={bodyTextStyle}>
        Encrypts your wallet on this device. If you forget this password,
        you will need your recovery phrase to import the wallet again.
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16 }}>
        <input
          type="password"
          placeholder="Password"
          autoFocus
          value={pw1}
          data-testid="onboarding-password-input"
          onInput={(e) => setPw1((e.target as HTMLInputElement).value)}
          style={inputStyle}
        />
        <input
          type="password"
          placeholder="Confirm password"
          value={pw2}
          data-testid="onboarding-password-confirm-input"
          onInput={(e) => setPw2((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if ((e as KeyboardEvent).key === 'Enter') handleSubmit();
          }}
          style={inputStyle}
        />
      </div>
      {(localError || error) && <FieldError>{localError ?? error}</FieldError>}
      {policyNotice ?? <Button onClick={handleSubmit} testid="onboarding-set-password-submit">{isImport ? 'Import wallet' : 'Create wallet'}</Button>}
    </div>
  );
}

function ImportWarning({
  policyNotice,
  policy,
  onContinue,
  onBack,
}: {
  policyNotice: ComponentChildren;
  policy: ImportRestorePolicy | undefined;
  onContinue: () => void;
  onBack: () => void;
}) {
  return (
    <div>
      <ScreenHeader title="Before you import" onBack={onBack} />
      <p style={{ ...bodyTextStyle, margin: '0 0 12px' }}>
        Use 12 or 24 English BIP39 words without an extra passphrase.
      </p>
      <div style={{
        padding: '12px 14px', marginBottom: 12, borderRadius: 'var(--smirk-radius, 8px)',
        border: '1px solid var(--smirk-border)', background: 'var(--smirk-bg-elevated)',
      }}>
        {policyNotice ?? <ImportRestoreSummary policy={policy} />}
      </div>
      <details style={{ marginBottom: 16, fontSize: 12, lineHeight: 1.5, color: 'var(--smirk-fg-muted)' }}>
        <summary style={{ cursor: 'pointer' }}>Importing from another wallet</summary>
        <p style={{ margin: '8px 0 0' }}>
          For Ethereum, check the first address. Extra accounts and imported keys are separate. Native Monero and Wownero seeds use different formats. Wallets can also derive
          different addresses from the same phrase. Check your original receive address
          and make sure the scan covers when you first received funds.
        </p>
      </details>
      {!policyNotice && <Button onClick={onContinue} testid="onboarding-import-warning-continue">Continue</Button>}
    </div>
  );
}

function SmirkSetup({
  reserveSmirkName,
  setInjectEnabled,
  existingIdentity,
  onContinue,
}: {
  reserveSmirkName?: (handle: string) => Promise<void>;
  setInjectEnabled?: (enabled: boolean) => Promise<void>;
  existingIdentity?: ExistingIdentity;
  onContinue: () => Promise<void> | void;
}) {
  const hasExistingIdentity = Boolean(
    existingIdentity?.smirkName || (existingIdentity?.linkedSocials?.length ?? 0) > 0,
  );
  const [handle, setHandle] = useState('');
  const [handleStatus, setHandleStatus] = useState<
    | { kind: 'idle' }
    | { kind: 'submitting' }
    | { kind: 'reserved'; handle: string }
    | { kind: 'error'; message: string }
  >({ kind: 'idle' });
  // Default ON to match the inject-policy default (closes the
  // fingerprinting issue's short-term ask while preserving dapp
  // interop out of the box; see background/dapp/inject-policy.ts).
  const [injectEnabled, setInjectEnabledState] = useState(true);

  // Client-side handle validation mirrors the backend rules
  // (3-32 chars, lowercase alphanumerics + underscores) so the user
  // gets immediate feedback before the network round-trip.
  const handleNormalized = handle.trim().toLowerCase().replace(/^@/, '');
  const handleValid =
    handleNormalized.length >= 3 &&
    handleNormalized.length <= 32 &&
    /^[a-z0-9_]+$/.test(handleNormalized);
  const showHandleHint =
    handle.length > 0 && !handleValid && handleStatus.kind !== 'submitting';

  const submitHandle = async () => {
    if (!reserveSmirkName || !handleValid) return;
    setHandleStatus({ kind: 'submitting' });
    try {
      await reserveSmirkName(handleNormalized);
      setHandleStatus({ kind: 'reserved', handle: handleNormalized });
    } catch (e) {
      setHandleStatus({
        kind: 'error',
        message: e instanceof Error ? e.message : 'Could not reserve that name',
      });
    }
  };

  const submitAndContinue = async () => {
    // Always persist the inject choice (default ON unchanged is
    // still a write: keeps the storage value in sync with what
    // the user just saw).
    if (setInjectEnabled) {
      try {
        await setInjectEnabled(injectEnabled);
      } catch (e) {
        console.warn('[onboarding] setInjectEnabled failed', e);
      }
    }
    await onContinue();
  };

  return (
    <div>
      <h2 style={{ fontSize: 18, fontWeight: 700, margin: '4px 0 6px' }}>
        Set up Smirk
      </h2>
      <p style={bodyTextStyle}>
        Two quick choices. Both are optional and changeable in
        Settings later.
      </p>

      {hasExistingIdentity ? (
        <WelcomeBackPanel identity={existingIdentity!} />
      ) : reserveSmirkName && (
        <section
          style={{
            background: 'var(--smirk-bg-sunken, rgba(255,255,255,0.03))',
            border: '1px solid var(--smirk-border, rgba(255,255,255,0.08))',
            borderRadius: 10,
            padding: 14,
            marginBottom: 12,
          }}
        >
          <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 4px' }}>
            Reserve your @handle
          </h3>
          <p style={{ ...bodyTextStyle, margin: '0 0 10px', fontSize: 12 }}>
            Let people tip you by name from smirk.cash and (soon)
            Telegram + Discord. Skip and pick one later if you're
            not ready.
          </p>
          <div style={{ display: 'flex', gap: 8 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                flex: 1,
                background: 'var(--smirk-bg-elevated)',
                border: '1px solid var(--smirk-border)',
                borderRadius: 8,
                padding: '0 10px',
                minWidth: 0,
              }}
            >
              <span style={{ opacity: 0.45, fontSize: 14 }}>@</span>
              <input
                type="text"
                placeholder="your_handle"
                value={handle}
                disabled={
                  handleStatus.kind === 'submitting' ||
                  handleStatus.kind === 'reserved'
                }
                autoComplete="off"
                autoCapitalize="off"
                spellcheck={false}
                onInput={(e) => {
                  setHandle((e.target as HTMLInputElement).value);
                  if (handleStatus.kind === 'error') {
                    setHandleStatus({ kind: 'idle' });
                  }
                }}
                onKeyDown={(e) => {
                  if ((e as KeyboardEvent).key === 'Enter') void submitHandle();
                }}
                style={{
                  flex: 1,
                  background: 'transparent',
                  border: 'none',
                    color: 'inherit',
                  fontFamily: 'monospace',
                  fontSize: 13,
                  padding: '6px 4px',
                  minWidth: 0,
                }}
              />
            </div>
            <Button
              fullWidth={false}
              disabled={
                !handleValid ||
                handleStatus.kind === 'submitting' ||
                handleStatus.kind === 'reserved'
              }
              onClick={() => void submitHandle()}
            >
              {handleStatus.kind === 'submitting'
                ? 'Reserving…'
                : handleStatus.kind === 'reserved'
                  ? 'Reserved'
                  : 'Reserve'}
            </Button>
          </div>
          {showHandleHint && (
            <FieldError>
              3-32 characters, lowercase letters / digits / underscore only.
            </FieldError>
          )}
          {handleStatus.kind === 'error' && (
            <FieldError>{handleStatus.message}</FieldError>
          )}
          {handleStatus.kind === 'reserved' && (
            <p
              style={{
                fontSize: 12,
                color: 'var(--smirk-positive, #4ade80)',
                margin: '8px 0 0',
              }}
            >
              ✓ @{handleStatus.handle} reserved.
            </p>
          )}
        </section>
      )}

      {setInjectEnabled && (
        <section
          style={{
            background: 'var(--smirk-bg-sunken, rgba(255,255,255,0.03))',
            border: '1px solid var(--smirk-border, rgba(255,255,255,0.08))',
            borderRadius: 10,
            padding: 14,
            marginBottom: 16,
          }}
        >
          <label
            style={{
              display: 'flex',
              alignItems: 'flex-start',
              gap: 10,
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={injectEnabled}
              onChange={(e) =>
                setInjectEnabledState((e.target as HTMLInputElement).checked)
              }
              style={{ marginTop: 2 }}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>
                Enable Smirk on websites
              </div>
              <p
                style={{
                  fontSize: 12,
                  opacity: 0.65,
                  margin: '4px 0 0',
                  lineHeight: 1.4,
                }}
              >
                Lets sites like smirk.cash detect the wallet so you
                can connect, sign in, and tip. Trade-off: every page
                can detect Smirk is installed. Reversible in Settings.
              </p>
            </div>
          </label>
        </section>
      )}

      <Button onClick={() => void submitAndContinue()} testid="onboarding-setup-finish-btn">
        {handleStatus.kind === 'reserved' || hasExistingIdentity
          ? 'Continue'
          : 'Skip for now'}
      </Button>
    </div>
  );
}

/**
 * "Welcome back" panel shown on import when the backend reports the
 * wallet already owns a Smirk handle and/or has linked socials. Three
 * shapes:
 *  - Smirk handle only
 *  - Linked socials only (no Smirk handle reserved)
 *  - Both
 *
 * The linked-socials list is rendered generically: one row per
 * platform with a small platform-tag and the username. No per-
 * platform special-casing: adding a new platform (Matrix, Bluesky,
 * etc.) is a backend ship with zero UI changes here.
 */
function WelcomeBackPanel({ identity }: { identity: ExistingIdentity }) {
  const { smirkName, linkedSocials } = identity;
  const hasSmirk = Boolean(smirkName);
  const hasSocials = linkedSocials.length > 0;

  const headline = hasSmirk
    ? `Welcome back, @${smirkName}`
    : 'Welcome back';
  const subhead = hasSmirk
    ? 'Your handle is already reserved. You can rename it any time from Settings.'
    : 'These platforms are linked to this wallet. Manage them any time from Settings.';

  return (
    <section
      style={{
        background: 'var(--smirk-bg-sunken, rgba(255,255,255,0.03))',
        border: '1px solid var(--smirk-border, rgba(255,255,255,0.08))',
        borderRadius: 10,
        padding: 14,
        marginBottom: 12,
      }}
    >
      <h3 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 4px' }}>
        {headline}
      </h3>
      <p style={{ ...bodyTextStyle, margin: 0, fontSize: 12 }}>
        {subhead}
      </p>

      {hasSocials && (
        <ul
          style={{
            margin: '10px 0 0',
            padding: 0,
            listStyle: 'none',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          {linkedSocials.map((s) => (
            <LinkedSocialRow
              key={`${s.platform}:${s.username}`}
              social={s}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function LinkedSocialRow({ social }: { social: ExistingSocial }) {
  // Show the platform name in title-case, the username, and a small
  // verified/pending badge. No platform-specific glyphs: the wallet
  // doesn't bundle social-network logos and the row stays compact.
  const label =
    social.platform.length > 0
      ? social.platform[0]!.toUpperCase() + social.platform.slice(1)
      : 'Platform';
  return (
    <li
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        fontSize: 12,
        padding: '6px 8px',
        background: 'var(--smirk-bg-sunken)',
        border: '1px solid var(--smirk-border)',
        borderRadius: 6,
      }}
    >
      <span
        style={{
          fontSize: 10,
          fontWeight: 600,
          textTransform: 'uppercase',
          letterSpacing: '0.04em',
          opacity: 0.6,
          minWidth: 56,
        }}
      >
        {label}
      </span>
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {social.username}
      </span>
      <span
        style={{
          fontSize: 10,
          padding: '2px 6px',
          borderRadius: 4,
          background: social.verified
            ? 'rgba(34, 197, 94, 0.12)'
            : 'rgba(245, 158, 11, 0.12)',
          color: social.verified
            ? 'var(--smirk-positive, #22c55e)'
            : 'var(--smirk-warning, #f59e0b)',
          fontWeight: 600,
        }}
      >
        {social.verified ? 'Verified' : 'Pending'}
      </span>
    </li>
  );
}

// ============================================================================
// Registration gates (invite / pay-to-register / method chooser)
// ============================================================================

const errorBoxStyle = {
  background: 'var(--smirk-bg-elevated)',
  border: '1px solid var(--smirk-negative)',
  color: 'var(--smirk-negative, #ef4444)',
  padding: '10px 12px',
  borderRadius: 8,
  fontSize: 13,
  margin: '10px 0',
} as const;

/** `any`-mode chooser: the backend accepts more than one registration method. */
function ChooseMethod({
  methods,
  price,
  onInvite,
  onPayment,
  onBack,
}: {
  methods: Array<'invite' | 'payment'>;
  price?: string;
  onInvite: () => void;
  onPayment: () => void;
  onBack: () => void;
}) {
  return (
    <div data-testid="onboarding-choose-method">
      <ScreenHeader title="How do you want to register?" onBack={onBack} />
      <p style={bodyTextStyle}>
        This backend accepts more than one way to register a new wallet. Pick one.
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {methods.includes('invite') && (
          <Button
            variant="secondary"
            testid="onboarding-reg-method-invite"
            onClick={onInvite}
          >
            I have an invite code
          </Button>
        )}
        {methods.includes('payment') && (
          <Button
            variant="secondary"
            testid="onboarding-reg-method-payment"
            onClick={onPayment}
          >
            {price ? `Pay to register (${price})` : 'Pay to register'}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Invite-code entry. Owns its submit + inline error so a bad code stays here. */
function InviteStep({
  onSubmit,
  onBack,
}: {
  onSubmit: (code: string) => Promise<void>;
  onBack: () => void;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    const c = code.trim();
    if (!c || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await onSubmit(c);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Invalid or already-used invite code.');
      setBusy(false);
    }
  };
  return (
    <div data-testid="onboarding-invite-step">
      <ScreenHeader title="Enter your invite code" onBack={onBack} />
      <p style={bodyTextStyle}>
        This backend requires an invite code to register a new wallet. Codes are
        issued by the instance operator.
      </p>
      <input
        data-testid="onboarding-invite-input"
        value={code}
        placeholder="Invite code"
        autoFocus
        autocomplete="off"
        onInput={(e) => setCode((e.target as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void submit();
        }}
        style={inputStyle}
      />
      {err && <div style={errorBoxStyle}>{err}</div>}
      <div style={{ marginTop: 12 }}>
        <Button
          variant="primary"
          testid="onboarding-invite-submit"
          disabled={!code.trim() || busy}
          onClick={() => void submit()}
        >
          {busy ? 'Checking…' : 'Continue'}
        </Button>
      </div>
    </div>
  );
}

/**
 * Watch a minted invoice until the backend reads it as settled.
 *
 * Extracted from `PaymentStep` so the retry policy is testable without a DOM:
 * the behaviour that matters here is what happens on a FAILED poll, and that
 * was previously unreachable from a test.
 *
 * Once the pay-to target is on screen the user may already have sent funds, so
 * this must not stop for anything short of settlement. It formerly shared one
 * try/catch with the mint step, so a single rejected poll ended the watch for
 * good while the component's `started` ref blocked any restart: money arrived
 * and nothing was listening. Over a wait measured in minutes a dropped
 * connection is the expected case, not the exceptional one.
 */
export async function watchForSettlement(opts: {
  poll: (attempt: number) => Promise<'pending' | 'done'>;
  onWarning: (message: string | null) => void;
  sleep: (ms: number) => Promise<void>;
  cancelled: () => boolean;
}): Promise<'done' | 'cancelled'> {
  const { poll, onWarning, sleep, cancelled } = opts;
  let attempt = 0;
  let consecutiveFailures = 0;
  while (!cancelled()) {
    let r: 'pending' | 'done';
    try {
      r = await poll(attempt++);
      consecutiveFailures = 0;
      onWarning(null);
    } catch {
      if (cancelled()) return 'cancelled';
      consecutiveFailures++;
      // Say so after a couple of misses rather than the first, which is usually
      // a blip that resolves before the user could finish reading the note.
      if (consecutiveFailures >= 2) {
        onWarning(
          "Having trouble reaching the backend. Still watching for your payment; you don't need to send it again.",
        );
      }
      // Back off to 30s so a long outage is not hammered, then keep going.
      await sleep(Math.min(POLL_INTERVAL_MS * consecutiveFailures, 30_000));
      continue;
    }
    if (cancelled()) return 'cancelled';
    if (r === 'done') return 'done';
    await sleep(POLL_INTERVAL_MS);
  }
  return 'cancelled';
}

/** Gap between settlement checks while the backend is answering normally. */
const POLL_INTERVAL_MS = 6000;

/** Pay-to-register: mint an invoice, show the pay-to target, and poll until the
 *  backend reads it as settled (each poll is a fresh register attempt). */
function PaymentStep({
  price,
  begin,
  poll,
  onDone,
  onBack,
}: {
  price?: string;
  begin: () => Promise<
    { payTo: string; amount: string; currency: string } | { alreadyRegistered: true }
  >;
  poll: (attempt: number) => Promise<'pending' | 'done'>;
  onDone: () => void;
  onBack: () => void;
}) {
  const [invoice, setInvoice] = useState<{
    payTo: string;
    amount: string;
    currency: string;
  } | null>(null);
  const [status, setStatus] = useState<'minting' | 'waiting' | 'settled' | 'error'>(
    'minting',
  );
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // Non-fatal: the watch is still running. Distinct from `err`, which ends it.
  const [pollWarning, setPollWarning] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    // Mint once; a remount must not mint a second invoice.
    if (started.current) return;
    started.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const inv = await begin();
        if (cancelled) return;
        // Returning wallet: the backend bypassed the gate and `begin` already
        // completed registration; finish without showing a pay screen.
        if ('alreadyRegistered' in inv) {
          setStatus('settled');
          onDone();
          return;
        }
        setInvoice(inv);
        setStatus('waiting');
        const outcome = await watchForSettlement({
          poll,
          onWarning: setPollWarning,
          sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
          cancelled: () => cancelled,
        });
        if (outcome === 'cancelled') return;
        setStatus('settled');
        onDone();
        return;
      } catch (e) {
        // Reachable only for a `begin` failure: no invoice was ever shown, so
        // there is no payment in flight and stopping is the honest outcome.
        if (cancelled) return;
        setErr(e instanceof Error ? e.message : 'Payment failed. Please try again.');
        setStatus('error');
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isUrl = !!invoice && /^https?:\/\//i.test(invoice.payTo);
  const copy = async () => {
    if (!invoice) return;
    try {
      await copyText(invoice.payTo);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the text is selectable regardless */
    }
  };

  return (
    <div data-testid="onboarding-payment-step">
      <ScreenHeader title="Registration payment" onBack={onBack} />
      <p style={bodyTextStyle}>
        Registering a new wallet on this backend costs {price ?? 'a fee'}. Send the
        exact amount to the address below, or open the checkout link. Registration
        completes automatically once payment confirms.
      </p>

      {status === 'minting' && (
        <p data-testid="onboarding-payment-status" style={{ fontSize: 13, opacity: 0.75 }}>
          Preparing your invoice…
        </p>
      )}

      {invoice && (
        <>
          <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 4 }}>Pay to</div>
          <div
            data-testid="onboarding-payment-address"
            style={{
              fontFamily: 'monospace',
              fontSize: 12,
              wordBreak: 'break-all',
              padding: '10px 12px',
              background: 'var(--smirk-bg-elevated)',
              border: '1px solid var(--smirk-border)',
              borderRadius: 8,
            }}
          >
            {invoice.payTo}
          </div>
          <div
            data-testid="onboarding-payment-amount"
            style={{ fontSize: 13, margin: '8px 0' }}
          >
            {invoice.amount} {invoice.currency}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button variant="secondary" testid="onboarding-payment-copy" onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy'}
            </Button>
            {isUrl && (
              <a
                href={invoice.payTo}
                target="_blank"
                rel="noreferrer"
                data-testid="onboarding-payment-open"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  padding: '10px 14px',
                  borderRadius: 8,
                  border: '1px solid var(--smirk-border)',
                  fontSize: 13,
                  textDecoration: 'none',
                  color: 'inherit',
                }}
              >
                Open checkout
              </a>
            )}
          </div>
        </>
      )}

      {status === 'waiting' && (
        <p
          data-testid="onboarding-payment-status"
          style={{ fontSize: 13, opacity: 0.75, marginTop: 14 }}
        >
          Waiting for payment to confirm… you can keep this open.
        </p>
      )}
      {status === 'waiting' && pollWarning && (
        <p
          data-testid="onboarding-payment-warning"
          style={{ fontSize: 12, opacity: 0.7, marginTop: 6, lineHeight: 1.45 }}
        >
          {pollWarning}
        </p>
      )}
      {status === 'settled' && (
        <p
          data-testid="onboarding-payment-status"
          style={{ fontSize: 13, opacity: 0.85, marginTop: 14 }}
        >
          Payment confirmed. Finishing setup…
        </p>
      )}
      {status === 'error' && err && (
        <div data-testid="onboarding-payment-status" style={errorBoxStyle}>
          {err}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Shared chrome
// ============================================================================

function ScreenHeader({ title, onBack, compact }: { title: string; onBack: () => void; compact?: boolean }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: compact ? 2 : 12,
      }}
    >
      <button
        onClick={onBack}
        aria-label="Back"
        style={{
          background: 'transparent',
          border: 'none',
          color: 'inherit',
          cursor: 'pointer',
          fontSize: 14,
          minHeight: 44,
          padding: '6px 8px',
          opacity: 0.75,
        }}
      >
        ‹ Back
      </button>
      <h2 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>{title}</h2>
      <span style={{ width: 60 }} />
    </div>
  );
}

function FieldError({ children }: { children: ComponentChildren }) {
  return (
    <div role="alert"
      style={{
        color: 'var(--smirk-negative)',
        fontSize: 12,
        padding: '6px 0 12px',
      }}
    >
      {children}
    </div>
  );
}

function FullPageStatus({ children }: { children: ComponentChildren }) {
  return (
    <div style={{ padding: '60px 16px', textAlign: 'center', opacity: 0.7, fontSize: 14 }}>
      {children}
    </div>
  );
}

/**
 * `PowSubmittingStatus`: what the user stares at while
 * `props.onComplete` does its three things:
 *   1. Encrypts the seed under the user's password
 *   2. Solves the ALTCHA proof-of-work challenge the backend issues
 *      (~1-2s of PBKDF2 on a laptop)
 *   3. Registers the wallet against /auth/extension
 *
 * Renders a bouncing doge with doge-meme phrases cycling underneath.
 * The fact that PBKDF2 is *actually* compute-bound makes the dancing
 * doge legitimate: the page isn't pretending to work; it really is
 * grinding hashes. Better than a static "Loading…" both for honesty
 * and for telling people what proof-of-work even is.
 *
 * The phrase cycle deliberately includes the word "proof-of-work" so
 * users who don't get the joke still get the meaning.
 */
function PowSubmittingStatus({ dogeImageUrl }: { dogeImageUrl?: string }) {
  const phrases = [
    'wow',
    'much PoW',
    'such proof',
    'very work',
    'so hash',
    'many bits',
    'much crypto',
    'wow so secure',
  ];
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    const t = setInterval(() => {
      setIdx((i) => (i + 1) % phrases.length);
    }, 700);
    return () => clearInterval(t);
    // phrases is a stable literal; ESLint dep-list would complain
    // unnecessarily, hence the inline disable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Doge-meme palette: these are the canonical comic-sans-rainbow
  // colours the meme uses. One per phrase, cycling with the same
  // index so each new phrase gets its own colour.
  const palette = [
    '#ff6b9d', // pink
    '#ffd93d', // yellow
    '#6bcb77', // green
    '#4d96ff', // blue
    '#ff9f43', // orange
    '#9d5cff', // purple
    '#ff5e57', // red
    '#1dd1a1', // teal
  ];

  return (
    <div
      style={{
        padding: '48px 16px 16px',
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 18,
      }}
    >
      {dogeImageUrl ? (
        // Honest-to-god animated doge mining WebP. Loops on its own.
        // Wrap so the surrounding bounce animation applies to the
        // whole graphic, not the img's internal frames.
        <div
          aria-hidden="true"
          style={{
            animation: 'smirk-doge-bounce 0.9s ease-in-out infinite',
          }}
        >
          <img
            src={dogeImageUrl}
            alt=""
            style={{
              width: 140,
              height: 'auto',
              display: 'block',
              imageRendering: 'auto',
            }}
          />
        </div>
      ) : (
        // Fallback for hosts that don't ship the doge asset (tests,
        // Storybook, dev environments without the file copied).
        <div
          aria-hidden="true"
          style={{
            fontSize: 64,
            lineHeight: 1,
            animation: 'smirk-doge-bounce 0.9s ease-in-out infinite',
          }}
        >
          🐕
        </div>
      )}

      <div
        style={{
          fontSize: 14,
          fontWeight: 600,
          opacity: 0.9,
        }}
      >
        Setting up wallet…
      </div>

      <div
        role="status"
        aria-live="polite"
        style={{
          fontFamily: 'Comic Sans MS, Comic Sans, cursive',
          fontSize: 22,
          fontWeight: 700,
          color: palette[idx],
          transition: 'color 0.3s ease',
          minHeight: 30,
          letterSpacing: '0.02em',
          textShadow: '0 1px 2px rgba(0,0,0,0.25)',
        }}
      >
        {phrases[idx]}
      </div>

      <div
        style={{
          fontSize: 11,
          opacity: 0.55,
          maxWidth: 280,
          lineHeight: 1.4,
        }}
      >
        Solving a proof-of-work puzzle to prove you&rsquo;re probably
        human. Takes a second or two. Bots hate it; you won&rsquo;t
        notice it.
      </div>

      <style>{`
        @keyframes smirk-doge-bounce {
          0%, 100% { transform: translateY(0) rotate(-3deg); }
          50%      { transform: translateY(-14px) rotate(3deg); }
        }
      `}</style>
    </div>
  );
}

const inputStyle = {
  width: '100%',
  fontSize: 14,
  minHeight: 44,
  padding: '12px 14px',
  background: 'var(--smirk-bg-sunken)',
  border: '1px solid var(--smirk-border)',
  borderRadius: 'var(--smirk-radius, 8px)',
  color: 'inherit',
  fontFamily: 'inherit',
  boxSizing: 'border-box' as const,
} as const;

const bodyTextStyle = {
  fontSize: 13,
  color: 'var(--smirk-fg-muted)',
  margin: '0 0 16px',
  lineHeight: 1.5,
} as const;

/**
 * Pick `count` distinct random indices in `[0, total)`. Used to choose
 * which words to ask the user to retype during seed verification.
 *
 * `Math.random` is fine here: these positions get shown to the user;
 * they are *not* key material.
 */
function pickRandomIndices(total: number, count: number): number[] {
  const result: number[] = [];
  // Each page of a 24-word backup must contribute to verification.
  if (total === 24 && count >= 2) {
    result.push(Math.floor(Math.random() * 12), 12 + Math.floor(Math.random() * 12));
  }
  while (result.length < Math.min(count, total)) {
    const i = Math.floor(Math.random() * total);
    if (!result.includes(i)) result.push(i);
  }
  return result.sort((a, b) => a - b);
}
