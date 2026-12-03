// Prints a one-time worker enrolment code. Run by hand on the operator machine, which is
// already trusted with the database credentials in .env: `pnpm --filter @factory/api worker:code`.
// The engine writes the audit event, so this path leaves the same trail as the HTTP route.
import { WorkflowEngine } from "@factory/engine";
import { loadConfig } from "./config.ts";

const config = loadConfig(process.env);
if (!config.APP_DATABASE_URL) throw new Error("APP_DATABASE_URL is required");

const engine = new WorkflowEngine({ connectionString: config.APP_DATABASE_URL });
await engine.start();
try {
	const { code, expiresAt } = await engine.createEnrolmentCode({
		type: "operator",
		id: "operator",
	});
	console.log(`Enrolment code (works once, expires ${expiresAt.toISOString()}):\n\n${code}\n`);
} finally {
	await engine.stop();
}
