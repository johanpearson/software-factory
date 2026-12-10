import { UsageQuery } from "@factory/contracts";
import type { WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";

export interface UsageDeps {
	engine: Pick<WorkflowEngine, "usage">;
}

// Read-only. The global auth guard has already rejected anonymous callers.
export function registerUsageRoutes(app: FastifyInstance, deps: UsageDeps): void {
	const { engine } = deps;
	app.get("/usage", async (request) => engine.usage.summary(UsageQuery.parse(request.query)));
	app.get("/usage/cost", async () => engine.usage.cost());
	app.get("/overview", async () => engine.usage.overview());
}
