import type { PrivateTransportController } from '@smirk/core';
export type { PrivateTransportController, TorChoice, TorStatusView } from '@smirk/core';

export const privateTransport: PrivateTransportController | undefined = (
  globalThis as { __smirk_private_transport__?: PrivateTransportController }
).__smirk_private_transport__;
