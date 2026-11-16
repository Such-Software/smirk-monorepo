import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nativeSwapSettlementView, NativeSwapMetadataRefusal } from '../native-swap-settlement-view';
const hash = (n: number) => n.toString(16).padStart(64, '0');
const metadata = () => ({ schema: 1, tag: 'leader-settlement', session32: hash(1), graphDigest32: hash(2), preparationDigest32: hash(3),
  capsuleDigest32: hash(4), checkpointDigest32: hash(5), unsignedLockTxid: hash(6), checkpointRevision: '1',
  fundingReady: false, fundingObserved: false, watchAcknowledged: false, messageExpiresAt: { msg4: '2000000000', msg5: '2000000001' },
  fundingValidUntil: '1999999000', wowWatchAddress: 'W'.repeat(97), wowRestoreOrigin: '883200',
  effects: [{ kind: 'msg4', digest32: hash(7), attempts: 0, state: 'prepared' }] });
test('public native snapshot is strictly copied and recursively frozen without inferring completion', () => {
  const input = metadata(), result = nativeSwapSettlementView(JSON.stringify(input));
  assert.deepEqual(result, input); assert.notEqual(result.effects, input.effects);
  assert(Object.isFrozen(result) && Object.isFrozen(result.effects) && Object.isFrozen(result.effects[0]) && Object.isFrozen(result.messageExpiresAt));
  assert.equal(result.fundingReady, false); assert.equal(result.effects[0]?.state, 'prepared');
});
test('additional fields and malformed time, effect or authority labels fail with fixed public errors', () => {
  const good = metadata();
  const bad = [{ ...good, privateKey: 'PRIVATE_CANARY' }, { ...good, fundingReady: true }, { ...good, checkpointRevision: '01' },
    { ...good, fundingValidUntil: '18446744073709551616' }, { ...good, fundingObserved: 1 },
    { ...good, messageExpiresAt: { ...good.messageExpiresAt, renewed: true } },
    { ...good, effects: [...good.effects, ...good.effects] },
    ...[-1, 0x1_0000_0000, 0.5].map(attempts => ({ ...good, effects: [{ ...good.effects[0], attempts }] })),
    { ...good, effects: [{ ...good.effects[0], state: 'completed' }] }, { ...good, session32: 'bad' }];
  for (const value of bad) assert.throws(() => nativeSwapSettlementView(JSON.stringify(value)), error => {
    assert(error instanceof NativeSwapMetadataRefusal); assert(!error.message.includes('PRIVATE_CANARY')); return true;
  });
});
test('missing, malformed and unbounded serialized snapshots cannot reach presentation', () => {
  for (const text of ['', '{', 'null', '[]', '{}', ' '.repeat(64 * 1024 + 1)])
    assert.throws(() => nativeSwapSettlementView(text), NativeSwapMetadataRefusal);
});

test('optional verified timing preserves old metadata and refuses malformed public projections',()=>{
 const deadlines={schema:1,source32:hash(1),anchorHeight:'100',anchorHash32:hash(2),chainMedianTime:'100000',observedAt:'100000',refundMaturesAtMtp:'115360',releaseBeforeMtp:'111760',peerRecoveryMaturesAtMtp:null,refundSpendMaturesAtHeight:'110',trust:'selected-backend-node',financialAuthority:false};
 assert.equal(Object.hasOwn(nativeSwapSettlementView(JSON.stringify(metadata())),'deadlines'),false);
 assert.deepEqual(nativeSwapSettlementView(JSON.stringify({...metadata(),deadlines})).deadlines,deadlines);
 for(const changed of [{...deadlines,financialAuthority:true},{...deadlines,releaseBeforeMtp:'100'},{...deadlines,privateKey:'PRIVATE_CANARY'}])assert.throws(()=>nativeSwapSettlementView(JSON.stringify({...metadata(),deadlines:changed})),NativeSwapMetadataRefusal);
});
