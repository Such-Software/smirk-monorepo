import test from 'node:test';
import assert from 'node:assert/strict';
import { TakerAutopilot } from '../native-taker-autopilot';
import type { NativeFollowerView } from '../native-follower-coordinator';

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
async function drain(times = 40) { for (let i = 0; i < times; i++) await settle(); }
function sim(feeAtoms = '50') {
  const identity = {}, calls: string[] = [], timers: Array<() => void> = [];
  let failNext: Error | null = null;
  const view: Record<string, any> = { phase: 'selected', busy: false, listening: false, foregroundSuspended: false, tradeDeadline: null, acks: [], accepts: [], messages: [],
    deliveries: [], backupFile: { phase: 'not-prepared', platform: null }, backupVersion: 'none', signedDeposit: null, depositOutcome: 'none', economic: null, claimCredit: null, lockWait: null };
  const transitions: Record<string, () => void> = {
    'publish-connect': () => { view.phase = 'awaiting-ack'; },
    listen: () => { view.listening = true; },
    'prepare-file': () => { view.backupFile = { phase: 'save', platform: 'browser' }; },
    'verify-file': () => { view.backupFile = { phase: 'verified', platform: 'browser' }; view.backupVersion = view.signedDeposit ? 'signed' : 'base'; },
    'prepare-deposit': () => { view.phase = 'deposit-signed'; view.backupVersion = 'none'; view.backupFile = { phase: 'verified', platform: 'browser' }; view.signedDeposit = { operation32: 'aa'.repeat(32), txid32: 'bb'.repeat(32), feeAtoms }; },
    'broadcast-deposit': () => { view.phase = 'deposit-submitted'; view.depositOutcome = 'submitted'; },
    'observe-deposit': () => { view.phase = 'deposit-observed'; },
    'prepare-claim': () => { view.phase = 'claim-ready'; },
    'dispatch-claim': () => { view.phase = 'claim-submitted'; },
    'observe-claim-credit': () => { view.phase = 'completed'; view.claimCredit = { state: 'verified' }; },
  };
  let pilot!: TakerAutopilot;
  pilot = new TakerAutopilot({
    current: () => ({ identity, view: { ...view } as NativeFollowerView, sessionBusy: false, closed: false }),
    async request(action) { calls.push(action); if (failNext) { const error = failNext; failNext = null; throw error; } transitions[action]?.(); },
    changed() {},
    setTimeout: fn => { timers.push(fn); return fn; }, clearTimeout: handle => { const at = timers.indexOf(handle as () => void); if (at >= 0) timers.splice(at, 1); },
  });
  return { identity, view, calls, timers, pilot, fail(error: Error) { failNext = error; },
    async fileGestures() { /* The visible panel saves and reopens. */ view.backupFile = { phase: 'verify', platform: 'browser' }; pilot.kick(); await drain(); },
    async tick() { const fn = timers.shift(); assert.ok(fn, 'a poll is scheduled'); fn(); await drain(); } };
}

test('pre-funding steps run from the session owner; starting and funding wait for the user',async()=>{
 const s=sim();s.pilot.attach(s.identity,'100');await drain();assert.deepEqual(s.calls,[],'selected needs the user to start');
 s.view.phase='connect-prepared';s.pilot.kick();await drain();
 assert.deepEqual(s.calls,['publish-connect','listen']);
 s.view.phase='recovery-ready';s.view.listening=false;s.pilot.kick();await drain();
 assert.deepEqual(s.calls,['publish-connect','listen'],'funding is never started without approval');
});

test('after approval the owner completes deposit sign, broadcast within the cap, observation and the claim; file gestures stay with the screen',async()=>{
 const s=sim('50');s.view.phase='recovery-ready';s.pilot.attach(s.identity,'100');s.pilot.approveFunding(s.identity);await drain();
 assert.deepEqual(s.calls,['prepare-file'],'it stops at the save gesture');
 await s.fileGestures();assert.deepEqual(s.calls.slice(1),['verify-file','prepare-deposit','prepare-file']);
 await s.fileGestures();assert.deepEqual(s.calls.slice(4),['verify-file','broadcast-deposit']);
 await s.tick();assert.deepEqual(s.calls.slice(-2),['observe-deposit','listen']);
 s.view.messages=[{digest32:'cc'.repeat(32),stage:'claim'}];s.pilot.kick();await drain();
 assert.deepEqual(s.calls.slice(-2),['prepare-claim','dispatch-claim']);
 await s.tick();assert.equal(s.calls.at(-1),'observe-claim-credit');assert.equal(s.view.phase,'completed');
});

test('a signed fee above the reviewed cap pauses before broadcast until the user approves that exact fee',async()=>{
 const s=sim('500');s.view.phase='recovery-ready';s.pilot.attach(s.identity,'100');s.pilot.approveFunding(s.identity);await drain();
 await s.fileGestures();await s.fileGestures();
 assert.ok(!s.calls.includes('broadcast-deposit'));assert.equal(s.pilot.state().paused,'fee-above-cap');assert.equal(s.pilot.state().funding,'not-approved');
 s.pilot.approveFunding(s.identity,'500');await drain();
 assert.equal(s.calls.at(-1),'broadcast-deposit');assert.equal(s.pilot.state().paused,null);
});

test('a failed step pauses in its phase, a busy session does not, and Try again re-runs it',async()=>{
 const s=sim();s.view.phase='connect-prepared';s.fail(Error('Relay did not answer.'));s.pilot.attach(s.identity,'100');await drain();
 assert.equal(s.pilot.state().paused,'failed');assert.equal(s.pilot.state().message,'Relay did not answer.');
 s.pilot.kick();await drain();assert.deepEqual(s.calls,['publish-connect'],'no automatic retry in the same phase');
 s.pilot.retry();await drain();assert.deepEqual(s.calls,['publish-connect','publish-connect','listen']);
 const b=sim();b.view.phase='connect-prepared';b.fail(Object.assign(Error('busy'),{cause:'busy'}));b.pilot.attach(b.identity,'100');await drain();
 assert.equal(b.pilot.state().paused,null);b.pilot.kick();await drain();assert.deepEqual(b.calls,['publish-connect','publish-connect','listen']);
});

test('a different taker or a detached session receives nothing',async()=>{
 const s=sim();s.view.phase='connect-prepared';s.pilot.attach({},'100');await drain();assert.deepEqual(s.calls,[]);
 assert.throws(()=>s.pilot.approveFunding(s.identity));
 s.view.phase='selected';s.pilot.attach(s.identity,'100');s.pilot.detach();s.view.phase='connect-prepared';s.pilot.kick();await drain();assert.deepEqual(s.calls,[]);
});

test('deposit polls back off after not-yet answers so the browser does not throttle the extension',async()=>{
 const { pollDelayMs } = await import('../native-taker-autopilot');
 assert.equal(pollDelayMs({depositWait:null},0),1500);
 assert.equal(pollDelayMs({depositWait:null},3),20000);
 assert.equal(pollDelayMs({depositWait:{attempts:1,confirmations:null,reason:'pending'}},1),30000);
 assert.equal(pollDelayMs({depositWait:{attempts:3,confirmations:2,reason:'pending'}},3),50000);
 assert.equal(pollDelayMs({depositWait:{attempts:9,confirmations:8,reason:'pending'}},9),60000);
 assert.equal(pollDelayMs({depositWait:{attempts:1,confirmations:null,reason:'unreachable'}},1),60000);
});
