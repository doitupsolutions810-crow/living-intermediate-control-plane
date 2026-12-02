# AVRONE-I2 M5 — Grok-Bot sandbox dispatch

## Purpose

M5 connects the LICP provenance-first research worker to the Grok-Bot research
runtime. LICP remains the admission, policy, evidence, and audit authority.
Grok-Bot is an execution worker that returns candidate public source material;
it does not adjudicate claims or declare facts verified.

## Contract

Canonical JSON Schema: `schemas/avrone-i2/v1/grok-dispatch.schema.json` (request, response and durable job envelopes are in `$defs`).

LICP sends `avrone-i2.grok-dispatch-request/v1` with only:
- `task_id` and the validated `objective`;
- the task's `allowed_domains`;
- bounded `max_results`, `max_steps`, and `max_duration_seconds`.

Grok-Bot returns `avrone-i2.grok-dispatch-response/v1`, echoing the task ID
and returning source URL, title, excerpt, and optional publication date. The
LICP worker independently re-normalizes URLs, applies the same allowlist,
computes SHA-256 content hashes, writes the append-only evidence manifest,
and emits the Crow OS task/source/report events. Returned evidence remains
`unverified`.

## Security controls

- A dedicated dispatch secret is required, even when Grok-Bot's general API
  authentication is disabled. Keep it separate from the normal API token.
- Grok-Bot uses only the fixed `grok-researcher` profile. No requester-selected
  agent, shell, terminal, node execution, browser automation, GitHub writes,
  MCP, task board, or autonomous mutation tools are passed to the run.
- The service exposes only `web.search` and `web.scrape`. Search results are
  filtered to the task's allowlist. Scrape requests and each HTTP redirect are
  checked against the same allowlist and the existing public-network guard.
- The task is public-only, with a maximum of 10 results, 8 execution steps and
  30 seconds. Objective length, domain syntax, field set and task ID are checked
  at the dispatch boundary. The service defaults to at most two active tasks
  (configurable from 1 to 8 with `AVRONE_I2_DISPATCH_MAX_ACTIVE`).
- Jobs are submitted to `POST /api/avrone/research/jobs`, polled through
  `GET /api/avrone/research/jobs/:taskId`, and canceled with
  `DELETE /api/avrone/research/jobs/:taskId`. `GET /api/avrone/research/queue`
  reports queue depth and worker readiness. The earlier synchronous dispatch
  endpoint remains for compatibility; the LICP provider now uses the queue API.
- The worker persists validated request envelopes, job state, attempt counts,
  task leases and results in a local SQLite WAL database. Outstanding jobs are
  bounded (default 100), expired leases are recovered, and terminal records
  are retained for seven days by default.
- Source excerpts are copied into the response only from successful 2xx page
  captures returned by the scoped `web.scrape` tool. The agent's final prose or
  JSON is never accepted as evidence content; LICP still recalculates hashes and
  independently validates each result before storing it.
- LICP caps the streamed Grok-Bot response at 140 KB before JSON parsing and checks the response identity, schema, task ID, timestamps and bounded result count.
- HTTP redirects for the LICP-to-Grok service request are disabled. HTTPS is
  mandatory except explicit localhost development.
- Caller disconnect, task timeout, or an authenticated cancel request aborts
  the agent loop, tool fetches, and model API request. Active task entries are
  removed in a `finally` path.
- No local files, host paths, credentials, or user workspace are mounted or
  transferred as part of M5. There is no task filesystem to clean up; results
  remain in memory until the response and are persisted by LICP only after its
  own evidence checks.

## Configuration

On LICP:
```dotenv
AVRONE_RESEARCH_PROVIDER=grok-bot
AVRONE_GROK_BOT_URL=https://grok.example.org
AVRONE_GROK_BOT_TOKEN=<shared dispatch secret>
AVRONE_GROK_BOT_API_TOKEN=<Grok-Bot API_TOKEN>
```

On Grok-Bot:
```dotenv
API_AUTH=on
API_TOKEN=<same value as LICP AVRONE_GROK_BOT_API_TOKEN>
AVRONE_I2_DISPATCH_TOKEN=<same value as LICP AVRONE_GROK_BOT_TOKEN>
AVRONE_I2_DISPATCH_MAX_ACTIVE=2
AVRONE_I2_DISPATCH_MAX_OUTSTANDING=100
AVRONE_I2_JOB_RETENTION_DAYS=7
AVRONE_I2_EXECUTION_MODE=host-process-restricted
```

Use a secret manager or deployment secret injection in actual deployments.
Do not commit real tokens. The localhost HTTP exception is for isolated
development only.

## Verification

- Grok-Bot: `node --test tests/unit/avrone-i2-dispatch.test.mjs tests/unit/avrone-i2-dispatch-queue.test.mjs tests/unit/avrone-i2-isolation.test.mjs` and
  `npm test`.
- LICP: `cd platform && node --test test/avrone-i2-grok-bot-provider.test.mjs`
  and `npm test`.
- CI is expected to run the full offline suite on these feature branches.

## Security boundary and remaining work

Dispatch now uses a durable SQLite WAL queue with bounded outstanding jobs,
leased claims/heartbeats, restart recovery, bounded retries for transient worker
contention, idempotent task IDs, cancellation, persisted results and seven-day
default terminal retention. LICP submits and polls durable jobs rather than
holding a single HTTP request open for the entire run. The queue database must
live on persistent local storage; it is not a multi-region or network-filesystem
distributed queue.

Execution still uses the fixed Grok-Bot agent runtime in the service process;
public retrieval occurs through host-side netguarded web tools. The default
`host-process-restricted` mode is explicitly **not a per-task microVM**. Setting
`AVRONE_I2_EXECUTION_MODE=microvm` (or any unsupported mode) disables research
execution and returns an unavailable response rather than silently falling
back. A real Kata/Firecracker executor that runs the complete agent loop and
tool broker inside a task VM, plus service-to-service mTLS/rotating credentials
and tested network egress policy, remains required before production autonomous
research.
