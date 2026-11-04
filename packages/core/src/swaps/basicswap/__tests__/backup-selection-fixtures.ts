import { recoveryDigest } from '../protocol-recovery';
import { settlementDigest } from '../settlement-record';
import { concatBytes,hexToBytes } from '@noble/hashes/utils';
const h=(n:number)=>n.toString(16).padStart(64,'0');
export function recoveryDescriptor(n:number){
 const session32=h(n),walletScope32=h(30);
 return JSON.stringify({schema:1,ownerDescriptorJson:JSON.stringify({schema:1,kdfVersion:1,codec:'owned-offer-v2',network:'mainnet',role:'leader',direction:'ltc-for-wow',walletScope32,approvalID32:h(31),approvalCommitment32:h(32),backendIdentity32:h(33),storeNamespace32:h(n+50)}),session:{walletScope32,scope32:h(34),offerId28:'01'.repeat(28),leaderMessaging33:'02'+h(35),followerMessaging33:'03'+h(36),leaderRoute32:h(37),followerRoute32:h(38),deadline:'2000000000'},publicContextJson:'{}',session32,protocolNamespace32:recoveryDigest(concatBytes(new TextEncoder().encode('Smirk/protocol-vault/async-namespace/v3'+String.fromCharCode(0)),hexToBytes(session32))),graphDigest32:h(39),templateCommitment32:h(40),peerViewCommitment32:h(41),createdCheckpointDigest32:h(42),createdCheckpointRevision:'1',sourceV3Digest32:h(43),sourceV3Revision:'1',msg3Digest32:h(44),reservation:{operationId:h(n+60),planDigest:h(45),authorityHistory:h(46)}});
}
export function settlementDescriptor(n:number,locator:string){
 const policyJson=JSON.stringify({schema:1,wowDestination:'W'.repeat(97),wowMaxFee:'1000000000',wowFeePerWeight:'260000',wowFeeMask:'10000',wowRestoreOrigin:'883200',fundingValidUntil:'2000000000',wowMinConfirmations:10,ltcLockMinConfirmations:6,ltcReleaseMarginSeconds:3600,refundSpendMinConfirmations:6});
 const recoveryDescriptorJson=recoveryDescriptor(n);
 return JSON.stringify({schema:1,session32:h(n),graphDigest32:h(39),sourceV5Digest32:h(52),readyLocatorId:locator,readyPreparedDigest32:h(53),settlementNamespace32:h(54),readyAcknowledgementDigest32:h(55),reservationOperation32:h(n+60),planDigest32:h(45),authorityHistory32:h(46),backendIdentity32:h(33),unsignedLockTxid:h(n+70),policyJson,policyDigest32:settlementDigest(new TextEncoder().encode(policyJson)),recoveryDescriptorJson,recoveryDescriptorDigest32:settlementDigest(new TextEncoder().encode(recoveryDescriptorJson))});
}
