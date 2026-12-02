# AVRONE-I2 M3 — agent sandbox substrate integration

## Implemented substrate
The Grok-Bot successor repository provides a Docker-backed agent-node runtime. Each configured agent can receive a dedicated container with:
- A per-agent filesystem/process namespace.
- Per-agent CPU, memory and PID limits.
- A selectable Docker network attachment.
- `no-new-privileges` security option and init process.
- An isolated node terminal where the agent has the node-execution capability.

The AVRONE-I2 hardening change in [Grok-Bot PR #8](https://github.com/doitupsolutions810-crow/grok-bot-/pull/8) configures:
- `grok-researcher`, `grok-scout`, `grok-verifier`, and the Researcher teammate with `network: none`.
- Per-agent limits: 1 CPU, 1536 MiB memory and 256 PIDs.
- A separate `grok-verifier` role without terminal, node-exec, browser or MCP tools.
- Shell-capable tools in long-horizon research environments are denied by default. An owner must explicitly set `RESEARCH_ALLOW_FULL_TOOLS=true` to enable them.

## Network boundary
The no-network setting applies to the agent node container. The agent can still call the Grok-Bot host's search/fetch/scrape/GitHub tools; those tools run outside the node and must retain their own SSRF/IP protections and destination policy. This is intentional: the node executes reasoning/workflow tools without direct network access, while retrieval is a separate controlled service.

## Current LICP boundary
The current LICP M1 research worker remains a host-side service. It requests CONTROL12 admission and sends events through the Crow OS signed-ledger helper, but it does not yet dispatch its code into a Grok-Bot node or microVM. Its Tavily adapter performs outbound requests from the LICP service process. Do not describe this as a fully isolated research worker fleet.

## M3 remaining work
1. Add an authenticated, typed dispatch adapter from LICP to Grok-Bot's agent-node/task API.
2. Mount only task-scoped, read-only evidence inputs and a per-task writable output directory.
3. Keep node egress disabled; use host-side retrieval gateways for network access.
4. Add per-task container lifecycle cleanup, timeout/cancellation and output size limits.
5. Add tests for node recreation, failed worker cleanup, network isolation and resource enforcement.
6. Consider gVisor/Kata/Firecracker for untrusted code workloads after threat-model and compatibility tests. Docker `network: none` plus `no-new-privileges` is useful isolation, not a complete VM boundary.

## Validation
The Grok-Bot PR adds a dedicated unit workflow for:
- Default-deny shell capability checks for unattended research.
- Explicit operator opt-in behavior.
- Validated per-agent node specs with `NetworkMode: none`, CPU/memory/PID limits and `no-new-privileges`.
- Config assertions for the researcher, scout, verifier and Researcher teammate.

Hosted CI execution for Grok-Bot PR #8 must be verified before this layer is considered release-ready.
