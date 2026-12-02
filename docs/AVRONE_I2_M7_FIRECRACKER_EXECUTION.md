# AVRONE-I2 M7 — Firecracker guest execution

**Status:** executor and guest/broker code implemented on the Grok-Bot feature
branch; hardware-backed acceptance and production approval remain pending.

## Execution path

1. LICP submits a validated task to the durable Grok-Bot queue.
2. With `AVRONE_I2_EXECUTION_MODE=firecracker`, Grok-Bot performs host preflight.
   The queue worker is not started until that preflight passes. If the mode,
   assets, KVM, cgroup controllers, UID/GID range or manifest is unavailable,
   the service rejects the task and does not fall back to the host agent.
3. The host creates a task-specific jail root, copies the pinned kernel and
   read-only guest rootfs into it, and starts Firecracker through `jailer`.
   The launcher applies a bounded CPU/memory/PID profile and a new PID namespace.
4. The guest runs the AVRONE research loop. It receives the task on guest vsock
   port 52. It has no virtio network interface and no direct host secret mounts.
5. For model inference and retrieval, the guest makes vsock requests to host CID
   2, port 53. Firecracker bridges those guest-initiated connections to a
   per-task host Unix socket. The broker exposes only `model.chat`,
   `web.search` and `web.scrape`; the last two are scoped to the task's HTTPS
   allowlist and revalidated through the host network guard, including redirects.
6. Successful page captures are recorded by the host broker itself. The guest
   returns an identity-bound acknowledgement, not model-written evidence. The
   executor constructs the result envelope from captured scrape receipts.
7. The driver closes the broker, terminates the jailer/Firecracker process and
   removes the per-task jail directory in its normal cleanup path.

## Host/image trust gate

The executor requires a Linux KVM host running as the required supervisor,
available cgroup-v2 controllers, exact matching Firecracker/jailer versions,
static ELF binaries, and a root-owned manifest. The manifest pins the kernel,
rootfs and guest worker hashes. The host independently verifies configured
asset hashes before launch and checks `/dev/kvm`.

The base UID and GID each identify a reserved range of 4,096 consecutive,
non-system IDs. The in-process allocator leases a distinct pair to each
concurrent local task and releases it in a `finally` path. Administrators must
reserve the actual ranges before enabling the executor. Because allocation is
process-local, multi-process/multi-host worker fleets still require a shared
identity lease/fencing service.

## Configuration and deployment boundary

The default remains `AVRONE_I2_EXECUTION_MODE=host-process-restricted`.
Firecracker is opt-in and additionally requires `AVRONE_I2_FIRECRACKER_ENABLED=true`
plus the binary, jailer, kernel, rootfs, manifest, SHA-256 values, exact version,
UID/GID range and jail-base settings documented in the Grok-Bot `.env.example`.

The standard Grok-Bot Compose service does not mount `/dev/kvm` or the pinned
host assets. Setting Firecracker mode in that standard Compose profile is
expected to fail preflight closed. The executor requires a separately
provisioned native Linux/KVM supervisor; enabling the env flag alone is not
sufficient.

## Validation boundary

Hardware-independent CI tests cover:
- explicit disabled/preflight behavior and no host-process fallback;
- Firecracker request and execution-mode validation;
- jailer resource argument construction and no network device configuration;
- guest broker allowlist filtering, successful scrape capture and rejection of
  unapproved operations;
- unique in-process UID/GID leases, exhaustion and release;
- guest Python syntax and image-builder shell syntax.

These checks do not boot a VM and do not prove KVM, cgroups, guest systemd,
actual egress restriction, cancellation or teardown on a real host. No
production-readiness claim is made.

## Remaining M7/M8 gates

- Run the guest on an actual supported Linux/KVM host and retain boot/runtime
  logs plus a successful bounded research result.
- Prove CPU, memory and PID enforcement in the live guest.
- Test cancellation, timeout, VMM crash, host crash and orphan-process cleanup;
  verify cgroup, vsock socket and jail-directory teardown.
- Verify image tampering, guest worker identity and runtime attestation.
- Add workload mTLS/rotating identity, shared multi-host queue state, lease
  fencing and cross-process identity allocation.
- Add signed build artifacts, SBOM, observability and recovery/restore drills.

M7 is not a production deployment approval. The control-plane and external
side-effect paths remain subject to human promotion and review.
