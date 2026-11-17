/** Fixed public SSH transport. It never reads a wallet, password, account or outbox. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createOwnedGroupObserver } from '../packages/e2e/scripts/basicswap-native-maker-session.mjs';
import { ORIGINAL_FUNDING_INSPECTION } from '../packages/e2e/scripts/controlled-browser-funding-inspect.mjs';
const MAX = 4 * 1024 * 1024 + 128 * 1024 + 4096;
const PURPOSE = 'original-alice-browser-stock-funding';
const need = (ok, cause) => { if (!ok) throw Error(cause); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function canonical(value, depth = 0) {
 need(depth <= 64, 'funding_ssh_json_depth');
 if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
 if (typeof value === 'number') { need(Number.isFinite(value), 'funding_ssh_json_number'); return JSON.stringify(value); }
 if (Array.isArray(value)) return '[' + value.map(row => canonical(row, depth + 1)).join(',') + ']';
 need(value && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value)), 'funding_ssh_json_object');
 return '{' + Object.keys(value).sort().map(key => {
  const row = Object.getOwnPropertyDescriptor(value, key); need(row && 'value' in row, 'funding_ssh_json_accessor');
  return JSON.stringify(key) + ':' + canonical(row.value, depth + 1);
 }).join(',') + '}';
}
const exact = (value, keys) => value && !Array.isArray(value) && Object.keys(value).sort().join('|') === [...keys].sort().join('|');
function decode(raw) {
 let value; try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { throw Error('funding_ssh_json_invalid'); }
 need(canonical(value) === raw.toString('utf8'), 'funding_ssh_json_noncanonical'); return value;
}
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
function launch(review) {
 need(typeof review.remoteSourceDirectory === 'string' && /^\/home\/jw\/src\/[A-Za-z0-9._-]+$/.test(review.remoteSourceDirectory) && !['.', '..'].includes(review.remoteSourceDirectory.split('/').at(-1)), 'funding_ssh_source_path');
 need(typeof review.remoteReviewPath === 'string' && /^\/home\/jw\/Build\/[A-Za-z0-9._/-]+$/.test(review.remoteReviewPath)
  && !review.remoteReviewPath.slice(1).split('/').some(part => ['', '.', '..'].includes(part)), 'funding_ssh_review_path');
 need(/^[0-9a-f]{64}$/.test(review.remoteReviewSha256), 'funding_ssh_review_digest');
 const command = ['env', '-u', 'BW_SESSION', 'PYTHONDONTWRITEBYTECODE=1', '/home/jw/src/such-fleet/.venv/bin/python', '-I', '-B',
  review.remoteSourceDirectory + '/scripts/controlled-browser-stock-funding-remote-controller.py', '--run', '--review', review.remoteReviewPath, '--expect-review', review.remoteReviewSha256];
 return ['-F', '/dev/null', '-T', '-p', '22', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oIdentitiesOnly=yes',
  '-i', '/Users/jw/.ssh/suchssh', '-oUserKnownHostsFile=/Users/jw/.ssh/known_hosts', '-oGlobalKnownHostsFile=/dev/null',
  '-oProxyCommand=none', '-oProxyJump=none', '-oPermitLocalCommand=no', '-oForwardAgent=no', '-oForwardX11=no',
  '-oClearAllForwardings=yes', '-oControlMaster=no', '-oControlPath=none', '-oConnectTimeout=15', '-oConnectionAttempts=1',
  '-oUpdateHostKeys=no', '-oPasswordAuthentication=no', '-oKbdInteractiveAuthentication=no', '-oServerAliveInterval=15', '-oServerAliveCountMax=3',
  'jw@10.42.3.10', command.map(quote).join(' ')];
}
/** deadlineMs is an absolute epoch-millisecond deadline. Local retirement is not remote custody evidence. */
export async function startFundingRemote({ review, sourceCommit, signal, remoteReview }) {
 need(/^[0-9a-f]{40}$/.test(sourceCommit), 'funding_ssh_source_commit');
 need(!signal?.aborted, 'funding_ssh_canceled');
 const args = launch(review), reviewSha256 = review.remoteReviewSha256;
 // The caller has already read and hash-checked the exact sibling remote-review.json.
 const profile = remoteReview?.profileIdentity;
 need(exact(profile, ['directory', 'symbolicLink', 'device', 'inode', 'birthNs']) && profile.directory === true && profile.symbolicLink === false
  && ['device', 'inode', 'birthNs'].every(key => typeof profile[key] === 'string' && /^(0|[1-9][0-9]{0,39})$/.test(profile[key]))
  && profile.inode !== '0', 'funding_ssh_profile_identity');
 const profileDigest = createHash('sha256').update(canonical(profile)).digest('hex');
 const expected = { schema: 1, kind: 'controlled-stock-funding-remote-ready', mode: 'funding', purpose: PURPOSE,
  sourceCommit, reviewSha256, extensionId: ORIGINAL_FUNDING_INSPECTION.extensionId,
  profileIdentitySha256: profileDigest, passwordFrame: 'be32-utf8-password-v1', financialAuthority: false };
 const env = { HOME: '/Users/jw', PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' };
 if (process.env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
 const stop = new AbortController(); let child, group, exited = false, terminal = false, exitCode, exitSignal, failure, retiring, resultSeen = false, draining = false;
 let buffer = Buffer.alloc(0), queued, waiting, readySeen = false, pendingId = null, sequence = 1, stderrBytes = 0, poll, drainTimer;
 const wake = () => { if (waiting) { const next = waiting; waiting = null; next(); } };
 const fail = cause => { if (!failure) failure = Error(cause); if (!stop.signal.aborted) stop.abort(failure); wake(); queueMicrotask(() => { void retire(); }); };
 const externalAbort = () => fail('funding_ssh_canceled'); signal?.addEventListener('abort', externalAbort, { once: true });
 let closed;
 function beginFinalDrain() {
  if (draining || terminal) return;
  draining = true;
  if (!stop.signal.aborted) stop.abort(Error('funding_ssh_child_terminal'));
  // A bound final RESULT, OS group absence or actual exit ends private work.
  // Share one nonextendable final-output drain without inventing an exit code.
  drainTimer = setTimeout(() => { if (!terminal) fail('funding_ssh_final_drain_timeout'); }, 2000);
 }
 function assertCurrent() {
  if (failure) throw failure;
  need(!stop.signal.aborted && !exited && !terminal && !retiring && !signal?.aborted && child?.pid, 'funding_ssh_owner_retired');
  const state = group.observe(); if (state.known && !state.present) beginFinalDrain();
  need(state.known && state.present, 'funding_ssh_group_unknown');
  need(buffer.length <= MAX && stderrBytes <= 16384, 'funding_ssh_stream_bound');
 }
 function accept(value) {
  need(!queued && pendingId === null && !resultSeen, 'funding_ssh_unsolicited_frame');
  if (!readySeen) {
   need(canonical(value) === canonical(expected), 'funding_ssh_ready_binding'); readySeen = true;
  } else if (value?.kind === 'funding-bridge-request') {
   need(exact(value, ['schema', 'kind', 'id', 'request']) && value.schema === 1 && value.id === sequence && sequence <= 16
    && typeof value.request === 'string' && Buffer.byteLength(value.request) <= MAX - 4096, 'funding_ssh_request_envelope');
   // Transport scope only. Financial admission remains with the actual Mac outbox owner.
   const request = decode(Buffer.from(value.request));
   need(request?.schema === 1 && ['admit', 'fee-plan', 'prepare', 'outcome'].includes(request.operation)
    && request.payload && typeof request.payload === 'object' && !Array.isArray(request.payload)
    && exact(request, request.operation === 'outcome' ? ['schema', 'operation', 'payload', 'outcome'] : request.operation === 'fee-plan' ? ['schema','operation','payload','plan'] : ['schema', 'operation', 'payload'])
    && (request.operation !== 'outcome' || ['submitted', 'unknown'].includes(request.outcome)), 'funding_ssh_request_scope');
  } else {
   need(exact(value, ['schema', 'kind', 'mode', 'purpose', 'sourceCommit', 'reviewSha256', 'ok', 'cause', 'reports', 'retirement', 'settlementVerified', 'financialAuthority'])
    && value.schema === 1 && value.kind === 'controlled-stock-funding-remote-result' && value.mode === 'funding' && value.purpose === PURPOSE
    && value.sourceCommit === sourceCommit && value.reviewSha256 === reviewSha256 && typeof value.ok === 'boolean'
    && typeof value.cause === 'string' && /^[a-z0-9_]{1,100}$/.test(value.cause) && Array.isArray(value.reports) && value.reports.length <= 2
    && value.settlementVerified === false && value.financialAuthority === false, 'funding_ssh_result_binding');
   resultSeen = true; beginFinalDrain();
  }
  queued = value; wake();
 }
 async function read(deadlineMs) {
  need(Number.isSafeInteger(deadlineMs) && deadlineMs > Date.now() && deadlineMs <= Date.now() + 81 * 60 * 1000, 'funding_ssh_read_deadline');
  while (!queued) {
   if (failure) throw failure;
   need(!terminal && !retiring, 'funding_ssh_unexpected_eof');
   const left = deadlineMs - Date.now(); need(left > 0, 'funding_ssh_read_timeout');
   await new Promise(resolve => { const timer = setTimeout(() => { if (waiting === done) waiting = null; resolve(); }, left);
    const done = () => { clearTimeout(timer); resolve(); }; waiting = done; });
  }
  if (failure) throw failure;
  const value = queued; queued = undefined; return value;
 }
 async function retire() {
  if (retiring) return retiring;
  retiring = (async () => {
   const signals = []; clearInterval(poll); signal?.removeEventListener('abort', externalAbort);
   if (!stop.signal.aborted) stop.abort(Error('funding_ssh_retiring')); wake();
   child?.stdin.end();
   const wait = async ms => {
    const until = performance.now() + ms; let failedUntil;
    while (performance.now() < until) {
     if (ms === 10000 && failure) { failedUntil ??= performance.now() + 250; if (performance.now() >= failedUntil) return; }
     if (terminal) { try { const observed = group?.observe(); if (observed?.known && !observed.present) return; } catch { return; } }
     await sleep(20);
    }
   };
   // Give an already exiting child time to be reaped before probing its group.
   await wait(failure ? 250 : 10000);
   let observation;
   for (const name of ['SIGTERM', 'SIGKILL']) {
    try { observation = group?.observe(); } catch { break; }
    if (terminal && observation?.known && !observation.present) break;
    if (observation?.maySignal) { try { process.kill(-child.pid, name); signals.push(name); } catch (error) { if (error.code !== 'ESRCH') group.markUnknown(); } }
    await wait(2000);
   }
   try { observation = group?.observe(); } catch { observation = undefined; }
   const protocolClean = terminal && resultSeen && !failure && buffer.length === 0;
   return Object.freeze({ schema: 1, kind: 'controlled-stock-funding-local-ssh-retirement', directChildTerminal: terminal,
    protocolClean, protocolCause: failure?.message ?? (protocolClean ? null : 'funding_ssh_final_drain_incomplete'),
    groupKnown: !!observation?.known, groupAbsent: !!observation?.known && !observation.present,
    exitCode: terminal ? exitCode : null, exitSignal: terminal ? exitSignal : null, normalExit: terminal && exitCode === 0 && exitSignal === null && !signals.length,
    signals: Object.freeze(signals), terminal: terminal && !!observation?.known && !observation.present,
    remoteRetirementVerified: false, financialAuthority: false });
  })(); return retiring;
 }
 try {
  child = spawn('/usr/bin/ssh', args, { detached: true, stdio: ['pipe', 'pipe', 'pipe'], env });
  group = createOwnedGroupObserver(() => { need(Number.isSafeInteger(child.pid) && child.pid > 1, 'funding_ssh_pid_unknown');
   try { process.kill(-child.pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; } });
  closed = new Promise(resolve => child.once('close', (code, name) => { terminal = true; clearTimeout(drainTimer); exitCode = code; exitSignal = name;
   if (!resultSeen) fail('funding_ssh_unexpected_eof'); else { if (!stop.signal.aborted) stop.abort(Error('funding_ssh_child_terminal')); wake(); } resolve(); }));
  void closed;
  // Exit revokes private currentness immediately; close/EOF owns final stdout drain.
  child.once('exit', () => { exited = true; beginFinalDrain(); });
  child.once('error', () => fail('funding_ssh_spawn_failed'));
  child.stdin.on('error', () => fail('funding_ssh_stdin_failed'));
  child.stderr.on('data', bytes => { stderrBytes += bytes.length; if (stderrBytes > 16384) fail('funding_ssh_stderr_bound'); });
  child.stdout.on('data', bytes => {
   try {
    if (failure) return;
    need(!resultSeen, 'funding_ssh_trailing_output');
    need(buffer.length + bytes.length <= MAX, 'funding_ssh_stdout_bound'); buffer = Buffer.concat([buffer, bytes]);
    let at;
    while ((at = buffer.indexOf(10)) >= 0) { need(at > 0, 'funding_ssh_empty_frame'); const raw = buffer.subarray(0, at); buffer = buffer.subarray(at + 1); accept(decode(raw)); }
    need(!resultSeen || buffer.length === 0, 'funding_ssh_trailing_output');
   } catch (error) { fail(/^funding_ssh_[a-z_]+$/.test(error.message) ? error.message : 'funding_ssh_frame_refused'); }
  });
  child.stdout.once('end', () => { if (buffer.length || !resultSeen) fail('funding_ssh_unexpected_eof'); });
  poll = setInterval(() => { if (!draining && !terminal && !retiring) { try { assertCurrent(); } catch (error) { if (!draining) fail(/^funding_ssh_[a-z_]+$/.test(error.message) ? error.message : 'funding_ssh_lifetime_lost'); } } }, 100);
  const ready = await read(Date.now() + 15 * 60 * 1000); assertCurrent();
  let reading = false;
  return Object.freeze({ ready: Object.freeze(ready), signal: stop.signal, assertCurrent, retire,
   async next(deadlineMs) {
    need(!reading && pendingId === null && !retiring, 'funding_ssh_serial_read_required'); reading = true;
    try { const value = await read(deadlineMs); if (value.kind === 'funding-bridge-request') { assertCurrent(); pendingId = value.id; } return value; }
    catch (error) { fail('funding_ssh_read_refused'); throw error; } finally { reading = false; }
   },
   async reply(id, reply) {
    assertCurrent(); need(id === pendingId && Number.isInteger(id), 'funding_ssh_reply_identity');
    need(typeof reply?.ok === 'boolean' && exact(reply, reply.ok ? ['ok', 'value'] : ['ok', 'cause'])
     && (reply.ok || typeof reply.cause === 'string' && /^[a-z0-9_]{1,100}$/.test(reply.cause)), 'funding_ssh_reply_scope');
    const raw = Buffer.from(canonical({ schema: 1, kind: 'funding-bridge-reply', id, reply }) + '\n'); need(raw.length <= MAX, 'funding_ssh_reply_bound');
    // Publish the next sequence before a response can arrive from the write callback.
    pendingId = null; sequence++;
    await new Promise((resolve, reject) => {
     const timer = setTimeout(() => { fail('funding_ssh_write_timeout'); reject(failure); }, 10000);
     child.stdin.write(raw, error => { clearTimeout(timer); if (error) { fail('funding_ssh_write_failed'); reject(failure); } else resolve(); });
    });
    if (draining && !terminal && !failure) {
     let timer;
     try { await Promise.race([closed, new Promise((_, reject) => { timer = setTimeout(() => { fail('funding_ssh_final_drain_timeout'); reject(failure); }, 2000); })]); }
     finally { clearTimeout(timer); }
    }
    // The final outcome ACK can release a valid RESULT and terminal child before
    // this write callback resumes. Preserve that result for next(), then retire().
    if (!(resultSeen && queued?.kind === 'controlled-stock-funding-remote-result' && !failure)) assertCurrent();
   },
  });
 } catch (error) { const retirement = await retire(); throw Object.assign(Error(/^funding_ssh_[a-z_]+$/.test(error.message) ? error.message : 'funding_ssh_start_refused'), { retirement }); }
}
