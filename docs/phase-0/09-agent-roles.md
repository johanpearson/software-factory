# 09 — Agent Roles

## 1. Approach

Roles are **logical**: a role is a file in `ai/roles/` that defines

- purpose and responsibilities
- the **tool profile** (what it may touch)
- the skills it should use
- output artefact types and quality checklist
- model preferences per task class (an ordered list of runtime profile + model + effort)

A workflow step says "run role X on task Y with inputs Z". The worker turns that into one Agent SDK session with the role's prompt, skills, permission rules and MCP config. There are **no permanent, always-on agents**. Every session is created for one step and ends with it. This keeps cost, context and blast radius bounded.

Parallelism comes from the workflow engine (parallel steps) or from pstack's `swarm`/`arena` skills inside a session, not from long-lived agent processes.

## 2. Tool profiles

| Profile | Filesystem | Shell | Network | MCP | Used by |
|---|---|---|---|---|---|
| `research` | Write only `artefacts/<run>/` | None | Web search + fetch | Context7 (optional) | Product Researcher, UX Researcher, Business Analyst |
| `author` | Read repo, write `docs/` | None | None | None | Product Manager, Architect, Technical Writer |
| `design` | Read repo, write `docs/design/`, `DESIGN.md` | None | Stitch only | Stitch, Chrome DevTools (isolated) | UI Designer |
| `develop` | Read/write workspace | Allow-listed (package manager, test, build, git without push) | Package registries, GitHub | Context7, Chrome DevTools (isolated) | Frontend, Backend, Database, QA |
| `review` | Read-only workspace | Read-only commands (test, lint, audit) | None | None | Security Engineer, QA review, Architect review |
| `operate` | Read infra code | `tofu plan` (never apply), `az` read-only | Azure, GitHub | None | DevOps Engineer; `apply`/deploy happen only in approved pipeline steps |

Push, merge, deploy and capability installs are **never** granted to a session. They are separate workflow steps after an approval.

## 3. Roles, models and providers

Default runtime profile for all roles: **`claude-code/subscription`**. "Model" refers to the Claude Code model selection inside that profile. Effort follows Claude Code defaults unless stated otherwise. The metered column is the suggested fallback when the role is switched to a metered profile.

| Role | Primary tasks | Tool profile | Default model (subscription) | Metered option | Notes |
|---|---|---|---|---|---|
| Product Researcher | Market, competitors, demand signals | `research` | Sonnet-class | Sonnet 5.5 (API/Foundry) | Web content is untrusted; output is data for later steps |
| Product Manager | PRD, MVP scope, prioritisation | `author` | Sonnet-class | Sonnet 5.5 | |
| Business Analyst | Requirements, stories, acceptance criteria, commercial model | `research`/`author` | Sonnet-class | Sonnet 5.5 | |
| Software Architect | Options analysis, architecture, ADRs, domain model | `author` + `review` | **Opus-class** | Opus 5.5 | Highest-leverage decisions justify the strongest model |
| UX Researcher | Personas, journeys, IA, validation plans | `research` | Sonnet-class | Sonnet 5.5 | |
| UI Designer | Stitch generation, DESIGN.md, visual QA | `design` | Sonnet-class | Sonnet 5.5 | Image generation happens in Stitch (Google's models), not Claude |
| Frontend Developer | Components, pages, e2e tests | `develop` | Sonnet-class | Sonnet 5.5 | pstack playbooks: feature, visual parity |
| Backend Developer | APIs, services, integrations | `develop` | Sonnet-class | Sonnet 5.5 | pstack: feature, refactoring, tdd |
| Database Specialist | Schema, migrations, query performance | `develop` | Sonnet-class; Opus for migration review | Opus 5.5 for review | Migrations always reviewed |
| QA Engineer | Test plans, e2e, browser checks, regression triage | `develop`/`review` | Sonnet-class | Sonnet 5.5 | Chrome DevTools MCP, Playwright |
| Security Engineer | Threat models, PR security review, dependency risk | `review` | **Opus-class** | Opus 5.5 | Runs as an independent session with no shared context with the author |
| DevOps Engineer | CI/CD, IaC, release, ops reports | `operate` | Sonnet-class | Sonnet 5.5 | Never applies infrastructure itself |
| Technical Writer | Docs, READMEs, release notes | `author` | Sonnet-class | **Haiku 5.5** | pstack `technical-writing` + `unslop` |
| *(utility)* Summariser / classifier | Run summaries, idea triage, log digests | none | — | **Haiku 5.5** (`model-call`) | Metered but extremely cheap; off until enabled |

### Why mostly Sonnet-class under Pro

Pro's limits are shared and Opus-class models consume them faster **[A]**. Reserving Opus for architecture and security review puts the strongest model where mistakes are most expensive, and keeps throughput for everything else.

### Non-Claude models

No role uses non-Claude models in the MVP. Candidate later uses, each through the capability lifecycle:

- an OpenAI or Google model as an **independent second reviewer** for security or architecture, since a different model family gives more diverse findings
- Gemini for very long multimodal inputs
- a **local model** (Ollama) for private, high-volume classification

## 4. Role file format (sketch)

```markdown
---
id: security-engineer
tool_profile: review
skills: [pstack:blast-radius, pstack:interrogate]
outputs: [security-review]
model_prefs:
  default:
    - { profile: claude-code/subscription, model: opus }
    - { profile: claude-code/foundry, model: claude-opus-5-5, requires_budget: true }
---
# Security Engineer
Purpose, responsibilities, review checklist, output template …
```
