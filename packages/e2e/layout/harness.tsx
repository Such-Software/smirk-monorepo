/**
 * Renders the real AppShell with the extension popup's real stylesheet and the
 * real theme engine, so the layout specs exercise the same component, CSS and
 * themes the popup ships, in any browser Playwright drives (Firefox cannot
 * load our extension under Playwright, so this is how its popup is tested).
 *
 * Query parameters:
 *   theme=<id>     apply a built-in theme (default: default)
 *   layout=<mode>  AppShell layout prop: auto (default), popup or wide;
 *                  popup also stamps data-surface="popup" as the extension does
 *   surface=desktop  group identity and refresh as in the desktop wallet
 *
 * The header gets the same controls the extension passes (identity chip,
 * open-in-tab, pop-out, lock), and Home starts with a balance card carrying
 * the `smirk-unified-balance` class that themes such as WinXP position.
 */
import { h, render } from 'preact';
import { InMemoryStorage, RouteController, SessionStateStore } from '@smirk/core';
import { StateProvider } from '../../ui/src/state/hooks';
import { AppShell } from '../../ui/src/components/shell/AppShell';
import { IdentityPicker } from '../../ui/src/components/IdentityPicker';
import { RefreshIconButton } from '../../extension/src/popup/routes/misc';
import { applyTheme, getTheme } from '../../ui/src/themes';
import { defaultTheme } from '../../ui/src/themes/default';

declare global {
  interface Window {
    __shellClicks: string[];
  }
}

const params = new URLSearchParams(location.search);
applyTheme(getTheme(params.get('theme') ?? 'default') ?? defaultTheme);
const desktop = params.get('surface') === 'desktop';
const longIdentity = params.get('identity') === 'long';
const layoutParam = params.get('layout');
const layout = layoutParam === 'popup' || layoutParam === 'wide' ? layoutParam : 'auto';
// Mirror the extension: an action popup stamps its surface before rendering.
if (layout === 'popup') document.documentElement.setAttribute('data-surface', 'popup');
// The real popup's brand carries a 16px logo (brand=text drops it, to cover a
// shell without one). A data URI keeps the harness a single file.
const BRAND_ICON =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#facc15"/></svg>');
const brand = params.get('brand') === 'text' ? { label: 'Smirk Wallet' } : { label: 'Smirk Wallet', iconUrl: BRAND_ICON };

window.__shellClicks = [];
const clicked = (name: string) => () => {
  window.__shellClicks.push(name);
};

const storage = new InMemoryStorage();
const store = new SessionStateStore(storage);
const router = new RouteController(store);

const body = (label: string) => h('div', {
  'data-testid': `route-${label}`,
  style: desktop ? { minHeight: 1600 } : {},
}, label);

const home = h(
  'div',
  { 'data-testid': 'route-home' },
  h(
    'div',
    {
      class: 'smirk-unified-balance',
      'data-testid': 'balance-card',
      style: { padding: 16, textAlign: 'center', fontSize: 28, fontWeight: 700 },
    },
    '$0.20',
    h('div', { style: { fontSize: 12, opacity: 0.7 } }, 'USD'),
  ),
);

const identityButton = h(
  'button',
  {
    type: 'button',
    'aria-label': 'Switch identity',
    onClick: clicked('identity'),
    style: {
      padding: '4px 10px',
      borderRadius: 999,
      border: '1px solid #8b5cf6',
      background: '#2a1f3d',
      color: '#f5f5f5',
      fontFamily: 'monospace',
      fontSize: 12,
      whiteSpace: 'nowrap',
    },
  },
  'npub1hvx9j…sec7 ▾',
);

render(
  h(
    StateProvider,
    { store, router },
    h(AppShell, {
      layout,
      routes: {
        home,
        swap: body('swap'),
        inbox: body('inbox'),
        feed: body('feed'),
        settings: body('settings'),
        browse: body('browse'),
      },
      ...(desktop ? {} : { onOpenInTab: clicked('tab') }),
      onPopOut: clicked('popout'),
      onLock: clicked('lock'),
      brand,
      headerActions: desktop
        ? h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, minWidth: 0, maxWidth: '100%' } },
            h(IdentityPicker, {
              identities: [{
                pubkeyHex: '11'.repeat(32),
                npub: `npub1${'q'.repeat(58)}`,
                ...(longIdentity ? { handle: `${'w'.repeat(32)}@example.org` } : {}),
              }],
              selectedPubkey: '11'.repeat(32),
              onSelect: clicked('identity'),
              onManage: clicked('manage'),
              label: 'Active identity',
              compact: true,
              testid: 'header-identity-switcher',
            }),
            h(RefreshIconButton, { onClick: clicked('refresh'), busy: false }))
        : identityButton,
    }),
  ),
  document.getElementById('root')!,
);
