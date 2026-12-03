// Starts a demo run so the dashboard has something to show. Run by hand against your local
// database:
//   pnpm --filter @factory/api seed:demo          a run waiting at an approval (no worker needed)
//   pnpm --filter @factory/api seed:demo agent    an agent writes and commits a file, then waits
//                                                 at an approval (needs the worker, issue #14)
import { WorkflowEngine } from "@factory/engine";
import { loadConfig } from "./config.ts";

const approvalOnly = {
	key: "demo.approval",
	version: 1,
	start: "review",
	steps: {
		review: {
			type: "approval",
			kind: "stage_gate",
			risk: "low",
			requestedAction: "Approve the demo brief",
			reason: "Seeded by seed:demo to try the dashboard",
			next: [
				{ when: { outcome: "approved" }, to: "$succeed" },
				{ when: { outcome: "changes_requested" }, to: "review" },
				{ when: { outcome: "rejected" }, to: "$fail" },
			],
		},
	},
} as const;

// The Phase 1a exit workflow (ADR 0004). `backend_developer` is used because its tool profile can
// run `git commit`; the author profiles cannot, and the worker does not commit for them yet.
const agentThenApproval = {
	key: "demo.agent_task",
	version: 1,
	start: "write",
	steps: {
		write: {
			type: "agent_task",
			role: "backend_developer",
			instructions: [
				"Create the file docs/demo-brief.md in the current directory.",
				"It is a short product brief for an imaginary tool that tells a solo developer which of their GitHub issues to do next: one title line, one paragraph, and three bullet points.",
				"Then run `git add docs/demo-brief.md` and `git commit -m 'docs: add demo brief'`.",
				"Finish by naming the file and the commit message in one sentence.",
			].join("\n"),
			next: [{ to: "review" }],
		},
		review: {
			type: "approval",
			kind: "stage_gate",
			risk: "low",
			requestedAction: "Approve the agent's demo brief",
			reason:
				"The agent wrote docs/demo-brief.md and committed it on this run's branch (factory/run-<run id>) in the demo repository. Read it there before you decide.",
			next: [
				{ when: { outcome: "approved" }, to: "$succeed" },
				{ when: { outcome: "changes_requested" }, to: "write" },
				{ when: { outcome: "rejected" }, to: "$fail" },
			],
		},
	},
} as const;

const config = loadConfig(process.env);
if (!config.APP_DATABASE_URL) throw new Error("APP_DATABASE_URL is required");

const definition = process.argv[2] === "agent" ? agentThenApproval : approvalOnly;
const engine = new WorkflowEngine({ connectionString: config.APP_DATABASE_URL });
await engine.start();
try {
	const actor = { type: "system", id: "seed-demo" } as const;
	// Re-registering the same content is a no-op, so the script is safe to run twice.
	await engine.registerDefinition(definition, actor);
	const { runId } = await engine.startRun({ definitionKey: definition.key }, actor);
	console.log(`Started run ${runId}. Open http://127.0.0.1:5173/#/runs/${runId}`);
} finally {
	await engine.stop();
}
