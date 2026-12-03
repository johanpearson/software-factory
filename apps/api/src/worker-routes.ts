import {
	CompleteJobResponse,
	type EnrolmentCodeView,
	EnrolWorkerRequest,
	JobResult,
	LeaseRequest,
	type LeaseResponse,
	PostEventsRequest,
	ToolApprovalRequest,
	type ToolApprovalStatus,
} from "@factory/contracts";
import { type Actor, ForbiddenError, type WorkflowEngine } from "@factory/engine";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { UnauthenticatedError } from "./auth/index.ts";

export interface WorkerDeps {
	engine: Pick<
		WorkflowEngine,
		| "createEnrolmentCode"
		| "enrolWorker"
		| "listWorkers"
		| "revokeWorker"
		| "leaseJob"
		| "heartbeat"
		| "recordWorkerEvents"
		| "finishJob"
		| "requestToolApproval"
		| "getToolApproval"
	>;
	/** How often a waiting lease request looks for a job. Tests lower it. */
	leasePollMs?: number;
}

const IdParams = z.object({ id: z.uuid() });

export function registerWorkerRoutes(app: FastifyInstance, deps: WorkerDeps): void {
	const { engine } = deps;
	const pollMs = deps.leasePollMs ?? 1000;

	function actorOf(request: FastifyRequest): Actor {
		if (!request.auth) throw new UnauthenticatedError();
		return request.auth.actor;
	}
	// Worker routes are for workers only: an operator session must not act as a worker, and a
	// worker token must not reach the operator's routes below.
	function workerIdOf(request: FastifyRequest): string {
		const actor = actorOf(request);
		if (actor.type !== "worker") throw new ForbiddenError("worker credentials required");
		return actor.id;
	}
	function operatorOf(request: FastifyRequest): Actor {
		const actor = actorOf(request);
		if (actor.type !== "operator") throw new ForbiddenError("operator credentials required");
		return actor;
	}

	// --- operator: manage workers ---

	app.post("/workers/enrolment-codes", async (request, reply) => {
		const created = await engine.createEnrolmentCode(operatorOf(request));
		const body: EnrolmentCodeView = {
			code: created.code,
			expiresAt: created.expiresAt.toISOString(),
		};
		return reply.code(201).send(body);
	});

	app.get("/workers", async (request) => {
		operatorOf(request);
		return { workers: await engine.listWorkers() };
	});

	app.post("/workers/:id/revoke", async (request, reply) => {
		const operator = operatorOf(request);
		await engine.revokeWorker(IdParams.parse(request.params).id, operator);
		return reply.code(204).send();
	});

	// --- worker ---

	// No credential yet: the one-time code is the credential.
	app.post("/worker/enrol", { config: { public: true } }, async (request, reply) => {
		const body = EnrolWorkerRequest.parse(request.body);
		return reply.code(201).send(await engine.enrolWorker(body));
	});

	// Long-poll: holds the request until a job is available or the wait ends.
	app.post("/worker/lease", async (request, reply): Promise<LeaseResponse> => {
		const workerId = workerIdOf(request);
		const { waitSeconds } = LeaseRequest.parse(request.body ?? {});
		let closed = false;
		// The response closes early only if the client goes away. The request's own "close" fires as
		// soon as its body is read, which made every empty lease return at once and the worker spin.
		reply.raw.once("close", () => {
			closed = true;
		});
		const until = Date.now() + waitSeconds * 1000;
		for (;;) {
			const job = await engine.leaseJob(workerId);
			if (job) return { job };
			if (closed || Date.now() + pollMs > until) return { job: null };
			await new Promise((resolve) => setTimeout(resolve, pollMs));
		}
	});

	app.post("/worker/jobs/:id/heartbeat", async (request) => {
		const workerId = workerIdOf(request);
		return engine.heartbeat(IdParams.parse(request.params).id, workerId);
	});

	app.post("/worker/jobs/:id/events", async (request, reply) => {
		const workerId = workerIdOf(request);
		const { id } = IdParams.parse(request.params);
		const body = PostEventsRequest.parse(request.body);
		await engine.recordWorkerEvents(id, workerId, body.events);
		return reply.code(204).send();
	});

	// The session wants a tool its profile does not pre-approve. The worker can ask and read the
	// answer; only an operator session can decide (approvals routes).
	app.post("/worker/jobs/:id/approvals", async (request, reply) => {
		const workerId = workerIdOf(request);
		const { id } = IdParams.parse(request.params);
		const body = ToolApprovalRequest.parse(request.body);
		const status: ToolApprovalStatus = await engine.requestToolApproval(id, workerId, body);
		return reply.code(201).send(status);
	});

	app.get("/worker/jobs/:id/approvals/:approvalId", async (request) => {
		const workerId = workerIdOf(request);
		const { id, approvalId } = z
			.object({ id: z.uuid(), approvalId: z.uuid() })
			.parse(request.params);
		return engine.getToolApproval(id, workerId, approvalId);
	});

	app.post("/worker/jobs/:id/complete", async (request) => {
		const workerId = workerIdOf(request);
		const { id } = IdParams.parse(request.params);
		const result = JobResult.parse(request.body);
		const applied = await engine.finishJob(id, workerId, result);
		return CompleteJobResponse.parse(
			applied.applied ? { applied: true } : { applied: false, reason: applied.reason },
		);
	});
}
