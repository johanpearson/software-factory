# 03 — AI Provider Strategy

Verification legend: **[V]** verified against official documentation on 2026-12-02 (see [sources](sources.md)); **[A]** assumption or third-party report, tracked in [12 §2](12-risks-assumptions-questions.md#2-assumptions).

## 1. Four kinds of AI execution

The brief asks to distinguish these execution types. They have different interfaces, costs and risks, so the gateway treats them as different things.

| Kind | Example | Has tools? | Long-running? | Where it runs | Billing |
|---|---|---|---|---|---|
| **Interactive coding agent** | You using Claude Code in VS Code | Yes (full) | Human-paced | Your IDE | Pro subscription |
| **Background agent (tool-enabled)** | Factory step "draft the PRD", "implement task 12" | Yes (scoped tool profile) | Minutes | Execution worker, via the Agent SDK | Subscription by default; metered if a metered runtime profile is chosen |
| **Direct model call** | "Summarise this run log", "classify this idea", structured extraction | No (or a small set of function tools) | Seconds | API process, via a model client | Always metered (Anthropic API, Foundry, OpenAI, Google) or free (local model) |
| **Lightweight utility** | Classification, titles, embeddings | No | Seconds | API process | Cheapest suitable model, or a local model |

**Key design point:** the *agent harness* is Claude Code in every agentic case. What changes is the *backend* behind it (subscription, Foundry, Anthropic API). We do not write our own agent loop for coding work.

## 2. Claude Pro strategy

### What the Pro subscription covers

- Claude Code in terminal and IDE is included in Pro, and usage is **shared** with Claude chat. **[V]**
- Limits: a **5-hour session limit and a weekly limit**. When you hit one, Claude Code may finish the step in progress (on Pro, at most once per weekly period). **[V]**
- **Agent SDK and `claude -p` usage draw from subscription limits** when signed in with your plan. **[V]** (Help centre, updated 2026-10-30)
- A previously announced change that would move Agent SDK / `claude -p` usage to a separate credit pool (announced for 2026-06-15) is **paused**, not cancelled. **[V]** The monthly API credits introduced on 2026-10-07 apply to Max, Ultra and Team, **not Pro**. **[V]**
- **Fable models are not included in plan usage limits**; on Pro they need usage credits (pay-as-you-go). **[V]**
- If `ANTHROPIC_API_KEY` is set, Claude Code uses it **instead of** your subscription and bills the API. **[V]**
- Which Opus/Sonnet versions Pro can use in Claude Code, and how fast each consumes the allowance, is not listed explicitly in the help centre. **[A]** Working assumption: Sonnet-class is the default, and Opus-class is available but uses the allowance faster.

### How the factory uses it

1. **The worker runs the Claude Agent SDK (TypeScript), signed in with your Pro account.** It is the same login Claude Code uses on your machine (`claude login`).
2. **Guardrail:** the worker refuses to start a `claude-code/subscription` job if `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_USE_FOUNDRY` or `CLAUDE_CODE_USE_BEDROCK` is set in its environment. It launches sessions with an explicit, minimal environment.
3. **Usage awareness:** the worker records tokens and the SDK-reported notional cost of every session as a `UsageRecord` with `billing_type = subscription`. This shows what Pro is "worth" and when Max would pay off.
4. **Throughput control:** worker concurrency of 1 by default and a configurable "quiet hours" window, so background jobs don't consume the allowance you need for interactive work. When a limit is hit, jobs are paused and requeued, not failed.
5. **Fable is excluded** from subscription routing. Using it would mean usage credits, which are metered, so it needs a metered profile and a budget.
6. **Resilience to policy change:** if Anthropic reinstates the split (or otherwise changes subscription use for headless sessions), only the runtime profile changes. Workflows and roles are unaffected, and the budget system already exists for metered profiles.

### Terms boundary

The subscription is for **your own** development work. The factory is a personal tool that you operate, so that fits. Products you build must **not** serve their end users through your subscription. Any production AI feature in a product uses that product's own API credentials and budget. See [06 §8](06-security-model.md#8-licensing-and-terms-boundaries).

## 3. Microsoft Foundry assessment

### Facts

| Topic | Finding |
|---|---|
| Hosting options | **Hosted on Azure** (prompts never leave Azure; Global Standard and Data Zone Standard US) and **Hosted on Anthropic** (may process outside Azure; Global Standard only; adds `/files`, `/skills` and other capabilities). **[V]** |
| Claude models | Azure-hosted: Opus 5.5 (+Fast), Opus 5, Opus 4.8, Sonnet 5.5, Sonnet 5, Haiku 5.5, Haiku 4.5. Anthropic-hosted: the same plus Fable 5–5.2 and Mythos (Mythos needs verified-organisation access and Entra ID auth). **[V]** |
| APIs | Anthropic **Messages API** and token counting (both options). Anthropic-hosted adds Files and Skills. Code execution, Agent Skills and Files return 400 on Azure-hosted. **[V]** |
| Billing | Azure Marketplace "Claude Platform on Foundry" offer; **pay-as-you-go in Claude Consumption Units (CCU)**, hourly metering, invoiced monthly on your Azure bill, MACC-eligible. Claude on Foundry is priced at Anthropic's first-party API rates. **[V]** |
| Eligibility | **Not supported:** free trial, student, **credit-based** (for example Visual Studio subscriber credits), CSP subscriptions. Requires a billing account in a country where Anthropic sells the models. **[V]** |
| Auth | API key, or Microsoft Entra ID (Azure SDK default credential chain, `az login` locally, managed identity in Azure), or a bearer token. Roles: `Foundry User` or `Cognitive Services User`. **[V]** |
| Claude Code on Foundry | `CLAUDE_CODE_USE_FOUNDRY=1` + `ANTHROPIC_FOUNDRY_RESOURCE=<name>` (or `ANTHROPIC_FOUNDRY_BASE_URL`), and pin `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL` to your deployment names. `/login` and `/logout` are disabled. Background tasks default to the primary model unless a Haiku deployment is configured. **[V]** |
| Non-Claude models in Claude Code | Claude Code on Foundry uses Claude deployments via the Anthropic-compatible endpoint. **Using OpenAI or other Foundry models inside Claude Code is not a supported configuration.** **[V for what is documented; the negative is inferred]** |
| Other Foundry models | Foundry also serves Azure OpenAI and other catalogue models through their own APIs. These are reached through gateway **model clients**, not through Claude Code. **[A — verify per model when needed]** |

### What Foundry is good for here

- **Production AI features in products hosted on Azure**: data residency (Azure-hosted), Entra ID with managed identity (no keys), one Azure invoice, MACC.
- **A metered fallback runtime** for Claude Code when Pro limits are exhausted and a job is urgent, at list price with a budget.
- **One place for Claude and OpenAI models** if a product needs both.

### What it is not

- Not a cheaper way to run Claude: prices are the same as the Anthropic API.
- Not usable with credit-based Azure subscriptions, so it may not work with a typical employer-provided or MSDN Azure account.
- Not needed for the MVP.

### Integration (optional, off by default)

1. Runtime profile `claude-code/foundry`: the worker sets the Foundry environment variables for that session only. Auth prefers Entra ID (`az login` locally, managed identity in the cloud) over API keys.
2. Model client `foundry-anthropic`: uses the official `AnthropicFoundry` client from `@anthropic-ai/foundry-sdk`, with the same Messages API shape as first-party.
3. Model client `foundry-openai` (only when a product needs it): Azure OpenAI through the official OpenAI SDK.
4. Enabling any Foundry profile is a **capability approval** with a budget (see [07 §4](07-lifecycle-and-approvals.md#4-approval-model)).

## 4. Switching between local and cloud execution

A **runtime profile** is a named, versioned configuration that says *how* an agent task or model call runs. Workflow steps reference a role; roles name preferred profiles; the router picks the first profile that is enabled, within budget and capable.

| Profile | Harness | Backend | Billing | Runs on |
|---|---|---|---|---|
| `claude-code/subscription` | Agent SDK | Anthropic, signed in with Pro | Subscription | Local worker |
| `claude-code/anthropic-api` | Agent SDK | Anthropic API key (from a secret store) | Metered | Local or cloud worker |
| `claude-code/foundry` | Agent SDK | Foundry deployment (Entra ID) | Metered (Azure) | Local or cloud worker |
| `model-call/anthropic` | Model client | Anthropic Messages API | Metered | API process |
| `model-call/foundry-anthropic` | Model client | Foundry (Claude) | Metered | API process |
| `model-call/openai` / `model-call/google` | Model client | OpenAI / Google | Metered | API process |
| `model-call/local` | Model client | Ollama (or another local runtime) | Free (electricity) | Local worker |

Switching is a configuration change. For example, moving the Security Engineer role from `claude-code/subscription` to `claude-code/foundry` is one approved settings change. The step definitions, prompts and skills are untouched because they never named a backend.

Cloud workers (Phase 6) would run metered profiles. Running a cloud worker on the Pro subscription (via `claude setup-token`) is technically possible. It is **not recommended** for the MVP because it shares the same limits and adds a long-lived credential to a cloud host.

## 5. What needs a provider-independent abstraction

Only these four. Everything else (workflows, roles, artefacts, approvals) refers to them by name and never touches a provider SDK.

| Abstraction | Interface (sketch) | Why it must be abstract |
|---|---|---|
| **AgentRuntime** | `startSession(task, toolProfile, workspace, profile) → AsyncIterable<AgentEvent>`; `cancel()`; result with usage | Backend (subscription, API, Foundry) and, in theory, harness can change |
| **ModelClient** | `generate(request) → response` and `stream(request)`; capability flags (tools, structured output, vision, context size, prompt caching) | Providers differ in APIs, features and auth |
| **ModelRegistry & Router** | Catalogue of providers, models, deployments, capabilities, prices and billing type; `route(role, taskClass, constraints) → profile` | Routing, fallback and budget checks must be central |
| **UsageMeter** | `record(UsageRecord)`; `checkBudget(scope, estimate)`; normalisation of token, cache and cost fields | Each provider reports usage differently; subscription usage has no invoice line |

Explicitly **not** abstracted:

- prompt content: written for Claude first; re-tuned only if a role moves to another model family
- tool definitions inside Claude Code: skills and MCP stay Claude Code-native
- provider-specific features (prompt caching, effort levels, thinking): exposed as optional capability flags, not hidden

## 6. Gateway design

```mermaid
flowchart TB
    subgraph Callers
        Step["Workflow step<br/>(role + task class)"]
        Util["Utility call<br/>(summarise, classify)"]
    end

    subgraph Gateway["AI gateway (packages/ai-gateway)"]
        Router["Router<br/>role prefs → enabled profiles →<br/>capability check → budget check"]
        Registry[("Model registry<br/>providers · models · deployments ·<br/>capabilities · prices · billing type")]
        Budget["Budget guard<br/>pre-check estimate · post-record actual"]
        Policy["Policy<br/>retry · backoff · rate-limit ·<br/>timeout · fallback chain"]
        Meter["Usage meter<br/>normalise → UsageRecord"]
        Secrets["Secret resolver<br/>(Key Vault / OS store; never in prompts)"]

        subgraph Runtimes["AgentRuntime adapters (worker)"]
            RSub["claude-code/subscription"]
            RApi["claude-code/anthropic-api"]
            RFdy["claude-code/foundry"]
        end
        subgraph Clients["ModelClient adapters (API)"]
            MAnth["anthropic"]
            MFdy["foundry-anthropic"]
            MOai["openai / azure-openai"]
            MGgl["google"]
            MLoc["local (Ollama)"]
        end
    end

    Step --> Router
    Util --> Router
    Router <--> Registry
    Router --> Budget
    Budget -->|approved| Policy
    Budget -->|over budget| Approval["Create budget approval<br/>(pause step)"]
    Policy --> Runtimes
    Policy --> Clients
    Runtimes --> Meter
    Clients --> Meter
    Secrets -.-> RApi & RFdy & MAnth & MFdy & MOai & MGgl
    Meter --> DB[("UsageRecord · Budget · AuditEvent")]
```

### Gateway behaviours

| Concern | Approach |
|---|---|
| Provider/model selection | Registry entries are YAML in the repo (`ai/models.yaml`), synced to the DB; deployments map logical model → provider-specific ID |
| Task-based routing | Each role declares an ordered list of `(profile, model, effort)` preferences per task class; the first enabled, capable, within-budget option wins |
| Fallbacks | Only within the same billing type unless policy allows otherwise: a subscription job hitting a limit **pauses** rather than silently falling back to a metered profile |
| Rate limits & retries | Exponential backoff with jitter on 429/5xx; honour `retry-after`; idempotent job keys; max attempts per step |
| Context management | Agent sessions rely on Claude Code's own compaction; direct calls check `count_tokens` (where supported) against the model's limit and fail early with a clear error rather than truncating |
| Observability | Every call or session gets a correlation ID (run, step, job) and produces structured logs + a `UsageRecord`; OpenTelemetry export is a later addition |
| Secrets | Resolved at call time in the API or worker; never placed in prompts, workspace files, logs or the browser |

## 7. Model suitability summary

The model IDs and prices below are the Anthropic first-party list at the time of writing **[V]**. Foundry prices are the same for Claude.

| Model | Input / output per 1M tokens | Use in the factory |
|---|---|---|
| Claude Haiku 5.5 | $0.10 / $0.50 (≤100K-token prompts) | Classification, titles, log summarisation, routing hints (metered utility calls) |
| Claude Sonnet 5.5 | $2 / $10 | Default for most roles (via subscription in Claude Code) |
| Claude Opus 5.5 | $4 / $20 | Architecture, security review, hard debugging |
| Claude Fable 5.2 | $8 / $40 | Not routed by default (outside Pro limits); explicit, budgeted use only |

Per-role assignments are in [09](09-agent-roles.md). Non-Anthropic models (OpenAI, Google, local) are **supported by design but not selected** for any role in the MVP. They become candidates through the capability lifecycle, for example as a second-opinion reviewer.
