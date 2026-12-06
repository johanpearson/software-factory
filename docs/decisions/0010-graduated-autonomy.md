# ADR 0010 — Graduated autonomy for approvals

**Status:** Proposed · **Date:** 2026-12-06 · Refines the approval rule in CLAUDE.md; touches [07 §approvals](../phase-0/07-lifecycle-and-approvals.md)

## Context

Today the operator approves every milestone. The only exception CLAUDE.md allows is "an approved auto-approval rule that is recorded on each use". As trust in the agents grows, the operator will want to approve less, but not everything. Without a design, autonomy tends to arrive as ad-hoc flags that nobody can audit.

## Decision (proposed)

- **Policy per approval type.** Each approval type (idea verdict, spec, architecture, merge and so on) has a level: `manual`, `auto_with_rule` (auto-approve only when the rule's conditions hold) or `auto_notify` (auto-approve and tell the operator afterwards). The default is `manual` everywhere.
- **Rules are data.** A rule is a declarative condition set, validated by Zod, versioned and immutable like workflow definitions (ADR 0009). Conditions can use risk rating, check results, touched paths, size, cost against a cap and reversibility. No code in a rule.
- **Every use is recorded.** An auto-approval writes an `audit_event` naming the rule version and the facts it matched, in the same transaction as the transition.
- **Hard floors that no rule can lift:**
  - spending beyond the budget, and enabling metered providers
  - production deploys
  - installing third-party skills, plugins or MCP servers
  - changes flagged by the security review
  - changing the autonomy policy or its rules
- **Only the operator changes policy.** Raising a level is itself a manual approval, from a logged-in operator session. Agents and workers cannot.
- **Trust is measured.** The dashboard reports how often a rule's decision would have matched the operator's own, so raising a level is an informed choice.
- **Safety nets.** A kill switch returns every type to `manual` at once. A sample of auto-approved items is queued for operator review.

## Consequences

- The "no programmatic approval" rule gets one defined exception path, not several.
- Building this needs the approvals module, the engine and the dashboard. It is a blast-radius change (approvals, audit).
- Open questions: how to sample, whether the match-rate needs a shadow mode before a level can be raised, and where the hard floors are stored so a rule cannot edit them.
