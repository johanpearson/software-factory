import type { Step, WorkflowDefinition } from "@factory/contracts";
import { approval, stepRun } from "@factory/db";
import { and, eq, sql } from "drizzle-orm";
import { AGENT_TASK_QUEUE, type EngineContext, type Tx } from "./context.ts";
import type { CurrentStep, Decision, EngineEvent } from "./reducer.ts";
import { event } from "./run-event.ts";

export interface CloseStepRequest {
	def: WorkflowDefinition;
	runId: string;
	current: CurrentStep;
	close: NonNullable<Extract<Decision, { kind: "apply" }>["closeStep"]>;
	cause: EngineEvent["type"];
}

/** Takes back what entering the step handed out: its queued job or its pending approval. */
async function withdrawStep(
	ctx: EngineContext,
	tx: Tx,
	def: WorkflowDefinition,
	current: CurrentStep,
): Promise<void> {
	const step = def.steps[current.stepKey] as Step;
	// A parallel step never had a job of its own.
	if (step.type === "parallel") return;
	if (step.type !== "approval") {
		await ctx.boss.cancel(AGENT_TASK_QUEUE, current.id, tx.queue);
		return;
	}
	await tx.db
		.update(approval)
		.set({ status: "cancelled" })
		.where(and(eq(approval.stepRunId, current.id), eq(approval.status, "pending")));
}

/** The session that asked is gone, so nobody is waiting for its tool answers. */
function cancelToolApprovals(tx: Tx, current: CurrentStep) {
	return tx.db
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

/** Writes the step's final state and releases what it held. */
export async function closeStepRun(
	ctx: EngineContext,
	tx: Tx,
	request: CloseStepRequest,
): Promise<void> {
	const { current, close } = request;
	const { status, output, error } = close;
	const now = new Date();
	const closed = await tx.db
		.update(stepRun)
		.set({ status, output: output ?? null, error: error ?? null, finishedAt: now, updatedAt: now })
		.where(and(eq(stepRun.id, current.id), eq(stepRun.status, current.status)))
		.returning({ id: stepRun.id });
	// The run row lock makes this unreachable unless something bypassed the engine.
	if (closed.length !== 1) throw new Error(`step run ${current.id} changed underneath the engine`);
	await event(tx.db, {
		runId: request.runId,
		stepRunId: current.id,
		type: `step.${status}`,
		payload: { cause: request.cause, error, attempt: current.attempt },
	});
	if (status === "cancelled") await withdrawStep(ctx, tx, request.def, current);
	await cancelToolApprovals(tx, current);
}
