import test from 'node:test';
import assert from 'node:assert/strict';
import { isForeignRelease, rememberForeignRelease, releaseNotForThisSwap } from '../native-foreign-releases';
import { nextAutoStep } from '../native-follower-progress';

test('another swap\'s release is recognized from the native cause, also when the owner refusal only carries it as a diagnostic',()=>{
 assert.equal(releaseNotForThisSwap({kind:'Refused',cause:'SMSG authentication failed'}),true);
 assert.equal(releaseNotForThisSwap(Object.assign(new Error('Protocol journal refused: artifact.'),{diagnosticCause:'SMSG authentication failed'})),true);
 assert.equal(releaseNotForThisSwap({kind:'Refused',cause:'WOW output amount differs'}),false);
 const session='aa'.repeat(32),other='bb'.repeat(32),digest='cc'.repeat(32);
 rememberForeignRelease(session,digest);
 assert.equal(isForeignRelease(session,digest),true);assert.equal(isForeignRelease(other,digest),false,'per swap only');
});

test('the live follower prepares its claim from the newest release, not an older one on the relay',()=>{
 const taker={phase:'deposit-observed',listening:true,acks:[],accepts:[],backupFile:{phase:'verified'},backupVersion:'signed',depositOutcome:'submitted',claimCredit:null,tradeDeadline:null,
  messages:[{digest32:'01'.repeat(32),stage:'claim'},{digest32:'02'.repeat(32),stage:'claim'}]};
 assert.deepEqual(nextAutoStep(taker as never,true),{action:'prepare-claim',id:'02'.repeat(32)});
});
