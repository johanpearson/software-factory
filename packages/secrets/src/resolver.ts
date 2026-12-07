import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import type { Redactor } from "./redactor.ts";
import { Secret } from "./secret.ts";

/**
 * Every secret the factory reads, by name. Adding one here is the review point for a new
 * credential. Nothing else in the repo reads `process.env` for these.
 */
export const SECRET_NAMES = [
	"OPERATOR_PASSWORD_HASH",
	"OPERATOR_TOTP_SECRET",
	"DATABASE_URL",
	"APP_DATABASE_URL",
	"APP_DATABASE_PASSWORD",
	"FACTORY_WORKER_TOKEN",
	"GITHUB_TOKEN",
	"FACTORY_WORKER_GITHUB_TOKEN",
] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

/** Async so a Key Vault source can slot in later without changing callers. */
export interface SecretSource {
	get(name: SecretName): Promise<string | undefined>;
}

export function envSource(env: NodeJS.ProcessEnv): SecretSource {
	return { get: async (name) => env[name] || undefined };
}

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

export class MissingSecretError extends Error {
	constructor(readonly secretName: SecretName) {
		// Names only; the message must be safe to log.
		super(`secret ${secretName} is not set`);
		this.name = "MissingSecretError";
	}
}

export interface SecretResolver {
	/** The secret, or undefined when no source has it. */
	find(name: SecretName): Promise<Secret | undefined>;
	/** The secret, or MissingSecretError. */
	require(name: SecretName): Promise<Secret>;
}

/** Sources are tried in order; the first that has the name wins. */
export function createSecretResolver(options: {
	sources: readonly SecretSource[];
	redactor: Redactor;
}): SecretResolver {
	const find = async (name: SecretName) => {
		for (const source of options.sources) {
			const value = await source.get(name);
			if (value !== undefined) {
				// Registered at read time, so no value can reach a logger unmasked.
				options.redactor.add(value);
				return new Secret(value);
			}
		}
		return undefined;
	};
	return {
		find,
		async require(name) {
			const value = await find(name);
			if (value === undefined) throw new MissingSecretError(name);
			return value;
		},
	};
}
