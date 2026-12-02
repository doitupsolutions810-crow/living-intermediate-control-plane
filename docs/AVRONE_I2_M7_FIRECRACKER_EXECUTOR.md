# AVRONE-I2 M7 — Firecracker guest-execution prototype

## Current implementation status

The Grok-Bot feature branch contains a Firecracker executor adapter, a guest
agent loop and a host-side task broker over virtio-vsock. The dispatcher selects
one execution mode and does not silently change modes:

- `host-process-restricted`: fixed read-only research agent in the Grok-Bot
  process. This remains `production_ready=false`.
- `firecracker`: selects the VM executor only after the live host preflight
  confirms `/dev/kvm`, `/dev/vhost-vsock`, cgroup-v2, pinned binaries, pinned
guest artifacts and the dedicated UID/GID range.
- Any unsupported mode, missing asset, or failed preflight leaves research
  execution unavailable; there is no host-process fallback from Firecracker.

The adapter and hardware-independent broker tests are implemented. A real
Firecracker boot and teardown has **not** been verified on a dedicated KVM host.

## VM and broker architecture

Each task gets a UUID-scoped jail root and a private copy of the pinned guest
kernel and rootfs. Firecracker is started through its matching-version static
jailer binary with a new PID namespace, cgroup-v2 CPU/memory/PID limits, a file
descriptor limit and a leased unprivileged UID/GID. The device configuration
contains a root block device and virtio-vsock only: no virtio network card, TAP
device or guest IP network is configured.

The guest worker listens on AF_VSOCK port 52. The host initiates the task
channel through Firecracker's vsock Unix socket using the `CONNECT 52\n`
handshake. Guest broker requests connect to host CID 2, port 53. Firecracker
forwards those requests to a per-task Unix socket. The socket is mode 0600,
owned by that task's jailer UID/GID, and removed during teardown.

The agent orchestration loop runs inside the guest. The host broker exposes only:
- `model.chat`: one model completion through the host's configured model
  provider; model credentials stay on the host.
- `web.search`: public search results filtered to the task's HTTPS domain list.
- `web.scrape`: public HTTPS page reads with the same domain allowlist and the
  existing network guard, including redirect checks.

The host captures successful scrape receipts directly. The guest returns only
an identity-bound acknowledgement; model-authored prose never becomes evidence.
LICP continues to validate URLs, hash source text and persist evidence as
unverified.

## Pinned guest-image contract

The host requires an externally prepared, immutable guest rootfs and kernel.
Grok-Bot contains:
- `guest/firecracker/avrone-i2-vsock-worker.py`
- `guest/firecracker/avrone-i2-vsock-worker.service`
- `guest/firecracker/README.md`
- `scripts/build-firecracker-guest-image.sh`
- `scripts/prepare-firecracker-host.sh`

The rootfs must already contain systemd, Python 3, the unprivileged `avrone`
account and guest kernel virtio-vsock support. The image-preparation script
also requires the exact guest kernel `.config` and refuses to generate a
manifest unless it proves `CONFIG_VSOCKETS=y` and `CONFIG_VIRTIO_VSOCKETS=y`.
It records the config digest and `guest_vsock_support` assertion alongside the
kernel, rootfs and worker hashes. The host separately requires `/dev/vhost-vsock`
(from host `CONFIG_VHOST_VSOCK`) and `/dev/kvm` before enabling dispatch.

The host verifies absolute non-symlink paths, root-owned non-group/world-
writable artifacts, binary SHA-256 pins, matching Firecracker/jailer versions,
static ELF binaries, manifest kernel/rootfs hashes and the guest-worker
contract. Artifact hashing is streamed, so rootfs images do not need to fit in
Node memory.

## Host preparation and configuration

Firecracker is disabled by default. Setting the mode alone is insufficient.
On the dedicated Linux KVM host, prepare the cgroup-v2 parent and the reserved
subordinate identity pool:

```bash
sudo scripts/prepare-firecracker-host.sh avrone-i2 100000 100000
# Build the immutable guest image and pin the resulting manifest digest.
sudo scripts/build-firecracker-guest-image.sh rootfs.ext4 vmlinux 1.14.0 guest-kernel.config
# Then build the immutable guest image and pin the resulting manifest digest.
sudo scripts/build-firecracker-guest-image.sh rootfs.ext4 vmlinux 1.14.0 guest-kernel.config
```

The script verifies `/dev/kvm` and `/dev/vhost-vsock`, checks the subordinate
UID/GID ranges are not assigned to existing accounts, enables `cpu`, `memory`
and `pids` on a dedicated cgroup-v2 parent and prints the corresponding configuration. It does
not install Firecracker, map KVM into the application container, or enable the
AVRONE service.

Example configuration (replace paths, hashes and version with values from a
verified host build):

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
AVRONE_I2_FIRECRACKER_UID=100000
AVRONE_I2_FIRECRACKER_GID=100000
AVRONE_I2_FIRECRACKER_PARENT_CGROUP=avrone-i2
AVRONE_I2_FIRECRACKER_JAIL_BASE=/run/avrone-fc
AVRONE_I2_FIRECRACKER_MEMORY_MIB=1536
AVRONE_I2_FIRECRACKER_MEMORY_OVERHEAD_MIB=512
AVRONE_I2_FIRECRACKER_PIDS=128
```

The normal Grok-Bot Compose profile deliberately does not map `/dev/kvm`,
grant `SYS_ADMIN`, or run privileged. It passes configuration through but
does not provision KVM device access, cgroup delegation or guest artifacts.
A dedicated, security-reviewed KVM host deployment is required. Enabling
Firecracker in generic Compose therefore fails closed by design.

## Tests and acceptance

Hardware-independent tests cover:
- disabled/missing-host preflight;
- subordinate identity allocation and release;
- jailer identity/resource/cgroup arguments;
- Firecracker configuration with no guest network device;
- guest broker allowlist filtering, unknown-operation denial and direct scrape
  receipt capture;
- dispatcher selection and no host-process fallback;
- guest Python syntax, guest image preparation and host preparation scripts.

A real KVM acceptance run is still required. Before calling M7 production-ready,
verify on a dedicated Linux KVM host:
1. a real pinned static Firecracker/jailer pair boots the prepared guest;
2. the complete agent loop runs inside the guest and can reach only host CID 2
   through vsock, not an IP network;
3. CPU, memory, PID and file-descriptor limits are enforced by the actual
   cgroup;
4. cancellation, timeout, process crash and host restart remove the VM, task
   cgroup, jail root and vsock sockets;
5. altered kernel/rootfs/worker manifests are rejected;
6. the broker passes redirect, metadata/LAN denial and allowlist tests from a
   real guest.

Outstanding beyond this prototype:
- real-host crash/kill testing and proof of cgroup teardown;
- multi-host queue backend and lease fencing;
- service mTLS/rotating workload identity;
- workload/runtime attestation and signed execution receipt;
- production egress testing and operational monitoring.

Do not enable autonomous production research until those host acceptance and
workload-identity gates pass.

## Reference documentation

- Firecracker Jailer: https://github.com/firecracker-microvm/firecracker/blob/main/docs/jailer.md
- Firecracker vsock: https://github.com/firecracker-microvm/firecracker/blob/main/docs/vsock.md
- Firecracker production host setup: https://github.com/firecracker-microvm/firecracker/blob/main/docs/prod-host-setup.md
