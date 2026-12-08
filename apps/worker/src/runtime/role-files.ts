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
	constructor(failure: { file: string; problem: string }) {
		super(`${failure.file}: ${failure.problem}`);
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

/** A file or directory on disk, named so the functions below do not take bare strings. */
interface At {
	path: string;
}

function readFile({ path }: At): string {
	try {
		return readFileSync(path, "utf8");
	} catch (err) {
		throw new RoleFileError({
			file: path,
			problem: `cannot read the file (${(err as Error).message})`,
		});
	}
}

function listRoleFiles({ path: rolesDir }: At): string[] {
	let files: string[];
	try {
		files = readdirSync(rolesDir)
			.filter((f) => f.endsWith(".yaml"))
			.sort();
	} catch (err) {
		throw new RoleFileError({
			file: rolesDir,
			problem: `cannot list the roles (${(err as Error).message})`,
		});
	}
	if (files.length === 0)
		throw new RoleFileError({ file: rolesDir, problem: "no role files found" });
	return files;
}

function parseRoleYaml({ path }: At): z.infer<typeof RoleFile> {
	let raw: unknown;
	try {
		raw = parseYaml(readFile({ path }));
	} catch (err) {
		if (err instanceof RoleFileError) throw err;
		throw new RoleFileError({ file: path, problem: `invalid YAML (${(err as Error).message})` });
	}
	const parsed = RoleFile.safeParse(raw);
	if (parsed.success) return parsed.data;
	const problems = parsed.error.issues
		.map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`)
		.join("; ");
	throw new RoleFileError({ file: path, problem: problems });
}

/** One role file and the prompt it points to. */
function loadRole(source: { aiDir: string; file: string }): [name: string, setup: RoleSetup] {
	const path = join(source.aiDir, "roles", source.file);
	const name = basename(source.file, ".yaml");
	if (!ROLE_NAME.test(name)) {
		throw new RoleFileError({
			file: path,
			problem: "the file name must be lower snake_case, like backend_developer.yaml",
		});
	}
	const data = parseRoleYaml({ path });
	const promptPath = join(source.aiDir, "prompts", data.prompt);
	const prompt = readFile({ path: promptPath }).trim();
	if (prompt === "") throw new RoleFileError({ file: promptPath, problem: "the prompt is empty" });
	return [name, { profile: data.profile, model: data.model, prompt }];
}

/** Loads and validates every role under `aiDir`. Throws `RoleFileError` naming the first bad file. */
export function loadRoles(aiDir: string): RoleRegistry {
	const files = listRoleFiles({ path: join(aiDir, "roles") });
	return new RoleRegistry(new Map(files.map((file) => loadRole({ aiDir, file }))));
}
