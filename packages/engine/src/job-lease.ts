// Handing queued steps to workers and keeping their leases alive.

import type { JobLease } from "@factory/contracts";
import type { EngineContext } from "./context.ts";
import { mergeTargetFor } from "./merge-target.ts";
import { nextLiveJob } from "./next-job.ts";
import { runContextFor } from "./run-context-for.ts";
import { startLease } from "./start-lease.ts";
import { touchWorker } from "./touch-worker.ts";
import { transaction } from "./unit-of-work.ts";
import { leaseAllowed } from "./worker-settings.ts";

/**
 * Hands the next queued step to a worker, or returns null if there is none. The queue fetch,
 * the step's move to `running` and the lease row commit together, so a job is never held
 * without a lease row to expire. During quiet hours, or while as many jobs as the concurrency
 * setting allows hold a lease, there is no job to hand out.
 */
export async function leaseJob(ctx: EngineContext, workerId: string): Promise<JobLease | null> {
	await touchWorker(ctx, workerId);
	return transaction(ctx, async (tx) => {
		if (!(await leaseAllowed(ctx, tx))) return null;
		const job = await nextLiveJob(ctx, tx);
		if (!job) return null;
		const { stepRunId, runId } = job;
		const { step, leaseExpiresAt, execution } = await startLease(ctx, tx, job, workerId);
		return {
			stepRunId,
			runId,
			stepKey: job.stepKey,
			attempt: job.attempt,
			step,
			merge: await mergeTargetFor(tx.db, { runId, step }),
			runContext: await runContextFor(tx.db, job),
			execution,
			leaseExpiresAt: leaseExpiresAt.toISOString(),
			leaseSeconds: ctx.leaseSeconds,
		};
	});
}
