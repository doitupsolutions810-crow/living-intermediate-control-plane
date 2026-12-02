# AVRONE-I2 M1 research worker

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

Set `AVRONE_RESEARCH_PROVIDER=tavily` and `TAVILY_API_KEY` in the trusted
process environment, then restart the service. Tavily is approved for public
data only in this v1 adapter. Internal tasks are rejected by a public-only provider.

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
