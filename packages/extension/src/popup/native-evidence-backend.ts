import type { NativeChainPair } from '@smirk/core';

/** Refusal shown before a new bid when the selected backend has not affirmed native evidence for both chains. */
export class NativeEvidenceBackendRefusal extends Error {
  constructor(readonly reason: 'request-failed' | 'not-affirmed', readonly missing: readonly string[], pair: Pick<NativeChainPair, 'utxo' | 'privacy'>) {
    const name = `${pair.utxo.toUpperCase()}/${pair.privacy.toUpperCase()}`;
    super(reason === 'request-failed'
      ? `This backend can't verify ${name} swaps yet. We could not reach its capability check. Nothing was sent. Try again.`
      : `This backend can't verify ${name} swaps yet. It does not report ${missing.map(asset => asset.toUpperCase()).join(' and ')} chain evidence. Nothing was sent. Choose another backend under Settings, or try again.`);
    this.name = 'NativeEvidenceBackendRefusal';
  }
}
type Capabilities = () => Promise<{ readonly data?: { readonly features?: unknown } | null | undefined }>;
/**
 * A new trade needs affirmative `native_<asset>_evidence: true` for both chains. A failed request, a missing field
 * or any non-true value refuses: absent evidence is not support. Swaps already underway do not call this.
 */
export async function assertNativeEvidenceSupport(pair: Pick<NativeChainPair, 'utxo' | 'privacy'>, capabilities: Capabilities): Promise<void> {
  let features: Record<string, unknown> | undefined;
  try {
    const response = await capabilities();
    const value = response?.data?.features;
    if (value && typeof value === 'object') features = value as Record<string, unknown>;
  } catch { throw new NativeEvidenceBackendRefusal('request-failed', [pair.utxo, pair.privacy], pair); }
  if (!features) throw new NativeEvidenceBackendRefusal('request-failed', [pair.utxo, pair.privacy], pair);
  const missing = [pair.utxo, pair.privacy].filter(asset => features![`native_${asset}_evidence`] !== true);
  if (missing.length) throw new NativeEvidenceBackendRefusal('not-affirmed', missing, pair);
}
