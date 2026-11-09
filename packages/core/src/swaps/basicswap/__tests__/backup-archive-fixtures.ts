import {generateMnemonic} from '@scure/bip39';
import {wordlist} from '@scure/bip39/wordlists/english.js';
import {sha256} from '@noble/hashes/sha256';
import {bytesToHex,concatBytes,hexToBytes} from '@noble/hashes/utils';
import {Transaction} from '@scure/btc-signer';
import {WalletKeystore} from '../../../keystore';
import {InMemoryStorage,type PlatformStorage} from '../../../state/platform';
import {canonicalJson} from '../../../state/session-state';
import {validateLtcSpendPlan} from '../../../payments/utxo-spend-ledger';
import {nativeRecoveryLocatorId,nativeRecoveryEnvelopeDigest} from '../protocol-recovery';
import {settlementCaseId,settlementEnvelopeDigest} from '../settlement-record';
import {NATIVE_SETTLEMENT_BACKUP_ALGORITHM,validateNativeSettlementBackupBundle,serializeBackupEnvelope} from '../settlement-backup';
const h=(n:number)=>n.toString(16).padStart(64,'0'),enc=new TextEncoder();
const digest=(value:Uint8Array)=>bytesToHex(sha256(value));
const jd=(value:unknown)=>digest(enc.encode(JSON.stringify(value)));
const cd=(value:unknown)=>digest(enc.encode(canonicalJson(value)));
/** Synthetic public bindings and opaque child bytes, not a native capsule or a completed backup proof. */
export async function fixture(storage: PlatformStorage = new InMemoryStorage(), reverse=false) {
  const ks = new WalletKeystore(storage);
  const wallet = await ks.createWallet({ mnemonic: generateMnemonic(wordlist), password: crypto.randomUUID(), iterations: 1000 });
  const lc = await ks.captureLtcLedgerCodec(wallet), cc = await ks.captureNativeRecoveryCatalogCodec(wallet);
  const sc = await ks.captureSettlementCodec(wallet), codec = await ks.captureNativeSettlementBackupCodec(wallet);
  const scope = digest(concatBytes(enc.encode('Smirk/native-wallet-scope/v1\0'), hexToBytes(wallet.fingerprint), new Uint8Array([1])));
  const session = h(11), graph = h(12), namespace = digest(concatBytes(enc.encode(reverse?'Smirk/reverse-requester-leader/protocol-namespace/v1\0':'Smirk/protocol-vault/async-namespace/v3\0'), hexToBytes(session)));
  const plan = validateLtcSpendPlan({ schema: 1, version: 2, lockTime: 0,
    inputs: [{ txid: h(17), vout: 0, valueAtoms: '1100', ownerScript: '0014' + h(18).slice(0, 40), sequence: 0xfffffffd }],
    outputs: [{ script: '0020' + h(19), valueAtoms: '1000' }], amountAtoms: '1000', feeAtoms: '100', feeRate: 1 });
  const tx = new Transaction({ version: 2, lockTime: 0, allowUnknownOutputs: true });
  tx.addInput({ txid: h(17), index: 0, sequence: 0xfffffffd }); tx.addOutput({ script: hexToBytes(plan.outputs[0]!.script), amount: 1000n });
  const unsignedTxid = bytesToHex(sha256(sha256(tx.unsignedTx)).reverse());
  const authority = { session: h(20), generation: 0, providerGeneration: 0, clientGeneration: 0, url: 'http://127.0.0.1:12345',
    dialect: 'namespaced' as const, fence: h(21), reservationRevision: 1, validUntil: 2000000000000 };
  const association = { ownerScope: h(13), makerApproval: h(14), session, graph, template: h(16), namespace, checkpoint: h(22), checkpointRevision: '1' };
  const protocol = { association, adoptions: [] }, op = h(23), planDigest = jd(plan), history = jd({ authority, protocol });
  const ownerDescriptorJson = JSON.stringify({ schema: 1, kdfVersion: 1, codec: reverse?'owned-reverse-request-v1':'owned-offer-v2', network: 'mainnet', role: 'leader', direction: reverse?'wow-for-ltc':'ltc-for-wow',
    walletScope32: scope, approvalID32: h(24), approvalCommitment32: h(14), backendIdentity32: h(15), storeNamespace32: h(13) });
  const descriptor = JSON.stringify({ schema: reverse?2:1, ownerDescriptorJson,
    session: { walletScope32: scope, scope32: h(25), offerId28: '01'.repeat(28), leaderMessaging33: '02' + h(26), followerMessaging33: '03' + h(27),
      leaderRoute32: h(28), followerRoute32: h(29), deadline: '2000000000',...(reverse?{reverseOrigin:'reverse-requester-leader-v1'}:{}) }, publicContextJson: '{}', session32: session, protocolNamespace32: namespace,
    graphDigest32: graph, templateCommitment32: h(16), peerViewCommitment32: h(30), createdCheckpointDigest32: h(22), createdCheckpointRevision: '1',
    sourceV3Digest32: h(31), sourceV3Revision: '1', msg3Digest32: h(32), reservation: { operationId: op, planDigest, authorityHistory: history } });
  const locatorId = nativeRecoveryLocatorId(descriptor);
  const ack = { schema: 1 as const, locatorId, descriptorDigest32: digest(enc.encode(descriptor)), session32: session, protocolNamespace32: namespace,
    graphDigest32: graph, msg3Digest32: h(32), sourceV3Digest32: h(31), operation32: h(33), intent32: h(34), preparedDigest32: h(35),
    checkpointRevision: '2', checkpointDigest32: h(36) };
  const ch = { schema: 1 as const, namespace: cc.namespace, genesis: h(37), revision: 1 };
  const locator = cc.seal({ ...ch, kind: 'locator', id: locatorId, revision: 2, phase: 'Ready', descriptor, descriptorDigest32: ack.descriptorDigest32, prepared: ack });
  const ca = cc.seal({ ...ch, kind: 'anchor', id: 'anchor', fingerprint: wallet.fingerprint });
  const ci = cc.seal({ ...ch, kind: 'index', id: 'index', entries: [{ id: locatorId, descriptorDigest32: ack.descriptorDigest32,
    revision: 2, envelopeDigest32: nativeRecoveryEnvelopeDigest(locator) }] });
  const policy = JSON.stringify({ schema: 1, wowDestination: 'W'.repeat(97), wowMaxFee: '1000', wowFeePerWeight: '100', wowFeeMask: '10', wowRestoreOrigin: '10',
    fundingValidUntil: '2000000000', wowMinConfirmations: 10, ltcLockMinConfirmations: 6, ltcReleaseMarginSeconds: 3600, refundSpendMinConfirmations: 6 });
  const sd = JSON.stringify({ schema: 1, session32: session, graphDigest32: graph, sourceV5Digest32: ack.checkpointDigest32, readyLocatorId: locatorId,
    readyPreparedDigest32: ack.preparedDigest32, settlementNamespace32: h(38), readyAcknowledgementDigest32: jd(ack), reservationOperation32: op,
    planDigest32: planDigest, authorityHistory32: history, backendIdentity32: h(15), unsignedLockTxid: unsignedTxid, policyJson: policy,
    policyDigest32: digest(enc.encode(policy)), recoveryDescriptorJson: descriptor, recoveryDescriptorDigest32: digest(enc.encode(descriptor)) });
  const caseId = settlementCaseId(sc.namespace, sd), inner = crypto.getRandomValues(new Uint8Array(80));
  const sh = { schema: 1 as const, namespace: sc.namespace, genesis: h(39), revision: 1 };
  const record = sc.seal({ ...sh, kind: 'case', id: caseId, revision: 2, descriptor: sd, phase: 'Ready', capsule: { ciphertextHex: bytesToHex(inner), digest32: digest(inner) } });
  const sa = sc.seal({ ...sh, kind: 'anchor', id: 'anchor', fingerprint: wallet.fingerprint });
  const si = sc.seal({ ...sh, kind: 'index', id: 'index', entries: [{ id: caseId, envelopeDigest32: settlementEnvelopeDigest(record), byteLength: record.ciphertext.length }] });
  const state = { schema: 1 as const, namespace: lc.namespace, genesis: h(40), revision: 1, fence: h(41), operations: [{ authority, protocol,
    id: op, state: 'ReservedUnsigned' as const, plan, planDigest, attempted: false, wire: null, txid: null, wireDigest: null }] };
  const { ciphertext, ...lh } = lc.seal(state);
  const latch = { schema: 1, fingerprint: wallet.fingerprint, namespace: lc.namespace, genesis: state.genesis, state: 'Enrolled' };
  const book = { version: 1, usedReceiveHigh: -1, receiveHigh: 0, changeNext: 0, changeUsedHigh: -1 }, child = crypto.getRandomValues(new Uint8Array(80));
  const bundle = validateNativeSettlementBackupBundle({ schema: 1, kind: 'ready-maker-backup', fingerprint: wallet.fingerprint,
    selected: { caseId, descriptorJson: sd, descriptorDigest32: digest(enc.encode(sd)), locatorId, protocolNamespace32: namespace },
    source: { sourceCommit40: '01'.repeat(20), nativeInputsDigest32: h(42), productWasmDigest32: h(43), productGlueDigest32: h(44), walletWasmDigest32: h(45), algorithmId: NATIVE_SETTLEMENT_BACKUP_ALGORITHM },
    nativeMetadata: { schema: 1, tag: 'leader-settlement', session32: session, graphDigest32: graph, preparationDigest32: h(46), capsuleDigest32: h(47),
      checkpointDigest32: digest(inner), checkpointRevision: '1', unsignedLockTxid: unsignedTxid, fundingReady: false, fundingObserved: false, watchAcknowledged: false,
      messageExpiresAt: { msg4: '2000000000', msg5: '2000000000' }, fundingValidUntil: '2000000000', wowWatchAddress: 'W'.repeat(97), wowRestoreOrigin: '10',
      effects: ['msg4', 'msg5', 'refund', 'refund-spend'].map((kind, n) => ({ kind, digest32: h(50 + n), attempts: 0, state: 'prepared' })) },
    components: { ltc: { namespace32: lc.namespace, ledger: { ...lh, ciphertextHex: bytesToHex(ciphertext) },
      latch: { present: true, value: latch, digest32: cd(latch) }, addressBook: { present: true, value: book, digest32: cd(book) } },
      catalog: { namespace32: cc.namespace, anchor: serializeBackupEnvelope(ca), index: serializeBackupEnvelope(ci), locators: [serializeBackupEnvelope(locator)] },
      settlement: { namespace32: sc.namespace, anchor: serializeBackupEnvelope(sa), index: serializeBackupEnvelope(si), cases: [serializeBackupEnvelope(record)] },
      child: { namespace32: namespace, fence: { present: true, value: { version: 1, token32: h(60), state: 'released' } }, record: { present: true, ciphertextHex: bytesToHex(child), digest32: digest(child) } } } });
  return { ks, wallet, storage, codec, bundle, lc, state, cc, sc, ca, ci, locator, sa, si, record, child, namespace, locatorId, caseId, close() { codec.close(); ks.lock(); } };
}

