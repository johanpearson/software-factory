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
| `POST /worker/lease` `{ waitSeconds }` | Long-poll, at most 25 s. Returns `{ job }`; `job` is `null` if nothing was queued, quiet hours are on, or the concurrency limit is reached. |
| `POST /worker/jobs/:stepRunId/heartbeat` | Extends the lease. The reply says `cancelRequested` when the operator cancelled the run. |
| `POST /worker/jobs/:stepRunId/events` | Appends up to 100 events to the run log. Event kinds are listed in `packages/contracts/src/worker.ts`. |
| `POST /worker/jobs/:stepRunId/approvals` | Asks the operator to allow a tool the session's profile does not pre-approve. Returns `201` with `{ approvalId, status: "pending" }`. |
| `GET /worker/jobs/:stepRunId/approvals/:approvalId` | Reads the answer: `pending`, `approved`, `rejected`, `expired` or `cancelled`. |
| `POST /worker/jobs/:stepRunId/complete` | Ends the attempt: `completed` with an outcome and the artefacts it committed (repo, path, commit SHA, content hash), `failed` (retryable or not), `cancelled`, or `paused`. |

A lease lasts 60 s from the last heartbeat. Heartbeat at least every 20 s.

## Concurrency and quiet hours

The operator sets both on the dashboard's Settings page (`GET` and `POST /settings/worker`, operator only). The API applies them when it hands out a job, so a change takes effect at the next lease request without restarting the worker:

- **Concurrency** (1 or 2, default 1) is the most jobs that may hold a lease at once, across all workers.
- **Quiet hours** are a daily window, in a named time zone, in which no job starts. A window whose end is before its start runs past midnight. Jobs already running finish.

Every lease locks the settings row, so two requests at once cannot both take the last slot. Merge steps count like agent steps.

## Usage

Post one `usage` event per agent session. Its data must match `UsageReport` in `packages/contracts/src/worker.ts`; a malformed one gets `400` and the batch is dropped. The API stores a `usage_record` in the same transaction as the event. Subscription sessions carry a notional cost only; `billed_cost` stays null.

## Tool approvals

The worker only asks and reads. Only an operator session can decide, so a worker token gets `403` on the approvals routes. The request is a `sensitive_permission` approval tied to the run, and it expires after 30 minutes. It is cancelled when the step ends for any reason.

## Usage limits

When the Pro plan's limit stops a session, finish the job with `{ status: "paused", reason, resumeAt? }`. The engine marks the attempt `paused` and queues a new one for `resumeAt`, clamped to between 1 minute and 7 days (30 minutes if absent). A pause does not use up the step's retries.

## What the worker does with a job

`pnpm --filter @factory/worker start` keeps two lease requests open, so it can run as many jobs as the concurrency setting allows. Jobs of the same run take turns, because they share the run's worktree; a waiting job keeps heartbeating and holds its slot. For each job it:

1. Parse the leased step and look up the role's tool profile, model and prompt (`ai/roles/<role>.yaml`, loaded and validated at worker start). Run the session on the lease's `execution`: the runtime profile and model the API chose when it leased the step, from the step's `model` if it sets one, otherwise the role's (#203). The `step.leased` event on the run page records the choice. A lease with `execution: null` (the API has no route for the role) or a profile the worker does not run fails without a retry. A lease with no `execution` at all comes from an API older than the worker; it fails with a retry, and restarting the API fixes it. An unknown role fails the job without a retry.

   `ai/models.yaml` lists the models each runtime profile may use. The API and the worker both load it with the roles (`loadAiConfig` in `@factory/ai-gateway`) and refuse to start if a role names another model. `pnpm dev` restarts the API when a file under `ai/` changes, so a role's new model applies from the next lease. The API also refuses a workflow file whose step names one, naming the file and the field.
2. Create or reuse the run's git worktree on `factory/run-<runId>` under `FACTORY_WORKSPACES_DIR`.
3. Start an Agent SDK session in it, with the profile's tools, the sandbox and the read-deny list.
4. Heartbeat every third of the lease time, send events in batches, and ask the operator when the session wants a tool the profile does not pre-approve.
5. Report `completed`, `failed`, `cancelled` or `paused`, and stop without reporting if the API says the lease is lost.

For a step with more than one outcome, the agent must end its last message with `OUTCOME: <name>`. A missing or unknown name fails the job without a retry.

| Variable | Meaning |
|---|---|
| `FACTORY_API_URL` | API base URL. Default `http://localhost:4000`. |
| `FACTORY_WORKER_TOKEN` | Token from enrolment. Required. |
| `FACTORY_REPO_DIR` | Absolute path of the product repository checkout. Required. |
| `FACTORY_WORKSPACES_DIR` | Absolute path for worktrees. Default `~/factory/workspaces`. |

## What happens when things go wrong

- **No heartbeat in time.** The API ends the lease and fails the attempt as retryable. The step's retry policy then decides: a new attempt is queued, or the run fails. A late result from the old holder gets `409 lease_lost` and changes nothing.
- **Revoked token.** `POST /workers/:id/revoke` blocks the token at once and requeues the worker's steps the same way.
- **Deadline reached.** The step fails under its retry policy. The next heartbeat gets `409 lease_lost`.
- **Run cancelled.** A queued step is withdrawn. A running step stays until the worker sees `cancelRequested` and reports `cancelled`, or the step's deadline passes.

## Audit

Each lease grant, result, expiry, enrolment and revocation writes an `audit_event`. Heartbeats and event batches do not; they only touch the lease row or append to `run_event`.
