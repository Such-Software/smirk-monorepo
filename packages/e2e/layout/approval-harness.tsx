import { render } from 'preact';
import { ApprovalScreen, type ApprovalApproval } from '../../ui/src/components/ApprovalScreen';
import { applyTheme, gameboyTheme } from '../../ui/src/themes';

const params = new URLSearchParams(location.search);
applyTheme(gameboyTheme);
if (params.get('font') === 'fallback') {
  document.documentElement.style.setProperty('--smirk-font-family', 'monospace');
}
const modal = params.has('modal');
if (!modal) document.documentElement.setAttribute('data-surface', 'approval');

window.__approvalClicks = [];
window.__approvalDecisions = [];
const long = params.has('long');
const requestOrigin = {
  origin: long ? `https://${'untrusted-origin-'.repeat(30)}.example` : 'https://play.wowne.ro',
  siteName: long ? `Untrusted ${'SiteName'.repeat(60)} <b>inert text</b>` : 'Wownero Game',
  favicon: '/broken-favicon.svg',
};
const screen = <ApprovalScreen
  request={modal || params.has('longMessage') ? {
    kind: 'signIn',
    origin: requestOrigin,
    message: 'Review this local sign-in message.\n'.repeat(100),
    requestedAssets: ['wow'],
    alreadyConnected: false,
  } : {
    kind: 'connect',
    origin: requestOrigin,
    requestedAssets: ['wow'],
  }}
  onApprove={async decision => { window.__approvalClicks.push('approve'); window.__approvalDecisions.push(decision); }}
  onDeny={() => window.__approvalClicks.push('deny')}
/>;

// Match the desktop BrowseTab approval container without opening a wallet or site.
render(modal ? <div role="dialog" aria-modal="true" style={{ position: 'fixed', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
  <div class="approval-modal-body" style={{ maxWidth: 420, width: '90%', maxHeight: '90%', overflow: 'auto', background: 'var(--smirk-bg)', border: '1px solid var(--smirk-border)', borderRadius: 8 }}>{screen}</div>
</div> : screen, document.getElementById('root')!);

declare global {
  interface Window {
    __approvalClicks: string[];
    __approvalDecisions: ApprovalApproval[];
  }
}
