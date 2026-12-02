# AVRONE-I2 M7 — Firecracker guest execution prototype

## Current implementation

The Grok-Bot feature branch now contains a Firecracker executor adapter and a
single-task guest worker protocol. The dispatcher selects exactly one execution
mode:

- `host-process-restricted`: legacy, fixed read-only research agent runs in the
  Grok-Bot process through host network guards. This remains
  `production_ready=false`.
- `firecracker`: dispatch is routed to the Firecracker executor only after
  host preflight validates KVM, cgroup v2, the pinned Firecracker/jailer
  binaries, guest kernel/rootfs, and a dedicated UID/GID.
- Any other value, missing executor, or failed preflight is unavailable. The
  dispatcher does not fall back from Firecracker to host-process execution.

## VM and broker architecture

Each Firecracker task creates a UUID-scoped jail root and a private copy of the
pinned guest kernel and rootfs. Jailer starts a static Firecracker binary of the
same version with a new PID namespace, cgroup-v2 CPU/memory/PID limits, a file
descriptor limit and an unprivileged dedicated UID/GID. The Firecracker device
configuration includes the root block device and virtio-vsock only: no virtio
network card, TAP device or guest IP network is configured.

The guest worker listens on AF_VSOCK port 52. The host initiates the task channel
through Firecracker's vsock Unix socket using its `CONNECT 52\n` handshake.
Guest tool/model requests connect to host CID 2, port 53. Firecracker forwards
those requests to a task-specific host Unix socket. That socket is mode 0600,
owned by the jailer UID/GID, and is removed with the VM.

The agent orchestration loop runs inside the guest. The host broker exposes only
three operations:
- `model.chat`: one model completion through the host's configured model
  provider; it does not hand the guest model credentials.
- `web.search`: public search results filtered to the task's HTTPS domain list.
- `web.scrape`: a public HTTPS page read with the same domain allowlist and
  existing host network guard, including redirect checks.

The host captures successful scrape receipts directly. The guest returns only
a task acknowledgement; model-authored prose never becomes evidence. LICP
continues to validate URLs, hash source text and persist the evidence as
unverified.

## Pinned guest-image contract

The host requires an externally prepared, immutable guest rootfs and kernel.
The repository includes:
- `guest/firecracker/avrone-i2-vsock-worker.py`
- `guest/firecracker/avrone-i2-vsock-worker.service`
- `guest/firecracker/README.md`
- `scripts/build-firecracker-guest-image.sh`

The rootfs must already contain systemd, Python 3, the dedicated unprivileged
`avrone` account and the virtio-vsock kernel support. The image preparation
script installs/enables the worker service, then hashes the kernel, rootfs and
worker into a manifest. The operator must pin that manifest hash separately.

The host requires absolute non-symlink paths, root-owned non-group/world-
writable artifacts, matching binary SHA-256 pins, matching Firecracker/jailer
versions, static ELF binaries, manifest kernel/rootfs hashes and the guest
worker contract. File hashing is streamed so rootfs images do not need to fit
in Node memory.

## Host configuration

Firecracker is disabled by default. Setting the mode alone is insufficient.
The host operator must provision the assets and inject every matching digest
and version, set `AVRONE_I2_FIRECRACKER_ENABLED=true`, and provide a Linux KVM
host with `/dev/kvm`, root-owned cgroup-v2 controllers `cpu`, `memory`,
`pids`, plus the dedicated guest UID/GID.

Example configuration (replace every path, version, hash and identity with
values from a verified host build):

```dotenv
AVRONE_I2_EXECUTION_MODE=firecracker
AVRONE_I2_FIRECRACKER_ENABLED=true
AVRONE_I2_FIRECRACKER_BIN=/opt/avrone/firecracker/firecracker
AVRONE_I2_JAILER_BIN=/opt/avrone/firecracker/jailer
AVRONE_I2_FIRECRACKER_KERNEL=/opt/avrone/guest/vmlinux
AVRONE_I2_FIRECRACKER_ROOTFS=/opt/avrone/guest/rootfs.ext4
AVRONE_I2_FIRECRACKER_MANIFEST=/opt/avrone/guest/manifest.json
AVRONE_I2_FIRECRACKER_VERSION=<pinned-version>
AVRONE_I2_FIRECRACKER_BIN_SHA256=<64-hex-digest>
AVRONE_I2_JAILER_BIN_SHA256=<64-hex-digest>
AVRONE_I2_FIRECRACKER_KERNEL_SHA256=<64-hex-digest>
AVRONE_I2_FIRECRACKER_ROOTFS_SHA256=<64-hex-digest>
AVRONE_I2_FIRECRACKER_MANIFEST_SHA256=<64-hex-digest>
AVRONE_I2_FIRECRACKER_UID=10001
AVRONE_I2_FIRECRACKER_GID=10001
AVRONE_I2_FIRECRACKER_JAIL_BASE=/run/avrone-fc
AVRONE_I2_FIRECRACKER_MEMORY_MIB=1536
AVRONE_I2_FIRECRACKER_PIDS=128
```

The ordinary Grok-Bot Compose profile deliberately does not map `/dev/kvm`,
grant `SYS_ADMIN`, or run privileged. It passes through the configuration
fields but does not provision the required host device/capabilities/artifacts.
A dedicated, security-reviewed KVM host deployment is required. Do not turn on
Firecracker in the generic Compose profile and interpret a failed preflight as
a deployment defect: fail-closed is the intended behavior.

## Tests and acceptance

The hardware-independent tests exercise:
- disabled/missing-host preflight;
- jailer identity and resource arguments;
- Firecracker device configuration with no network device;
- task broker allowlist filtering and scrape receipt capture;
- explicit dispatch selection and no host fallback;
- guest Python syntax and guest image build-script syntax.

A real KVM acceptance run is still required. Before calling M7 production-ready,
verify on a dedicated Linux KVM host:
1. a real pinned static Firecracker/jailer pair boots the prepared guest;
2. the guest can reach only the host vsock broker, not an IP network;
3. CPU, memory, PID and file descriptor limits are enforced in the actual cgroup;
4. cancellation, timeout, process crash and host restart remove the VM, jail
   root, vsock sockets and cgroup;
5. the host refuses altered kernel/rootfs/worker manifests;
6. the egress broker passes redirect, metadata/LAN denial and domain allowlist
   tests from within a real guest.

Outstanding beyond the prototype:
- cgroup cleanup and lease fencing need a real-host crash/kill test;
- no multi-host scheduler or shared queue backend is delivered;
- mTLS/rotating workload identity is not delivered;
- host egress is still performed by the host broker (the guest has no IP network);
- no runtime attestation or signed task execution receipt is emitted yet.

Do not enable autonomous production research until those host acceptance and
workload identity gates pass.

## Reference documentation

- Firecracker Jailer: https://github.com/firecracker-microvm/firecracker/blob/main/docs/jailer.md
- Firecracker vsock: https://github.com/firecracker-microvm/firecracker/blob/main/docs/vsock.md
- Firecracker production host setup: https://github.com/firecracker-microvm/firecracker/blob/main/docs/prod-host-setup.md
