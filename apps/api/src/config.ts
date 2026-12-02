import { z } from "zod";

const Config = z.object({
	API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
	// Localhost only until hosting is decided (ADR 0003).
	API_HOST: z.enum(["127.0.0.1", "localhost", "::1"]).default("127.0.0.1"),
});
export type Config = z.infer<typeof Config>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
	return Config.parse(env);
}
