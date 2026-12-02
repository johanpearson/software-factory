# 12 — Risks, Assumptions and Open Questions

## 1. Risk register

Likelihood (L) and Impact (I): H/M/L.

| # | Risk | L | I | Mitigation |
|---|---|---|---|---|
| R1 | **Building the factory instead of products**: scope creep, polishing infrastructure | H | H | Walking skeleton; a real product enters in Phase 1b; every phase exit requires product progress; deferred list with explicit triggers |
| R2 | **Pro limits throttle throughput**: background jobs and interactive use compete | H | M | Concurrency 1, quiet windows, pause-and-resume on limits, usage visibility; planned upgrade path to Max or metered overflow |
| R3 | **Anthropic changes subscription terms for headless/SDK use** (the June 2026 split is paused, not cancelled) | M | H | Runtime profiles make the backend swappable; budgets already exist; watch the help centre article; metered profiles tested in Phase 3 |
| R4 | **Prompt injection** via web research, issues, dependency content | M | H | Read/act separation, tool profiles, sandbox network allow-lists, approvals on side effects ([06 §5](06-security-model.md#5-prompt-injection-controls)) |
| R5 | **Malicious or careless third-party skills/MCP servers** | M | H | Capability lifecycle; full-file review at pinned SHA; project scope; no auto-update |
| R6 | **Tool churn**: fast-moving ecosystem (skills packs, MCP servers, model versions) | H | M | Few adopted tools; registry with re-evaluation triggers; durable artefacts (markdown, DESIGN.md) independent of tools |
| R7 | **Stitch is a Labs product**: quota, auth issues, possible shutdown | M | M | DESIGN.md as contract; Stitch optional per product; frontend-design skill as fallback |
| R8 | **Windows sandboxing gaps** | M | M | Worker in WSL2; Docker isolation for untrusted execution in Phase 5 |
| R9 | **Foundry ineligible** for your Azure subscription type (credit-based/MSDN/trial not supported) | M | L | Foundry is optional; use the Anthropic API for metered needs, or a pay-as-you-go subscription |
| R10 | **Agent-generated code quality/security** regressions | M | H | CI gates, independent security-review session, PR approvals, Dependabot/CodeQL/secret scanning |
| R11 | **Approval fatigue**: rubber-stamping | M | M | Risk-ranked inbox, concise diffs and summaries, few high-value gates, low-risk auto-approval rules only after evidence |
| R12 | **Data loss** of factory DB | L | M | Nightly dumps off-machine; restore tested each phase; artefacts already in git |
| R13 | **Cost surprises** from metered usage | L | M | Off by default, budgets with pause, no silent fallback to paid providers |
| R14 | **Mixing personal venture with employer resources** (accounts, subscriptions, tenants) | M | H | Use personal GitHub/Azure/Claude accounts for the factory and products; settle this before Phase 1 (see Q2) |

## 2. Assumptions

| # | Assumption | How to verify | When |
|---|---|---|---|
| A1 | Pro includes Sonnet- and Opus-class models in Claude Code, with Opus consuming limits faster | Check `/model` and `/status` in Claude Code on your account | Phase 1a |
| A2 | ~~Agent SDK sessions authenticate with the existing `claude login` subscription credentials~~ **Verified 2026-12-02** ([spike](../spikes/2026-12-02-agent-sdk-in-wsl2.md)) | — | Done |
| A3 | ~~The Agent SDK reports per-session token usage and a notional cost~~ **Verified 2026-12-02** ([spike](../spikes/2026-12-02-agent-sdk-in-wsl2.md)) | — | Done |
| A4 | ~~Claude Code sandboxing is not available on native Windows but is in WSL2~~ **Verified 2026-12-02** (sandboxing docs), and the sandbox applies to Agent SDK sessions ([spike](../spikes/2026-12-02-agent-sdk-in-wsl2.md)) | — | Done |
| A5 | Pro price ~$20/month; Max $100/$200; GitHub free tier sufficient | Pricing pages | Before Phase 3 |
| A6 | Pro throughput supports roughly 1–3 factory workflow runs per day alongside normal interactive use | Measure in Phase 1b–2 | Phase 2 |
| A7 | Stitch free quota is sufficient for design work on one product at a time | Stitch account limits | Phase 4 |
| A8 | Azure hosting ≈ $25–40/month at the proposed SKUs | Azure pricing calculator | Phase 6 |
| A9 | RTK, Context7, Lighthouse/Playwright details per [08](08-capability-evaluation.md) (third-party sourced) | Formal capability evaluations | On trial |
| A10 | Claude Code on Foundry supports only Claude deployments | Re-check Claude Code docs if a non-Claude model is wanted | On need |

## 3. Open questions

Answered by the operator on 2026-12-02.

| # | Question | Answer | Consequence |
|---|---|---|---|
| Q1 | Dashboard access away from this PC? | Local for now | [ADR 0003](../decisions/0003-local-only-hosting-for-mvp.md); Tailscale or Azure later |
| Q2 | Which accounts? | Personal for now; might move to company later | All account-specific values in configuration; an IP and terms review before any move (R14) |
| Q3 | Pay-as-you-go Azure subscription? | Exists, but not to be used now | Foundry deferred ([ADR 0006](../decisions/0006-metered-providers-off-by-default.md)) |
| Q4 | Metered AI ceiling? | $10/month | Global budget default |
| Q5 | Move to Max if limits bind? | Probably not | Pro is the capacity ceiling; capacity management is an MVP feature (R2 likelihood stays High) |
| Q6 | Worker in WSL2? | Yes; needs setup help | [ADR 0008](../decisions/0008-worker-in-wsl2.md) + [setup guide](../operations/worker-setup-wsl2.md) |
| Q7 | First product idea? | Not yet; will decide when Stage 1 works | Fallback: a small internal tool |
| Q8 | Template stacks? | Not answered | Default: one TypeScript web-app template first |
| Q9 | Re-sequenced roadmap? | Approved | [ADR 0004](../decisions/0004-walking-skeleton-roadmap.md) |
