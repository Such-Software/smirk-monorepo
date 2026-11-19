import type { Theme } from './types';
import { bitcoinArt, litecoinArt, moneroArt, wowneroArt, grinArt } from './coin-art';

// Local coin icons inform the hue families. Text and action colors use deeper
// or lighter variants so the identity also works in forms, dialogs, and menus.
const typography = {
  fontFamilyMono: "ui-monospace, 'SF Mono', 'Cascadia Code', Consolas, monospace",
  fontSizeBase: '14px',
  fontSizeSmall: '12px',
};

/** Bitcoin orange and white, with paired rails and rounded controls. */
export const bitcoinTheme: Theme = {
  id: 'bitcoin',
  css: bitcoinArt,
  name: 'Bitcoin Copper',
  description: 'Bitcoin orange, white rails, rounded edges.',
  tokens: {
    ...typography,
    bg: '#fffaf3',
    bgElevated: '#ffffff',
    bgSunken: '#fff0dc',
    fg: '#302018',
    fgMuted: '#735b4b',
    accent: '#aa4308',
    accentHover: '#7e3510',
    accentFg: '#fff8ed',
    border: '#d4bfa8',
    borderStrong: '#9a6c43',
    positive: '#216241',
    negative: '#a0312d',
    warning: '#80500c',
    fontFamily: "'Avenir Next', 'Segoe UI', system-ui, sans-serif",
    radius: '16px',
    radiusSm: '8px',
    radiusLg: '24px',
    shadowRaised: '0 3px 12px rgba(77, 44, 22, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.75)',
    shadowSunken: 'inset 0 1px 3px rgba(77, 44, 22, 0.10)',
  },
};

/** Cool daylight panels, blue enamel actions, and softly rounded geometry. */
export const litecoinTheme: Theme = {
  id: 'litecoin',
  css: litecoinArt,
  name: 'Litecoin Glacier',
  description: 'Cool blue, clear surfaces, quiet depth.',
  tokens: {
    ...typography,
    bg: '#eef5fc',
    bgElevated: '#ffffff',
    bgSunken: '#e2edf8',
    fg: '#162c43',
    fgMuted: '#4d647c',
    accent: '#1f5fa1',
    accentHover: '#174a82',
    accentFg: '#ffffff',
    border: '#c5d5e6',
    borderStrong: '#657e9a',
    positive: '#19634f',
    negative: '#a12c3a',
    warning: '#7d4b0c',
    fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    radius: '14px',
    radiusSm: '7px',
    radiusLg: '24px',
    shadowRaised: '0 8px 24px rgba(37, 65, 94, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.85)',
    shadowSunken: 'inset 0 2px 4px rgba(37, 65, 94, 0.08)',
  },
};

/** Neutral graphite lets Monero orange carry the emphasis without visual noise. */
export const moneroTheme: Theme = {
  id: 'monero',
  css: moneroArt,
  name: 'Monero Graphite',
  description: 'Graphite surfaces, orange light, crisp detail.',
  tokens: {
    ...typography,
    bg: '#141619',
    bgElevated: '#202327',
    bgSunken: '#0d0f11',
    fg: '#f5f4f1',
    fgMuted: '#b5b7ba',
    accent: '#ff9b45',
    accentHover: '#ffb36d',
    accentFg: '#28190e',
    border: '#42474f',
    borderStrong: '#8b929c',
    positive: '#8ad8aa',
    negative: '#ff9a9d',
    warning: '#ffd080',
    fontFamily: "'Helvetica Neue', 'Segoe UI', Arial, sans-serif",
    radius: '4px',
    radiusSm: '2px',
    radiusLg: '10px',
    shadowRaised: '0 4px 16px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.05)',
    shadowSunken: 'inset 0 2px 4px rgba(0, 0, 0, 0.32)',
  },
};

/** Plum grounds Wownero pink; warm yellow keeps pending states recognizable. */
export const wowneroTheme: Theme = {
  id: 'wownero',
  css: wowneroArt,
  name: 'Wownero Bloom',
  description: 'Vibrant pink, deep plum, soft silhouettes.',
  tokens: {
    ...typography,
    bg: '#220f27',
    bgElevated: '#321638',
    bgSunken: '#170c1c',
    fg: '#fff4fb',
    fgMuted: '#d9b9d5',
    accent: '#ff65db',
    accentHover: '#ff91e5',
    accentFg: '#351027',
    border: '#694061',
    borderStrong: '#be86b3',
    positive: '#a2efc5',
    negative: '#ffabb4',
    warning: '#ffdb8f',
    fontFamily: "ui-rounded, 'SF Pro Rounded', 'Segoe UI', sans-serif",
    radius: '18px',
    radiusSm: '9px',
    radiusLg: '28px',
    shadowRaised: '0 10px 26px rgba(13, 2, 18, 0.30), inset 0 1px 0 rgba(255, 139, 218, 0.12)',
    shadowSunken: 'inset 0 2px 5px rgba(13, 2, 18, 0.35)',
  },
};

/** Ink black, yellow and mint echo Grin’s local icon and generous curves. */
export const grinTheme: Theme = {
  id: 'grin',
  css: grinArt,
  name: 'Grin Mint',
  description: 'Ink black, mint and yellow, generous curves.',
  tokens: {
    ...typography,
    bg: '#080c09',
    bgElevated: '#131b16',
    bgSunken: '#030705',
    fg: '#effff3',
    fgMuted: '#b1d6bc',
    accent: '#9cf3b1',
    accentHover: '#c2ffce',
    accentFg: '#0b2a17',
    border: '#3c6651',
    borderStrong: '#739f85',
    positive: '#a3edbb',
    negative: '#ffb1b1',
    warning: '#f5d58b',
    fontFamily: "'Trebuchet MS', 'Segoe UI', system-ui, sans-serif",
    radius: '20px',
    radiusSm: '10px',
    radiusLg: '30px',
    shadowRaised: '0 12px 32px rgba(0, 12, 7, 0.26), inset 0 1px 0 rgba(156, 243, 177, 0.10)',
    shadowSunken: 'inset 0 2px 5px rgba(0, 12, 7, 0.34)',
  },
};
