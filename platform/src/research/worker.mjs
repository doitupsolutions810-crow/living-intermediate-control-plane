import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { validateResearchTask } from '../contracts/avrone-i2.mjs';
import { createGrokBotResearchProvider } from './grok-bot-provider.mjs';

const MAX_EXCERPT_CHARS = 16000;
const MAX_RESULTS = 10;

export class ResearchWorkerError extends Error {
  constructor(message, statusCode = 500, code = 'RESEARCH_WORKER_ERROR') {
    super(message);
    this.name = 'ResearchWorkerError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  }
  return value;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonical(value) {
  return JSON.stringify(stable(value));
}

function normalizeUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
  if (url.port && url.port !== '443') return null;
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.+|fbclid|gclid|mc_cid|mc_eid|token|access_token|api_key|key|auth|code|signature|x-amz-signature)$/i.test(key)) {
      url.searchParams.delete(key);
    }
  }
  url.hostname = url.hostname.toLowerCase();
  return url.toString();
}

function allowedHost(hostname, domains) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return domains.some((domain) => {
    const normalizedDomain = String(domain).toLowerCase().replace(/\.$/, '');
    return host === normalizedDomain || host.endsWith('.' + normalizedDomain);
  });
}

function publishedAt(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function createTavilyProvider({ apiKey = process.env.TAVILY_API_KEY, fetchImpl = fetch } = {}) {
  return {
    name: 'tavily',
    supportedClassifications: ['public'],
    async search({ query, maxResults = 5, signal }) {
      if (!apiKey) throw new ResearchWorkerError('TAVILY_API_KEY is not configured', 503, 'RESEARCH_PROVIDER_NOT_CONFIGURED');
      const response = await fetchImpl('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          api_key: apiKey,
          query,
          search_depth: 'advanced',
          max_results: Math.max(1, Math.min(MAX_RESULTS, maxResults)),
          include_answer: false,
          include_raw_content: true
        }),
        signal
      });
      if (!response.ok) throw new ResearchWorkerError('Research provider returned HTTP ' + response.status, 502, 'RESEARCH_PROVIDER_FAILED');
      const body = await response.json();
      if (!Array.isArray(body.results)) throw new ResearchWorkerError('Research provider returned an invalid result set', 502, 'RESEARCH_PROVIDER_INVALID_RESPONSE');
      return body.results;
    }
  };
}

export function createFixtureResearchProvider() {
  return {
    name: 'fixture',
    supportedClassifications: ['public', 'internal'],
    async search({ query, maxResults = 5 }) {
      const count = Math.max(1, Math.min(2, maxResults));
      return [
        {
          url: 'https://research.example.test/primary-method',
          title: 'Fixture primary method note',
          content: 'Synthetic fixture only. Evidence capture test for query: ' + query,
          raw_content: 'Synthetic fixture only. Evidence capture test for query: ' + query,
          score: 1,
          published_date: '2026-12-01'
        },
        {
          url: 'https://archive.example.test/independent-note',
          title: 'Fixture independent note',
          content: 'Synthetic fixture only. Separate source test for query: ' + query,
          raw_content: 'Synthetic fixture only. Separate source test for query: ' + query,
          score: 0.8,
          published_date: '2026-11-29'
        }
      ].slice(0, count);
    }
  };
}

export function createResearchProviderFromEnv(env = process.env) {
  const selected = (env.AVRONE_RESEARCH_PROVIDER || (env.TAVILY_API_KEY ? 'tavily' : (env.AVRONE_GROK_BOT_URL && env.AVRONE_GROK_BOT_TOKEN ? 'grok-bot' : 'disabled'))).toLowerCase();
  if (selected === 'fixture') return createFixtureResearchProvider();
  if (selected === 'grok-bot') return createGrokBotResearchProvider({
    baseUrl: env.AVRONE_GROK_BOT_URL,
    token: env.AVRONE_GROK_BOT_TOKEN,
    apiToken: env.AVRONE_GROK_BOT_API_TOKEN,
    allowHttp: env.AVRONE_GROK_BOT_ALLOW_HTTP === 'true'
  });
  if (selected === 'tavily') return createTavilyProvider({ apiKey: env.TAVILY_API_KEY });
  return {
    name: 'disabled',
    supportedClassifications: [],
    async search() {
      throw new ResearchWorkerError(
        'No research provider is configured. Use fixture mode for offline development or configure TAVILY_API_KEY for live search.',
        503,
        'RESEARCH_PROVIDER_NOT_CONFIGURED'
      );
    }
  };
}

export function createEvidenceStore({ directory }) {
  if (!directory) throw new TypeError('evidence directory is required');
  const file = path.join(directory, 'evidence.jsonl');
  let sequence = 0;
  let previousHash = null;
  let initialized = false;
  const records = [];
  let queue = Promise.resolve();

  async function initialize() {
    if (initialized) return;
    await fs.mkdir(directory, { recursive: true });
    let raw = '';
    try { raw = await fs.readFile(file, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const [index, line] of raw.split('\n').filter(Boolean).entries()) {
      let entry;
      try { entry = JSON.parse(line); }
      catch { throw new ResearchWorkerError('Evidence manifest has invalid JSON at record ' + index, 500, 'EVIDENCE_MANIFEST_CORRUPT'); }
      const body = { sequence: entry.sequence, previous_hash: entry.previous_hash, record: entry.record };
      if (entry.sequence !== index || entry.previous_hash !== previousHash || sha256(canonical(body)) !== entry.entry_hash) {
        throw new ResearchWorkerError('Evidence manifest chain verification failed at record ' + index, 500, 'EVIDENCE_MANIFEST_TAMPERED');
      }
      sequence += 1;
      previousHash = entry.entry_hash;
      records.push(entry.record);
    }
    initialized = true;
  }

  return {
    file,
    async append(record) {
      const operation = queue.then(async () => {
        await initialize();
        const body = { sequence, previous_hash: previousHash, record };
        const entryHash = sha256(canonical(body));
        const entry = { ...body, entry_hash: entryHash };
        const handle = await fs.open(file, 'a', 0o600);
        try { await handle.writeFile(JSON.stringify(entry) + '\n', 'utf8'); await handle.sync(); }
        finally { await handle.close(); }
        sequence += 1;
        previousHash = entryHash;
        records.push(record);
        return { sequence: entry.sequence, entry_hash: entryHash };
      });
      queue = operation.catch(() => {});
      return operation;
    },
    async readAll() {
      await initialize();
      return records.map((record) => JSON.parse(JSON.stringify(record)));
    },
    async verify() {
      await initialize();
      return { ok: true, entries: sequence, tail_hash: previousHash };
    }
  };
}

export function createResearchWorker({ provider, evidenceStore, ledgerBridge, policyBridge, now = () => new Date() }) {
  if (!provider || typeof provider.search !== 'function') throw new TypeError('research provider is required');
  if (!evidenceStore || typeof evidenceStore.append !== 'function') throw new TypeError('evidence store is required');
  if (!ledgerBridge || typeof ledgerBridge.appendEvent !== 'function') throw new TypeError('Crow OS ledger bridge is required');
  if (!policyBridge || typeof policyBridge.authorize !== 'function') throw new TypeError('CONTROL12 policy bridge is required');

  return {
    provider: provider.name || 'custom',
    async run(task) {
      const admission = validateResearchTask(task);
      if (!admission.valid) throw new ResearchWorkerError(admission.errors.join('; '), 400, 'RESEARCH_TASK_INVALID');
      if (!provider.supportedClassifications?.includes(task.scope.data_classification)) {
        throw new ResearchWorkerError(
          'Provider ' + (provider.name || 'custom') + ' is not approved for ' + task.scope.data_classification + ' data',
          403,
          'RESEARCH_DATA_CLASSIFICATION_BLOCKED'
        );
      }
      const requiredCapabilities = ['research.search', 'evidence.write'];
      if (requiredCapabilities.some((capability) => !task.requested_capabilities.includes(capability))) {
        throw new ResearchWorkerError('Task does not request the minimum research capabilities', 403, 'RESEARCH_CAPABILITY_MISSING');
      }
      const policy = await policyBridge.authorize({
        agent: 'researcher',
        capabilities: requiredCapabilities,
        environment: 'sandbox'
      });
      if (!policy || policy.schema !== 'avrone-i2.policy-batch-decision/v1' ||
          typeof policy.allowed !== 'boolean' || !Array.isArray(policy.decisions)) {
        throw new ResearchWorkerError('CONTROL12 returned an invalid policy decision', 502, 'RESEARCH_POLICY_INVALID');
      }
      const policyObservedAt = now().toISOString();
      await ledgerBridge.appendEvent({
        schema: 'avrone-i2.event/v1',
        event_id: randomUUID(),
        occurred_at: policyObservedAt,
        task_id: task.task_id,
        producer: 'avrone-i2.research-worker',
        correlation_id: task.task_id,
        event_type: 'policy.decision',
        data_classification: task.scope.data_classification,
        payload: {
          policy_schema: policy.schema,
          allowed: policy.allowed,
          agent: 'researcher',
          capabilities: requiredCapabilities,
          decisions: policy.decisions.map((item) => ({
            capability: String(item.capability || ''),
            allowed: item.allowed === true,
            reason: String(item.reason || '')
          }))
        }
      });
      if (policy.allowed !== true) {
        throw new ResearchWorkerError('CONTROL12 denied the research task capability request', 403, 'RESEARCH_POLICY_DENIED');
      }

      const startedAt = now().toISOString();
      const objectiveDigest = sha256(task.objective);
      await ledgerBridge.appendEvent({
        schema: 'avrone-i2.event/v1',
        event_id: randomUUID(),
        occurred_at: startedAt,
        task_id: task.task_id,
        producer: 'avrone-i2.research-worker',
        correlation_id: task.task_id,
        event_type: 'research.task.created',
        data_classification: task.scope.data_classification,
        payload: {
          objective_sha256: objectiveDigest,
          provider: provider.name || 'custom',
          requested_capabilities: task.requested_capabilities,
          policy_profile: task.policy_profile
        }
      });

      // Remote queue execution needs a small transport/polling grace beyond the
      // Grok task's own hard execution deadline; the remote worker still enforces
      // task.budget.max_duration_seconds and LICP retains an outer cancellation cap.
      const timeout = Math.min(40000, task.budget.max_duration_seconds * 1000 + (provider.name === 'grok-bot' ? 10000 : 0));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      let results;
      try {
        results = await provider.search({
          query: task.objective,
          maxResults: Math.min(MAX_RESULTS, task.budget.max_steps),
          allowedDomains: task.scope.allowed_domains,
          task: {
            task_id: task.task_id,
            objective: task.objective,
            budget: {
              max_steps: task.budget.max_steps,
              max_duration_seconds: task.budget.max_duration_seconds
            }
          },
          signal: controller.signal
        });
      } catch (error) {
        if (error.name === 'AbortError') throw new ResearchWorkerError('Research provider timed out within the task budget', 504, 'RESEARCH_PROVIDER_TIMEOUT');
        throw error;
      } finally { clearTimeout(timer); }
      if (!Array.isArray(results)) throw new ResearchWorkerError('Research provider result is not an array', 502, 'RESEARCH_PROVIDER_INVALID_RESPONSE');

      const seen = new Set();
      const citations = [];
      const skipped = { invalid_url: 0, domain_not_allowed: 0, empty_content: 0, duplicate: 0 };
      for (const result of results.slice(0, MAX_RESULTS)) {
        const canonicalUrl = normalizeUrl(result?.url);
        if (!canonicalUrl) { skipped.invalid_url += 1; continue; }
        const parsed = new URL(canonicalUrl);
        if (!allowedHost(parsed.hostname, task.scope.allowed_domains)) { skipped.domain_not_allowed += 1; continue; }
        const content = String(result.raw_content || result.content || '').trim().slice(0, MAX_EXCERPT_CHARS);
        if (!content) { skipped.empty_content += 1; continue; }
        const contentHash = sha256(content);
        const duplicateKey = canonicalUrl + '\n' + contentHash;
        if (seen.has(duplicateKey)) { skipped.duplicate += 1; continue; }
        seen.add(duplicateKey);

        const observedAt = now().toISOString();
        const sourceId = sha256(canonicalUrl + '\n' + contentHash).slice(0, 32);
        const evidenceId = randomUUID();
        const source = {
          source_id: sourceId,
          canonical_url: canonicalUrl,
          publisher: parsed.hostname,
          author: null,
          published_at: publishedAt(result.published_date || result.published_at),
          retrieved_at: observedAt,
          source_class: 'unknown',
          access_method: 'api',
          content_sha256: contentHash
        };
        const record = {
          schema: 'avrone-i2.evidence-record/v1',
          evidence_id: evidenceId,
          task_id: task.task_id,
          data_classification: task.scope.data_classification,
          source,
          title: String(result.title || parsed.hostname).slice(0, 512),
          excerpt: content,
          provider: provider.name || 'custom',
          provider_score: Number.isFinite(result.score) ? result.score : null,
          verification_status: 'unverified'
        };
        const stored = await evidenceStore.append(record);
        await ledgerBridge.appendEvent({
          schema: 'avrone-i2.event/v1',
          event_id: randomUUID(),
          occurred_at: observedAt,
          task_id: task.task_id,
          producer: 'avrone-i2.research-worker',
          correlation_id: task.task_id,
          event_type: 'research.source.captured',
          data_classification: task.scope.data_classification,
          payload: {
            evidence_id: evidenceId,
            source_id: sourceId,
            canonical_url: canonicalUrl,
            content_sha256: contentHash,
            evidence_manifest_sequence: stored.sequence,
            evidence_manifest_hash: stored.entry_hash
          }
        });
        citations.push({
          evidence_id: evidenceId,
          source_id: sourceId,
          title: record.title,
          url: canonicalUrl,
          retrieved_at: observedAt,
          published_at: source.published_at,
          content_sha256: contentHash,
          evidence_manifest_sequence: stored.sequence,
          verification_status: 'unverified'
        });
      }

      const finishedAt = now().toISOString();
      const manifest = await evidenceStore.verify();
      await ledgerBridge.appendEvent({
        schema: 'avrone-i2.event/v1',
        event_id: randomUUID(),
        occurred_at: finishedAt,
        task_id: task.task_id,
        producer: 'avrone-i2.research-worker',
        correlation_id: task.task_id,
        event_type: 'research.report.published',
        data_classification: task.scope.data_classification,
        payload: {
          provider: provider.name || 'custom',
          sources_captured: citations.length,
          claims_verified: 0,
          verification_status: 'not_run',
          evidence_manifest_tail_hash: manifest.tail_hash
        }
      });

      return {
        schema: 'avrone-i2.research-report/v1',
        task_id: task.task_id,
        status: 'evidence_collected_unverified',
        provider: provider.name || 'custom',
        started_at: startedAt,
        completed_at: finishedAt,
        source_count: citations.length,
        citations,
        skipped,
        claims: [],
        verification: {
          status: 'not_run',
          reason: 'M1 performs provenance-first evidence collection; independent claim verification is a later stage.',
          evidence_manifest: manifest
        }
      };
    }
  };
}
