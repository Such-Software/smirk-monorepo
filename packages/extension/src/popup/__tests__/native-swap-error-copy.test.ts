import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRawSwapRefusal, swapErrorCopy, swapErrorText } from '../native-swap-error-copy';

test('raw owner, session and pair refusals become plain words and keep their cause as a code', () => {
 const artifact = swapErrorCopy(Error('Protocol journal refused: artifact.'));
 assert.equal(artifact.code, 'artifact'); assert.doesNotMatch(artifact.what, /journal|artifact|refused/i); assert.ok(artifact.next.length > 0);
 assert.equal(swapErrorText('Protocol journal refused: artifact'), 'The swap engine could not verify the data for this step. Try again. If it keeps failing, continue from Saved swaps with your recovery file. (Code: artifact)');
 for (const cause of ['arguments', 'wallet', 'backend', 'clock', 'foreground', 'canceled', 'password', 'entropy', 'capability', 'artifact', 'storage', 'peer', 'busy', 'retirement']) {
  const copy = swapErrorCopy(`Protocol journal refused: ${cause}.`);
  assert.equal(copy.code, cause); assert.doesNotMatch(`${copy.what} ${copy.next}`, /Protocol journal|refused:/); assert.ok(copy.what && copy.next);
 }
 for (const cause of ['changed', 'closed', 'busy', 'unavailable', 'custody', 'surface', 'phase', 'record', 'outcome-unknown']) {
  const copy = swapErrorCopy(Error(`Native swap session refused: ${cause}.`));
  assert.equal(copy.code, cause); assert.doesNotMatch(`${copy.what} ${copy.next}`, /Native swap session|refused:/); assert.ok(copy.what && copy.next);
 }
 assert.equal(swapErrorCopy('Native chain pair refused: coin_ids.').code, 'coin_ids');
 assert.equal(swapErrorCopy('Protocol journal refused: leader storage refused.').what, swapErrorCopy('Protocol journal refused: storage.').what);
});
test('an unknown cause still reads as a sentence, and words written for people pass through unchanged', () => {
 const unknown = swapErrorCopy('Protocol journal refused: something-new.');
 assert.equal(unknown.code, 'something-new'); assert.equal(unknown.what, 'Smirk couldn’t confirm this step.');
 assert.equal(swapErrorText('The backend did not answer.'), 'The backend did not answer.'); assert.equal(isRawSwapRefusal('The backend did not answer.'), false);
 assert.equal(isRawSwapRefusal(Error('Native swap session refused: busy.')), true);
 for (const rejection of [undefined, { kind: 'OutcomeUnknown' }, Error('')])
  assert.equal(swapErrorText(rejection), 'Smirk couldn’t confirm this step. Check its status in Saved swaps before trying again.');
});
test('the copy never claims where funds are: a refusal alone does not prove whether a broadcast happened', () => {
 for (const family of ['Protocol journal refused', 'Native swap session refused']) for (const cause of ['backend', 'artifact', 'storage', 'outcome-unknown', 'busy', 'closed'])
  assert.doesNotMatch(swapErrorText(`${family}: ${cause}.`), /funds|nothing (was|has) (sent|left)|still in your wallet/i);
});

test('interrupted deposit preparation directs recovery without offering another attempt',()=>{
 const text=swapErrorText('Protocol journal refused: deposit-preparation-stopped.');
 assert.match(text,/before broadcast/);
 assert.match(text,/Saved swaps/);
 assert.doesNotMatch(text,/try again/i);
});

test('a privacy signing interruption opens the existing swap for review', () => {
 const copy = swapErrorCopy(new Error('WOW spend refused: operation_lifetime_or_module_changed.'));
 assert.equal(copy.code, 'operation_lifetime_or_module_changed');
 assert.match(copy.next, /Saved swaps/);
 assert.doesNotMatch(copy.what, /WOW|XMR|broadcast/);
});
