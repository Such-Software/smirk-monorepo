import type { Page } from '@playwright/test';
export interface NativeCaptureBinding { readonly case32: string; readonly origin: string }
export interface NativeCaptureVerdict { readonly eligible: boolean; readonly epoch: string | null }
export function inspectNativeP2PFrame(binding: NativeCaptureBinding): NativeCaptureVerdict;
export function nativeP2PCaptureRestriction(case32: string, origin: string): Readonly<{
  inspect(page: Page): Promise<Readonly<NativeCaptureVerdict>>;
}>;
