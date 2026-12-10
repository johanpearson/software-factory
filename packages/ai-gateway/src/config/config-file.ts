// Reading the YAML files under `ai/`. Each problem names the file, so a bad file stops the process
// that loads it with a message the operator can act on.
import { readdirSync, readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import type { z } from "zod";

export class ConfigFileError extends Error {
	override name = "ConfigFileError";
	constructor(failure: { file: string; problem: string }) {
		super(`${failure.file}: ${failure.problem}`);
	}
}

/** A file or directory on disk, named so the functions here do not take bare strings. */
export interface At {
	path: string;
}

/** Runs a file-system call; its failure becomes an error naming the path and what failed. */
function onDisk<T>(at: At, attempt: { doing: string; run: () => T }): T {
	try {
		return attempt.run();
	} catch (err) {
		throw new ConfigFileError({
			file: at.path,
			problem: `cannot ${attempt.doing} (${(err as Error).message})`,
		});
	}
}

export function readText(at: At): string {
	return onDisk(at, { doing: "read the file", run: () => readFileSync(at.path, "utf8") });
}

/** The `.yaml` files in a directory, sorted, or an error naming the directory. */
export function listYaml(at: At): string[] {
	const names = onDisk(at, { doing: "list the files", run: () => readdirSync(at.path) });
	return names.filter((f) => f.endsWith(".yaml")).sort();
}

/** The `path: message` list of a failed parse, for one error line. */
export function issuesOf(error: z.ZodError): string {
	return error.issues.map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`).join("; ");
}

/** Reads a YAML file and validates it against `schema`. */
export function readYaml<T>(at: At, schema: z.ZodType<T>): T {
	let raw: unknown;
	try {
		raw = parseYaml(readText(at));
	} catch (err) {
		if (err instanceof ConfigFileError) throw err;
		throw new ConfigFileError({
			file: at.path,
			problem: `invalid YAML (${(err as Error).message})`,
		});
	}
	const parsed = schema.safeParse(raw);
	if (parsed.success) return parsed.data;
	throw new ConfigFileError({ file: at.path, problem: issuesOf(parsed.error) });
}
