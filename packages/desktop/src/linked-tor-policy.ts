export interface LinkedTorSession {
  assertCurrent(): void;
  ready(): Promise<void>;
}

export class LinkedTorUnavailable extends Error {}

// Bind one browser request to one active Desktop route. A reconnect, backend
// switch or change to Direct during a prompt requires a new browser request.
export function requireLinkedTor(capture: (() => LinkedTorSession | undefined) | undefined) {
  const session = capture?.();
  if (!session) throw new LinkedTorUnavailable();
  return {
    assertCurrent() {
      try { session.assertCurrent(); } catch { throw new LinkedTorUnavailable(); }
    },
    async ready() {
      try { await session.ready(); session.assertCurrent(); } catch { throw new LinkedTorUnavailable(); }
    },
  };
}
