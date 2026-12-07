import { fileURLToPath } from "node:url";
import { z } from "zod";
import { isPasswordHash, isTotpSecret } from "./auth/index.ts";

/** Non-secret settings only. Secrets come from the resolver in @factory/secrets. */
const Config = z.object({
	API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
	// Localhost only until hosting is decided (ADR 0003).
	API_HOST: z.enum(["127.0.0.1", "localhost", "::1"]).default("127.0.0.1"),
	LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal", "silent"]).default("info"),
	// The repository that holds documents for ideas without a product repo (docs/operations/incubator-repo.md).
	// With GITHUB_TOKEN it enables artefact verification and the content endpoint.
	FACTORY_INCUBATOR_REPO: z
		.string()
		.regex(/^[\w.-]+\/[\w.-]+$/, "expected owner/name")
		.optional(),
	// Roles, prompts and shipped workflow definitions. The default is this checkout's `ai/`.
	FACTORY_AI_DIR: z
		.string()
		.min(1)
		.default(() => fileURLToPath(new URL("../../../ai", import.meta.url))),
	// A dotenv file outside the repo that holds secrets (06 §3). Optional: the environment also works.
	FACTORY_SECRETS_FILE: z.string().min(1).optional(),
});
export type Config = z.infer<typeof Config>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
	return Config.parse(env);
}

// Format checks for secrets the resolver returns. Run them at the point of use.
export const operatorPasswordHash = z
	.string()
	.refine(isPasswordHash, "OPERATOR_PASSWORD_HASH is not a hash from auth:setup");
export const operatorTotpSecret = z
	.string()
	.refine(isTotpSecret, "OPERATOR_TOTP_SECRET is not a base32 secret");
