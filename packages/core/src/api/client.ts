/**
 * Base API client with request handling, retry policy, and bearer-token auth.
 */

import { isOwnedOrdinaryXmrDecoyRead } from './ordinary-xmr-decoy-read';

// Canonical public v0.3 backend. Real builds pass VITE_SMIRK_BACKEND_URL and a
// stored selection overrides this; it is only the last-resort fallback.
const DEFAULT_API_BASE = 'https://api.smirk.cash/api/v1';

// Use globalThis to store the access token so it's shared across all module
// instances. This is needed because Vite's chunking can create multiple
// copies of this module, each with its own `let accessToken` if we held the
// token in a module-level closure.
const GLOBAL_TOKEN_KEY = '__smirk_api_token__';
// Shared across bundled ApiClient copies. The marker contains no credential.
const GLOBAL_AUTH_SESSION_KEY = '__smirk_api_session_identity__';

function getGlobalToken(): string | null {
  return ((globalThis as Record<string, unknown>)[GLOBAL_TOKEN_KEY] as string | null) ?? null;
}

function setGlobalToken(token: string | null): void {
  const globals = globalThis as Record<string, unknown>;
  if (getGlobalToken() !== token || getRejectedToken() === token)
    globals[GLOBAL_AUTH_SESSION_KEY] = token ? Object.freeze({}) : null;
  globals[GLOBAL_TOKEN_KEY] = token;
}

// The access token the backend last refused, held beside the token itself for
// the same multiple-module-copies reason. Background polls read it so they stop
// presenting a dead token (see `ApiClient.isSessionRejected`).
const GLOBAL_REJECTED_TOKEN_KEY = '__smirk_api_token_rejected__';

function getRejectedToken(): string | null {
  return ((globalThis as Record<string, unknown>)[GLOBAL_REJECTED_TOKEN_KEY] as string | null) ?? null;
}

function setRejectedToken(token: string | null): void {
  (globalThis as Record<string, unknown>)[GLOBAL_REJECTED_TOKEN_KEY] = token;
}

export interface ApiResponse<T> {
  data?: T;
  error?: string;
  /** HTTP status code (when available). Useful for detecting 401, 429, etc. */
  status?: number;
  /** Machine-readable error code from backend (e.g. `AUTH_TOKEN_EXPIRED`). */
  code?: string;
}

/** Explicit response limits with caller cancellation. No automatic retry is added. */
export interface BoundedReadOptions {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  /** Captured operation authority, checked before dispatch and after each await. */
  readonly assertCurrent?: () => void;
  /** Registers actual fetch/body retirement; callers retain authority locks until it settles. */
  readonly trackTerminal?: (terminal: Promise<void>) => void;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const BOUNDED_READ_TIMEOUT_MS = 10_000;
// The light wallet server polls for newly registered accounts every ten seconds.
export const SETTLEMENT_WATCH_REGISTRATION_TIMEOUT_MS = 20_000;
const XMR_DECOY_PREFETCH_TIMEOUT_MS = 60_000;

const ORDINARY_XMR_DECOY_TIMEOUT_MS = 30_000;
// The ordinary ledger can select 64 inputs and requests one spare decoy bucket.
const MAX_ORDINARY_XMR_DECOY_BUCKETS = 65;

function boundedReadTimeoutLimit(endpoint: string, options: RequestInit, style: WalletApiStyle, read: BoundedReadOptions): number {
  // EigenSwap verifies genesis and tips over Tor. Admit its complete read
  // budget only for these small, cancellable, uncacheable network checks.
  if (style === 'namespaced' && read.timeoutMs === 60_000 &&
      typeof read.assertCurrent === 'function' && read.maxResponseBytes <= 16_384 &&
      options.redirect === 'error' && options.cache === 'no-store' &&
      ((endpoint === '/wallet/btc/header' && options.method === 'POST' && options.body === '{"height":0}') ||
       (endpoint === '/wallet/heights' && options.method === 'GET' && options.body === undefined))) {
    return 60_000;
  }
  if (style === 'namespaced' && (endpoint === '/wallet/lws/wow_watch' || endpoint === '/wallet/lws/xmr_watch') &&
      options.method === 'POST' && options.redirect === 'error' && options.cache === 'no-store' &&
      typeof options.body === 'string' && options.body.length <= 512 && read.maxResponseBytes <= 4096 &&
      typeof read.assertCurrent === 'function' && typeof read.trackTerminal === 'function') {
    return SETTLEMENT_WATCH_REGISTRATION_TIMEOUT_MS;
  }
  if (!(read.timeoutMs > BOUNDED_READ_TIMEOUT_MS) || style !== 'namespaced' ||
      endpoint !== '/wallet/lws/random_outs' || options.method !== 'POST' || options.redirect !== 'error' ||
      typeof options.body !== 'string' || options.body.length > 320) return BOUNDED_READ_TIMEOUT_MS;
  try {
    const body = JSON.parse(options.body);
    if (body === null || typeof body !== 'object' || Object.keys(body).length !== 3 ||
        body.asset !== 'xmr' || body.count !== 15 || !Array.isArray(body.amounts) ||
        !body.amounts.every((amount: unknown) => amount === '0')) return BOUNDED_READ_TIMEOUT_MS;
    if (body.amounts.length === 1 && options.body.length <= 128) return XMR_DECOY_PREFETCH_TIMEOUT_MS;
    if (body.amounts.length >= 2 && body.amounts.length <= MAX_ORDINARY_XMR_DECOY_BUCKETS &&
        isOwnedOrdinaryXmrDecoyRead(read) && typeof read.trackTerminal === 'function' && read.maxResponseBytes <= 1024 * 1024) {
      return ORDINARY_XMR_DECOY_TIMEOUT_MS;
    }
  } catch { /* Invalid JSON retains the default read limit. */ }
  return BOUNDED_READ_TIMEOUT_MS;
}
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 500;

// SECURITY: do not reintroduce a body-logging debug switch here. Earlier
// revisions had a `DEBUG_ENDPOINTS` list that `console.log`'d full request
// + response JSON for `/grin/`, `/tips/social`, and `/prices`, including
// `encrypted_key`, slatepacks, and view-key adjacent data. Browser console
// is exposed to crash dumps, screen-share screenshots, and any other
// extension with devtools access. For ad-hoc debugging use Chrome's
// Network panel; never log the body here.

/**
 * Base API client with bearer-token authentication. Subclassed by
 * `SmirkApi` (in `./index.ts`) which mixes in domain-specific methods.
 *
 * Construct directly only if you need to point at a non-default backend
 * (test fixtures, local dev); most callers should use the singleton
 * `api` exported from `./index.ts`.
 */
/** Wallet UTXO route dialect. `flat` (default) targets the legacy backend
 *  (`/wallet/balance`); `namespaced` targets smirk-backend-core
 *  (`/wallet/utxo/balance`). LWS and Grin routes are identical across both. */
export type WalletApiStyle = 'flat' | 'namespaced';

/**
 * A route below `fetch` (linking design W4). The client always builds the
 * canonical URL, and everything bound to it (NIP-98 `u` tags, rotation and
 * erasure proofs) stays bound to it. A transport only changes how the bytes
 * travel: through Tor, to the backend's onion, over a LAN pin. It must not
 * fall back to a route the user did not choose; failing is correct.
 */
export type BackendTransport = (url: string, init: RequestInit) => Promise<Response>;

export class ApiClient {
  protected baseUrl: string;
  private backendGeneration = 0;
  private readonly backendListeners = new Set<() => void>();
  protected walletApiStyle: WalletApiStyle = 'flat';
  private transport: BackendTransport | null = null;

  constructor(baseUrl: string = DEFAULT_API_BASE) {
    this.baseUrl = baseUrl;
  }

  /** Install a route below `fetch` (see {@link BackendTransport}), or `null`
   *  for the platform's own `fetch`. The URL, the session and every signed
   *  binding are unchanged, so switching routes needs no re-authentication. */
  setTransport(transport: BackendTransport | null): void {
    this.transport = transport;
  }

  /** Whether a transport other than the platform's `fetch` is installed. */
  hasTransport(): boolean {
    return this.transport !== null;
  }

  private send(url: string, init: RequestInit): Promise<Response> {
    return this.transport ? this.transport(url, init) : fetch(url, init);
  }

  /** Point the client at a different backend. Call once at shell startup via
   *  `initSmirkApi` (before the first request) so the wallet is not locked to
   *  the production default and can target staging, local, or a self-hosted
   *  backend. */
  setBaseUrl(baseUrl: string): void {
    if (baseUrl === this.baseUrl) return;
    // Revoke old-route authentication before any observer can use the new route.
    setGlobalToken(null); setRejectedToken(null);
    this.baseUrl = baseUrl;
    this.backendGeneration++;
    this.notifyBackendChanges();
  }

  /** The configured backend base URL. Callers that must build an absolute URL
   *  (e.g. the NIP-98 `u` tag) read it here. */
  getBackendGeneration(): number { return this.backendGeneration; }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  /** Select the wallet UTXO route dialect (see {@link WalletApiStyle}). Set
   *  once at startup when targeting a smirk-backend-core instance. */
  setWalletApiStyle(style: WalletApiStyle): void {
    if (style === this.walletApiStyle) return;
    setGlobalToken(null); setRejectedToken(null);
    this.walletApiStyle = style;
    this.backendGeneration++;
    this.notifyBackendChanges();
  }

  getWalletApiStyle(): WalletApiStyle {
    return this.walletApiStyle;
  }

  /** Synchronous readonly routing notification. Subscribers read the current tuple. */
  subscribeBackendChanges(listener: () => void): () => void {
    if (typeof listener !== 'function') throw new TypeError('Backend observer must be a function.');
    this.backendListeners.add(listener);
    return () => { this.backendListeners.delete(listener); };
  }

  private notifyBackendChanges(): void {
    const failures: unknown[] = [];
    for (const listener of [...this.backendListeners]) {
      if (!this.backendListeners.has(listener)) continue;
      try { listener(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures,
      'Backend configuration changed, but observation failed. The change was not rolled back.');
  }

  /** Install the session token (or clear it with `null`). A new token is
   *  presumed live, so this also clears any earlier rejection. */
  setAccessToken(token: string | null): void {
    setGlobalToken(token);
    setRejectedToken(null);
  }

  /** Pin one authenticated destination for an explicitly approved future disclosure. */
  captureAuthenticatedBackend(): Readonly<{ url: string; sameDestination(): boolean; current(): boolean }> | null {
    const identity = () => (globalThis as Record<string, unknown>)[GLOBAL_AUTH_SESSION_KEY];
    const session = identity(), generation = this.backendGeneration, url = this.baseUrl;
    if (!session || !getGlobalToken() || this.isSessionRejected()) return null;
    return Object.freeze({
      url,
      sameDestination: () => this.backendGeneration === generation,
      current: () => identity() === session && this.backendGeneration === generation && !this.isSessionRejected(),
    });
  }

  getAccessToken(): string | null {
    return getGlobalToken();
  }

  /**
   * True once the backend has refused the CURRENT access token, until the next
   * bootstrap or unlock installs another one with `setAccessToken`.
   *
   * v0.3.0 never refreshes its token, so a popup or desktop window left open
   * past the token's lifetime polled the inbox and tip routes with the expired
   * token once a minute for hours, every request a 401. Background polls check
   * this before each tick and skip it instead.
   *
   * Only a 401 to a GET that carried the session bearer counts. On
   * smirk-backend-core a GET answers 401 only when the bearer itself is refused;
   * several POST handlers also answer 401 for a bad proof in the body (a NIP-98
   * action, a link nonce, an erasure proof), which says nothing about the token.
   */
  isSessionRejected(): boolean {
    const token = getGlobalToken();
    return token !== null && getRejectedToken() === token;
  }

  async request<T>(
    endpoint: string,
    options: RequestInit & { timeoutMs?: number; boundedRead?: BoundedReadOptions } = {},
  ): Promise<ApiResponse<T>> {
    if (options.boundedRead !== undefined) {
      const { boundedRead, timeoutMs: _timeoutMs, ...requestOptions } = options;
      return this.boundedRequest<T>(endpoint, requestOptions, boundedRead);
    }
    const accessToken = getGlobalToken();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };

    // A caller-supplied Authorization (e.g. the NIP-98 `Nostr <token>` used for
    // sign-in) takes precedence over the session Bearer.
    if (accessToken && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${accessToken}`;
    }

    const url = `${this.baseUrl}${endpoint}`;

    // Cover the response body too. A native bridge may ignore AbortSignal.
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (options.signal?.aborted) return { error: 'Request cancelled' };
    options.signal?.addEventListener('abort', abort, { once: true });
    const timeoutId = setTimeout(abort, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => {
        reject(new DOMException('Request aborted', 'AbortError'));
      }, { once: true });
    });
    const bounded = <V>(read: Promise<V>) => Promise.race([read, cancelled]);
    try {
      const response = await bounded(this.send(url, {
        ...options,
        headers,
        signal: controller.signal,
      }));

      // Record the refusal against the token this request carried. A refusal
      // that lands after a re-bootstrap installed a new token names the old
      // one, so it never marks the new one (`isSessionRejected` compares).
      if (
        response.status === 401 &&
        accessToken !== null &&
        headers['Authorization'] === `Bearer ${accessToken}` &&
        (options.method ?? 'GET').toUpperCase() === 'GET'
      ) {
        setRejectedToken(accessToken);
      }

      if (!response.ok) {
        // Try JSON first (our backend's normal { error, code } shape).
        // Many failure paths bypass this: tower-governor 429s return
        // empty bodies, nginx 502/503 returns HTML, and, critically,
        // axum's Json extractor rejection at 422 returns a *plain
        // string* explaining what was wrong with the body shape ("...
        // missing field `signed_timestamp` ..."). Capturing that
        // string is the difference between a useful HTTP 422 error
        // and "HTTP 422" with no context.
        //
        // Read the body as text once and try to JSON.parse it. If
        // that fails, use the text directly as the error message.
        let bodyText = '';
        try {
          bodyText = await bounded(response.text());
        } catch (error) {
          if (controller.signal.aborted) throw error;
          /* empty body or read failure: leave bodyText '' */
        }
        let bodyJson: { error?: string; code?: string } = {};
        if (bodyText.trim().startsWith('{')) {
          try {
            bodyJson = JSON.parse(bodyText);
          } catch {
            /* not JSON; fall through to text-body fallback */
          }
        }
        const error =
          bodyJson.error ||
          (bodyText && bodyText.trim().length > 0
            ? bodyText.trim().slice(0, 300)
            : `HTTP ${response.status}`);
        return {
          error,
          status: response.status,
          ...(bodyJson.code !== undefined ? { code: bodyJson.code } : {}),
        };
      }

      const data = await bounded(response.json());
      return { data, status: response.status };
    } catch (err) {
      const message =
        err instanceof Error
          ? err.name === 'AbortError'
            ? (options.signal?.aborted ? 'Request cancelled' : 'Request timed out')
            : err.message
          : 'Network error';
      return { error: message };
    } finally {
      clearTimeout(timeoutId);
      options.signal?.removeEventListener('abort', abort);
    }
  }

  /** Opt-in read transport. The timer includes headers, body streaming and parsing. */
  private async boundedRequest<T>(endpoint: string, options: RequestInit, read: BoundedReadOptions): Promise<ApiResponse<T>> {
    const limit = boundedReadTimeoutLimit(endpoint, options, this.walletApiStyle, read);
    if (!Number.isSafeInteger(read.maxResponseBytes) || read.maxResponseBytes < 1 ||
        !Number.isFinite(read.timeoutMs) || read.timeoutMs <= 0 || read.timeoutMs > limit) {
      // This transport owns dispatch. A refusal here has no fetch or body left to retire.
      read.trackTerminal?.(Promise.resolve());
      return { error: 'Invalid bounded read limits', code: 'BOUNDED_INVALID_OPTIONS' };
    }
    const startedAt = performance.now();
    const controller = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let responseBody: ReadableStream<Uint8Array> | null | undefined;
    let failure = 'BOUNDED_ABORTED';
    let rejectAbort!: (reason: Error) => void;
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
    // Keep the rejection handled even when cancellation precedes the first await.
    void aborted.catch(() => {});
    let retire!: () => void;
    const terminal = new Promise<void>(resolve => { retire = resolve; });
    const cleanup = new Set<Promise<unknown>>();
    let finishing = false, cancellation: Promise<unknown> | undefined;
    const retired = () => { if (finishing && cleanup.size === 0) retire(); };
    const own = (job: Promise<unknown>) => {
      cleanup.add(job);
      void job.then(() => { cleanup.delete(job); retired(); }, () => { cleanup.delete(job); retired(); });
    };
    const cancelReader = () => {
      if (cancellation) return;
      try {
        if (reader) cancellation = reader.cancel();
        else if (responseBody) cancellation = responseBody.cancel();
        if (cancellation) own(cancellation);
      } catch { /* The caller's AbortController remains the transport cancellation authority. */ }
    };
    const onInternalAbort = () => { cancelReader(); rejectAbort(new Error(failure)); };
    const onCallerAbort = () => { failure = 'BOUNDED_ABORTED'; controller.abort(); };
    controller.signal.addEventListener('abort', onInternalAbort, { once: true });
    read.signal.addEventListener('abort', onCallerAbort, { once: true });
    const timeoutId = setTimeout(() => { failure = 'BOUNDED_TIMEOUT'; controller.abort(); }, read.timeoutMs);
    const accessToken = getGlobalToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(options.headers as Record<string, string>) };
    if (accessToken && !headers['Authorization']) headers['Authorization'] = `Bearer ${accessToken}`;
    const check = () => {
      try { read.assertCurrent?.(); }
      catch { failure = 'BOUNDED_AUTHORITY_CHANGED'; controller.abort(); }
      if (performance.now() - startedAt >= read.timeoutMs) { failure = 'BOUNDED_TIMEOUT'; controller.abort(); }
      if (controller.signal.aborted) throw new Error(failure);
    };
    try {
      read.trackTerminal?.(terminal);
      if (read.signal.aborted) onCallerAbort();
      check();
      const pending = this.send(`${this.baseUrl}${endpoint}`, { ...options, headers, signal: controller.signal });
      // A fetch implementation may settle after cancellation. Its body is cleanup only.
      own(pending.then((response) => {
        if (controller.signal.aborted && response.body) {
          try { own(response.body.cancel()); } catch { /* An already closed body has no reader to retain. */ }
        }
      }, () => {}));
      const response = await Promise.race([pending, aborted]);
      responseBody = response.body;
      check();
      if (response.status === 401 && accessToken !== null && headers['Authorization'] === `Bearer ${accessToken}` &&
          (options.method ?? 'GET').toUpperCase() === 'GET') setRejectedToken(accessToken);
      if (!response.body) return { error: 'Bounded response body unavailable', code: 'BOUNDED_BODY_UNAVAILABLE' };
      reader = response.body.getReader();
      const advertised = response.headers.get('content-length');
      if (advertised !== null && (!/^\d+$/.test(advertised) || !Number.isSafeInteger(Number(advertised)) || Number(advertised) > read.maxResponseBytes)) {
        return { error: 'Bounded response exceeds byte limit', code: 'BOUNDED_BODY_LIMIT' };
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const chunk = await Promise.race([reader.read(), aborted]);
        check();
        if (chunk.done) break;
        if (!(chunk.value instanceof Uint8Array) || chunk.value.byteLength > read.maxResponseBytes - size) {
          return { error: 'Bounded response exceeds byte limit', code: 'BOUNDED_BODY_LIMIT' };
        }
        size += chunk.value.byteLength;
        // Empty chunks carry no bytes and must not grow the retained chunk array.
        if (chunk.value.byteLength > 0) chunks.push(chunk.value.slice());
      }
      check();
      // Error bodies obey the same byte limit, but their contents never escape.
      if (!response.ok) return { error: 'Bounded read HTTP failure', code: 'BOUNDED_HTTP_ERROR', status: response.status };
      const bytes = new Uint8Array(size);
      let cursor = 0;
      for (const chunk of chunks) { bytes.set(chunk, cursor); cursor += chunk.byteLength; }
      const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as T;
      check();
      return { data, status: response.status };
    } catch {
      return { error: 'Bounded read failed', code: controller.signal.aborted ? failure : 'BOUNDED_TRANSPORT_OR_JSON' };
    } finally {
      clearTimeout(timeoutId);
      read.signal.removeEventListener('abort', onCallerAbort);
      controller.signal.removeEventListener('abort', onInternalAbort);
      cancelReader();
      finishing = true; retired();
      const release = () => { try { reader?.releaseLock(); } catch { /* A pending reader remains owned by its cancellation job. */ } };
      if (read.trackTerminal) void terminal.then(release);
      else release();
    }
  }

  /**
   * Make a request with automatic retry on 5xx errors and network failures.
   *
   * Does NOT retry on 4xx (client errors); those need caller intervention.
   *
   * Use only for **idempotent** operations (GETs, refresh tokens,
   * check-restore, confirm-sweep). Non-idempotent POSTs (tip creation,
   * claims) MUST use plain `request()` to avoid double-spending side
   * effects on transient network failures.
   */
  async retryableRequest<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<ApiResponse<T>> {
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      const result = await this.request<T>(endpoint, options);

      // Success or client error (4xx): don't retry.
      if (result.data || (result.status && result.status < 500)) {
        return result;
      }

      // Last attempt: return whatever we got.
      if (attempt === MAX_RETRIES - 1) {
        return result;
      }

      // Exponential backoff between attempts: 500ms, then 1000ms.
      const delay = RETRY_BASE_MS * Math.pow(2, attempt);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }

    return { error: 'Max retries exceeded' };
  }
}
