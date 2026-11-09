/** Existing local asset route. The fixed inline builder replaces this module with admitted public bytes. */
import { ensureWasmInit } from '../../extension/src/popup/wasm-init';
export function initializeControlledFundingWallet(): Promise<void> { return ensureWasmInit(); }
