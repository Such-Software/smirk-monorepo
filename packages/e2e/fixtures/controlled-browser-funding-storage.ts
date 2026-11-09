/** Locked original-origin metadata only. It never reads keystore or ledger values. */
import { WOW_LEDGER_DB, WOW_SPEND_LEDGER_INSTALLATION_ENABLED, wowLedgerLatchKey } from '../../core/src/payments/wow-spend-ledger';
import { wowLedgerNamespace } from '../../core/src/payments/wow-spend-ledger-record';
import { WALLET_SPEND_PROFILE_LOCK } from '../../core/src/payments/utxo-spend-ledger';
const PAGE = '/controlled-stock-funding.html';
class StorageInspectionRefusal extends Error { constructor(readonly code: string) { super(code); } }
const need = (value: unknown, code: string): void => { if (!value) throw new StorageInspectionRefusal(code); };
type KeysArea = { getKeys?: () => Promise<string[]> };
export async function inspectLockedStockFundingStorage(input: { mode: 'locked-storage-readback-v1'; extensionId: string; walletFingerprint: string }) {
    need(input?.mode === 'locked-storage-readback-v1' && /^[a-p]{32}$/.test(input.extensionId)
        && /^[0-9a-f]{64}$/.test(input.walletFingerprint) && /[1-9a-f]/.test(input.walletFingerprint), 'locked_storage_scope');
    need(location.protocol === 'chrome-extension:' && location.hostname === input.extensionId && chrome.runtime.id === input.extensionId
        && location.pathname === PAGE && !location.search && !location.hash, 'locked_storage_original_surface');
    const area = chrome.storage.local as unknown as KeysArea;
    need(typeof area.getKeys === 'function' && typeof indexedDB.databases === 'function'
        && typeof navigator.locks?.request === 'function', 'locked_storage_metadata_api_unknown');
    const latch = wowLedgerLatchKey(input.walletFingerprint), namespace = wowLedgerNamespace(input.walletFingerprint);
    const controller = new AbortController(); let changed = false;
    const timer = setTimeout(() => controller.abort(), 10000);
    const change = (rows: Record<string, unknown>, storageArea: string) => {
        if (storageArea === 'local' && [latch, 'smirk_keystore_v1', 'smirk_backend_v1'].some(key => Object.hasOwn(rows, key))) changed = true;
    };
    const current = () => need(!changed && !controller.signal.aborted, 'locked_storage_changed_or_expired');
    function metadata<T>(work: () => Promise<T>): Promise<T> {
        current();
        return new Promise<T>((resolve, reject) => {
            let terminal = false;
            const finish = (error: boolean, value: unknown) => {
                if (terminal) return; terminal = true; controller.signal.removeEventListener('abort', abort);
                if (error) reject(value); else { try { current(); resolve(value as T); } catch (caught) { reject(caught); } }
            };
            const abort = () => finish(true, new StorageInspectionRefusal('locked_storage_changed_or_expired'));
            controller.signal.addEventListener('abort', abort, { once: true });
            if (controller.signal.aborted) { abort(); return; }
            Promise.resolve().then(() => { current(); return work(); }).then(value => finish(false, value), error => finish(true, error));
        });
    }
    async function keys() {
        current(); const rows = await metadata(() => area.getKeys!()); current();
        need(Array.isArray(rows) && rows.length <= 4096 && rows.every(key => typeof key === 'string' && key.length <= 1024), 'locked_storage_key_bound');
        return { keystore: rows.includes('smirk_keystore_v1'), latch: rows.includes(latch) };
    }
    async function databasePresent() {
        current(); const rows = await metadata(() => indexedDB.databases()); current();
        need(rows.length <= 128, 'locked_storage_database_bound');
        const selected = rows.filter(row => row.name === WOW_LEDGER_DB);
        need(selected.length <= 1 && selected.every(row => row.version === 1), 'locked_storage_database_metadata_unknown');
        return selected.length === 1;
    }
    async function namespacePresent(): Promise<boolean> {
        current();
        return await new Promise<boolean>((resolve, reject) => {
            let database: IDBDatabase | undefined, transaction: IDBTransaction | undefined, upgrade: IDBTransaction | undefined;
            let failure: string | undefined, observed: boolean | undefined, finished = false;
            const finish = (error?: string) => {
                if (finished) return; finished = true; controller.signal.removeEventListener('abort', abort); database?.close();
                try { current(); } catch { error ??= 'locked_storage_changed_or_expired'; }
                if (error || observed === undefined) reject(new StorageInspectionRefusal(error ?? 'locked_storage_presence_unknown'));
                else resolve(observed);
            };
            const abort = () => {
                failure = 'locked_storage_changed_or_expired';
                if (upgrade) { try { upgrade.abort(); } catch {} return; }
                if (transaction) { try { transaction.abort(); } catch { finish(failure); } return; }
                finish(failure); // A late open is closed before any transaction can be created.
            };
            controller.signal.addEventListener('abort', abort, { once: true });
            if (controller.signal.aborted) { abort(); return; }
            const request = indexedDB.open(WOW_LEDGER_DB); // Only after positive metadata presence.
            request.onblocked = () => { failure = 'locked_storage_database_blocked'; };
            request.onupgradeneeded = () => {
                failure = 'locked_storage_database_changed'; upgrade = request.transaction ?? undefined;
                if (upgrade) { upgrade.onabort = () => { upgrade = undefined; finish(failure); }; upgrade.oncomplete = () => { upgrade = undefined; finish('locked_storage_unexpected_upgrade'); }; upgrade.abort(); }
            };
            request.onerror = () => finish(failure ?? 'locked_storage_database_open_unknown');
            request.onsuccess = () => {
                database = request.result;
                if (finished) { database.close(); return; }
                if (failure || controller.signal.aborted || changed) { finish(failure ?? 'locked_storage_changed_or_expired'); return; }
                if (database.version !== 1 || database.objectStoreNames.length !== 1 || !database.objectStoreNames.contains('wallets')) { finish('locked_storage_database_schema_unknown'); return; }
                database.onversionchange = () => { failure = 'locked_storage_database_changed'; database?.close(); };
                try {
                    transaction = database.transaction('wallets', 'readonly');
                    const present = transaction.objectStore('wallets').getKey(namespace);
                    present.onsuccess = () => {
                        if (present.result === undefined) observed = false;
                        else if (present.result === namespace) observed = true;
                        else failure = 'locked_storage_namespace_unknown';
                    };
                    present.onerror = () => { failure = 'locked_storage_namespace_unreadable'; };
                    transaction.onabort = () => { transaction = undefined; finish(failure ?? 'locked_storage_transaction_aborted'); };
                    transaction.onerror = () => { failure ??= 'locked_storage_transaction_unknown'; };
                    transaction.oncomplete = () => { transaction = undefined; finish(failure); };
                } catch { finish('locked_storage_readonly_transaction_unknown'); }
            };
        });
    }
    chrome.storage.onChanged.addListener(change);
    try {
        // Match the actual gate's lock order and modes. No wallet codec or key is acquired.
        return await navigator.locks.request(WALLET_SPEND_PROFILE_LOCK, { mode: 'shared', signal: controller.signal }, async () =>
            await navigator.locks.request('smirk-wow-ledger-owner:' + namespace, { mode: 'exclusive', signal: controller.signal }, async () => {
                const before = await keys(); need(before.keystore, 'locked_storage_existing_keystore_required');
                const database = await databasePresent(), record = database ? await namespacePresent() : false;
                const recordAfter = database ? await namespacePresent() : false, databaseAfter = await databasePresent(), after = await keys(); current();
                need(before.keystore === after.keystore && before.latch === after.latch && database === databaseAfter && record === recordAfter, 'locked_storage_observation_changed');
                const classification = before.latch ? record ? 'enrollment-present-unverified' : 'incomplete-enrollment'
                    : record ? 'orphan-namespace-present' : WOW_SPEND_LEDGER_INSTALLATION_ENABLED ? 'ledger-enrollment-required' : 'legacy-candidate';
                return Object.freeze({ schema: 1, kind: 'locked-wow-storage-classification', classification,
                    keystoreKeyPresent: true, latchPresent: before.latch, ledgerDatabasePresent: database, ledgerNamespacePresent: record,
                    walletIdentityAuthenticated: false, ledgerAuthenticated: false, recordValuesRead: false,
                    recordValuesWritten: false, financialAuthority: false, unlockedGateRecheckRequired: true });
            }));
    } finally { clearTimeout(timer); controller.abort(); chrome.storage.onChanged.removeListener(change); }
}

/** Fixed metadata causes only; native payload text and values stay inside the realm. */
export function lockedStockFundingStorageFailure(error: unknown): Readonly<{ cause: string }> {
    if (error instanceof StorageInspectionRefusal) return Object.freeze({ cause: error.code });
    if (error instanceof DOMException && ['AbortError','SecurityError','InvalidStateError','VersionError','UnknownError','NotFoundError','ReadOnlyError','TransactionInactiveError'].includes(error.name))
        return Object.freeze({ cause: 'locked_storage_native_' + error.name.toLowerCase() });
    return Object.freeze({ cause: 'locked_storage_native_unknown' });
}
