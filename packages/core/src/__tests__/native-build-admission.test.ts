import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ordinarySourceFixture} from './ordinary-source-fixture';
import {nativePairFromAssets} from '../swaps/basicswap/chain-pair';
import {extensionPageOk} from '../internal/extension-page';
import {extensionPageOkFor} from './extension-page-fixture';

const h=(c:string)=>c.repeat(64);
const source={nativeInputsDigest32:h('1'),productWasmDigest32:h('2'),productGlueDigest32:h('3'),walletWasmDigest32:h('4')};
const browser=JSON.stringify({surface:'browser',extensionId:'a'.repeat(32),reviewSha256:h('5'),source});
const pairs=[nativePairFromAssets('ltc','wow'),nativePairFromAssets('btc','xmr')];
const g=globalThis as {__TEST_NATIVE_BUILD_ADMISSION__?:unknown};

test('a build that carries its product tuple opens initial and historical rows for both pairs and every role',async()=>{
  g.__TEST_NATIVE_BUILD_ADMISSION__=browser;
  try{
    await ordinarySourceFixture('follower',{},owner=>{for(const pair of pairs){
      const initial=owner.currentOrdinaryFollowerAdmission('browser',pair),historical=owner.currentHistoricalFollowerSupport('browser',pair);
      assert.equal(initial.source.productWasmDigest32,h('2'));assert.equal(historical.source.walletWasmDigest32,h('4'));
      assert.match(initial.source.algorithmId,/follower-recovery/);
      assert.equal(owner.currentOrdinaryFollowerAdmission('desktop',pair),null);
    }});
    await ordinarySourceFixture('leader',{},owner=>{for(const pair of pairs){
      const initial=owner.currentOrdinaryLeaderAdmission('browser',pair),historical=owner.currentHistoricalLeaderSupport('browser',pair);
      assert.equal(initial.coinFrom,pair.utxoAsset.toUpperCase());assert.equal(initial.coinTo,pair.privacyAsset.toUpperCase());
      assert.equal(historical.purpose,'historical-native-ltc-leader');
      assert.equal(owner.currentOrdinaryLeaderAdmission('desktop',pair),null);
    }});
    await ordinarySourceFixture('reverse',{},owner=>{for(const pair of pairs){
      for(const name of ['currentOrdinaryReverseMakerAdmission','currentOrdinaryReverseRequesterAdmission']){
        const row=owner[name]('browser',pair);assert.equal(row.source.walletWasmDigest32,h('4'));assert.ok(BigInt(row.limits.ltcPrincipalAtoms)>0n);}
      for(const name of ['currentHistoricalReverseMakerSupport','currentHistoricalReverseRequesterSupport'])assert.ok(owner[name]('browser',pair));
    }});
  }finally{delete g.__TEST_NATIVE_BUILD_ADMISSION__;}
});

test('a build without a tuple stays closed and a malformed tuple refuses',async()=>{
  await ordinarySourceFixture('follower',{},owner=>{assert.equal(owner.currentOrdinaryFollowerAdmission('browser'),null);});
  g.__TEST_NATIVE_BUILD_ADMISSION__=JSON.stringify({surface:'browser',extensionId:'a'.repeat(32),reviewSha256:h('5'),source:{...source,walletWasmDigest32:'zz'}});
  try{await ordinarySourceFixture('follower',{},owner=>{assert.throws(()=>owner.currentOrdinaryFollowerAdmission('browser'));});}
  finally{delete g.__TEST_NATIVE_BUILD_ADMISSION__;}
});

test('extension page identity pins Chrome ids and accepts a Firefox moz-extension page',()=>{
  const id='a'.repeat(32),g2=globalThis as {location?:unknown};const prior=g2.location;
  try{
    g2.location={protocol:'chrome-extension:',hostname:id};
    assert.equal(extensionPageOk(id,{id}),true);assert.equal(extensionPageOk(id,{id:'b'.repeat(32)}),false);assert.equal(extensionPageOk(id,undefined),false);
    g2.location={protocol:'moz-extension:',hostname:'0f3c9a52-2a43-4c52-9d1c-3a1e1d4b5f60'};
    assert.equal(extensionPageOk(id,{id:'smirk@such.software'}),true);assert.equal(extensionPageOk(id,{}),false);
    g2.location={protocol:'https:',hostname:'example.com'};assert.equal(extensionPageOk(id,{id}),false);
  }finally{g2.location=prior;}
});

test('an unpacked build with a build-derived admission accepts its own non-store extension id, a hand-pinned row does not',()=>{
  const pinned='a'.repeat(32),other='b'.repeat(32),location={protocol:'chrome-extension:',hostname:other};
  assert.equal(extensionPageOkFor(location,null)(pinned,{id:other}),false);
  assert.equal(extensionPageOkFor(location,{surface:'browser'})(pinned,{id:other}),true);
  assert.equal(extensionPageOkFor(location,{surface:'browser'})(pinned,{id:pinned}),false);
});
