import { createHash } from 'node:crypto';
import { constants as osConstants } from 'node:os';
const publicErrnoNames = new Set(Object.keys(osConstants.errno));

// Pure shared diagnostics must not depend on an executable runner entry point.
export function cleanupDataProperty(value, key) {
 try {
  let current = value;
  for (let depth = 0; current && ['object', 'function'].includes(typeof current) && depth < 6; depth++) {
   const descriptor = Object.getOwnPropertyDescriptor(current, key);
   if (descriptor) return 'value' in descriptor ? { value: descriptor.value, unavailable: false } : { unavailable: true };
   current = Object.getPrototypeOf(current);
  }
  return { unavailable: false };
 } catch { return { unavailable: true }; }
}
export function chromiumCleanupCause(stage, error) {
 const fields = Object.fromEntries(['message', 'code', 'syscall', 'name'].map(key => [key, cleanupDataProperty(error, key)]));
 const raw = typeof fields.message.value === 'string' ? fields.message.value.split('\n', 1)[0] : 'Diagnostic fields unavailable';
 const code = typeof fields.code.value === 'string' && publicErrnoNames.has(fields.code.value) ? fields.code.value : null;
 const calls = ['kill', 'rmdir', 'unlink', 'scandir', 'lstat', 'stat', 'fstat', 'open', 'close', 'read', 'write', 'mkdir', 'mkdtemp', 'spawn'];
 const syscall = calls.includes(fields.syscall.value) ? fields.syscall.value : null;
 const known = ['Owned Chromium CDP close timed out', 'Owned Chromium disconnect timed out', 'Owned Chromium cleanup result unavailable'];
 const detail = known.includes(raw) ? raw : raw.includes('Target page, context or browser has been closed') ? 'Target page, context or browser has been closed' : null;
 const names = ['Error', 'TypeError', 'TimeoutError', 'AggregateError', 'TargetClosedError'];
 return { stage, name: names.includes(fields.name.value) ? fields.name.value : 'Unclassified', code, syscall, detail,
  diagnosticFieldsUnavailable: Object.values(fields).some(value => value.unavailable), causeDigest: createHash('sha256').update(raw).digest('hex') };
}
