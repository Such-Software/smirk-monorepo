/** Fundless qualification of the actual Vite-bundled product; missing inputs refuse. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { nativeSwapProductPlugin, readNativeProductAdmission } from '../native-swap-product-plugin';
import {FOLLOWER_PRODUCT_SELECTOR,FOLLOWER_RECOVERY_PRODUCT_SELECTOR,REVERSE_PRODUCT_SELECTOR} from '../src/popup/native-swap-product-policy';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const options = new Map<string, string>();
for (let at = 2; at < process.argv.length; at += 2) {
  const flag = process.argv[at]!, value = process.argv[at + 1];
  assert(['--admission', '--expect-admission', '--out', '--fixture'].includes(flag) && !options.has(flag) && value && !value.startsWith('--'), 'Closed product check arguments required');
  options.set(flag, value);
}
assert(options.has('--admission') && options.has('--expect-admission') && options.has('--out') && options.has('--fixture'), 'All product evidence arguments are required');
const directory = options.get('--out')!, path = options.get('--admission')!, expected = options.get('--expect-admission')!;
assert(isAbsolute(directory) && resolve(directory) === directory && isAbsolute(path), 'Absolute owned evidence paths required');
const admitted = readNativeProductAdmission(path, expected);
await mkdir(directory, { mode: 0o700 });
const hashBytes = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const originalAdmission = JSON.parse(await readFile(path, 'utf8'));
const fixture = options.get('--fixture')!; assert(isAbsolute(fixture), 'Actual fixture artifact path required');
const rejectedFixture = { ...originalAdmission, directory: fixture,
  moduleSha256: hashBytes(await readFile(join(fixture, 'swap_core.js'))), wasmSha256: hashBytes(await readFile(join(fixture, 'swap_core_bg.wasm'))) };
const fixtureManifest = join(directory, 'rejected-fixture.json');
await writeFile(fixtureManifest, JSON.stringify(rejectedFixture), { flag: 'wx', mode: 0o600 });
assert.throws(() => readNativeProductAdmission(fixtureManifest, hashBytes(Buffer.from(JSON.stringify(rejectedFixture)))), /unadmitted export/);
const omittedSource = JSON.parse(await readFile(originalAdmission.sourceManifest.path, 'utf8')).filter((entry: { path: string }) => entry.path !== 'Cargo.lock');
const omittedManifest = join(directory, 'incomplete-source.json'), omittedRaw = JSON.stringify(omittedSource);
await writeFile(omittedManifest, omittedRaw, { flag: 'wx', mode: 0o600 });
const incomplete = { ...originalAdmission, sourceManifest: { path: omittedManifest, sha256: hashBytes(Buffer.from(omittedRaw)) } };
const incompletePath = join(directory, 'rejected-source-admission.json'), incompleteRaw = JSON.stringify(incomplete);
await writeFile(incompletePath, incompleteRaw, { flag: 'wx', mode: 0o600 });
assert.throws(() => readNativeProductAdmission(incompletePath, hashBytes(Buffer.from(incompleteRaw))), /compiled source or lock differs/);
const fullSource = JSON.parse(await readFile(originalAdmission.sourceManifest.path, 'utf8'));
for (const name of ['crates/swap-core/verification/verify.c', 'crates/swap-core/verification/guards.patch',
  'crates/swap-core/verification/guards-manifest.json', 'crates/swap-core/vendor/basicswap-secp256k1/SOURCE_MANIFEST.json']) {
  const changedSource = fullSource.map((entry: { path: string; sha256: string }) => entry.path === name ? { ...entry, sha256: '0'.repeat(64) } : entry);
  const raw = JSON.stringify(changedSource), suffix = hashBytes(Buffer.from(name)).slice(0, 12);
  const sourcePath = join(directory, 'rejected-c-source-' + suffix + '.json'); await writeFile(sourcePath, raw, {flag:'wx',mode:0o600});
  const invalid = JSON.stringify({...originalAdmission,sourceManifest:{path:sourcePath,sha256:hashBytes(Buffer.from(raw))}});
  const manifestPath = join(directory, 'rejected-c-admission-' + suffix + '.json'); await writeFile(manifestPath, invalid, {flag:'wx',mode:0o600});
  assert.throws(() => readNativeProductAdmission(manifestPath,hashBytes(Buffer.from(invalid))),/verification source or guard digest differs/);
}


const input = join(directory, 'entry.ts'), output = join(directory, 'dist');
await writeFile(input, "export {default as initialize,PlatformOwnedJournal,PlatformHistoricalPrepared,PlatformLeaderSettlement,PlatformOwnedFollower,PlatformFollowerRecovery} from '@smirk/internal/protocol-owner-wasm';\n" + `export {createTradeOwnedJournal} from ${JSON.stringify(resolve(root, 'packages/extension/src/popup/protocol-owner.tsx'))};\n`, { flag: 'wx', mode: 0o600 });
process.env.SMIRK_NATIVE_SWAP_ADMISSION = path; process.env.SMIRK_NATIVE_SWAP_ADMISSION_SHA256 = expected;
const parsed = new Set<string>();
const result = await build({ configFile: false, root: directory, logLevel: 'silent', plugins: [nativeSwapProductPlugin(),{name:'native-product-input-proof',moduleParsed(info){parsed.add(info.id);}}],
  esbuild: { jsx: 'automatic', jsxImportSource: 'preact' }, define: { 'process.env.NODE_ENV': '"test"', 'import.meta.env': '{}' },
  build: { outDir: output, emptyOutDir: true, minify: false, modulePreload: false, target: 'es2022', rollupOptions: {
    input, preserveEntrySignatures: 'strict', output: { entryFileNames: 'entry.mjs', chunkFileNames: 'chunks/[name]-[hash].js' },
  } } });
assert(!Array.isArray(result) && 'output' in result);
const modules = [...parsed];
const critical = ['packages/core/dist/api/client.js', 'packages/core/dist/keystore.js', 'packages/core/dist/chain/registry.js',
  'packages/core/dist/swaps/basicswap/protocol-bridge-host.js', 'packages/core/dist/internal/wallet-authority.js',
  'packages/extension/src/popup/protocol-owner.tsx'];
await writeFile(join(directory, 'modules.json'), JSON.stringify(modules,null,2)+'\n', {flag:'wx',mode:0o600});
for (const name of critical) assert(modules.includes(resolve(root, name)), 'Actual current-worktree compiled authority is missing: '+name);
for (const name of modules.filter(name => /[/\\]packages[/\\](core|wasm)[/\\](src|dist)[/\\]/.test(name)))
  assert(name.startsWith(root + sep) && !/[/\\](core|wasm)[/\\]src[/\\]/.test(name), 'Source or foreign authority entered the product');
await writeFile(join(output, 'package.json'), '{"type":"module"}\n', { flag: 'wx', mode: 0o600 });
const probe = join(directory, 'probe.mjs');
await writeFile(probe, `
import assert from 'node:assert/strict';import{readFile}from'node:fs/promises';import{pathToFileURL,fileURLToPath}from'node:url';import{resolve,join}from'node:path';
const recovery=process.argv[4]==='recovery',follower=recovery||process.argv[4]==='follower';
const base=process.argv[2],tampered=process.argv[3]==='tampered',stalled=process.argv[3]==='stalled';let fetches=0;const values=new Map();
const area=()=>({async get(keys){const names=keys==null?[...values.keys()]:typeof keys==='string'?[keys]:keys;return Object.fromEntries(names.filter(k=>values.has(k)).map(k=>[k,values.get(k)]));},async set(items){for(const[k,v]of Object.entries(items))values.set(k,v);},async remove(keys){for(const k of typeof keys==='string'?[keys]:keys)values.delete(k);}});
globalThis.chrome={storage:{local:area(),session:area(),onChanged:{addListener(){},removeListener(){}}},runtime:{getURL(path){return pathToFileURL(join(base,path)).href;}}};
globalThis.location={href:pathToFileURL(join(base,'index.html')).href};
globalThis.fetch=async(input,options)=>{fetches++;const url=String(input);assert.equal(url,pathToFileURL(join(base,'native-swap/swap_core_bg.wasm')).href);if(stalled)return new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new Error('Fixture local read aborted')),{once:true}));const response=new Response(await readFile(fileURLToPath(url)));Object.defineProperty(response,'url',{value:url});return response;};
const loaded=await import(pathToFileURL(join(base,'entry.mjs')).href);assert.equal(fetches,0);assert.equal(loaded.PlatformOwnedJournal,undefined);assert.equal(loaded.PlatformOwnedFollower,undefined);assert.equal(loaded.PlatformFollowerRecoveryIssued,undefined);assert.equal(loaded.PlatformFollowerRecovery,undefined);
await assert.rejects(loaded.initialize('https://fixture.invalid/replacement'));assert.equal(fetches,0);
if(stalled){const start=performance.now();await assert.rejects(loaded.initialize());assert(performance.now()-start>=9000&&performance.now()-start<15000);assert.equal(loaded.PlatformOwnedJournal,undefined);assert.equal(values.size,0);}
else if(tampered){await assert.rejects(loaded.initialize(),/digest differs/);assert.equal(loaded.PlatformOwnedJournal,undefined);assert.equal(values.size,0);}
else{const first=loaded.initialize(),second=loaded.initialize();assert.equal(first,second);await first;
const product=await import(pathToFileURL(join(base,'native-swap/swap_core.js')).href);for(const name of ['PlatformOwnedJournal','PlatformHistoricalPrepared','PlatformLeaderSettlement'])assert.equal(loaded[name],product[name]);
if(follower){assert.equal(loaded.PlatformOwnedFollower,product.PlatformOwnedFollower);for(const name of ['observe','prepareConnectOnce','inspectAck','acceptAckOnce','materializeBid','inspectLeaderMessage','inspectAcceptCandidate','prepareRefundOnce','retainLockSpend','ltcLockEvidenceRequest','retainLtcLockEvidenceOnce','close'])assert.equal(typeof loaded.PlatformOwnedFollower.prototype[name],'function');assert.equal(typeof loaded.PlatformOwnedFollower.inspectOffer,'function');assert.equal(typeof loaded.PlatformOwnedFollower.createInitialActive,'function');}else assert.equal(loaded.PlatformOwnedFollower,undefined);
if(recovery){assert.equal(loaded.PlatformFollowerRecovery,product.PlatformFollowerRecovery);assert.equal(loaded.PlatformFollowerRecoveryIssued,undefined);
for(const name of ['metadata','archive','authenticateArchive','fundingLtcRequest','fundingCurrent','fundingMetadata','recheckFunding','reserveOnce','signedDepositOnce','ltcRequest','previewAction','observeDeposit','prepareClaim','prepareRefund','prepareSwipe','prepareSweep','signSweep','dispatchPreparedRecovery','close'])assert.equal(typeof loaded.PlatformFollowerRecovery.prototype[name],'function');
assert.equal(typeof loaded.PlatformFollowerRecovery.restore,'function');assert.equal(typeof product.PlatformFollowerRecoveryIssued.prototype.create,'function');}
else{assert.equal(loaded.PlatformFollowerRecoveryIssued,undefined);assert.equal(loaded.PlatformFollowerRecovery,undefined);}
assert.equal(typeof loaded.PlatformOwnedJournal.prototype.prepareFundedLeader,'function');assert.equal(typeof loaded.PlatformHistoricalPrepared.open,'function');assert.equal(typeof loaded.PlatformLeaderSettlement.prototype.previewExactFundingRetry,'function');
assert(!('BrowserOutbox'in loaded));assert(!('initSync'in loaded));assert.equal(values.size,0);await loaded.initialize();}
assert.equal(fetches,1);console.log(JSON.stringify({schema:1,status:'passed',mode:stalled?'bounded-local-read-refusal':tampered?'tamper-refusal':'actual-product-initialization',startupFetches:0,localArtifactReads:fetches,actorsCreated:0,walletsCreatedOrUnlocked:0,financialCalls:0}));
`, { flag: 'wx', mode: 0o600 });
function recoveryProbeMode(selector:string):'leader'|'follower'|'recovery' {
  if(selector===FOLLOWER_RECOVERY_PRODUCT_SELECTOR||selector===REVERSE_PRODUCT_SELECTOR)return 'recovery';
  if(selector===FOLLOWER_PRODUCT_SELECTOR)return 'follower';
  if(selector==='browser-funded-leader')return 'leader';
  throw new Error('Native product probe selector is not admitted.');
}
function execute(base: string, mode: 'normal'|'tampered'|'stalled' = 'normal'): unknown {
  const run = spawnSync(process.execPath, [probe, base, mode, recoveryProbeMode(admitted.metadata.selector)], { encoding: 'utf8', timeout: 20000, maxBuffer: 128 * 1024, env: {PATH:process.env.PATH, LANG:'C', LC_ALL:'C'} });
  if(run.status!==0){const codes=String(run.stderr).match(/\b(?:ReferenceError|TypeError|SyntaxError|ERR_[A-Z_]+)\b/g)??[];
    throw new Error('Bundled product execution refused: '+(run.error&&'code'in run.error&&typeof run.error.code==='string'?run.error.code:codes[0]??'unknown runtime refusal'));}

  const parsed = JSON.parse(run.stdout); assert.equal(parsed.status, 'passed'); return parsed;
}
const normal = execute(output);
const tamper = join(directory, 'tampered'); await cp(output, tamper, { recursive: true, errorOnExist: true, force: false });
const wasm = join(tamper, 'native-swap/swap_core_bg.wasm'), changed = await readFile(wasm); const last = changed.at(-1); assert(last !== undefined); changed[changed.length - 1] = last ^ 1; await writeFile(wasm, changed);
const refusal = execute(tamper, 'tampered'), stalled = execute(output, 'stalled'); admitted.check();
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const receipt = { schema: 1, status: 'passed', scope: 'actual Vite-bundled product initialization and immutable input checks, no actor or wallet',
  metadata: admitted.metadata, normal, refusal, stalled, actualFixtureRejected: true, incompleteSourceInventoryRejected: true, actualVerifierGuardManifestDigestRefusals: true,
  criticalInputs: await Promise.all(critical.map(async name => ({ path: name, sha256: hash(await readFile(resolve(root, name))) }))),
  output: await Promise.all(result.output.map(async value => ({ path: value.fileName, sha256: hash(await readFile(join(output, value.fileName))) }))),
  browserOrPackagedDesktopExecution: false, sourceAuthorityAliases: false, financialActivation: false };
await writeFile(join(directory, 'qualification.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log(JSON.stringify({ status: 'passed', report: join(directory, 'qualification.json') }));
