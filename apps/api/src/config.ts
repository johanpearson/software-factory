import { z } from "zod";
import { isPasswordHash, isTotpSecret } from "./auth/index.ts";

const Config = z.object({
	API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
	// Localhost only until hosting is decided (ADR 0003).
	API_HOST: z.enum(["127.0.0.1", "localhost", "::1"]).default("127.0.0.1"),
	// The app role (factory_app), never the owner role that runs migrations.
	APP_DATABASE_URL: z.url().optional(),
	// Operator credentials (ADR 0003). Generate with `pnpm --filter @factory/api auth:setup`.
	// Both are secrets: keep them in .env, never in git or logs.
	OPERATOR_PASSWORD_HASH: z
		.string()
		.refine(isPasswordHash, "not a hash from auth:setup")
		.optional(),
	OPERATOR_TOTP_SECRET: z.string().refine(isTotpSecret, "not a base32 secret").optional(),
});
export type Config = z.infer<typeof Config>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
	return Config.parse(env);
}
