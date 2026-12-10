# 11 — MVP Definition and Roadmap

## 1. MVP definition

**The MVP is the smallest factory that can take a real idea through Stage 1 and into Stage 2 with approvals, run on the Pro subscription, and show what it did and what it cost.**

**Status: complete** on 2026-12-10. The [Phase 1b demo](../operations/phase-1b-demo.md) showed acceptance 1, 3, 4 and 5, and the [Phase 2 demo](../operations/phase-2-demo.md) showed acceptance 2. Both demos used made-up ideas: while the factory is being built, exit demos use made-up ideas (operator decision, 2026-12-10).

### In the MVP

| Area | Included |
|---|---|
| Hosting | Local Docker Compose (Postgres + API + web); worker in WSL2 |
| Auth | Single operator login; worker enrolment tokens |
| Domain | Idea, Product, Repository, Artefact, Approval, AuditEvent, UsageRecord, AgentRole, RuntimeProfile, Worker |
| Workflow engine | Sequential + conditional + parallel steps, approvals, retries, timeouts, cancellation, history |
| Execution | One local worker; `claude-code/subscription` profile; git worktrees; tool profiles `research` and `author`; `canUseTool` escalation to approvals |
| Workflows | `opportunity.assess` (Stage 1) and `product.define` (Stage 2: PRD + MVP + stories) |
| AI gateway | Registry (YAML), router with one profile, usage meter; **Haiku `model-call` adapter built but disabled** |
| Dashboard | Overview, Ideas, Products, Workflows, AI Activity, Approvals, Cost & Usage (basic), Settings |
| Capabilities | `registry.yaml` with pstack approved; read-only list |
| Quality | Vitest unit + integration (Testcontainers Postgres); one Playwright smoke test of the approvals flow; CI on GitHub Actions |
| Ops | Nightly `pg_dump`; structured logs |

### Explicitly not in the MVP

The deferred items in §3, plus all Stage 3–8 automation.

### MVP acceptance

1. Capture an idea → the factory runs a researched opportunity assessment on the Pro subscription → the assessment appears as a markdown artefact in a repo → you approve it in the inbox, and the approval references the commit SHA.
2. The approved idea becomes a Product → `product.define` produces PRD, MVP scope and stories → second approval.
3. The dashboard shows each session's role, model, tokens and notional cost; a usage-limit hit pauses and resumes cleanly.
4. Killing the worker mid-run → the lease expires → the job is retried without corrupting state.
5. No API key is present anywhere in the worker environment; this is verified by the worker's startup guard.

## 2. Roadmap

**Progress is tracked in [GitHub milestones](https://github.com/johanpearson/software-factory/milestones)** (one per phase below) and their issues. This table is the plan, not the status.

The brief's phases are kept, but re-sequenced so that **execution happens early** (a walking skeleton). Sizes are relative (S ≈ days, M ≈ 1–2 weeks, L ≈ 3+ weeks of part-time solo work with AI assistance). They are indicative, not commitments.

| Phase | Name | Scope | Exit criteria | Size |
|---|---|---|---|---|
| **0** | Research & architecture | This document set | Your approval of D1–D7 | ✅ |
| **1a** | Skeleton | Monorepo, Compose, DB schema v1, auth, audit, engine core (sequential + approvals), worker lease/heartbeat, `claude-code/subscription` runtime, minimal UI (runs, approvals). Spike DBOS vs. own engine (1 day). Adopt pstack for building the factory. | A trivial `agent_task → approval` workflow runs end to end | M |
| **1b** | Stage 1 workflow | `opportunity.assess`, Ideas UI, artefacts in git, usage meter, overview page | MVP acceptance 1, 3, 4, 5 | M |
| **2** | Product management | Products UI, merge of approved documents, `product.define`, parallel steps, notional cost page | MVP acceptance 2 → **MVP complete**; no file scores below 10 on `pnpm ratchet` ([ADR 0011](../decisions/0011-code-ratchet-gate.md), #142) | ✅ 2026-12-10 |
| **3** | AI gateway & execution | Anthropic API model-call adapter (Haiku utility calls), `claude-code/anthropic-api` overflow profile behind approvals, routing with fallbacks, AI Providers page, budgets (table, settings, enforcement), worker concurrency and quiet hours, RTK + Context7 trials. Foundry adapters deferred until the operator enables Azure ([ADR 0006](../decisions/0006-metered-providers-off-by-default.md)) | A role can be switched to a metered profile by configuration only; the $10 budget is enforced | M |
| **4** | Architecture & design | `architecture.design`, `design.create` with Stitch, Chrome DevTools MCP, capabilities page and evaluation workflow; redesign the factory UI through its own Stage 4 | One product has approved architecture and DESIGN.md | L |
| **5** | Development automation | `plan.create` → GitHub issues, `task.implement` → PRs, `develop`/`review` tool profiles, Docker-isolated test runs, Playwright + Lighthouse CI templates, security review step, merge approvals | One product reaches a reviewed, tested MVP via factory PRs | L |
| **6** | Deployment & operations | OpenTofu, Azure Container Apps/Postgres/Key Vault, GitHub OIDC deploys, release workflows, production approvals, monitoring/alerts, hosting the control plane in Azure (if wanted), OpenTelemetry | One product deployed to production through an approved release | L |
| **7** | Continuous improvement | Factory analytics (cycle time, failure causes, cost per stage), improvement proposals as workflows, capability/model re-evaluation, factory self-maintenance PRs | Monthly improvement report; at least one approved self-improvement shipped | M, ongoing |

**Product early:** pick the first real product idea during Phase 1b and run it through each new stage as it ships. Each phase is then validated on real work, and products start existing before the factory is "finished".

## 3. Deferred until the factory grows

| Deferred | Trigger to build it |
|---|---|
| Cloud hosting of the control plane | You need remote access beyond Tailscale, or CI-triggered workflows |
| Cloud execution workers | Metered profiles are routinely used, or the local machine is a bottleneck |
| Rust worker / components | A measured performance or safety need |
| Multi-provider routing beyond Anthropic/Foundry | A role measurably benefits from another model family |
| Local models (Ollama) | High-volume private classification or offline need |
| Separate orchestrator/gateway services | Measured contention in the API process |
| Requirement/Story/Task as DB entities | Cross-product traceability queries are needed |
| Knowledge section (RAG over docs/decisions) | Agents repeatedly lack cross-product context that files can't provide |
| Templates UI | More than ~3 project templates |
| Environment/Release entities | Phase 6 |
| OpenTelemetry export | Phase 6, or when debugging needs traces across processes |
| Auto-approval rules | A specific gate is approved unchanged more than 20 times |
| Notifications beyond the browser | Phase 6 |
| Multi-user roles | Someone else joins |

## 4. Immediately after approval (first steps of Phase 1a)

1. Convert D1–D7 into ADRs in `docs/decisions/`.
2. Write the factory's own `CLAUDE.md` (conventions, module boundaries, security rules).
3. Evaluate and install pstack at project scope (capability record + evaluation report).
4. Scaffold the monorepo and Compose; DB schema v1; CI.
5. Build the walking skeleton in small PRs, each with tests.
