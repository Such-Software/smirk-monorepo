import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

export const OBSERVER_SCOPE = 'macOS PKTAP across all interfaces; exact test process and effective-process names; packet summaries only; no payload or raw capture retained';
export const BINARY_NAME = /^smpv-[a-f0-9]{8}$/;
export const CANARY_NAME = /^smpc-[a-f0-9]{8}$/;

/** Messages use fixed diagnoses or validated public identifiers. */
export class NativePrivacyError extends Error {}
export function safeNativeFailure(error) {
  if (error instanceof NativePrivacyError) return error.message;
  if (error instanceof SyntaxError) return 'Qualification JSON is malformed; decoded values are withheld.';
  if (['ENOENT','EACCES','EPERM','EADDRINUSE','ENOSPC','ETIMEDOUT'].includes(error?.code)) return 'Native qualification failed with OS error '+error.code+'.';
  return 'Native qualification failed with an unclassified error; values are withheld and evidence remains unknown.';
}

export function metadataFilter(binary, canary) {
  if (!BINARY_NAME.test(binary) || !CANARY_NAME.test(canary)) throw new NativePrivacyError('Capture requires unique qualification process names.');
  return `(proc = '${binary}' or eproc = '${binary}' or proc = '${canary}' or eproc = '${canary}')`;
}

export function captureArgs(binary, canary) {
  return ['-i', 'pktap,all', '--immediate-mode', '-p', '-n', '-n', '-q', '-l', '-t', '-k', 'INPD', '-Q', metadataFilter(binary, canary)];
}

/** The elevated watchdog has a fixed maximum and forwards ordinary stop signals. */
export const CAPTURE_WATCHDOG = String.raw`
use Time::HiRes qw(clock_gettime CLOCK_MONOTONIC);
use Errno qw(EINTR);
my $limit = shift @ARGV;
unless (defined($limit) && $limit =~ /^\d+$/ && $limit >= 1 && $limit <= 180 && @ARGV) { print STDERR "capture_watchdog_invalid_duration: require 1..180 seconds and a recorder\n"; exit 125; }
$SIG{CHLD} = 'DEFAULT';
my $child = fork();
unless (defined($child)) { my $code = 0 + $!; print STDERR "capture_watchdog_fork_failed errno=$code\n"; exit 125; }
if (!$child) { exec @ARGV; my $code = 0 + $!; print STDERR "capture_watchdog_exec_failed errno=$code\n"; exit 127; }
my $deadline = clock_gettime(CLOCK_MONOTONIC) + $limit;
my ($stopping, $expired, $requested) = (0, 0, 0);
$SIG{INT} = sub { $requested = 1; };
$SIG{TERM} = sub { $requested = 1; };
while (1) {
  my $found = waitpid($child, 1);
  if ($found == $child) {
    my $status = $?;
    exit($expired ? 124 : ($status & 127 ? 128 + ($status & 127) : $status >> 8));
  }
  if ($found < 0) { next if $! == EINTR; my $code = 0 + $!; print STDERR "capture_watchdog_wait_failed errno=$code\n"; exit 125; }
  # The unreaped child still owns its PID. Signal handlers never signal a PID.
  if ($requested && !$stopping) {
    $stopping = 1; $deadline = clock_gettime(CLOCK_MONOTONIC) + 2; kill 'INT', $child;
  }
  if (clock_gettime(CLOCK_MONOTONIC) >= $deadline) {
    if ($stopping) { kill 'KILL', $child; waitpid($child, 0); exit 124; }
    $expired = 1; $stopping = 1;
    $deadline = clock_gettime(CLOCK_MONOTONIC) + 2; kill 'INT', $child;
  }
  select undef, undef, undef, 0.05;
}
`;
export function privilegedCaptureArgs(binary, canary) {
  return ['-n', '/usr/bin/perl', '-e', CAPTURE_WATCHDOG, '180', '/usr/sbin/tcpdump', ...captureArgs(binary, canary)];
}

export const sha256 = data => createHash('sha256').update(data).digest('hex');

/** Hash bundle content and file modes without following a symlink. */
export function bundleDigest(root) {
  const entries = [];
  const visit = dir => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name), stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new NativePrivacyError('Qualification bundle contains an unreviewed symlink.');
      if (stat.isDirectory()) visit(path);
      else if (stat.isFile()) entries.push([relative(root, path), stat.mode & 0o777, sha256(readFileSync(path))]);
      else throw new NativePrivacyError('Qualification bundle contains an unsupported file type.');
    }
  };
  visit(root);
  if (entries.length === 0) throw new NativePrivacyError('Qualification bundle is empty.');
  return sha256(JSON.stringify(entries));
}

export function assertPrivatePath(path, root) {
  const actual = realpathSync(path), base = realpathSync(root);
  if (actual !== resolve(path) || !actual.startsWith(base + sep)) throw new NativePrivacyError('Qualification path must be a real descendant of its private run directory.');
  let part = actual;
  while (part.startsWith(base)) {
    const stat = lstatSync(part);
    if (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0) throw new NativePrivacyError('Qualification path has foreign ownership or writable access.');
    if (part === base) break;
    part = resolve(part, '..');
  }
  return actual;
}

function endpoint(raw, family) {
  const split = raw.lastIndexOf('.');
  if (split < 0) return null;
  const address = raw.slice(0, split), port = Number(raw.slice(split + 1));
  if (!/^\d+$/.test(raw.slice(split + 1)) || !Number.isInteger(port) || port < 0 || port > 65535) return null;
  if (family === 4 && !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address)) return null;
  if (family === 6 && !/^[a-fA-F0-9:%]+$/.test(address)) return null;
  return { address, port, loopback: family === 4 ? /^127\./.test(address) : address === '::1' };
}

/** Parse only numerical transport endpoints. Payload and metadata text are discarded. */
export function packetShape(line) {
  if (typeof line !== 'string' || line.length > 32768) return null;
  const match = line.match(/(?:^|\s)(IP6?)\s+(\S+)\s+>\s+(\S+):\s+(.*)$/);
  if (!match) return null;
  const family = match[1] === 'IP6' ? 6 : 4;
  const from = endpoint(match[2], family), to = endpoint(match[3], family);
  if (!from || !to) return null;
  const transport = /^tcp\b|^Flags\s/i.test(match[4]) ? 'tcp' : /^udp\b/i.test(match[4]) ? 'udp' : null;
  if (!transport) return null;
  return { family, transport, from, to };
}

export function captureSummary(stderr) {
  const captured = stderr.match(/(?:^|\n)(\d+) packets? captured(?:\r?\n|$)/);
  const received = stderr.match(/(?:^|\n)(\d+) packets? received by filter(?:\r?\n|$)/);
  const dropped = stderr.match(/(?:^|\n)(\d+) packets? dropped by kernel(?:\r?\n|$)/);
  if (!captured || !received || !dropped) throw new NativePrivacyError('Packet capture did not report a complete termination summary.');
  const result = { captured: Number(captured[1]), received: Number(received[1]), dropped: Number(dropped[1]) };
  if (!Object.values(result).every(Number.isSafeInteger) || result.dropped !== 0) throw new NativePrivacyError('Packet capture dropped packets or returned invalid counters.');
  return result;
}

export function captureFailure(stderr) {
  if (/capture_watchdog_invalid_duration/.test(stderr)) return 'The capture watchdog refused a duration outside its fixed bound or a missing recorder.';
  const watchdog = stderr.match(/capture_watchdog_(fork|exec|wait)_failed errno=(\d+)/);
  if (watchdog) return 'Capture watchdog '+watchdog[1]+' failed with OS errno '+watchdog[2]+'.';
  if (/a password is required|no tty present|a terminal is required/i.test(stderr)) return 'macOS packet capture requires administrator authorization in the launching terminal.';
  if (/permission denied|operation not permitted|you do not have permission/i.test(stderr)) return 'macOS denied access to the packet capture device.';
  if (/syntax error|invalid.*filter|unknown.*filter/i.test(stderr)) return 'The installed packet recorder rejected the process metadata filter.';
  return 'Packet capture failed before complete, attributable evidence was available.';
}

export function loopbackPacket(packet, ports) {
  return packet && packet.from.loopback && packet.to.loopback
    && ports.includes(packet.from.port) !== ports.includes(packet.to.port);
}

/** Refuse empty or incomplete evidence, including a silent positive control. */
export function qualifyNativeEvidence(evidence) {
  if (!evidence.capture || evidence.capture.dropped !== 0 || evidence.capture.complete !== true) throw new NativePrivacyError('Packet capture was not completed without loss.');
  for (const name of ['native-http', 'native-tcp6', 'native-udp4', 'native-udp6', 'resolver-dns', 'webkit-dns', 'webkit-check']) {
    const phase = evidence.phases.find(row => row.name === name);
    if (!phase || phase.packets < 1 || phase.unknown !== 0 || !phase.witness || phase.unexpected !== 0) throw new NativePrivacyError('Positive control was not observed: ' + name);
  }
  for (const name of ['cold-start', 'community-list', 'community-prefill', 'custom-edit', 'use-selection', 'saved-selection-restart', 'locked-restart']) {
    const phase = evidence.phases.find(row => row.name === name);
    if (!phase || !phase.witness || phase.packets !== 0 || phase.unknown !== 0 || phase.unexpected !== 0) throw new NativePrivacyError('Startup phase did not establish network silence: ' + name);
  }
  if (!evidence.isolation?.freshStore || !evidence.isolation?.uniqueBundle || !evidence.isolation?.uniqueWebKitStore) throw new NativePrivacyError('Native profile isolation is unproven.');
  return { verdict: 'qualified_bounded_native_scope', scope: OBSERVER_SCOPE };
}
