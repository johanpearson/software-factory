import { loadModels, type ModelCatalog } from "./models-file.ts";
import { loadRoles, type RoleRegistry } from "./role-files.ts";

/** Everything under `ai/` that the API and the worker must agree on. */
export interface AiConfig {
	models: ModelCatalog;
	roles: RoleRegistry;
}

/** Loads `ai/models.yaml` and then the roles, whose models it checks. */
export function loadAiConfig(aiDir: string): AiConfig {
	const models = loadModels(aiDir);
	return { models, roles: loadRoles(aiDir, models) };
}
