# software-factory

A personal, supervised AI software factory: idea → production for multiple products, with human approval gates.

**Status:** Phase 0 approved 2026-12-02 · Phase 1a (walking skeleton) closed 2026-12-03 · Phase 1b (Stage 1 workflow) closed 2026-12-07 · Phase 2 (product management MVP) next.

- Architecture and plan: [docs/phase-0/README.md](docs/phase-0/README.md)
- Decisions: [docs/decisions/](docs/decisions/README.md)
- Incubator repository setup: [docs/operations/incubator-repo.md](docs/operations/incubator-repo.md)
- Worker setup on Windows: [docs/operations/worker-setup-wsl2.md](docs/operations/worker-setup-wsl2.md)

## Quick start

Everything below assumes the one-time setup is done: [worker setup](docs/operations/worker-setup-wsl2.md), `.env` created from `.env.example`, and [operator login](docs/operations/operator-login.md) configured.

Open two PowerShell terminals in the Windows checkout.

**1. Database, API and dashboard**

```powershell
pnpm db:migrate                     # only after pulling, or use pnpm update-all below
pnpm dev                            # Postgres, API on http://127.0.0.1:4000, dashboard on http://127.0.0.1:5173
```

**2. Worker (needs the API running)**

```powershell
pnpm worker                         # starts the worker in WSL2
```

Stop each with Ctrl+C. `pnpm db:down` stops Postgres; the data stays. To run the API and the dashboard separately, use `pnpm --filter @factory/api dev` and `pnpm --filter @factory/web dev`.

**After changes land on main**, run one command. It updates both checkouts (the worker runs from its own copy inside WSL), applies migrations and tells you whether the worker needs a restart:

```powershell
git checkout main
pnpm update-all
```

The API and the dashboard reload themselves while `pnpm dev` is running. The worker does not, so restart it when the script says so. `pnpm update-all --only=wsl` updates just the worker's checkout.

**Useful extras**

| Need | Command |
|---|---|
| One-time worker enrolment code (new or replaced worker) | `pnpm --filter @factory/api worker:code`, then `pnpm --filter @factory/worker enrol --code <code> --repo <path>` in WSL |
| Fewer request lines in the API log | set `LOG_LEVEL=warn` in `.env` |
| Seed a demo run | `pnpm --filter @factory/api seed:demo` |
| All checks (lint, types, tests) | `pnpm check` |

Full command list: [CLAUDE.md](CLAUDE.md#commands).
