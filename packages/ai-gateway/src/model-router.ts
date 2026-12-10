// Which runtime profile and model a session uses. #202 fills in the registry from config files
// that the API and the worker share; #203 routes per job.
import type { RuntimeProfileId } from "./agent-runtime.ts";

export interface ModelChoice {
	runtimeProfile: RuntimeProfileId;
	/** The model name as the runtime understands it, such as "sonnet". */
	model: string;
}

/** The models the factory may use, by runtime profile. */
export interface ModelRegistry {
	models(profile: RuntimeProfileId): readonly string[];
}

/** Picks the profile and model for a role's step. */
export interface ModelRouter {
	route(target: { role: string; stepKey?: string }): ModelChoice;
}
