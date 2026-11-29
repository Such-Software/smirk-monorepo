import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusedWebSocket, TorWebSocket } from '../private-transport-ws';
import { setWebSocketRoute } from '../websocket-switch';

type Event =
  | { type: 'open' }
  | { type: 'text'; data: string }
  | { type: 'binary'; data: string }
  | { type: 'close'; code: number; reason: string }
  | { type: 'error'; message: string };

function harness() {
  const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
  let push: (event: Event) => void = () => {};
  const deps = {
    invoke: async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ command, args });
      return (command.endsWith('ws_open') ? 7 : undefined) as T;
    },
    channel: () => {
      const channel = { onmessage: (_: Event) => {} };
      push = (event) => channel.onmessage(event);
      return channel;
    },
  };
  return { calls, deps, push: (event: Event) => push(event) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a socket opens through the plugin and behaves like a browser WebSocket', async () => {
  const { calls, deps, push } = harness();
  const socket = new TorWebSocket('wss://relay.example.org/', deps);
  const seen: string[] = [];
  socket.onopen = () => seen.push('open');
  socket.addEventListener('message', (event) => seen.push(`message:${(event as MessageEvent).data}`));
  socket.onclose = (event) => seen.push(`close:${(event as unknown as { code: number }).code}`);
  assert.equal(socket.readyState, TorWebSocket.CONNECTING);
  assert.throws(() => socket.send('too early'), /connecting/);
  await tick();
  assert.equal(calls[0].command, 'plugin:private-transport|ws_open');
  assert.equal(calls[0].args?.url, 'wss://relay.example.org/');

  push({ type: 'open' });
  assert.equal(socket.readyState, TorWebSocket.OPEN);
  socket.send('["REQ","x",{}]');
  push({ type: 'text', data: '["EOSE","x"]' });
  await tick();
  assert.deepEqual(calls[1], {
    command: 'plugin:private-transport|ws_send',
    args: { message: { id: 7, text: '["REQ","x",{}]' } },
  });
  socket.close();
  await tick();
  assert.equal(calls[2].command, 'plugin:private-transport|ws_close');
  push({ type: 'close', code: 1000, reason: '' });
  assert.equal(socket.readyState, TorWebSocket.CLOSED);
  assert.deepEqual(seen, ['open', 'message:["EOSE","x"]', 'close:1000']);
});

test('binary messages arrive as the binaryType asks', async () => {
  const { deps, push } = harness();
  const socket = new TorWebSocket('wss://relay.example.org/', deps);
  socket.binaryType = 'arraybuffer';
  let data: unknown;
  socket.onmessage = (event) => {
    data = event.data;
  };
  await tick();
  push({ type: 'open' });
  push({ type: 'binary', data: btoa('\u0001\u0002') });
  assert.ok(data instanceof ArrayBuffer);
  assert.deepEqual([...new Uint8Array(data as ArrayBuffer)], [1, 2]);
});

test('a socket Tor cannot carry fails at once instead of going direct', async () => {
  const socket = refusedWebSocket('wss://relay.example.org/');
  const seen: string[] = [];
  socket.onerror = () => seen.push('error');
  socket.onclose = (event) => seen.push(`close:${(event as unknown as { code: number }).code}`);
  await tick();
  assert.equal(socket.readyState, TorWebSocket.CLOSED);
  assert.deepEqual(seen, ['error', 'close:1006']);
});

test('the global WebSocket follows the route: Tor while set, native otherwise', () => {
  const routed: string[] = [];
  const marker = { readyState: 0, send() {}, close() {} } as unknown as WebSocket;
  setWebSocketRoute((url) => {
    routed.push(url);
    return marker;
  });
  const socket = new WebSocket('wss://relay.example.org/');
  assert.equal(socket, marker);
  assert.deepEqual(routed, ['wss://relay.example.org/']);
  assert.equal(WebSocket.OPEN, 1, 'the constants stay on the class');
  setWebSocketRoute(null);
});

test('enabling Tor retires every direct socket before creating new routed sockets', () => {
  setWebSocketRoute(null);
  const direct = [new WebSocket('ws://127.0.0.1:0/one'), new WebSocket('ws://127.0.0.1:0/two')];
  const replacement = { readyState: 0, send() {}, close() {} } as unknown as WebSocket;
  try {
    setWebSocketRoute(() => replacement);
    for (const socket of direct) assert.ok(socket.readyState >= WebSocket.CLOSING);
    assert.equal(new WebSocket('wss://relay.invalid/'), replacement);
  } finally {
    setWebSocketRoute(null);
    for (const socket of direct) socket.close();
  }
});
