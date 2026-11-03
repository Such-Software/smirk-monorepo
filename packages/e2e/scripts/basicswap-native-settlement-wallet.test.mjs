import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { admit, allowedRequest, admitExports, main, nativeSettlementPrivateBindings } from './basicswap-native-settlement-wallet.mjs';
import { nativeWalletBundle } from './basicswap-browser-builders.mjs';
const base=join(tmpdir(),'settlement-argument-guard');
const args = browser => ['--pkg',join(base,'closed-native-package'),'--wallet-pkg',join(base,'closed-wallet-package'),'--out',join(base,'new-proof-output'),'--browser',browser];
test('settlement bindings resolve their exact source while all other private imports stay closed', async () => {
 const root = join(base,'binding-owner');
 const options={bundle:true,write:false,format:'esm',platform:'browser',logLevel:'silent',plugins:[nativeSettlementPrivateBindings(root),{name:'inert-owner-source',setup(builder){
  builder.onLoad({filter:/protocol-(bridge-host\.ts|owner\.tsx)$/},args=>({contents:`export const binding=${JSON.stringify(args.path)};`,loader:'js'}));
 }}]};
 const bundle=await nativeWalletBundle(root,{...options,stdin:{contents:"export {binding as host} from '@smirk/internal/protocol-bridge-host'; export {binding as owner} from '@smirk/internal/protocol-owner';",loader:'js',resolveDir:root}});
 const result=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
 assert.equal(result.host,join(root,'packages/core/src/swaps/basicswap/protocol-bridge-host.ts'));
 assert.equal(result.owner,join(root,'packages/extension/src/popup/protocol-owner.tsx'));
 await assert.rejects(nativeWalletBundle(root,{...options,stdin:{contents:"import '@smirk/internal/unreviewed-fixture-module';",loader:'js',resolveDir:root}}));
});
test('runner requires one explicit supported browser and closed absolute arguments', () => {
  for (const browser of ['chromium','firefox']) assert.equal(admit(args(browser),{}).browser,browser);
  for (const input of [[],args('webkit'),[...args('chromium'),'--skip'],['--pkg','relative',...args('chromium').slice(2)],
    args('chromium').slice(0,6),['--pkg',base+'/../other',...args('chromium').slice(2)]]) assert.throws(()=>admit(input,{}));
  for (const field of ['PWDEBUG','DEBUG','NODE_OPTIONS','PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH','PLAYWRIGHT_FIREFOX_EXECUTABLE_PATH']) assert.throws(()=>admit(args('chromium'),{[field]:randomUUID()}));
});
test('loopback admission refuses external sources credentials aliases and unowned routes', () => {
  const origin='http://127.0.0.1:9100';
  assert.equal(allowedRequest(origin+'/api/v1/wallet/utxo/ltc_evidence',origin),true);
  for (const value of ['https://external.invalid/api/v1/capabilities',origin+'/?unexpected=1',origin+'/#fragment',origin+'/unowned','http://localhost:9100/']) assert.equal(allowedRequest(value,origin),false);
  const credentialed=new URL(origin);credentialed.username=randomUUID();credentialed.password=randomUUID();assert.equal(allowedRequest(credentialed.href,origin),false);
  assert.equal(allowedRequest('https://external.invalid/','https://external.invalid'),false);
});
test('fixture export admission requires actual funded and private fixture families and refuses key getters', () => {
  const required=['platformownedjournal_prepareFundedLeader','platformleadersettlement_open','platformleadersettlement_fixtureWowEvidence','platformleadersettlement_fixtureLtcEvidence','platformleadersettlement_previewExactFundingRetry','owned_leader_funded_peer_claim'];
  assert.doesNotThrow(()=>admitExports([...required,'memory']));
  for (const missing of required) assert.throws(()=>admitExports(required.filter(name=>name!==missing)));
  for (const unsafe of ['platformleadersettlement_raw_share','get_spend_key','recovery_pair']) assert.throws(()=>admitExports([...required,unsafe]));
});
test('existing output is refused before artifact reads or browser startup without overwriting', async () => {
  const out=await mkdtemp(join(tmpdir(),'settlement-output-guard-')),marker=join(out,'marker');
  try {await writeFile(marker,'owned guard marker',{flag:'wx'});const input=args('chromium');input[5]=out;
    await assert.rejects(main(input,{}));assert.equal(await readFile(marker,'utf8'),'owned guard marker');
  } finally {await rm(out,{recursive:true,force:true});}
});
