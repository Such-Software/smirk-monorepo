import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { TestContext } from 'node:test';

export async function isolatedBitcoinNode(t: TestContext, binary: string) {
  const loopbackFetch = globalThis.fetch;
  const dir = await mkdtemp(join(tmpdir(), 'smirk-eigen-btc-'));
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('No loopback port.');
  const port = address.port;
  await new Promise<void>((resolve) => listener.close(() => resolve()));
  // A fresh datadir, built-in regtest parameters and disabled P2P confine
  // this node to disposable blocks and outputs.
  const node = spawn(
    binary,
    [
      '-regtest',
      '-server',
      '-listen=0',
      '-connect=0',
      '-dnsseed=0',
      '-discover=0',
      '-txindex=1',
      '-fallbackfee=0.00002',
      '-rpcbind=127.0.0.1',
      '-rpcport=' + port,
      '-datadir=' + dir,
    ],
    { stdio: 'ignore' },
  );
  const exited = once(node, 'exit');
  t.after(async () => {
    if (node.exitCode === null && node.signalCode === null) node.kill('SIGTERM');
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  const rpc = async <T>(method: string, params: unknown[] = [], wallet = false): Promise<T> => {
    const auth = await readFile(join(dir, 'regtest', '.cookie'));
    const result = await loopbackFetch('http://127.0.0.1:' + port + (wallet ? '/wallet/fixture' : ''), {
      method: 'POST',
      headers: { Authorization: 'Basic ' + auth.toString('base64'), 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(15000),
    });
    const body = (await result.json()) as { result: T; error?: { code: number } };
    if (body.error) throw Error('Bitcoin Core refused ' + method + ' (' + body.error.code + ').');
    return body.result;
  };
  for (let i = 0; i < 150; i++) {
    if (node.exitCode !== null) throw Error('Private regtest node exited.');
    try {
      if ((await rpc<{ chain: string }>('getblockchaininfo')).chain === 'regtest') break;
    } catch {}
    await delay(100);
  }
  if ((await rpc<{ chain: string }>('getblockchaininfo')).chain !== 'regtest')
    throw Error('An isolated regtest node is required.');
  await rpc('createwallet', ['fixture']);
  const miner = await rpc<string>('getnewaddress', [], true);
  // Mature coinbase outputs in batches. Two local nodes mining 110 blocks
  // at once can exceed the per-request timeout on a busy disk. Never retry
  // a generation request whose outcome is unknown.
  for (let batch = 0; batch < 11; batch++) {
    const mined = await rpc<string[]>('generatetoaddress', [10, miner]);
    if (mined.length !== 10) throw Error('Incomplete regtest mining batch.');
  }
  if (await rpc<number>('getblockcount') !== 110) throw Error('Unexpected regtest starting height.');
  return { rpc, mine: () => rpc('generatetoaddress', [1, miner]) };
}
