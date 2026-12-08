// Prints a one-time worker enrolment code. Run by hand on the operator machine, which is
// already trusted with the database credentials in .env: `pnpm --filter @factory/api worker:code`.
// The engine writes the audit event, so this path leaves the same trail as the HTTP route.
import { WorkflowEngine } from "@factory/engine";
import { reveal } from "@factory/secrets";
import { bootstrap } from "./bootstrap.ts";

const databaseUrl = reveal(await bootstrap(process.env).secrets.require("APP_DATABASE_URL"));

const engine = new WorkflowEngine({ connectionString: databaseUrl });
await engine.start();
try {
	const { code, expiresAt } = await engine.workers.createEnrolmentCode({
		type: "operator",
		id: "operator",
	});
	console.log(`Enrolment code (works once, expires ${expiresAt.toISOString()}):\n\n${code}\n`);
} finally {
	await engine.stop();
}
