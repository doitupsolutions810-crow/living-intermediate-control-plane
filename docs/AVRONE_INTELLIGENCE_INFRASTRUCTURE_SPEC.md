# AVRONE Intelligence Infrastructure (AVRONE-I²)
## Engineering Specification v1.0

**Status:** Proposed architecture baseline  
**Deployment:** Hybrid local + cloud  
**Scale:** Distributed  
**Autonomy profile:** Sandbox-first; no autonomous production mutation  
**Canonical control-plane repository:** `living-intermediate-control-plane`  
**Owner namespace:** `doitupsolutions810-crow`

## 1. Mission and scope

AVRONE-I² is a distributed intelligence platform for deep research, source discovery, evidence verification, market and service intelligence, autonomous sandbox execution, repository engineering, and operational monitoring.

The platform must find information, preserve provenance, distinguish facts from inference, challenge its own conclusions, and expose reproducible evidence. It must not treat model agreement, search-result count, or a successful process exit as proof.

### 1.1 Required capabilities

1. Federated web research through independently configurable search and extraction providers.
2. Evidence capture with canonical URL, retrieval time, publication time when available, content hash, source identity, and extraction method.
3. Claim-level verification, contradiction detection, source-independence analysis, and confidence calibration.
4. Price and service intelligence with product identity normalization, merchant/plan identity, currency, tax/shipping treatment, stock state, and timestamped observations.
5. Durable multi-agent workflows with retries, cancellation, idempotency, deadlines, and replay.
6. Sandboxed browser, code, shell, and repository work.
7. Distributed local/cloud workers with policy-controlled task placement.
8. Audit, telemetry, cost controls, secrets management, backup, and disaster recovery.
9. Evaluation loops that measure agent quality and propose improvements without self-authorizing production deployment.

### 1.2 Explicit non-goals for v1

- No unrestricted internet access from every worker.
- No direct agent access to production credentials, cloud root credentials, or host Docker sockets.
- No automatic merge, release, production deployment, financial transaction, purchase, or external account mutation.
- No claim that web research can retrieve literally all online information. Coverage is bounded by provider indexes, access controls, robots/terms, paywalls, rate limits, and source availability.
- No single numeric “truth score” that substitutes for evidence review.

## 2. Existing repository responsibilities

Preserve the existing repositories and their working contracts. Integrate rather than rewrite.

| Repository | Canonical responsibility | Integration contract |
|---|---|---|
| `crow-os` | Trust kernel, attested ledger, capability model, durable workflow primitives | Authoritative capability checks and append-only evidence/action events |
| `avrone-daemon` | Agent planning, squads, tool loop, deep review, MCP, run replay | Agent execution adapter; no policy bypass |
| `grok-bot-` | Docker/Ollama/browser/RAG runtime, approvals, live tests, operator UI | Sandboxed worker provider and human-facing run console |
| `living-intermediate-control-plane` | Distributed control plane, policy, federation, attestation, cockpit | System-of-record for task admission, federation and status |
| `control12-lattice-ops` | Typed intents, deterministic planning, policy admission and release governance | Policy decision and lifecycle gate |
| `great-scale` | Mathematical/scientific analysis and reproducible research bridges | Optional domain-specific verifier; claims must include derivations and test artifacts |
| `TrainLLM` | Model experimentation and evaluation | Offline/isolated model evaluation; no production model promotion |
| `cyclekernel-showcase` | Experimental simulation and monitoring | Non-authoritative observability and simulation source |

The Avrone historical mirror remains frozen. Do not create a second canonical implementation there.

## 3. Target architecture

### 3.1 Logical planes

**Experience plane**
- Avrone cockpit and Grok-Bot UI.
- REST API and streaming task events.
- Operator approval and audit views.

**Control plane**
- API gateway and identity.
- Typed task/intent registry.
- CONTROL12 deterministic planner and policy admission.
- Placement scheduler, quotas, deadlines, and cancellation.
- Federation registry and node health.

**Execution plane**
- Local worker pool and cloud worker pool.
- Agent runtime adapters for Avrone Daemon and Grok-Bot.
- Ephemeral sandbox manager.
- Browser, code, document, and repository tools.
- Provider adapters for LLMs and search.

**Evidence plane**
- Evidence object store.
- Claim and source registry.
- Provenance graph and contradiction links.
- PostgreSQL metadata and pgvector retrieval index.
- Append-only hash-chained event/attestation ledger.

**Observability plane**
- OpenTelemetry traces, metrics, and structured logs.
- Prometheus-compatible metrics and Grafana dashboards.
- Cost, latency, queue depth, provider health, sandbox and policy-denial dashboards.

### 3.2 High-level flow

```mermaid
flowchart TB
  UI[Avrone Cockpit / Grok-Bot UI] --> API[API Gateway + Identity]
  API --> INTENT[Typed Intent Registry]
  INTENT --> PLAN[CONTROL12 Planner + Policy]
  PLAN --> SCHED[Placement Scheduler]
  SCHED --> LOCAL[Local Worker Pool]
  SCHED --> CLOUD[Cloud Worker Pool]
  LOCAL --> SANDBOX[Ephemeral Sandboxes]
  CLOUD --> SANDBOX
  SANDBOX --> AGENTS[Avrone / Grok-Bot Agent Adapters]
  AGENTS --> SEARCH[Search + Crawl Provider Adapters]
  AGENTS --> VERIFY[Claim Verification Engine]
  SEARCH --> EVIDENCE[Evidence Ingestion]
  VERIFY --> EVIDENCE
  EVIDENCE --> DB[(PostgreSQL + pgvector)]
  EVIDENCE --> OBJ[(S3-compatible Object Store)]
  EVIDENCE --> LEDGER[Crow OS Attested Ledger]
  PLAN --> LEDGER
  AGENTS --> EVENTS[Event Bus]
  EVENTS --> OBS[OpenTelemetry / Prometheus]
  OBS --> DASH[Grafana / Operator Console]
  LEDGER --> DASH
```

### 3.3 Workflow lifecycle

All consequential work follows the CONTROL12 lifecycle:

`INTENT → PLAN → POLICY → BUILD → VERIFY → ADMIT → EXECUTE → OBSERVE → ATTEST → LEARN`

- A task starts as a validated, typed intent with actor, purpose, scope, data classification, budget, deadline, and requested capabilities.
- The deterministic planner emits a bounded plan.
- Policy admission checks identity, capabilities, resource limits, destination allowlists, and autonomy profile.
- Work executes in an isolated sandbox.
- Verification evaluates output against task-specific acceptance criteria and independent evidence.
- Attestation records what ran, under which image/configuration, with which inputs and outputs, and what checks passed.
- Learning stores evaluation results and proposed improvements; it cannot silently expand permissions.

## 4. Distributed deployment topology

### 4.1 Local site

- One control-plane node or small HA pair.
- Local worker nodes with CPU/GPU capacity.
- Local encrypted object cache and database replica where justified.
- Site gateway with outbound-only federation tunnel by default.
- Local secrets agent and hardware-backed signing key where available.

### 4.2 Cloud site

- Managed Kubernetes or K3s/Kubernetes worker cluster.
- Stateless API and worker replicas.
- Managed PostgreSQL or PostgreSQL operator with tested backups.
- S3-compatible object storage with versioning and retention.
- Private network connectivity; no public database endpoints.
- Autoscaling based on queue depth, concurrency, GPU availability, and budget.

### 4.3 Orchestration choice

Use Kubernetes for multi-node production scheduling. Use K3s for small edge clusters. Docker Compose remains the developer and single-node integration profile. Do not introduce a service mesh until measured needs justify its operational cost.

Temporal is the preferred durable workflow engine. If an existing repository queue must remain during migration, wrap it behind a workflow adapter and migrate incrementally. Redpanda/Kafka is a later-stage event backbone; begin with the smallest durable event mechanism already supported by the control plane and add a broker only when throughput or fan-out requires it.

## 5. Service integration catalogue

Every external service is an adapter behind an internal interface. Provider keys are optional deployment secrets and never checked into Git.

### 5.1 Search and retrieval

- Exa: semantic discovery and related-source retrieval.
- Tavily: agent-oriented web search and extraction.
- Brave Search API: independent search index.
- Firecrawl: crawling and page extraction.
- Direct HTTP fetch: constrained retrieval for known URLs.
- Playwright: browser-only workflows where pages require interaction.

Implement provider adapters with a common request/response schema, timeout, retry budget, rate limit, provenance fields, and provider health state. Use at least two independent search indexes for high-impact research; provider overlap is not independent corroboration when the underlying source is the same.

### 5.2 Domain sources

- Scholarly research: Crossref, OpenAlex, Semantic Scholar, PubMed where relevant.
- Code and software: GitHub API, package registries, release feeds, official documentation.
- Public data: government open-data portals and official statistics APIs.
- Commerce: merchant/product feeds and permitted retailer APIs; browser extraction only where allowed.
- Service intelligence: official pricing pages, status pages, changelogs, and service APIs.

Do not bypass paywalls, authentication, robots restrictions, rate limits, or terms of service. Record coverage gaps.

### 5.3 Models

Support OpenAI-compatible endpoints and local model servers (Ollama/vLLM) behind a model router. Model selection is based on task capability, measured latency, cost, context limits, and evaluation results. Do not hard-code one model as the sole reasoning authority.

### 5.4 Storage and messaging

- PostgreSQL: tasks, claims, sources, prices, provider state, users, policy decisions.
- pgvector: semantic retrieval; not the authority for factual provenance.
- S3-compatible object store (MinIO locally, managed S3-compatible service in cloud): raw snapshots, extracted documents, test artifacts.
- Crow OS ledger: append-only, hash-chained action and attestation history.
- Temporal: durable orchestration.
- Event broker: introduce Redpanda/Kafka only after load testing demonstrates need.

## 6. Evidence and verification model

### 6.1 Core entities

- `ResearchTask`: objective, scope, actor, policy profile, budget, deadline.
- `Source`: canonical URL, publisher/author, source class, publication date, retrieval timestamp, content hash, access method.
- `EvidenceArtifact`: immutable raw or normalized content reference, MIME type, hash, storage URI.
- `Claim`: atomic proposition, subject, predicate, object/value, time scope, status.
- `ClaimEvidence`: supports/refutes/qualifies relation, quoted span or locator, extraction method.
- `PriceObservation`: product/service identity, merchant, currency, price, tax/shipping inclusion, availability, timestamp, source.
- `VerificationRun`: verifier version, checks performed, results, unresolved conflicts.
- `Attestation`: signed statement over task, inputs, artifacts, policy, runtime image and verification result.

### 6.2 Verification procedure

1. Decompose the answer into atomic, testable claims.
2. Retrieve original/primary sources where possible.
3. Normalize URLs, publisher identity, timestamps, and document hashes.
4. Detect syndicated or duplicated sources so copies are not counted as independent corroboration.
5. Compare claims with independent sources and authoritative registries.
6. Search explicitly for counter-evidence and stale/changed information.
7. Assign a calibrated status: `supported`, `contradicted`, `mixed`, `insufficient_evidence`, or `not_testable`.
8. Record confidence as a calibrated estimate with explanation, not an unexplained percentage.
9. Publish only with source citations and an uncertainty section.

No attestation is issued without measurements and reproducible verification artifacts. A claim's status must be revisable when sources change.

## 7. Price and service intelligence

Normalize product identity using GTIN/UPC/EAN, manufacturer part number, model, variant, region, and condition. Normalize service identity using plan, billing interval, usage tier, geography, currency, and effective date.

Store each observation as a time-series event; never overwrite the historical price. Calculate landed cost separately from listed price. Mark estimates, scraped values, and unverified availability explicitly. Alert on changes only after deduplication and source-quality checks.

## 8. Sandbox autonomy and security model

### 8.1 Autonomy profile

**Sandbox autonomy is the default and maximum autonomous profile for this specification.**

Agents may:
- Search and read permitted public sources.
- Create files and run code inside disposable workspaces.
- Install dependencies inside ephemeral sandboxes from approved registries.
- Run tests, benchmarks, simulations, and static analysis.
- Create proposed patches and draft pull requests where the integration is explicitly enabled.
- Produce reports and evidence bundles.

Agents may not autonomously:
- Merge or release code.
- Deploy to production or alter production infrastructure.
- Access host credentials, production secrets, or unrestricted host files.
- Perform purchases, payments, account changes, or external communications.
- Change policy, expand their own capabilities, or disable audit.
- Reach arbitrary private network destinations.

### 8.2 Isolation controls

- Prefer microVM isolation (Firecracker/Kata) for untrusted code; gVisor is an acceptable lower-overhead profile after threat-model review.
- No privileged containers and no host Docker socket mounted into agent sandboxes.
- Read-only base image, ephemeral writable workspace, CPU/memory/PID/time quotas.
- Default-deny egress with explicit domain/IP allowlists and DNS controls.
- Separate per-task identity and short-lived credentials.
- No host mounts except narrowly scoped, read-only input artifacts.
- SBOM, image digest pinning, vulnerability scan, and signed build provenance.
- Network and filesystem audit events retained in the ledger.
- Kill switch, task cancellation, and sandbox destruction tested.

### 8.3 Governance invariants

- Deny overrides allow.
- Child capabilities are never greater than parent capabilities.
- Revocation propagates through the capability lineage.
- Observation precedes promotion.
- No attestation without measurement.
- Production changes require explicit human authorization.
- Policy and audit services fail closed for privileged operations.

## 9. Hardware and capacity profiles

Hardware is capacity-planned from measured concurrency and model size, not from a single fixed bill of materials.

### Development / edge node
- 16–32 CPU cores.
- 128–256 GB RAM; ECC preferred.
- 2–4 TB NVMe.
- Optional single GPU with 24–32 GB VRAM.
- 10 GbE where shared storage or distributed workers require it.

### Local GPU worker
- 32–64 CPU cores.
- 256 GB ECC RAM.
- One or more GPUs selected from model VRAM and throughput benchmarks.
- 4–8 TB NVMe scratch; separate durable object storage.
- UPS, thermal monitoring, and remote management.

### Cloud worker pool
- CPU workers for retrieval, parsing, orchestration and verification.
- GPU workers autoscaled by queue and budget.
- Separate control-plane and sandbox node pools.
- Region and data residency selected by classification and user requirements.

Initial reference build: 256 GB ECC RAM, 2–4 TB NVMe, 10 GbE, and one 32 GB-class GPU is a capable development node, not a production capacity guarantee. Benchmark representative workloads before procurement.

## 10. API and event contracts

Version all public/internal contracts. Use OpenAPI for HTTP and JSON Schema for events.

Minimum endpoints:
- `POST /v1/research/tasks` — submit typed research intent.
- `GET /v1/research/tasks/{task_id}` — task status and policy state.
- `GET /v1/research/tasks/{task_id}/events` — streamed progress.
- `GET /v1/research/tasks/{task_id}/report` — report with claim-level citations.
- `GET /v1/evidence/{evidence_id}` — evidence metadata and authorized artifact link.
- `POST /v1/verification/runs` — request independent verification.
- `GET /v1/prices/observations` — query normalized price history.
- `GET /health/live`, `GET /health/ready`, `GET /metrics`.

Every event includes `event_id`, `schema_version`, `task_id`, `timestamp`, `producer`, `correlation_id`, and idempotency key. Do not put secrets or raw sensitive content into event metadata.

## 11. Observability, reliability and SLO targets

Initial targets are engineering goals to validate in load tests, not claims of current performance.

- Control-plane API availability: 99.5% monthly during pilot.
- Task event durability: no acknowledged event loss in tested restart/failover scenarios.
- Task recovery: resumable after worker loss; idempotent task steps.
- Research report provenance: 100% of material factual claims linked to evidence or explicitly marked unsupported.
- Sandbox escape tests: zero successful escapes in the defined security test suite.
- Secret leakage: zero known canary secrets in logs, artifacts, prompts, or telemetry.
- Queue and provider backpressure: bounded; no unbounded retries.
- Every task records provider/model usage, latency, retries, token/cost estimates, and failure reasons.

## 12. Testing and acceptance strategy

### Unit and contract
- Schema validation and compatibility tests.
- Capability attenuation and revocation tests.
- Policy deny-overrides-allow tests.
- Provider adapter timeout, retry, rate-limit and malformed-response tests.
- Claim extraction and source normalization tests.
- Price identity and currency/landed-cost tests.

### Integration
- Search → extraction → evidence storage → claim verification → cited report.
- Temporal restart/replay and duplicate event delivery.
- Local-to-cloud task dispatch and worker loss.
- PostgreSQL/object-store backup and restore.
- GitHub read-only analysis and sandbox patch generation.
- Model router fallback and provider outage.

### Security and adversarial
- Prompt injection in retrieved pages and documents.
- SSRF, DNS rebinding, redirect abuse, path traversal, archive bombs.
- Sandbox escape, privilege escalation, secret exfiltration, egress bypass.
- Malicious package and dependency tests.
- Poisoned, duplicated, stale and conflicting sources.
- Capability escalation and forged attestation.
- Data deletion, retention and redaction behavior.

### Evaluation
Maintain a versioned benchmark set with known-answer tasks, hard negatives, conflicting sources, time-sensitive claims, and product variants. Measure retrieval recall, evidence precision, unsupported-claim rate, contradiction detection, citation correctness, price match accuracy, latency, and cost. A release candidate must meet thresholds defined by the benchmark owner and retain raw evaluation artifacts.

### Promotion gates
A component can move from sandbox to staging only after tests, security scan, SBOM, signed artifact, and independent review pass. Production requires separate human authorization. No agent can approve its own output.

## 13. Repository implementation plan

### Stage A — Contracts and architecture
- This repository: architecture spec, system context diagram, threat model, API/event schemas, integration decision records.
- CONTROL12: typed intent schema, policy profiles, capability manifest, deterministic admission contract.
- Crow OS: ledger event and attestation contract.

### Stage B — Research vertical slice
- Add a research gateway/provider adapter package.
- Implement two search adapters and one extraction adapter.
- Add immutable evidence artifacts and source/claim tables.
- Implement claim-level verifier and cited report endpoint.
- Integrate Avrone Daemon/Grok-Bot as execution adapters.

### Stage C — Distributed durable runtime
- Add Temporal workflow definitions and worker adapters.
- Add local and cloud worker registration/health.
- Add queue-based placement, quotas, cancellation, idempotency and recovery.
- Add telemetry and operator views.

### Stage D — Market/service intelligence
- Product/service identity resolver.
- Merchant/plan adapters and observation history.
- Price comparison, change detection and source freshness policies.

### Stage E — Controlled evolution
- Reproducible sandbox builds.
- Benchmark and regression pipeline.
- Signed artifacts, SBOM, attestations and human-reviewed promotion.
- Crow OS boot/runtime integration after service contracts stabilize.

## 14. First executable milestones

### M0 — Baseline and contracts (first)
Deliver:
- Repository and CI inventory.
- Architecture decision records.
- Threat model and sandbox boundary.
- Versioned task, source, claim, evidence, price and attestation schemas.
- Contract tests and a minimal local Compose profile.

Acceptance:
- All schemas validate positive and negative fixtures.
- Policy tests prove deny-overrides-allow and capability attenuation.
- No production secrets are required to run the local profile.

### M1 — Research vertical slice
Deliver:
- Search adapter interface.
- Two independent provider adapters.
- Extraction and immutable evidence storage.
- Claim decomposition and evidence linking.
- Report with citations, contradictions and uncertainty.

Acceptance:
- One end-to-end research task completes locally.
- Each material claim has evidence or an explicit unsupported status.
- Provider outage and duplicate-source fixtures behave correctly.

### M2 — Verification and provenance
Deliver:
- Independent verifier role.
- Contradiction search.
- Source deduplication and freshness.
- Crow OS ledger integration and signed attestation.

Acceptance:
- Tampered artifacts are detected.
- Duplicate syndicated sources do not count as independent corroboration.
- No attestation is emitted without passing verification artifacts.

### M3 — Distributed sandbox workers
Deliver:
- Local worker and cloud worker registration.
- Durable workflow, retries, cancellation and replay.
- Ephemeral sandbox with default-deny egress.
- Resource quotas and kill switch.

Acceptance:
- Worker loss does not lose acknowledged tasks.
- Sandboxes are destroyed after completion or cancellation.
- Egress-denied and privilege-escalation tests pass.

### M4 — Price/service intelligence
Deliver:
- Identity normalization and observation schema.
- Initial permitted merchant/service adapters.
- Historical comparison and alerts.

Acceptance:
- Variant mismatch tests fail safely.
- Currency, shipping and tax fields are not silently conflated.
- Every observation has a source and retrieval timestamp.

### M5 — Authenticated Grok-Bot research dispatch (implemented)
Deliver:
- Strict service-to-service request and response contracts.
- Fixed read-only researcher profile with task-scoped HTTPS domain allowlists.
- Direct page-capture evidence receipts; model-authored final prose is never accepted as evidence.
- Bounded deadlines, output sizes, tool steps, cancellation and concurrency.
- LICP-side revalidation, evidence hashing, append-only storage and Crow OS audit events.

Acceptance:
- Only the fixed research identity and scoped read-only tools execute.
- Off-domain and redirected requests are rejected.
- Candidate evidence remains unverified until independent adjudication.

### M6 — Durable dispatch queue and task lifecycle (implemented, local single-host)
Deliver:
- Persistent SQLite WAL queue with idempotent task IDs and bounded outstanding work.
- Worker leases, heartbeats, expiry recovery, bounded contention retries and restart persistence.
- Submit/status/cancel APIs with bounded result retention.
- LICP submit-and-poll client with cancellation propagation.
- Explicit execution-mode gate that refuses unsupported microVM mode.

Acceptance:
- Acknowledged tasks survive service restarts on persistent local storage.
- Duplicate submissions do not create duplicate work.
- Queued and running tasks can be inspected and canceled.
- Unsupported execution modes fail closed, never fall back silently.

### M7 — Firecracker guest-execution prototype (code + hardware-independent tests; real-host acceptance pending)
Deliver:
- Firecracker/jailer host preflight for KVM, cgroup-v2 controllers, exact binary versions, static ELF builds and pinned guest artifacts.
- Per-task jail root, private kernel/rootfs copy, cgroup resource limits, new PID namespace, rootfs and vsock only (no guest network device).
- Guest-side AVRONE research loop using host-CID vsock RPC for model inference and domain-allowlisted web tools.
- Host broker with per-task UDS permissions, HTTPS allowlist/redirect checks and directly captured scrape receipts; the guest returns only an identity-bound task acknowledgement.
- Fail-closed mode selection and no host-process fallback; Firecracker remains disabled in generic Compose by default.
- Guest-image manifest/build script and hardware-independent executor/broker tests.

Acceptance still outstanding:
- Boot the pinned guest on a real Linux KVM host and prove the full agent loop runs in the guest.
- Verify actual cgroup quotas, absence of guest IP networking, cancellation/timeout/crash teardown and cgroup/socket cleanup.
- Run tamper tests against the real kernel/rootfs/worker artifacts and validate egress from inside the guest.
- Add workload mTLS/rotating identity, multi-host queue/lease fencing and runtime attestation before production.

### M8 — Controlled evolution and operations
Deliver:
- Benchmark runner, signed build artifacts, SBOM, telemetry, dashboards, backup/restore drills.
- Pull-request generation and human promotion workflow.

Acceptance:
- No agent can merge or deploy autonomously.
- A full sandbox-to-review path is reproducible.
- Recovery, security, quality and cost reports are generated.

### M8 — Controlled evolution and operations
Deliver:
- Benchmark runner, signed build artifacts, SBOM, telemetry, dashboards, backup/restore drills.
- Pull-request generation and human promotion workflow.

Acceptance:
- No agent can merge or deploy autonomously.
- A full sandbox-to-review path is reproducible.
- Recovery, security, quality and cost reports are generated.

## 15. Immediate build order

Run workstreams in parallel only after the shared contracts are agreed:

1. **Governance:** CONTROL12 intent, policy, capability and approval schemas.
2. **Trust:** Crow OS ledger event and attestation contracts.
3. **Research:** provider adapters, extraction, evidence and claim model.
4. **Runtime:** Avrone/Grok-Bot worker adapter and sandbox boundary.
5. **Operations:** local Compose profile, telemetry, CI and security tests.

The integration owner is the Living Intermediate Control Plane. Each workstream owns its implementation in its canonical repository and contributes versioned contracts and tested adapters.

## 16. Initial decision register

| Decision | Baseline |
|---|---|
| Deployment | Hybrid local + cloud |
| Cluster | Docker Compose for development; K3s/Kubernetes for distributed deployment |
| Workflow | Temporal behind a workflow adapter |
| Database | PostgreSQL + pgvector |
| Evidence blobs | MinIO locally; S3-compatible cloud object store |
| Trust ledger | Crow OS append-only attested ledger |
| Policy | CONTROL12 deterministic admission |
| Agent runtime | Avrone Daemon and Grok-Bot adapters |
| Search | Provider-neutral adapters; Exa/Tavily/Brave candidates |
| Extraction | Firecrawl + constrained direct fetch + Playwright |
| Model serving | Provider router; Ollama/vLLM local and remote compatible APIs |
| Observability | OpenTelemetry + Prometheus + Grafana |
| Autonomy | Sandbox only; human approval for promotion and external side effects |

## 17. Definition of done for AVRONE-I² v1

AVRONE-I² v1 is ready for pilot when a user can submit a research or price-intelligence task; the control plane validates and admits it; multiple workers retrieve and extract evidence; independent verification challenges the result; the evidence and execution are auditable; a cited report is returned; the workflow survives worker restart; and all code/browser experiments remain confined to disposable sandboxes.

A pilot is not production authorization. Production promotion remains a separate, explicitly human-controlled governance event.
