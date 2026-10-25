import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readyBackupMetadata, assertBackupMetadataUnchanged, nativeBackupArtifactSource } from '../native-settlement-backup-export';
import type { NativeProductMetadata } from '../native-swap-product-policy';
const h = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
function metadata() {
  return { schema: 1, tag: 'leader-settlement', session32: h(1), graphDigest32: h(2), preparationDigest32: h(3),
    capsuleDigest32: h(4), checkpointDigest32: h(5), checkpointRevision: '1', unsignedLockTxid: h(6),
    fundingReady: false, fundingObserved: false, watchAcknowledged: true, messageExpiresAt: { msg4: '200', msg5: '300' },
    fundingValidUntil: '100', wowWatchAddress: 'TestAddress', wowRestoreOrigin: '1',
    effects: ['msg4', 'msg5', 'refund', 'refund-spend'].map((kind, n) => ({ kind, digest32: h(n + 10), attempts: 0, state: 'prepared' })) };
}
test('complete native metadata is copied and excludes unacknowledged or funded snapshots', () => {
  const raw = metadata(), parsed = readyBackupMetadata(JSON.stringify(raw));
  assert.deepEqual(parsed, raw); raw.effects[0]!.attempts = 1; assert.equal(parsed.effects[0]!.attempts, 0);
  for (const value of [{ ...metadata(), watchAcknowledged: false }, { ...metadata(), fundingObserved: true },
    { ...metadata(), approved: true }, { ...metadata(), effects: metadata().effects.slice(1) },
    { ...metadata(), effects: metadata().effects.map((e, n) => n ? e : { ...e, attempts: 1 }) },
    { ...metadata(), effects: metadata().effects.map((e, n) => n ? e : { ...e, state: 'intent' }) },
    { ...metadata(), effects: [...metadata().effects, { kind: 'wow-sweep', digest32: h(80), state: 'prepared', attempts: 0 }] }])
    assert.throws(() => readyBackupMetadata(JSON.stringify(value)));
  assert.throws(() => readyBackupMetadata('PRIVATE_CANARY'));
});
test('every checkpoint, effect and origin change invalidates the exact native capture', () => {
  const original = readyBackupMetadata(JSON.stringify(metadata()));
  const changed = [
    { ...metadata(), checkpointRevision: '2' }, { ...metadata(), checkpointDigest32: h(90) },
    { ...metadata(), capsuleDigest32: h(91) }, { ...metadata(), preparationDigest32: h(92) },
    { ...metadata(), wowRestoreOrigin: '2' },
    { ...metadata(), effects: metadata().effects.map((e, n) => n ? e : { ...e, attempts: 1 }) },
    { ...metadata(), effects: metadata().effects.map((e, n) => n ? e : { ...e, digest32: h(93) }) },
    { ...metadata(), effects: metadata().effects.map((e, n) => n ? e : { ...e, state: 'intent' }) },
  ];
  for (const value of changed) assert.throws(() => assertBackupMetadataUnchanged(original, JSON.stringify(value)));
  const reordered = Object.fromEntries(Object.entries(metadata()).reverse());
  assert.doesNotThrow(() => assertBackupMetadataUnchanged(original, JSON.stringify(reordered)));
});
test('archive provenance projects the admitted native build and requires an actual wallet digest', () => {
  const source = { schema: 1, buildSourceCommit: 'ab'.repeat(20), sourceManifestSha256: h(20),
    wasmSha256: h(21), moduleSha256: h(22) } as NativeProductMetadata;
  const value = nativeBackupArtifactSource(source, h(23));
  assert.equal(value.sourceCommit40, source.buildSourceCommit); assert.equal(value.nativeInputsDigest32, source.sourceManifestSha256);
  assert.equal(value.walletWasmDigest32, h(23));
  for (const bad of [undefined, '', 'PRIVATE_CANARY', 'a'.repeat(63)])
    assert.throws(() => nativeBackupArtifactSource(source, bad as string));
  assert.throws(() => nativeBackupArtifactSource({ ...source, moduleSha256: '' }, h(23)));
});
