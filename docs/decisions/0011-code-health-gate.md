# ADR 0011 — Code health gate

**Status:** Proposed · **Date:** 2026-12-07 · Adds a CI gate; see issue #135

## Context

Code quality is slipping and nothing stops it. The VS Code CodeScene extension scores `packages/engine/src/engine.ts` at 5.93 out of 10. We want every source file at 9.5 or better, and a gate that stops any file from getting worse. CodeScene itself is not part of the build: it is a paid service, its model is proprietary, and the gate has to run in `pnpm check` and in CI without a network call.

TypeScript 7 has no JavaScript compiler API, so a script cannot get an AST from `typescript`.

## Decision

- **Our own score, per file, from 1 to 10.** `packages/code-health` parses each non-generated `.ts`, `.tsx` and `.mjs` file under `apps/`, `packages/` and `scripts/` with `oxc-parser` (a pinned dev dependency, a native binary with no install script). A file starts at 10. Each rule that fires adds a weighted penalty, and the score is `1 + 9·e^(−total/12)`: small penalties come off almost one for one, and a very bad file still moves when it improves.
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
  | large-file | over 400 lines |
  | many-functions | over 30 named functions in one file |
  | large-assertion-block | tests only: over 6 consecutive `expect` statements |

  The second PR for #135 adds brain method, brain class, low cohesion (LCOM4), duplicated code and duplicated assertion blocks.
- **Thresholds:** source files 9.5, test files 8. Paths under `test/` or `e2e/`, and `*.test.*` and `*.spec.*` files, are test files.
- **A ratchet against a committed baseline.** `quality/code-health.json` records the score of each file below its threshold. `pnpm health` fails when a file outside the baseline is below its threshold, when a recorded file scores lower than its record, when it scores higher and the record was not raised, and when a recorded file no longer exists. Raising the record in the same change keeps an improvement from being given back later.
- **`pnpm health --update`** only raises records and removes files that reached their threshold or were deleted. It never lowers a score or adds a file.
- **`pnpm health --rebaseline`** rewrites the baseline from scratch. It exists for creating the baseline and for a change to the rules or weights. A PR that uses it must say why, and its diff of `quality/code-health.json` is reviewed like code.
- **It runs in `pnpm check`** after lint, and as its own step in CI's `check` job.
- **Not scored, on purpose:**
  - *Primitive obsession.* Our ids, keys and paths are plain strings inferred from Zod. Clearing the smell would mean branded id types across `packages/contracts`, which is a design change in its own right, not a cleanup.
  - *Developer congestion* and *complex code by former contributors.* Both measure team history, which says little with one operator.
- **Calibration.** Weights are first guesses, set so that `engine.ts` lands near CodeScene's reading. Before the scores are relied on, the operator records CodeScene readings for at least five files next to ours, and the weights are adjusted (with `--rebaseline`) until the order and rough size agree. We do not aim to reproduce CodeScene's numbers.

## Consequences

- A file can only get better or stay the same. Refactoring issues #136–#141 have a score to move and a gate to keep it from sliding back.
- New code must meet the threshold from the start. Moving code to a new file does not escape the gate, because the new file has no baseline entry.
- Our score and CodeScene's will differ. The VS Code extension stays useful as a second opinion, not as the gate.
- Changing a weight or threshold changes many scores at once and needs `--rebaseline`. That is deliberate: rules change rarely and visibly, in a reviewed PR.
- The parser version is pinned, because a parser change can change scores.
