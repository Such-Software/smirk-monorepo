import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bitcoinTheme, litecoinTheme, moneroTheme, wowneroTheme, grinTheme } from '../coins';
import { defaultTheme } from '../default';
import { ActionButton } from '../../components/ActionButton';
import type { ThemeTokens } from '../types';

const themes = { bitcoin: bitcoinTheme, litecoin: litecoinTheme, monero: moneroTheme, wownero: wowneroTheme, grin: grinTheme };
const surfaces = ['bg', 'bgElevated', 'bgSunken'] as const;
const textRoles = ['fg', 'fgMuted', 'accent', 'accentHover', 'positive', 'negative', 'warning'] as const;

type Rgb = readonly [number, number, number];
function rgb(hex: string): Rgb {
  assert.match(hex, /^#[0-9a-f]{6}$/i, 'Audited theme colors must be opaque sRGB.');
  const channel = (offset: number) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
  return [channel(1), channel(3), channel(5)];
}
function luminance(color: string | Rgb): number {
  const [r, g, b] = (typeof color === 'string' ? rgb(color) : color).map(channel =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string | Rgb, b: string | Rgb): number {
  const light = Math.max(luminance(a), luminance(b));
  const dark = Math.min(luminance(a), luminance(b));
  return (light + 0.05) / (dark + 0.05);
}

test('contrast checks use linear sRGB luminance and the WCAG contrast ratio', () => {
  assert.ok(Math.abs(contrast('#000000', '#ffffff') - 21) < 1e-9);
  assert.equal(contrast('#234567', '#234567'), 1);
  assert.ok(contrast('#777777', '#ffffff') < 4.5);
});

for (const [id, theme] of Object.entries(themes)) {
  test(`${id} provides a complete, portable theme with local static decorations`, () => {
    assert.equal(theme.id, id);
    for (const token of Object.keys(defaultTheme.tokens) as Array<keyof ThemeTokens>) {
      assert.equal(typeof theme.tokens[token], 'string', `${id}: missing ${token}`);
      assert.ok(theme.tokens[token].trim(), `${id}: empty ${token}`);
    }
    assert.doesNotMatch(theme.css ?? '', /@import|https?:|javascript:|@font-face|@keyframes/i, 'Decorations stay local and static.');
    assert.ok(Number.parseFloat(theme.tokens.fontSizeBase) >= 14);
    assert.ok(Number.parseFloat(theme.tokens.fontSizeSmall) >= 12);
  });

  test(`${id} keeps normal and semantic text readable on every base surface`, () => {
    for (const role of textRoles) for (const surface of surfaces) {
      const ratio = contrast(theme.tokens[role], theme.tokens[surface]);
      assert.ok(ratio >= 4.5, `${id}: ${role}/${surface} contrast ${ratio.toFixed(2)} is below 4.5`);
    }
    for (const action of ['accent', 'accentHover'] as const) {
      const ratio = contrast(theme.tokens.accentFg, theme.tokens[action]);
      assert.ok(ratio >= 4.5, `${id}: action label/${action} contrast ${ratio.toFixed(2)} is below 4.5`);
    }
    for (const surface of surfaces) {
      const ratio = contrast(theme.tokens.borderStrong, theme.tokens[surface]);
      assert.ok(ratio >= 3, `${id}: focus border/${surface} contrast ${ratio.toFixed(2)} is below 3`);
    }
  });
}


test('Home primary ActionButton labels remain readable on the actual accent-tinted surface', () => {
  const button = ActionButton({ label: 'Send' });
  const background = String(button.props.style.background);
  const mix = /^color-mix\(in srgb,\s*var\(--smirk-([a-z-]+)\)\s+([\d.]+)%,\s*var\(--smirk-([a-z-]+)\)\)$/.exec(background);
  assert.ok(mix, 'Audit the actual Home action surface when its color model changes.');
  const children = button.props.children as Array<{ props?: { children?: unknown; style?: { color?: string } } } | false>;
  const label = children.find(child => child && child.props?.children === 'Send');
  assert.ok(label && label.props?.style?.color);
  const text = /^var\(--smirk-([a-z-]+)\)$/.exec(label.props.style.color);
  assert.ok(text, 'Audit the actual Home action label when its color model changes.');
  const token = (name: string) => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()) as keyof ThemeTokens;
  const proportion = Number(mix[2]) / 100;
  assert.ok(proportion > 0 && proportion < 1);
  for (const theme of Object.values(themes)) {
    const accent = rgb(theme.tokens[token(mix[1]!)]);
    const surface = rgb(theme.tokens[token(mix[3]!)]);
    // CSS "in srgb" interpolates encoded channels, before luminance conversion.
    // Keep fractional channels, rather than rounding the tint to a hex color.
    const channel = (i: 0 | 1 | 2) => accent[i] * proportion + surface[i] * (1 - proportion);
    const tinted: Rgb = [channel(0), channel(1), channel(2)];
    const ratio = contrast(theme.tokens[token(text[1]!)], tinted);
    assert.ok(ratio >= 4.5, `${theme.id}: Home action label/tint contrast ${ratio.toFixed(3)} is below 4.5`);
  }
});
