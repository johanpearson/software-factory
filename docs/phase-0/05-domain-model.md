# 05 — Domain Model

## 1. Principle: documents in git, state in the database

Most lifecycle outputs are **documents** that are reviewed, versioned and changed by agents through commits:

- opportunity assessments
- PRDs
- user stories
- ADRs
- design systems (`DESIGN.md`)
- development plans

Agents already work best with files in a repository. Git already provides history, diffs and review (PRs).

So the database stores:

- **state**: lifecycle stage, run status, leases
- **metadata and indexes**: titles, stage, links, tags
- **references** to artefacts: `repo + path + commit SHA + content hash`
- **decisions**: approvals bound to those references
- **operational records**: usage, budgets, audit

Entities such as `Requirement`, `Feature`, `UserStory` and `ArchitectureDecision` are therefore **typed artefacts** (markdown with front-matter in the product repo), not database tables, until a feature needs to query them individually.

## 2. Entity evaluation

| Entity from brief | MVP? | Treatment |
|---|---|---|
| Idea | ✅ table | Capture, status, tags, source |
| OpportunityAssessment | ✅ artefact | Markdown artefact (type `opportunity-assessment`) linked to the Idea; the score/verdict is copied into the Idea row for listing |
| Product | ✅ table | Name, stage, owner repo(s), status |
| Project | ⏸ Phase 5 | A unit of work on a product (MVP build, v2, maintenance); 1 Product → n Projects. Deferred: until Phase 5 a product has one implicit project |
| Repository | ✅ table | GitHub repo reference, default branch, factory permissions |
| Requirement / Feature / UserStory | ⏸ artefacts | Markdown in `docs/product/` with stable IDs in front-matter; promote to tables in Phase 5 if traceability queries need it |
| Task | ⏸ GitHub Issues | Use GitHub Issues (and Projects) as the task tracker; the factory stores issue references |
| Workflow (definition) | ✅ code + table | Definitions are TypeScript in `packages/workflow-engine`; a table records `key + version + hash` for history |
| WorkflowExecution | ✅ table `workflow_run` | Plus `step_run` and `run_event` (append-only) |
| AgentRole | ✅ files | `ai/roles/*.md`, synced to a table for display and routing |
| AgentExecution | ✅ table `agent_session` | One per Agent SDK session or model call: role, profile, model, status, timings |
| Approval | ✅ table | See [07 §4](07-lifecycle-and-approvals.md#4-approval-model) |
| ArchitectureDecision | ⏸ artefact | ADR markdown in the product repo |
| Artefact | ✅ table | Reference + type + content hash; the content stays in git |
| Environment | ⏸ Phase 6 | — |
| Release | ⏸ Phase 6 | GitHub Releases first |
| Capability | ✅ file + table | `capabilities/registry.yaml` synced to a table; approval status |
| CapabilityVersion / CapabilityInstallation | ⏸ Phase 4 | Version pin lives on Capability until multiple installs exist |
| AIProvider / AIModel / ModelDeployment | ✅ file + table | `ai/models.yaml` synced; deployment mapping is a column set until Foundry is enabled |
| UsageRecord | ✅ table | Every session/call, including subscription |
| Budget | ⏸ Phase 3 | Scope (global / product / workflow / role / provider) + period + limit + alert thresholds. Deferred: nothing is metered before Phase 3, and Phase 2 shows notional cost only |
| AuditEvent | ✅ table | Append-only |
| *New:* RuntimeProfile | ✅ file + table | See [03 §4](03-ai-provider-strategy.md#4-switching-between-local-and-cloud-execution) |
| *New:* Worker | ✅ table | Registered workers, capabilities, last heartbeat, token hash |

## 3. Domain model diagram (MVP)

```mermaid
erDiagram
    IDEA ||--o| PRODUCT : "promoted to"
    IDEA ||--o{ ARTEFACT : "has (e.g. opportunity assessment)"
    PRODUCT ||--|{ PROJECT : has
    PRODUCT ||--o{ REPOSITORY : owns
    PROJECT ||--o{ WORKFLOW_RUN : runs
    PROJECT ||--o{ ARTEFACT : produces
    WORKFLOW_DEFINITION ||--o{ WORKFLOW_RUN : "instantiated as"
    WORKFLOW_RUN ||--|{ STEP_RUN : contains
    WORKFLOW_RUN ||--o{ RUN_EVENT : "logs (append-only)"
    STEP_RUN ||--o{ AGENT_SESSION : executes
    STEP_RUN ||--o| APPROVAL : "gated by"
    STEP_RUN ||--o{ ARTEFACT : outputs
    AGENT_SESSION }o--|| AGENT_ROLE : "acts as"
    AGENT_SESSION }o--|| RUNTIME_PROFILE : "runs on"
    AGENT_SESSION }o--o| AI_MODEL : uses
    AGENT_SESSION }o--o| WORKER : "leased by"
    AGENT_SESSION ||--o{ USAGE_RECORD : records
    AI_PROVIDER ||--|{ AI_MODEL : offers
    RUNTIME_PROFILE }o--|| AI_PROVIDER : "backed by"
    BUDGET ||--o{ USAGE_RECORD : "counts"
    APPROVAL }o--o{ ARTEFACT : "approves version of"
    CAPABILITY ||--o{ APPROVAL : "trusted via"
    AUDIT_EVENT }o--|| ACTOR : "performed by"

    IDEA {
        uuid id
        string title
        string status
        string verdict
    }
    PRODUCT {
        uuid id
        string name
        string stage
    }
    WORKFLOW_RUN {
        uuid id
        string definition_key
        int definition_version
        string status
        json context
    }
    STEP_RUN {
        uuid id
        string step_key
        string status
        int attempt
        timestamp deadline
    }
    ARTEFACT {
        uuid id
        string type
        string repo
        string path
        string commit_sha
        string content_hash
    }
    APPROVAL {
        uuid id
        string kind
        string requested_action
        string risk
        string decision
        string reason
        string approver
        timestamp decided_at
    }
    USAGE_RECORD {
        uuid id
        string billing_type
        string provider
        string model
        int input_tokens
        int output_tokens
        int cache_read_tokens
        decimal estimated_cost
        decimal billed_cost
        int duration_ms
        bool success
    }
    BUDGET {
        uuid id
        string scope_type
        string scope_id
        string period
        decimal limit
        decimal alert_at
    }
```

## 4. Key invariants

1. **A workflow run is pinned to a definition version.** Changing a workflow never alters a run in flight.
2. **Approvals reference content, not names.** An approval of "PRD v3" stores the artefact's commit SHA and content hash. If the file changes, the gate re-opens.
3. **Audit is append-only.** The application DB role has `INSERT` only on `audit_event` and `run_event`.
4. **Every AI interaction yields a UsageRecord**, including subscription sessions (`billed_cost = null`, `estimated_cost` = notional) and failures.
5. **Secrets are never stored in domain tables.** Rows hold secret *references* (a Key Vault name or OS credential key).
