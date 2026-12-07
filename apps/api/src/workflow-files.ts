// Shipped workflow definitions live in `ai/workflows/<key>.yaml` (ADR 0009: definitions are data).
// The API registers them at startup. Registering is idempotent, so a restart changes nothing, and
// editing a registered version is refused: change the file's `version` instead.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { WorkflowDefinition } from "@factory/contracts";
import { parse as parseYaml } from "yaml";

export class WorkflowFileError extends Error {
	override name = "WorkflowFileError";
	constructor(file: string, problem: string) {
		super(`${file}: ${problem}`);
	}
}

/** Reads and validates every definition under `aiDir/workflows`. Names the first bad file. */
export function loadWorkflowFiles(aiDir: string): WorkflowDefinition[] {
	const dir = join(aiDir, "workflows");
	let files: string[];
	try {
		files = readdirSync(dir)
			.filter((f) => f.endsWith(".yaml"))
			.sort();
	} catch (err) {
		throw new WorkflowFileError(dir, `cannot list the workflows (${(err as Error).message})`);
	}
	return files.map((file) => {
		const path = join(dir, file);
		let raw: unknown;
		try {
			raw = parseYaml(readFileSync(path, "utf8"));
		} catch (err) {
			throw new WorkflowFileError(path, `cannot read as YAML (${(err as Error).message})`);
		}
		const parsed = WorkflowDefinition.safeParse(raw);
		if (!parsed.success) {
			const problems = parsed.error.issues
				.map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`)
				.join("; ");
			throw new WorkflowFileError(path, problems);
		}
		// The key is how the engine looks it up; a file that disagrees with its name is a typo.
		if (parsed.data.key !== basename(file, ".yaml")) {
			throw new WorkflowFileError(path, `the key "${parsed.data.key}" must match the file name`);
		}
		return parsed.data;
	});
}
