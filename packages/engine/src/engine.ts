// The engine's front door. It owns the pool, pg-boss and the lease-sweep timer, and delegates
// every command to the module that does that job.
//
// Durability rule (CLAUDE.md): each transition, its run_event rows, any audit_event and any job
// enqueue happen in ONE transaction. pg-boss sends through the transaction's connection, so a
// rollback also drops the job. Transitions on a run are serialised by locking its row.

import type {
	ApprovalView,
	ArtefactRef,
	CreateApprovalRequest,
	CreateIdeaRequest,
	DecideApprovalRequest,
	EnrolWorkerRequest,
	EnrolWorkerResponse,
	HeartbeatResponse,
	IdeaView,
	JobLease,
	JobResult,
	Overview,
	RunDetail,
	RunSummary,
	ToolApprovalRequest,
	ToolApprovalStatus,
	UsageSummary,
	WorkerEvent,
	WorkerView,
	WorkflowDefinitionInput,
} from "@factory/contracts";
import { approval, artefact, idea, QUEUE_SCHEMA, workflowRun } from "@factory/db";
import { and, eq, isNull } from "drizzle-orm";
import pg from "pg";
import { PgBoss } from "pg-boss";
import { decideApproval } from "./approval-decision.ts";
import type { DecisionResult } from "./approval-types.ts";
import { type ArtefactReader, type ArtefactResolver, loadApprovals } from "./approvals.ts";
import { archiveRun } from "./archive-run.ts";
import { cancelRun } from "./cancel-run.ts";
import {
	type Actor,
	AGENT_TASK_QUEUE,
	type CommandResult,
	DEADLINE_QUEUE,
	type EngineContext,
	type EngineLogger,
	SYSTEM,
	type Tx,
} from "./context.ts";
import { createApproval } from "./create-approval.ts";
import { createIdea } from "./create-idea.ts";
import { enrolWorker } from "./enrol-worker.ts";
import { createEnrolmentCode } from "./enrolment-code.ts";
import { NotFoundError } from "./errors.ts";
import { heartbeat } from "./heartbeat.ts";
import { loadIdea, loadIdeas } from "./ideas.ts";
import { finishJob } from "./job-finish.ts";
import { leaseJob } from "./job-lease.ts";
import { expireLeases } from "./lease-end.ts";
import type { EngineEvent } from "./reducer.ts";
import { registerDefinition } from "./register-definition.ts";
import { revokeWorker } from "./revoke-worker.ts";
import { loadRunDetail, loadRuns } from "./runs.ts";
import { startIdeaAssessment } from "./start-assessment.ts";
import { startRun } from "./start-run.ts";
import { applyStepEvent } from "./step-events.ts";
import { getToolApproval, requestToolApproval } from "./tool-approvals.ts";
import { read, transaction } from "./unit-of-work.ts";
import { loadOverview, loadUsageSummary } from "./usage.ts";
import { recordWorkerEvents } from "./worker-events.ts";
import { listWorkerViews, workerForToken } from "./workers.ts";

export interface EngineOptions {
	/** Connect as the app role. The queue schema must already be installed (`pnpm db:migrate`). */
	connectionString: string;
	logger?: EngineLogger;
	/** How often idle queue workers poll; tests lower it. */
	pollingIntervalSeconds?: number;
	/** Needed to decide any approval that is bound to artefacts; without it those fail closed. */
	artefactResolver?: ArtefactResolver;
	/**
	 * Needed to decide an opportunity acceptance gate: the verdict and score are read from the
	 * approved document. Without it that decision fails closed.
	 */
	artefactReader?: ArtefactReader;
	/** How long a lease lasts without a heartbeat. */
	leaseSeconds?: number;
	/** How often the engine looks for expired leases; 0 disables the timer (tests call it directly). */
	leaseSweepSeconds?: number;
	/** Clock for lease times; tests move it instead of sleeping. */
	now?: () => Date;
}

const silentLogger: EngineLogger = { warn() {}, error() {} };

function createContext(options: EngineOptions): EngineContext {
	const logger = options.logger ?? silentLogger;
	const boss = new PgBoss({
		connectionString: options.connectionString,
		schema: QUEUE_SCHEMA,
		// The app role cannot run DDL; `pnpm db:migrate` installs and upgrades the schema.
		migrate: false,
		createSchema: false,
		schedule: false,
	});
	boss.on("error", (error) => logger.error({ err: error }, "queue error"));
	return {
		pool: new pg.Pool({ connectionString: options.connectionString }),
		boss,
		logger,
		now: options.now ?? (() => new Date()),
		leaseSeconds: options.leaseSeconds ?? 60,
		artefactResolver: options.artefactResolver,
		artefactReader: options.artefactReader,
		definitions: new Map(),
	};
}

export class WorkflowEngine {
	readonly #ctx: EngineContext;
	readonly #pollingIntervalSeconds: number;
	readonly #leaseSweepSeconds: number;
	#sweepTimer: NodeJS.Timeout | undefined;

	constructor(options: EngineOptions) {
		this.#ctx = createContext(options);
		this.#pollingIntervalSeconds = options.pollingIntervalSeconds ?? 2;
		this.#leaseSweepSeconds = options.leaseSweepSeconds ?? 10;
	}

	/** Starts queue maintenance and the deadline timer handler. */
	async start(): Promise<void> {
		const { boss, logger } = this.#ctx;
		await boss.start();
		// Retries are the engine's job (a new step_run per attempt), so pg-boss must not retry.
		await boss.createQueue(AGENT_TASK_QUEUE, { retryLimit: 0 });
		await boss.createQueue(DEADLINE_QUEUE, { retryLimit: 5, retryDelay: 5, retryBackoff: true });
		await boss.work<{ stepRunId: string }>(
			DEADLINE_QUEUE,
			{ pollingIntervalSeconds: this.#pollingIntervalSeconds },
			async (jobs) => {
				for (const job of jobs) {
					const { stepRunId } = job.data;
					await this.#stepEvent(stepRunId, SYSTEM, { type: "deadline_reached", stepRunId });
				}
			},
		);
		if (this.#leaseSweepSeconds <= 0) return;
		this.#sweepTimer = setInterval(() => {
			expireLeases(this.#ctx).catch((err: unknown) => logger.error({ err }, "lease sweep failed"));
		}, this.#leaseSweepSeconds * 1000);
		this.#sweepTimer.unref();
	}

	async stop(): Promise<void> {
		clearInterval(this.#sweepTimer);
		await this.#ctx.boss.stop({ graceful: true, timeout: 5_000 });
		await this.#ctx.pool.end();
	}

	#inTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
		return transaction(this.#ctx, fn);
	}

	#stepEvent(stepRunId: string, actor: Actor, event: EngineEvent): Promise<CommandResult> {
		return this.#inTx((tx) => applyStepEvent(this.#ctx, tx, { stepRunId, actor, event }));
	}

	// ---- Definitions and runs ----

	registerDefinition(
		input: WorkflowDefinitionInput | unknown,
		actor: Actor,
	): Promise<{ id: string; created: boolean }> {
		return this.#inTx(({ db }) => registerDefinition(db, input, actor));
	}

	/** Starts a run on a definition version (the latest if none is given) and enters its first step. */
	startRun(
		params: { definitionKey: string; version?: number; context?: Record<string, unknown> },
		actor: Actor,
	): Promise<{ runId: string }> {
		const { definitionKey: key, ...rest } = params;
		return this.#inTx((tx) => startRun(this.#ctx, tx, { key, ...rest }, actor));
	}

	/** A step finished with one of its outcomes: an agent's result or an approval decision. */
	completeStep(
		stepRunId: string,
		result: { outcome: string; output?: unknown },
		actor: Actor,
	): Promise<CommandResult> {
		const { outcome, output } = result;
		return this.#stepEvent(stepRunId, actor, {
			type: "step_completed",
			stepRunId,
			outcome,
			output,
		});
	}

	/** A step attempt failed. Retryable failures use the step's retry policy. */
	failStep(
		stepRunId: string,
		failure: { error: string; retryable?: boolean },
		actor: Actor,
	): Promise<CommandResult> {
		const { error, retryable = true } = failure;
		return this.#stepEvent(stepRunId, actor, { type: "step_failed", stepRunId, error, retryable });
	}

	/** The worker stopped the step after a cancel request. */
	acknowledgeCancel(stepRunId: string, actor: Actor): Promise<CommandResult> {
		return this.#stepEvent(stepRunId, actor, { type: "cancel_acknowledged", stepRunId });
	}

	cancelRun(runId: string, reason: string, actor: Actor): Promise<CommandResult> {
		return this.#inTx((tx) => cancelRun(this.#ctx, tx, { runId, reason }, actor));
	}

	archiveRun(runId: string, actor: Actor): Promise<CommandResult> {
		return this.#inTx((tx) => archiveRun(this.#ctx, tx, runId, actor));
	}

	listRuns(
		filter: { status?: string; archived?: "hide" | "show"; limit?: number } = {},
	): Promise<RunSummary[]> {
		const conditions = [
			filter.status ? eq(workflowRun.status, filter.status) : undefined,
			filter.archived === "show" ? undefined : isNull(workflowRun.archivedAt),
		];
		return read(this.#ctx, (db) =>
			loadRuns(db, { where: and(...conditions), limit: filter.limit ?? 50 }),
		);
	}

	async getRun(runId: string): Promise<RunDetail> {
		const detail = await read(this.#ctx, (db) => loadRunDetail(db, runId));
		if (!detail) throw new NotFoundError(`no run ${runId}`);
		return detail;
	}

	getUsageSummary(range: { from?: string; to?: string } = {}): Promise<UsageSummary> {
		return read(this.#ctx, (db) => loadUsageSummary(db, range, this.#ctx.now()));
	}

	getOverview(): Promise<Overview> {
		return read(this.#ctx, (db) => loadOverview(db, this.#ctx.now()));
	}

	/** One recorded artefact reference. The content stays in git; callers read it by commit. */
	async getArtefact(artefactId: string): Promise<ArtefactRef & { id: string }> {
		const [row] = await read(this.#ctx, (db) =>
			db.select().from(artefact).where(eq(artefact.id, artefactId)),
		);
		if (!row) throw new NotFoundError(`no artefact ${artefactId}`);
		const { id, type, repo, path, commitSha, contentHash } = row;
		return { id, type, repo, path, commitSha, contentHash };
	}

	// ---- Approvals ----

	createApproval(input: CreateApprovalRequest, actor: Actor): Promise<ApprovalView> {
		return this.#inTx((tx) => createApproval(this.#ctx, tx, input, actor));
	}

	listApprovals(filter: { status?: string } = {}): Promise<ApprovalView[]> {
		return read(this.#ctx, (db) =>
			loadApprovals(db, filter.status ? eq(approval.status, filter.status) : undefined),
		);
	}

	async getApproval(approvalId: string): Promise<ApprovalView> {
		const [view] = await read(this.#ctx, (db) => loadApprovals(db, eq(approval.id, approvalId)));
		if (!view) throw new NotFoundError(`no approval ${approvalId}`);
		return view;
	}

	decideApproval(
		approvalId: string,
		input: DecideApprovalRequest,
		actor: Actor,
	): Promise<DecisionResult> {
		return decideApproval(this.#ctx, { approvalId, input }, actor);
	}

	requestToolApproval(
		stepRunId: string,
		workerId: string,
		input: ToolApprovalRequest,
	): Promise<ToolApprovalStatus> {
		return requestToolApproval(this.#ctx, { stepRunId, workerId }, input);
	}

	getToolApproval(
		stepRunId: string,
		workerId: string,
		approvalId: string,
	): Promise<ToolApprovalStatus> {
		return getToolApproval(this.#ctx, { stepRunId, workerId }, approvalId);
	}

	// ---- Ideas ----

	createIdea(input: CreateIdeaRequest, actor: Actor): Promise<IdeaView> {
		return this.#inTx((tx) => createIdea(tx, input, actor));
	}

	listIdeas(filter: { status?: string; limit?: number } = {}): Promise<IdeaView[]> {
		return read(this.#ctx, (db) =>
			loadIdeas(db, {
				where: filter.status ? eq(idea.status, filter.status) : undefined,
				limit: filter.limit ?? 50,
			}),
		);
	}

	async getIdea(ideaId: string): Promise<IdeaView> {
		const found = await read(this.#ctx, (db) => loadIdea(db, ideaId));
		if (!found) throw new NotFoundError(`no idea ${ideaId}`);
		return found;
	}

	startIdeaAssessment(ideaId: string, actor: Actor): Promise<{ runId: string }> {
		return this.#inTx((tx) => startIdeaAssessment(this.#ctx, tx, ideaId, actor));
	}

	// ---- Workers and job leasing (issue #10) ----

	createEnrolmentCode(
		actor: Actor,
		ttlSeconds?: number,
	): Promise<{ code: string; expiresAt: Date }> {
		return createEnrolmentCode(this.#ctx, actor, ttlSeconds);
	}

	enrolWorker(input: EnrolWorkerRequest): Promise<EnrolWorkerResponse> {
		return enrolWorker(this.#ctx, input);
	}

	/** Resolves a bearer token. A revoked worker's token is refused here, on every request. */
	async authenticateWorker(token: string): Promise<{ workerId: string } | null> {
		const found = await read(this.#ctx, (db) => workerForToken(db, token));
		return found ? { workerId: found.id } : null;
	}

	listWorkers(): Promise<WorkerView[]> {
		return read(this.#ctx, (db) => listWorkerViews(db));
	}

	revokeWorker(workerId: string, actor: Actor): Promise<void> {
		return revokeWorker(this.#ctx, workerId, actor);
	}

	leaseJob(workerId: string): Promise<JobLease | null> {
		return leaseJob(this.#ctx, workerId);
	}

	heartbeat(stepRunId: string, workerId: string): Promise<HeartbeatResponse> {
		return heartbeat(this.#ctx, { stepRunId, workerId });
	}

	recordWorkerEvents(
		stepRunId: string,
		workerId: string,
		events: readonly WorkerEvent[],
	): Promise<void> {
		return recordWorkerEvents(this.#ctx, { stepRunId, workerId }, events);
	}

	finishJob(stepRunId: string, workerId: string, result: JobResult): Promise<CommandResult> {
		return finishJob(this.#ctx, { stepRunId, workerId }, result);
	}

	/** Requeues steps whose worker stopped heartbeating. Runs on a timer; tests call it directly. */
	expireLeases(): Promise<number> {
		return expireLeases(this.#ctx);
	}
}
