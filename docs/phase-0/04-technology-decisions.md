# 04 — Technology Decisions

Each decision lists the choice, why, what was rejected and when to revisit it. After approval, each row becomes an ADR in `docs/decisions/` (format: context, decision, consequences).

These decisions are for **the factory itself**. Products choose their own stacks per product (Stage 3 architecture work), using the factory's templates where they fit.

## Summary

| Area | Decision | Alternatives considered |
|---|---|---|
| Language | **TypeScript** across web, API and worker | C#/.NET, Python, Rust |
| Monorepo | **pnpm workspaces** (+ Turborepo only if build times hurt) | Nx, separate repos |
| Frontend | **React + Vite SPA**, TanStack Router + TanStack Query, shadcn/ui + Tailwind | Next.js |
| API | **Fastify** with Zod-typed routes | NestJS, ASP.NET Core, FastAPI |
| Contracts | **Zod** schemas in `packages/contracts`, OpenAPI generated from them | tRPC, hand-written OpenAPI |
| Database | **PostgreSQL 17+** | SQLite, Cosmos DB |
| Data access | **Drizzle ORM** + SQL migrations | Prisma, Kysely, raw SQL |
| Job queue | **pg-boss** (Postgres-backed) | Redis/BullMQ, Graphile Worker |
| Workflow engine | **Own state machine on Postgres** with code-defined workflows | Temporal, Inngest, DBOS, LangGraph |
| Agent runtime | **Claude Agent SDK (TypeScript)** in the worker | `claude -p` subprocess, own agent loop |
| Worker | **Node (TypeScript)** | Rust, Python |
| Auth | **Local-only in MVP**; GitHub OAuth (single allow-listed user) + session cookie when exposed | Entra ID, Auth0, passkeys-only |
| Testing | **Vitest**, **Playwright** (e2e), Testcontainers for Postgres | Jest, Cypress |
| Observability | **pino** structured logs + run/event tables; **OpenTelemetry** later | Full OTel stack from day 1 |
| Containers | **Docker Compose** locally | Kubernetes |
| Cloud (later) | **Azure Container Apps + Azure Database for PostgreSQL Flexible Server + Key Vault** | AKS, App Service, Fly.io |
| IaC (later) | **OpenTofu** | Terraform (BSL), Bicep |
| CI/CD | **GitHub Actions** | Azure DevOps |

## Rationale for the non-obvious choices

### TypeScript everywhere (not C#, Python or Rust)

- One language for web, API, worker and shared contracts means one toolchain and shared types end to end.
- The **Claude Agent SDK** is TypeScript/Python, and the official Anthropic, OpenAI, Google and Foundry SDKs all have first-class TypeScript versions.
- Claude Code itself is most fluent in TypeScript ecosystems, which matters when the factory builds itself.
- *Rejected:* **C#/ASP.NET Core** is excellent, but there is no first-party Agent SDK for C#, so the worker would be split across languages. **Rust** for the worker: the worker is I/O-bound (spawning sessions, git, HTTP), so Rust's strengths don't pay for the extra integration work. **Revisit** Rust only for a specific hot path (for example, an output-filtering sandbox component).

### React SPA, not Next.js

The dashboard is authenticated, single-user and data-heavy, with no need for SEO or server rendering. Next.js would add a second server runtime, server/client component boundaries and a deployment target, for no gain over a static SPA served by the API. *Revisit* if a product template needs SSR; that is a product decision, not a factory one.

### Fastify, not NestJS

NestJS's module, DI and decorator system pays off for larger teams. For one developer with AI assistance, Fastify + Zod gives typed routes, schema validation and OpenAPI generation with far less ceremony and fewer framework idioms for agents to get wrong. Module boundaries are enforced by package structure and lint rules instead.

### Own workflow engine on Postgres (not Temporal and similar)

The requirements are sequential and conditional steps, parallel fan-out/fan-in, retries, human approval gates that may wait for days, timeouts, cancellation and full history. That is a few hundred lines of well-tested state machine over three tables (`workflow_run`, `step_run`, `run_event`) plus pg-boss for dispatch and timers.

- *Temporal* needs its own cluster (or Temporal Cloud cost) and a programming model with determinism constraints. That is overkill for dozens of runs a day.
- *DBOS* (durable workflows as a Postgres library) is the closest fit and is worth a **one-day spike in Phase 1** before writing our own. If it fits cleanly, adopt it.
- *LangGraph* and other agent frameworks orchestrate LLM calls inside one process; our long-lived business process spans approvals and days, which is a different problem.

### Claude Agent SDK, not shelling out to `claude -p`

Both draw from the subscription **[V]**. The SDK adds:

- typed message streams, which drive the live AI Activity view
- a **permission callback** (`canUseTool`), which routes sensitive tool calls to the approvals inbox
- hooks, session resume, per-session MCP config and allowed-tool lists, all set in code rather than through CLI flags

`claude -p --output-format stream-json` remains a fallback if an SDK issue blocks us.

### pg-boss, not Redis

One fewer moving part: the queue lives in the same database and transaction as workflow state, so "update state + enqueue next job" is atomic. Throughput needs are tiny.

### OpenTofu, not Terraform or Bicep

OpenTofu keeps an open licence and multi-cloud option (the principle is to avoid lock-in) at near-zero cost versus Terraform. Bicep would be simpler for Azure-only, but would lock the infrastructure layer to Azure. Deferred to Phase 6 regardless.

### Local-only MVP, no internet exposure

Running on `localhost` removes most of Phase 1's security work (public auth, TLS, WAF, secret distribution) and all hosting cost. The app still has authentication from day one (a local login with a strong password or GitHub OAuth, plus CSRF protection), so the later move to a public host doesn't need a redesign.

## Windows note

Your development machine runs Windows. Claude Code's **native sandboxing (bash sandbox) is supported on macOS and Linux/WSL2**, not on native Windows **[A — verify at Phase 1 start]**. Recommendation: run the **execution worker inside WSL2** (or a dev container). Agent sessions then get OS-level filesystem and network isolation, and the dashboard and Postgres can stay in Docker Desktop.
