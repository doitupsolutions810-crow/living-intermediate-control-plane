# AVRONE-I2 M5 — Grok-Bot sandbox dispatch

## Purpose

M5 connects the LICP provenance-first research worker to the Grok-Bot research
runtime. LICP remains the admission, policy, evidence, and audit authority.
Grok-Bot is an execution worker that returns candidate public source material;
it does not adjudicate claims or declare facts verified.

## Contract

Canonical JSON Schema: `schemas/avrone-i2/v1/grok-dispatch.schema.json` (request and response definitions are in `$defs`).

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
```

Use a secret manager or deployment secret injection in actual deployments.
Do not commit real tokens. The localhost HTTP exception is for isolated
development only.

## Verification

- Grok-Bot: `node --test tests/unit/avrone-i2-dispatch.test.mjs` and
  `npm test`.
- LICP: `cd platform && node --test test/avrone-i2-grok-bot-provider.test.mjs`
  and `npm test`.
- CI is expected to run the full offline suite on these feature branches.

## Security boundary and remaining work

This is an authenticated, in-process agent-runtime dispatch, not a separate
microVM scheduler. The researcher agent's Docker node remains network-disabled,
but public retrieval occurs through Grok-Bot's host-side, netguarded web tools.
The endpoint does not yet provision a per-task container or task-scoped
filesystem. Production deployment should add a queue-backed worker lifecycle,
per-task microVM or equivalent isolation, service-to-service mTLS/rotating
credentials, and a tested network egress policy before enabling autonomous
long-running research.
