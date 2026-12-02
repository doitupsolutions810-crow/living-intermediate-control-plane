import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  createEvidenceStore,
  createFixtureResearchProvider,
  createResearchWorker,
  createTavilyProvider,
  ResearchWorkerError
} from '../src/research/worker.mjs';

const allowResearchPolicy = {
  async authorize({ agent, capabilities, environment }) {
    return {
      schema: 'avrone-i2.policy-batch-decision/v1',
      allowed: agent === 'researcher' && environment === 'sandbox' &&
        capabilities.every((capability) => ['research.search', 'evidence.write'].includes(capability)),
      decisions: []
    };
  }
};

const task = () => ({
  schema: 'avrone-i2.research-task/v1',
  task_id: 'research-task-001',
  objective: 'Collect and preserve source evidence for the test objective',
  actor: { id: 'local-operator', kind: 'user' },
  scope: { data_classification: 'public', allowed_domains: ['example.test'] },
  policy_profile: 'sandbox',
  budget: { max_steps: 10, max_duration_seconds: 30, max_cost_usd: 0 },
  deadline_at: '2026-12-04T12:00:00Z',
  requested_capabilities: ['research.search', 'research.fetch', 'evidence.write', 'verification.run']
});

test('fixture research worker stores provenance and writes Crow OS task/source/report events', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'avrone-i2-evidence-'));
  const store = createEvidenceStore({ directory });
  const events = [];
  const bridge = { async appendEvent(event) { events.push(event); return { seq: events.length - 1 }; } };
  const worker = createResearchWorker({
    provider: createFixtureResearchProvider(),
    evidenceStore: store,
    ledgerBridge: bridge,
    policyBridge: allowResearchPolicy
  });
  try {
    const report = await worker.run(task());
    assert.equal(report.status, 'evidence_collected_unverified');
    assert.equal(report.source_count, 2);
    assert.equal(report.claims.length, 0);
    assert.equal(report.verification.status, 'not_run');
    assert.deepEqual(events.map((event) => event.event_type), [
      'research.task.created',
      'research.source.captured',
      'research.source.captured',
      'research.report.published'
    ]);
    assert.ok(events.every((event) => event.schema === 'avrone-i2.event/v1'));
    const manifest = await store.verify();
    assert.equal(manifest.ok, true);
    assert.equal(manifest.entries, 2);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('worker rejects a result outside the declared domain allowlist', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'avrone-i2-domain-'));
  const store = createEvidenceStore({ directory });
  const worker = createResearchWorker({
    provider: {
      name: 'test',
      supportedClassifications: ['public'],
      async search() {
        return [{ url: 'https://not-allowed.example.net/article', content: 'should not be stored' }];
      }
    },
    evidenceStore: store,
    ledgerBridge: { async appendEvent() {} },
    policyBridge: allowResearchPolicy
  });
  try {
    const report = await worker.run(task());
    assert.equal(report.source_count, 0);
    assert.equal(report.skipped.domain_not_allowed, 1);
    assert.equal((await store.verify()).entries, 0);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('worker blocks sending internal data to a public-only provider', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'avrone-i2-classification-'));
  const store = createEvidenceStore({ directory });
  const internalTask = task();
  internalTask.scope.data_classification = 'internal';
  const worker = createResearchWorker({
    provider: {
      name: 'public-only',
      supportedClassifications: ['public'],
      async search() { throw new Error('must not be called for internal data'); }
    },
    evidenceStore: store,
    ledgerBridge: { async appendEvent() {} },
    policyBridge: allowResearchPolicy
  });
  try {
    await assert.rejects(
      () => worker.run(internalTask),
      (error) => error instanceof ResearchWorkerError && error.code === 'RESEARCH_DATA_CLASSIFICATION_BLOCKED'
    );
    assert.equal((await store.verify()).entries, 0);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('Tavily adapter requires an API key and returns extracted provider records', async () => {
  const missing = createTavilyProvider({ apiKey: '' });
  await assert.rejects(
    () => missing.search({ query: 'test' }),
    (error) => error instanceof ResearchWorkerError && error.code === 'RESEARCH_PROVIDER_NOT_CONFIGURED'
  );
  const calls = [];
  const provider = createTavilyProvider({
    apiKey: 'unit-test-key',
    fetchImpl: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return { ok: true, json: async () => ({ results: [{ url: 'https://example.test/source', content: 'excerpt' }] }) };
    }
  });
  const results = await provider.search({ query: 'source test', maxResults: 3 });
  assert.equal(results.length, 1);
  assert.equal(calls[0].url, 'https://api.tavily.com/search');
  assert.equal(calls[0].body.api_key, 'unit-test-key');
  assert.equal(calls[0].body.max_results, 3);
});

test('evidence manifest detects tampering before accepting additional writes', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'avrone-i2-tamper-'));
  const store = createEvidenceStore({ directory });
  try {
    await store.append({ evidence_id: 'one', excerpt: 'original' });
    await fs.writeFile(path.join(directory, 'evidence.jsonl'),
      JSON.stringify({ sequence: 0, previous_hash: null, record: { evidence_id: 'one', excerpt: 'tampered' }, entry_hash: '0'.repeat(64) }) + '\n');
    const reloaded = createEvidenceStore({ directory });
    await assert.rejects(() => reloaded.append({ evidence_id: 'two' }), /chain verification failed/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
