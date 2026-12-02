# AVRONE-I2 M6 — durable dispatch queue and execution boundary

## Delivered

M6 changes the LICP-to-Grok-Bot hand-off from one long-lived synchronous HTTP
call to a durable, task-addressable job lifecycle.

Grok-Bot stores validated requests and job state in
`DATA_DIR/avrone-i2-dispatch.sqlite` using SQLite WAL mode. The default Docker
Compose data mount `./data:/app/data` persists this database across service
restarts. The queue is intentionally a local persistent queue, not a multi-host
or network-filesystem distributed scheduler.

The job lifecycle is:

`queued → running → completed | failed | canceled`

A worker claims a queued task under a SQLite write transaction, records a
worker lease, refreshes that lease while executing, and stores the result or
bounded error. Startup/polling recovery returns expired running leases to the
queue. The queue runner's explicit graceful-close path now releases active
leases back to `queued` unless the caller separately requested cancellation;
an abrupt process loss is recovered after lease expiry. Transient dispatch
contention is retried with a bounded delay and attempt limit. Repeated submissions with the same task ID and same request are
idempotent; reusing a task ID for a different request returns a conflict.
The SQLite file is created with POSIX mode `0600`; expired terminal rows are
pruned by the queue worker during its polling cycle.

Default limits:
- 100 outstanding queued + running tasks;
- 2 active local research workers (the existing bounded dispatcher limit);
- 1–8 allowed active workers;
- 1–30 second execution budget per task;
- 10 candidate results maximum, 10 KB excerpt maximum per result;
- 200 KB result record cap;
- 7 days terminal job/result retention (configurable 1–30 days).

No dispatch secret is stored in the queue database. The request is admitted
through both the regular `/api` bearer middleware and the separate
`x-avrone-i2-dispatch-token` check.

## API

All routes are under the Grok-Bot `/api` router.

- `POST /api/avrone/research/jobs` — validate and enqueue; returns HTTP 202
  with the task ID and status.
- `GET /api/avrone/research/jobs/:taskId` — obtain status, attempts, timestamps,
  persisted result or bounded error.
- `DELETE /api/avrone/research/jobs/:taskId` — cancel a queued task or request
  abort of a running task.
- `GET /api/avrone/research/queue` — queue depth, worker readiness and the
  active execution boundary.
- Existing `POST /api/avrone/research/dispatch` remains for compatibility; the
  LICP provider now uses the durable job endpoints.

LICP posts the task envelope, polls the task ID, and requests cancellation when
the upstream task is canceled or its bounded polling deadline expires. A small
transport/polling grace is added outside the remote task's own hard execution
budget so normal queue completion can be observed.

## Configuration

Grok-Bot `.env`:

```dotenv
AVRONE_I2_DISPATCH_TOKEN=<shared dispatch secret>
AVRONE_I2_DISPATCH_MAX_ACTIVE=2
AVRONE_I2_DISPATCH_MAX_OUTSTANDING=100
AVRONE_I2_JOB_RETENTION_DAYS=7
AVRONE_I2_EXECUTION_MODE=host-process-restricted
```

The normal Grok-Bot `API_TOKEN` remains a separate credential and is sent in
the `Authorization: Bearer` header. Inject actual secrets via a secret manager
or deployment environment. Never commit them.

## Execution isolation status — important

The durable queue does **not** make the job a microVM. The current worker still
executes the fixed, read-only research agent in the Grok-Bot service process.
Its only agent tools are the task-scoped, allowlisted `web.search` and
`web.scrape` wrappers, which run through the host's public-network guard.
This is a restricted host-process execution boundary, not per-task hardware or
kernel isolation.

`AVRONE_I2_EXECUTION_MODE` makes this boundary explicit. The default
`host-process-restricted` mode reports that it is not production-ready.
Any unsupported request such as `microvm` fails closed: queue workers do not
start, new submissions are rejected, and the system does not silently run the
task in the host process.

A Firecracker executor implementation now exists on the Grok-Bot feature
branch. It includes a guest-side research loop, a constrained host vsock broker,
pinned image/binary preflight, a per-task jail root, bounded cgroup profile,
no guest network interface, a reserved UID/GID lease pool, and fail-closed mode
selection. The executor is wired to the durable queue only after the host/image
preflight succeeds. See
[AVRONE-I2 M7 Firecracker execution](AVRONE_I2_M7_FIRECRACKER_EXECUTION.md).

This is an implementation milestone, not real-host acceptance. No actual KVM
guest boot, cgroup enforcement, crash teardown, or runtime attestation has been
verified by the connected CI. Generic Docker Compose does not expose /dev/kvm
or mount the pinned host artifacts; Firecracker mode therefore fails closed in
that deployment unless a separately provisioned Linux/KVM supervisor is used.
The UID/GID allocator is process-local and assumes one queue supervisor per
host; multi-process or multi-host allocation needs shared fencing.

Service-to-service mTLS or rotating workload identities, a multi-host queue
backend, runtime attestation and real-host acceptance also remain future work.
Do not enable autonomous production research until those gates pass.

## Verification

Grok-Bot focused tests:
`node --test tests/unit/avrone-i2-dispatch.test.mjs tests/unit/avrone-i2-dispatch-queue.test.mjs tests/unit/avrone-i2-isolation.test.mjs`

Full offline suite:
`npm test`

LICP provider contract:
`cd platform && node --test test/avrone-i2-grok-bot-provider.test.mjs`

Cross-repository and platform CI should run on the feature branches. Job queue
tests cover validation, idempotency, queue capacity, claims, leases, recovery,
restart persistence, cancellation, bounded execution and runner completion.
