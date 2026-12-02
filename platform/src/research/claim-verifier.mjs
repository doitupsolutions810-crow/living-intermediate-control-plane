import { createHash, randomUUID } from 'node:crypto';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function normalizeQuote(value) {
  return String(value).normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
}

function hostKey(urlValue) {
  try { return new URL(urlValue).hostname.toLowerCase().replace(/^www\./, ''); }
  catch { return null; }
}

function validIdentifier(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

export class ClaimVerifierError extends Error {
  constructor(message, statusCode = 400, code = 'CLAIM_VERIFIER_ERROR') {
    super(message);
    this.name = 'ClaimVerifierError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Evaluate a verifier-authored evidence map against immutable captured records.
 *
 * This is an evidence-consistency adjudicator, not an LLM truth oracle:
 * the reviewer supplies the relation (supports/refutes/qualifies) and a
 * verbatim quote. The function checks provenance, task binding, content hash,
 * quote presence and source-host diversity, then reports unresolved ambiguity.
 */
export function evaluateClaimEvidence({ taskId, claims, evidenceRecords, dataClassification = null, now = () => new Date() }) {
  if (!validIdentifier(taskId)) throw new ClaimVerifierError('task_id is invalid');
  if (!Array.isArray(claims) || claims.length < 1 || claims.length > 100) {
    throw new ClaimVerifierError('claims must contain 1-100 items');
  }
  if (!Array.isArray(evidenceRecords)) throw new ClaimVerifierError('evidence records must be an array');

  const taskRecords = evidenceRecords.filter((record) => record && record.task_id === taskId);
  const classifications = [...new Set(taskRecords.map((record) => record.data_classification).filter(Boolean))];
  if (classifications.length > 1) throw new ClaimVerifierError('task evidence contains mixed data classifications', 409, 'EVIDENCE_CLASSIFICATION_MISMATCH');
  const storedClassification = classifications[0] || null;
  if (storedClassification && !['public', 'internal'].includes(storedClassification)) {
    throw new ClaimVerifierError('stored evidence has an unsupported data classification', 409, 'EVIDENCE_CLASSIFICATION_INVALID');
  }
  if (dataClassification != null && !['public', 'internal'].includes(dataClassification)) {
    throw new ClaimVerifierError('data_classification must be public or internal');
  }
  if (storedClassification && dataClassification && storedClassification !== dataClassification) {
    throw new ClaimVerifierError('requested data classification does not match stored task evidence', 409, 'EVIDENCE_CLASSIFICATION_MISMATCH');
  }
  const effectiveClassification = storedClassification || dataClassification || 'public';

  const evidenceById = new Map();
  for (const record of evidenceRecords) {
    if (record && validIdentifier(record.evidence_id)) evidenceById.set(record.evidence_id, record);
  }

  const adjudicationId = randomUUID();
  const startedAt = now().toISOString();
  const results = claims.map((claim, index) => {
    if (!claim || typeof claim !== 'object' || Array.isArray(claim)) {
      throw new ClaimVerifierError('claim at index ' + index + ' must be an object');
    }
    if (!validIdentifier(claim.claim_id)) throw new ClaimVerifierError('claim_id at index ' + index + ' is invalid');
    if (typeof claim.proposition !== 'string' || claim.proposition.trim().length < 5 || claim.proposition.length > 4000) {
      throw new ClaimVerifierError('claim proposition at index ' + index + ' must contain 5-4000 characters');
    }
    if (!Array.isArray(claim.evidence) || claim.evidence.length > 30) {
      throw new ClaimVerifierError('claim evidence at index ' + index + ' must be an array of at most 30 references');
    }

    const accepted = [];
    const rejected = [];
    const relationSet = new Set();
    const hostSet = new Set();
    const sourceSet = new Set();
    const evidenceSet = new Set();

    for (const link of claim.evidence) {
      if (!link || typeof link !== 'object' || Array.isArray(link) ||
          !validIdentifier(link.evidence_id) ||
          !['supports', 'refutes', 'qualifies'].includes(link.relationship) ||
          typeof link.quote !== 'string' || link.quote.trim().length < 8 || link.quote.length > 4000) {
        rejected.push({ evidence_id: link?.evidence_id || null, reason: 'invalid_evidence_reference' });
        continue;
      }
      if (evidenceSet.has(link.evidence_id)) {
        rejected.push({ evidence_id: link.evidence_id, reason: 'duplicate_evidence_reference' });
        continue;
      }
      evidenceSet.add(link.evidence_id);
      const record = evidenceById.get(link.evidence_id);
      if (!record) {
        rejected.push({ evidence_id: link.evidence_id, reason: 'evidence_not_found' });
        continue;
      }
      if (record.task_id !== taskId) {
        rejected.push({ evidence_id: link.evidence_id, reason: 'task_mismatch' });
        continue;
      }
      const excerpt = typeof record.excerpt === 'string' ? record.excerpt : '';
      const digest = typeof record.source?.content_sha256 === 'string' ? record.source.content_sha256 : '';
      if (!excerpt || !/^[a-f0-9]{64}$/.test(digest) || sha256(excerpt) !== digest) {
        rejected.push({ evidence_id: link.evidence_id, reason: 'content_hash_mismatch' });
        continue;
      }
      const quote = normalizeQuote(link.quote);
      if (!normalizeQuote(excerpt).includes(quote)) {
        rejected.push({ evidence_id: link.evidence_id, reason: 'quote_not_found' });
        continue;
      }
      const url = record.source?.canonical_url;
      const host = typeof url === 'string' ? hostKey(url) : null;
      if (!host) {
        rejected.push({ evidence_id: link.evidence_id, reason: 'source_url_invalid' });
        continue;
      }

      const citation = {
        evidence_id: record.evidence_id,
        source_id: record.source.source_id,
        url,
        title: String(record.title || host),
        published_at: record.source.published_at || null,
        retrieved_at: record.source.retrieved_at || null,
        relationship: link.relationship,
        quote: link.quote
      };
      accepted.push(citation);
      relationSet.add(link.relationship);
      sourceSet.add(record.source.source_id);
      hostSet.add(host);
    }

    const supports = accepted.filter((item) => item.relationship === 'supports').length;
    const refutes = accepted.filter((item) => item.relationship === 'refutes').length;
    const qualifies = accepted.filter((item) => item.relationship === 'qualifies').length;
    let status = 'insufficient_evidence';
    if (supports > 0 && refutes > 0) status = 'mixed';
    else if (supports > 0) status = 'supported';
    else if (refutes > 0) status = 'contradicted';

    let evidenceStrength = 'none';
    if (status === 'mixed') evidenceStrength = 'conflicting_evidence';
    else if (status === 'supported' || status === 'contradicted') {
      const relevantHosts = new Set(
        accepted.filter((item) => item.relationship === (status === 'supported' ? 'supports' : 'refutes'))
          .map((item) => hostKey(item.url))
      );
      evidenceStrength = relevantHosts.size > 1 ? 'multiple_distinct_hosts' : 'single_host';
    }

    return {
      claim_id: claim.claim_id,
      proposition: claim.proposition,
      status,
      evidence_strength: evidenceStrength,
      accepted_evidence_count: accepted.length,
      supporting_evidence_count: supports,
      refuting_evidence_count: refutes,
      qualifying_evidence_count: qualifies,
      distinct_source_count: sourceSet.size,
      distinct_host_count: hostSet.size,
      citations: accepted,
      rejected_evidence: rejected,
      limitations: [
        'Relationship labels are verifier-authored inputs and are not inferred from the excerpt.',
        'Distinct hostnames do not prove independent ownership or editorial independence.',
        'Source authority and freshness require separate review.'
      ]
    };
  });

  const completedAt = now().toISOString();
  return {
    schema: 'avrone-i2.claim-evidence-adjudication/v1',
    adjudication_id: adjudicationId,
    task_id: taskId,
    data_classification: effectiveClassification,
    started_at: startedAt,
    completed_at: completedAt,
    adjudication_status: results.some((item) => item.status === 'mixed') ? 'partial'
      : results.every((item) => item.status !== 'insufficient_evidence') ? 'complete'
      : 'inconclusive',
    claims: results,
    summary: {
      total_claims: results.length,
      supported: results.filter((item) => item.status === 'supported').length,
      contradicted: results.filter((item) => item.status === 'contradicted').length,
      mixed: results.filter((item) => item.status === 'mixed').length,
      insufficient_evidence: results.filter((item) => item.status === 'insufficient_evidence').length
    },
    confidence: null,
    confidence_note: 'No numeric truth confidence is assigned by this evidence-consistency layer.'
  };
}

export function createClaimVerifier({ evidenceStore, ledgerBridge, policyBridge, now = () => new Date() }) {
  if (!evidenceStore || typeof evidenceStore.readAll !== 'function') throw new TypeError('verified evidence store with readAll() is required');
  if (!ledgerBridge || typeof ledgerBridge.appendEvent !== 'function') throw new TypeError('Crow OS ledger bridge is required');
  if (!policyBridge || typeof policyBridge.authorize !== 'function') throw new TypeError('CONTROL12 policy bridge is required');

  return {
    async verify({ taskId, claims, dataClassification = null }) {
      const policy = await policyBridge.authorize({
        agent: 'verifier',
        capabilities: ['evidence.read', 'verification.run'],
        environment: 'sandbox'
      });
      if (!policy || policy.schema !== 'avrone-i2.policy-batch-decision/v1' ||
          policy.allowed !== true || !Array.isArray(policy.decisions)) {
        throw new ClaimVerifierError('CONTROL12 denied claim verification', 403, 'VERIFICATION_POLICY_DENIED');
      }
      const records = await evidenceStore.readAll();
      const report = evaluateClaimEvidence({ taskId, claims, evidenceRecords: records, dataClassification, now });
      for (const claim of report.claims) {
        await ledgerBridge.appendEvent({
          schema: 'avrone-i2.event/v1',
          event_id: randomUUID(),
          occurred_at: report.completed_at,
          task_id: taskId,
          producer: 'avrone-i2.claim-verifier',
          correlation_id: report.adjudication_id,
          event_type: 'research.claim.adjudicated',
          data_classification: report.data_classification,
          payload: {
            adjudication_id: report.adjudication_id,
            claim_id: claim.claim_id,
            status: claim.status,
            evidence_strength: claim.evidence_strength,
            accepted_evidence_count: claim.accepted_evidence_count,
            rejected_evidence_count: claim.rejected_evidence.length
          }
        });
      }
      return report;
    }
  };
}
