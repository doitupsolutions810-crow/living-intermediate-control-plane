import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createCrowLedgerBridge } from '../src/research/crow-ledger-bridge.mjs';
import { createControl12PolicyBridge } from '../src/research/control12-policy-bridge.mjs';

const crowConfigured = Boolean(process.env.AVRONE_CROW_OS_REPO_PATH && process.env.AVRONE_CROW_OS_HOME);
const policyConfigured = Boolean(process.env.AVRONE_CONTROL12_LATTICE_OPS_PATH);

test('cross-repository CONTROL12 bridge admits research but denies production execution', { skip: !policyConfigured }, async () => {
  const bridge = createControl12PolicyBridge();
  const allow = await bridge.authorize({
    agent: 'researcher',
    capabilities: ['research.search', 'evidence.write'],
    environment: 'sandbox'
  });
  assert.equal(allow.allowed, true);

  const deny = await bridge.authorize({
    agent: 'researcher',
    capabilities: ['deployment.execute:production'],
    environment: 'sandbox'
  });
  assert.equal(deny.allowed, false);

  const verifier = await bridge.authorize({
    agent: 'verifier',
    capabilities: ['evidence.read', 'verification.run'],
    environment: 'sandbox'
  });
  assert.equal(verifier.allowed, true);

  const analyst = await bridge.authorize({
    agent: 'analyst',
    capabilities: ['evidence.read', 'price.observe'],
    environment: 'sandbox'
  });
  assert.equal(analyst.allowed, true);
});

test('cross-repository Crow OS bridge appends a signed event to the initialized ledger', { skip: !crowConfigured }, async () => {
  const bridge = createCrowLedgerBridge();
  const result = await bridge.appendEvent({
    schema: 'avrone-i2.event/v1',
    event_id: 'cross-repo-ci-event-001',
    occurred_at: new Date().toISOString(),
    task_id: 'cross-repo-ci-task-001',
    producer: 'avrone-i2-cross-repo-ci',
    correlation_id: 'cross-repo-ci-task-001',
    event_type: 'research.task.created',
    data_classification: 'public',
    payload: { purpose: 'contract integration test' }
  });
  assert.equal(result.ok, true);
  assert.equal(result.signed, true);
  assert.equal(result.sequence, 0);

  const verify = spawnSync(
    process.env.AVRONE_CROW_OS_PYTHON || 'python3',
    ['-c', [
      'import os',
      'from pathlib import Path',
      'from crow_os.ledger import Ledger',
      'from crow_os.signers import HmacSigner',
      'home=Path(os.environ["CROW_OS_HOME"])',
      'v=Ledger(home/"ledger.jsonl", signer=HmacSigner((home/"broker.secret").read_bytes())).verify()',
      'assert v["ok"], v',
      'assert v["entries"] == 1, v'
    ].join(';')],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        CROW_OS_HOME: process.env.AVRONE_CROW_OS_HOME,
        PYTHONPATH: [
          process.env.AVRONE_CROW_OS_REPO_PATH + '/src',
          process.env.PYTHONPATH || ''
        ].filter(Boolean).join(process.platform === 'win32' ? ';' : ':')
      }
    }
  );
  assert.equal(verify.status, 0, verify.stderr || verify.stdout);
});
