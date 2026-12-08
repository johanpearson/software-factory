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

## Step variables

An `agent_task` step may use `{ideaId}` in `instructions` and in `produces[].path`. The worker
fills it in from the run context just before the job starts, and refuses the job if the context
has no valid id. Any other `{name}` in those fields is rejected when the definition loads, so do
not put literal braces in instructions.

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
sent back.
