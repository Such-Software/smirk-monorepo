/** Fixed owned-local navigation and transport controls. No public page or caller-selected content. */
import { Server } from 'node:http';
import { FundlessRefusal } from './fundless-error.mjs';
const baselineDocument = '<!doctype html><html><head><meta charset="utf-8"><link rel="icon" type="image/png" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII="><title>Owned local control</title></head><body></body></html>';

export function respondOwnedWorkerRequest(request, response) {
  if (request.method === 'GET' && request.url === '/worker-page-baseline') {
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; img-src data:; base-uri 'none'; form-action 'none'",
    });
    response.end(baselineDocument);
    return 'baseline';
  }
  if (request.method === 'GET' && request.url === '/worker-canary') {
    response.end('owned');
    return 'worker';
  }
  response.writeHead(503);
  response.end();
  return 'unexpected';
}

/** Observe only event counts. Keep this proof armed until owned browser/listener cleanup. */
export function ownedWorkerWebsocketProof(listener, port) {
  const refuse = () => { throw new FundlessRefusal('Owned-local WS/WSS zero-connection proof refused; private details withheld.'); };
  const address = listener instanceof Server && listener.listening ? listener.address() : undefined;
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !address ||
      typeof address !== 'object' || address.address !== '127.0.0.1' || address.port !== port) refuse();
  const counts = { tcpConnections: 0, httpRequests: 0, upgrades: 0, connects: 0 };
  const handlers = Object.fromEntries([['connection', 'tcpConnections'], ['request', 'httpRequests'],
    ['upgrade', 'upgrades'], ['connect', 'connects']].map(([event, key]) => [event, () => { counts[key] = Math.min(999, counts[key] + 1); }]));
  for (const [event, handler] of Object.entries(handlers)) listener.on(event, handler);
  let started = false, stopped = false;
  const assertSafe = () => { if (stopped || Object.values(counts).some(value => value !== 0)) refuse(); };
  return {
    async run(guard, controller) {
      if (started) refuse(); started = true;
      const proof = {};
      for (const scheme of ['ws', 'wss']) {
        assertSafe();
        const before = { ...counts };
        await guard.denyWebsocketCanary(`${scheme}://127.0.0.1:${port}/worker-canary`);
        await new Promise(resolve => setTimeout(resolve, 250));
        guard.assertSafe(3); controller.assertOwner(); assertSafe();
        proof[scheme] = Object.freeze(Object.fromEntries(Object.entries(counts).map(([key, value]) => [key, value - before[key]])));
      }
      return Object.freeze(proof);
    },
    assertSafe,
    stop() {
      for (const [event, handler] of Object.entries(handlers)) listener.removeListener(event, handler);
      stopped = true;
    },
  };
}
