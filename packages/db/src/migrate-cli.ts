// `pnpm db:migrate`: applies migrations as the owner role, then enables the app role's login.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createSecretResolver, envSource, Redactor, reveal } from "@factory/secrets";
import { z } from "zod";
import { enableAppRoleLogin, runMigrations } from "./migrate.ts";

const envFile = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const secrets = createSecretResolver({
	sources: [envSource(process.env)],
	redactor: new Redactor(),
});
const databaseUrl = z.url().parse(reveal(await secrets.require("DATABASE_URL")));
const appPasswordSecret = await secrets.find("APP_DATABASE_PASSWORD");
const appPassword = z
	.string()
	.min(12)
	.optional()
	.parse(appPasswordSecret && reveal(appPasswordSecret));

await runMigrations(databaseUrl);
console.log("migrations applied");

if (appPassword) {
	await enableAppRoleLogin(databaseUrl, appPassword);
	console.log("app role login enabled");
} else {
	console.log("APP_DATABASE_PASSWORD not set; app role stays NOLOGIN");
}
