# ADR 0003 — Local-only hosting for the MVP

**Status:** Accepted · **Date:** 2026-12-02 · **Decision:** D3 in [Phase 0](../phase-0/README.md) · Q1 answered "local for now"

## Context

Hosting the control plane publicly requires public authentication, TLS, secret distribution and recurring cost. The operator does not need remote access yet.

## Decision

- PostgreSQL, API and web run on the operator's Windows PC via Docker Compose (or natively during development) and bind to `localhost` only.
- The worker runs in WSL2 on the same PC ([ADR 0008](0008-worker-in-wsl2.md)) and reaches the API over localhost.
- Authentication exists from day one (single operator, session cookie, CSRF), so a later move to a public host does not need a redesign.
- Backups: nightly `pg_dump` to a folder outside the repo that is synced off-machine.

## Consequences

- $0 hosting cost; minimal attack surface.
- The dashboard is unavailable when the PC is off. Revisit with Tailscale or Azure hosting (Phase 6) when remote access is needed.
- All account-specific settings (GitHub owner, Azure subscription, Claude login) live in configuration, never in code. The operator may move the factory to company accounts later (Q2), and that should be a configuration change plus an IP and terms review, not a rewrite.
