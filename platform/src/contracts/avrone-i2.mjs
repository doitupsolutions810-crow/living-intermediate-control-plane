const TASK_SCHEMA = 'avrone-i2.research-task/v1';
const CAPABILITIES = new Set([
  'research.search', 'research.fetch', 'evidence.write', 'evidence.read',
  'claim.propose', 'verification.run', 'price.observe', 'workspace.read',
  'workspace.write', 'code.execute.sandbox', 'tests.run', 'browser.execute.sandbox'
]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.has(key));
}

/**
 * Validate the v1 admission envelope before it reaches a scheduler.
 * This intentionally implements only the admission-critical subset;
 * the published JSON Schema remains the canonical full contract.
 */
export function validateResearchTask(task) {
  const errors = [];
  const fail = (message) => errors.push(message);
  const rootKeys = new Set([
    'schema', 'task_id', 'objective', 'actor', 'scope', 'policy_profile',
    'budget', 'deadline_at', 'requested_capabilities'
  ]);

  if (!isRecord(task)) return { valid: false, errors: ['task must be an object'] };
  if (!exactKeys(task, rootKeys)) fail('task contains unknown properties');
  for (const key of rootKeys) if (!(key in task)) fail(`missing required property: ${key}`);

  if (task.schema !== TASK_SCHEMA) fail('unsupported task schema');
  if (typeof task.task_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(task.task_id)) {
    fail('task_id must be a 1-128 character identifier');
  }
  if (typeof task.objective !== 'string' || task.objective.trim().length < 8 || task.objective.length > 4000) {
    fail('objective must contain 8-4000 characters');
  }

  if (!isRecord(task.actor) || !exactKeys(task.actor, new Set(['id', 'kind'])) ||
      typeof task.actor.id !== 'string' || !task.actor.id.trim() ||
      !['user', 'agent', 'service'].includes(task.actor.kind)) {
    fail('actor must contain a non-empty id and supported kind');
  }

  if (!isRecord(task.scope) ||
      !exactKeys(task.scope, new Set(['data_classification', 'allowed_domains'])) ||
      !['public', 'internal'].includes(task.scope.data_classification) ||
      !Array.isArray(task.scope.allowed_domains) ||
      task.scope.allowed_domains.length > 100 ||
      task.scope.allowed_domains.some((domain) =>
        typeof domain !== 'string' ||
        !/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/.test(domain))) {
    fail('scope must use public/internal data and a bounded domain allowlist');
  }

  if (task.policy_profile !== 'sandbox') fail('only sandbox policy profile is admitted');
  if (!isRecord(task.budget) ||
      !exactKeys(task.budget, new Set(['max_steps', 'max_duration_seconds', 'max_cost_usd'])) ||
      !Number.isInteger(task.budget.max_steps) || task.budget.max_steps < 1 || task.budget.max_steps > 500 ||
      !Number.isInteger(task.budget.max_duration_seconds) || task.budget.max_duration_seconds < 1 || task.budget.max_duration_seconds > 86400 ||
      typeof task.budget.max_cost_usd !== 'number' || !Number.isFinite(task.budget.max_cost_usd) ||
      task.budget.max_cost_usd < 0 || task.budget.max_cost_usd > 1000) {
    fail('budget must be bounded by v1 step, duration, and cost limits');
  }

  if (typeof task.deadline_at !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(task.deadline_at) ||
      !Number.isFinite(Date.parse(task.deadline_at))) {
    fail('deadline_at must be an ISO-8601 date-time with timezone');
  }

  if (!Array.isArray(task.requested_capabilities) ||
      task.requested_capabilities.length > CAPABILITIES.size ||
      new Set(task.requested_capabilities).size !== task.requested_capabilities.length ||
      task.requested_capabilities.some((capability) => !CAPABILITIES.has(capability))) {
    fail('requested_capabilities contains an unsupported or duplicate capability');
  }

  return { valid: errors.length === 0, errors };
}

export function validateEvidenceDigest(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}
