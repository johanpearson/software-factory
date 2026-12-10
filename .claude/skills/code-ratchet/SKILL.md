---
name: code-ratchet
description: "Use when a change must pass `pnpm ratchet`, when a file scores below 10, or when refactoring to raise a file's score. Explains how to read findings and the usual fix for each rule."
---

# Code ratchet

`pnpm ratchet` scores every `.ts`, `.tsx` and `.mjs` file under `apps/`, `packages/` and `scripts/` from 1 to 10. It fails when a changed file scores lower than on `origin/main`, or a new file scores below 10. It runs the [`code-ratchet`](https://www.npmjs.com/package/code-ratchet) package, pinned in the root `package.json` ([ADR 0013](../../../docs/decisions/0013-code-ratchet-package.md)). The rules and limits are in [ADR 0011](../../../docs/decisions/0011-code-ratchet-gate.md). The folders and file patterns come from `code-ratchet.config.json` at the repo root. Run `git fetch` first, so the comparison is with the current `main`.

## Commands

- `pnpm ratchet`: checks the files you changed, and prints the codebase score for source and tests.
- `pnpm ratchet --list`: also lists every file below 10, worst first, and the codebase score at `main`.

## Read a finding

A failure looks like this:

```
packages/engine/src/engine.ts:595  cognitive-complexity  decideApproval: cognitive complexity 46 (limit 15)  (−2.05)
```

It gives the file and line, the rule, the function and the measure against its limit. The number in brackets is the penalty. The score is `1 + 9·e^(−total/12)`, so the biggest penalty is the best place to start. Only a file with no findings scores 10.

## Usual fix for each rule

| Rule | Usual fix |
|---|---|
| cognitive-complexity, nesting-depth | Return early. Extract the inner block into a named function. Replace an `if`/`else if` chain with a lookup table of handlers. |
| cyclomatic-complexity | Same as above. Closures count towards the function that contains them, so extracting a closure into its own top-level function moves its branches but does not remove them: split by purpose. |
| long-function | Extract steps that have a name. A factory of small closures counts as one function: move the closures to module level. |
| nested-blocks | Each separate block nested two deep in one function counts. Give each block its own function. |
| compound-condition | Name the condition: `const isStale = a && b`, or a small predicate function. |
| too-many-parameters, primitive-parameters, string-parameters | Pass a parameter object. Brand ids and paths (`RunId`, `RepoPath`) where a value enters at a boundary. |
| long-file, function-count, unrelated-groups, hub-file | Split the module along its groups: functions that use each other or the same state stay together. Check the groups with `--list` after the split. |
| file-complexity | Many moderately complex functions add up. Simplify the worst few, or remove branches with tables and early returns. |
| duplicate-code | Extract the repeated statements or functions into one helper that takes the differences as parameters. For "same outline and size", check whether the two really share a shape; if so, share the helper. |
| long-assertion-run, repeated-assertions (tests) | Table-driven tests with `it.each`, or a helper that asserts one shape. |

## Splitting a file: tests first

A split moves code into new files that have no tests of their own. The score cannot see that, so check it yourself.

1. **Before you move anything**, measure the file's coverage: `pnpm --filter <package> exec vitest run --coverage --coverage.include='src/**'`. If the package lacks `@vitest/coverage-v8`, add it as a dev dependency at the same version as `vitest`.
2. List the lines and branches no test reaches in the code you will move. For each, either write a test now, against the old code, or decide it is a defensive guard (an insert that "returned nothing") and say so in the PR.
3. Write the missing tests against the **old** file, and see them pass. Then split. The same tests passing afterwards is the evidence that behaviour did not change.
4. After the split, measure again. No moved module should be less covered than the file it came from.
5. Prove each new test can fail: break the line it covers, see the test fail, put the line back.

Integration tests through the public class are enough for most modules. Do not write a unit test per new file just to have one; cover the behaviour that has no test.

## Do not

- Do not write `type RunId = string`. The rule counts the bare type, and the alias gives none of the safety. Use a branded type.
- Do not split a file only to get under a limit. Each new file must score 10 and each part must have a reason to exist.
- Do not refactor files outside the issue's scope. The gate compares per file, so a drive-by edit can lower a score that was fine.
- Do not change a rule, limit or weight to make a file pass.

## Check before you finish

1. `pnpm ratchet` reports no file got worse, and files you meant to fix are at 10.
2. `pnpm check` passes. Refactors must not change behaviour, so existing tests pass unchanged. Tests you add for uncovered paths are fine.
3. If you split a file, the coverage steps above are done and the PR says what they found.
