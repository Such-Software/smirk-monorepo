import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createConnection } from 'node:net';
import { once } from 'node:events';

function readOwned(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== 1000 || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600
        || info.size <= 0 || info.size > limit) throw Error('p8-machine-runner-owned-record');
    const bytes = readFileSync(fd);
    const after = fstatSync(fd);
    if (bytes.length !== info.size || info.size !== after.size || info.ctimeMs !== after.ctimeMs) {
      throw Error('p8-machine-runner-record-changed');
    }
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function assertLiveParent(dir, scope) {
  const {case32,pairId,reviewPath,reviewSha256,sourceDirectory} = scope;
  const launch = JSON.parse(readOwned(dir + '/parent-launch.json',4096));
  const review = readOwned(reviewPath,262144);
  if (launch.schema !== 1 || launch.purpose !== 'private-chrome-p8-two-pair-reverse-requester'
      || launch.case32 !== case32 || launch.pairId !== pairId || launch.reviewPath !== reviewPath
      || launch.reviewSha256 !== reviewSha256 || launch.phaseAComplete !== true
      || createHash('sha256').update(review).digest('hex') !== reviewSha256) throw Error('p8-machine-runner-launch');

  const parent = launch.parent;
  const python = '/usr/bin/python3';
  if (!Number.isSafeInteger(parent?.pid) || parent.pid <= 1 || parent.image !== realpathSync(python)) {
    throw Error('p8-machine-runner-parent');
  }
  const proc = '/proc/' + parent.pid;
  const argv = [python,'-I','-B',sourceDirectory+'/scripts/native-p8-alice-controller.py','--run-machine',
    '--review',reviewPath,'--expect-review',reviewSha256,'--pair',pairId];
  const info = readFileSync(proc + '/stat','ascii');
  const fields = info.slice(info.lastIndexOf(')') + 2).trim().split(/ +/);
  if (lstatSync(proc).uid !== 1000 || readlinkSync(proc + '/exe') !== parent.image
      || ['Z','X'].includes(fields[0]) || Number(fields[19]) !== parent.startTicks
      || !readFileSync(proc + '/cmdline').equals(Buffer.from(argv.join('\0')+'\0'))) {
    throw Error('p8-machine-runner-parent-changed');
  }
}

// The native broker admits this file only after exact, signed case scope is appended.
export async function runAliceMachineRelay(scope) {
  const {pairId,case32,reviewPath,reviewSha256,socketPath,sourceDirectory} = scope;
  const {argv,stdin} = process;
  const mode = argv[2];
  const parent = '/home/jw/Build/smirk-p8-deb-20261121/';
  const socketName = pairId === 'ltc-wow' ? '/password-parent-ltc-wow/machine.sock' :
    pairId === 'btc-xmr' ? '/password-parent-btc-xmr/machine.sock' : null;
  if (process.platform !== 'linux' || process.getuid() !== 1000 || process.geteuid() !== 1000
      || argv.length !== 3 || !['--check','--run'].includes(mode)
      || socketName === null || !/^[0-9a-f]{64}$/.test(case32) || !/^[0-9a-f]{64}$/.test(reviewSha256)
      || typeof reviewPath !== 'string' || !/^\/home\/jw\/Build\/[a-zA-Z0-9._/-]+\.json$/.test(reviewPath)
      || typeof sourceDirectory !== 'string' || !/^\/home\/jw\/src\/[a-zA-Z0-9._/-]+$/.test(sourceDirectory)
      || typeof socketPath !== 'string' || !socketPath.startsWith(parent) || !socketPath.endsWith(socketName)
      || Buffer.byteLength(socketPath) >= 108) throw Error('p8-machine-runner-scope');
  const dir = socketPath.slice(0,-'/machine.sock'.length);
  if (reviewPath.slice(0,reviewPath.lastIndexOf('/')) !== dir.slice(0,dir.lastIndexOf('/'))
      || realpathSync(sourceDirectory) !== sourceDirectory || realpathSync(reviewPath) !== reviewPath) {
    throw Error('p8-machine-runner-path');
  }
  const dirNode = lstatSync(dir);
  const socketNode = lstatSync(socketPath);
  if (realpathSync(dir) !== dir || !dirNode.isDirectory() || dirNode.uid !== 1000 || (dirNode.mode & 0o7777) !== 0o700
      || !socketNode.isSocket() || socketNode.uid !== 1000 || (socketNode.mode & 0o7777) !== 0o600) {
    throw Error('p8-machine-runner-endpoint');
  }
  assertLiveParent(dir, scope);
  const current = lstatSync(socketPath);
  if (current.ino !== socketNode.ino || current.dev !== socketNode.dev || current.ctimeMs !== socketNode.ctimeMs) {
    throw Error('p8-machine-runner-endpoint-changed');
  }
  if (mode === '--check') return;
  const socket = createConnection(socketPath);
  const timeout = setTimeout(() => socket.destroy(Error('p8-machine-runner-timeout')), 10000);
  const frame = Buffer.alloc(68);
  let length = 0;
  try {
    const expected = Buffer.from(JSON.stringify({case32,pairId,phase:'machine-ready',reviewSha256,schema:1})+'\n');
    let offset = 0;
    // The listener sends one exact line and leaves its write half open until EOF.
    for await (const chunk of socket.iterator({destroyOnReturn:false})) {
      if (offset + chunk.length > expected.length || !chunk.equals(expected.subarray(offset,offset+chunk.length))) {
        throw Error('p8-machine-runner-binding');
      }
      offset += chunk.length;
      if (offset === expected.length) break;
    }
    if (offset !== expected.length) throw Error('p8-machine-runner-ready-eof');
    for await (const bytes of stdin) {
      try {
        if (length + bytes.length > frame.length) throw Error('p8-machine-runner-frame-bound');
        bytes.copy(frame,length);
        length += bytes.length;
      } finally {
        bytes.fill(0);
      }
    }
    if (length !== frame.length || frame.readUInt32BE(0) !== 64
        || !frame.subarray(4).every(byte => (byte >= 48 && byte <= 57) || (byte >= 65 && byte <= 90)
          || (byte >= 97 && byte <= 122) || byte === 45 || byte === 95)) throw Error('p8-machine-runner-frame');
    const closed = once(socket,'close');
    socket.end(frame);
    await closed;
  } finally {
    clearTimeout(timeout);
    frame.fill(0);
    socket.destroy();
  }
}
