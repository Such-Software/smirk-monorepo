import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { requiredChecks, requireSourceChecks } from '../ci/source-gate.mjs';

const green = () => Object.fromEntries(requiredChecks.map(name => [name, { result: 'success' }]));

test('source aggregation requires successful evidence from every dependency', () => {
  assert.doesNotThrow(() => requireSourceChecks(green()));
  for (const name of requiredChecks) {
    for (const result of ['failure', 'cancelled', 'skipped', undefined, 'unknown']) {
      const needs = green(); needs[name] = { result };
      assert.throws(() => requireSourceChecks(needs), /result is/);
    }
    const missing = green(); delete missing[name];
    assert.throws(() => requireSourceChecks(missing), /no result/);
  }
  assert.throws(() => requireSourceChecks({ ...green(), future: { result: 'failure' } }), /future/);
  for (const absent of [undefined, null, [], {}]) assert.throws(() => requireSourceChecks(absent));
});

test('CI always aggregates every source job even when a dependency did not succeed', () => {
  const workflow = yaml.load(readFileSync(new URL('../../.gitea/workflows/ci.yml', import.meta.url), 'utf8'));
  const gate = workflow.jobs['source-gate'];
  assert.ok(gate);
  assert.match(gate.if, /always\(\)/);
  for (const name of Object.keys(workflow.jobs).filter(name => name !== 'source-gate')) {
    assert.ok(gate.needs.includes(name), `${name} must contribute to the source gate`);
  }
  for (const name of requiredChecks) assert.ok(gate.needs.includes(name), `${name} must produce evidence`);
  const step = gate.steps.find(item => item.run?.includes('scripts/ci/source-gate.mjs'));
  assert.ok(step);
  assert.equal(step.env.NEEDS_JSON, '${{ toJSON(needs) }}');
});

function requireNegotiationInputs(workflow) {
  const observed = new Set();
  for (const job of Object.values(workflow.jobs)) {
    let earlier = '';
    for (const step of job.steps ?? []) {
      const run = (step.run ?? '').replace(/\\\n\s*/g, ' ');
      for (const line of run.split('\n')) {
        if (line.includes('crates/swap-core/tests/negotiation_reference.py')) {
          assert.equal(step.if, undefined, 'negotiation comparison must run unconditionally');
          assert.notEqual(step['continue-on-error'], true, 'negotiation failure must fail its job');
          assert.equal(job.if, undefined, 'negotiation job must remain required');
          assert.ok(workflow.jobs['source-gate'].needs.includes(
            Object.entries(workflow.jobs).find(([, value]) => value === job)[0]), 'negotiation job must feed the source gate');
          const python = /"(\$RUNNER_TEMP\/[^"\s]+)\/bin\/python"/.exec(line);
          const binary = /--binary\s+target\/debug\/examples\/([a-z0-9_]+)/.exec(line);
          assert.ok(python && binary, 'comparison must name its interpreter and native fixture');
          assert.ok(earlier.includes(`python3 -m venv "${python[1]}"`), 'interpreter must be created earlier in the same job');
          assert.ok(earlier.includes(`"${python[1]}/bin/pip" install --only-binary=:all: -r crates/swap-core/tests/reference-requirements.txt`), 'same interpreter must receive the pinned oracle dependencies');
          assert.ok(earlier.split('\n').some(command => /cargo\s+build\b/.test(command)
            && /--locked\b/.test(command) && /-p\s+swap-core\b/.test(command)
            && command.includes(`--example ${binary[1]}`)), 'native fixture must be built earlier in the same job');
          observed.add(/--reference-id\s+([a-z0-9-]+)/.exec(line)?.[1] ?? 'legacy-0190');
        }
        earlier += line + '\n';
      }
    }
  }
  for (const reference of ['legacy-0190', 'modern-0192']) assert.ok(observed.has(reference), `${reference} must retain its differential consumer`);
}

test('both stock negotiation comparisons have earlier interpreter and native fixture producers in their own required job', () => {
  const workflow = yaml.load(readFileSync(new URL('../../.gitea/workflows/ci.yml', import.meta.url), 'utf8'));
  requireNegotiationInputs(workflow);
  const findModern = value => value.run?.includes('--reference-id modern-0192');
  const misplaced = structuredClone(workflow);
  const owningJob = Object.values(misplaced.jobs).find(job => job.steps?.some(findModern));
  const [modern] = owningJob.steps.splice(owningJob.steps.findIndex(findModern), 1);
  misplaced.jobs.typescript.steps.push(modern);
  assert.throws(() => requireNegotiationInputs(misplaced), /same job/);
  const premature = structuredClone(workflow);
  const producerJob = Object.values(premature.jobs).find(job => job.steps?.some(findModern));
  const [early] = producerJob.steps.splice(producerJob.steps.findIndex(findModern), 1);
  producerJob.steps.unshift(early);
  assert.throws(() => requireNegotiationInputs(premature), /same job/);
  const missingBinary = structuredClone(workflow);
  for (const job of Object.values(missingBinary.jobs)) for (const step of job.steps ?? []) {
    if (step.run) step.run = step.run.split('\n').filter(line => !(/cargo\s+build\b/.test(line)
      && line.includes('--example basicswap_negotiation_fixture'))).join('\n');
  }
  assert.throws(() => requireNegotiationInputs(missingBinary), /native fixture/);
  const omitted = structuredClone(workflow);
  for (const job of Object.values(omitted.jobs)) if (job.steps) job.steps = job.steps.filter(step => !findModern(step));
  assert.throws(() => requireNegotiationInputs(omitted), /retain its differential consumer/);
});
