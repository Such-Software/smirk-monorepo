import type { PrivateTransportController } from '@smirk/core';
export type { PrivateTransportController, TorChoice, TorStatusView } from '@smirk/core';

export function getPrivateTransportController(): PrivateTransportController | undefined {
  return (globalThis as { __smirk_private_transport__?: PrivateTransportController }).__smirk_private_transport__;
}


export type DesktopTransportStartup = 'absent' | 'off' | 'on' | 'failed';

export function getDesktopTransportStartup(): DesktopTransportStartup | undefined {
  return (globalThis as { __smirk_private_transport_startup__?: DesktopTransportStartup }).__smirk_private_transport_startup__;
}
