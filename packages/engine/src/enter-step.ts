import { bindTargets, branchOwners, type Step, type WorkflowDefinition } from "@factory/contracts";
import { approval, stepRun, workflowRun } from "@factory/db";
import { and, eq, sql } from "drizzle-orm";
import { bindToStep } from "./bind-to-step.ts";
import type { Db, EngineContext, Tx } from "./context.ts";
import { enqueueAgentTask } from "./enqueue-agent-task.ts";
import type { RunStatus, StepStatus } from "./reducer.ts";
import { event } from "./run-event.ts";

export interface EnterStepRequest {
	def: WorkflowDefinition;
	runId: string;
	stepKey: string;
	delaySeconds: number;
	retry: boolean;
}

type ApprovalStep = Extract<Step, { type: "approval" }>;
type TaskStep = Extract<Step, { type: "agent_task" | "merge" }>;

const isTask = (step: Step): step is TaskStep =>
	step.type === "agent_task" || step.type === "merge";

interface EnteredStep {
	id: string;
	attempt: number;
}

function stepOf(request: EnterStepRequest): Step {
	return request.def.steps[request.stepKey] as Step;
}

async function nextAttempt(db: Db, request: EnterStepRequest): Promise<number> {
	const [{ attempt } = { attempt: 0 }] = await db
		.select({ attempt: sql<number>`coalesce(max(${stepRun.attempt}), 0)::int` })
		.from(stepRun)
		.where(and(eq(stepRun.runId, request.runId), eq(stepRun.stepKey, request.stepKey)));
	return attempt + 1;
}

// A parallel step has no job of its own; it is running as soon as its first branch is queued.
const initialStatus = (step: Step): StepStatus =>
	step.type === "approval" ? "waiting_approval" : isTask(step) ? "queued" : "running";

async function insertStepRun(db: Db, request: EnterStepRequest): Promise<EnteredStep> {
	const step = stepOf(request);
	const status = initialStatus(step);
	const attempt = await nextAttempt(db, request);
	const deadline = isTask(step)
		? new Date(Date.now() + (request.delaySeconds + step.deadlineSeconds) * 1000)
		: null;
	const [row] = await db
		.insert(stepRun)
		.values({
			runId: request.runId,
			stepKey: request.stepKey,
			status,
			attempt,
			deadline,
			input: step,
		})
		.returning({ id: stepRun.id });
	if (!row) throw new Error("step run insert returned nothing");
	return { id: row.id, attempt };
}

function markRunEntered(db: Db, request: EnterStepRequest) {
	const step = stepOf(request);
	const runStatus: RunStatus = step.type === "approval" ? "waiting_approval" : "running";
	return db
		.update(workflowRun)
		.set({
			status: runStatus,
			currentStepKey: request.stepKey,
			updatedAt: new Date(),
			startedAt: sql`coalesce(${workflowRun.startedAt}, now())`,
		})
		.where(eq(workflowRun.id, request.runId));
}

async function openApproval(
	db: Db,
	entered: { request: EnterStepRequest; stepRunId: string; step: ApprovalStep },
): Promise<void> {
	const { request, stepRunId, step } = entered;
	const { def, runId, stepKey } = request;
	const [created] = await db
		.insert(approval)
		.values({
			kind: step.kind,
			risk: step.risk,
			requestedAction: step.requestedAction,
			reason: step.reason,
			context: { workflow: def.key, version: def.version, stepKey },
			runId,
			stepRunId,
		})
		.returning({ id: approval.id });
	if (!created) throw new Error("approval insert returned nothing");
	await bindToStep(db, {
		approvalId: created.id,
		runId,
		approvalStep: stepKey,
		binds: bindTargets(step),
	});
	await event(db, {
		runId,
		stepRunId,
		type: "approval.requested",
		payload: { approvalId: created.id },
	});
}

/** Inserts the step run, logs it, and queues its job when it is a task. */
async function recordEntered(ctx: EngineContext, tx: Tx, request: EnterStepRequest) {
	const step = stepOf(request);
	const entered = await insertStepRun(tx.db, request);
	// Recorded so the revision lookup can tell which visit to a parallel step a branch belongs to.
	const branchOf = branchOwners(request.def.steps).get(request.stepKey);
	await event(tx.db, {
		runId: request.runId,
		stepRunId: entered.id,
		type: request.retry ? "step.retry_scheduled" : "step.entered",
		payload: {
			stepKey: request.stepKey,
			type: step.type,
			attempt: entered.attempt,
			delaySeconds: request.delaySeconds,
			...(branchOf ? { branchOf } : {}),
		},
	});
	if (isTask(step)) {
		await enqueueAgentTask(ctx, tx, {
			runId: request.runId,
			stepRunId: entered.id,
			delaySeconds: request.delaySeconds,
			step,
		});
	}
	return entered;
}

/**
 * Starts a branch of the parallel step the run is on. The run keeps pointing at the parallel
 * step; only the branch gets a step run and a job.
 */
export async function enterBranch(
	ctx: EngineContext,
	tx: Tx,
	request: EnterStepRequest,
): Promise<void> {
	await recordEntered(ctx, tx, request);
}

/** Starts a visit to a step: its step run, the run's new status, and the job or approval. */
export async function enterStep(
	ctx: EngineContext,
	tx: Tx,
	request: EnterStepRequest,
): Promise<void> {
	const step = stepOf(request);
	const entered = await recordEntered(ctx, tx, request);
	await markRunEntered(tx.db, request);
	if (step.type === "approval") {
		await openApproval(tx.db, { request, stepRunId: entered.id, step });
	} else if (step.type === "parallel") {
		const [first] = step.branches;
		if (first === undefined) throw new Error("parallel step without branches");
		await enterBranch(ctx, tx, { ...request, stepKey: first, delaySeconds: 0, retry: false });
	}
}
