import {lstatSync,readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';

// A second independent run can need the same extension ID while the first
// watches a funded payment. Never remove or change that worker's loaded files.
export function compareInstalled(reference:string,installed:string){
  const a=lstatSync(reference), b=lstatSync(installed);
  if(b.uid!==process.getuid?.() || (b.mode&0o022)) throw Error('Unsafe extension permissions');
  if(a.isDirectory() && b.isDirectory()){
    const expected=readdirSync(reference).sort(),actual=readdirSync(installed).sort();
    if(expected.length!==actual.length || expected.some((name,i)=>name!==actual[i]))throw Error('Extension files differ');
    for(const name of expected)compareInstalled(join(reference,name),join(installed,name));
  }else if(!a.isFile() || !b.isFile() || !readFileSync(reference).equals(readFileSync(installed))){
    throw Error('Installed extension differs from release ZIP');
  }
}
