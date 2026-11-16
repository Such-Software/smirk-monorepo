/** Private identity for a graph review canceled before native entry and after lease retirement. */
const proven = new WeakSet<object>();
export function reversePreentryCanceled(): Error {
 const result = new Error('Graph review canceled. Resume the swap and review it again.');
 proven.add(result);
 return result;
}
/** Only the requester graph transition consumes this exact owner-issued result. */
export function consumeReversePreentryCancel(value: unknown): boolean {
 if (value === null || typeof value !== 'object' || !proven.has(value)) return false;
 proven.delete(value);
 return true;
}
