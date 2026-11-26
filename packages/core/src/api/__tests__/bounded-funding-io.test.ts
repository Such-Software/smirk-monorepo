import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiClient, type BoundedReadOptions } from '../client';
import { createWalletUtxoMethods, UTXO_RELAY_NOTICE } from '../wallet-utxo';
import { createWalletLwsMethods } from '../wallet-lws';
import { WalletKeystore } from '../../keystore';
import { InMemoryStorage } from '../../state/platform';
import { generateMnemonicPhrase } from '../../hd';
import { utxoTransactionId } from '../../payments/send-broadcast-checkpoint';

const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function withFetch(body: () => Promise<void>, fetcher: typeof fetch) {
  const previous = globalThis.fetch; globalThis.fetch = fetcher;
  try { await body(); } finally { globalThis.fetch = previous; }
}

test('bounded funding POST reports timeout but retains terminal ownership through actual body cancellation', async () => {
  const cancellation = deferred(), caller = new AbortController(); let terminal!: Promise<void>, retired = false, posts = 0;
  let signal: AbortSignal | null | undefined;
  await withFetch(async () => {
    const api = createWalletUtxoMethods(new ApiClient('https://backend.example.invalid/api/v1'));
    const response = await api.broadcastTx('ltc', '00', { signal: caller.signal, timeoutMs: 15, maxResponseBytes: 4096,
      trackTerminal: value => { terminal = value; void value.then(() => { retired = true; }); } });
    assert.equal(response.code, 'BOUNDED_TIMEOUT'); assert.equal(posts, 1); assert.equal(signal?.aborted, true);
    await turn(); assert.equal(retired, false, 'timeout is not actual request retirement');
    cancellation.resolve(); await terminal; assert.equal(retired, true); assert.equal(posts, 1);
  }, async (_url, init) => {
    posts++; signal = init?.signal;
    assert.equal(init?.method, 'POST'); assert.equal('boundedRead' in init!, false);
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('{')); },
      cancel() { return cancellation.promise; } }));
  });
});

test('a late funding response remains cleanup-only and cannot retire before its body stops', async () => {
  const cancellation = deferred(), caller = new AbortController(); let deliver!: (response: Response) => void;
  let terminal!: Promise<void>, retired = false, posts = 0;
  await withFetch(async () => {
    const client = new ApiClient('https://backend.example.invalid');
    const pending = client.request('/funding', { method: 'POST', body: '{}', boundedRead: { signal: caller.signal,
      timeoutMs: 1000, maxResponseBytes: 4096, trackTerminal: value => { terminal = value; void value.then(() => { retired = true; }); } } });
    caller.abort(); assert.equal((await pending).code, 'BOUNDED_ABORTED'); await turn(); assert.equal(retired, false);
    deliver(new Response(new ReadableStream({ cancel() { return cancellation.promise; } })));
    await turn(); assert.equal(retired, false);
    cancellation.resolve(); await terminal; assert.equal(retired, true); assert.equal(posts, 1);
  }, async () => { posts++; return new Promise<Response>(resolve => { deliver = resolve; }); });
});

test('real wallet lock aborts a funding body and keeps terminal cleanup separately observable', async () => {
  const owner = new WalletKeystore(new InMemoryStorage());
  const wallet = await owner.createWallet({ mnemonic: generateMnemonicPhrase(), password: crypto.randomUUID(), iterations: 1000 });
  const cancellation = deferred(), started = deferred(); let terminal!: Promise<void>, retired = false, posts = 0;
  try {
    await withFetch(async () => {
      const options: BoundedReadOptions = { signal: owner.captureSessionSignal(wallet), timeoutMs: 1000,
        maxResponseBytes: 4096, assertCurrent: () => owner.assertUnlockedWallet(wallet),
        trackTerminal: value => { terminal = value; void value.then(() => { retired = true; }); } };
      const pending = createWalletUtxoMethods(new ApiClient('https://backend.example.invalid')).broadcastTx('ltc', '00', options);
      await started.promise; owner.lock();
      const response = await pending;
      assert.ok(response.code === 'BOUNDED_ABORTED' || response.code === 'BOUNDED_AUTHORITY_CHANGED');
      await turn(); assert.equal(retired, false); assert.equal(posts, 1);
      cancellation.resolve(); await terminal; assert.equal(retired, true); assert.equal(posts, 1);
    }, async () => { posts++; return new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode('{')); started.resolve(); }, cancel() { return cancellation.promise; } })); });
  } finally { cancellation.resolve(); owner.lock(); }
});

test('both broadcast transports refuse a real HTTP redirect without sending the wire to another destination', async () => {
  const { createServer } = await import('node:http');
  let originalPosts=0,redirectedPosts=0,terminal!:Promise<void>;
  let targetUrl='';
  const target=createServer((_request,response)=>{redirectedPosts++;response.writeHead(200,{'content-type':'application/json'});response.end('{}');});
  const source=createServer((_request,response)=>{originalPosts++;response.writeHead(307,{location:targetUrl});response.end();});
  const listen=(server:ReturnType<typeof createServer>)=>new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const close=(server:ReturnType<typeof createServer>)=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();});
  try{
    await listen(target);const targetAddress=target.address();assert.ok(targetAddress&&typeof targetAddress==='object');targetUrl=`http://127.0.0.1:${targetAddress.port}/redirected`;
    await listen(source);const sourceAddress=source.address();assert.ok(sourceAddress&&typeof sourceAddress==='object');
    const client=new ApiClient(`http://127.0.0.1:${sourceAddress.port}`);client.setWalletApiStyle('namespaced');
    const response=await createWalletUtxoMethods(client).broadcastTx('ltc','00',{signal:new AbortController().signal,timeoutMs:1000,maxResponseBytes:4096,
      trackTerminal:value=>{terminal=value;}});
    await terminal;assert.equal(response.data,undefined);assert.ok(response.error);assert.equal(originalPosts,1);assert.equal(redirectedPosts,0);
    const ordinary = await createWalletUtxoMethods(client).broadcastTx('ltc', '00');
    assert.equal(ordinary.code, 'UTXO_BROADCAST_UNVERIFIED');
    assert.equal(originalPosts, 2);
    assert.equal(redirectedPosts, 0);
  }finally{await Promise.all([close(source),close(target)]);}
});

test('UTXO broadcast only acknowledges the submitted wire and never returns server text as a txid', async () => {
  // Inert SegWit fixture. The transaction ID excludes the witness bytes.
  const wire = '02000000000101' + '11'.repeat(32) + '0000000000ffffffff01e803000000000000160014' + '22'.repeat(20) + '01014200000000';
  const txid = utxoTransactionId(wire);
  const warning = '<br/>The relay reported a warning.<br><a href="https://example.invalid/">More information</a><br/>';
  for (const reported of [warning, 'ab'.repeat(32), null, txid.toUpperCase()]) {
    let posts = 0;
    await withFetch(async () => {
      const api = createWalletUtxoMethods(new ApiClient('https://backend.example.invalid/api/v1'));
      const reply = await api.broadcastTx('btc', wire);
      if (reported === txid.toUpperCase()) {
        assert.equal(reply.data?.txid, txid);
      } else {
        assert.equal(reply.data, undefined);
        assert.equal(reply.code, 'UTXO_BROADCAST_UNVERIFIED');
        assert.ok(!JSON.stringify(reply).includes(warning));
      }
      if (reported === warning) {
        assert.equal(reply.relayWarning, UTXO_RELAY_NOTICE);
        assert.doesNotMatch(JSON.stringify(reply), /relay reported|More information|href=|example\.invalid/);
      } else {
        assert.equal(reply.relayWarning, undefined);
      }
      assert.equal(posts, 1);
    }, async (_url, init) => {
      posts++;
      assert.equal(init?.method, 'POST');
      assert.equal(JSON.parse(String(init?.body)).tx_hex, wire);
      return Response.json({ asset: 'btc', txid: reported });
    });
  }
});


test('bounded funding keeps a warning reply behind the controlled response boundary', async () => {
  await withFetch(async () => {
    const api = createWalletUtxoMethods(new ApiClient('https://backend.example.invalid'));
    const reply = await api.broadcastTx('ltc', '00', {
      signal: new AbortController().signal,
      timeoutMs: 1000,
      maxResponseBytes: 4096,
    });
    assert.equal(reply.data, undefined);
    assert.equal(reply.relayWarning, undefined);
    assert.equal(reply.code, 'UTXO_BROADCAST_UNVERIFIED');
  }, async () => Response.json({ txid: '<br/>Unexpected relay warning<br/>' }));
});

test('ordinary UTXO broadcast hides remote HTTP and JSON parse errors', async () => {
  const canary = '<br/>Untrusted relay text.<br/>';
  for (const status of [200, 422, 502]) {
    await withFetch(async () => {
      const api = createWalletUtxoMethods(new ApiClient('https://backend.example.invalid'));
      const reply = await api.broadcastTx('btc', '00');
      assert.equal(reply.data, undefined);
      assert.equal(reply.code, 'UTXO_BROADCAST_UNVERIFIED');
      assert.ok(!JSON.stringify(reply).includes(canary));
      assert.equal(reply.relayWarning, undefined);
    }, async () => new Response(canary, { status }));
  }
});

test('the long XMR decoy prefetch remains bounded and cannot extend a broadcast', async () => {
  const client = new ApiClient('https://backend.example.invalid/api/v1');
  client.setWalletApiStyle('namespaced');
  const methods = createWalletLwsMethods(client);
  const caller = new AbortController();
  const reads = { signal: caller.signal, timeoutMs: 60_000, maxResponseBytes: 1024 * 1024 };
  const request = deferred();
  const cancellation = deferred();
  let terminal!: Promise<void>;
  let retired = false;
  let fetches = 0;

  await withFetch(async () => {
    const pending = methods.getRandomOuts('xmr', 15, {
      ...reads,
      trackTerminal: value => { terminal = value; void value.then(() => { retired = true; }); },
    });
    await Promise.race([
      request.promise,
      pending.then(() => assert.fail('the 60-second decoy read refused before dispatch')),
    ]);
    caller.abort();
    assert.equal((await pending).code, 'BOUNDED_ABORTED');
    await turn();
    assert.equal(retired, false);
    cancellation.resolve();
    await terminal;
    assert.equal(retired, true);

    const next = { ...reads, signal: new AbortController().signal };
    const broadcast = await methods.submitLwsTx('xmr', '00', next);
    assert.equal(broadcast.data, undefined);
    assert.ok(broadcast.error);
    assert.equal((await methods.getRandomOuts('wow', 21, next)).code, 'BOUNDED_INVALID_OPTIONS');
    assert.equal((await methods.getRandomOuts('xmr', 30, next)).code, 'BOUNDED_INVALID_OPTIONS');
    assert.equal((await methods.getRandomOuts('xmr', 15, {...next, timeoutMs: 60_001})).code, 'BOUNDED_INVALID_OPTIONS');
    assert.equal(fetches, 1);
  }, async (url, options) => {
    assert.equal(url, 'https://backend.example.invalid/api/v1/wallet/lws/random_outs');
    assert.deepEqual(JSON.parse(String(options?.body)), { asset: 'xmr', count: 15, amounts: ['0'] });
    fetches++;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{'));
        request.resolve();
      },
      cancel() { return cancellation.promise; },
    }));
  });
});


test('direct XMR decoy reads cannot extend their deadline by registering a terminal callback', async () => {
  const client = new ApiClient('https://backend.example.invalid/api/v1');
  const methods = createWalletLwsMethods(client);
  client.setWalletApiStyle('namespaced');
  const read = { signal: new AbortController().signal, timeoutMs: 30_000, maxResponseBytes: 1024 * 1024,
    trackTerminal(terminal: Promise<void>) { void terminal.catch(() => {}); } };
  const bodies: unknown[] = [];
  await withFetch(async () => {
    for (const count of [30, 15 * 65]) {
      assert.equal((await methods.getRandomOuts('xmr', count, read)).code, 'BOUNDED_INVALID_OPTIONS');
    }
    assert.ok((await methods.getRandomOuts('xmr', 30, { ...read, timeoutMs: 10_000 })).data);
    assert.deepEqual(bodies, [{ asset: 'xmr', count: 15, amounts: ['0', '0'] }]);
  }, async (url, options) => {
    assert.equal(url, 'https://backend.example.invalid/api/v1/wallet/lws/random_outs');
    bodies.push(JSON.parse(String(options?.body)));
    return new Response(JSON.stringify({ amount_outs: [{ outputs: [] }] }));
  });
});
