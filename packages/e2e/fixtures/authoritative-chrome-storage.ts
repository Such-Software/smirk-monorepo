/** E2E-only shared Chrome host; writes resolve at native transaction completion. */
export type FixtureChromeKeys = string | string[] | Record<string, unknown> | null | undefined;

export function authoritativeChromeStorage(name: string, changed?: (keys: string[]) => void) {
  let opened: Promise<IDBDatabase> | undefined;
  const database = (): Promise<IDBDatabase> => opened ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    let refused = false;
    request.onupgradeneeded = () => {
      if (refused) request.transaction!.abort();
      else request.result.createObjectStore('values');
    };
    request.onerror = () => { refused = true; reject(new Error('Fixture platform open refused.')); };
    request.onblocked = () => { refused = true; reject(new Error('Fixture platform open blocked.')); };
    request.onsuccess = () => {
      const db = request.result;
      if (refused) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
  async function transaction<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => () => T): Promise<T> {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('values', mode);
      let result: (() => T) | undefined, failed = false, cause: unknown;
      tx.onerror = () => { failed = true; cause = tx.error ?? new Error('Fixture platform request refused.'); };
      tx.onabort = () => reject(cause ?? new Error('Fixture platform transaction aborted.'));
      tx.oncomplete = () => {
        if (failed) { reject(cause); return; }
        try { resolve(result!()); } catch (error) { reject(error); }
      };
      try { result = work(tx.objectStore('values')); }
      catch (error) { failed = true; cause = error; tx.abort(); }
    });
  }
  const area = {
    async get(keys?: FixtureChromeKeys): Promise<Record<string, unknown>> {
      return transaction('readonly', store => {
        const values = new Map<string, unknown>();
        const request = store.openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (cursor) { values.set(String(cursor.key), cursor.value.value); cursor.continue(); }
        };
        return () => {
          const names = keys === undefined || keys === null ? [...values.keys()] : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
          const defaults = keys !== null && typeof keys === 'object' && !Array.isArray(keys) ? keys : undefined;
          return Object.fromEntries(names.filter(key => values.has(key) || defaults)
            .map(key => [key, values.has(key) ? values.get(key) : defaults![key]]));
        };
      });
    },
    async set(items: Record<string, unknown>): Promise<void> {
      await transaction('readwrite', store => {
        for (const [key, value] of Object.entries(items)) store.put({ value }, key);
        return () => undefined;
      });
      changed?.(Object.keys(items));
    },
    async remove(keys: string | string[]): Promise<void> {
      const names = typeof keys === 'string' ? [keys] : keys;
      await transaction('readwrite', store => {
        for (const key of names) store.delete(key);
        return () => undefined;
      });
      changed?.(names);
    },
  };
  async function storageBoundary() {
    const first = 'public-fixture-storage-null', second = 'public-fixture-storage-undefined';
    const db = await database(), original = db.transaction.bind(db);
    let complete = false;
    db.transaction = ((...args: Parameters<IDBDatabase['transaction']>) => {
      const tx = original(...args);
      tx.addEventListener('complete', () => { complete = true; });
      return tx;
    }) as IDBDatabase['transaction'];
    try { await area.set({ [first]: null, [second]: undefined }); }
    finally { db.transaction = original; }
    const committedBeforeResolve = complete;
    const own = await area.get([first, second]);
    const defaults = await area.get({ [first]: 'public-default', 'public-fixture-storage-absent': 'public-default' });
    const all = await area.get(null);
    let aborted = false;
    try { await area.set({ 'public-fixture-abort-first': true, 'public-fixture-abort-second': () => {} }); }
    catch { aborted = true; }
    const afterAbort = await area.get(['public-fixture-abort-first', 'public-fixture-abort-second']);
    await area.remove([first, second]);
    return {
      nullPresent: Object.hasOwn(own, first) && own[first] === null,
      undefinedPresent: Object.hasOwn(own, second) && own[second] === undefined,
      defaultsPreserved: defaults[first] === null && defaults['public-fixture-storage-absent'] === 'public-default',
      allOwnKeys: Object.hasOwn(all, first) && Object.hasOwn(all, second),
      committedBeforeResolve, aborted, atomicAbort: Object.keys(afterAbort).length === 0,
    };
  }
  return { area, storageBoundary };
}
