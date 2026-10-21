/** Observe only groups created by our detached child and their descendants. */
import { execFileSync } from 'node:child_process';
import { FundlessRefusal } from './fundless-error.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function selectedPids(option, ids) {
  if (!ids.length) return [];
  try {
    return execFileSync('/usr/bin/pgrep', [option, ids.join(',')], {
      encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' },
    }).trim().split(/\s+/).filter(Boolean).map(value => {
      if (!/^\d+$/.test(value)) throw new FundlessRefusal('Private child lookup returned an unknown shape.');
      return Number(value);
    });
  } catch (error) {
    if (error.status === 1) return [];
    if (error instanceof FundlessRefusal) throw error;
    throw new FundlessRefusal('Private child/group lookup failed; process arguments and output were withheld.');
  }
}

function exists(group) {
  try { process.kill(-group, 0); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    // Darwin can transiently refuse signalling a dying group. Keep its intent
    // and wait for ESRCH; EPERM is never evidence that cleanup completed.
    if (error.code === 'EPERM') return true;
    throw new FundlessRefusal('An owned fixture group could not be checked.');
  }
}

export function ownedProcesses(pid) {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) throw new FundlessRefusal('A newly detached fixture child is required.');
  const groups = new Set(exists(pid) ? [pid] : []);
  const discover = () => {
    // Retire extinct groups permanently, before their numeric IDs can be reused.
    for (const group of groups) if (!exists(group)) groups.delete(group);
    let result = [];
    let added;
    do {
      added = false; result = [];
      for (const group of groups) {
        for (const child of selectedPids('-g', [group])) result.push({ pid: child, pgid: group });
      }
      const members = result.map(item => item.pid);
      // A detached child leads a new group whose ID equals its PID. Ordinary
      // children remain in an already-owned group and are seen above.
      for (const child of selectedPids('-P', members)) {
        if (!members.includes(child) && !groups.has(child) && selectedPids('-g', [child]).includes(child)) {
          groups.add(child); added = true;
        }
      }
      if (groups.size > 256 || result.length > 2048) throw new FundlessRefusal('Private descendant tracking exceeded its bounded process budget.');
    } while (added);
    return result;
  };
  const signal = value => {
    discover();
    let failure;
    for (const group of groups) {
      try { process.kill(-group, value); }
      catch (error) {
        if (error.code !== 'ESRCH') {
          const refusal = new FundlessRefusal(`An owned fixture group could not be signalled (${['EPERM', 'EACCES', 'EINVAL'].includes(error.code) ? error.code : 'unknown errno'}).`);
          refusal.ownedGroup = group;
          failure = refusal;
        }
      }
    }
    return failure;
  };
  const drain = async duration => {
    const until = Date.now() + duration;
    do { discover(); if (!groups.size) return true; await sleep(25); } while (Date.now() < until);
    return false;
  };
  return {
    discover,
    async terminate(graceMs = 1000) {
      // Hold group intent after leader exit, including Chromium's own groups.
      let failure = signal('SIGTERM');
      if (await drain(graceMs)) return;
      failure = signal('SIGKILL') ?? failure;
      if (!await drain(5000)) throw failure ?? new FundlessRefusal('Owned fixture descendants remain after SIGKILL; private files must be retained.');
    },
  };
}
