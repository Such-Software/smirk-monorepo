import { test } from 'node:test';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { captureArgs, captureSummary, captureFailure, packetShape, loopbackPacket, qualifyNativeEvidence, metadataFilter, bundleDigest, assertPrivatePath, safeNativeFailure, NativePrivacyError, CAPTURE_WATCHDOG, privilegedCaptureArgs } from './native-startup-privacy.mjs';

const names = ['native-http', 'native-tcp6', 'native-udp4', 'native-udp6', 'resolver-dns', 'webkit-dns', 'webkit-check'];
const silent = ['cold-start', 'community-list', 'community-prefill', 'custom-edit', 'use-selection', 'saved-selection-restart', 'locked-restart'];
const good = () => ({ capture: { complete: true, dropped: 0 }, isolation: { freshStore: true, uniqueBundle: true, uniqueWebKitStore: true },
  phases: [...names.map(name => ({ name, packets: 2, unknown: 0, witness: true, unexpected: 0 })), ...silent.map(name => ({ name, packets: 0, unknown: 0, witness: true, unexpected: 0 }))] });

test('capture includes loopback and effective ownership while excluding production names and raw files', () => {
  const args = captureArgs('smpv-a1234567', 'smpc-b1234567');
  assert(args.includes('pktap,all'));
  assert(args[args.indexOf('-Q') + 1].includes("eproc = 'smpv-a1234567'"));
  assert(!args.includes('-w'));
  for (const bad of ['smirk-desktop', "x' or proc = Safari", 'smpv-abcdef01;id', 'smpv-aaaaaaaaaaaaaaaa']) assert.throws(() => metadataFilter(bad, 'smpc-b1234567'));
});

test('transport shaping discards payload and keeps numeric loopback boundaries', () => {
  const packet = packetShape('lo0, proc smpv-a1234567:100, out IP 127.0.0.1.50123 > 127.0.0.1.8080: tcp 77 private-payload');
  assert(packet && loopbackPacket(packet, [8080]));
  assert(!JSON.stringify(packet).includes('private-payload'));
  assert(!loopbackPacket(packet, [50123,8080]));
  const v6 = packetShape('IP6 ::1.4000 > ::1.5000: UDP, length 4');
  assert(v6 && v6.family === 6 && loopbackPacket(v6, [5000]));
  const outside = packetShape('IP 192.0.2.1.1234 > 203.0.113.1.443: tcp 0');
  assert(outside && !loopbackPacket(outside, [443]));
  for (const bad of ['arbitrary private text', 'IP example.com.12 > 127.0.0.1.5: tcp 0', 'IP6 fe80::1%en0.12 > ::1.5: tcp 0', 'IP 127.0.0.1.1 > 127.0.0.1.2: ICMP']) assert.equal(packetShape(bad), null);
});

test('termination requires loss counters and preserves an actionable permission cause', () => {
  assert.equal(captureSummary('3 packets captured\n3 packets received by filter\n0 packets dropped by kernel\n').dropped,0);
  assert.throws(() => captureSummary('0 packets captured\n'));
  assert.throws(() => captureSummary('3 packets captured\n3 packets received by filter\n1 packet dropped by kernel\n'));
  assert.match(captureFailure('sudo: a password is required'), /administrator/);
  assert.match(captureFailure('Operation not permitted'), /denied/);
});

test('silence is admitted only with independent transport, DNS, WebKit and lifecycle witnesses', () => {
  assert.equal(qualifyNativeEvidence(good()).verdict,'qualified_bounded_native_scope');
  for (const name of names) {
    const e=good(); e.phases.find(row=>row.name===name).packets=0;
    assert.throws(()=>qualifyNativeEvidence(e));
  }
  for (const name of silent) {
    const e=good(); e.phases.find(row=>row.name===name).packets=1;
    assert.throws(()=>qualifyNativeEvidence(e));
  }
  for (const name of [...names,...silent]) {
    const e=good(); e.phases.find(row=>row.name===name).witness=false;
    assert.throws(()=>qualifyNativeEvidence(e));
  }
  const incomplete=good(); incomplete.capture.complete=false; assert.throws(()=>qualifyNativeEvidence(incomplete));
  const loss=good(); loss.capture.dropped=1; assert.throws(()=>qualifyNativeEvidence(loss));
  const unknown=good(); unknown.phases[0].unknown=1; assert.throws(()=>qualifyNativeEvidence(unknown));
  const missing=good(); missing.phases=missing.phases.filter(row=>row.name!=='locked-restart'); assert.throws(()=>qualifyNativeEvidence(missing));
  const isolation=good(); isolation.isolation.freshStore=false; assert.throws(()=>qualifyNativeEvidence(isolation));
});


test('bundle identity detects changed content and modes and refuses symlinks', () => {
  const root=mkdtempSync(join(tmpdir(),'smirk-native-bundle-'));
  try {
    writeFileSync(join(root,'binary'),'public candidate',{mode:0o700});
    const first=bundleDigest(root);
    writeFileSync(join(root,'binary'),'changed public candidate');
    assert.notEqual(bundleDigest(root),first);
    const second=bundleDigest(root);chmodSync(join(root,'binary'),0o600);
    assert.notEqual(bundleDigest(root),second);
    symlinkSync(join(root,'binary'),join(root,'alias'));
    assert.throws(()=>bundleDigest(root));
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('private input paths refuse aliases, escapes and writable ancestors', () => {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'smirk-native-input-')));
  try {
    const child=join(root,'case');mkdirSync(child,{mode:0o700});
    const file=join(child,'manifest.json');writeFileSync(file,'{}',{mode:0o600});
    assert.equal(assertPrivatePath(file,root),file);
    assert.throws(()=>assertPrivatePath(root,child));
    symlinkSync(file,join(child,'alias'));
    assert.throws(()=>assertPrivatePath(join(child,'alias'),root));
    chmodSync(child,0o777);assert.throws(()=>assertPrivatePath(file,root));
  } finally { rmSync(root,{recursive:true,force:true}); }
});


test('unexpected parser and filesystem failures never quote decoded values', () => {
  const marker='private-public-test-marker';
  for (const error of [new SyntaxError(marker),new Error(marker),{code:'EACCES',message:marker}]) assert(!safeNativeFailure(error).includes(marker));
  assert.match(safeNativeFailure(new SyntaxError(marker)),/JSON/);
  assert.match(safeNativeFailure({code:'EACCES',message:marker}),/EACCES/);
  assert.match(safeNativeFailure(new NativePrivacyError('Packet capture was denied.')),/denied/);
});


function watchdog(limit, script) {
  return spawn('/usr/bin/perl',['-e',CAPTURE_WATCHDOG,String(limit),process.execPath,'-e',script],{stdio:['ignore','pipe','pipe']});
}
function closed(child) { return new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));}); }

test('the privileged command fixes the recorder path and a bounded watchdog', () => {
  const args=privilegedCaptureArgs('smpv-a1234567','smpc-b1234567');
  assert.equal(args[1],'/usr/bin/perl');
  assert(args.includes('/usr/sbin/tcpdump'));
  assert(args.includes('180'));
  assert(!args.includes('-w'));
});

test('the capture watchdog preserves normal child exit status', {timeout:5000}, async () => {
  const child=watchdog(3,'process.exit(7)');
  assert.equal((await closed(child)).code,7);
});

test('the capture watchdog forwards stop and reaps the child', {timeout:6000}, async () => {
  const child=watchdog(4,"process.on('SIGINT',()=>process.exit(0));console.log('ready');setInterval(()=>{},1000)");
  const result=closed(child);
  await new Promise((resolve,reject)=>{child.once('error',reject);child.stdout.once('data',resolve);});
  child.kill('SIGINT');assert.equal((await result).code,0);
});

test('the capture watchdog forcibly ends an unresponsive child', {timeout:7000}, async () => {
  const child=watchdog(1,"process.on('SIGINT',()=>{});setInterval(()=>{},1000)");
  assert.equal((await closed(child)).code,124);
});


test('the capture watchdog rejects an unbounded duration before child execution', {timeout:5000}, async () => {
  const child=watchdog(181,"console.log('unexpected-execution')");
  let output='',diagnosis='';child.stdout.on('data',data=>{output+=data.toString();});child.stderr.on('data',data=>{diagnosis+=data.toString();});
  assert.equal((await closed(child)).code,125);assert.equal(output,'');assert(diagnosis.trim());
  assert(!captureFailure(diagnosis).includes('unavailable'));
  assert.match(captureFailure('capture_watchdog_fork_failed errno=11'),/errno 11/);
});
