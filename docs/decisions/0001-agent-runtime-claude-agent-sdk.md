# ADR 0001 — Agent runtime: Claude Agent SDK on a local worker, signed in with Pro

**Status:** Accepted · **Date:** 2026-12-02 · **Decision:** D1 in [Phase 0](../phase-0/README.md)

## Context

The factory needs tool-using agents for most lifecycle steps. The operator has a Claude Pro subscription and wants no API spend by default. As of 2026-10-30, Anthropic's help centre states that Agent SDK and `claude -p` usage draw from subscription limits when signed in with a plan. A planned change to separate this usage is paused, not cancelled. See [03 §2](../phase-0/03-ai-provider-strategy.md#2-claude-pro-strategy).

## Decision

- Agent work runs as **Claude Agent SDK (TypeScript) sessions** in the execution worker. The worker is signed in with the operator's Pro account.
- The worker refuses to start subscription jobs if `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_FOUNDRY` or `CLAUDE_CODE_USE_BEDROCK` is set. It launches sessions with an explicit, minimal environment.
- The backend is selected through **runtime profiles** (`claude-code/subscription` by default), so it can change without touching workflows.
- Sensitive tool calls inside sessions escalate to the approvals inbox through the SDK permission callback.

## Consequences

- Zero marginal AI cost; throughput is bounded by Pro's 5-hour and weekly limits, which are shared with interactive use. The operator does not plan to upgrade to Max, so capacity management (concurrency 1, quiet windows, pause and resume on limits) is an MVP feature, not an optimisation.
- Fable models are excluded from subscription routing.
- If Anthropic reinstates the usage split, the fallback is a metered profile under the $10/month budget ([ADR 0006](0006-metered-providers-off-by-default.md)).
- Products must never serve end users through the subscription.
