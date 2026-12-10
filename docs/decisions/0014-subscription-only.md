# ADR 0014 — Subscription only: no metered providers

**Status:** Accepted · **Date:** 2026-12-10 · Supersedes [ADR 0006](0006-metered-providers-off-by-default.md)

## Context

ADR 0006 kept a paid path open: metered profiles and model clients built behind the gateway, off by default, enabled by a `capability_trust` approval and held to a $10/month budget. The Anthropic API was to be the first adapter. Phase 3 was planned around building that path.

When Phase 3 started, the operator chose not to use API keys at all. $10 a month buys only a few agent sessions, and building budgets, alerts, budget approvals and a key-handling path for a provider that is never enabled costs more than it saves.

## Decision

- **Every agent session runs on the `claude-code/subscription` profile.** The factory builds no metered runtime profile and no metered model client. No API key for any model provider is stored, resolved or passed to a session.
- **The budget feature is dropped**: no budget table, no alerts, no `budget_exceed` flow. The usage and cost pages keep showing notional cost, as now.
- **The gateway interfaces stay.** `AgentRuntime`, `ModelRegistry`/Router and `UsageMeter` are built in Phase 3 with the subscription as their only backend, so workflows and roles still never name a provider. `ModelClient` (direct model calls without an agent session) waits until a feature needs one; that feature also decides how such a call runs on the subscription.
- **Phase 3 is about getting the most out of Pro**: model choice per role and step routed by the API, worker concurrency and quiet hours, visible usage-limit pauses, and the RTK trial.
- **The worker's startup guard stays as it is.** It still refuses to start when a billing-override variable is set.

## If this changes

Adding a metered provider needs a new ADR. Two triggers are likely: Anthropic moving Agent SDK use off subscription limits (risk R3 in [12](../phase-0/12-risks-assumptions-questions.md)), or Pro limits blocking work that Max would not. The provider strategy in [03](../phase-0/03-ai-provider-strategy.md) and the budget design in [10 §3](../phase-0/10-cost-model.md) remain the starting point for that ADR. The rule against a silent fallback from subscription to a paid provider holds regardless.

## Consequences

- No AI spend beyond the Pro subscription. Throughput is bounded by Pro's 5-hour and weekly limits.
- Phase 3 is smaller. Its exit criterion changes from "a role can switch to a metered profile by config only; $10/month budget enforced" to "a role's model is changed by config only, the worker respects concurrency and quiet hours, and a usage-limit pause is visible and resumes on its own."
- Utility tasks planned for Haiku through the API (run summaries, idea triage) are not built in Phase 3.
- The `capability_trust` and `budget_exceed` approval kinds and the `metered` billing type stay in the schema. Removing them would be a migration with no gain, and a future ADR may use them.
- Context7 moves to Phase 5, where agents write code and current library docs help.
