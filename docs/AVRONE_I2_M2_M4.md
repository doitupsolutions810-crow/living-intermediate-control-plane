# AVRONE-I2 M2 / M4 — claim evidence and price intelligence

## Claim evidence adjudication

Endpoint: `POST /api/v1/research/adjudicate`

The request contains:
- `task_id`
- optional `data_classification` (must agree with stored task evidence)
- `claims`: 1-100 verifier-authored propositions, each with 0-30 evidence links
- each evidence link contains `evidence_id`, `relationship` (`supports`, `refutes`, `qualifies`), and an exact quote from the captured excerpt

This is a **claim-evidence adjudicator**, not an autonomous truth oracle. The output schema is `avrone-i2.claim-evidence-adjudication/v1` and emits `research.claim.adjudicated` events.

The verifier:
1. Requests `evidence.read` and `verification.run` under the CONTROL12 `verifier` role.
2. Reads the evidence manifest through its hash-chain verifier.
3. Checks task binding, data classification, excerpt SHA-256, evidence identity and verbatim quote presence.
4. Separates support, refutation and qualification.
5. Reports `supported`, `contradicted`, `mixed` or `insufficient_evidence`.
6. Records a `research.claim.adjudicated` event in the Crow OS signed ledger.

**Interpretation boundary:** the relationship labels are supplied by the verifier agent/reviewer; this module does not infer semantics from prose. Distinct hostnames are not proof of independent ownership or editorial independence. No numeric truth-confidence score is produced. A `supported` status means the cited source excerpts match the supplied support relations, not that the proposition has been proven true.

## Price intelligence

Endpoints:
- `POST /api/v1/prices/observe`
- `GET /api/v1/prices/history?item_identity=mpn%3Aabc-123&merchant=Example%20Merchant`

An observation must be tied to a public evidence record captured for the same task. CONTROL12 authorization is requested for `evidence.read` + `price.observe` under the `analyst` role. Each record carries `verification_status: unverified` until a later independent review. The original source excerpt SHA-256 is checked before accepting an observation. Accepted observations are stored in a separate append-only hash-chained manifest and a `market.price.observed` event is written to Crow OS.

### Typed item identity

Use an explicit identity scheme to avoid accidental variant comparisons:
- `gtin:<8|12|13|14 digits>`
- `upc:<8|12|13|14 digits>`
- `ean:<8|12|13|14 digits>`
- `mpn:<manufacturer part number>`
- `sku:<merchant or catalog SKU>`
- `model:<manufacturer model and variant>`
- `service:<provider>:<plan>:<region>:<billing interval>`

Service identity values should include plan, geography, usage tier and billing period in the identity string. SKU comparisons are merchant-scoped.

### Price comparison rules

- Currency is an uppercase three-letter ISO code.
- Tax and shipping inclusion are kept separate.
- A landed-cost value is returned only when both tax and shipping are explicitly included.
- Price deltas compare only the same identity, merchant, currency and tax/shipping treatment.
- If the prior price is zero or comparability is incomplete, no percentage change is reported.
- Each observation keeps its own timestamp; history is never overwritten.
- Price results are recorded as `unverified` observations, not guaranteed current prices.

## Local storage

- Evidence manifest: `AVRONE_RESEARCH_EVIDENCE_DIR/evidence.jsonl`
- Price history: `AVRONE_PRICE_HISTORY_DIR/price-observations.jsonl` (or platform root `price-history/evidence.jsonl`)

Both use sequence and SHA-256 hash chaining. Crow OS remains the signed event ledger.

## Remaining verification work

This M2/M4 slice verifies record integrity and claim/evidence relations; it does not replace independent semantic review, source authority classification, syndicated-source clustering, product catalog matching, tax calculation, or service API integrations. Those remain explicit later enhancements.
