# Workflow definitions

Each `<key>.yaml` here is a workflow the API registers when it starts. The file name must equal
the `key`. A bad file stops the API at startup and names the file.

A registered version never changes. To change a workflow, raise `version`; runs already started
stay on the version they began with.

## Step variables

An `agent_task` step may use `{ideaId}` in `instructions` and in `produces[].path`. The worker
fills it in from the run context just before the job starts, and refuses the job if the context
has no valid id. Any other `{name}` in those fields is rejected when the definition loads, so do
not put literal braces in instructions.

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
