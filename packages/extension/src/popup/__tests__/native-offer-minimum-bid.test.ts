import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import ts from 'typescript';
import { nativeChainPair, nativeOfferAmountsAccepted } from '@smirk/core';

/** The real validators from protocol-owner.tsx, lifted out so the test needs no wallet, wasm or DOM. */
async function validators() {
 const source = await readFile(new URL('../protocol-owner.tsx', import.meta.url), 'utf8'), ast = ts.createSourceFile('owner.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
 const functions = new Set(['plain', 'uint', 'proposal', 'reverseProposal']), constants = new Set(['digits', 'proposalKeys', 'MAX_U64']);
 const nodes = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name && functions.has(node.name.text)
  || ts.isVariableStatement(node) && node.declarationList.declarations.some(d => ts.isIdentifier(d.name) && constants.has(d.name.text)));
 assert.equal(nodes.length, functions.size + constants.size);
 const js = ts.transpileModule(nodes.map(node => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
 const deps = { nativeChainPair, nativeOfferAmountsAccepted, fail: (cause: string): never => { throw new Error(`refused: ${cause}`); } };
 return new Function('deps', `const{${Object.keys(deps).join(',')}}=deps;${js};return {proposal,reverseProposal};`)(deps) as
  { proposal(value: unknown, peer?: boolean): Record<string, string>; reverseProposal(value: unknown, peer?: boolean): Record<string, string> };
}
// A stock BasicSwap LTC-for-WOW offer of 0.005 LTC. Its form leaves the minimum bid at the 0.001 default.
const stock = () => ({ protocol_version: '8', coin_from: '3', coin_to: '9', amount_from: '500000', amount_to: '25000000000000', min_bid_amount: '100000',
 time_valid: '3600', lock_type: '2', lock_value: '172800', swap_type: '5', fee_from: '1000', fee_to: '260000000', deadline: '2000000000', message_nets: 'nostr' });
const refused = /refused: arguments/;

test('a stock offer with minimum bid 0.001 and amount 0.005 is admitted and taken as a full fill', async () => {
 const { proposal } = await validators();
 const taken = proposal(stock(), true);
 // The terms the taker binds and bids are the offer's own: the whole 0.005 LTC, never the 0.001 minimum.
 assert.equal(taken.amount_from, '500000'); assert.equal(taken.amount_to, '25000000000000'); assert.equal(taken.min_bid_amount, '100000');
 assert.ok(Object.isFrozen(taken));
 for (const minimum of ['1', '100000', '499999', '500000']) assert.equal(proposal({ ...stock(), min_bid_amount: minimum }, true).amount_from, '500000');
});
test('a peer offer whose minimum bid is zero or above its amount is refused', async () => {
 const { proposal } = await validators();
 for (const minimum of ['500001', '1000000', '0']) assert.throws(() => proposal({ ...stock(), min_bid_amount: minimum }, true), refused);
});
test('an offer this wallet authors stays full-fill only', async () => {
 const { proposal } = await validators();
 assert.throws(() => proposal(stock()), refused); assert.throws(() => proposal({ ...stock(), min_bid_amount: '499999' }), refused);
 assert.equal(proposal({ ...stock(), min_bid_amount: '500000' }).min_bid_amount, '500000');
});
test('a lower minimum bid never admits a total at or below the chain floor', async () => {
 const { proposal } = await validators();
 assert.throws(() => proposal({ ...stock(), amount_from: '100000', min_bid_amount: '100000' }, true), refused);
 assert.throws(() => proposal({ ...stock(), amount_to: '100000000' }, true), refused);
 // BTC for XMR: 0.0005 XMR is under the 0.001 XMR floor whatever the minimum bid says.
 assert.throws(() => proposal({ ...stock(), coin_from: '2', coin_to: '6', amount_to: '500000000' }, true), refused);
 assert.equal(proposal({ ...stock(), coin_from: '2', coin_to: '6', amount_to: '1000000001' }, true).amount_to, '1000000001');
});
test('privacy-first offers follow the same rule in offer order', async () => {
 const { reverseProposal } = await validators();
 // 0.5 WOW offered for 0.005 LTC with the stock 0.001 WOW default minimum.
 const reverse = { ...stock(), coin_from: '9', coin_to: '3', amount_from: '50000000000', amount_to: '500000', min_bid_amount: '100000000', fee_from: '260000000', fee_to: '1000' };
 const taken = reverseProposal(reverse, true); assert.equal(taken.amount_from, '50000000000'); assert.equal(taken.min_bid_amount, '100000000');
 assert.throws(() => reverseProposal({ ...reverse, min_bid_amount: '50000000001' }, true), refused);
 assert.throws(() => reverseProposal({ ...reverse, min_bid_amount: '0' }, true), refused);
 assert.throws(() => reverseProposal(reverse), refused);
 assert.equal(reverseProposal({ ...reverse, min_bid_amount: reverse.amount_from }).min_bid_amount, reverse.amount_from);
});
