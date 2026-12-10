# ADR 0006 — Metered AI providers off by default, budget-gated

**Status:** Superseded by [ADR 0014](0014-subscription-only.md) · **Date:** 2026-12-02 · **Decision:** D6 in [Phase 0](../phase-0/README.md) · Q3, Q4, Q5 answered

## Context

The operator wants no surprise bills. Answers given:

- **Q4:** metered AI spend is capped at **$10/month**.
- **Q5:** an upgrade to Max is unlikely.
- **Q3:** an Azure subscription exists but should not be used now.

## Decision

- Metered runtime profiles and model clients are built behind the gateway interfaces but **disabled by default**. Enabling one requires a `capability_trust` approval.
- The global metered budget is **$10/month**, with alerts at 50/80/100% and a $2 per-run cap. At the limit, metered steps pause and request a `budget_exceed` approval. Nothing falls back silently to a paid provider.
- **The first metered adapter is the Anthropic API**, for Haiku-class utility calls and emergency overflow. **Foundry is deferred** until the operator chooses to use Azure. Its adapter design stays in [03 §3](../phase-0/03-ai-provider-strategy.md#3-microsoft-foundry-assessment).

## Consequences

- Pro is the effective capacity ceiling. $10/month buys little agentic overflow (a few implementation tasks), so throughput planning assumes Pro only.
- Haiku 5.5 utility calls (about $0.003 each) fit comfortably in the budget if enabled.
- Phase 3 scope shrinks: no Foundry integration until it is asked for.
