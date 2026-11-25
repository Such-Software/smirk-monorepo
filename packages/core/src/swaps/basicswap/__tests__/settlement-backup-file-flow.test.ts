/** Actual common lifecycle with an explicitly inert build-selected module, no file/wallet evidence. */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
let identity = 0;
const bytes = () => new Uint8Array([23, 41, 17, 5]);
const turn = () => new Promise<void>(yes => setImmediate(yes));
function deferred<T>() { let resolve!: (value: T) => void, reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function model(t: TestContext, platform: 'browser' | 'desktop' = 'desktop') {
  const key = '__inertFileFlow' + identity++, save = deferred<Uint8Array | undefined>(), reopen = deferred<Uint8Array>(), close = deferred<void>();
  close.resolve();
  const m = { platform, begin: [] as Uint8Array[], signal: undefined as AbortSignal | undefined, saveCalls: 0, reopenCalls: 0, closeCalls: 0,
    duringBegin: undefined as (() => void) | undefined, closeWork: () => close.promise,
    beginWork(input: Uint8Array, signal: AbortSignal) { this.begin.push(input.slice()); this.signal = signal; this.duringBegin?.(); return Object.freeze({}); },
    saveWork() { this.saveCalls++; return save.promise; }, reopenWork() { this.reopenCalls++; return reopen.promise; },
    closeHandle() { this.closeCalls++; return this.closeWork(); }, save, reopen, close };
  Object.defineProperty(globalThis, key, { configurable: true, value: m }); t.after(() => Reflect.deleteProperty(globalThis, key));
  const output = await build({ entryPoints: [fileURLToPath(new URL('../settlement-backup-file-flow.ts', import.meta.url))], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent',
    plugins: [{ name: 'inert-file-platform-only', setup(b) {
      b.onResolve({ filter: /^@smirk\/internal\/ready-backup-file-platform$/ }, () => ({ path: 'fixed', namespace: 'inert-file-platform' }));
      b.onLoad({ filter: /^fixed$/, namespace: 'inert-file-platform' }, () => ({ contents: `const m=globalThis[${JSON.stringify(key)}];export const READY_BACKUP_FILE_PLATFORM=m.platform;export const beginReadyBackupPlatformFile=(...a)=>m.beginWork(...a);export const saveReadyBackupPlatformFile=()=>m.saveWork();export const reopenReadyBackupPlatformFile=()=>m.reopenWork();export const closeReadyBackupPlatformFile=()=>m.closeHandle();` }));
    } }] });
  const api = await import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0]!.contents).toString('base64') + '#' + identity++) as typeof import('../settlement-backup-file-flow');
  return { m, api };
}
test('cold actual compiled Core leaf imports without resolving or initializing a platform', () => {
  const result = spawnSync(process.execPath, ['--experimental-specifier-resolution=node', '--import', 'tsx', '--input-type=module', '-e',
    `await import(${JSON.stringify(fileURLToPath(new URL('../../../../dist/swaps/basicswap/settlement-backup-file-flow.js', import.meta.url)))});`],
    { timeout: 15000, maxBuffer: 32768, env: { PATH: process.env.PATH } });
  assert.equal(result.status, 0, result.stderr.toString());
});
test('private original proof accepts exact direct readback once and never raw/copy/foreign refs', async t => {
  const { m, api } = await model(t), abort = new AbortController(), original = bytes();
  const a = await api.createReadyBackupFileFlow(original, abort.signal), b = await api.createReadyBackupFileFlow(original, abort.signal); original.fill(0);
  assert.deepEqual(m.begin[0], bytes()); assert.equal(api.readyBackupFilePlatform(a), 'desktop');
  assert.throws(() => api.saveReadyBackupFile({ ...a }));
  const saving = api.saveReadyBackupFile(a); assert.equal(m.saveCalls, 1);
  const raw = bytes(); m.save.resolve(raw); const proof = (await saving)!; assert(raw.every(v => v === 0));
  assert.throws(() => api.consumeReadyBackupFileReadback(a, { ...proof }));
  assert.throws(() => api.consumeReadyBackupFileReadback(b, proof));
  assert.throws(() => api.consumeReadyBackupFileReadback(a, bytes() as never));
  const readback = api.consumeReadyBackupFileReadback(a, proof); assert.deepEqual(readback, bytes()); readback.fill(0);
  assert.throws(() => api.consumeReadyBackupFileReadback(a, proof));
  await api.closeReadyBackupFileFlow(a); await api.closeReadyBackupFileFlow(b);
});
test('download and reopen dispatch synchronously and require the second browser action', async t => {
  const { m, api } = await model(t, 'browser'), flow = await api.createReadyBackupFileFlow(bytes(), new AbortController().signal);
  await assert.rejects(api.reopenReadyBackupFile(flow));
  const saving = api.saveReadyBackupFile(flow); assert.equal(m.saveCalls, 1); m.save.resolve(undefined); assert.equal(await saving, undefined);
  const reading = api.reopenReadyBackupFile(flow); assert.equal(m.reopenCalls, 1); const raw = bytes(); m.reopen.resolve(raw);
  const proof = await reading; assert.deepEqual(api.consumeReadyBackupFileReadback(flow, proof), bytes()); assert(raw.every(v => v === 0));
  await api.closeReadyBackupFileFlow(flow);
});
test('close joins actual pending adapter work, wipes late readback and refuses publication', async t => {
  const { m, api } = await model(t), abort = new AbortController(), flow = await api.createReadyBackupFileFlow(bytes(), abort.signal);
  const saving = api.saveReadyBackupFile(flow), refusal = assert.rejects(saving); abort.abort();
  const close = api.closeReadyBackupFileFlow(flow); assert.equal(api.closeReadyBackupFileFlow(flow), close);
  let done = false; void close.then(() => { done = true; }); await turn(); assert.equal(done, false); assert.equal(m.signal!.aborted, true);
  const raw = bytes(); m.save.resolve(raw); await refusal; await close; assert(raw.every(v => v === 0)); assert.equal(m.closeCalls, 1);
});
test('abort before lazy acquisition and reentrant abort during begin retire setup before returning', async t => {
  for (const atBegin of [false, true]) await t.test(String(atBegin), async t => {
    const { m, api } = await model(t), abort = new AbortController(); if (atBegin) m.duringBegin = () => abort.abort();
    const creating = api.createReadyBackupFileFlow(bytes(), abort.signal); if (!atBegin) abort.abort(); await assert.rejects(creating);
    assert.equal(m.closeCalls, atBegin ? 1 : 0);
  });
});
test('mismatched, truncated and invalid direct results cannot mint a proof', async t => {
  for (const raw of [new Uint8Array([1]), new Uint8Array(4), undefined, {}]) await t.test(String(raw), async t => {
    const { m, api } = await model(t), flow = await api.createReadyBackupFileFlow(bytes(), new AbortController().signal);
    const saving = api.saveReadyBackupFile(flow); m.save.resolve(raw as never); await assert.rejects(saving);
    if (raw instanceof Uint8Array) assert(raw.every(v => v === 0)); await api.closeReadyBackupFileFlow(flow);
  });
});
test('falsy operation and cleanup failures remain separate, all terminal work is joined', async t => {
  const { m, api } = await model(t), flow = await api.createReadyBackupFileFlow(bytes(), new AbortController().signal);
  m.closeWork = () => Promise.reject(false);
  const saving = api.saveReadyBackupFile(flow); m.save.reject(undefined); let caught = false;
  try { await saving; } catch (error) { caught = true; assert.equal(error, undefined); } assert(caught);
  await assert.rejects(api.closeReadyBackupFileFlow(flow), error => error instanceof AggregateError && error.errors[0] === false);
});
test('no empty, detached-style, shared or canceled input crosses the fixed import', async t => {
  const { m, api } = await model(t), abort = new AbortController(); abort.abort();
  for (const [archive, signal] of [[new Uint8Array(), new AbortController().signal], [bytes(), abort.signal],
    [new Uint8Array(new SharedArrayBuffer(4)), new AbortController().signal], [bytes(), {}]] as const)
    await assert.rejects(api.createReadyBackupFileFlow(archive, signal as AbortSignal));
  assert.equal(m.begin.length, 0);
});

test('close waits for actual adapter retirement and revokes an already-issued proof', async t => {
  const { m, api } = await model(t), flow = await api.createReadyBackupFileFlow(bytes(), new AbortController().signal), held = deferred<void>();
  m.closeWork = () => held.promise; const saving = api.saveReadyBackupFile(flow); m.save.resolve(bytes()); const proof = (await saving)!;
  const closing = api.closeReadyBackupFileFlow(flow); let done = false; void closing.then(() => {done = true;}); await turn(); assert.equal(done, false);
  assert.throws(() => api.consumeReadyBackupFileReadback(flow, proof)); held.resolve(); await closing; assert.equal(m.closeCalls, 1);
});

test('even a direct unexpected browser save result cannot substitute for owned reopen', async t => {
  const { m, api } = await model(t, 'browser'), flow = await api.createReadyBackupFileFlow(bytes(), new AbortController().signal);
  const saving = api.saveReadyBackupFile(flow), raw = bytes(); m.save.resolve(raw); await assert.rejects(saving);
  assert(raw.every(byte => byte === 0)); await api.closeReadyBackupFileFlow(flow);
});

test('preservation reads the saved file, rechecks the source and refuses replaced bytes',async t=>{
  const {mkdtemp,readFile,writeFile,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os'),{join}=await import('node:path');
  const directory=await mkdtemp(join(tmpdir(),'smirk-preservation-test-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const {createdColdTag,verifyCreatedColdTag}=await import('../settlement-created-continuity');
  const walletKey=crypto.getRandomValues(new Uint8Array(32));
  const key='__inertCreatedFile'+identity++,wallet={},bundle={fixture:'preserved'},codec={
    verifyCompletedCreatedRestart:(challenge:Parameters<typeof verifyCreatedColdTag>[1],tag:string)=>verifyCreatedColdTag(walletKey,challenge,tag),
    preserveCreatedArchive:async()=>bytes(),
    openPreservedCreatedFile:async(input:Uint8Array)=>{assert.deepEqual(input,bytes());return bundle;},
  };
  let file:string,opened=0;
  const bound={assert(owner:unknown,actual:unknown){assert.equal(owner,codec);assert.equal(actual,wallet);},
    async write(input:Uint8Array){await writeFile(file,input,{flag:'wx',mode:0o600});},
    async read(){return Uint8Array.from(await readFile(file));},
    source(actual:unknown){assert.deepEqual(actual,bundle);opened++;}};
  Object.defineProperty(globalThis,key,{value:bound,configurable:true});t.after(()=>{Reflect.deleteProperty(globalThis,key);});
  const sources:Record<string,string>={
    '../../keystore':'export const WalletKeystore={assertNativeSettlementBackupCodec:(...a)=>m.assert(...a)}',
    './settlement-backup':"export const backupFail=c=>{throw Error(c)}",
    './protocol-bridge-host':'export async function withNativeCreatedArchiveSource(w,s,signal,check,use){check();m.source(s);return use(s)}',
    '@smirk/internal/ready-backup-file-platform':"export const READY_BACKUP_FILE_PLATFORM='browser';export const beginReadyBackupPlatformFile=b=>({content:b.slice()});export const saveReadyBackupPlatformFile=h=>m.write(h.content);export const reopenReadyBackupPlatformFile=()=>m.read();export const closeReadyBackupPlatformFile=h=>h.content.fill(0)",
  };
  const output=await build({entryPoints:[fileURLToPath(new URL('../settlement-created-file.ts',import.meta.url))],bundle:true,write:false,format:'esm',platform:'node',
    plugins:[{name:'synthetic-created-wallet-and-platform',setup(b){
      b.onResolve({filter:/./},args=>Object.hasOwn(sources,args.path)?{path:args.path,namespace:'inert'}:undefined);
      b.onLoad({filter:/.*/,namespace:'inert'},args=>({contents:'const m=globalThis['+JSON.stringify(key)+'];'+sources[args.path]}));
    }}]});
  const {prepareCreatedArchiveFile}=await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0]!.contents).toString('base64'));
  for(const mode of ['original','wrong-answer','replaced','changed-source']){
    file=join(directory,mode+'.smkr');
    const owner=await prepareCreatedArchiveFile(wallet,codec,bundle,new AbortController().signal,()=>{});
    try{
      assert.throws(()=>owner.challenge());
      await owner.save();assert.equal(owner.view().phase,'needs-reopen');
      if(mode==='replaced'){await writeFile(file,new Uint8Array(bytes().length));await assert.rejects(owner.reopen());continue;}
      await owner.reopen();
      if(mode==='changed-source'){await assert.rejects(owner.verify(codec,{fixture:'changed'}));continue;}
      const receipt=await owner.verify(codec,bundle);
      assert.equal(receipt.financialAuthority,false);assert.equal(owner.view().phase,'preserved');
      const request=owner.challenge();
      const response=Buffer.from(createdColdTag(walletKey,request)).toString('hex');
      if(mode==='wrong-answer')assert.throws(()=>owner.claimColdReadback(codec,'00'.repeat(32)));
      else {const claimed=owner.claimColdReadback(codec,response);assert.equal(claimed.closed,false);}
      assert.throws(()=>owner.claimColdReadback(codec,response));assert.throws(()=>owner.challenge());
      await assert.rejects(owner.verify(codec,bundle));
    }finally{await owner.close();}
  }
  assert.equal(opened,2);
});
