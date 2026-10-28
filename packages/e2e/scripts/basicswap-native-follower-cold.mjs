/** One fixed synthetic same-profile cold recovery case, with exact artifact admission. */
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runColdQualification,runnerFailure} from './basicswap-native-follower-wallet.mjs';
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))runColdQualification().catch(error=>{console.error(JSON.stringify(runnerFailure(error)));process.exitCode=1;});
