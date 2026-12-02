import { createHash, randomUUID } from 'node:crypto';

const IDENTITY_SCHEMES = new Set(['gtin', 'upc', 'ean', 'mpn', 'sku', 'model', 'service']);

export class PriceIntelligenceError extends Error {
  constructor(message, statusCode = 400, code = 'PRICE_INTELLIGENCE_ERROR') {
    super(message);
    this.name = 'PriceIntelligenceError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function normalizeItemIdentity(value) {
  if (typeof value !== 'string' || value.trim().length < 4 || value.length > 512) {
    throw new PriceIntelligenceError('item_identity must be a 4-512 character typed identifier');
  }
  const match = value.trim().match(/^([a-z][a-z0-9_-]{1,15}):(.+)$/i);
  if (!match) {
    throw new PriceIntelligenceError('item_identity must use a typed prefix such as gtin:, mpn:, model:, sku:, or service:');
  }
  const scheme = match[1].toLowerCase();
  if (!IDENTITY_SCHEMES.has(scheme)) throw new PriceIntelligenceError('unsupported item identity scheme');
  let identifier = match[2].trim().normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
  if (!identifier || /[\u0000-\u001f]/.test(identifier)) throw new PriceIntelligenceError('item identity value is invalid');
  if (['gtin', 'upc', 'ean'].includes(scheme)) {
    if (!/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(identifier)) {
      throw new PriceIntelligenceError('GTIN/UPC/EAN identity must contain 8, 12, 13, or 14 digits');
    }
  }
  return scheme + ':' + identifier;
}

function comparable(a, b) {
  return a.item_identity === b.item_identity &&
    a.merchant.toLowerCase() === b.merchant.toLowerCase() &&
    a.currency === b.currency &&
    a.tax_included === b.tax_included &&
    a.shipping_included === b.shipping_included;
}

function relativeChange(current, previous) {
  if (!previous || previous.amount === 0) return null;
  return Number(((current.amount - previous.amount) / previous.amount).toFixed(6));
}

export function createPriceIntelligence({ evidenceStore, priceStore, ledgerBridge, policyBridge, now = () => new Date() }) {
  if (!evidenceStore || typeof evidenceStore.readAll !== 'function') throw new TypeError('verified evidence store is required');
  if (!priceStore || typeof priceStore.append !== 'function' || typeof priceStore.readAll !== 'function') {
    throw new TypeError('append-only price observation store is required');
  }
  if (!ledgerBridge || typeof ledgerBridge.appendEvent !== 'function') throw new TypeError('Crow OS ledger bridge is required');
  if (!policyBridge || typeof policyBridge.authorize !== 'function') throw new TypeError('CONTROL12 policy bridge is required');

  return {
    async observe(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new PriceIntelligenceError('price observation must be an object');
      }
      const allowedKeys = new Set([
        'task_id', 'item_identity', 'merchant', 'currency', 'amount',
        'tax_included', 'shipping_included', 'availability', 'source_id'
      ]);
      if (Object.keys(input).some((key) => !allowedKeys.has(key))) {
        throw new PriceIntelligenceError('price observation contains unknown properties');
      }
      if (typeof input.task_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.task_id)) {
        throw new PriceIntelligenceError('task_id is invalid');
      }
      const itemIdentity = normalizeItemIdentity(input.item_identity);
      if (typeof input.merchant !== 'string' || input.merchant.trim().length < 1 || input.merchant.length > 256) {
        throw new PriceIntelligenceError('merchant must contain 1-256 characters');
      }
      const merchant = input.merchant.trim().replace(/\s+/g, ' ');
      if (typeof input.currency !== 'string' || !/^[A-Z]{3}$/.test(input.currency)) {
        throw new PriceIntelligenceError('currency must be an uppercase ISO 4217 code');
      }
      if (typeof input.amount !== 'number' || !Number.isFinite(input.amount) || input.amount < 0) {
        throw new PriceIntelligenceError('amount must be a finite non-negative number');
      }
      for (const field of ['tax_included', 'shipping_included']) {
        if (input[field] !== null && typeof input[field] !== 'boolean') {
          throw new PriceIntelligenceError(field + ' must be true, false, or null');
        }
      }
      if (!['in_stock', 'out_of_stock', 'backorder', 'unknown'].includes(input.availability)) {
        throw new PriceIntelligenceError('availability is invalid');
      }
      if (typeof input.source_id !== 'string' || input.source_id.length < 1 || input.source_id.length > 128) {
        throw new PriceIntelligenceError('source_id is invalid');
      }

      const evidenceRecords = await evidenceStore.readAll();
      const sourceRecord = evidenceRecords.find((record) =>
        record.task_id === input.task_id &&
        record.data_classification === 'public' &&
        record.source?.source_id === input.source_id
      );
      if (!sourceRecord) {
        throw new PriceIntelligenceError(
          'source_id must identify public evidence captured for this task',
          422,
          'PRICE_SOURCE_NOT_FOUND'
        );
      }
      const excerptDigest = typeof sourceRecord.excerpt === 'string'
        ? createHash('sha256').update(sourceRecord.excerpt).digest('hex')
        : null;
      if (!excerptDigest || excerptDigest !== sourceRecord.source?.content_sha256) {
        throw new PriceIntelligenceError('source evidence content hash is invalid', 409, 'PRICE_SOURCE_HASH_MISMATCH');
      }

      const policy = await policyBridge.authorize({
        agent: 'analyst',
        capabilities: ['evidence.read', 'price.observe'],
        environment: 'sandbox'
      });
      if (!policy || policy.schema !== 'avrone-i2.policy-batch-decision/v1' ||
          typeof policy.allowed !== 'boolean' || !Array.isArray(policy.decisions)) {
        throw new PriceIntelligenceError('CONTROL12 returned an invalid policy decision', 502, 'PRICE_POLICY_INVALID');
      }

      const observedAt = now().toISOString();
      await ledgerBridge.appendEvent({
        schema: 'avrone-i2.event/v1',
        event_id: randomUUID(),
        occurred_at: observedAt,
        task_id: input.task_id,
        producer: 'avrone-i2.price-intelligence',
        correlation_id: input.task_id,
        event_type: 'policy.decision',
        data_classification: 'public',
        payload: {
          policy_schema: policy.schema,
          allowed: policy.allowed,
          agent: 'analyst',
          capabilities: ['evidence.read', 'price.observe'],
          decisions: policy.decisions.map((item) => ({
            capability: String(item.capability || ''),
            allowed: item.allowed === true,
            reason: String(item.reason || '')
          }))
        }
      });
      if (policy.allowed !== true) {
        throw new PriceIntelligenceError('CONTROL12 denied price observation', 403, 'PRICE_POLICY_DENIED');
      }
      const observation = {
        observation_id: randomUUID(),
        task_id: input.task_id,
        data_classification: 'public',
        verification_status: 'unverified',
        item_identity: itemIdentity,
        merchant,
        currency: input.currency,
        amount: input.amount,
        tax_included: input.tax_included ?? null,
        shipping_included: input.shipping_included ?? null,
        availability: input.availability,
        observed_at: observedAt,
        source_id: input.source_id
      };

      const historyBefore = await priceStore.readAll();
      const previous = historyBefore
        .filter((record) => comparable(record, observation))
        .sort((a, b) => b.observed_at.localeCompare(a.observed_at))[0] || null;
      const stored = await priceStore.append(observation);
      const relativeChangeValue = relativeChange(observation, previous);
      const landedCost = observation.tax_included === true &&
        observation.shipping_included === true ? observation.amount : null;

      await ledgerBridge.appendEvent({
        schema: 'avrone-i2.event/v1',
        event_id: randomUUID(),
        occurred_at: observedAt,
        task_id: input.task_id,
        producer: 'avrone-i2.price-intelligence',
        correlation_id: input.task_id,
        event_type: 'market.price.observed',
        data_classification: 'public',
        payload: {
          observation_id: observation.observation_id,
          item_identity: itemIdentity,
          merchant,
          currency: observation.currency,
          amount: observation.amount,
          source_id: observation.source_id,
          price_manifest_sequence: stored.sequence,
          price_manifest_hash: stored.entry_hash
        }
      });

      return {
        schema: 'avrone-i2.price-observation-result/v1',
        status: 'recorded_unverified',
        observation,
        landed_cost: landedCost,
        previous_comparable_observation: previous ? {
          observation_id: previous.observation_id,
          amount: previous.amount,
          observed_at: previous.observed_at
        } : null,
        relative_change: relativeChangeValue,
        evidence_status: sourceRecord.verification_status || 'unverified'
      };
    },

    async history({ itemIdentity, merchant = null } = {}) {
      const normalized = normalizeItemIdentity(itemIdentity);
      const records = await priceStore.readAll();
      return records.filter((record) =>
        record.item_identity === normalized &&
        (merchant == null || record.merchant.toLowerCase() === String(merchant).toLowerCase())
      ).sort((a, b) => a.observed_at.localeCompare(b.observed_at));
    }
  };
}
