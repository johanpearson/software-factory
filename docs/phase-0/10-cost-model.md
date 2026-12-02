# 10 — Cost Model

All prices in USD, excluding VAT. **[V]** = verified on 2026-12-02; **[A]** = estimate or unverified list price. Check the Azure pricing calculator and Anthropic pricing before committing spend.

## 1. Initial costs (MVP, Phases 1–3)

| Item | Cost | Notes |
|---|---|---|
| Claude Pro | **existing** (~$20/month) **[A]** | Already paid; powers Claude Code + Agent SDK sessions **[V]** |
| PostgreSQL, API, web | $0 | Docker Compose on your PC |
| GitHub | $0 | Free plan private repos; Actions minutes within the free allowance **[A]** |
| Tailscale (optional remote access) | $0 | Personal free tier **[A]** |
| pstack, Chrome DevTools MCP, Playwright, Lighthouse CI, RTK | $0 | Open source |
| Google Stitch | $0 | Free quota (size unclear) **[A]** |
| Metered AI (Anthropic API / Foundry) | $0 unless enabled | Off by default; suggested cap $10/month if enabled |
| **Total new spend** | **$0** | |

## 2. Recurring cost scenarios

| Scenario | When | Monthly |
|---|---|---|
| **A. Lean (MVP default)** | Pro only, local hosting | **$0 beyond Pro** |
| **B. Lean + utility calls** | Haiku 5.5 for summaries/classification (about 2,000 calls × 20K in / 1K out) | **≈ $5** (2,000 × $0.0025) |
| **C. Pro limits binding** | Factory throughput regularly blocked by 5-hour/weekly limits | Upgrade to **Max: $100 (5×) or $200 (20×)** **[A]**, or a metered overflow budget (D) |
| **D. Metered overflow** | Urgent jobs run on `claude-code/foundry` or `/anthropic-api` when Pro is exhausted | Budget-capped, e.g. **$20–50** |
| **E. Cloud-hosted control plane** | Phase 6: remote access, CI-driven workflows | **≈ $20–40** Azure (below) |

**Most likely path:** A for the first months. The first real increase is **C (Max)**, once the factory runs several products and background jobs compete with your interactive use. Decide using the "notional cost" data the usage meter collects. If the subscription's notional API value is consistently far above $100/month, Max is the cheapest way to buy more capacity.

### Unit costs for metered AI (list prices) **[V]**

| Model | Input / output per 1M tokens | Cache read per 1M |
|---|---|---|
| Haiku 5.5 | $0.10 / $0.50 (prompts ≤100K; $0.50 / $2.50 above) | — |
| Sonnet 5.5 | $2 / $10 | $0.10 |
| Opus 5.5 | $4 / $20 | $0.20 |
| Fable 5.2 | $8 / $40 | $0.20 |

Claude on Foundry bills at the same rates, in CCU on the Azure invoice **[V]**.

### Rough per-task estimates if run metered **[A]**

Agent sessions resend context each turn. Prompt caching makes most of that resent input cheap cache reads.

| Task | Model | Approximate tokens | Approximate cost |
|---|---|---|---|
| Opportunity assessment (research + write-up) | Sonnet 5.5 | 300–600K input (mostly cached), 20K output | $0.30–1.00 |
| PRD from approved assessment | Sonnet 5.5 | 100–200K input, 15K output | $0.20–0.50 |
| Architecture + ADRs | Opus 5.5 | 300–800K input, 30K output | $0.80–2.50 |
| One implementation task (feature PR) | Sonnet 5.5 | 1–4M input (mostly cached), 40–80K output | $1–4 |
| Security review of a PR | Opus 5.5 | 200–500K input, 10K output | $0.40–1.50 |
| Run summary / classification | Haiku 5.5 | 20K input, 1K output | ≈ $0.003 |

So a whole product from idea to a first feature-complete MVP (tens of tasks) would cost tens of dollars in metered usage, or nothing on the subscription, as long as limits allow.

### Azure hosting estimate (Phase 6) **[A]**

| Resource | SKU | Approx. monthly |
|---|---|---|
| Azure Container Apps (API + web) | Consumption plan, 0.25 vCPU / 0.5 GiB, always-on 1 replica | $10–15 (after free grant) |
| Azure Database for PostgreSQL Flexible Server | Burstable B1ms, 32 GB storage, 7-day PITR | $15–20 |
| Key Vault | Standard, low operation count | < $1 |
| Log Analytics | Low ingestion (with caps) | $0–5 |
| Container registry | Use GitHub Container Registry instead | $0 |
| **Total** | | **≈ $25–40** |

Cheaper alternatives if needed: scale the API to zero (wake on request), or a free-tier managed Postgres (Neon or similar). Only worth the trade-offs if $25–40 matters.

## 3. Usage tracking and budgets

### What is recorded (every session or call)

`provider`, `model`, `runtime_profile`, `billing_type` (subscription / metered / local), `product`, `project`, `workflow_run`, `step`, `role`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `estimated_cost` (list-price calculation; notional for subscription), `billed_cost` (filled later from provider reports where available), `duration_ms`, `success`, `error_class`.

- **Subscription sessions:** the Agent SDK reports tokens and a cost figure per session. Record it as *notional*, never as spend.
- **Actual billed cost:**
  - Anthropic API: the Usage & Cost Admin API (requires an admin key; Phase 6).
  - Foundry: Azure Cost Management exports per resource. CCU is metered hourly **[V]**.
  - The dashboard shows estimated vs. billed once both exist.

### Budgets

| Budget | Default | Behaviour |
|---|---|---|
| Global metered / month | $10 | Alerts at 50/80/100% |
| Per provider / month | Inherit global | Disabled provider = $0 |
| Per product / month | Unset (inherits global) | |
| Per workflow run | $2 | Pre-check uses a per-step estimate; actual overrun pauses the run |
| Per role / month | Unset | Useful when one role moves to a metered profile |

At 100%, metered steps **pause** and create a `budget_exceed` approval with the estimated additional spend. Nothing silently continues or silently fails over to another paid provider.

## 4. Pro subscription capacity management

The subscription is not metered in dollars, but it is a **finite capacity** shared with your interactive use. The factory treats it like a budget:

- **Concurrency:** 1 background session by default, 2 maximum.
- **Quiet windows:** configurable hours when background jobs do not start, to protect interactive work.
- **Limit handling:** when a session reports a usage limit, the worker pauses the job, records the reset time (where reported) and requeues. The overview page shows "subscription paused until …".
- **Weekly view:** notional tokens per week by role and workflow. This shows which workflows consume the allowance and when Max (scenario C) pays off.
- **Model discipline:** Opus-class only for roles that need it ([09](09-agent-roles.md)); RTK trial to cut wasted tokens ([08](08-capability-evaluation.md#rtk-rust-token-killer)).
