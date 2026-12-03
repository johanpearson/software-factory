import { createDb } from "@factory/db";
import { WorkflowEngine } from "@factory/engine";
import { buildApp } from "./app.ts";
import { createOperatorAuth, createWorkerAuthenticate, firstOf } from "./auth/index.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig(process.env);
if (!config.APP_DATABASE_URL) throw new Error("APP_DATABASE_URL is required");
if (!config.OPERATOR_PASSWORD_HASH || !config.OPERATOR_TOTP_SECRET) {
	throw new Error(
		"OPERATOR_PASSWORD_HASH and OPERATOR_TOTP_SECRET are required; run `pnpm --filter @factory/api auth:setup`",
	);
}

const engine = new WorkflowEngine({ connectionString: config.APP_DATABASE_URL });
await engine.start();
const handle = createDb(config.APP_DATABASE_URL);

const operatorAuth = createOperatorAuth({
	handle,
	passwordHash: config.OPERATOR_PASSWORD_HASH,
	totpSecret: config.OPERATOR_TOTP_SECRET,
});
const app = buildApp({
	engine,
	auth: {
		...operatorAuth,
		authenticate: firstOf(operatorAuth.authenticate, createWorkerAuthenticate(engine)),
	},
});
app.addHook("onClose", async () => {
	await engine.stop();
	await handle.close();
});

await app.listen({ port: config.API_PORT, host: config.API_HOST });
