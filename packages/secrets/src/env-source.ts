import type { SecretSource } from "./resolver.ts";

export function envSource(env: NodeJS.ProcessEnv): SecretSource {
	return { get: async (name) => env[name] || undefined };
}
