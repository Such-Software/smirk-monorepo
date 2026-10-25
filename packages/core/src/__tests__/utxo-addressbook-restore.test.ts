import assert from 'node:assert/strict';
import test from 'node:test';
import { restoreLtcBookFromNativeBackup } from '../utxo-addressbook';
import { InMemoryStorage } from '../state/platform';
import type { UnlockedWallet } from '../keystore';
test('caller labels cannot write an address book or invoke a storage accessor',async()=>{
 let reads=0,writes=0;const storage=new InMemoryStorage();storage.readPresence=async()=>{reads++;return{present:false};};storage.set=async()=>{writes++;};
 await assert.rejects(restoreLtcBookFromNativeBackup(storage,{} as UnlockedWallet,{type:'native-settlement-restore'}));
 assert.equal(reads,0);assert.equal(writes,0);
});
