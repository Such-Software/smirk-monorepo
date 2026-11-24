import type { ComponentChildren } from 'preact';

const column = {
  width: '100%',
  maxWidth: 560,
  minWidth: 0,
  marginInline: 'auto',
  boxSizing: 'border-box',
} as const;

/** Share the wallet gate layout with the desktop shell, which has its own stylesheet. */
export function WalletGateLayout({ children, recovery }: { children: ComponentChildren; recovery?: ComponentChildren }) {
  return <div class="wallet-gate" data-testid="wallet-gate" style={{ display: 'flex', flexDirection: 'column', width: '100%', height: '100%', minWidth: 0, minHeight: 0 }}>
    <main class="wallet-gate-content" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0, overflowY: 'auto', padding: 16, boxSizing: 'border-box' }}>
      <div style={{ ...column, flexShrink: 0, marginBlock: 'auto' }}>
        {children}
        {recovery}
      </div>
    </main>
  </div>;
}
