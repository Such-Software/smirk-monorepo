import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

async function vaultFunctions(storage: { get(): Promise<unknown>; set(key: string, value: unknown): Promise<void> }) {
 const text=await readFile(new URL('../nostr-vault.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('vault.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
 const names=new Set(['loadVault','saveVault','restoreVaultBackup']);
 const source=tree.statements.filter((node):node is ts.FunctionDeclaration=>ts.isFunctionDeclaration(node)&&!!node.name&&names.has(node.name.text)).map(node=>node.getText(tree).replace(/^export /,'')).join('\n');
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 return new Function('storage','vaultStorageKey','looksLikeVault','initIdentityVault','parseVaultBackup','vaultCrypto','mergeVault',code+';return {loadVault,restoreVaultBackup};')(
  storage,()=> 'public-vault-slot',(value:unknown)=>value!==null,()=>({initial:true}),()=>({imported:true}),()=>({decrypt(){}}),(before:object,incoming:object)=>({...before,...incoming}),
 ) as {loadVault(key:unknown,assertCurrent:()=>void):Promise<unknown>;restoreVaultBackup(key:unknown,text:string,assertCurrent:()=>void):Promise<unknown>};
}
function deferred<T>() {let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};}

test('a retired captured wallet cannot initialize or restore a vault after its read',async()=>{
 for(const operation of ['load','restore'])for(const stored of [null,{existing:true}]){
  const read=deferred<unknown>(),entered=deferred<void>();let current=true,writes=0;
  const actual=await vaultFunctions({get:()=>{entered.resolve();return read.promise;},set:async()=>{writes++;}});
  const assertCurrent=()=>{assert(current,'captured wallet changed');};
  const pending=operation==='load'?actual.loadVault({},assertCurrent):actual.restoreVaultBackup({},'public synthetic backup',assertCurrent);
  await entered.promise;current=false;read.resolve(stored);await assert.rejects(pending);assert.equal(writes,0);
 }
});
test('a current captured wallet can restore and every write remains guarded',async()=>{
 const writes:unknown[]=[];let current=true;
 const actual=await vaultFunctions({get:async()=>({existing:true}),set:async(_key,value)=>{assert(current);writes.push(value);}});
 const merged=await actual.restoreVaultBackup({},'public synthetic backup',()=>{assert(current);});
 assert.deepEqual(merged,{existing:true,imported:true});assert.deepEqual(writes,[merged]);
 current=false;await assert.rejects(actual.restoreVaultBackup({},'public synthetic backup',()=>{assert(current);}));assert.deepEqual(writes,[merged]);
});
