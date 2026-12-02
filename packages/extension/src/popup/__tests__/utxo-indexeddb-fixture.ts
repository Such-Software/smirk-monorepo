// Synthetic IDB for these UI tests. The two-tab qualification uses a real browser.
export function installUtxoIndexedDbFixture() {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')!;
    const privacy = globalThis.indexedDB;
    const records = new Map<string, Map<string, unknown>>();
    const open = (name: string) => {
        if (!/^smirk-wallet-(btc|ltc)-/.test(name)) return privacy.open(name);
        if (!records.has(name)) records.set(name, new Map());
        const data = records.get(name)!;
        const database = {version: 1, objectStoreNames: {length: 1, contains: (key: string) => key === 'wallets'}, close() {},
            transaction(_store: string, _mode: string, options?: {durability: string}) {
                let aborted = false;
                const tx = {durability: options?.durability, oncomplete() {}, onabort() {},
                    abort() { aborted = true; queueMicrotask(() => tx.onabort()); },
                    objectStore: () => ({
                        get(key: string) {
                            const request = {result: structuredClone(data.get(key)), onsuccess() {}};
                            queueMicrotask(() => {
                                request.onsuccess();
                                if (!aborted) queueMicrotask(() => { if (!aborted) tx.oncomplete(); });
                            });
                            return request;
                        },
                        put(value: unknown, key: string) { data.set(key, structuredClone(value)); return {}; },
                    }),
                };
                return tx;
            },
        };
        const request = {result: database, onsuccess() {}};
        queueMicrotask(() => request.onsuccess());
        return request;
    };
    const adapted = {open};
    Object.defineProperty(globalThis, 'indexedDB', {configurable: true, value: adapted});
    return () => { if (globalThis.indexedDB === (adapted as unknown)) Object.defineProperty(globalThis, 'indexedDB', previous); };
}
