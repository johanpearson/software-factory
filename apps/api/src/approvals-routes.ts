import {
	CreateApprovalRequest,
	DecideApprovalRequest,
	ListApprovalsQuery,
} from "@factory/contracts";
import type { Actor, WorkflowEngine } from "@factory/engine";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { UnauthenticatedError } from "./auth/index.ts";

export interface ApprovalsDeps {
	engine: Pick<
		WorkflowEngine,
		"createApproval" | "listApprovals" | "getApproval" | "decideApproval"
	>;
}

const IdParams = z.object({ id: z.uuid() });

export function registerApprovalRoutes(app: FastifyInstance, deps: ApprovalsDeps): void {
	const { engine } = deps;

	// The global auth guard has already rejected anonymous callers before any handler or
	// body parsing runs; a missing `auth` here would be a wiring bug.
	function actorOf(request: FastifyRequest): Actor {
		if (!request.auth) throw new UnauthenticatedError();
		return request.auth.actor;
	}

	app.get("/approvals", async (request) => {
		actorOf(request);
		const query = ListApprovalsQuery.parse(request.query);
		return { approvals: await engine.listApprovals(query) };
	});

	app.get("/approvals/:id", async (request) => {
		actorOf(request);
		return engine.getApproval(IdParams.parse(request.params).id);
	});

	app.post("/approvals", async (request, reply) => {
		const actor = actorOf(request);
		const body = CreateApprovalRequest.parse(request.body);
		return reply.code(201).send(await engine.createApproval(body, actor));
	});

	// The engine refuses non-operator actors; the route does not repeat that check, so there
	// is one place that decides who may approve.
	app.post("/approvals/:id/decision", async (request, reply) => {
		const actor = actorOf(request);
		const { id } = IdParams.parse(request.params);
		const body = DecideApprovalRequest.parse(request.body);
		const result = await engine.decideApproval(id, body, actor);
		if (result.result === "not_decided") {
			return reply.code(409).send({ error: "conflict", message: result.reason });
		}
		return result;
	});
}
