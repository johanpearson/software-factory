# ADR 0012 — The engine's public API is five facades

**Status:** Proposed · **Date:** 2026-12-08 · Follows [ADR 0011](0011-code-health-gate.md); see issue #164

## Context

`WorkflowEngine` had about 34 public methods in one class. Every method was a one-line call into a module such as `start-run.ts` or `job-lease.ts`, so the class held no logic. It still scored 8.43 on `many-functions` (limit 30). Each route file in `apps/api` already used only one cluster of those methods.

## Decision

`WorkflowEngine` keeps `start()` and `stop()` and exposes five facades. Each facade is a small class in its own file and shares the one `EngineContext`.

| Facade | File | Methods |
|---|---|---|
| `engine.runs` | `runs-api.ts` | `registerDefinition`, `start`, `completeStep`, `failStep`, `acknowledgeCancel`, `cancel`, `archive`, `list`, `get`, `getArtefact` |
| `engine.approvals` | `approvals-api.ts` | `create`, `list`, `get`, `decide`, `requestTool`, `getTool` |
| `engine.ideas` | `ideas-api.ts` | `create`, `list`, `get`, `startAssessment` |
| `engine.workers` | `workers-api.ts` | `createEnrolmentCode`, `enrol`, `authenticate`, `list`, `revoke`, `leaseJob`, `heartbeat`, `recordEvents`, `finishJob`, `expireLeases` |
| `engine.usage` | `usage-api.ts` | `summary`, `overview` |

- `src/index.ts` stays the package's only public entry. Callers still hold one `engine` object.
- Redundant prefixes are dropped (`runs.start`, not `runs.startRun`). Behaviour does not change.
- The worker-facing commands that name a step and its worker (`heartbeat`, `recordEvents`, `finishJob`, `requestTool`, `getTool`) take one `StepHolder` (`{ stepRunId, workerId }`) instead of two positional strings. The internal modules already took that shape, and the health gate counts the positional strings as primitive obsession.
- The old flat methods are removed, with no deprecated aliases. Route files narrow the engine with `Pick<WorkflowEngine, "runs">` and so on.

## Consequences

- `engine.ts` is the constructor, the lifecycle and the deadline handler, and scores 10. Each facade file scores 10.
- Every caller changed at its call sites. Behaviour and tests are otherwise unchanged.
- A new engine command goes on the facade that owns its data. A facade that grows past about 15 methods should be split again.
- `getArtefact` sits on `runs` because artefacts are run outputs. `usage` is its own facade because `usage-routes` is its own consumer.
