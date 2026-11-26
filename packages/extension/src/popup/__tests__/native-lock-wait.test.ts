import assert from 'node:assert/strict';
import {test} from 'node:test';
import {lockConfirmations} from '../native-follower-coordinator';

const evidence=(lock:unknown,tipHeight='1000')=>JSON.stringify({schema_version:1,tip:{height:tipHeight},lock});
test('an unseen or unconfirmed lock counts as zero confirmations',()=>{
  assert.equal(lockConfirmations(evidence(null)),0);
  assert.equal(lockConfirmations(evidence({inclusion:null})),0);
  assert.equal(lockConfirmations('not json'),0);
  assert.equal(lockConfirmations(JSON.stringify({tip:{height:5}})),0);
});
test('confirmations are tip height minus inclusion height plus one',()=>{
  assert.equal(lockConfirmations(evidence({inclusion:{height:'1000'}})),1);
  assert.equal(lockConfirmations(evidence({inclusion:{height:'995'}})),6);
  assert.equal(lockConfirmations(evidence({inclusion:{height:'1001'}})),0);
});
