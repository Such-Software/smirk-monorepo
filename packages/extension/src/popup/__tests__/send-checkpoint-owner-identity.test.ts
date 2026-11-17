import {controlledFeePlanDigest} from '../send-broadcast-checkpoint';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import * as popup from '../send-broadcast-checkpoint';
import * as core from '@smirk/core/internal/send-broadcast-checkpoint';

test('popup and enrolled WOW ledger share the actual controlled-send owner', async () => {
  assert.equal(popup.admitControlledSend, core.admitControlledSend);
  assert.equal(popup.assertAdmittedSendOwner, core.assertAdmittedSendOwner);
  assert.equal(popup.CheckpointRefusal, core.CheckpointRefusal);
  const fingerprint = 'a'.repeat(64), backend = 'https://fixture.invalid';
  const sink: core.DurableSendSink = {
    async authorizeFeePlan(context,plan){return {status:'authorized',admissionId:'synthetic',operationId:context.review.operationId,planSha256:controlledFeePlanDigest(plan)};},
    async admit(context) { return { status: 'fresh', admissionId: 'synthetic', operationId: context.review.operationId, contextSha256: context.contextSha256 }; },
    async prepare(statement) { return { status: 'fresh', admissionId: statement.admissionId, txid: statement.txid, wireSha256: statement.wireSha256 }; },
    async recordOutcome(statement) { return { status: 'durable', admissionId: statement.admissionId, txid: statement.txid, wireSha256: statement.wireSha256 }; },
  };
  const owner = popup.admitControlledSend({ mode: 'durable-required', sink, review: { caseId: 'synthetic', reviewId: 'review', operationId: 'operation',
    walletFingerprint: fingerprint, backendUrl: backend, validUntil: Date.now() + 10000 } }, fingerprint, backend, () => {},
    { asset: 'wow', sourceAddress: 'source', destination: 'recipient', requestedAmountAtomic: '100', sweep: false });
  await owner.admit();
  assert.equal(core.assertAdmittedSendOwner(owner), owner);
  const source = await readFile(new URL('../../../../core/src/payments/wow-spend-ledger.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('ledger.ts', source, ts.ScriptTarget.Latest, true);
  const fn = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'assertControlledWow');
  assert.ok(fn && ts.isFunctionDeclaration(fn));
  const js = ts.transpileModule(fn.getText(tree), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const check = new Function('assertAdmittedSendOwner','api','fail',js + ';return assertControlledWow')(
    core.assertAdmittedSendOwner, { getBaseUrl: () => backend }, (cause: string) => { throw Error(cause); });
  const session = { gate: {asset:'wow'}, current() {}, wallet: { fingerprint, addresses: { wow: 'source' } } };
  assert.equal(check(session, owner, 'recipient', '100', false), owner);
  assert.throws(() => check(session, { ...owner }, 'recipient', '100', false));
  assert.throws(() => check(session, owner, 'another', '100', false));
  assert.throws(() => check({...session,gate:{asset:'xmr'}}, owner, 'recipient', '100', false));
});
