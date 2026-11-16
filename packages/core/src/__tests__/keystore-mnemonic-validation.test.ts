/** Pure predicate caching with runtime-only wallet material. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { generateMnemonicPhrase, isValidMnemonic } from '../hd';
import { derivedKeysUsable, sessionSecretsUsable, WalletKeystore } from '../keystore';
import { InMemoryStorage } from '../state/platform';
import { sessionSecretsFixture } from './session-fixture';

async function predicateModel() {
  const source = await readFile(new URL('../keystore.ts', import.meta.url), 'utf8');
  const tree = ts.createSourceFile('keystore.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const names = new Set(['walletMnemonicValid', 'hasCompleteSigningMaterial', 'clearUnlockedWallet']);
  const statements = tree.statements.filter(node => ts.isFunctionDeclaration(node) && names.has(node.name?.text ?? '')
    || ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration => ['validatedWalletMnemonics', 'retainedLegacyCiphertexts'].includes(declaration.name.getText(tree))));
  const code = ts.transpileModule(statements.map(node => node.getText(tree).replace(/^export /, '')).join('\n'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let validations = 0, derivedChecks = 0, sessionChecks = 0, clearedBeforeWipe = false;
  let api: any;
  const factory = new Function('isValidMnemonic', 'derivedKeysUsable', 'sessionSecretsUsable', 'zeroKeysIfPossible', code
    + ';return {complete:hasCompleteSigningMaterial,clear:clearUnlockedWallet,cached:wallet=>validatedWalletMnemonics.has(wallet),retained:wallet=>retainedLegacyCiphertexts.has(wallet),retain:wallet=>retainedLegacyCiphertexts.set(wallet,"")}');
  api = factory((words: string) => { validations++; return isValidMnemonic(words); },
    (keys: any) => { derivedChecks++; return derivedKeysUsable(keys); },
    (secrets: any, fingerprint: string) => { sessionChecks++; return sessionSecretsUsable(secrets, fingerprint); },
    () => { clearedBeforeWipe = !api.cached(lastWallet) && !api.retained(lastWallet); });
  let lastWallet: any;
  return { ...api, validations: () => validations, derivedChecks: () => derivedChecks, sessionChecks: () => sessionChecks,
    clear(wallet: any) { lastWallet = wallet; api.clear(wallet); }, clearedBeforeWipe: () => clearedBeforeWipe };
}
function walletShape(): any {
  const bytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
  const privatePublic = (publicLength = 32) => ({ privateKey: bytes(32), publicKey: bytes(publicLength) });
  const privacy = () => ({ privateSpendKey: bytes(32), privateViewKey: bytes(32), publicSpendKey: bytes(32), publicViewKey: bytes(32) });
  return { mnemonic: generateMnemonicPhrase(), seed: bytes(64), fingerprint: 'synthetic',
    keys: { btc: privatePublic(33), ltc: privatePublic(33), xmr: privacy(), wow: privacy(), grin: privatePublic(), nostr: privatePublic(),
      enc: { xmr: { seed: bytes(32), publicKey: bytes(32) }, wow: { seed: bytes(32), publicKey: bytes(32) } } } };
}

test('unchanged words validate once while each read still checks mutable derived material', async () => {
  const model = await predicateModel(), wallet = walletShape();
  for (let i = 0; i < 1000; i++) assert.equal(model.complete(wallet), true);
  assert.equal(model.validations(), 1); assert.equal(model.derivedChecks(), 1000);
  wallet.keys.wow.privateSpendKey.fill(0);
  assert.equal(model.complete(wallet), false); assert.equal(model.cached(wallet), false);
  const readonly = { ...wallet, keys: {} }; assert.equal(model.complete(readonly), false);
});

test('changed words, new wallets and cleared wallets revalidate through the actual BIP39 predicate', async () => {
  const model = await predicateModel(), wallet = walletShape();
  assert.equal(model.complete(wallet), isValidMnemonic(wallet.mnemonic));
  const sameWords = { ...wallet }; assert.equal(model.complete(sameWords), true); assert.equal(model.validations(), 2);
  wallet.mnemonic += ' invalidword'; assert.equal(model.complete(wallet), isValidMnemonic(wallet.mnemonic));
  assert.equal(model.cached(wallet), false); assert.equal(model.validations(), 3);
  wallet.mnemonic = generateMnemonicPhrase(); assert.equal(model.complete(wallet), true); assert.equal(model.validations(), 4);
  const words = wallet.mnemonic; model.retain(wallet); assert.equal(model.retained(wallet), true); model.clear(wallet);
  assert.equal(model.cached(wallet), false); assert.equal(model.retained(wallet), false); assert.equal(model.clearedBeforeWipe(), true); assert.equal(model.complete(wallet), false);
  wallet.mnemonic = words; wallet.seed = crypto.getRandomValues(new Uint8Array(64));
  assert.equal(model.complete(wallet), true); assert.equal(model.validations(), 5);
});

test('seed zeroing and mutable session roots remain fresh checks outside mnemonic validation', async () => {
  const model = await predicateModel(), wallet = walletShape();
  assert.equal(model.complete(wallet), true); wallet.seed.fill(0); assert.equal(model.complete(wallet), false);
  delete wallet.mnemonic; delete wallet.seed;
  wallet.sessionSecrets = sessionSecretsFixture(wallet.fingerprint);
  assert.equal(model.complete(wallet), true); const checks = model.sessionChecks();
  assert.equal(model.complete(wallet), true); assert.equal(model.sessionChecks(), checks + 1);
  wallet.sessionSecrets.nostr.identityRoot = ''; assert.equal(model.complete(wallet), false);
  wallet.sessionSecrets = sessionSecretsFixture(wallet.fingerprint); wallet.sessionSecrets.btc.privateKey.fill(0);
  assert.equal(model.complete(wallet), false); assert.equal(model.cached(wallet), false);
});

test('the actual keystore still enforces expiry, wallet identity and lock followed by unlock', async () => {
  const keystore = new WalletKeystore(new InMemoryStorage()), password = crypto.getRandomValues(new Uint8Array(32)).join(',');
  const wallet = await keystore.createWallet({ mnemonic: generateMnemonicPhrase(), password, iterations: 1000 });
  assert.ok(keystore.getUnlocked() === wallet); assert.throws(() => keystore.assertUnlockedWallet({ ...wallet }));
  await keystore.lock(); assert.throws(() => keystore.getUnlocked());
  const reopened = await keystore.unlock(password); assert.ok(reopened !== wallet);
  assert.throws(() => keystore.assertUnlockedWallet(wallet)); assert.ok(keystore.getUnlocked() === reopened);
  reopened.sessionExpiresAtMs = Date.now() - 1; assert.throws(() => keystore.getUnlocked());
  assert.ok(reopened.mnemonic === undefined); assert.ok(reopened.seed === undefined);
});
