# ADR 0011 — Code ratchet gate

**Status:** Proposed · **Date:** 2026-12-08 · Adds a CI gate; see issue #135 · Where the tool lives: superseded by [ADR 0013](0013-code-ratchet-package.md)

## Context

Code quality is slipping and nothing stops it: `packages/engine/src/engine.ts` had grown into one large class of long, nested, partly copied functions. We want every file to meet a clear standard, and a gate that stops any file from getting worse on the way there. The gate has to run in `pnpm check` and in CI without a network call or a paid service.

TypeScript 7 has no JavaScript compiler API, so a script cannot get an AST from `typescript`.

## Decision

- **Our own score, per file, from 1 to 10.** The [`code-ratchet`](https://www.npmjs.com/package/code-ratchet) package (in this repo as `packages/code-ratchet` until [ADR 0013](0013-code-ratchet-package.md)) parses each non-generated `.ts`, `.tsx` and `.mjs` file under `apps/`, `packages/` and `scripts/` with `oxc-parser` (a pinned dev dependency, a native binary with no install script). A file starts at 10. Each rule that fires adds a weighted penalty, and the score is `1 + 9·e^(−total/12)`, so a very bad file still moves when it improves.
- **The target is 10, for source and tests alike.** Only a file with no findings scores 10. The weights only rank which file to fix first.
- **Rules measure size, complexity, structure and duplication**, with our own names and thresholds:

  | Rule | Fires when |
  |---|---|
  | cognitive-complexity | cognitive complexity over 15 |
  | cyclomatic-complexity | cyclomatic complexity of 9 or more. A named function that no other named function encloses carries the complexity of the closures inside it, which are not scored again; `throw` and each `?.` chain add a path, `??` does not |
  | long-function | over 50 lines; heavier over 80. Lines of nested functions do not count. A named function is also large when it spans over 70 lines with its nested functions included, so a factory of small closures is caught; `describe(...)` and other callbacks are not |
  | nesting-depth | control structures nested more than 3 deep |
  | too-many-parameters | more than 4 parameters |
  | nested-blocks | two or more top-level blocks in one function nested two deep |
  | compound-condition | a branch condition with 2 or more `&&`, `\|\|` or `??` |
  | string-parameters | over half of a file's parameters typed `string`, at least 6 of them |
  | primitive-parameters | over 40% of a file's typed parameters a bare `string`, `number`, `boolean` or `bigint`, at least 4 of them |
  | file-complexity | over 25 extra branches (cyclomatic complexity minus one, summed) across a file's outermost functions, with a mean cyclomatic complexity of 4 or more per function (#147) |
  | long-file | over 400 lines |
  | function-count | over 30 named functions in one file |
  | long-assertion-run | tests only: over 6 consecutive `expect` statements |
  | hub-function | a function over 50 lines, with cognitive complexity over 15, nested 3 or more deep, and used by 2 or more other functions in the file |
  | hub-file | a file over 400 lines with over 15 named functions and at least one hub function |
  | unrelated-groups | LCOM4 over 1 (see below) |
  | duplicate-code | once variable names and literal values are blanked out: a function of 20 or more syntax-tree nodes with the same tree as an earlier function in the file, or a run of consecutive statements of 35 or more nodes that matches an earlier run anywhere in the file |
  | repeated-assertions | tests only: a run of 3 or more `expect` statements that repeats an earlier run with only literal values changed |

  Source files (not tests) use closer duplicate search (#152): the minimum block is 25 nodes, not 35, and a run of three or more statements also matches an earlier run that differs in one statement. Near-copies are found by keying each window once per statement with that statement left out, so matching stays linear in file size. Tests keep the exact 35-node search, because `run-job.test.ts`, whose repeated test setup is intended, got eight findings under the closer one.

  In source files, a named function of 10 or more lines is also reported as a near-copy when its outline (parameters, return type and body, one level down) and size band match an earlier function's, even though the code inside differs. That is how `completeStep` and `failStep` pair. These are reported as `duplicate-code` with "same outline and size", not "repeats".

  How the structural rules measure:
  - **Low cohesion** is LCOM4 over the module, not over a class. The units are the top-level functions, each top-level class taken whole, and the top-level statements taken together (a script's `main`, or a test file's `describe` calls). Two units are linked when one uses the other by name, or both use the same module-level variable. Imports and types do not link: sharing a dependency or a type is not shared state. Each separate group of units counts. Names are matched without regard to shadowing, which can only link more units, so the rule errs towards passing.
  - **Used by** (hub function) counts the other functions in the file whose own body names the function, as a call, a callback or `this.name`. A callback is its own function, so a helper used inside `items.map(...)` is used by that callback.
  - **Duplicated code** keeps property names in the comparison: reading `a.start` and `a.end` is different code, and blanking them made table definitions and differently-shaped tests look like copies. Size is counted in syntax-tree nodes, so formatting and long template strings do not matter. A copy nested inside a reported copy, of either kind, is not reported again.
  - **Duplicated blocks** (#146) compare statements, not whole functions, so a query and its not-found check pasted into three methods is caught when the methods around it differ. The statement lists are block bodies, `switch` cases and an arrow's expression body. From each statement, the shortest run that reaches 35 nodes is compared with every earlier run in the file. Overlapping matches in one list merge into one finding, reported at the first copied line with the line of the original. A run never matches a run it overlaps. `import` declarations and `export ... from` re-exports are left out of the statement lists (#165): they only name modules, and a list of them matched itself shifted by a few lines, which penalised a file for how many modules it used. Re-scoring the repo on 2026-12-08, only `engine.ts` changed (8.43 to 8.68). The 35-node minimum was set on 2026-12-08 so that the copies in `engine.ts` are found and the intended repetition in `run-job.test.ts` and `schema.ts` is not. The repeated four-statement setup in `run-job.test.ts` is 34 nodes, so the minimum cannot be lower; from 38 `engine.ts` loses findings, and from 40 it keeps one. At 35 it has three blocks plus the copied function `getRun`.
  - **Duplicated assertion blocks** keep names and blank only literal values: `expect(a).toBe(1)` and `expect(b).toBe(1)` check different things.

  When these rules were added, no function in the repo met all four hub-function conditions. The largest functions (the approval transaction in `engine.ts`, `decide` in `reducer.ts`) are used by no other named function, so the long-function and complexity rules carry them. 29 of 192 files had LCOM4 over 1.
- **How the limits were set.** The complexity limits are strict on purpose: cyclomatic complexity from 9, with closures counted in the named function around them, so a function cannot hide branches in callbacks; a condition with 2 or more logical operators; and a named function of over 70 lines including its nested functions. File complexity (#147) catches a file with many medium-complex functions, none over a limit: `engine.ts`, `analyse.ts` and `github-artefacts.ts` had 184, 51 and 27 branches at means of 4.2, 4.0 and 4.4. Both the branch total and the mean must be over their limits, which keeps out large files of simple functions (`score.ts`: 31 branches, mean 2.2; `duplication.ts`: 31, mean 3.6). Duplicate search (#146, #152) was tuned on `engine.ts`, where functions such as `completeStep` and `failStep` were written from one template: it reported 4 copies before #152 and 20 functions once outlines were compared.
- **Bare primitive parameters are scored.** When it was measured, 36% of typed parameters in source were bare primitives, mostly ids and paths typed `string`. Clearing it means domain types, such as branded ids (`RunId`, `IdeaId`) in `packages/contracts`, branded where a value enters at a boundary. The tool's own source does this already with `RepoPath` and `Revision`. A plain alias such as `type RunId = string` passes the rule without the benefit, so reviews should reject it.
- **A ratchet against main, with nothing to record.** `pnpm ratchet` finds where the branch left `origin/main` (`git merge-base`), scores every changed file there and in the working tree, and fails when:
  - a changed file scores lower than it did on main
  - a new file scores below 10

  A renamed file keeps its score from main, so moving a file is not penalised. Splitting a file does not escape the gate: the new files must score 10. Untracked files count as new, so a new file is checked before it is committed.
- **No baseline file.** Main is the record. Improvements are kept because the next change is compared with the improved main. There is nothing to update by hand or by bot, and a change to a rule or weight never needs a re-baseline: both sides of the comparison are scored with the same rules.
- **It runs in `pnpm check`** after lint, and as its own step in CI's `check` job. CI checks out the full history (`fetch-depth: 0`) so `origin/main` is there. `RATCHET_BASE` sets another ref to compare with. `pnpm ratchet --list` lists every file below 10, worst first.
- **Settings in an optional config file (#185).** `code-ratchet.config.json` at the repo root can set `roots` (folders to score), `source` and `test` (regular expressions matched against repo-relative paths), `threshold` (the score a new file must reach, 1 to 10) and `base` (the ref to compare with). Every field is optional, and the defaults were the settings above. Since [ADR 0013](0013-code-ratchet-package.md) the package's defaults are generic, and this repo's config file keeps the settings above. An unknown key, a bad pattern or broken JSON stops `pnpm ratchet` with exit code 2. `RATCHET_BASE` wins over `base`. The rule limits are not configurable: they are what the score means. This prepares the tool to be used outside this repo (#186).
- **A codebase score, for information.** `pnpm ratchet` prints the mean file score weighted by lines, the plain mean and the count of files at 10, for source and tests separately (#148). `--list` adds the same figures at the merge base, so a branch shows its effect. Nothing gates on it.
- **Not scored, on purpose:** anything based on team history, such as who changed a file and how often. With one operator it says little.

## Consequences

- A file can only get better or stay the same. Refactoring issues #136–#141 have a score to move and a gate to keep it from sliding back.
- New code must score 10 from the start, primitive parameters included. Expect more small domain types and parameter objects.
- Adding a rule moves files below 10 without failing any build, because both sides of the comparison are scored with the new rule. Adding the structural rules and the stricter limits took the count below 10 from 38 to 73. Block-level duplication took it to 78; the five new files are all API and web tests.
- An edit to a file below 10 does not have to fix it, only not make it worse. The files below 10 stay visible through `pnpm ratchet --list`, not through a committed list.
- Locally, `pnpm ratchet` compares with the local `origin/main`. If that is stale, the comparison is too; `git fetch` first. CI always has the current one.
- The parser version is pinned, because a parser change can change scores.
