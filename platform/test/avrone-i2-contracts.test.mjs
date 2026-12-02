import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateResearchTask, validateEvidenceDigest } from '../src/contracts/avrone-i2.mjs';

const validTask = () => ({
  schema: 'avrone-i2.research-task/v1',
  task_id: 'task-001',
  objective: 'Compare official service pricing and verify source dates',
  actor: { id: 'operator-1', kind: 'user' },
  scope: { data_classification: 'public', allowed_domains: ['api.exa.ai', 'api.tavily.com'] },
  policy_profile: 'sandbox',
  budget: { max_steps: 40, max_duration_seconds: 900, max_cost_usd: 2.5 },
  deadline_at: '2026-12-03T12:00:00Z',
  requested_capabilities: ['research.search', 'research.fetch', 'evidence.write', 'verification.run']
});

test('admits a well-formed bounded sandbox research task', () => {
  assert.deepEqual(validateResearchTask(validTask()), { valid: true, errors: [] });
});

test('rejects production policy profiles', () => {
  const task = validTask();
  task.policy_profile = 'production';
  const result = validateResearchTask(task);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes('only sandbox policy profile is admitted'));
});

test('rejects privilege escalation and unknown properties', () => {
  const task = validTask();
  task.requested_capabilities.push('deployment.execute:production', 'secret.read');
  task.unreviewed = true;
  const result = validateResearchTask(task);
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes('task contains unknown properties'));
  assert.ok(result.errors.includes('requested_capabilities contains an unsupported or duplicate capability'));
});

test('rejects unbounded budgets and malformed deadlines', () => {
  const task = validTask();
  task.budget.max_steps = 100000;
  task.budget.max_cost_usd = Infinity;
  task.deadline_at = 'tomorrow';
  assert.equal(validateResearchTask(task).valid, false);
});

test('rejects malformed evidence digests', () => {
  assert.equal(validateEvidenceDigest('a'.repeat(64)), true);
  assert.equal(validateEvidenceDigest('A'.repeat(64)), false);
  assert.equal(validateEvidenceDigest('not-a-digest'), false);
});

test('positive and negative research-task fixtures exercise the admission contract', async () => {
  const validUrl = new URL('../../schemas/avrone-i2/v1/fixtures/research-task.valid.json', import.meta.url);
  const invalidUrl = new URL('../../schemas/avrone-i2/v1/fixtures/research-task.invalid-production.json', import.meta.url);
  const valid = JSON.parse(await readFile(validUrl, 'utf8'));
  const invalid = JSON.parse(await readFile(invalidUrl, 'utf8'));
  assert.equal(validateResearchTask(valid).valid, true);
  assert.equal(validateResearchTask(invalid).valid, false);
});

test('shared contract bundle defines strict research, evidence, price, verification, attestation and event records', async () => {
  const schemaUrl = new URL('../../schemas/avrone-i2/v1/contracts.schema.json', import.meta.url);
  const bundle = JSON.parse(await readFile(schemaUrl, 'utf8'));
  for (const name of ['ResearchTask', 'Source', 'Claim', 'ClaimEvidenceLink', 'ClaimAdjudicationInput', 'EvidenceArtifact', 'EvidenceRecord', 'PriceObservation', 'VerificationRun', 'Attestation', 'Event']) {
    const definition = bundle.$defs[name];
    assert.ok(definition, `missing schema definition: ${name}`);
    assert.equal(definition.type, 'object');
    assert.equal(definition.additionalProperties, false);
    assert.ok(Array.isArray(definition.required) && definition.required.length > 0);
  }
  assert.equal(bundle.$defs.ResearchTask.properties.policy_profile.const, 'sandbox');
  assert.deepEqual(bundle.$defs.Event.properties.data_classification.enum, ['public', 'internal']);
});
