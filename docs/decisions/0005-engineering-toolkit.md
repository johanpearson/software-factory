# ADR 0005 — Engineering toolkit

**Status:** Accepted · **Date:** 2026-12-02 · **Decision:** D5 in [Phase 0](../phase-0/README.md)

## Context

The AI engineering ecosystem has many overlapping skill packs, spec frameworks and MCP servers. Stacking several behavioural rulesets produces conflicting instructions and wastes context. Evaluations: [08](../phase-0/08-capability-evaluation.md).

## Decision

| Verdict | Capabilities |
|---|---|
| Adopt | **pstack** from upstream `cursor/plugins` (Claude Code build; includes `unslop`), Chrome DevTools MCP, Playwright, Lighthouse CI |
| Trial | Google Stitch (Stage 4), RTK (after a usage baseline), Context7, Anthropic frontend-design skill |
| Hold | Spec Kit, OpenSpec (borrow the living-spec idea only), BMAD, Superpowers, Ponytail, Playwright MCP |
| Reject | Third-party pstack ports |

Every adopted capability still goes through the capability lifecycle: full-file review at a pinned commit, a registry entry, project scope, and no auto-update.

## Consequences

- One behavioural ruleset (pstack). If it fails its trial, run a Superpowers vs. pstack bake-off.
- The durable artefacts (markdown specs, DESIGN.md) do not depend on any of these tools.
