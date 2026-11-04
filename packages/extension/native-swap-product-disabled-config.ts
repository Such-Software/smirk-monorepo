/** The sole disabled native product module emitted by browser builders. */
export const DISABLED_NATIVE_SWAP_PRODUCT_CONFIG_MODULE =
  'export const configuration=Object.freeze({enabled:false});export const loadProduct=()=>Promise.reject(new Error("Native swap product is disabled in this build."));';

export const DISABLED_READY_BACKUP_CONTINUITY_MODULE =
  'export const configuration=Object.freeze({enabled:false});';
