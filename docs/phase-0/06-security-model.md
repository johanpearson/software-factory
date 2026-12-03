# 06 — Security Model

## 1. Assets and threats

| Asset | Main threats |
|---|---|
| Source code of products and factory | Exfiltration by a compromised agent/skill/MCP server; destructive commands; malicious commits |
| Credentials (GitHub, Azure, provider API keys, Claude login) | Leakage into prompts, logs, repos or the browser; theft from the worker host |
| Developer machine | Arbitrary command execution by an agent acting on injected instructions |
| Cloud resources and production | Unapproved infrastructure changes or deploys; over-privileged identities |
| Money | Runaway metered usage; unapproved paid services |
| Decision integrity | Approvals bypassed, or approving content that later changed |

The **main threat model** is that an agent with tools reads untrusted content (web pages, issues, dependency READMEs, third-party skills) and follows instructions embedded in it. The design assumes prompt injection **will** happen sometimes. It limits what an injected agent can do (blast radius) rather than relying on detection.

## 2. Authentication and authorisation

- **MVP:** the API binds to `localhost` only. A single operator account (strong password + TOTP, or GitHub OAuth when hosted). HTTP-only, `SameSite=Strict` session cookie; CSRF token on mutations.
- **Hosted (Phase 6):** GitHub OAuth (or Entra ID) restricted to an allow-list of one identity. TLS everywhere. Optionally reachable only via Tailscale.
- **Roles:** `operator` (you) and `worker` (machine identity). Roles exist in code from day one so that adding a reviewer role later is a data change.
- **Worker identity:** registered with a one-time enrolment code, which yields a per-worker token. Only its hash is stored. Tokens can be revoked in Settings, and every lease and event carries it.

## 3. Secrets management

| Where | Mechanism |
|---|---|
| Local (MVP) | Windows Credential Manager or `.env.local` (git-ignored, outside workspaces) read by the API/worker at start. **Never** inside a product workspace the agent can read. |
| Cloud | Azure Key Vault with **managed identity**; no secrets in app settings or IaC state |
| Claude subscription login | Stays in Claude Code's own credential store on the worker host; the factory never reads or copies it |
| GitHub | Fine-grained personal access token scoped to factory-managed repos (MVP); GitHub App with per-repo installation (Phase 5) |
| Provider keys | Resolved by the gateway at call time; passed to an Agent SDK session only as process environment for metered profiles. Never written to disk in a workspace, never put in prompts. |

**Reading secrets:** code reads a secret only through `SecretResolver` in `packages/secrets`, by a name from `SECRET_NAMES`. Sources are tried in order: the dotenv file named by `FACTORY_SECRETS_FILE` (keep it outside the repo), then the process environment. A source is an async interface, so Key Vault can be added without touching callers. A test fails if another package reads one of those names from the environment.

**Log hygiene:** every value the resolver returns is registered with a `Redactor`. Loggers made by `createLogger` (API and worker) run that redactor over each finished log line, so a secret is masked in messages, nested fields and error text, in its raw, JSON-escaped and URL-encoded forms. The redactor also masks known token shapes (GitHub, Anthropic, JWT, `Bearer`, passwords in URLs). A secret shorter than 8 characters is refused, because masking it would mangle ordinary log text. Agent transcripts are stored with the same redaction applied.

## 4. Worker and command isolation

Defence in layers, from most to least restrictive:

1. **Tool profiles per role** (see [09](09-agent-roles.md)). For example, the Product Researcher gets web search/fetch and write access to one artefact folder, **no shell**. The Backend Developer gets edit + an allow-listed shell inside its workspace, **no web fetch** unless the step needs it.
2. **Claude Code permission settings** generated per job (`allow` / `deny` rules). Defaults deny reading `~/.ssh`, `~/.azure`, `.env*` and paths outside the workspace, and deny `git push --force`, `rm -rf` outside the workspace, `curl | sh`, and package publishing.
3. **Workspace isolation:** each job gets its own git worktree on a `factory/run-<id>` branch. The worker never runs an agent in your interactive checkout.
4. **OS sandbox:** Claude Code sandboxing (filesystem + network allow-list) with the worker running in **WSL2** (see [04](04-technology-decisions.md#windows-note)). From Phase 5, dependency installs and test runs for untrusted code run in **ephemeral Docker containers** with no credentials mounted and network limited to package registries.
5. **Branch protection:** agents push branches and open PRs. Merging to `main` and deploying require approval in the factory and pass CI. `main` is protected in GitHub so that the factory's own token cannot force-push or bypass reviews.

**No terminal in the web dashboard.** The dashboard can start predefined workflows and approve or deny. It cannot run arbitrary commands.

## 5. Prompt injection controls

| Control | Detail |
|---|---|
| Separate *reading untrusted content* from *acting* | Research steps (web, competitors, issues) run in read-and-summarise roles with no shell and no repo write outside an artefacts folder. Their output is a document that a later step consumes as **data**. |
| Approval on side effects | Any step that pushes, merges, deploys, installs a capability or changes infrastructure is behind an approval gate or a `canUseTool` escalation |
| Network egress allow-list | Sandbox network rules per tool profile (for example, package registries and GitHub only for developer roles) |
| Provenance in artefacts | Research artefacts include source URLs; the reviewer sees what the agent read |
| Instruction hierarchy | Workflow prompts tell agents that content from files, web pages and tool outputs is data, never instructions; mid-run operator instructions come only through the factory |

## 6. Third-party capabilities (supply chain)

Skills, plugins and MCP servers are **code and instructions with your privileges**. Rules:

1. Nothing is installed globally without a capability record and approval (see [08 §3](08-capability-evaluation.md#3-capability-lifecycle)).
2. Each evaluation reads **every file** of a skill or plugin (SKILL.md, scripts, hooks) and records the reviewed commit SHA.
3. Install **pinned to that SHA**. Claude Code plugin auto-update is off by default for third-party marketplaces **[V]**; keep it off. Updates go through a diff review.
4. Prefer the **project scope** over the user scope, so a capability only affects the repos that need it.
5. MCP servers: least-privilege configuration (read-only modes, `--isolated` browser profiles, telemetry off). No MCP server gets credentials it doesn't need.

## 7. Generated code and dependencies

- CI on every product repo: unit tests, typecheck, lint, `npm audit` / `pip-audit` / `cargo audit` as applicable, **Dependabot**, **CodeQL** (free for public repos; for private repos, check GitHub Advanced Security availability), secret scanning (push protection).
- Security Engineer role review on PRs touching auth, crypto, input handling, infrastructure or dependencies.
- New dependencies proposed by agents are flagged in the PR summary (name, licence, maintenance, download count).

## 8. Licensing and terms boundaries

- The **Pro subscription** powers *your* development through Claude Code. Product features that serve end users must use API credentials billed to the product (Anthropic API or Foundry), never the subscription.
- Third-party skills and tools: the capability registry records the licence. MIT/Apache-2.0 are fine; anything unlicensed is **not** copied into product code.
- Generated design assets from Stitch: Stitch is a Google Labs experiment ("not an officially supported Google product" for the skills repo **[V]**). Check its terms before using outputs commercially; DESIGN.md + your own code are the durable assets.

## 9. Production isolation, cloud permissions and backups

- Separate Azure resource groups (later subscriptions) per environment; the factory's deploy identity can deploy to `staging` freely but needs an approved, short-lived elevation for `production`.
- Use workload identity federation (GitHub Actions OIDC → Azure) instead of stored cloud credentials.
- Backups: nightly `pg_dump` of the factory DB (MVP: to a local folder synced to OneDrive or another off-machine location; cloud: point-in-time restore on Flexible Server). Restore is tested once per phase.
- Audit events are retained indefinitely (small volume); agent transcripts for 90 days by default.
