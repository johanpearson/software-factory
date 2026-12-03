// Executes workflow runs: loads state, asks the reducer what to do, and applies the decision.
//
// Durability rule (CLAUDE.md): each transition, its run_event rows, any audit_event and any job
// enqueue happen in ONE transaction. pg-boss sends through the transaction's connection, so a
// rollback also drops the job. Transitions on a run are serialised by locking its row.
import type {
	ApprovalView,
	CreateApprovalRequest,
	DecideApprovalRequest,
	Step,
	WorkflowDefinition,
	WorkflowDefinitionInput,
} from "@factory/contracts";
import {
	type actorTypes,
	approval,
	auditEvent,
	QUEUE_SCHEMA,
	runEvent,
	schema,
	stepRun,
	workflowDefinition,
	workflowRun,
} from "@factory/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { type ConnectionOptions, PgBoss } from "pg-boss";
import {
	type ArtefactResolver,
	ArtefactVerificationError,
	bindArtefacts,
	boundArtefacts,
	ForbiddenError,
	loadApprovals,
} from "./approvals.ts";
import { hashDefinition, parseDefinition } from "./definition.ts";
import {
	type CurrentStep,
	type Decision,
	decide,
	type EngineEvent,
	type RunState,
	type RunStatus,
	type StepStatus,
} from "./reducer.ts";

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
	// Definition rows never change once referenced, so caching by id is safe.
	readonly #definitions = new Map<string, WorkflowDefinition>();

	constructor(options: EngineOptions) {
		this.#logger = options.logger ?? silentLogger;
		this.#pollingIntervalSeconds = options.pollingIntervalSeconds ?? 2;
		this.#artefactResolver = options.artefactResolver;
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
	}

	async stop(): Promise<void> {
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
		return this.#transaction(async (tx) => {
			const [row] = await tx.db
				.select({ id: workflowDefinition.id })
				.from(workflowDefinition)
				.where(
					and(
						eq(workflowDefinition.key, params.definitionKey),
						params.version === undefined
							? undefined
							: eq(workflowDefinition.version, params.version),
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
		});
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
		const bound = await this.#currentArtefacts(approvalId);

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

	/** Asks the resolver what each bound artefact is now. Fails closed when it cannot. */
	async #currentArtefacts(approvalId: string) {
		const client = await this.#pool.connect();
		let refs: Awaited<ReturnType<typeof boundArtefacts>>;
		try {
			refs = await boundArtefacts(drizzle(client, { schema }), approvalId);
		} finally {
			client.release();
		}
		if (refs.length === 0) return [];
		const resolver = this.#artefactResolver;
		if (!resolver) {
			throw new ArtefactVerificationError(
				"approval is bound to artefacts but no artefact resolver is configured",
			);
		}
		return Promise.all(
			refs.map(async (ref) => {
				const now = await resolver.current({ repo: ref.repo, path: ref.path });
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
		await this.#apply(tx, state.def, target.runId, current, decision, engineEvent.type);
		if (actor !== SYSTEM) {
			await audit(tx.db, actor, `step_run.${engineEvent.type}`, "step_run", stepRunId, {
				runId: target.runId,
			});
		}
		return { applied: true };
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
				const firstNonFailed = earlier.findIndex((a) => a.status !== "failed");
				current = {
					id: latest.id,
					stepKey: run.currentStepKey,
					attempt: latest.attempt,
					status: latest.status as StepStatus,
					priorFailures: firstNonFailed === -1 ? earlier.length : firstNonFailed,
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
			await event(db, runId, row.id, "approval.requested", { approvalId: created?.id });
		}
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
