import {assertSyntheticLiteralInitializer} from './synthetic-literal-data.mjs';
/** Fixed synthetic qualification projection. Never a production admission. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url), ts = require('typescript');
export const WOW_INSTALL_POLICY_SOURCE = 'packages/core/src/payments/wow-spend-ledger-policy.ts';
export const WOW_INSTALL_POLICY_COMPILED = 'packages/core/dist/payments/wow-spend-ledger-policy.js';
const hash = source => createHash('sha256').update(source).digest('hex');
function initializer(source, path, name, kinds = [ts.SyntaxKind.FalseKeyword]) {
  assert.equal(typeof source, 'string');
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true), found = [];
  const visit = node => { if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer) found.push(node.initializer); ts.forEachChild(node, visit); };
  visit(tree); assert.equal(found.length, 1); assert.ok(kinds.includes(found[0].kind));
  const declaration = found[0].parent, list = declaration.parent, statement = list.parent;
  assert.ok(ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(list) && (list.flags & ts.NodeFlags.Const)
    && ts.isVariableStatement(statement) && statement.parent === tree);
  if (name === 'WOW_SPEND_LEDGER_INSTALLATION_ENABLED') assert.ok(statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword));
  return { tree, node: found[0] };
}
/** Restrict the ordinary producer to false for this synthetic fixture, never enable it. */
export function projectSyntheticWowProducer(source, path) {
  assert.ok(['packages/core/src/payments/wow-spend-ledger.ts','packages/core/dist/payments/wow-spend-ledger.js'].includes(path));
  const { tree, node } = initializer(source, path, 'WOW_ORDINARY_OPERATION_PRODUCER_ENABLED', [ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.TrueKeyword]);
  const start = node.getStart(tree), end = node.end, projected = source.slice(0, start) + 'false' + source.slice(end);
  return { source: projected, provenance: { path, name: 'WOW_ORDINARY_OPERATION_PRODUCER_ENABLED', start, end,
    sourceSha256: hash(source), projectedSha256: hash(projected), syntheticOnly: true, restrictionOnly: true } };
}
export function projectSyntheticWowInstallation(source, path) {
  assert.ok(path === WOW_INSTALL_POLICY_SOURCE || path === WOW_INSTALL_POLICY_COMPILED);
  const { tree, node } = initializer(source, path, 'WOW_SPEND_LEDGER_INSTALLATION_ENABLED', [ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.TrueKeyword]);
  assertSyntheticLiteralInitializer(ts,tree,node);
  const start = node.getStart(tree), end = node.end, projected = source.slice(0, start) + 'true' + source.slice(end);
  assert.equal(projected.slice(0, start) + source.slice(start,end) + projected.slice(start + 4), source);
  return { source: projected, provenance: { path, name: 'WOW_SPEND_LEDGER_INSTALLATION_ENABLED', start, end,
    sourceSha256: hash(source), projectedSha256: hash(projected), syntheticOnly: true } };
}
