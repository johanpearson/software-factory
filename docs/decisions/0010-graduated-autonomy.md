# ADR 0010 — Graduated autonomy for approvals

**Status:** Proposed · **Date:** 2026-12-06 · Refines the approval rule in CLAUDE.md; touches [07 §approvals](../phase-0/07-lifecycle-and-approvals.md)

## Context

Today the operator approves every milestone. The only exception CLAUDE.md allows is "an approved auto-approval rule that is recorded on each use". As trust in the agents grows, the operator will want to approve less, but not everything. Without a design, autonomy tends to arrive as ad-hoc flags that nobody can audit.

Two gaps came from comparing other software factories (addyosmani/factory, mitaku/andon; review of 2026-12-06):

- The factory is meant to improve itself through its own workflows. Without a floor, a rule could auto-approve a change to the roles, workflows or gates that decide what the factory may do. Both projects keep "changes to the line itself" with the owner.
- The same change carries different risk in different products. A throwaway incubator idea and a product with users should not share one autonomy level. Both projects set autonomy per repository as well as per decision.

## Decision (proposed)

- **Policy per approval type.** Each approval type (idea verdict, spec, architecture, merge and so on) has a level: `manual`, `auto_with_rule` (auto-approve only when the rule's conditions hold) or `auto_notify` (auto-approve and tell the operator afterwards). The default is `manual` everywhere.
- **Rules are data.** A rule is a declarative condition set, validated by Zod, versioned and immutable like workflow definitions (ADR 0009). Conditions can use risk rating, check results, touched paths, size, cost against a cap, reversibility and product tier. No code in a rule.
- **Products have a tier.** Each product records a tier: `incubator` (pre-product ideas), `internal` (tools only the operator uses) or `production` (has users or handles their data). New products start at `production` until the operator sets a lower tier. A rule names the tiers it applies to; a rule with no tier applies to none. Changing a product's tier is a manual approval, like changing policy.
- **Every use is recorded.** An auto-approval writes an `audit_event` naming the rule version and the facts it matched, in the same transaction as the transition.
- **Hard floors that no rule can lift:**
  - spending beyond the budget, and enabling metered providers
  - production deploys
  - installing third-party skills, plugins or MCP servers
  - changes flagged by the security review
  - changing the autonomy policy, its rules or a product's tier
  - changing the factory's own control surface: role definitions and tool profiles (`ai/roles/`), workflow definitions, gate and CI configuration, branch rulesets, `CLAUDE.md`, and the capability registry. This holds even when the change arrives as an ordinary PR to the factory repo, which makes the factory one product whose control paths are always `manual`.
- **Only the operator changes policy.** Raising a level is itself a manual approval, from a logged-in operator session. Agents and workers cannot.
- **Trust is measured.** The dashboard reports how often a rule's decision would have matched the operator's own, so raising a level is an informed choice.
- **Safety nets.** A kill switch returns every type to `manual` at once. A sample of auto-approved items is queued for operator review.

## Consequences

- The "no programmatic approval" rule gets one defined exception path, not several.
- Building this needs the approvals module, the engine and the dashboard. It is a blast-radius change (approvals, audit).
- The control-surface floor needs a path list the engine can check against a PR's diff. That list is part of the hard floors, so it lives where rules cannot edit it. #73 enforces the same paths at write time, and #74 locks approved artefacts so a later PR cannot change them silently.
- Product tier adds a column on the product, set in the dashboard and audited like any other mutation.
- Open questions: how to sample, whether the match-rate needs a shadow mode before a level can be raised, where the hard floors and the control-surface path list are stored so a rule cannot edit them, and whether `internal` needs to be separate from `incubator`.
