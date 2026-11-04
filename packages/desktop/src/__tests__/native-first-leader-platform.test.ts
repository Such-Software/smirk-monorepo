import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

let identity = 0;
async function harness() {
  const calls: { command: string; args?: Record<string, unknown> }[] = [];
  let check: (() => Promise<boolean>) | undefined;
  let close: (() => Promise<void>) | undefined;
  const key = `__nativeFirstLeaderTest${identity++}`;
  (globalThis as Record<string, unknown>)[key] = async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command.endsWith('begin_enrollment')) return { opaqueLease: 'a'.repeat(64) };
    if (command.endsWith('check_enrollment')) return check ? check() : true;
    if (command.endsWith('close_enrollment')) return close ? close() : undefined;
    throw new Error('unexpected command');
  };
  const output = await build({
    entryPoints: [fileURLToPath(new URL('../native-first-leader-platform.ts', import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
    plugins: [{ name: 'private-ipc-fixture', setup(plugin) {
      plugin.onResolve({ filter: /^@tauri-apps\/plugin-store$/ }, () => ({ path: 'store', namespace: 'fixture' }));
      plugin.onLoad({ filter: /^store$/, namespace: 'fixture' }, () => ({ contents: `export const load=()=>{throw new Error('Store access is not admitted in this fixture.');};` }));
      plugin.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'ipc', namespace: 'fixture' }));
      plugin.onLoad({ filter: /^ipc$/, namespace: 'fixture' }, () => ({ contents: `export const invoke=(...args)=>globalThis[${JSON.stringify(key)}](...args);` }));
    } }],
  });
  const api = await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0]!.contents).toString('base64') + '#' + identity) as typeof import('../native-first-leader-platform');
  return { api, calls, setCheck(value: () => Promise<boolean>) { check = value; }, setClose(value: () => Promise<void>) { close = value; } };
}

const binding = { walletFingerprint: 'b'.repeat(64), encryptedHeaderDigest: 'c'.repeat(64) };

test('private lease sends public binding and hides the native token', async () => {
  const { api, calls } = await harness();
  const reference = await api.beginNativeFirstLeaderEnrollment(binding, new AbortController().signal);
  assert.deepEqual(Object.keys(reference), []);
  assert.deepEqual(calls[0], { command: 'plugin:native-first-leader|begin_enrollment', args: { binding } });
  await api.checkNativeFirstLeaderEnrollment(reference);
  await api.closeNativeFirstLeaderEnrollment(reference);
  assert.equal(calls.at(-1)?.command, 'plugin:native-first-leader|close_enrollment');
  assert.equal(calls.at(-1)?.args?.opaqueLease, 'a'.repeat(64));
  await assert.rejects(api.checkNativeFirstLeaderEnrollment(reference));
});

test('abort retires native lease and waits for outstanding check', async () => {
  const { api, calls, setCheck, setClose } = await harness();
  const controller = new AbortController();
  const reference = await api.beginNativeFirstLeaderEnrollment(binding, controller.signal);
  let finishCheck!: (value: boolean) => void;
  setCheck(() => new Promise(resolve => { finishCheck = resolve; }));
  const check = api.checkNativeFirstLeaderEnrollment(reference);
  let finishClose!: () => void;
  setClose(() => new Promise(resolve => { finishClose = resolve; }));
  controller.abort();
  const close = api.closeNativeFirstLeaderEnrollment(reference);
  const next = api.beginNativeFirstLeaderEnrollment(binding, new AbortController().signal);
  await Promise.resolve();
  assert.equal(calls.at(-1)?.command, 'plugin:native-first-leader|close_enrollment');
  finishClose();
  let settled = false;
  void close.then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false);
  finishCheck(true);
  await assert.rejects(check);
  await close;
  assert.equal(settled, true);
  const nextReference = await next;
  assert.equal(calls.at(-1)?.command, 'plugin:native-first-leader|begin_enrollment');
  setClose(async () => {});
  await api.closeNativeFirstLeaderEnrollment(nextReference);
});

test('invalid binding refuses before IPC', async () => {
  const { api, calls } = await harness();
  await assert.rejects(api.beginNativeFirstLeaderEnrollment({ ...binding, walletFingerprint: 'invalid' }, new AbortController().signal));
  assert.deepEqual(calls, []);
});

test('every rejected check value retires the lease', async () => {
  for (const reason of [undefined, null, false, '']) {
    const { api, calls, setCheck } = await harness();
    const reference = await api.beginNativeFirstLeaderEnrollment(binding, new AbortController().signal);
    setCheck(() => Promise.reject(reason));
    await assert.rejects(api.checkNativeFirstLeaderEnrollment(reference));
    assert.equal(calls.at(-1)?.command, 'plugin:native-first-leader|close_enrollment');
    await assert.rejects(api.checkNativeFirstLeaderEnrollment(reference));
  }
});
