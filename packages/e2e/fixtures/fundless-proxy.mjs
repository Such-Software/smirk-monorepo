/** Launch-time refusing proxy. Records only counters, never URLs or payloads. */
import { createServer, request as httpRequest } from 'node:http';
import { localEndpoint } from './fundless-release.mjs';

export async function startFundlessProxy({ port, backendUrl, originUrl }) {
  localEndpoint(backendUrl, '/api/v1'); localEndpoint(originUrl, '');
  const allowed = new Set([new URL(backendUrl).origin, originUrl]);
  const counts = { forwarded: 0, denied: 0, matchedFinancialPaths: 0 };
  const server = createServer((request, response) => {
    let target;
    try { target = new URL(request.url ?? ''); } catch { /* Refuse malformed requests. */ }
    const broadcast = /broadcast|\/send(?:\/|$)|\/swaps?(?:\/|$)|\/tips?(?:\/|$)/i.test(target?.pathname ?? '');
    if (!target || !allowed.has(target.origin) || target.username || target.password || broadcast) {
      counts.denied++; if (broadcast) counts.matchedFinancialPaths++;
      response.writeHead(403, { Connection: 'close' }); response.end(); return;
    }
    counts.forwarded++;
    const upstream = httpRequest(target, { method: request.method, headers: { ...request.headers, host: target.host } }, reply => {
      response.writeHead(reply.statusCode ?? 502, reply.headers); reply.pipe(response);
    });
    upstream.setTimeout(10000, () => upstream.destroy());
    upstream.on('error', () => { response.writeHead(502, { Connection: 'close' }); response.end(); });
    request.on('error', () => upstream.destroy()); request.pipe(upstream);
  });
  server.on('connect', (_request, socket) => { counts.denied++; socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); });
  server.on('upgrade', (_request, socket) => { counts.denied++; socket.destroy(); });
  server.on('clientError', (_error, socket) => socket.destroy());
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return {
    server: `http://127.0.0.1:${port}`, counts,
    close: () => new Promise((resolve, reject) => {
      server.closeAllConnections(); server.close(error => error ? reject(error) : resolve());
    }),
  };
}
