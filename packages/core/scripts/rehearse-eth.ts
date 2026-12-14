// Test peer for the backend's offline Anvil rehearsal. All communication is
// over private pipes. No configured API, browser session or persisted key.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { initializeWithArtifactDigest } from '@smirk/wasm';
import { ethereumAddress, ethTokens, type EthToken } from '../src/ethereum';
import { ethereumPayments, formatEth, parseEth } from '../src/ethereum-payment';
import { InMemoryStorage } from '../src/state/platform';

assert(!process.stdin.isTTY && !process.stdout.isTTY, 'Run from the backend rehearsal test.');
const lines = createInterface({input: process.stdin})[Symbol.asyncIterator]();
async function read() {
  const line = await lines.next();
  if (line.done) throw Error('Backend closed the rehearsal pipe.');
  return JSON.parse(line.value);
}

async function request(action: string, body: object) {
  process.stdout.write(JSON.stringify({action, body}) + '\n');
  return read();
}

async function run() {
  const {asset} = await read();
  const token: EthToken | undefined = asset === 'ETH' ? undefined : asset;
  assert(asset === 'ETH' || ethTokens.includes(asset));
  await initializeWithArtifactDigest(await readFile(new URL('../../../crates/smirk-wasm/pkg/smirk_wasm_bg.wasm', import.meta.url)));
  const seed = crypto.getRandomValues(new Uint8Array(64));
  const to = ethereumAddress(crypto.getRandomValues(new Uint8Array(64)));
  const storage = new InMemoryStorage();
  let broadcasts = 0;
  const open = () => ethereumPayments({
    seed, storage, current() {},
    async post(action, body) {
      const response = await request(action, body);
      if (action === 'broadcast') {
        broadcasts++;
        throw Error('Simulated lost response');
      }
      return response;
    },
  });
  try {
    await request('fund', {from: ethereumAddress(seed), to});
    const amount = formatEth(1n, token);
    const review = await open().review(to, amount, token);
    await assert.rejects(open().send(review), /Simulated lost response/);
    const saved = await open().resume();
    assert(saved && saved.amount === amount && saved.token === token && saved.to === to);
    const {hash} = saved;
    assert.equal((await open().retry(hash)).stage, 'pending');
    await request('include', {});
    const included = await open().status(hash);
    assert(included.stage === 'included' && included.fee);
    await assert.rejects(open().acknowledge(included), /Not finalized/);
    await request('finalize', {});
    const final = await open().retry(hash);
    assert(final.stage === 'finalized' && final.fee === included.fee);
    assert.equal(broadcasts, 1);
    await open().acknowledge(final);
    assert.equal(await open().resume(), null);
    await request('verify', {hash, fee: '0x' + parseEth(final.fee).toString(16)});
  } finally {
    seed.fill(0);
  }
}

run().then(() => process.exit(0), () => {
  console.error('Wallet rehearsal failed. Check the last backend step.');
  process.exit(1);
});
