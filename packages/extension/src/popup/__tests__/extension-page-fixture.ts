import {readFile} from 'node:fs/promises';
import ts from 'typescript';
/** The real extensionPageOk source, bound to a fixture location. */
export async function extensionPageOkFor(location:unknown):Promise<(policyId:string,runtime:unknown)=>boolean>{
 const source=await readFile(new URL('../../../../core/src/internal/extension-page.ts',import.meta.url),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace(/^export /m,'');
 const holder:{location?:unknown}={};holder.location=location;
 return new Function('location',code+';return extensionPageOk;')(location) as never;
}
