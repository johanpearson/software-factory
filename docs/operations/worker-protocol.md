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
| `POST /worker/jobs/:stepRunId/approvals` | Asks the operator to allow a tool the session's profile does not pre-approve. Returns `201` with `{ approvalId, status: "pending" }`. |
| `GET /worker/jobs/:stepRunId/approvals/:approvalId` | Reads the answer: `pending`, `approved`, `rejected`, `expired` or `cancelled`. |
| `POST /worker/jobs/:stepRunId/complete` | Ends the attempt: `completed` with an outcome, `failed` (retryable or not), `cancelled`, or `paused`. |

A lease lasts 60 s from the last heartbeat. Heartbeat at least every 20 s.

## Usage

Post one `usage` event per agent session. Its data must match `UsageReport` in `packages/contracts/src/worker.ts`; a malformed one gets `400` and the batch is dropped. The API stores a `usage_record` in the same transaction as the event. Subscription sessions carry a notional cost only; `billed_cost` stays null.

## Tool approvals

The worker only asks and reads. Only an operator session can decide, so a worker token gets `403` on the approvals routes. The request is a `sensitive_permission` approval tied to the run, and it expires after 30 minutes. It is cancelled when the step ends for any reason.

## Usage limits

When the Pro plan's limit stops a session, finish the job with `{ status: "paused", reason, resumeAt? }`. The engine marks the attempt `paused` and queues a new one for `resumeAt`, clamped to between 1 minute and 7 days (30 minutes if absent). A pause does not use up the step's retries.

## What happens when things go wrong

- **No heartbeat in time.** The API ends the lease and fails the attempt as retryable. The step's retry policy then decides: a new attempt is queued, or the run fails. A late result from the old holder gets `409 lease_lost` and changes nothing.
- **Revoked token.** `POST /workers/:id/revoke` blocks the token at once and requeues the worker's steps the same way.
- **Deadline reached.** The step fails under its retry policy. The next heartbeat gets `409 lease_lost`.
- **Run cancelled.** A queued step is withdrawn. A running step stays until the worker sees `cancelRequested` and reports `cancelled`, or the step's deadline passes.

## Audit

Each lease grant, result, expiry, enrolment and revocation writes an `audit_event`. Heartbeats and event batches do not; they only touch the lease row or append to `run_event`.
