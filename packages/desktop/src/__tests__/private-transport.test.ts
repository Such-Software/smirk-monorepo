import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDesktopHttp } from '../native-http';
import { nativeFetch } from '../../../extension/src/popup/native-fetch';
import { chromeChoiceStore, installPrivateTransport, routeUrl, torTransport, torCommands, type TorChoice } from '../private-transport';

const ONION = 'http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion/api/v1';

test('the route changes the origin only; path and query stay canonical', () => {
  const routes = { canonical: 'https://api.example.org/api/v1', onion: ONION };
  assert.equal(
    routeUrl('https://api.example.org/api/v1/wallet/balance?x=1', routes),
    'http://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion/api/v1/wallet/balance?x=1',
  );
  // Without an onion the request goes to the canonical URL, through an exit.
  assert.equal(
    routeUrl('https://api.example.org/api/v1/prices', { canonical: routes.canonical }),
    'https://api.example.org/api/v1/prices',
  );
  // This transport carries one backend; anything else is refused.
  assert.throws(() => routeUrl('https://elsewhere.example/api/v1/prices', routes));
});

test('onion routing replaces the canonical port and rejects untrusted destinations', () => {
  const canonical = 'https://api.example.org:8443/api/v1';
  assert.equal(routeUrl(canonical, { canonical, onion: ONION }), ONION);
  assert.throws(() => routeUrl(canonical, { canonical, onion: 'https://example.org/' }));
  assert.throws(() => routeUrl(canonical, { canonical, onion: 'http://short.onion/' }));
  assert.throws(() => routeUrl(canonical.replace('https://', 'https://user@'), { canonical }));
});

test('a request goes to the plugin with the signed headers and an isolation group', async () => {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  const invoke = async <T,>(command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    return {
      status: 200,
      headers: [['content-type', 'application/json']],
      body: btoa('{"ok":true}'),
    } as T;
  };
  const transport = torTransport({ canonical: 'https://api.example.org/api/v1', onion: ONION }, 'backend', invoke);
  const response = await transport('https://api.example.org/api/v1/auth/nostr', {
    method: 'POST',
    headers: { Authorization: 'Nostr token-for-canonical', 'Content-Type': 'application/json' },
    body: '{"a":1}',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'plugin:private-transport|fetch');
  const request = (calls[0].args as { request: Record<string, unknown> }).request;
  assert.match(String(request.url), /\.onion\/api\/v1\/auth\/nostr$/);
  assert.equal(request.isolation, 'backend');
  assert.deepEqual(request.headers, [
    ['Authorization', 'Nostr token-for-canonical'],
    ['Content-Type', 'application/json'],
  ]);
  assert.equal(atob(String(request.body)), '{"a":1}');
});

test('a plugin failure is the request failure, never a fallback', async () => {
  const transport = torTransport({ canonical: 'https://api.example.org/api/v1' }, 'backend', async () => {
    throw new Error('tor-off');
  });
  await assert.rejects(transport('https://api.example.org/api/v1/prices', {}), /tor-off/);
});

test('an aborted request ends at once', async () => {
  const transport = torTransport({ canonical: 'https://api.example.org/api/v1' }, 'backend', () => new Promise(() => {}));
  const controller = new AbortController();
  const pending = transport('https://api.example.org/api/v1/prices', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error: Error) => error.name === 'AbortError');
});

test('commands name the plugin and pass their arguments', async () => {
  const calls: string[] = [];
  const commands = torCommands(async <T,>(command: string, args?: Record<string, unknown>) => {
    calls.push(`${command} ${JSON.stringify(args ?? {})}`);
    return undefined as T;
  });
  await commands.adopt(9150);
  await commands.setRoutes(['https://api.example.org']);
  assert.deepEqual(calls, [
    'plugin:private-transport|adopt {"port":9150}',
    'plugin:private-transport|set_routes {"origins":["https://api.example.org"]}',
  ]);
});

// ---------------------------------------------------------------------------
// installPrivateTransport: the controller, the remembered choice, startup.
// ---------------------------------------------------------------------------
type Transport = ((url: string, init: RequestInit) => Promise<Response>) | null;

function fakeTarget(base = 'https://api.example.org/api/v1') {
  const listeners = new Set<() => void>();
  const target = {
    base,
    transport: null as Transport,
    getBaseUrl: () => target.base,
    setTransport: (transport: Transport) => {
      target.transport = transport;
    },
    subscribeBackendChanges: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    switchTo(next: string) {
      target.base = next;
      for (const listener of listeners) listener();
    },
  };
  return target;
}

function fakeStore(initial: TorChoice | null = null) {
  let value = initial;
  return {
    get: async () => value,
    set: async (next: TorChoice | null) => {
      value = next;
    },
    now: () => value,
  };
}

/** A plugin that answers; `start` controls when enable_managed resolves. */
function fakePlugin(options: { absent?: boolean; startFails?: boolean } = {}) {
  const calls: string[] = [];
  let release: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    release = resolve;
  });
  const invoke = async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => {
    const name = command.replace('plugin:private-transport|', '');
    calls.push(name === 'set_routes' ? `set_routes ${JSON.stringify(args)}` : name);
    if (options.absent) throw new Error('plugin not found');
    switch (name) {
      case 'enable_managed':
        await started;
        if (options.startFails) throw new Error('tor-start-failed');
        return { state: 'starting', fraction: 0, blocked: null } as T;
      case 'fetch':
        return { status: 200, headers: [], body: btoa('{}') } as T;
      default:
        return { state: 'off' } as T;
    }
  };
  return { invoke, calls, release };
}

test('without the native plugin nothing is installed', async () => {
  delete (globalThis as { __smirk_private_transport__?: unknown }).__smirk_private_transport__;
  const target = fakeTarget();
  const plugin = fakePlugin({ absent: true });
  assert.equal(await installPrivateTransport(target, fakeStore(), plugin.invoke), 'absent');
  assert.equal((globalThis as { __smirk_private_transport__?: unknown }).__smirk_private_transport__, undefined);
  assert.equal(target.transport, null);
});

test('a remembered choice with a missing plugin stays closed until the user disables it', async () => {
  const store = fakeStore({ mode: 'managed' }), target = fakeTarget();
  assert.equal(await installPrivateTransport(target, store, fakePlugin({ absent: true }).invoke), 'failed');
  await assert.rejects(target.transport!('https://api.example.org/test', {}), /not sent/);
  const controller = (globalThis as unknown as { __smirk_private_transport__: {
    disable(): Promise<unknown>
  } }).__smirk_private_transport__;
  await controller.disable();
  assert.equal(target.transport, null);
  assert.equal(store.now(), null);
});

test('a remembered choice is back on before the first request, which waits for Tor', async () => {
  const target = fakeTarget();
  const plugin = fakePlugin();
  const resumed: TorChoice[] = [];
  const installing = installPrivateTransport(target, fakeStore({ mode: 'managed' }), plugin.invoke, {}, undefined,
    choice => resumed.push(choice));
  // While Tor starts, a request is held, not sent directly.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(resumed, [{ mode: 'managed' }]);
  assert.ok(target.transport, 'a transport is in place before Tor is up');
  const request = target.transport!('https://api.example.org/api/v1/prices', {});
  plugin.release();
  assert.equal(await installing, 'on');
  assert.equal((await request).status, 200);
  assert.ok(plugin.calls.includes('fetch'), 'the request went through the plugin');
  assert.ok(plugin.calls.some((call) => call.startsWith('set_routes') && call.includes('https://api.example.org')));
});

test('if a remembered Tor fails to start, requests are refused, not sent directly', async () => {
  const target = fakeTarget();
  const plugin = fakePlugin({ startFails: true });
  plugin.release();
  assert.equal(await installPrivateTransport(target, fakeStore({ mode: 'managed' }), plugin.invoke), 'failed');
  assert.ok(target.transport, 'a refusing transport stays installed');
  await assert.rejects(target.transport!('https://api.example.org/api/v1/prices', {}), /not sent/);
  // Sockets too: a new one fails, it never opens directly.
  const socket = new WebSocket('wss://relay.example.org/');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(socket.readyState, 3);
});

test('enable remembers the choice; disable forgets it and returns to direct', async () => {
  const target = fakeTarget();
  const store = fakeStore();
  const plugin = fakePlugin();
  plugin.release();
  assert.equal(await installPrivateTransport(target, store, plugin.invoke), 'off');
  assert.equal(target.transport, null, 'off means direct, as before');
  const controller = (globalThis as { __smirk_private_transport__?: { enable(c: TorChoice): Promise<unknown>; disable(): Promise<unknown> } })
    .__smirk_private_transport__!;
  await controller.enable({ mode: 'managed' });
  assert.deepEqual(store.now(), { mode: 'managed' });
  assert.ok(target.transport);
  await controller.disable();
  assert.equal(store.now(), null);
  assert.equal(target.transport, null);
  assert.ok(plugin.calls.includes('disable'));
});

test('switching backends re-registers the route for the new one', async () => {
  const target = fakeTarget();
  const plugin = fakePlugin();
  plugin.release();
  await installPrivateTransport(target, fakeStore({ mode: 'managed' }), plugin.invoke);
  target.switchTo('https://api.moon.vote/api/v1');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(plugin.calls.some((call) => call.startsWith('set_routes') && call.includes('https://api.moon.vote')));
  // The new transport carries the new backend.
  const response = await target.transport!('https://api.moon.vote/api/v1/prices', {});
  assert.equal(response.status, 200);
});

test('existing desktop clients use isolated Tor routes for provider requests and refuse unknown destinations', async () => {
  const platform = globalThis as { __TAURI_INTERNALS__?: unknown };
  const previous = platform.__TAURI_INTERNALS__;
  platform.__TAURI_INTERNALS__ = { invoke: () => { throw Error('unexpected direct HTTP'); } };
  const requests: Array<{ url: string; isolation: string }> = [];
  const plugin = fakePlugin();
  const invoke = async <T,>(cmd: string, args?: Record<string, unknown>) => {
    if (cmd.endsWith('|fetch')) requests.push(args!.request as typeof requests[number]);
    return plugin.invoke<T>(cmd, args);
  };
  try {
    installDesktopHttp();
    const retained = nativeFetch()!;
    await installPrivateTransport(fakeTarget(), fakeStore(), invoke);
    const controller = (globalThis as unknown as { __smirk_private_transport__: {
      enable(c: TorChoice): Promise<unknown>; disable(): Promise<unknown>
    } }).__smirk_private_transport__;
    const enabling = controller.enable({ mode: 'managed' });
    const first = retained('https://api.trocador.app/new_rate');
    await Promise.resolve();
    assert.equal(requests.length, 0);
    plugin.release();
    await enabling;
    await first;
    await retained(new Request('https://gateway.liquify.com/chain/thorchain_api/thorchain/quote/swap'));
    await retained('https://backend.smirk.cash/api/v1/tips');
    assert.deepEqual(requests.map(r => r.isolation), ['provider-trocador', 'provider-thorchain', 'legacy-tips']);
    await assert.rejects(retained('https://gateway.liquify.com/other'), /unregistered provider/);
    await assert.rejects(retained('https://unknown.example'), /unregistered provider/);
    const failure = fakePlugin({ startFails: true });
    failure.release();
    await installPrivateTransport(fakeTarget(), fakeStore({ mode: 'managed' }), failure.invoke);
    await assert.rejects(retained('https://api.trocador.app/trade'), /not sent/);
    assert.equal(requests.length, 3);
    await controller.disable();
  } finally {
    if (previous === undefined) delete platform.__TAURI_INTERNALS__;
    else platform.__TAURI_INTERNALS__ = previous;
  }
});

test('wallet fetch retained before Tor activation routes backend and provider traffic and refuses unregistered hosts', async () => {
  const { routedWalletFetch } = await import('../wallet-fetch');
  const direct: string[] = [];
  const native = routedWalletFetch(async (input, init) => {
    direct.push(String(input));
    assert.equal(init?.redirect, 'error');
    return new Response();
  }, 'https://tauri.localhost/popup.html');
  const plugin = fakePlugin();
  const calls: string[] = [];
  plugin.release();
  const invoke = async <T,>(command: string, args?: Record<string, unknown>) => {
    if (command.endsWith('|fetch')) calls.push((args!.request as { isolation: string }).isolation);
    return plugin.invoke<T>(command, args);
  };
  await installPrivateTransport(fakeTarget(), fakeStore({ mode: 'managed' }), invoke);
  try {
    await native('https://api.example.org/api/v1/prices');
    await native('https://api.trocador.app/new_rate');
    await assert.rejects(native('//unregistered.example/image'), /unregistered/);
    await native('/wallet.wasm');
    await native('ipc://localhost/plugin:test');
    assert.deepEqual(calls, ['backend', 'provider-trocador']);
    assert.deepEqual(direct, ['/wallet.wasm', 'ipc://localhost/plugin:test']);
  } finally {
    await (globalThis as unknown as { __smirk_private_transport__: { disable(): Promise<unknown> } }).__smirk_private_transport__.disable();
  }
});

test('requests waiting on a superseded backend registration never dispatch', async () => {
  const target = fakeTarget();
  const plugin = fakePlugin();
  plugin.release();
  let release = () => {};
  const delay = new Promise<void>(resolve => { release = resolve; });
  const invoke = async <T,>(name: string, args?: Record<string, unknown>) => {
    if (name.endsWith('|set_routes') && (args?.origins as string[]).includes('https://second.example')) await delay;
    return plugin.invoke<T>(name, args);
  };
  await installPrivateTransport(target, fakeStore({ mode: 'managed' }), invoke);
  target.switchTo('https://second.example/api/v1');
  const second = target.transport!('https://second.example/api/v1/prices', {});
  await new Promise(resolve => setTimeout(resolve, 0));
  target.switchTo('https://third.example/api/v1');
  const third = target.transport!('https://third.example/api/v1/prices', {});
  release();
  await assert.rejects(second, /backend changed/);
  assert.equal((await third).status, 200);
  assert.equal(plugin.calls.filter(c => c === 'fetch').length, 1);
});

test('Tor learns an onion route only from the selected canonical HTTPS backend', async () => {
  const { advertisedOnionRoute } = await import('@smirk/core');
  const canonical = 'https://api.example.org/api/v1';
  const onion = 'http://gmztgmztgmztgmztgmztgmztgmztgmztgmztgmztgmztgmztgmzuygqd.onion/api/v1';
  const advertised = { canonical_api_url: canonical, onion_api_url: onion };
  assert.equal(advertisedOnionRoute(canonical, advertised), onion);
  for (const invalid of [onion.replace('gmzt', 'amzt'), onion.replace('/api/', '/other/'), onion + '?route=1', onion.replace('http://', 'http://user@')]) {
    assert.equal(advertisedOnionRoute(canonical, { ...advertised, onion_api_url: invalid }), undefined);
  }
  assert.equal(advertisedOnionRoute('https://other.example/api/v1', advertised), undefined);
  const plugin = fakePlugin();
  plugin.release();
  const urls: string[] = [];
  const invoke = async <T,>(command: string, args?: Record<string, unknown>) => {
    if (command.endsWith('|fetch')) {
      urls.push((args!.request as { url: string }).url);
      return { status: 200, headers: [], body: btoa(JSON.stringify(advertised)) } as T;
    }
    return plugin.invoke<T>(command, args);
  };
  const target = fakeTarget();
  await installPrivateTransport(target, fakeStore({ mode: 'managed' }), invoke);
  const get = (url: string) => target.transport!(url, { method: 'GET' });
  await get(canonical + '/health');
  await get(canonical + '/prices');
  await get(canonical + '/capabilities');
  await get(canonical + '/prices');
  await get('https://api.example.org/other');
  target.switchTo('https://another.example/api/v1');
  await get('https://another.example/api/v1/prices');
  const registrations = plugin.calls.filter(call => call.startsWith('set_routes ')).map(call => JSON.parse(call.slice('set_routes '.length)));
  assert.deepEqual(registrations.map(({backendBase, backendOnion}) => [backendBase, backendOnion]), [
    [canonical, undefined], [canonical, onion], ['https://another.example/api/v1', undefined],
  ]);
  assert.deepEqual(urls, [canonical + '/health', canonical + '/prices', canonical + '/capabilities',
    onion + '/prices', 'https://api.example.org/other', 'https://another.example/api/v1/prices']);
});

test('a malformed or unreadable saved choice blocks backend and relays on startup', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'chrome', previous);
    else Reflect.deleteProperty(globalThis, 'chrome');
  });
  for (const readFailure of [false, true]) {
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: { storage: { local: {
        async get() {
          if (readFailure) throw Error('storage offline');
          return { smirkPrivateTransport: { mode: 'corrupted' } };
        },
        async remove() {},
      } } },
    });
    const target = fakeTarget();
    const plugin = fakePlugin();
    assert.equal(await installPrivateTransport(target, chromeChoiceStore(), plugin.invoke), 'failed');
    await assert.rejects(target.transport!('https://api.example.org/api/v1/capabilities', {}), /not sent/);
    const socket = new WebSocket('wss://relay.example.org/');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(socket.readyState, 3);
    assert.deepEqual(plugin.calls, ['status']);
  }
});

test('desktop startup waits for the direct-feature fence and stays closed until a Direct restart', async () => {
  const target = fakeTarget();
  const store = fakeStore({ mode: 'managed' });
  const plugin = fakePlugin();
  plugin.release();
  let fenced = false;
  let enterDone!: () => void;
  const entered = new Promise<void>(resolve => { enterDone = resolve; });
  let directRestarts = 0;
  const install = installPrivateTransport(target, store, plugin.invoke, {}, {
    async enter() { fenced = true; await entered; },
    restartRequired: () => fenced,
    async restartDirect() { directRestarts++; },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(fenced);
  assert.ok(target.transport);
  assert.deepEqual(plugin.calls, ['status']);
  enterDone();
  assert.equal(await install, 'on');
  const controller = (globalThis as typeof globalThis & {
    __smirk_private_transport__: import('@smirk/core').PrivateTransportController;
  }).__smirk_private_transport__;
  await controller.disable();
  assert.equal(store.now(), null);
  await assert.rejects(target.transport!('https://api.example.org/api/v1/prices', {}), /not sent/);
  assert.equal(controller.restartRequired?.(), true);
  await controller.restartDirect?.();
  assert.equal(directRestarts, 1);
});

test('a running Direct session restarts with its Tor choice before starting Tor requests', async () => {
  const target = fakeTarget();
  const store = fakeStore();
  const plugin = fakePlugin();
  let privateRestarts = 0;
  await installPrivateTransport(target, store, plugin.invoke, {}, {
    async enter() {
      assert.deepEqual(store.now(), { mode: 'managed' });
      await assert.rejects(target.transport!('https://api.example.org/api/v1/prices', {}), /not sent/);
    },
    restartRequired: () => privateRestarts > 0,
    async restartDirect() {},
    async restartPrivate() { privateRestarts++; },
  });
  const controller = (globalThis as typeof globalThis & {
    __smirk_private_transport__: import('@smirk/core').PrivateTransportController;
  }).__smirk_private_transport__;
  assert.equal((await controller.enableAfterRestart?.({ mode: 'managed' }))?.state, 'starting');
  assert.equal(privateRestarts, 1);
  assert.deepEqual(plugin.calls, ['status']);
});
