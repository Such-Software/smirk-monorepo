/** Explicit import requests. Scan keys are request-only view material. */
import type { ApiClient, ApiResponse } from './client';
import type { RestorePolicyName } from './capabilities';

export type RestoreAsset = 'xmr' | 'wow' | 'grin';
export interface RestoreLimits {
  version: 1;
  asset: RestoreAsset;
  network: string;
  height_unit: 'block-index';
  policy: RestorePolicyName;
  tip_height: number;
  minimum_start_height: number;
  maximum_start_height: number;
  date_selection: false;
}
export interface RestorePlanAsset {
  asset: RestoreAsset;
  network: string;
  mode: 'resume' | 'height';
  policy: RestorePolicyName;
  tip_height: number;
  minimum_start_height: number;
  maximum_start_height: number;
  saved_start_height: number | null;
  effective_start_height: number | null;
  result: 'permitted' | 'blocked';
  blocked_reason: string | null;
}
export interface RestorePlanResponse {
  version: 1;
  height_unit: 'block-index';
  backend_url: string;
  assets: RestorePlanAsset[];
}
export interface RestoreMethods {
  getRestoreLimits(asset: RestoreAsset): Promise<ApiResponse<RestoreLimits>>;
  planWalletRestore(params: { selections: Array<{
    asset: RestoreAsset; mode: 'resume' | 'height'; scan_key: string; start_height?: number; view_key?: string;
  }> }): Promise<ApiResponse<RestorePlanResponse>>;
}
export function createRestoreMethods(client: ApiClient): RestoreMethods {
  return {
    getRestoreLimits: (asset) => client.request(`/wallet/restore/limits?asset=${encodeURIComponent(asset)}`, { method: 'GET' }),
    planWalletRestore: (params) => client.request('/wallet/restore/plan', {
      method: 'POST', redirect: 'error', cache: 'no-store', body: JSON.stringify(params),
    }),
  };
}
