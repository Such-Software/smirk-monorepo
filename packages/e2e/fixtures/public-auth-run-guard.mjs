/** One owned public main frame. Document renewal never clears a run failure. */
import { FundlessRefusal } from './fundless-error.mjs';
import { PUBLIC_AUTH } from './public-auth-policy.mjs';

export function createPublicAuthRunGuard({ readDocument, revoke = () => {}, deadlineMs = 2000 }) {
  if (typeof readDocument !== 'function' || !Number.isInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 2000) throw new FundlessRefusal('Public document guard construction refused.');
  let frame, unsafe = false, epoch = 0, pending, connected = false, closing = false;
  const fail = () => {
    const first = !unsafe; unsafe = true;
    try { if (first) revoke(); } catch { /* The sticky refusal remains authoritative. */ }
    throw new FundlessRefusal('Public main-frame document guard refused; private details withheld.');
  };
  const assertSafe = () => { if (unsafe || (pending && performance.now() > pending.until)) fail(); };
  const owned = candidate => { if (!frame || candidate !== frame) fail(); };
  const documentPath = url => {
    let parsed;
    try { parsed = new URL(url); } catch { fail(); }
    if (parsed.username || parsed.password || parsed.origin !== PUBLIC_AUTH.origin || parsed.search || !['/', '/tavern'].includes(parsed.pathname)) fail();
    return parsed.pathname;
  };
  const readBounded = async (candidate, admittedEpoch, until) => {
    assertSafe();
    if (epoch !== admittedEpoch || performance.now() >= until) fail();
    let timer, facts;
    try {
      facts = await Promise.race([
        Promise.resolve().then(() => {
          assertSafe();
          if (closing || epoch !== admittedEpoch || performance.now() >= until) fail();
          return readDocument(candidate);
        }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('guard-deadline')), Math.max(1, until - performance.now())); }),
      ]);
    } catch { fail(); }
    finally { clearTimeout(timer); }
    assertSafe();
    if (epoch !== admittedEpoch || performance.now() >= until || !facts || facts.unsafe !== false) fail();
    return facts;
  };
  const checkedDocument = async (candidate, admittedEpoch, until) => {
    const facts = await readBounded(candidate, admittedEpoch, until);
    assertSafe();
    if (closing || epoch !== admittedEpoch || performance.now() >= until || facts.installComplete !== true || facts.pollingGuard !== true) fail();
    if (pending) {
      if (!pending.admitted || !pending.committed || pending.epoch !== epoch) fail();
      pending = undefined;
    }
    return admittedEpoch;
  };
  return {
    bind(candidate) { if (frame || !candidate) fail(); frame = candidate; },
    beginNavigation(path) {
      assertSafe();
      if (closing || !frame || pending || !['/', '/tavern'].includes(path)) fail();
      connected = false; epoch++;
      pending = { path, epoch, admitted: false, committed: false, disconnect: false, until: performance.now() + 20000 };
    },
    admitDocument(candidate, url, method) {
      assertSafe(); owned(candidate);
      if (closing || method !== 'GET' || !pending || pending.admitted || documentPath(url) !== pending.path) fail();
      pending.admitted = true;
    },
    committed(candidate, url) {
      assertSafe(); owned(candidate);
      if (!pending || !pending.admitted || pending.committed || documentPath(url) !== pending.path) fail();
      pending.committed = true;
    },
    event(candidate, value) {
      assertSafe(); owned(candidate);
      if (value === 'UNSAFE') fail();
      // READY only wakes callers; it cannot renew document admission.
      if (value === 'READY') return;
      if (value === 'DISCONNECT') {
        if (closing) return;
        if (!pending || pending.committed || pending.disconnect) fail();
        pending.disconnect = true;
        return;
      }
      if (value === 'CONNECT') { if (closing || connected || (pending && !pending.committed)) fail(); connected = true; return; }
      fail();
    },
    async guarded(candidate) {
      assertSafe(); owned(candidate);
      if (closing) fail();
      const admittedEpoch = epoch;
      const until = performance.now() + deadlineMs;
      // Poll only fixed booleans. A destroyed context or policy failure refuses.
      for (;;) {
        const facts = await readBounded(candidate, admittedEpoch, until);
        if (facts.installComplete === true && facts.pollingGuard === true) return checkedDocument(candidate, admittedEpoch, until);
        if (performance.now() >= until) fail();
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    },
    assertEpoch(admittedEpoch) { assertSafe(); if (closing || admittedEpoch !== epoch || pending) fail(); },
    beginShutdown() { assertSafe(); if (pending || closing) fail(); closing = true; },
    assertSafe() { assertSafe(); if (pending) fail(); },
    refuse: fail,
    status() { return { unsafe, epoch, navigationPending: !!pending, closing }; },
  };
}


/** Keep policy observers through cleanup; cleanup uncertainty takes precedence. */
export async function finishPublicAuthBrowser({ guard, revoke = async () => {}, close }) {
  let transitionRefused = false;
  try { guard.beginShutdown(); } catch { transitionRefused = true; }
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(revoke),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('revocation-deadline')), 1000); }),
    ]);
  } catch { transitionRefused = true; }
  finally { clearTimeout(timer); await close(); }
  guard.assertSafe();
  if (transitionRefused) throw new FundlessRefusal('Public auth shutdown admission refused; owned cleanup completed.');
}
