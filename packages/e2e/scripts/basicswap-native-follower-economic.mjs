/** Fixed synthetic economic workload with the existing loopback and artifact admission. */
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runEconomicQualification,runnerFailure} from './basicswap-native-follower-wallet.mjs';
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))runEconomicQualification().catch(error=>{console.error(JSON.stringify(runnerFailure(error)));process.exitCode=1;});
