/** Fixed TLS tunnel and local auth proxy. Never observes or claims TLS request paths. */
import { createServer, request as httpRequest } from 'node:http';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { backendRequestAllowed, publicConnectAllowed, publicIpv4 } from './public-auth-policy.mjs';
import { localEndpoint } from './fundless-release.mjs';
import { FundlessRefusal } from './fundless-error.mjs';
import { acceptPublicAuthBootstrap } from './public-auth-owner-ipc.mjs';

export async function startPublicAuthProxy({ port, backend, addresses, armed = () => false }) {
  localEndpoint(backend, '/api/v1');
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !Array.isArray(addresses) || !addresses.length ||
      addresses.some(address => !publicIpv4(address))) throw new FundlessRefusal('Public proxy inputs differ from the fixed-host private fixture.');
  const counts = { localAuthRequests: 0, publicTlsTunnels: 0, refusedRequests: 0 };
  const sockets = new Set(), requests = new Set();
  let revoked = false, closing, serverFailed = false;
  const revoke = except => { revoked = true; for (const request of requests) request.destroy(); for (const socket of sockets) if (socket !== except) socket.destroy(); };
  const reject = (response, socket) => {
    counts.refusedRequests++;
    response.writeHead(403, { Connection: 'close' }); response.end(); revoke(socket);
  };
  const server = createServer({ maxHeaderSize: 8192 }, (request, response) => {
    if (revoked || !backendRequestAllowed(request.url, request.method, backend)) { reject(response, request.socket); return; }
    counts.localAuthRequests++;
    const target = new URL(request.url);
    const headers = { ...request.headers, host: target.host };
    delete headers['proxy-authorization']; delete headers['proxy-connection'];
    const upstream = httpRequest(target, { method: request.method, headers }, reply => {
      response.writeHead(reply.statusCode ?? 502, reply.headers); reply.pipe(response);
    });
    requests.add(upstream); upstream.once('close', () => requests.delete(upstream));
    upstream.on('socket', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); if (revoked) socket.destroy(); });
    let bytes = 0;
    request.on('data', chunk => { bytes += chunk.length; if (bytes > 65536) { counts.refusedRequests++; revoke(); upstream.destroy(); request.destroy(); } });
    upstream.setTimeout(10000, () => upstream.destroy());
    upstream.on('error', () => { if (!response.headersSent) response.writeHead(502, { Connection: 'close' }); response.end(); });
    request.on('error', () => upstream.destroy()); request.pipe(upstream);
  });
  server.on('error', () => { serverFailed = true; revoke(); });
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  server.on('connect', (request, client, head) => {
    if (revoked || !publicConnectAllowed(request.url) || !armed() || head.length) {
      counts.refusedRequests++; client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); revoke(client); return;
    }
    // Use an already admitted literal IP. Neither hostname resolution nor redirects occur here.
    const upstream = createConnection({ host: addresses[0], port: 443 });
    sockets.add(upstream); upstream.once('close', () => sockets.delete(upstream));
    upstream.setTimeout(10000, () => upstream.destroy());
    upstream.once('connect', () => {
      if (revoked || !armed()) { revoke(); return; }
      counts.publicTlsTunnels++;
      // Chromium retains the real host's SNI and ordinary certificate validation.
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      client.pipe(upstream); upstream.pipe(client);
    });
    upstream.on('error', () => client.destroy()); client.on('error', () => upstream.destroy());
    client.once('close', () => upstream.destroy());
  });
  server.on('upgrade', (_request, socket) => { counts.refusedRequests++; revoke(); socket.destroy(); });
  server.on('clientError', (_error, socket) => { counts.refusedRequests++; revoke(); socket.destroy(); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return { counts,
    revoke: () => revoke(),
    revoked: () => revoked,
    close: () => closing ??= new Promise((resolve, reject) => {
      revoke();
      server.close(error => (error || serverFailed) ? reject(new FundlessRefusal('Public proxy did not close its owned listeners.')) : resolve());
    }),
  };
}

const SELF = fileURLToPath(import.meta.url);
if (process.argv[1] === SELF) {
  let proxy, peer, armed = false, revoked = false, closed = false, lost = false;
  let resolveStarted, rejectStarted;
  const started = new Promise((resolve, reject) => { resolveStarted = resolve; rejectStarted = reject; });
  started.catch(() => {});
  const empty = value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0;
  const refuse = () => { throw new FundlessRefusal('Owned public proxy lifecycle refused; private details withheld.'); };
  const revoke = () => { revoked = true; armed = false; proxy?.revoke(); };
  const loss = async () => {
    lost = true; revoke();
    try { await started; await proxy?.close(); } catch {}
    if (!closed) process.exitCode = 1;
  };
  try {
    if (process.argv.length !== 3 || process.argv[2] !== '--owned-public-auth-proxy') refuse();
    const bootstrap = await acceptPublicAuthBootstrap('proxy', {
      READY: async value => {
        if (!empty(value)) refuse();
        await started; peer.assertLive();
        if (!proxy || lost || revoked || closed) refuse();
        return { ready: true };
      },
      ARM: value => {
        if (!empty(value) || !proxy || armed || lost || revoked || closed || proxy.revoked()) refuse();
        peer.assertLive(); armed = true;
        return { armed: true };
      },
      REVOKE: value => { if (!empty(value)) refuse(); revoke(); return { revoked: true }; },
      CLOSE: async value => {
        if (!empty(value) || closed) refuse();
        revoke(); await started; await proxy?.close();
        if (!proxy || lost) refuse();
        closed = true;
        return { closed: true, counts: { ...proxy.counts } };
      },
    }, loss);
    peer = bootstrap.peer;
    const context = bootstrap.context;
    proxy = await startPublicAuthProxy({ port: context.ports.proxy,
      backend: `http://127.0.0.1:${context.ports.backend}/api/v1`, addresses: context.addresses,
      armed: () => armed && !revoked && !lost && !closed,
    });
    if (revoked || lost) proxy.revoke();
    resolveStarted();
    if (lost) { await proxy.close(); refuse(); }
    process.once('SIGTERM', () => { peer.revoke(); });
    process.once('SIGINT', () => { peer.revoke(); });
  } catch {
    process.exitCode = 1; revoke(); rejectStarted(new FundlessRefusal('Owned proxy startup refused.'));
    try { await started; await proxy?.close(); } catch {}
    peer?.revoke();
    console.error('Owned public proxy refused; private details withheld.');
  }
}
