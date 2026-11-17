import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registry } from '@smirk/assets';
import { nativeChainPair, nativePairFromAssets, nativePairAlgorithm, nativePairFromAlgorithm, nativePairFromDirection, nativePairFromDescriptor } from '../chain-pair';
import { currentOrdinaryLeaderAdmission, currentHistoricalLeaderSupport, assertOrdinaryLeaderTerms, parseOrdinaryLeaderSupport } from '../../../internal/native-ordinary-leader-admission';
import { currentOrdinaryFollowerAdmission, currentHistoricalFollowerSupport } from '../../../internal/native-ordinary-follower-admission';
import { currentOrdinaryReverseMakerAdmission, currentOrdinaryReverseRequesterAdmission, currentHistoricalReverseMakerSupport, currentHistoricalReverseRequesterSupport } from '../../../internal/native-ordinary-reverse-admission';

test('recognized pairs preserve asset units and both native offer directions', () => {
  for (const u of ['btc', 'ltc'] as const) for (const p of ['xmr', 'wow'] as const) {
    const pair = nativePairFromAssets(u, p);
    assert.equal(pair.utxoDecimals, registry.mustGet(u).decimals);
    assert.equal(pair.privacyDecimals, registry.mustGet(p).decimals);
    assert.deepEqual(nativeChainPair(pair.utxoCoinId, pair.privacyCoinId), {pair, utxoFirst: true});
    assert.deepEqual(nativeChainPair(pair.privacyCoinId, pair.utxoCoinId), {pair, utxoFirst: false});
    assert.deepEqual(nativePairFromDirection(`${u}-for-${p}`), {pair, utxoFirst: true});
    for (const role of ['leader-settlement','follower-recovery','reverse-settlement'] as const)
      assert.equal(nativePairFromAlgorithm(nativePairAlgorithm(pair, role), role), pair);
  }
  for (const ids of [[2,3],[6,9],[2,2],[0,9],['02','6'],['2','6.0']]) assert.throws(() => nativeChainPair(...ids as [unknown,unknown]));
  assert.throws(() => nativePairFromDirection('btc-for-btc'));
});
test('recognition cannot borrow legacy historical or private initial admissions', () => {
  for (const pair of [nativePairFromAssets('btc','xmr'),nativePairFromAssets('btc','wow'),nativePairFromAssets('ltc','xmr')]) {
    for (const surface of ['browser','desktop'] as const) {
      for (const read of [currentOrdinaryLeaderAdmission,currentHistoricalLeaderSupport,currentOrdinaryFollowerAdmission,currentHistoricalFollowerSupport,currentOrdinaryReverseMakerAdmission,currentOrdinaryReverseRequesterAdmission,currentHistoricalReverseMakerSupport,currentHistoricalReverseRequesterSupport])
        assert.equal(read(surface,pair),null);
    }
  }
});
test('new descriptor pairs are explicit and accessor or ambiguous legacy encodings refuse', () => {
  assert.equal(nativePairFromDescriptor(undefined), nativePairFromAssets('ltc','wow'));
  assert.equal(nativePairFromDescriptor({utxo:'bitcoin',privacy:'monero'}),nativePairFromAssets('btc','xmr'));
  assert.throws(() => nativePairFromDescriptor({utxo:'litecoin',privacy:'wownero'}));
  assert.throws(() => nativePairFromDescriptor({get utxo(){throw new Error('must not read');},privacy:'monero'}));
});
test('a parsed source row binds terms to its exact pair and preserves amount limits', () => {
  const pair=nativePairFromAssets('btc','xmr'), hash='1'.repeat(64);
  const policy=parseOrdinaryLeaderSupport({schema:1,purpose:'ordinary-native-ltc-leader',reviewSha256:hash,network:'mainnet',role:'leader',coinFrom:'BTC',coinTo:'XMR',protocol:8,swapType:5,surface:'native-desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleTypes:['app'],source:{nativeInputsDigest32:hash,productWasmDigest32:hash,productGlueDigest32:hash,walletWasmDigest32:hash,algorithmId:nativePairAlgorithm(pair,'leader-settlement')},limits:{ltcPrincipalAtoms:'100',wowPrincipalAtoms:'200',ltcFundingFeeAtoms:'10',wowSweepFeeAtoms:'20'}},false);
  const terms={protocol_version:'8',coin_from:'2',coin_to:'6',swap_type:'5',amount_from:'100',amount_to:'200'};
  assertOrdinaryLeaderTerms(policy as Parameters<typeof assertOrdinaryLeaderTerms>[0],terms);
  assert.throws(()=>assertOrdinaryLeaderTerms(policy as Parameters<typeof assertOrdinaryLeaderTerms>[0],{...terms,coin_from:'3'}));
  assert.throws(()=>assertOrdinaryLeaderTerms(policy as Parameters<typeof assertOrdinaryLeaderTerms>[0],{...terms,amount_from:'101'}));
});

test('pair timing uses both selected chain windows and preserves the legacy budget',async()=>{
 const {nativePairCompletionBudgetSeconds:budget,nativePairMinimumFundingCsvSeconds:minimum}=await import('../chain-pair');
 for(const [u,p,expected] of [['ltc','wow',11400],['btc','wow',16800],['btc','xmr',13200],['ltc','xmr',7800]] as const){
  const pair=nativePairFromAssets(u,p);assert.equal(budget(pair),expected);assert.equal(minimum(pair),expected+3600);
  assert.equal(budget({...pair,utxoBlockSeconds:1} as never),expected,'caller cannot shorten the owning chain window');
 }
});
