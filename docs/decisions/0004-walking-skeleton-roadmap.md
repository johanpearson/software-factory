# ADR 0004 — Walking-skeleton roadmap

**Status:** Accepted · **Date:** 2026-12-02 · **Decision:** D4 / Q9 in [Phase 0](../phase-0/README.md)

## Context

The brief's phases put agent execution in Phase 3, after two phases of dashboard, auth and product management. The biggest project risk is building the factory instead of products ([R1](../phase-0/12-risks-assumptions-questions.md#1-risk-register)).

## Decision

Follow the re-sequenced roadmap in [11 §2](../phase-0/11-mvp-and-roadmap.md#2-roadmap):

- **Phase 1a:** the skeleton (monorepo, schema, auth, audit, engine core, worker lease and heartbeat, subscription runtime, minimal runs and approvals UI). Exit: a trivial `agent_task → approval` workflow runs end to end.
- **Phase 1b:** the Stage 1 `opportunity.assess` workflow.
- **Phase 2:** completes the MVP with `product.define`.

A real product idea enters the factory once Stage 1 works. If none is ready, a small internal tool is used.

## Consequences

- Execution risks (SDK auth, sandboxing, usage limits) surface in the first weeks rather than months in.
- Dashboard polish comes later; early UI is functional only.
