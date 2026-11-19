import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyTheme } from '../apply';
import { grinTheme, bitcoinTheme } from '../coins';

// Observe layout reads from the real theme function, without a browser or wallet.
test('theme resolution runs for changed inputs but not unchanged store notifications', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const values = new Map<string, string>();
  const classes = new Set<string>();
  let layoutReads = 0;
  let css: { id: string; textContent: string } | null = null;
  const root = {
    style: { setProperty: (name: string, value: string) => values.set(name, value), getPropertyValue: (name: string) => values.get(name) ?? '' },
    classList: { contains: (name: string) => classes.has(name), add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name), [Symbol.iterator]: () => classes.values() },
    get offsetHeight() { layoutReads++; return 600; },
  };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    documentElement: root,
    defaultView: { getComputedStyle: () => root.style },
    getElementById: (id: string) => css?.id === id ? css : null,
    createElement: () => ({ id: '', textContent: '' }),
    head: { appendChild: (node: { id: string; textContent: string }) => { css = node; } },
  } });
  try {
    applyTheme(grinTheme);
    assert.ok(layoutReads > 0, 'first application resolves inherited tokens before new content mounts');
    let previousReads = layoutReads;
    applyTheme(grinTheme);
    assert.equal(layoutReads, previousReads, 'an unrelated store notification does not force layout');
    const revised = { ...grinTheme, tokens: { ...grinTheme.tokens, radiusLg: '32px' } };
    applyTheme(revised);
    assert.ok(layoutReads > previousReads, 'changed tokens resolve even when the theme ID stays the same');
    previousReads = layoutReads;
    const withCss = { ...revised, css: '.local-theme-panel { padding: 4px; }' };
    applyTheme(withCss);
    assert.ok(layoutReads > previousReads, 'theme stylesheet changes resolve before new content mounts');
    previousReads = layoutReads;
    applyTheme(withCss);
    assert.equal(layoutReads, previousReads, 'an unchanged stylesheet does not force layout');
    applyTheme(revised);
    assert.ok(layoutReads > previousReads, 'removing a stylesheet resolves changed presentation');
    previousReads = layoutReads;
    applyTheme(bitcoinTheme);
    assert.ok(layoutReads > previousReads, 'switching themes resolves the new inherited values');
    assert.ok(classes.has('smirk-theme-bitcoin'));
    assert.ok(!classes.has('smirk-theme-grin'));
    previousReads = layoutReads;
    applyTheme(bitcoinTheme);
    assert.equal(layoutReads, previousReads, 'repeated identical theme notifications stay cheap');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});
