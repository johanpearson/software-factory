# 07 — Workflow Engine, Product Lifecycle and Approvals

## 1. Workflow engine

### Concepts

- **Workflow definition**: data (a Zod-validated step graph, versioned and hashed) that declares steps and transitions; see [ADR 0009](../decisions/0009-own-workflow-engine-definitions-as-data.md). Definitions are not a UI-built graph. They are reviewed like any other change, and agents can write them.
- **Step types:**

  | Step type | Meaning |
  |---|---|
  | `agent_task` | Agent SDK session in the worker |
  | `model_call` | Direct call through the gateway |
  | `approval` | Human gate |
  | `merge` | Worker job: squash-merges the run's pull request after the named approval step, and only if the pull request still ends at the commit that approval covers (#123) |
  | `command` | An allow-listed script in the worker, such as `pnpm test` |
  | `wait` | Timer or external event, such as a CI result |
  | `parallel` | Fan-out/fan-in over `agent_task` branches. The step owns the join: it continues when every branch has succeeded (#127). See [parallel steps](#parallel-steps) |
  | `sub_workflow` | Runs another workflow as a step |

- **Run state**: `pending → running → (waiting_approval | waiting_external) → running → succeeded | failed | cancelled`, with `paused` (usage limit, budget, operator) reachable from any non-terminal state.
- **Durability:** every transition is a DB transaction that updates the run/step and appends a `run_event`. Jobs are enqueued in the same transaction (pg-boss). After a crash, the engine resumes from the stored state.
- **Retries:** per step type. Agent tasks default to 1 retry, since they are expensive and often fail for semantic reasons. Model calls retry 3 times with backoff. Commands are retried only when marked idempotent.
- **Timeouts:**
  - steps: wall-clock deadline
  - leases: heartbeat TTL
  - approvals: optional reminder, then escalation to "stale"; never auto-approve
- **Cancellation:** cooperative. The engine marks the run cancelling, the worker aborts the SDK session, cleans up the worktree (keeping the branch) and acknowledges.

### Parallel steps

A `parallel` step lists `branches` (two or more `agent_task` steps) and `next`. Each branch ends with `to: $join`; only the parallel step decides what follows.

- The run stays on the parallel step (`current_step_key`) while its branches run. The parallel step has its own step run, with no job, and reports the outcome `joined` to `next`.
- Branches share the run's worktree, so the API never leases two steps of a run at once. It queues the first branch, and queues the next when the previous one succeeds. A branch that has not started has no step run yet.
- A branch retries under its own retry policy; a lease expiry or deadline in one branch retries that branch only. A branch that fails with no retries left fails the parallel step and the run, and cancels any other active branch.
- Cancelling the run cancels every branch. A branch a worker holds stops cooperatively first, as for any step.
- An approval can `bind` a branch like any `agent_task`.

### Workflow lifecycle

```mermaid
stateDiagram-v2
    [*] --> Pending: start(definition@version, inputs)
    Pending --> Running: first step dispatched
    Running --> WaitingApproval: approval step reached
    Running --> WaitingExternal: waiting for CI / timer / event
    WaitingApproval --> Running: approved
    WaitingApproval --> Failed: rejected (with reason)
    WaitingApproval --> Running: changes requested → rework step
    WaitingExternal --> Running: event received
    Running --> Running: step succeeded → next step(s)
    Running --> Retrying: step failed, attempts left
    Retrying --> Running: backoff elapsed
    Running --> Paused: usage limit / budget / operator
    WaitingExternal --> Paused: operator
    Paused --> Running: resumed (or budget approved)
    Running --> Failed: step failed, no attempts left
    Running --> Succeeded: final step done
    Running --> Cancelling: cancel requested
    Paused --> Cancelling: cancel requested
    WaitingApproval --> Cancelling: cancel requested
    Cancelling --> Cancelled: workers acknowledged
    Succeeded --> [*]
    Failed --> [*]
    Cancelled --> [*]
```

## 2. Product lifecycle stages

Each stage is a workflow (or a small set of them). Each one ends in an approval gate where the brief requires it. The MVP builds Stage 1 fully. Later stages arrive per the [roadmap](11-mvp-and-roadmap.md).

| Stage | Workflow key | Main roles | Outputs (artefacts in git) | Gate |
|---|---|---|---|---|
| 1 Idea & opportunity | `opportunity.assess` | Product Researcher, Business Analyst | `opportunity-assessment.md`: market, competitors, feasibility, commercial potential, risks, verdict | **Opportunity acceptance** |
| 2 Product definition | `product.define` | Product Manager, UX Researcher | `prd.md`, `mvp.md`, `stories/*.md` with acceptance criteria | **Product scope** |
| 3 Architecture | `architecture.design` | Software Architect, Security Engineer, Database Specialist | `architecture.md`, `adr/*.md`, API sketch, domain model, NFRs | **Architecture** |
| 4 UI/UX | `design.create` | UX Researcher, UI Designer | journeys, IA, Stitch project link, `DESIGN.md`, prototype URL, validation notes | **Design** |
| 5 Prototype | `prototype.build` | Frontend + Backend Developer | Running prototype branch, review notes | **Prototype acceptance** |
| 6 Implementation | `plan.create`, then `task.implement` (n×) | All developer roles, QA, Technical Writer | `plan.md`, GitHub issues, PRs, docs | **Development plan**; each PR merge |
| 7 Quality & security | `quality.gate` (on PRs, and before release) | QA, Security Engineer | Test reports, Lighthouse/a11y reports, scan results | Automatic gate with an override approval |
| 8 Release & operations | `release.prepare`, `release.deploy`, `ops.incident` | DevOps Engineer | Release notes, env config review, deploy record, ops reports | **Infrastructure change**, **Production deployment** |

Stages can be re-entered. For example, a rejected design returns to Stage 4 with the reviewer's reasons attached as input.

## 3. UI/UX lifecycle (Stage 4 in detail)

```mermaid
flowchart TD
    In["Inputs: approved PRD, stories,<br/>personas from Stage 2"] --> R["UX research synthesis<br/>(UX Researcher)"]
    R --> J["User journeys + information architecture<br/>(markdown + Mermaid)"]
    J --> P["Prompt shaping<br/>(Stitch enhance-prompt skill)"]
    P --> S["Generate screens in Stitch<br/>(generate-design via Stitch MCP)"]
    S --> DS["Design system → DESIGN.md<br/>(design-md / manage-design-system)"]
    DS --> V{"Self-review<br/>a11y · consistency · coverage of journeys"}
    V -- "issues" --> S
    V -- "ok" --> Proto["Interactive prototype<br/>(Stitch preview, or React via react-components)"]
    Proto --> Val["Design validation:<br/>Chrome DevTools MCP screenshots at breakpoints,<br/>Lighthouse a11y, journey walkthrough"]
    Val --> Gate{{"Design approval<br/>bound to DESIGN.md SHA + Stitch project version"}}
    Gate -- "changes requested" --> S
    Gate -- "approved" --> Out["DESIGN.md + screens exported to product repo<br/>→ Stage 5 Prototype"]
```

`DESIGN.md` in the product repo is the **durable contract**. Stitch is a generation tool, not the system of record. If Stitch changes or goes away, the design system remains, and alternative tools (Anthropic's frontend-design skill, hand design) can work from the same file.

## 4. Approval model

### Approval kinds

| Kind | Triggered by | Default risk |
|---|---|---|
| `stage_gate` | End of lifecycle stages 1–5, development plan | medium |
| `merge` | PR ready to merge to protected branch | medium |
| `capability_trust` | New/updated skill, plugin, MCP server, provider enablement | high |
| `sensitive_permission` | `canUseTool` escalation inside an agent session (for example a network call to an unlisted host, or writing outside the workspace) | high |
| `destructive_operation` | Deleting repos/branches/data, force operations | high |
| `budget_exceed` | Estimated or actual spend would exceed a budget | medium |
| `infrastructure_change` | IaC plan with changes | high |
| `production_deploy` | Release to production | high |

### Each approval records

`requested_action`, `reason` (why the factory is asking), `context` (run, step, links), `artefact refs @ SHA/hash`, `diff or plan summary`, `risk` (low/medium/high + automated notes, such as "touches auth code"), `decision` (approved / rejected / changes_requested), `decision_reason`, `approver`, `requested_at`, `decided_at`, `expires_at` (for time-bound grants such as production elevation).

### Rules

1. **Never auto-approve high-risk kinds.** Low-risk auto-approval rules (for example "merge docs-only PRs that pass CI") are themselves capabilities that need approval, and they are recorded on each use.
2. **Content binding:** if referenced artefacts change after the request, the approval is invalidated and re-requested.
3. **Single decision, full audit:** the decision writes an `AuditEvent` in the same transaction.
4. **Approvals happen only through the dashboard**, never by an agent, never through a chat message parsed by an agent.

### Approval process

```mermaid
sequenceDiagram
    autonumber
    participant Step as Workflow step / agent session
    participant Eng as Workflow engine
    participant Ap as Approvals service
    participant UI as Dashboard (operator)
    participant Au as Audit log

    Step->>Eng: reached gate (or canUseTool escalation)
    Eng->>Ap: create Approval(kind, action, reason, context, artefacts@SHA, risk)
    Ap->>Au: approval.requested
    Eng->>Eng: run → WaitingApproval (or session paused)
    Ap-->>UI: inbox item + notification
    UI->>Ap: open → diff / artefact / plan view
    alt artefacts changed since request
        Ap->>Ap: invalidate, re-request with new SHA
    end
    UI->>Ap: decide(approved / rejected / changes_requested, reason)
    Ap->>Au: approval.decided (approver, timestamp)
    Ap->>Eng: resume with decision
    alt approved
        Eng->>Step: continue
    else changes requested
        Eng->>Step: rework step with reviewer notes
    else rejected
        Eng->>Eng: fail run (reason recorded)
    end
```

Implementation notes (issue #8):

- `engine.approvals.decide` is the only way to end an approval step. It refuses any actor that is not `operator`, and `engine.runs.completeStep` refuses approval steps, so a worker or agent cannot report "approved".
- Content binding uses an injected `ArtefactResolver` that returns the current content hash of each bound artefact. A changed hash invalidates the approval and creates a replacement at the new content. With no resolver, or a missing file, a bound approval cannot be decided (fail closed). The check runs just before the decision transaction, so the step that acts on the artefact must re-verify the hash.
- API: `GET /approvals`, `GET /approvals/:id`, `POST /approvals`, `POST /approvals/:id/decision`. Every route answers 401 until operator auth (#9) and worker tokens (#10) provide an actor resolver.

Notifications: the MVP uses dashboard badges plus browser notifications. Phase 6 adds email or push.
