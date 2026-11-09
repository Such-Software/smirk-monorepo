/** Fixed current-producer fundless relocation. No release or financial admission. */
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {transportArguments,transportFailureCause,packCurrentQualification,importCurrentQualification} from './ordinary-forward-artifact-transport.mjs';
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const options=transportArguments(process.argv.slice(2));console.log(JSON.stringify(await (options.mode==='pack'?packCurrentQualification(options):importCurrentQualification(options))))}
 catch(error){console.error('Qualification artifact transport refused: '+transportFailureCause(error)+'. Original evidence and partial output remain retained.');process.exitCode=1;}
}
