import { render } from 'preact';
import { MessagesRoute } from '../../extension/src/popup/routes/messages';
import { installHarness } from './messages-harness-stubs';

installHarness();
// The route's custody/auth imports are replaced at bundle time. No seed is present.
render(<MessagesRoute wallet={{ fingerprint: 'fundless-ui-test' } as never} onBack={() => {}} />, document.getElementById('root')!);
