import {
	CreateApprovalRequest,
	DecideApprovalRequest,
	ListApprovalsQuery,
} from "@factory/contracts";
import type { Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

/**
 * Who is calling. Operator login (#9) and worker tokens (#10) provide the real
 * implementations; until then `buildApp` has none and every route answers 401.
 */
export type ResolveActor = (request: FastifyRequest) => Actor | null | Promise<Actor | null>;

export interface ApprovalsDeps {
	engine: Pick<
		WorkflowEngine,
		"createApproval" | "listApprovals" | "getApproval" | "decideApproval"
	>;
	resolveActor: ResolveActor;
}

const IdParams = z.object({ id: z.uuid() });

export function registerApprovalRoutes(app: FastifyInstance, deps: ApprovalsDeps): void {
	const { engine, resolveActor } = deps;

	// Authenticate before parsing anything, so an anonymous caller learns nothing about
	// the shape of the API.
	async function actorOf(request: FastifyRequest): Promise<Actor> {
		const actor = await resolveActor(request);
		if (!actor) throw new UnauthenticatedError();
		return actor;
	}

	app.get("/approvals", async (request) => {
		await actorOf(request);
		const query = ListApprovalsQuery.parse(request.query);
		return { approvals: await engine.listApprovals(query) };
	});

	app.get("/approvals/:id", async (request) => {
		await actorOf(request);
		return engine.getApproval(IdParams.parse(request.params).id);
	});

	app.post("/approvals", async (request, reply) => {
		const actor = await actorOf(request);
		const body = CreateApprovalRequest.parse(request.body);
		return reply.code(201).send(await engine.createApproval(body, actor));
	});

	// The engine refuses non-operator actors; the route does not repeat that check, so there
	// is one place that decides who may approve.
	app.post("/approvals/:id/decision", async (request, reply) => {
		const actor = await actorOf(request);
		const { id } = IdParams.parse(request.params);
		const body = DecideApprovalRequest.parse(request.body);
		const result = await engine.decideApproval(id, body, actor);
		if (result.result === "not_decided") {
			return reply.code(409).send({ error: "conflict", message: result.reason });
		}
		return result;
	});
}

export class UnauthenticatedError extends Error {
	override name = "UnauthenticatedError";
}
