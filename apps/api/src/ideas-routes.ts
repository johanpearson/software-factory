import { CreateIdeaRequest, ListIdeasQuery, UpdateIdeaRequest } from "@factory/contracts";
import type { Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { UnauthenticatedError } from "./auth/index.ts";

export interface IdeasDeps {
	engine: Pick<WorkflowEngine, "ideas">;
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
		return { ideas: await engine.ideas.list(ListIdeasQuery.parse(request.query)) };
	});

	app.get("/ideas/:id", async (request) => {
		actorOf(request);
		return engine.ideas.get(IdParams.parse(request.params).id);
	});

	app.post("/ideas", async (request, reply) => {
		const actor = actorOf(request);
		return reply
			.code(201)
			.send(await engine.ideas.create(CreateIdeaRequest.parse(request.body), actor));
	});

	// An operator-or-worker caller and the idea id from the path; the engine decides who may write.
	function target(request: FastifyRequest) {
		return { actor: actorOf(request), id: IdParams.parse(request.params).id };
	}

	// POST, not PATCH: the dashboard client sends GET and POST only.
	app.post("/ideas/:id", async (request) => {
		const { actor, id } = target(request);
		return engine.ideas.edit(id, UpdateIdeaRequest.parse(request.body), actor);
	});

	app.post("/ideas/:id/archive", async (request) => {
		const { actor, id } = target(request);
		return engine.ideas.archive(id, actor);
	});

	// Starts the opportunity.assess workflow with the idea id in the run's context.
	app.post("/ideas/:id/assessment", async (request, reply) => {
		const { actor, id } = target(request);
		return reply.code(201).send(await engine.ideas.startAssessment(id, actor));
	});
}
