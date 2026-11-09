/** Public native initialization only. No wallet state, password, sender or source activation. */
import {initializeControlledFundingWallet} from './controlled-browser-funding-wallet';
import {ensureWasmInit} from '../../extension/src/popup/wasm-init';
import {walletWasmArtifactDigest} from '@smirk/wasm';
export async function inspectInlineFundingArtifact(){
 const previous=globalThis.fetch;let requests=0;globalThis.fetch=async()=>{requests++;throw Error('Public inline proof refuses fetch.');};
 try{await initializeControlledFundingWallet();const before=walletWasmArtifactDigest();await ensureWasmInit();const after=walletWasmArtifactDigest();return{before,after,localArtifactFetches:requests,walletStateRead:false,financialAuthority:false};}
 finally{globalThis.fetch=previous;}
}
