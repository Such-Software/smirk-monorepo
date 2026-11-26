/** Test-only projections. Production source and selector values are never changed. */
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

const selectors = {
 leader: ['reviewedOrdinaryLeaderAdmission','reviewedHistoricalLeaderSupport','reviewedOrdinaryDesktopLeaderAdmission','reviewedHistoricalDesktopLeaderSupport'],
 follower: ['reviewedOrdinaryBrowserFollowerAdmission','reviewedHistoricalBrowserFollowerSupport','reviewedOrdinaryDesktopFollowerAdmission','reviewedHistoricalDesktopFollowerSupport'],
 reverse: ['reviewedOrdinaryBrowserReverseMakerAdmission','reviewedHistoricalBrowserReverseMakerSupport','reviewedOrdinaryDesktopReverseMakerAdmission','reviewedHistoricalDesktopReverseMakerSupport','reviewedOrdinaryBrowserReverseRequesterAdmission','reviewedHistoricalBrowserReverseRequesterSupport','reviewedOrdinaryDesktopReverseRequesterAdmission','reviewedHistoricalDesktopReverseRequesterSupport'],
} as const;

/** Run the actual standalone parser/readers with explicit source data in a physical disposable module. */
export async function ordinarySourceFixture(kind: keyof typeof selectors, selected: Readonly<Record<string, unknown>>, run: (owner: any) => unknown): Promise<void> {
 const source = await readFile(new URL(`../internal/native-ordinary-${kind}-admission.ts`, import.meta.url), 'utf8');
 const tree = ts.createSourceFile('owner.ts',source,ts.ScriptTarget.Latest,true);
 const allowed = new Set<string>(selectors[kind]);
 for(const key of Object.keys(selected)) assert(allowed.has(key), 'Only this owner’s source selector may be projected');
 const replacements: {start:number;end:number;text:string}[]=[];
 for(const statement of tree.statements) if(ts.isVariableStatement(statement)) for(const declaration of statement.declarationList.declarations) {
  if(ts.isIdentifier(declaration.name) && allowed.delete(declaration.name.text)) {
   assert(declaration.initializer);
   replacements.push({start:declaration.initializer.getStart(tree),end:declaration.initializer.end,text:JSON.stringify(selected[declaration.name.text]??null)});
  }
 }
 assert.equal(allowed.size,0,'Every fixed selector must be found before executing a fixture');
 let projected=source;
 for(const row of replacements.sort((a,b)=>b.start-a.start)) projected=projected.slice(0,row.start)+row.text+projected.slice(row.end);
 projected=projected.replaceAll("'../swaps/basicswap/chain-pair'",JSON.stringify(new URL('../swaps/basicswap/chain-pair.ts',import.meta.url).href));
 const reverseDependencies=[['native-private-desktop-candidate','candidate.mjs'],['native-private-browser-candidate','browser-candidate.mjs']] as const;
 if(kind==='reverse')for(const [name,target] of reverseDependencies)projected=projected.replace("'./"+name+"'",JSON.stringify('./'+target));
 projected=projected.replace("'./native-build-admission'",JSON.stringify('./build-admission.mjs'));
 const code=ts.transpileModule(projected,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
 const directory=await mkdtemp(join(tmpdir(),'smirk-ordinary-source-'));
 try {
  if(kind==='reverse')for(const [name,target] of reverseDependencies){
   const dependency=await readFile(new URL('../internal/'+name+'.ts',import.meta.url),'utf8');
   const compiled=ts.transpileModule(dependency,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
   await writeFile(join(directory,target),compiled,{flag:'wx',mode:0o600});
  }
  const build=await readFile(new URL('../internal/native-build-admission.ts',import.meta.url),'utf8');
  await writeFile(join(directory,'build-admission.mjs'),ts.transpileModule(build.replaceAll('import.meta.__SMIRK_NATIVE_BUILD_ADMISSION__','globalThis.__TEST_NATIVE_BUILD_ADMISSION__'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText,{flag:'wx',mode:0o600});
  const path=join(directory,'owner.mjs');await writeFile(path,code,{flag:'wx',mode:0o600});await run(await import(pathToFileURL(path).href));
 }
 finally {await rm(directory,{recursive:true,force:true});}
}

/** Actual installation method, with a closed source switch and explicit dependency bindings. */
export async function closedLedgerInstall(coin:'ltc'|'wow', dependencies:Readonly<Record<string,unknown>>):Promise<(this:unknown,wallet:unknown)=>Promise<void>> {
 const source=await readFile(new URL(coin==='ltc'?'../payments/utxo-spend-ledger.ts':'../payments/wow-spend-ledger.ts',import.meta.url),'utf8');
 const tree=ts.createSourceFile('ledger.ts',source,ts.ScriptTarget.Latest,true);
 const name=coin==='ltc'?'WalletLtcSpendGate':'WalletWowSpendGate';
 const owner=tree.statements.find(node=>ts.isClassDeclaration(node)&&node.name?.text===name);
 assert(owner&&ts.isClassDeclaration(owner));
 const method=owner.members.find(node=>ts.isMethodDeclaration(node)&&node.name.getText(tree)==='install');
 assert(method&&ts.isMethodDeclaration(method));
 const fixed=coin==='ltc'?'LTC_SPEND_LEDGER_INSTALLATION_ENABLED':'WOW_SPEND_LEDGER_INSTALLATION_ENABLED';
 assert(!Object.hasOwn(dependencies,fixed));
 const code=ts.transpileModule(`const ${fixed}=false; class Probe {${method.getText(tree)}}; return Probe.prototype.install;`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 return new Function(...Object.keys(dependencies),code)(...Object.values(dependencies));
}
