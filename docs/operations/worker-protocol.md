# Worker protocol

How a worker gets jobs from the API. The worker only makes outbound HTTP calls; nothing listens on the worker host. Design background: [02 §3](../phase-0/02-architecture.md#3-execution-model).

## Enrol a worker

1. The operator creates a one-time code: `POST /workers/enrolment-codes` (operator session). The code expires after 15 minutes and works once.
2. The worker exchanges it: `POST /worker/enrol` with `{ code, name, capabilities }`. The response holds `workerId` and `token`.
3. Store the token in the worker's own environment. The API keeps only its SHA-256 hash, so a lost token means a new enrolment.

Send the token on every later call as `Authorization: Bearer <token>`.

## Run a job

| Call | Purpose |
|---|---|
| `POST /worker/lease` `{ waitSeconds }` | Long-poll, at most 25 s. Returns `{ job }`; `job` is `null` if nothing was queued. |
| `POST /worker/jobs/:stepRunId/heartbeat` | Extends the lease. The reply says `cancelRequested` when the operator cancelled the run. |
| `POST /worker/jobs/:stepRunId/events` | Appends up to 100 events to the run log. Event kinds are listed in `packages/contracts/src/worker.ts`. |
| `POST /worker/jobs/:stepRunId/complete` | Ends the attempt: `completed` with an outcome, `failed` (retryable or not), or `cancelled`. |

A lease lasts 60 s from the last heartbeat. Heartbeat at least every 20 s.

## What happens when things go wrong

- **No heartbeat in time.** The API ends the lease and fails the attempt as retryable. The step's retry policy then decides: a new attempt is queued, or the run fails. A late result from the old holder gets `409 lease_lost` and changes nothing.
- **Revoked token.** `POST /workers/:id/revoke` blocks the token at once and requeues the worker's steps the same way.
- **Deadline reached.** The step fails under its retry policy. The next heartbeat gets `409 lease_lost`.
- **Run cancelled.** A queued step is withdrawn. A running step stays until the worker sees `cancelRequested` and reports `cancelled`, or the step's deadline passes.

## Audit

Each lease grant, result, expiry, enrolment and revocation writes an `audit_event`. Heartbeats and event batches do not; they only touch the lease row or append to `run_event`.
