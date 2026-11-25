/** An existing-wallet C8 evidence read. This module opens no native actor, relay or funding window. */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { api } from '../../api';
import { WalletKeystore, type UnlockedWallet } from '../../keystore';
import { leaderSettlementFundingPhase, type OriginalLtcInputIdentity } from '../../payments/utxo-spend-ledger';
import { canonicalJson } from '../../state/session-state';
import { validateSettlementDescriptor } from './settlement-record';
import { settlementBackendIdentity } from './settlement-runtime';
import { SettlementStore } from './settlement-store';

interface C8ReadyReview {
  readonly walletFingerprint: string;
  readonly expiresAt: number;
}

// An independent, read-only review binds this to the original Alice profile and exact diagnostic graph.
const reviewedC8ReadyRead: Readonly<C8ReadyReview> | null = null;
const c8Case = 'c8cfb9a6d052b69d963627ea1b52ce1f343b5695e932b129500efd83cdffb31b';
const archiveSha256 = 'dd47739d0602d508fe7249e98a3e5cb42e08a24a45556fe7bfcab20c5757b839';
const requestSha256 = '6dfaf0948457e14d8dc62c03b4601adfbc0441498c97f6015a141e1d1bf0efbd';
const requestIdentitySha256 = '225d9b30a0d52b4eb27e94af3e123c8986048b71a6028a050704821678f0df60';
const stockExpirySha256 = '01dfe98e746d8650392ae081d3ba29ba3cd791dc1565a935a53c80f67880c1b9';
const ownedInputSha256 = '29af0c30eb92111a9438789316b1fd5c7d3d2da1071c048ff800003e04a640f9';
const encoder = new TextEncoder();
const hash = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function need(value: unknown, cause: string): asserts value {
  if (!value) throw new Error(cause);
}

function requireBytes(bytes: Uint8Array, maximum: number, expected: string, cause: string): void {
  need(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= maximum && hash(bytes) === expected, cause);
}

function publicRow(bytes: Uint8Array, expected: string): Record<string, unknown> {
  requireBytes(bytes, 4096, expected, 'c8-evidence-digest');
  const value: unknown = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  need(value && typeof value === 'object' && !Array.isArray(value), 'c8-evidence-shape');
  return value as Record<string, unknown>;
}

export function c8ReadyObservationAvailable(): boolean { return reviewedC8ReadyRead !== null; }

/** Called only by a private one-use original-profile observer after its exclusive browser/custody check. */
export async function observeOriginalC8Ready(owner: WalletKeystore, wallet: UnlockedWallet,
  input: Readonly<{ archive: Uint8Array; requestIdentity: Uint8Array; ownedInput: Uint8Array; signal: AbortSignal }>) {
  const review = reviewedC8ReadyRead as Readonly<C8ReadyReview> | null;
  need(review, 'c8-ready-observation-closed');
  const {archive,requestIdentity,ownedInput,signal} = input;
  need(signal instanceof AbortSignal && wallet.fingerprint === review.walletFingerprint, 'c8-ready-wallet');
  const backendUrl = api.getBaseUrl(), dialect = api.getWalletApiStyle(), generation = api.getBackendGeneration();
  need(backendUrl === 'https://api.smirk.cash/api/v1' && dialect === 'namespaced', 'c8-ready-backend');
  const current = () => {
    signal.throwIfAborted();
    owner.assertUnlockedWallet(wallet);
    need(wallet.fingerprint === review.walletFingerprint && Date.now() <= review.expiresAt &&
      api.getBaseUrl() === backendUrl && api.getWalletApiStyle() === dialect && api.getBackendGeneration() === generation,
    'c8-ready-owner-changed');
  };
  current();
  const request = publicRow(requestIdentity, requestIdentitySha256);
  const stock = publicRow(ownedInput, ownedInputSha256);
  need(request.schema === 1 && request.kind === 'c8-retired-native-request-identity' && request.requestSha256 === requestSha256 &&
    request.financialAuthority === false && digest(request.caseId) && digest(request.descriptorDigest32) &&
    digest(request.metadataDigest32), 'c8-ready-request');
  need(stock.schema === 1 && stock.kind === 'c8-owned-input-and-unsigned-lock' && stock.case32 === c8Case &&
    stock.expirySha256 === stockExpirySha256 && stock.ownedInputUnspentWithMempool === true &&
    stock.financialAuthority === false && typeof stock.observedAt === 'number' && Number.isSafeInteger(stock.observedAt) &&
    stock.observedAt <= Math.floor(Date.now()/1000), 'c8-ready-owned-input');
  const expected = stock.identity as Partial<OriginalLtcInputIdentity> | undefined;
  need(expected && Object.keys(expected).length === 3 && digest(expected.unsignedLockTxid) &&
    digest(expected.unsignedLockWireSha256) && digest(expected.originalInputSha256), 'c8-ready-input-identity');
  const identity = Object.freeze({
    unsignedLockTxid: expected.unsignedLockTxid, unsignedLockWireSha256: expected.unsignedLockWireSha256,
    originalInputSha256: expected.originalInputSha256,
  });
  requireBytes(archive, 32 * 1024 * 1024, archiveSha256, 'c8-ready-original-archive');

  let backupCodec: Awaited<ReturnType<WalletKeystore['captureNativeSettlementBackupCodec']>> | undefined;
  let store: SettlementStore | undefined;
  let inventory: Awaited<ReturnType<ReturnType<typeof WalletKeystore.utxoSpendGateFor>['openBackupSnapshot']>> | undefined;
  let failure: unknown;
  let failed = false;
  try {
    backupCodec = await owner.captureNativeSettlementBackupCodec(wallet); current();
    const archived = await backupCodec.openPreservedCreatedFile(archive); current();
    need(archived.fingerprint === wallet.fingerprint && archived.selected.caseId === request.caseId &&
      archived.selected.descriptorDigest32 === request.descriptorDigest32 &&
      hash(encoder.encode(canonicalJson(archived.nativeMetadata))) === request.metadataDigest32 &&
      archived.nativeMetadata.unsignedLockTxid === identity.unsignedLockTxid &&
      archived.nativeMetadata.fundingObserved === false, 'c8-ready-archived-state');
    const descriptor = validateSettlementDescriptor(archived.selected.descriptorJson);
    need(descriptor.backendIdentity32 === settlementBackendIdentity(backendUrl,dialect), 'c8-ready-descriptor-backend');
    const codec = await owner.captureSettlementCodec(wallet); current();
    store = new SettlementStore(wallet,codec);
    const ciphertext = archived.components.settlement.cases.find(row => row.id === request.caseId);
    need(ciphertext, 'c8-ready-archived-record');
    const {kind,ciphertextHex,...header} = ciphertext;
    need(kind === 'case', 'c8-ready-archived-record');
    const decoded = codec.open({...header,kind,ciphertext:hexToBytes(ciphertextHex)});
    need(decoded.kind === 'case' && decoded.phase === 'Ready' &&
      decoded.capsule?.digest32 === archived.nativeMetadata.checkpointDigest32, 'c8-ready-archived-record');
    const readReady = async () => {
      const backend = await store!.readBackendSelection(); current();
      need(backend?.url === backendUrl && backend.apiStyle === dialect, 'c8-ready-persisted-backend');
      const live = await store!.readCase(decoded.id); current();
      need(live.phase === 'Ready' && canonicalJson(live) === canonicalJson(decoded), 'c8-ready-record-changed');
    };
    await readReady();
    inventory = await WalletKeystore.utxoSpendGateFor(wallet,'ltc').openBackupSnapshot(wallet); current();
    const readHold = async () => {
      const state = leaderSettlementFundingPhase(await inventory!.read(),descriptor,identity); current();
      need(state.state === 'ReservedUnsigned' && state.originalInputMatched === true && state.capsuleDigest32 === null,
        'c8-ready-ledger-not-unsigned');
    };
    await readHold();
    await readReady();
    await readHold();
  } catch (error) { failed = true; failure = error; }
  const retired = await Promise.allSettled([
    Promise.resolve().then(() => inventory?.close()),
    Promise.resolve().then(() => store?.close()),
    Promise.resolve().then(() => backupCodec?.close()),
  ]);
  const retirementErrors = retired.flatMap(row => row.status === 'rejected' ? [row.reason] : []);
  if (retirementErrors.length) throw new AggregateError([...(failed ? [failure] : []), ...retirementErrors], 'c8-ready-read-retirement');
  if (failed) throw failure;
  current();
  return Object.freeze({
    schema: 1, kind: 'private-c8-native-ready-unfunded', caseId: request.caseId,
    descriptorDigest32: request.descriptorDigest32, metadataDigest32: request.metadataDigest32,
    identitySha256: hash(encoder.encode(canonicalJson(identity))), reservedUnsigned: true, inputMatched: true,
    noFundingIntent: true, resourcesRetired: true, observedAt: Math.floor(Date.now()/1000), financialAuthority: false,
  });
}
