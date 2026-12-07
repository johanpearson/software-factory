# Try the dashboard locally

Use this to click through the dashboard by hand. The automated version is `pnpm e2e`.

## Before you start

- Docker is running, and `.env` exists (copy `.env.example`).
- The `OPERATOR_PASSWORD_HASH` and `OPERATOR_TOTP_SECRET` lines are in `.env`. If not, follow [Operator login](operator-login.md#set-up) first. You need an authenticator app for the code.

## Start it

First time: run `pnpm bootstrap`. It does the `.env`, database and operator-login steps for you, then lists what is still manual. `pnpm run doctor` re-checks the setup at any time and changes nothing. The manual steps below stay valid if you prefer them.

Run each command in its own terminal, from the repository root.

1. `pnpm db:up`
2. `pnpm db:migrate`
3. `pnpm --filter @factory/api dev` — API on http://127.0.0.1:4000
4. `pnpm --filter @factory/web dev` — dashboard on http://127.0.0.1:5173

## Get something to look at

A fresh database has no runs. Run `pnpm --filter @factory/api seed:demo`. It starts one run that waits at an approval. You can run it again for another run.

## Click through

1. Open http://127.0.0.1:5173 and sign in with your password and the current 6-digit code. A code works once, so wait for the next one if you sign in twice in 30 seconds. You land on **Overview**: running agents, pending approvals, runs that failed in the last 7 days, and usage for the last 7 days. A banner appears while the subscription waits out a usage limit.
2. **Runs** lists `demo.approval v2` as `waiting_approval`. Open it to see the step timeline, events and artefacts. Finished runs have an **Archive** button, and **Show archived** brings them back; archiving hides a run and never deletes it.
3. **Approvals** shows the pending request. Click *Approve* with the reason empty: the page refuses. Type a reason and approve.
4. Go back to the run. It is `succeeded`, and the events include `approval.decided`.

5. **Usage** shows tokens and notional cost by role, workflow and model, and one row per agent session. The cost is what the tokens would cost at list price. Subscription sessions are not billed per token, so nothing is billed.

The page refreshes itself every 5 seconds. *Sign out* ends the session.

## Run the automated test beside your dev servers

`pnpm e2e` starts its own API, database and dashboard on ports 4000 and 5173. If your dev servers already use those ports, the test refuses to start. Give it other ports for that one run. In PowerShell:

```powershell
$env:E2E_API_PORT = "4100"; $env:E2E_WEB_PORT = "5273"; pnpm e2e
```

Any two free ports work. The variables last only for that PowerShell window, and nothing goes in `.env`. CI uses the defaults.

## Start over with an empty database

The audit and event tables are append-only, so you cannot delete demo data. To get a clean slate, run `pnpm db:reset`. It stops Postgres, deletes its Docker volume, starts it again and runs the migrations.

- It asks you to type `reset` first. `pnpm db:reset -- --yes` skips the question.
- It refuses to run unless `DATABASE_URL` points at `localhost`, `127.0.0.1` or `::1`.
- Everything is lost, including the worker enrolment. Run `pnpm --filter @factory/api worker:code` and then `pnpm --filter @factory/worker enrol` (in WSL) again.

## If something fails

| Symptom | Cause |
|---|---|
| "The API is not reachable." | The API is not running on port 4000, or it exited at startup. Read its terminal. |
| API exits with "OPERATOR_PASSWORD_HASH and OPERATOR_TOTP_SECRET are required" | Run `auth:setup` and copy both lines into `.env`. |
| "Wrong password or code." | The code is single-use and tied to your clock. Wait for a new code. |
| "Too many failed attempts." | Five failures lock login for 15 minutes. Restart the API to clear it. |
