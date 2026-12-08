// Starts a demo run so the dashboard has something to show. Run by hand against your local
// database:
//   pnpm --filter @factory/api seed:demo          a run waiting at an approval (no worker needed)
//   pnpm --filter @factory/api seed:demo agent-slow   same, but waits first (kill test)
//   pnpm --filter @factory/api seed:demo artefact a no-Bash role writes a file; the worker commits
//                                                 and pushes it to the incubator (issue #51)
//   pnpm --filter @factory/api seed:demo agent    an agent writes and commits a file, then waits
//                                                 at an approval (needs the worker, issue #14)
import { WorkflowEngine } from "@factory/engine";
import { reveal } from "@factory/secrets";
import { bootstrap } from "./bootstrap.ts";
import {
	agentSlow,
	agentThenApproval,
	approvalOnly,
	artefactThenApproval,
} from "./demo-workflows.ts";

const databaseUrl = reveal(await bootstrap(process.env).secrets.require("APP_DATABASE_URL"));

const definition =
	process.argv[2] === "agent-slow"
		? agentSlow
		: process.argv[2] === "agent"
			? agentThenApproval
			: process.argv[2] === "artefact"
				? artefactThenApproval
				: approvalOnly;
const engine = new WorkflowEngine({ connectionString: databaseUrl });
await engine.start();
try {
	const actor = { type: "system", id: "seed-demo" } as const;
	// Re-registering the same content is a no-op, so the script is safe to run twice.
	await engine.runs.registerDefinition(definition, actor);
	const { runId } = await engine.runs.start({ definitionKey: definition.key }, actor);
	console.log(`Started run ${runId}. Open http://127.0.0.1:5173/#/runs/${runId}`);
} finally {
	await engine.stop();
}
