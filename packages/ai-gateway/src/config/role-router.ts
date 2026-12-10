// The ModelRouter the API uses when it leases an agent step (#203). Both inputs were checked
// against `ai/models.yaml` when they loaded, so routing only picks between them.
import type { ModelChoice, ModelRouter, RouteTarget } from "../model-router.ts";
import { ROLE_RUNTIME_PROFILE, type RoleRegistry } from "./role-files.ts";

/** The step's own model wins over its role's default; every role runs on the subscription. */
export function createModelRouter(config: { roles: RoleRegistry }): ModelRouter {
	return {
		route(target: RouteTarget): ModelChoice | undefined {
			const setup = config.roles.setupFor(target.role);
			if (!setup) return undefined;
			return { runtimeProfile: ROLE_RUNTIME_PROFILE, model: target.model ?? setup.model };
		},
	};
}
