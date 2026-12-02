# ADR 0002 — TypeScript stack

**Status:** Accepted · **Date:** 2026-12-02 · **Decision:** D2 in [Phase 0](../phase-0/README.md)

## Context

One developer builds and maintains the factory with heavy AI assistance. The Agent SDK and the official provider SDKs are first-class in TypeScript. The dashboard is single-user and authenticated, with no SEO or SSR needs. Full rationale: [04](../phase-0/04-technology-decisions.md).

## Decision

| Concern | Choice |
|---|---|
| Monorepo | pnpm workspaces (Turborepo only if builds get slow) |
| Web | React + Vite SPA, TanStack Router + Query, shadcn/ui + Tailwind |
| API | Fastify, Zod-typed routes, OpenAPI generated |
| Contracts | Zod schemas in `packages/contracts` |
| Database | PostgreSQL, Drizzle ORM, SQL migrations |
| Queue | pg-boss |
| Workflow engine | Own state machine on Postgres; one-day DBOS spike in Phase 1a before committing |
| Worker | Node (TypeScript) |
| Tests | Vitest, Testcontainers, Playwright |
| Logs | pino; OpenTelemetry later |

## Consequences

- One language and shared types end to end.
- No Next.js or NestJS: less framework surface, but module boundaries must be enforced by package structure and lint rules.
- Products may use other stacks; this ADR covers the factory only.
- If the DBOS spike shows a clean fit, a follow-up ADR replaces the "own state machine" line.
