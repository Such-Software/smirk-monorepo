/**
 * Where a live swap is running, so a reopened popup can bring that window forward instead of starting another.
 * The swap window publishes its own tab and window IDs with a heartbeat; the popup reads them. Public metadata only:
 * no amounts, keys or swap identifiers. A record from another wallet or one that stopped heartbeating is ignored.
 */
export const ACTIVE_SWAP_KEY = 'smirk.active-swap.v1';
export const ACTIVE_SWAP_HEARTBEAT_MS = 15_000;
export const ACTIVE_SWAP_STALE_MS = 45_000;
export interface ActiveSwapRecord { readonly schema: 1; readonly tabId: number; readonly windowId: number; readonly fingerprint: string; readonly updatedAt: number }
export interface ActiveSwapPresenceApi {
  get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; remove(key: string): Promise<void>;
  currentTab(): Promise<Readonly<{ id: number; windowId: number }> | null>;
  focus(tabId: number, windowId: number): Promise<void>;
  now(): number;
}
const id = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
function parse(value: unknown): ActiveSwapRecord | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (row.schema !== 1 || !id(row.tabId) || !id(row.windowId) || typeof row.fingerprint !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(row.fingerprint) || !id(row.updatedAt)) return null;
  return Object.freeze({ schema: 1, tabId: row.tabId, windowId: row.windowId, fingerprint: row.fingerprint, updatedAt: row.updatedAt });
}
/** The extension's own APIs: session storage, the current tab, and tab plus window focus. */
export function chromeActiveSwapPresence(): ActiveSwapPresenceApi | null {
  const c = (globalThis as { chrome?: typeof chrome }).chrome;
  if (!c?.storage?.session || !c.tabs?.update || !c.windows?.update) return null;
  return {
    async get(key) { return (await c.storage.session.get(key))[key]; },
    async set(key, value) { await c.storage.session.set({ [key]: value }); },
    async remove(key) { await c.storage.session.remove(key); },
    async currentTab() { const tab = typeof c.tabs.getCurrent === 'function' ? await c.tabs.getCurrent() : undefined; return tab && id(tab.id) && id(tab.windowId) ? { id: tab.id, windowId: tab.windowId } : null; },
    async focus(tabId, windowId) { await c.tabs.update(tabId, { active: true }); await c.windows.update(windowId, { focused: true }); },
    now: () => Date.now(),
  };
}
/** Called by the swap window while it holds a live swap. Returns false when this surface is not a tab. */
export async function publishActiveSwap(api: ActiveSwapPresenceApi, fingerprint: string): Promise<boolean> {
  const tab = await api.currentTab(); if (!tab) return false;
  await api.set(ACTIVE_SWAP_KEY, { schema: 1, tabId: tab.id, windowId: tab.windowId, fingerprint, updatedAt: api.now() });
  return true;
}
/** Remove the record only if it is this tab's, so a second window never erases the first one's presence. */
export async function clearActiveSwap(api: ActiveSwapPresenceApi): Promise<void> {
  const tab = await api.currentTab(), current = parse(await api.get(ACTIVE_SWAP_KEY));
  if (tab && current && current.tabId === tab.id) await api.remove(ACTIVE_SWAP_KEY);
}
export async function readActiveSwap(api: ActiveSwapPresenceApi, fingerprint: string): Promise<ActiveSwapRecord | null> {
  const record = parse(await api.get(ACTIVE_SWAP_KEY)), now = api.now();
  if (!record || record.fingerprint !== fingerprint || record.updatedAt > now + 60_000 || now - record.updatedAt > ACTIVE_SWAP_STALE_MS) return null;
  return record;
}
/** Bring the swap tab and its window forward. A tab that no longer exists drops its record and reports false. */
export async function focusActiveSwap(api: ActiveSwapPresenceApi, record: ActiveSwapRecord): Promise<boolean> {
  try { await api.focus(record.tabId, record.windowId); return true; }
  catch { const current = parse(await api.get(ACTIVE_SWAP_KEY)); if (current && current.tabId === record.tabId) await api.remove(ACTIVE_SWAP_KEY); return false; }
}
