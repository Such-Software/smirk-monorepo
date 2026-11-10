import {ordinarySourceFixture} from '../../../__tests__/ordinary-source-fixture';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseOrdinaryLeaderSupport} from '../../../internal/native-ordinary-leader-admission';
const h=(value:string)=>value.repeat(64);
function policy(){return {schema:1,purpose:'ordinary-native-ltc-leader',reviewSha256:h('1'),network:'mainnet',role:'leader',coinFrom:'LTC',coinTo:'WOW',protocol:7,swapType:5,
  surface:'native-desktop',appIdentifier:'cash.smirk.wallet',appVersion:'0.3.2',windowLabel:'main',bundleTypes:['app'],
  source:{nativeInputsDigest32:h('2'),productWasmDigest32:h('3'),productGlueDigest32:h('4'),walletWasmDigest32:h('5'),algorithmId:'BasicSwap/LTC-WOW/leader-settlement/v1'},
  limits:{ltcPrincipalAtoms:'101000',wowPrincipalAtoms:'50000000000',ltcFundingFeeAtoms:'1000',wowSweepFeeAtoms:'1000'}};}
test('closed source fixture refuses independently of parsed runtime routing data',async()=>ordinarySourceFixture('leader',{},async({currentOrdinaryLeaderAdmission,currentHistoricalLeaderSupport})=>{
  const value=policy(),parsed=parseOrdinaryLeaderSupport(value,false);assert.equal(parsed.surface,'native-desktop');assert.ok(Object.isFrozen(parsed));
  assert.equal(currentOrdinaryLeaderAdmission('desktop'),null);assert.equal(currentHistoricalLeaderSupport('desktop'),null);
  assert.equal(currentOrdinaryLeaderAdmission(),null);assert.equal(currentHistoricalLeaderSupport(),null);
  for(const surface of ['','native-desktop','windows',null] as unknown as ('desktop')[]){assert.throws(()=>currentOrdinaryLeaderAdmission(surface));assert.throws(()=>currentHistoricalLeaderSupport(surface));}
}));
test('desktop policy names exact app/version/main-window and explicit runtime bundle types',()=>{
  for(const patch of [{appIdentifier:'other.app'},{appVersion:'latest'},{windowLabel:'browser-tab'},{bundleTypes:[]},{bundleTypes:['app','app']},{bundleTypes:['unpackaged']},{extensionId:'a'.repeat(32)}])assert.throws(()=>parseOrdinaryLeaderSupport({...policy(),...patch},false));
  const value=policy(),parsed=parseOrdinaryLeaderSupport(value,false);value.bundleTypes[0]='nsis';assert.equal(parsed.surface==='native-desktop'&&parsed.bundleTypes[0],'app');
});
test('desktop bundle arrays reject accessors, inherited iteration, holes and extra fields without running them',()=>{
  let called=0;const getter=['app'];Object.defineProperty(getter,'0',{get(){called++;throw Error('Getter must not run');}});
  const iterator=['app'];Object.defineProperty(iterator,Symbol.iterator,{value(){called++;throw Error('Iterator must not run');}});
  const inherited=['app'];Object.setPrototypeOf(inherited,{[Symbol.iterator](){called++;throw Error('Inherited iterator must not run');}});
  const extra=Object.assign(['app'],{extra:'nsis'}),hole=new Array(1);
  for(const bundleTypes of [getter,iterator,inherited,extra,hole])assert.throws(()=>parseOrdinaryLeaderSupport({...policy(),bundleTypes},false));
  assert.equal(called,0);
});
