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
async function actualBookWriteModel(){
 const ts=(await import('typescript')).default,{readFile}=await import('node:fs/promises');const source=ts.createSourceFile('book.ts',await readFile(new URL('../utxo-addressbook.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const declaration=source.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text==='UtxoAddressBook');assert(declaration&&ts.isClassDeclaration(declaration));
 const members=['key','runExclusive'].map(name=>{const member=declaration.members.find(node=>node.name?.getText(source)===name);assert(member);return member.getText(source);}).join('\n');
 const helpers=['storageKey','defaultState','parseState','validState','prepareLtcBookInstallation'].map(name=>{const node=source.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(node);return node.getText(source).replace('export ','');}).join('\n');
 const code=ts.transpileModule(helpers+`\nclass Actual {chain=Promise.resolve();constructor(storage){this.storage=storage;this.fingerprint='0'.repeat(64);this.asset='ltc';}\n${members}\n}`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 const {sameNativeBackupStorageRecord}=await import('../swaps/basicswap/settlement-backup-format');class Refusal extends Error{}
 return new Function('KEY_PREFIX','sameNativeBackupStorageRecord','assertLtcBookInstallationPermit','withUtxoBookMutation','LtcLedgerRefusal',code+';return {prepareLtcBookInstallation,Actual};')('inert-address-book:',sameNativeBackupStorageRecord,()=>{},(_storage:unknown,_fingerprint:unknown,asset:unknown,work:(enrolled:boolean)=>unknown)=>{assert.equal(asset,'ltc');return work(true);},Refusal);
}
test('actual address-book install and enrolled mutation accept Chrome sorted own data but reject changed inventory without getters',async()=>{
 const actual=await actualBookWriteModel();
 for(const bad of [undefined,'extra','missing','changed','accessor'])for(const atPhase of ['installation','mutation']){
  const storage=new InMemoryStorage();let reads=0,getters=0,writes=0;const get=storage.readPresence.bind(storage),set=storage.set.bind(storage);
  storage.set=async(key,value)=>{writes++;await set(key,Object.fromEntries(Object.entries(value as object).sort(([a],[b])=>a.localeCompare(b))));};
  storage.readPresence=async key=>{const value=await get(key);if(!value.present)return value;reads++;if(!bad||writes<(atPhase==='installation'?1:2))return value;
   const copy={...(value.value as Record<string,unknown>)};if(bad==='extra')copy.foreign=0;if(bad==='missing')delete copy.version;if(bad==='changed')copy.version=2;
   if(bad==='accessor')Object.defineProperty(copy,'receiveHigh',{enumerable:true,get(){getters++;throw undefined;}});return{present:true,value:copy};};
  if(bad&&atPhase==='installation'){await assert.rejects(actual.prepareLtcBookInstallation(storage,'0'.repeat(64),{}));assert.equal(getters,0);continue;}
  await actual.prepareLtcBookInstallation(storage,'0'.repeat(64),{});const book=new actual.Actual(storage);
  const mutate=()=>book.runExclusive((current:Record<string,number>)=>({next:{...current,changeNext:current.changeNext!+1},result:'advanced'}));if(bad)await assert.rejects(mutate());else assert.equal(await mutate(),'advanced');assert(reads>=3);assert.equal(getters,0);
 }
});
