import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SmirkApi } from '../../../api';
import { createChainProviders } from '../../../chain/registry';
import { SmirkUtxoProvider } from '../../../chain/smirk-backend';
import { observeLtcLock, validateLtcObservationTarget, isLtcObservationCurrent, compareLtcObservations,
  type LtcLockObservationTarget, type LtcObservationReceipt, type LtcObservationResult } from '../ltc-observation';

// Native Graph::build/from_graph public vector, including a non-palindromic display-order txid.
const target: LtcLockObservationTarget = Object.freeze({ schema: 1, asset: 'ltc', network: 'mainnet',
  graphDigest: 'af4118215adecb2957f62e36543bf0a263d309cf9dbad517c7883e8d59b83b6a',
  txid: 'e98bf409fb558233741bbcb2002cb5b5ba4170a38ee71f003398d5de54864ea9', vout: 1,
  scriptPubkey: '00209b984c7bae3efddc3a3f0a20ff81bfe89ed1fe07ff13e562149ee654bed845db', valueAtoms: 5000000001,
  address: 'ltc1qnwvyc7aw8m7acw3lpgs0lqdlaz0drls8luf72cs5nmn9f0kcghds66rwa9',
  targetDigest: '8ed2496300d2b9546ea8d7f5c189b4e573a6a6f7a1bf2960bcade34e9e5d334f' });
const unrelatedTxid = 'ab'.repeat(32);
const history = (height = 90) => ({ asset: 'ltc', address: target.address, transactions: [{ txid: target.txid, height }, { txid: unrelatedTxid, height: 80 }] });
const outputs = (height = 90) => ({ asset: 'ltc', address: target.address, utxos: [{ txid: target.txid, vout: target.vout, value: target.valueAtoms, height }] });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
interface Request { url: string; method: string | undefined; body: unknown; signal: AbortSignal | null | undefined }
function harness() {
  const client = new SmirkApi('https://public-test.invalid/api/v1'); client.setWalletApiStyle('namespaced');
  return { client, registry: createChainProviders(client), caller: new AbortController(), calls: [] as Request[] };
}
async function withFetch(h: ReturnType<typeof harness>, run: () => Promise<void>, override?: (call: Request, index: number) => Promise<Response> | Response): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const call = { url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined, signal: init?.signal };
    h.calls.push(call);
    return override ? override(call, h.calls.length) : json(call.url.endsWith('/heights') ? { ltc: 100 } : call.url.endsWith('/history') ? history() : outputs());
  };
  try { await run(); } finally { globalThis.fetch = original; }
}
function receipt(result: LtcObservationResult): LtcObservationReceipt {
  assert.equal(result.status, 'observed'); if (result.status !== 'observed') throw new Error('expected observation'); return result.receipt;
}
function unknown(result: LtcObservationResult, cause: string): void { assert.deepEqual(result, { status: 'unknown', cause }); }

test('native graph target fields and display endianness are bound before any read', () => {
  assert.deepEqual(validateLtcObservationTarget(target), target);
  for (const [key, value] of Object.entries({ schema: 2, asset: 'btc', network: 'testnet', graphDigest: 'ff'.repeat(32),
    txid: target.txid.match(/../g)!.reverse().join(''), vout: 257, scriptPubkey: '0020' + 'ff'.repeat(32),
    valueAtoms: target.valueAtoms + 1, address: target.address.toUpperCase(), targetDigest: 'ff'.repeat(32) })) {
    assert.throws(() => validateLtcObservationTarget({ ...target, [key]: value } as LtcLockObservationTarget));
  }
});

test('actual SDK path issues only four existing reads for the one lock address', async () => {
  const h = harness();
  await withFetch(h, async () => {
    const r = receipt(await observeLtcLock(h.registry, target, h.caller.signal));
    assert.equal(r.trust, 'backend_relative'); assert.equal(r.coverage, 'non_atomic_complete');
    assert.equal(r.backendRelativeDepth, 11); assert.equal(r.snapshot, 'equal_reported_tips');
    assert.equal(r.scriptAssociation, 'local_graph_and_backend_address_query');
    assert.equal(r.interval.expiresAt - r.interval.startedAt, 15000);
    assert.equal(isLtcObservationCurrent(r, h.registry, h.caller.signal), true);
    assert.equal(isLtcObservationCurrent(JSON.parse(JSON.stringify(r)), h.registry, h.caller.signal), false);
    assert.equal(JSON.stringify(r).includes(unrelatedTxid), false);
    assert.ok(Object.isFrozen(r) && Object.isFrozen(r.target) && Object.isFrozen(r.backend));
    assert.deepEqual(h.calls.map(c => [new URL(c.url).pathname, c.method, c.body]), [
      ['/api/v1/wallet/heights', 'GET', undefined],
      ['/api/v1/wallet/utxo/history', 'POST', { asset: 'ltc', address: target.address }],
      ['/api/v1/wallet/utxo/utxos', 'POST', { asset: 'ltc', address: target.address }],
      ['/api/v1/wallet/heights', 'GET', undefined],
    ]);
    h.client.setBaseUrl('https://other-public-test.invalid');
    assert.equal(isLtcObservationCurrent(r, h.registry, h.caller.signal), false);
  });
});

test('negative history and zero UTXO heights retain unconfirmed reports', async () => {
  const h = harness();
  await withFetch(h, async () => {
    const r = receipt(await observeLtcLock(h.registry, target, h.caller.signal));
    assert.deepEqual(r.history, { state: 'backend_reported_unconfirmed', rawHeight: -17 });
    assert.equal(r.output.state, 'backend_reported_unspent_unconfirmed'); assert.equal(r.backendRelativeDepth, undefined);
  }, call => json(call.url.endsWith('/heights') ? { ltc: 100 } : call.url.endsWith('/history') ? history(-17) : outputs(0)));
});

test('incomplete and moving-tip reads retain facts without combined depth or absence proof', async () => {
  for (const missing of ['history', 'utxos', 'both', 'neither']) {
    const h = harness();
    await withFetch(h, async () => {
      const r = receipt(await observeLtcLock(h.registry, target, h.caller.signal));
      assert.equal(r.snapshot, 'unstable_snapshot'); assert.equal(r.backendRelativeDepth, undefined);
      assert.equal(r.coverage, missing === 'neither' ? 'non_atomic_complete' : 'non_atomic_incomplete');
      assert.equal(r.tipBefore, 100); assert.equal(r.tipAfter, 101);
    }, (call, index) => json(call.url.endsWith('/heights') ? { ltc: index === 1 ? 100 : 101 } :
      call.url.endsWith('/history') ? (missing === 'history' || missing === 'both' ? { ...history(), transactions: [] } : history()) :
      (missing === 'utxos' || missing === 'both' ? { ...outputs(), utxos: [] } : outputs())));
  }
  const h = harness();
  await withFetch(h, async () => {
    const r = receipt(await observeLtcLock(h.registry, target, h.caller.signal));
    assert.equal(r.coverage, 'non_atomic_incomplete'); assert.equal(r.backendRelativeDepth, undefined);
  }, c => json(c.url.endsWith('/heights') ? { ltc: 100 } : c.url.endsWith('/history') ? history() : { ...outputs(), utxos: [] }));
});

test('URL, dialect and registry A to B to A changes are rejected during await', async () => {
  for (const kind of ['url', 'dialect', 'registry']) {
    const h = harness();
    await withFetch(h, async () => { unknown(await observeLtcLock(h.registry, target, h.caller.signal), 'routing_changed'); assert.equal(h.calls.length, 1); }, () => {
      if (kind === 'url') { const original = h.client.getBaseUrl(); h.client.setBaseUrl('https://other-public-test.invalid'); h.client.setBaseUrl(original); }
      if (kind === 'dialect') { h.client.setWalletApiStyle('flat'); h.client.setWalletApiStyle('namespaced'); }
      if (kind === 'registry') { const original = h.registry.utxo('ltc'); h.registry.setUtxo('ltc', new SmirkUtxoProvider('ltc', h.client)); h.registry.setUtxo('ltc', original); }
      return json({ ltc: 100 });
    });
  }
});

test('custom registries, disguised providers and invalid targets refuse without a request', async () => {
  const h = harness();
  await withFetch(h, async () => {
    unknown(await observeLtcLock({ ...h.registry }, target, h.caller.signal), 'unsupported_registry');
    const original = h.registry.utxo('ltc'); h.registry.setUtxo('ltc', { ...original } as typeof original);
    unknown(await observeLtcLock(h.registry, target, h.caller.signal), 'unsupported_provider');
    unknown(await observeLtcLock(h.registry, { ...target, valueAtoms: 1 }, h.caller.signal), 'invalid_target');
    assert.equal(h.calls.length, 0);
  });
});

test('wrong asset/address, duplicate identities, unsafe amounts and malformed row values refuse', async () => {
  const cases: [string, () => unknown, string][] = [
    ['history', () => ({ ...history(), asset: 'btc' }), 'inconsistent_response'],
    ['utxos', () => ({ ...outputs(), address: 'another-public-address' }), 'inconsistent_response'],
    ['history', () => ({ ...history(), transactions: [history().transactions[0], history().transactions[0]] }), 'inconsistent_response'],
    ['utxos', () => ({ ...outputs(), utxos: [outputs().utxos[0], outputs().utxos[0]] }), 'inconsistent_response'],
    ['utxos', () => ({ ...outputs(), utxos: [{ ...outputs().utxos[0], value: Number.MAX_SAFE_INTEGER + 1 }] }), 'malformed_response'],
    ['utxos', () => ({ ...outputs(), utxos: [{ ...outputs().utxos[0], value: target.valueAtoms + 1 }] }), 'inconsistent_response'],
    ['history', () => history(101), 'inconsistent_target_height'],
    ['utxos', () => outputs(101), 'inconsistent_target_height'],
    ['utxos', () => outputs(-1), 'malformed_response'],
    ['utxos', () => ({ ...outputs(), utxos: [{ ...outputs().utxos[0], vout: 1.5 }] }), 'malformed_response'],
    ['history', () => ({ ...history(), transactions: [{ txid: target.txid.toUpperCase(), height: 90 }] }), 'malformed_response'],
    ['history', () => ({ ...history(), transactions: [{ txid: target.txid, height: '90' }] }), 'malformed_response'],
    ['history', () => ({ ...history(), transactions: new Array(4097).fill(history().transactions[0]) }), 'malformed_response'],
    ['history', () => history(89), 'inconsistent_target_height'],
    ['history', () => history(-1), 'inconsistent_target_height'],
  ];
  for (const [path, body, cause] of cases) {
    const h = harness();
    await withFetch(h, async () => { unknown(await observeLtcLock(h.registry, target, h.caller.signal), cause); assert.ok(h.calls.length <= 4); }, c =>
      json(c.url.endsWith('/heights') ? { ltc: 100 } : c.url.endsWith('/' + path) ? body() : c.url.endsWith('/history') ? history() : outputs()));
  }
});

test('null tip, HTTP refusal, body overflow and network failure remain explicit unknowns without retry', async () => {
  for (const [response, cause] of [
    [() => json({ ltc: null }), 'unknown_tip'], [() => json('rate limit', 429), 'rate_limited'],
    [() => json('not authorized', 401), 'unauthorized'], [() => json('x'.repeat(16385)), 'body_limit'],
    [() => { throw new Error('untrusted transport diagnostic'); }, 'transport_failure'],
  ] as const) {
    const h = harness();
    await withFetch(h, async () => { unknown(await observeLtcLock(h.registry, target, h.caller.signal), cause); assert.equal(h.calls.length, 1); }, response);
  }
});

test('caller abort during a hanging body cancels readers and never starts the address reads', async () => {
  const h = harness(); let cancelled = false;
  await withFetch(h, async () => {
    const pending = observeLtcLock(h.registry, target, h.caller.signal);
    h.caller.abort(); unknown(await pending, 'aborted'); assert.equal(h.calls.length, 1);
  }, () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{')); }, cancel() { cancelled = true; } })));
  await new Promise<void>(done => setImmediate(done)); assert.equal(cancelled, true);
});

test('wall rollback and exact original expiry refuse, and old receipts do not renew', async () => {
  for (const change of [-1, 15000]) {
    const h = harness(); const original = Date.now; let now = original(); Date.now = () => now;
    try { await withFetch(h, async () => { unknown(await observeLtcLock(h.registry, target, h.caller.signal), change < 0 ? 'clock_rollback' : 'stale'); assert.equal(h.calls.length, 1); }, () => { now += change; return json({ ltc: 100 }); }); }
    finally { Date.now = original; }
  }
  const h = harness(); const original = Date.now; let now = original(); Date.now = () => now;
  try { await withFetch(h, async () => { const r = receipt(await observeLtcLock(h.registry, target, h.caller.signal)); now = r.interval.expiresAt; assert.equal(isLtcObservationCurrent(r, h.registry, h.caller.signal), false); }); }
  finally { Date.now = original; }
});

test('comparison reports regression and changed rows but cannot detect same-height block replacement', async () => {
  const h = harness(); let changed = false;
  await withFetch(h, async () => {
    const first = receipt(await observeLtcLock(h.registry, target, h.caller.signal));
    const equal = receipt(await observeLtcLock(h.registry, target, h.caller.signal));
    assert.deepEqual(compareLtcObservations(first, equal), { comparable: true, warnings: [] });
    changed = true;
    const next = receipt(await observeLtcLock(h.registry, target, h.caller.signal));
    assert.deepEqual(compareLtcObservations(first, next), { comparable: true, warnings: ['tip_regression', 'history_changed', 'output_changed'] });
    h.client.setBaseUrl('https://other-public-test.invalid');
    const other = receipt(await observeLtcLock(h.registry, target, h.caller.signal));
    assert.deepEqual(compareLtcObservations(next, other), { comparable: false });
  }, c => json(c.url.endsWith('/heights') ? { ltc: changed ? 99 : 100 } : c.url.endsWith('/history') ? history(changed ? -1 : 90) : outputs(changed ? 0 : 90)));
});

test('coherent rows above ending tip are invalid and matching raw zero remains unconfirmed', async () => {
  for (const height of [0, 101]) {
    const h = harness();
    await withFetch(h, async () => {
      const result = await observeLtcLock(h.registry, target, h.caller.signal);
      if (height === 101) unknown(result, 'malformed_response');
      else assert.equal(receipt(result).history.state, 'backend_reported_unconfirmed');
    }, c => json(c.url.endsWith('/heights') ? { ltc: 100 } : c.url.endsWith('/history') ? history(height) : outputs(height)));
  }
});

test('a failing concurrent read cancels the sibling and never schedules the ending tip', async () => {
  const h = harness(); let cancelled = false;
  await withFetch(h, async () => {
    unknown(await observeLtcLock(h.registry, target, h.caller.signal), 'rate_limited');
    await new Promise<void>(done => setImmediate(done));
    assert.equal(h.calls.length, 3); assert.equal(cancelled, true);
  }, c => c.url.endsWith('/heights') ? json({ ltc: 100 }) : c.url.endsWith('/history') ? json('retry later', 429) :
    new Response(new ReadableStream({ cancel() { cancelled = true; } })));
});

test('late fetch completion after abort is cleanup only and does not restart observation', async () => {
  const h = harness(); let resolve!: (r: Response) => void; let cancelled = false;
  await withFetch(h, async () => {
    const pending = observeLtcLock(h.registry, target, h.caller.signal);
    h.caller.abort(); unknown(await pending, 'aborted');
    resolve(new Response(new ReadableStream({ cancel() { cancelled = true; } })));
    await new Promise<void>(done => setImmediate(done));
    assert.equal(cancelled, true); assert.equal(h.calls.length, 1);
  }, () => new Promise<Response>(done => { resolve = done; }));
});

test('monotonic rollback and exact elapsed deadline refuse despite an unchanged wall clock', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis.performance, 'now');
  const actualNow = performance.now.bind(performance);
  for (const change of [-1, 15000]) {
    const h = harness(); let monotonic = actualNow();
    Object.defineProperty(performance, 'now', { configurable: true, value: () => monotonic });
    try { await withFetch(h, async () => {
      const result = await observeLtcLock(h.registry, target, h.caller.signal);
      // The bounded SDK and observer may catch the injected clock change in
      // either order. Both must refuse before further reads or a receipt.
      assert.equal(result.status, 'unknown');
      assert.ok(!Object.hasOwn(result, 'receipt'));
      if (result.status === 'unknown') assert.ok(result.cause.length > 0);
      assert.equal(h.calls.length, 1);
    }, () => { monotonic += change; return json({ ltc: 100 }); }); }
    finally { if (descriptor) Object.defineProperty(performance, 'now', descriptor); else Reflect.deleteProperty(performance, 'now'); }
  }
});

test('original cancellation cannot be renewed by supplying a fresh signal after success', async () => {
  const h = harness();
  await withFetch(h, async () => {
    const r = receipt(await observeLtcLock(h.registry, target, h.caller.signal));
    const laterCaller = new AbortController();
    assert.equal(isLtcObservationCurrent(r, h.registry, laterCaller.signal), true);
    h.caller.abort();
    assert.equal(isLtcObservationCurrent(r, h.registry, laterCaller.signal), false);
  });
});

test('per-request deadlines shrink with the original total budget across all read stages', async () => {
  const h = harness();
  const originalNow = Date.now; let wall = originalNow(); Date.now = () => wall;
  const originalTimer = globalThis.setTimeout; const delays: number[] = [];
  globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    delays.push(delay ?? 0); return originalTimer(callback, delay, ...args);
  }) as typeof setTimeout;
  try { await withFetch(h, async () => {
    const r = receipt(await observeLtcLock(h.registry, target, h.caller.signal));
    assert.equal(r.interval.expiresAt - r.interval.startedAt, 15000);
    assert.ok(delays[0]! > 0 && delays[0]! <= 15000);
    assert.deepEqual(delays.slice(1), [10000, 9000, 9000, 7000]);
  }, (c, index) => {
    if (index === 1) wall += 6000;
    if (c.url.endsWith('/utxos')) wall += 2000;
    return json(c.url.endsWith('/heights') ? { ltc: 100 } : c.url.endsWith('/history') ? history() : outputs());
  }); } finally { globalThis.setTimeout = originalTimer; Date.now = originalNow; }
});

test('the original total timer cancels pending reads without exposing a late receipt', async () => {
  const h = harness(); const original = globalThis.setTimeout;
  let totalDeadline!: () => void;
  globalThis.setTimeout = ((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    if (!totalDeadline) totalDeadline = () => callback(...args);
    return original(callback, delay, ...args);
  }) as typeof setTimeout;
  try { await withFetch(h, async () => {
    unknown(await observeLtcLock(h.registry, target, h.caller.signal), 'stale');
    assert.equal(h.calls.length, 2);
  }, c => {
    if (c.url.endsWith('/heights')) return json({ ltc: 100 });
    totalDeadline();
    return new Response(new ReadableStream());
  }); } finally { globalThis.setTimeout = original; }
});

test('invalid backend URL metadata and runtime dialect refuse without requests or input exposure', async () => {
  const generated = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), value => value.toString(16).padStart(2, '0')).join('');
  const inMemoryUserinfo = `https://${generated()}:${generated()}@public-test.invalid/api/v1`;
  const urls = ['', 'not-an-absolute-url', 'ftp://public-test.invalid/api/v1',
    'https://public-test.invalid/api/v1?public=1', 'https://public-test.invalid?',
    'https://public-test.invalid/api/v1#public', 'https://public-test.invalid#',
    'https://@public-test.invalid/api/v1', inMemoryUserinfo,
    ' https://public-test.invalid/api/v1', '\nhttps://public-test.invalid/api/v1',
    'https://public-\ttest.invalid/api/v1', 'https://public-test.invalid/a b',
    'https://public-test.invalid\\api', 'https://public-test.invalid/' + 'a'.repeat(2048),
    'https://public-test.invalid/' + 'é'.repeat(1024)];
  for (const url of urls) {
    const h = harness(); h.client.setBaseUrl(url);
    await withFetch(h, async () => {
      const result = await observeLtcLock(h.registry, target, h.caller.signal);
      // Assertions deliberately never print the route or a receipt on failure.
      assert.equal(result.status, 'unknown');
      assert.equal(result.status === 'unknown' && result.cause === 'invalid_backend', true);
      assert.equal(JSON.stringify(result).includes(url) && url.length > 0, false);
      assert.equal(h.calls.length, 0);
    });
  }
  for (const dialect of ['unsupported', undefined, 1]) {
    const h = harness(); h.client.setWalletApiStyle(dialect as 'flat');
    await withFetch(h, async () => {
      unknown(await observeLtcLock(h.registry, target, h.caller.signal), 'invalid_backend');
      assert.equal(h.calls.length, 0);
    });
  }
});

test('valid HTTP routes are preserved exactly, with path at-signs and the UTF8 byte boundary', async () => {
  const prefix = 'https://public-test.invalid/';
  for (const url of ['HTTP://PUBLIC-TEST.INVALID/api/v1', 'https://public-test.invalid/public@path', prefix + 'a'.repeat(2048 - prefix.length)]) {
    const h = harness(); h.client.setBaseUrl(url);
    await withFetch(h, async () => {
      const r = receipt(await observeLtcLock(h.registry, target, h.caller.signal));
      assert.equal(r.backend.url, url);
      assert.equal(h.calls[0]!.url, url + '/wallet/heights');
    });
  }
});
