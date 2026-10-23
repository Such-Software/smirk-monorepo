/** Exclusive protected-write lock host for individual Node storage fixtures. */
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

type Granted = { name: string; mode: 'exclusive' };
class ProtectedWriteLocks {
  private readonly tails = new Map<string, Promise<void>>();
  pending = 0;
  unsupported = 0;

  request<T>(name: string, options: { mode: 'exclusive' }, operation: (lock: Granted) => Promise<T> | T): Promise<T> {
    if (!name.startsWith('smirk:session-state:protected:') || options.mode !== 'exclusive'
      || Object.keys(options).some(key => key !== 'mode')) {
      this.unsupported++;
      return Promise.reject(new Error('The protected-write fixture received an unsupported lock request.'));
    }
    this.pending++;
    const prior = this.tails.get(name) ?? Promise.resolve();
    const result = prior.then(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
      return await operation({ name, mode: 'exclusive' });
    });
    const settled = result.then(() => undefined, () => undefined);
    this.tails.set(name, settled);
    void settled.then(() => {
      this.pending--;
      if (this.tails.get(name) === settled) this.tails.delete(name);
    });
    return result;
  }
}

function setLocks(t: TestContext, locks: ProtectedWriteLocks | undefined): void {
  const globalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const navigator = globalThis.navigator ?? {};
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
  if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { configurable: true, value: navigator });
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks });
  t.after(() => {
    if (descriptor) Object.defineProperty(navigator, 'locks', descriptor);
    else Reflect.deleteProperty(navigator, 'locks');
    if (globalDescriptor) Object.defineProperty(globalThis, 'navigator', globalDescriptor);
    else Reflect.deleteProperty(globalThis, 'navigator');
  });
}

/** The optional outer update lock must be supplied explicitly or disabled. */
export function protectedWriteLocks(t: TestContext): ProtectedWriteLocks {
  const locks = new ProtectedWriteLocks();
  setLocks(t, locks);
  t.after(async () => {
    await Promise.resolve();
    assert.equal(locks.pending, 0, 'every protected-write request settled');
    assert.equal(locks.unsupported, 0, 'only protected-write locks entered this fixture');
  });
  return locks;
}

export function withoutWebLocks(t: TestContext): void { setLocks(t, undefined); }
