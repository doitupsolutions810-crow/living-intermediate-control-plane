import { spawn } from 'node:child_process';
import path from 'node:path';

export function createControl12PolicyBridge({
  repositoryPath = process.env.AVRONE_CONTROL12_LATTICE_OPS_PATH,
  python = process.env.AVRONE_CROW_OS_PYTHON || 'python3',
  timeoutMs = 10000
} = {}) {
  const configured = Boolean(repositoryPath);
  return {
    configured,
    async authorize({ agent = 'researcher', capabilities, environment = 'sandbox' }) {
      if (!configured) {
        throw Object.assign(
          new Error('CONTROL12 policy bridge is not configured; set AVRONE_CONTROL12_LATTICE_OPS_PATH'),
          { statusCode: 503, code: 'CONTROL12_POLICY_NOT_CONFIGURED' }
        );
      }
      if (!Array.isArray(capabilities) || capabilities.length < 1 || capabilities.length > 32) {
        throw Object.assign(new Error('policy capability batch must contain 1-32 values'), {
          statusCode: 400, code: 'CONTROL12_POLICY_REQUEST_INVALID'
        });
      }
      const script = path.join(repositoryPath, 'control-plane', 'avrone_i2_policy_cli.py');
      const env = {
        ...process.env,
        PYTHONPATH: [path.join(repositoryPath, 'control-plane'), process.env.PYTHONPATH || ''].filter(Boolean).join(path.delimiter)
      };

      return await new Promise((resolve, reject) => {
        const child = spawn(python, [script], {
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true
        });
        let stdout = '';
        let stderr = '';
        let settled = false;
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          finish(new Error('CONTROL12 policy evaluation timed out'), 504, 'CONTROL12_POLICY_TIMEOUT');
        }, timeoutMs);

        function finish(error, statusCode = 500, code = 'CONTROL12_POLICY_FAILED', value = null) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (error) reject(Object.assign(new Error(error.message), { statusCode, code }));
          else resolve(value);
        }

        child.stdout.on('data', (chunk) => {
          stdout += chunk.toString('utf8');
          if (stdout.length > 16384) {
            child.kill('SIGKILL');
            finish(new Error('CONTROL12 policy helper returned oversized output'));
          }
        });
        child.stderr.on('data', (chunk) => {
          stderr += chunk.toString('utf8');
          if (stderr.length > 4096) stderr = stderr.slice(-4096);
        });
        child.on('error', (error) => finish(error));
        child.on('close', (code) => {
          if (code !== 0) {
            finish(new Error(stderr.trim() || ('CONTROL12 policy helper exited with code ' + code)));
            return;
          }
          try {
            const result = JSON.parse(stdout);
            if (result.schema !== 'avrone-i2.policy-batch-decision/v1' || typeof result.allowed !== 'boolean') {
              finish(new Error('CONTROL12 policy helper returned an invalid decision'));
            } else finish(null, 200, null, result);
          } catch {
            finish(new Error('CONTROL12 policy helper returned invalid JSON'));
          }
        });
        child.stdin.on('error', (error) => finish(error));
        child.stdin.end(JSON.stringify({ agent, capabilities, environment }));
      });
    }
  };
}
