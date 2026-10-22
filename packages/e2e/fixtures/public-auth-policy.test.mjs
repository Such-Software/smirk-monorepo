import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { PUBLIC_AUTH, requirePublicAuthArm, fixedPublicUrl, publicConnectAllowed, admitPublicAddresses,
  publicHealthAllowed, publicHttpModesAllowed, publicModeAllowed, backendRequestAllowed, providerRequestAllowed, pollingBodyAllowed,
  publicRequestAllowed, publicProxySandbox } from './public-auth-policy.mjs';

const origin = PUBLIC_AUTH.origin;
const request = (method, params = {}) => ({ type: 'SMIRK_REQUEST', v: 1, id: 1, method, params });
const proof = () => ({ kind: 27235, content: '', created_at: Math.floor(Date.now() / 1000),
  tags: [['u', origin + '/api/auth/smirk/verify'], ['method', 'POST'], ['challenge', 'ab'.repeat(32)]] });
const health = () => ({ ready: true, release: { verified: true, id: PUBLIC_AUTH.release, commit: PUBLIC_AUTH.candidate },
  games: { mode: 'FREE' }, money: { paymentsEnabled: false, payoutsEnabled: false }, chain: { source: 'daemon', network: 'mainnet', height: 123 },
  checks: { database: 'up', chain: 'up', wallet: 'not_required', daemonIdentity: 'verified', financialRecovery: 'reconciled' }, financialEvents: { enabled: false } });
const mode = () => ({ release: health().release, operatedProductProfileId: 'such-play-wow-prestige', mode: 'FREE', freePlayEnabled: true,
  smirkEnabled: true, cryptoType: 'WOW', network: 'mainnet', isTestNetwork: false, paymentsEnabled: false, payoutsEnabled: false,
  directModeEnabled: false, creditsModeEnabled: false, directPayoutsEnabled: false, creditsPayoutsEnabled: false,
  features: { paymentRequired: false, creditsSystem: false, payouts: false }, modes: { tavern: true, match: {
    enabled: true, activeRuleset: { id: 'race' }, economies: { free: true, credits_prestige: false, crypto_race: false } } }, creditPackages: [], cosmeticProducts: [] });
// Minimal successful HTTP response shape from the immutable Wowngeon 6fca /api/game-modes producer.
const httpModes = () => ({ operatedProductProfileId: 'such-play-wow-prestige', cryptoMatchPayoutsEnabled: false,
  soloEnabled: true, freePlayEnabled: true, FREE: { name: 'Free Play', cost: 0, payoutMultiplier: 0, enabled: true },
  match: { enabled: true, economies: { free: true } }, rendererCdnEnabled: false,
  hostedBy: { url: 'https://play.wowne.ro/', name: 'play.wowne.ro' } });

test('public lane arm and exact authority cannot widen local or public destinations', () => {
  requirePublicAuthArm(['--run-public-auth']);
  for (const args of [[], ['--run-public-auth', origin], ['--game-login'], ['--run-public-auth=' + origin]]) assert.throws(() => requirePublicAuthArm(args));
  assert.equal(publicConnectAllowed('play.wowne.ro:443'), true);
  for (const value of ['PLAY.wowne.ro:443', 'play.wowne.ro', 'play.wowne.ro:80', 'play.wowne.ro.:443', 'user@play.wowne.ro:443', 'play.wowne.ro.evil:443']) assert.equal(publicConnectAllowed(value), false);
  assert.equal(fixedPublicUrl(origin + '/tavern'), true);
  for (const value of [origin, origin + ':443/', origin + '//else', origin + '/%2e%2e/', origin + '/./', origin + '/a/../b', origin + '/a\\b', origin + '/#fragment', 'http://play.wowne.ro/', 'https://user@play.wowne.ro/']) assert.equal(fixedPublicUrl(value), false);
});

test('fixed-host DNS pinning rejects any private/reserved/unsupported answer without printing it', () => {
  assert.deepEqual(admitPublicAddresses([{ family: 4, address: '8.8.8.8' }]), ['8.8.8.8']);
  for (const address of ['127.0.0.1', '10.1.2.3', '172.16.1.2', '192.168.1.2', '100.64.0.1', '169.254.1.2', '0.0.0.0', '198.18.0.1', '192.0.2.1', '203.0.113.1', '224.0.0.1', '::1', '127.1']) {
    assert.throws(() => admitPublicAddresses([{ family: 4, address }]), error => !String(error).includes(address));
    assert.throws(() => admitPublicAddresses([{ family: 4, address: '8.8.8.8' }, { family: 4, address }]));
  }
  for (const answers of [[], null, [{ family: 6, address: '::1' }]]) assert.throws(() => admitPublicAddresses(answers));
  const profile = publicProxySandbox([18080, 18081], '/private/tmp/smirk-fundless-fixture/socket', ['8.8.8.8']);
  assert.match(profile, /deny network\*/);
  assert.match(profile, /remote tcp "8\.8\.8\.8:443"/);
  for (const addresses of [['127.0.0.1'], ['8.8.8.8") (allow network*)'], []]) assert.throws(() => publicProxySandbox([18080, 18081], '/private/tmp/smirk-fundless-fixture/socket', addresses));
});

test('real-daemon health and full closed game policy must be affirmative with exact release', () => {
  assert.equal(publicHealthAllowed(200, health()), true); assert.equal(publicModeAllowed(mode()), true);
  for (const change of [{ ready: false }, { release: { ...health().release, commit: 'ab'.repeat(20) } },
    { money: { paymentsEnabled: true, payoutsEnabled: false } }, { chain: { source: 'simulated', network: 'mainnet', height: 1 } },
    { checks: {} }, { financialEvents: {} }, { financialEvents: { enabled: true } }]) assert.equal(publicHealthAllowed(200, { ...health(), ...change }), false);
  assert.equal(publicHealthAllowed(302, health()), false);
  for (const change of [{ smirkEnabled: false }, { directPayoutsEnabled: true }, { creditPackages: [{}] }, { release: {} }, { modes: {} }, { isTestNetwork: true }]) assert.equal(publicModeAllowed({ ...mode(), ...change }), false);
  assert.equal(publicModeAllowed({}), false);
});

test('HTTP game-modes policy matches the paused producer without borrowing socket-only fields', () => {
  const value = httpModes();
  assert.equal(publicHttpModesAllowed(200, value), true);
  assert.equal(Object.hasOwn(value, 'release'), false);
  assert.equal(Object.hasOwn(value.match, 'activeRuleset'), false);
  assert.equal(Object.hasOwn(value, 'paymentsEnabled'), false);
  assert.equal(Object.hasOwn(value, 'smirkEnabled'), false);
  assert.equal(publicHttpModesAllowed(200, mode()), false);
  assert.equal(publicModeAllowed(value), false);
  for (const status of [0, 201, 204, 302, 500]) assert.equal(publicHttpModesAllowed(status, value), false);
  for (const invalid of [null, [], 'json', 1]) assert.equal(publicHttpModesAllowed(200, invalid), false);
});

test('HTTP game-modes policy refuses missing fields, wrong types and monetary additions', () => {
  const value = httpModes();
  const without = (object, key) => { const copy = { ...object }; delete copy[key]; return copy; };
  const invalid = [
    without(value, 'operatedProductProfileId'), without(value, 'cryptoMatchPayoutsEnabled'),
    without(value, 'soloEnabled'), without(value, 'freePlayEnabled'), without(value, 'FREE'),
    without(value, 'match'), without(value, 'rendererCdnEnabled'), without(value, 'hostedBy'),
    { ...value, operatedProductProfileId: 'other-profile' }, { ...value, cryptoMatchPayoutsEnabled: 'false' },
    { ...value, soloEnabled: 1 }, { ...value, freePlayEnabled: false },
    { ...value, FREE: { ...value.FREE, enabled: 'true' } },
    { ...value, FREE: { ...value.FREE, cost: '0' } },
    { ...value, FREE: { ...value.FREE, payoutMultiplier: '0' } },
    { ...value, FREE: { ...value.FREE, payoutMultiplier: 1 } },
    { ...value, match: { ...value.match, enabled: false } },
    { ...value, match: { ...value.match, economies: { free: true, credits_prestige: false } } },
    { ...value, match: { ...value.match, economies: { free: true, crypto_race: false } } },
    { ...value, match: { ...value.match, economies: { free: 'true' } } },
    { ...value, PAID_SINGLE: undefined }, { ...value, PAID_CREDITS: {} },
    { ...value, rendererCdnEnabled: true },
    { ...value, hostedBy: { ...value.hostedBy, url: 'http://play.wowne.ro/' } },
    { ...value, hostedBy: { ...value.hostedBy, url: 'https://other.example/' } },
  ];
  for (const candidate of invalid) assert.equal(publicHttpModesAllowed(200, candidate), false);
});

test('message transport allows only explicit WOW/Nostr/public NIP98, never financial or arbitrary signing', () => {
  assert.equal(providerRequestAllowed(request('getBackend'), false), true);
  assert.equal(providerRequestAllowed(request('connect', { assets: ['wow'] }), true), true);
  assert.equal(providerRequestAllowed(request('getNostrPublicKey'), true), true);
  assert.equal(providerRequestAllowed(request('signNostrEvent', { event: proof() }), true), true);
  for (const value of [request('connect', { assets: ['xmr'] }), request('connect', {}), request('requestPayment', {}), request('signMessage', {}),
    request('signNostrEvent', { event: { ...proof(), kind: 1 } }), request('signNostrEvent', { event: { ...proof(), tags: [['u', 'https://else/'], ...proof().tags.slice(1)] } }),
    request('signNostrEvent', { event: { ...proof(), content: randomBytes(32).toString('hex') } }), request('getNostrPublicKey', { extra: true })]) assert.equal(providerRequestAllowed(value, true), false);
  for (const method of ['getNostrPublicKey', 'connect', 'signNostrEvent']) assert.equal(providerRequestAllowed(request(method, method === 'signNostrEvent' ? { event: proof() } : {}), false), false);
});

test('public request and socket polling allowlist excludes queues/chat/invoices/payments and WS', () => {
  const allowed = (url, method = 'GET', body, type = 'fetch') => publicRequestAllowed({ url, method, body, type }, ['/js/app.js']);
  assert.equal(allowed(origin + '/js/app.js', 'GET', undefined, 'script'), true);
  assert.equal(allowed(origin + '/api/auth/smirk/status?socketId=fixture-id'), true);
  assert.equal(allowed(origin + '/api/auth/smirk/verify', 'POST'), true);
  assert.equal(allowed(origin + '/socket.io/?EIO=4&transport=polling&sid=fixture', 'POST', '42["identity:get"]'), true);
  for (const url of ['/api/payment/status/1', '/api/user/fixture/payments', '/api/auth/smirk/verify?other=1', '/socket.io/?EIO=4&transport=websocket', '/socket.io/?EIO=4&transport=polling&resumeToken=secret', '/js/missing.js']) assert.equal(allowed(origin + url), false);
  for (const packet of ['42["match_queue",{"economy":"free"}]', '42["tavern_chat",{"text":"fixture"}]', '42["address:update",{}]', '42["buy_credits",{}]', '42["identity:get",{},"extra"]', '40{"resumeToken":"fixture","other":true}', 'not-json']) assert.equal(pollingBodyAllowed(packet), false);
  const backend = 'http://127.0.0.1:18080/api/v1';
  assert.equal(backendRequestAllowed(backend + '/auth/nostr/register', 'POST', backend), true);
  for (const path of ['/send', '/broadcast', '/swaps', '/auth/payment-invoice', '/capabilities?other=1']) assert.equal(backendRequestAllowed(backend + path, 'GET', backend), false);
});
