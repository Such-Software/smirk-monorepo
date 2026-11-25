import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { transform } from 'esbuild';
import { assertPrivateBobBtcBuild, bindPrivateBobPopup, privateBobBtcMode, privateBobBtcPlugin } from './native-p8-bob-btc-private-plugin';
import { bobBtcReadonlySelected } from './native-p8-bob-btc-readonly';

test('private Bob compilation refuses public and watch lanes, and real selection is closed', () => {
  assert.doesNotThrow(() => assertPrivateBobBtcBuild('build', privateBobBtcMode, {}));
  for (const env of [{ SMIRK_PUBLIC_RELEASE: '1' }, { SMIRK_PRIVATE_CHROME_CANDIDATE: '' }, { SMIRK_PRIVATE_DESKTOP_CANDIDATE: 'set' }])
    assert.throws(() => assertPrivateBobBtcBuild('build', privateBobBtcMode, env));
  assert.throws(() => assertPrivateBobBtcBuild('serve', privateBobBtcMode, {}));
  assert.throws(() => assertPrivateBobBtcBuild('build', 'production', {}));
  assert.equal(bobBtcReadonlySelected(), false);
});

test('private popup transform replaces the whole ordinary entry and refuses source drift', async () => {
  const origin = readFileSync(new URL('../../extension/src/popup/index.tsx', import.meta.url), 'utf8');
  const source = bindPrivateBobPopup(origin, './private-frame');
  await assert.doesNotReject(transform(source, { loader: 'tsx', jsx: 'automatic', jsxImportSource: 'preact' }));
  assert.throws(() => bindPrivateBobPopup(origin + '\n', './private-frame'));
  const imports = [...source.matchAll(/import (.+) from (.+);/g)];
  assert.equal(imports.length, 1);
  assert.ok(imports[0]![0].includes('mountPrivateBobBtcRead'));
  assert.ok(source.endsWith('mountPrivateBobBtcRead();\n'));
  assert.ok(!source.includes('AppShell') && !source.includes('bootstrap') && !source.includes('startSession'));
});

test('coordinator Core modules resolve to the exact compiled instance owned by the popup', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'smirk-bob-private-core-')));
  try {
    const plugin = privateBobBtcPlugin(root);
    const core = join(root, 'packages/core/dist/index.js');
    mkdirSync(dirname(core), { recursive: true });
    writeFileSync(core, '');
    const importer = join(root, 'packages/e2e/scripts/native-p8-bob-btc-readonly.ts');
    const resolveId = plugin.resolveId as (this: unknown, id: string, source: string) => Promise<unknown>;
    const pluginContext = { async resolve(id: string, source: string) {
      assert.equal(id, '@smirk/core');
      assert.equal(source, join(root, 'packages/extension/src/popup/index.tsx'));
      return { id: core };
    } };
    for (const [input, module] of [['api', 'api/index.js'], ['keystore', 'keystore.js'],
      ['payments/utxo-spend-ledger', 'payments/utxo-spend-ledger.js'], ['nostr/identity', 'nostr/identity.js'],
      ['nostr/session-roots', 'nostr/session-roots.js']] as const) {
      assert.equal(await resolveId.call(pluginContext, '../../core/src/' + input, importer), join(dirname(core), module));
    }
    assert.equal(await resolveId.call(pluginContext, '../../core/src/keystore', join(root, 'other.ts')), null);
    await assert.rejects(resolveId.call(pluginContext, '../../core/src/unreviewed', importer));
    await assert.rejects(resolveId.call({ resolve: async () => null }, '../../core/src/keystore', importer));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('private cold popup checks the packet before unlock and exposes an aggregate only after observed relock', async () => {
  const filename = new URL('./native-p8-bob-btc-private-frame.ts', import.meta.url);
  const compiled = (await transform(readFileSync(filename,'utf8'), {loader:'ts',format:'cjs',target:'es2022'})).code;
  for (const scenario of ['ok','invalid-packet','login-failed','failed-lock-readback',
    'lost-scope','already-locked','replaced-owner','partial-after-install']) {
    const events: string[] = [];
    const wallet = {fingerprint:'fixture',addresses:{btc:'synthetic'}};
    let unlocked = false, didUnlock = false, packetValidations = 0;
    let output: {tag:unknown; props:Record<string,any>; children:any[]} | undefined;
    const doc = Object.assign(new EventTarget(),{ getElementById:()=>({}), visibilityState:'visible', hasFocus:():boolean=>true });
    const api = { getAccessToken:()=>null, getBaseUrl:()=> 'https://api.smirk.cash/api/v1', getWalletApiStyle:()=> 'namespaced' };
    class Store { subscribe() { return () => {}; } }
    class Owner {
      async getState() {
        events.push('state');
        if (didUnlock && !unlocked && scenario === 'failed-lock-readback') throw new Error('fixture');
        return {kind:unlocked?'unlocked':'locked',keystore:{fingerprint:'fixture'}};
      }
      captureNativeUnlockAdmission() { events.push('capture'); return {}; }
      async unlockForNative() {
        events.push('unlock'); didUnlock = unlocked = true;
        if (scenario === 'lost-scope') doc.hasFocus = () => false;
        if (scenario === 'partial-after-install') throw new Error('fixture');
        return wallet;
      }
      getUnlocked() {
        if (!unlocked) throw new Error('fixture');
        return scenario === 'replaced-owner' ? {...wallet} : wallet;
      }
      assertUnlockedWallet(actual:unknown) { assert.ok(unlocked); assert.equal(actual,wallet); }
      async lock() { events.push('lock'); unlocked = false; }
    }
    const libs:Record<string,unknown> = {
      'preact':{ h:(tag:unknown,props:unknown,...children:unknown[])=>({tag,props,children}),
        render:(view:typeof output)=>{ output = view; } },
      '@smirk/ui':{LockScreen:'lockscreen'},
      '@smirk/core':{api, ChromeLocalStorage:Store, readBackendConfig:async()=>null, initSmirkApi:()=>{}},
      '@noble/hashes/sha256':{sha256:()=>new Uint8Array(32)},
      '@noble/hashes/utils':{bytesToHex:()=> '0'.repeat(64)},
      './native-p8-bob-btc-readonly':{
        PrivateBobKeystore:Owner, bobBtcRetainedPacketMaxBytes:128, privateBobLockedFingerprint:()=> 'fixture',
        verifyPrivateBobPacket:()=>{events.push('packet');packetValidations++;if(scenario==='invalid-packet')throw new Error('fixture');},
        assessAdmittedBobBtcPrimary:async () => {events.push('read');assert.ok(unlocked);assert.equal(packetValidations,2);
          if(scenario==='already-locked') { unlocked=false; throw new Error('fixture'); }
          if(scenario==='login-failed')throw new Error('fixture'); return {financialAuthority:false};},
      },
    };
    const exports = {exports:{} as {mountPrivateBobBtcRead?:()=>void}};
    new Function('module','require','document','window',compiled)(exports, (key:string)=>{
      assert.ok(Object.hasOwn(libs,key));return libs[key];
    }, doc,new EventTarget());
    exports.exports.mountPrivateBobBtcRead!();
    await new Promise<void>(resolve=>setImmediate(resolve));
    const section=output!;
    const picker=section.children[0].children[1];
    const unlock=section.children[1].props.onUnlock;
    const input={files:[new Blob(['synthetic'])],value:'',disabled:false,dataset:{} as Record<string,string>};
    picker.props.onChange({currentTarget:input});
    await new Promise<void>(resolve=>setImmediate(resolve));
    if(scenario==='invalid-packet'){assert.ok(!events.includes('unlock'));assert.ok(!input.dataset.verified);continue;}
    assert.equal(input.dataset.verified,'true');
    await unlock('synthetic-fixture');
    assert.equal(events.includes('read'),!['lost-scope','partial-after-install'].includes(scenario));
    const unknownOwner = ['partial-after-install','replaced-owner'].includes(scenario);
    assert.equal(events.includes('lock'),!unknownOwner && scenario !== 'already-locked');
    assert.equal(unlocked, unknownOwner);
    assert.equal(output?.props?.['data-testid']==='private-bob-btc-relocked',
      !unknownOwner && scenario !== 'failed-lock-readback');
    assert.equal(output?.children[0]?.props?.['data-testid']==='private-bob-btc-read-result',scenario==='ok');
  }
});
