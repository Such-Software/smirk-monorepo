/**
 * AppShell: header + scrollable body + bottom nav.
 *
 * The chrome the action-centric redesign sits inside. Renders the
 * current tab's content via the `routes` map; consumers supply
 * per-tab components.
 *
 * Responsive: at popup widths (≤ ~500px) the bottom nav sits below
 * the content; at pop-out widths it's a sidebar. Same component, CSS
 * does the lift.
 *
 * @example
 * ```tsx
 * <StateProvider store={store} router={router}>
 *   <AppShell
 *     routes={{
 *       home: <HomeTab />,
 *       swap: <SwapTab />,
 *       inbox: <InboxTab />,
 *       settings: <SettingsTab />,
 *     }}
 *     onPopOut={() => chrome.windows.create({ url: 'popup.html', type: 'popup' })}
 *   />
 * </StateProvider>
 * ```
 */

import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { useRoute, useIsPopout } from '../../state/hooks';
import type { Tab } from '@smirk/core';
import { BottomNav } from './BottomNav';

export interface AppShellProps {
  /** Per-tab content. Each tab's render is the consumer's responsibility. */
  /**
   * Route renderers per top-level tab. `Partial` because not every
   * shell wires every tab: the desktop adds `browse`; the extension
   * popup doesn't. The shell falls back to `null` for missing
   * renderers, which trivially renders nothing.
   */
  routes: Partial<Record<Tab, ComponentChildren>>;
  /**
   * Optional callback for the pop-out button in the header. If
   * omitted (or we detect we're already in pop-out), the button is
   * hidden.
   */
  onPopOut?: () => void;
  /**
   * Optional callback for the open-in-tab button. A tab survives a click
   * elsewhere, which a popup does not, and unlike the pop-out window it keeps
   * the browser's own tab management (pinning, restore on relaunch). Hidden
   * when omitted.
   */
  onOpenInTab?: () => void;
  /**
   * Optional callback for the lock button. Locking had no control at all: the
   * only ways out were the auto-lock timer and closing the window, so a user
   * stepping away from an unlocked wallet had nothing to press. Hidden when
   * omitted, and shown in both the popup header and the pop-out sidebar,
   * because wanting to lock does not depend on which one you are looking at.
   */
  onLock?: () => void;
  /**
   * Brand mark in the header / sidebar. Defaults to text-only "Smirk
   * Wallet". Pass an icon URL to render a logo glyph alongside the
   * label; extension/mobile/desktop each supply their own.
   */
  brand?: { label?: string; iconUrl?: string };
  /**
   * Extra content rendered in the header (between the brand and the
   * pop-out button). Used for things like a refresh button on Home;
   * the consumer is responsible for hiding it on tabs where it doesn't
   * apply.
   */
  headerActions?: ComponentChildren;
  /** Account selector, kept separate from the compact action buttons. */
  identityControl?: ComponentChildren;
  /**
   * Optional per-tab badge counts forwarded to the BottomNav (Inbox
   * uses this for pending Grin exchanges; future surfaces could too).
   */
  tabBadges?: Partial<Record<Tab, number>>;
  /** Optional class for outermost div, for consumer styling hooks. */
  class?: string;
  /**
   * Which layout to use. `auto` (the default) decides from the layout
   * viewport. A host that KNOWS its surface should say so: an action popup
   * passes `popup`, because width alone is not trustworthy there (Firefox
   * reports the whole browser window as `outerWidth`, and a popup's viewport
   * is unsettled while it opens).
   */
  layout?: 'auto' | 'popup' | 'wide';
}

export function AppShell({
  routes,
  onPopOut,
  onOpenInTab,
  onLock,
  brand,
  headerActions,
  identityControl,
  tabBadges,
  class: className,
  layout = 'auto',
}: AppShellProps) {
  const { tab } = useRoute();
  const rootRef = useRef<HTMLDivElement>(null);
  // `auto` decides from the shell's OWN measured width once it is known, which
  // hardened browsers cannot misreport the way they round window and screen
  // sizes (resistFingerprinting); the viewport is only the first-paint guess.
  const viewportIsWide = useIsPopout();
  const elementWidth = useElementWidth(rootRef, layout === 'auto');
  const autoIsWide = elementWidth === null ? viewportIsWide : elementWidth > 500;
  const isPopout = layout === 'popup' ? false : layout === 'wide' ? true : autoIsWide;
  const showPopOutButton = !isPopout && onPopOut !== undefined;

  const label = brand?.label ?? 'Smirk Wallet';
  const iconUrl = brand?.iconUrl;

  return (
    <div
      ref={rootRef}
      class={className}
      data-testid="app-shell-root"
      data-layout={isPopout ? 'wide' : 'popup'}
      style={{
        display: 'flex',
        flexDirection: isPopout ? 'row' : 'column',
        height: '100vh',
        width: '100%',
      }}
    >
      {!isPopout && (
        <Header
          label={label}
          {...(iconUrl ? { iconUrl } : {})}
          {...(showPopOutButton ? { onPopOut } : {})}
          {...(onOpenInTab ? { onOpenInTab } : {})}
          {...(onLock ? { onLock } : {})}
          {...(identityControl !== undefined ? { identityControl } : {})}
          {...(headerActions !== undefined ? { extra: headerActions } : {})}
        />
      )}

      {isPopout && (
        <SidebarNav
          label={label}
          connections={routes.connections !== undefined}
          {...(iconUrl ? { iconUrl } : {})}
          {...(tabBadges ? { badges: tabBadges } : {})}
          {...(onOpenInTab ? { onOpenInTab } : {})}
          {...(onLock ? { onLock } : {})}
          {...(identityControl !== undefined ? { identityControl } : {})}
          {...(headerActions !== undefined ? { extra: headerActions } : {})}
        />
      )}

      <main
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '12px 16px',
          minWidth: 0,
        }}
      >
        {routes[tab] ?? (tab === 'connections' ? routes.settings : null)}
      </main>

      {!isPopout && <BottomNav {...(tabBadges ? { badges: tabBadges } : {})} />}
    </div>
  );
}

/**
 * The element's own content width, tracked with a ResizeObserver; `null`
 * until measured or when not enabled (or no ResizeObserver, e.g. SSR).
 */
function useElementWidth(ref: { current: HTMLElement | null }, enabled: boolean): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || typeof ResizeObserver === 'undefined') {
      setWidth(null);
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      // A zero width means "not laid out yet" (a popup still opening), not
      // "narrow"; keep the previous answer instead of flapping layouts.
      if (typeof w === 'number' && w > 0) setWidth(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, enabled]);
  return width;
}

// ----- Header (popup mode) -----

interface HeaderProps {
  label: string;
  iconUrl?: string;
  onPopOut?: () => void;
  onOpenInTab?: () => void;
  onLock?: () => void;
  extra?: ComponentChildren;
  identityControl?: ComponentChildren;
}

/**
 * Below this header width the wordmark text gives way to the logo alone. At
 * the 380px popup the brand, the identity chip and three buttons do not fit
 * with the text, and a wrapped label read as a clipped "Smir / Walle".
 */
export const HEADER_WORDMARK_MIN_PX = 460;

const HEADER_STYLES = `
.smirk-shell-header { container-type: inline-size; container-name: smirk-shell-header; }
.smirk-shell-actions > button { box-sizing: border-box; width: 44px; height: 44px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.smirk-brand-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
@container smirk-shell-header (max-width: ${HEADER_WORDMARK_MIN_PX - 1}px) {
  .smirk-brand-mark[data-has-icon="true"] .smirk-brand-label { display: none; }
}
`;

function Header({ label, iconUrl, onPopOut, onOpenInTab, onLock, extra, identityControl }: HeaderProps) {
  return (
    <header
      class="smirk-shell-header"
      data-testid="app-shell-header"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '4px 12px',
        borderBottom: '1px solid rgba(255,255,255,0.08)',
        flexShrink: 0,
        gap: 8,
        // Its own stacking layer: a positioned card in the content (themes such
        // as WinXP position the balance card) must never paint over, and so
        // swallow clicks meant for, the header controls.
        position: 'relative',
        zIndex: 2,
      }}
    >
      {/* Let the wordmark give way while keeping the logo intact. The account
          label can shrink further when a narrow popup needs the space. */}
      <style>{HEADER_STYLES}</style>
      <div style={{ minWidth: iconUrl ? 24 : 0, overflow: 'hidden', flex: '0 1 auto' }}>
        <BrandMark label={label} {...(iconUrl ? { iconUrl } : {})} size={24} />
      </div>
      <div
        data-testid="app-shell-header-actions"
        role="group"
        aria-label="Wallet controls"
        style={{ display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 }}
      >
        <div style={{ minWidth: 0 }}>{identityControl}</div>
        <ShellActions
          extra={extra}
          {...(onOpenInTab ? { onOpenInTab } : {})}
          {...(onPopOut ? { onPopOut } : {})}
          {...(onLock ? { onLock } : {})}
        />
      </div>
    </header>
  );
}

/**
 * The header/sidebar icon buttons, in one place so the popup and the pop-out
 * cannot drift into offering different controls.
 *
 * Lock is rendered last and given its own separating margin: it is the only one
 * that throws away wallet state, and it should not sit flush against a button
 * that merely moves the window.
 */
function ShellActions({
  onOpenInTab,
  onPopOut,
  onLock,
  extra,
}: {
  extra?: ComponentChildren;
  onOpenInTab?: () => void;
  onPopOut?: () => void;
  onLock?: () => void;
}) {
  return (
    <div
      class="smirk-shell-actions"
      role="group"
      aria-label="Wallet actions"
      style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'nowrap', gap: 4, flexShrink: 0 }}
    >
      {extra}
      {onOpenInTab && (
        <ShellIconButton onClick={onOpenInTab} label="Open in a browser tab" glyph="M8 8h13v13H8zM4 16H3V3h13v1" />
      )}
      {onPopOut && <ShellIconButton onClick={onPopOut} label="Open in its own window" glyph="M14 3h7v7m0-7-9 9M9 5H4v15h15v-5" />}
      {onLock && (
        <ShellIconButton onClick={onLock} label="Lock wallet" glyph="M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 5v2" style={{ marginLeft: 4 }} />
      )}
    </div>
  );
}

function ShellIconButton({
  onClick,
  label,
  glyph,
  style,
}: {
  onClick: () => void;
  label: string;
  glyph: string;
  style?: Record<string, string | number>;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      style={{
        background: 'transparent',
        border: 'none',
        color: 'inherit',
        cursor: 'pointer',
        fontSize: 14,
        lineHeight: 1,
        padding: '4px 8px',
        ...style,
      }}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"
        stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d={glyph} />
      </svg>
    </button>
  );
}

interface BrandMarkProps {
  label: string;
  iconUrl?: string;
  size: number;
}

function BrandMark({ label, iconUrl, size }: BrandMarkProps) {
  return (
    <span
      class="smirk-brand-mark"
      data-has-icon={iconUrl ? 'true' : 'false'}
      title={label}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: '100%' }}
    >
      {iconUrl && (
        <img
          src={iconUrl}
          // The text may be hidden at popup width; the logo then names the app.
          alt={label}
          width={size}
          height={size}
          style={{ display: 'block', flexShrink: 0 }}
        />
      )}
      <span class="smirk-brand-label" style={{ fontSize: 14, fontWeight: 600 }}>
        {label}
      </span>
    </span>
  );
}

// ----- Sidebar (pop-out mode) -----

function SidebarNav({
  label,
  connections,
  iconUrl,
  badges,
  onOpenInTab,
  onLock,
  extra,
  identityControl,
}: {
  label: string;
  connections: boolean;
  iconUrl?: string;
  badges?: Partial<Record<Tab, number>>;
  onOpenInTab?: () => void;
  onLock?: () => void;
  extra?: ComponentChildren;
  identityControl?: ComponentChildren;
}) {
  // Reuse BottomNav's logic but render as a column. Single source of
  // truth for the tab list lives in BottomNav.
  return (
    <aside
      data-testid="app-shell-sidebar"
      style={{
        width: 200,
        borderRight: '1px solid rgba(255,255,255,0.08)',
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        // Same stacking rule as the popup header: content never paints over it.
        position: 'relative',
        zIndex: 2,
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'stretch',
          gap: 8,
          padding: '12px 16px',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
        }}
      >
        <style>{HEADER_STYLES}</style>
        <BrandMark label={label} {...(iconUrl ? { iconUrl } : {})} size={20} />
        {(identityControl || extra || onOpenInTab || onLock) && (
          <div
            data-testid="app-shell-account-controls"
            role="group"
            aria-label="Wallet controls"
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 4,
              minWidth: 0,
              padding: 6,
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 8,
            }}
          >
            {identityControl && <div style={{ minWidth: 0, maxWidth: '100%' }}>{identityControl}</div>}
            <ShellActions
              extra={extra}
              {...(onOpenInTab ? { onOpenInTab } : {})}
              {...(onLock ? { onLock } : {})}
            />
          </div>
        )}
      </div>
      <BottomNav orientation="vertical" connections={connections} {...(badges ? { badges } : {})} />
    </aside>
  );
}
