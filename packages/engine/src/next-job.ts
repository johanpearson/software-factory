import { AGENT_TASK_QUEUE, type AgentTaskJob, type EngineContext, type Tx } from "./context.ts";
import type { RunState } from "./reducer.ts";
import { lockRun } from "./run-state.ts";

export interface FetchedJob {
	jobId: string;
	stepRunId: string;
	runId: string;
	attempt: number;
	stepKey: string;
}

function isWaitingFor(run: RunState, stepRunId: string): boolean {
	return (
		run.status === "running" && run.current?.id === stepRunId && run.current.status === "queued"
	);
}

/**
 * The next queued job whose step is still waiting for it. A job whose step was cancelled or
 * superseded while it waited is dropped.
 */
export async function nextLiveJob(ctx: EngineContext, tx: Tx): Promise<FetchedJob | null> {
	const [job] = await ctx.boss.fetch<AgentTaskJob>(AGENT_TASK_QUEUE, { ...tx.queue, batchSize: 1 });
	if (!job) return null;
	const { stepRunId, runId } = job.data;
	const { run } = await lockRun(ctx, tx.db, runId);
	const { current } = run;
	if (!current || !isWaitingFor(run, stepRunId)) {
		await ctx.boss.complete(AGENT_TASK_QUEUE, job.id, null, tx.queue);
		return null;
	}
	return { jobId: job.id, stepRunId, runId, attempt: current.attempt, stepKey: current.stepKey };
}
