declare module '@smirk/internal/native-swap-product-config' {
  export const configuration: Readonly<{ enabled: false }> | Readonly<{
    enabled: true;
    clientSourceCommit40: string;
    metadata: import('./native-swap-product-policy').NativeProductMetadata;
    walletWasmSha256?: string;
    wasmUrl: string;
  }>;
  export function loadProduct(): Promise<{
    default(input: { module_or_path: WebAssembly.Module }): Promise<unknown>;
    PlatformReverseMaker?: typeof import('@smirk/internal/protocol-owner-wasm').PlatformReverseMaker;
    PlatformReverseRequester?: typeof import('@smirk/internal/protocol-owner-wasm').PlatformReverseRequester;
    PlatformReverseLeader?: typeof import('@smirk/internal/protocol-owner-wasm').PlatformReverseLeader;
    PlatformReverseFollowerFundingOrigin?: typeof import('@smirk/internal/protocol-owner-wasm').PlatformReverseFollowerFundingOrigin;
    PlatformReverseLeaderFundingOrigin?: typeof import('@smirk/internal/protocol-owner-wasm').PlatformReverseLeaderFundingOrigin;
    PlatformOwnedFollower?: typeof import('@smirk/internal/protocol-owner-wasm').PlatformOwnedFollower;
    PlatformFollowerFundingOrigin?: typeof import('@smirk/internal/protocol-owner-wasm').PlatformFollowerFundingOrigin;
    PlatformFollowerRecoveryIssued?: typeof import('@smirk/internal/protocol-owner-wasm').PlatformFollowerRecoveryIssued;
    PlatformFollowerRecovery?: typeof import('@smirk/internal/protocol-owner-wasm').PlatformFollowerRecovery;
    PlatformOwnedJournal: typeof import('@smirk/internal/protocol-owner-wasm').PlatformOwnedJournal;
    PlatformHistoricalPrepared: typeof import('@smirk/internal/protocol-owner-wasm').PlatformHistoricalPrepared;
    PlatformSettledSources: typeof import('@smirk/internal/protocol-owner-wasm').PlatformSettledSources;
    PlatformLeaderSettlement: typeof import('@smirk/internal/protocol-owner-wasm').PlatformLeaderSettlement;
  }>;
}

declare module '@smirk/internal/ready-backup-continuity-qualification' {
  export const configuration:Readonly<{enabled:false}>|Readonly<{
    enabled:true;purpose:'synthetic-ready-saved-file-continuity';
    product:import('./native-swap-product-policy').NativeProductMetadata;
    walletJavaScriptDigest32:string;walletWasmDigest32:string;
  }>;
}
