import { bindTargets, type Step, type WorkflowDefinition } from "@factory/contracts";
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

async function insertStepRun(db: Db, request: EnterStepRequest): Promise<EnteredStep> {
	const step = stepOf(request);
	const isTask = step.type !== "approval";
	const status: StepStatus = isTask ? "queued" : "waiting_approval";
	const attempt = await nextAttempt(db, request);
	const deadline = isTask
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
	const runStatus: RunStatus = step.type !== "approval" ? "running" : "waiting_approval";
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

/** Starts a visit to a step: its step run, the run's new status, and the job or approval. */
export async function enterStep(
	ctx: EngineContext,
	tx: Tx,
	request: EnterStepRequest,
): Promise<void> {
	const step = stepOf(request);
	const entered = await insertStepRun(tx.db, request);
	await markRunEntered(tx.db, request);
	await event(tx.db, {
		runId: request.runId,
		stepRunId: entered.id,
		type: request.retry ? "step.retry_scheduled" : "step.entered",
		payload: {
			stepKey: request.stepKey,
			type: step.type,
			attempt: entered.attempt,
			delaySeconds: request.delaySeconds,
		},
	});
	if (step.type !== "approval") {
		await enqueueAgentTask(ctx, tx, {
			runId: request.runId,
			stepRunId: entered.id,
			delaySeconds: request.delaySeconds,
			step,
		});
	} else {
		await openApproval(tx.db, { request, stepRunId: entered.id, step });
	}
}
