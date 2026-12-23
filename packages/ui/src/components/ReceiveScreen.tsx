/**
 * ReceiveScreen: pick asset, show address + QR.
 *
 * Mirrors SendWizard's first step (asset picker), then drops directly
 * into the receive surface. The wallet owns address allocation and history.
 *
 * QR rendering is injected: `@smirk/ui` doesn't bundle a QR library,
 * so consumers wire in their own (qrcode-svg, qrcode.react, etc.) via
 * the `renderQr` prop. When omitted, the address shows as text only.
 *
 * Address resolution is also injected: the consumer (extension) knows
 * how to ask its key-derivation layer for the right address per asset.
 *
 * @example
 * ```tsx
 * <ReceiveScreen
 *   assetIds={['btc', 'ltc', 'xmr', 'wow', 'grin']}
 *   resolveAddress={async (id) => walletGetReceiveAddress(id)}
 *   renderQr={(data) => <QRCode value={data} />}
 *   onCopy={copyText}
 *   onExit={() => router.back()}
 * />
 * ```
 */

import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { mustGetAsset } from '@smirk/assets';
import { ActionButton } from './ActionButton';
import { AssetIcon } from './AssetIcon';

type ReceiveDisplay = string | {address: string; warning: string; blockIssuance: boolean};

export interface ReceiveScreenProps {
  /** Asset ids the user can receive into, in display order. */
  assetIds: string[];
  /**
   * Resolve the receive address for an asset. Async to allow
   * key-derivation work or fresh-subaddress generation.
   */
  resolveAddress: (assetId: string) => Promise<ReceiveDisplay> | ReceiveDisplay;
  renderHistory?: (assetId: string) => ComponentChildren;
  /** Optional: how to render a QR code for the given payload string. */
  renderQr?: (data: string) => ComponentChildren;
  /** Copy-to-clipboard handler: platform-specific (extension vs mobile). */
  onCopy?: (text: string) => void | Promise<void>;
  /** Exit the screen (back to Home). */
  onExit: () => void;
  /** Pre-select an asset (skip the picker step). */
  initialAssetId?: string;
  /** Icon resolver passed through to AssetIcon. */
  resolveIcon?: (iconKey: string) => string | undefined;
  /**
   * The account's Smirk handle (`name@domain`), when a username is claimed.
   * Shown as the human identity above the raw per-asset address. Send-by-handle
   * across chains lands once the resolver ships.
   */
  handle?: string;
  /**
   * Optional: surface a "Request specific amount" affordance below the
   * address for assets that support it. Currently only Grin's
   * interactive invoice flow uses this; the shell routes to a
   * dedicated request wizard when invoked.
   */
  onRequestInvoice?: (assetId: string) => void;
  /**
   * The shell decides whether this wallet and backend can issue a fresh
   * address for the selected asset. Omit to hide the control.
   */
  canIssueNewAddress?: (assetId: string) => boolean;
  /**
   * Issue a FRESH receive address and return it. This is the only path that
   * advances the wallet's issuance counter, which is why it is an explicit
   * user action: `resolveAddress` re-runs on every render and must stay a pure
   * read. Rejecting is expected and surfaced inline (e.g. the server has not
   * provisioned the next index yet); the displayed address is left untouched.
   */
  onNewAddress?: (assetId: string) => Promise<string>;
  /**
   * Optional: the asset's PRIMARY address. When it differs from the address on
   * screen, an "advanced" disclosure lets the user reach it: a subaddress is
   * an alias for the same account, and some counterparties (exchanges, older
   * tooling) still want the primary. Return `null` for assets that have no
   * separate primary (the disclosure is then never rendered, and the shell does
   * no derivation work on a screen that re-renders often).
   */
  resolvePrimaryAddress?: (assetId: string) => Promise<string | null> | string | null;
  /** Explains the selected asset's fresh-address availability. */
  freshAddressNotice?: (assetId: string) => string | undefined;
  class?: string;
}

function useCopyFeedback(value: string | null | undefined, onCopy: ReceiveScreenProps['onCopy']) {
  const [result, setResult] = useState<{ value: string; ok: boolean } | null>(null);
  useEffect(() => {
    if (!result?.ok) return;
    const timer = setTimeout(() => setResult(null), 1500);
    return () => clearTimeout(timer);
  }, [result]);

  async function copy() {
    if (!value || !onCopy) return;
    try {
      await onCopy(value);
      setResult({ value, ok: true });
    } catch {
      setResult({ value, ok: false });
    }
  }
  return { copy, ok: result && result.value === value ? result.ok : null };
}

export function ReceiveScreen(props: ReceiveScreenProps) {
  const [pickedAssetId, setPickedAssetId] = useState<string | null>(
    props.initialAssetId ?? null,
  );

  const handleCopy = useCopyFeedback(props.handle, props.onCopy);
  return (
    <div class={props.class} style={{ display: 'flex', flexDirection: 'column', gap: 12, width:'100%', maxWidth:520, marginInline:'auto' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems:'center', fontSize: 14 }}>
        <button
          onClick={pickedAssetId && !props.initialAssetId ? () => setPickedAssetId(null) : props.onExit}
          aria-label={pickedAssetId && !props.initialAssetId ? 'Back' : 'Cancel'}
          style={iconButtonStyle}
        >
          {pickedAssetId && !props.initialAssetId ? '‹ Back' : 'Cancel'}
        </button>
        <span style={{ opacity: 0.5 }}>{pickedAssetId ? 'Receive' : 'Choose asset'}</span>
        <span style={{ width: 60 }} />
      </header>

      {!pickedAssetId ? (
        <PickAsset
          assetIds={props.assetIds}
          onPick={setPickedAssetId}
          {...(props.resolveIcon ? { resolveIcon: props.resolveIcon } : {})}
        />
      ) : (
        <ShowAddress
          key={pickedAssetId}
          assetId={pickedAssetId}
          resolveAddress={props.resolveAddress}
          history={props.renderHistory?.(pickedAssetId)}
          {...(props.renderQr ? { renderQr: props.renderQr } : {})}
          {...(props.onCopy ? { onCopy: props.onCopy } : {})}
          {...(props.resolveIcon ? { resolveIcon: props.resolveIcon } : {})}
          {...(props.onRequestInvoice
            ? { onRequestInvoice: props.onRequestInvoice }
            : {})}
          {...(props.canIssueNewAddress
            ? { canIssueNewAddress: props.canIssueNewAddress }
            : {})}
          {...(props.freshAddressNotice
            ? { freshAddressNotice: props.freshAddressNotice(pickedAssetId) }
            : {})}
          {...(props.onNewAddress ? { onNewAddress: props.onNewAddress } : {})}
          {...(props.resolvePrimaryAddress
            ? { resolvePrimaryAddress: props.resolvePrimaryAddress }
            : {})}
        />
      )}

      {props.handle && (
        <button
          data-testid="receive-handle"
          onClick={props.onCopy ? handleCopy.copy : undefined}
          style={{
            textAlign: 'left',
            padding: '10px 12px',
            borderRadius: 10,
            background: 'var(--smirk-bg-elevated)',
            border: '1px solid var(--smirk-border)',
            color: 'inherit',
            cursor: props.onCopy ? 'pointer' : 'default',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          <span style={{ fontSize: 13, opacity: 0.85 }}>Your Smirk handle{props.onCopy ? ' (tap to copy)' : ''}</span>
          <span style={{ fontSize: 15, fontWeight: 700, wordBreak: 'break-all' }}>{props.handle}</span>
        </button>
      )}

      {props.handle && handleCopy.ok !== null && <span role="status">{handleCopy.ok === false ? 'Copy failed. Select and copy the handle manually.' : handleCopy.ok ? 'Handle copied.' : ''}</span>}
    </div>
  );
}

function PickAsset({
  assetIds,
  onPick,
  resolveIcon,
}: {
  assetIds: string[];
  onPick: (id: string) => void;
  resolveIcon?: (iconKey: string) => string | undefined;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {assetIds.map((id) => {
        const asset = mustGetAsset(id);
        return (
          <button
            key={id}
            data-testid={`receive-asset-${id}`}
            onClick={() => onPick(id)}
            style={rowButtonStyle()}
          >
            <AssetIcon assetId={id} size={32} {...(resolveIcon ? { resolveIcon } : {})} />
            <span style={{ marginLeft: 12, flex: 1, textAlign: 'left' }}>
              <div style={{ fontWeight: 600 }}>{asset.ticker}</div>
              <div style={{ fontSize: 11, opacity: 0.6 }}>{asset.displayName}</div>
            </span>
            <span style={{ fontSize: 18, opacity: 0.4 }}>›</span>
          </button>
        );
      })}
    </div>
  );
}

function ShowAddress({
  assetId,
  resolveAddress,
  history,
  renderQr,
  onCopy,
  resolveIcon,
  onRequestInvoice,
  canIssueNewAddress,
  onNewAddress,
  freshAddressNotice,
  resolvePrimaryAddress,
}: {
  assetId: string;
  resolveAddress: ReceiveScreenProps['resolveAddress'];
  history?: ComponentChildren;
  onRequestInvoice?: (assetId: string) => void;
  renderQr?: (data: string) => ComponentChildren;
  onCopy?: (text: string) => void | Promise<void>;
  resolveIcon?: (iconKey: string) => string | undefined;
  canIssueNewAddress?: (assetId: string) => boolean;
  onNewAddress?: (assetId: string) => Promise<string>;
  freshAddressNotice?: string | undefined;
  resolvePrimaryAddress?: (assetId: string) => Promise<string | null> | string | null;
}) {
  const asset = mustGetAsset(assetId);
  const [resolvedAddress, setResolvedAddress] = useState<ReceiveDisplay | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  // Keep the address this window published even if another window reserves
  // a later index while this screen is open.
  const [issuedAddress, setIssuedAddress] = useState<string | null>(null);
  const fallback = typeof resolvedAddress === 'object' && !issuedAddress ? resolvedAddress : null;
  const address = issuedAddress ?? (typeof resolvedAddress === 'string' ? resolvedAddress : resolvedAddress?.address);
  const [error, setError] = useState<string | null>(null);
  const [issuing, setIssuing] = useState(false);
  const addressCopy = useCopyFeedback(address, onCopy);
  // These three are KEYED BY ASSET rather than reset from an effect. The
  // `resolve*` props are inline closures in the shell, so their identity changes
  // on every parent render (a balance poll, a session tick); an effect that
  // cleared them would snap the disclosure shut and blank the error at random.
  // Keying makes them self-invalidate when the user switches asset, with no
  // effect involved.
  const [primaryFor, setPrimaryFor] = useState<{ assetId: string; address: string } | null>(null);
  const [showPrimaryFor, setShowPrimaryFor] = useState<string | null>(null);
  const [issueErrorFor, setIssueErrorFor] = useState<{ assetId: string; message: string } | null>(
    null,
  );
  const primary = primaryFor?.assetId === assetId ? primaryFor.address : null;
  const showPrimary = showPrimaryFor === assetId;
  const issueError = issueErrorFor?.assetId === assetId ? issueErrorFor.message : null;
  useEffect(() => {
    if (issuedAddress !== null) return undefined;
    let cancelled = false;
    setResolvedAddress(null);
    setError(null);
    Promise.resolve().then(() => resolveAddress(assetId))
      .then((addr) => {
        if (!cancelled) setResolvedAddress(addr);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to load address');
      });
    return () => {
      cancelled = true;
    };
  }, [assetId, resolveAddress, issuedAddress]);

  // Primary address, resolved alongside. Only used to decide whether to offer
  // the advanced disclosure; a failure here is silent (it must never block the
  // receive address itself from rendering).
  useEffect(() => {
    if (!resolvePrimaryAddress) return undefined;
    let cancelled = false;
    Promise.resolve().then(() => resolvePrimaryAddress(assetId))
      .then((addr) => {
        if (!cancelled && addr) setPrimaryFor({ assetId, address: addr });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [assetId, resolvePrimaryAddress]);

  const canIssue = !fallback?.blockIssuance && !!onNewAddress && !!canIssueNewAddress?.(assetId);

  const handleNewAddress = () => {
    if (!onNewAddress || issuing) return;
    setIssuing(true);
    setIssueErrorFor(null);
    onNewAddress(assetId)
      .then((addr) => {
        setIssuedAddress(addr);
      })
      .catch((e: unknown) => {
        // Keep showing the current address: a refused issuance means the next
        // index is not safe to hand out, not that the current one went bad.
        setIssueErrorFor({
          assetId,
          message: e instanceof Error ? e.message : 'Could not get a new address',
        });
      })
      .finally(() => setIssuing(false));
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
      <div style={{ display:'flex', alignItems:'center', gap:8, width:'100%', flexWrap:'wrap', justifyContent:'center' }}>
        <AssetIcon assetId={assetId} size={28} {...(resolveIcon ? { resolveIcon } : {})} />
        <span style={{ fontWeight: 600, fontSize: 16 }}>{asset.displayName}</span>
      {history && <button type="button" data-testid="receive-history-toggle" disabled={issuing}
        style={{ ...iconButtonStyle, minHeight:44, fontSize:14, marginInlineStart:'auto', maxWidth:'100%', overflowWrap:'anywhere',
          background:'var(--smirk-bg-elevated)', borderRadius:8 }}
        onClick={() => setShowHistory(!showHistory)}>
        {showHistory ? '‹ Back to Receive' : 'Address history →'}
      </button>}
      </div>
      {showHistory && history ? history : error ? (
        <div style={{ color: '#ff6b6b', padding: '12px 0' }}>{error}</div>
      ) : !address ? (
        <div style={{ opacity: 0.6, padding: '40px 0' }}>Loading address…</div>
      ) : (
        <>
          {fallback && <div data-testid="receive-scope-warning" role="status"
            style={{fontSize:14, overflowWrap:'anywhere'}}>{fallback.warning}</div>}
          {renderQr && (
            <div
              style={{
                background: '#fff',
                padding: 12,
                borderRadius: 8,
                lineHeight: 0,
              }}
            >
              {renderQr(address)}
            </div>
          )}

          <div
            data-testid="receive-address"
            data-no-uppercase
              style={{
              fontFamily: 'monospace',
              fontSize: '0.875rem',
              wordBreak: 'break-all',
              padding: '10px 12px',
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 8,
              width: '100%',
              boxSizing: 'border-box',
              textAlign: 'center',
            }}
          >
            {address}
          </div>

          <div style={{display:'flex', gap:8, flexWrap:'wrap', width:'100%'}}>
          {onCopy && (
            <ActionButton
              testid="receive-copy-btn"
              label={addressCopy.ok ? 'Copied' : 'Copy address'}
              icon={addressCopy.ok ? '✓' : '📋'}
              onClick={addressCopy.copy}
            />
          )}

          {addressCopy.ok === false && <span role="status">Copy failed. Select and copy the address manually.</span>}

          {canIssue && (
            <ActionButton
              testid="receive-new-address-btn"
              label={issuing ? 'Getting a new address…' : 'New address'}
              icon="🔄"
              disabled={issuing}
              onClick={handleNewAddress}
            />
          )}

          </div>
          {freshAddressNotice && !fallback && (
            <p data-testid="receive-allocator-notice" style={{ fontSize: 14, textAlign: 'center', margin: 0 }}>
              {freshAddressNotice}
            </p>
          )}

          {issueError && (
            <div
              data-testid="receive-new-address-error"
              style={{ color: 'var(--smirk-danger,#ff6b6b)', fontSize: 14, textAlign: 'center' }}
            >
              {issueError}
            </div>
          )}

          {primary && primary !== address && (
            <div style={{ width: '100%' }}>
              <button
                data-testid="receive-toggle-primary"
                onClick={() => setShowPrimaryFor(showPrimary ? null : assetId)}
                style={{
                  ...iconButtonStyle,
                  opacity: 0.6,
                  width: '100%',
                  textAlign: 'center' as const,
                }}
              >
                {showPrimary ? 'Hide primary address' : 'Show primary address'}
              </button>
              {showPrimary && (
                <div
                  data-testid="receive-primary-address"
                  data-no-uppercase
                  style={{
                    fontFamily: 'monospace',
                    fontSize: '0.875rem',
                    wordBreak: 'break-all',
                    padding: '8px 10px',
                    background: 'rgba(255,255,255,0.03)',
                    border: '1px solid rgba(255,255,255,0.08)',
                    borderRadius: 8,
                    boxSizing: 'border-box',
                    textAlign: 'center',
                    opacity: 0.8,
                  }}
                >
                  {primary}
                </div>
              )}
            </div>
          )}

          {onRequestInvoice && assetId === 'grin' && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                width: '100%',
                marginTop: 12,
                paddingTop: 12,
                borderTop: '1px solid var(--smirk-border)',
              }}
            >
              <ActionButton
                label="Request specific amount"
                icon="🧾"
                onClick={() => onRequestInvoice(assetId)}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}

const iconButtonStyle = {
  background: 'transparent',
  border: 'none',
  color: 'inherit',
  cursor: 'pointer',
  fontSize: 14,
  minHeight: 44,
  padding: '4px 8px',
} as const;

function rowButtonStyle() {
  return {
    display: 'flex',
    alignItems: 'center',
    background: 'rgba(255,255,255,0.03)',
    border: '1px solid rgba(255,255,255,0.08)',
    color: 'inherit',
    cursor: 'pointer',
    padding: '12px 14px',
    borderRadius: 8,
    fontFamily: 'inherit',
    width: '100%',
    textAlign: 'left' as const,
  };
}
