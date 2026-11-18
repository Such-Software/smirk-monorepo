import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listThemes } from '../registry';
import type { ThemeTokens } from '../types';

type Rgb = readonly [number, number, number];
function rgb(value: string): Rgb {
  assert.match(value, /^#[0-9a-f]{6}$/i, 'Semantic text and solid action colors must be opaque sRGB.');
  return [1, 3, 5].map(offset => Number.parseInt(value.slice(offset, offset + 2), 16) / 255) as unknown as Rgb;
}
function luminance(color: Rgb): number {
  const [r, g, b] = color.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: Rgb, b: Rgb): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
function baseSurfaces(tokens: ThemeTokens): Rgb[] {
  const bases = [rgb(tokens.bg), rgb(tokens.bgElevated)];
  if (tokens.bgSunken.startsWith('#')) return [...bases, rgb(tokens.bgSunken)];
  const match = /^rgba\((\d+),(\d+),(\d+),([\d.]+)\)$/.exec(tokens.bgSunken);
  assert.ok(match, 'Audit a new sunken surface color model explicitly.');
  const alpha = Number(match[4]);
  assert.ok(alpha >= 0 && alpha <= 1);
  const overlay = match.slice(1, 4).map(channel => Number(channel) / 255);
  assert.ok(overlay.every(channel => channel >= 0 && channel <= 1));
  // A sunken control can sit on either the app background or an elevated card.
  return [...bases, ...bases.map(base => base.map((channel, i) => overlay[i]! * alpha + channel * (1 - alpha)) as unknown as Rgb)];
}

test('semantic contrast uses linear sRGB luminance without rounding surface composites', () => {
  assert.equal(contrast(rgb('#000000'), rgb('#ffffff')), 21);
  assert.ok(contrast(rgb('#777777'), rgb('#ffffff')) < 4.5);
});

test('every registered primary button has readable normal and hover label tokens', () => {
  for (const theme of listThemes()) for (const fill of ['accent', 'accentHover'] as const) {
    const ratio = contrast(rgb(theme.tokens.accentFg), rgb(theme.tokens[fill]));
    assert.ok(ratio >= 4.5, `${theme.id}: accentFg/${fill} is ${ratio.toFixed(3)}, below 4.5`);
  }
});

test('every registered base surface supports normal, muted, and status text tokens', () => {
  for (const theme of listThemes()) for (const role of ['fg', 'fgMuted', 'positive', 'negative', 'warning'] as const) {
    for (const surface of baseSurfaces(theme.tokens)) {
      const ratio = contrast(rgb(theme.tokens[role]), surface);
      assert.ok(ratio >= 4.5, `${theme.id}: ${role}/base surface is ${ratio.toFixed(3)}, below 4.5`);
    }
  }
});
