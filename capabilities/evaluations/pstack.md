# Capability evaluation: pstack

| Field | Value |
|---|---|
| Source | https://github.com/cursor/plugins (`harness/pstack/claude-code/`) |
| Upstream version | pstack 0.15.50 |
| Reviewed commit | `2d63484fd8cfee92618c79d2131d5e53822cb40f` (2026-12-02) |
| Licence | MIT (copy in `.claude/vendor/pstack/LICENSE`) |
| Evaluated | 2026-12-02, per [ADR 0005](../../docs/decisions/0005-engineering-toolkit.md) |
| Verdict | **Approved, subset only, vendored at project scope** (36 of 61 skills) |

## What upstream ships for Claude Code

The "Claude Code build" is the Cursor skill set plus an adapter document. While it runs, the model maps Cursor tool names, model slugs and paths to Claude Code equivalents using that document. It is not a native port.

| Part | Size | Notes |
|---|---|---|
| 61 skills | ~3.7 MB | `statechart` alone is 498 files / 3.3 MB (TypeScript, TLA+, Lean test corpora) |
| 2 subagents | 3.5 KB | `poteto-agent` (model `claude-opus-5-5-xhigh-fast`, background), `comment-sicko` |
| `poteto-mode` scripts | ~150 KB | `bootstrap.ts` runs `bun install --frozen-lockfile` on first use; `watch-pr` polls GitHub via `gh`; `worktree-audit.sh` (read-only) |
| `docs/guide` | 2.4 MB | Images and guides |

## Review method

1. Read in full: both plugin manifests, both subagents, the adapter doc, `bootstrap.ts`, `package.json`, `worktree-audit.sh`, `show-me-your-work/scripts/log.sh`, and **every file in the vendored subset** (36 skills + `typescript-best-practices/references/patterns.md`).
2. Scanned all 148 markdown files for destructive commands, permission bypasses, merge/autonomy instructions, network installs, secrets and global configuration writes.
3. Checked that vendored files are byte-identical to the reviewed copies (`cmp`), apart from the flag removal described under "Model-invocable subset".

Not read line by line: `statechart` (excluded), `watch-pr` TypeScript (excluded with `poteto-mode`), and `docs/guide` (not vendored).

## Findings

| # | Finding | Where | Impact |
|---|---|---|---|
| F1 | "Just do it… Reversible work and external actions (team chat, ticket updates, kicking off evals) proceed without asking." | `poteto-mode/SKILL.md:78` | Conflicts with the factory approval model (external actions are gated) |
| F2 | Shipping playbook merges PRs itself (`gh pr merge --squash`) | `poteto-mode/playbooks/shipping.md` | Conflicts with merge approvals in factory workflows |
| F3 | `curl -fsSL https://tailscale.com/install.sh \| sudo sh` | `make-bot-ui/SKILL.md:91` | Pipe-to-root-shell install |
| F4 | `setup-pstack` writes `~/.claude/rules/pstack-models.md`, which Claude Code loads into **every** session on the machine | adapter doc | Global side effect outside the project |
| F5 | Default subagent model maps to `opus xhigh`; `arena`/`swarm`/`interrogate` fan out to several subagents | `poteto-agent.md`, adapter doc | Heavy consumption of Pro limits (no Max planned) |
| F6 | `bootstrap.ts` installs npm dependencies with bun at runtime; `devDependencies` pinned to `latest` (lockfile frozen) | `poteto-mode/scripts` | Runtime network install; requires bun |
| F7 | Cursor-specific paths remain (`~/.cursor/plugins`, `~/.cursor/projects` transcripts) | `poteto-agent.md`, `worktree-audit.sh`, `reflect` | Breaks or misbehaves in Claude Code |
| F8 | All reviewed skills are `disable-model-invocation: true`; no hooks, MCP servers or permission settings ship with the plugin | manifests, skill front-matter | Low passive risk: skills run only when invoked |
| F9 | `principle-never-block-on-the-human`: "Don't ask 'should I do X?' Do X" (keeps confirmation for irreversible actions) | principle skill | Partly conflicts with the operator's milestone approvals; resolved by the precedence rule in `CLAUDE.md` |

No credential access, telemetry or hidden network calls were found in the vendored subset.

## Decision

**Vendor a reviewed subset** into `.claude/skills/` with `scripts/vendor-pstack.sh`, rather than installing the plugin from the marketplace.

- **Why vendor:** the content is pinned and visible in the repo; updates arrive as reviewable diffs in a PR; nothing is installed at user scope; nothing runs at install time.
- **Included (36):** all 24 principles, plus `architect`, `blast-radius`, `correct`, `how`, `in-your-own-words`, `reframe`, `sharpen`, `tdd`, `technical-writing`, `typescript-best-practices`, `unslop`, `why`, and the adapter doc they link to.
- **Excluded for now:**

| Skill(s) | Reason |
|---|---|
| `poteto-mode` (+ playbooks, scripts, `poteto-agent`), `no-comments`, `comment-sicko`, `figure-it-out` | F1, F2, F5, F6, F7; `no-comments` and `figure-it-out` depend on `poteto-mode` |
| `arena`, `swarm`, `interrogate` | F5 (Pro capacity); revisit if metered budget or capacity allows |
| `setup-pstack` | F4 |
| `make-bot-ui`, `automate-me`, `ketchup`, `ketchup-video` | F3; Cursor Automations / Slack-specific |
| `statechart`, `create-/maintain-(formal-)verification-skill`, `benchmark-checklist`, `recall`, `reflect`, `show-me-your-work`, `teach`, `bro`, `poteto-help` | Not needed yet, Cursor-specific (F7), or large unreviewed code; evaluate individually on need |

## Model-invocable subset

Upstream ships every skill as user-invoked only (F8). That was a safety finding, not a workflow choice, and in practice it meant the practices in `CLAUDE.md` were applied only when the operator remembered to type `/name`. On 2026-12-03 the operator decided to let the model invoke a small subset itself. `scripts/vendor-pstack.sh` removes the one line `disable-model-invocation: true` from these skills and fails if the line is missing:

| Skill | Why it is safe and useful to auto-invoke |
|---|---|
| `architect` | Design before code on non-trivial work (`CLAUDE.md`) |
| `tdd` | Its own description limits it to bug fixes with a cheap test path |
| `technical-writing`, `unslop` | Docs, ADRs, PR and commit text |
| `typescript-best-practices` | Every change here is TypeScript |
| `principle-prove-it-works` | Verify against the real artefact before declaring done |
| `principle-boundary-discipline` | Matches the Zod-at-the-boundary rule |

Left user-invoked on purpose:

- `principle-never-block-on-the-human` (F9): it pushes against milestone approvals.
- `blast-radius`: runs real code and is costly; the operator runs it before risky merges.
- `correct`, `sharpen`, `reframe`, `in-your-own-words`, `how`, `why`: explicit slash commands.
- The other principles: situational, and each description in the skill list costs context in every session.

The only difference from the reviewed copies is the removed flag line (checked with `git diff`: seven one-line deletions). Skill bodies are unchanged. The `CLAUDE.md` precedence rule still applies: these rules, the ADRs and the operator override any skill.

## Known gaps in the vendored subset

- `blast-radius` and `architect` suggest running `arena` for large changes. `arena` is not vendored, so those steps are skipped.
- Skills tell the model to use `/pstack:<name>` names. Vendored skills are invoked as `/<name>` (for example `/tdd`).

## Re-evaluation triggers

- Upstream changes to vendored files (re-run the script with a new SHA, review the diff).
- A specific need for an excluded skill. The `poteto-mode` playbooks (bug fix, feature, investigation) are the most likely candidates once factory workflow prompts exist to reconcile them with.
