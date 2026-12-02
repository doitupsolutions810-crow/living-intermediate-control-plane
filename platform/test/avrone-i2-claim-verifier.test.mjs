import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { evaluateClaimEvidence, createClaimVerifier, ClaimVerifierError } from '../src/research/claim-verifier.mjs';

function evidence(evidenceId, host, excerpt, taskId = 'task-verify-001', classification = 'public') {
  const digest = createHash('sha256').update(excerpt).digest('hex');
  return {
    schema: 'avrone-i2.evidence-record/v1',
    evidence_id: evidenceId,
    task_id: taskId,
    data_classification: classification,
    source: {
      source_id: 'source-' + evidenceId,
      canonical_url: 'https://' + host + '/article',
      publisher: host,
      published_at: '2026-12-01T00:00:00.000Z',
      retrieved_at: '2026-12-02T00:00:00.000Z',
      source_class: 'unknown',
      access_method: 'api',
      content_sha256: digest
    },
    title: 'Evidence ' + evidenceId,
    excerpt,
    provider: 'fixture',
    verification_status: 'unverified'
  };
}

test('claim evidence adjudicator accepts exact excerpts and reports distinct source hosts', () => {
  const records = [
    evidence('ev-1', 'one.example.test', 'The listed service costs 20 USD per month.'),
    evidence('ev-2', 'two.example.test', 'The listed service costs 20 USD per month.')
  ];
  const report = evaluateClaimEvidence({
    taskId: 'task-verify-001',
    claims: [{
      claim_id: 'claim-1',
      proposition: 'The service costs 20 USD per month.',
      evidence: [
        { evidence_id: 'ev-1', relationship: 'supports', quote: 'costs 20 USD per month' },
        { evidence_id: 'ev-2', relationship: 'supports', quote: 'costs 20 USD per month' }
      ]
    }],
    evidenceRecords: records
  });
  assert.equal(report.claims[0].status, 'supported');
  assert.equal(report.claims[0].evidence_strength, 'multiple_distinct_hosts');
  assert.equal(report.claims[0].distinct_host_count, 2);
  assert.equal(report.confidence, null);
});

test('contradictory evidence is reported as mixed, not collapsed into agreement', () => {
  const records = [
    evidence('ev-support', 'one.example.test', 'The plan costs 20 dollars monthly.'),
    evidence('ev-refute', 'two.example.test', 'The plan costs 25 dollars monthly.')
  ];
  const report = evaluateClaimEvidence({
    taskId: 'task-verify-001',
    claims: [{
      claim_id: 'claim-price',
      proposition: 'The plan costs 20 dollars monthly.',
      evidence: [
        { evidence_id: 'ev-support', relationship: 'supports', quote: 'costs 20 dollars monthly' },
        { evidence_id: 'ev-refute', relationship: 'refutes', quote: 'costs 25 dollars monthly' }
      ]
    }],
    evidenceRecords: records
  });
  assert.equal(report.claims[0].status, 'mixed');
  assert.equal(report.summary.mixed, 1);
});

test('missing, cross-task and non-verbatim evidence is rejected', () => {
  const records = [evidence('ev-1', 'one.example.test', 'The source text contains the phrase verified excerpt.')];
  const report = evaluateClaimEvidence({
    taskId: 'task-verify-001',
    claims: [{
      claim_id: 'claim-reject',
      proposition: 'A statement without valid evidence.',
      evidence: [
        { evidence_id: 'missing', relationship: 'supports', quote: 'some sufficiently long quote' },
        { evidence_id: 'ev-1', relationship: 'supports', quote: 'this phrase is not in the source' }
      ]
    }],
    evidenceRecords: records
  });
  assert.equal(report.claims[0].status, 'insufficient_evidence');
  assert.equal(report.claims[0].rejected_evidence.length, 2);
  assert.equal(report.claims[0].accepted_evidence_count, 0);
});

test('task data classification cannot be downgraded during verification', () => {
  const records = [evidence('ev-internal', 'internal.example.test', 'Internal test evidence is present.', 'task-verify-001', 'internal')];
  assert.throws(
    () => evaluateClaimEvidence({
      taskId: 'task-verify-001',
      dataClassification: 'public',
      claims: [{ claim_id: 'claim-internal', proposition: 'Internal test evidence is present.', evidence: [] }],
      evidenceRecords: records
    }),
    (error) => error instanceof ClaimVerifierError && error.code === 'EVIDENCE_CLASSIFICATION_MISMATCH'
  );
});

test('claim verifier requires CONTROL12 and writes claim verification events to Crow OS', async () => {
  const records = [evidence('ev-internal', 'internal.example.test', 'Internal test evidence is present.', 'task-verify-001', 'internal')];
  const events = [];
  const verifier = createClaimVerifier({
    evidenceStore: { async readAll() { return records; } },
    ledgerBridge: { async appendEvent(event) { events.push(event); } },
    policyBridge: {
      async authorize({ agent, capabilities, environment }) {
        return {
          schema: 'avrone-i2.policy-batch-decision/v1',
          allowed: agent === 'verifier' && environment === 'sandbox' &&
            capabilities.includes('evidence.read') && capabilities.includes('verification.run'),
          decisions: []
        };
      }
    }
  });
  const report = await verifier.verify({
    taskId: 'task-verify-001',
    dataClassification: 'internal',
    claims: [{
      claim_id: 'claim-internal',
      proposition: 'Internal test evidence is present.',
      evidence: [{ evidence_id: 'ev-internal', relationship: 'supports', quote: 'Internal test evidence is present' }]
    }]
  });
  assert.equal(report.claims[0].status, 'supported');
  assert.equal(events.length, 1);
  assert.equal(events[0].event_type, 'research.claim.adjudicated');
  assert.equal(events[0].data_classification, 'internal');
});
