// `pnpm db:migrate`: applies migrations as the owner role, then enables the app role's login.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { enableAppRoleLogin, runMigrations } from "./migrate.ts";

const envFile = fileURLToPath(new URL("../../../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const Env = z.object({
	DATABASE_URL: z.url(),
	APP_DATABASE_PASSWORD: z.string().min(12).optional(),
});
const env = Env.parse(process.env);

await runMigrations(env.DATABASE_URL);
console.log("migrations applied");

if (env.APP_DATABASE_PASSWORD) {
	await enableAppRoleLogin(env.DATABASE_URL, env.APP_DATABASE_PASSWORD);
	console.log("app role login enabled");
} else {
	console.log("APP_DATABASE_PASSWORD not set; app role stays NOLOGIN");
}
