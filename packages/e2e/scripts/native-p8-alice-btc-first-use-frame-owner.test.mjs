import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { makeAliceBtcProofFrame, oneAliceBtcFrameDelivery } from './native-p8-alice-btc-first-use-frame-owner.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const evidence = {baseline:Buffer.from('before'),chainWitness:Buffer.from('new'),currentInventory:Buffer.from('current'),
  historicalXmrJoin:Buffer.from('historical address and backend digests')};
const approval = {schema:1,kind:'alice-btc-xmr-identity-native-approval',walletRole:'alice',pairId:'btc-xmr',
  previousLtcRetirementSha256:'a'.repeat(64),lockedCheckSha256:'b'.repeat(64),case32:'c'.repeat(64),financialAuthority:false,
  validUntilMs:Date.now()+60_000,baselineSha256:digest(evidence.baseline),chainWitnessSha256:digest(evidence.chainWitness),
  currentInventorySha256:digest(evidence.currentInventory),historicalXmrJoinSha256:digest(evidence.historicalXmrJoin)};
const popup='chrome-extension://bleihakflfjkkellikdlfjkgbcbmcmil/popup.html';
test('proof transport checks original bytes and role before use',()=>{
  const frame=JSON.parse(makeAliceBtcProofFrame(approval,evidence));
  assert.equal(frame.baseline,'before');
  assert.equal(frame.historicalXmrJoin,evidence.historicalXmrJoin.toString());
  for (const alternative of [{...approval,walletRole:'bob'},
    {...approval,kind:'alice-btc-first-use-native-approval'},{...approval,financialAuthority:true},{...approval,validUntilMs:0}])
    assert.throws(()=>makeAliceBtcProofFrame(alternative,evidence),/native-approval/);
  assert.throws(()=>makeAliceBtcProofFrame(approval,{...evidence,currentInventory:Buffer.from('wrong')}),/proof-digest/);
  assert.throws(()=>makeAliceBtcProofFrame(approval,{...evidence,historicalXmrJoin:Buffer.from('wrong')}),/proof-digest/);
});
test('owned private frame delivers once to the retained input object',async()=>{
  let calls=0;
  const deliver=oneAliceBtcFrameDelivery({async submit(request){
    calls++;
    assert.equal(request.objectId,'fixed');
    assert.equal(request.arguments.length,1);
    assert.equal(JSON.parse(request.arguments[0].value).currentInventory,'current');
    return {result:{value:true}};
  }},approval,evidence,()=>{});
  await assert.rejects(deliver('https://example.org',{subtype:'node',objectId:'fixed'},'lease'),/owned-frame/);
  await deliver(popup,{subtype:'node',objectId:'fixed'},'lease');
  await assert.rejects(deliver(popup,{subtype:'node',objectId:'fixed'},'lease'),/owned-frame/);
  assert.equal(calls,1);
});
test('an uncertain proof transport is consumed without requesting payment or password data',async()=>{
  const deliver=oneAliceBtcFrameDelivery({async submit(){throw Error('lost');}},approval,evidence,()=>{});
  await assert.rejects(deliver(popup,{subtype:'node',objectId:'fixed'},'lease'),/lost/);
  await assert.rejects(deliver(popup,{subtype:'node',objectId:'fixed'},'lease'),/owned-frame/);
});
