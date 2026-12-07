// Executes workflow runs: loads state, asks the reducer what to do, and applies the decision.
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
	Step,
	ToolApprovalRequest,
	ToolApprovalStatus,
	UsageSummary,
	WorkerEvent,
	WorkerView,
	WorkflowDefinition,
	WorkflowDefinitionInput,
} from "@factory/contracts";
import {
	AgentTaskStep,
	DEFAULT_PAUSE_SECONDS,
	MAX_PAUSE_SECONDS,
	MIN_PAUSE_SECONDS,
} from "@factory/contracts";
import {
	type actorTypes,
	approval,
	artefact,
	auditEvent,
	idea,
	jobLease,
	type leaseEndReasons,
	QUEUE_SCHEMA,
	runEvent,
	schema,
	stepRun,
	usageRecord,
	worker,
	workflowDefinition,
	workflowRun,
} from "@factory/db";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { type ConnectionOptions, PgBoss } from "pg-boss";
import {
	type ArtefactReader,
	type ArtefactResolver,
	ArtefactVerificationError,
	artefactsOfStepRun,
	bindArtefacts,
	boundArtefacts,
	ForbiddenError,
	loadApprovals,
	recordArtefacts,
} from "./approvals.ts";
import { hashDefinition, parseDefinition } from "./definition.ts";
import {
	assessmentToApply,
	loadIdea,
	loadIdeas,
	OPPORTUNITY_ASSESS_KEY,
	toIdeaView,
} from "./ideas.ts";
import {
	type CurrentStep,
	type Decision,
	decide,
	type EngineEvent,
	isTerminalRun,
	type RunState,
	type RunStatus,
	type StepStatus,
} from "./reducer.ts";
import { revisionRequestFor } from "./revision.ts";
import { loadRunDetail, loadRuns } from "./runs.ts";
import { loadOverview, loadUsageSummary } from "./usage.ts";
import {
	DEFAULT_ENROLMENT_TTL_SECONDS,
	enrol,
	insertEnrolmentCode,
	listWorkerViews,
	workerForToken,
} from "./workers.ts";

/** Jobs for the worker to lease (issue #10). The job id is the step run id. */
export const AGENT_TASK_QUEUE = "agent_task";
const DEADLINE_QUEUE = "step_deadline";

export interface Actor {
	type: (typeof actorTypes)[number];
	id: string;
}

export interface EngineLogger {
	warn(obj: object, msg: string): void;
	error(obj: object, msg: string): void;
}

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

export interface AgentTaskJob {
	stepRunId: string;
	runId: string;
}

export type CommandResult = { applied: true } | { applied: false; reason: string };

export class DefinitionConflictError extends Error {
	override name = "DefinitionConflictError";
}

export class NotFoundError extends Error {
	override name = "NotFoundError";
}

/** The idea is not in a state that allows the action. */
export class IdeaStateError extends Error {
	override name = "IdeaStateError";
}

/** The run is in a state that does not allow the command, such as archiving a running run. */
export class RunStateError extends Error {
	override name = "RunStateError";
}

/** The caller no longer holds the lease: it expired, ended, or belongs to another worker. */
export class LeaseLostError extends Error {
	override name = "LeaseLostError";
}

type Db = NodePgDatabase<typeof schema>;
interface Tx {
	db: Db;
	queue: ConnectionOptions;
}

const SYSTEM: Actor = { type: "system", id: "engine" };
const silentLogger: EngineLogger = { warn() {}, error() {} };

export class WorkflowEngine {
	readonly #pool: pg.Pool;
	readonly #boss: PgBoss;
	readonly #logger: EngineLogger;
	readonly #pollingIntervalSeconds: number;
	readonly #artefactResolver: ArtefactResolver | undefined;
	readonly #artefactReader: ArtefactReader | undefined;
	readonly #leaseSeconds: number;
	readonly #leaseSweepSeconds: number;
	readonly #now: () => Date;
	#sweepTimer: NodeJS.Timeout | undefined;
	// Definition rows never change once referenced, so caching by id is safe.
	readonly #definitions = new Map<string, WorkflowDefinition>();

	constructor(options: EngineOptions) {
		this.#logger = options.logger ?? silentLogger;
		this.#pollingIntervalSeconds = options.pollingIntervalSeconds ?? 2;
		this.#artefactResolver = options.artefactResolver;
		this.#artefactReader = options.artefactReader;
		this.#leaseSeconds = options.leaseSeconds ?? 60;
		this.#leaseSweepSeconds = options.leaseSweepSeconds ?? 10;
		this.#now = options.now ?? (() => new Date());
		this.#pool = new pg.Pool({ connectionString: options.connectionString });
		this.#boss = new PgBoss({
			connectionString: options.connectionString,
			schema: QUEUE_SCHEMA,
			// The app role cannot run DDL; `pnpm db:migrate` installs and upgrades the schema.
			migrate: false,
			createSchema: false,
			schedule: false,
		});
		this.#boss.on("error", (error) => this.#logger.error({ err: error }, "queue error"));
	}

	/** Starts queue maintenance and the deadline timer handler. */
	async start(): Promise<void> {
		await this.#boss.start();
		// Retries are the engine's job (a new step_run per attempt), so pg-boss must not retry.
		await this.#boss.createQueue(AGENT_TASK_QUEUE, { retryLimit: 0 });
		await this.#boss.createQueue(DEADLINE_QUEUE, {
			retryLimit: 5,
			retryDelay: 5,
			retryBackoff: true,
		});
		await this.#boss.work<{ stepRunId: string }>(
			DEADLINE_QUEUE,
			{ pollingIntervalSeconds: this.#pollingIntervalSeconds },
			async (jobs) => {
				for (const job of jobs) {
					await this.#onStepEvent(job.data.stepRunId, SYSTEM, (current) => ({
						type: "deadline_reached",
						stepRunId: current.id,
					}));
				}
			},
		);
		if (this.#leaseSweepSeconds > 0) {
			this.#sweepTimer = setInterval(() => {
				this.expireLeases().catch((err: unknown) =>
					this.#logger.error({ err }, "lease sweep failed"),
				);
			}, this.#leaseSweepSeconds * 1000);
			this.#sweepTimer.unref();
		}
	}

	async stop(): Promise<void> {
		clearInterval(this.#sweepTimer);
		await this.#boss.stop({ graceful: true, timeout: 5_000 });
		await this.#pool.end();
	}

	/**
	 * Stores a definition version. Re-registering identical content is a no-op; different
	 * content under an existing version is refused, because runs are pinned to it.
	 */
	async registerDefinition(
		input: WorkflowDefinitionInput | unknown,
		actor: Actor,
	): Promise<{ id: string; created: boolean }> {
		const def = parseDefinition(input);
		const hash = hashDefinition(def);
		return this.#transaction(async ({ db }) => {
			const inserted = await db
				.insert(workflowDefinition)
				.values({ key: def.key, version: def.version, hash, definition: def })
				.onConflictDoNothing()
				.returning({ id: workflowDefinition.id });
			if (inserted[0]) {
				await audit(
					db,
					actor,
					"workflow_definition.registered",
					"workflow_definition",
					inserted[0].id,
					{
						key: def.key,
						version: def.version,
						hash,
					},
				);
				return { id: inserted[0].id, created: true };
			}
			const [existing] = await db
				.select({ id: workflowDefinition.id, hash: workflowDefinition.hash })
				.from(workflowDefinition)
				.where(
					and(eq(workflowDefinition.key, def.key), eq(workflowDefinition.version, def.version)),
				);
			if (!existing) throw new Error("definition insert conflicted but no row found");
			if (existing.hash !== hash) {
				throw new DefinitionConflictError(
					`${def.key}@${def.version} already exists with different content; bump the version`,
				);
			}
			return { id: existing.id, created: false };
		});
	}

	/** Starts a run on a definition version (the latest if none is given) and enters its first step. */
	async startRun(
		params: { definitionKey: string; version?: number; context?: Record<string, unknown> },
		actor: Actor,
	): Promise<{ runId: string }> {
		return this.#transaction((tx) => this.#startRunInTx(tx, params, actor));
	}

	/** The body of startRun, so a caller can start a run in the same transaction as its own change. */
	async #startRunInTx(
		tx: Tx,
		params: { definitionKey: string; version?: number; context?: Record<string, unknown> },
		actor: Actor,
	): Promise<{ runId: string }> {
		const [row] = await tx.db
			.select({ id: workflowDefinition.id })
			.from(workflowDefinition)
			.where(
				and(
					eq(workflowDefinition.key, params.definitionKey),
					params.version === undefined ? undefined : eq(workflowDefinition.version, params.version),
				),
			)
			.orderBy(desc(workflowDefinition.version))
			.limit(1);
		if (!row) {
			throw new NotFoundError(
				`no definition ${params.definitionKey}@${params.version ?? "latest"}`,
			);
		}
		const def = await this.#definition(tx.db, row.id);
		const [run] = await tx.db
			.insert(workflowRun)
			.values({ definitionId: row.id, context: params.context ?? {} })
			.returning({ id: workflowRun.id });
		if (!run) throw new Error("run insert returned nothing");
		await event(tx.db, run.id, null, "run.created", { key: def.key, version: def.version });
		const decision = decide(def, { status: "pending", current: null }, { type: "start" });
		if (decision.kind === "ignore") throw new Error(`new run not started: ${decision.reason}`);
		await this.#apply(tx, def, run.id, null, decision, "start");
		await audit(tx.db, actor, "workflow_run.started", "workflow_run", run.id, {
			key: def.key,
			version: def.version,
		});
		return { runId: run.id };
	}

	/** A step finished with one of its outcomes: an agent's result or an approval decision. */
	completeStep(
		stepRunId: string,
		result: { outcome: string; output?: unknown },
		actor: Actor,
	): Promise<CommandResult> {
		return this.#onStepEvent(stepRunId, actor, () => ({
			type: "step_completed",
			stepRunId,
			outcome: result.outcome,
			output: result.output,
		}));
	}

	/** A step attempt failed. Retryable failures use the step's retry policy. */
	failStep(
		stepRunId: string,
		failure: { error: string; retryable?: boolean },
		actor: Actor,
	): Promise<CommandResult> {
		return this.#onStepEvent(stepRunId, actor, () => ({
			type: "step_failed",
			stepRunId,
			error: failure.error,
			retryable: failure.retryable ?? true,
		}));
	}

	/** The worker stopped the step after a cancel request. */
	acknowledgeCancel(stepRunId: string, actor: Actor): Promise<CommandResult> {
		return this.#onStepEvent(stepRunId, actor, () => ({ type: "cancel_acknowledged", stepRunId }));
	}

	/**
	 * Cancels a run. A step a worker holds must stop cooperatively: the run waits in
	 * `cancelling` until the worker acknowledges, or the step's deadline passes.
	 */
	async cancelRun(runId: string, reason: string, actor: Actor): Promise<CommandResult> {
		return this.#transaction(async (tx) => {
			const state = await this.#lockRun(tx.db, runId);
			const decision = decide(state.def, state.run, { type: "cancel_requested", reason });
			if (decision.kind === "ignore") return { applied: false, reason: decision.reason };
			await event(tx.db, runId, null, "run.cancel_requested", { reason });
			await this.#apply(tx, state.def, runId, state.run.current, decision, "cancel_requested");
			await audit(tx.db, actor, "workflow_run.cancel_requested", "workflow_run", runId, { reason });
			return { applied: true };
		});
	}

	/**
	 * Requests an approval that no workflow step created, such as a worker escalation or a
	 * budget check. Approval steps in a workflow are created by the engine itself.
	 */
	async createApproval(input: CreateApprovalRequest, actor: Actor): Promise<ApprovalView> {
		return this.#transaction(async ({ db }) => {
			if (input.runId) await this.#lockRun(db, input.runId);
			const [created] = await db
				.insert(approval)
				.values({
					kind: input.kind,
					risk: input.risk,
					requestedAction: input.requestedAction,
					reason: input.reason,
					diffSummary: input.diffSummary,
					riskNotes: input.riskNotes,
					runId: input.runId,
					expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
				})
				.returning({ id: approval.id });
			if (!created) throw new Error("approval insert returned nothing");
			await bindArtefacts(db, created.id, input.artefacts);
			if (input.runId) {
				await event(db, input.runId, null, "approval.requested", { approvalId: created.id });
			}
			await audit(db, actor, "approval.requested", "approval", created.id, {
				kind: input.kind,
				risk: input.risk,
			});
			const [view] = await loadApprovals(db, eq(approval.id, created.id));
			if (!view) throw new Error("created approval not found");
			return view;
		});
	}

	async createIdea(input: CreateIdeaRequest, actor: Actor): Promise<IdeaView> {
		requireOperator(actor, "capture ideas");
		return this.#transaction(async ({ db }) => {
			const [row] = await db.insert(idea).values(input).returning();
			if (!row) throw new Error("idea insert returned nothing");
			await audit(db, actor, "idea.created", "idea", row.id, { title: row.title });
			return toIdeaView(row);
		});
	}

	async listIdeas(filter: { status?: string; limit?: number } = {}): Promise<IdeaView[]> {
		return this.#read((db) =>
			loadIdeas(db, {
				where: filter.status ? eq(idea.status, filter.status) : undefined,
				limit: filter.limit ?? 50,
			}),
		);
	}

	async getIdea(ideaId: string): Promise<IdeaView> {
		const found = await this.#read((db) => loadIdea(db, ideaId));
		if (!found) throw new NotFoundError(`no idea ${ideaId}`);
		return found;
	}

	/**
	 * Starts the opportunity.assess workflow for an idea. The status change, the run and both audit
	 * events commit together, so a second call cannot start a second run.
	 */
	async startIdeaAssessment(ideaId: string, actor: Actor): Promise<{ runId: string }> {
		requireOperator(actor, "start assessments");
		return this.#transaction(async (tx) => {
			// The status guard is in the UPDATE, so two concurrent calls cannot both pass it.
			const claimed = await tx.db
				.update(idea)
				.set({ status: "assessing", updatedAt: this.#now() })
				.where(and(eq(idea.id, ideaId), eq(idea.status, "captured")))
				.returning({
					id: idea.id,
					title: idea.title,
					description: idea.description,
					tags: idea.tags,
				});
			const [claim] = claimed;
			if (!claim) {
				const [current] = await tx.db
					.select({ status: idea.status })
					.from(idea)
					.where(eq(idea.id, ideaId));
				if (!current) throw new NotFoundError(`no idea ${ideaId}`);
				throw new IdeaStateError(`idea is ${current.status}; only a captured idea can be assessed`);
			}
			const { runId } = await this.#startRunInTx(
				tx,
				{
					definitionKey: OPPORTUNITY_ASSESS_KEY,
					// `ideaId` fills {ideaId} in the steps; `idea` is what the agent reads.
					context: {
						ideaId,
						idea: { title: claim.title, description: claim.description, tags: claim.tags },
					},
				},
				actor,
			);
			await tx.db.update(idea).set({ assessmentRunId: runId }).where(eq(idea.id, ideaId));
			await audit(tx.db, actor, "idea.assessment_started", "idea", ideaId, { runId });
			return { runId };
		});
	}

	/** One recorded artefact reference. The content stays in git; callers read it by commit. */
	async getArtefact(artefactId: string): Promise<ArtefactRef & { id: string }> {
		const [row] = await this.#read((db) =>
			db.select().from(artefact).where(eq(artefact.id, artefactId)),
		);
		if (!row) throw new NotFoundError(`no artefact ${artefactId}`);
		return {
			id: row.id,
			type: row.type,
			repo: row.repo,
			path: row.path,
			commitSha: row.commitSha,
			contentHash: row.contentHash,
		};
	}

	async listRuns(
		filter: { status?: string; archived?: "hide" | "show"; limit?: number } = {},
	): Promise<RunSummary[]> {
		const conditions = [
			filter.status ? eq(workflowRun.status, filter.status) : undefined,
			filter.archived === "show" ? undefined : isNull(workflowRun.archivedAt),
		];
		return this.#read((db) =>
			loadRuns(db, { where: and(...conditions), limit: filter.limit ?? 50 }),
		);
	}

	/**
	 * Hides a finished run from the run list and the overview. The run, its events and its usage
	 * stay: `run_event` and `audit_event` are append-only, so a run cannot be deleted.
	 */
	async archiveRun(runId: string, actor: Actor): Promise<CommandResult> {
		requireOperator(actor, "archive runs");
		return this.#transaction(async ({ db }) => {
			const [run] = await db
				.select({ status: workflowRun.status, archivedAt: workflowRun.archivedAt })
				.from(workflowRun)
				.where(eq(workflowRun.id, runId))
				.for("update");
			if (!run) throw new NotFoundError(`no run ${runId}`);
			if (!isTerminalRun(run.status)) {
				throw new RunStateError(`run is ${run.status}; only a finished run can be archived`);
			}
			if (run.archivedAt) return { applied: false, reason: "run is already archived" };
			await db
				.update(workflowRun)
				.set({ archivedAt: this.#now() })
				.where(eq(workflowRun.id, runId));
			await audit(db, actor, "workflow_run.archived", "workflow_run", runId, {
				status: run.status,
			});
			return { applied: true };
		});
	}

	async getUsageSummary(range: { from?: string; to?: string } = {}): Promise<UsageSummary> {
		return this.#read((db) => loadUsageSummary(db, range, this.#now()));
	}

	async getOverview(): Promise<Overview> {
		return this.#read((db) => loadOverview(db, this.#now()));
	}

	async getRun(runId: string): Promise<RunDetail> {
		const detail = await this.#read((db) => loadRunDetail(db, runId));
		if (!detail) throw new NotFoundError(`no run ${runId}`);
		return detail;
	}

	async listApprovals(filter: { status?: string } = {}): Promise<ApprovalView[]> {
		const client = await this.#pool.connect();
		try {
			return await loadApprovals(
				drizzle(client, { schema }),
				filter.status ? eq(approval.status, filter.status) : undefined,
			);
		} finally {
			client.release();
		}
	}

	async getApproval(approvalId: string): Promise<ApprovalView> {
		const client = await this.#pool.connect();
		try {
			const [view] = await loadApprovals(drizzle(client, { schema }), eq(approval.id, approvalId));
			if (!view) throw new NotFoundError(`no approval ${approvalId}`);
			return view;
		} finally {
			client.release();
		}
	}

	/**
	 * Records the operator's decision and resumes the run in one transaction (07 §4 rule 3).
	 *
	 * Only an operator may decide. The check lives here, not only at the HTTP edge, so no
	 * caller inside the process (worker routes, agents, jobs) can decide by construction.
	 *
	 * If a bound artefact's content changed since the request, nothing is decided: the approval
	 * is invalidated and a replacement is requested at the new content (rule 2). The content
	 * check runs just before the transaction, so a change in that window is not caught; the
	 * operator saw a specific hash, and the merge step re-verifies it at the point of effect.
	 */
	async decideApproval(
		approvalId: string,
		input: DecideApprovalRequest,
		actor: Actor,
	): Promise<
		| { result: "decided"; approval: ApprovalView }
		| { result: "invalidated"; approval: ApprovalView; replacement: ApprovalView }
		| { result: "not_decided"; reason: string }
	> {
		if (actor.type !== "operator") {
			throw new ForbiddenError(`${actor.type} actors cannot decide approvals`);
		}
		const bound = await this.#currentArtefacts(approvalId, input.decision);
		// Before the transaction, like the resolver: it is a network call. Skipped when the content
		// changed, because that decision is not made; the replacement is decided on its own.
		const assessment = bound.some((b) => b.nowHash !== b.ref.contentHash)
			? null
			: await assessmentToApply(this.#artefactReader, bound, input.decision);

		return this.#transaction(async (tx) => {
			const { db } = tx;
			const [head] = await db
				.select({ runId: approval.runId })
				.from(approval)
				.where(eq(approval.id, approvalId));
			if (!head) throw new NotFoundError(`no approval ${approvalId}`);
			// Same lock order as every run command: run row first, then the approval.
			if (head.runId) await this.#lockRun(db, head.runId);
			const [row] = await db
				.select()
				.from(approval)
				.where(eq(approval.id, approvalId))
				.for("update");
			if (!row) throw new NotFoundError(`no approval ${approvalId}`);
			if (row.status !== "pending") {
				return { result: "not_decided", reason: `approval is ${row.status}` };
			}
			const now = new Date();
			if (row.expiresAt && row.expiresAt <= now) {
				await db.update(approval).set({ status: "expired" }).where(eq(approval.id, approvalId));
				await audit(db, SYSTEM, "approval.expired", "approval", approvalId, {});
				return { result: "not_decided", reason: "approval expired" };
			}

			const stale = bound.filter((b) => b.nowHash !== b.ref.contentHash);
			if (stale.length > 0) {
				await db.update(approval).set({ status: "invalidated" }).where(eq(approval.id, approvalId));
				const [replacement] = await db
					.insert(approval)
					.values({
						kind: row.kind,
						risk: row.risk,
						requestedAction: row.requestedAction,
						reason: row.reason,
						context: row.context,
						diffSummary: row.diffSummary,
						riskNotes: row.riskNotes,
						runId: row.runId,
						stepRunId: row.stepRunId,
						expiresAt: row.expiresAt,
					})
					.returning({ id: approval.id });
				if (!replacement) throw new Error("replacement approval insert returned nothing");
				// Re-bind to the new content. The commit is unknown to the engine, so the
				// resolver's hash doubles as the version marker until git integration lands.
				await bindArtefacts(
					db,
					replacement.id,
					bound.map((b) => ({
						...b.ref,
						commitSha: b.nowCommitSha ?? b.ref.commitSha,
						contentHash: b.nowHash,
					})),
				);
				if (row.runId) {
					await event(db, row.runId, row.stepRunId, "approval.invalidated", {
						approvalId,
						replacementId: replacement.id,
						changed: stale.map((s) => `${s.ref.repo}:${s.ref.path}`),
					});
					await event(db, row.runId, row.stepRunId, "approval.requested", {
						approvalId: replacement.id,
					});
				}
				await audit(db, actor, "approval.invalidated", "approval", approvalId, {
					replacementId: replacement.id,
				});
				const [old] = await loadApprovals(db, eq(approval.id, approvalId));
				const [next] = await loadApprovals(db, eq(approval.id, replacement.id));
				if (!old || !next) throw new Error("approval vanished inside its transaction");
				return { result: "invalidated", approval: old, replacement: next };
			}

			await db
				.update(approval)
				.set({
					status: input.decision,
					decisionReason: input.reason,
					approver: actor.id,
					decidedAt: now,
				})
				.where(eq(approval.id, approvalId));
			await audit(db, actor, "approval.decided", "approval", approvalId, {
				decision: input.decision,
				reason: input.reason,
				runId: row.runId,
			});
			if (row.runId) {
				await event(db, row.runId, row.stepRunId, "approval.decided", {
					approvalId,
					decision: input.decision,
				});
			}
			if (assessment && row.runId) {
				// In the same transaction as the decision, so the idea and the approval cannot disagree.
				const status = input.decision === "approved" ? "accepted" : "rejected";
				const verdict = assessment.front?.verdict ?? null;
				const score = assessment.front?.score ?? null;
				const [changed] = await db
					.update(idea)
					.set({ status, verdict, score, updatedAt: now })
					.where(and(eq(idea.assessmentRunId, row.runId), eq(idea.status, "assessing")))
					.returning({ id: idea.id });
				if (changed) {
					await audit(db, actor, "idea.assessed", "idea", changed.id, {
						approvalId,
						status,
						verdict,
						score,
					});
				}
			}
			if (row.stepRunId) {
				const stepRunId = row.stepRunId;
				const resumed = await this.#stepEventInTx(
					tx,
					stepRunId,
					actor,
					() => ({ type: "step_completed", stepRunId, outcome: input.decision }),
					true,
				);
				// A pending approval always belongs to the live step (cancel withdraws it), so
				// not resuming means state is inconsistent: roll the decision back.
				if (!resumed.applied) throw new Error(`approval ${approvalId} could not resume its run`);
			}
			const [view] = await loadApprovals(db, eq(approval.id, approvalId));
			if (!view) throw new Error("approval vanished inside its transaction");
			return { result: "decided", approval: view };
		});
	}

	/**
	 * What each bound artefact is now. Approving grants something, so for an approval this asks the
	 * resolver and fails closed when it cannot. Any other decision grants nothing: it keeps what was
	 * bound, so rejecting does not depend on GitHub, or on the document still being where the check
	 * looks (#107).
	 */
	async #currentArtefacts(approvalId: string, decision: DecideApprovalRequest["decision"]) {
		const client = await this.#pool.connect();
		let refs: Awaited<ReturnType<typeof boundArtefacts>>;
		try {
			refs = await boundArtefacts(drizzle(client, { schema }), approvalId);
		} finally {
			client.release();
		}
		if (refs.length === 0) return [];
		if (decision !== "approved") {
			return refs.map((ref) => ({ ref, nowHash: ref.contentHash, nowCommitSha: ref.commitSha }));
		}
		const resolver = this.#artefactResolver;
		if (!resolver) {
			throw new ArtefactVerificationError(
				"approval is bound to artefacts but no artefact resolver is configured",
			);
		}
		return Promise.all(
			refs.map(async (ref) => {
				const now = await resolver.current({ repo: ref.repo, path: ref.path, ref: ref.ref });
				if (!now) {
					throw new ArtefactVerificationError(`${ref.repo}:${ref.path} no longer exists`);
				}
				return { ref, nowHash: now.contentHash, nowCommitSha: now.commitSha };
			}),
		);
	}

	async #onStepEvent(
		stepRunId: string,
		actor: Actor,
		makeEvent: (current: CurrentStep) => EngineEvent,
	): Promise<CommandResult> {
		return this.#transaction((tx) => this.#stepEventInTx(tx, stepRunId, actor, makeEvent, false));
	}

	async #stepEventInTx(
		tx: Tx,
		stepRunId: string,
		actor: Actor,
		makeEvent: (current: CurrentStep) => EngineEvent,
		/** True only for the approval decision path. */
		completesApproval: boolean,
		/** Runs inside the same transaction once the event is known to apply, before it does. */
		beforeApply?: () => Promise<void>,
	): Promise<CommandResult> {
		const [target] = await tx.db
			.select({ runId: stepRun.runId })
			.from(stepRun)
			.where(eq(stepRun.id, stepRunId));
		if (!target) throw new NotFoundError(`no step run ${stepRunId}`);
		const state = await this.#lockRun(tx.db, target.runId);
		const current = state.run.current;
		// A step event for a step run that is no longer current is a late duplicate.
		if (!current || current.id !== stepRunId) {
			return { applied: false, reason: "not the current step run" };
		}
		const engineEvent = makeEvent(current);
		// An approval step ends only through decideApproval. Without this, any caller of
		// completeStep could report "approved" and skip the operator.
		if (
			engineEvent.type === "step_completed" &&
			state.def.steps[current.stepKey]?.type === "approval" &&
			!completesApproval
		) {
			throw new ForbiddenError("approval steps complete only through decideApproval");
		}
		const decision = decide(state.def, state.run, engineEvent);
		if (decision.kind === "ignore") return { applied: false, reason: decision.reason };
		await beforeApply?.();
		await this.#apply(tx, state.def, target.runId, current, decision, engineEvent.type);
		if (actor !== SYSTEM) {
			await audit(tx.db, actor, `step_run.${engineEvent.type}`, "step_run", stepRunId, {
				runId: target.runId,
			});
		}
		return { applied: true };
	}

	/**
	 * Binds an approval to what the named step's latest successful attempt committed. Fails the
	 * transition, and so the step that led here, if there is nothing to bind: an approval that
	 * claims to cover a document but covers none would be worse than no approval.
	 */
	async #bindToStep(db: Db, approvalId: string, runId: string, approvalStep: string, bind: string) {
		const [source] = await db
			.select({ id: stepRun.id })
			.from(stepRun)
			.where(
				and(eq(stepRun.runId, runId), eq(stepRun.stepKey, bind), eq(stepRun.status, "succeeded")),
			)
			.orderBy(desc(stepRun.attempt))
			.limit(1);
		const refs = source ? await artefactsOfStepRun(db, source.id) : [];
		if (refs.length === 0) {
			throw new Error(
				`approval step "${approvalStep}" is bound to "${bind}", which recorded no artefacts`,
			);
		}
		await bindArtefacts(db, approvalId, refs);
	}

	async #lockRun(db: Db, runId: string): Promise<{ def: WorkflowDefinition; run: RunState }> {
		const [run] = await db
			.select()
			.from(workflowRun)
			.where(eq(workflowRun.id, runId))
			.for("update");
		if (!run) throw new NotFoundError(`no run ${runId}`);
		const def = await this.#definition(db, run.definitionId);
		let current: CurrentStep | null = null;
		if (run.currentStepKey) {
			const attempts = await db
				.select({ id: stepRun.id, attempt: stepRun.attempt, status: stepRun.status })
				.from(stepRun)
				.where(and(eq(stepRun.runId, runId), eq(stepRun.stepKey, run.currentStepKey)))
				.orderBy(desc(stepRun.attempt));
			const [latest, ...earlier] = attempts;
			if (latest) {
				// Retries of this visit are the failed attempts directly before the latest one.
				// A paused attempt is neither a failure nor the end of the streak.
				const settled = earlier.filter((a) => a.status !== "paused");
				const firstNonFailed = settled.findIndex((a) => a.status !== "failed");
				current = {
					id: latest.id,
					stepKey: run.currentStepKey,
					attempt: latest.attempt,
					status: latest.status as StepStatus,
					priorFailures: firstNonFailed === -1 ? settled.length : firstNonFailed,
				};
			}
		}
		return { def, run: { status: run.status as RunStatus, current } };
	}

	async #apply(
		tx: Tx,
		def: WorkflowDefinition,
		runId: string,
		current: CurrentStep | null,
		decision: Extract<Decision, { kind: "apply" }>,
		cause: EngineEvent["type"],
	): Promise<void> {
		const { db } = tx;
		const now = new Date();

		if (decision.closeStep && current) {
			const { status, output, error } = decision.closeStep;
			const closed = await db
				.update(stepRun)
				.set({
					status,
					output: output ?? null,
					error: error ?? null,
					finishedAt: now,
					updatedAt: now,
				})
				.where(and(eq(stepRun.id, current.id), eq(stepRun.status, current.status)))
				.returning({ id: stepRun.id });
			// The run row lock makes this unreachable unless something bypassed the engine.
			if (closed.length !== 1)
				throw new Error(`step run ${current.id} changed underneath the engine`);
			await event(db, runId, current.id, `step.${status}`, {
				cause,
				error,
				attempt: current.attempt,
			});
			if (status === "cancelled") await this.#withdrawStep(tx, def, current);
			// The session that asked is gone, so nobody is waiting for these answers.
			await db
				.update(approval)
				.set({ status: "cancelled" })
				.where(
					and(
						eq(approval.status, "pending"),
						eq(approval.kind, "sensitive_permission"),
						sql`${approval.context}->>'stepRunId' = ${current.id}`,
					),
				);
		}

		const { next } = decision;
		switch (next.kind) {
			case "enter":
				await this.#enterStep(tx, def, runId, next.stepKey, next.delaySeconds, next.retry);
				break;
			case "cancelling":
				await db
					.update(workflowRun)
					.set({ status: "cancelling", updatedAt: now })
					.where(eq(workflowRun.id, runId));
				break;
			case "end":
				await db
					.update(workflowRun)
					.set({ status: next.status, error: next.error ?? null, finishedAt: now, updatedAt: now })
					.where(eq(workflowRun.id, runId));
				await event(db, runId, null, `run.${next.status}`, { cause, error: next.error });
				break;
		}
	}

	async #enterStep(
		tx: Tx,
		def: WorkflowDefinition,
		runId: string,
		stepKey: string,
		delaySeconds: number,
		retry: boolean,
	): Promise<void> {
		const { db } = tx;
		const step = def.steps[stepKey] as Step;
		const now = new Date();
		const [{ attempt } = { attempt: 0 }] = await db
			.select({ attempt: sql<number>`coalesce(max(${stepRun.attempt}), 0)::int` })
			.from(stepRun)
			.where(and(eq(stepRun.runId, runId), eq(stepRun.stepKey, stepKey)));

		const isTask = step.type === "agent_task";
		const status: StepStatus = isTask ? "queued" : "waiting_approval";
		const deadline = isTask
			? new Date(now.getTime() + (delaySeconds + step.deadlineSeconds) * 1000)
			: null;
		const [row] = await db
			.insert(stepRun)
			.values({ runId, stepKey, status, attempt: attempt + 1, deadline, input: step })
			.returning({ id: stepRun.id });
		if (!row) throw new Error("step run insert returned nothing");

		const runStatus: RunStatus = isTask ? "running" : "waiting_approval";
		await db
			.update(workflowRun)
			.set({
				status: runStatus,
				currentStepKey: stepKey,
				updatedAt: now,
				startedAt: sql`coalesce(${workflowRun.startedAt}, now())`,
			})
			.where(eq(workflowRun.id, runId));
		await event(db, runId, row.id, retry ? "step.retry_scheduled" : "step.entered", {
			stepKey,
			type: step.type,
			attempt: attempt + 1,
			delaySeconds,
		});

		if (step.type === "agent_task") {
			const job: AgentTaskJob = { stepRunId: row.id, runId };
			await this.#boss.send(AGENT_TASK_QUEUE, job, {
				...tx.queue,
				id: row.id,
				startAfter: delaySeconds,
				expireInSeconds: step.deadlineSeconds,
			});
			await this.#boss.send(
				DEADLINE_QUEUE,
				{ stepRunId: row.id },
				{ ...tx.queue, startAfter: delaySeconds + step.deadlineSeconds },
			);
		} else {
			const [created] = await db
				.insert(approval)
				.values({
					kind: step.kind,
					risk: step.risk,
					requestedAction: step.requestedAction,
					reason: step.reason,
					context: { workflow: def.key, version: def.version, stepKey },
					runId,
					stepRunId: row.id,
				})
				.returning({ id: approval.id });
			if (!created) throw new Error("approval insert returned nothing");
			if (step.bind) await this.#bindToStep(db, created.id, runId, stepKey, step.bind);
			await event(db, runId, row.id, "approval.requested", { approvalId: created.id });
		}
	}

	// ---- Workers and job leasing (issue #10) ----
	//
	// Lock order everywhere: job_lease row first, then the run row. Paths that only know the run
	// (cancel, deadline) never touch lease rows, so the two orders cannot cross.

	/** The operator creates a one-time code and hands it to the worker host. */
	async createEnrolmentCode(
		actor: Actor,
		ttlSeconds = DEFAULT_ENROLMENT_TTL_SECONDS,
	): Promise<{ code: string; expiresAt: Date }> {
		requireOperator(actor, "create enrolment codes");
		return this.#transaction(async ({ db }) => {
			const created = await insertEnrolmentCode(db, this.#now(), ttlSeconds);
			await audit(db, actor, "worker.enrolment_code_created", "worker", "-", {
				expiresAt: created.expiresAt.toISOString(),
			});
			return created;
		});
	}

	/** Spends a code and returns the worker's token. The caller has no identity before this. */
	async enrolWorker(input: EnrolWorkerRequest): Promise<EnrolWorkerResponse> {
		return this.#transaction(async ({ db }) => {
			const created = await enrol(db, this.#now(), input);
			await audit(
				db,
				{ type: "worker", id: created.workerId },
				"worker.enrolled",
				"worker",
				created.workerId,
				{ name: input.name },
			);
			return created;
		});
	}

	/** Resolves a bearer token. A revoked worker's token is refused here, on every request. */
	async authenticateWorker(token: string): Promise<{ workerId: string } | null> {
		const client = await this.#pool.connect();
		try {
			const found = await workerForToken(drizzle(client, { schema }), token);
			return found ? { workerId: found.id } : null;
		} finally {
			client.release();
		}
	}

	async listWorkers(): Promise<WorkerView[]> {
		const client = await this.#pool.connect();
		try {
			return await listWorkerViews(drizzle(client, { schema }));
		} finally {
			client.release();
		}
	}

	/**
	 * Blocks the worker's token and takes back its leases; each step is retried under its retry
	 * policy. The token is blocked first and in its own transaction, so it stops working at once.
	 */
	async revokeWorker(workerId: string, actor: Actor): Promise<void> {
		requireOperator(actor, "revoke workers");
		await this.#transaction(async ({ db }) => {
			const revoked = await db
				.update(worker)
				.set({ revokedAt: this.#now() })
				.where(and(eq(worker.id, workerId), isNull(worker.revokedAt)))
				.returning({ id: worker.id });
			if (revoked.length === 0) {
				const [existing] = await db
					.select({ id: worker.id })
					.from(worker)
					.where(eq(worker.id, workerId));
				if (!existing) throw new NotFoundError(`no worker ${workerId}`);
				return; // already revoked
			}
			await audit(db, actor, "worker.revoked", "worker", workerId, {});
		});
		const live = await this.#pool.query<{ step_run_id: string }>(
			"select step_run_id from job_lease where worker_id = $1 and ended_at is null",
			[workerId],
		);
		for (const row of live.rows) {
			await this.#endLeaseWithFailure(row.step_run_id, "revoked", "worker was revoked", () => true);
		}
	}

	/**
	 * Hands the next queued step to a worker, or returns null if there is none. The queue fetch,
	 * the step's move to `running` and the lease row commit together, so a job is never held
	 * without a lease row to expire.
	 */
	async leaseJob(workerId: string): Promise<JobLease | null> {
		await this.#touchWorker(workerId);
		return this.#transaction(async (tx) => {
			const [job] = await this.#boss.fetch<AgentTaskJob>(AGENT_TASK_QUEUE, {
				...tx.queue,
				batchSize: 1,
			});
			if (!job) return null;
			const { stepRunId, runId } = job.data;
			const state = await this.#lockRun(tx.db, runId);
			const { current } = state.run;
			// The step was cancelled or superseded while its job waited: drop the job.
			if (
				!current ||
				current.id !== stepRunId ||
				current.status !== "queued" ||
				state.run.status !== "running"
			) {
				await this.#boss.complete(AGENT_TASK_QUEUE, job.id, null, tx.queue);
				return null;
			}
			const now = this.#now();
			const leaseExpiresAt = new Date(now.getTime() + this.#leaseSeconds * 1000);
			const [stepRow] = await tx.db
				.update(stepRun)
				.set({ status: "running", startedAt: now, updatedAt: now })
				.where(eq(stepRun.id, stepRunId))
				.returning({ input: stepRun.input });
			await tx.db.insert(jobLease).values({
				stepRunId,
				workerId,
				jobId: job.id,
				leasedAt: now,
				heartbeatAt: now,
				expiresAt: leaseExpiresAt,
			});
			await event(tx.db, runId, stepRunId, "step.leased", { workerId, attempt: current.attempt });
			await audit(tx.db, { type: "worker", id: workerId }, "job.leased", "step_run", stepRunId, {
				runId,
				attempt: current.attempt,
			});
			const [run] = await tx.db
				.select({ context: workflowRun.context })
				.from(workflowRun)
				.where(eq(workflowRun.id, runId));
			const runContext = (run?.context ?? {}) as Record<string, unknown>;
			const revision = await revisionRequestFor(tx.db, runId, stepRunId);
			return {
				stepRunId,
				runId,
				stepKey: current.stepKey,
				attempt: current.attempt,
				step: stepRow?.input,
				runContext: revision ? { revision, ...runContext } : runContext,
				leaseExpiresAt: leaseExpiresAt.toISOString(),
				leaseSeconds: this.#leaseSeconds,
			};
		});
	}

	/**
	 * Extends the lease. Not audited: it changes only the lease row, and one entry per beat would
	 * bury the audit log. Throws {@link LeaseLostError} if the lease is gone or the step is no
	 * longer running (deadline reached), after ending the lease so it is not left dangling.
	 */
	async heartbeat(stepRunId: string, workerId: string): Promise<HeartbeatResponse> {
		await this.#touchWorker(workerId);
		const result = await this.#transaction(async ({ db }) => {
			const lease = await this.#liveLease(db, stepRunId, workerId);
			const [row] = await db
				.select({ stepStatus: stepRun.status, runStatus: workflowRun.status })
				.from(stepRun)
				.innerJoin(workflowRun, eq(workflowRun.id, stepRun.runId))
				.where(eq(stepRun.id, stepRunId));
			if (!row || row.stepStatus !== "running") {
				await endLease(db, lease.id, this.#now(), "expired");
				return null;
			}
			const now = this.#now();
			const leaseExpiresAt = new Date(now.getTime() + this.#leaseSeconds * 1000);
			await db
				.update(jobLease)
				.set({ heartbeatAt: now, expiresAt: leaseExpiresAt })
				.where(eq(jobLease.id, lease.id));
			return {
				leaseExpiresAt: leaseExpiresAt.toISOString(),
				cancelRequested: row.runStatus === "cancelling",
			};
		});
		if (!result) throw new LeaseLostError("the step is no longer running");
		return result;
	}

	/**
	 * Appends worker events to the run's log. They are the audit of what the agent did, so each
	 * is stored under a `worker.` type that no engine transition can collide with.
	 */
	async recordWorkerEvents(
		stepRunId: string,
		workerId: string,
		events: readonly WorkerEvent[],
	): Promise<void> {
		await this.#transaction(async ({ db }) => {
			await this.#liveLease(db, stepRunId, workerId);
			const [target] = await db
				.select({ runId: stepRun.runId })
				.from(stepRun)
				.where(eq(stepRun.id, stepRunId));
			if (!target) throw new NotFoundError(`no step run ${stepRunId}`);
			await db.insert(runEvent).values(
				events.map((e) => ({
					runId: target.runId,
					stepRunId,
					type: `worker.${e.kind}`,
					payload: e.data,
				})),
			);
			// Every AI session yields a usage row, subscription ones included (invariant 4). It
			// shares the event's transaction so the log and the meter cannot disagree.
			const usage = events.flatMap((e) => (e.kind === "usage" ? [e.data] : []));
			if (usage.length > 0) {
				await db.insert(usageRecord).values(
					usage.map((u) => ({
						runId: target.runId,
						stepRunId,
						workerId,
						billingType: u.billingType,
						provider: u.provider,
						model: u.model,
						runtimeProfile: u.runtimeProfile,
						role: u.role,
						inputTokens: u.inputTokens,
						outputTokens: u.outputTokens,
						cacheReadTokens: u.cacheReadTokens,
						cacheWriteTokens: u.cacheWriteTokens,
						// Notional for subscription sessions; never recorded as billed.
						estimatedCost: u.estimatedCostUsd.toFixed(6),
						billedCost: u.billingType === "subscription" ? null : u.estimatedCostUsd.toFixed(6),
						durationMs: u.durationMs,
						success: u.success,
						error: u.error,
					})),
				);
			}
		});
	}

	/** The worker reports how its attempt ended. The engine decides what happens next. */
	async finishJob(stepRunId: string, workerId: string, result: JobResult): Promise<CommandResult> {
		const actor: Actor = { type: "worker", id: workerId };
		return this.#transaction(async (tx) => {
			const lease = await this.#liveLease(tx.db, stepRunId, workerId);
			const reported = await this.#checkReportedArtefacts(tx.db, stepRunId, result);
			const [owner] = await tx.db
				.select({ runId: stepRun.runId })
				.from(stepRun)
				.where(eq(stepRun.id, stepRunId));
			const applied = await this.#stepEventInTx(
				tx,
				stepRunId,
				actor,
				(): EngineEvent => {
					switch (reported.status) {
						case "completed":
							return {
								type: "step_completed",
								stepRunId,
								outcome: reported.outcome,
								output: reported.output,
							};
						case "failed":
							return {
								type: "step_failed",
								stepRunId,
								error: reported.error,
								retryable: reported.retryable,
							};
						case "cancelled":
							return { type: "cancel_acknowledged", stepRunId };
						case "paused":
							return {
								type: "step_paused",
								stepRunId,
								reason: reported.reason,
								delaySeconds: this.#pauseDelaySeconds(reported.resumeAt),
							};
					}
				},
				false,
				async () => {
					// Before the step closes, so an approval it leads to can bind these.
					if (reported.status !== "completed" || !owner) return;
					await recordArtefacts(tx.db, owner.runId, stepRunId, reported.artefacts);
					if (reported.artefacts.length > 0) {
						await event(tx.db, owner.runId, stepRunId, "artefacts.recorded", {
							artefacts: reported.artefacts.map((a) => ({
								type: a.type,
								path: a.path,
								commitSha: a.commitSha,
							})),
						});
					}
				},
			);
			await endLease(tx.db, lease.id, this.#now(), LEASE_END_REASON[reported.status]);
			await this.#boss.complete(AGENT_TASK_QUEUE, lease.jobId, null, tx.queue);
			return applied;
		});
	}

	/**
	 * A worker that says it finished a step that declares `produces` must also say what it
	 * committed, one artefact type per declaration and no others. Otherwise an approval bound to
	 * this step would bind nothing. A mismatch fails the step instead of completing it.
	 */
	async #checkReportedArtefacts(db: Db, stepRunId: string, result: JobResult): Promise<JobResult> {
		if (result.status !== "completed") return result;
		const [row] = await db
			.select({ input: stepRun.input })
			.from(stepRun)
			.where(eq(stepRun.id, stepRunId));
		const step = AgentTaskStep.safeParse(row?.input);
		if (!step.success) return result;
		const declared = new Set(step.data.produces.map((p) => p.type));
		const reported = new Set(result.artefacts.map((a) => a.type));
		const missing = [...declared].filter((t) => !reported.has(t));
		const unexpected = [...reported].filter((t) => !declared.has(t));
		if (missing.length === 0 && unexpected.length === 0) return result;
		const problems = [
			missing.length > 0 ? `no artefact reported for ${missing.join(", ")}` : null,
			unexpected.length > 0 ? `undeclared artefact types ${unexpected.join(", ")}` : null,
		].filter(Boolean);
		// Retrying would repeat the same mismatch, so do not spend an attempt.
		return {
			status: "failed",
			error: `the worker's report does not match the step's produces: ${problems.join("; ")}`,
			retryable: false,
		};
	}

	/** Seconds until a paused step runs again, kept inside sane bounds. */
	#pauseDelaySeconds(resumeAt: string | undefined): number {
		if (!resumeAt) return DEFAULT_PAUSE_SECONDS;
		const seconds = Math.ceil((new Date(resumeAt).getTime() - this.#now().getTime()) / 1000);
		// The HTTP boundary only accepts ISO times, but this method must hold for any caller:
		// NaN would pass through min and max unchanged and reach the queue.
		if (Number.isNaN(seconds)) return DEFAULT_PAUSE_SECONDS;
		return Math.min(MAX_PAUSE_SECONDS, Math.max(MIN_PAUSE_SECONDS, seconds));
	}

	/**
	 * A session asks to use a tool its profile does not pre-approve. This only creates the
	 * approval; nothing here, and no worker credential, can decide it. The approval hangs off
	 * the run, not the step, because deciding a step-bound approval completes the step.
	 */
	async requestToolApproval(
		stepRunId: string,
		workerId: string,
		input: ToolApprovalRequest,
	): Promise<ToolApprovalStatus> {
		const actor: Actor = { type: "worker", id: workerId };
		return this.#transaction(async ({ db }) => {
			await this.#liveLease(db, stepRunId, workerId);
			const [target] = await db
				.select({ runId: stepRun.runId })
				.from(stepRun)
				.where(eq(stepRun.id, stepRunId));
			if (!target) throw new NotFoundError(`no step run ${stepRunId}`);
			const now = this.#now();
			const [created] = await db
				.insert(approval)
				.values({
					kind: "sensitive_permission",
					risk: input.risk,
					requestedAction: `${input.tool}: ${input.summary}`,
					reason: `The agent session asked to use ${input.tool}, which its tool profile does not pre-approve.`,
					context: { stepRunId, tool: input.tool, workerId },
					runId: target.runId,
					expiresAt: new Date(now.getTime() + TOOL_APPROVAL_TTL_SECONDS * 1000),
				})
				.returning({ id: approval.id });
			if (!created) throw new Error("approval insert returned nothing");
			await event(db, target.runId, stepRunId, "approval.requested", {
				approvalId: created.id,
				tool: input.tool,
			});
			await audit(db, actor, "approval.requested", "approval", created.id, {
				kind: "sensitive_permission",
				risk: input.risk,
				tool: input.tool,
			});
			return { approvalId: created.id, status: "pending", decisionReason: null };
		});
	}

	/** What the operator decided about a tool request. Only the requesting step may ask. */
	async getToolApproval(
		stepRunId: string,
		workerId: string,
		approvalId: string,
	): Promise<ToolApprovalStatus> {
		return this.#transaction(async ({ db }) => {
			await this.#liveLease(db, stepRunId, workerId);
			const [row] = await db
				.select()
				.from(approval)
				.where(
					and(eq(approval.id, approvalId), sql`${approval.context}->>'stepRunId' = ${stepRunId}`),
				)
				.for("update");
			if (!row) throw new NotFoundError(`no approval ${approvalId} for this step`);
			let status = row.status;
			if (status === "pending" && row.expiresAt && row.expiresAt <= this.#now()) {
				await db.update(approval).set({ status: "expired" }).where(eq(approval.id, row.id));
				await audit(db, SYSTEM, "approval.expired", "approval", row.id, {});
				status = "expired";
			}
			return { approvalId: row.id, status, decisionReason: row.decisionReason };
		});
	}

	/**
	 * Requeues steps whose worker stopped heartbeating, under each step's retry policy. Runs on a
	 * timer; also callable directly. Returns how many leases it expired.
	 */
	async expireLeases(): Promise<number> {
		const now = this.#now();
		const due = await this.#pool.query<{ step_run_id: string }>(
			"select step_run_id from job_lease where ended_at is null and expires_at <= $1",
			[now],
		);
		let expired = 0;
		for (const row of due.rows) {
			try {
				const ended = await this.#endLeaseWithFailure(
					row.step_run_id,
					"expired",
					"lease expired: the worker stopped heartbeating",
					// Re-checked under the lock: a heartbeat may have extended it meanwhile.
					(lease) => lease.expiresAt <= this.#now(),
				);
				if (ended) expired++;
			} catch (err) {
				this.#logger.error({ err, stepRunId: row.step_run_id }, "could not expire lease");
			}
		}
		return expired;
	}

	/** Ends a live lease and fails its step as retryable, in one transaction. */
	async #endLeaseWithFailure(
		stepRunId: string,
		reason: "expired" | "revoked",
		error: string,
		shouldEnd: (lease: { expiresAt: Date }) => boolean,
	): Promise<boolean> {
		return this.#transaction(async (tx) => {
			const [lease] = await tx.db
				.select()
				.from(jobLease)
				.where(and(eq(jobLease.stepRunId, stepRunId), isNull(jobLease.endedAt)))
				.for("update");
			if (!lease || !shouldEnd(lease)) return false;
			await this.#stepEventInTx(
				tx,
				stepRunId,
				SYSTEM,
				(): EngineEvent => ({ type: "step_failed", stepRunId, error, retryable: true }),
				false,
			);
			await endLease(tx.db, lease.id, this.#now(), reason);
			await this.#boss.complete(AGENT_TASK_QUEUE, lease.jobId, null, tx.queue);
			const [target] = await tx.db
				.select({ runId: stepRun.runId })
				.from(stepRun)
				.where(eq(stepRun.id, stepRunId));
			if (target) {
				await event(tx.db, target.runId, stepRunId, `step.lease_${reason}`, {
					workerId: lease.workerId,
				});
			}
			await audit(tx.db, SYSTEM, `job_lease.${reason}`, "step_run", stepRunId, {
				workerId: lease.workerId,
			});
			return true;
		});
	}

	/**
	 * Locks the step's live lease and checks it belongs to this worker and has not run out.
	 * An expired-but-unswept lease counts as lost: the sweep is about to requeue the step, and
	 * accepting a late result would race it.
	 */
	async #liveLease(db: Db, stepRunId: string, workerId: string) {
		const [lease] = await db
			.select()
			.from(jobLease)
			.where(and(eq(jobLease.stepRunId, stepRunId), isNull(jobLease.endedAt)))
			.for("update");
		if (!lease || lease.workerId !== workerId || lease.expiresAt <= this.#now()) {
			throw new LeaseLostError("no live lease for this worker on that step");
		}
		return lease;
	}

	/** Outside any transaction on purpose: it must not add a worker-row lock to lease paths. */
	async #touchWorker(workerId: string): Promise<void> {
		await this.#pool.query("update worker set last_heartbeat_at = $2 where id = $1", [
			workerId,
			this.#now(),
		]);
	}

	/** Takes back what entering the step handed out: its queued job or its pending approval. */
	async #withdrawStep(tx: Tx, def: WorkflowDefinition, current: CurrentStep): Promise<void> {
		const step = def.steps[current.stepKey] as Step;
		if (step.type === "agent_task") {
			await this.#boss.cancel(AGENT_TASK_QUEUE, current.id, tx.queue);
		} else {
			await tx.db
				.update(approval)
				.set({ status: "cancelled" })
				.where(and(eq(approval.stepRunId, current.id), eq(approval.status, "pending")));
		}
	}

	async #definition(db: Db, id: string): Promise<WorkflowDefinition> {
		const cached = this.#definitions.get(id);
		if (cached) return cached;
		const [row] = await db
			.select({ definition: workflowDefinition.definition })
			.from(workflowDefinition)
			.where(eq(workflowDefinition.id, id));
		if (!row) throw new NotFoundError(`no definition ${id}`);
		const def = parseDefinition(row.definition);
		this.#definitions.set(id, def);
		return def;
	}

	/** Runs a read-only query on a pooled connection, outside any transaction. */
	async #read<T>(fn: (db: Db) => Promise<T>): Promise<T> {
		const client = await this.#pool.connect();
		try {
			return await fn(drizzle(client, { schema }));
		} finally {
			client.release();
		}
	}

	async #transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
		const client = await this.#pool.connect();
		try {
			await client.query("BEGIN");
			const tx: Tx = {
				db: drizzle(client, { schema }),
				queue: { db: { executeSql: (text, values) => client.query(text, values) } },
			};
			const result = await fn(tx);
			await client.query("COMMIT");
			return result;
		} catch (error) {
			await client.query("ROLLBACK").catch((rollbackError: unknown) => {
				this.#logger.warn({ err: rollbackError }, "rollback failed");
			});
			throw error;
		} finally {
			client.release();
		}
	}
}

function requireOperator(actor: Actor, what: string): void {
	if (actor.type !== "operator") throw new ForbiddenError(`${actor.type} actors cannot ${what}`);
}

const LEASE_END_REASON = {
	completed: "completed",
	failed: "failed",
	cancelled: "cancelled",
	paused: "paused",
} as const satisfies Record<JobResult["status"], (typeof leaseEndReasons)[number]>;

/** How long an operator has to answer a tool request before the session gives up. */
const TOOL_APPROVAL_TTL_SECONDS = 30 * 60;

function endLease(db: Db, leaseId: string, now: Date, reason: (typeof leaseEndReasons)[number]) {
	return db
		.update(jobLease)
		.set({ endedAt: now, endReason: reason })
		.where(eq(jobLease.id, leaseId));
}

function event(db: Db, runId: string, stepRunId: string | null, type: string, payload: object) {
	return db.insert(runEvent).values({ runId, stepRunId, type, payload });
}

function audit(
	db: Db,
	actor: Actor,
	action: string,
	subjectType: string,
	subjectId: string,
	data: object,
) {
	return db
		.insert(auditEvent)
		.values({ actorType: actor.type, actorId: actor.id, action, subjectType, subjectId, data });
}
