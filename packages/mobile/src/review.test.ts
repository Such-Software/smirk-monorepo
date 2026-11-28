import test from 'node:test';
import assert from 'node:assert/strict';
import { nextReview, validId } from './review';

const start = Date.UTC(2026,10,27,23,58);
test('reading and reviewing leave the explicit decision open across reload', () => {
  const request = nextReview(undefined,start);
  assert.equal(request.state,'pending');
  assert.equal(request.expiresAt,Date.UTC(2026,10,28,0,8));
  assert.throws(() => nextReview(request,start,'accept'),/Review/);
  const opened = nextReview(request,start+10,'open');
  assert.deepEqual(nextReview(JSON.parse(JSON.stringify(opened)),start+20),opened);
  assert.equal(nextReview(opened,start+20,'back').state,'pending');
});

test('duplicate and contrary decisions retain the original outcome and timestamp', () => {
  for (const action of ['accept','decline'] as const) {
    const opened = nextReview(nextReview(undefined,start),start,'open');
    const decided = nextReview(opened,start+1,action);
    assert.equal(decided.state,action==='accept'?'accepted':'declined');
    for (const replay of ['accept','decline','open','back'] as const)
      assert.deepEqual(nextReview(decided,start+1_000_000,replay),decided);
    const next = nextReview(decided,start+1_000_000,'new');
    assert.ok(validId(next.id));assert.notEqual(next.id,decided.id);
    assert.equal(next.previousId,decided.id); assert.equal(next.state,'pending');
  }
});

test('expiry is inclusive, persists through a clock rollback, and allows a separate fresh sample', () => {
  const opened=nextReview(nextReview(undefined,start),start,'open');
  assert.equal(nextReview(opened,opened.expiresAt-1,'accept').state,'accepted');
  const expired=nextReview(opened,opened.expiresAt,'accept');
  assert.equal(expired.state,'expired');assert.equal(expired.decidedAt,null);
  assert.deepEqual(nextReview(expired,start,'decline'),expired);
  assert.equal(nextReview(expired,opened.expiresAt,'new').previousId,opened.id);
  assert.throws(()=>nextReview(opened,start-1,'accept'),/date and time/);
});

test('unknown schemas, invalid dates and corrupt outcomes stay unavailable', () => {
  const request=nextReview(undefined,start);
  for(const value of [null,{...request,version:2},{...request,expiresAt:start},{...request,id:'unrecognized'},
    {...request,state:'accepted',decidedAt:null},{...request,state:'pending',decidedAt:start}])
    assert.throws(()=>nextReview(value,start));
  assert.throws(()=>nextReview(undefined,NaN));
});
