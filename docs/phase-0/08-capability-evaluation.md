# 08 — Capability Evaluation and Registry

Verification legend: **[V]** checked against the official repository or docs on 2026-12-02; **[A]** from third-party reports or prior knowledge; re-check during the capability's formal evaluation.

Verdicts: **Adopt** (use now, after the standard review), **Trial** (time-boxed evaluation on a real task), **Hold** (not now; revisit on a trigger), **Reject**.

## 1. Summary

| Capability | Category | Verdict | Phase | One-line reason |
|---|---|---|---|---|
| **pstack** (upstream `cursor/plugins`, Claude Code build) | Engineering workflow skills | **Adopt** | 1 | Rigorous engineering workflows; the upstream repo now ships a Claude Code build, so third-party ports aren't needed |
| pstack third-party ports | — | **Reject** | — | Superseded by the upstream Claude Code build; unreviewed forks of instructions that run with your privileges |
| **Unslop** | Prose cleanup skill | **Adopt (via pstack)** | 1 | It is a pstack skill; many unrelated "unslop" skills exist, so don't install those |
| **Chrome DevTools MCP** | Browser debugging/perf MCP | **Adopt** | 4–5 | Official Google server; perf traces, network, console, Lighthouse; project-scoped |
| **Playwright** (test runner) | E2E testing | **Adopt** | 5 | Deterministic browser tests in CI; the standard |
| **Lighthouse CI** | Perf/a11y/SEO gate | **Adopt** | 5 | Free, scriptable quality gate in CI |
| **Google Stitch** + MCP + official skills | UI design generation | **Trial → Adopt for Stage 4** | 4 | Good design-to-code path via DESIGN.md; Labs product with quota and auth rough edges |
| **RTK** (Rust Token Killer) | Output compression hook | **Trial** | 1–3 | May stretch Pro limits; measure first, it rewrites your shell commands |
| **Context7** | Library docs MCP | **Trial** | 5 | Current library docs reduce hallucinated APIs; third-party service sees your queries |
| **Anthropic frontend-design skill** | UI code quality skill | **Trial** | 4 | Useful when UI is built in code without Stitch; overlaps Stitch's taste-design |
| **OpenSpec** | Spec format | **Hold** (borrow ideas) | — | Lightweight living-spec ideas fit the artefacts model; the factory lifecycle already covers its workflow |
| **Spec Kit** (GitHub) | Spec-driven toolkit | **Hold** | — | Overlaps factory Stages 2–6 and pstack; would be a second lifecycle |
| **BMAD Method** | Full agile persona methodology | **Hold** | — | Its personas and phase gates duplicate the factory's roles and lifecycle |
| **Superpowers** (obra) | Skills library | **Hold** | — | Heavy overlap with pstack (TDD, planning, subagent dev); run one, not both |
| **Ponytail** | "Write less code" ruleset | **Hold** | — | Same philosophy as pstack; competing behavioural rulesets conflict |
| **Playwright MCP** | Agent browser automation | **Hold** | — | Overlaps Chrome DevTools MCP for agent use; keep Playwright for tests |
| **MCP ecosystem (general)** | — | **Policy** | 1 | Case-by-case through the capability lifecycle; project scope; least privilege |

## 2. Detailed evaluations

### pstack

- **What:** Lauren Tan's ("poteto") engineering workflow pack, MIT-licensed, maintained in `cursor/plugins`. It aims for "less code of higher quality". **[V]**
- **Contents:** 35 skills (e.g. `poteto-mode` entry point, `architect`, `arena`, `swarm`, `interrogate`, `tdd`, `blast-radius`, `create-verification-skill`, `unslop`, `technical-writing`, `statechart`), 22 playbooks (investigation, bug fix, perf, feature, refactoring, prototype, multi-phase plan, autonomous run, opening a PR…), 2 subagents, 24 principles. **[V]**
- **Original vs. ports:** the original was built for Cursor. The upstream README now documents a **Claude Code install** of a generated copy (`/plugin marketplace add cursor/plugins` → `/plugin install pstack@cursor-plugins`), with auto-update off by default for third-party marketplaces. **[V]** Ten or more community ports exist (alexanderop, jgable, tedhn, dhritcu, smvlx, …); they predate or duplicate this and should not be used.
- **Fit:** covers the brief's engineering asks (architecture, verification, testing, code review, debugging, parallel work via `swarm`/`arena`, skills and subagents) for Stages 5–6, and for building the factory itself.
- **Risks:** a large instruction surface that changes your agent's behaviour globally; Cursor-only parts (the "benny" Slack automation pack) must be excluded; it may conflict with factory workflow prompts.
- **Plan:** review all files at a pinned commit, install at **project scope** in the factory repo first, use it to build Phase 1, then add it to product templates. Record which skills the factory's roles invoke explicitly.

### Unslop

pstack's `unslop` skill "removes AI tells" from writing **[V]**. Use it for Technical Writer output and release notes. The name is shared by several unrelated community skills (UI design, code diffs, specs) **[A]**; only the pstack one is approved.

### RTK (Rust Token Killer)

- **What:** a Rust CLI proxy that compresses command output before it reaches the model. Installed as a Claude Code `PreToolUse` hook that rewrites Bash commands (e.g. `git status` → `rtk git status`). It claims 60–90% token savings on common commands. **[A]** (self-reported)
- **Value here:** token savings stretch Pro's 5-hour and weekly limits, which is a real constraint.
- **Concerns:** command rewriting is invisible to the model; filtered output could hide the line that matters when debugging; on failure it saves full raw output to disk (possible sensitive data); there is a crate name collision with an unrelated `rtk` package; it does not affect Claude Code's built-in Read/Grep/Glob tools. **[A]**
- **Plan:** after Phase 1 has baseline usage numbers, trial on the worker only, for 2 weeks, installed from the official `rtk-ai/rtk` repo at a pinned version, and compare tokens per successful task. Adopt only if the saving is real and no debugging regressions appear.

### Google Stitch, Stitch MCP and official skills

- **What:** Google Labs AI UI design tool. MCP server at `https://stitch.googleapis.com/mcp`, auth by Stitch API key (`X-Goog-Api-Key`) or OAuth/Google Cloud. **[V]**
- **Skills** (`google-labs-code/stitch-skills`, 16 skills in 3 plugins) **[V]**:
  - **design:** `generate-design`, `manage-design-system`, `extract-design-md`, `code-to-design`, `extract-static-html`, `upload-to-stitch`
  - **build:** `react-components`, `react-native`, `react-vite-dashboard`, `shadcn-ui`, `remotion`
  - **utilities:** `design-md`, `enhance-prompt`, `site-md`, `stitch-loop`, `taste-design`

  The repo states it is "not an officially supported Google product".
- **Fit for UI/UX lifecycle:** strong. Prompt → screens → `DESIGN.md` design system → React components is the Stage 4 → 5 path ([07 §3](07-lifecycle-and-approvals.md#3-uiux-lifecycle-stage-4-in-detail)). `code-to-design` also lets the factory redesign existing UIs, starting with its own dashboard.
- **Concerns:**
  - Labs status: could change or be discontinued.
  - Free quota of uncertain size (reports vary between daily credits and about 350 generations/month). **[A]**
  - Developer-forum reports of generation calls rejecting API keys while management calls work. **[A]**
  - Commercial-use terms of outputs need checking.
- **Plan:** in Phase 4, install only `generate-design`, `enhance-prompt`, `design-md`, `manage-design-system`, `extract-design-md` and `react-components`, at project scope in product repos. First trial: redesign the factory's approvals inbox.

### Chrome DevTools MCP

- **What:** official `ChromeDevTools/chrome-devtools-mcp` server, which lets agents drive and inspect a live Chrome through Puppeteer. It provides performance traces with insights, network request analysis, screenshots, and console messages with source-mapped stacks. There is a Claude Code plugin install (`/plugin marketplace add ChromeDevTools/chrome-devtools-mcp`). **[V]** Third-party listings also mention Lighthouse audits, emulation and heap snapshots. **[A]**
- **Security notes:**
  - It exposes browser content to the agent.
  - Usage statistics are on by default (`--no-usage-statistics`).
  - Performance tools may send URLs to the CrUX API (`--no-performance-crux`).
  - `--slim` reduces the tool surface.

  **[V]**
- **Plan:** project scope only, with `--isolated` (a throwaway profile, never your personal Chrome with logged-in sessions), `--no-usage-statistics` and `--no-performance-crux`. Used by QA/Frontend roles in Stages 4–7 for responsive checks, perf profiling and debugging. Overlaps with Playwright MCP, so pick this one for agent browsing because of its DevTools depth.

### Playwright and Lighthouse

- **Playwright test runner:** the e2e standard. Tests are code in the product repo and run in CI. The agent writes them; CI runs them deterministically. **[A]**
- **Lighthouse CI:** runs in GitHub Actions with budgets for performance, accessibility (with axe-core checks in Playwright), SEO and best practices. **[A]**
- Both are free and open source. They are the deterministic counterpart to the agent-driven browser checks above.

### Context7

An MCP server (Upstash) that serves version-specific library documentation to agents **[A]**. It reduces hallucinated APIs for fast-moving libraries. Concerns: a third-party service sees which libraries you query; rate limits on the free tier. Trial in Phase 5 at project scope, when agents write code ([ADR 0014](../decisions/0014-subscription-only.md)); adopt if it measurably reduces fix-up iterations.

### Spec-driven frameworks: Spec Kit, OpenSpec, BMAD, Superpowers, Ponytail

All five are active, popular projects **[A]**. The issue is **overlap**, not quality:

- The factory **is** a phase-gated lifecycle with roles and artefacts (Stages 1–8). BMAD (personas + phase gates) and Spec Kit (`specify` → plan → tasks → implement) would add a second, competing lifecycle inside product repos.
- Superpowers and Ponytail are behavioural skill/rule libraries, like pstack. Stacking several rulesets produces conflicting instructions and burns context on every turn.
- **What to borrow:** OpenSpec's idea of *change proposals that merge into a living spec* fits the "documents in git" model well. The factory's `product.define` and `plan.create` workflows will write specs in that style (a `specs/` folder plus `changes/` proposals) without installing the tool.
- **Revisit trigger:** if pstack fails the trial, run a one-week bake-off of Superpowers vs. pstack on the same task set (pstack's `arena` skill is built for this kind of comparison).

### MCP ecosystem policy

- Prefer **official** servers from the vendor (GitHub, Microsoft, Google, Anthropic); avoid aggregator-listed forks.
- **Project-scoped** configuration in each repo's `.mcp.json`; nothing at user scope except what the factory itself needs.
- Read-only modes where available; tokens scoped per server.
- Every MCP server adds tool definitions to context. Budget them, and use Claude Code's tool search/deferred loading where available.

## 3. Capability lifecycle

```mermaid
stateDiagram-v2
    [*] --> Proposed: operator or factory proposes<br/>(name, source, why)
    Proposed --> UnderEvaluation: evaluation workflow starts
    state UnderEvaluation {
        [*] --> SourceReview: read every file at pinned SHA<br/>(skills, scripts, hooks, MCP code)
        SourceReview --> Assessment: licence · maintenance · permissions ·<br/>network egress · cost · overlap
        Assessment --> Sandboxed: install at project scope in a sandbox repo
        Sandboxed --> Trial: time-boxed use on a real task<br/>with metrics (tokens, success, regressions)
    }
    UnderEvaluation --> Rejected: fails review or trial
    UnderEvaluation --> AwaitingApproval: evaluation report written
    AwaitingApproval --> Approved: capability_trust approval<br/>(scope: global / project)
    AwaitingApproval --> Rejected
    Approved --> Installed: install pinned version via template/settings
    Installed --> UpdateProposed: new upstream version
    UpdateProposed --> UnderEvaluation: diff review of changes
    Installed --> Deprecated: superseded / unmaintained / incident
    Deprecated --> Removed
    Rejected --> [*]
    Removed --> [*]
```

## 4. Capability registry

The source of truth is `capabilities/registry.yaml`, synced to the DB for the dashboard. Evaluation reports live in `capabilities/evaluations/<name>.md`.

```yaml
- id: pstack
  name: pstack
  category: skills-pack            # skills-pack | skill | plugin | mcp-server | model | provider | dev-tool | integration
  kind: development-tool           # global-factory | project | ai-provider | development-tool | production-integration
  source: https://github.com/cursor/plugins/tree/main/pstack
  version: "<pinned commit sha>"
  license: MIT
  dependencies: [claude-code]
  compatibility: { claude_code: ">=2.1", os: [windows, wsl2, macos, linux] }
  install: "/plugin marketplace add cursor/plugins && /plugin install pstack@cursor-plugins"
  scope: project                   # project | user | worker
  permissions: [read-repo, edit-repo, run-shell-via-claude-code]
  network_egress: []
  security_notes: "Instruction pack; review all SKILL.md/playbooks; exclude Cursor-only benny pack."
  cost: none
  status: proposed                 # proposed | evaluating | approved | rejected | deprecated
  approval_id: null
  evaluation: capabilities/evaluations/pstack.md
```

The fields cover everything the brief lists (name, category, source, version, licence, dependencies, security considerations, compatibility, installation, permissions, cost, approval status). `kind` gives the distinction between global factory, project, AI provider, development tool and production integration capabilities.
