// Shipped workflow definitions live in `ai/workflows/<key>.yaml` (ADR 0009: definitions are data).
// The API registers them at startup. Registering is idempotent, so a restart changes nothing, and
// editing a registered version is refused: change the file's `version` instead.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
	issuesOf,
	loadModels,
	type ModelRegistry,
	ROLE_RUNTIME_PROFILE,
} from "@factory/ai-gateway";
import { WorkflowDefinition } from "@factory/contracts";
import { parse as parseYaml } from "yaml";

export class WorkflowFileError extends Error {
	override name = "WorkflowFileError";
	constructor(where: { file: string; problem: string }) {
		super(`${where.file}: ${where.problem}`);
	}
}

/**
 * Reads and validates every definition under `aiDir/workflows`. Names the first bad file. A step's
 * `model` must be in `ai/models.yaml`, which is read from the same directory unless given.
 */
export function loadWorkflowFiles(
	aiDir: string,
	models: ModelRegistry = loadModels(aiDir),
): WorkflowDefinition[] {
	const dir = join(aiDir, "workflows");
	let files: string[];
	try {
		files = readdirSync(dir)
			.filter((f) => f.endsWith(".yaml"))
			.sort();
	} catch (err) {
		throw new WorkflowFileError({
			file: dir,
			problem: `cannot list the workflows (${(err as Error).message})`,
		});
	}
	return files.map((file) => readDefinition({ dir, file, models }));
}

interface WorkflowSource {
	dir: string;
	file: string;
	models: ModelRegistry;
}

function readDefinition(source: WorkflowSource): WorkflowDefinition {
	const path = join(source.dir, source.file);
	let raw: unknown;
	try {
		raw = parseYaml(readFileSync(path, "utf8"));
	} catch (err) {
		throw new WorkflowFileError({
			file: path,
			problem: `cannot read as YAML (${(err as Error).message})`,
		});
	}
	const parsed = WorkflowDefinition.safeParse(raw);
	if (!parsed.success) throw new WorkflowFileError({ file: path, problem: issuesOf(parsed.error) });
	const problems = problemsWith(parsed.data, source);
	if (problems.length > 0)
		throw new WorkflowFileError({ file: path, problem: problems.join("; ") });
	return parsed.data;
}

/** What the schema cannot see: the file name and the model registry. */
function problemsWith(definition: WorkflowDefinition, source: WorkflowSource): string[] {
	// The key is how the engine looks it up; a file that disagrees with its name is a typo.
	const keyProblem =
		definition.key === basename(source.file, ".yaml")
			? []
			: [`the key "${definition.key}" must match the file name`];
	return [...keyProblem, ...unknownModels(definition, source.models)];
}

/**
 * One problem per step whose `model` override the registry does not allow. Steps run on the
 * roles' runtime profile until #203 lets the API choose one.
 */
function unknownModels(definition: WorkflowDefinition, models: ModelRegistry): string[] {
	const known = models.models(ROLE_RUNTIME_PROFILE).join(", ");
	return Object.entries(definition.steps).flatMap(([key, step]) => {
		if (step.type !== "agent_task" || step.model === undefined) return [];
		if (models.allows({ runtimeProfile: ROLE_RUNTIME_PROFILE, model: step.model })) return [];
		return [
			`steps.${key}.model: "${step.model}" is not in ai/models.yaml for ${ROLE_RUNTIME_PROFILE} (${known})`,
		];
	});
}
