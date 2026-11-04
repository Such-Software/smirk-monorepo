/** One fixed synthetic portable recovery workload, never a release admission. */
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runPortableQualification,runnerFailure} from './basicswap-native-follower-wallet.mjs';
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))runPortableQualification().catch(error=>{console.error(JSON.stringify(runnerFailure(error)));process.exitCode=1;});
