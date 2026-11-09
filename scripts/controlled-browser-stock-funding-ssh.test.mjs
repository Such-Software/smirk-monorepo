import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { startFundingRemote } from './controlled-browser-stock-funding-ssh.mjs';
const file = new URL('./controlled-browser-stock-funding-ssh.mjs', import.meta.url);
const source = await readFile(file, 'utf8');
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
 : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}' : JSON.stringify(value);
const review = { remoteSourceDirectory: '/home/jw/src/controlled-test', remoteReviewPath: '/home/jw/Build/controlled-test/review.json', remoteReviewSha256: 'a'.repeat(64) };
const remoteReview = { profileIdentity: { directory: true, symbolicLink: false, device: '1', inode: '2', birthNs: '3' } };
const sourceCommit = 'b'.repeat(40), purpose = 'original-alice-browser-stock-funding';
const ready = { schema: 1, kind: 'controlled-stock-funding-remote-ready', mode: 'funding', purpose, sourceCommit, reviewSha256: review.remoteReviewSha256,
 extensionId: 'bleihakflfjkkellikdlfjkgbcbmcmil', profileIdentitySha256: createHash('sha256').update(canonical(remoteReview.profileIdentity)).digest('hex'), passwordFrame: 'be32-utf8-password-v1', financialAuthority: false };
const result = { schema: 1, kind: 'controlled-stock-funding-remote-result', mode: 'funding', purpose, sourceCommit, reviewSha256: review.remoteReviewSha256,
 ok: false, cause: 'fixture_finished', reports: [], retirement: { schema: 1, kind: 'retained-funding-browser-not-started', browserAttempted: false, terminal: true }, settlementVerified: false, financialAuthority: false };
const request = id => ({ schema: 1, kind: 'funding-bridge-request', id, request: canonical({ schema: 1, operation: 'admit', payload: { fixture: true } }) });
const line = value => JSON.stringify(canonical(value) + '\n');
const prelude = `const {createInterface}=require('node:readline'); const keep=setInterval(()=>{},1000); const lines=createInterface({input:process.stdin});process.stdin.on('end',()=>{clearInterval(keep);});`;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function fixture(body, delayedWrite = false, delayedDrain = false, delayedGroupGone = false, deniedProbe = false) {
 const delayedDataMarker=delayedGroupGone==='late-tail'?'extra':'controlled-stock-funding-remote-result';
 const token = 'fundingSshFixture' + randomUUID().replaceAll('-', ''); let call;
 globalThis[token] = (command, args, options, child) => { call = { command, args, options, child }; return call; };
 // Test-only launch substitution. All transport/parser/lifetime/retirement bodies and the
 // actual owned-group observer remain the production source, with a real disposable child.
 let code = source.replace("import { spawn } from 'node:child_process';", `import {spawn as actualSpawn} from 'node:child_process';\nconst spawn=(command,args,options)=>{const child=actualSpawn(process.execPath,['-e',${JSON.stringify(prelude + body)}],options);const observed=globalThis[${JSON.stringify(token)}](command,args,options,child);${delayedWrite ? "const write=child.stdin.write.bind(child.stdin);child.stdin.write=(raw,callback)=>write(raw,error=>setTimeout(()=>callback(error),250));" : ""}${delayedDrain ? "const emit=child.stdout.emit.bind(child.stdout);child.stdout.emit=(event,...args)=>{if(event===\"data\"||event===\"end\"){setTimeout(()=>emit(event,...args),400);return true;}return emit(event,...args);};const childEmit=child.emit.bind(child);child.emit=(event,...args)=>{if(event===\"close\"){setTimeout(()=>childEmit(event,...args),420);return true;}return childEmit(event,...args);};" : ""}${delayedGroupGone ? "const streamEmit=child.stdout.emit.bind(child.stdout);child.stdout.emit=(event,...args)=>{if(event==='end'||event==='data'&&args[0].toString().includes("+JSON.stringify(delayedDataMarker)+")){setTimeout(()=>streamEmit(event,...args),500);return true;}return streamEmit(event,...args);};const emit=child.emit.bind(child);child.emit=(event,...args)=>{if(event==='exit'||event==='close'){if(event==='exit')observed.actualExitObserved=true;setTimeout(()=>{if(event==='exit')observed.exitDelivered=true;emit(event,...args);},900);return true;}return emit(event,...args);};" : ""}return child;};`);
 code = code.replace(/from '(\.\.\/[^']+)'/g, (_, path) => 'from ' + JSON.stringify(pathToFileURL(resolve(dirname(fileURLToPath(file)), path)).href));
 if(deniedProbe)code=code.replace('process.kill(-child.pid, 0); return true;',`if(globalThis[${JSON.stringify(token)}].denyProbe){globalThis[${JSON.stringify(token)}].denyProbe=false;throw Object.assign(Error('synthetic permission refusal'),{code:'EPERM'});}process.kill(-child.pid, 0); return true;`);
 code += '\nexport {launch,canonical};';
 const module = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
 return { module, denyProbe(){globalThis[token].denyProbe=true;}, get call() { return call; }, close() { delete globalThis[token]; } };
}
const input = extra => ({ review, sourceCommit, remoteReview, ...extra });
async function waitAbort(signal) {
 if (signal.aborted) return;
 await Promise.race([new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })), delay(3000).then(() => { throw Error('fixture abort missing'); })]);
}
function absent(pid) { assert.throws(() => process.kill(-pid, 0), error => error.code === 'ESRCH'); }

test('malformed public binding refuses before the real fixed SSH spawn', async () => {
 for (const patch of [{ remoteSourceDirectory: '/tmp/other' }, { remoteSourceDirectory: '/home/jw/src/.' }, { remoteSourceDirectory: '/home/jw/src/..' }, { remoteReviewPath: '/home/jw/Build/x/../x/review.json' }, { remoteReviewPath: '/home/jw/Build/x/review.json;echo' }, { remoteReviewSha256: 'wrong' }])
  await assert.rejects(startFundingRemote(input({ review: { ...review, ...patch } })), /funding_ssh_/);
 await assert.rejects(startFundingRemote(input({ signal: AbortSignal.abort() })), /funding_ssh_canceled/);
});

test('fixed command, literal arguments and clean environment precede actual public exchange', async () => {
 const f = await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>process.stdout.write(${line(request(1))}),50);lines.on('line',raw=>{const r=JSON.parse(raw);if(r.id!==1||r.kind!=='funding-bridge-reply')process.exit(9);process.stdout.write(${line(result)});clearInterval(keep);lines.close();process.stdin.destroy();});`);
 let owner; const old = process.env.BW_SESSION; process.env.BW_SESSION = 'synthetic-never-forward';
 try {
  owner = await f.module.startFundingRemote(input());
  assert.equal(f.call.command, '/usr/bin/ssh'); assert.equal(f.call.options.detached, true);
  assert.equal(f.call.args.at(-2), 'jw@10.42.3.10');
  assert.ok(f.call.args.includes('-oStrictHostKeyChecking=yes')); assert.ok(f.call.args.includes('-oClearAllForwardings=yes')); assert.ok(f.call.args.includes('-oControlPath=none'));
  assert.match(f.call.args.at(-1), /'--run' '--review' '\/home\/jw\/Build\/controlled-test\/review.json'/);
  assert.equal(f.call.options.env.BW_SESSION, undefined); assert.equal(f.call.options.env.NODE_OPTIONS, undefined); assert.equal(f.call.options.env.PATH, '/usr/bin:/bin');
  assert.equal(owner.ready.financialAuthority, false); owner.assertCurrent();
  const row = await owner.next(Date.now() + 3000); assert.deepEqual(row, request(1));
  await assert.rejects(owner.reply(2, { ok: true, value: null }), /reply_identity/);
  await owner.reply(1, { ok: true, value: { accepted: true } });
  assert.deepEqual(await owner.next(Date.now() + 3000), result);
  const retired = await owner.retire(); assert.equal(retired.normalExit, true); assert.equal(retired.terminal, true); assert.equal(retired.remoteRetirementVerified, false); absent(f.call.child.pid);
 } finally { if (old === undefined) delete process.env.BW_SESSION; else process.env.BW_SESSION = old; if (owner) await owner.retire(); f.close(); }
});

test('quiet child exit after READY aborts the consumer before any private work', async () => {
 const f = await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>process.exit(0),60);`); let owner;
 try { owner = await f.module.startFundingRemote(input()); await waitAbort(owner.signal); assert.throws(owner.assertCurrent); const r = await owner.retire(); assert.equal(r.terminal, true, JSON.stringify(r)); absent(f.call.child.pid); }
 finally { if (owner) await owner.retire(); f.close(); }
});

test('caller cancellation closes public stdin and retires the actual owned group', async () => {
 const f = await fixture(`process.stdout.write(${line(ready)});`), controller = new AbortController(); let owner;
 try { owner = await f.module.startFundingRemote(input({ signal: controller.signal })); controller.abort(); await waitAbort(owner.signal); const r = await owner.retire(); assert.equal(r.terminal, true); assert.equal(r.remoteRetirementVerified, false); absent(f.call.child.pid); }
 finally { if (owner) await owner.retire(); f.close(); }
});

test('duplicate JSON keys and wrong source never produce READY', async () => {
 for (const output of ['{"schema":1,"schema":1}\n', canonical({ ...ready, sourceCommit: 'c'.repeat(40) }) + '\n']) {
  const f = await fixture(`process.stdout.write(${JSON.stringify(output)});`);
  try { await assert.rejects(f.module.startFundingRemote(input()), error => { assert.equal(error.retirement.terminal, true); return /funding_ssh_/.test(error.message); }); absent(f.call.child.pid); }
  finally { f.close(); }
 }
});

test('early duplicate frames and oversized unterminated output refuse with actual cleanup', async () => {
 for (const body of [`process.stdout.write(${line(ready)}+${line(ready)});`, `process.stdout.write('x'.repeat(5*1024*1024));`]) {
  const f = await fixture(body);
  try { await assert.rejects(f.module.startFundingRemote(input()), error => error.retirement.terminal && /funding_ssh_/.test(error.message)); absent(f.call.child.pid); }
  finally { f.close(); }
 }
});

test('one inflight ID and bounded request vocabulary are enforced', async () => {
 for (const second of [request(2), { ...request(1), request: canonical({ schema: 1, operation: 'arbitrary_rpc', payload: {} }) }]) {
  const f = await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>process.stdout.write(${line(second)}),60);`); let owner;
  try { owner = await f.module.startFundingRemote(input()); await assert.rejects(owner.next(Date.now() + 3000), /funding_ssh_/); assert.equal((await owner.retire()).terminal, true); absent(f.call.child.pid); }
  finally { if (owner) await owner.retire(); f.close(); }
 }
});

test('actual descendant keeps the group present after its direct child exits', async () => {
 const f = await fixture(`require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});process.stdout.write(${line(ready)});setTimeout(()=>process.exit(0),60);`); let owner;
 try { owner = await f.module.startFundingRemote(input()); await waitAbort(owner.signal); const r = await owner.retire(); assert.equal(r.directChildTerminal, true); assert.ok(r.signals.includes('SIGTERM')); assert.equal(r.normalExit, false); assert.equal(r.terminal, true, JSON.stringify(r)); absent(f.call.child.pid); }
 finally { if (owner) await owner.retire(); f.close(); }
});

test('canonical serializer refuses accessors without invoking them', async () => {
 const f = await fixture(''); let calls = 0;
 try { assert.throws(() => f.module.canonical({ get value() { calls++; return 'private'; } }), /accessor/); assert.equal(calls, 0); }
 finally { f.close(); }
});

test('stdout EOF, stderr overflow and expired public read retire without a result', async () => {
 for (const body of ["process.stdout.end();", "process.stderr.write('x'.repeat(17000));", '']) {
  const f = await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>{${body}},60);`); let owner;
  try { owner = await f.module.startFundingRemote(input()); await assert.rejects(owner.next(Date.now() + 150), /funding_ssh_/); assert.equal((await owner.retire()).terminal, true); absent(f.call.child.pid); }
  finally { if (owner) await owner.retire(); f.close(); }
 }
});

test('a typed result followed by extra output is never accepted as success', async () => {
 const f = await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>process.stdout.write(${line(result)}+'extra'),60);`); let owner;
 try { owner = await f.module.startFundingRemote(input()); await assert.rejects(owner.next(Date.now() + 3000), /funding_ssh_/); assert.equal((await owner.retire()).terminal, true); }
 finally { if (owner) await owner.retire(); f.close(); }
});

test('a second queued request cannot cross the one-reply barrier', async () => {
 const f = await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>process.stdout.write(${line(request(1))}),60);setTimeout(()=>process.stdout.write(${line(request(2))}),120);`); let owner;
 try { owner = await f.module.startFundingRemote(input()); assert.equal((await owner.next(Date.now() + 3000)).id, 1); await waitAbort(owner.signal); await assert.rejects(owner.reply(1, { ok: true, value: null })); assert.equal((await owner.retire()).terminal, true); }
 finally { if (owner) await owner.retire(); f.close(); }
});


test('the actual final ACK may complete after a valid queued RESULT and child exit', async () => {
 const f = await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>process.stdout.write(${line(request(1))}),50);lines.on('line',()=>{process.stdout.write(${line(result)},()=>process.exit(0));});`, true); let owner;
 try {
  owner = await f.module.startFundingRemote(input()); await owner.next(Date.now() + 3000);
  await owner.reply(1, { ok: true, value: null }); assert.equal(owner.signal.aborted, true);
  assert.deepEqual(await owner.next(Date.now() + 3000), result);
  const retired = await owner.retire(); assert.equal(retired.exitCode, 0); assert.equal(retired.exitSignal, null); assert.equal(retired.groupKnown, true); assert.equal(retired.normalExit, true); assert.equal(retired.terminal, true); absent(f.call.child.pid);
 } finally { if (owner) await owner.retire(); f.close(); }
});


test('late ACK still refuses extra output following the final RESULT', async () => {
 const f = await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>process.stdout.write(${line(request(1))}),50);lines.on('line',()=>{process.stdout.write(${line(result)}+'extra',()=>process.exit(0));});`, true); let owner;
 try { owner = await f.module.startFundingRemote(input()); await owner.next(Date.now() + 3000); await assert.rejects(owner.reply(1, { ok: true, value: null }), /funding_ssh_/); assert.equal((await owner.retire()).terminal, true); }
 finally { if (owner) await owner.retire(); f.close(); }
});


test('exit revokes private currentness while final stdout drains before close', async () => {
 const f = await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>process.stdout.write(${line(request(1))}),50);lines.on('line',()=>{process.stdout.write(${line(result)},()=>process.exit(0));});`, true, true); let owner;
 try {
  owner = await f.module.startFundingRemote(input()); await owner.next(Date.now() + 3000);
  const write = owner.reply(1, { ok: true, value: null }); await waitAbort(owner.signal); assert.throws(owner.assertCurrent);
  await write; assert.deepEqual(await owner.next(Date.now() + 3000), result);
  const retired = await owner.retire(); assert.equal(retired.exitCode, 0); assert.equal(retired.groupKnown, true); assert.equal(retired.normalExit, true); absent(f.call.child.pid);
 } finally { if (owner) await owner.retire(); f.close(); }
});


test('an exited child with a stdout-inheriting descendant has a global drain bound', async () => {
 const f = await fixture(`require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore',1,2]});process.stdout.write(${line(ready)});setTimeout(()=>process.exit(0),60);`); let owner;
 try {
  owner = await f.module.startFundingRemote(input()); const began = performance.now();
  await assert.rejects(owner.next(Date.now() + 80 * 60 * 1000), /final_drain_timeout/);
  const retired = await owner.retire(); assert.ok(performance.now() - began < 8000); assert.equal(retired.terminal, true); assert.equal(retired.normalExit, false); assert.ok(retired.signals.includes('SIGTERM')); absent(f.call.child.pid);
 } finally { if (owner) await owner.retire(); f.close(); }
});


for (const mode of ['result','missing','trailing']) test('OS group absence before delayed exit callbacks drains '+mode+' without granting private currentness', async () => {
 const output=mode==='missing'?'':canonical(result)+(mode==='trailing'?'\nextra':'\n');
 const f=await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>process.stdout.write(${line(request(1))}),50);lines.on('line',()=>{process.stdout.write(${JSON.stringify(output)},()=>process.exit(0));});`,false,false,true);let owner;
 try {
  owner=await f.module.startFundingRemote(input());await owner.next(Date.now()+3000);
  const write=owner.reply(1,{ok:true,value:null});void write.catch(()=>{});
  await waitAbort(owner.signal);assert.equal(f.call.actualExitObserved,true);assert.notEqual(f.call.exitDelivered,true);absent(f.call.child.pid);assert.throws(owner.assertCurrent);
  if(mode==='result'){await write;assert.deepEqual(await owner.next(Date.now()+3000),result);}
  else {await assert.rejects(async()=>{await write;await owner.next(Date.now()+3000);},/funding_ssh_/);}
  const retired=await owner.retire();assert.equal(retired.protocolClean,mode==='result');if(mode==='result')assert.equal(retired.protocolCause,null);else assert.match(retired.protocolCause,/^funding_ssh_[a-z_]+$/);assert.equal(f.call.exitDelivered,true);assert.equal(retired.directChildTerminal,true);assert.equal(retired.groupKnown,true);assert.equal(retired.groupAbsent,true);assert.equal(retired.exitCode,0);assert.equal(retired.exitSignal,null);assert.deepEqual(retired.signals,[]);absent(f.call.child.pid);
 }finally{if(owner)await owner.retire();f.close();}
});


test('trailing stdout after consumed RESULT remains an explicit protocol refusal in retirement',async()=>{
 const f=await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>{process.stdout.write(${line(result)});setTimeout(()=>process.stdout.write('extra',()=>process.exit(0)),100);},50);`,false,false,'late-tail');let owner;
 try{
  owner=await f.module.startFundingRemote(input());assert.deepEqual(await owner.next(Date.now()+3000),result);
  const retired=await owner.retire();assert.equal(retired.directChildTerminal,true);assert.equal(retired.groupAbsent,true);assert.equal(retired.exitCode,0);assert.deepEqual(retired.signals,[]);
  assert.equal(retired.protocolClean,false);assert.equal(retired.protocolCause,'funding_ssh_trailing_output');absent(f.call.child.pid);
 }finally{if(owner)await owner.retire();f.close();}
});

test('a bound final RESULT revokes private work before actual exit and cannot admit another request',async()=>{
 const f=await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>{process.stdout.write(${line(result)});setTimeout(()=>process.stdout.write(${line(request(1))}),100);},50);`);let owner;
 try{
  owner=await f.module.startFundingRemote(input());assert.deepEqual(await owner.next(Date.now()+3000),result);
  assert.equal(owner.signal.aborted,true);assert.equal(f.call.child.exitCode,null);process.kill(-f.call.child.pid,0);assert.throws(owner.assertCurrent);
  await assert.rejects(owner.reply(1,{ok:true,value:null}));
  await assert.rejects(owner.next(Date.now()+3000),/funding_ssh_/);
  const retired=await owner.retire();assert.equal(retired.protocolClean,false);assert.equal(retired.protocolCause,'funding_ssh_trailing_output');absent(f.call.child.pid);
 }finally{if(owner)await owner.retire();f.close();}
});
test('a final RESULT cannot leave a live child or inherited stream beyond the fixed drain',async()=>{
 const f=await fixture(`setInterval(()=>{},1000);process.stdout.write(${line(ready)});setTimeout(()=>process.stdout.write(${line(result)}),50);`);let owner;
 try{
  owner=await f.module.startFundingRemote(input());assert.deepEqual(await owner.next(Date.now()+3000),result);const began=performance.now();
  assert.equal(owner.signal.aborted,true);assert.throws(owner.assertCurrent);
  await assert.rejects(owner.next(Date.now()+80*60*1000),/final_drain_timeout/);
  const retired=await owner.retire();assert.ok(performance.now()-began<8000);assert.equal(retired.protocolClean,false);assert.equal(retired.normalExit,false);assert.ok(retired.signals.includes('SIGTERM'));absent(f.call.child.pid);
 }finally{if(owner)await owner.retire();f.close();}
});

test('a modeled permission refusal before final RESULT permanently poisons actual group ownership',async()=>{
 const f=await fixture(`process.stdout.write(${line(ready)});setTimeout(()=>process.exit(0),400);`,false,false,false,true);let owner;
 try{
  owner=await f.module.startFundingRemote(input());f.denyProbe();await waitAbort(owner.signal);assert.throws(owner.assertCurrent);
  const retired=await owner.retire();assert.equal(retired.directChildTerminal,true);assert.equal(retired.groupKnown,false);assert.equal(retired.terminal,false);assert.equal(retired.protocolClean,false);absent(f.call.child.pid);
 }finally{if(owner)await owner.retire();f.close();}
});
