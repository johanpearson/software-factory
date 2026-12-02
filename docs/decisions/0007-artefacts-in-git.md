# ADR 0007 — Lifecycle artefacts live in git; approvals bind to content

**Status:** Accepted · **Date:** 2026-12-02 · **Decision:** D7 in [Phase 0](../phase-0/README.md)

## Context

Most lifecycle outputs are documents that agents write and humans review: assessments, PRDs, stories, ADRs, DESIGN.md and plans. Git already gives history, diffs and review. Details: [05](../phase-0/05-domain-model.md).

## Decision

- Lifecycle documents are markdown with front-matter in product repositories.
- The database stores state, metadata, artefact references (`repo`, `path`, `commit_sha`, `content_hash`) and decisions.
- An approval references exact artefact versions. If the content changes, the approval is invalidated and requested again.
- Requirement, Feature, UserStory, Task and ArchitectureDecision are not database tables in the MVP. Tasks use GitHub Issues.

## Consequences

- A smaller schema; agents work in their native medium (files).
- Cross-product queries over requirements need a later indexing step (deferred until needed).
- Ideas that have no product repo yet store their artefacts in a factory-owned "incubator" repository until promoted.
