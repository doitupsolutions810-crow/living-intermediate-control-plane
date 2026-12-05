import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCrowLedgerBridge } from '../src/research/crow-ledger-bridge.mjs';
import { createControl12PolicyBridge } from '../src/research/control12-policy-bridge.mjs';
import { createEvidenceStore } from '../src/research/worker.mjs';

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

test('research request crosses real policy and ledger bridges into a public checkpoint', {
  skip: !(crowConfigured && policyConfigured)
}, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'avrone-i2-integrated-'));
  const home = path.join(directory, 'home');
  const privateKey = path.join(directory, 'checkpoint-private.pem');
  const publicKey = path.join(directory, 'checkpoint-public.pem');
  const python = process.env.AVRONE_CROW_OS_PYTHON || 'python3';
  const crowRepo = process.env.AVRONE_CROW_OS_REPO_PATH;
  const env = { ...process.env, PYTHONPATH: path.join(crowRepo, 'src') };
  const run = (args, options = {}) => spawnSync(python, args, { encoding: 'utf8', env, ...options });
  let server;
  try {
    const setup = run(['-c', [
      'from pathlib import Path',
      'from cryptography.hazmat.primitives import serialization',
      'from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey',
      'from crow_os.runtime import Kernel',
      'import sys',
      'Kernel(Path(sys.argv[1]), production=False)',
      'key=Ed25519PrivateKey.generate()',
      'Path(sys.argv[2]).write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))',
      'Path(sys.argv[3]).write_bytes(key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo))'
    ].join(';'), home, privateKey, publicKey]);
    assert.equal(setup.status, 0, setup.stderr);
    const store = createEvidenceStore({ directory: path.join(directory, 'evidence') });
    server = spawn(process.execPath, [new URL('../src/server.mjs', import.meta.url).pathname], {
      env: {
        ...env,
        CONTROL12_PLATFORM_HOST: '127.0.0.1',
        CONTROL12_PLATFORM_PORT: '0',
        CONTROL12_PLATFORM_ROOT: path.join(directory, 'platform'),
        CONTROL12_PLATFORM_TOKEN: 'integration-test-token',
        CONTROL12_MTLS: '0',
        CONTROL12_TLS_CERT: '',
        AVRONE_CROW_OS_HOME: home,
        AVRONE_CROW_OS_PYTHON: python,
        AVRONE_RESEARCH_PROVIDER: 'fixture',
        AVRONE_RESEARCH_EVIDENCE_DIR: path.join(directory, 'evidence')
      },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const url = await new Promise((resolve, reject) => {
      let output = '';
      let errors = '';
      const timer = setTimeout(() => reject(new Error('control plane did not start: ' + errors)), 10000);
      server.stderr.on('data', (data) => { errors += data; });
      server.on('error', (error) => { clearTimeout(timer); reject(error); });
      server.on('exit', (code) => { clearTimeout(timer); reject(new Error(`control plane exited ${code}: ${errors}`)); });
      server.stdout.on('data', (data) => {
        output += data;
        const match = output.match(/on (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
    });
    const task = {
      schema: 'avrone-i2.research-task/v1',
      task_id: 'integrated-research-001',
      objective: 'Collect synthetic research evidence',
      actor: { id: 'local-operator', kind: 'user' },
      scope: { data_classification: 'public', allowed_domains: ['example.test'] },
      policy_profile: 'sandbox',
      budget: { max_steps: 10, max_duration_seconds: 30, max_cost_usd: 0 },
      deadline_at: '2099-12-04T12:00:00Z',
      requested_capabilities: ['research.search', 'evidence.write']
    };
    const deniedTask = { ...task, requested_capabilities: ['research.search'] };
    const request = (body, authorization = 'Bearer integration-test-token') => fetch(url + '/api/v1/research/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization },
      body: JSON.stringify({ task: body })
    });
    assert.equal((await request(task, 'Bearer wrong-token')).status, 401);
    const denied = await request(deniedTask);
    assert.equal(denied.status, 403);
    assert.equal((await denied.json()).code, 'RESEARCH_CAPABILITY_MISSING');
    assert.equal((await fs.readFile(path.join(home, 'ledger.jsonl'), 'utf8')), '');

    const response = await request(task);
    assert.equal(response.status, 200);
    const report = await response.json();
    assert.equal(report.status, 'evidence_collected_unverified');
    assert.equal(report.source_count, 2);
    assert.equal((await store.verify()).entries, 2);

    const tool = path.join(crowRepo, 'tools', 'ledger_checkpoint.py');
    const exported = run([tool, 'export', '--home', home, '--private-key', privateKey]);
    assert.equal(exported.status, 0, exported.stderr);
    const checkpoint = JSON.parse(exported.stdout);
    const events = checkpoint.ledger.trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(events.map((entry) => entry.kind), [
      'policy.decision', 'research.task.created', 'research.source.captured',
      'research.source.captured', 'research.report.published'
    ]);
    assert.equal(events[0].raw.payload.allowed, true);
    assert.deepEqual(events[0].raw.payload.capabilities, ['research.search', 'evidence.write']);
    assert.ok(events.every((entry) => entry.raw.task_id === task.task_id));
    assert.equal(events[4].raw.payload.evidence_manifest_tail_hash, (await store.verify()).tail_hash);

    await fs.unlink(privateKey);
    await fs.unlink(path.join(home, 'broker.secret'));
    const publicEnv = { PATH: process.env.PATH, PYTHONPATH: path.join(crowRepo, 'src') };
    const verify = (input) => run([tool, 'verify', '--public-key', publicKey], { input, env: publicEnv });
    const verified = verify(exported.stdout);
    assert.equal(verified.status, 0, verified.stderr);
    assert.equal(JSON.parse(verified.stdout).entries, 5);
    checkpoint.ledger = checkpoint.ledger.replace('integrated-research-001', 'integrated-research-002');
    const forged = verify(JSON.stringify(checkpoint));
    assert.notEqual(forged.status, 0);
    assert.match(forged.stderr, /invalid checkpoint signature/);
  } finally {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill('SIGTERM');
      await exited;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});
