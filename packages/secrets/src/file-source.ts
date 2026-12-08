import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import type { SecretSource } from "./resolver.ts";

/**
 * A dotenv-style file. Keep it outside any repo or workspace an agent can read (06 §3).
 * A missing file is an empty source, so one config works on machines without it.
 */
export function fileSource(path: string): SecretSource {
	let parsed: Promise<Record<string, string | undefined>> | undefined;
	const load = async () => {
		try {
			return parseEnv(await readFile(path, "utf8"));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
			throw error;
		}
	};
	return {
		get: async (name) => {
			parsed ??= load();
			return (await parsed)[name] || undefined;
		},
	};
}
