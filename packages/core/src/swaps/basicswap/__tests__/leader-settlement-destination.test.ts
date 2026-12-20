import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { nativePairFromDirection, nativePairDirectionTag, type NativeChainPair } from '../chain-pair';
import { NativeRecoveryRefusal, validateRecoveryDescriptor } from '../protocol-recovery';
import { settlementDigest, validateSettlementDescriptor, validateSettlementPolicy } from '../settlement-record';
import { fixture } from './backup-archive-fixtures';

const digest = (text: string) => settlementDigest(new TextEncoder().encode(text));

// Exercise the real opening function up to runtime capture without creating a live native owner.
test('leader opening binds the reviewed destination and runtime to the recovery owner pair', async () => {
  const source = await readFile(new URL('../protocol-bridge-host.ts', import.meta.url), 'utf8');
  const file = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true);
  const fn = file.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'openLeaderSettlement');
  assert.ok(fn);
  const js = ts.transpile(fn.getText(file).replace(/^export /, ''), { target: ts.ScriptTarget.ES2022 });
  const base = JSON.parse((await fixture()).bundle.selected.descriptorJson);
  const addresses = { xmr: '4'.repeat(95), wow: 'W'.repeat(97) };
  const captured = new Error('captured');
  for (const direction of ['btc-for-xmr', 'ltc-for-wow']) {
    const { pair } = nativePairFromDirection(direction);
    for (const scenario of ['correct', 'other coin', 'wrong role']) {
      const descriptor = structuredClone(base);
      const recovery = JSON.parse(descriptor.recoveryDescriptorJson);
      const owner = JSON.parse(recovery.ownerDescriptorJson);
      owner.direction = direction;
      if (scenario === 'wrong role') owner.role = 'follower';
      recovery.ownerDescriptorJson = JSON.stringify(owner);
      if (pair.id !== 'ltc-wow') recovery.session.direction = nativePairDirectionTag(pair, true);
      descriptor.recoveryDescriptorJson = JSON.stringify(recovery);
      descriptor.recoveryDescriptorDigest32 = digest(descriptor.recoveryDescriptorJson);
      const policy = JSON.parse(descriptor.policyJson);
      const other = pair.privacyAsset === 'wow' ? 'xmr' : 'wow';
      policy.wowDestination = addresses[scenario === 'other coin' ? other : pair.privacyAsset];
      descriptor.policyJson = JSON.stringify(policy);
      descriptor.policyDigest32 = digest(descriptor.policyJson);
      const ready = { checkpointDigest32: descriptor.sourceV5Digest32, preparedDigest32: descriptor.readyPreparedDigest32,
        locatorId: descriptor.readyLocatorId };
      descriptor.readyAcknowledgementDigest32 = digest(JSON.stringify(ready));
      const store = {};
      const original = {
        leader: { trade: { settlementStore: store, wallet: { addresses }, assertOwner() {}, assertSettlementAction() {}, captureSettlementRelays: () => [] } },
        recoveryDescriptor: descriptor.recoveryDescriptorJson, recoveryReady: ready, recoveryReadyAcknowledged: true,
        createdAssociation: { session: descriptor.session32, graph: descriptor.graphDigest32 }, reservation: recovery.reservation,
        createdPlan: {}, createdLockTxid: descriptor.unsignedLockTxid, settlementOpened: false,
      };
      const dependencies = { owner: () => original, checkFirstOriginalState: async () => {}, validateRecoveryDescriptor,
        validateSettlementDescriptor, validateSettlementPolicy, nativePairFromDirection, settlementDigest,
        settlementStageBinding: () => 'test', settlementRelaySnapshot: () => [], refused: () => Error('refused'),
        SettlementRuntime: { async capture(target: unknown, backend: string, actual: NativeChainPair) {
          assert.equal(target, store); assert.equal(backend, owner.backendIdentity32); assert.equal(actual, pair); throw captured;
        } } };
      const open = Function(...Object.keys(dependencies), js + ';return openLeaderSettlement')(...Object.values(dependencies));
      await assert.rejects(open({}, JSON.stringify(descriptor)),
        (e: unknown) => {
          if (scenario === 'correct') return e === captured;
          if (scenario === 'wrong role') return e instanceof NativeRecoveryRefusal && e.cause === 'identity';
          return e instanceof Error && e.message === 'refused';
        });
      assert.equal(original.settlementOpened, scenario === 'correct');
    }
  }
});

test('leader accepts all default relays and enforces the shared maximum', async () => {
  const { BASICSWAP_DEFAULT_RELAYS, BASICSWAP_MAX_RELAYS } = await import('../relay-presets');
  const source = await readFile(new URL('../protocol-bridge-host.ts', import.meta.url), 'utf8');
  const file = ts.createSourceFile('bridge.ts', source, ts.ScriptTarget.Latest, true);
  const fn = file.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'settlementRelaySnapshot');
  assert.ok(fn);
  const snapshot = new Function('BASICSWAP_MAX_RELAYS', 'refused',
    ts.transpile(fn.getText(file), { target: ts.ScriptTarget.ES2022 }) + ';return settlementRelaySnapshot;'
  )(BASICSWAP_MAX_RELAYS, () => Error('refused'));
  assert.deepEqual(snapshot(BASICSWAP_DEFAULT_RELAYS), BASICSWAP_DEFAULT_RELAYS);
  assert.throws(() => snapshot([...BASICSWAP_DEFAULT_RELAYS, 'wss://extra.invalid/']));
  assert.throws(() => snapshot([BASICSWAP_DEFAULT_RELAYS[0], BASICSWAP_DEFAULT_RELAYS[0]]));
});
