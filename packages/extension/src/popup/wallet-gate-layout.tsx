import type { ComponentChildren } from 'preact';

/** Keep pre-wallet screens in one column at popup and full-tab widths. */
export function WalletGateLayout({ children, recovery }: { children: ComponentChildren; recovery: ComponentChildren }) {
  return <div class="wallet-gate" data-testid="wallet-gate">
    <main class="wallet-gate-content">{children}</main>
    <footer class="wallet-gate-recovery">{recovery}</footer>
  </div>;
}
