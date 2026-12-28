import { render } from 'preact';
import { useState } from 'preact/hooks';
import { SocialPayProvider, useSocialPay } from '../../extension/src/popup/social-pay';
import { TipMaker } from '../../ui/src/components/TipMaker';
import { MessagesRoute } from '../../extension/src/popup/routes/messages';
import { InboxTab, type InboxTabProps } from '../../ui/src/components/InboxTab';
import { applyTheme } from '../../ui/src/themes/apply';
import { defaultTheme, getTheme } from '../../ui/src/themes/registry';
import { installHarness } from './messages-harness-stubs';

installHarness();
declare global { interface Window { __layoutApplyTheme: (id: string) => void } }
window.__layoutApplyTheme = id => {
  const theme = getTheme(id);
  if (!theme) throw Error('Unregistered theme');
  applyTheme(theme);
};
applyTheme(defaultTheme);

// Public fixtures only. No keys, wallets or service calls.
const createdAt = new Date().toISOString();
const item = { slateId: 'synthetic-slate', counterpartyUserId: null, amountAtomic: 1000000000n,
  slatepack: 'INVALID', createdAt, expiresAt: new Date(Date.now() + 86400000).toISOString() };
const wallet = { fingerprint: 'fundless-ui-test' } as never;
function InboxHarness() {
  const [section, setSection] = useState<InboxTabProps['section']>('messages');
  const intent = useSocialPay()?.intent;
  if (intent) return <TipMaker pay={intent} assetIds={['btc']} resolveBalance={() => 15000n}
    parseAmount={() => null} onExit={() => {}} resolveRecipient={async () => { throw Error('Unexpected lookup'); }}
    onSubmit={async () => { throw Error('Unexpected funding'); }} />;
  return <InboxTab section={section} onSelect={setSection} onRefresh={() => {}}
    items={[{ ...item, kind: 'pending_to_sign', relayId: 'one' },
      { ...item, kind: 'pending_to_finalize', relayId: 'two' }]}
    tips={[{ tipId: 'fake', assetId: 'wow', amountAtomic: 100000000000n, senderDisplay: 'Alice',
      fundingConfirmations: 3, confirmationsRequired: 1, createdAt }]}
    onPasteSlatepack={() => {}} onPasteTipLink={() => {}} onCancel={() => {}}
    onOpenIncomingSign={() => {}} onOpenIncomingFinalize={() => {}} onClaimTip={() => {}}>
    <MessagesRoute wallet={wallet} />
  </InboxTab>;
}
render(<SocialPayProvider enabled><InboxHarness /></SocialPayProvider>, document.getElementById('root')!);
