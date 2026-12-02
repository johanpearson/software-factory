# 02 — Architecture

## 1. Architecture at a glance

The factory is a **modular monolith with one external worker process**:

- **Control plane (web):** a single-page React app for one operator.
- **Factory API:** a Fastify process that owns business logic, the workflow engine, approvals, the AI gateway's direct model calls, usage metering and audit. The "orchestrator" is a module inside this process, not a separate service.
- **PostgreSQL:** the system of record for state, the job queue (pg-boss), audit and usage.
- **Execution worker:** a Node process on the developer machine (later also in the cloud). It **pulls** jobs from the API, prepares an isolated workspace, runs Claude Code through the Agent SDK and executes allow-listed commands. It streams events back over the same outbound connection.
- **External systems:** GitHub (repos, PRs, Actions), AI providers, Google Stitch, browsers via Chrome DevTools MCP.

### Overall architecture

```mermaid
flowchart LR
    subgraph Operator["Operator (you)"]
        Browser["Browser"]
        IDE["VS Code + Claude Code<br/>(interactive work)"]
    end

    subgraph Host["Factory host — local Docker Compose for MVP, Azure later"]
        Web["Control Plane<br/>React SPA"]
        subgraph API["Factory API (Fastify, modular monolith)"]
            Auth["Auth & RBAC"]
            Domain["Products / Projects / Ideas"]
            WF["Workflow engine<br/>(state machine)"]
            Appr["Approvals"]
            GW["AI gateway<br/>(model calls, routing)"]
            Meter["Usage & budgets"]
            Audit["Audit log"]
            CapReg["Capability registry"]
        end
        DB[("PostgreSQL<br/>state · queue · audit · usage")]
    end

    subgraph Dev["Developer machine"]
        Worker["Execution worker<br/>(Node, pulls jobs)"]
        WS["Isolated workspaces<br/>one git worktree per job"]
        CC["Claude Agent SDK / Claude Code<br/>signed in with Pro"]
    end

    subgraph Ext["External services"]
        GH["GitHub<br/>repos · PRs · Actions"]
        Anth["Anthropic<br/>(subscription or API)"]
        Fdry["Microsoft Foundry<br/>(optional, metered)"]
        Other["OpenAI / Google / Ollama<br/>(optional)"]
        Stitch["Google Stitch (MCP)"]
    end

    Browser --> Web --> API
    API <--> DB
    Worker -- "outbound HTTPS: lease jobs,<br/>stream events, heartbeats" --> API
    Worker --> WS
    Worker --> CC
    CC --> Anth
    CC -. "runtime profile: foundry" .-> Fdry
    CC --> Stitch
    WS <--> GH
    GW -. "optional" .-> Anth
    GW -. "optional" .-> Fdry
    GW -. "optional" .-> Other
    IDE --> GH
```

## 2. Component model

| Component | Responsibility | Key design choices | Phase |
|---|---|---|---|
| **Control plane** (`apps/web`) | Overview, ideas, products, workflow runs, approvals inbox, AI activity, cost, capabilities, settings | SPA; talks only to the API; no direct DB or provider access; no terminal | 1 |
| **Factory API** (`apps/api`) | REST/JSON API, auth, domain logic, workflow engine, approvals, gateway, metering, audit | Typed contracts shared with the web app; every mutating endpoint writes an audit event in the same transaction | 1 |
| **Workflow engine** (`packages/workflow-engine`) | Versioned workflow definitions in TypeScript; durable runs and steps; approvals; retries; timeouts; cancellation | Runs in-process with the API; persists every transition; dispatches jobs via pg-boss | 1 |
| **AI gateway** (`packages/ai-gateway`) | Agent runtime profiles, model clients, model registry, routing, usage normalisation | Library, not a service. Agent jobs run in the worker; direct model calls run in the API | 1 (registry), 3 (adapters) |
| **Execution worker** (`apps/worker`) | Lease jobs, prepare workspace, run Agent SDK sessions, run allow-listed commands, git operations, stream events | Pull model; one job per workspace; per-job tool profile and permission settings; heartbeats and leases | 1 (minimal), 3, 5 |
| **Capability registry** (`capabilities/` + DB table) | Catalogue of tools, skills, MCP servers, models and integrations with approval status | Source of truth is a YAML file in the repo, synced to the DB; installs need approval | 1 (read-only), 4 |
| **Audit log** | Append-only record of every state change, approval and sensitive action | Same database; insert-only role; hash chain optional later | 1 |
| **Usage meter** | Normalised usage records for every AI call or agent session, budgets, alerts | Records subscription usage too (tokens and notional cost) so you can see the value you get from Pro | 1 (schema), 3 |

### Why a modular monolith

For one operator, separate services for orchestrator, gateway and API would multiply deployment, configuration, auth-between-services and failure modes with no throughput benefit. Module boundaries are enforced in code: each module exposes a typed interface and nothing imports another module's internals. The API can be split later along the same boundaries. The **only** separate process is the worker, because it must run where the code and the Claude subscription login live: your machine.

## 3. Execution model

### Job leasing (pull model)

1. The workflow engine creates a step that needs execution and enqueues a job: runtime profile, tool profile, workspace spec and inputs.
2. The worker long-polls `POST /worker/lease` with its identity token and capabilities (OS, installed tools, available runtime profiles).
3. The API grants a lease with a time limit. The worker must heartbeat; a lease that misses its heartbeats is requeued (up to the retry policy).
4. The worker streams structured events (agent messages, tool calls, command output summaries, usage) to `POST /worker/jobs/{id}/events`.
5. Completion posts results: artefact references (commit SHA, file paths), usage and exit status. The engine advances the run.

The worker needs **no inbound port**, so the developer machine is never exposed, even when the API is later hosted in Azure.

### Agent execution

```mermaid
sequenceDiagram
    autonumber
    participant E as Workflow engine (API)
    participant Q as Job queue (pg-boss)
    participant W as Execution worker
    participant G as Git workspace
    participant S as Agent SDK / Claude Code
    participant P as Model backend<br/>(Pro subscription by default)
    participant A as Approvals (API)

    E->>Q: enqueue AgentTask(role, runtime profile, tool profile, inputs)
    W->>E: lease job (long-poll)
    E-->>W: job + lease (TTL)
    W->>G: create worktree on branch factory/run-<id>
    W->>S: start session(role prompt, skills, allowed tools, MCP config, cwd)
    loop agent turns
        S->>P: model request
        P-->>S: response / tool calls
        alt tool allowed by tool profile
            S->>G: read / edit / run allow-listed command
        else sensitive tool call (canUseTool hook)
            S->>W: permission request
            W->>A: create ToolApproval (pending)
            A-->>W: approved / denied (operator decision)
            W-->>S: allow / deny
        end
        W-->>E: stream events + heartbeat
    end
    S-->>W: result + usage (tokens, notional cost, turns)
    W->>G: commit artefacts, push branch
    W->>E: complete(job, artefact refs @ commit SHA, usage)
    E->>E: record UsageRecord, advance run (for example to an approval gate)
```

The Agent SDK's permission callback lets the worker send sensitive tool calls to the dashboard approvals inbox, instead of either blocking or silently allowing them. This is how "never silently perform high-impact actions" is enforced *inside* an agent session.

### Interactive vs. background work

- **Interactive** (you in VS Code with Claude Code): unchanged. The factory provides repo templates, `CLAUDE.md`, approved skills and settings to each product repo. The factory can later ingest session summaries, but it does not drive interactive sessions.
- **Background** (factory workflows): headless Agent SDK sessions in the worker. Both draw from the same Pro limits, so the worker has a **concurrency limit of 1–2 sessions** and a "pause when usage is high" switch (see [10 §4](10-cost-model.md#4-pro-subscription-capacity-management)).

## 4. Repository structure

This adjusts the brief's proposal: no `services/` split, contracts and DB schema get their own packages, and capability files are simplified.

```text
software-factory/
├── apps/
│   ├── web/                  # React SPA (Vite)
│   ├── api/                  # Fastify: API + workflow engine + gateway (in-process)
│   └── worker/               # Execution worker (Node, Agent SDK)
├── packages/
│   ├── contracts/            # Zod schemas: API DTOs, job payloads, worker events
│   ├── db/                   # Drizzle schema + SQL migrations
│   ├── workflow-engine/      # Engine core + workflow definitions
│   ├── ai-gateway/           # Runtime profiles, model clients, registry, routing, metering
│   └── shared/               # Logging, errors, config, ids (kept small)
├── ai/
│   ├── roles/                # One file per logical role: purpose, tool profile, model prefs
│   ├── skills/               # Factory-authored skills (reviewed, versioned)
│   └── prompts/              # Workflow step prompts, versioned with the workflows
├── capabilities/
│   ├── registry.yaml         # Catalogue + approval status (source of truth)
│   └── evaluations/          # One markdown evaluation per capability
├── templates/
│   └── projects/             # Product repo templates (CLAUDE.md, settings, CI, DESIGN.md stub)
├── docs/
│   ├── phase-0/              # This document set
│   ├── architecture/ decisions/ workflows/ security/ operations/
├── infrastructure/           # OpenTofu (Phase 6)
├── scripts/
├── tests/                    # Cross-package integration / e2e tests
├── docker-compose.yml        # Postgres (+ API/web for local hosting)
└── CLAUDE.md
```

Product repositories are separate and created from `templates/projects/*`. Each carries its own `CLAUDE.md`, `.claude/settings.json` (permissions), `docs/` (PRD, ADRs, DESIGN.md) and CI.

## 5. Deployment topology over time

| Stage | Control plane & DB | Worker | Remote access |
|---|---|---|---|
| **MVP (Phases 1–3)** | Docker Compose on your PC; Postgres in a container with a volume and nightly `pg_dump` | Same PC, native or in WSL2 | Not needed; optionally Tailscale (free personal tier) |
| **Growth (Phase 6)** | Azure Container Apps + Azure Database for PostgreSQL Flexible Server + Key Vault | Local worker stays primary; optional cloud worker (container job) for metered runtime profiles | Entra ID / GitHub OAuth on a public endpoint, or private via Tailscale |
| **Scale (if ever)** | Split the worker dispatcher or gateway out if measurements justify it | Worker pool | Same |

## 6. Dashboard plan

The brief lists 13 sections. The MVP ships 8; the rest are folded in or deferred.

| Section | MVP? | Notes |
|---|---|---|
| Overview | ✅ | Running agents, pending approvals, recent failures, spend this month vs. budget, Pro usage indicator |
| Ideas | ✅ | Capture, list, and "start opportunity assessment" action |
| Products & Projects | ✅ (merged) | One page per product with its project(s), repo link, lifecycle stage and artefacts |
| Workflows | ✅ | Run list and run detail: step timeline, logs, artefacts, retry/cancel |
| AI Activity | ✅ | Live agent sessions: role, model, runtime profile, current tool call, tokens |
| Approvals | ✅ | Inbox with diff/artefact view, risk, decision with reason |
| Cost & Usage | ✅ (basic) | By provider/model/project/workflow/role; budgets |
| Settings | ✅ | Runtime profiles, providers (enable/disable), budgets, worker tokens |
| AI Providers & Models | Phase 3 | Read-only registry view in the MVP (part of Settings) |
| Capabilities | Phase 4 | Read-only list from `registry.yaml` in the MVP |
| Templates | Deferred | Templates are files in the repo until there are several |
| Knowledge | Deferred | Needs a concrete use case first (see [11 §3](11-mvp-and-roadmap.md#3-deferred-until-the-factory-grows)) |

UX priorities: the approvals inbox and the run detail page are the two screens used most. They get the most design attention, and they are the first Stitch design exercise in Stage 4 of the factory's own lifecycle.
