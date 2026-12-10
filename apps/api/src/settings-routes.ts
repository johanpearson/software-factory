import { WorkerSettings } from "@factory/contracts";
import { type Actor, ForbiddenError, type WorkflowEngine } from "@factory/engine";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { UnauthenticatedError } from "./auth/index.ts";

export interface SettingsDeps {
	engine: Pick<WorkflowEngine, "settings">;
}

// Settings are the operator's: a worker token must not read or change its own limits.
function operatorOf(request: FastifyRequest): Actor {
	if (!request.auth) throw new UnauthenticatedError();
	const { actor } = request.auth;
	if (actor.type !== "operator") throw new ForbiddenError("operator credentials required");
	return actor;
}

export function registerSettingsRoutes(app: FastifyInstance, deps: SettingsDeps): void {
	const { engine } = deps;

	app.get("/settings/worker", async (request) => {
		operatorOf(request);
		return engine.settings.worker();
	});

	app.post("/settings/worker", async (request) => {
		const actor = operatorOf(request);
		return engine.settings.updateWorker(WorkerSettings.parse(request.body), actor);
	});
}
