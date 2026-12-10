# ADR 0013 — The code ratchet is an npm package

**Status:** Proposed · **Date:** 2026-12-10 · Supersedes the "where the tool lives" part of [ADR 0011](0011-code-ratchet-gate.md); see issue #186

## Context

ADR 0011 put the scoring tool in this repo, as `packages/code-ratchet`. Nothing in it is specific to the factory, and other repos can use it. Keeping the source here also means every rule change runs this repo's whole `check`, and the tool's own files are scored by the ratchet they implement.

## Decision

- **The tool lives in its own repo, [johanpearson/code-ratchet](https://github.com/johanpearson/code-ratchet), and is published on public npm as `code-ratchet`.** A `v*` tag publishes a release with npm provenance. Installing it needs no token.
- **This repo installs it as a root dev dependency at an exact version** (`code-ratchet@0.2.0` at the time of writing). `pnpm ratchet` runs its `code-ratchet` CLI. `packages/code-ratchet` is removed.
- **This repo's layout is in `code-ratchet.config.json`.** The package's defaults are generic (the whole repo, more file extensions, `__tests__/` as tests), so the config file keeps what ADR 0011 scores: `roots` `apps`, `packages` and `scripts`, `.ts`, `.tsx` and `.mjs` as source, and the same test pattern. Threshold and base keep their defaults.
- **The rules, limits, score formula and ratchet are unchanged**; ADR 0011 still describes them. A change to a rule is now made in the code-ratchet repo and reaches this repo with a version bump.

## Upgrading

Bump the exact version in the root `package.json` in its own PR. The ratchet scores both `main` and the branch with the installed version, so a rule change cannot fail a changed file by itself. What can change is:

- the scores that `pnpm ratchet --list` shows, and the codebase score
- whether a file that is new on the branch reaches 10

Run `pnpm ratchet --list` before and after the bump and say in the PR how the count of files below 10 moved.

## Consequences

- The ratchet runs the same here before and after the switch: the published 0.2.0 gives the same scores as the in-repo source it came from, with this repo's config.
- The tool's own files are no longer scored here, which removes them from the codebase score.
- A rule fix needs a release in another repo before it applies here.
- `oxc-parser` comes in through the package. Its version is pinned by the package, and the package is pinned here, so a parser change still arrives only with a reviewed bump.
