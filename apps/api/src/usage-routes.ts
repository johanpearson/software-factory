import { UsageQuery } from "@factory/contracts";
import type { WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";

export interface UsageDeps {
	engine: Pick<WorkflowEngine, "getUsageSummary" | "getOverview">;
}

// Read-only. The global auth guard has already rejected anonymous callers.
export function registerUsageRoutes(app: FastifyInstance, deps: UsageDeps): void {
	const { engine } = deps;
	app.get("/usage", async (request) => engine.getUsageSummary(UsageQuery.parse(request.query)));
	app.get("/overview", async () => engine.getOverview());
}
