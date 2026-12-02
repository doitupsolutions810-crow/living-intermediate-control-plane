import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createPriceIntelligence, normalizeItemIdentity, PriceIntelligenceError } from '../src/research/price-intelligence.mjs';

function memoryStore(initial = []) {
  const records = [...initial];
  return {
    async readAll() { return records.map((item) => ({ ...item })); },
    async append(record) {
      const sequence = records.length;
      const entryHash = 'a'.repeat(63) + String(sequence % 10);
      records.push({ ...record });
      return { sequence, entry_hash: entryHash };
    }
  };
}

function sourceRecord(taskId, classification, sourceId) {
  const excerpt = 'Recorded official price for source ' + sourceId;
  return {
    task_id: taskId,
    data_classification: classification,
    verification_status: 'unverified',
    excerpt,
    source: {
      source_id: sourceId,
      content_sha256: createHash('sha256').update(excerpt).digest('hex')
    }
  };
}

const evidence = [
  sourceRecord('price-task-001', 'public', 'source-1'),
  sourceRecord('price-task-001', 'public', 'source-2'),
  sourceRecord('price-task-002', 'internal', 'internal-source')
];

const allowedPolicy = {
  async authorize({ agent, capabilities, environment }) {
    return {
      schema: 'avrone-i2.policy-batch-decision/v1',
      allowed: agent === 'analyst' && environment === 'sandbox' &&
        capabilities.includes('evidence.read') && capabilities.includes('price.observe'),
      decisions: []
    };
  }
};

function input(amount, sourceId = 'source-1', overrides = {}) {
  return {
    task_id: 'price-task-001',
    item_identity: 'MPN: ABC-123 ',
    merchant: 'Example Merchant',
    currency: 'USD',
    amount,
    tax_included: true,
    shipping_included: true,
    availability: 'in_stock',
    source_id: sourceId,
    ...overrides
  };
}

test('normalizes typed product identity and rejects ambiguous identity strings', () => {
  assert.equal(normalizeItemIdentity('MPN: ABC-123 '), 'mpn:abc-123');
  assert.throws(() => normalizeItemIdentity('generic product name'), /typed prefix/);
  assert.throws(() => normalizeItemIdentity('gtin:12345'), /8, 12, 13, or 14 digits/);
});

test('records price observations, appends audit event, and calculates comparable change', async () => {
  const priceStore = memoryStore();
  const events = [];
  const service = createPriceIntelligence({
    evidenceStore: memoryStore(evidence),
    priceStore,
    ledgerBridge: { async appendEvent(event) { events.push(event); } },
    policyBridge: allowedPolicy
  });
  const first = await service.observe(input(100));
  const second = await service.observe(input(110, 'source-2'));
  assert.equal(first.status, 'recorded_unverified');
  assert.equal(first.landed_cost, 100);
  assert.equal(first.relative_change, null);
  assert.equal(second.relative_change, 0.1);
  assert.equal(second.previous_comparable_observation.amount, 100);
  assert.equal(events.length, 4);
  assert.deepEqual(events.map((event) => event.event_type), [
    'policy.decision', 'market.price.observed',
    'policy.decision', 'market.price.observed'
  ]);
  assert.equal((await service.history({ itemIdentity: 'mpn:abc-123' })).length, 2);
});

test('does not compare values with different tax or shipping treatment', async () => {
  const service = createPriceIntelligence({
    evidenceStore: memoryStore(evidence),
    priceStore: memoryStore(),
    ledgerBridge: { async appendEvent() {} },
    policyBridge: allowedPolicy
  });
  await service.observe(input(100));
  const next = await service.observe(input(95, 'source-2', {
    tax_included: false,
    shipping_included: null
  }));
  assert.equal(next.previous_comparable_observation, null);
  assert.equal(next.relative_change, null);
  assert.equal(next.landed_cost, null);
});

test('requires a captured public source and rejects internal source observations', async () => {
  const service = createPriceIntelligence({
    evidenceStore: memoryStore(evidence),
    priceStore: memoryStore(),
    ledgerBridge: { async appendEvent() {} },
    policyBridge: allowedPolicy
  });
  await assert.rejects(
    () => service.observe(input(10, 'missing-source')),
    (error) => error instanceof PriceIntelligenceError && error.code === 'PRICE_SOURCE_NOT_FOUND'
  );
  await assert.rejects(
    () => service.observe(input(10, 'internal-source', { task_id: 'price-task-002' })),
    (error) => error instanceof PriceIntelligenceError && error.code === 'PRICE_SOURCE_NOT_FOUND'
  );
});

test('rejects unsupported currencies, negative amounts and policy denials', async () => {
  const service = createPriceIntelligence({
    evidenceStore: memoryStore(evidence),
    priceStore: memoryStore(),
    ledgerBridge: { async appendEvent() {} },
    policyBridge: { async authorize() { return { schema: 'avrone-i2.policy-batch-decision/v1', allowed: false, decisions: [] }; } }
  });
  await assert.rejects(() => service.observe(input(-1)), /non-negative/);
  await assert.rejects(() => service.observe(input(10, 'source-1', { currency: 'usd' })), /ISO 4217/);
  await assert.rejects(
    () => service.observe(input(10)),
    (error) => error instanceof PriceIntelligenceError && error.code === 'PRICE_POLICY_DENIED'
  );
});
