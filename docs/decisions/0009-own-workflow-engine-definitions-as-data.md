# ADR 0009 — Own workflow engine; definitions as data

**Status:** Accepted · **Date:** 2026-12-03 · Follows the DBOS spike that [ADR 0002](0002-typescript-stack.md) required

## Context

ADR 0002 chose our own workflow engine on Postgres, pending a one-day DBOS spike. The [spike](../spikes/2026-12-02-dbos-vs-own-engine.md) confirmed that choice. DBOS strands pending runs when workflow code changes, and our approvals routinely wait across code changes. [07 §1](../phase-0/07-lifecycle-and-approvals.md#1-workflow-engine) still described definitions as TypeScript code; the spike recommended data instead.

## Decision

- **Definitions are data.** Each one is a step graph validated by Zod (`packages/contracts`, `WorkflowDefinition`): steps, typed per step type, and transitions that match on the step's outcome. Conditions are declarative; there is no code in a definition. Registration rejects unknown targets, outcomes without a route and unreachable steps.
- **Versions are immutable.** A definition is stored as `(key, version, hash)`, where the hash covers the definition after defaults are applied. Re-registering the same content is a no-op; different content under an existing version is refused. A run references one definition row, so it is pinned to that version.
- **A pure reducer decides; an executor applies.** `decide(definition, runState, event)` has no I/O. The executor locks the run row, applies the decision, appends `run_event` rows, writes `audit_event` for commands with an actor, and enqueues jobs, all in **one transaction**. pg-boss sends through the transaction's connection (`db` option), so a rollback drops the job too.
- **pg-boss provides dispatch and timers, not retries.**
  - The `agent_task` queue holds work for the worker. A job's id is its step run's id, so a re-send is a no-op and cancel can find the job.
  - Step deadlines are delayed jobs on `step_deadline`.
  - Retries belong to the engine: each attempt is a new `step_run` row, delayed with exponential backoff.
- **Duplicate and late events change nothing.** An event that does not target the run's live step run is ignored and reported as `applied: false`.
- **Cancel is cooperative.** A queued step or a pending approval is cancelled at once, and its job or approval is withdrawn. A step a worker holds puts the run in `cancelling` until the worker acknowledges. The step's deadline is the backstop if it never does.
- **The owner role installs the pg-boss schema** during `pnpm db:migrate` and grants the app role DML and EXECUTE on it. The engine runs as `factory_app` and starts pg-boss with `migrate: false`.

## Consequences

- Recovery is ours to get right. The engine's tests cover crash and restart, timers that fire after a restart, duplicate delivery, retry exhaustion and a transition that fails part-way. They run against real Postgres as the app role.
- Agents can write definitions without replay-determinism rules, and the dashboard can render them.
- A pg-boss upgrade needs `pnpm db:migrate` before the API starts; the API refuses to start against an older queue schema.
- Run statuses gained `cancelling` and approval statuses gained `cancelled` (migration `0002`). `paused`, `retrying` and `waiting_external` from 07 are added when a step type needs them.
- Step types other than `agent_task` and `approval` are added as later phases need them.

## Addendum: artefacts and `bind` (issue #43)

An `agent_task` step may declare `produces` (artefact type and path glob). When such a step completes, the worker has committed those files and reports them: repo, path, commit SHA and content hash. The engine stores them as `artefact` rows with the run and step run, and fails the step, without a retry, if the report does not match the declared types.

An `approval` step may name that step in `bind`. When the run reaches the approval, the engine binds the exact artefacts the named step's latest successful attempt reported. If the content changes before the decision, the approval is invalidated and requested again (ADR 0007). A `bind` must name an `agent_task` step that declares `produces`; the definition is rejected otherwise.
