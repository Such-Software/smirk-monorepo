import { useEffect, useState } from 'preact/hooks';
import type { PrivateTransportController } from '../private-transport-controller';

/** Wallet-server sign-in after the local wallet has opened. */
export function BootstrappingPlaceholder({ dogeImageUrl, transport }: {
  dogeImageUrl: string;
  transport: PrivateTransportController | undefined;
}) {
  const [torSelected, setTorSelected] = useState(false);
  useEffect(() => {
    let active = true;
    void transport?.choice().then(choice => { if (active) setTorSelected(!!choice); }, () => {});
    return () => { active = false; };
  }, [transport]);
  return (
    <div data-testid="bootstrapping-placeholder"
      style={{ padding: '48px 16px 16px', textAlign: 'center', display: 'grid', justifyItems: 'center', gap: 12 }}>
      <img class="smirk-startup-doge" src={dogeImageUrl} alt="" width={140} style={{ height: 'auto' }} />
      <div role="status" style={{ fontSize: 16, lineHeight: 1.5 }}>
        Signing in to your wallet server…
        {torSelected && <div style={{ fontSize: 14 }}>Sign-in can take longer over Tor.</div>}
      </div>
      <style>{`@media (prefers-reduced-motion: reduce) { .smirk-startup-doge { display: none; } }`}</style>
    </div>
  );
}

/** Sign-in or restore failure with explicit retry, server and recovery actions. */
export function BootstrapErrorScreen({
  message,
  onRetry,
  onUnlock,
  onSwitchBackend,
  onReviewRestore,
}: {
  message: string;
  onRetry: () => void;
  /** Present only when the failure is a missing mnemonic, which retrying cannot
   *  fix and an unlock can. */
  onUnlock?: (() => void) | undefined;
  /** Reaches the backend picker from here.
   *
   *  This screen replaces the whole UI, tabs included, so a user pointed at a
   *  self-hosted backend that is down cannot reach Settings to point somewhere
   *  else. Retry re-runs the same failing request forever and unlock does not
   *  apply, which leaves reinstalling the wallet as the only exit: the one
   *  action that risks the seed. */
  onSwitchBackend?: (() => void) | undefined;
  /** Explicitly review retained or missing scan choices without replacing the wallet. */
  onReviewRestore?: (() => void) | undefined;
}) {
  return (
    <div
      data-testid="bootstrap-error"
      style={{
        padding: '48px 16px 16px',
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 14,
      }}
    >
      <div style={{ fontSize: 30 }} aria-hidden="true">
        ⚠️
      </div>
      <div style={{ fontSize: 14, fontWeight: 600 }}>Couldn&apos;t sign in</div>
      <div style={{ fontSize: 12, opacity: 0.7, maxWidth: 300, lineHeight: 1.45 }}>
        {message}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 6 }}>
        {onUnlock && (
          <button
            type="button"
            data-testid="bootstrap-error-unlock"
            onClick={onUnlock}
            style={{
              padding: '8px 18px',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.35)',
              background: 'rgba(255,255,255,0.18)',
              color: 'inherit',
            }}
          >
            Unlock wallet
          </button>
        )}
        <button
          type="button"
          data-testid="bootstrap-error-retry"
          onClick={onRetry}
          style={{
            padding: '8px 18px',
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
            borderRadius: 8,
            border: '1px solid rgba(255,255,255,0.2)',
            background: 'rgba(255,255,255,0.08)',
            color: 'inherit',
          }}
        >
          Try again
        </button>
        {onReviewRestore && <button type="button" data-testid="bootstrap-error-restore" onClick={onReviewRestore}
          style={{ padding: '8px 18px', fontSize: 13, cursor: 'pointer', borderRadius: 8,
            border: '1px solid var(--smirk-border)', background: 'var(--smirk-bg-sunken)', color: 'inherit' }}>
          Review restore choices
        </button>}
        {onSwitchBackend && (
          <button
            type="button"
            data-testid="bootstrap-error-backend"
            onClick={onSwitchBackend}
            style={{
              padding: '8px 18px',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.2)',
              background: 'rgba(255,255,255,0.08)',
              color: 'inherit',
            }}
          >
            Backend settings
          </button>
        )}
      </div>
    </div>
  );
}
