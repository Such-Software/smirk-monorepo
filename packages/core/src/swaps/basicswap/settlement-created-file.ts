import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {WalletKeystore, type UnlockedWallet, type NativeSettlementBackupCodec} from '../../keystore';
import {canonicalJson} from '../../state/session-state';
import {backupFail,type NativeSettlementCreatedArchive} from './settlement-backup';
import {createReadyBackupFileFlow, saveReadyBackupFile, reopenReadyBackupFile, consumeReadyBackupFileReadback,
  closeReadyBackupFileFlow,readyBackupFilePlatform, type ReadyBackupFileProof} from './settlement-backup-file-flow';
import {newCreatedColdChallenge,type CreatedColdChallenge} from './settlement-created-continuity';
import {withNativeCreatedArchiveSource} from './protocol-bridge-host';

/** Save and reopen through the normal browser/desktop file owner. The readback attests preservation only. */
export async function prepareCreatedArchiveFile(wallet:UnlockedWallet,codec:NativeSettlementBackupCodec,
 source:NativeSettlementCreatedArchive,signal:AbortSignal,assertOwner:()=>void) {
  const current=(owner=codec)=>{ assertOwner();WalletKeystore.assertNativeSettlementBackupCodec(owner,wallet);if(signal.aborted)return backupFail('changed'); };
  current();
  const file=await codec.preserveCreatedArchive(source);
  try{
    current();
    const flow=await createReadyBackupFileFlow(file,signal);
    const digest32=bytesToHex(sha256(file));
    const platform=readyBackupFilePlatform(flow);
    let proof:ReadyBackupFileProof|undefined,challenge:CreatedColdChallenge|undefined;
    let claimed=false;
    let phase:'ready-to-save'|'needs-reopen'|'pending-verification'|'verifying'|'preserved'|'closed'='ready-to-save';
    return Object.freeze({
      challenge(){
        assertOwner();if(signal.aborted||phase!=='preserved'||claimed)return backupFail('created_challenge');
        return challenge??=newCreatedColdChallenge(digest32);
      },
      claimColdReadback(reader:NativeSettlementBackupCodec,tag:string){
        current(reader);
        if(!challenge||claimed||phase!=='preserved')return backupFail('created_challenge');
        claimed=true;reader.verifyCompletedCreatedRestart(challenge,tag);current(reader);
        return Object.freeze({flow,ownerSignal:signal,get closed(){return phase==='closed'||signal.aborted;}});
      },
      view:()=>Object.freeze({phase:signal.aborted?'closed' as const:phase,platform}),
      async save(){assertOwner();proof=await saveReadyBackupFile(flow);assertOwner();phase=proof?'pending-verification':'needs-reopen';},
      async reopen(){assertOwner();proof=await reopenReadyBackupFile(flow);assertOwner();phase='pending-verification';},
      async verify(reader:NativeSettlementBackupCodec,expected:NativeSettlementCreatedArchive) {
        if(!proof||phase!=='pending-verification')return backupFail('file_required');
        phase='verifying';
        current(reader);
        const disk=consumeReadyBackupFileReadback(flow,proof);
        try{
          if(bytesToHex(sha256(disk))!==digest32)return backupFail('changed_between_passes');
          const original=await reader.openPreservedCreatedFile(disk);
          if(canonicalJson(original)!==canonicalJson(expected))return backupFail('changed_between_passes');
          const checked=await withNativeCreatedArchiveSource(wallet,original,signal,()=>current(reader),()=>new Uint8Array(0));
          checked.fill(0);current(reader);phase='preserved';
          return Object.freeze({kind:'created-backup-file-readback' as const,archiveDigest32:digest32,financialAuthority:false as const});
        }finally{disk.fill(0);}
      },
      close:()=>{phase='closed';proof=undefined;return closeReadyBackupFileFlow(flow);},
    });
  }finally{file.fill(0);}
}
