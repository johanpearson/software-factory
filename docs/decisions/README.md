# Architecture Decision Records

Format: context → decision → consequences. An ADR is never edited after acceptance except to change its status; a new ADR supersedes it.

| ADR | Title | Status | Date |
|---|---|---|---|
| [0001](0001-agent-runtime-claude-agent-sdk.md) | Agent runtime: Claude Agent SDK on a local worker, signed in with Pro | Accepted | 2026-12-02 |
| [0002](0002-typescript-stack.md) | TypeScript stack: Vite + React, Fastify, Drizzle, PostgreSQL, pg-boss | Accepted | 2026-12-02 |
| [0003](0003-local-only-hosting-for-mvp.md) | Local-only hosting for the MVP | Accepted | 2026-12-02 |
| [0004](0004-walking-skeleton-roadmap.md) | Walking-skeleton roadmap | Accepted | 2026-12-02 |
| [0005](0005-engineering-toolkit.md) | Engineering toolkit: upstream pstack + a few adopted tools | Accepted | 2026-12-02 |
| [0006](0006-metered-providers-off-by-default.md) | Metered AI providers off by default, budget-gated | Superseded by 0014 | 2026-12-02 |
| [0007](0007-artefacts-in-git.md) | Lifecycle artefacts live in git; approvals bind to content | Accepted | 2026-12-02 |
| [0008](0008-worker-in-wsl2.md) | Execution worker runs in WSL2 | Accepted | 2026-12-02 |
| [0009](0009-own-workflow-engine-definitions-as-data.md) | Own workflow engine; definitions as data | Accepted | 2026-12-03 |
| [0010](0010-graduated-autonomy.md) | Graduated autonomy for approvals | Proposed | 2026-12-06 |
| [0011](0011-code-ratchet-gate.md) | Code ratchet: our own score with a ratchet in CI | Proposed | 2026-12-07 |
| [0012](0012-engine-facades.md) | The engine's public API is five facades | Proposed | 2026-12-08 |
| [0013](0013-code-ratchet-package.md) | The code ratchet is an npm package | Proposed | 2026-12-10 |
| [0014](0014-subscription-only.md) | Subscription only: no metered providers | Accepted | 2026-12-10 |
