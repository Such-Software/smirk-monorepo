import { spawnSync } from 'node:child_process';

/** A nested Node test runner must start outside its parent's worker context.
 * Otherwise Node can skip the requested file and return success without tests.
 */
export function runNodeTestFile(file, testNamePattern, testSkipPattern) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const selection = testNamePattern === undefined ? [] : ['--test-name-pattern', testNamePattern];
  const omission = testSkipPattern === undefined ? [] : ['--test-skip-pattern', testSkipPattern];
  return spawnSync(process.execPath, ['--import', 'tsx', '--test', ...selection, ...omission, file], {
    env, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
  });
}
