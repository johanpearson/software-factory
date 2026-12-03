import { createDb } from "@factory/db";
import { WorkflowEngine } from "@factory/engine";
import { buildApp } from "./app.ts";
import { createOperatorAuth, createWorkerAuthenticate, firstOf } from "./auth/index.ts";
import { bootstrap } from "./bootstrap.ts";
import { operatorPasswordHash, operatorTotpSecret } from "./config.ts";

const { config, secrets, log } = bootstrap(process.env);
const databaseUrl = await secrets.require("APP_DATABASE_URL");
const passwordHash = operatorPasswordHash.parse(await secrets.require("OPERATOR_PASSWORD_HASH"));
const totpSecret = operatorTotpSecret.parse(await secrets.require("OPERATOR_TOTP_SECRET"));

const engine = new WorkflowEngine({ connectionString: databaseUrl });
await engine.start();
const handle = createDb(databaseUrl);

const operatorAuth = createOperatorAuth({
	handle,
	passwordHash: passwordHash,
	totpSecret: totpSecret,
});
const app = buildApp(
	{
		engine,
		auth: {
			...operatorAuth,
			authenticate: firstOf(operatorAuth.authenticate, createWorkerAuthenticate(engine)),
		},
	},
	log,
);
app.addHook("onClose", async () => {
	await engine.stop();
	await handle.close();
});

await app.listen({ port: config.API_PORT, host: config.API_HOST });
