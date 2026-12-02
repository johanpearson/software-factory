# Spike: DBOS Transact vs. our own workflow engine

**Date:** 2026-12-02 · **Phase:** 1a · **Required by:** [ADR 0002](../decisions/0002-typescript-stack.md) · **Script:** [`spikes/dbos/spike.mjs`](../../spikes/dbos/spike.mjs)

**Setup:** `@dbos-inc/dbos-sdk` 5.7.0 (MIT), Postgres 17 (local Compose), Node 24.

**Test workflow:** `draft` step → `DBOS.recv("decision", 7 days)` → `finalize` step, the same shape as a lifecycle stage with an approval gate.

## Tests

| # | Scenario | Result |
|---|---|---|
| T1 | Process crashes while the workflow waits for a decision. The decision is sent with `DBOSClient` while **no** DBOS process runs. The process is relaunched with the same version | ✅ Recovered and completed: `SUCCESS`, output `finalized:approved`, steps `draft → recv → finalize`. The message was persisted and delivered after restart |
| T2 | Same, but relaunched with `applicationVersion` `v2` | ❌ **Not recovered.** Stayed `PENDING` with `appVersion=v1`, and the sent decision was unused. It completed only after relaunching as `v1` |

DBOS docs (read 2026-12-02) add:

- Recovery only resumes workflows whose version matches the running application. The default version is **a hash of the workflow source code**.
- Waiting workflows stay in memory unless suspended. Suspension and auto-upgrade need the paid DBOS Enterprise package.
- Workflow code must be deterministic. Changes to in-flight workflows need `DBOS.patch`.

## Comparison for our workload

The factory's workflows are few and coarse: about one run per lifecycle stage, with steps that take minutes (agent sessions) and approvals that wait for hours or days.

| Concern | DBOS | Own engine (state machine on Postgres + pg-boss) |
|---|---|---|
| Crash recovery, exactly-once steps | Built in, well tested (T1) | Must be built and tested: transitions as DB transactions, idempotent job keys |
| Approvals pending for days across code changes | **Risky** (T2): every workflow-code change needs explicit version pinning and `DBOS.patch` discipline, or pending runs are stranded | Runs store their current step as data; a code change affects the next transition only. Incompatible changes create a new definition version; old runs keep theirs |
| Who writes workflow code | Agents and the operator, so they must respect replay determinism (no `Date.now()`, I/O, or randomness outside steps). Mistakes appear only at recovery | Definitions are **data** (steps + transitions): validated by a schema, rendered by the dashboard, no determinism rules |
| Dashboard and audit model | State lives in the `dbos` schema. We would still keep our own run/step/approval tables for the UI and audit, which duplicates state | Run, step and approval tables **are** the UI and audit model |
| Remote worker (WSL, pulls over HTTP) | No help: DBOS runs steps in its own process. Job leasing is ours either way | Same |
| Timers, retries, concurrency | Built in | pg-boss: delayed jobs, retries with backoff, singleton keys, expiry |
| Amount of our code | Less engine code, plus a versioning discipline to follow forever | A few hundred lines of engine with thorough tests |

## Recommendation

**Build our own engine, as ADR 0002 planned.** Workflow definitions are **data**: typed step graphs validated by Zod, with versions. A small reducer executes them, and pg-boss provides dispatch, timers and retries.

**Why:**

- The decisive factor is T2. In the factory, pending approvals that span code changes are the normal case, not an edge case. DBOS's default behaviour strands them, and its fix (patching discipline in deterministic code) is easy for agents to get wrong.
- Our run tables are needed for the dashboard and audit anyway.

**What we give up:** battle-tested recovery semantics. Mitigation: the engine's crash and retry paths get explicit tests (kill-and-restart scenarios, duplicate job delivery, lease expiry) before Stage 1 runs on it.

**Revisit DBOS if:** workflows become fine-grained or high-volume, or the engine's recovery code grows beyond what is easy to test.
