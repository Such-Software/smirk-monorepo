import { writeFileSync, mkdtempSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';

export interface NetworkAttempt {
  transport: 'http' | 'websocket' | 'connect';
  method: string;
  origin: string;
}

/** Values, paths, queries, headers and payloads never enter the retained record. */
export function publicNetworkAttempt(transport: NetworkAttempt['transport'], method: string, target: string): NetworkAttempt {
  let origin = 'unparseable-destination';
  try {
    const url = new URL(transport === 'connect' ? `https://${target}` : target);
    if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) origin = url.origin;
  } catch { /* An unparseable attempt is still an attempt, never ignored. */ }
  return { transport, method: /^[A-Z]{1,20}$/.test(method) ? method : 'OTHER', origin };
}

/** Started before Chromium. It has no forwarding implementation or upstream. */
export async function startPrivacyProxy() {
  const attempts: NetworkAttempt[] = [];
  const sockets = new Set<Socket>();
  let overflow = false;
  let connectionCount = 0;
  const record = (transport: NetworkAttempt['transport'], method: string, target: string) => {
    if (attempts.length >= 1000) { overflow = true; return; }
    attempts.push(publicNetworkAttempt(transport, method, target));
  };
  const server = createServer((req, res) => {
    record('http', req.method ?? 'OTHER', req.url ?? '');
    req.resume();
    res.writeHead(502, { connection: 'close', 'content-type': 'text/plain' });
    res.end('Blocked by the fundless startup privacy recorder.');
  });
  server.on('connect', (req, socket) => {
    record('connect', req.method ?? 'CONNECT', req.url ?? '');
    socket.end('HTTP/1.1 502 Blocked\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  server.on('upgrade', (req, socket) => {
    record('websocket', req.method ?? 'GET', req.url ?? '');
    socket.end('HTTP/1.1 502 Blocked\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  server.on('connection', socket => {
    connectionCount += 1;
    sockets.add(socket);
    socket.setTimeout(2000, () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    // Denied browser handshakes commonly reset their local socket.
    socket.on('error', () => socket.destroy());
  });
  server.maxConnections = 128;
  server.on('drop', () => { overflow = true; });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Privacy recorder listener unavailable.');
  return {
    url: `http://127.0.0.1:${address.port}`,
    port: address.port,
    connectionCount: () => connectionCount,
    isBounded: () => !overflow,
    snapshot: () => attempts.map(attempt => ({ ...attempt })),
    assertBounded: () => { if (overflow) throw new Error('Privacy recorder exceeded its bounded attempt inventory.'); },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
export type PrivacyProxy = Awaited<ReturnType<typeof startPrivacyProxy>>;

/** Controlled Chromium scope: no resolver, QUIC or non-proxied WebRTC UDP path. */
export function privacyBrowserArgs(proxy: PrivacyProxy, extension?: string): string[] {
  return [
    `--proxy-server=${proxy.url}`, '--proxy-bypass-list=<-loopback>',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--dns-prefetch-disable', '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--disable-background-networking', '--disable-component-update', '--disable-domain-reliability',
    // Chromium's browser-owned GCM endpoint override, not an app-request filter.
    // GServicesSettings::GetCheckinURL honors this non-network URL.
    '--gcm-checkin-url=about:blank',
    // Official GaiaConfig service URL overrides. These affect Chrome's own
    // account client, never fetch/WebSocket URLs chosen by the extension.
    `--gaia-config-contents=${JSON.stringify({ urls: {
      list_accounts_url: { url: 'about:blank' },
      service_logout_url: { url: 'about:blank' },
      get_check_connection_info_url: { url: 'about:blank' },
    } })}`,
    '--disable-sync', '--no-first-run', '--no-default-browser-check',
    ...(extension ? [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] : []),
    '--no-sandbox',
  ];
}

/** Offline responses after explicit consent, never a forwarding allowance. */
export function createCapabilitiesPermit() {
  let candidate: string | undefined;
  let maximum = 0;
  let consumed = 0;
  return {
    arm(url: string, scope: 'check' | 'selected-backend-onboarding' = 'check') {
      const parsed = new URL(url);
      if (candidate || !['check', 'selected-backend-onboarding'].includes(scope)
        || parsed.protocol !== 'https:' || parsed.username || parsed.password
        || parsed.search || parsed.hash || parsed.pathname !== '/api/v1/capabilities') {
        throw new Error('Privacy lane capabilities permit refused.');
      }
      candidate = parsed.href;
      maximum = scope === 'selected-backend-onboarding' ? 4 : 1;
    },
    matches: (url: string) => url === candidate,
    armed: () => candidate !== undefined,
    budget: () => maximum,
    consume(url: string, method: string, headers: Record<string, string>, body: boolean) {
      if (consumed >= maximum || !candidate || url !== candidate || method !== 'GET' || body
        || Object.keys(headers).some(name => /^(authorization|cookie|x-api-key)$/i.test(name))) return false;
      consumed += 1;
      return true;
    },
  };
}

/** Disable the browser-owned network-time service in this new test profile. */
export function preparePrivacyProfile(profile: string) {
  writeFileSync(join(profile, 'Local State'), JSON.stringify({
    network_time: { network_time_queries_enabled: false },
  }), { mode: 0o600, flag: 'wx' });
}

/** Permissionless static browser UI prevents source-identified NTP clients. */
export function createPrivacyNewTabExtension() {
  const path = mkdtempSync(join(tmpdir(), 'smirk-local-new-tab-'));
  chmodSync(path, 0o700);
  writeFileSync(join(path, 'manifest.json'), JSON.stringify({ manifest_version: 3,
    name: 'Local new tab for offline privacy tests', version: '1.0',
    chrome_url_overrides: { newtab: 'blank.html' },
  }), { mode: 0o600 });
  writeFileSync(join(path, 'blank.html'), '<!doctype html><title>Local privacy test tab</title>', { mode: 0o600 });
  return { path, close: () => rmSync(path, { recursive: true, force: true }) };
}
