---
name: code-health
description: "Use when a change must pass `pnpm health`, when a file scores below 10, or when refactoring to raise a code-health score. Explains how to read findings and the usual fix for each rule."
---

# Code health

`pnpm health` scores every `.ts`, `.tsx` and `.mjs` file under `apps/`, `packages/` and `scripts/` from 1 to 10. It fails when a changed file scores lower than on `origin/main`, or a new file scores below 10. The rules and limits are in [ADR 0011](../../../docs/decisions/0011-code-health-gate.md). Run `git fetch` first, so the comparison is with the current `main`.

## Commands

- `pnpm health`: checks the files you changed, and prints the codebase score for source and tests.
- `pnpm health --list`: also lists every file below 10, worst first, and the codebase score at `main`.

## Read a finding

A failure looks like this:

```
packages/engine/src/engine.ts:595  complex-method  decideApproval: cognitive complexity 46 (limit 15)  (−2.05)
```

It gives the file and line, the rule, the function and the measure against its limit. The number in brackets is the penalty. The score is `1 + 9·e^(−total/12)`, so the biggest penalty is the best place to start. Only a file with no findings scores 10.

## Usual fix for each rule

| Rule | Usual fix |
|---|---|
| complex-method, deep-nesting | Return early. Extract the inner block into a named function. Replace an `if`/`else if` chain with a lookup table of handlers. |
| cyclomatic-complexity | Same as above. Closures count towards the function that contains them, so extracting a closure into its own top-level function moves its branches but does not remove them: split by purpose. |
| large-method | Extract steps that have a name. A factory of small closures counts as one function: move the closures to module level. |
| bumpy-road | Each separate nested block in one function is a bump. Give each block its own function. |
| complex-conditional | Name the condition: `const isStale = a && b`, or a small predicate function. |
| excess-arguments, primitive-obsession, string-heavy-arguments | Pass a parameter object. Brand ids and paths (`RunId`, `RepoPath`) where a value enters at a boundary. |
| large-file, many-functions, low-cohesion, brain-class | Split the module along its groups: functions that use each other or the same state stay together. Check the groups with `--list` after the split. |
| overall-complexity | Many moderately complex functions add up. Simplify the worst few, or remove branches with tables and early returns. |
| duplicated-code | Extract the repeated statements or functions into one helper that takes the differences as parameters. For "same outline and size", check whether the two really share a shape; if so, share the helper. |
| large-assertion-block, duplicated-assertion-block (tests) | Table-driven tests with `it.each`, or a helper that asserts one shape. |

## Do not

- Do not write `type RunId = string`. The rule counts the bare type, and the alias gives none of the safety. Use a branded type.
- Do not split a file only to get under a limit. Each new file must score 10 and each part must have a reason to exist.
- Do not refactor files outside the issue's scope. The gate compares per file, so a drive-by edit can lower a score that was fine.
- Do not change a rule, limit or weight to make a file pass.

## Check before you finish

1. `pnpm health` reports no file got worse, and files you meant to fix are at 10.
2. `pnpm check` passes. Refactors must not change behaviour, so tests pass unchanged.
