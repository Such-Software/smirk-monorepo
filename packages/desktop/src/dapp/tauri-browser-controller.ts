/**
 * `TauriBrowserController`: `DappBrowserController` implementation
 * backed by Tauri 2.x webview windows.
 *
 * Each tab corresponds to a separate `WebviewWindow` created in the
 * Tauri Rust plugin (see `src-tauri/src/browser_plugin.rs`). The
 * TypeScript side is a thin proxy: it invokes Rust commands and
 * subscribes to Tauri events that the plugin emits whenever any
 * tab's state changes.
 *
 * Lifecycle:
 *
 *  1. `setInitScripts`: caches the scripts on the JS side AND
 *     forwards them to Rust so the plugin can apply them when it
 *     creates new webview windows.
 *  2. `open`: invokes `smirk_browser_open`, which allocates the
 *     initial webview window and emits the first state snapshot.
 *  3. `newTab` / `closeTab` / `switchTab`: round-trip through Rust
 *     to manage webview window lifecycle.
 *  4. `navigate` / `goBack` / `goForward` / `reload`: round-trip
 *     through Rust to drive the webview's loader.
 *  5. `setFrameRect`: coalesced JS-side (we debounce rapid calls
 *     during resize) and pushed to Rust on the trailing edge.
 *  6. `setPageRequestHandler`: registers a listener for the Rust
 *     plugin's `smirk:browser:page-request` event. Responses go back
 *     via `smirk_browser_respond_page_request`.
 *
 * The Rust side is responsible for:
 *  - Allocating webview windows with appropriate webview options
 *    (init scripts, CSP, sandbox).
 *  - Capturing navigation state changes and emitting events.
 *  - Forwarding `window.smirk` wire messages from the embedded page
 *    to the wallet webview.
 *
 * This file is intentionally a thin proxy. Logic that could live in
 * either Rust or TS should live in Rust where it has direct access to
 * the webview APIs; TS just round-trips.
 *
 * Each tab is a borderless `WebviewWindow` on the Rust side; this
 * controller's `invoke` calls drive the webview lifecycle. See
 * `browser_plugin.rs` for the architecture.
 */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import {
  type BrowserFrameRect,
  type BrowserSnapshot,
  type DappBrowserController,
  type PageRequest,
  type PageRequestHandler,
  type TabId,
  NotSupportedError,
  makeTabId,
} from '@smirk/dapp-browser';

// ======================================================================
// Tauri command + event channel names
// ======================================================================
//
// Single source of truth for the Rust ↔ TS channel surface. Update
// both this file and `browser_plugin.rs` together when adding new
// commands or events.
//
// Naming convention: snake_case for commands (Tauri convention),
// colon-separated for events (Tauri ergonomic).
// ======================================================================

const CMD_OPEN = 'smirk_browser_open';
const CMD_CLOSE = 'smirk_browser_close';
const CMD_SET_INIT_SCRIPTS = 'smirk_browser_set_init_scripts';
const CMD_NEW_TAB = 'smirk_browser_new_tab';
const CMD_CLOSE_TAB = 'smirk_browser_close_tab';
const CMD_SWITCH_TAB = 'smirk_browser_switch_tab';
const CMD_NAVIGATE = 'smirk_browser_navigate';
const CMD_GO_BACK = 'smirk_browser_go_back';
const CMD_GO_FORWARD = 'smirk_browser_go_forward';
const CMD_RELOAD = 'smirk_browser_reload';
const CMD_SET_FRAME_RECT = 'smirk_browser_set_frame_rect';
const CMD_HIDE_FRAME = 'smirk_browser_hide_frame';
const CMD_COMMIT_PAGE_REQUEST = 'smirk_browser_commit_page_request';
const CMD_CLAIM_PAGE_REQUEST = 'smirk_browser_claim_page_request';
const CMD_RESPOND_PAGE_REQUEST = 'smirk_browser_respond_page_request';

const EVT_SNAPSHOT = 'smirk:browser:snapshot';
const EVT_PAGE_REQUEST = 'smirk:browser:page-request';
const EVT_PAGE_CANCEL = 'smirk:browser:page-cancel';

// The init-script transport name. Must match the value passed to
// `getPageApiInjectionScript({ transport: { kind: 'tauri', event } })`.
export const TAURI_DAPP_RPC_EVENT = 'smirk:dapp:rpc';

// ======================================================================
// Controller
// ======================================================================

/**
 * Tauri implementation of `DappBrowserController`. See file header
 * for architecture notes.
 */
export class TauriBrowserController implements DappBrowserController {
  readonly requiresEffectGuard = true;
  private opened = false;
  private lifecycleRequest: 'open' | 'close' = 'close';
  private lifecycleResult: Promise<void> = Promise.resolve();
  private lifecycleSerial = 0;
  private lifecycleBlocked = false;
  private subscribers = new Set<(s: BrowserSnapshot) => void>();
  private pageRequestHandler: PageRequestHandler | null = null;
  private snapshotUnlisten: (() => void) | null = null;
  private pageRequestUnlisten: (() => void) | null = null;
  private pageCancelUnlisten: (() => void) | null = null;
  private readonly requestControllers = new Map<number,AbortController>();
  private latestSnapshot: BrowserSnapshot | null = null;
  private setRectTimer: number | null = null;
  private pendingRect: BrowserFrameRect | null = null;
  private frameUpdates: Promise<unknown> = Promise.resolve();

  // --------------------------------------------------------------------
  // Lifecycle
  // --------------------------------------------------------------------

  async open(): Promise<void> {
    if (this.lifecycleRequest === 'open') return this.lifecycleResult;
    this.lifecycleRequest = 'open';
    const serial = ++this.lifecycleSerial;
    this.opened = false;
    const result = this.queueFrameTask(async () => {
      try {
        if (this.lifecycleBlocked) throw new NotSupportedError('open', 'native lifecycle is uncertain; close() must succeed first');
        await invoke(CMD_OPEN);
        await this.attachListeners();
        if (serial === this.lifecycleSerial) this.opened = true;
      } catch (error) {
        this.lifecycleBlocked = true;
        this.detachListeners();
        throw error;
      }
    });
    this.lifecycleResult = result;
    return result;
  }

  async close(): Promise<void> {
    if (this.lifecycleRequest === 'close' && !this.lifecycleBlocked) return this.lifecycleResult;
    this.lifecycleRequest = 'close';
    ++this.lifecycleSerial;
    this.opened = false;
    this.cancelFrameRect();
    const result = this.queueFrameTask(async () => {
      this.detachListeners();
      try {
        await invoke(CMD_CLOSE);
        this.lifecycleBlocked = false;
      } catch (error) {
        this.lifecycleBlocked = true;
        throw error;
      } finally {
        this.latestSnapshot = null;
      }
    });
    this.lifecycleResult = result;
    return result;
  }

  // --------------------------------------------------------------------
  // Init scripts
  // --------------------------------------------------------------------

  async setInitScripts(scripts: readonly string[]): Promise<void> {
    await invoke(CMD_SET_INIT_SCRIPTS, { scripts });
  }

  // --------------------------------------------------------------------
  // Tab management
  // --------------------------------------------------------------------

  async newTab(url?: string): Promise<TabId> {
    this.assertOpen('newTab');
    const id = await invoke<string>(CMD_NEW_TAB, { url: url ?? null });
    return makeTabId(id);
  }

  async closeTab(id: TabId): Promise<void> {
    this.assertOpen('closeTab');
    await invoke(CMD_CLOSE_TAB, { id });
  }

  async switchTab(id: TabId): Promise<void> {
    this.assertOpen('switchTab');
    await invoke(CMD_SWITCH_TAB, { id });
  }

  async listTabs() {
    this.assertOpen('listTabs');
    return this.latestSnapshot?.tabs ?? [];
  }

  async activeTab() {
    this.assertOpen('activeTab');
    if (!this.latestSnapshot) {
      throw new NotSupportedError('activeTab', 'no snapshot yet');
    }
    return this.latestSnapshot.activeTab;
  }

  // --------------------------------------------------------------------
  // Per-tab navigation
  // --------------------------------------------------------------------

  async navigate(url: string, tab?: TabId): Promise<void> {
    this.assertOpen('navigate');
    await invoke(CMD_NAVIGATE, { url, tab: tab ?? null });
  }

  async goBack(tab?: TabId): Promise<void> {
    this.assertOpen('goBack');
    await invoke(CMD_GO_BACK, { tab: tab ?? null });
  }

  async goForward(tab?: TabId): Promise<void> {
    this.assertOpen('goForward');
    await invoke(CMD_GO_FORWARD, { tab: tab ?? null });
  }

  async reload(tab?: TabId): Promise<void> {
    this.assertOpen('reload');
    await invoke(CMD_RELOAD, { tab: tab ?? null });
  }

  // --------------------------------------------------------------------
  // Frame positioning (debounced to avoid hammering Rust during resize)
  // --------------------------------------------------------------------

  async setFrameRect(rect: BrowserFrameRect): Promise<void> {
    this.assertOpen('setFrameRect');
    this.pendingRect = { ...rect };
    if (this.setRectTimer !== null) return;
    // Coalesce resize measurements. Hide cancels the pending measurement;
    // all native frame commands share one queue, including an in-flight rect.
    this.setRectTimer = window.setTimeout(() => {
      this.setRectTimer = null;
      const next = this.pendingRect;
      this.pendingRect = null;
      if (!next || !this.opened) return;
      void this.queueFrameCommand(CMD_SET_FRAME_RECT, { rect: next }).catch((e) => {
        console.warn('[TauriBrowserController] setFrameRect failed:', e);
      });
    }, 120);
  }

  async hideFrame(): Promise<void> {
    this.assertOpen('hideFrame');
    this.cancelFrameRect();
    await this.queueFrameCommand(CMD_HIDE_FRAME);
  }

  private cancelFrameRect(): void {
    if (this.setRectTimer !== null) window.clearTimeout(this.setRectTimer);
    this.setRectTimer = null;
    this.pendingRect = null;
  }

  private queueFrameCommand(command: string, args?: Record<string, unknown>): Promise<unknown> {
    return this.queueFrameTask(() => invoke(command, args));
  }

  private queueFrameTask<T>(task: () => Promise<T>): Promise<T> {
    const result = this.frameUpdates.then(task);
    // A failed operation must not strand a later explicit hide or close.
    this.frameUpdates = result.catch(() => undefined);
    return result;
  }

  // --------------------------------------------------------------------
  // Subscription
  // --------------------------------------------------------------------

  subscribe(listener: (s: BrowserSnapshot) => void): () => void {
    this.subscribers.add(listener);
    // Emit the latest snapshot synchronously so consumers don't have
    // to read state separately.
    if (this.latestSnapshot) listener(this.latestSnapshot);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  // --------------------------------------------------------------------
  // Wallet RPC bridge
  // --------------------------------------------------------------------

  setPageRequestHandler(handler: PageRequestHandler | null): void {
    this.pageRequestHandler = handler;
  }

  // --------------------------------------------------------------------
  // Internal listener wiring
  // --------------------------------------------------------------------

  private async attachListeners(): Promise<void> {
    this.snapshotUnlisten = await listen<BrowserSnapshot>(EVT_SNAPSHOT, (e) => {
      this.latestSnapshot = e.payload;
      for (const sub of this.subscribers) sub(e.payload);
    });

    this.pageCancelUnlisten = await listen<{requestId:number}>(EVT_PAGE_CANCEL, event => {
      this.requestControllers.get(event.payload?.requestId)?.abort();
    });
    this.pageRequestUnlisten = await listen<{ requestId: number }>(EVT_PAGE_REQUEST, async (event) => {
      const handler = this.pageRequestHandler;
      if (!handler || !Number.isSafeInteger(event.payload?.requestId)) return;
      const requestId = event.payload.requestId;
      const controller = new AbortController();this.requestControllers.set(requestId,controller);
      let claimed: { origin: string; tab: TabId; payload: unknown };
      try { claimed = await invoke(CMD_CLAIM_PAGE_REQUEST, { requestId }); } catch { this.requestControllers.delete(requestId); return; }
      if (controller.signal.aborted) { this.requestControllers.delete(requestId); return; }
      const freeze = (v:unknown):unknown => { if(v && typeof v==='object'){for(const child of Object.values(v))freeze(child);Object.freeze(v);}return v; };
      const payload=freeze(structuredClone(claimed.payload));
      let committed:Promise<void>|undefined;
      const effect=Object.freeze({signal:controller.signal,commit:()=>committed ??= invoke<void>(CMD_COMMIT_PAGE_REQUEST,{requestId})});
      const pageReq: PageRequest = Object.freeze({ origin: claimed.origin, tab: claimed.tab, request: payload, effect });
      let response: unknown;
      try { response = await handler(pageReq); }
      catch { response = { type: 'SMIRK_RESPONSE', v: 1, id: (claimed.payload as { id?: number }).id ?? 0, error: { code: 'INTERNAL', message: 'Wallet request failed.' } }; }
      try { await invoke(CMD_RESPOND_PAGE_REQUEST, { requestId, response }); } catch { /* Navigation or close retired the request. */ } finally { this.requestControllers.delete(requestId); }
    });
  }

  private detachListeners(): void {
    for (const controller of this.requestControllers.values()) controller.abort();
    this.requestControllers.clear();
    this.pageCancelUnlisten?.();
    this.pageCancelUnlisten = null;
    this.snapshotUnlisten?.();
    this.snapshotUnlisten = null;
    this.pageRequestUnlisten?.();
    this.pageRequestUnlisten = null;
  }

  private assertOpen(op: string): void {
    if (!this.opened) {
      throw new NotSupportedError(op, 'controller is closed — call open() first');
    }
  }
}
