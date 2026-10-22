/** Page-side transport guard; no API replacement, signed result or identity crosses to Node. */
import { PUBLIC_AUTH, publicModeAllowed, providerRequestAllowed, socketEventAllowed, pollingBodyAllowed } from './public-auth-policy.mjs';

function installPublicPageGuard() {
  if (window.location.origin !== PUBLIC_AUTH.origin) return;
  const state = { connected: false, mode: false, unsafe: false, armUntil: 0, providerRefusals: 0, socketRefusals: 0,
    pollingGuard: false, installComplete: false };
  Object.defineProperty(window, '__publicAuthFacts', { value: state });
  const persistUnsafe = () => {
    state.unsafe = true; state.armUntil = 0;
    try { sessionStorage.setItem('__smirk_public_auth_unsafe', '1'); } catch { /* Missing storage cannot make this document safe. */ }
  };
  const signal = kind => {
    try { Promise.resolve(window.__publicAuthGuardEvent(kind)).catch(persistUnsafe); }
    catch { persistUnsafe(); }
  };
  try {
    const retained = sessionStorage.getItem('__smirk_public_auth_unsafe');
    if (retained !== null) persistUnsafe();
    sessionStorage.setItem('__smirk_public_auth_storage_probe', '1');
    if (sessionStorage.getItem('__smirk_public_auth_storage_probe') !== '1') persistUnsafe();
    sessionStorage.removeItem('__smirk_public_auth_storage_probe');
  } catch { persistUnsafe(); }
  const unsafe = () => { persistUnsafe(); signal('UNSAFE'); };
  const armed = () => state.connected && state.mode && !state.unsafe && Date.now() <= state.armUntil;
  // Capture runs before the extension's normal bubble-phase content listener.
  window.addEventListener('message', event => {
    if (event.source !== window || event.data?.type !== 'SMIRK_REQUEST') return;
    if (event.origin !== PUBLIC_AUTH.origin || !providerRequestAllowed(event.data, armed())) {
      event.stopImmediatePropagation(); state.providerRefusals = Math.min(999, state.providerRefusals + 1); unsafe();
    }
  }, true);
  // Polling frames can carry the bearer. Inspect them inside the page, never in Node.
  const polling = (url, method, body) => {
    const target = new URL(url, window.location.href);
    if (target.origin === PUBLIC_AUTH.origin && target.pathname === '/socket.io/' && method === 'POST' && !pollingBodyAllowed(body)) {
      unsafe(); throw new Error('Public auth polling operation refused.');
    }
  };
  const normalizedMethod = method => {
    if (typeof method !== 'string') { unsafe(); throw new Error('Public auth request method refused.'); }
    return method.toUpperCase();
  };
  const opened = new WeakMap();
  const xhr = window.XMLHttpRequest.prototype, open = xhr.open, send = xhr.send;
  xhr.open = function (method, url, ...args) {
    const normalized = normalizedMethod(method);
    const result = open.call(this, method, url, ...args);
    opened.set(this, { method: normalized, url });
    return result;
  };
  xhr.send = function (body) { const target = opened.get(this); if (target) polling(target.url, target.method, body); return send.call(this, body); };
  const fetch = window.fetch;
  window.fetch = async function (input, init) {
    const method = normalizedMethod(init?.method ?? (typeof input === 'object' ? input.method : 'GET'));
    const url = typeof input === 'object' ? input.url : input;
    const target = new URL(url, window.location.href);
    if (target.pathname === '/socket.io/' && method === 'POST') {
      const body = init?.body ?? (typeof input === 'object' ? await input.clone().text() : undefined);
      polling(url, method, body);
    }
    return fetch.call(this, input, init);
  };
  let factory;
  Object.defineProperty(window, 'io', { configurable: true, get: () => factory, set: original => {
    factory = function (...args) {
      const last = args.length - 1;
      const options = last >= 0 && args[last] && typeof args[last] === 'object' ? args[last] : {};
      if (last >= 0 && args[last] === options) args[last] = { ...options, transports: ['polling'], upgrade: false, rememberUpgrade: false };
      else args.push({ transports: ['polling'], upgrade: false, rememberUpgrade: false });
      const socket = original.apply(this, args);
      const emit = socket.emit;
      socket.emit = function (name, ...values) {
        if (values.length > 1 || !socketEventAllowed(name, values[0]) || state.unsafe) {
          state.socketRefusals = Math.min(999, state.socketRefusals + 1); unsafe();
          throw new Error('Public auth socket operation refused.');
        }
        return emit.call(this, name, ...values);
      };
      let connectedOnce = false;
      socket.on('connect', () => {
        if (connectedOnce) { unsafe(); return; }
        connectedOnce = true; state.connected = true; state.mode = false; state.armUntil = 0; signal('CONNECT');
      });
      socket.on('disconnect', () => {
        state.connected = false; state.mode = false; state.armUntil = 0; state.unsafe = true;
        // Only the owning Node guard can excuse a disconnect for a committed,
        // explicitly expected navigation. Policy failures use the persistent latch.
        signal('DISCONNECT');
      });
      socket.on('game_mode_info', info => { state.mode = publicModeAllowed(info); if (!state.mode) unsafe(); });
      for (const name of ['payment_created', 'match_queue_joined', 'match_joined', 'game_start', 'address_prompt']) socket.on(name, unsafe);
      return socket;
    };
  } });
  // Public auth does not install a site worker or open a WebSocket.
  window.WebSocket = function () { unsafe(); throw new Error('Public auth WebSocket refused.'); };
  if (navigator.serviceWorker) navigator.serviceWorker.register = async () => { unsafe(); throw new Error('Public auth site worker refused.'); };
  state.pollingGuard = true;
  state.installComplete = true;
  signal(state.unsafe ? 'UNSAFE' : 'READY');
}

export function publicPageInitScript() {
  return `const PUBLIC_AUTH=${JSON.stringify(PUBLIC_AUTH)};\n${publicModeAllowed.toString()}\n${providerRequestAllowed.toString()}\n${socketEventAllowed.toString()}\n${pollingBodyAllowed.toString()}\n(${installPublicPageGuard.toString()})();`;
}
