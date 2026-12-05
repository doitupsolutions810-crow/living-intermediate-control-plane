import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.mjs';
import { ResonantBridge } from './audio/resonant-bridge.mjs';
import { CodingAgent } from './agents/coding-agent.mjs';
import { CodingQuorum } from './agents/coding-quorum.mjs';
import { readJson, requireAuth, requireAuthUnlessChatOpen, sendJson, sendOptions } from './http/router.mjs';
import { createAppServer, installTlsReloadSignal } from './security/create-server.mjs';
import { AccessLogger } from './security/access-logger.mjs';
import { analyzeAccessLog } from './security/anomaly-detector.mjs';
import { runRenewRespond } from './security/renew-loop.mjs';
import { ChatWire } from './bridge/chat-wire.mjs';
import { AvroneStackAdapter } from './bridge/avrone-stack-adapter.mjs';
import { runCockpitAction } from './cockpit/action.mjs';
import { createFederationApi } from './api/federation/index.mjs';
import { createAttestationApi } from './api/attestation/index.mjs';
import { ComponentRegistry } from './attestation/component-registry.mjs';
import { buildSessionLink, createSessionLinkStore } from './attestation/session-link.mjs';
import { createResearchProviderFromEnv, createEvidenceStore, createResearchWorker } from './research/worker.mjs';
import { createCrowLedgerBridge } from './research/crow-ledger-bridge.mjs';
import { createControl12PolicyBridge } from './research/control12-policy-bridge.mjs';
import { createClaimVerifier } from './research/claim-verifier.mjs';
import { createPriceIntelligence } from './research/price-intelligence.mjs';

await fs.mkdir(config.root, { recursive: true });
await fs.mkdir(config.workspace, { recursive: true });
await fs.mkdir(config.attestationDir, { recursive: true });

const resonant = new ResonantBridge({ label: 'living-intermediate' });
const coding = new CodingAgent({
  workspaceRoot: config.workspace,
  policyOptions: {
    maxWriteBytes: Number(process.env.CONTROL12_CODE_MAX_WRITE_BYTES || 512_000)
  }
});
const codingQuorum = new CodingQuorum({
  coding,
  attestationDir: config.attestationDir
});
const chatWire = new ChatWire({ resonant });
const accessLog = new AccessLogger(config.accessLog);
const registry = new ComponentRegistry(path.join(config.root, 'components.json'));

const researchProvider = createResearchProviderFromEnv();
const researchEvidenceDir = process.env.AVRONE_RESEARCH_EVIDENCE_DIR
  || path.join(config.root, 'research-evidence');
const researchEvidenceStore = createEvidenceStore({ directory: researchEvidenceDir });
const crowLedgerBridge = createCrowLedgerBridge();
const control12PolicyBridge = createControl12PolicyBridge();
const researchWorker = createResearchWorker({
  provider: researchProvider,
  evidenceStore: researchEvidenceStore,
  ledgerBridge: crowLedgerBridge,
  policyBridge: control12PolicyBridge
});
const claimVerifier = createClaimVerifier({
  evidenceStore: researchEvidenceStore,
  ledgerBridge: crowLedgerBridge,
  policyBridge: control12PolicyBridge
});
const priceHistoryDir = process.env.AVRONE_PRICE_HISTORY_DIR
  || path.join(config.root, 'price-history');
const priceHistoryStore = createEvidenceStore({ directory: priceHistoryDir });
const priceIntelligence = createPriceIntelligence({
  evidenceStore: researchEvidenceStore,
  priceStore: priceHistoryStore,
  ledgerBridge: crowLedgerBridge,
  policyBridge: control12PolicyBridge
});

let avroneStackAdapter = null;
function getAvroneStackAdapter() {
  if (!avroneStackAdapter) {
    avroneStackAdapter = new AvroneStackAdapter({
      resonant,
      getSecurityStatus: async () => {
        const anomalies = await analyzeAccessLog(config.accessLog);
        const renew = await runRenewRespond({ accessLog: config.accessLog });
        return {
          mtls: config.mtls,
          chatOpen: config.chatOpen,
          requireQuorum: config.requireQuorum,
          anomalyCount: anomalies?.count ?? 0,
          severity: anomalies?.severity ?? 'ok',
          anomalies,
          renew,
          reloadRequired: Boolean(renew?.reloadRequired)
        };
      },
      getFederationSnapshot: async () => federation.snapshot()
    });
  }
  return avroneStackAdapter;
}

await registry.register({
  id: 'audio.living-intermediate',
  version: config.version,
  kind: 'audio'
});
await registry.register({ id: 'code.workspace', version: config.version, kind: 'code' });
await registry.register({ id: 'federation.hub', version: config.version, kind: 'federation' });

const fedStore = { peers: {}, lastPublished: null };
const federation = createFederationApi(fedStore, () => {
  const s = resonant.getState();
  return {
    belief: s.belief,
    tension: s.tension,
    partialCount: s.partials?.length || 0,
    label: process.env.CONTROL12_FEDERATION_LABEL || 'local'
  };
});

const attestation = createAttestationApi({
  registry,
  policySnapshot: coding.getPolicySnapshot()
});

const tlsHandle = { current: null };

const handler = async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const hasBearer = Boolean((req.headers.authorization || '').match(/^Bearer\s+\S+/i));
  accessLog.instrument(req, res, {
    path: url.pathname,
    auth: hasBearer ? 'bearer' : config.chatOpen ? 'chat-open' : 'none'
  });

  try {
    if (req.method === 'OPTIONS') return sendOptions(res);

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        version: config.version,
        chatOpen: config.chatOpen,
        requireQuorum: config.requireQuorum,
        mtls: config.mtls
      });
    }

    // Every /api/v1 read sits behind the same bearer check as the
    // writes. Auth previously wrapped only POST routes, so with a
    // token configured the attestation statements, security status
    // and federation snapshot were still served unauthenticated.
    // /health stays public (liveness only, no data). requireAuth is
    // a no-op when no token is configured — the same posture POST
    // has always had.
    if (req.method === 'GET' && url.pathname.startsWith('/api/v1/')) {
      requireAuth(req, config.apiToken);
    }

    if (req.method === 'GET' && url.pathname === '/api/v1/audio/state') {
      return sendJson(res, 200, resonant.getState());
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/audio/spectrum') {
      return sendJson(res, 200, resonant.getSpectrum());
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/audio/prompt') {
      return sendJson(res, 200, { fragment: resonant.toPromptFragment() });
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/code/policy') {
      return sendJson(res, 200, {
        ...coding.getPolicySnapshot(),
        requireQuorum: config.requireQuorum,
        chatOpen: config.chatOpen
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/federation/snapshot') {
      return sendJson(res, 200, federation.snapshot());
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/attestation/sbom') {
      return sendJson(res, 200, await attestation.sbom());
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/attestation/statement') {
      return sendJson(res, 200, await attestation.statement());
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/attestation/policy') {
      return sendJson(res, 200, attestation.policyDigest());
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/research/status') {
      return sendJson(res, 200, {
        provider: researchProvider.name || 'custom',
        provider_ready: Boolean(researchProvider.ready ?? researchProvider.name !== 'disabled'),
        crow_ledger_configured: crowLedgerBridge.configured,
        control12_policy_configured: control12PolicyBridge.configured,
        claim_evidence_adjudicator: 'evidence-link-adjudicator-v1',
        price_intelligence: 'source-bound-observations-v1',
        price_history_store: 'append-only-jsonl-sha256-chain',
        evidence_store: 'append-only-jsonl-sha256-chain',
        autonomous_actions: false,
        production_mutation: false
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/security/anomalies') {
      return sendJson(res, 200, await analyzeAccessLog(config.accessLog));
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/security/renew') {
      return sendJson(res, 200, await runRenewRespond({ accessLog: config.accessLog }));
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/security/status') {
      const anomalies = await analyzeAccessLog(config.accessLog);
      const renew = await runRenewRespond({ accessLog: config.accessLog });
      const state = resonant.getState();
      return sendJson(res, 200, {
        observedAt: new Date().toISOString(),
        version: config.version,
        chatOpen: config.chatOpen,
        requireQuorum: config.requireQuorum,
        mtls: config.mtls,
        dualCa: Boolean(tlsHandle.current?.dualCa),
        anomalies,
        renew,
        lattice: { belief: state.belief, tension: state.tension, partials: state.partials?.length },
        severity: anomalies.severity || 'ok'
      });
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/components') {
      return sendJson(res, 200, await registry.list());
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/chat/tools') {
      return sendJson(res, 200, { tools: ChatWire.toolDescriptors() });
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/bridge/avrone-stack/probe') {
      const probe = await getAvroneStackAdapter().probe();
      return sendJson(res, probe.ok ? 200 : 503, probe);
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/bridge/lattice/observe') {
      const belief = url.searchParams.get('belief');
      const sessionId = url.searchParams.get('session_id');
      const nodeId = url.searchParams.get('node_id') || 'lattice';
      const result = await getAvroneStackAdapter().observe({
        belief: belief != null ? Number(belief) : null,
        sessionId,
        nodeId
      });
      return sendJson(res, 200, result);
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/bridge/avrone-stack/route') {
      requireAuthUnlessChatOpen(req, config.apiToken, config.chatOpen);
      const body = await readJson(req, config.maxBodyBytes);
      const result = await getAvroneStackAdapter().route({
        message: body.message || body.content || '',
        sessionId: body.session_id || body.sessionId || null,
        model: body.model || null,
        temperature: body.temperature ?? 0.7,
        maxTokens: body.max_tokens ?? body.maxTokens ?? null,
        belief: body.belief != null ? Number(body.belief) : null,
        stream: false
      });
      if (result.error) {
        return sendJson(res, result.error.status && result.error.status >= 400 ? result.error.status : 502, result);
      }
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && url.pathname === '/api/v1/chat/session') {
      requireAuthUnlessChatOpen(req, config.apiToken, config.chatOpen);
      const body = await readJson(req, config.maxBodyBytes);
      return sendJson(res, 201, chatWire.createSession(body));
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/chat/turn') {
      requireAuthUnlessChatOpen(req, config.apiToken, config.chatOpen);
      const body = await readJson(req, config.maxBodyBytes);
      return sendJson(res, 200, chatWire.prepareTurn(body.sessionId, body));
    }

    if (req.method === 'POST') requireAuth(req, config.apiToken);

    if (req.method === 'POST' && url.pathname === '/api/v1/research/run') {
      const body = await readJson(req, config.maxBodyBytes);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendJson(res, 400, { error: 'request body must be an object containing task' });
      }
      const report = await researchWorker.run(body.task);
      return sendJson(res, 200, report);
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/research/adjudicate') {
      const body = await readJson(req, config.maxBodyBytes);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendJson(res, 400, { error: 'request body must be an object containing task_id and claims' });
      }
      const report = await claimVerifier.verify({
        taskId: body.task_id,
        claims: body.claims,
        dataClassification: body.data_classification ?? null
      });
      return sendJson(res, 200, report);
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/prices/observe') {
      const body = await readJson(req, config.maxBodyBytes);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendJson(res, 400, { error: 'request body must be a price observation object' });
      }
      const result = await priceIntelligence.observe(body);
      return sendJson(res, 201, result);
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/prices/history') {
      const itemIdentity = url.searchParams.get('item_identity');
      const merchant = url.searchParams.get('merchant');
      const observations = await priceIntelligence.history({
        itemIdentity,
        merchant
      });
      return sendJson(res, 200, {
        schema: 'avrone-i2.price-history/v1',
        count: observations.length,
        observations
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/audio/tick') {
      const body = await readJson(req, config.maxBodyBytes);
      return sendJson(res, 200, resonant.tick(body.belief, body.otherBelief));
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/audio/silence') {
      return sendJson(res, 200, resonant.silence());
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/code/write') {
      const body = await readJson(req, config.maxBodyBytes);
      if (config.requireQuorum) {
        return sendJson(
          res,
          200,
          await codingQuorum.run({
            goal: body.goal || `write ${body.path}`,
            path: body.path,
            content: body.content ?? ''
          })
        );
      }
      return sendJson(res, 200, await coding.writeFile(body.path, body.content ?? ''));
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/code/quorum') {
      const body = await readJson(req, config.maxBodyBytes);
      return sendJson(res, 200, await codingQuorum.run(body));
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/terminal') {
      const body = await readJson(req, config.maxBodyBytes);
      return sendJson(res, 200, await coding.execute(body.command, { cwd: body.cwd }));
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/federation/publish') {
      const anomalies = await analyzeAccessLog(config.accessLog);
      return sendJson(res, 200, await federation.publish(anomalies.severity));
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/federation/ingest') {
      const body = await readJson(req, config.maxBodyBytes);
      return sendJson(res, 200, await federation.ingest(body.peerId, body.digest));
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/cockpit/action') {
      const body = await readJson(req, config.maxBodyBytes);
      const sessionLinks = createSessionLinkStore(config.attestationDir);
      const result = await runCockpitAction(body.action, body, {
        tlsHandle: tlsHandle.current,
        resonant,
        codingQuorum,
        federation: {
          publishLocal: () => federation.publish('ok'),
          publishObservation: (opts) => federation.publishObservation(opts)
        },
        avroneStack: getAvroneStackAdapter(),
        attestationLink: async (opts) => {
          let sbomSha = opts.sbomSha256;
          if (!sbomSha) {
            const sbom = await attestation.sbom();
            sbomSha = sbom.sha256;
          }
          const link = buildSessionLink({
            ...opts,
            sbomSha256: sbomSha,
            latticeRoot: process.env.CONTROL12_LATTICE_ROOT || 'avrone-duekrey'
          });
          await sessionLinks.append(link);
          return link;
        },
        renewStatus: () => runRenewRespond({ accessLog: config.accessLog }),
        anomalies: () => analyzeAccessLog(config.accessLog)
      });
      return sendJson(res, 200, { action: body.action, result });
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/security/tls/reload') {
      if (!tlsHandle.current?.setSecureContextFromDisk) {
        return sendJson(res, 400, { error: 'TLS not enabled' });
      }
      return sendJson(res, 200, await tlsHandle.current.setSecureContextFromDisk());
    }

    return sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    const status = error.statusCode || 500;
    return sendJson(res, status, { error: error.message, code: error.code });
  }
};

const handle = createAppServer(handler);
tlsHandle.current = handle;
installTlsReloadSignal(handle);

handle.server.listen(config.port, config.host, () => {
  const address = handle.server.address();
  console.log(
    `Living Intermediate v${config.version} on ${handle.mode}://${config.host}:${address.port}`
  );
  console.log(`chatOpen=${config.chatOpen} requireQuorum=${config.requireQuorum} mtls=${handle.mtls}`);
});
