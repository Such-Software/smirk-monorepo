import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MainnetCampaignBudget } from '../fixtures/basicswap-mainnet-budget.mjs';
import { main, stockOperatorCause, verifyStockBudgetBinding } from './basicswap-native-mainnet-leader.mjs';
const digest = value => createHash('sha256').update(value).digest('hex');
const caseId = 'a'.repeat(64), oldCase = 'old-case-retained';
function syntheticCase() {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'stock-budget-public-')); fs.chmodSync(directory, 0o700);
  const location = path.join(directory, 'campaign');
  const campaign = { campaignId: 'existing-public-campaign', reviewDigest: 'b'.repeat(64), network: 'mainnet', caps: { LTC: '10000000', WOW: '100000000000000' } };
  const makeIntent = (asset, amount, fee, id, selected = caseId) => ({ intentId: id, caseId: selected, asset, amount, maxSourceFee: fee, sourceWalletScope: 'test-wallet-' + asset, backend: 'public-backend', targetIdentity: 'public-target' });
  const older = [makeIntent('LTC','1400000','2000','historic-ltc',oldCase),makeIntent('WOW','1400000000000','2000000000','historic-wow',oldCase)];
  const current = [makeIntent('LTC','101000','1000','current-ltc'),makeIntent('WOW','50000000000','1000000000','current-wow')];
  let owner = MainnetCampaignBudget.create(location, campaign);
  for (const row of older) owner.reserve(row);
  owner.reserve(current[0]); const allocation = Buffer.from(JSON.stringify(owner.reserve(current[1])) + '\n');
  const snapshot = owner.snapshot(); owner.close(); owner = MainnetCampaignBudget.open(location, campaign);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(location, 'checkpoint.json')));
  const publicCase = { case32: caseId, campaign32: campaign.reviewDigest, allocationDigest32: digest(allocation), proposal: { amount_from: '101000', amount_to: '50000000000' } };
  const review = { budget_scope: { campaign, intents: current }, allocation: { sha256: publicCase.allocationDigest32 } };
  return { directory, location, campaign, owner, allocation, checkpoint, publicCase, review, snapshot,
    close() { owner.close(); fs.rmSync(directory, { recursive: true }); } };
}
function check(value) { return verifyStockBudgetBinding(value.review, value.publicCase, value.allocation, value.checkpoint, value.snapshot, value.owner.snapshot()); }

test('default-null entry refuses before arguments, files or child activity', async () => {
  for (const args of [[], ['--review','/missing/public.json','--expect-review','c'.repeat(64)], ['--budget', 'forged']])
    await assert.rejects(main(args), error => stockOperatorCause(error) === 'case-admission-unavailable');
});
test('real existing budget retains its exclusive owner without reserving again', () => {
  const value = syntheticCase();
  try {
    const before = fs.readFileSync(path.join(value.location,'checkpoint.json'));
    const result = check(value); assert.equal(result.financialAuthority,false); assert.equal(result.sendPermission,false);
    assert.throws(() => MainnetCampaignBudget.open(value.location,value.campaign));
    assert.deepEqual(fs.readFileSync(path.join(value.location,'checkpoint.json')),before);
    assert.equal(value.owner.snapshot().reservations.filter(row => row.intent.caseId === oldCase).length,2);
  } finally { value.close(); }
});
test('complete original WOW bytes, both case intents, history and caps are independently compared', () => {
  const value=syntheticCase();
  try {
    check(value);
    for (const change of [
      v => {v.publicCase.allocationDigest32='d'.repeat(64);},
      v => {v.publicCase.campaign32='e'.repeat(64);},
      v => {v.publicCase.case32='f'.repeat(64);},
      v => {v.review.budget_scope.intents[0].maxSourceFee='1001';},
      v => {v.checkpoint.reservations.pop();},
      v => {v.snapshot.cumulativeReserved.WOW='1';},
      v => {v.snapshot.sendPermission=true;},
      v => {v.checkpoint.reservations[0].reportedTransactionId='9'.repeat(64);},
    ]) {
      const copy = { ...value, review: structuredClone(value.review), publicCase: structuredClone(value.publicCase),checkpoint: structuredClone(value.checkpoint),snapshot:structuredClone(value.snapshot) };
      change(copy); assert.throws(() => check(copy));
    }
    const recoded={...value,allocation:Buffer.from(JSON.stringify(JSON.parse(value.allocation)))};
    assert.throws(()=>check(recoded));
  } finally {value.close();}
});
test('actual storage drift loses the real owner and cannot mint a second dispatch snapshot', () => {
  const value=syntheticCase();
  try {
    fs.appendFileSync(path.join(value.location,'checkpoint.json'),' ');
    assert.throws(()=>check(value));assert.throws(()=>value.owner.snapshot());
  } finally {value.close();}
});
test('public comparator refuses accessor fields without invoking them', () => {
  const value=syntheticCase();let touched=false;
  try {
    Object.defineProperty(value.review.budget_scope,'campaign',{get(){touched=true;throw new Error('not observed');}});
    assert.throws(()=>check(value));assert.equal(touched,false);
    assert.equal(stockOperatorCause(new Error('untrusted payload')),'underlying-cause-withheld');
  } finally {value.close();}
});
