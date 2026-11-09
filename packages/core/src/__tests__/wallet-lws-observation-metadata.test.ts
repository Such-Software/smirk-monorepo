import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ApiClient, type ApiResponse, type WalletApiStyle } from '../api/client';
import { createWalletLwsMethods } from '../api/wallet-lws';

class ReplyClient extends ApiClient {
  readonly paths: string[] = [];

  constructor(style: WalletApiStyle, private readonly reply: ApiResponse<unknown>) {
    super('https://wallet.invalid/api/v1');
    this.setWalletApiStyle(style);
  }

  override async request<T>(path: string): Promise<ApiResponse<T>> {
    this.paths.push(path);
    return this.reply as ApiResponse<T>;
  }
}

function historyReply(style: WalletApiStyle, unlockTime: unknown) {
  const txid = randomUUID();
  const transaction = {
    ...(style === 'namespaced' ? { hash: txid, mempool: true } : { txid, is_pending: true }),
    height: 123,
    timestamp: '2026-10-17T00:00:00Z',
    total_received: '42',
    payment_id: 'public-payment-id',
    subaddr_index: { major: 0, minor: 2 },
    ...(unlockTime !== undefined ? { unlock_time: unlockTime } : {}),
  };
  return { txid, reply: { data: { asset: 'wow', transactions: [transaction] }, status: 200 } };
}

for (const style of ['flat', 'namespaced'] as const) {
  for (const unlockTime of [0, 10_000_000, 4_000_000_000, Number.MAX_SAFE_INTEGER]) {
    test(`${style} history preserves explicit unlock metadata ${unlockTime}`, async () => {
      const { txid, reply } = historyReply(style, unlockTime);
      const client = new ReplyClient(style, reply);
      const result = await createWalletLwsMethods(client).getLwsHistory('wow', 'public-address', '');
      const transaction = result.data?.transactions[0];
      assert.ok(transaction);
      assert.equal(transaction.unlock_time, unlockTime);
      assert.equal(transaction.txid, txid);
      assert.equal(transaction.is_pending, true);
      assert.equal(transaction.height, 123);
      assert.equal(transaction.total_received, '42');
      assert.deepEqual(transaction.spent_outputs, []);
      assert.equal(transaction.payment_id, 'public-payment-id');
      assert.deepEqual(transaction.subaddr_index, { major: 0, minor: 2 });
      assert.equal(result.status, 200);
      assert.deepEqual(client.paths, ['/wallet/lws/history']);
    });
  }

  test(`${style} history leaves missing or malformed unlock metadata unknown`, async () => {
    for (const unlockTime of [
      undefined, null, '0', '10000000', true, {}, [], -1, 0.5,
      Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      const { reply } = historyReply(style, unlockTime);
      const result = await createWalletLwsMethods(new ReplyClient(style, reply))
        .getLwsHistory('wow', 'public-address', '');
      const transaction = result.data?.transactions[0];
      assert.ok(transaction);
      assert.equal(Object.hasOwn(transaction, 'unlock_time'), false);
    }
  });

  test(`${style} history retains dialect precedence and optional-field absence`, async () => {
    const client = new ReplyClient(style, { data: {
      asset: 'xmr', scanned_height: 50, blockchain_height: 60,
      transactions: [{
        txid: 'preferred-public-txid', hash: 'fallback-public-txid',
        is_pending: false, mempool: true, height: 40,
        timestamp: '2026-10-17T00:00:00Z', total_received: '1',
        spent_outputs: [{ amount: '2', key_image: 'public-image', tx_pub_key: 'public-point', out_index: 3 }],
      }],
    }, status: 206 });
    const result = await createWalletLwsMethods(client).getLwsHistory('xmr', 'public-address', '');
    const transaction = result.data?.transactions[0];
    assert.ok(transaction);
    assert.equal(transaction.txid, 'preferred-public-txid');
    assert.equal(transaction.is_pending, false);
    assert.equal(transaction.spent_outputs[0]?.out_index, 3);
    assert.equal(Object.hasOwn(transaction, 'unlock_time'), false);
    assert.equal(Object.hasOwn(transaction, 'payment_id'), false);
    assert.equal(Object.hasOwn(transaction, 'subaddr_index'), false);
    assert.equal(result.data?.scanned_height, 50);
    assert.equal(result.data?.blockchain_height, 60);
    assert.equal(result.status, 206);
  });

  test(`${style} history preserves backend errors and missing-data responses`, async () => {
    for (const reply of [
      { error: 'LWS unavailable', status: 503, code: 'LWS_UNAVAILABLE' },
      { status: 204 },
    ]) {
      const result = await createWalletLwsMethods(new ReplyClient(style, reply))
        .getLwsHistory('xmr', 'public-address', '');
      assert.deepEqual(result, reply);
    }
  });

  test(`${style} unspent output retains untrusted transaction identity when supplied`, async () => {
    const txHash = randomUUID();
    const output = {
      amount: '42', public_key: 'public-output-point', tx_pub_key: 'public-transaction-point',
      index: 0, global_index: 123, height: 100, rct: '', spend_key_images: [],
      tx_hash: txHash,
    };
    const reply = { data: { outputs: [output], per_byte_fee: 1, fee_mask: 1 }, status: 200 };
    const client = new ReplyClient(style, reply);
    const result = await createWalletLwsMethods(client).getUnspentOuts('wow', 'public-address', '');
    const observedHash: string | undefined = result.data?.outputs[0]?.tx_hash;
    assert.equal(observedHash, txHash);
    assert.deepEqual(result, reply);
    assert.deepEqual(client.paths, [style === 'namespaced' ? '/wallet/lws/unspent_outs' : '/wallet/lws/unspent']);

    const { tx_hash: _omitted, ...legacyOutput } = output;
    const legacy = await createWalletLwsMethods(new ReplyClient(style, {
      data: { outputs: [legacyOutput], per_byte_fee: 1, fee_mask: 1 },
    })).getUnspentOuts('wow', 'public-address', '');
    assert.equal(Object.hasOwn(legacy.data!.outputs[0]!, 'tx_hash'), false);
  });
}
test('optional bounded WOW history preserves the exact tracked read and leaves legacy calls unchanged', async () => {
  const calls:Array<{path:string;options:any}>=[];
  const client={getWalletApiStyle:()=> 'namespaced',async request(path:string,options:any){calls.push({path,options});return {data:{asset:'wow',transactions:[]}};}};
  const methods=createWalletLwsMethods(client as unknown as ApiClient),signal=new AbortController().signal;
  const bounded={signal,timeoutMs:3000,maxResponseBytes:4096,assertCurrent(){},trackTerminal(_promise:Promise<void>){}};
  await methods.getLwsHistory('wow','public-address','public-view',bounded);
  assert.equal(calls[0]!.options.boundedRead,bounded);assert.equal(calls[0]!.options.redirect,'error');assert.equal(calls[0]!.options.cache,'no-store');
  await methods.getLwsHistory('wow','public-address','public-view');assert.equal(Object.hasOwn(calls[1]!.options,'boundedRead'),false);
});
