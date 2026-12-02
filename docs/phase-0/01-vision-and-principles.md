# 01 — Vision and Principles

## 1. Vision

A personal software factory that lets one developer take product ideas from first capture to operated production software. AI agents do most of the work. A human approves every decision that matters.

The factory is a **supervised production line**, not an autonomous company. Its job is to:

- remove toil (research, drafting, boilerplate, testing, review, documentation, deployment chores)
- keep the developer as the decision-maker at each milestone
- make the AI's work **observable** (what is running, on which model, at what cost) and **auditable** (who approved what, against which exact content)
- let each product keep its own repository, stack and lifecycle, while sharing the factory's workflows, roles, capabilities and guardrails

In the long run the factory should maintain and improve itself through the same supervised workflows it uses for products: the factory is its own first product.

## 2. Scope

**In scope:**

- multiple independent products and internal tools, each in its own repository
- the lifecycle stages in [07](07-lifecycle-and-approvals.md), from idea to operations
- multiple AI providers behind one abstraction, with subscription-first economics
- a web control plane for one operator

**Out of scope (deliberately):**

- multi-tenant SaaS: the factory serves one operator; it is not a product for other people
- serving product end-users with subscription-backed AI. Production AI features in products must use their own metered API credentials (see [06 §8](06-security-model.md#8-licensing-and-terms-boundaries))
- fully autonomous operation, including unattended production deployment
- replacing GitHub, the IDE or Claude Code; the factory orchestrates them

## 3. Success criteria for the first year

1. At least one real product goes from idea to production through factory workflows.
2. Every high-impact action has an approval record bound to the exact artefact version.
3. The operator can answer "what is the factory doing, what is waiting for me, what failed, and what did it cost?" from the overview page in under a minute.
4. Recurring cost stays within an explicit monthly budget; no surprise bills.
5. Swapping the model behind one role (for example a Foundry-hosted model in place of the subscription) needs configuration only, not workflow changes.

## 4. Guiding principles

| Principle | What it means in practice |
|---|---|
| **Products over factory** | Factory features are built only when a real product needs them. The factory is a means, not the deliverable. |
| **Subscription first, metered by exception** | Agentic work runs on the Pro subscription. Metered providers are opt-in per role and per workflow, with a budget. |
| **Git is the source of truth for documents** | PRDs, stories, ADRs and design systems are markdown in repositories. The database holds state, metadata and approvals. |
| **Modular monolith first** | One API process, one database, one worker. Split services only after measuring a reason to. |
| **Provider details stay behind four interfaces** | Agent runtime, model client, model registry, usage meter. Nothing else names a provider. |
| **Pull, don't expose** | Workers pull jobs from the API. Nothing on the developer machine listens on the network. |
| **Least privilege per job** | Each agent job gets a tool profile (read-only research, write in one workspace, and so on), not ambient access. |
| **Approvals bind to content** | An approval references a commit SHA or content hash, so later changes need a fresh approval. |
| **Verified facts vs. assumptions** | Docs label unverified claims; the [assumptions register](12-risks-assumptions-questions.md#2-assumptions) tracks them. |
| **Evaluate before installing** | Third-party skills, plugins and MCP servers go through the [capability lifecycle](08-capability-evaluation.md#3-capability-lifecycle) before they are trusted. |
| **Small, testable steps** | Each roadmap increment ends with something runnable and a demo-able outcome. |
