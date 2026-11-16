// Regression test: with a token configured, /api/v1 GET endpoints
// require the same bearer auth as POST routes (they were served
// unauthenticated). /health stays public. With no token configured,
// requireAuth is a no-op — the long-standing posture for all routes.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const PORT = 4419;
const BASE = `http://127.0.0.1:${PORT}`;
let proc;

async function waitForHealth() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not come up');
}

before(async () => {
  proc = spawn(process.execPath, ['src/server.mjs'], {
    cwd: path.join(import.meta.dirname, '..'),
    env: {
      ...process.env,
      CONTROL12_PLATFORM_TOKEN: 'test-token',
      CONTROL12_PLATFORM_PORT: String(PORT),
      CONTROL12_PLATFORM_ROOT: mkdtempSync(path.join(tmpdir(), 'li-auth-'))
    },
    stdio: 'ignore'
  });
  await waitForHealth();
});

after(() => { proc?.kill(); });

test('GET /api/v1/* without a token is 401', async () => {
  for (const p of ['/api/v1/security/status', '/api/v1/attestation/statement',
                   '/api/v1/federation/snapshot', '/api/v1/components']) {
    const r = await fetch(BASE + p);
    assert.equal(r.status, 401, p);
  }
});

test('GET /api/v1/* with a wrong token is 401', async () => {
  const r = await fetch(`${BASE}/api/v1/security/status`, {
    headers: { authorization: 'Bearer wrong' }
  });
  assert.equal(r.status, 401);
});

test('GET /api/v1/* with the configured token is 200', async () => {
  const r = await fetch(`${BASE}/api/v1/security/status`, {
    headers: { authorization: 'Bearer test-token' }
  });
  assert.equal(r.status, 200);
});

test('GET /health stays public', async () => {
  const r = await fetch(`${BASE}/health`);
  assert.equal(r.status, 200);
});
