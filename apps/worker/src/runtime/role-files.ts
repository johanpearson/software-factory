// Roles live in `ai/roles/<role>.yaml` and their prompt text in `ai/prompts/` (09 §1). Loading
// happens once at worker start so a bad file stops the worker there, with the file name, instead of
// failing a job hours later. The file name is the role name: a step says `role: backend_developer`.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { ToolProfileName } from "./tool-profiles.ts";

const ROLE_NAME = /^[a-z][a-z0-9_]*$/;

const RoleFile = z.strictObject({
	profile: ToolProfileName,
	model: z.enum(["sonnet", "opus"]),
	/** File name inside `ai/prompts/`, not a path. */
	prompt: z
		.string()
		.regex(/^[a-z][a-z0-9_-]*\.md$/, "must be a file name in ai/prompts/, like role.md"),
});

export interface RoleSetup {
	profile: ToolProfileName;
	model: "sonnet" | "opus";
	/** Prompt text appended to the session's system prompt. */
	prompt: string;
}

export class RoleFileError extends Error {
	constructor(file: string, problem: string) {
		super(`${file}: ${problem}`);
		this.name = "RoleFileError";
	}
}

export class RoleRegistry {
	readonly #roles: ReadonlyMap<string, RoleSetup>;

	constructor(roles: ReadonlyMap<string, RoleSetup>) {
		this.#roles = roles;
	}

	/** An unknown role gets nothing: the caller fails the job without a retry. */
	setupFor(role: string): RoleSetup | undefined {
		return this.#roles.get(role);
	}

	get names(): string[] {
		return [...this.#roles.keys()].sort();
	}
}

function readFile(path: string): string {
	try {
		return readFileSync(path, "utf8");
	} catch (err) {
		throw new RoleFileError(path, `cannot read the file (${(err as Error).message})`);
	}
}

/** Loads and validates every role under `aiDir`. Throws `RoleFileError` naming the first bad file. */
export function loadRoles(aiDir: string): RoleRegistry {
	const rolesDir = join(aiDir, "roles");
	let files: string[];
	try {
		files = readdirSync(rolesDir)
			.filter((f) => f.endsWith(".yaml"))
			.sort();
	} catch (err) {
		throw new RoleFileError(rolesDir, `cannot list the roles (${(err as Error).message})`);
	}
	if (files.length === 0) throw new RoleFileError(rolesDir, "no role files found");

	const roles = new Map<string, RoleSetup>();
	for (const file of files) {
		const path = join(rolesDir, file);
		const name = basename(file, ".yaml");
		if (!ROLE_NAME.test(name)) {
			throw new RoleFileError(
				path,
				"the file name must be lower snake_case, like backend_developer.yaml",
			);
		}
		let raw: unknown;
		try {
			raw = parseYaml(readFile(path));
		} catch (err) {
			if (err instanceof RoleFileError) throw err;
			throw new RoleFileError(path, `invalid YAML (${(err as Error).message})`);
		}
		const parsed = RoleFile.safeParse(raw);
		if (!parsed.success) {
			const problems = parsed.error.issues
				.map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`)
				.join("; ");
			throw new RoleFileError(path, problems);
		}
		const promptPath = join(aiDir, "prompts", parsed.data.prompt);
		const prompt = readFile(promptPath).trim();
		if (prompt === "") throw new RoleFileError(promptPath, "the prompt is empty");
		roles.set(name, { profile: parsed.data.profile, model: parsed.data.model, prompt });
	}
	return new RoleRegistry(roles);
}
