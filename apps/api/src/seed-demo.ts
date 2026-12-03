// Starts one run that waits at an approval, so the dashboard has something to show before a
// worker exists. Run by hand against your local database: `pnpm --filter @factory/api seed:demo`.
import { WorkflowEngine } from "@factory/engine";
import { loadConfig } from "./config.ts";

const config = loadConfig(process.env);
if (!config.APP_DATABASE_URL) throw new Error("APP_DATABASE_URL is required");

const engine = new WorkflowEngine({ connectionString: config.APP_DATABASE_URL });
await engine.start();
try {
	const actor = { type: "system", id: "seed-demo" } as const;
	// Re-registering the same content is a no-op, so the script is safe to run twice.
	await engine.registerDefinition(
		{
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
		},
		actor,
	);
	const { runId } = await engine.startRun({ definitionKey: "demo.approval" }, actor);
	console.log(`Started run ${runId}. Open http://127.0.0.1:5173/#/approvals`);
} finally {
	await engine.stop();
}
