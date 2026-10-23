import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, truncate, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { admit, allowedRequest, artifacts, stockPacket } from './basicswap-protocol-owner.mjs';
import { bounded, withProfile } from './basicswap-protocol-storage.mjs';

const canary = 'PRIVATE_CANARY';
const safe = error => { assert.ok(error instanceof Error); assert.ok(!error.message.includes(canary)); return true; };
async function directory(work) {
  const path = await mkdtemp(join(tmpdir(), 'smirk-owner-runner-'));
  try { await work(path); } finally { await rm(path, { recursive: true, force: true }); }
}

test('runner admits both engines only with two explicit artifact paths and no overrides', () => {
  assert.deepEqual(admit(['--pkg', '/public/fixture','--wallet-pkg','/public/wallet'], {}), { pkg: '/public/fixture', walletPkg:'/public/wallet', browsers: ['chromium', 'firefox'] });
  for (const args of [[], ['--pkg', 'relative'], ['--headed', canary], ['--pkg', '/public/fixture', '--browsers', 'chromium']]) {
    assert.throws(() => admit(args, {}), safe);
  }
  for (const key of ['PWDEBUG', 'DEBUG', 'NODE_OPTIONS', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH', 'PLAYWRIGHT_FIREFOX_EXECUTABLE_PATH']) {
    assert.throws(() => admit(['--pkg', '/public/fixture','--wallet-pkg','/public/wallet'], { [key]: canary }), safe);
  }
});

test('fixture permits only exact loopback module and WASM routes', () => {
  const origin = 'http://127.0.0.1:12345';
  for (const path of ['/', '/fixture.js', '/swap_core_bg.wasm', '/smirk_wasm_bg.wasm']) assert.equal(allowedRequest(origin + path, origin), true);
  for (const url of [origin + '/other', origin + '/fixture.js?x=1', origin + '/#x',
    'http://example.invalid/fixture.js', 'http://user:secret@127.0.0.1:12345/', 'file:///private/file']) {
    assert.equal(allowedRequest(url, origin), false);
  }
});

test('artifact admission refuses missing, linked, oversized and invalid bytes before browser startup', async () => {
  await directory(async path => {
    await assert.rejects(artifacts(path,path), /unavailable/);
    await writeFile(join(path, 'real.js'), 'export default 1;');
    await symlink('real.js', join(path, 'swap_core.js'));
    await assert.rejects(artifacts(path,path), /unavailable/);
    await rm(join(path, 'swap_core.js')); await writeFile(join(path, 'swap_core.js'), 'x');
    await truncate(join(path, 'swap_core.js'), 4 * 1024 * 1024 + 1);
    await assert.rejects(artifacts(path,path), error => {
      safe(error);
      assert.ok(error.message.includes(String(4 * 1024 * 1024 + 1)));
      assert.ok(error.message.includes(String(4 * 1024 * 1024)));
      return true;
    });
    await truncate(join(path, 'swap_core.js'), 0);
    await assert.rejects(artifacts(path,path), /empty/);
    await writeFile(join(path, 'swap_core.js'), 'export default 1;');
    await writeFile(join(path, 'smirk_wasm.js'), 'export default 1;');
    await writeFile(join(path, 'smirk_wasm_bg.wasm'), new Uint8Array([0,97,115,109,1,0,0,0]));
    await writeFile(join(path, 'swap_core_bg.wasm'), 'not wasm');
    await assert.rejects(artifacts(path,path), /WASM artifact is invalid/);
    await writeFile(join(path, 'swap_core_bg.wasm'), new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    await assert.rejects(artifacts(path,path), /fixture exports are absent/);
  });
});

test('actual runner CLI refuses unknown arguments without echo or browser launch', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./basicswap-protocol-owner.mjs', import.meta.url)), '--unknown', canary],
    { encoding: 'utf8', timeout: 5000, env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  assert.equal(result.status, 1); assert.equal(result.stdout, '');
  assert.match(result.stderr, /requires absolute --pkg and --wallet-pkg paths/); assert.ok(!result.stderr.includes(canary));
});

test('the reused profile cleanup deadline refuses an actually unresolved close', async () => {
  let closed = false;
  await assert.rejects(withProfile({ async launchPersistentContext() {
    return { setDefaultTimeout() {}, close() { closed = true; return new Promise(() => {}); } };
  } }, async () => true, 20), /cleanup unknown: deadline exceeded/);
  assert.equal(closed, true);
  await assert.rejects(bounded(new Promise(() => {}), 'owned runner deadline', 10), /deadline exceeded/);
});


test('messaging runner requires explicit pinned-oracle artifact inputs and preserves old admission',()=>{
 const args=['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--owned-messaging','--python','/public/python','--reference','/public/reference','--native-test-binary','/public/deps/swap_core-fixture'];
 const admitted=admit(args,{});assert.equal(admitted.messaging,true);assert.equal(admitted.nativeBinary,'/public/deps/swap_core-fixture');
 for(const bad of [args.slice(0,5),[...args.slice(0,10),'relative'],[...args,'--override']])assert.throws(()=>admit(bad,{}),safe);
 assert.equal('messaging' in admit(args.slice(0,4),{}),false);
});

test('oracle startup reports the actual OS cause without interpreter or artifact paths', async () => {
  await directory(async path => {
    const nativeBinary = join(path, 'swap_core-fixture');
    await writeFile(nativeBinary, 'inert fixture');
    await assert.rejects(stockPacket({ python: join(path, canary), reference: path, nativeBinary }), error => {
      safe(error);
      assert.match(error.message, /ENOENT/);
      assert.ok(!error.message.includes(path));
      return true;
    });
  });
});

test('leader runner requires its explicit fixture mode and preserves prior admissions', async () => {
  const {activateLedgerFixture,admitOwnerExports}=await import('./basicswap-protocol-owner.mjs');
  const args=['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--leader-preparation'];
  assert.equal(admit(args,{}).leaderPreparation,true);
  for(const bad of [[...args,'--owned-messaging'],[...args,'--override'],[...args.slice(0,4),'--leader']])assert.throws(()=>admit(bad,{}),safe);
  const source='export const LTC_SPEND_LEDGER_INSTALLATION_ENABLED = false;\nconst untouched = false;';
  const result=activateLedgerFixture(source,'fixture.ts');
  assert.equal(result.source,'export const LTC_SPEND_LEDGER_INSTALLATION_ENABLED = true;\nconst untouched = false;');
  assert.notEqual(result.provenance.originalSourceSha256,result.provenance.activatedSourceSha256);
  for(const invalid of [source.replace('= false;','= true;'),source+'\n'+source,source.replace('LTC_SPEND_LEDGER_INSTALLATION_ENABLED','other')])assert.throws(()=>activateLedgerFixture(invalid,'fixture.ts'),safe);
  const messaging=new Set(['owned_messaging_discovery','owned_messaging_peer_request','owned_messaging_peer_ack','owned_messaging_fixed_digest']);
  assert.doesNotThrow(()=>admitOwnerExports(messaging,{messaging:true}));
  assert.throws(()=>admitOwnerExports(messaging,{leaderPreparation:true}),safe);
  const leader=new Set([...messaging,'owned_leader_peer_bid']);
  assert.doesNotThrow(()=>admitOwnerExports(leader,{leaderPreparation:true}));
  for(const options of [{},{messaging:true}])assert.throws(()=>admitOwnerExports(leader,options),safe);
});

test('trade lifetime runner requires its closed explicit mode and preserves old leader admission',()=>{
 const options=admit(['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--trade-lifetime'],{});
 assert.ok(options.tradeLifetime&&options.leaderPreparation);
 assert.ok(!admit(['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--leader-preparation'],{}).tradeLifetime);
 assert.throws(()=>admit(['--pkg','/public/fixture','--wallet-pkg','/public/wallet','--trade-lifetime','--fund'],{}));
});
