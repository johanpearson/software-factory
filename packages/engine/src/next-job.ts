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

/** The step run, if it is the run's current step or one of its branches and still queued. */
function queuedStep(run: RunState, stepRunId: string) {
	if (run.status !== "running") return undefined;
	return [run.current, ...run.branches].find((s) => s?.id === stepRunId && s.status === "queued");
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
	const current = queuedStep(run, stepRunId);
	if (!current) {
		await ctx.boss.complete(AGENT_TASK_QUEUE, job.id, null, tx.queue);
		return null;
	}
	return { jobId: job.id, stepRunId, runId, attempt: current.attempt, stepKey: current.stepKey };
}
