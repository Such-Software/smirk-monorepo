/** Compiled packages must share one authority graph, independent of source-only test aliases. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
function compiledInputs(inputs: Record<string, unknown>, requireWasm = true) {
  const paths = Object.keys(inputs).map(path => resolve(root, path));
  for (const path of paths.filter(path => /[/\\]packages[/\\](core|wasm)[/\\](src|dist)[/\\]/.test(path)))
    assert.ok(path.startsWith(root + sep) && !/[/\\]packages[/\\](core|wasm)[/\\]src[/\\]/.test(path), 'Foreign or source package authority entered the compiled fixture');
  for (const name of ['core', 'wasm'])
    assert.ok(!paths.some(path => path.startsWith(resolve(root, `packages/${name}/src`) + '/')), 'Source authority entered the compiled fixture');
  const critical = ['packages/core/dist/api/client.js', 'packages/core/dist/keystore.js',
    'packages/core/dist/chain/registry.js', 'packages/core/dist/payments/slatepack-channel.js', ...(requireWasm ? ['packages/wasm/dist/index.js', 'packages/core/dist/state/session-state.js',
      'packages/core/dist/payments/grin-session-store.js', 'packages/core/dist/internal/wallet-authority.js'] : [])];
  for (const path of critical) assert.ok(paths.includes(resolve(root, path)), 'Compiled authority input is missing');
  return critical.map(path => { const absolute = resolve(root, path); return { path: absolute,
    sha256: createHash('sha256').update(readFileSync(absolute)).digest('hex') }; });
}

test('compiled core and WASM share actual popup authority while foreign copies and shapes refuse', async () => {
  await readFile(resolve(root, 'packages/core/dist/internal/wallet-authority.js'));
  await readFile(resolve(root, 'packages/wasm/dist/index.js'));
  const wasmPath = resolve(root, 'crates/smirk-wasm/pkg/smirk_wasm_bg.wasm');
  await readFile(wasmPath);
  const directory = await mkdtemp(join(tmpdir(), 'smirk-compiled-authority-'));
  try {
    // This Grin cohort never opens the optional swap product. Its fixed lazy import stays external.
    const foreign = await build({ absWorkingDir: root, stdin: { contents: "export { WalletKeystore, InMemoryStorage, SmirkApi, createChainProviders, BackendRelayChannel } from '@smirk/core'; export { createProtocolBridgeHost } from '@smirk/core/internal/wallet-authority';",
      resolveDir: root, loader: 'ts' }, bundle: true, write: false, format: 'esm', platform: 'node', metafile: true,
      alias:{'@smirk/internal/native-ordinary-leader-platform':resolve(root,'packages/extension/src/popup/native-ordinary-leader-platform.ts')},
      external: ['@smirk/internal/protocol-owner-wasm'] });
    const foreignInputs = compiledInputs(foreign.metafile!.inputs, false);
    assert.throws(() => compiledInputs({ ...foreign.metafile!.inputs,
      [resolve(root, 'packages/core/src/api/client.ts')]: {} }, false));
    assert.throws(() => compiledInputs({ ...foreign.metafile!.inputs,
      [resolve(root, '../foreign-copy/packages/core/dist/api/client.js')]: {} }, false));
    const foreignPath = join(directory, 'foreign-core.mjs');
    await writeFile(foreignPath, foreign.outputFiles[0]!.contents);
    const entry = `
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createFixtureWebLocks } from ${JSON.stringify(resolve(root, 'packages/extension/src/popup/__tests__/web-locks.ts'))};
let phase = 'package';
try {
 const area = () => { const values = new Map(); return {
  async get(keys) { if (keys == null) return Object.fromEntries(values); const names = typeof keys === 'string' ? [keys] : keys;
   return Object.fromEntries(names.filter(key => values.has(key)).map(key => [key, values.get(key)])); },
  async set(items) { for (const [key,value] of Object.entries(items)) values.set(key,value); },
  async remove(keys) { for (const key of typeof keys === 'string' ? [keys] : keys) values.delete(key); }
 }; };
 globalThis.chrome = { storage: { local: area(), session: area(), onChanged: { addListener() {}, removeListener() {} } },
  runtime: { getURL() { return 'https://public-fixture.invalid/wasm'; } } };
 const locks = createFixtureWebLocks();
 Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
 globalThis.fetch = async () => { throw new Error('Compiled authority fixture forbids network'); };
 const core = await import('@smirk/core');
 const authority = await import('@smirk/core/internal/wallet-authority');
 const wasm = await import('@smirk/wasm');
 const singletons = await import(${JSON.stringify(resolve(root, 'packages/extension/src/popup/singletons.ts'))});
 const signing = await import(${JSON.stringify(resolve(root, 'packages/extension/src/popup/session-signing.ts'))});
 const {GrinSessionController} = await import(${JSON.stringify(resolve(root, 'packages/extension/src/popup/grin-session-controller.ts'))});
 assert.ok(singletons.walletKeystore instanceof core.WalletKeystore);
 assert.ok(singletons.store instanceof core.SessionStateStore);
 assert.ok(core.api instanceof core.ApiClient);
 assert.ok(authority.smirkBackendBinding(core.chainProviders.grin())?.client === core.api);
 assert.ok(authority.grinProviderGeneration(core.chainProviders) !== undefined);
 phase = 'wasm'; await wasm.initialize(await readFile(process.argv[2]));
 assert.ok(wasm.test() === 'smirk-wasm ready');
 phase = 'wallet';
 const wallet = await singletons.walletKeystore.createWallet({ mnemonic: core.generateMnemonicPhrase(), password: randomBytes(32).toString('hex') });
 await signing.ensureSessionSecrets(wallet);
 assert.ok(signing.grinSlatepackAddress(signing.grinKeySource(wallet)).startsWith('grin1'));
 phase = 'controller';
 core.api.setBaseUrl('https://public-fixture.invalid'); core.api.setWalletApiStyle('flat');
 const controller = await GrinSessionController.open({ keystore: singletons.walletKeystore, wallet });
 try {
  controller.assertCurrent();
  phase = 'foreign';
  const other = await import(pathToFileURL(process.argv[3]).href);
  assert.equal(typeof authority.createProtocolFollowerSibling,'function');
  assert.equal('createProtocolFollowerSibling' in core,false);
  const foreignHost=other.createProtocolBridgeHost(new Uint8Array(32).fill(1),new Uint8Array(32).fill(2),1n,
    {signal:new AbortController().signal,validUntil:1000,now:()=>100,assertCurrent(){}});
  assert.throws(()=>authority.createProtocolFollowerSibling(foreignHost,new Uint8Array(32).fill(3),new Uint8Array(32).fill(4),900n));
  const foreignOwner = new other.WalletKeystore(new other.InMemoryStorage());
  await assert.rejects(GrinSessionController.open({ keystore: foreignOwner, wallet }), error => error.cause === 'wallet_identity');
  await assert.rejects(GrinSessionController.open({ keystore: {...singletons.walletKeystore}, wallet }), error => error.cause === 'wallet_identity');
  const foreignClient = new other.SmirkApi('https://public-fixture.invalid');
  await assert.rejects(GrinSessionController.open({ keystore: singletons.walletKeystore, wallet, client: foreignClient,
   registry: core.createChainProviders(foreignClient) }), error => error.cause === 'unsupported');
  const foreignProvider = other.createChainProviders(core.api).grin();
  assert.ok(authority.smirkBackendBinding(foreignProvider) === undefined);
  const registry = core.createChainProviders(core.api); registry.setGrin(foreignProvider);
  await assert.rejects(GrinSessionController.open({ keystore: singletons.walletKeystore, wallet, registry }), error => error.cause === 'unsupported');
  const shaped = core.createChainProviders(core.api); shaped.setGrin({...core.chainProviders.grin()});
  await assert.rejects(GrinSessionController.open({ keystore: singletons.walletKeystore, wallet, registry: shaped }), error => error.cause === 'unsupported');
  phase = 'channel';
  const identity = core.deriveNostrIdentity(core.requireNostrKeySource(wallet));
  const channels = core.buildSlatepackChannels({grin:core.api,userId:'public-fixture',identity});
  assert.ok(authority.slatepackChannelBinding(channels.backend)?.client === core.api);
  await controller.captureSendChannel({amount:1,recipientUserId:'public-fixture',channels});
  const foreignChannel = new other.BackendRelayChannel({grin:core.api,userId:'public-fixture'});
  assert.ok(authority.slatepackChannelBinding(foreignChannel) === undefined);
  await assert.rejects(controller.captureSendChannel({amount:1,recipientUserId:'public-fixture',channels:{...channels,backend:foreignChannel}}), error => error.cause === 'unsupported');
  controller.assertCurrent();
  await singletons.walletKeystore.lock();
  assert.throws(() => controller.assertCurrent());
 } finally { await controller.close(); await singletons.walletKeystore.lock(); }
 await locks.assertDrained();
 console.log(JSON.stringify({ok:true}));
} catch { console.log(JSON.stringify({ok:false,phase})); process.exitCode=1; }
`;
    const bundled = await build({ absWorkingDir: root, stdin: { contents: entry, resolveDir: root, loader: 'ts' }, bundle: true,
      write: false, format: 'esm', platform: 'node', jsx: 'automatic', jsxImportSource: 'preact', metafile: true,
      alias:{'@smirk/internal/native-ordinary-leader-platform':resolve(root,'packages/extension/src/popup/native-ordinary-leader-platform.ts')},
      external: ['@smirk/internal/protocol-owner-wasm'] });
    const mainInputs = compiledInputs(bundled.metafile!.inputs);
    const path = join(directory, 'compiled-authority.mjs');
    await writeFile(path, bundled.outputFiles[0]!.contents);
    const result = spawnSync(process.execPath, [path, wasmPath, foreignPath], { encoding: 'utf8', timeout: 30_000, maxBuffer: 65_536 });
    let status: { ok?: boolean; phase?: string } = {};
    try { status = JSON.parse(result.stdout.trim()); } catch { /* Only fixed fixture metadata is reported. */ }
    assert.ok(result.status === 0 && status.ok, `Compiled authority fixture refused at ${status.phase ?? 'startup'}`);
    for (const row of [...mainInputs, ...foreignInputs])
      assert.ok(createHash('sha256').update(await readFile(row.path)).digest('hex') === row.sha256, 'Compiled authority changed during runtime');
    if (process.env.GRIN_CEREMONY_EVIDENCE_DIR) {
      await mkdir(process.env.GRIN_CEREMONY_EVIDENCE_DIR, { recursive: true });
      await writeFile(resolve(process.env.GRIN_CEREMONY_EVIDENCE_DIR, 'node-compiled-authority.json'), JSON.stringify({
        compiledPackages: true, aliases: false, currentWorktree: root, inputs: mainInputs, foreignInputs,
        bundleSha256: createHash('sha256').update(bundled.outputFiles[0]!.contents).digest('hex'),
        wasmSha256: createHash('sha256').update(await readFile(wasmPath)).digest('hex'), runtimeAccepted: true,
      }, null, 2));
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

/** Structural retirement scheduling only, not a native actor or custody grant. */
test('actual private owner retirement joins every drain and one free before settling, including failures',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'smirk-owner-retirement-'));
  const source=resolve(root,'packages/extension/src/popup/protocol-owner.tsx');
  const before=await readFile(source);
  try{
    const entry=`
import assert from 'node:assert/strict';
const area=()=>({async get(){return{};},async set(){},async remove(){}});
globalThis.chrome={storage:{local:area(),session:area(),onChanged:{addListener(){},removeListener(){}}}};
globalThis.fetch=async()=>{throw new Error('Retirement fixture forbids network');};
const {fixtureManage,ProtocolOwnerRefusal}=await import(${JSON.stringify(source)});
for(const mode of ['success','dispose','native-sync','native','drain-sync','drain','catalog','free']){
  let releaseNative,releaseDrain,releaseCatalog,captureCatalog;
  const nativeGate=new Promise(resolve=>{releaseNative=resolve;});
  const drainGate=new Promise(resolve=>{releaseDrain=resolve;});
  const catalogGate=new Promise(resolve=>{releaseCatalog=resolve;});
  const catalogCapture=new Promise(resolve=>{captureCatalog=resolve;});
  const events=[];let frees=0,settled=false,reentered,life;
  const controller=new AbortController();
  const session={controller,catalogCapture,dispose(){events.push('dispose');controller.abort();reentered=life.close();if(mode==='dispose')throw new Error('controlled disposal');},
    drain(){events.push('drain');if(mode==='drain-sync')throw new Error('controlled drain');return drainGate.then(()=>{events.push('drain-terminal');if(mode==='drain')throw new Error('controlled drain');});},
    settlementStore:{close(){events.push('store');return Promise.resolve();}}};
  const actor={close(){events.push('native');if(mode==='native-sync')throw new Error('controlled native');return nativeGate.then(()=>{events.push('native-terminal');if(mode==='native')throw new Error('controlled native');});},
    free(){frees++;events.push('free');if(mode==='free')throw new Error('controlled free');}};
  life=fixtureManage(actor,session);const pending=life.close();
  assert.equal(pending,life.close());assert.equal(pending,reentered);pending.then(()=>{settled=true;},()=>{settled=true;});
  assert.equal(frees,0);assert(events.includes('native')&&events.includes('drain')&&events.includes('store'));
  releaseNative();await Promise.resolve();assert.equal(settled,false);assert.equal(frees,0);
  releaseDrain();await Promise.resolve();assert.equal(settled,false);assert.equal(frees,0);
  captureCatalog({close(){events.push('catalog');return catalogGate.then(()=>{events.push('catalog-terminal');if(mode==='catalog')throw new Error('controlled catalog');});}});
  await Promise.resolve();assert.equal(settled,false);assert.equal(frees,0);releaseCatalog();
  if(mode==='success')await pending;else await assert.rejects(pending,error=>error instanceof ProtocolOwnerRefusal&&error.cause==='retirement');
  assert.equal(frees,1);assert.equal(events.at(-1),'free');assert(events.includes('catalog-terminal'));
  await life.close().catch(()=>{});assert.equal(frees,1);
}
console.log(JSON.stringify({ok:true,scope:'controlled actual private cleanup function, no native actor or wallet'}));
`;
    const bundle=await build({absWorkingDir:root,stdin:{contents:entry,resolveDir:root,loader:'ts'},bundle:true,write:false,
      format:'esm',platform:'node',jsx:'automatic',jsxImportSource:'preact',metafile:true,
      alias:{'@smirk/internal/native-ordinary-leader-platform':resolve(root,'packages/extension/src/popup/native-ordinary-leader-platform.ts')},
      external:['@smirk/internal/protocol-owner-wasm','@smirk/internal/native-swap-product-config'],plugins:[{name:'test-private-retirement-access',setup(builder){
        builder.onLoad({filter:/[/\\]protocol-owner\.tsx$/},async args=>{
          assert.equal(args.path,source);
          // Test compilation alone exposes the actual helper; the shipped source has no such export.
          return{contents:(await readFile(args.path,'utf8'))+'\nexport {manage as fixtureManage};\n',loader:'tsx',resolveDir:dirname(args.path)};
        });
      }}]});
    const inputs=Object.keys(bundle.metafile!.inputs).map(path=>resolve(root,path));
    assert(inputs.includes(source),'Actual private controller helper was not bundled');
    for(const path of inputs.filter(path=>/[/\\]packages[/\\](core|wasm)[/\\](src|dist)[/\\]/.test(path)))
      assert(path.startsWith(root+sep)&&!/[/\\](core|wasm)[/\\]src[/\\]/.test(path),'Foreign/source authority entered the cleanup fixture');
    const path=join(directory,'retirement.mjs');await writeFile(path,bundle.outputFiles[0]!.contents);
    const result=spawnSync(process.execPath,['--import','tsx','--import',resolve(root,'packages/extension/src/popup/__tests__/browser-platform-loader.mjs'),path],{cwd:root,encoding:'utf8',timeout:15000,maxBuffer:65536});
    assert.equal(result.status,0,'Controlled actual retirement function refused');
    assert.equal(JSON.parse(result.stdout).ok,true);
    assert.deepEqual(await readFile(source),before,'Test-only access changed product source');
  }finally{await rm(directory,{recursive:true,force:true});}
});
