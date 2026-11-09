/** Public follower Session/UI qualification with an instrumented synthetic counterparty. */
import {runOrdinarySessionQualification,runnerFailure} from './basicswap-native-follower-wallet.mjs';
runOrdinarySessionQualification().catch(error=>{console.error(JSON.stringify(runnerFailure(error)));process.exitCode=1});
