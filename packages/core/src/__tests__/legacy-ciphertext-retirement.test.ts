import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {WalletKeystore,unlockKeystore,type EncryptedKeystore} from '../keystore';
import {generateMnemonicPhrase} from '../hd';
import {InMemoryStorage} from '../state/platform';
import {deriveKeyFromPassword,hexToBytes,decrypt} from '../crypto';
import {backupEncryptedKeystore,backupHeader} from '../swaps/basicswap/settlement-backup';
import {priorV1UnlockKeystore,priorV1CreateKeystore} from './fixtures/prior-v1-keystore-unlock';
// Fresh, unfunded material is generated only inside these tests, never stored as source.
const password=()=>randomBytes(24).toString('hex');
const legacy={encryptedSeed:'ab'.repeat(120),encryptedBip39Seed:'cd'.repeat(104),seedSalt:'ef'.repeat(16),pbkdf2Iterations:100000,derivationVersion:2,oldAddressNote:'retained',unrecognized:{preserve:true}};
async function fixture(){const storage=new InMemoryStorage(),owner=new WalletKeystore(storage),mnemonic=generateMnemonicPhrase(),old=password(),next=password(),final=password();await owner.createWallet({mnemonic,password:old,iterations:1000});await storage.set('walletState',structuredClone(legacy));await storage.set('pendingSocialTips',{unrelated:'preserved'});await storage.set('grinPendingInvoice',{unrelated:'preserved'});return {storage,owner,mnemonic,old,next,final};}
async function payload(header:EncryptedKeystore,pwd:string){const key=await deriveKeyFromPassword(pwd,hexToBytes(header.salt),header.iterations);try{return JSON.parse(new TextDecoder().decode(decrypt(hexToBytes(header.encryptedMnemonic),key)));}finally{key.fill(0);}}

test('unknown legacy seed ciphertext survives backup and rotations without public/session leakage',async()=>{
 const {storage,owner,mnemonic,old,next,final}=await fixture();await owner.changePassword({currentPassword:old,newPassword:next,iterations:1000});
 const header=(await storage.get<EncryptedKeystore>('smirk_keystore_v1'))!,beacon=(await storage.get<Record<string,unknown>>('walletState'))!;
 assert.equal(Object.hasOwn(beacon,'encryptedSeed'),false);assert.equal(Object.hasOwn(beacon,'encryptedBip39Seed'),false);assert.deepEqual(beacon.unrecognized,legacy.unrecognized);assert.equal(beacon.derivationVersion,2);
 assert.deepEqual(await storage.get('pendingSocialTips'),{unrelated:'preserved'});assert.deepEqual(await storage.get('grinPendingInvoice'),{unrelated:'preserved'});
 const raw=await payload(header,next),capsule=JSON.parse(raw.legacyCiphertext);assert.ok(raw.mnemonic===mnemonic);for(const key of ['encryptedSeed','encryptedBip39Seed','seedSalt','pbkdf2Iterations','derivationVersion'] as const)assert.deepEqual(capsule[key],legacy[key]);
 assert.equal(JSON.stringify(header).includes(legacy.encryptedSeed),false);assert.ok(header.encryptedMnemonic.length<=4096);
 const archived=backupEncryptedKeystore(header);assert.equal(backupHeader(header.fingerprint,archived,256).encryptedKeystoreJson,archived);
 const restored=await unlockKeystore(JSON.parse(archived),next);assert.ok(restored.mnemonic===mnemonic);assert.equal(Object.hasOwn(restored,'legacyCiphertext'),false);assert.equal(JSON.stringify(restored).includes(legacy.encryptedSeed),false);
 await assert.rejects(unlockKeystore(header,old));
 // Execute the actual prior reader against real encrypted bytes, not a parser inference.
 await assert.rejects(priorV1UnlockKeystore(header,next),/mnemonic|word|invalid/i);
 owner.lock();await owner.unlock(next);await owner.changePassword({currentPassword:next,newPassword:final,iterations:1000});
 const last=(await storage.get<EncryptedKeystore>('smirk_keystore_v1'))!;assert.ok((await payload(last,final)).legacyCiphertext===raw.legacyCiphertext);
});

test('failed durable readback never retires the top-level legacy ciphertext',async()=>{
 const {storage,owner,mnemonic,old,next}=await fixture(),get=storage.get.bind(storage);let writes=0;const set=storage.set.bind(storage);
 storage.set=async(key,value)=>{if(key==='smirk_keystore_v1')writes++;return set(key,value);};storage.get=async<T>(key:string)=>{if(key==='smirk_keystore_v1'&&writes>0)throw Error('synthetic readback failure');return get<T>(key);};
 await assert.rejects(owner.changePassword({currentPassword:old,newPassword:next,iterations:1000}),error=>error instanceof Error&&/readback/.test(error.message)&&/both.*passwords/.test(error.message)&&/fresh unlock/.test(error.message));storage.get=get;
 assert.deepEqual(await storage.get('walletState'),legacy);assert.ok((await unlockKeystore((await storage.get<EncryptedKeystore>('smirk_keystore_v1'))!,next)).mnemonic===mnemonic);
});

test('oversized legacy capsule refuses before changing either envelope',async()=>{
 const {storage,owner,old,next}=await fixture(),before=await storage.get('smirk_keystore_v1');await storage.set('walletState',{...legacy,encryptedSeed:'ab'.repeat(3000)});
 await assert.rejects(owner.changePassword({currentPassword:old,newPassword:next,iterations:1000}),/backup envelope/);assert.deepEqual(await storage.get('smirk_keystore_v1'),before);assert.equal((await storage.get<typeof legacy>('walletState'))!.encryptedSeed.length,6000);
});

test('storage or wallet changes during proof preserve unknown legacy data',async()=>{
 for(const change of ['legacy','lock'] as const){const {storage,owner,old,next}=await fixture(),get=storage.get.bind(storage);let reads=0;
 storage.get=async<T>(key:string)=>{const value=await get<T>(key);if(key==='smirk_keystore_v1'&&++reads===2){if(change==='legacy')await storage.set('walletState',{...legacy,encryptedSeed:'01'.repeat(120)});else owner.lock();}return value;};
 await assert.rejects(owner.changePassword({currentPassword:old,newPassword:next,iterations:1000}));assert.ok(Object.hasOwn((await get<object>('walletState'))!,'encryptedSeed'));
 }
});

test('actual prior writer and reader remain compatible with current mnemonic-only wallets',async()=>{
 const mnemonic=generateMnemonicPhrase(),pwd=password(),header=await priorV1CreateKeystore(mnemonic,pwd,1000);
 assert.ok((await priorV1UnlockKeystore(header,pwd)).mnemonic===mnemonic);assert.ok((await unlockKeystore(header,pwd)).mnemonic===mnemonic);
});

test('a conflicting later legacy envelope refuses intact instead of replacing the retained capsule',async()=>{
 const {storage,owner,old,next,final}=await fixture();await owner.changePassword({currentPassword:old,newPassword:next,iterations:1000});const before=await storage.get('smirk_keystore_v1');
 const foreign={...legacy,encryptedSeed:'01'.repeat(120)};await storage.set('walletState',foreign);
 await assert.rejects(owner.changePassword({currentPassword:next,newPassword:final,iterations:1000}),/different retained/);assert.deepEqual(await storage.get('smirk_keystore_v1'),before);assert.deepEqual(await storage.get('walletState'),foreign);
});
