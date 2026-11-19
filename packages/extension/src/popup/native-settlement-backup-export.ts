/** Fixed archive data only. These projections do not admit funding or prove a restore. */
import { backupMetadata, canonicalJson, NATIVE_SETTLEMENT_BACKUP_ALGORITHM,
  type NativeSettlementBackupBundle, type NativeSettlementBackupMetadata } from '@smirk/core/internal/wallet-authority';
import type { NativeProductMetadata } from './native-swap-product-policy';
import {LEGACY_NATIVE_CHAIN_PAIR,nativePairAlgorithm,type NativeChainPair} from '@smirk/core';

export class NativeBackupExportRefusal extends Error {
  constructor(readonly cause: 'metadata' | 'changed' | 'source') { super(`Native backup export refused: ${cause}.`); }
}
const refuse = (cause: 'metadata' | 'changed' | 'source'): never => { throw new NativeBackupExportRefusal(cause); };
/** Uses the complete canonical Core schema, including every effect and checkpoint field. */
export function readyBackupMetadata(text: string): NativeSettlementBackupMetadata {
  if (typeof text !== 'string' || text.length === 0 || text.length > 64 * 1024) return refuse('metadata');
  let value: unknown; try { value = JSON.parse(text); } catch { return refuse('metadata'); }
  let result: NativeSettlementBackupMetadata;
  try { result = backupMetadata(value); } catch { return refuse('metadata'); }
  if (!result.watchAcknowledged || result.fundingObserved) return refuse('metadata');
  if (result.effects.some(effect => effect.kind === 'wow-sweep' || effect.state !== 'prepared' || effect.attempts !== 0)) return refuse('metadata');
  return result;
}
export function assertBackupMetadataUnchanged(expected: NativeSettlementBackupMetadata, text: string): void {
  if (canonicalJson(readyBackupMetadata(text)) !== canonicalJson(expected)) return refuse('changed');
}
/** sourceCommit40 identifies the admitted native artifact build, not the complete wallet release. */
export function nativeBackupArtifactSource(metadata: NativeProductMetadata, walletWasmDigest32: string,pair:Readonly<NativeChainPair>=LEGACY_NATIVE_CHAIN_PAIR): NativeSettlementBackupBundle['source'] {
  if (!metadata || metadata.schema !== 1 || !/^[0-9a-f]{40}$/.test(metadata.buildSourceCommit)
    || typeof walletWasmDigest32 !== 'string' || !/^[0-9a-f]{64}$/.test(walletWasmDigest32)) return refuse('source');
  for (const value of [metadata.sourceManifestSha256, metadata.wasmSha256, metadata.moduleSha256])
    if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) return refuse('source');
  return Object.freeze({ sourceCommit40: metadata.buildSourceCommit, nativeInputsDigest32: metadata.sourceManifestSha256,
    productWasmDigest32: metadata.wasmSha256, productGlueDigest32: metadata.moduleSha256, walletWasmDigest32,
    algorithmId: pair===LEGACY_NATIVE_CHAIN_PAIR?NATIVE_SETTLEMENT_BACKUP_ALGORITHM:nativePairAlgorithm(pair,'leader-settlement') });
}
