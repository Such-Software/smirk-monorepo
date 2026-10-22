/** Separate fixed public acceptance contract. The local-only guards do not import this file. */
import { isIP } from 'node:net';
import { FundlessRefusal } from './fundless-error.mjs';

export const PUBLIC_AUTH = Object.freeze({
  origin: 'https://play.wowne.ro', host: 'play.wowne.ro',
  candidate: '6fca51695b941f3ef495912cc77b73790b490888',
  release: 'git-6fca51695b94',
  artifactSha256: '5ddea3d39c987641561bac8368b0a22b446efd546c0925b1ca8f93cf64df26e1',
});
export const PUBLIC_AUTH_ARM = '--run-public-auth';
export function requirePublicAuthArm(args) {
  if (args.length !== 1 || args[0] !== PUBLIC_AUTH_ARM) throw new FundlessRefusal('Public auth requires its single fixed explicit arm.');
}
export function publicHealthAllowed(status, value) {
  return status === 200 && value?.ready === true && value.release?.verified === true &&
    value.release.id === PUBLIC_AUTH.release && value.release.commit === PUBLIC_AUTH.candidate &&
    value.games?.mode === 'FREE' && value.money?.paymentsEnabled === false && value.money?.payoutsEnabled === false &&
    value.checks?.database === 'up' && value.checks?.chain === 'up' && value.checks?.financialRecovery === 'reconciled' &&
    value.checks?.wallet === 'not_required' && value.checks?.daemonIdentity === 'verified' &&
    value.chain?.network === 'mainnet' && value.chain?.source === 'daemon' && Number.isSafeInteger(value.chain.height) &&
    value.chain.height > 0 && value.financialEvents?.enabled === false;
}

/**
 * HTTP projection from Wowngeon 6fca's /api/game-modes handler. This is intentionally
 * separate from publicModeAllowed, which validates the fuller Socket.IO game_mode_info payload.
 */
export function publicHttpModesAllowed(status, value) {
  if (status !== 200 || !value || typeof value !== 'object' || Array.isArray(value)) return false;
  const match = value.match;
  const economies = match?.economies;
  const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  return value.operatedProductProfileId === 'such-play-wow-prestige' &&
    value.cryptoMatchPayoutsEnabled === false && value.soloEnabled === true && value.freePlayEnabled === true &&
    value.FREE?.enabled === true && value.FREE.cost === 0 && value.FREE.payoutMultiplier === 0 &&
    match?.enabled === true && economies !== null && typeof economies === 'object' && !Array.isArray(economies) &&
    Object.keys(economies).length === 1 && hasOwn(economies, 'free') && economies.free === true &&
    !hasOwn(value, 'PAID_SINGLE') && !hasOwn(value, 'PAID_CREDITS') && value.rendererCdnEnabled === false &&
    value.hostedBy?.url === PUBLIC_AUTH.origin + '/';
}

export function publicModeAllowed(info) {
  const match = info?.modes?.match;
  return info?.release?.verified === true && info.release.id === PUBLIC_AUTH.release && info.release.commit === PUBLIC_AUTH.candidate &&
    info.operatedProductProfileId === 'such-play-wow-prestige' && info.mode === 'FREE' && info.freePlayEnabled === true &&
    info.smirkEnabled === true && info.cryptoType === 'WOW' && info.network === 'mainnet' && info.isTestNetwork === false &&
    info.paymentsEnabled === false && info.payoutsEnabled === false && info.directModeEnabled === false && info.creditsModeEnabled === false &&
    info.directPayoutsEnabled === false && info.creditsPayoutsEnabled === false && info.features?.paymentRequired === false &&
    info.features?.creditsSystem === false && info.features?.payouts === false && info.modes?.tavern === true && match?.enabled === true &&
    match.activeRuleset?.id === 'race' && match.economies?.free === true && match.economies.credits_prestige !== true &&
    match.economies.crypto_race !== true && Array.isArray(info.creditPackages) && info.creditPackages.length === 0 &&
    Array.isArray(info.cosmeticProducts) && info.cosmeticProducts.length === 0;
}

// Refuse aliases before WHATWG URL normalization could make them look canonical.
export function fixedPublicUrl(value) {
  return typeof value === 'string' && /^https:\/\/play\.wowne\.ro\/(?!\/)[A-Za-z0-9_./?=&%-]*$/.test(value) &&
    !/%|\\|(?:^|\/)\.{1,2}(?:\/|\?|$)/.test(value);
}
export function publicConnectAllowed(authority) { return authority === 'play.wowne.ro:443'; }
export function publicIpv4(address) {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split('.').map(Number);
  return a > 0 && a < 224 && a !== 10 && a !== 127 &&
    !(a === 169 && b === 254) && !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113);
}
export function admitPublicAddresses(answers) {
  if (!Array.isArray(answers) || !answers.length || answers.length > 16 ||
      answers.some(answer => answer?.family !== 4 || !publicIpv4(answer.address))) {
    throw new FundlessRefusal('Fixed public-host resolution contains missing, private, reserved or unsupported addresses.');
  }
  return [...new Set(answers.map(answer => answer.address))];
}

export function backendRequestAllowed(url, method, backend) {
  if (typeof url !== 'string' || !url.startsWith(backend + '/')) return false;
  const path = url.slice(backend.length);
  const reads = ['/capabilities', '/auth/me', '/auth/nostr/register-challenge', '/auth/nostr/link-challenge'];
  const writes = ['/auth/nostr/register', '/auth/nostr/link', '/auth/nostr', '/auth/refresh'];
  return (method === 'GET' && reads.includes(path)) || (method === 'POST' && writes.includes(path));
}

export function socketEventAllowed(name, data) {
  if (name === 'identity:get') return data === undefined;
  if (name === 'match_reconnect') return data && Object.keys(data).length === 0;
  return name === 'register_client' && data && Object.keys(data).sort().join(',') === 'clientId,userAgent' &&
    typeof data.clientId === 'string' && data.clientId.length < 256 && typeof data.userAgent === 'string' && data.userAgent.length < 2048;
}
export function providerRequestAllowed(request, armed, now = Date.now()) {
  if (!request || request.type !== 'SMIRK_REQUEST' || request.v !== 1 || !Number.isSafeInteger(request.id)) return false;
  const params = request.params;
  if (!params || typeof params !== 'object' || Array.isArray(params)) return false;
  if (['getPublicKeys', 'getAddresses', 'getBackend', 'isConnected'].includes(request.method)) return Object.keys(params).length === 0;
  if (!armed) return false;
  if (request.method === 'connect') return Object.keys(params).join(',') === 'assets' && Array.isArray(params.assets) &&
    params.assets.length === 1 && params.assets[0] === 'wow';
  if (request.method === 'getNostrPublicKey') return Object.keys(params).length === 0;
  if (request.method !== 'signNostrEvent' || Object.keys(params).join(',') !== 'event') return false;
  const event = params.event;
  return event && Object.keys(event).sort().join(',') === 'content,created_at,kind,tags' && event.kind === 27235 &&
    event.content === '' && Number.isSafeInteger(event.created_at) && Math.abs(event.created_at * 1000 - now) <= 60000 &&
    Array.isArray(event.tags) && event.tags.length === 3 && event.tags.every(tag => Array.isArray(tag) && tag.length === 2) &&
    event.tags[0][0] === 'u' && event.tags[0][1] === PUBLIC_AUTH.origin + '/api/auth/smirk/verify' &&
    event.tags[1][0] === 'method' && event.tags[1][1] === 'POST' && event.tags[2][0] === 'challenge' && /^[a-f0-9]{64}$/i.test(event.tags[2][1]);
}

/** HTTP polling is the real Socket.IO transport, with no public WebSocket tunnel. */
export function pollingBodyAllowed(body) {
  if (typeof body !== 'string' || body.length > 16384) return false;
  return body.split('\x1e').every(packet => {
    if (['2', '3', '1', '41'].includes(packet)) return true;
    try {
      if (packet.startsWith('40')) {
        const auth = JSON.parse(packet.slice(2));
        return auth && typeof auth === 'object' && !Array.isArray(auth) &&
          (Object.keys(auth).length === 0 || (Object.keys(auth).join(',') === 'resumeToken' && typeof auth.resumeToken === 'string' && auth.resumeToken.length < 4096));
      }
      if (!packet.startsWith('42')) return false;
      const event = JSON.parse(packet.slice(2));
      return Array.isArray(event) && event.length >= 1 && event.length <= 2 && socketEventAllowed(event[0], event[1]);
    } catch { return false; }
  });
}

export function publicRequestAllowed({ url, method, type, body = undefined, pageGuarded = false }, assets) {
  if (!fixedPublicUrl(url)) return false;
  const parsed = new URL(url);
  const pathname = parsed.pathname;
  if (pathname === '/socket.io/') {
    const keys = [...parsed.searchParams.keys()];
    return ['GET', 'POST'].includes(method) && parsed.searchParams.get('EIO') === '4' && parsed.searchParams.get('transport') === 'polling' &&
      keys.every(key => ['EIO', 'transport', 't', 'sid'].includes(key)) && new Set(keys).size === keys.length &&
      (method === 'GET' || pageGuarded === true || pollingBodyAllowed(body));
  }
  if (pathname === '/api/auth/smirk/status') return method === 'GET' && [...parsed.searchParams.keys()].join(',') === 'socketId' &&
    /^[A-Za-z0-9_-]{1,255}$/.test(parsed.searchParams.get('socketId') ?? '');
  if (['/api/auth/smirk/challenge', '/api/auth/smirk/verify'].includes(pathname)) return method === 'POST' && !parsed.search;
  if (method !== 'GET' || parsed.search) return false;
  if (['/', '/tavern', '/health/ready', '/api/game-modes', '/api/disclosures', '/api/stats', '/runtime-config.js', '/socket.io/socket.io.js'].includes(pathname)) return true;
  return ['script', 'stylesheet', 'font', 'image', 'fetch', 'media'].includes(type) && assets.includes(pathname);
}

/** Source-built sandbox for the proxy alone. DNS happens once before this child is created. */
export function publicProxySandbox(ports, socketDir, addresses) {
  if (!Array.isArray(ports) || ports.length !== 2 || ports.some(port => !Number.isInteger(port) || port < 1024 || port > 65535) ||
      !/^\/private\/tmp\/smirk-fundless-[A-Za-z0-9]+\/socket$/.test(socketDir) || !Array.isArray(addresses) || !addresses.length || addresses.some(address => !publicIpv4(address))) {
    throw new FundlessRefusal('Public proxy containment inputs are not the reviewed fixed-host private fixture.');
  }
  return ['(version 1)', '(allow default)', '(deny network*)',
    '(deny network-outbound (literal "/private/var/run/mDNSResponder"))',
    ...ports.flatMap(port => [`(allow network-bind (local tcp "localhost:${port}"))`, `(allow network-inbound (local tcp "localhost:${port}"))`, `(allow network-outbound (remote tcp "localhost:${port}"))`]),
    ...addresses.map(address => `(allow network-outbound (remote tcp "${address}:443"))`),
    `(allow network* (subpath "${socketDir.slice(0, -'/socket'.length)}"))`,
  ].join('\n');
}
