/**
 * Shared draft store: form inputs and step markers survive a popup that loses focus and is destroyed.
 *
 * - Backed by a PlatformStorage (chrome.storage.session in the extension; any adapter on desktop).
 * - Every entry carries a scope (wallet fingerprint) and an expiry. A scope mismatch or an expired entry is deleted on read.
 * - Cleared on lock and on wallet switch (clearUiDrafts).
 * - Never persists secrets: names that look secret are refused, and refused values are dropped, not truncated.
 * - Route and wizard state already persist in SessionStateStore; this covers component-local form state.
 */
import type { PlatformStorage } from '@smirk/core';

const PREFIX = 'smirk.ui-draft.v1:';
const INDEX = 'smirk.ui-draft.v1.index';
export const UI_DRAFT_TTL_MS = 30 * 60 * 1000;
const MAX_BYTES = 16 * 1024;
const SECRET_NAME = /mnemonic|seed|pass(word|phrase)?\b|secret|priv(ate)?[-_ ]?key|\bwif\b|xprv|spend[-_ ]?key|view[-_ ]?key|\bpin\b|backup[-_ ]?file/i;

interface Envelope { readonly v: 1; readonly scope: string; readonly savedAt: number; readonly value: unknown }

/** True when the name or any nested key looks like secret material. */
export function containsSecretName(value: unknown, depth = 0): boolean {
  if (depth > 6 || value === null || typeof value !== 'object') return false;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (SECRET_NAME.test(k) || containsSecretName(v, depth + 1)) return true;
  return false;
}

export class UiDraftStore {
  constructor(private readonly storage: PlatformStorage, private readonly now: () => number = Date.now) {}
  private async names(): Promise<string[]> { try { const v = await this.storage.get<string[]>(INDEX); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; } catch { return []; } }
  async save(name: string, scope: string, value: unknown): Promise<boolean> {
    if (!/^[a-z0-9._:-]{1,64}$/i.test(name) || SECRET_NAME.test(name) || containsSecretName(value)) return false;
    let text: string; try { text = JSON.stringify(value); } catch { return false; }
    if (text === undefined || text.length > MAX_BYTES) return false;
    try {
      await this.storage.set<Envelope>(PREFIX + name, { v: 1, scope, savedAt: this.now(), value: JSON.parse(text) });
      const names = await this.names(); if (!names.includes(name)) await this.storage.set(INDEX, [...names, name].slice(-64));
      return true;
    } catch { return false; }
  }
  async load<T>(name: string, scope: string): Promise<T | null> {
    try {
      const e = await this.storage.get<Envelope>(PREFIX + name);
      if (!e || e.v !== 1) return null;
      if (e.scope !== scope || this.now() - e.savedAt > UI_DRAFT_TTL_MS || e.savedAt > this.now() + 60000) { await this.remove(name); return null; }
      return e.value as T;
    } catch { return null; }
  }
  async remove(name: string): Promise<void> { try { await this.storage.remove(PREFIX + name); } catch { /* best effort */ } }
  /** Lock, wallet switch and sign-out. Removes every draft, including ones from other scopes. */
  async clear(): Promise<void> {
    const names = await this.names();
    await Promise.all(names.map(n => this.remove(n)));
    try { await this.storage.remove(INDEX); } catch { /* best effort */ }
  }
}
