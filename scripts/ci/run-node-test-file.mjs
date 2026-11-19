import { spawnSync } from 'node:child_process';

/** A nested Node test runner must start outside its parent's worker context.
 * Otherwise Node can skip the requested file and return success without tests.
 */
export function runNodeTestFile(file, testNamePattern, testSkipPattern, { timeoutMs = 60_000 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 180_000)
    throw new RangeError('Child test deadline must be a positive integer no greater than three minutes.');
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const selection = testNamePattern === undefined ? [] : ['--test-name-pattern', testNamePattern];
  const omission = testSkipPattern === undefined ? [] : ['--test-skip-pattern', testSkipPattern];
  return spawnSync(process.execPath, ['--import', 'tsx', '--test', ...selection, ...omission, file], {
    env, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024,
  });
}
