import type { NativeChainPair } from '../swaps/basicswap/chain-pair';
/**
 * Build-derived admission. The extension or desktop build injects the digest tuple of the product it
 * actually compiled, so no hand-pinned row has to be regenerated per build. Funds are still protected
 * by the per-trade checks (amounts, fees, addresses, timelocks, key proofs) and by the principal and
 * fee caps below, which are enforced by the assert*Terms functions.
 */
declare global { interface ImportMeta { readonly __SMIRK_NATIVE_BUILD_ADMISSION__?: unknown } }
export type NativeBuildSource = Readonly<{ nativeInputsDigest32: string; productWasmDigest32: string; productGlueDigest32: string; walletWasmDigest32: string }>;
export type NativeBuildAdmission = Readonly<{
  surface: 'browser'; extensionId: string; reviewSha256: string; source: NativeBuildSource;
} | {
  surface: 'desktop'; appIdentifier: 'cash.smirk.wallet'; appVersion: string; windowLabel: 'main';
  bundleTypes: readonly ('app' | 'appimage' | 'deb' | 'rpm' | 'msi' | 'nsis')[]; reviewSha256: string; source: NativeBuildSource;
}>;
export type NativeBuildLimits = Readonly<{
  ltcPrincipalAtoms: string; wowPrincipalAtoms: string; ltcFundingFeeAtoms: string; wowDepositFeeAtoms: string; wowSweepFeeAtoms: string;
}>;
/** Caps per pair. Field names are historical: "ltc" is the UTXO-first coin A, "wow" is coin B. */
export function nativeBuildLimits(pair: NativeChainPair): NativeBuildLimits {
  return pair.id === 'btc-xmr'
    ? { ltcPrincipalAtoms: '100000000', wowPrincipalAtoms: '100000000000000', ltcFundingFeeAtoms: '1000000', wowDepositFeeAtoms: '1000000000000', wowSweepFeeAtoms: '1000000000000' }
    : { ltcPrincipalAtoms: '1000000000', wowPrincipalAtoms: '1000000000000000', ltcFundingFeeAtoms: '10000000', wowDepositFeeAtoms: '100000000000', wowSweepFeeAtoms: '100000000000' };
}
const HEX = /^[0-9a-f]{64}$/;
function parse(): NativeBuildAdmission | null {
  let raw: unknown;
  try { raw = import.meta.__SMIRK_NATIVE_BUILD_ADMISSION__; } catch { return null; }
  if (typeof raw !== 'string') return null;
  const value = JSON.parse(raw) as Record<string, unknown>;
  const source = value.source as Record<string, unknown> | undefined;
  if (!source || ![source.nativeInputsDigest32, source.productWasmDigest32, source.productGlueDigest32, source.walletWasmDigest32, value.reviewSha256]
    .every(item => typeof item === 'string' && HEX.test(item))) throw new Error('Native build admission is malformed.');
  const common = { reviewSha256: value.reviewSha256 as string, source: Object.freeze({ nativeInputsDigest32: source.nativeInputsDigest32 as string,
    productWasmDigest32: source.productWasmDigest32 as string, productGlueDigest32: source.productGlueDigest32 as string, walletWasmDigest32: source.walletWasmDigest32 as string }) };
  if (value.surface === 'browser' && typeof value.extensionId === 'string') return Object.freeze({ surface: 'browser', extensionId: value.extensionId, ...common });
  if (value.surface === 'desktop' && typeof value.appVersion === 'string' && Array.isArray(value.bundleTypes))
    return Object.freeze({ surface: 'desktop', appIdentifier: 'cash.smirk.wallet', appVersion: value.appVersion, windowLabel: 'main',
      bundleTypes: Object.freeze([...value.bundleTypes]) as never, ...common });
  throw new Error('Native build admission is malformed.');
}
let cached: NativeBuildAdmission | null | undefined;
export function nativeBuildAdmission(): NativeBuildAdmission | null { if (cached === undefined) cached = parse(); return cached; }
/**
 * Row for this build's surface, or null when the build carries no admission or another surface.
 * `surfaceName` is the name the caller's schema uses for the surface ('browser' or a leader-specific name).
 */
export function nativeBuildRow(surface: 'browser' | 'desktop', surfaceName: string, algorithm: string, purpose: string, limitKeys: readonly (keyof NativeBuildLimits)[] | null, pair: NativeChainPair): Record<string, unknown> | null {
  const built = nativeBuildAdmission();
  if (!built || built.surface !== surface) return null;
  const { source, reviewSha256, surface: _surface, ...target } = built as Record<string, unknown> & typeof built;
  void _surface;
  return { schema: 1, purpose, reviewSha256, surface: surfaceName, ...target, source: { ...(source as object), algorithmId: algorithm },
    ...(limitKeys ? { limits: Object.fromEntries(limitKeys.map(key => [key, nativeBuildLimits(pair)[key]])) } : {}) };
}
