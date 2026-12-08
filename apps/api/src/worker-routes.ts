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
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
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

function actorOf(request: FastifyRequest): Actor {
	if (!request.auth) throw new UnauthenticatedError();
	return request.auth.actor;
}

// Worker routes are for workers only: an operator session must not act as a worker, and a
// worker token must not reach the operator's routes.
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

type Engine = WorkerDeps["engine"];

/** The calling worker, the job the route is about, and the validated body. */
function jobCallWith<T>(
	request: FastifyRequest,
	schema: { parse(input: unknown): T },
): { workerId: string; id: string; body: T } {
	return { ...jobCall(request), body: schema.parse(request.body) };
}

/** The calling worker and the job the route is about. */
function jobCall(request: FastifyRequest): { workerId: string; id: string } {
	const workerId = workerIdOf(request);
	return { workerId, id: IdParams.parse(request.params).id };
}

function registerOperatorWorkerRoutes(app: FastifyInstance, engine: Engine): void {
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
}

/**
 * Holds a lease request until a job is available or the wait ends. The response closes early only
 * if the client goes away: the request's own "close" fires as soon as its body is read, which made
 * every empty lease return at once and the worker spin.
 */
async function waitForJob(
	engine: Engine,
	request: FastifyRequest,
	reply: FastifyReply,
	pollMs: number,
): Promise<LeaseResponse> {
	const workerId = workerIdOf(request);
	const { waitSeconds } = LeaseRequest.parse(request.body ?? {});
	let closed = false;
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
}

function registerJobRoutes(app: FastifyInstance, engine: Engine): void {
	app.post("/worker/jobs/:id/heartbeat", async (request) => {
		const { workerId, id } = jobCall(request);
		return engine.heartbeat(id, workerId);
	});

	app.post("/worker/jobs/:id/events", async (request, reply) => {
		const { workerId, id, body } = jobCallWith(request, PostEventsRequest);
		await engine.recordWorkerEvents(id, workerId, body.events);
		return reply.code(204).send();
	});

	app.post("/worker/jobs/:id/complete", async (request) => {
		const { workerId, id, body: result } = jobCallWith(request, JobResult);
		const applied = await engine.finishJob(id, workerId, result);
		return CompleteJobResponse.parse(
			applied.applied ? { applied: true } : { applied: false, reason: applied.reason },
		);
	});

	// The session wants a tool its profile does not pre-approve. The worker can ask and read the
	// answer; only an operator session can decide (approvals routes).
	app.post("/worker/jobs/:id/approvals", async (request, reply) => {
		const { workerId, id, body } = jobCallWith(request, ToolApprovalRequest);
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
}

function registerEnrolAndLease(app: FastifyInstance, deps: WorkerDeps): void {
	const { engine } = deps;
	// No credential yet: the one-time code is the credential.
	app.post("/worker/enrol", { config: { public: true } }, async (request, reply) => {
		const body = EnrolWorkerRequest.parse(request.body);
		return reply.code(201).send(await engine.enrolWorker(body));
	});
	app.post("/worker/lease", (request, reply) =>
		waitForJob(engine, request, reply, deps.leasePollMs ?? 1000),
	);
}

export function registerWorkerRoutes(app: FastifyInstance, deps: WorkerDeps): void {
	registerOperatorWorkerRoutes(app, deps.engine);
	registerEnrolAndLease(app, deps);
	registerJobRoutes(app, deps.engine);
}
