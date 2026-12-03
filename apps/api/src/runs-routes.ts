import { ListRunsQuery } from "@factory/contracts";
import type { WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

export interface RunsDeps {
	engine: Pick<WorkflowEngine, "listRuns" | "getRun">;
}

const IdParams = z.object({ id: z.uuid() });

// Read-only. The global auth guard has already rejected anonymous callers.
export function registerRunRoutes(app: FastifyInstance, deps: RunsDeps): void {
	const { engine } = deps;

	app.get("/runs", async (request) => ({
		runs: await engine.listRuns(ListRunsQuery.parse(request.query)),
	}));

	app.get("/runs/:id", async (request) => engine.getRun(IdParams.parse(request.params).id));
}
