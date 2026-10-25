/** Total encoded archive limit, including its authenticated envelope. */
export const MAX_NATIVE_SETTLEMENT_BACKUP_BYTES = 32 * 1024 * 1024;

/** Exact flat restore records may return from Chrome with a different property order. */
export function sameNativeBackupStorageRecord(actual: unknown, expected: Readonly<Record<string, string | number>>): boolean {
  try {
    if (!actual || typeof actual !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(actual))) return false;
    const keys = Reflect.ownKeys(expected);
    if (Reflect.ownKeys(actual).length !== keys.length) return false;
    return keys.every(key => {
      if (typeof key !== 'string') return false;
      const wanted = Object.getOwnPropertyDescriptor(expected, key), found = Object.getOwnPropertyDescriptor(actual, key);
      return !!wanted && 'value' in wanted && !!found && 'value' in found
        && (typeof wanted.value === 'string' || typeof wanted.value === 'number' && Number.isFinite(wanted.value))
        && Object.is(found.value, wanted.value);
    });
  } catch { return false; }
}
