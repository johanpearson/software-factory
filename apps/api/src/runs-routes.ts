import { ListRunsQuery, StartRunRequest } from "@factory/contracts";
import { ForbiddenError, type WorkflowEngine } from "@factory/engine";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { UnauthenticatedError } from "./auth/index.ts";

export interface RunsDeps {
	engine: Pick<WorkflowEngine, "runs">;
	/** The only repository the run page links to. Absent means no links. */
	incubatorRepo?: string;
}

const IdParams = z.object({ id: z.uuid() });

// The global auth guard has already rejected anonymous callers and, for sessions, missing CSRF tokens.
export function registerRunRoutes(app: FastifyInstance, deps: RunsDeps): void {
	const { engine } = deps;
	const links = { repos: deps.incubatorRepo ? [deps.incubatorRepo] : [] };

	app.get("/runs", async (request) => ({
		runs: await engine.runs.list(ListRunsQuery.parse(request.query)),
	}));

	app.get("/runs/:id", async (request) =>
		engine.runs.get(IdParams.parse(request.params).id, links),
	);

	// The engine writes the audit event in the same transaction as the run.
	app.post("/runs", async (request, reply) => {
		if (!request.auth) throw new UnauthenticatedError();
		// A worker token passes the guard but must not start work for itself.
		if (request.auth.actor.type !== "operator")
			throw new ForbiddenError("only the operator starts runs");
		const body = StartRunRequest.parse(request.body);
		return reply.code(201).send(await engine.runs.start(body, request.auth.actor));
	});

	// The engine refuses non-operators, a run that is not finished, and writes the audit event.
	app.post("/runs/:id/archive", async (request) => {
		if (!request.auth) throw new UnauthenticatedError();
		return engine.runs.archive(IdParams.parse(request.params).id, request.auth.actor);
	});
}
