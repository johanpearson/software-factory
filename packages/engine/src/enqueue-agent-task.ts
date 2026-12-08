import type { Step } from "@factory/contracts";
import {
	AGENT_TASK_QUEUE,
	type AgentTaskJob,
	DEADLINE_QUEUE,
	type EngineContext,
	type Tx,
} from "./context.ts";

export interface QueuedTask {
	runId: string;
	stepRunId: string;
	delaySeconds: number;
	step: Extract<Step, { type: "agent_task" | "merge" }>;
}

/** Queues the job for a worker, and a second one that fires when the step's deadline passes. */
export async function enqueueAgentTask(
	ctx: EngineContext,
	tx: Tx,
	task: QueuedTask,
): Promise<void> {
	const { runId, stepRunId, delaySeconds, step } = task;
	const job: AgentTaskJob = { stepRunId, runId };
	await ctx.boss.send(AGENT_TASK_QUEUE, job, {
		...tx.queue,
		id: stepRunId,
		startAfter: delaySeconds,
		expireInSeconds: step.deadlineSeconds,
	});
	await ctx.boss.send(
		DEADLINE_QUEUE,
		{ stepRunId },
		{ ...tx.queue, startAfter: delaySeconds + step.deadlineSeconds },
	);
}
