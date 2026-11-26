/** Browser fixture: the real Grin slatepack screens over a persisted session store. Fundless; no backend. */
import { render } from 'preact';
import { SessionStateStore, WebLocalStorage, RouteController } from '../../core/src';
import { StateProvider } from '../../ui/src/state/hooks';
import { GrinPasteIncomingWizard } from '../../ui/src/components/GrinPasteIncomingWizard';
import { SendWizard } from '../../ui/src/components/SendWizard';

const store = new SessionStateStore(new WebLocalStorage(localStorage));
const router = new RouteController(store);
const NEVER = async () => ({ ok: false as const, error: 'the fixture never signs, builds or broadcasts' });

(globalThis as unknown as { grinDraftFixture: unknown }).grinDraftFixture = {
  async mount(screen: 'paste' | 'send-exchange') {
    await store.load();
    if (screen === 'send-exchange') {
      await store.update((s) => {
        if (!s.wizards.send) s.wizards.send = { step: 3, startedAt: 1, fields: {
          fromAssetId: 'grin', toAddress: 'grin1fixture', amountText: '0.01',
          grinArmoredOutgoing: 'BEGINSLATEPACK. fixture outgoing ENDSLATEPACK.', grinSlateId: 'fixture-slate' } };
      });
    }
    const root = document.getElementById('root')!;
    render(
      <StateProvider store={store} router={router}>
        {screen === 'paste'
          ? <GrinPasteIncomingWizard assetId="grin" onSign={NEVER} onExit={() => {}} />
          : <SendWizard assetIds={['grin']} validateAddress={() => null} parseAmount={() => 10_000_000n}
              resolveBalance={() => 10n ** 10n} resolveFeeRates={async () => ({ slow: 1, normal: 1, fast: 1 }) as never}
              onGrinBuildSlate={NEVER as never} onGrinFinalize={NEVER as never} onExit={() => {}} />}
      </StateProvider>,
      root,
    );
    return true;
  },
};
