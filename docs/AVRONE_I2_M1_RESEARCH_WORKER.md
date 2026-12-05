# AVRONE-I2 M1 research worker

The cross-repository test exercises an authenticated local HTTP research
request using the fixture provider, the real CONTROL12 policy CLI and the
Crow OS ledger helper. It checks missing capability and authentication
rejections, then exports an operator-signed ledger checkpoint and verifies it
with only a public key. This is a local synthetic rehearsal, not a live model,
network research, or production deployment. The checkpoint authenticates the
operator's statement over an HMAC-verified snapshot; it does not let the public
verifier check the original HMAC signatures.

The first research vertical slice is provenance-first. It captures source records
and excerpts, computes content hashes, persists a tamper-evident local evidence
manifest, and emits typed task/source/report events into the Crow OS signed ledger. Before any provider call, the worker also requests
sandbox capability admission from CONTROL12.

## Offline local profile

Requirements: Node.js 20+, Python 3.11+, and sibling Crow OS and CONTROL12
checkouts (or set AVRONE_CROW_OS_REPO_PATH and AVRONE_CONTROL12_LATTICE_OPS_PATH).

Run: `bash scripts/dev-avrone-i2.sh`

The default provider is `fixture`. These records are synthetic test fixtures,
not live web results. This mode requires no cloud/API credentials.

## Live search

Two public-data providers are available:

- **Tavily:** set `AVRONE_RESEARCH_PROVIDER=tavily` and `TAVILY_API_KEY`.
- **Grok-Bot sandbox dispatch:** set `AVRONE_RESEARCH_PROVIDER=grok-bot`,
  `AVRONE_GROK_BOT_URL`, and `AVRONE_GROK_BOT_TOKEN`. The LICP process sends
  a strict, task-scoped dispatch request to Grok-Bot over HTTPS. Set
  `AVRONE_GROK_BOT_API_TOKEN` to the Grok-Bot `API_TOKEN` when its global
  `API_AUTH=on` middleware is enabled. Use separate values for the dispatch
  secret and the global API token. HTTP is accepted only for explicit localhost
  development with `AVRONE_GROK_BOT_ALLOW_HTTP=true`.

On Grok-Bot, configure `AVRONE_I2_DISPATCH_TOKEN` to the same value as LICP's
`AVRONE_GROK_BOT_TOKEN`. Keep `API_AUTH=on`; configure the normal `API_TOKEN`
separately. The dispatch endpoint is `POST /api/avrone/research/dispatch` and
the task cancellation endpoint is `DELETE /api/avrone/research/dispatch/:taskId`.
Only public tasks are sent to Grok-Bot. Its fixed `grok-researcher` identity
receives only read-only web search and scraping tools. Every requested page and
redirect is constrained to the task's HTTPS domain allowlist. The dispatch
budget is capped at 10 candidate results, 8 model/tool steps and 30 seconds.

Tavily and Grok-Bot are public-data-only in this v1. Internal tasks are rejected
by these public-only providers. Provider readiness appears in
`GET /api/v1/research/status`.

The worker:
- accepts only the versioned v1 sandbox task envelope;
- enforces the task's HTTPS domain allowlist;
- stores title, source URL, publication/retrieval timestamps, excerpt and SHA-256;
- rejects duplicate, invalid, and off-allowlist records;
- writes task-created, source-captured, and report-published events through Crow OS;
- returns every source as unverified until an independent verifier runs.

No claim is marked verified by search ranking, snippet overlap, or source count.
The worker does not fetch arbitrary user-supplied URLs. Search provider result
URLs are retained as citations only after HTTPS and allowlist checks.

## API

`POST /api/v1/research/run` (bearer auth when a platform token is configured)

Request body: `{ "task": { "...": "avrone-i2.research-task/v1 task object" } }`

The route responds with `evidence_collected_unverified`, citations, skipped
result counts, and evidence-manifest integrity metadata. No production actions
are available through this API.

## Verification

Run: `cd platform && npm test`

Evidence file: `<AVRONE_RESEARCH_EVIDENCE_DIR>/evidence.jsonl`.
Crow OS ledger: `<AVRONE_CROW_OS_HOME>/ledger.jsonl`.

The Crow OS helper uses the broker secret already provisioned in the selected
Crow OS home. The local profile creates only the existing Crow OS development-mode
key; production key custody is not altered.
