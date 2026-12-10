// `ai/models.yaml`: the models each runtime profile may use (#202).
import { join } from "node:path";
import { z } from "zod";
import { RUNTIME_PROFILES, type RuntimeProfileId } from "../agent-runtime.ts";
import type { ModelChoice, ModelRegistry } from "../model-router.ts";
import { readYaml } from "./config-file.ts";

const ModelName = z
	.string()
	.regex(/^[a-z][a-z0-9.-]*$/, "must be a model name or alias, like sonnet");

const ModelsFile = z.strictObject({
	profiles: z.partialRecord(
		z.enum(RUNTIME_PROFILES),
		z.strictObject({ models: z.array(ModelName).min(1) }),
	),
});

/** The registry `ai/models.yaml` describes. */
export class ModelCatalog implements ModelRegistry {
	readonly #models: ReadonlyMap<RuntimeProfileId, readonly string[]>;

	constructor(models: ReadonlyMap<RuntimeProfileId, readonly string[]>) {
		this.#models = models;
	}

	models(profile: RuntimeProfileId): readonly string[] {
		return this.#models.get(profile) ?? [];
	}

	allows(choice: ModelChoice): boolean {
		return this.models(choice.runtimeProfile).includes(choice.model);
	}
}

/** Loads `aiDir/models.yaml`. Throws `ConfigFileError` naming the file and field. */
export function loadModels(aiDir: string): ModelCatalog {
	const file = readYaml({ path: join(aiDir, "models.yaml") }, ModelsFile);
	const entries = Object.entries(file.profiles) as [RuntimeProfileId, { models: string[] }][];
	return new ModelCatalog(new Map(entries.map(([profile, { models }]) => [profile, models])));
}
