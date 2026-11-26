import {readFileSync} from 'node:fs';
import ts from 'typescript';
/** The real extensionPageOk source, bound to a fixture location. */
export function extensionPageOkFor(location:unknown,buildAdmission:unknown=null):(policyId:string,runtime:unknown)=>boolean{
 const source=readFileSync(new URL('../../../../core/src/internal/extension-page.ts',import.meta.url),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText.replace(/^import .*$/m,'').replace(/^export /m,'');
 return new Function('location','nativeBuildAdmission',code+';return extensionPageOk;')(location,()=>buildAdmission) as never;
}
