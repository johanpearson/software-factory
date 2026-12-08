# ADR 0011 — Code health gate

**Status:** Proposed · **Date:** 2026-12-08 · Adds a CI gate; see issue #135

## Context

Code quality is slipping and nothing stops it. The VS Code CodeScene extension scores `packages/engine/src/engine.ts` at 5.93 out of 10. We want every file at 10, and a gate that stops any file from getting worse on the way there. CodeScene itself is not part of the build: it is a paid service, its model is proprietary, and the gate has to run in `pnpm check` and in CI without a network call.

TypeScript 7 has no JavaScript compiler API, so a script cannot get an AST from `typescript`.

## Decision

- **Our own score, per file, from 1 to 10.** `packages/code-health` parses each non-generated `.ts`, `.tsx` and `.mjs` file under `apps/`, `packages/` and `scripts/` with `oxc-parser` (a pinned dev dependency, a native binary with no install script). A file starts at 10. Each rule that fires adds a weighted penalty, and the score is `1 + 9·e^(−total/12)`, so a very bad file still moves when it improves.
- **The target is 10, for source and tests alike.** Only a file with no findings scores 10. The weights only rank which file to fix first, so we do not calibrate them against CodeScene.
- **Rules follow the smells CodeScene lists**, with our own thresholds:

  | Rule | Fires when |
  |---|---|
  | complex-method | cognitive complexity over 15 |
  | cyclomatic-complexity | cyclomatic complexity over 10 |
  | large-method | over 50 lines; heavier over 80. Lines of nested functions do not count |
  | deep-nesting | control structures nested more than 3 deep |
  | excess-arguments | more than 4 parameters |
  | bumpy-road | two or more top-level blocks in one function nested two deep |
  | complex-conditional | a branch condition with 3 or more `&&`, `\|\|` or `??` |
  | string-heavy-arguments | over half of a file's parameters typed `string`, at least 6 of them |
  | primitive-obsession | over 40% of a file's typed parameters a bare `string`, `number`, `boolean` or `bigint`, at least 4 of them |
  | large-file | over 400 lines |
  | many-functions | over 30 named functions in one file |
  | large-assertion-block | tests only: over 6 consecutive `expect` statements |

  The second PR for #135 adds brain method, brain class, low cohesion (LCOM4), duplicated code and duplicated assertion blocks.
- **Primitive obsession is scored.** When it was measured, 36% of typed parameters in source were bare primitives, mostly ids and paths typed `string`. Clearing it means domain types, such as branded ids (`RunId`, `IdeaId`) in `packages/contracts`, branded where a value enters at a boundary. `packages/code-health` does this already with `RepoPath` and `Revision`. A plain alias such as `type RunId = string` passes the rule without the benefit, so reviews should reject it.
- **A ratchet against main, with nothing to record.** `pnpm health` finds where the branch left `origin/main` (`git merge-base`), scores every changed file there and in the working tree, and fails when:
  - a changed file scores lower than it did on main
  - a new file scores below 10

  A renamed file keeps its score from main, so moving a file is not penalised. Splitting a file does not escape the gate: the new files must score 10. Untracked files count as new, so a new file is checked before it is committed.
- **No baseline file.** Main is the record. Improvements are kept because the next change is compared with the improved main. There is nothing to update by hand or by bot, and a change to a rule or weight never needs a re-baseline: both sides of the comparison are scored with the same rules.
- **It runs in `pnpm check`** after lint, and as its own step in CI's `check` job. CI checks out the full history (`fetch-depth: 0`) so `origin/main` is there. `HEALTH_BASE` sets another ref to compare with. `pnpm health --list` lists every file below 10, worst first.
- **Not scored, on purpose:** *developer congestion* and *complex code by former contributors*. Both measure team history, which says little with one operator.

## Consequences

- A file can only get better or stay the same. Refactoring issues #136–#141 have a score to move and a gate to keep it from sliding back.
- New code must score 10 from the start, primitive obsession included. Expect more small domain types and parameter objects.
- An edit to a file below 10 does not have to fix it, only not make it worse. The files below 10 stay visible through `pnpm health --list`, not through a committed list.
- Locally, `pnpm health` compares with the local `origin/main`. If that is stale, the comparison is too; `git fetch` first. CI always has the current one.
- The parser version is pinned, because a parser change can change scores.
