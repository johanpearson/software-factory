// Roles live in `ai/roles/<role>.yaml` and their prompt text in `ai/prompts/` (09 §1). The API and
// the worker load them at start, so a bad file stops the process there, with the file name, instead
// of failing a job hours later. The file name is the role name: a step says `role: backend_developer`.
import { basename, join } from "node:path";
import { z } from "zod";
import type { RuntimeProfileId } from "../agent-runtime.ts";
import type { ModelRegistry } from "../model-router.ts";
import { ConfigFileError, listYaml, readText, readYaml } from "./config-file.ts";

/** The tool profile a role's sessions run with; the worker defines what each grants. */
export const ToolProfileName = z.enum(["research", "author", "develop", "review"]);
export type ToolProfileName = z.infer<typeof ToolProfileName>;

/** Roles name no profile yet, so all run on the subscription (ADR 0014); #203 routes per job. */
export const ROLE_RUNTIME_PROFILE: RuntimeProfileId = "claude-code/subscription";

const ROLE_NAME = /^[a-z][a-z0-9_]*$/;

const RoleFile = z.strictObject({
	profile: ToolProfileName,
	/** Checked against `ai/models.yaml` after parsing. */
	model: z.string().min(1),
	/** File name inside `ai/prompts/`, not a path. */
	prompt: z
		.string()
		.regex(/^[a-z][a-z0-9_-]*\.md$/, "must be a file name in ai/prompts/, like role.md"),
});

export interface RoleSetup {
	profile: ToolProfileName;
	/** The role's default model; a workflow step may override it. */
	model: string;
	/** Prompt text appended to the session's system prompt. */
	prompt: string;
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

interface RoleSource {
	aiDir: string;
	file: string;
	models: ModelRegistry;
}

/** The model must be one the role's runtime profile may use. */
function checkModel(source: RoleSource & { path: string; model: string }): void {
	const { models, model, path } = source;
	if (models.allows({ runtimeProfile: ROLE_RUNTIME_PROFILE, model })) return;
	const known = models.models(ROLE_RUNTIME_PROFILE).join(", ");
	throw new ConfigFileError({
		file: path,
		problem: `model: "${model}" is not in ai/models.yaml for ${ROLE_RUNTIME_PROFILE} (${known})`,
	});
}

/** One role file and the prompt it points to. */
function loadRole(source: RoleSource): [name: string, setup: RoleSetup] {
	const path = join(source.aiDir, "roles", source.file);
	const name = basename(source.file, ".yaml");
	if (!ROLE_NAME.test(name)) {
		throw new ConfigFileError({
			file: path,
			problem: "the file name must be lower snake_case, like backend_developer.yaml",
		});
	}
	const data = readYaml({ path }, RoleFile);
	checkModel({ ...source, path, model: data.model });
	const promptPath = join(source.aiDir, "prompts", data.prompt);
	const prompt = readText({ path: promptPath }).trim();
	if (prompt === "")
		throw new ConfigFileError({ file: promptPath, problem: "the prompt is empty" });
	return [name, { profile: data.profile, model: data.model, prompt }];
}

/** Loads and validates every role under `aiDir`. Throws `ConfigFileError` naming the first bad file. */
export function loadRoles(aiDir: string, models: ModelRegistry): RoleRegistry {
	const rolesDir = join(aiDir, "roles");
	const files = listYaml({ path: rolesDir });
	if (files.length === 0)
		throw new ConfigFileError({ file: rolesDir, problem: "no role files found" });
	return new RoleRegistry(new Map(files.map((file) => loadRole({ aiDir, file, models }))));
}
