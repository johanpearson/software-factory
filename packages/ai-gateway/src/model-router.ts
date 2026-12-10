// Which runtime profile and model a session uses. `ai/models.yaml` fills in the registry
// (config/models-file.ts); #203 routes per job.
import type { RuntimeProfileId } from "./agent-runtime.ts";

export interface ModelChoice {
	runtimeProfile: RuntimeProfileId;
	/** The model name as the runtime understands it, such as "sonnet". */
	model: string;
}

/** The models the factory may use, by runtime profile. */
export interface ModelRegistry {
	models(profile: RuntimeProfileId): readonly string[];
	/** Whether the profile may use the model. */
	allows(choice: ModelChoice): boolean;
}

/** Picks the profile and model for a role's step. */
export interface ModelRouter {
	route(target: { role: string; stepKey?: string }): ModelChoice;
}
