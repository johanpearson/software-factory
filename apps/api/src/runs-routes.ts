import { ListRunsQuery, StartRunRequest } from "@factory/contracts";
import { ForbiddenError, type WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { UnauthenticatedError } from "./auth/index.ts";

export interface RunsDeps {
	engine: Pick<WorkflowEngine, "listRuns" | "getRun" | "startRun" | "archiveRun">;
}

const IdParams = z.object({ id: z.uuid() });

// The global auth guard has already rejected anonymous callers and, for sessions, missing CSRF tokens.
export function registerRunRoutes(app: FastifyInstance, deps: RunsDeps): void {
	const { engine } = deps;

	app.get("/runs", async (request) => ({
		runs: await engine.listRuns(ListRunsQuery.parse(request.query)),
	}));

	app.get("/runs/:id", async (request) => engine.getRun(IdParams.parse(request.params).id));

	// The engine writes the audit event in the same transaction as the run.
	app.post("/runs", async (request, reply) => {
		if (!request.auth) throw new UnauthenticatedError();
		// A worker token passes the guard but must not start work for itself.
		if (request.auth.actor.type !== "operator")
			throw new ForbiddenError("only the operator starts runs");
		const body = StartRunRequest.parse(request.body);
		return reply.code(201).send(await engine.startRun(body, request.auth.actor));
	});

	// The engine refuses non-operators, a run that is not finished, and writes the audit event.
	app.post("/runs/:id/archive", async (request) => {
		if (!request.auth) throw new UnauthenticatedError();
		return engine.archiveRun(IdParams.parse(request.params).id, request.auth.actor);
	});
}
