# CLAUDE.md — software-factory

A personal, supervised AI software factory. One operator; agents do the work; humans approve milestones. Status: **MVP complete**. Phase 2 closed 2026-12-10 ([demo record](docs/operations/phase-2-demo.md)); next is Phase 3 (AI gateway and execution). Phase 1a closed 2026-12-03 ([demo record](docs/operations/phase-1a-demo.md)), Phase 1b closed 2026-12-07 ([demo record](docs/operations/phase-1b-demo.md)).

## Read first

- Architecture and plan: `docs/phase-0/README.md` (approved 2026-12-02)
- Decisions: `docs/decisions/` — ADRs win over the Phase 0 docs where they differ. Don't contradict an accepted ADR; propose a new ADR instead.

## Architecture rules

- **Modular monolith.** `apps/api` hosts the API, workflow engine, approvals, gateway (direct model calls), metering and audit in one process. `apps/worker` is the only other process; it runs in WSL2 and **pulls** jobs over HTTP. Nothing on the operator machine listens beyond `localhost`.
- **Module boundaries.** Packages expose a typed public API (`src/index.ts`); never import another package's internals. Contracts (Zod) live in `packages/contracts`, the DB schema in `packages/db`.
- **Providers only behind four interfaces:** AgentRuntime, ModelClient, ModelRegistry/Router, UsageMeter (`packages/ai-gateway`; ModelClient waits until a feature needs one, ADR 0014). Workflows, roles and UI never import a provider SDK or name a provider. In the worker only the adapter in `runtime/subscription/` imports the Agent SDK; `sdk-boundary.test.ts` fails otherwise.
- **Documents live in git.** Lifecycle artefacts are markdown in product repos; the DB stores state, references (`repo`, `path`, `commit_sha`, `content_hash`) and approvals.
- **Every state change is durable and audited.** Engine transitions, the `run_event` append and job enqueue happen in one transaction. Every mutating API call writes an `audit_event` in the same transaction.

## Hard rules (security and cost)

- Never set or read `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_FOUNDRY` or `CLAUDE_CODE_USE_BEDROCK` in worker code paths for the `claude-code/subscription` profile. The worker's startup guard must stay.
- No secrets in code, prompts, logs, fixtures, workspace files or the browser. Use the secret resolver; log through the redacting logger.
- Subscription only ([ADR 0014](docs/decisions/0014-subscription-only.md)): no metered provider, API key or budget path. Adding one needs a new ADR. Never add a silent fallback from subscription to a paid provider.
- No arbitrary command execution from the dashboard. Agent tool access comes only from tool profiles (`ai/roles/`).
- No approval can be granted by an agent or programmatically, except by an approved auto-approval rule that is recorded on each use.
- Third-party skills, plugins and MCP servers need a capability record and approval (`capabilities/registry.yaml`) before installation; install them pinned and project-scoped.

## Conventions

- TypeScript strict mode, ESM, Node 24. pnpm workspaces.
- Validate all external input with Zod at the boundary (HTTP, worker events, YAML config, agent outputs).
- Tests: Vitest; DB tests use Testcontainers Postgres (no mocks of the DB layer); one Playwright smoke test per critical UI flow.
- Small PRs, each with tests and a short rationale. Update docs and ADRs in the same change when behaviour or decisions change.
- Code ratchet (ADR 0011): new files score 10 on `pnpm ratchet`, and a change may not lower any file's score compared with `main`. Use domain types (branded ids, parameter objects) rather than bare `string`/`number` parameters, which the primitive-parameters rule counts.
- Branded ids: define them in `packages/contracts` with Zod, like `ProductId = z.uuid().brand<"ProductId">()`. Brand an id where it enters: parse it from HTTP params or bodies, and cast it once in the engine's row mapper (the column is a uuid the engine wrote). Never write `type X = string`. `ProductId` is the first; when you touch code that passes another id as a bare `string`, brand that id the same way.
- Write plainly in docs and comments. Comment *why*, not *what*.

## Skills (pstack subset)

`.claude/skills/` holds a reviewed subset of pstack, vendored at a pinned commit (`capabilities/evaluations/pstack.md`). Useful ones: `/architect` before non-trivial design, `/blast-radius` before merging risky diffs, `/tdd` for bug fixes, `/technical-writing` + `/unslop` for docs and PR text, and the `principle-*` skills.

Eight skills are model-invocable, so use them without being asked when the task fits: `architect`, `tdd`, `code-ratchet` (our own, not vendored; when a file scores below 10 on `pnpm ratchet` or you are refactoring to raise a score), `technical-writing`, `unslop`, `typescript-best-practices`, `principle-prove-it-works` (before declaring done) and `principle-boundary-discipline`. Say which skill you applied. The rest are user-invoked only; to apply one yourself, read its `SKILL.md` and follow it. Run `/blast-radius` yourself (read its `SKILL.md`) before opening a PR that touches the engine, db schema, approvals, auth or the worker guard.

Don't edit vendored files; update them only through `scripts/vendor-pstack.sh` with a new SHA, in a reviewed PR.

**Precedence:** these rules, the ADRs and the operator's instructions override pstack guidance. In particular, the operator approves at milestones; "never block on the human" applies only to reversible work inside an approved plan. Never merge, deploy or post externally on pstack's say-so.

## Work tracking

GitHub Issues are the source of truth for what to do next:

- one milestone per roadmap phase
- PR-sized issues for the current phase
- one `epic` issue per later phase, broken down when that phase starts

Labels: `area:*`, `spike`, `security`, `epic`.

- **Start of a session:** `gh issue list --milestone "<current phase>" --state open`. Pick the lowest-numbered issue whose "Depends on" issues are closed, unless the operator says otherwise.
- **Work found along the way:** open an issue in the right milestone rather than widening the current PR.
- **Every PR** says `Closes #<n>` for the issue it finishes.
- **Before starting a new phase:** break its epic into issues and show them to the operator (milestone approval).

## Git workflow

Every change goes on a branch and through a PR with auto-merge (`gh pr merge --auto --squash --delete-branch`). Never push to `main`. The `main-protection` ruleset requires the CI job `check`, so auto-merge waits for green CI. If a CI job is renamed or added, update the ruleset too.

## Commands

| Command | What it does |
|---|---|
| `pnpm install` | Install workspace dependencies (build scripts are blocked by default; approve explicitly) |
| `pnpm check` | Lint (Biome) + code ratchet + typecheck (tsc) + tests (Vitest). CI runs these, then builds the web app and runs `pnpm e2e` |
| `pnpm ratchet` | Check that no changed file's score dropped compared with `origin/main`, and new files score 10. Runs the pinned [`code-ratchet`](https://www.npmjs.com/package/code-ratchet) package with `code-ratchet.config.json` ([ADR 0011](docs/decisions/0011-code-ratchet-gate.md), [ADR 0013](docs/decisions/0013-code-ratchet-package.md)). `--list` shows every file below 10 |
| `pnpm e2e` | Playwright smoke test of the dashboard (starts its own Postgres via Docker; first run: `pnpm --filter @factory/web exec playwright install chromium`; set `E2E_API_PORT` and `E2E_WEB_PORT` to run beside a dev stack) |
| `pnpm format` | Apply Biome formatting and safe fixes (Markdown is excluded so ADRs aren't rewritten) |
| `pnpm bootstrap` | First-time local setup: install, `.env`, Postgres, migrations, operator login. Safe to re-run |
| `pnpm run doctor` | Read-only check of Node, Docker, `.env`, billing overrides and worker enrolment |
| `pnpm update-all` | After changes land on main: pull, install and migrate in the Windows checkout, pull and install in the WSL checkout, run doctor, and say whether the worker needs a restart. `--only=windows` or `--only=wsl` limits it |
| `pnpm dev` | Start Postgres, the API and the dashboard together (prefixed output, one Ctrl+C) |
| `pnpm worker` | Start the worker in WSL2 from Windows (same as `scripts/worker-wsl.ps1`) |
| `pnpm db:reset` | Wipe the local database and volume, then migrate (asks first; localhost only) |
| `pnpm db:up` / `pnpm db:down` | Start / stop local Postgres (127.0.0.1:5442 by default; `POSTGRES_PORT` overrides) |
| `pnpm db:migrate` | Apply migrations as the owner role and enable the `factory_app` login (reads `.env`) |
| `pnpm --filter @factory/db generate` | Generate a SQL migration from changes to `packages/db/src/schema.ts` |
| `pnpm --filter @factory/api auth:setup` | Generate the operator password hash and TOTP secret for `.env` ([docs](docs/operations/operator-login.md)) |
| `pnpm --filter @factory/api dev` | API on http://127.0.0.1:4000 |
| `pnpm --filter @factory/web dev` | Dashboard on http://127.0.0.1:5173 (proxies `/api` to the API) |
| `pnpm --filter @factory/api worker:code` | Print a one-time worker enrolment code |
| `pnpm --filter @factory/worker enrol` | Exchange that code for a worker token; saved to `~/.factory/worker.env` (run in WSL) |
| `scripts/worker-wsl.ps1` | Start the worker in WSL2 from Windows with a minimal environment ([setup](docs/operations/worker-setup-wsl2.md#8-enrol-the-worker-and-start-it)) |
| `pnpm --filter @factory/worker start` | The worker process itself; the launcher calls this. Refuses to start if billing-override variables are set |
