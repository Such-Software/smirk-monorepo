import {sha256} from '@noble/hashes/sha256';
import {bytesToHex} from '@noble/hashes/utils';
import {WalletKeystore, type UnlockedWallet, type NativeSettlementBackupCodec} from '../../keystore';
import {backupFail,type NativeSettlementCreatedArchive} from './settlement-backup';
import {createReadyBackupFileFlow, saveReadyBackupFile, reopenReadyBackupFile, consumeReadyBackupFileReadback,
  closeReadyBackupFileFlow, type ReadyBackupFileProof} from './settlement-backup-file-flow';
import {withNativeCreatedArchiveSource} from './protocol-bridge-host';

/** Save and reopen through the normal browser/desktop file owner. The readback attests preservation only. */
export async function prepareCreatedArchiveFile(wallet:UnlockedWallet,codec:NativeSettlementBackupCodec,
 source:NativeSettlementCreatedArchive,signal:AbortSignal) {
  const current=(owner=codec)=>{ WalletKeystore.assertNativeSettlementBackupCodec(owner,wallet);if(signal.aborted)return backupFail('changed'); };
  current();
  const file=await codec.preserveCreatedArchive(source);
  try{
    current();
    const flow=await createReadyBackupFileFlow(file,signal);
    const digest32=bytesToHex(sha256(file));
    return Object.freeze({
      save:()=>saveReadyBackupFile(flow),
      reopen:()=>reopenReadyBackupFile(flow),
      async verify(proof:ReadyBackupFileProof,reader:NativeSettlementBackupCodec) {
        current(reader);
        const disk=consumeReadyBackupFileReadback(flow,proof);
        try{
          if(bytesToHex(sha256(disk))!==digest32)return backupFail('changed_between_passes');
          const original=await reader.openPreservedCreatedFile(disk);
          const checked=await withNativeCreatedArchiveSource(wallet,original,signal,()=>current(reader),()=>new Uint8Array(0));
          checked.fill(0);current(reader);
          return Object.freeze({kind:'created-backup-file-readback' as const,archiveDigest32:digest32,financialAuthority:false as const});
        }finally{disk.fill(0);}
      },
      close:()=>closeReadyBackupFileFlow(flow),
    });
  }finally{file.fill(0);}
}
