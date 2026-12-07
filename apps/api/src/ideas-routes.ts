import { CreateIdeaRequest, ListIdeasQuery } from "@factory/contracts";
import type { Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { UnauthenticatedError } from "./auth/index.ts";

export interface IdeasDeps {
	engine: Pick<WorkflowEngine, "createIdea" | "listIdeas" | "getIdea" | "startIdeaAssessment">;
}

const IdParams = z.object({ id: z.uuid() });

// The global auth guard has already rejected anonymous callers and, for sessions, a missing CSRF
// token. The engine refuses non-operator actors, so there is one place that decides who may write.
export function registerIdeaRoutes(app: FastifyInstance, deps: IdeasDeps): void {
	const { engine } = deps;

	function actorOf(request: FastifyRequest): Actor {
		if (!request.auth) throw new UnauthenticatedError();
		return request.auth.actor;
	}

	app.get("/ideas", async (request) => {
		actorOf(request);
		return { ideas: await engine.listIdeas(ListIdeasQuery.parse(request.query)) };
	});

	app.get("/ideas/:id", async (request) => {
		actorOf(request);
		return engine.getIdea(IdParams.parse(request.params).id);
	});

	app.post("/ideas", async (request, reply) => {
		const actor = actorOf(request);
		return reply
			.code(201)
			.send(await engine.createIdea(CreateIdeaRequest.parse(request.body), actor));
	});

	// Starts the opportunity.assess workflow with the idea id in the run's context.
	app.post("/ideas/:id/assessment", async (request, reply) => {
		const actor = actorOf(request);
		const { id } = IdParams.parse(request.params);
		return reply.code(201).send(await engine.startIdeaAssessment(id, actor));
	});
}
