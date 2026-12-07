# Phase 1b exit demo

Record of the runs that close Phase 1b (issue #54). Each run had a researcher agent assess an idea on the Pro subscription. The assessment was committed to the incubator repo, and the operator decided it in the dashboard. A fourth run repeats the kill test from [Phase 1a](phase-1a-demo.md) on the final code.

Run on 2026-12-07. Database times below are UTC. The dashboard shows local time, which is one hour later. ADR 0004 and the Phase 0 plan ([11 §1](../phase-0/11-mvp-and-roadmap.md#1-mvp-definition)) define the exit criteria.

The three ideas were made up for this test ("Photo date renamer", "Pocket weather poet", "Meeting cost clock"). The operator's real idea waits until the flow stops changing.

## What the demo proves

| Exit criterion | Result |
|---|---|
| Acceptance 1: capture an idea, run the researched assessment on the Pro subscription, see it as markdown in the incubator repo, approve it, with the approval referencing the commit SHA | Yes. Run `75b413bd` committed `ideas/3d057a82-…/opportunity-assessment.md` to `johanpearson/factory-incubator` at commit `6626c14f`. The approval is bound to that SHA and the content hash `sha256:957c04bd…`. The operator approved it, and the idea became `accepted`. |
| Acceptance 3: the dashboard shows each session's role, model, tokens and notional cost | Yes. See the usage page below. Finding the right model took two fixes; see [Which model ran](#which-model-ran). |
| Acceptance 4: kill the worker mid-run; the job is retried with state intact | Yes. See the kill test below. |
| Acceptance 5: no API key variable in the worker environment, shown by the launcher and the startup guard | Yes. `pnpm run doctor` reports "no billing-override variables". The launcher refuses `ANTHROPIC_API_KEY` with a message naming the variable, and the worker's own guard has 11 passing tests. |

## The three decisions

| Idea | Run | What the operator did | Result |
|---|---|---|---|
| Photo date renamer | `75b413bd` | Approved | Run `succeeded`. Idea `accepted`. The agent's verdict was `drop` with score 12. |
| Pocket weather poet | `3204551c` | Rejected | Run `rejected`, not `failed`. It does not appear under Recent failures. Verdict `park`, score 30. |
| Meeting cost clock | `1550ad8c` | Requested changes ("focus on the Slack integration risk"), then rejected the second attempt | The second attempt's message says it took a closer look at Slack: huddles have no official API and a new non-Marketplace app that reads history is limited to one request per minute. Run `rejected`. |

Every assessment opened a pull request in the incubator repo, and the approval card links to it.

The rejected runs are what #111 changed. Before it, a "no" ended the run as `failed` and the overview listed it as a failure. The run now has its own `rejected` status, and `$reject` is a workflow target next to `$succeed` and `$fail`. The change-request run is what #109 changed. The next attempt now receives the operator's reason and the path of the previous document, labelled as data.

## Which model ran

The role file says `model: sonnet`, and the usage page showed `claude-haiku-5-5` for most sessions. Each session now writes a `session_models` note on its run with the model it started on, the model the usage page recorded and the raw `modelUsage`. Four research sessions:

| Session | Started on | Haiku (helper) | Sonnet | Recorded |
|---|---|---|---|---|
| Photo date renamer | sonnet | 31.9k in, $0.024 | 24k cache read, 2k out, $0.057 | sonnet |
| Pocket weather poet | sonnet | 56.8k in, $0.047 | 28.5k cache read, 4k out, $0.087 | haiku (wrong) |
| Meeting cost clock, attempt 1 | sonnet | 45.2k in, $0.036 | 27.5k cache read, 3.4k out, $0.075 | haiku (wrong) |
| Meeting cost clock, attempt 2 | sonnet | 64.9k in, $0.049 | 49.4k cache read, 6k out, $0.135 | sonnet |

Findings:

- Every session started on Sonnet and Sonnet wrote the document. Haiku is a helper the SDK runs alongside it, probably to summarise fetched pages. It reads more tokens than Sonnet, but costs less.
- The usage page first took the first key of `modelUsage`, which was Haiku (#112 changed that to the model with the most tokens). Token count was still wrong, because the helper's reading outweighs the writer's output. It now records the model that cost the most (#116).
- The "Recorded" column shows what the page recorded at the time of the run. The sessions in the screenshot below were stored before #116, so they keep the old label.

## The kill test

`pnpm --filter @factory/api seed:demo agent-slow` starts a run whose agent first writes `/tmp/kill-test.txt`. That path is outside the worktree, so the session waits at an approval while the worker keeps its lease. Run `d7471b9b`:

| Time (UTC) | Event |
|---|---|
| 14:31:21 | Attempt 1 of `write` is leased. |
| 14:31:24 | The session asks to write `/tmp/kill-test.txt`. The step waits. |
| 14:31:30 | The worker is killed with `kill -9` in WSL. |
| 14:32:21 | The lease expires without a heartbeat. Attempt 1 is marked `failed` with "lease expired: the worker stopped heartbeating". The engine schedules attempt 2 after a 60 second delay. |
| 14:33:22 | The worker is restarted. Attempt 2 is leased. |
| 14:33:27 | The session asks again to write the file. |
| 14:35:12 | The operator approves the tool request. |
| 14:35:24 | Attempt 2 succeeds. The stage gate opens. |
| 14:35:53 | The operator approves the gate. The run succeeds. |

The events from `run.created` to `step.leased` for attempt 1 are unchanged after the retry. The log is append-only, so a retry adds events and never rewrites them.

## Screenshots

![The approval card for the Meeting cost clock assessment, with the agent's final message, the pull request link, the commit link and the assessment rendered below](phase-1b-demo/1-approval-card.png)

The approval card for the first attempt of the Meeting cost clock. The card shows the agent's final message, a link to the diff in the pull request, the artefact path and the commit SHA the approval is bound to, and then the document itself.

![The usage page with totals, by role, by workflow, by model and the session list](phase-1b-demo/2-usage.png)

The usage page after the three assessments. Each session has its role, model, tokens and notional cost. The cost is what the tokens would cost at list price. The Pro plan bills nothing per session. The model column in this screenshot is the one the page recorded before #116.

![Run detail for the Meeting cost clock after the change request, showing two attempts and two bound artefacts](phase-1b-demo/3-run-detail-after-changes.png)

Run detail after the change request. The step list shows `assess` twice and `acceptance` twice. The second `assess` message answers the operator's reason. Both commits are listed as artefacts, and the events below show the session start and tool calls.

## What the demo did not cover

- The rejected run has no screenshot. The database shows `status = rejected` for runs `3204551c` and `1550ad8c`, and a test checks that a rejected run is not listed as a failure.
- Approving an idea whose verdict is `drop` is allowed. The approval decides the idea, and the verdict is the agent's recommendation. The idea `3d057a82` is `accepted` with verdict `drop`. Whether the dashboard should warn about this is a Phase 2 question.
- On this machine two git-based worker tests (`publish-artefacts` and `worktree`) time out when `pnpm check` runs every package in parallel. They pass alone and in CI.
