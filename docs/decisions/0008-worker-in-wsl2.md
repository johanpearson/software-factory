# ADR 0008 — Execution worker runs in WSL2

**Status:** Accepted · **Date:** 2026-12-02 · Q6 answered "sure"

## Context

Claude Code's sandbox (filesystem and network isolation via bubblewrap and socat) runs on macOS, Linux and **WSL2**. On native Windows, commands run unsandboxed (verified in the Claude Code sandboxing docs, 2026-12-02). The operator's PC runs Windows 11 with WSL2 and Ubuntu-22.04 already installed.

## Decision

- The execution worker, its Claude Code / Agent SDK install and login, and all agent workspaces live **inside the Ubuntu-22.04 WSL2 distro**, on the Linux filesystem (`~/factory/workspaces`), not under `/mnt/c`.
- Sandbox settings are generated per job with `sandbox.enabled: true`, `sandbox.failIfUnavailable: true` and `sandbox.allowUnsandboxedCommands: false`, plus a per-tool-profile `sandbox.network.allowedDomains`.
- WSL uses **mirrored networking**, so the worker reaches the API on `localhost`.
- The operator's interactive work (VS Code, Claude Code on Windows) is unchanged.

## Consequences

- Agents cannot read the Windows user profile, the operator's SSH and Azure credentials, or other repos.
- The docs do not say whether the sandbox applies to Agent SDK / headless sessions. **The Phase 1a spike must verify it.** If it does not, the worker runs each session under the CLI with explicit `--settings`, or inside a container.
- Setup steps: [docs/operations/worker-setup-wsl2.md](../operations/worker-setup-wsl2.md).
