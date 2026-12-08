// The engine's worker commands: enrolment, authentication and the job lease cycle (issue #10).

import type {
	EnrolWorkerRequest,
	EnrolWorkerResponse,
	HeartbeatResponse,
	JobLease,
	JobResult,
	WorkerEvent,
	WorkerView,
} from "@factory/contracts";
import type { Actor, CommandResult, EngineContext, StepHolder } from "./context.ts";
import { enrolWorker } from "./enrol-worker.ts";
import { createEnrolmentCode } from "./enrolment-code.ts";
import { heartbeat } from "./heartbeat.ts";
import { finishJob } from "./job-finish.ts";
import { leaseJob } from "./job-lease.ts";
import { expireLeases } from "./lease-end.ts";
import { revokeWorker } from "./revoke-worker.ts";
import { read } from "./unit-of-work.ts";
import { recordWorkerEvents } from "./worker-events.ts";
import { listWorkerViews } from "./worker-views.ts";
import { workerForToken } from "./workers.ts";

export class WorkersApi {
	readonly #ctx: EngineContext;

	constructor(ctx: EngineContext) {
		this.#ctx = ctx;
	}

	createEnrolmentCode(
		actor: Actor,
		ttlSeconds?: number,
	): Promise<{ code: string; expiresAt: Date }> {
		return createEnrolmentCode(this.#ctx, actor, ttlSeconds);
	}

	enrol(input: EnrolWorkerRequest): Promise<EnrolWorkerResponse> {
		return enrolWorker(this.#ctx, input);
	}

	/** Resolves a bearer token. A revoked worker's token is refused here, on every request. */
	async authenticate(token: string): Promise<{ workerId: string } | null> {
		const found = await read(this.#ctx, (db) => workerForToken(db, token));
		return found ? { workerId: found.id } : null;
	}

	list(): Promise<WorkerView[]> {
		return read(this.#ctx, (db) => listWorkerViews(db));
	}

	revoke(workerId: string, actor: Actor): Promise<void> {
		return revokeWorker(this.#ctx, workerId, actor);
	}

	leaseJob(workerId: string): Promise<JobLease | null> {
		return leaseJob(this.#ctx, workerId);
	}

	heartbeat(holder: StepHolder): Promise<HeartbeatResponse> {
		return heartbeat(this.#ctx, holder);
	}

	recordEvents(holder: StepHolder, events: readonly WorkerEvent[]): Promise<void> {
		return recordWorkerEvents(this.#ctx, holder, events);
	}

	finishJob(holder: StepHolder, result: JobResult): Promise<CommandResult> {
		return finishJob(this.#ctx, holder, result);
	}

	/** Requeues steps whose worker stopped heartbeating. Runs on a timer; tests call it directly. */
	expireLeases(): Promise<number> {
		return expireLeases(this.#ctx);
	}
}
