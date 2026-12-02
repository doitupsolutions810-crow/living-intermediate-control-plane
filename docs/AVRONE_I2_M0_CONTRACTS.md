# AVRONE-I2 M0 contracts

This repository now carries the shared JSON Schema bundle at
`schemas/avrone-i2/v1/contracts.schema.json` and the admission-critical
runtime validator at `platform/src/contracts/avrone-i2.mjs`.

## Admission rules

- v1 admits only the `sandbox` policy profile.
- v1 data classification is limited to `public` and `internal`.
- Task budgets are explicit and bounded.
- Requested capabilities come from a closed allowlist; production deployment,
  secret access, policy mutation, purchases, and account mutation are not
  representable capabilities.
- Unknown fields fail closed.
- Network egress is enforced by the worker/gateway network policy; this task
  validator is not a network firewall.
- The JSON Schema bundle is the canonical interchange contract. The JS
  validator is the local admission guard and intentionally implements the
  admission-critical subset.

## Run tests

```bash
cd platform
npm test
```

The AVRONE-I2 tests are included by the existing `node --test test/*.test.mjs`
script. These tests exercise positive admission, policy-profile rejection,
unknown/privileged capability rejection, budget/deadline bounds, and digest
validation.

## Contract ownership

- Living Intermediate Control Plane: shared v1 schemas and task admission.
- CONTROL12: deterministic capability/policy decision.
- Crow OS: append-only event and attestation ledger.
