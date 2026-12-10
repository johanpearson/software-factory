// Which runtime profile and model a session uses. `ai/models.yaml` fills in the registry
// (config/models-file.ts); the API routes each agent step once, when it leases the job (#203).
import type { Execution } from "@factory/contracts";
import type { RuntimeProfileId } from "./agent-runtime.ts";

/** A runtime profile and a model name as that runtime understands it, such as "sonnet". */
export type ModelChoice = Execution;

/** The models the factory may use, by runtime profile. */
export interface ModelRegistry {
	models(profile: RuntimeProfileId): readonly string[];
	/** Whether the profile may use the model. */
	allows(choice: ModelChoice): boolean;
}

/** What routing looks at: the step's role and the step's own `model`, if it sets one. */
export interface RouteTarget {
	role: string;
	model?: string;
}

/** Picks the profile and model for an agent step. */
export interface ModelRouter {
	/** Undefined when no role file defines the role. */
	route(target: RouteTarget): ModelChoice | undefined;
}
