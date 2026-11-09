/** Authenticated readonly mode observation. No enrollment, reservation, or mutation is exposed. */
import type { WalletKeystore, UnlockedWallet } from '@smirk/core';
import {LtcLedgerRefusal} from '../../core/src/payments/utxo-spend-ledger';
import { WowLedgerRefusal } from '../../core/src/payments/wow-spend-ledger-record';
export async function readControlledFundingLedgers(owner: Pick<WalletKeystore,'beginLtcSpend'|'beginWowSpend'>,wallet: UnlockedWallet,current:()=>void){
 current();const ltc=await owner.beginLtcSpend(wallet);let ltcMode:'legacy'|'ledger';
 try{current();ltc.assertCurrent();if(!['legacy','ledger'].includes(ltc.mode))throw Error('browser_funding_ltc_ledger_mode_unknown');ltcMode=ltc.mode;}finally{await ltc.close();}
 current();let wow:Awaited<ReturnType<WalletKeystore['beginWowSpend']>>|undefined,wowMode:'legacy'|'ledger'|'missing';
 try{wow=await owner.beginWowSpend(wallet);current();wow.assertCurrent();if(!['legacy','ledger'].includes(wow.mode))throw Error('browser_funding_wow_ledger_mode_unknown');wowMode=wow.mode;}
 catch(error){if(error instanceof WowLedgerRefusal&&error.cause==='ledger_enrollment_required'){current();wowMode='missing';}else throw error;}
 finally{if(wow)await wow.close();}
 current();return Object.freeze({schema:1,kind:'authenticated-wallet-ledger-modes',observedAt:Date.now(),walletFingerprint:wallet.fingerprint,ltc:Object.freeze({mode:ltcMode,currentAtObservation:true}),wow:Object.freeze({mode:wowMode,currentAtObservation:true}),leasesClosed:true,installationAttempted:false,financialAuthority:false});
}

/** Only fixed branded ledger causes cross the public owner boundary. */
export function controlledFundingLedgerFailure(error:unknown):string|undefined{
 if(error instanceof WowLedgerRefusal&&/^[a-z][a-z0-9_]{0,79}$/.test(error.cause))return 'browser_funding_wow_ledger_'+error.cause;
 if(error instanceof LtcLedgerRefusal&&/^[a-z][a-z0-9_]{0,79}$/.test(error.cause))return 'browser_funding_ltc_ledger_'+error.cause;
 if(error instanceof Error&&/^browser_funding_(?:ltc|wow)_ledger_mode_unknown$/.test(error.message))return error.message;
 return undefined;
}
