import { spawn } from 'node:child_process';
import path from 'node:path';

export function createCrowLedgerBridge({
  repositoryPath = process.env.AVRONE_CROW_OS_REPO_PATH,
  home = process.env.AVRONE_CROW_OS_HOME,
  python = process.env.AVRONE_CROW_OS_PYTHON || 'python3',
  timeoutMs = 15000
} = {}) {
  const configured = Boolean(repositoryPath && home);
  return {
    configured,
    async appendEvent(event) {
      if (!configured) {
        throw Object.assign(
          new Error('Crow OS ledger bridge is not configured; set AVRONE_CROW_OS_REPO_PATH and AVRONE_CROW_OS_HOME'),
          { statusCode: 503, code: 'CROW_LEDGER_NOT_CONFIGURED' }
        );
      }
      const script = path.join(repositoryPath, 'tools', 'append_avrone_i2_event.py');
      const env = {
        ...process.env,
        CROW_OS_HOME: home,
        PYTHONPATH: [path.join(repositoryPath, 'src'), process.env.PYTHONPATH || ''].filter(Boolean).join(path.delimiter)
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
          finish(new Error('Crow OS ledger append timed out'), 504, 'CROW_LEDGER_TIMEOUT');
        }, timeoutMs);

        function finish(error, statusCode = 500, code = 'CROW_LEDGER_APPEND_FAILED', value = null) {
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
            finish(new Error('Crow OS ledger helper returned oversized output'));
          }
        });
        child.stderr.on('data', (chunk) => {
          stderr += chunk.toString('utf8');
          if (stderr.length > 4096) stderr = stderr.slice(-4096);
        });
        child.on('error', (error) => finish(error));
        child.on('close', (code) => {
          if (code !== 0) {
            finish(new Error(stderr.trim() || ('Crow OS ledger helper exited with code ' + code)));
            return;
          }
          try { finish(null, 200, null, JSON.parse(stdout)); }
          catch { finish(new Error('Crow OS ledger helper returned invalid JSON')); }
        });
        child.stdin.on('error', (error) => finish(error));
        child.stdin.end(JSON.stringify(event));
      });
    }
  };
}
