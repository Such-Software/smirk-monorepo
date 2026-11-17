/**
 * A `WebSocket` that can be routed through Tor (v0.3.3 T2).
 *
 * Imported FIRST in `main.ts`, as a side effect: libraries such as
 * nostr-tools read the global `WebSocket` once, when their module loads, and
 * the wallet's modules load before Tor can be set up. So the global is
 * replaced up front by a class that decides per connection: while a route is
 * set (Tor is on) every new socket goes through it; otherwise the native
 * `WebSocket`, exactly as before.
 *
 * This module must not import `@smirk/core` or anything that loads it.
 */

type Route = (url: string, protocols?: string | string[]) => WebSocket;

const Native: typeof WebSocket | undefined = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
let route: Route | null = null;
/** Native sockets opened while no route was set, so that turning Tor on
 *  can close them and their owners reconnect through Tor. */
const direct = new Set<WeakRef<WebSocket>>();

/** Sets or clears the route for new sockets. Setting a route closes the
 *  sockets that are open directly; the libraries that own them reconnect,
 *  through the route. */
export function setWebSocketRoute(next: Route | null): void {
  route = next;
  if (!next) return;
  for (const reference of direct) {
    const socket = reference.deref();
    direct.delete(reference);
    if (socket && socket.readyState < 2) socket.close(1001, 'reconnecting through Tor');
  }
}

if (Native) {
  class SwitchingWebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    constructor(url: string | URL, protocols?: string | string[]) {
      const text = String(url);
      if (route) return route(text, protocols) as unknown as SwitchingWebSocket;
      const socket = new Native!(text, protocols);
      direct.add(new WeakRef(socket));
      return socket as unknown as SwitchingWebSocket;
    }

    static [Symbol.hasInstance](value: unknown): boolean {
      return value instanceof Native! || (typeof value === 'object' && value !== null && 'readyState' in value && 'send' in value);
    }
  }
  (globalThis as { WebSocket?: unknown }).WebSocket = SwitchingWebSocket;
}
