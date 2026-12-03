# Phase 1a exit demo

Record of the run that closes Phase 1a ([ADR 0004](../decisions/0004-walking-skeleton-roadmap.md), issue #14). It shows that an agent session in WSL2 on the Pro subscription produced a commit on a git branch, and that the run stopped at an approval the operator decided in the dashboard. It also shows that killing the worker mid-run does not lose state.

Run on 2026-12-03. Database times below are UTC. The dashboard shows local time, which is one hour later.

## What the demo proves

| Exit criterion | Result |
|---|---|
| An Agent SDK session runs in WSL on the subscription | Yes. The usage record has `billing_type = subscription`. No API key was set. |
| It produces an artefact in a git branch | Yes. Commit `c4e46e0` adds `docs/demo-brief.md` on `factory/run-f5cf20cd-61bf-4200-8f25-160d844b72e8`. The author is `Software Factory Agent`. |
| The run stops at an approval the operator decides in the dashboard | Yes. The stage gate "Approve the agent's demo brief" was approved by `operator`. |
| Killing the worker mid-run expires the lease and retries the job with state intact | Yes. See the kill test below. |

## Run the demo yourself

Prerequisites: the dashboard stack from [Try the dashboard locally](local-dashboard.md), and an enrolled worker from [Worker setup](worker-setup-wsl2.md#8-enrol-the-worker-and-start-it).

1. Start the worker with `.\scripts\worker-wsl.ps1`.
2. Run `pnpm --filter @factory/api seed:demo agent`.
3. Open the run link that the command prints.
4. Wait for the step `write` to succeed. The agent creates `docs/demo-brief.md` and commits it in the worktree for the run.
5. Open **Approvals**. Approve "Approve the agent's demo brief" with a reason.
6. Check the commit in WSL: `git -C ~/factory/repos/demo log factory/run-<run id> --stat`.

If the agent asks for a tool the profile does not pre-approve, a `sensitive_permission` request appears in the same inbox. Decide it before the step can continue.

## The kill test

`pnpm --filter @factory/api seed:demo agent-slow` starts a variant. Its agent first writes `/tmp/kill-test.txt`, which is outside the worktree. The profile does not pre-approve that write, so the session waits at an approval while the worker keeps its lease. That gives time to kill the worker.

Run `f5cf20cd-61bf-4200-8f25-160d844b72e8`:

| Time (UTC) | Event |
|---|---|
| 12:34:21 | Attempt 1 of `write` is leased. |
| 12:34:25 | The session asks to write `/tmp/kill-test.txt`. The step waits. |
| (operator) | The worker process is killed with `pkill -9`. |
| 12:36:09 | The lease expires without a heartbeat. Attempt 1 is marked `failed` with "lease expired: the worker stopped heartbeating". The engine schedules a retry, and the pending tool request is cancelled. |
| 12:38:31 | The operator restarts the worker. Attempt 2 is leased. |
| 12:40:12 | Attempt 2 succeeds after the operator approves the new tool request. |
| 12:46:19 | The operator approves the stage gate. The run succeeds. |

The run events from `run.created` to `step.leased` for attempt 1 are unchanged after the retry. `run_event` is append-only, so a retry adds events and never rewrites them.

## Screenshots

![The approvals inbox with the stage gate pending](phase-1a-demo/1-approvals-inbox.png)

The inbox before the decision. The request has a risk level, a reason, and a mandatory reason field for the decision.

![Run detail showing the failed first attempt, the successful second attempt and the agent result](phase-1a-demo/2-run-detail.png)

Run detail after the kill test. Attempt 1 is `failed` with the lease error. Attempt 2 is `succeeded` and shows the agent's final message. The review step is waiting for approval.

![The run list with the finished run](phase-1a-demo/3-runs.png)

The run list. The top row is the run from the kill test, now `succeeded`. The older rows are earlier attempts at the demo, covered below.

## What the demo found

Four problems came up. The first is fixed. The others are open and tracked as issues.

1. **Account connectors loaded into the session. Fixed.** The first agent run failed with `session exposes tools outside profile "develop"`. The extra tools were `mcp__claude_ai_Claude_Docs__*`. A subscription login brings the account's claude.ai connectors into every Agent SDK session, and `settingSources: []` does not stop that. The worker's init-tools check refused the session, which is what it is for. `buildSessionOptions` now sets `disableClaudeAiConnectors` and `strictMcpConfig`, with a unit test.
2. **A step can report success without producing its artefact.** In an earlier run (`1ca3ae33`) the agent started a `sleep` in the background and ended its session. The step reported `succeeded` with the reply "I'll continue once it finishes", and no file existed. The engine trusts the worker's outcome, and the worker trusts the agent's last message. A later change must verify the artefact before the step completes.
3. **The approval shows no artefact.** The inbox says "Artefacts: None" because the worker does not register the files an agent commits. The operator has to read the branch in git. Phase 1b needs this to bind `repo`, `path`, `commit_sha` and `content_hash` to the approval, as [ADR 0007](../decisions/0007-artefacts-in-git.md) describes.
4. **Compound shell commands need an approval.** The first successful run asked for permission because the agent wrote the file with a heredoc and chained `git add && git commit`. The `develop` profile pre-approves only plain `git add` and `git commit`. The demo instructions now ask for the Write tool and two separate git commands.

The sandbox also allowed a foreground `sleep` without asking, so a `sleep` cannot hold a session open for the kill test. A write outside the worktree can.

## Not covered

- The commit is made by the agent through its `Bash` tool. For document roles the worker should make the commit, so that a role without `Bash` can still produce a document. That is Phase 1b work.
- Only one worker was running. The test did not check what happens when two workers compete for a job.
- The tool approvals in the demo come from the profile's pre-approval list. They do not test the 30-minute expiry of an unanswered request.
