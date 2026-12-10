# Workflow definitions

Each `<key>.yaml` here is a workflow the API registers when it starts. The file name must equal
the `key`. A bad file stops the API at startup and names the file.

A registered version never changes. To change a workflow, raise `version`; runs already started
stay on the version they began with.

## Version check

`versions.json` maps each `key@version` to the hash of its definition, for every YAML file here
and every `seed:demo` definition in `apps/api/src/demo-workflows.ts`. The hash is the engine's
own `hashDefinition`, taken after defaults are applied, so a demo that inherits another demo's
steps changes hash when those steps change.

`pnpm test` fails when:

- a listed `key@version` hashes differently. The message names the workflow: raise its
  `version`.
- a `key@version` has no entry. The message prints the line to add.

After you add a workflow or raise a version, run `pnpm workflows:lock`. It adds missing entries
and never rewrites one, so it cannot hide an edit to a version that already exists. Entries for
old versions stay.

## Retiring a version

Old versions and demo definitions stay in the database, because runs are pinned to them. The
operator can retire a version on the Workflows page (`#/workflows`). A retired version cannot
start a run: starting the latest skips it, and asking for it by number is refused. Its rows and
its runs stay readable, and retiring is audited as `workflow_definition.retired`.

Two kinds of version cannot be retired:

- one that any run uses
- the newest active version of `opportunity.assess` or `product.define`, which the dashboard's
  buttons start

The API registers every YAML file at startup. Registering a version that already exists changes
nothing, so it does not undo a retirement. There is no way to un-retire a version yet.

## Step variables

An `agent_task` step may use `{ideaId}` and `{productId}` in `instructions` and in `produces[].path`. The worker
fills it in from the run context just before the job starts, and refuses the job if the context
has no valid id. Any other `{name}` in those fields is rejected when the definition loads, so do
not put literal braces in instructions.

## Approvals over several steps

`bind` on an approval step is one step key or a list of them. The gate binds what each named step's
latest successful attempt committed. List the steps in the order they ran: the merge step merges
the newest bound commit, which on a run branch contains the earlier ones. Artefacts in different
repositories or on different branches have no single commit to merge, so that gate cannot be merged.

## Parallel steps

A `parallel` step has `branches: [a, b, …]` (two or more `agent_task` steps) and `next`. Every branch must end with `next: [{ to: $join }]`, may not be the start step, and may not be entered from anywhere else. The parallel step continues to its `next` once every branch has succeeded, and fails the run if one fails after its retries. Branches share the run's worktree, so they run one at a time, in the order listed: use this when the branches do not depend on each other, not for speed. An approval can `bind` the branches like any other step. When asking for changes sends the run back to a parallel step, every branch runs again and gets the operator's reason; the step after the join does not.

```yaml
fan:
  type: parallel
  branches: [prd, personas]
  next: [{ to: review }]
prd:
  type: agent_task
  # ...
  next: [{ to: $join }]
```

## Merge steps

A `merge` step names the `approval` step whose binding it merges, and that step must declare `bind`. The worker squash-merges the run's pull request only if it ends at the commit the approval covers (see [the incubator doc](../../docs/operations/incubator-repo.md#merging-an-approved-run)). It reports one outcome, `merged`.

## opportunity.assess

One `product_researcher` step writes `ideas/<idea id>/opportunity-assessment.md`, then the
operator decides at the acceptance gate. The file starts with this front matter, and the worker
refuses to commit it if it does not parse:

```
---
verdict: pursue    # pursue, park or drop
score: 70          # whole number, 0 to 100
---
```

The run context also carries the idea's `title`, `description` and `tags`. The prompt shows at
most 8,000 characters of context, so a very long description is cut.

When the operator decides the gate, the engine reads the document at the commit the approval is
bound to, checks its hash, and copies `verdict` and `score` to the idea in the same transaction.
Approve sets the idea to `accepted`, reject to `rejected`; asking for changes leaves it
`assessing`. An assessment whose front matter does not parse cannot be approved, only rejected or
sent back. If the run fails or is cancelled, the idea goes back to `captured` so it can be
assessed again, and the engine audits this as `idea.released`.

## product.define

Stage 2 for a promoted product, started by **Define product** on the product page. The `draft`
parallel step runs `prd` and `personas` as branches, which do not read each other. Then `scope`
reads both and writes the MVP and the stories. Every document goes under
`products/<product id>/docs/product/`, and the operator decides at the Product scope gate, which
binds the documents of all three steps:

| Step | Role (tool profile) | Writes | Artefact type |
|---|---|---|---|
| `prd` | `product_manager` (`author`) | `prd.md` | `product_prd` |
| `personas` | `ux_researcher` (`research`) | `personas.md` | `product_personas` |
| `scope` | `product_manager` (`author`) | `mvp.md` | `product_scope` |
| `scope` | `product_manager` (`author`) | `stories/*.md` | `product_story` |

The run context carries `productId`, `ideaId`, the product's `name` and the idea's `title`,
`description` and `tags`. Both tool profiles can write only the paths a step declares, so the
agents cannot write anywhere else. The `research` profile can also search and fetch from the web.

Each story starts with this front matter and has an `## Acceptance criteria` section with at least
one list item. The worker refuses to commit a story that does not:

```
---
id: US-001
title: Capture an idea from the command line
---
```

The decision sets the product's status: approve makes it `defined`, reject sets it back to
`draft`, and asking for changes returns to `draft`, where both branches run again with the reason,
and leaves it `defining`. If the run fails or is cancelled, the product goes back to `draft` so it
can be defined again, and the engine audits this as `product.released`.
