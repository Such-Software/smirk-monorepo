/**
 * Generate synthetic funded v0.3.2 custody, signed by the shipped wallet WASM.
 * Invoke with: node --import tsx packages/e2e/scripts/v032-funded-fixture.mjs <unpacked-old-Chrome> <new-private-directory> [ltc-wow|btc-xmr]
 * Requires the repository Node dependencies and the offline Rust dependencies used by check-v032-native-recovery.py.
 * Keep only the three encrypted/credential test inputs that remain; remove the directory after both package checks.
 */
import assert from 'node:assert/strict';
import { createHash, hkdfSync, randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import {
  readFile,
  writeFile,
  mkdir,
  symlink,
  copyFile,
  rename,
  rm,
  stat,
  readdir,
} from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const revision = 'c598d23636a6d5d999565881cfad95502e404f2d';
const [baselineArg, dirArg, pair = 'ltc-wow'] = process.argv.slice(2);
if (!baselineArg || !dirArg || process.argv.length > 5 || !['ltc-wow', 'btc-xmr'].includes(pair))
  throw Error('Supply the unpacked shipped Chrome release and a new private fixture directory, optionally followed by ltc-wow or btc-xmr.');
const asset = pair === 'btc-xmr' ? 'xmr' : 'wow';
const baseline = resolve(baselineArg),
  dir = resolve(dirArg);
const checkout = join(dir, 'source'),
  bound = join(dir, 'wallet-bound');
const hex = (b) => Buffer.from(b).toString('hex');
const id = () => hex(randomBytes(32));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const read = async (name, at = bound) => JSON.parse(await readFile(join(at, name), 'utf8'));
const put = (name, value, at = bound) =>
  writeFile(join(at, name), value, { mode: 0o600, flag: 'wx' });
const putJson = (name, value, at = bound) => put(name, JSON.stringify(value), at);
const old = (relative) => import(pathToFileURL(join(checkout, 'packages', relative)).href);
const getOld = (relative) =>
  execFileSync('git', ['show', revision + ':' + relative], {
    cwd: root,
    maxBuffer: 1024 * 1024 * 16,
  });
const raw = await readFile(join(baseline, 'wasm/smirk_wasm_bg.wasm'));
assert.ok(
  hash(raw) === 'd986cbcc324aed244b948ef28f9b5ae78429f8baf61aab72ace26e952c8f310f',
  'Wrong released wallet WASM.',
);
assert.ok(
  hash(await readFile(join(baseline, 'wasm/smirk_wasm.js'))) ===
    '7a2d6908ccc138a3a3d687d49ebb07d349f69a4a6ee17f4d9b0f19a4af6a00a7',
  'Wrong released wallet glue.',
);
assert.ok(
  hash(await readFile(join(baseline, 'native-swap/swap_core_bg.wasm'))) ===
    'e046b6418de8d6b8547bc3d0e81ff9eaa6e8827d594a1b5a4a32c6ee21af7d1b',
  'Wrong released swap WASM.',
);
process.umask(0o077);
await mkdir(dir, { mode: 0o700 });
let completed = false,
  worker,
  workerExit;
try {
  await mkdir(checkout);
  const archive = execFileSync(
    'git',
    [
      'archive',
      revision,
      'packages/core/src',
      'packages/wasm/src',
      'packages/core/package.json',
      'packages/wasm/package.json',
      'tsconfig.base.json',
    ],
    { cwd: root, maxBuffer: 32 * 1024 * 1024 },
  );
  execFileSync('tar', ['-x', '-C', checkout], { input: archive });
  await symlink(join(root, 'node_modules'), join(checkout, 'node_modules'));
  const pkg = join(checkout, 'crates/smirk-wasm/pkg');
  await mkdir(pkg, { recursive: true });
  await copyFile(join(baseline, 'wasm/smirk_wasm.js'), join(pkg, 'smirk_wasm.js'));
  await put('package.json', JSON.stringify({ type: 'module' }), checkout);
  // Reuse the original sender-side UTXO/ring constructor to sign against local synthetic inputs.
  const fixtureSource = getOld('packages/e2e/fixtures/native-follower-wallet.ts').toString('utf8');
  const start = fixtureSource.indexOf('function publicOutputFixture('),
    stop = fixtureSource.indexOf('export async function initializeRole(', start);
  assert.ok(start > 0 && stop > start);
  const imports = fixtureSource
    .split('\n')
    .filter((l) => l.startsWith('import ') && l.includes('@noble/'));
  await put(
    'public-input.ts',
    imports.join('\n') + '\nexport ' + fixtureSource.slice(start, stop),
    checkout,
  );
  const { generateMnemonicPhrase, mnemonicToSeed } = await old('core/src/hd.ts');
  const { createKeystore, unlockKeystore, WalletKeystore } = await old('core/src/keystore.ts');
  const { initializeWithArtifactDigest, walletPrivacySpend, monero } = await old('wasm/src/index.ts');
  const { selectFollowerWowInputs, buildFollowerWowPlan } = await old(
    'core/src/payments/wow-follower-plan.ts',
  );
  const {
    wowSpendPlanDigest,
    privacyLedgerNamespace,
    privacySpendKind,
    wowSpendContext,
    validateWowNativeSummary,
    validateWowLedgerSnapshot,
  } = await old('core/src/payments/wow-spend-ledger-record.ts');
  const {
    nativeFollowerPurposeDigest,
    nativeFollowerOriginalNamespace,
    nativeFollowerBackupSourceFacts,
  } = await old('core/src/swaps/basicswap/follower-backup.ts');
  const { nativePairFromAlgorithm } = await old('core/src/swaps/basicswap/chain-pair.ts');
  const { encodeSpendLedgerBackup } = await old('core/src/payments/spend-ledger-backup.ts');
  const { InMemoryStorage } = await old('core/src/state/platform.ts');
  const { publicOutputFixture } = await import(
    pathToFileURL(join(checkout, 'public-input.ts')).href
  );
  await initializeWithArtifactDigest(raw);
  const signer = walletPrivacySpend.forAsset(asset);
  const phrase = generateMnemonicPhrase(),
    seed = mnemonicToSeed(phrase),
    pw = randomBytes(24);
  const key = await createKeystore(phrase, hex(pw));
  const fingerprint = Buffer.from(key.fingerprint, 'hex');
  const domain = (s) => Buffer.from(s + '\0');
  const scope = createHash('sha256')
    .update(Buffer.concat([domain('Smirk/native-wallet-scope/v1'), fingerprint, Buffer.of(1)]))
    .digest();
  const secret = Buffer.from(
    hkdfSync(
      'sha256',
      seed,
      scope,
      Buffer.concat([domain('Smirk/native-wallet-root/v1'), scope]),
      32,
    ),
  );
  await put('wallet32', scope, dir);
  await put('root32', secret, dir);
  seed.fill(0);
  secret.fill(0);
  worker = spawn(
    'python3',
    [join(root, 'packages/core/scripts/check-v032-native-recovery.py'), '--synthetic-profile', dir, '--pair', pair],
    { cwd: root, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let errorTail = '';
  worker.stderr.setEncoding('utf8');
  worker.stderr.on('data', (chunk) => { errorTail = (errorTail + chunk).slice(-2048); });
  const nativeFailure = (stage) => {
    const location = errorTail.match(/did not pass at (crates\/[a-zA-Z0-9_./-]+\.rs:\d+:\d+)\./)?.[1];
    return Error(`Original native producer stopped ${stage}${location ? ' at ' + location : ''}.`);
  };
  workerExit = new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.once('close', (code, signal) => resolve({ code, signal }));
  });
  const waitFor = async (name) => {
    while (true) {
      try {
        await stat(join(bound, name));
        return;
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
      const ended = await Promise.race([workerExit, delay(100).then(() => null)]);
      if (ended) throw nativeFailure('before ' + name);
    }
  };
  await waitFor('base-ready');
  const wallet = await unlockKeystore(key, hex(pw));
  const meta = await read('base-metadata.json'),
    request = await read('preparation.json'),
    keys = wallet.keys[asset];
  const payment = {
    address: request.address,
    amount: request.amountAtoms,
    negotiatedRatePer1000: '260000000',
    maxFee: '1000000000',
  };
  const publicSpend = hex(keys.publicSpendKey),
    publicView = hex(keys.publicViewKey);
  const { unspent, random } = publicOutputFixture(publicSpend, publicView);
  const out = unspent.outputs[0];
  const image = monero.deriveOutputKeyImage(
    hex(keys.privateViewKey),
    hex(keys.privateSpendKey),
    out.tx_pub_key,
    0,
    out.public_key,
    0,
    0,
  );
  const inputs = selectFollowerWowInputs(
    unspent,
    new Map([[out.public_key, JSON.parse(image).data]]),
    new Set(),
    payment,
  );
  const { plan, queryDigest32 } = buildFollowerWowPlan(
    inputs,
    { outputs: random.amount_outs.flatMap((row) => row.outputs) },
    {
      walletPublicSpend32: publicSpend,
      walletPublicView32: publicView,
      changeAddress: wallet.addresses[asset],
    },
    payment,
    asset,
  );
  const scopeParts = [id(), meta.baseCapsuleDigest32, meta.policyDigest32];
  const sha = createHash('sha256');
  for (const part of scopeParts) {
    const size = Buffer.alloc(8);
    size.writeBigUInt64BE(BigInt(part.length));
    sha.update(size).update(part);
  }
  const purpose = {
    schema: 1,
    bindingDigest32: sha.digest('hex'),
    targetDigest32: meta.targetDigest32,
    recoveryPolicyDigest32: meta.policyDigest32,
    baseCapsuleDigest32: meta.baseCapsuleDigest32,
    queryDigest32,
  };
  const namespace = privacyLedgerNamespace(wallet.fingerprint, asset),
    genesis = id(),
    fence = id();
  const authority = {
    session32: meta.session32,
    walletGeneration: 1,
    providerGeneration: 1,
    clientGeneration: 1,
    backendIdentity32: id(),
    url: 'https://127.0.0.1:18443/api/v1',
    dialect: 'namespaced',
    fence,
    reservationRevision: 1,
    validUntil: String(Math.floor(Date.now() / 1000) + 3600),
  };
  const row = {
    id32: id(),
    kind: privacySpendKind(asset, 'Follower'),
    phase: 'Reserved',
    plan,
    planDigest32: wowSpendPlanDigest(plan),
    purpose,
    authorityHistory: [authority],
    preparation: null,
    signed: null,
    observation: null,
  };
  const snapshot = {
    schema: 1,
    ...(asset === 'xmr' ? { asset } : {}),
    namespace,
    genesis,
    revision: 1,
    fence,
    operations: [row],
  };
  const context = wowSpendContext(snapshot, row);
  const prepared = signer.prepare(
    context,
    keys.privateViewKey.slice(),
    keys.privateSpendKey.slice(),
  );
  const ps = validateWowNativeSummary(prepared.summary, snapshot, row, prepared.prepared);
  const signed = signer.signExact(
    context,
    prepared.prepared.slice(),
    keys.privateViewKey.slice(),
    keys.privateSpendKey.slice(),
  );
  const ss = validateWowNativeSummary(
    signed.summary,
    snapshot,
    row,
    prepared.prepared,
    signed.wire,
  );
  signer.validateSigned(
    context,
    prepared.prepared.slice(),
    signed.wire.slice(),
    ss.txid32,
    keys.privateViewKey.slice(),
    keys.privateSpendKey.slice(),
  );
  row.phase = 'Signed';
  row.preparation = {
    algorithm32: ps.algorithm32,
    completeContext32: ps.completeContext32,
    digest32: ps.preparationDigest32,
    recipeHex: hex(prepared.prepared),
    feeAtoms: ps.fee,
    keyImages: ps.keyImages32,
    unsignedDigest32: ps.unsignedDigest32,
  };
  row.signed = {
    wireHex: hex(signed.wire),
    txid: ss.txid32,
    wireDigest32: ss.wireDigest32,
    preparationDigest32: ps.preparationDigest32,
    attempts: [],
  };
  validateWowLedgerSnapshot(snapshot, namespace);
  await putJson('signed-association.tmp', {
    operation32: row.id32,
    plan32: row.planDigest32,
    purpose32: nativeFollowerPurposeDigest(purpose),
    transaction32: ss.txid32,
    wire32: ss.wireDigest32,
  });
  await rename(join(bound, 'signed-association.tmp'), join(bound, 'signed-association.json'));
  const done = await workerExit;
  if (done.code !== 0) throw nativeFailure('after signing');
  const storage = new InMemoryStorage();
  await storage.set('smirk_keystore_v1', key);
  const owner = new WalletKeystore(storage),
    reopened = await owner.unlock(hex(pw));
  reopened.sessionExpiresAtMs = Date.now() + 180000;
  const ledger = snapshot,
    codec = await owner.capturePrivacyLedgerCodec(reopened, asset);
  const encrypted = encodeSpendLedgerBackup(codec.seal(ledger));
  const source = await read('source.json'),
    locator = await read('locator.json'),
    metadata = await read('funded-metadata.json');
  assert.equal(nativePairFromAlgorithm(source.algorithmId, 'follower-recovery').id, pair);
  const facts = nativeFollowerBackupSourceFacts(source);
  assert.ok(
    facts.source32 === metadata.source32 && facts.artifact32 === metadata.artifact32,
    'Original source tuple does not match native custody',
  );
  const latch = {
    schema: 1,
    fingerprint: key.fingerprint,
    namespace: ledger.namespace,
    genesis: ledger.genesis,
    state: 'Enrolled',
  };
  const native = {
    schema: 1,
    locatorJson: JSON.stringify(locator),
    checkpointHex: (await readFile(join(bound, 'funded-checkpoint'))).toString('hex'),
    metadataJson: JSON.stringify(metadata),
  };
  const bundle = {
    schema: 1,
    kind: 'native-follower-backup',
    fingerprint: key.fingerprint,
    source,
    native,
    wow: { ledger: encrypted, latch },
  };
  const backup = await owner.captureNativeFollowerBackupCodec(reopened);
  const sealed = backup.seal(bundle);
  backup.authenticate(backup.open(sealed));
  await put('signed.encrypted', sealed);
  const roles = ['outbox', 'protocol', 'recovery'];
  const namespaces = [
    locator.scope32,
    nativeFollowerOriginalNamespace(locator),
    locator.namespace32,
  ];
  const rows = [];
  for (const [i, name] of roles.entries())
    rows.push({
      namespace: namespaces[i],
      fence: (await readFile(join(bound, 'funded-' + name + '-fence'), 'utf8')).trim(),
      bytes: (await readFile(join(bound, 'funded-' + name))).toString('base64'),
    });
  await putJson('profile-install.json', {
    pair,
    key,
    rows,
    ledger: encrypted,
    latch,
    transactionId: metadata.signedDeposit.transaction32,
  });
  await put('disposable-password.bin', pw, dir);
  pw.fill(0);
  for (const name of await readdir(bound)) {
    if (!['signed.encrypted', 'profile-install.json'].includes(name)) await rm(join(bound, name));
  }
  for (const name of ['wallet32', 'root32', 'source'])
    await rm(join(dir, name), { recursive: true });
  completed = true;
  console.log('Verified signed v0.3.2 fixture. Private inputs saved in the requested directory.');
} finally {
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    worker.kill('SIGTERM');
    await workerExit;
  }
  if (!completed) await rm(dir, { recursive: true, force: true });
}
