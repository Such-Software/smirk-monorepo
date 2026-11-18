/** Lossless public envelope encoding. Authentication remains with the wallet's asset codec. */
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
export interface SpendLedgerEnvelope {
  readonly asset?: 'btc' | 'xmr';
  schema: 1 | 2; namespace: string; genesis: string; revision: number; fence: string;
  ciphertext: Uint8Array; history?: readonly SpendLedgerEnvelope[];
}
export interface SpendLedgerBackupEnvelope {
  readonly asset?: 'btc' | 'xmr';
  readonly schema: 1 | 2; readonly namespace: string; readonly genesis: string; readonly revision: number;
  readonly fence: string; readonly ciphertextHex: string; readonly history?: readonly SpendLedgerBackupEnvelope[];
}
export function encodeSpendLedgerBackup(value: SpendLedgerEnvelope): SpendLedgerBackupEnvelope {
  const { ciphertext, history, ...header } = value;
  return { ...header, ciphertextHex: bytesToHex(ciphertext), ...(history ? { history: history.map(encodeSpendLedgerBackup) } : {}) };
}
export function decodeSpendLedgerBackup(value: SpendLedgerBackupEnvelope): SpendLedgerEnvelope {
  const { ciphertextHex, history, ...header } = value;
  return { ...header, ciphertext: hexToBytes(ciphertextHex), ...(history ? { history: history.map(decodeSpendLedgerBackup) } : {}) };
}
/** The enclosing backup owner enforces its unchanged total archive budget first. */
export function validateSpendLedgerBackup(value: unknown, namespace: string, maxBytes: number, fail: (cause: string) => never): SpendLedgerBackupEnvelope {
  if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return fail('ledger');
  const props = Object.getOwnPropertyDescriptors(value), row = value as Record<string, unknown>;
  const hasAsset=Object.hasOwn(props,'asset');
  if(hasAsset && (!Object.hasOwn(props.asset!,'value') || !['btc','xmr'].includes(props.asset!.value))) return fail('ledger_asset');
  const fields = [...(hasAsset?['asset']:[]),'schema', 'namespace', 'genesis', 'revision', 'fence', 'ciphertextHex', ...(props.schema?.value === 2 ? ['history'] : [])];
  if (Reflect.ownKeys(props).length !== fields.length || fields.some(key => !props[key] || !('value' in props[key]!))) return fail('ledger');
  if ((row.schema !== 1 && row.schema !== 2) || row.namespace !== namespace || typeof row.genesis !== 'string' || !/^[0-9a-f]{64}$/.test(row.genesis)
    || typeof row.fence !== 'string' || !/^[0-9a-f]{64}$/.test(row.fence) || !Number.isSafeInteger(row.revision) || Number(row.revision) < 0
    || typeof row.ciphertextHex !== 'string' || row.ciphertextHex.length < 58 || row.ciphertextHex.length > maxBytes * 2 || !/^(?:[0-9a-f]{2})+$/.test(row.ciphertextHex)) return fail('ledger');
  let history: SpendLedgerBackupEnvelope[] | undefined;
  if (row.schema === 2) {
    if (!Array.isArray(row.history) || Object.keys(row.history).length !== row.history.length) return fail('ledger_history');
    history = row.history.map(raw => {
      if (!raw || typeof raw !== 'object' || Object.getOwnPropertyDescriptor(raw, 'schema')?.value !== 1) return fail('ledger_history');
      const page = validateSpendLedgerBackup(raw, namespace, maxBytes, fail);
      if (page.asset !== row.asset || page.genesis !== row.genesis || page.revision >= Number(row.revision)) return fail('ledger_history');
      return page;
    });
  }
  return { ...(hasAsset?{asset:row.asset as 'btc'|'xmr'}:{}), schema: row.schema, namespace, genesis: row.genesis, revision: row.revision as number, fence: row.fence,
    ciphertextHex: row.ciphertextHex, ...(history ? { history } : {}) };
}

/** Resource quota, separate from per-page processing and active-operation admission. */
export const SPEND_LEDGER_HISTORY_MAX_BYTES = 64 * 1024 * 1024;
export function assertLedgerHistoryBudget(pages: readonly unknown[], size: (page: unknown) => number, fail: (cause: string) => never): void {
  if (pages.length > SPEND_LEDGER_HISTORY_MAX_BYTES / 256 || Object.keys(pages).length !== pages.length) return fail('history_capacity');
  for (let index=0;index<pages.length;index++) if (!Object.hasOwn(Object.getOwnPropertyDescriptor(pages,index)??{}, 'value')) return fail('history_schema');
  let bytes = 0;
  for (const page of pages) {
    const count = size(page);
    if (!Number.isSafeInteger(count) || count < 0 || (bytes += count + 256) > SPEND_LEDGER_HISTORY_MAX_BYTES) return fail('history_capacity');
  }
}
export const spendLedgerEnvelopeBytes = (value: SpendLedgerEnvelope): number =>
  value.ciphertext.length + (value.history ?? []).reduce((sum, page) => sum + page.ciphertext.length, 0);

/** Reserve 8 MiB of the existing 32 MiB native archive for nonledger components.
 * Ciphertext is hex encoded in that archive. This is a byte resource admission,
 * not a lifetime operation count. Larger legacy records remain readable.
 * The complete backup owner still checks all capsule/context overhead itself.
 */
export const ORDINARY_LEDGER_ENCODED_BUDGET = 24 * 1024 * 1024;
export function assertOrdinaryLedgerBudget(plaintextBytes: number, futureBytes: number, pages: number, fail: (cause: string) => never): void {
  if (![plaintextBytes, futureBytes, pages].every(value => Number.isSafeInteger(value) && value >= 0)
    || 2 * (plaintextBytes + futureBytes + (pages + 1) * 1024) > ORDINARY_LEDGER_ENCODED_BUDGET) return fail('history_capacity');
}
