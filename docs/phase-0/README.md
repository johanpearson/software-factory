# Phase 0 — Research and Architecture

**Status:** ✅ Approved 2026-12-02 (D1–D7 and the re-sequenced roadmap) · **Next:** Phase 1a

This folder is the complete Phase 0 deliverable. The approved decisions are recorded as ADRs in [docs/decisions/](../decisions/README.md); the ADRs take precedence where they refine this document set (for example, [ADR 0006](../decisions/0006-metered-providers-off-by-default.md) defers Foundry). The operator's answers to the open questions are in [12 §3](12-risks-assumptions-questions.md#3-open-questions).

## Documents

| # | Document | Covers |
|---|---|---|
| 01 | [Vision and principles](01-vision-and-principles.md) | Vision, scope, non-goals, guiding principles |
| 02 | [Architecture](02-architecture.md) | Architecture proposal, component model, execution model, repository structure, dashboard plan · diagrams: overall architecture, agent execution |
| 03 | [AI provider strategy](03-ai-provider-strategy.md) | Claude Pro strategy, Foundry assessment, gateway design, local↔cloud switching, what needs abstraction · diagram: AI gateway |
| 04 | [Technology decisions](04-technology-decisions.md) | Stack choices with rationale and rejected alternatives |
| 05 | [Domain model](05-domain-model.md) | Entities, MVP subset, what lives in git vs. the database · diagram: domain model |
| 06 | [Security model](06-security-model.md) | Threat model, isolation, secrets, prompt injection, supply chain |
| 07 | [Lifecycle and approvals](07-lifecycle-and-approvals.md) | Workflow engine, product lifecycle, approval model, UI/UX lifecycle · diagrams: workflow lifecycle, approval process, UI/UX lifecycle |
| 08 | [Capability evaluation](08-capability-evaluation.md) | Evaluation of pstack, RTK, Stitch, Chrome DevTools MCP, etc.; capability registry · diagram: capability lifecycle |
| 09 | [Agent roles](09-agent-roles.md) | Logical roles, tool profiles, model suitability |
| 10 | [Cost model](10-cost-model.md) | Initial and recurring cost estimates, budgets, usage tracking |
| 11 | [MVP and roadmap](11-mvp-and-roadmap.md) | MVP definition, deferred features, phased roadmap |
| 12 | [Risks, assumptions, open questions](12-risks-assumptions-questions.md) | Risk register, assumptions, questions for you |
| — | [Sources](sources.md) | Documentation and repositories consulted |

## Executive summary

**The core recommendation:** build a small, local-first, modular monolith in TypeScript that uses **Claude Code (via the Agent SDK, signed in with your Pro subscription) as the agent runtime**. Add metered providers only behind an explicit, off-by-default gateway with budgets.

### Answers to the seven questions in the brief

1. **How to start with Claude Pro without API expenses.** Run all agentic work through Claude Code or the Claude Agent SDK **signed in with your Pro account**, and make sure `ANTHROPIC_API_KEY` is never set in the worker environment. Anthropic's help centre says (as of 2026-10-30) that the Agent SDK and `claude -p` still draw from subscription limits. A previously announced change to separate this usage was **paused, not cancelled**, so the design must survive it being reinstated. Pro's constraints are its 5-hour and weekly limits. Fable models are not included in Pro limits. → [03 §2](03-ai-provider-strategy.md#2-claude-pro-strategy)
2. **How to integrate Microsoft Foundry without making it mandatory.** Use two optional adapters, both disabled by default:
   - A **runtime profile** that points the same Claude Code harness at Foundry (`CLAUDE_CODE_USE_FOUNDRY=1`).
   - A **model client** for direct calls through Anthropic's `AnthropicFoundry` SDK client, and later Azure OpenAI.

   Foundry bills Claude pay-as-you-go in Claude Consumption Units at Anthropic's list prices. Free-trial, student, **credit-based**, and CSP subscriptions are not eligible. → [03 §3](03-ai-provider-strategy.md#3-microsoft-foundry-assessment)
3. **How to switch between local Claude Code and cloud model execution.** Each job names a **runtime profile** (`claude-code/subscription`, `claude-code/foundry`, `claude-code/anthropic-api`, or `model-call/<provider>`). The worker launches the same agent definition with a different backend environment. Prompts, skills, and workflows do not change. → [03 §4](03-ai-provider-strategy.md#4-switching-between-local-and-cloud-execution)
4. **Which components need a provider-independent abstraction.** Only four:
   - agent runtime
   - model client
   - model registry and routing
   - usage metering

   Workflows, roles, and artefacts must never reference a provider directly. → [03 §5](03-ai-provider-strategy.md#5-what-needs-a-provider-independent-abstraction)
5. **Which features can be deferred.** Cloud hosting, the multi-provider router, Rust worker, Docker sandboxing for every job, OpenTelemetry, Knowledge, Templates, releases and environments, self-improvement, and most domain entities. → [11 §3](11-mvp-and-roadmap.md#3-deferred-until-the-factory-grows)
6. **What the minimum viable architecture is.**
   - Components: React SPA, Fastify API with the workflow engine in-process, PostgreSQL, and a single local worker that pulls jobs and runs the Agent SDK.
   - Hosting: Docker Compose on your machine, not on the internet.
   - Lifecycle coverage: Stage 1 end to end with an approval gate, as the first proving workflow.

   → [02](02-architecture.md), [11 §1](11-mvp-and-roadmap.md#1-mvp-definition)
7. **Estimated costs.**
   - **Initial: US$0** on top of your existing Pro subscription.
   - **Recurring for the MVP: US$0 beyond Pro.** Optional metered usage is capped by budgets you set (suggested US$10/month).
   - **First likely cost increase:** moving from Pro to Max (US$100–200/month) if Pro limits throttle factory throughput. Cloud hosting (about US$20–40/month on Azure) is a later step.

   → [10](10-cost-model.md)

### Where this proposal deliberately departs from the brief

- **The brief's Phase 1 → Phase 3 order is moved around.** I propose a thin **walking skeleton**: one workflow end to end (idea → AI opportunity assessment → approval) *inside* the foundation phase. Building the dashboard, auth, and engine for two phases before any agent runs risks building a factory that has never produced anything. → [11 §2](11-mvp-and-roadmap.md#2-roadmap)
- **Next.js and NestJS are not recommended** for an authenticated single-user dashboard: Vite + React SPA and Fastify are simpler. → [04](04-technology-decisions.md)
- **No `services/` split at first.** The orchestrator runs inside the API process (a modular monolith), and only the execution worker is a separate process, because it must run on your machine.
- **Documents live in git, not in the database.** PRDs, user stories, ADRs, and design systems are markdown in product repos. The database stores state, metadata, and approvals bound to a commit SHA. This removes about a third of the proposed entities from the MVP. → [05](05-domain-model.md)
- **Tooling: adopt upstream pstack and do not stack frameworks on top of it.** Spec Kit, BMAD, Superpowers, and Ponytail all overlap with pstack and/or with the factory's own lifecycle. → [08](08-capability-evaluation.md)
- **The biggest risk is not technical:** it is spending months building the factory instead of products. The roadmap puts a real product through the factory early. → [12](12-risks-assumptions-questions.md)

## Decisions requested from you

Please approve, amend, or reject these. Each points to its rationale.

| # | Decision | Recommendation |
|---|---|---|
| D1 | Agent runtime | Claude Agent SDK (TypeScript) on a local worker, signed in with Pro ([03](03-ai-provider-strategy.md)) |
| D2 | Stack | TypeScript monorepo: Vite + React, Fastify, Drizzle, PostgreSQL, pg-boss ([04](04-technology-decisions.md)) |
| D3 | Hosting for MVP | Local only (Docker Compose); add Tailscale if remote access is needed; Azure later ([02](02-architecture.md)) |
| D4 | Roadmap re-sequencing | Walking skeleton with one real workflow in Phase 1 ([11](11-mvp-and-roadmap.md)) |
| D5 | Engineering toolkit | Upstream pstack (Claude Code build), Chrome DevTools MCP, Playwright, Lighthouse CI, Stitch for Stage 4; others on hold ([08](08-capability-evaluation.md)) |
| D6 | Metered providers | Built but disabled; enabling one requires an approval and a budget ([03](03-ai-provider-strategy.md), [10](10-cost-model.md)) |
| D7 | Artefacts in git | Markdown in product repos; approvals bound to commit SHA ([05](05-domain-model.md)) |

Also see the **open questions** in [12 §3](12-risks-assumptions-questions.md#3-open-questions). Several of them affect Phase 1 setup.
