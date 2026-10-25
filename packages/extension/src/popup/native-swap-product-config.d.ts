declare module '@smirk/internal/native-swap-product-config' {
  export const configuration: Readonly<{ enabled: false }> | Readonly<{
    enabled: true;
    metadata: import('./native-swap-product-policy').NativeProductMetadata;
    wasmUrl: string;
  }>;
  export function loadProduct(): Promise<{
    default(input: { module_or_path: WebAssembly.Module }): Promise<unknown>;
    PlatformOwnedFollower?: typeof import('@smirk/internal/protocol-owner-wasm').PlatformOwnedFollower;
    PlatformOwnedJournal: typeof import('@smirk/internal/protocol-owner-wasm').PlatformOwnedJournal;
    PlatformHistoricalPrepared: typeof import('@smirk/internal/protocol-owner-wasm').PlatformHistoricalPrepared;
    PlatformLeaderSettlement: typeof import('@smirk/internal/protocol-owner-wasm').PlatformLeaderSettlement;
  }>;
}
