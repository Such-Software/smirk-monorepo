/** Fixed synthetic native failure and retirement, without a redemption tail. */
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runNativeErrorQualification,runnerFailure} from './basicswap-native-follower-wallet.mjs';
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))runNativeErrorQualification().catch(error=>{console.error(JSON.stringify(runnerFailure(error)));process.exitCode=1;});
